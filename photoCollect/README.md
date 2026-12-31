# 雲端收照片（mv-photo-collect）

活動照片從手機上傳到 Cloudflare R2，MV Studio 再用 `mvctl sync` 下載製作。一個 Worker 同時提供 API、手機上傳頁（PWA）、主辦者管理頁與安裝包下載頁。

| 網址 | 給誰 | 內容 |
|---|---|---|
| `/` | 主辦者 | 我的活動、建立新活動（需要建立密碼） |
| `/admin#e=…&k=…` | 主辦者 | 準備中心、即時進度、交給 MV 製作者、安全與保存 |
| `/u/<上傳碼>` | 攝影師、家長 | 上傳照片（可加到手機主畫面） |
| `/`（訪客模式） | 沒有建立密碼的人 | Google 登入就能試辦一場：100 張（連結雲端硬碟後 300 張）、不收影片；`GUEST_MODE` 可關閉 |
| `/tools/` | 所有人 | 影音工具箱：三個工具的入口、分享文字與 QR Code |
| `/subtitle/` | 做字幕的人 | 網頁字幕工具（歌曲只在瀏覽器處理；按「請人校對」才會上傳字幕與聲音） |
| `/proof/{code}` | 幫忙校對的人 | 邊聽邊改字幕、留言，不用登入；連結 7 天後自動刪除 |
| `/download/` | MV 製作者 | MV Studio 介紹、安裝包、SHA-256、安裝提示詞 |

API 規格見 `docs/API.md`；設計上的假設見 `docs/ASSUMPTIONS.md`；正式版完整部署清單、維運 SOP 與新功能 Definition of Done 見 `docs/DEPLOYMENT.md`；長期架構規劃見 `docs/PLAN-phase3-architecture.md`。

## 第一次部署

需要 Node.js 18 以上與一個 Cloudflare 帳號（免費方案即可，啟用 R2 時 Cloudflare 可能要求登記付款方式）。

```bash
cd photoCollect
npm install
npx wrangler login          # 會開瀏覽器登入 Cloudflare
bash scripts/deploy.sh      # 建立 R2 bucket、設定建立密碼、靜態資源預檢、部署與 smoke test
# 或部署到 staging 環境：
bash scripts/deploy.sh --env staging
```

`deploy.sh` 會詢問「建立密碼」（`CREATE_SECRET`）：建議用 20 字以上的隨機字串，只告訴要辦活動的主辦者。部署完成後終端機會顯示網址（`https://mv-photo-collect.<你的帳號>.workers.dev`）。要用自己的網域，在 Cloudflare 後台的 Worker → Settings → Domains 加上。

建議另外在 Cloudflare 後台為 `/api/*` 設一條 Rate Limiting 規則（例如每 IP 每分鐘 300 次）。

## 集合式標籤與拍攝平衡（v1.8.0）

管理頁新增兩個分頁：
- **標籤設定**：小隊（可改稱班級）之外，可建立教室、主題、景別、入鏡角色等集合，設定單選／複選、上傳頁顯示方式（必填直接顯示、選填收在「更多標籤」、不顯示）、平衡規則（均衡、指定比例、保底、上下限、交叉保底）與連動規則（例如輪站關卡 → 教室 → 主題自動帶入）；另有一般標籤與「橫幅比例」「單一拍攝者上限」兩條自動規則。可套用範本。
- **拍攝平衡**：各集合比例、交叉矩陣、依缺口大小排序的清單。負責人手動勾選「急徵」，上傳頁才會直接顯示（頂端提示＋橘框）；可複製急徵 LINE 訊息。
- 「即時進度 → 查看全部」可篩選照片並**批次補標**（存在 `events/{id}/tags.json`，優先於上傳者）。

同步給 MV Studio 時一併帶出標籤與平衡規則，MV Studio 1.5.0 起依同一組比例選片。細節見 `docs/API.md` §14、`docs/ASSUMPTIONS.md` M 系列。

## 啟用 Google 帳號登入（選用）

登入後可以：在任何電腦看到自己建立的活動、記錄上傳過的活動，以及把活動分享給別人共同管理（管理者／檢視者）。不設定的話一切照舊，用管理連結管理。

1. 到 [Google Cloud Console](https://console.cloud.google.com/apis/credentials) → 建立專案（任意名稱）→「OAuth 同意畫面」選「外部」，填應用程式名稱與你的 Email，發布狀態設為「正式版」（只用基本登入範圍，不需要 Google 審查）。
2. 「憑證」→「建立憑證」→「OAuth 用戶端 ID」→ 類型「網頁應用程式」。
   - 已授權的 JavaScript 來源：填你的 Worker 網址，例如 `https://mv-photo-collect.<帳號>.workers.dev`（自訂網域也要加）。
   - 不需要填重新導向 URI。
3. 把產生的「用戶端 ID」填進 `wrangler.toml` 的 `GOOGLE_CLIENT_ID`。
4. 選填：`CREATOR_EMAILS` 填可免密碼建立活動的 Email（逗號分隔，或 `@你的網域`）。其他人第一次建立活動時輸入一次建立密碼，之後同一個 Google 帳號就不用再輸入。
5. 執行 `bash scripts/deploy.sh`，第一次會要你設定 `SESSION_SECRET`（輸入 32 字以上的隨機字串，例如 `openssl rand -base64 48` 的結果）。

舊活動要加入帳號：登入後在起點頁「這台瀏覽器記住的活動」按「加入我的帳號」，或用管理連結開啟後按頁首的「把這個活動加入我的 Google 帳號」。

## 啟用 Google 相簿同步（選用）

主辦者在管理頁「Google 相簿」分頁按「連結 Google 相簿」→ 系統在他的 Google 相簿建立一本相簿 → 照片分批同步進去；主辦者再到 Google 相簿 App 把相簿設成共用。Google 自 2025/3/31 起不允許程式寫入使用者自己建立的相簿，所以一定是「系統建立的相簿」。沒有設定時，該分頁只提供「下載全部照片」備援。

前提：已完成上面的「啟用 Google 帳號登入」（同一個 Google Cloud 專案、同一個 OAuth 用戶端）。

1. Google Cloud Console →「API 和服務」→「程式庫」→ 啟用 **Photos Library API**。
2. 「OAuth 同意畫面」→「資料存取」→ 新增範圍 `.../auth/photoslibrary.appendonly` 與 `.../auth/photoslibrary.readonly.appcreateddata`。
   - 這兩個屬於敏感範圍。發布狀態維持「正式版」即可使用（未送審時授權畫面會出現「Google 尚未驗證這個應用程式」，按「進階 → 繼續」；最多 100 位使用者）。
   - **不要停在「測試中」**：測試狀態下 refresh token 7 天就失效，自動同步會中斷。
3. 「憑證」→ 原本的 OAuth 用戶端 →「已授權的重新導向 URI」加上 `https://<你的 Worker 網址>/oauth/gphotos/callback`（自訂網域也要加）。
4. 複製「用戶端密碼」，執行 `npx wrangler secret put GOOGLE_CLIENT_SECRET`，再 `bash scripts/deploy.sh`。

注意事項：
- 照片佔用主辦者 Google 帳號的空間；每個 Google Cloud 專案每天約 10,000 次 API 請求（一張照片約 1.1 次）。
- refresh token 以 `SESSION_SECRET` 衍生的金鑰加密存在 R2；更換 `SESSION_SECRET` 後每場活動都要重新連結。
- 已同步的照片之後在本系統排除或刪除，不會從 Google 相簿移除；活動照片到期自動刪除時也會保留在 Google 相簿（只撤銷授權）。
- 設計與 API 細節見 `docs/PLAN-google-photos-export.md`。

## MV Studio 原始碼與安裝包

MV Studio（本地製作 MV 的可攜版）的原始碼放在 `mv-studio/`，與雲端收照片同一個 Git 專案開發、一起 commit。版本號在 `mv-studio/VERSION`。

```
mv-studio/
  SKILL.md、README.md、references/   給使用者與 AI 的說明（會打包進安裝包）
  app/mvctl.py                       命令列
  app/mv_studio/                     網頁工具（server.py、lib/、static/）
  app/tests/                         單元測試（npm run test:mv）
  VERSION                            安裝包版本號
```

修改後：

```bash
npm run test:mv                      # MV Studio 單元測試（需要 Pillow）
bash scripts/build-mv-studio.sh 1.5.1   # 寫回 VERSION → 打包 dist/memory-mv-studio-1.5.1.zip → 更新下載頁
bash scripts/deploy.sh               # 部署後 /download/ 就是新版
```

雲端 API 與 MV Studio 的同步格式（`src/sync.js` ↔ `mv-studio/app/mv_studio/lib/cloud_sync.py`）改動時請在同一個 commit 裡一起改。舊的開發位置 `~/StudioProjects/MV/mv_studio` 已不再使用。

## 本機測試

```bash
cp .dev.vars.example .dev.vars           # 本機用的建立密碼 local-dev-secret、SITE_ADMIN_EMAILS 等
npm run test:static                      # 靜態資源、sw.js SHELL 快取清單、單一來源檢查
npx wrangler dev --local --port 8787 --test-scheduled
# 另一個終端機
npm test                                 # 依領域執行全套 test/*.test.mjs 單元與端到端測試
```

本機資料存在 `.wrangler/state/`，刪掉即可重置。

## 免費額度估算

一場 1,000 張的活動（手機端壓縮後）約 0.5–1 GB；R2 免費額度每月 10 GB 儲存、下載流量免費。照片會在「截止時間＋保存天數」後由每日排程自動刪除。

## 檔案結構

```
src/            Worker 程式（router、auth、account、config、stats、upload、admin、album、importer、gphotos、gdrive、oauth-common、rotation、schedule、tags）
public/         靜態頁：index（起點）、admin（管理）、upload（上傳 PWA）、mine（我上傳的）、album（參與者相簿）、download（MV Studio 分享頁）、tools（影音工具箱）、subtitle（字幕工具）、proof（字幕校對頁）
public/shared/  前後端共用純邏輯 ES Modules（schedule.js）
public/vendor/  qrcode-generator（MIT）
test/           靜態與端到端測試套件（e2e.mjs 統籌 + unit/static-assets/core/auth/mine-album/multiday-rotation/import/gphotos/gdrive/tags/subtitle.test.mjs）
scripts/        deploy.sh（prod/staging 部署＋smoke test）、build-mv-studio.sh（由 mv-studio/ 打包安裝包）、build-download.sh
mv-studio/      MV Studio 可攜版原始碼（Python 網頁工具＋mvctl），見上方「MV Studio 原始碼與安裝包」
docs/           API.md、ASSUMPTIONS.md、DEPLOYMENT.md、PLAN-phase3-architecture.md
```
