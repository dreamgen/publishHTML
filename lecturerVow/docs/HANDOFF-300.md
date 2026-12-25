# 交接：講師愿力表 300 人同時使用（2026-12-26/27 講師研習法會）

## 這個分支已經改的（只改 pwa.js、sw.js）
1. **只有自己的資料變動才重畫**：原本任何講師存檔，所有手機都會整頁 `innerHTML` 重畫，打到一半的表單、心得（`onchange` 才存）會消失。現在用 `mySig()` 比對自己的講師資料、settings、自己的綁定申請與勉勵；正在輸入時（focus 在 input/textarea/select）先不重畫，離開欄位 300ms 後再補。
2. **新講師編號**：`'L_' + Date.now()` 在多人同一毫秒建立時會撞號（規則拒寫但畫面顯示成功），改用 `VowStore.newId()`（Firebase push key）。
3. **存檔失敗提示**：`saveLecturer` 結果為 `ok:false` 時跳提示（權限不足／網路）。
4. `sw.js` 版本 v14 → v15。

## 還沒做、請 Claude Code 接手
- [ ] 在瀏覽器實際測：兩支手機（或兩個瀏覽器）都登入雲端，一支在打心得／新增目標表單時，另一支存檔，確認文字不會消失；建立新講師、改進度、補登原因 prompt 都正常。
- [ ] 確認 `getMyLecturer()` 有副作用（寫 localStorage MY_ID_KEY），`mySig()` 呼叫它沒問題。
- [ ] 確認 OK 後由嘉伸決定合併與部署（部署在 Antigravity）。

## 不在這個分支，但要注意
- **Firebase 方案**：Realtime Database 免費 Spark 方案同時連線上限 100，Blaze 為 200,000（https://firebase.google.com/docs/database/usage/limits）。要嘉伸在 Firebase 主控台確認 lecturervow 專案方案；升級要綁卡，由他決定。
- **新帳號 100 個／小時／IP**（https://firebase.google.com/docs/auth/limits）：會場 WiFi 共用 IP 時，第一次 LINE 登入可能被擋；文件沒說是否涵蓋 custom token。主控台可排程暫時提高。
- **權限**：`database.rules.json` 的 `lecturers` 為 `auth != null` 可讀，任何 LINE 登入者都讀得到全部講師（含心得），而且每支手機都下載全部講師。法會後可改成講師端只用 `orderByChild('lineUid').equalTo(uid)` 讀自己、綁定碼查詢改走 Worker。
- Worker（免費方案 CPU 10ms／請求）在 LINE 文字訊息時會抓整份 lecturers；講師數變多時可能逼近上限。
