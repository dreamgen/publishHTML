#!/usr/bin/env bash
# 部署腳本：Cloudflare Worker（API + 靜態頁）+ R2 bucket + 部署後 Smoke Test
# 用法：
#   bash scripts/deploy.sh                   # 部署正式環境
#   bash scripts/deploy.sh --env staging     # 部署 staging 環境
#   bash scripts/deploy.sh --skip-checks     # 跳過部署前靜態檢查
#   bash scripts/deploy.sh --skip-smoke      # 跳過部署後 smoke test
set -euo pipefail

cd "$(dirname "$0")/.."

DEPLOY_ENV="${DEPLOY_ENV:-production}"
SKIP_CHECKS=0
SKIP_SMOKE=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --env)
      [ "$#" -ge 2 ] || { echo "缺少 --env 參數值" >&2; exit 1; }
      DEPLOY_ENV="$2"
      shift 2
      ;;
    --skip-checks)
      SKIP_CHECKS=1
      shift
      ;;
    --skip-smoke)
      SKIP_SMOKE=1
      shift
      ;;
    -h|--help)
      echo "用法：bash scripts/deploy.sh [--env production|staging] [--skip-checks] [--skip-smoke]"
      exit 0
      ;;
    *)
      echo "未知參數：$1" >&2
      exit 1
      ;;
  esac
done

case "$DEPLOY_ENV" in
  production|prod|"")
    DEPLOY_ENV="production"
    BUCKET="mv-photo-collect"
    ENV_ARGS=()
    ;;
  staging)
    BUCKET="mv-photo-collect-staging"
    ENV_ARGS=(--env staging)
    ;;
  *)
    echo "不支援的環境：$DEPLOY_ENV（僅支援 production 或 staging）" >&2
    exit 1
    ;;
esac

# 從 wrangler.toml 讀取指定環境 [vars] 欄位（支援 top-level 或 [env.<name>.vars]）
toml_var() {
  local key="$1"
  node -e '
    const fs = require("fs");
    const env = process.argv[1];
    const key = process.argv[2];
    const text = fs.readFileSync("wrangler.toml", "utf8");
    const targetSec = env === "production" ? "vars" : `env.${env}.vars`;
    let cur = "";
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, "").trim();
      if (!line) continue;
      const sm = /^\[+([^\]]+)\]+$/.exec(line);
      if (sm) { cur = sm[1].trim(); continue; }
      if (cur === targetSec) {
        const kv = /^([A-Za-z0-9_]+)\s*=\s*"([^"]*)"/.exec(line);
        if (kv && kv[1] === key) { process.stdout.write(kv[2]); process.exit(0); }
      }
    }
  ' "$DEPLOY_ENV" "$key"
}

APP_VERSION="$(toml_var APP_VERSION)"
CLIENT_ID="$(toml_var GOOGLE_CLIENT_ID)"
DRIVE_CLIENT_ID="$(toml_var GOOGLE_DRIVE_CLIENT_ID)"
DRIVE_FOLDER_ID="$(toml_var GOOGLE_DRIVE_FOLDER_ID)"
SITE_ADMIN_EMAILS="$(toml_var SITE_ADMIN_EMAILS)"

echo "==> 部署目標環境：${DEPLOY_ENV}（R2 bucket：${BUCKET}，APP_VERSION：${APP_VERSION:-unknown}）"

# 0. 提醒未提交的 Git 變更與執行部署前靜態檢查
if command -v git >/dev/null && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  DIRTY="$(git status --short -- . 2>/dev/null || true)"
  if [ -n "$DIRTY" ]; then
    echo "⚠️  提醒：photoCollect/ 目錄有未提交的變更："
    echo "$DIRTY"
    echo "   建議部署後一併 commit & push，避免線上版本與 GitHub 脫節。"
  fi
fi

if [ "$SKIP_CHECKS" -eq 0 ]; then
  echo "==> 執行部署前靜態檢查與 SW 快取清單驗證"
  node test/static-assets.test.mjs
fi

# 1. 檢查是否已登入 Cloudflare
echo "==> 檢查 Cloudflare 登入狀態"
if ! npx wrangler whoami 2>&1 | grep -qiE "You are logged in|associated with the email"; then
  echo "尚未登入 Cloudflare，請先執行："
  echo "    npx wrangler login"
  echo "登入完成後再重新執行本腳本。"
  exit 1
fi

# 2. 若 R2 bucket 不存在就建立（R2 需要先在 Cloudflare 後台啟用，免費額度即可）
echo "==> 檢查 R2 bucket：$BUCKET"
if npx wrangler r2 bucket list 2>/dev/null | grep -qE "^name:\s+$BUCKET\s*$"; then
  echo "bucket 已存在"
else
  echo "建立 bucket $BUCKET"
  npx wrangler r2 bucket create "$BUCKET"
fi

SECRETS_JSON="$(npx wrangler secret list ${ENV_ARGS[@]+"${ENV_ARGS[@]}"} 2>/dev/null || echo '[]')"
has_secret() {
  printf '%s' "$SECRETS_JSON" | grep -q "\"$1\""
}

# 3. 建立密碼（CREATE_SECRET）
echo "==> 檢查 CREATE_SECRET"
if has_secret "CREATE_SECRET"; then
  echo "CREATE_SECRET 已設定（如需更換：npx wrangler secret put CREATE_SECRET ${ENV_ARGS[*]:-}）"
else
  echo "尚未設定 CREATE_SECRET，請輸入你要用的建立密碼："
  npx wrangler secret put CREATE_SECRET ${ENV_ARGS[@]+"${ENV_ARGS[@]}"}
fi

# 3b. Google 登入（選填）
if [ -n "$CLIENT_ID" ]; then
  echo "==> 檢查 SESSION_SECRET（已啟用 Google 登入：${CLIENT_ID}）"
  if has_secret "SESSION_SECRET"; then
    echo "SESSION_SECRET 已設定"
  else
    echo "wrangler.toml 已設定 GOOGLE_CLIENT_ID，但還沒有 SESSION_SECRET。"
    echo "請輸入一串至少 32 字元的隨機字串（可用 openssl rand -base64 32 產生）："
    npx wrangler secret put SESSION_SECRET ${ENV_ARGS[@]+"${ENV_ARGS[@]}"}
  fi
else
  echo "==> 未啟用 Google 登入（${DEPLOY_ENV} 的 GOOGLE_CLIENT_ID 為空），略過 SESSION_SECRET"
fi

# 3c. 雲端硬碟連結匯入（選填）
if has_secret "GOOGLE_API_KEY"; then
  echo "==> GOOGLE_API_KEY 已設定（雲端硬碟連結匯入可用）"
else
  echo "==> 尚未設定 GOOGLE_API_KEY：只能匯入 Google 相簿連結。要開放雲端硬碟匯入，請執行 npx wrangler secret put GOOGLE_API_KEY ${ENV_ARGS[*]:-}"
fi

# 3d. 同步到 Google 相簿／全站影片雲端硬碟（選填）
if [ -n "$CLIENT_ID" ]; then
  if has_secret "GOOGLE_CLIENT_SECRET"; then
    echo "==> GOOGLE_CLIENT_SECRET 已設定（Google 相簿同步與共用影片雲端硬碟可用）"
  else
    echo "==> 尚未設定 GOOGLE_CLIENT_SECRET：Google 相簿僅能下載備援，影片雲端硬碟無法授權。"
  fi
fi

# 3e. 獨立影片 Drive OAuth Client（選填，第三階段解耦預留）
if [ -n "$DRIVE_CLIENT_ID" ]; then
  if has_secret "GOOGLE_DRIVE_CLIENT_SECRET"; then
    echo "==> GOOGLE_DRIVE_CLIENT_SECRET 已設定（獨立 Drive OAuth Client：${DRIVE_CLIENT_ID}）"
  else
    echo "⚠️  已設定 GOOGLE_DRIVE_CLIENT_ID 但尚未設定 GOOGLE_DRIVE_CLIENT_SECRET！" >&2
    echo "    請執行：npx wrangler secret put GOOGLE_DRIVE_CLIENT_SECRET ${ENV_ARGS[*]:-}" >&2
  fi
fi

echo "==> 目標雲端硬碟資料夾 ID：${DRIVE_FOLDER_ID:-（將使用預設值或 R2 site/gdrive.json）}"
echo "==> 全站影片雲端硬碟管理員（SITE_ADMIN_EMAILS）：${SITE_ADMIN_EMAILS:-（未指定，需使用 CREATE_SECRET 解鎖）}"

# 4. 部署並擷取網址
DEPLOY_LOG="$(mktemp)"
trap 'rm -f "$DEPLOY_LOG"' EXIT

echo "==> 部署 Worker（${DEPLOY_ENV}）"
npx wrangler deploy ${ENV_ARGS[@]+"${ENV_ARGS[@]}"} | tee "$DEPLOY_LOG"

DEPLOY_URL="${SMOKE_URL:-}"
if [ -z "$DEPLOY_URL" ]; then
  DEPLOY_URL="$(grep -Eo 'https://[A-Za-z0-9.-]+\.workers\.dev' "$DEPLOY_LOG" | tail -n 1 || true)"
fi

# 5. 部署後 Smoke Test
if [ "$SKIP_SMOKE" -eq 1 ]; then
  echo "==> 已略過 Smoke Test（--skip-smoke）"
elif [ -z "$DEPLOY_URL" ]; then
  echo "⚠️  無法從部署輸出擷取 Worker 網址，請手動執行 Smoke Test（或傳入 SMOKE_URL=https://...）。"
else
  echo "==> 執行 Smoke Test：$DEPLOY_URL"
  node -e '
    const base = process.argv[1].replace(/\/+$/, "");
    const wantVer = process.argv[2];
    const wantCid = process.argv[3];

    async function check(path, fn) {
      const res = await fetch(base + path, { redirect: "manual" });
      await fn(res);
      console.log(`  ok   ${path} (${res.status})`);
    }

    (async () => {
      await check("/api/health", async (r) => {
        if (r.status !== 200) throw new Error(`health status ${r.status}`);
        const d = await r.json();
        if (!d.ok || d.version !== "1") throw new Error(`unexpected health body: ${JSON.stringify(d)}`);
        if (wantVer && d.app_version !== wantVer) throw new Error(`app_version mismatch: got ${d.app_version}, want ${wantVer}`);
      });
      await check("/api/auth/config", async (r) => {
        if (r.status !== 200) throw new Error(`auth/config status ${r.status}`);
        const d = await r.json();
        if (wantCid && d.google_client_id !== wantCid) {
          throw new Error(`google_client_id mismatch: got ${d.google_client_id}, want ${wantCid}`);
        }
      });
      await check("/", async (r) => {
        if (r.status !== 200) throw new Error(`/ status ${r.status}`);
        if (r.headers.get("x-robots-tag") !== "noindex") throw new Error("missing X-Robots-Tag: noindex");
        if (!(r.headers.get("content-security-policy") || "").includes("default-src")) throw new Error("missing CSP");
      });
      await check("/sw.js", async (r) => {
        if (r.status !== 200) throw new Error(`/sw.js status ${r.status}`);
      });
      await check("/download/latest.json", async (r) => {
        if (r.status !== 200) throw new Error(`/download/latest.json status ${r.status}`);
        const d = await r.json();
        if (!d.version || !/^[0-9a-f]{64}$/.test(d.sha256 || "")) throw new Error(`invalid latest.json: ${JSON.stringify(d)}`);
      });
      console.log("Smoke Test 全數通過。");
    })().catch((e) => {
      console.error("Smoke Test 失敗：", e.message);
      process.exit(1);
    });
  ' "$DEPLOY_URL" "$APP_VERSION" "$CLIENT_ID"
fi

echo
echo "部署完成（${DEPLOY_ENV}）。"
if [ "$DEPLOY_ENV" = "production" ]; then
  echo "每天 03:17 UTC 會自動清除過期活動的照片；每小時 :47 會替開啟自動同步的活動補傳 Google 相簿。"
fi
