# publishHTML — PWA 工具集

一組可安裝的 Progressive Web App（PWA）小工具，適合在手機或平板上**獨立安裝**使用。

---

## 工具列表

### ⏱️ 活動控場 (`eventControl/`)

> 匯入或輸入活動流程表，與同場夥伴即時同步控場與提醒時間

**功能：**
- 流程匯入：貼上文字（自動抓起迄時間／分鐘／負責人）、從試算表複製貼上、Excel／CSV／JSON 檔、複製提示詞請 AI 整理成 JSON
- 4 碼代碼／QR Code 邀請夥伴，所有人都能延後、提前、暫停、跳下一單元（Firebase 即時同步、伺服器時間校正）
- 選「我是誰」後，自己負責的單元開始前 N 分鐘、開始、剩 1 分鐘、時間到都會提醒（橫幅＋提示音＋震動）
- 一鍵廣播訊息、操作紀錄、全螢幕大字卡、匯出 JSON／CSV
- 首次部署需把 `eventControl/database.rules.json` 合併進 Firebase 規則

**安裝：** 開啟 `/eventControl/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### 🎲 骰子搖搖 (`playDices/`)

> 使用物理引擎模擬的 3D 骰子，支援搖動裝置投擲骰子

**功能：**
- 3D 物理骰子模擬（Three.js + Cannon.js）
- 搖動手機自動擲骰（需授權動作感測器）
- 可調整骰子數量（1–20 顆）與大小（1×–4×）
- 自動計算點數總和

**安裝：** 開啟 `/playDices/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### 🀄 台灣麻將練習 (`mahjongPractice/`)

> 台灣麻將 16 張單機練習版，含 AI 對手，支援吃、碰、胡

**功能：**
- 台灣麻將 16 張牌制（含一對眼 + 五個面子）
- **3 位 AI 對手**自動摸牌出牌（隨機策略，帶延遲動畫）
- 支援**吃、碰**操作（互動按鈕提示）
- 支援**放槍胡**與**自摸胡**判定
- 牌面依花色分色顯示（萬/筒/索/風/三元牌）
- 剛摸進的牌高亮顯示，方便辨識
- 出牌後自動理牌排序
- 流局偵測（牌庫耗盡）
- 完整離線支援（Service Worker 快取）

**安裝：** 開啟 `/mahjongPractice/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### 🏆 萬用計分板 (`scoreBoard/`)

> 適用於球類、牌局、比賽的通用即時計分工具

**功能：**
- 支援 **2–8 位玩家 / 隊伍**（名稱可直接在卡片上編輯）
- **6 種內建比賽模板**（羽球 21 分制、桌球 11 分制、籃球、排球 25 分制、麻將、一般模式）
- 可設定**目標分數**與 **Deuce 規則**（需連贏 2 分，超過上限強制獲勝）
- **最多 5 個自訂快捷按鈕**（正數加分 / 負數扣分，例如：-1、+2、+3）
- **局數 / 節次管理**：數字遞增或自訂文字循環（如麻將局名），可設定最高局數
- **正數 / 倒數計時器**（可摺疊顯示，倒數到 0 時自動停止）
- **發球權指示器**（適用羽球、桌球、排球）
- **犯規計數器**（適用籃球）
- **撤銷**（可還原任意操作，包含換局）
- Wake Lock API（防止螢幕休眠）
- 一鍵歸零（含確認對話框）
- 完整離線支援（Service Worker 快取）

**安裝：** 開啟 `/scoreBoard/` 後，點選「加入主畫面」即可安裝為獨立 App。

**適用場景範例：**

| 場景 | 建議模板 | 說明 |
|------|---------|------|
| 羽球 | 羽球 (21分制) | 21 分 Deuce，最多 30 分，共 3 局 |
| 桌球 | 桌球 (11分制) | 11 分 Deuce，共 5 局 |
| 籃球 | 籃球 | 倒數計時 10 分鐘 / 節，犯規計數，共 4 節 |
| 排球 | 排球 (25分制) | 25 分 Deuce，共 5 局 |
| 麻將 | 麻將 | 自訂局名循環（東風局→南風局…），快捷按鈕 ±100/+500/+1000 |
| 其他球類 / 桌遊 | 一般模式 | 自訂所有參數 |

---

### 📖 淨讀器 PureReader (`pureReader/`)

> 過濾廣告，還原乾淨的網頁閱讀體驗

**功能：**
- 貼上任意網址（可省略 `https://`），透過**四層正文萃取引擎**（站點特化規則 → Mozilla Readability → 內容密度啟發式 → JSON-LD 備援）自動提取乾淨正文與圖片，並顯示預估閱讀時間與字數
- **貼上內容／匯入網頁模式**：遇到 Cloudflare 真人驗證或需登入網站時，可切換至此模式一鍵貼上剪貼簿富文本／純文字／Markdown，或直接匯入 `.html`／Android Chrome 離線下載的 `.mhtml`（自動拆封並還原內嵌圖片）進行無廣告閱讀
- **對沖競速代理（Hedged Race）＋自動備援**：直連快取通道（Wikipedia／GitHub Markdown）、自有 CF Worker 代理、AllOrigins、CodeTabs 與 **Jina 無頭瀏覽器渲染**；偵測到 Bot 驗證頁或動態 SPA 空殼時自動穿透／升級渲染，支援 GBK／Big5／Shift_JIS 自動轉碼不亂碼
- DOMPurify 語意化淨化，保留程式碼區塊、表格、圖說與 PTT 可摺疊推文，還原 `<noscript>`／懶加載圖片並附帶防盜連 `no-referrer`，同時清除隱藏浮水印、反爬蜜罐與零寬字元
- 提供站內**強制重抓**與**無頭瀏覽器深度渲染重抓**，小說模式啟用／自動偵測直接復用原始 HTML 免重抓
- 支援 **Web Share Target**：安裝後可從瀏覽器分享選單直接傳送網址閱讀
- 支援 PureReader Userscript 預存目前章節起算的 **10／50／100 章**，可直接送到 PWA 或儲存為本地章節檔案
- PWA 離線書庫可將單本小說目前已預存的全部正文下載為 `.purereader.json` 章節檔案，並可用既有匯入功能重新還原
- Userscript 小說閱讀與預存目前支援 m.biquge.tw、look.thisiscm.com、look.twword.com 與 **czbooks.net**
- 對 czbooks 等有流量防護的站點使用較慢的隨機抓取間隔；遇到 HTTP 403／429 或 Cloudflare 驗證頁時會延遲重試
- 深色 / 淺色模式切換（跟隨系統偏好，可手動覆蓋）
- **字體大小調整**（5 級，閱讀時顯示）
- Userscript 閱讀模式可切換 **全螢幕／適中／書頁** 三種正文寬度，並記住選擇
- 一鍵**複製全文**為純文字（含標題與來源網址）
- 完整離線支援（Service Worker 預快取核心模組與 CDN 函式庫，並排除代理回應避免快取污染）

**安裝：** 開啟 `/pureReader/` 後，點選「加入主畫面」即可安裝為獨立 App。

**Userscript 預存：** 只需安裝單一檔案 [PureReader 完整 Userscript](./pureReader/pure-reader.user.js)。它同時包含快速小說閱讀模式與預存功能；於工具列點選「預存」，選擇 10、50 或 100 章，再選擇「直接送 PWA」或「本地檔案」。桌面支援時可指定檔名與位置；手機會開啟系統分享面板，可選擇「儲存到檔案」。之後在 PWA 首頁的「資料備份與還原」選擇「匯入備份／章節」，即可將本地章節檔案合併到離線書庫。舊版快速小說腳本及獨立橋接腳本應先停用或移除，避免重複執行。

預存開始後會鎖定儲存方式、章數與 PWA 網址，避免流程中途切換；可使用「取消」中止直接傳送，或在本地檔案等待儲存時選擇「取消預存」。

---

### 🧰 PDF 工坊 (`pdfEditor/`)

> 完全在裝置本機處理的 PDF 頁面整理與文字標註工具，文件不會上傳伺服器

**功能：**
- 開啟或拖放一份／多份 PDF，直接合併成同一份文件
- PDF 頁面預覽、縮圖導覽、縮放與頁碼顯示
- 拖曳排序，並提供手機可用的逐頁上移／下移按鈕
- 單頁或多頁選取、順時針旋轉與刪除
- 將選取頁面擷取成獨立 PDF
- 加入多行文字標註，支援繁體中文、字級與顏色設定
- 文字標註可直接拖曳位置或使用 Delete 鍵刪除
- 開啟需要使用者密碼的 PDF；密碼僅保留於當次記憶體
- 自由畫筆、半透明螢光筆、矩形框與箭頭標註
- 加入圖片、透明印章與手寫簽名
- 插入 A4 直向／橫向空白頁，或將多張圖片轉成 PDF
- 依 `1-3, 6, 9-12` 格式批次選取頁面
- 填寫文字、勾選框、下拉選單與單選 PDF 表單，套用後扁平化
- IndexedDB 自動儲存目前草稿；加密文件還原時會重新詢問密碼
- 最近使用文件清單、深色模式與更多鍵盤快捷鍵
- 支援 Web Share Target，可從系統分享選單將 PDF 傳入已安裝的 PWA
- 最多 40 步復原／重做
- 匯出下載、File System Access 另存新檔及系統分享
- 支援 PWA File Handling API，可從作業系統以 PDF 工坊開啟 `.pdf`
- OCR 支援橫書與直書（繁體中文直排）兩種辨識方向，全部在本機完成
- PDF.js 與 pdf-lib 固定版本隨 App 快取，安裝後可完整離線使用

**隱私：** 所有 PDF 解析、編輯和輸出都在瀏覽器內完成，不會將文件傳送到後端。

**加密文件：** 密碼不會寫入自動草稿。由於瀏覽器端寫入元件無法直接重組加密 PDF 物件，受密碼保護的頁面會在匯出時以高解析方式重建成新的無密碼 PDF。

**安裝：** 開啟 `/pdfEditor/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### 🕵️ 勿虛心假意 — 體驗遊戲結算 (`undercoverGame/`)

> 法會體驗遊戲後台：控場講師儀表板＋助理主持人手機掃碼結算，支援離線單機模式

**功能：**
- 儀表板建立活動、列印信封 QR 貼紙與工作人員對照表（A、B 兩套各 13 個，全場固定，可更新重組）
- 依人數自動分組與好壞比例，各組獨立組別 QR 碼讓手機加入
- 每回合由主持人選任務並顯示任務 QR 碼；開始／暫停；5 分鐘到由主持人確認超時
- 手機掃信封綁定座位、掃 3 位隊員自動判定成敗原因與扣除存款／特休，可撤銷
- 隨時掃信封查詢角色、角色卡應填剩餘量與資源使用記錄
- 離線單機：手機自行建立組別、選任務、計時，不同步
- Firebase Realtime Database（pwa-boardgame）同步；詳見 [undercoverGame/README.md](./undercoverGame/README.md)

**安裝：** 開啟 `/undercoverGame/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### ☁️ htmlShare — 單頁 HTML 與網址轉頁分享工具 (`htmlShare/`)

> 上傳一份 HTML 檔案，或將長網址（如 Google Apps Script）包裝成附帶預覽圖與介紹文字的短網址分享給其他人瀏覽

**功能：**
- **網址轉頁（短網址＋社群預覽）**：輸入長網址（如 GAS `/exec`）、自訂標題與介紹文字，支援自動產生 1200×630 質感預覽圖（6 種配色＋角落標籤）、上傳/貼上圖片裁切壓縮、或外部圖片網址，並提供即時 LINE 分享卡片預覽；支援立即跳轉、轉場預覽頁、全螢幕內嵌三種開啟模式，以及 LINE 內強制以外部預設瀏覽器開啟（`?openExternalBrowser=1`）
- 拖放或選擇 `.html` 檔案上傳，也可直接貼上 HTML 原始碼
- 上傳後立即取得一個短網址（`.../s/xxxxxxxx`）與對應 QR Code，方便手機掃描分享
- 一鍵複製連結、開啟新分頁預覽
- 本機瀏覽器保留上傳紀錄（僅存在自己裝置上，不會上傳到任何地方）
- 在上傳紀錄裡可以把某筆分享**更新成新版本**（換掉內容或轉導目標網址，短網址不變），只有原本上傳的那個裝置能更新，別人拿到連結沒辦法竄改
- 單檔上限 5MB（預覽圖上限 2MB），任何人只要有連結就能上傳與瀏覽

**安裝：** 開啟 `/htmlShare/` 後，點選「加入主畫面」即可安裝為獨立 App。

**後端：** 沿用 `pureReader` 既有的 `purereader-proxy-cf` Worker（同一個 Cloudflare Worker 身兼 CORS 代理與 htmlShare 上傳／分享，不用另外部署）。首次啟用 htmlShare 功能，只需在 `purereader-proxy-cf/` 建立一次 R2 bucket 並重新部署（見 `purereader-proxy-cf/README.md`），htmlShare 前端已預設指向這個 Worker 的網址。

---

### 📱 QRCode 產生器 (`qrCodeGenerator/`)

> 輸入或貼上任意網址／文字，產生可美化、下載與分享的 QR Code（從 QRPWA 內建同名小工具抽取而來，獨立成一個可安裝的 App）

**功能：**
- 輸入或貼上任意網址／文字，即時產生 QR Code 圖片（QRious 引擎，純前端本機產生，內容不會上傳到任何伺服器）
- 美化選項（選填）：標題（頁首色塊／QR 下方純文字兩種樣式）、副標題、QR 本身顏色與頁首色塊／中央 LOGO 顏色（各 4 組精選深色組合，避免掃描失敗）
- 中央內容：可放最多 4 個字的文字徽章、6 種常用服務圖示（LINE／FB／IG／YouTube／TikTok／URL），或上傳自訂圖片（自動置中裁切並壓縮）
- 依內容長度與是否有中央美化自動選擇容錯等級；內容過長時會優雅降級（自動拿掉中央美化改產生一般 QR）或提示改用短網址，絕不靜默產生無法掃描的 QR
- 下載 PNG 圖片、複製原始網址／文字、透過 Web Share API 一鍵分享（可連同圖片檔一起分享，LINE 等 App 皆可在系統分享清單選擇）
- 支援作為系統「分享目標」：從瀏覽器或其他 App 的分享選單選擇本工具，會自動帶入分享內容並產生 QR Code
- 完整離線支援（Service Worker 快取）

**安裝：** 開啟 `/qrCodeGenerator/` 後，點選「加入主畫面」即可安裝為獨立 App。

### 📝 互動題本 (`interactiveWorkbook/`)

> 講師開課程、匯入題目（JSON），學員以六碼代碼加入分組作答，講師端即時比較與投影各組答案

**功能：**
- 講師自訂課程名稱與密碼建立課程，系統產生**六碼加入代碼**（密碼以 PBKDF2-SHA256 加鹽雜湊儲存，不存明文）
- 題目完全由 **JSON 匯入**，可先下載範本；支援單行／多行文字、數字、日期、單選、多選（可限定恰好選 N 項）、可增減的清單、可增減列數的表格
- 學員輸入代碼 → 選（或新增）組別 → 填姓名即可作答；同課程相同組別共用一份答案（已取消原本的「單位」欄位）
- 依課程進度**逐題開放／關閉**練習，未開放的題目學員無法進入或查看；也可**單獨刪除某一題**（連同各組該題答案），題號自動遞補
- 學員作答畫面固定顯示**自己的組別與姓名**，可當場確認並「更正」
- 講師端**即時**看到各組答案（Firebase onValue，不需重新整理），可依欄位對齊比較、切換單組、簡潔投影模式
- 儲存採 revision 交易比對，多台裝置同時作答不會互相覆寫
- 學員加入 QR Code 全螢幕投影；匯出全部答案 JSON／CSV，JSON 可再匯入還原
- 清除單題答案、刪除小組、重置課程、刪除整個課程

**安裝：** 開啟 `/interactiveWorkbook/` 後，點選「加入主畫面」即可安裝為獨立 App。

**後端：** Firebase Realtime Database（與 `liveInteraction` 共用 `pwa-boardgame` 專案），匿名登入，資料路徑 `artifacts/interactiveWorkbook/public/data/courses/<六碼代碼>`。**首次使用前必須在 Firebase 主控台設定資料庫規則**，內容見 `interactiveWorkbook/database.rules.json`，詳細說明見該資料夾的 `README.md`。

---

### 🗓️ 工作行程記錄 (`workLog/`)

> 往返各客戶時記錄抵達／離開時間、地點、工作內容與成果，每日覆盤後匯出日報寄給主管，月底匯出工時統計表

**功能：**
- **抵達打卡**：一鍵選取常用地點（依使用次數排序）或輸入新地點，抵達時間預設為現在、可修改
- **GPS 定位（可關閉）**：打卡時記錄座標；常用地點第一次打卡會自動記住座標，之後到 300 公尺內自動選取該地點
- **離開計算時長**：進行中卡片即時顯示停留時間，離開時自動計算時長（支援跨午夜）；行程之間自動標示「移動／空檔」時間
- **自動離開偵測**（可在設定關閉、調整距離）：已打卡時持續比對與打卡點的距離，超過 300 m 提示是否離開、超過 1 km 自動結束打卡（可一鍵復原）；需連續 2 次在範圍外才判定，誤差 > 150 m 的定位略過
  - PWA 只有在前景時能讀取定位：App 在背景／鎖屏期間離開，會在下次開啟 App 時補判；15 分鐘內有確認在場就直接採用，否則以「最後在場時間／依距離推算的時間」記錄並標示「離開時間待確認」，覆盤與日報頁會提示修正
  - 已打卡狀態下直接在下一個地點打卡，會自動結束上一個行程
- **本日待辦**：可一次貼上多行；抵達客戶時從待辦、常用工作內容快速點選本次工作內容，也可自行輸入
- **帶入前一工作日**：一鍵帶入前一工作日未完成待辦＋「明日計畫」
- **每日覆盤**：逐項填寫工作成果、勾選待辦完成、撰寫今日總結與明日計畫
- **單日報告**：產生純文字日報，可一鍵「寄信給主管」（mailto，自動帶入收件人／副本／主旨）、複製全文或透過系統分享（LINE／Teams…）
- **每月統計**：出勤天數、駐點總時數、依地點時數與占比、每日明細；匯出「統計表 CSV」與「行程明細 CSV」（含離開方式與是否待確認；UTF-8 含 BOM，Excel 開啟不亂碼）
- 可補登／編輯／刪除任一天的行程，常用地點與常用工作內容可自訂與排序
- **資料只存在本機**（localStorage），可匯出 JSON 備份、匯入合併或取代（換手機用）
- 完整離線支援（Service Worker 快取）

**安裝：** 開啟 `/workLog/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### 📋 服務人員調查 (`staffSurvey/`)

> 天達堂區幹部用手機查閱服務人員資料、直接做排班問卷，並把結果寫回〈服務人員名冊〉xlsx；資料只在手機端、加密保存、不上傳

**功能：**
- **匯入名冊 xlsx 一次就記住**：讀取〈服務人員名冊〉與〈參考名冊〉，之後不用每次找檔案
- **PIN 加密**：名冊、原始 xlsx、問卷答案以 PIN 衍生的 AES-256-GCM 金鑰加密存在 IndexedDB；離開 App 逾時自動上鎖
- **搜尋與篩選**：姓名、編號、區、班別、帶隊角色、社團；依區、問卷狀態（未填／已填／待寫回）、來源篩選
- **人員資料頁**：基本資料、115 年各班出席、服務紀錄（場次、平日天數、7 天內重複、廚務／服務組／禮節／忠恕／交通）、資料備註、問卷摘要（電話可直接撥打）
- **問卷調查**：沿用〈天達堂服務人員問卷〉7 部分 31 題，自動帶入名冊的姓名／區／乾坤／年齡，邊填邊自動儲存；名冊外新人也能填，同名時提示改記在名冊人員名下
- **寫回名冊**：以原檔為底（保留格式、公式、下拉選單）填入黃底欄「工作狀態…116年意願備註」，新人加在最後一列，另新增〈問卷明細〉工作表；可下載或分享
- 匯入線上問卷網頁存下的 `.json`、匯入本 App 匯出的 xlsx 可合併多支手機的進度、加密備份／還原
- 頁面 CSP 禁止對外連線；ExcelJS 內建於 `vendor/`，完整離線支援

**安裝：** 開啟 `/staffSurvey/` 後，點選「加入主畫面」即可安裝為獨立 App（iPhone 務必安裝，避免 Safari 清除久未使用網站的資料）。詳細規則見 `staffSurvey/README.md`。

---

### 🔎 人才庫查詢 (`talentPool/`)

> 匯入〈天達堂人才庫總名冊〉xlsx 後，用手機快速搜尋、篩選人選，勾選後一鍵複製或分享到 LINE；資料只存在手機、不上傳

**功能：**
- **匯入一次就記住**：讀取〈確定的姓名〉與〈姓名疑似可用〉兩張工作表（後者標示「待校核」），存在 IndexedDB
- **搜尋**：姓名、編碼、道職、區域、單位、推薦組別及 2022–2026 歷年職務／班別全文，可多關鍵字
- **篩選**：名冊來源、乾坤、區域、年齡區間、2026 出席次數、服務年數、推薦組別（任一／全部）、道職、主要單位、參與項目（可選年度）
- **人員資料頁**：基本資料、歷年職務依來源分組（禮節辦道日期、忠恕輪值、服務分組…）、校核評語
- **勾選與分享**：可全選目前結果；自訂標題、要帶的欄位、單行／分行格式，預覽可修改，一鍵複製、分享 LINE 或系統分享
- 頁面 CSP 禁止對外連線；ExcelJS 內建於 `vendor/`，完整離線支援

**安裝：** 開啟 `/talentPool/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### 📅 天達堂 116 年排班台 (`tdSchedule/`)

> 整合天達堂 116 年行事曆（v9.2）、377 位人員名冊與規則檢查引擎，支援依區設定固定組別與依日期／區域排定無組別勤務

**功能：**
- **依區排人**：依區域切換，直接設定廚務組（1–7 組、機動組）、服務組（A–J 組）、禮節隊（各區 1/2 隊、基新隊）與交通隊成員，自動連動至全年對應時段；禮節隊支援一鍵帶入 115 年名單
- **無組別勤務排人**：忠恕輪值、洗碗、大典前晚、協辦、青年班廚務等依 `(日期, 區域)` 輸入姓名或從依親和度／出勤次數排序的候選名單挑選
- **本區人員名冊與抽屜**：依區瀏覽、搜尋與批量建人，點擊人員或時段可開啟抽屜檢視時間軸與調區影響試算
- **全年排班表與總表矩陣**：提供排人清單與總表矩陣雙模式檢視
- **年長者手機大字簡化版**：頂部一鍵切換「大字版／標準版」，放大內文與按鈕觸控範圍（18–20px）、單欄卡片式名冊、滿版輸入與 4 鍵大字底部導覽，不截斷姓名
- **即時規則檢查與匯出**：內建 `A1–A11`、`P1–P12` 規則檢查、`D1–D16` 籌備議題紀錄、復原上一步、自動排人、CSV 匯出與 JSON 備份還原
- 資料只存在本機瀏覽器（`localStorage`），CSP 禁止對外連線，完整離線支援（Service Worker 快取）

**安裝：** 開啟 `/tdSchedule/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### 🎙️ Suno 錄音轉 MP3 (`sunoRecorder/`)

> 貼上 Suno 的 Embed 分享碼，在 Chrome 錄下分頁音訊，自動裁掉前後空白並轉成 MP3 下載

**功能：**
- **貼上即載入**：支援 Embed `<iframe>` 分享碼、`suno.com/song/…` 連結或歌曲 ID；會從分享碼自動帶入歌名，並保留最近 20 首
- **分頁音訊錄製**：用 `getDisplayMedia` 選「此分頁」＋「分享分頁音訊」；以 AudioWorklet 直接擷取 48 kHz 原始 PCM（不經 Opus 壓縮，避免兩次有損轉換）
- **自動取得歌曲長度與歌名**：透過 `purereader-proxy-cf` 代理讀取 Suno embed 頁面中的 `duration` 與 `<title>`；取不到時可照播放器顯示手動輸入（例如 `3:42`），會記在「最近使用」
- **播完自動停止**：有歌曲長度時，從第一個聲音起算「長度＋8 秒」自動停止（多錄 8 秒供比對循環）；沒有長度時改為持續靜音 N 秒停止
- **處理 Suno 循環播放**：取第一遍開頭 5 秒當指紋，以 FFT 正規化互相關在後段找出第二遍的起點，切在第一遍結尾；有長度時只在「長度 −3～+12 秒」範圍搜尋，比對失敗則改以「聲音開始＋歌曲長度」截斷
- **手動保留長度**：可直接輸入輸出 MP3 的總長度（如 `3:40.5`）並設定結尾淡出秒數，按「自動」恢復自動計算
- **自動裁切前後空白**：依靜音門檻（預設 -50 dBFS）找出第一個／最後一個有聲音的位置，保留開頭 0.1 秒、結尾 0.8 秒餘韻，加極短淡入淡出避免爆音；波形圖顯示保留／裁掉範圍，可調整後重新轉檔
- **MP3 轉檔**：lamejs（本地 `vendor/`，離線可用）在 Web Worker 中編碼，128–320 kbps 可選（預設 320），寫入 ID3 歌名標籤
- 全部在瀏覽器內處理，不上傳任何檔案；僅支援電腦版 Chrome／Edge

**安裝：** 開啟 `/sunoRecorder/` 後可安裝為 App；若 App 視窗中沒有「此分頁」選項，改用一般 Chrome 分頁開啟。

---

### 📸 活動照片募集 (`photoCollect/`)

> 活動現場手機掃碼上傳照片、或貼上 Google 相簿／雲端硬碟共用連結批次匯入，自動依流程表與輪站課程歸類並供 MV Studio 同步下載

**功能：**
- 免安裝／免登入即可掃碼上傳（支援加到手機主畫面 PWA、離線佇列續傳、自動讀取 EXIF 拍攝時間與 GPS、前端長邊縮圖壓縮省流量）
- 支援貼上 Google 相簿公開分享連結或 Google 雲端硬碟公開資料夾連結，預覽縮圖並批次匯入至 R2（自動去重與每日額度控管）
- 支援單日與多日營隊流程表、輪站／分站課程（關卡熱度表與時段自動對應）、小隊與環節照片募集進度統計
- 內建活動相簿瀏覽（`/album.html`）、「我傳的照片」（`/mine.html`）與主辦者準備中心（`/admin`），支援 Google 帳號登入管理與自訂 LINE/FB 分享預覽卡
- 後端採用 Cloudflare Worker + R2（`https://mv-photo-collect.ikt-checkin.workers.dev`），每日排程自動清除過期活動照片

**安裝：** 開啟 `/photoCollect/`（自動導向 `https://mv-photo-collect.ikt-checkin.workers.dev/`）或掃描活動專屬 QR Code 後，點選「加入主畫面」即可安裝為獨立 App。

**部署與本機測試：**
- 部署至 Cloudflare Worker：`cd photoCollect && bash scripts/deploy.sh`
- 本機開發與端對端測試：先啟動 `npx wrangler dev --local --port 8788`，再執行 `BASE_URL=http://localhost:8788 node test/e2e.mjs`

---

### 📚 隨身閱讀 PocketReader (`pocketReader/`)

> 將常用書籍、PDF、EPUB、Word、網頁文章與背誦筆記集中儲存在手機離線觀看，支援純文字重排放大縮小、雙指縮放、背誦遮罩、語音朗讀與跨裝置雲端同步

**功能：**
- **純文字重排與雙指縮放**：將各類文件轉為可無段調整字級（14–44 px）、行距、欄寬、黑／明／楷／等寬字體與 5 種紙感／夜間／高對比主題，手機直接雙指捏合張開即可縮放字體不跑位
- **多格式匯入與離線 OCR**：支援貼文字／Markdown、PDF（智慧抽字重組橫／直排，且可切換回原版 PDF 檢視）、掃描版 PDF 本機離線 Tesseract OCR（橫排與繁中直排）、EPUB 電子書、Word (`.docx`)、網頁擷取及 PWA Share Target
- **背誦與朗讀輔助**：逐句遮罩（按句／按短語）、首字提示（1～2 字）、`{{自訂挖空}}` 與關鍵詞彙挖空、經典直書模式 (`vertical-rl`)、Web Speech TTS 朗讀（語速、單段／全章／A-B 循環）
- **跨全書庫即時全文檢索**：一鍵跳轉至相符書本的對應章節與段落，支援分類整理與置頂
- **跨裝置雙向雲端同步與分享訂閱**：透過 `pocketReader/worker/`（Cloudflare Worker + R2）以同步碼＋密碼同步文字、書籤、進度與原版 PDF（附配對 QR Code）；可將單本或整個分類產生 8 碼分享碼／訂閱連結隨時推送更新；亦支援本機 JSON 完整備份還原
- 詳見 [`pocketReader/README.md`](./pocketReader/README.md)

**安裝：** 開啟 `/pocketReader/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### 🧭 問地圖 Ask Maps (`askMaps/`)

> 台灣可用的 AI 對話式地圖與路線規劃助手：連續多輪語音／文字對話找地點、整合評論摘要與並排比較卡片，支援免費台灣圖資與 Google Maps 雙引擎路線導航

**功能：**
- **連續多輪對話找地點與路線**：以 Gemini Interactions API 搭配 Google Maps Grounding 與 Google Search Grounding，支援依情境連續追問篩選（有插座、好停車、素食友善…）與多站順路串接
- **語音連續對話**：繁體中文語音輸入＋AI 摘要語音播報，支援「播報後自動續聽下一句」連續對話與即時插話
- **地點比較卡片與評論摘要**：整理評分、評論數、營業狀態、優缺點摘要與停車建議；支援標籤篩選、排序與並排比較表
- **雙引擎地圖與路線**：預設零 Google Key 即使用台灣國土測繪中心 (NLSC)／Carto／OSM 圖資＋OSRM 路線；設定頁選填 Google Maps API Key 可升級 Google Places 照片／即時營業與 Routes **機車／大眾運輸**路線
- **一鍵導航與收藏備份**：多站最佳化排序、匯出 Google Maps 多點導航連結與 LINE 分享文字、分類收藏＋個人備註、本機 JSON 備份（自動剔除 API Key）
- 詳見 [`askMaps/README.md`](./askMaps/README.md)

**安裝：** 開啟 `/askMaps/` 後，點選「加入主畫面」即可安裝為獨立 App。

---

### 🧭 PWA 總覽 App Hub (`appHub/`)

> 快速搜尋並開啟本專案所有已安裝／可安裝的 PWA 工具，新增工具時清單會自動更新

**功能：**
- 列出目前所有 PWA 工具，附圖示與簡短說明
- 即時搜尋（工具名稱、說明、分類皆可比對）
- 點選卡片直接開啟該工具
- 清單資料來自 `apps.json`，由 `scripts/generate-apps-index.mjs` 掃描 `publishHTML/` 下每個子目錄的 `manifest.webmanifest`（或退回解析 `index.html` 的 `<title>`／`<meta name="description">`）自動產生，**不需要手動維護**
- GitHub Actions 部署流程（`.github/workflows/deploy.yml`）會在每次推送到 `main` 時自動重新產生 `apps.json`，因此正式站台上的總覽一律反映當下 repo 的最新工具清單
- 完整離線支援（Service Worker 快取；`apps.json` 採 Network First，連線時優先取得最新清單）

**安裝：** 開啟 `/appHub/` 後，點選「加入主畫面」即可安裝為獨立 App。

**本機重新產生清單：** `node scripts/generate-apps-index.mjs`

---

## 技術架構

| 項目 | 說明 |
|------|------|
| 語言 | HTML / CSS / JavaScript |
| UI 框架 | 多數工具使用 React 18 UMD；PDF 工坊使用原生 ES Modules |
| JSX 編譯 | React 工具使用 Babel Standalone；PDF 工坊不需要編譯 |
| 圖示 | 內嵌 SVG 元件（仿 lucide-react 風格） |
| 樣式 | 多數工具使用 Tailwind CSS Play CDN；PDF 工坊使用獨立響應式 CSS |
| PWA  | Web App Manifest + Service Worker |
| 快取策略 | Stale-While-Revalidate（支援離線） |
| 介面語言 | 繁體中文（zh-TW） |

---

## 目錄結構與 PWA Scope 設計

**每個工具都放在獨立子目錄**，擁有專屬的 PWA Scope，讓手機可以將每個工具分別安裝為獨立的 App，互不干擾。

```
publishHTML/
├── playDices/                   # 骰子搖搖 PWA（scope: ./，解析為 …/playDices/）
│   ├── index.html               # 主頁面（含所有 HTML/CSS/JS）
│   ├── manifest.webmanifest     # PWA 設定（scope、icon、name…）
│   ├── sw.js                    # Service Worker（僅管理此工具的快取）
│   └── icons/
│       ├── playDices-192.svg    # App 圖示 192×192
│       └── playDices-512.svg    # App 圖示 512×512
├── scoreBoard/                  # 萬用計分板 PWA（scope: ./，解析為 …/scoreBoard/）
│   ├── index.html
│   ├── manifest.webmanifest
│   ├── sw.js
│   └── icons/
│       ├── scoreBoard-192.svg
│       └── scoreBoard-512.svg
├── mahjongPractice/             # 台灣麻將練習 PWA（scope: ./，解析為 …/mahjongPractice/）
│   ├── index.html
│   ├── manifest.webmanifest
│   ├── sw.js
│   └── icons/
│       ├── mahjongPractice-192.svg
│       └── mahjongPractice-512.svg
├── pureReader/                  # 淨讀器 PureReader PWA（scope: ./，解析為 …/pureReader/）
│   ├── index.html
│   ├── extractor.js             # 對沖競速代理、編碼解碼、Markdown 轉換與四層正文萃取引擎
│   ├── manifest.webmanifest
│   ├── sw.js
│   └── icons/
│       ├── pureReader-192.svg
│       └── pureReader-512.svg
├── pdfEditor/                   # PDF 工坊 PWA（scope: ./，解析為 …/pdfEditor/）
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── manifest.webmanifest
│   ├── sw.js
│   ├── vendor/                  # 固定版本 PDF.js 與 pdf-lib
│   └── icons/
│       ├── pdfEditor-192.svg
│       └── pdfEditor-512.svg
├── photoCollect/                # 活動照片募集（Cloudflare Worker + R2 + PWA）
│   ├── index.html               # App Hub 入口與自動導頁
│   ├── manifest.webmanifest     # PWA 設定（指向 Worker 服務）
│   ├── src/                     # Cloudflare Worker 後端（上傳、相簿匯入、排程清理）
│   ├── public/                  # 前端靜態頁面（上傳、相簿、準備中心、Service Worker）
│   ├── scripts/                 # 部署與打包腳本（deploy.sh、build-download.sh）
│   ├── test/                    # E2E 自動化測試（e2e.mjs）
│   └── wrangler.toml            # Cloudflare Worker 與 R2 設定
└── README.md
```

---

## 新增工具說明

每個新工具必須放在**獨立子目錄**，並擁有自己的 `manifest.webmanifest` 與 `sw.js`，這樣手機才能將它安裝為獨立的 App。

### 步驟

1. **建立子目錄** `yourTool/`，並在其中建立以下檔案：

   ```
   yourTool/
   ├── index.html               # 工具主頁面（含所有 HTML/CSS/JS）
   ├── manifest.webmanifest     # PWA 設定
   ├── sw.js                    # Service Worker
   └── icons/
       ├── yourTool-192.svg     # 圖示 192×192
       └── yourTool-512.svg     # 圖示 512×512
   ```

2. **設定 `manifest.webmanifest`**，關鍵欄位如下（複製 `scoreBoard/manifest.webmanifest` 再修改）：

   ```json
   {
     "id": "yourTool",
     "name": "工具全名",
     "short_name": "短名稱",
     "start_url": "./",
     "scope": "./",
     "icons": [
       { "src": "./icons/yourTool-192.svg", "sizes": "192x192", "type": "image/svg+xml", "purpose": "any" },
       { "src": "./icons/yourTool-512.svg", "sizes": "512x512", "type": "image/svg+xml", "purpose": "any" },
       { "src": "./icons/yourTool-512.svg", "sizes": "512x512", "type": "image/svg+xml", "purpose": "maskable" }
     ]
   }
   ```

   > **重要：**
   > - `id` 必須是**每個工具唯一的字串**（如工具名稱），**不可**所有工具都用 `"./"`。
   >   macOS Chrome 比對 `id` 時不展開相對路徑，若多個工具都寫 `"./"` 會被識別為同一個 App，導致後安裝的工具顯示先前工具的圖示。
   > - `scope` 與 `start_url` 使用 `"./"` 即可（從 manifest 所在目錄解析，自動指向該工具的子目錄）。
   > - 不可寫成絕對路徑（如 `"/yourTool/"`），在 GitHub Pages 等子目錄部署環境會從網域根解析，造成安裝後 404。

3. **設定 `sw.js`**（複製 `scoreBoard/sw.js`，將所有 `scoreBoard` 改為 `yourTool`）：

   ```js
   const CACHE_NAME = `yourTool-v1`;
   const SHARED_CACHE = `yourTool-shared-v1`;
   const ALL_CACHES = [CACHE_NAME, SHARED_CACHE];
   // …其餘邏輯不變
   ```

4. **在 `index.html` 的 `<head>` 加入 PWA meta**：

   ```html
   <link rel="manifest" href="./manifest.webmanifest">
   <link rel="icon" type="image/svg+xml" href="./icons/yourTool-192.svg">
   <link rel="apple-touch-icon" href="./icons/yourTool-192.svg">
   <meta name="mobile-web-app-capable" content="yes">
   <meta name="apple-mobile-web-app-capable" content="yes">
   ```

   > **注意：** `<link rel="icon" type="image/svg+xml">` 必須加入，macOS Chrome 依賴此標籤顯示 PWA 圖示；遺漏時會退回顯示 App 名稱的第一個字。

5. **SVG 圖示的 `id` 屬性須以工具名稱為前綴**，避免多個圖示在相同渲染環境中產生衝突：

   ```xml
   <!-- 錯誤：通用 id 可能跨檔衝突 -->
   <linearGradient id="bg" ...>
   <!-- 正確：加工具名稱前綴 -->
   <linearGradient id="yourToolBg" ...>
   ```

6. **在 `index.html` 底部加入 Service Worker 註冊**：

   ```html
   <script>
     if ('serviceWorker' in navigator) {
       window.addEventListener('load', () =>
         navigator.serviceWorker.register('./sw.js')
           .catch(err => console.warn('[SW] Registration failed:', err))
       );
     }
   </script>
   ```

### 新工具會自動出現在「PWA 總覽」嗎？

會。只要新目錄有 `manifest.webmanifest`（建議）或至少 `index.html` 有 `<title>`／`<meta name="description">`，
`appHub/` 的清單就會在下次部署時自動包含它，不需要另外手動編輯任何清單檔案。想在本機先看到效果，
執行一次 `node scripts/generate-apps-index.mjs` 重新產生 `appHub/apps.json` 即可。

---

### 為何每個工具需要獨立 Scope？

PWA 的「可安裝性」取決於 `manifest.webmanifest` 中的 `scope` 欄位。若多個工具共用相同的 scope（例如根目錄 `"/"`），行動瀏覽器會認為它們是**同一個 App**，導致後安裝的工具覆蓋前一個，無法同時在主畫面保留兩個獨立圖示。

將每個工具放在獨立子目錄並設定對應的 `scope`，瀏覽器即可識別為不同的 App，使用者便能分別安裝、各自出現在主畫面。
