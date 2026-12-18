# 互動題本｜無頭煙霧測試

不需要真的 Firebase，也不會碰到線上資料：用一個**記憶體版的假 RTDB** 取代
`modules/firebase.js`，再用 Playwright 開兩個瀏覽器分頁（講師、學員）跑完整流程。

## 怎麼跑

需要 node 與 playwright（chromium）。

```bash
# 測這個資料夾的上一層（也就是 interactiveWorkbook 本身）
IW_SRC=.. ./run.sh

# 或指定任何一份程式碼副本
IW_SRC=/path/to/interactiveWorkbook ./run.sh

# 換埠號（預設 8791）
IW_PORT=9000 IW_SRC=.. ./run.sh
```

非零 exit code 代表失敗。**任何一個瀏覽器 console error 或 pageerror 都算失敗**，
這是最有價值的一道防線——多數回歸會先以未攔截的例外現形。

## 13 個情境

| # | 情境 | 守住什麼 |
|---|---|---|
| S1 | 講師建課 | 建課與密碼雜湊流程 |
| S2 | 匯入題目 JSON | 八種欄位型別都能匯入 |
| S3 | 開放題目 | 題目開關 |
| S3b | 講師建立小組 | 講師預先命名（新版預設） |
| S4 | 學員加入 | 下拉／自由輸入兩種組別欄位、加入確認 |
| S5 | 作答與儲存 | 八種欄位型別的輸入與存檔 |
| S6 | 講師即時看到 | onValue 即時同步 |
| S7 | 匯出 JSON | 匯出內容正確 |
| S8 | 存檔衝突保護 | revision 樂觀鎖沒被繞過 |
| S9 | 舊資料自動遷移 | **舊格式課程的答案不會壞，且遷移幂等** |
| S10 | 投影五模式與狀態點 | 四模式可切、綠點正確、字級只改 CSS 變數 |
| S11 | 編輯題目與封存還原 | **取消修改等同沒發生（逐位元組比對）**、封存不進匯出、還原預設關閉且有註記 |
| S12 | 橘點 | 欄位 focus 會寫活動標記、且只亮在該題 |
| S13 | 投影舞台與投影視窗 | 本機全螢幕第一頁是題目、→ 進答案、← 回題目；舞台文字不小於 28px、Esc 回控制台；另開投影視窗會跟著控制台切模式；舞台上按加入代碼開 QR 頁，有投影視窗時「顯示 QR」改在投影視窗顯示、兩邊都能收起；投影視窗縮小到放不下時，→ 先往下捲、捲到底才翻頁，控制台 ▲ ▼ 只捲動且屏數同步 |
| S14 | 重設講師密碼 | 課程設定裡重設密碼：目前密碼錯、兩次不一致會擋下；成功後舊密碼失效、新密碼可用 |
| S15 | 更新題目並保留答案 | 課程已有答案時匯入 JSON：依序對應原 QID、保留現有答案、受影響欄位自動替該組存封存紀錄、多題新增（預設關閉）、少題封存 |
| S17 | 圖片欄位 | 用「更新題目」加入 image 欄位；學員上傳 2000×1500 PNG → 壓成長邊 ≤ 1600 的 JPEG、存在 `images/<CODE>/<gid>/<qid>/<id>`、答案只存 ID；講師全覽／單題出現縮圖、可放大、狀態點為綠；存檔前換圖立即刪前一張、存檔後刪舊圖；JSON／CSV 匯出不含 `data:image` |
| S18 | 個人題與統計 | 新增一題 `answerMode:"person"`＋`showResults`；兩台裝置同組各自作答（不受編輯鎖）、答案存在 `people/<pid>` 而非小組；交出後看全班結果並標出自己；講師人數單位為「人」、投影統計（程度堆疊、排行、依小組熱度表）；第三台用同名加入時先問「是我」並接回答案、組員仍 2 人；CSV 含個人列。加入流程（S4／S18）走新的三步：代碼 → 小組卡片 → 姓名 |

## 檔案

| 檔案 | 說明 |
|---|---|
| `fake-firebase.js` | 假 RTDB 的瀏覽器端，介面與 `modules/firebase.js` 相同 |
| `serve.mjs` | 靜態伺服器；把 `modules/firebase.js` 的請求換成假的，並代管假資料庫（兩個分頁要共用同一份資料，所以資料存在 node 行程裡，透過 SSE 推播變動） |
| `smoke.mjs` | Playwright 測試腳本 |
| `drive-worker.mjs` | 共享檔案雲端服務（`tools/drive-worker`）的單元測試，Google 與 KV 都是假的，不連網：`node test/drive-worker.mjs` |
| `run.sh` | 一鍵：起伺服器 → 跑測試 → 收伺服器 |

## 已知的刻意簡化

- `window.__fakedb.dump()` / `seed()` 是**非同步**（要 await），因為資料在 node 行程而不在分頁裡。
- `onValue` 只要寫入路徑與監聽路徑有交集就會回呼一次，不像真 RTDB 會在值沒變時省略。
- `runTransaction` 預設直接拿真值呼叫 updater；設 `window.__fakedb.nullFirstTransaction = true` 才模擬 RTDB「第一次給 null」的路徑。
- `serve.mjs` 會替缺少的 `manifest.webmanifest`／`icons/`／`sw.js` 補最小佔位內容，避免 404 被誤判成測試失敗。


## 記事本測試

此目錄已有 package.json／package-lock.json，先執行 `npm ci` 及 `npx playwright install chromium`。也可用 `IW_PLAYWRIGHT` 指定既有 Playwright 模組、`IW_CHROMIUM` 指定瀏覽器執行檔。

原有 `run.sh`／`smoke.mjs` 驗證 18 項既有功能。記事本共 14 項情境，測試用四個獨立瀏覽器 context（同組三人＋另一組），涵蓋篩選、同段並行輸入、Enter 拆段、遠端改歸屬、離線恢復、清空復原、手機版面、合併、過期世代救回、composition 事件、刪題與刪組。建議使用真實 Firebase 模擬器執行，以驗證規則及交易語意：

```sh
# 終端 1（在 test/）
firebase emulators:start --only database --project demo-iw-notebook --config firebase.json

# 終端 2（在 test/）
npm run build:emulator
IW_SRC=.. IW_FIREBASE_MODULE="$PWD/emulator-firebase.bundle.js" node serve.mjs --port 8794

# 終端 3（在 test/）
IW_BASE_URL=http://127.0.0.1:8794 node notebook.mjs
node notebook-rules.mjs
```

全部連線僅指向 `demo-iw-notebook` 的本機模擬器，不使用線上專案。`notebook-rules.mjs` 驗證授權寫入、未登入拒絕、畸形／過大資料拒絕、凍結、舊世代拒絕、刪組後拒絕與資料清理。預期拒絕案例會印出 Firebase permission_denied 警告，測試成功是正確結果。

`notebook.mjs` 會輸出手機與桌面截圖到 `/tmp/iw-notebook-mobile.png`、`/tmp/iw-notebook-desktop.png`。composition 測試為瀏覽器事件模擬，仍須在實際手機注音／倉頡輸入法做人工驗收。
