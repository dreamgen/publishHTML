# 雲端收照片（photoCollect / `mv-photo-collect`）正式版部署與優化指南

本文件彙整 `photoCollect`（v1.9.0）正式環境部署所需的所有基礎設施、環境變數、外部服務設定、儲存生命週期與驗收 SOP，並依程式碼實況盤點現有缺漏，提出分階段的架構與開發流程優化建議，讓後續新功能開發與上線更有效且一致。

> 相關文件：[API 合約](API.md)｜[實作假設紀錄](ASSUMPTIONS.md)｜[Google 相簿匯出規劃](PLAN-google-photos-export.md)｜[貼連結匯入規劃](PLAN-share-link-import.md)

---

## 一、正式版部署架構總覽（5 大組成層）

`photoCollect` 採用**雙邊部署**架構：核心服務（API、PWA、管理頁、相簿頁、下載頁、排程）全數由單一 Cloudflare Worker 提供；GitHub Pages 則僅負責靜態入口導向與 `appHub` 工具總覽索引。

```mermaid
flowchart TB
  subgraph GH["1. GitHub Pages（push main 自動部署）"]
    IDX["photoCollect/index.html + manifest.webmanifest"]
    HUB["appHub/apps.json（generate-apps-index.mjs 產生）"]
  end

  subgraph CF["2. Cloudflare Edge 與 Worker（bash scripts/deploy.sh 手動部署）"]
    WAF["Cloudflare WAF / Rate Limiting（/api/* 建議規則）"]
    WRK["Worker: mv-photo-collect（src/index.js, run_worker_first=true）"]
    ASSETS["Workers Static Assets（./public 靜態頁與 PWA）"]
    CRON["Cron Triggers（17 3 * * * 清除 / 47 * * * * 相簿同步）"]
  end

  subgraph R2["3. Cloudflare R2（Storage）"]
    BKT["Bucket: mv-photo-collect（binding: PHOTOS）"]
  end

  subgraph GCP["4. Google Cloud Platform（外部身分與媒體服務）"]
    GIS["Google Identity Services（帳號登入 / ID Token JWKS）"]
    GPAPI["Photos Library API（匯出到主辦者 Google 相簿）"]
    GDAPI["Google Drive API（全站影片直傳 / 公開連結匯入）"]
    GPPUB["Google 相簿公開分享頁（非官方 HTML/RPC 解析）"]
  end

  subgraph LOCAL["5. 本地端與使用者"]
    PHONE["手機 / 瀏覽器（上傳 PWA、管理頁、參與者相簿）"]
    MV["本地 MV Studio（mvctl sync / /download/ 安裝包）"]
  end

  PHONE -->|"直接存取 workers.dev 或自訂網域"| WAF
  IDX -->|"302/JS 導向 workers.dev"| WAF
  WAF --> WRK
  WRK --> ASSETS
  WRK --> BKT
  CRON --> WRK
  PHONE -->|"影片 Resumable Upload 直傳（不經 Worker）"| GDAPI
  WRK -->|"OAuth / API / 公開匯入"| GIS
  WRK --> GPAPI
  WRK --> GDAPI
  WRK --> GPPUB
  MV -->|"Bearer sync_key 下載照片與回寫需求"| WAF
```

### 1.1 雙邊部署邊界（極重要）

| 部署目標 | 觸發方式 | 包含檔案 | 注意事項 |
|---|---|---|---|
| **GitHub Pages** | Push 至 `main` 分支觸發 `.github/workflows/deploy.yml` | `photoCollect/index.html`、`photoCollect/manifest.webmanifest`、`appHub/apps.json`（由 `scripts/generate-apps-index.mjs` 自動重建） | **不會**部署 Cloudflare Worker；變更網域或 PWA 入口資訊時需推送 `main` |
| **Cloudflare Worker + R2** | 在 `photoCollect/` 執行 `bash scripts/deploy.sh`（`npx wrangler deploy`） | `src/*.js`、`public/**`（含 `public/download/`）、`wrangler.toml`、Secrets | 變更 Worker 後端、靜態前端或安裝包後，**必須手動執行部署腳本**才會上線 |

### 1.2 Worker 路由一覽（`src/index.js` 與 `src/router.js`）

| 路徑 | 處理方式 | 備註 |
|---|---|---|
| `/`、`index.html` | `public/index.html`（起點頁：建立活動、我的活動） | 啟用 Google 登入時套用 `LOGIN_CSP` |
| `/admin` | `public/admin.html`（主辦者管理頁，金鑰於 `#e=...&k=...`） | 啟用 Google 登入時套用 `LOGIN_CSP` |
| `/u/{upload_code}` | `public/upload.html` + `HTMLRewriter` 動態改寫 OG meta | 給 LINE / FB 爬蟲與手機上傳 PWA；無效碼顯示通用文字 |
| `/u/{upload_code}/mine` | `public/mine.html`（我上傳的照片：修改、更換、刪除） | 以 `x-device` 裝置碼或 Google 登入 `sub` 驗證 |
| `/a/{album_code}` | `public/album.html` + `HTMLRewriter` 動態改寫 OG meta | 參與者相簿與票選；非公開連結僅顯示通用 OG 文字 |
| `/og/{upload_code}`、`/og/a/{album_code}` | R2 `events/{id}/og.{png\|jpg}` 或 `/assets/og-default.png` | `Cache-Control: public, max-age=300` |
| `/download/` | `public/download/index.html`、`latest.json`、`memory-mv-studio.zip` | 使用嚴格 `CSP`（不含 Google 網域） |
| `/tools/` | `public/tools/index.html` | 純靜態頁，不呼叫 API；使用嚴格 `CSP` |
| `/subtitle/`、`/proof/{code}` | `public/subtitle/index.html`、`public/proof/index.html` | 字幕工具（請人校對時呼叫 `/api/proof`，有 Google 登入時用 `LOGIN_CSP`）與校對頁（嚴格 `CSP`） |
| `/oauth/gphotos/callback` | Google OAuth 2.0 回呼端點 | **同時處理** Google 相簿匯出與全站影片 Google 雲端硬碟（以 `state.e === '_gdrive'` 區分）、訪客自己的雲端硬碟（`_udrive`） |
| `/api/*` | `handleApi`（REST JSON / Multipart / 串流代理） | 含 `/api/health`、`/api/auth/*`、`/api/me*`、`/api/create`、`/api/u/*`、`/api/a/*`、`/api/admin/*`、`/api/sync/*` |
| `/sw.js`、`/manifest.webmanifest` | `public/sw.js`、`public/manifest.webmanifest` | Service Worker 僅快取 `upload.html` App Shell（`scope: '/'`） |

---

## 二、環境變數、Secrets 與外部服務設定完整清單

### 2.1 Cloudflare Worker Bindings、`[vars]` 與 Secrets

以下清單已逐一比對 `wrangler.toml`、`.dev.vars.example` 與 `src/*.js` 實際讀取的欄位：

| 名稱 | 類型 | 必要性 | 現況預設 / 範例 | 程式碼讀取處與用途 | 缺失或設定錯誤的影響 |
|---|---|---|---|---|---|
| `ASSETS` | Static Assets Binding | 必填 | `directory = "./public"`, `run_worker_first = true` | `wrangler.toml`、`src/index.js`、`src/og.js` | 靜態頁與預設 OG 圖無法提供服務 |
| `PHOTOS` | R2 Bucket Binding | 必填 | `bucket_name = "mv-photo-collect"` | 全後端模組讀寫活動、照片、索引、投票與全站設定 | Worker 完全無法運作 |
| `CREATE_SECRET` | **Worker Secret** | **必填** | 建議 ≥ 20 字元隨機字串 | `src/router.js`（比對 `X-Create-Secret`） | 無人能用密碼建立活動（僅 `CREATOR_EMAILS` 或既有 `can_create` 可建） |
| `GOOGLE_CLIENT_ID` | `[vars]` | 選填（啟用 Google 登入時必填） | `57605620293-...apps.googleusercontent.com` | `src/session.js`（`googleClientId`）、`src/auth-google.js`、`src/gphotos.js`、`src/gdrive.js` | 留空時關閉 Google 登入、相簿匯出與全站影片雲端硬碟 |
| `SESSION_SECRET` | **Worker Secret** | **啟用 Google 功能時必填** | `openssl rand -base64 48`（**必須 ≥ 32 字元**） | `src/session.js`（簽署 `mvs` cookie）、`src/gphotos.js` / `src/gdrive.js`（簽署 OAuth state、HKDF 衍生 AES-GCM 金鑰加密 refresh token） | **未達 32 字元會靜默停用** Google 登入、Google 相簿同步與影片雲端硬碟 |
| `GOOGLE_CLIENT_SECRET` | **Worker Secret** | **啟用相簿匯出 / 影片雲端硬碟時必填** | GCP OAuth Client 密碼 | `src/gphotos.js`、`src/gdrive.js`（與 `GOOGLE_CLIENT_ID` 必須屬同一組 Client） | 缺少時 Google 相簿同步與全站影片雲端硬碟回 `404 *_disabled`，只剩下載備援 |
| `GOOGLE_API_KEY` | **Worker Secret** | 選填（Drive 連結匯入必填） | GCP API Key（建議限制只允許 Drive API） | `src/importer.js`、`src/upload.js`（`import_drive` 旗標） | 缺少時無法貼 Google 雲端硬碟資料夾／檔案連結匯入，僅能貼 Google 相簿連結 |
| `GOOGLE_DRIVE_FOLDER_ID` | `[vars]` | 選填 | `1JVE139tWgdCi7jBb5NV3tIW5CSTxoERr` | `src/gdrive.js`（預設目標雲端硬碟資料夾 ID，若 `site/gdrive.json` 已設定則以 R2 為主） | 未設定時 fallback 至程式常數 `DEFAULT_FOLDER_ID` |
| `CREATOR_EMAILS` | `[vars]` | 選填 | `""`（支援逗號、分號或空白分隔；支援 `@domain`） | `src/account.js`（`creatorEmailMatch`，只精確比對網域不含子網域） | 留空時所有登入者首次建立活動皆須輸入 `CREATE_SECRET` |
| `SITE_ADMIN_EMAILS` | `[vars]` | **建議設定** | `""`（支援逗號、分號或空白分隔；支援 `@domain`） | `src/account.js`、`src/gdrive.js`（全站影片雲端硬碟 `connect` / `PATCH` / `disconnect` 權限控管） | 未列入且未帶 `X-Create-Secret` 的活動管理員僅能檢視（`can_manage: false`） |
| `GUEST_MODE` | `[vars]` | 選填 | `"1"` | `src/plan.js`（訪客模式開關，`"0"` 關閉） | 關閉只擋新建立，已有的訪客活動照常；需已啟用 Google 登入 |
| `PROOF_SHARE` | `[vars]` | 選填 | `"1"` | `src/proof.js`（字幕「請人校對」開關，`"0"` 關閉） | 關閉只擋新建立，已有的連結照常到期；需已啟用 Google 登入 |
| `GUEST_GPHOTOS` | `[vars]` | 選填 | `"0"` | `src/plan.js`、`src/gphotos.js`（訪客能否存回自己的 Google 相簿） | 設 `"1"` 前先通過 Google 審核：每位連結的訪客都會用掉 100 人額度中的 1 位，用掉不能收回 |
| `GOOGLE_DRIVE_CLIENT_ID` | `[vars]` | 選填 | `""` | `src/oauth-common.js`（專用 Drive OAuth Client ID，解耦 Restricted `drive` scope） | 設定時須同步設定 Secret `GOOGLE_DRIVE_CLIENT_SECRET`，並於 GCP 登記 `/oauth/gdrive/callback`；留空則向後相容共用 `GOOGLE_CLIENT_ID` |
| `IMPORT_TZ_OFFSET_MIN` | `[vars]` | 選填 | 程式預設 `480`（UTC+8） | `src/importer.js`（`localIsoFromMs` 將相簿與影片時間轉為當地時間） | 海外跨時區活動若不調整，自動歸類環節會依 UTC+8 計算 |
| `APP_VERSION` | `[vars]` | 版號單一來源 | `"1.12.0"` | `src/router.js`（`/api/health` 回傳 `app_version`）、`test/static-assets.test.mjs` | 須與 `package.json` `version` 及 `[env.staging.vars].APP_VERSION` 一致 |
| `DEV_MODE`、`DEV_TEST_JWKS`、`IMPORT_TEST_ORIGIN` | **僅限本機 `.dev.vars`** | **正式環境嚴禁設定** | `.dev.vars.example` | `src/auth-google.js`、`src/importer.js`、`src/gdrive.js` | `test/fixtures/test-jwk-private.json` 已進版控；正式環境絕不可設定，以免開發測試通道外洩 |

> **環境與可觀測性**：`wrangler.toml` 已包含 `[observability] enabled = true`（同時套用於預設正式環境與 `[env.staging]`）。`[env.staging]` 會部署為獨立 Worker `mv-photo-collect-staging` 並綁定獨立 R2 bucket `mv-photo-collect-staging`，需額外為該環境設定獨立 Secrets（`npx wrangler secret put ... --env staging`）。

### 2.2 Google Cloud Platform（GCP）設定矩陣

正式環境若有啟用對應功能，必須在同一個 Google Cloud 專案完成以下設定：

| 功能模組 | GCP 啟用 API | OAuth Consent Screen 與範圍（Scopes） | 憑證設定（Credentials） | 部署後人工步驟 |
|---|---|---|---|---|
| **Google 帳號登入**（GIS） | （基本 OIDC 不需額外 API） | 外部（External），填寫應用程式名稱與聯絡信箱；發布狀態設為 **「正式版（Production）」** | OAuth 2.0 用戶端 ID（網頁應用程式）：**已授權的 JavaScript 來源**填入 `https://mv-photo-collect.ikt-checkin.workers.dev` 及所有自訂網域 | 無 |
| **匯出到 Google 相簿** | **Photos Library API** | 資料存取新增敏感範圍：`.../auth/photoslibrary.appendonly`、`.../auth/photoslibrary.readonly.appcreateddata`。<br>⚠️ **不可停在「測試中」**（測試模式 refresh token 7 天過期） | 同一個 OAuth 用戶端：**已授權的重新導向 URI** 新增 `https://<你的網域>/oauth/gphotos/callback` | 各活動主辦者在管理頁「Google 相簿」分頁自行點擊連結 |
| **全站影片直傳 Google 雲端硬碟** | **Google Drive API** | 範圍：`openid`、`email`、`https://www.googleapis.com/auth/drive`（**屬於 Google Restricted 限制級範圍**） | 共用同一個 OAuth 用戶端與 `/oauth/gphotos/callback` | ⚠️ **首次部署後必須人工授權**：以管理碼或擁有者身分進入任一活動管理頁 → **準備中心 → 上傳設定與告知 → 全站影片雲端硬碟**，點「連結 Google 帳號」完成授權並確認目標共用雲端硬碟／資料夾權限 |
| **訪客存到自己的雲端硬碟** | **Google Drive API** | 資料存取新增非敏感範圍 `https://www.googleapis.com/auth/drive.file` | 共用同一個 OAuth 用戶端與 `/oauth/gphotos/callback` | 各訪客在管理頁「存回帳號」自行連結 |
| **貼共用雲端硬碟連結匯入** | **Google Drive API** | 不需 OAuth 範圍 | 建立 **API 金鑰（API Key）** → 金鑰限制設為僅限呼叫 **Google Drive API** → 存入 Worker Secret `GOOGLE_API_KEY` | 無 |

> [!WARNING]
> **OAuth 驗證上限提醒**：當使用敏感範圍（`photoslibrary.*`）或限制級範圍（`drive`）且應用程式尚未通過 Google 官方驗證時，授權畫面會出現「Google 尚未驗證這個應用程式」警告，且全專案累積授權使用者上限為 **100 位**。其中全站影片雲端硬碟只由主辦方管理帳號授權 1 次；但 Google 相簿匯出會由各活動主辦者各自授權，若主辦者人數接近上限需規劃送審。

### 2.3 高影響變更對照表

| 變更項目 | 必須同步更新的位置 | 影響範圍與副作用 |
|---|---|---|
| **變更或新增自訂網域** | 1. Cloudflare Dashboard → Worker → Settings → Domains & Routes<br>2. GCP OAuth 用戶端「已授權的 JavaScript 來源」<br>3. GCP OAuth 用戶端「已授權的重新導向 URI」（`/oauth/gphotos/callback`）<br>4. [photoCollect/index.html](../index.html#L14)（第 14、66、71 行導向網址）與 [photoCollect/manifest.webmanifest](../manifest.webmanifest#L6)（`start_url`）<br>5. 上層 [publishHTML/README.md](../../README.md) 與重新觸發 GitHub Pages 部署 | 漏改 JavaScript 來源會導致 Google 登入按鈕失敗；漏改 Redirect URI 會回報 `redirect_uri_mismatch`；漏改 `index.html` 會導向舊站 |
| **更換 `SESSION_SECRET`** | 執行 `npx wrangler secret put SESSION_SECRET` | 1. **所有已登入使用者的 `mvs` cookie 立即失效**，需重新登入<br>2. **所有活動的 `events/{id}/gphotos.json` 與全站 `site/gdrive.json` 的加密 refresh token 將無法解密**，會顯示 `need_reconnect`，必須全部重新授權連結 |
| **更換 `CREATE_SECRET`** | 執行 `npx wrangler secret put CREATE_SECRET` | 僅影響未登入或尚未取得 `can_create` 資格的建立者；已建立活動之管理碼與已授權 Google 帳號不受影響 |

### 2.4 Cloudflare 邊緣與安全設定

1. **R2 Bucket**：需先在 Cloudflare Dashboard 啟用 R2（免費方案每月 10 GB 儲存、免出口流量費，啟用時 Cloudflare 可能要求綁定付款方式），並建立名為 `mv-photo-collect` 的 bucket。
2. **WAF / Rate Limiting（強烈建議於後台設定）**：
   - 程式碼內建的 `rate` Map（`src/upload.js`：每 IP 每分鐘 120 次）**僅存於單一 Worker isolate 記憶體**，在多邊緣節點或重新部署時會重置，且**僅涵蓋上傳、影片 init/complete、連結匯入與更換照片**，未涵蓋 `/api/create`、`/api/auth/google`、`/api/a/{code}/vote`、`/api/a/{code}/optout`、`/api/u/{code}/check`。
   - 建議於 Cloudflare Dashboard → Security → WAF → Rate limiting rules 建立規則：
     - 一般 API `/api/*`：例如每 IP 每分鐘 300 次（封鎖或 Managed Challenge）。
     - 敏感／寫入端點 `/api/create`、`/api/auth/google`、`/api/a/*/vote`、`/api/a/*/optout`：較嚴格限制（例如每 IP 每分鐘 20–60 次）。
3. **Cron Triggers**：已在 `wrangler.toml` 設定：
   - `17 3 * * *`（每日 UTC 03:17 = 台灣時間 11:17）：執行 `runPurge(env)`。
   - `47 * * * *`（每小時 :47）：執行 `runAutoSync(env)`。
4. **安全標頭與搜尋引擎封鎖**：`src/index.js` 與 `src/util.js` 自動對所有回應加上 `X-Robots-Tag: noindex`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`，並對 HTML 套用嚴格 `CSP` / `LOGIN_CSP`。

---

## 三、R2 儲存結構與資料生命週期

所有雲端狀態皆儲存在單一 R2 bucket（`mv-photo-collect`），無外部資料庫：

| R2 Key / Prefix | 維護模組 | 內容說明 | 清除機制 / 生命週期 | 現況清理缺漏 |
|---|---|---|---|---|
| `events/{id}/config.json` | `config.js` | 活動設定、角色、拍攝清單、`excluded`、`removed`、`optouts`、`deleted_at` | **永久保留**（purge 後作為已封存紀錄） | — |
| `events/{id}/p/{hash}.{ext}` | `upload.js`, `importer.js`, `gdrive.js` | 照片原檔／壓縮檔；影片為 **0-byte 索引**（帶 `drive_id` metadata） | 手動 `/purge` 或每日排程 `runPurge` 刪除 | 影片實體存於 Google Drive，purge 時**不會**刪除 Drive 上影片 |
| `events/{id}/t/{hash}.jpg` | `upload.js`, `importer.js`, `gdrive.js` | 320px 縮圖（含影片封面縮圖） | 手動 `/purge` 或 `runPurge` 刪除 | — |
| `events/{id}/og.{png\|jpg}` | `admin.js`, `og.js` | 分享預覽卡片圖 | 手動 `/purge` 或 `runPurge` 刪除 | — |
| `events/{id}/votes/{voter}.json` | `album.js` | 參與者票選與不想入鏡紀錄 | `purgePhotos` 一併刪除 | — |
| `events/{id}/gphotos.json` | `gphotos.js` | 加密的 Google 相簿 refresh token、相簿 ID、已同步清單 | 手動 `/purge` 與 `runPurge` 皆呼叫 `onEventPurged` 撤銷授權並刪除 | ✅ 已於短期優化補齊 |
| `events/{id}/imports/{aid}.json` | `importer.js` | 連結匯入清單快取（程式內設 TTL 24 小時） | 讀取過期回 `410` 時順手刪除；`purgePhotos` 與 `runPurge` 一併刪除 | ✅ 已於短期優化補齊 |
| `codes/u/{upload_code}` | `router.js`, `admin.js`, `schedule.js` | 上傳碼 → `event_id` 索引 | 換碼時刪除舊索引；`runPurge` 刪除 | 手動 `/purge` 刻意保留索引讓上傳頁顯示「已封存」 |
| `codes/a/{album_code}` | `admin.js`, `album.js`, `schedule.js` | 相簿碼 → `event_id` 索引 | 換相簿碼、手動 `/purge` 與 `runPurge` 皆刪除索引 | ✅ 已於短期優化補齊 |
| `gphotos/auto/{id}` | `gphotos.js` | 開啟每小時自動同步的活動索引 | 關閉自動同步、`purge` 或 `runPurge` 刪除 | — |
| `users/{sub}.json` | `account.js` | Google 使用者資料、`can_create`、擁有活動、上傳歷史（≤100 筆） | 永久保留；`/api/me` 會順手清理已不存在的活動索引 | — |
| `shares/{sha256(email)}.json` | `account.js` | 分享給該 Email 的活動索引 | 移除成員或 `/api/me` 順手清理 | — |
| `events/{id}/udrive.json` | `userdrive.js` | 訪客自己的雲端硬碟：加密 refresh token（`drive.file`）、資料夾 ID、已存清單 | `/purge` 與 `runPurge` 呼叫 `onUserDrivePurged` 刪除（雲端硬碟裡的照片保留） | — |
| `guest/u/{sub}` | `plan.js` | 訪客名額：一個帳號一把，鑰匙數＝全站進行中的訪客活動數（上限 50） | 活動刪除或升級時釋放 | — |
| `site/gdrive.json` | `gdrive.js`, `admin.js`, `schedule.js` | 全站影片雲端硬碟加密 refresh token、`root_folder_id`、`event_folders` | 手動 `/purge` 與 `runPurge` 皆呼叫 `onDriveEventPurged` 清掉 `event_folders[id]` | ✅ 預設告知已明載 Drive 影片另行清理，且映射已自動清除 |

### 排程配額與限制摘要
- **每日清除排程（`17 3 * * *`）**：僅於設定了 `upload.closes_at` 時生效，刪除時間為 `closes_at + retention_days`（預設 30 天，可設 7–180 天）。未設定截止時間的活動**不會自動刪除**。
- **每小時 Google 相簿同步（`47 * * * *`）**：每次 Cron 全部活動合計最多同步 **30 張**、單一活動每次最多 **10 張**、單批最多 **2 支影片**；使用 `lock_until`（90 秒）避免與手動同步撞車，失敗達 3 次後停止自動重試。

---

## 四、正式版部署標準作業流程（SOP）

### 4.1 首次建置與部署 Checklist

- [ ] **環境準備**：本機安裝 Node.js ≥ 18，進入 `photoCollect/` 執行 `npm install`（安裝 `wrangler` 等開發依賴）。
- [ ] **登入 Cloudflare**：執行 `npx wrangler login` 完成授權，並確認 Cloudflare 後台已開通 R2 服務。
- [ ] **設定 GCP 專案**：
  - [ ] 設定 OAuth 同意畫面為 **「正式版（Production）」**。
  - [ ] 建立網頁應用程式 OAuth 用戶端，填入正式網域至「已授權的 JavaScript 來源」與「已授權的重新導向 URI（`/oauth/gphotos/callback`）」。
  - [ ] 啟用 **Photos Library API** 與 **Google Drive API**；依需求新增對應 OAuth scopes。
  - [ ] 建立僅限 Google Drive API 的 API Key（供雲端硬碟公開連結匯入）。
  - [ ] 將 `GOOGLE_CLIENT_ID`、`SITE_ADMIN_EMAILS` 與預設 `GOOGLE_DRIVE_FOLDER_ID` 寫入 `wrangler.toml` `[vars]`（若有專用 Drive Client 則另填 `GOOGLE_DRIVE_CLIENT_ID` 並設 `GOOGLE_DRIVE_CLIENT_SECRET`，GCP 登記 `/oauth/gdrive/callback`）。
- [ ] **確認部署檔案**：確認正式環境沒有 `.dev.vars` 被誤 deploy（Wrangler deploy 不會上傳 `.dev.vars`，但仍須確認 `wrangler.toml` 未含 `DEV_MODE`、`DEV_TEST_JWKS`、`IMPORT_TEST_ORIGIN`，可透過 `npm run test:static` 自動檢查）。
- [ ] **執行部署腳本**：在 `photoCollect/` 執行 `bash scripts/deploy.sh`（先上測試環境可加 `--env staging`）：
  - 自動執行 `npm run test:static` 預檢並提示未提交 Git 變更。
  - 自動建立 R2 bucket（`mv-photo-collect` 或 `mv-photo-collect-staging`）。
  - 互動式設定 `CREATE_SECRET` 與 `SESSION_SECRET`（≥ 32 字元），並檢查 `GOOGLE_API_KEY`、`GOOGLE_CLIENT_SECRET`、`GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET`、`SITE_ADMIN_EMAILS`。
  - 完成 `npx wrangler deploy` 後自動執行 `/api/health` 與 `/api/auth/config` Smoke Test（可傳 `--skip-smoke` 略過）。
- [ ] **Cloudflare 後台安全設定**：為 `/api/*` 建立 WAF Rate Limiting 規則；若使用自訂網域，於 Worker → Settings → Domains 綁定並同步回 GCP 與 `photoCollect/index.html`、`photoCollect/manifest.webmanifest`。
- [ ] **（重要）部署後手動授權全站影片雲端硬碟**：開啟任意活動管理頁 → `準備中心` → `上傳設定與告知` → `全站影片雲端硬碟`，確認目標資料夾 ID 後點選「連結 Google 帳號」完成 OAuth 授權（此步驟若未做，所有活動的影片直傳與 Drive 影片匯入皆會回 `503 gdrive_not_connected`）。
- [ ] **同步 GitHub Pages**：將更新後的檔案推送至 `main` 分支，確認 `.github/workflows/deploy.yml` 成功執行並更新 `/photoCollect/` 入口頁與 `appHub/apps.json`。

### 4.2 日常功能更新部署 SOP

1. **開發與測試**：
   - 若修改了與上傳頁相關的靜態檔（`public/upload.html`、`public/assets/upload*.js`、`public/shared/schedule.js`、`base.css`、`upload.css`、`auth.js`、`days.js` 等），**必須同步遞增 `public/sw.js` 的 `CACHE` 名稱**（目前已進入 `mv-upload-v7` 並包含拆分後上傳模組與 `/shared/schedule.js`）；若有新增靜態資源也須加入 `SHELL` 陣列。
   - 若發佈新版本，同步更新 `wrangler.toml`（含 `[env.staging.vars]`）的 `APP_VERSION` 與 `package.json` 的 `version`。
   - 先執行靜態與 SW 一致性預檢：`npm run test:static`（及純邏輯單元測試 `npm run test:unit`）。
   - 確認 `.dev.vars` 存在後（`cp .dev.vars.example .dev.vars`），於兩個終端機執行本機全套測試（`test/e2e.mjs` 依領域呼叫 `unit`、`static-assets`、`core`、`auth`、`mine-album`、`multiday-rotation`、`import`、`gphotos`、`gdrive` 等模組）：
     ```bash
     npx wrangler dev --local --port 8787 --test-scheduled
     # 另一個終端機
     npm test
     ```
2. **檢查 Git 工作樹與 CI**：推送 PR／commit 到 `main` 時，`.github/workflows/photocollect-ci.yml` 會自動執行 `test:static`、正式與 staging 的 `wrangler deploy --dry-run`，以及本機全套 E2E 測試；亦可使用 `workflow_dispatch` 手動部署 `staging` 或 `production`。
3. **部署 Worker**（建議重大功能先部署 `--env staging` 驗證）：
   ```bash
   cd photoCollect && bash scripts/deploy.sh --env staging
   # 驗證無誤後再部署正式版：
   cd photoCollect && bash scripts/deploy.sh
   ```
4. **執行部署後 Smoke Test**（腳本已自動驗證 `/api/health` 與 `/api/auth/config`，功能面核對表見 §4.4）。
5. **Commit & Push 至 `main`**：讓 GitHub 原始碼、GitHub Pages 與線上 Worker 保持一致。

### 4.3 MV Studio 安裝包發佈 SOP

1. MV Studio 原始碼在 `photoCollect/mv-studio/`（與 Worker 同一個 Git 專案）。修改後先跑 `npm run test:mv`。
2. 由原始碼打包並更新下載頁檔案與校驗碼（版本號寫回 `mv-studio/VERSION`）：
   ```bash
   cd photoCollect
   bash scripts/build-mv-studio.sh <版本號，例如 1.5.1>
   ```
   （只有現成 zip 時仍可用 `bash scripts/build-download.sh <zip 路徑> <版本號>`。）
3. 確認 `public/download/latest.json` 的 `version`、`sha256`、`size` 正確無誤。
4. 執行 `bash scripts/deploy.sh` 部署 Worker，並驗證 `https://<網域>/download/` 顯示之版本與 SHA-256。
5. 將 `public/download/latest.json` 與 `memory-mv-studio.zip` 一併 commit 進 Git（避免程式碼與實際線上檔案脫節）。

### 4.4 部署後 Smoke Test 驗收清單

| 驗收項目 | 驗證方式 | 預期結果 |
|---|---|---|
| 服務健康度 | `curl -s https://<網域>/api/health`（`deploy.sh` 已自動檢查） | `{"ok":true,"version":"1","app_version":"1.12.0"}` |
| 登入設定 | `curl -s https://<網域>/api/auth/config` | 若已啟用 Google 登入，回傳正確 `google_client_id`（非 `null`） |
| 建立與上傳（圖片） | 開啟 `/` 用 Google 登入或 `CREATE_SECRET` 建測試活動 → 設為開放上傳 → 進 `/u/{code}` 傳 1 張照片 | `/api/u/{code}/info` 回 `is_open: true`，上傳成功、管理頁即時進度與縮圖可見 |
| 訪客模式 | `curl -s https://<網域>/api/plans`；用沒開通的 Google 帳號建一場訪客活動，連結雲端硬碟並存一份 | `guest.enabled: true`；上限由 100 變 300，雲端硬碟出現活動資料夾。驗收後在「安全」刪除照片釋放名額 |
| 影片雲端硬碟狀態 | 檢查 `/api/u/{code}/info` 欄位 `video` 與管理頁「全站影片雲端硬碟」狀態標籤 | `video: true`、管理頁顯示「已連結」與目標資料夾名稱 |
| 連結匯入能力 | 檢查 `/api/u/{code}/info` 欄位 `import` 與 `import_drive` | `import: true`；有設定 `GOOGLE_API_KEY` 時 `import_drive: true` |
| OG 分享預覽 | `curl -I https://<網域>/og/{code}` 與檢查 `https://<網域>/u/{code}` `<meta property="og:*">` | 回傳 `200` 圖片與動態替換後的活動標題／摘要；無效碼回通用預設內容 |
| 參與者相簿 | 管理頁開啟相簿 → 訪問 `/a/{album_code}` 並試投 1 票 | 可正常瀏覽縮圖、投票，若開啟 Google 相簿連結按鈕亦可顯示 |
| 下載頁與安裝包 | 開啟 `/download/` 並核對 `latest.json` | 版本號、檔案大小、SHA-256 正常載入且 `memory-mv-studio.zip` 可下載 |
| OAuth Callback 路由 | 在管理頁「Google 相簿」點「連結 Google 相簿」（可於授權畫面取消） | 能正確導向 Google 授權頁，未出現 `redirect_uri_mismatch` |
| 測試資料清理 | 驗收完成後於測試活動管理頁「安全與保存」執行「立即刪除所有照片」 | 上傳頁顯示已封存，不殘留測試檔案於 R2 與 Google Drive |

### 4.5 回滾與應急處理

- **程式碼／靜態資源快速回滾**：
  ```bash
  npx wrangler deployments list
  npx wrangler rollback <deployment-id>   # 或省略 ID 回滾至前一版
  ```
  > 注意：`wrangler rollback` 只回滾 Worker 程式與靜態資源，**不會還原 Secrets 或 R2 內的資料格式變更**。
- **Secrets 誤改或疑慮洩漏應急**：
  - 單純替換 `CREATE_SECRET` 或 `GOOGLE_API_KEY` 可立即生效，不影響既有活動。
  - 若更換 `SESSION_SECRET`，請通知所有目前有開啟自動同步或影片上傳的活動主辦者重新進行一次 Google 授權連結。
- **全站影片雲端硬碟失效（`gdrive_reconnect`）**：立即進入任一活動管理頁「準備中心 → 上傳設定與告知 → 全站影片雲端硬碟」重新點擊授權即可恢復全站影片上傳與讀取。

---

## 五、問題與缺漏改善追蹤（已處理與長期待辦）

以下追蹤原本盤點出的 **P0 / P1 / P2** 項目改善狀態與長期待辦：

### P0（安全與存取治理）

1. **✅ 全站影片雲端硬碟設定權限收緊（已完成短期修補）**
   - `src/gdrive.js` 已加入 `requireSiteAdmin`：修改全站 `site/gdrive.json`（`connect`、`PATCH`、`disconnect`）必須具備活動 `manager` 以上權限 **且**（Google 帳號列入 `SITE_ADMIN_EMAILS` 或提供合法 `X-Create-Secret`）；一般活動管理員僅能檢視（`can_manage: false`），寫入回 `403 site_admin_required`。
2. **⏳ 正式環境分散式 Rate Limiting（長期待辦，搭配 WAF）**
   - `src/upload.js` 的 `rate` Map 仍存在於單一 Worker isolate 記憶體中；`/api/create`、`/api/auth/google`、`/api/a/{code}/vote`、`/api/a/{code}/optout` 等公開寫入端點建議透過 Cloudflare Dashboard / Terraform 設定 WAF Rate Limiting 規則，或於 D1 遷移期補上分散式限流。

### P1（部署完整度、資料生命週期與維運能力）

3. **✅ 文件與部署腳本對齊（已完成短期修補）**
   - 已更新 `README.md`、`docs/API.md`（新增 §13 全站影片 Google 雲端硬碟合約）、`docs/ASSUMPTIONS.md`（修正 B13/C2 並補 L 系列）、`docs/DEPLOYMENT.md`。
   - `scripts/deploy.sh` 已補齊 `--env staging|production`、Git 髒狀態提醒、`npm run test:static` 預檢、`SITE_ADMIN_EMAILS` / `GOOGLE_DRIVE_CLIENT_*` 提示與部署後自動 `/api/health` + `/api/auth/config` Smoke Test。
4. **✅ `photoCollect` E2E CI workflow 與 Staging 環境（已完成短／中期修補）**
   - 已新增 `.github/workflows/photocollect-ci.yml`，PR 或 push 變更 `photoCollect/**` 時自動執行 `test:static`、`wrangler deploy --dry-run`（prod & staging）及完整 `npm test`；並支援 `workflow_dispatch` 手動部署。
   - `wrangler.toml` 已新增 `[env.staging]` 與 `[observability] enabled = true`。
5. **✅ R2 與外部資源生命週期清理缺漏（已完成短期修補）**
   - `src/stats.js` `purgePhotos` 已包含 `imports/`；`src/importer.js` 讀取過期 `imports/{aid}.json` 會立即刪除；`src/admin.js` `/purge` 與 `src/schedule.js` `runPurge` 皆刪除 `codes/a/` 並呼叫 `onEventPurged` 與 `onDriveEventPurged`。
   - `DEFAULT_NOTICE` 與管理頁已明示「雲端照片到期刪除、共用雲端硬碟影片保留需另行清理」。

### P2（可維護性、效能與長期架構）

6. **✅ `/api/health` 透傳版號、`scripts/build-download.sh` 路徑與單一來源驗證（已完成）**
   - `/api/health` 已回傳 `app_version: env.APP_VERSION || "dev"`；`build-download.sh` 已取消本機絕對路徑硬編碼，優先吃 `$1` / `MV_DIST_ZIP` / 相對路徑；`test/static-assets.test.mjs` 自動檢核 `wrangler.toml`、`[env.staging.vars]`、`package.json` 版號與 `sw.js` `SHELL`。
7. **✅ 前後端共用邏輯、大檔拆分與測試模組化（已完成中期工程標準化）**
   - 已抽出 `public/shared/schedule.js` 統一前後端流程表解析與日期格式（徹底消除 `ASSUMPTIONS.md` B13 差異）。
   - 已依職責拆分 `public/assets/upload*.js`、`src/oauth-common.js`（解除 `gdrive.js` ↔ `gphotos.js` 循環依賴）與 `test/*.test.mjs`。
8. **✅ Google Drive OAuth Client 解耦介面預留（長期切換方案見 [`PLAN-phase3-architecture.md`](PLAN-phase3-architecture.md)）**
   - `src/oauth-common.js`、`src/gdrive.js`、`src/index.js` 已支援 `GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET` + `/oauth/gdrive/callback`；後續只需在 GCP 建立專用 OAuth Client 並填入環境變數即可零改動分離 Restricted `drive` scope。
9. **⏳ 結構化索引與非同步匯出規模擴充（長期架構規劃見 [`PLAN-phase3-architecture.md`](PLAN-phase3-architecture.md)）**
   - 當活動規模與並發量成長時，規劃將 `events`、`photos` metadata、`votes`、`users`、`shares` 遷入 **Cloudflare D1**（取代 `loadVotes` 逐檔讀取與 R2 `stats` 軟上限），並以 **Cloudflare Queues** 取代 Cron 30 張上限與前端輪詢匯出 Google 相簿。

---

## 六、架構與開發流程優化進度（分階段 Roadmap）

| 階段 | 核心交付 | 狀態 | 參考位置 |
| --- | --- | --- | --- |
| **第一階段：短期 Quick Wins** | `SITE_ADMIN_EMAILS` 收緊全站 Drive 權限、`imports/` 與 `codes/a/` 清理、`[observability]`、`/api/health` 透傳 `app_version`、`photocollect-ci.yml`、`deploy.sh` smoke test、`build-download.sh` 除硬編碼 | **已完成** | `src/gdrive.js`、`src/schedule.js`、`.github/workflows/photocollect-ci.yml` |
| **第二階段：中期工程標準化** | `[env.staging]` 環境、前後端共用 `public/shared/schedule.js`（消除 B13）、拆分 `upload*.js` / `oauth-common.js` / `test/*.test.mjs`、自動化驗證 `sw.js SHELL` 與單一來源 | **已完成** | `public/shared/schedule.js`、`test/static-assets.test.mjs` |
| **第三階段：長期架構演進** | Cloudflare D1 Schema 與雙寫遷移、Cloudflare Queues 非同步 Google 相簿匯出、Restricted `drive` OAuth scope 完全解耦方案（已預留雙 Client 介面） | **設計完成（待排期導入）** | [`docs/PLAN-phase3-architecture.md`](PLAN-phase3-architecture.md) |

---

## 七、新功能開發與上線標準檢核表（Feature Definition of Done）

> 本檢核表可直接沿用於後續 PR Description 或發佈 Issue 逐項勾選；所有 `photoCollect` 新功能在設計、實作、合併與部署前皆須符合：

1. **合約與文件先行**
   - [ ] 已更新 [`docs/API.md`](API.md)（端點、請求／回應欄位、錯誤碼、角色權限與 R2／D1 生命週期）。
   - [ ] 已更新 [`docs/ASSUMPTIONS.md`](ASSUMPTIONS.md) 記錄設計假設與限制；重大架構變更已補充至 [`docs/PLAN-phase3-architecture.md`](PLAN-phase3-architecture.md) 或 [`docs/DEPLOYMENT.md`](DEPLOYMENT.md)。
   - [ ] 前後端共用之純邏輯（如日期、流程表解析、格式驗證）已收斂於 `public/shared/`，未在 `src/` 與 `public/assets/` 各自複製兩份實作。
2. **環境變數、設定檔與密鑰單一來源**
   - [ ] 非機密 `[vars]` 已同步加至 `wrangler.toml` 預設環境與 `[env.staging.vars]`；新版本號已同步 `package.json`、`wrangler.toml` 與 `[env.staging.vars]` 的 `APP_VERSION`。
   - [ ] 本機／CI 測試假值已補至 `.dev.vars.example`（嚴禁將 `DEV_MODE`、`DEV_TEST_JWKS`、`IMPORT_TEST_ORIGIN` 寫入 `wrangler.toml`）。
   - [ ] 新增之 Secrets 或全站管理員變數已於 `scripts/deploy.sh` 預檢提示與 `docs/DEPLOYMENT.md` §2.1 補齊。
   - [ ] 若涉及 Google Cloud（新 API、OAuth scope 或 Redirect URI，如 `/oauth/gdrive/callback`），已同步更新正式與 staging GCP OAuth Client 設定。
3. **權限、安全與防護**
   - [ ] 管理與敏感 API 已透過 `requireRole` 正確區分 `viewer` / `manager` / `owner`；**凡涉及全站共享資源（如 `site/gdrive.json`）的寫入操作，必須額外經過全站管理員驗證（`SITE_ADMIN_EMAILS` 或 `X-Create-Secret`）**。
   - [ ] 依賴 Cookie Session 的寫入操作已走 `assertSameOrigin` CSRF 檢查；跨模組禁止引入循環依賴（如 `gdrive.js` 不得反向 import `gphotos.js`）。
   - [ ] 新引用外部網域時，已同步檢視並更新 `src/util.js` 的 `CSP` / `LOGIN_CSP`。
   - [ ] 所有使用者輸入欄位（特別是會進入 `manifest` 給 AI 讀取的欄位）已進行控制字元淨化與長度裁切；新增公開寫入端點已納入限流或 Cloudflare WAF 防護。
4. **儲存與資料生命週期**
   - [ ] 新增任何 R2 key prefix 或外部映射，已同時納入 `purgePhotos`（手動 `/purge`）與 `runPurge`（每日排程），確保封存／到期後不殘留孤兒資料與授權 token。
   - [ ] 並發寫入的 R2 JSON 已透過 `store.js` `updateJson`（etag 樂觀鎖）處理衝突；舊活動缺少新欄位時，`getConfig` / `normalize*` 可向後相容自動補預設值。
5. **前端模組、PWA 與入口頁**
   - [ ] 若修改或新增 `upload.html` 直接／遞迴載入的靜態資源，已同步更新 `public/sw.js` 的 `SHELL` 清單並遞增 `CACHE` 版本號。
   - [ ] 若調整正式網址或 PWA metadata，已同步確認 `photoCollect/index.html` 與 `photoCollect/manifest.webmanifest` 一致。
6. **自動化測試與環境驗證**
   - [ ] 已執行 `npm run test:static` 驗證 `sw.js` `SHELL`、全 JS 語法、無循環依賴與單一來源規範全數通過。
   - [ ] 已於對應領域測試檔（`test/*.test.mjs`）補齊正向流程、權限邊界（包含 `403`）、錯誤碼與清理測試，且 `npm run test:unit` 與本機 `npm test` 全數通過。
   - [ ] 已通過 `npx wrangler deploy --dry-run` 與 `npx wrangler deploy --env staging --dry-run`（或 GitHub Actions `photocollect-ci.yml` 綠燈）。
7. **上線發佈與 Smoke Test**
   - [ ] 重大／外部整合變更已先執行 `bash scripts/deploy.sh --env staging` 上 staging 實測，再執行 `bash scripts/deploy.sh` 部署正式版，並確認部署後 `/api/health`、`app_version` 與 `/api/auth/config` Smoke Test 通過。
   - [ ] 若更新 MV Studio 安裝包，已透過 `scripts/build-mv-studio.sh` 由 `mv-studio/` 打包並更新 `latest.json`（`mv-studio/` 原始碼與 `public/download/` 同一個 commit） 並將完整變更 commit / push 至 `main`，確保 GitHub Pages 與 Worker 同步。
