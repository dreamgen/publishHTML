# 交接：講師愿力表 300 人同時使用（2026-12-26/27 講師研習法會）

## 這個分支已經改的（最初只改 pwa.js、sw.js）
1. **只有自己的資料變動才重畫**：原本任何講師存檔，所有手機都會整頁 `innerHTML` 重畫，打到一半的表單、心得（`onchange` 才存）會消失。現在用 `mySig()` 比對自己的講師資料、settings、自己的綁定申請與勉勵；正在輸入時（focus 在 input/textarea/select）先不重畫，離開欄位 300ms 後再補。
2. **新講師編號**：`'L_' + Date.now()` 在多人同一毫秒建立時會撞號（規則拒寫但畫面顯示成功），改用 `VowStore.newId()`（Firebase push key）。
3. **存檔失敗提示**：`saveLecturer` 結果為 `ok:false` 時跳提示（權限不足／網路）。
4. `sw.js` 版本 v14 → v15。

## 瀏覽器實測（2026-12-25）與追加修正
測法：Firebase 官方模擬器（Auth＋Realtime Database，載入本 repo 的 `database.rules.json`）＋多個獨立 Chromium。**沒有**連正式 Firebase，也沒有用真的 LINE 登入。

- [x] 一邊打心得／新增目標／建立講師，另一邊存檔，文字不會消失；同帳號兩支手機也不互蓋。
- [x] 建立新講師（含同一毫秒兩人同時建立）、五種進度、逾期補登原因正常。
- [x] `getMyLecturer()` 的 localStorage 寫入是同一個值重複寫，`mySig()` 呼叫它沒問題。
- [ ] 真手機＋LINE 內建瀏覽器實測（LINE 登入、補登原因的 prompt 視窗）。
- [ ] 由嘉伸決定合併與部署（部署在 Antigravity）。

測試時修掉的問題：
1. `saveMine()` 誤呼叫自己造成無限遞迴，所有存檔都失效 → 改呼叫 `VowStore.saveLecturer()`。
2. 鍵盤收起後（焦點已離開）收到勉勵、設定或同帳號更新，表單仍會被重畫清空 → 有未送出內容就不重畫。
3. 每次有人存檔都整份解析名單，手機會卡住 → `store.js` 合併成最多每秒一次；使用者操作當下先套用最新資料。
4. 打完心得直接點別的按鈕，那一下沒反應 → 存心得時不重畫。
5. 逾期心得按取消（不填原因）文字會消失 → 保留在畫面。
6. 斷線時沒有任何提示 → 8 秒沒存到雲端就提示。
7. 名單未下載完就按建立，會多出第二份資料 → 擋下。
8. 沒登入卻顯示「雲端已同步」→ 改顯示「本機儲存」。
9. `pwa.html`、`index.html` 的 `?v=14` 沒跟著升版，手機可能拿到舊檔 → 改 `?v=15`。

沒登入就建立的愿力表：v19 起另存一份在手機，登入 LINE 後可選擇帶上雲端或併入。須用同一支手機、同一個瀏覽器登入。

## 不在這個分支，但要注意
- **Firebase 方案**：Realtime Database 免費 Spark 方案同時連線上限 100，Blaze 為 200,000（https://firebase.google.com/docs/database/usage/limits）。要嘉伸在 Firebase 主控台確認 lecturervow 專案方案；升級要綁卡，由他決定。
- **新帳號 100 個／小時／IP**（https://firebase.google.com/docs/auth/limits）：會場 WiFi 共用 IP 時，第一次 LINE 登入可能被擋；文件沒說是否涵蓋 custom token。主控台可排程暫時提高。
- **權限**：`database.rules.json` 的 `lecturers` 為 `auth != null` 可讀，任何 LINE 登入者都讀得到全部講師（含心得），而且每支手機都下載全部講師。法會後可改成講師端只用 `orderByChild('lineUid').equalTo(uid)` 讀自己、綁定碼查詢改走 Worker。
- Worker（免費方案 CPU 10ms／請求）在 LINE 文字訊息時會抓整份 lecturers；講師數變多時可能逼近上限。
