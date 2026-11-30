# 雲端收照片（photoCollect / `mv-photo-collect`）正式版部署與優化指南

本文件彙整 `photoCollect`（v1.7.1）正式環境部署所需的所有基礎設施、環境變數、外部服務設定、儲存生命週期與驗收 SOP，並依程式碼實況盤點現有缺漏，提出分階段的架構與開發流程優化建議，讓後續新功能開發與上線更有效且一致。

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
| `/oauth/gphotos/callback` | Google OAuth 2.0 回呼端點 | **同時處理** Google 相簿匯出與全站影片 Google 雲端硬碟（以 `state.e === '_gdrive'` 區分） |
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
| `IMPORT_TZ_OFFSET_MIN` | `[vars]` | 選填 | 程式預設 `480`（UTC+8） | `src/importer.js`（`localIsoFromMs` 將相簿與影片時間轉為當地時間） | 海外跨時區活動若不調整，自動歸類環節會依 UTC+8 計算 |
| `APP_VERSION` | `[vars]` | 資訊欄位 | `"1.7.1"` | 目前 `src/` **尚未讀取**（`/api/health` 仍硬編碼回傳 `version: "1"`） | 僅作為 `wrangler.toml` 版本標記 |
| `DEV_MODE`、`DEV_TEST_JWKS`、`IMPORT_TEST_ORIGIN` | **僅限本機 `.dev.vars`** | **正式環境嚴禁設定** | `.dev.vars.example` | `src/auth-google.js`、`src/importer.js`、`src/gdrive.js` | `test/fixtures/test-jwk-private.json` 已進版控；正式環境絕不可設定，以免開發測試通道外洩 |

### 2.2 Google Cloud Platform（GCP）設定矩陣

正式環境若有啟用對應功能，必須在同一個 Google Cloud 專案完成以下設定：

| 功能模組 | GCP 啟用 API | OAuth Consent Screen 與範圍（Scopes） | 憑證設定（Credentials） | 部署後人工步驟 |
|---|---|---|---|---|
| **Google 帳號登入**（GIS） | （基本 OIDC 不需額外 API） | 外部（External），填寫應用程式名稱與聯絡信箱；發布狀態設為 **「正式版（Production）」** | OAuth 2.0 用戶端 ID（網頁應用程式）：**已授權的 JavaScript 來源**填入 `https://mv-photo-collect.ikt-checkin.workers.dev` 及所有自訂網域 | 無 |
| **匯出到 Google 相簿** | **Photos Library API** | 資料存取新增敏感範圍：`.../auth/photoslibrary.appendonly`、`.../auth/photoslibrary.readonly.appcreateddata`。<br>⚠️ **不可停在「測試中」**（測試模式 refresh token 7 天過期） | 同一個 OAuth 用戶端：**已授權的重新導向 URI** 新增 `https://<你的網域>/oauth/gphotos/callback` | 各活動主辦者在管理頁「Google 相簿」分頁自行點擊連結 |
| **全站影片直傳 Google 雲端硬碟** | **Google Drive API** | 範圍：`openid`、`email`、`https://www.googleapis.com/auth/drive`（**屬於 Google Restricted 限制級範圍**） | 共用同一個 OAuth 用戶端與 `/oauth/gphotos/callback` | ⚠️ **首次部署後必須人工授權**：以管理碼或擁有者身分進入任一活動管理頁 → **準備中心 → 上傳設定與告知 → 全站影片雲端硬碟**，點「連結 Google 帳號」完成授權並確認目標共用雲端硬碟／資料夾權限 |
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
| `events/{id}/gphotos.json` | `gphotos.js` | 加密的 Google 相簿 refresh token、相簿 ID、已同步清單 | `runPurge` 呼叫 `onEventPurged` 撤銷授權並刪除 | ⚠️ 手動 `/purge` 未呼叫 `onEventPurged`（待到期排程才清） |
| `events/{id}/imports/{aid}.json` | `importer.js` | 連結匯入清單快取（程式內設 TTL 24 小時） | 目前讀取過期回 `410` 但**不刪除檔案** | ⚠️ `purgePhotos` 與 `runPurge` **未刪除** `imports/` 物件，會永久累積 |
| `codes/u/{upload_code}` | `router.js`, `admin.js`, `schedule.js` | 上傳碼 → `event_id` 索引 | 換碼時刪除舊索引；`runPurge` 刪除 | 手動 `/purge` 刻意保留索引讓上傳頁顯示「已封存」 |
| `codes/a/{album_code}` | `admin.js`, `album.js` | 相簿碼 → `event_id` 索引 | 換相簿碼時刪除舊索引 | ⚠️ `runPurge` **未刪除**過期活動的 `codes/a/` 索引 |
| `gphotos/auto/{id}` | `gphotos.js` | 開啟每小時自動同步的活動索引 | 關閉自動同步或 `runPurge` 刪除 | — |
| `users/{sub}.json` | `account.js` | Google 使用者資料、`can_create`、擁有活動、上傳歷史（≤100 筆） | 永久保留；`/api/me` 會順手清理已不存在的活動索引 | — |
| `shares/{sha256(email)}.json` | `account.js` | 分享給該 Email 的活動索引 | 移除成員或 `/api/me` 順手清理 | — |
| `site/gdrive.json` | `gdrive.js` | 全站影片雲端硬碟加密 refresh token、`root_folder_id`、`event_folders` | 永久保留 | ⚠️ 活動封存／刪除後未清除 `event_folders[id]` 映射 |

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
  - [ ] 將 `GOOGLE_CLIENT_ID` 與預設 `GOOGLE_DRIVE_FOLDER_ID` 寫入 `wrangler.toml` `[vars]`。
- [ ] **確認部署檔案**：確認正式環境沒有 `.dev.vars` 被誤 deploy（Wrangler deploy 不會上傳 `.dev.vars`，但仍須確認 `wrangler.toml` 未含 `DEV_MODE`、`DEV_TEST_JWKS`、`IMPORT_TEST_ORIGIN`）。
- [ ] **執行部署腳本**：在 `photoCollect/` 執行 `bash scripts/deploy.sh`：
  - 自動建立 R2 bucket `mv-photo-collect`。
  - 互動式設定 `CREATE_SECRET` 與 `SESSION_SECRET`（≥ 32 字元）。
  - 提示檢查 `GOOGLE_API_KEY` 與 `GOOGLE_CLIENT_SECRET`（請先執行 `npx wrangler secret put GOOGLE_API_KEY` 及 `npx wrangler secret put GOOGLE_CLIENT_SECRET` 後再跑或重跑 `deploy.sh`）。
  - 完成 `npx wrangler deploy`。
- [ ] **Cloudflare 後台安全設定**：為 `/api/*` 建立 WAF Rate Limiting 規則；若使用自訂網域，於 Worker → Settings → Domains 綁定並同步回 GCP 與 `photoCollect/index.html`、`photoCollect/manifest.webmanifest`。
- [ ] **（重要）部署後手動授權全站影片雲端硬碟**：開啟任意活動管理頁 → `準備中心` → `上傳設定與告知` → `全站影片雲端硬碟`，確認目標資料夾 ID 後點選「連結 Google 帳號」完成 OAuth 授權（此步驟若未做，所有活動的影片直傳與 Drive 影片匯入皆會回 `503 gdrive_not_connected`）。
- [ ] **同步 GitHub Pages**：將更新後的檔案推送至 `main` 分支，確認 `.github/workflows/deploy.yml` 成功執行並更新 `/photoCollect/` 入口頁與 `appHub/apps.json`。

### 4.2 日常功能更新部署 SOP

1. **開發與測試**：
   - 若修改了與上傳頁相關的靜態檔（`public/upload.html`、`public/assets/upload*.js`、`base.css`、`upload.css`、`auth.js`、`days.js` 等），**必須同步遞增 `public/sw.js` 的 `CACHE` 名稱**（目前為 `mv-upload-v6`）；若有新增靜態資源也須加入 `SHELL` 陣列。
   - 若發佈新版本，同步更新 `wrangler.toml` 的 `APP_VERSION` 與 `package.json` 的 `version`。
   - 確認 `.dev.vars` 存在後（`cp .dev.vars.example .dev.vars`），於兩個終端機執行本機端對端測試（共 435+ 項測試）：
     ```bash
     npx wrangler dev --local --port 8787 --test-scheduled
     # 另一個終端機
     npm test
     ```
2. **檢查 Git 工作樹**：確認沒有未預期的變更或未提交的安裝包（例如目前工作目錄尚有未提交的 `public/download/latest.json` 1.4.5 與 `memory-mv-studio.zip`）。
3. **部署 Worker**：
   ```bash
   cd photoCollect && bash scripts/deploy.sh
   ```
4. **執行部署後 Smoke Test**（見 §4.4）。
5. **Commit & Push 至 `main`**：讓 GitHub 原始碼與 GitHub Pages 與線上 Worker 保持一致。

### 4.3 MV Studio 安裝包發佈 SOP

1. 由 MV Studio 打包產出新版 `memory-mv-studio.zip`。
2. 執行打包腳本更新下載頁檔案與校驗碼：
   ```bash
   cd photoCollect
   bash scripts/build-download.sh <memory-mv-studio.zip 路徑> <版本號，例如 1.4.5>
   ```
3. 確認 `public/download/latest.json` 的 `version`、`sha256`、`size` 正確無誤。
4. 執行 `bash scripts/deploy.sh` 部署 Worker，並驗證 `https://<網域>/download/` 顯示之版本與 SHA-256。
5. 將 `public/download/latest.json` 與 `memory-mv-studio.zip` 一併 commit 進 Git（避免程式碼與實際線上檔案脫節）。

### 4.4 部署後 Smoke Test 驗收清單

| 驗收項目 | 驗證方式 | 預期結果 |
|---|---|---|
| 服務健康度 | `curl -s https://<網域>/api/health` | `{"ok":true,"version":"1"}` |
| 登入設定 | `curl -s https://<網域>/api/auth/config` | 若已啟用 Google 登入，回傳正確 `google_client_id`（非 `null`） |
| 建立與上傳（圖片） | 開啟 `/` 用 Google 登入或 `CREATE_SECRET` 建測試活動 → 設為開放上傳 → 進 `/u/{code}` 傳 1 張照片 | `/api/u/{code}/info` 回 `is_open: true`，上傳成功、管理頁即時進度與縮圖可見 |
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

## 五、現況盤點：已發現的部署、安全與維運缺漏

以下缺漏皆已從目前程式碼與設定檔確認，依風險與影響分為 **P0 / P1 / P2**：

### P0（安全與存取治理，建議優先修補）

1. **全站影片雲端硬碟設定權限過寬（`src/gdrive.js` L228、L319、L346）**
   - `POST /api/admin/{id}/gdrive/connect`、`PATCH /api/admin/{id}/gdrive`（修改全站 `root_folder_id`）與 `POST /api/admin/{id}/gdrive/disconnect` 目前僅檢查 `requireRole(env, req, id, 'manager')`。
   - **風險**：全站共用同一份 `site/gdrive.json`。任何被邀請擔任「單一活動協作管理員（manager）」的使用者，都可以變更全站影片存放資料夾，甚至中斷全站 Google 雲端硬碟連結，影響其他所有活動的影片上傳與播放。
2. **正式環境缺乏分散式 Rate Limiting**
   - `src/upload.js` 的 `rate` Map 僅存在於單一 Worker isolate 記憶體中，多節點下容易被繞過；且 `/api/create`、`/api/auth/google`、`/api/a/{code}/vote`、`/api/a/{code}/optout` 等公開寫入端點並未納入程式級限流，目前完全依賴尚未自動化部署的 Cloudflare Dashboard WAF 規則。

### P1（部署完整度、資料生命週期與維運 blind spot）

3. **文件與部署腳本落後於 v1.7.1 實作**
   - `README.md` 仍殘留舊目錄名稱 `cd cloud`、未記錄全站影片 Google Drive（需 Drive API、`.../auth/drive` 範圍、`GOOGLE_DRIVE_FOLDER_ID` 與**部署後手動授權**）、`GOOGLE_API_KEY`、`/a/{code}`、`/u/{code}/mine` 及對應測試與檔案結構。
   - `scripts/deploy.sh` 未檢查 `GOOGLE_DRIVE_FOLDER_ID`、未提供部署前 `npm test` 檢查、未檢查 Git 工作樹狀態，也未執行部署後 smoke test。
   - `docs/API.md` 尚未完整記錄 `/api/u/{code}/video/*` 與 `/api/admin/{id}/gdrive*` 合約。
4. **雙邊部署易脫節，且缺乏 CI 自動化測試**
   - GitHub Actions（`.github/workflows/deploy.yml`）只部署 GitHub Pages，不執行 `photoCollect` 的 `test/e2e.mjs`，也不會同步部署 Cloudflare Worker。
   - 目前 Git 工作目錄已有未提交的 `public/download/latest.json`（1.4.3 → 1.4.5）與 `public/download/memory-mv-studio.zip` 變更，容易發生「本機已部署線上、但 repo 還是舊版」或反之的情況。
5. **R2 與外部資源生命週期清理缺漏**
   - `events/{id}/imports/{aid}.json` 過期 24 小時後從未被刪除，`runPurge` / `purgePhotos` 也未清除 `imports/` 前綴。
   - `runPurge` 僅刪除 `codes/u/{upload_code}`，**未刪除 `codes/a/{album_code}`**。
   - 手動 `/purge` 不會像排程一樣呼叫 `onEventPurged(env, id)` 撤銷 `gphotos` token。
   - 活動封存／刪除後未清除 `site/gdrive.json` 內的 `event_folders[id]`，且影片實際留存在全站 Google 雲端硬碟中——目前預設告知文字寫「將於 `{delete_date}` 自動刪除」，對「影片是否隨活動刪除」與實際行為存在認知落差。
6. **缺乏 Staging 隔離環境與 Worker 可觀測性設定**
   - `wrangler.toml` 只有單一預設生產環境，且未開啟 `[observability] enabled = true`，線上錯誤僅能靠即時 `wrangler tail` 查看，缺乏歷史日誌留存。

### P2（可維護性、效能與擴充性）

7. **版本號與快取版本分散斷裂**
   - `wrangler.toml` 設 `APP_VERSION = "1.7.1"`，但後端未讀取；`/api/health` 硬編碼 `version: "1"`；`public/sw.js` `CACHE = 'mv-upload-v6'` 需人工記得更新；`latest.json` 版本號則是 MV Studio（`1.4.5`），容易混淆。
8. **`scripts/build-download.sh` 與二進位版控耦合**
   - 腳本第 7 行硬編碼本機絕對路徑 `/Users/dreamgen/StudioProjects/MV/dist/memory-mv-studio.zip`，且每次更新都將 ~250 KB 的二進位 zip 提交進 Git 歷史。
9. **Google Drive OAuth 與一般登入／Google 相簿共用 Client**
   - 全站影片功能引入 `https://www.googleapis.com/auth/drive`（Restricted scope），與一般登入及 Google 相簿綁在同一個 `GOOGLE_CLIENT_ID` 上，若未來需要進行 Google OAuth 驗證（突破 100 位使用者限制），Restricted scope 會大幅提高安全審查門檻與費用。
10. **R2 掃描式統計的擴充瓶頸**
    - `album.js` 的 `loadVotes` 會逐一 `get` 每位投票者的 JSON；`stats.js` 依賴 `R2.list()` 加 30 秒 isolate 記憶體快取；`upload.js` 以此計數控制 `max_photos` 軟上限。當單場活動投票者上千人或高併發寫入時，容易觸及 Worker 子請求上限或延遲升高。

---

## 六、架構與開發流程優化建議（分階段 Roadmap）

### 第一階段：短期 Quick Wins（1–2 週內，立即降低部署風險與安全隱患）

1. **收緊全站影片雲端硬碟管理權限**
   - 在 `wrangler.toml` 新增 `SITE_ADMIN_EMAILS`（或驗證 `X-Create-Secret`／指定全站管理者帳號），讓 `src/gdrive.js` 的 `connect`、`patch`、`disconnect` 僅限全站管理員操作，一般活動 `manager` 僅能檢視狀態。
2. **補齊 R2 生命週期清理與政策一致性**
   - 在 `src/stats.js` `purgePhotos` 納入 `imports/` 前綴與過期 `imports/*.json` 清除；在 `src/schedule.js` `runPurge` 一併刪除 `codes/a/{cfg.album.code}` 與 `site/gdrive.json` 的 `event_folders[id]`。
   - 在活動告知文案與管理頁明確說明「影片存放於主辦單位共用雲端硬碟，活動到期時預設保留或需另行清理」（或實作到期時決定是否搬移／刪除 Drive 檔案）。
3. **開啟可觀測性與透通版本號**
   - 於 `wrangler.toml` 加入 `[observability]\nenabled = true`，保留線上錯誤與排程日誌。
   - 讓 `/api/health` 回傳 `{ ok: true, version: "1", app_version: env.APP_VERSION || "dev" }`（維持向後相容）。
4. **強化 `scripts/deploy.sh` 與建立 CI 自動測試**
   - 在 `.github/workflows/` 新增 `photocollect-ci.yml`：當 PR 或 push 修改 `photoCollect/**` 時，自動執行 `npm ci`、啟動 `wrangler dev --local --port 8787 --test-scheduled` 並跑完 `npm test`（`test/e2e.mjs`）；可進一步加上手動觸發（`workflow_dispatch`）或 tag 發佈的 Worker 部署流程（使用 `CLOUDFLARE_API_TOKEN`）。
   - 在 `scripts/deploy.sh` 增加：檢查 `git status` 提醒未提交變更、檢查 `GOOGLE_DRIVE_FOLDER_ID`、部署後自動呼叫 `/api/health` 與 `/api/auth/config` 完成基礎驗收。
5. **消除個人本機路徑與補齊文件**
   - 將 `scripts/build-download.sh` 的預設路徑改為優先讀取環境變數 `MV_DIST_ZIP` 或相對路徑 `../../MV/dist/memory-mv-studio.zip`。
   - 同步更新 `README.md` 與 `docs/API.md`，補上影片上傳、`gdrive` API 與最新路徑。

### 第二階段：中期工程標準化（讓後續新功能開發更有效且一致）

1. **建立獨立 `staging` 環境（`wrangler.toml` `[env.staging]`）**
   - 定義 `mv-photo-collect-staging` Worker、獨立 R2 bucket `mv-photo-collect-staging`、獨立測試 Secrets 與 GCP 測試 OAuth Client。所有牽涉真實 Google OAuth、LINE 卡片預覽、Service Worker 或 Cron 的新功能，先上 staging 驗證再部署正式版。
2. **建立前後端共用邏輯層（零建置也能共享 ES Modules）**
   - 目前流程表解析與日期格式分別寫在後端 `src/config.js` 與前端 `public/assets/admin-common.js`（已記錄 `ASSUMPTIONS.md` B13 微幅差異）。
   - 建議將純函式邏輯（`parseSchedule`、`parseDayHeader`、`dateRangeText`、`taipeiMD`、錯誤碼常數）抽成可共用的無依賴 ES Module（放在 `public/shared/` 並由 `src/` 直接 import，讓 Worker 與瀏覽器讀同一份程式），徹底消除前後端規格漂移。
3. **模組化拆分大型檔案與測試套件**
   - **前端**：將目前達 **1,377 行** 的 `public/assets/upload.js` 依職責拆分為 `upload-core.js`、`upload-queue.js`（IndexedDB 續傳）、`upload-video.js`、`upload-import.js`、`upload-tags.js`。
   - **後端**：將 `src/gdrive.js`（818 行）與 `src/gphotos.js`（625 行）共用的 OAuth state 簽章、token 加解密、nonce cookie、redirect helper 抽成 `src/oauth-common.js`，解除兩者互相引用與重複實作。
   - **測試**：將 **2,855 行** 的 `test/e2e.mjs` 拆分為共用 helper 與按領域分檔（`auth.test.mjs`、`upload.test.mjs`、`album.test.mjs`、`rotation.test.mjs`、`import.test.mjs`、`gphotos.test.mjs`、`gdrive.test.mjs`），支援單獨快速執行單一模組測試，同時保持 `npm test` 一鍵全跑。
4. **自動化驗證 PWA Service Worker 與靜態資源一致性**
   - 在測試中加入靜態資產檢查：自動驗證 `public/sw.js` 的 `SHELL` 清單每個檔案都存在於 `public/`，且所有 HTML 頁面（`upload.html`、`mine.html`、`album.html`、`admin.html`）引用的模組路徑無漏列於快取策略中。
5. **設定單一來源（Single Source of Truth）**
   - 建立輕量檢查腳本（可納入 `npm test`），確認 `package.json`、`wrangler.toml` 的版號一致，以及 `photoCollect/index.html`、`photoCollect/manifest.webmanifest` 指向正確的正式網域。

### 第三階段：長期架構演進（支撐高併發與多活動規模）

1. **導入 Cloudflare D1 作為結構化索引層**
   - 保留 R2 存放照片與縮圖二進位檔，將 `events`、`photos` metadata、`votes`、`users`、`shares`、`imports` 索引遷入 D1 SQLite：
     - 消除 `loadVotes` 逐檔讀取與 `loadPhotos` 全量 `R2.list()` 掃描瓶頸。
     - 將 `max_photos` 改為原子計數或交易約束，取代目前 30 秒快取的軟上限。
     - 以資料庫交易取代多數 R2 JSON 樂觀鎖重試衝突。
2. **導入 Cloudflare Queues 非同步匯出**
   - 以 Queue 取代目前管理頁前端迴圈呼叫 `/api/admin/{id}/gphotos/sync` 與 Cron 每次 30 張上限，讓上千張活動照片可在背景可靠分批匯出與自動退避重試。
3. **解耦 OAuth Client 與權限最小化**
   - 評估將全站影片 Google Drive 獨立為專屬 OAuth Client，或於 Google Workspace 環境改用 Service Account 操作 Shared Drive，避免因 Restricted `drive` scope 影響一般 Google 登入與 Google 相簿功能的 GCP 送審流程。

---

## 七、新功能開發與上線標準檢核表（Feature Definition of Done）

後續任何新功能在設計、實作與部署前，請依此檢核表逐項確認：

1. **合約與文件先行**
   - [ ] 是否已更新 `docs/API.md`（路由、欄位、錯誤碼、權限）與 `docs/ASSUMPTIONS.md`？
   - [ ] 若為前後端共用規則（如日期、流程表、驗證限制），是否共用同一份純函式或已驗證完全一致？
2. **環境變數與外部設定**
   - [ ] 新增的環境變數／Secret 是否已加入 `wrangler.toml`（非機密）或 `.dev.vars.example`（測試假值）？
   - [ ] `scripts/deploy.sh` 與 `docs/DEPLOYMENT.md` 是否已補上檢查與設定說明？
   - [ ] 測試專用變數是否嚴格受限於 `DEV_MODE === '1'` 且僅用於本機？
   - [ ] 若涉及 Google Cloud（新 API、新 OAuth scope、新 Redirect URI），是否已記錄並套用到正式 GCP 專案？
3. **權限、安全與防護**
   - [ ] 管理 API 是否透過 `requireRole` 正確區分 `viewer` / `manager` / `owner`（或全站管理員）？
   - [ ] Cookie 寫入操作是否走 `assertSameOrigin` CSRF 檢查？
   - [ ] 新引用外部網域（圖片、字型、Script、Frame、API）時，是否已同步調整 `src/util.js` 的 `CSP` / `LOGIN_CSP`？
   - [ ] 使用者輸入（特別是會進入 `manifest` 給 AI 讀取的欄位）是否經過控制字元淨化與長度裁切？
   - [ ] 新公開寫入端點是否納入限流考量（程式與 Cloudflare WAF）？
4. **儲存與資料生命週期**
   - [ ] 新增的 R2 key prefix 是否已納入 `purgePhotos`（手動刪除）與 `runPurge`（到期排程）清理？
   - [ ] 若為並發寫入的 JSON 檔，是否使用 `store.js` `updateJson`（etag 樂觀鎖）處理衝突？
   - [ ] 既有活動缺少新欄位時，`getConfig` / `normalize*` 是否能向後相容自動補預設值？
5. **前端、PWA 與入口頁**
   - [ ] 若修改或新增 `upload.html` 載入的資源，是否已更新 `public/sw.js` 的 `SHELL` 與 `CACHE` 版本？
   - [ ] 若變更正式網域或 PWA metadata，是否已同步檢查 `photoCollect/index.html`、`photoCollect/manifest.webmanifest`？
6. **測試與驗收**
   - [ ] 是否已在 `test/e2e.mjs`（或對應測試模組）補上正常流程、權限邊界、錯誤碼與併發／清理測試？
   - [ ] 本機 `npm test` 是否全數通過？是否已於 Staging（或部署後 Smoke Test）驗證？
7. **雙邊發佈同步**
   - [ ] 是否已執行 `bash scripts/deploy.sh` 更新 Cloudflare Worker？
   - [ ] 是否已將所有變更（含 `latest.json` 與安裝包若更新）commit 並 push 至 `main` 同步 GitHub Pages？
