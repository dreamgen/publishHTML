# 共享檔案區的雲端服務（drive-worker）

講師在題本「課前準備 → 共享檔案」按「用 Google 登入」，學員上傳的檔案就存進講師自己的雲端硬碟。
講師不用部署任何東西；這個服務只要平台管理者架設一次，所有講師共用。

- 權限只要 `drive.file`：程式只能碰它自己建立的「互動題本」資料夾和裡面的檔案，看不到講師雲端硬碟的其他內容。
- 檔案由瀏覽器直接傳到 Google 雲端硬碟，不經過這個服務；服務只負責開上傳網址、建資料夾、到期移到垃圾桶。
- 講師的長期授權存在 Cloudflare KV（`TOKENS`），不放在題本的資料庫裡。
- 沒登入的講師可以選「平台共用空間」，檔案存進平台帳號（例如 zi.app.service）的雲端硬碟。

資料夾：`<帳號的雲端硬碟>／互動題本／<課程名稱>_<代碼>／00_講師公用、01_<組名>…`
課程資料夾設成「知道連結的人可以檢視」。課程日期後 30 天，每天 03:00（台北）的排程把整個課程資料夾移到垃圾桶。

## 一次性設定（約 20 分鐘）

### 1. Google Cloud：建立登入憑證

1. 到 <https://console.cloud.google.com/> 建立一個專案（例如「互動題本」）。
2. 「API 和服務 → 程式庫」：啟用 **Google Drive API**。
3. 「API 和服務 → OAuth 同意畫面」：
   - 使用者類型：講師都在 1-kuan-tao.org.tw 網域就選「內部」；有其他網域的講師選「外部」。
   - 應用程式名稱填「互動題本」，支援電子郵件填你的信箱。
   - 範圍加入 `openid`、`email`、`.../auth/drive.file`。
   - 選「外部」時，設定完要按「發布應用程式」改成正式版。停在「測試中」的話，講師的登入 7 天後就會失效。
4. 「API 和服務 → 憑證 → 建立憑證 → OAuth 用戶端 ID」：
   - 應用程式類型：網頁應用程式。
   - 已授權的重新導向 URI：`https://<你的 worker 網址>/auth/callback`（第 2 步部署後才知道網址，可以先部署再回來補）。
   - 記下「用戶端 ID」和「用戶端密鑰」。

### 2. Cloudflare：部署服務

在這個資料夾（`tools/drive-worker`）執行：

```bash
npx wrangler login
npx wrangler kv namespace create TOKENS
```

把輸出的 `id` 填進 `wrangler.toml` 的 `[[kv_namespaces]]`，再把用戶端 ID 填進 `GOOGLE_CLIENT_ID`。
題本放在 dreamgen.github.io 以外的網址時，一併改 `ALLOWED_ORIGINS`（多個用逗號分隔）。

設定三個密鑰（各自會要你貼上值）：

```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET   # Google 的用戶端密鑰
npx wrangler secret put STATE_SECRET           # 自己產生一串長亂碼，例如 openssl rand -hex 32
npx wrangler secret put ADMIN_KEY              # 自己產生一串長亂碼，連平台帳號時用
npx wrangler deploy
```

部署完會顯示網址，例如 `https://iw-drive.<你的子網域>.workers.dev`。回到第 1 步把 `/auth/callback` 補進重新導向 URI。

### 3. 題本：填入服務網址

把 `modules/files.js` 的 `DRIVE_SERVICE_URL` 改成上面的網址，推上 GitHub Pages。
`sw.js` 的 `SW_VERSION` 要一起加一，學員才會拿到新版。

### 4.（選用）連上平台共用空間

用平台帳號（例如 zi.app.service@1-kuan-tao.org.tw）登入瀏覽器，開：

```
https://<你的 worker 網址>/auth/start?platform=1&key=<ADMIN_KEY>
```

同意授權後，題本的「用平台共用空間」就能用了。檔案會放在該帳號雲端硬碟根目錄的「互動題本」資料夾。
因為只有 `drive.file` 權限，程式不能直接寫進別人先建好的資料夾；想集中管理的話，可以在雲端硬碟裡把「互動題本」資料夾整個拖進你要的資料夾，之後照樣運作。

## 檢查

- 打開 `https://<你的 worker 網址>/`：應該看到 `{"ok":true,"app":"interactiveWorkbook-drive","platform":true}`（還沒連平台帳號時是 `false`）。
- 在題本課前準備按「用 Google 登入」→ 同意 → 步驟 3 建立資料夾 → 用學員身分上傳一個小檔案。

## 動作一覽（POST `/`，`Content-Type: text/plain`）

| action | 內容 |
| --- | --- |
| `status` | 這門課用哪個帳號、平台帳號是否已連上 |
| `useShared` | 這門課改用平台共用空間 |
| `setup` | 建立或補建 互動題本／課程／公用＋各組 資料夾，開啟連結分享 |
| `start` | 為某組開一個續傳上傳網址（單檔上限 100 MB） |
| `finish` | 確認檔案在該組資料夾，回傳檢視連結 |
| `trash` | 刪除素材時把檔案移到垃圾桶（只限這門課的資料夾） |
| `removeCourse` | 刪除課程時把課程資料夾移到垃圾桶 |

GET `/auth/start?course=<代碼>&origin=<題本網址>` 是講師登入；完成頁會用 `postMessage` 把結果送回題本視窗。

## 已知限制

- 服務只認課程代碼，沒有另外驗證講師身分。知道代碼的人理論上可以換掉這門課的雲端帳號或刪掉課程資料夾；題本本身的講師權限也是同樣的信任程度。
- 講師在 Google 帳戶移除授權後，上傳會顯示「請重新用 Google 登入」，重新登入即可。
- 換帳號後，舊帳號裡的資料夾留在原處，新帳號要按一次「建立資料夾」。
