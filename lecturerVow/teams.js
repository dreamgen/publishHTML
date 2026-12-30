/* 講師愿力表 — 團隊清單（網頁與 LINE 機器人共用這一份；改完兩邊都要重新部署）
 *   id    團隊代號（小寫英數字；會出現在網址、Webhook 路徑與金鑰名稱，上線後不要改）
 *   name  顯示名稱
 *   oaName LINE 官方帳號名稱（印在呈表上，要和實際申請的名稱相同）
 *   root  資料位置；年度結轉後改成新年度，例如 vow2026 → vow2027
 *   year  愿力表年度，要和 root 的年度相同
 *   open  true：沒有愿力表的人也看得到、可以選這個團隊；false：只有拿到連結或已在名冊的人能進
 *   noUnit true：全團隊都是同一個單位，各畫面、呈表和機器人都不顯示單位（資料仍自動填入後台參數裡的那個單位）
 * 第一個是原本的團隊：沒有帶團隊代號的舊連結、舊 QR Code 都算它的；它的系統管理員可以建立其他團隊。
 */
globalThis.VOW_TEAMS = [
  { id: 'zhongshu', name: '忠恕學院', oaName: '講師愿力表', root: 'vow2026', year: 2026, open: true },
  { id: 'tdmid', name: '天達分部-中級部', oaName: '天達分部愿力表', root: 'tdmid2027', year: 2027, open: false, noUnit: true }
];
