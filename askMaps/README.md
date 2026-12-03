# 問地圖 Ask Maps (`askMaps/`)

> 台灣可用的 AI 對話式地圖與路線規劃 PWA：支援連續多輪語音／文字對話找地點、整合評論摘要與並排比較卡片、雙引擎地圖與路線規劃（免費台灣圖資 + 選填 Google Maps 升級），零後端純本機儲存。

## 功能特色

- **連續多輪對話找地點與路線**：採用 Gemini Interactions API（支援 `previous_interaction_id` 與本地歷史摘要備援），搭配 Google Maps Grounding 與 Google Search Grounding，可像聊天一樣不斷追問、縮小條件（如：安靜、有插座、素食友善、好停車）或接續順路行程。
- **語音連續對話（STT + TTS）**：支援繁體中文（`zh-TW`）語音輸入、即時辨識預覽、AI 摘要語音播報，並可開啟「連續語音對話模式」（播報完自動聆聽下一句，支援點擊麥克風隨時插話），適合步行或出發前雙手忙碌時操作。
- **地點比較卡片與評論摘要**：自動從對話擷取並與 Google Maps 引用來源合併，整理評分、評論數、營業狀態／時段、價位、特色標籤、👍 好評重點、⚠️ 注意事項與停車建議；支援標籤篩選、依評分／距離排序、勾選並排比較表，以及一鍵「請 AI 幫我挑最適合的」。
- **雙引擎互動地圖與路線**：
  - **預設免費模式（只需 Gemini API Key）**：使用內政部國土測繪中心台灣通用電子地圖（NLSC EMAP）／Carto／OSM 圖磚搭配 Leaflet，並以 FOSSGIS OSRM 計算開車、步行、單車道路線；支援「移動地圖後搜尋目前範圍」、一鍵最佳化順路排序、沿途順路搜尋、以及一鍵跳轉 Google Maps App 導航或分享給 LINE 親友。
  - **進階升級模式（選填 Google Maps API Key）**：於設定填入自備金鑰後自動切換 Google Maps JS SDK、Places API (New) 實景照與即時營業資訊，以及 Routes API 的 **機車 (`TWO_WHEELER`)**、**大眾運輸 (`TRANSIT` 捷運／公車轉乘明細)** 與即時路況圖層。
- **收藏清單與隱私備份**：支援依分類整理收藏地點、編輯個人備註、於地圖一次顯示所有收藏；支援匯出／匯入 JSON 備份（匯出時自動剔除所有 API Key，避免外洩）。
- **完整 PWA 離線外殼**：獨立 `scope: ./` 與 Service Worker 快取 App Shell 與本地 Leaflet，可從手機或桌面瀏覽器安裝為獨立 App。

## 取得與設定 API Key

### 1. Gemini API Key（必填，有免費額度）
1. 前往 [Google AI Studio](https://aistudio.google.com/apikey) 登入 Google 帳號並建立 API Key。
2. 開啟「問地圖 Ask Maps」右上角 **⚙️ 設定**，貼上 Gemini API Key 並點擊「測試連線」確認通過即可開始對話。
3. 若暫時沒有金鑰，可先點擊首頁的 **「✨ 先體驗範例對話（免金鑰預覽）」** 完整體驗地圖標記、地點比較與路線規劃介面。

### 2. Google Maps API Key（選填，用於進階地圖與機車／大眾運輸路線）
若希望在站內直接檢視 Google 地圖、商家照片、即時營業狀態或計算 **機車／大眾運輸** 路線，可在設定頁選填 Google Maps API Key：
1. 於 Google Cloud Console 啟用以下 API：
   - `Maps JavaScript API`
   - `Places API (New)`
   - `Routes API`
2. 建議為該金鑰設定 **HTTP Referrer 網域白名單限制**（例如您的 GitHub Pages 網域），以確保瀏覽器端金鑰安全。

## 隱私與安全說明

- 本工具採純前端 BYOK（Bring Your Own Key）架構，無自建後端伺服器。
- 您的 Gemini API Key、Google Maps API Key、對話紀錄與收藏地點僅儲存在目前裝置瀏覽器的 `localStorage` 中。
- 對話僅會在您送出提問時直接連線至 Google Gemini 官方 API；座標補齊與免費路線則會連線至 OpenStreetMap Nominatim 與 OSRM 公開端點。

## 安裝為獨立 App

- **iOS Safari**：開啟 `/askMaps/` → 點擊底部分享按鈕 → 選擇「加入主畫面」。
- **Android Chrome / 桌面版 Chrome / Edge**：開啟 `/askMaps/` → 點擊網址列安裝圖示或選單「安裝應用程式」。
