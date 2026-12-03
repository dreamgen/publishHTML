export const APP_VERSION = '1.0.0';

export const DEFAULT_CENTER = {
  lat: 25.033,
  lng: 121.5435,
  label: '台北市大安區',
};

export const GEMINI_MODELS = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen（推薦・快速均衡）',
    badge: '預設',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite（極速・尖峰高可用）',
    badge: '輕量',
  },
  {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon（深度比較與路線推論）',
    badge: '進階',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon（旗艦級綜合規劃）',
    badge: '旗艦',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite（超輕量備援）',
    badge: '備援',
  },
];

export const FALLBACK_MODEL_ORDER = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-4-argon',
  'gemini-3.1-flash-lite',
  'gemini-4-neon',
];

export const LEAFLET_LAYERS = [
  {
    id: 'nlsc-emap',
    name: '台灣通用電子地圖 (NLSC)',
    url: 'https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}',
    attribution: '&copy; <a href="https://maps.nlsc.gov.tw/" target="_blank" rel="noopener noreferrer">內政部國土測繪中心</a>',
    maxZoom: 19,
    minZoom: 6,
  },
  {
    id: 'carto-voyager',
    name: '清爽街道圖 (Carto)',
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener noreferrer">CARTO</a>',
    maxZoom: 20,
    minZoom: 3,
  },
  {
    id: 'osm',
    name: 'OpenStreetMap 標準圖',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    maxZoom: 19,
    minZoom: 3,
  },
  {
    id: 'nlsc-photo',
    name: '台灣正射影像圖 (NLSC)',
    url: 'https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/{z}/{y}/{x}',
    attribution: '&copy; <a href="https://maps.nlsc.gov.tw/" target="_blank" rel="noopener noreferrer">內政部國土測繪中心</a>',
    maxZoom: 19,
    minZoom: 6,
  },
];

export const TRAVEL_MODES = [
  { id: 'driving', label: '開車', icon: '🚗', googleMode: 'DRIVE', osrmProfile: 'car', gmapsUrlMode: 'driving' },
  { id: 'two_wheeler', label: '機車', icon: '🛵', googleMode: 'TWO_WHEELER', osrmProfile: 'car', gmapsUrlMode: 'driving' },
  { id: 'transit', label: '大眾運輸', icon: '🚇', googleMode: 'TRANSIT', osrmProfile: 'car', gmapsUrlMode: 'transit' },
  { id: 'walking', label: '步行', icon: '🚶', googleMode: 'WALK', osrmProfile: 'foot', gmapsUrlMode: 'walking' },
  { id: 'cycling', label: '單車', icon: '🚲', googleMode: 'BICYCLE', osrmProfile: 'bike', gmapsUrlMode: 'bicycling' },
];

export const QUICK_PROMPTS = [
  '附近安靜、有插座、評價高的咖啡廳',
  '台北大安區聚餐餐廳，好停車且有素食選項',
  '幫我規劃台南中西區美食半日順路行程',
  '從台北車站到淡水，沿途找看海咖啡廳與晚餐',
];

export const FAVORITE_CATEGORIES = ['美食', '咖啡廳', '景點', '住宿', '生活機能', '其他'];

export const DEFAULT_SETTINGS = {
  geminiApiKey: '',
  googleMapsApiKey: '',
  model: 'gemini-4-hydrogen',
  mapEngineMode: 'auto', // 'auto' | 'leaflet' | 'google'
  leafletLayer: 'nlsc-emap',
  useMapsGrounding: true,
  useSearchGrounding: true,
  enableStreaming: true,
  autoFallbackModel: true,
  autoSpeak: false,
  continuousVoice: false,
  voiceAutoSend: true,
  speechRate: 1.05,
  voiceURI: '',
  theme: 'system', // 'system' | 'light' | 'dark'
};

export function createDemoThread() {
  const now = Date.now();
  const demoPlacesTurn1 = [
    {
      id: 'demo-cafe-1',
      placeId: '',
      name: 'Fika Fika Cafe 遠企店',
      category: '咖啡廳',
      address: '台北市大安區敦化南路二段201號',
      lat: 25.0266,
      lng: 121.5493,
      rating: 4.5,
      reviewCount: 1280,
      priceLevel: '$$',
      openStatus: 'open',
      hoursSummary: '08:00 - 20:30（週一至週日）',
      tags: ['有插座', 'Wi-Fi 穩定', '北歐烘焙', '商務辦公'],
      highlights: '採光寬敞、工作桌區插座充足，單品手沖與黑糖拿鐵評價極高。',
      reviewPros: ['空間安靜明亮、桌距寬', '部分座位配有插座與高速網路', '咖啡豆品質穩定'],
      reviewCons: ['假日午後較容易客滿', '單價屬中上水準'],
      parkingTip: '鄰近遠企地下收費停車場，步行約 2 分鐘；捷運六張犁站步行約 7 分鐘。',
      recommendedDurationMin: 90,
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Fika+Fika+Cafe+%E5%8F%B0%E5%8C%97%E5%B8%82%E5%A4%A7%E5%AE%89%E5%8D%80',
      coordSource: 'demo',
    },
    {
      id: 'demo-cafe-2',
      placeId: '',
      name: 'Congrats Café',
      category: '咖啡廳',
      address: '台北市大安區文昌街49號',
      lat: 25.0326,
      lng: 121.5535,
      rating: 4.4,
      reviewCount: 1640,
      priceLevel: '$',
      openStatus: 'open',
      hoursSummary: '09:00 - 22:00（週一至週日）',
      tags: ['不限時', '有插座', '老宅改建', '深夜咖啡'],
      highlights: '兩層樓紅磚老宅氛圍沉靜，平日多數座位不限時且備有插座。',
      reviewPros: ['營業時間長至晚間十點', '二樓座位安靜適合閱讀與筆電', '焦糖布丁與美式咖啡平價好喝'],
      reviewCons: ['樓梯較陡峭，行動不便者建議坐一樓', '無專屬停車場'],
      parkingTip: '捷運信義安和站 2 號出口步行 4 分鐘；文昌街周邊有機車停車格。',
      recommendedDurationMin: 120,
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Congrats+Cafe+%E5%8F%B0%E5%8C%97%E5%B8%82%E5%A4%A7%E5%AE%89%E5%8D%80%E6%96%87%E6%98%8C%E8%A1%97',
      coordSource: 'demo',
    },
    {
      id: 'demo-cafe-3',
      placeId: '',
      name: 'AGCT apartment',
      category: '咖啡廳',
      address: '台北市大安區溫州街49巷2-2號3樓',
      lat: 25.0209,
      lng: 121.5339,
      rating: 4.5,
      reviewCount: 920,
      priceLevel: '$$',
      openStatus: 'open',
      hoursSummary: '12:00 - 21:00（週三公休）',
      tags: ['有插座', '綠意窗景', '安靜', '文青空間'],
      highlights: '隱身溫州街三樓的老公寓窗景咖啡館，被樹梢綠意包圍，安靜極適合專注工作。',
      reviewPros: ['大面窗景與安靜氛圍極佳', '靠牆座位有插座', '鹹派與熱拿鐵表現優秀'],
      reviewCons: ['週三公休且無電梯（三樓）', '低消為一杯飲品'],
      parkingTip: '台灣大學周邊或新生南路路邊收費車格，捷運台電大樓站步行 8 分鐘。',
      recommendedDurationMin: 90,
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=AGCT+apartment+%E5%8F%B0%E5%8C%97%E5%B8%82%E5%A4%A7%E5%AE%89%E5%8D%80',
      coordSource: 'demo',
    },
  ];

  const demoPlacesTurn2 = [
    ...demoPlacesTurn1,
    {
      id: 'demo-book-4',
      placeId: '',
      name: '茉莉二手書店 台大店',
      category: '書店',
      address: '台北市中正區羅斯福路四段40巷2號1樓',
      lat: 25.0145,
      lng: 121.5356,
      rating: 4.4,
      reviewCount: 2350,
      priceLevel: '$',
      openStatus: 'open',
      hoursSummary: '12:00 - 21:00（每日營業）',
      tags: ['二手書店', '分類齊全', '鄰近捷運'],
      highlights: '藏書量龐大且分類清楚，文史哲、設計與暢銷書皆容易挖寶。',
      reviewPros: ['書況佳且定價透明', '空調舒適、動線寬敞'],
      reviewCons: ['週末公館商圈人潮較多'],
      parkingTip: '捷運公館站 4 號出口步行 3 分鐘；台大水源市場旁有收費停車場。',
      recommendedDurationMin: 45,
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=%E8%8C%89%E8%8E%89%E4%BA%8C%E6%89%8B%E6%9B%B8%E5%BA%97+%E5%8F%B0%E5%A4%A7%E5%BA%97',
      coordSource: 'demo',
    },
    {
      id: 'demo-veg-5',
      placeId: '',
      name: '果然匯 台北明曜店（或周邊素食小館：雲端蔬食）',
      category: '蔬食餐廳',
      address: '台北市大安區羅斯福路三段283巷21弄',
      lat: 25.0188,
      lng: 121.5332,
      rating: 4.5,
      reviewCount: 760,
      priceLevel: '$$',
      openStatus: 'open',
      hoursSummary: '11:30 - 14:30、17:30 - 21:00',
      tags: ['素食友善', '溫州街美食', '好消化', '鄰近書店'],
      highlights: '位於溫州街靜巷內，提供全素與蛋奶素現煮料理，清淡不油膩，從咖啡館散步過去正好順路。',
      reviewPros: ['食材新鮮多樣、素別標示清楚', '用餐環境溫馨安靜'],
      reviewCons: ['晚餐尖峰建議先訂位'],
      parkingTip: '羅斯福路周邊機車格多，開車可停台大新生地下停車場。',
      recommendedDurationMin: 60,
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=%E5%8F%B0%E5%8C%97%E5%B8%82%E5%A4%A7%E5%AE%89%E5%8D%80%E6%BA%AB%E5%B7%9E%E8%A1%97+%E8%94%AC%E9%A3%9F%E9%A4%90%E5%BB%B3',
      coordSource: 'demo',
    },
  ];

  const routeStopIds = ['demo-cafe-3', 'demo-veg-5', 'demo-book-4'];

  return {
    id: `demo_${now}`,
    title: '大安區安靜咖啡廳 → 順路書店與蔬食晚餐（範例）',
    updatedAt: now,
    lastInteractionId: null,
    lastInteractionModel: null,
    travelMode: 'walking',
    center: { ...DEFAULT_CENTER },
    isDemo: true,
    places: demoPlacesTurn2,
    routeStops: routeStopIds,
    messages: [
      {
        id: 'm1',
        role: 'user',
        text: '幫我找台北大安區安靜、有插座、評價高的咖啡廳，最好也能順便看一下停車方不方便',
        timestamp: now - 180000,
      },
      {
        id: 'm2',
        role: 'assistant',
        rawText: '',
        markdown:
          '為你精選 3 間大安區高評價、有插座且氛圍相對安靜的咖啡廳，並附上停車與捷運資訊：\n\n1. **Fika Fika Cafe 遠企店**（4.5★）：空間寬敞明亮，工作桌區插座充足，鄰近遠企地下停車場，開車最方便。\n2. **Congrats Café**（4.4★）：文昌街紅磚老宅，營業至晚間 10 點、平日多數時段不限時，價格最親民。\n3. **AGCT apartment**（4.5★）：溫州街三樓樹梢窗景，環境最安靜有綠意，適合需要高度專注的工作或閱讀。\n\n你可以點擊下方卡片在「地點比較」頁並排查看優缺點，或直接追問我想搭配的下一站行程！',
        places: demoPlacesTurn1,
        mapsSources: [
          { name: 'Fika Fika Cafe 遠企店', url: demoPlacesTurn1[0].mapsUrl },
          { name: 'Congrats Café', url: demoPlacesTurn1[1].mapsUrl },
          { name: 'AGCT apartment', url: demoPlacesTurn1[2].mapsUrl },
        ],
        webSources: [],
        followUps: [
          '選第三間 AGCT，幫我接附近的二手書店和素食晚餐順路走',
          '這三間哪一間適合帶筆電待一整天？',
          '改找板橋或中山區有插座的咖啡廳',
        ],
        voiceSummary:
          '為你找到三間大安區有插座且評價高的咖啡廳：遠企旁的 Fika Fika Cafe 最寬敞好停車，文昌街的 Congrats Cafe 開到晚上十點且平價不限時，溫州街三樓的 AGCT apartment 則有安靜樹景最適合專注。',
        groundingMode: 'demo',
        timestamp: now - 120000,
      },
      {
        id: 'm3',
        role: 'user',
        text: '選第三間 AGCT，幫我接附近的二手書店和素食晚餐順路走，用步行安排路線',
        timestamp: now - 60000,
      },
      {
        id: 'm4',
        role: 'assistant',
        rawText: '',
        markdown:
          '沒問題！溫州街到公館一帶非常適合散步，已為你把行程順路串接好：\n\n1. **起點：AGCT apartment**（下午喝咖啡工作）\n2. **第 2 站：溫州街蔬食晚餐**（步行約 4 分鐘，先在靜巷內享用清爽現煮蔬食）\n3. **第 3 站：茉莉二手書店 台大店**（步行約 6 分鐘，吃飽逛書店挖寶，最後從捷運公館站 4 號出口搭車回家）\n\n我已經自動把這 3 站排入右方／下方的「🗺️ 路線」分頁，你可以直接看步行時間與距離，或點「在 Google Maps 開啟導航」。',
        places: demoPlacesTurn2,
        mapsSources: [
          { name: 'AGCT apartment', url: demoPlacesTurn2[2].mapsUrl },
          { name: '茉莉二手書店 台大店', url: demoPlacesTurn2[3].mapsUrl },
        ],
        webSources: [],
        route: {
          title: '溫州街咖啡 → 蔬食晚餐 → 茉莉書店散步路線',
          travelMode: 'walking',
          stopNames: ['AGCT apartment', '果然匯 台北明曜店（或周邊素食小館：雲端蔬食）', '茉莉二手書店 台大店'],
        },
        followUps: [
          '改成騎 YouBike 或開車，幫我確認周邊停車場',
          '晚餐想改成有冷氣的泰式蔬食，有推薦嗎？',
          '把這個行程存成我的收藏或分享給朋友',
        ],
        voiceSummary:
          '已為你排好步行路線：從 AGCT apartment 出發，散步約 4 分鐘到溫州街享用蔬食晚餐，接著步行 6 分鐘去茉莉二手書店台大店，逛完可以直接從公館捷運站回家。',
        groundingMode: 'demo',
        timestamp: now - 10000,
      },
    ],
  };
}
