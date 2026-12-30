# 講師愿力表系統 (`lecturerVow/`)

> 兼顧法會紙電雙軌立愿、1～12 月多元進度回報、五星評比激勵與各單位分權總覽的 Zero-build PWA。

## 核心功能
- **📱 講師手機端 (PWA)**：首頁直接列出講師自己寫的目標與關鍵成果，一次填一項、5 種關鍵成果衡量型態（百分比進度、累積次數、週期達成、階段里程碑、心得自評）、修辦心得（支援瀏覽器語音輸入）與離線快取。
- **📝 法會紙本代登**：總管理員與單位負責人可協助 50% 年長紙本組快速建檔，並產生專屬認領綁定碼（例 `V7K2P`；講師輸入時有沒有加 `VOW-` 都可以）。
- **🖨️ 母堂呈表 A4 列印**：一鍵切換「目前講師資料版」與「空白手寫紙本模板」，透過 `@media print` 輸出 A4 橫式呈表。
- **📊 管理端與各單位分權總覽**：依單位、立愿方式（電子 / 紙本）、星級區間篩選，支援單人 Push 提醒與一鍵匯出 CSV（Excel 相容）。

## 團隊（v29）

同一套網頁、Firebase 和 Worker 給多個團隊使用，**每個團隊有自己的資料位置和 LINE 官方帳號**。團隊清單在 `teams.js`，網頁與 Worker 共用，改完兩邊都要重新部署。

- 名冊、管理帳號、參數、提醒、檢閱都依團隊分開。同一人可以在兩邊都有愿力表，也可以在兩邊擔任不同角色。
- 只參與一個團隊的講師不會看到團隊畫面；兩邊都有的人可在首頁上方切換。
- 全團隊都是同一個單位時，在 `teams.js` 設 `noUnit: true`：網頁、呈表、管理端和機器人都不顯示單位，新講師與管理者自動帶入後台參數裡的那個單位。
- 沒有帶團隊代號的舊連結、舊 QR Code，都算清單中的第一個團隊。

### 新增一個團隊

1. `teams.js` 加一筆，先設 `open: false`。
2. 建立 LINE 官方帳號並啟用 Messaging API，**Provider 要選現有的那一個**（之後不能改），否則認不出同一位講師。LIFF 和 LINE Login 共用原本的，不用新增。
3. 設定金鑰（名稱結尾是團隊代號大寫），然後部署 Worker 和網頁：
   `npx wrangler secret put LINE_MESSAGING_TOKEN_TDMID`、`npx wrangler secret put LINE_MESSAGING_SECRET_TDMID`、`npx wrangler deploy`
4. 該官方帳號的 Webhook 設為 `<Worker 網址>/line/webhook/tdmid`，開啟「使用 Webhook」，關閉自動回應訊息。
5. 圖文選單：`LINE_MESSAGING_TOKEN=該帳號的token worker/setup-richmenu.sh tdmid`
6. 原團隊的系統管理員登入管理端，左上「團隊」選新團隊，填單位後建立；再到「使用者與權限」邀請其他管理者。
7. 試用沒問題後把 `open` 改成 `true`，讓第一次使用的人也能選到。

### v29 部署順序

**Worker → 網頁 → 資料庫規則**。規則最後才發布，因為舊版網頁需要讀整份名冊，先換規則會讓還沒更新的手機打不開。

## 計算規則
- **單項達成率上限**：所有關鍵成果單項達成率最高鎖定為 `100%`。
- **週期達成型 (`PERIODIC`)**：分母由講師自行設定完成期限（`3 ～ 12` 個月）。
- **五星評比**：依目標旗下所有關鍵成果平均達成率自動換算 `0.0 ～ 5.0` 顆星（支援半星）。

## 環境設定（啟用全新 Firebase 專案與 LINE 整合）

1. **建立全新 Firebase 專案**：
   - 於 Firebase Console 建立新專案並啟用 **Realtime Database** 與 **Authentication**。
   - 將 `database.rules.json` 部署至 Realtime Database 規則。
   - 複製 Web SDK 設定物件填入 `config.js` 的 `VOW_CONFIG.firebase`（未填時預設為本機 `localStorage` 試用模式）。
2. **部署 Cloudflare Worker（LINE Login + Messaging API 單人 Push）**：
   - 進入 `worker/` 目錄，設定 secrets：
     - `LINE_CHANNEL_ID`、`LINE_CHANNEL_SECRET`（LINE Login）
     - `LINE_MESSAGING_TOKEN`（LINE Official Account Messaging API，用於單人 Push 與 Webhook 回覆，不做群發推播）
     - `FIREBASE_CLIENT_EMAIL`、`FIREBASE_PRIVATE_KEY`（新 Firebase 專案服務帳戶）
     - `ALLOWED_ORIGIN`（例如 `https://<username>.github.io`）
   - 部署後將 Worker URL 與 Channel ID（及選填 `liffId`）填入 `config.js`。

## UI v2（2026-12 改版）
- **講師手機版 `pwa.html`**（v21 起）：首頁就是自己寫的清單，沒填的按「填寫」、填好的打勾；一次只問一項。新增目標一次一題，共 5 題。補填月份、成績、修改內容、列印都收在「其他功能」。
  - v26 起分兩種畫面，選擇記在講師帳號（`uiMode`：`home` 家常版／`general` 一般版），換手機也一樣：
    - **家常版**：首頁只有一件事（「X 月還有 N 項沒記錄 → 開始記錄」），一題一題記、最後說心得（可用說的或點常用句），記好後可點任一項修改。其他功能、字的大小（標準／大／特大）、自動唸題目都在右上角「需要幫忙」。
    - **一般版**：上方身分、達成率圓環與星級、年度愿景，下面是 v21 的目標清單（一次填一項），右上角「家常版」一鍵換回。
    - 第一次打開會問要用哪一種；單位負責人可在管理端講師資料的「講師手機畫面」先幫講師選，講師之後仍可自己換。
  - 百分比存實際數字：可加減、可直接輸入，25／50／75／100% 只是建議按鈕。
  - 舊連結 `?tab=monthly` 會到首頁；手機返回鍵回首頁。
- **Google 帳號（v26 起）**：在電腦上沒有 LINE 時使用。用 LINE 登入後按「綁定 Google 帳號」（管理端在左下角；講師端在「其他功能」或「需要幫忙」），之後用 Google 登入就是同一個帳號，權限和講師資料不用另外設定。收到邀請連結的新管理者也可以直接用 Google 登入接受邀請。
  - 需要在 Firebase 主控台 → Authentication → 登入方式 開啟「Google」，並在「設定 → 已授權的網域」加入網站網域（例 `dreamgen.github.io`）。不想開放時，在 `config.js` 加 `googleLogin: false`。
  - 只用 Google、沒綁定的講師帳號不能自己建立愿力表（LINE 提醒要靠 LINE 帳號），畫面會引導先用 LINE 綁定。
- **管理端版面切換（v26 起）**：系統管理員、總管理員可在左下角「版面」切到「單位負責人：某單位」，畫面與功能照單位負責人顯示，只看那個單位；後台參數裡寫的負責人是自己的單位會排在前面。選擇記在這台電腦，上方黃條可一鍵切回。
- **單位負責人簡易模式（v27 起）**：單位負責人登入管理端預設進入簡易模式（右上角「完整管理端」可換回，完整管理端左下角「切換到簡易模式」再換回來；記在這台電腦）。系統管理員切到「單位負責人：某單位」版面時也會進入簡易模式。
  - **大家的愿心**：左邊依區域、標籤、最近的樣子（很積極／本月還沒記／還沒立愿／最近有寫心得）篩選；上面「這陣子很積極」（最近 3 個月都有記錄，或年度達成率在單位前 25%）；每位講師的愿景與目標摘要。點一位看目標、記了什麼、心得（可唸給我聽），用打的或用說的送出勉勵（寫入 `reviews/{單位}/{本月}/notes`），也可設定講師手機畫面。電腦三欄、手機一次一頁。
  - **記錄與提醒**：只有系統管理員、總管理員，或在「使用者與權限」勾「提醒負責人」的單位負責人看得到；列出本月還沒記好的講師、上次提醒時間、看電話、LINE 提醒（單一或一起）。
  - **區域與標籤**：各單位負責人自己設定（`unitMeta/{單位}/areas`、`unitMeta/{單位}/tags`），講師的區域存 `lecturers/{id}/area`、標籤存 `lecturers/{id}/tags`。**需要重新發布 `database.rules.json`**（新增 `unitMeta` 規則）。
- **管理端 `index.html`**：側邊選單、本月回報率與「需要關心」、各單位回報率、講師表格（搜尋／單位／回報狀態篩選）、勾選後批次列印或 LINE 提醒。支援 `?view=admin|paper|print|pwa`。
- **呈表列印 `print.js`**（講師端與管理端共用）：單聯 A4 橫式、雙聯 A4 直式（第一聯呈母堂／第二聯講師留存＋裁切線），皆有帶入資料版與空白手寫版（可設份數）。
- **LINE Bot `worker/worker.js`**：回覆改為 Flex 卡片（星級卡、本月回報卡、綁定歡迎卡、說明卡）＋快速回覆；關鍵字「回報」「星級」「呈表」「怎麼用」；加好友自動歡迎；`LINE_MESSAGING_SECRET` 設定後驗證 Webhook 簽章；管理端提醒以 `kind:'reminder'` 由 Worker 讀 Firebase 組 Flex 卡，且只推給該講師本人綁定的 LINE。
  - 新增選填變數：`APP_URL`（預設 `${ALLOWED_ORIGIN}/publishHTML/lecturerVow/pwa.html`）、`FIREBASE_DATABASE_URL`。
- **圖文選單**：新圖 `assets/rich-menu.png`（2500×1686）與區塊定義 `worker/richmenu.json`，執行 `LINE_MESSAGING_TOKEN=xxx worker/setup-richmenu.sh` 套用。

## 管理端 v3（2026-12）

管理端（`index.html`）依角色顯示功能，每個帳號只看得到自己負責的單位。

| 角色 | 可以做的事 |
|---|---|
| 系統管理員 `sys` | 全部功能，含使用者與權限、後台參數、資料備份、年度結轉 |
| 總管理員 `super` | 跨單位檢閱、名冊、代登、列印、提醒；參數唯讀 |
| 單位負責人 `unit` | 本單位檢閱與簽核、名冊、綁定審核、代登、列印、LINE 提醒 |
| 代登服務員 `paper` | 本單位紙本建檔、月度代登、列印（看不到心得） |
| 檢閱者 `viewer` | 本單位檢閱、留勉勵、列印 |

功能模組：首頁今日待辦、單位檢閱（月份熱力圖、已看、勉勵、簽核）、講師名冊（綁定審核、轉單位、重發綁定碼、停用）、紙本代登（三步驟建檔＋月度批次輸入）、呈表列印中心（依單位／勾選／空白表、單位彙總頁、印上勉勵、列印紀錄與重印）、LINE 提醒中心（條件篩選、未綁定名單、自動排程）、使用者與權限（邀請連結 7 天一次性、啟用、至少保留一位系統管理員）、後台參數（回報期程、單位、星級門檻、小目標類型、列印標題、LINE 文字）、操作紀錄（篩選、CSV、JSON 備份、年度結轉）。

### 跨年與年度切換

- 1 月 1 日後、新年度還沒啟用前，網頁、管理端與機器人都停在上一年度的 12 月，不會問新一年的 1 月；每月固定日的提醒會停止，12 月截止前一天的提醒照常。
- 啟用新年度：管理端「操作紀錄 → 年度結轉」→ `teams.js` 改該團隊的 `root`、`year` → 網頁與 Worker 都重新部署。各團隊可以不同時間結轉。
- 結轉由 Worker 寫入（`/team/rollover`），新位置已有資料時不會覆蓋。

### 第一次上線

1. 部署新版 `database.rules.json`（Firebase 主控台 → Realtime Database → 規則）。
2. 第一位系統管理員不能從網頁登記（避免被不相干的人搶先）。全新的 Firebase 專案請先用 LINE 登入一次，再到 Realtime Database 主控台手動建立：`<root>/admins/<帳號識別碼>` 填 `name`、`role: sys`、`status: active`，以及 `<root>/settings/bootstrapped: true`。之後的人一律要用邀請連結。
3. 舊資料中講師的 `lineUid` 不受影響；新綁定改為「講師輸入綁定碼 → 單位負責人在名冊確認」。

### Worker（LINE 機器人）

- `wrangler.toml` 每 5 分鐘 Cron，依 `reminderRules` 自動推播（台北時間；同一規則一天只跑一次，紀錄寫入 `reminderLogs/auto_*`）。每次最多推 30 位，沒推完的下次接著推，避免超過免費方案每次 50 次對外連線的上限。
- 講師端只讀得到自己的資料：綁定碼由 `/bind/lookup` 查詢，只回傳姓名和單位。
- **LIFF 綁定**：`config.js` 的 `liffId` 與 `wrangler.toml` 的 `LIFF_ID` 要相同，Endpoint URL 為 `pwa.html`。網址加 `?bind=綁定碼` 會在登入後帶入並請講師確認姓名；雙聯留存聯印有個人 QR Code。講師把綁定碼傳給機器人會收到「一鍵綁定」。
  - LINE Login 與 Messaging API 兩個 channel 必須在同一個 Provider，否則機器人認不出已綁定的講師。
- **1 對 1 問答填寫**（`worker/chat-flow.js`）：講師傳「新增目標」，機器人一題一題問目標、關鍵成果、衡量方式、做法、原因，並提示可以再補充什麼，確認後才寫入 `lecturers/{id}/goals`。
  - 草稿存在 `chatDrafts/{LINE userId}`，只有 Worker 的服務帳戶能讀寫，`database.rules.json` 不用改；12 小時沒動會先問要不要接著填，7 天後失效。
  - 必須設定 `LINE_MESSAGING_SECRET`，否則不啟用（避免有人冒名寫入）。群組內只會請講師改到 1 對 1。
  - 測試：`node --test worker/chat-flow.test.mjs worker/team.test.mjs`。
- **對話意圖判斷**（`worker/intent.js`，Gemini Decision 2）：關鍵字對不上，或填寫途中說了「看不懂」「等一下再填」「想改前面的」時，判斷講師想做什麼。只做分類，回覆仍是固定卡片；儲存、放棄、送出一律由本人按鈕確認。
  - 開關在 `wrangler.toml` 的 `INTENT_MODE`：`off`（預設）→ `shadow`（只記錄判斷結果，回覆不變）→ `on`。金鑰用 `npx wrangler secret put GEMINI_API_KEY` 設定。
  - 把握 0.8 以上直接照辦、0.5～0.8 先問一句、更低給選單。逾時（1.5 秒）、連不上時自動照原本的關鍵字規則。
  - 會送給 Google 的只有該句文字與目前題目；電話號碼、信箱會先遮掉，修改資料途中的回答不送。講師若自己在一般訊息裡寫到姓名，仍會一起送出。
  - 準確度：`node worker/intent-eval.mjs`（用真的模型跑 `intent-samples.mjs`，可自行加講師常說的話）。記錄：`npx wrangler tail`，看 `"tag":"intent"`。
- **資料修改申請**（`worker/profile-flow.js`）：講師傳「修改資料」「改名字」「單位改成天仁」等，一問一答後送出；申請存在 `lecturers/{id}/profileReq`，不會直接改名冊。管理端「講師名冊 → 待處理申請」照申請修改或退回，不主動推播；結果存在 `profileResult`，講師下次在 1 對 1 傳訊息時先回報，回覆成功後清除。
- `/line/push` 需要管理端登入憑證（Firebase ID Token），單位負責人只能推自己單位的講師；純文字只能傳給自己測試。
- 需要的 Secrets：`LINE_MESSAGING_TOKEN`、`LINE_MESSAGING_SECRET`、`FIREBASE_CLIENT_EMAIL`、`FIREBASE_PRIVATE_KEY`；`FIREBASE_API_KEY` 已寫在 `wrangler.toml` 的 `[vars]`。

### 試用模式

`config.js` 的 `firebase` 設為 `null` 時，管理端左下角可切換五種角色，資料存在瀏覽器。
