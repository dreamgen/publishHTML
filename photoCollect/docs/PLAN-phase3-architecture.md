# Phase 3 長期架構演進與遷移設計（D1 / Queues / Drive OAuth 解耦）

本文件規劃 `photoCollect` 在完成短期（權限收緊、R2 生命週期清理、Observability、CI/Smoke test）與中期（`staging` 環境、前後端共用 `public/shared/schedule.js`、模組拆分、靜態與 SW 快取自動化驗證）後的長期演進路徑。

---

## 一、現況瓶頸總覽

| 面向 | 現況（R2-only） | 長期目標架構 |
| --- | --- | --- |
| 結構化索引與投票 | `config.json`、`stats.json`、`votes/{id}.json` 整包讀寫 R2，無交易鎖定；高並發上傳或投票依賴 `stats` 重建機制與軟限制誤差 | **Cloudflare D1** 儲存活動、成員、照片索引、投票、使用者與分享紀錄，支援 SQL 交易與原子更新；**R2 專注二進位原圖、縮圖與匯入暫存** |
| Google 相簿匯出排程 | Cron (`47 * * * *`) 逐站順序執行，每輪上限 30 張；單張 429/逾時會阻塞同批其他活動；大活動同步進度前端需自行輪詢 | **Cloudflare Queues** (`gphotos-sync`) 非同步派送與批次重試，搭配 DLQ 隔離永久失敗項目與獨立速率退避 |
| 全站 Google 雲端硬碟 OAuth | 預設可共用 Google Photos OAuth Client，使同一同意畫面同時列出 `photoslibrary` 與 Restricted `drive` scope，增加審核與使用者授權風險 | **專用 OAuth Client (`GOOGLE_DRIVE_CLIENT_ID`) 解耦**（已完成後端介面預留）或改用 **Workspace Service Account + Shared Drive**，讓一般使用者授權畫面零 `drive` scope |

---

## 二、Cloudflare D1：結構化索引與投票遷移

### 2.1 Wrangler 綁定預留

在 `wrangler.toml` 加入 D1 綁定（`production` 與 `[env.staging]` 使用獨立資料庫）：

```toml
[[d1_databases]]
binding = "DB"
database_name = "mv-photo-collect-db"
database_id = "<PROD_D1_ID>"

[[env.staging.d1_databases]]
binding = "DB"
database_name = "mv-photo-collect-staging-db"
database_id = "<STAGING_D1_ID>"
```

### 2.2 建議資料表 Schema（DDL）

```sql
CREATE TABLE IF NOT EXISTS events (
  id              TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  upload_code     TEXT NOT NULL UNIQUE,
  admin_code      TEXT NOT NULL,
  owner_sub       TEXT,
  start_date      TEXT,
  days            INTEGER NOT NULL DEFAULT 1,
  max_photos      INTEGER NOT NULL DEFAULT 3000,
  accepting       INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  deleted_at      TEXT,
  config_json     TEXT NOT NULL -- 保留 schedule / teams / members / notice 等彈性欄位
);

CREATE TABLE IF NOT EXISTS photos (
  id              TEXT PRIMARY KEY, -- `${event_id}:${hash}` 或 (event_id, hash) 複合主鍵
  event_id        TEXT NOT NULL,
  hash            TEXT NOT NULL,
  ext             TEXT NOT NULL,
  size            INTEGER NOT NULL DEFAULT 0,
  uploader_hash   TEXT NOT NULL,
  team            TEXT,
  segment         TEXT,
  day             INTEGER,
  taken_at        TEXT,
  uploaded_at     TEXT NOT NULL,
  excluded        INTEGER NOT NULL DEFAULT 0,
  removed_at      TEXT,
  drive_file_id   TEXT,
  gphotos_id      TEXT,
  gphotos_tries   INTEGER NOT NULL DEFAULT 0,
  UNIQUE(event_id, hash),
  FOREIGN KEY(event_id) REFERENCES events(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_photos_event_active ON photos(event_id, excluded, removed_at, uploaded_at);
CREATE INDEX IF NOT EXISTS idx_photos_event_uploader ON photos(event_id, uploader_hash, removed_at);

CREATE TABLE IF NOT EXISTS votes (
  event_id        TEXT NOT NULL,
  photo_hash      TEXT NOT NULL,
  voter_key       TEXT NOT NULL, -- `u:${sub}` 或匿名雜湊
  created_at      TEXT NOT NULL,
  PRIMARY KEY(event_id, photo_hash, voter_key)
);
CREATE INDEX IF NOT EXISTS idx_votes_photo ON votes(event_id, photo_hash);

CREATE TABLE IF NOT EXISTS users (
  sub             TEXT PRIMARY KEY,
  email           TEXT,
  name            TEXT,
  picture         TEXT,
  role            TEXT NOT NULL DEFAULT 'user',
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS event_shares (
  event_id        TEXT NOT NULL,
  user_sub        TEXT NOT NULL,
  album_code      TEXT NOT NULL,
  first_viewed_at TEXT NOT NULL,
  PRIMARY KEY(event_id, user_sub)
);
```

### 2.3 原子性上限檢查與無鎖投票

1. **上傳數量原子檢查（消除 R2 `stats` 競態誤差）**：
   - 使用 D1 條件寫入或 `BATCH`：
     ```sql
     INSERT INTO photos (id, event_id, hash, ext, size, uploader_hash, team, segment, day, taken_at, uploaded_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM photos WHERE event_id = ? AND removed_at IS NULL)
         < (SELECT max_photos FROM events WHERE id = ?);
     ```
   - `meta.changes === 0` 時再判斷是否因 `hash` 重複（回傳既有照片去重結果）或已達 `max_photos`（回傳 `409 limit_reached`）。
2. **相簿按讚投票（取代整包讀寫 `votes/{id}.json`）**：
   - 新增投票：`INSERT OR IGNORE INTO votes ...`
   - 取消投票：`DELETE FROM votes WHERE event_id = ? AND photo_hash = ? AND voter_key = ?`
   - 計數查詢：`SELECT photo_hash, COUNT(*) AS cnt FROM votes WHERE event_id = ? GROUP BY photo_hash`

### 2.4 漸進式零停機遷移步驟（Dual-Write → Backfill → Cutover）

1. **Phase 3A（建表與雙寫）**：建立 D1 migrations；Worker 在所有寫入端（建立活動、上傳照片、標記排除/移除、投票）先寫 D1、再寫既有 R2 JSON，寫入失敗記錄於 Cloudflare Logs（已透過 `[observability]` 啟用）。
2. **Phase 3B（歷史資料回填）**：執行一次性 `/api/admin/migrate/backfill`（或本機 `wrangler d1 execute` 匯入腳本），掃描 R2 `events/*/config.json`、`stats.json`、`votes/*.json` 冪等寫入 D1，並比對 `COUNT(*)` 與 R2 清單筆數。
3. **Phase 3C（切換讀取來源與移除 JSON 索引）**：讀路徑改由 D1 查詢（保留 feature flag `USE_D1_READS=1` 便於回退）；穩定兩週後停止寫入 `stats.json` / `votes/{id}.json`，僅保留 R2 `p/`、`t/`、`og.*` 與短效 `imports/`。

---

## 三、Cloudflare Queues：非同步 Google 相簿匯出

### 3.1 為什麼需要 Queues

目前 `src/schedule.js` 在 `47 * * * *` Cron 中順序呼叫 Google Photos API，每輪上限 30 張（每活動 10 張）。當多個大型活動同時累積上千張照片、或遇到 Google API `429 RATE_LIMIT_EXCEEDED` 時，Cron CPU/牆鐘時間限制與無狀態退避容易造成同步延遲。

> 注意：Cloudflare Queues 需要 Workers Paid 方案；在遷移前可先維持現行 Cron 批次。

### 3.2 Queue 拓撲設計

```toml
[[queues.producers]]
binding = "GPHOTOS_QUEUE"
queue = "mv-gphotos-sync"

[[queues.consumers]]
queue = "mv-gphotos-sync"
max_batch_size = 5
max_batch_timeout = 10
max_retries = 5
dead_letter_queue = "mv-gphotos-dlq"
```

1. **Producer（觸發點）**：
   - Cron (`47 * * * *`) 掃描 `gphotos/auto/{event_id}`（或 D1 `events` 啟用同步者），計算待上傳清單後按 `{ eventId, hash }` 批次送入 `env.GPHOTOS_QUEUE.sendBatch(...)`。
   - 管理員點擊「立即同步」或開啟「自動匯入新照片」時，立即將該批照片推入 Queue（前端不再需要長時間連發同步 API 輪詢進度）。
2. **Consumer（`queue(batch, env)`）**：
   - 每則訊息獨立抓取 R2 `events/{id}/p/{hash}.{ext}`、取得該活動有效的 Google Photos access token（先刷新再批次共用）、呼叫 `mediaItems:batchCreate`。
   - 遇到 HTTP `429` 或 `5xx` 時呼叫 `msg.retry({ delaySeconds: Math.min(3600, 30 * 2 ** msg.attempts) })` 做指數退避，不拖累同 batch 其他成功訊息。
   - 超過 `max_retries = 5` 的永久錯誤（例如原檔損毀或相簿權限撤銷）自動進入 `mv-gphotos-dlq`，供管理員於後台檢視並重試。

---

## 四、Google Drive `drive` Restricted Scope 解耦方案

Google 對 `https://www.googleapis.com/auth/drive`（以及跨資料夾存取的較寬權限）屬於 Restricted / Sensitive Scope，若與一般參加者的相簿讀取／自動建立相簿（`photoslibrary.appendonly`、`photoslibrary.readonly.appcreateddata`）共用同一個 OAuth Client，將導致整個應用程式都要接受每年第三方安全性評估（CASA）。

### 4.1 方案 A：雙 OAuth Client 隔離（後端介面已預留）

本專案已在 `src/oauth-common.js`、`src/gdrive.js` 與 `src/index.js` 完成下列介面預留：

- 環境變數：`GOOGLE_DRIVE_CLIENT_ID`（`wrangler.toml` 已列出）與 Worker secret `GOOGLE_DRIVE_CLIENT_SECRET`
- Callback 路由：`/oauth/gdrive/callback`（若尚未設定 `GOOGLE_DRIVE_CLIENT_ID`，自動平滑 fallback 回共用 `GOOGLE_CLIENT_ID` + `/oauth/gphotos/callback`）
- 全站管理權限鎖定：`SITE_ADMIN_EMAILS` / `X-Create-Secret`

**上線切換步驟（零程式碼改動即可切換）**：
1. 在 Google Cloud Console 建立「內部（Internal）」或獨立專案的 OAuth 2.0 Web Client（僅用於全站影片儲存空間擁有者，不給外部一般用戶）。
2. 將該 Client 的授權重新導向 URI 設為 `https://<your-worker-domain>/oauth/gdrive/callback`（若有 `staging`，另加入 `staging` 網址）。
3. 設定變數與密鑰：
   ```bash
   # wrangler.toml [vars] 設定 GOOGLE_DRIVE_CLIENT_ID
   npx wrangler secret put GOOGLE_DRIVE_CLIENT_SECRET
   ```
4. 部署後由 `SITE_ADMIN_EMAILS` 帳號登入管理頁，重新連結一次 Google 雲端硬碟；原有 `GOOGLE_CLIENT_ID` 即可完全移除 `drive` scope 需求，專注於 Login + Google Photos OAuth 審核。

### 4.2 方案 B：Google Workspace Service Account + Shared Drive（完全免使用者 OAuth）

若組織使用 Google Workspace，可建立專用「共用雲端硬碟（Shared Drive）」並將資料夾權限授與 GCP Service Account：

1. Worker 使用 WebCrypto (`RSASSA-PKCS1-v1_5` SHA-256) 以 Service Account 私鑰簽發 JWT，向 `https://oauth2.googleapis.com/token` 換取 short-lived access token（快取 50 分鐘於 Memory/KV）。
2. 優點：完全不需真人帳號 OAuth consent screen、無 refresh token 過期或撤銷風險、適合無人值守系統。
3. 注意：個人免費 `@gmail.com` 帳號的「我的雲端硬碟」不支援 Service Account 直接擁有配額（Service Account 沒有個人配額），必須搭配 Google Workspace Shared Drive 才可使用。

---

## 五、建議實施順序

1. **立即低風險**：採用 §4.1 方案 A，填入獨立專案 `GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET`，將 `drive` scope 與一般 Google Photos OAuth Client 分離。
2. **中長期資料層**：依 §2 建立 D1 與雙寫遷移，解決 `max_photos` 併發精確度與 `votes` 單檔成長問題。
3. **高流量排程擴展**：當同時進行的自動同步活動數超過 Cron 單輪上限（30 張/小時）時，再啟用 §3 Cloudflare Queues。
