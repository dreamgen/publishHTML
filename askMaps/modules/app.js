import {
  DEFAULT_CENTER,
  GEMINI_MODELS,
  LEAFLET_LAYERS,
  createDemoThread,
} from './config.js';
import { sendAskMapsTurn, testGeminiConnection } from './gemini.js';
import { MapController } from './mapEngine.js';
import {
  buildVoiceText,
  escapeHtml,
  extractStreamingDisplay,
  isValidCoord,
  normalizePlaceName,
  parseAskMapsResponse,
} from './parser.js';
import {
  enrichPlaces,
  geocodeManualLocation,
  haversineKm,
  reverseGeocodeNominatim,
  searchGooglePlacesLive,
} from './places.js';
import {
  buildRouteShareText,
  computeRoute,
  optimizeStopOrder,
} from './routing.js';
import { defaultStore } from './storage.js';
import {
  renderChatPanel,
  renderComparePanel,
  renderFavoritesPanel,
  renderRoutePanel,
  renderThreadsList,
} from './ui.js';
import { VoiceController } from './voice.js';

const store = defaultStore;
const mapController = new MapController();
const voiceController = new VoiceController();

const state = {
  settings: store.getSettings(),
  threads: store.getThreads(),
  activeThreadId: store.getActiveThreadId(),
  favorites: store.getFavorites(),
  activeTab: 'chat', // 'chat' | 'compare' | 'route' | 'favorites'
  selectedPlaceId: '',
  compareFilterTag: 'all',
  compareSort: 'recommended',
  compareIds: [],
  compareTableOpen: false,
  favCategory: '全部',
  favSearch: '',
  showFavsOnMap: false,
  routeResult: null,
  routeLoading: false,
  isStreaming: false,
  abortController: null,
  sheetSnap: 'half', // 'peek' | 'half' | 'full'
  userGps: null,
  lastSearchCenter: null,
  mapMovedAway: false,
  isListening: false,
  isSpeaking: false,
  interimTranscript: '',
};

// Ensure at least one active thread exists
function ensureActiveThread() {
  if (!state.threads.length) {
    const t = store.createEmptyThread(DEFAULT_CENTER);
    state.threads = [t];
    state.activeThreadId = t.id;
    store.saveThreads(state.threads);
    store.setActiveThreadId(t.id);
  }
  let active = state.threads.find((t) => t.id === state.activeThreadId);
  if (!active) {
    active = state.threads[0];
    state.activeThreadId = active.id;
    store.setActiveThreadId(active.id);
  }
  return active;
}

function getActiveThread() {
  return ensureActiveThread();
}

function persistThreads() {
  state.threads = [...state.threads].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  store.saveThreads(state.threads);
}

// DOM Refs
const el = {
  appRoot: document.getElementById('appRoot'),
  mapCanvas: document.getElementById('mapCanvas'),
  engineBadge: document.getElementById('engineBadge'),
  locationLabel: document.getElementById('locationLabel'),
  btnLocateMe: document.getElementById('btnLocateMe'),
  btnSearchArea: document.getElementById('btnSearchArea'),
  btnFitPlaces: document.getElementById('btnFitPlaces'),
  leafletLayerSelect: document.getElementById('leafletLayerSelect'),
  btnTrafficToggle: document.getElementById('btnTrafficToggle'),
  btnOpenThreads: document.getElementById('btnOpenThreads'),
  btnThemeToggle: document.getElementById('btnThemeToggle'),
  btnOpenSettings: document.getElementById('btnOpenSettings'),

  panelSheet: document.getElementById('panelSheet'),
  sheetGrabberBtn: document.getElementById('sheetGrabberBtn'),
  sheetSnapLabel: document.getElementById('sheetSnapLabel'),
  tabsBar: document.getElementById('tabsBar'),
  compareBadge: document.getElementById('compareBadge'),
  routeBadge: document.getElementById('routeBadge'),
  favBadge: document.getElementById('favBadge'),

  tabChat: document.getElementById('tabChat'),
  tabCompare: document.getElementById('tabCompare'),
  tabRoute: document.getElementById('tabRoute'),
  tabFavorites: document.getElementById('tabFavorites'),

  chatMessages: document.getElementById('chatMessages'),
  chatComposer: document.getElementById('chatComposer'),
  voiceStatusPill: document.getElementById('voiceStatusPill'),
  chatInput: document.getElementById('chatInput'),
  btnVoiceMic: document.getElementById('btnVoiceMic'),
  btnContinuousVoice: document.getElementById('btnContinuousVoice'),
  btnSend: document.getElementById('btnSend'),

  threadsDrawer: document.getElementById('threadsDrawer'),
  threadsBackdrop: document.getElementById('threadsBackdrop'),
  threadsList: document.getElementById('threadsList'),
  btnNewThread: document.getElementById('btnNewThread'),
  btnCloseThreads: document.getElementById('btnCloseThreads'),

  settingsModal: document.getElementById('settingsModal'),
  btnCloseSettings: document.getElementById('btnCloseSettings'),
  inputGeminiKey: document.getElementById('inputGeminiKey'),
  btnTestGemini: document.getElementById('btnTestGemini'),
  geminiTestResult: document.getElementById('geminiTestResult'),
  selectGeminiModel: document.getElementById('selectGeminiModel'),
  chkMapsGrounding: document.getElementById('chkMapsGrounding'),
  chkSearchGrounding: document.getElementById('chkSearchGrounding'),
  chkStreaming: document.getElementById('chkStreaming'),
  chkAutoFallbackModel: document.getElementById('chkAutoFallbackModel'),
  inputGoogleMapsKey: document.getElementById('inputGoogleMapsKey'),
  selectEngineMode: document.getElementById('selectEngineMode'),
  chkAutoSpeak: document.getElementById('chkAutoSpeak'),
  chkContinuousVoice: document.getElementById('chkContinuousVoice'),
  chkVoiceAutoSend: document.getElementById('chkVoiceAutoSend'),
  selectVoiceUri: document.getElementById('selectVoiceUri'),
  rangeSpeechRate: document.getElementById('rangeSpeechRate'),
  speechRateVal: document.getElementById('speechRateVal'),
  selectTheme: document.getElementById('selectTheme'),
  btnSaveSettings: document.getElementById('btnSaveSettings'),
  btnExportBackup: document.getElementById('btnExportBackup'),
  inputImportBackup: document.getElementById('inputImportBackup'),
  btnClearKeys: document.getElementById('btnClearKeys'),
  btnClearAll: document.getElementById('btnClearAll'),

  btnManualLocation: document.getElementById('btnManualLocation'),
  locationModal: document.getElementById('locationModal'),
  btnCloseLocationModal: document.getElementById('btnCloseLocationModal'),
  locationDiagBanner: document.getElementById('locationDiagBanner'),
  manualLocationForm: document.getElementById('manualLocationForm'),
  inputManualLocation: document.getElementById('inputManualLocation'),
  btnSubmitManualLocation: document.getElementById('btnSubmitManualLocation'),
  btnUseMapCenter: document.getElementById('btnUseMapCenter'),
  btnRetryGps: document.getElementById('btnRetryGps'),

  toastContainer: document.getElementById('toastContainer'),
};

let pendingGpsRouteOrigin = false;

function dismissToast(id) {
  if (!id || !el.toastContainer) return;
  el.toastContainer.querySelectorAll(`[data-toast-id="${CSS.escape(id)}"]`).forEach((n) => n.remove());
}

function showToast(message, type = 'info', { id = '', durationMs = 3400 } = {}) {
  if (!el.toastContainer) return;
  if (id) dismissToast(id);
  const item = document.createElement('div');
  item.className = `toast-item is-${type}`;
  if (id) item.dataset.toastId = id;
  item.textContent = message;
  el.toastContainer.appendChild(item);
  setTimeout(() => {
    item.classList.add('is-leaving');
    setTimeout(() => item.remove(), 250);
  }, durationMs);
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.setAttribute('data-theme', 'dark');
  } else if (theme === 'light') {
    root.setAttribute('data-theme', 'light');
  } else {
    root.removeAttribute('data-theme');
  }
  if (el.btnThemeToggle) {
    const isDark =
      theme === 'dark' ||
      (theme === 'system' && globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches);
    el.btnThemeToggle.textContent = isDark ? '☀️' : '🌙';
  }
}

function resolvePlaceById(thread, id) {
  return (
    (thread?.places || []).find((p) => p.id === id) ||
    state.favorites.find((f) => f.id === id) ||
    (id === '__gps__' && state.userGps
      ? {
          id: '__gps__',
          name: '目前位置',
          address: state.userGps.label || '',
          lat: state.userGps.lat,
          lng: state.userGps.lng,
        }
      : null)
  );
}

function resolveRouteStops(thread) {
  return (thread?.routeStops || []).map((id) => resolvePlaceById(thread, id)).filter(Boolean);
}

function syncMapOverlays() {
  const thread = getActiveThread();
  const favIds = [
    ...state.favorites.map((f) => f.id),
    ...state.favorites.map((f) => f.placeId).filter(Boolean),
  ];

  let displayPlaces = thread.places || [];
  if (state.showFavsOnMap && state.favorites.length) {
    const existingIds = new Set(displayPlaces.map((p) => p.id));
    displayPlaces = [
      ...displayPlaces,
      ...state.favorites.filter((f) => !existingIds.has(f.id)),
    ];
  }

  mapController.setPlaces(displayPlaces, {
    selectedId: state.selectedPlaceId,
    favoriteIds: favIds,
    routeStopIds: thread.routeStops || [],
  });
}

function updateBadgesAndHeader() {
  const thread = getActiveThread();
  const engine = mapController.getActiveEngine();
  if (el.engineBadge) {
    el.engineBadge.textContent = engine === 'google' ? 'Google Maps + Gemini' : '台灣圖資 + Gemini';
    el.engineBadge.classList.toggle('is-google', engine === 'google');
  }
  if (el.leafletLayerSelect) {
    el.leafletLayerSelect.hidden = engine === 'google';
    el.leafletLayerSelect.value = state.settings.leafletLayer || 'nlsc-emap';
  }
  if (el.btnTrafficToggle) {
    el.btnTrafficToggle.hidden = engine !== 'google';
  }

  if (el.locationLabel) {
    el.locationLabel.textContent = thread.center?.label || DEFAULT_CENTER.label;
  }

  const placeCount = (thread.places || []).length;
  const routeCount = (thread.routeStops || []).length;
  const favCount = state.favorites.length;

  if (el.compareBadge) {
    el.compareBadge.textContent = placeCount ? String(placeCount) : '';
    el.compareBadge.hidden = !placeCount;
  }
  if (el.routeBadge) {
    el.routeBadge.textContent = routeCount ? String(routeCount) : '';
    el.routeBadge.hidden = !routeCount;
  }
  if (el.favBadge) {
    el.favBadge.textContent = favCount ? String(favCount) : '';
    el.favBadge.hidden = !favCount;
  }
  if (el.btnFitPlaces) {
    el.btnFitPlaces.hidden = placeCount === 0;
  }
}

function renderActiveTab({ scrollChat = false } = {}) {
  const thread = getActiveThread();
  updateBadgesAndHeader();

  // Tab buttons active class
  document.querySelectorAll('[data-action="switch-tab"]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tab === state.activeTab);
  });

  el.tabChat.hidden = state.activeTab !== 'chat';
  el.tabCompare.hidden = state.activeTab !== 'compare';
  el.tabRoute.hidden = state.activeTab !== 'route';
  el.tabFavorites.hidden = state.activeTab !== 'favorites';

  if (state.activeTab === 'chat') {
    el.chatMessages.innerHTML = renderChatPanel({
      thread,
      settings: state.settings,
      favorites: state.favorites,
      isStreaming: state.isStreaming,
      selectedPlaceId: state.selectedPlaceId,
    });
    if (scrollChat) {
      el.chatMessages.scrollTop = (thread.messages || []).length
        ? el.chatMessages.scrollHeight
        : 0;
    }
  } else if (state.activeTab === 'compare') {
    el.tabCompare.innerHTML = renderComparePanel({
      thread,
      favorites: state.favorites,
      compareFilterTag: state.compareFilterTag,
      compareSort: state.compareSort,
      compareIds: state.compareIds,
      compareTableOpen: state.compareTableOpen,
      selectedPlaceId: state.selectedPlaceId,
      center: thread.center,
    });
  } else if (state.activeTab === 'route') {
    el.tabRoute.innerHTML = renderRoutePanel({
      thread,
      routeStopsResolved: resolveRouteStops(thread),
      routeResult: state.routeResult,
      routeLoading: state.routeLoading,
    });
  } else if (state.activeTab === 'favorites') {
    el.tabFavorites.innerHTML = renderFavoritesPanel({
      favorites: state.favorites,
      favCategory: state.favCategory,
      favSearch: state.favSearch,
      showFavsOnMap: state.showFavsOnMap,
    });
  }

  updateVoiceUi();
}

function switchTab(tabId) {
  state.activeTab = tabId;
  renderActiveTab();
  if (tabId === 'route' && !state.routeResult && resolveRouteStops(getActiveThread()).length >= 2) {
    recalculateRoute();
  }
}

function setSheetSnap(snap) {
  state.sheetSnap = snap;
  el.panelSheet?.setAttribute('data-snap', snap);
  const labelMap = { peek: '展開面板 ↑', half: '全螢幕面板 ↑', full: '回到地圖 ↓' };
  if (el.sheetSnapLabel) el.sheetSnapLabel.textContent = labelMap[snap] || '調整高度';
  mapController.invalidateSize();
}

async function recalculateRoute() {
  const thread = getActiveThread();
  const stops = resolveRouteStops(thread);
  if (stops.length < 2) {
    state.routeResult = null;
    state.routeLoading = false;
    mapController.setRoutePolyline([]);
    syncMapOverlays();
    if (state.activeTab === 'route') renderActiveTab();
    return;
  }

  state.routeLoading = true;
  if (state.activeTab === 'route') renderActiveTab();

  try {
    const res = await computeRoute(stops, thread.travelMode || 'driving', { mapController });
    state.routeResult = res;
    if (res?.path?.length >= 2) {
      mapController.setRoutePolyline(res.path, { isEstimatedMode: res.isEstimatedMode });
    }
  } finally {
    state.routeLoading = false;
    syncMapOverlays();
    if (state.activeTab === 'route') renderActiveTab();
  }
}

function mergeThreadPlaces(thread, incomingPlaces) {
  if (!Array.isArray(incomingPlaces) || !incomingPlaces.length) return;
  const existing = [...(thread.places || [])];
  for (const np of incomingPlaces) {
    const norm = normalizePlaceName(np.name);
    const idx = existing.findIndex(
      (ep) =>
        (np.placeId && ep.placeId === np.placeId) ||
        ep.id === np.id ||
        (norm && normalizePlaceName(ep.name) === norm)
    );
    if (idx >= 0) {
      existing[idx] = {
        ...existing[idx],
        ...np,
        id: existing[idx].id,
        lat: isValidCoord(np.lat, np.lng) ? np.lat : existing[idx].lat,
        lng: isValidCoord(np.lat, np.lng) ? np.lng : existing[idx].lng,
      };
    } else {
      existing.push(np);
    }
  }
  thread.places = existing;
}

function applyAiSuggestedRoute(thread, routeObj) {
  if (!routeObj || !Array.isArray(routeObj.stopNames) || routeObj.stopNames.length < 2) return false;
  const matchedIds = [];
  for (const name of routeObj.stopNames) {
    const norm = normalizePlaceName(name);
    const hit = (thread.places || []).find((p) => {
      const pn = normalizePlaceName(p.name);
      return pn === norm || pn.includes(norm) || norm.includes(pn);
    });
    if (hit && !matchedIds.includes(hit.id)) {
      matchedIds.push(hit.id);
    }
  }
  if (matchedIds.length >= 2) {
    thread.routeStops = matchedIds;
    if (routeObj.travelMode) thread.travelMode = routeObj.travelMode;
    return true;
  }
  return false;
}

async function handleSendPrompt(rawText) {
  const promptText = String(rawText || '').trim();
  if (!promptText) return;

  if (state.isStreaming) {
    state.abortController?.abort();
    return;
  }

  const thread = getActiveThread();
  if (!state.settings.geminiApiKey) {
    showToast('請先設定 Gemini API Key，或先點「體驗範例對話」預覽功能。', 'warn');
    openSettingsModal();
    return;
  }

  // Clear demo flag if user starts chatting in demo thread or create fresh turn
  if (thread.messages.length === 0) {
    thread.title = promptText.slice(0, 26) + (promptText.length > 26 ? '…' : '');
  }

  // Snapshot prior turns before appending the current in-flight messages
  const priorMessages = [...thread.messages];

  const userMsg = {
    id: `u_${Date.now()}`,
    role: 'user',
    text: promptText,
    timestamp: Date.now(),
  };
  const aiMsg = {
    id: `a_${Date.now() + 1}`,
    role: 'assistant',
    markdown: '',
    places: [],
    mapsSources: [],
    webSources: [],
    followUps: [],
    statusText: '正在準備空間脈絡…',
    isStructuringJson: false,
    isStreaming: true,
    groundingMode: 'none',
    timestamp: Date.now(),
  };

  thread.messages.push(userMsg, aiMsg);
  thread.updatedAt = Date.now();
  persistThreads();

  el.chatInput.value = '';
  autoResizeTextarea();
  state.isStreaming = true;
  state.abortController = new AbortController();
  state.mapMovedAway = false;
  if (el.btnSearchArea) el.btnSearchArea.hidden = true;
  updateComposerSendButton();
  renderActiveTab({ scrollChat: true });

  const currentCenter = mapController.getCenter() || thread.center || DEFAULT_CENTER;
  state.lastSearchCenter = { ...currentCenter };
  const context = {
    center: { ...currentCenter, label: thread.center?.label || '' },
    bounds: mapController.getBounds(),
    places: thread.places || [],
    routeStops: resolveRouteStops(thread),
    travelMode: thread.travelMode,
    favorites: state.favorites,
  };

  let rafPending = false;
  const scheduleChatRender = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      if (state.activeTab === 'chat') {
        renderActiveTab({ scrollChat: true });
      }
    });
  };

  try {
    const hasClientPlacesTool =
      mapController.getActiveEngine() === 'google' &&
      typeof globalThis.google?.maps?.importLibrary === 'function';

    const response = await sendAskMapsTurn({
      apiKey: state.settings.geminiApiKey,
      model: state.settings.model || 'gemini-4-hydrogen',
      userText: promptText,
      context,
      thread: { ...thread, messages: priorMessages },
      settings: state.settings,
      signal: state.abortController.signal,
      hasClientPlacesTool,
      onClientToolCall: async (fc) => {
        if (fc?.name === 'search_google_places') {
          return searchGooglePlacesLive(fc.arguments?.query || promptText, {
            center: currentCenter,
            radiusMeters: fc.arguments?.radius_meters || 3500,
          });
        }
        return { places: [] };
      },
      onStatus: (statusText) => {
        aiMsg.statusText = statusText;
        scheduleChatRender();
      },
      onTextDelta: (_, fullText) => {
        const preview = extractStreamingDisplay(fullText);
        aiMsg.markdown = preview.displayMarkdown;
        aiMsg.isStructuringJson = preview.isStructuringJson;
        aiMsg.statusText = '';
        scheduleChatRender();
      },
    });

    const parsed = parseAskMapsResponse(response.text, {
      mapsPlaces: response.mapsPlaces,
      placeCitations: response.placeCitations,
      webCitations: response.webCitations,
    });

    aiMsg.isStreaming = false;
    aiMsg.isStructuringJson = false;
    aiMsg.statusText = '';
    aiMsg.isError = false;
    aiMsg.markdown = parsed.markdown || response.text || '（已完成查詢）';
    aiMsg.places = parsed.places;
    aiMsg.mapsSources = parsed.mapsSources;
    aiMsg.webSources = parsed.webSources;
    aiMsg.followUps = parsed.followUps;
    aiMsg.voiceSummary = buildVoiceText(parsed);
    aiMsg.groundingMode = response.groundingMode;
    aiMsg.usedModel = response.usedModel || state.settings.model;

    if (response.interactionId) {
      thread.lastInteractionId = response.interactionId;
      thread.lastInteractionModel = response.usedModel || state.settings.model;
    }
    if (response.freeTierFallback && !state.notifiedFreeTierPlaces) {
      state.notifiedFreeTierPlaces = true;
      showToast(
        response.groundingMode === 'places_sdk'
          ? '已自動切換為「免費版 Gemini + Google Places 即時搜尋」模式'
          : '免費版 Gemini 金鑰不支援內建 Google Grounding，已自動以備援模式回覆。',
        'info'
      );
    }
    if (response.fallbackFrom) {
      showToast(
        `「${response.fallbackFrom}」目前忙碌或達配額上限，已自動改用「${response.usedModel}」完成回覆。`,
        'warn'
      );
    }
    thread.updatedAt = Date.now();
    mergeThreadPlaces(thread, parsed.places);

    const routeApplied = applyAiSuggestedRoute(thread, parsed.route);
    persistThreads();

    syncMapOverlays();
    if (parsed.places.length) {
      mapController.fitAllPlaces(parsed.places);
    }
    renderActiveTab({ scrollChat: true });

    // Background coordinate + Google Places enrichment
    if (parsed.places.length) {
      enrichPlaces(parsed.places, {
        mapController,
        center: currentCenter,
        store,
        onPlaceUpdated: (updated) => {
          mergeThreadPlaces(thread, [updated]);
          const msgPlace = aiMsg.places.find((p) => p.id === updated.id);
          if (msgPlace) Object.assign(msgPlace, updated);
          persistThreads();
          syncMapOverlays();
          renderActiveTab();
          if (routeApplied || (thread.routeStops || []).includes(updated.id)) {
            recalculateRoute();
          }
        },
        onWarning: (msg) => showToast(msg, 'warn'),
      });
    }

    if (routeApplied) {
      recalculateRoute();
    }

    // Voice TTS & continuous loop
    voiceController.onResponseReadyForSpeech(aiMsg.voiceSummary, state.settings, getVoiceCallbacks());
  } catch (err) {
    aiMsg.isStreaming = false;
    aiMsg.isStructuringJson = false;
    aiMsg.statusText = '';
    if (err.name === 'AbortError') {
      aiMsg.markdown = (aiMsg.markdown ? aiMsg.markdown + '\n\n' : '') + '*(已停止生成)*';
    } else {
      aiMsg.isError = true;
      aiMsg.retryPrompt = promptText;
      aiMsg.markdown = `⚠️ 發生錯誤：${err?.message || '無法取得回覆'}\n\n您可以點擊下方「🔄 重新嘗試」或「⚙️ 切換模型」。`;
      showToast(err?.message || '查詢失敗', 'error');
    }
    persistThreads();
    renderActiveTab({ scrollChat: true });
  } finally {
    state.isStreaming = false;
    state.abortController = null;
    updateComposerSendButton();
  }
}

function updateComposerSendButton() {
  if (!el.btnSend) return;
  if (state.isStreaming) {
    el.btnSend.textContent = '停止';
    el.btnSend.classList.add('is-stop');
  } else {
    el.btnSend.textContent = '送出';
    el.btnSend.classList.remove('is-stop');
  }
}

function updateVoiceUi() {
  if (el.btnVoiceMic) {
    el.btnVoiceMic.classList.toggle('is-listening', state.isListening);
    el.btnVoiceMic.textContent = state.isListening ? '⏹️' : '🎙️';
  }
  if (el.btnContinuousVoice) {
    el.btnContinuousVoice.classList.toggle('is-active', voiceController.continuousMode);
  }
  if (el.voiceStatusPill) {
    if (state.isListening) {
      el.voiceStatusPill.hidden = false;
      el.voiceStatusPill.textContent = state.interimTranscript
        ? `🎙️ ${state.interimTranscript}`
        : '🎙️ 聆聽中…請說出您想找的地點或路線';
    } else if (state.isSpeaking) {
      el.voiceStatusPill.hidden = false;
      el.voiceStatusPill.textContent = '🔊 語音播報中（點擊麥克風可隨時插話）';
    } else {
      el.voiceStatusPill.hidden = true;
    }
  }
}

function getVoiceCallbacks() {
  return {
    onInterim: (txt) => {
      state.interimTranscript = txt;
      updateVoiceUi();
    },
    onFinal: (finalText) => {
      state.interimTranscript = '';
      el.chatInput.value = finalText;
      autoResizeTextarea();
      if (state.settings.voiceAutoSend !== false) {
        handleSendPrompt(finalText);
      }
    },
    onStateChange: (status) => {
      state.isListening = status === 'listening';
      if (!state.isListening) state.interimTranscript = '';
      updateVoiceUi();
    },
    onSpeakingChange: (speaking) => {
      state.isSpeaking = speaking;
      updateVoiceUi();
    },
    onError: (msg) => {
      showToast(msg, 'warn');
      updateVoiceUi();
    },
  };
}

function toggleFavoritePlace(place) {
  if (!place) return;
  const idx = state.favorites.findIndex(
    (f) => f.id === place.id || (place.placeId && f.placeId === place.placeId)
  );
  if (idx >= 0) {
    state.favorites.splice(idx, 1);
    showToast(`已移除收藏「${place.name}」`);
  } else {
    state.favorites.unshift({
      ...place,
      savedCategory: place.category?.includes('咖啡')
        ? '咖啡廳'
        : place.category?.includes('餐') || place.category?.includes('食')
        ? '美食'
        : '其他',
      note: '',
      savedAt: Date.now(),
    });
    showToast(`已收藏「${place.name}」`);
  }
  store.saveFavorites(state.favorites);
  syncMapOverlays();
  renderActiveTab();
}

function toggleRouteStop(place) {
  if (!place) return;
  const thread = getActiveThread();
  const stops = [...(thread.routeStops || [])];
  const idx = stops.indexOf(place.id);
  if (idx >= 0) {
    stops.splice(idx, 1);
    showToast(`已從路線移除「${place.name}」`);
  } else {
    // Ensure place exists in thread.places if added from favorites
    if (place.id !== '__gps__' && !(thread.places || []).some((p) => p.id === place.id)) {
      mergeThreadPlaces(thread, [place]);
    }
    stops.push(place.id);
    showToast(`已加入路線第 ${stops.length} 站：${place.name}`);
  }
  thread.routeStops = stops;
  thread.updatedAt = Date.now();
  persistThreads();
  recalculateRoute();
  renderActiveTab();
}

function applyLocationCenter({ lat, lng, label, isGps = false, addAsRouteOrigin = false }) {
  state.userGps = { lat, lng, label };
  const thread = getActiveThread();
  thread.center = { lat, lng, label };
  state.lastSearchCenter = { lat, lng };
  state.mapMovedAway = false;
  if (el.btnSearchArea) el.btnSearchArea.hidden = true;
  persistThreads();
  mapController.setUserLocation(lat, lng);
  mapController.panTo(lat, lng, 15);
  if (addAsRouteOrigin) {
    const stops = (thread.routeStops || []).filter((id) => id !== '__gps__');
    thread.routeStops = ['__gps__', ...stops];
    persistThreads();
    recalculateRoute();
  }
  renderActiveTab();
  showToast(`${isGps ? '已定位至' : '已將位置設為'}：${label}`, 'info', { id: 'gps' });
}

function openLocationModal({ diagTitle = '', diagItems = [] } = {}) {
  if (!el.locationModal) return;
  if (el.locationDiagBanner) {
    if (diagTitle) {
      const itemsHtml = diagItems.map((t) => `<li>${escapeHtml(t)}</li>`).join('');
      el.locationDiagBanner.innerHTML =
        `<strong>${escapeHtml(diagTitle)}</strong>` + (itemsHtml ? `<ul>${itemsHtml}</ul>` : '');
      el.locationDiagBanner.hidden = false;
    } else {
      el.locationDiagBanner.hidden = true;
      el.locationDiagBanner.innerHTML = '';
    }
  }
  el.locationModal.hidden = false;
  setTimeout(() => el.inputManualLocation?.focus(), 60);
}

function closeLocationModal() {
  if (el.locationModal) el.locationModal.hidden = true;
  pendingGpsRouteOrigin = false;
}

function requestPositionOnce(options) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

async function locateUserGps({ addAsRouteOrigin = false } = {}) {
  pendingGpsRouteOrigin = Boolean(addAsRouteOrigin);

  if (!window.isSecureContext) {
    openLocationModal({
      diagTitle: '⚠️ 目前網址非安全連線（非 HTTPS），瀏覽器會自動封鎖 GPS 定位',
      diagItems: [
        '請改用正式 HTTPS 網址或 localhost 開啟，或直接於下方手動輸入位置／使用地圖中心。',
      ],
    });
    return;
  }

  if (!navigator.geolocation) {
    openLocationModal({
      diagTitle: '⚠️ 此瀏覽器不支援 GPS 定位',
      diagItems: ['請於下方直接輸入所在地址、地標或捷運站。'],
    });
    return;
  }

  let permState = 'unknown';
  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: 'geolocation' });
      permState = status?.state || 'unknown';
    }
  } catch {
    permState = 'unknown';
  }

  showToast('正在取得目前位置…', 'info', { id: 'gps', durationMs: 12000 });

  let pos = null;
  let lastErr = null;
  try {
    pos = await requestPositionOnce({
      enableHighAccuracy: true,
      timeout: 8000,
      maximumAge: 60000,
    });
  } catch (err1) {
    lastErr = err1;
    // Retry once with coarse/network location (works when high-accuracy / GPS hardware is denied or unavailable)
    try {
      pos = await requestPositionOnce({
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 300000,
      });
    } catch (err2) {
      lastErr = err2;
    }
  }

  if (pos?.coords) {
    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const label = (await reverseGeocodeNominatim(lat, lng)) || '目前位置';
    applyLocationCenter({
      lat,
      lng,
      label,
      isGps: true,
      addAsRouteOrigin: pendingGpsRouteOrigin,
    });
    pendingGpsRouteOrigin = false;
    closeLocationModal();
    return;
  }

  dismissToast('gps');

  const code = lastErr?.code;
  if (code === 1 && permState === 'granted') {
    openLocationModal({
      diagTitle: '⚠️ 網站已允許定位，但被「作業系統」封鎖了此瀏覽器的定位服務',
      diagItems: [
        'Mac：系統設定 → 隱私權與安全性 → 定位服務 → 開啟「定位服務」並勾選您使用的瀏覽器（如 Chrome／Safari）。',
        'iPhone：設定 → 隱私權與安全性 → 定位服務 → 開啟，並將「Safari 網站」設為「使用 App 期間」。',
        '若是在內嵌預覽視窗開啟，也可能會拒絕定位；請改用獨立 Chrome／Safari 分頁開啟，或直接於下方手動設定位置。',
      ],
    });
  } else if (code === 1) {
    openLocationModal({
      diagTitle: '⚠️ 無法取得 GPS 定位（權限被系統或瀏覽器拒絕）',
      diagItems: [
        '請同時確認「網站位置權限」與電腦／手機的「系統定位服務」皆已對此瀏覽器開啟。',
        '也可以直接於下方輸入地標／捷運站，或套用目前地圖中心位置。',
      ],
    });
  } else {
    openLocationModal({
      diagTitle: '⚠️ 目前 GPS 訊號不足或定位逾時',
      diagItems: [
        '室內或桌機偶爾無法取得定位，您可以先直接手動輸入位置或使用目前地圖中心。',
      ],
    });
  }
}

function loadDemoThread() {
  const existingDemo = state.threads.find((t) => t.isDemo);
  if (existingDemo) {
    state.activeThreadId = existingDemo.id;
    store.setActiveThreadId(existingDemo.id);
  } else {
    const demo = createDemoThread();
    state.threads.unshift(demo);
    state.activeThreadId = demo.id;
    persistThreads();
    store.setActiveThreadId(demo.id);
  }
  state.selectedPlaceId = '';
  state.compareIds = [];
  syncMapOverlays();
  mapController.fitAllPlaces(getActiveThread().places);
  recalculateRoute();
  renderActiveTab({ scrollChat: true });
  showToast('已載入台北大安區範例對話，可切換「地點比較」與「路線」分頁體驗！');
}

function populateSettingsForm() {
  const s = state.settings;
  el.inputGeminiKey.value = s.geminiApiKey || '';
  el.inputGoogleMapsKey.value = s.googleMapsApiKey || '';
  el.selectEngineMode.value = s.mapEngineMode || 'auto';
  el.chkMapsGrounding.checked = s.useMapsGrounding !== false;
  el.chkSearchGrounding.checked = s.useSearchGrounding !== false;
  el.chkStreaming.checked = s.enableStreaming !== false;
  el.chkAutoFallbackModel.checked = s.autoFallbackModel !== false;
  el.chkAutoSpeak.checked = Boolean(s.autoSpeak);
  el.chkContinuousVoice.checked = Boolean(s.continuousVoice);
  el.chkVoiceAutoSend.checked = s.voiceAutoSend !== false;
  el.rangeSpeechRate.value = String(s.speechRate || 1.05);
  el.speechRateVal.textContent = `${s.speechRate || 1.05}x`;
  el.selectTheme.value = s.theme || 'system';
  el.geminiTestResult.textContent = '';

  el.selectGeminiModel.innerHTML = GEMINI_MODELS.map(
    (m) =>
      `<option value="${m.id}" ${s.model === m.id ? 'selected' : ''}>${m.label}</option>`
  ).join('');

  const voices = voiceController.getChineseVoices();
  el.selectVoiceUri.innerHTML =
    `<option value="">系統預設中文語音</option>` +
    voices
      .map(
        (v) =>
          `<option value="${v.voiceURI}" ${s.voiceURI === v.voiceURI ? 'selected' : ''}>${v.name} (${v.lang})</option>`
      )
      .join('');
}

function openSettingsModal() {
  populateSettingsForm();
  el.settingsModal.hidden = false;
}

function closeSettingsModal() {
  el.settingsModal.hidden = true;
}

function openThreadsDrawer() {
  el.threadsList.innerHTML = renderThreadsList({
    threads: state.threads,
    activeThreadId: state.activeThreadId,
  });
  el.threadsDrawer.hidden = false;
  el.threadsBackdrop.hidden = false;
}

function closeThreadsDrawer() {
  el.threadsDrawer.hidden = true;
  el.threadsBackdrop.hidden = true;
}

function autoResizeTextarea() {
  if (!el.chatInput) return;
  el.chatInput.style.height = 'auto';
  el.chatInput.style.height = `${Math.min(el.chatInput.scrollHeight, 128)}px`;
}

// Unified click delegation
document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  const thread = getActiveThread();

  switch (action) {
    case 'switch-tab':
      switchTab(target.dataset.tab);
      break;
    case 'open-settings':
      openSettingsModal();
      break;
    case 'load-demo':
      loadDemoThread();
      break;
    case 'quick-prompt':
    case 'follow-up':
      handleSendPrompt(target.dataset.prompt);
      break;
    case 'focus-place': {
      const place = resolvePlaceById(thread, target.dataset.placeId);
      if (place) {
        state.selectedPlaceId = place.id;
        syncMapOverlays();
        mapController.focusPlace(place);
        renderActiveTab();
        if (window.innerWidth < 960 && state.sheetSnap === 'full') {
          setSheetSnap('half');
        }
      }
      break;
    }
    case 'toggle-fav': {
      const place = resolvePlaceById(thread, target.dataset.placeId);
      toggleFavoritePlace(place);
      break;
    }
    case 'toggle-route': {
      const place = resolvePlaceById(thread, target.dataset.placeId);
      toggleRouteStop(place);
      break;
    }
    case 'ask-about-place': {
      const place = resolvePlaceById(thread, target.dataset.placeId);
      if (place) {
        switchTab('chat');
        el.chatInput.value = `關於「${place.name}」，請再幫我確認它的招牌特色、適合時段與附近停車/捷運建議`;
        el.chatInput.focus();
        autoResizeTextarea();
      }
      break;
    }
    case 'speak-msg': {
      const msg = (thread.messages || []).find((m) => m.id === target.dataset.msgId);
      if (msg) {
        if (voiceController.isSpeaking) {
          voiceController.stopSpeaking();
          state.isSpeaking = false;
          updateVoiceUi();
        } else {
          const text = msg.voiceSummary || buildVoiceText({ markdown: msg.markdown });
          voiceController.speak(text, {
            rate: state.settings.speechRate,
            voiceURI: state.settings.voiceURI,
            onStart: () => {
              state.isSpeaking = true;
              updateVoiceUi();
            },
            onEnd: () => {
              state.isSpeaking = false;
              updateVoiceUi();
            },
          });
        }
      }
      break;
    }
    case 'retry-msg': {
      const idx = (thread.messages || []).findIndex((m) => m.id === target.dataset.msgId);
      if (idx >= 0) {
        const failedMsg = thread.messages[idx];
        const prevUser = idx > 0 && thread.messages[idx - 1]?.role === 'user' ? thread.messages[idx - 1] : null;
        const promptToRetry = failedMsg.retryPrompt || prevUser?.text || '';
        if (promptToRetry) {
          // Remove failed pair so retry replaces it cleanly
          if (prevUser) {
            thread.messages.splice(idx - 1, 2);
          } else {
            thread.messages.splice(idx, 1);
          }
          persistThreads();
          handleSendPrompt(promptToRetry);
        }
      }
      break;
    }
    case 'set-compare-filter':
      state.compareFilterTag = target.dataset.filter || 'all';
      renderActiveTab();
      break;
    case 'toggle-compare-table':
      state.compareTableOpen = !state.compareTableOpen;
      renderActiveTab();
      break;
    case 'ai-pick-compare': {
      const ids = state.compareIds.length
        ? state.compareIds
        : (thread.places || []).slice(0, 3).map((p) => p.id);
      const names = ids
        .map((id) => resolvePlaceById(thread, id)?.name)
        .filter(Boolean)
        .join('、');
      if (names) {
        switchTab('chat');
        handleSendPrompt(`請幫我針對「${names}」這幾間做深度比較，分析各自最適合的情境並挑出最佳推薦！`);
      }
      break;
    }
    case 'set-travel-mode':
      thread.travelMode = target.dataset.mode || 'driving';
      persistThreads();
      recalculateRoute();
      break;
    case 'add-origin-gps':
      locateUserGps({ addAsRouteOrigin: true });
      break;
    case 'optimize-route': {
      const stops = resolveRouteStops(thread);
      const optimized = optimizeStopOrder(stops);
      thread.routeStops = optimized.map((s) => s.id);
      persistThreads();
      recalculateRoute();
      showToast('已維持起點並最佳化後續停靠順路順序');
      break;
    }
    case 'clear-route':
      thread.routeStops = [];
      state.routeResult = null;
      persistThreads();
      mapController.setRoutePolyline([]);
      syncMapOverlays();
      renderActiveTab();
      break;
    case 'move-stop': {
      const idx = Number(target.dataset.idx);
      const dir = Number(target.dataset.dir);
      const stops = [...(thread.routeStops || [])];
      const nextIdx = idx + dir;
      if (nextIdx >= 0 && nextIdx < stops.length) {
        [stops[idx], stops[nextIdx]] = [stops[nextIdx], stops[idx]];
        thread.routeStops = stops;
        persistThreads();
        recalculateRoute();
      }
      break;
    }
    case 'remove-stop': {
      const idx = Number(target.dataset.idx);
      const stops = [...(thread.routeStops || [])];
      stops.splice(idx, 1);
      thread.routeStops = stops;
      persistThreads();
      recalculateRoute();
      break;
    }
    case 'copy-route': {
      const stops = resolveRouteStops(thread);
      const txt = buildRouteShareText(thread.title, stops, state.routeResult, thread.travelMode);
      await navigator.clipboard?.writeText(txt);
      showToast('已複製完整路線與 Google Maps 導航連結');
      break;
    }
    case 'share-route': {
      const stops = resolveRouteStops(thread);
      const txt = buildRouteShareText(thread.title, stops, state.routeResult, thread.travelMode);
      if (navigator.share) {
        try {
          await navigator.share({ title: thread.title || '問地圖行程路線', text: txt });
        } catch {
          // user cancelled
        }
      } else {
        await navigator.clipboard?.writeText(txt);
        showToast('已複製行程文字，可直接貼上分享至 LINE');
      }
      break;
    }
    case 'along-route-ask': {
      const stops = resolveRouteStops(thread);
      if (stops.length >= 2) {
        switchTab('chat');
        handleSendPrompt(
          `沿著「${stops[0].name}」到「${stops[stops.length - 1].name}」這段路線，幫我找 3 個順路且評價高的休息點或特色美食`
        );
      }
      break;
    }
    case 'set-fav-category':
      state.favCategory = target.dataset.category || '全部';
      renderActiveTab();
      break;
    case 'toggle-show-favs-map':
      state.showFavsOnMap = !state.showFavsOnMap;
      syncMapOverlays();
      renderActiveTab();
      break;
    case 'focus-fav': {
      const fav = state.favorites.find((f) => f.id === target.dataset.favId);
      if (fav) {
        state.showFavsOnMap = true;
        state.selectedPlaceId = fav.id;
        syncMapOverlays();
        mapController.focusPlace(fav);
      }
      break;
    }
    case 'add-fav-route': {
      const fav = state.favorites.find((f) => f.id === target.dataset.favId);
      if (fav) toggleRouteStop(fav);
      break;
    }
    case 'ask-about-fav': {
      const fav = state.favorites.find((f) => f.id === target.dataset.favId);
      if (fav) {
        switchTab('chat');
        el.chatInput.value = `以我收藏的「${fav.name}」（${fav.address || ''}）為中心，附近有什麼值得順遊或用餐的好選擇？`;
        el.chatInput.focus();
        autoResizeTextarea();
      }
      break;
    }
    case 'remove-fav': {
      state.favorites = state.favorites.filter((f) => f.id !== target.dataset.favId);
      store.saveFavorites(state.favorites);
      syncMapOverlays();
      renderActiveTab();
      break;
    }
    case 'select-thread': {
      const tid = target.dataset.threadId;
      if (tid) {
        state.activeThreadId = tid;
        store.setActiveThreadId(tid);
        state.selectedPlaceId = '';
        state.compareIds = [];
        state.routeResult = null;
        closeThreadsDrawer();
        syncMapOverlays();
        const t = getActiveThread();
        if (t.places?.length) mapController.fitAllPlaces(t.places);
        if ((t.routeStops || []).length >= 2) recalculateRoute();
        renderActiveTab({ scrollChat: true });
      }
      break;
    }
    case 'delete-thread': {
      const tid = target.dataset.threadId;
      state.threads = state.threads.filter((t) => t.id !== tid);
      persistThreads();
      if (state.activeThreadId === tid) {
        state.activeThreadId = state.threads[0]?.id || '';
        ensureActiveThread();
        syncMapOverlays();
        renderActiveTab({ scrollChat: true });
      }
      el.threadsList.innerHTML = renderThreadsList({
        threads: state.threads,
        activeThreadId: state.activeThreadId,
      });
      break;
    }
  }
});

// Change / Input delegation
document.addEventListener('change', (event) => {
  const target = event.target;
  if (target.id === 'compareSortSelect') {
    state.compareSort = target.value;
    renderActiveTab();
    return;
  }
  const action = target.dataset?.action;
  if (action === 'toggle-compare') {
    const id = target.dataset.placeId;
    if (target.checked) {
      if (!state.compareIds.includes(id)) state.compareIds.push(id);
    } else {
      state.compareIds = state.compareIds.filter((x) => x !== id);
    }
    renderActiveTab();
  } else if (action === 'fav-category-change') {
    const fav = state.favorites.find((f) => f.id === target.dataset.favId);
    if (fav) {
      fav.savedCategory = target.value;
      store.saveFavorites(state.favorites);
    }
  }
});

document.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'favSearchInput') {
    state.favSearch = target.value;
    renderActiveTab();
    const input = document.getElementById('favSearchInput');
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    return;
  }
  if (target.dataset?.action === 'fav-note-change') {
    const fav = state.favorites.find((f) => f.id === target.dataset.favId);
    if (fav) {
      fav.note = target.value;
      store.saveFavorites(state.favorites);
    }
  }
});

// Bind static controls
function bindStaticEvents() {
  el.leafletLayerSelect?.addEventListener('change', (e) => {
    const layerId = e.target.value;
    state.settings = store.saveSettings({ leafletLayer: layerId });
    mapController.setLeafletLayer(layerId);
  });

  el.btnTrafficToggle?.addEventListener('click', () => {
    const next = !mapController.trafficEnabled;
    mapController.toggleTraffic(next);
    el.btnTrafficToggle.classList.toggle('is-active', next);
  });

  el.btnLocateMe?.addEventListener('click', () => locateUserGps());
  el.btnManualLocation?.addEventListener('click', () => openLocationModal());
  el.btnCloseLocationModal?.addEventListener('click', closeLocationModal);
  el.locationModal?.addEventListener('click', (e) => {
    if (e.target === el.locationModal) closeLocationModal();
  });

  el.manualLocationForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const query = el.inputManualLocation?.value?.trim();
    if (!query) return;
    const btn = el.btnSubmitManualLocation;
    if (btn) btn.disabled = true;
    try {
      const center = mapController.getCenter() || getActiveThread().center || DEFAULT_CENTER;
      const hit = await geocodeManualLocation(query, {
        mapController,
        store,
        center,
      });
      if (!hit) {
        showToast('找不到該地點，請嘗試加上縣市名稱（例如：台北市士林區…）', 'warn');
        return;
      }
      applyLocationCenter({
        lat: hit.lat,
        lng: hit.lng,
        label: hit.label,
        isGps: false,
        addAsRouteOrigin: pendingGpsRouteOrigin,
      });
      el.inputManualLocation.value = '';
      closeLocationModal();
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  el.btnUseMapCenter?.addEventListener('click', async () => {
    const center = mapController.getCenter() || DEFAULT_CENTER;
    const label = (await reverseGeocodeNominatim(center.lat, center.lng)) || '目前地圖中心';
    applyLocationCenter({
      lat: center.lat,
      lng: center.lng,
      label,
      isGps: false,
      addAsRouteOrigin: pendingGpsRouteOrigin,
    });
    closeLocationModal();
  });

  el.btnRetryGps?.addEventListener('click', () => {
    const keepOrigin = pendingGpsRouteOrigin;
    closeLocationModal();
    locateUserGps({ addAsRouteOrigin: keepOrigin });
  });

  el.btnFitPlaces?.addEventListener('click', () => {
    mapController.fitAllPlaces(getActiveThread().places);
  });

  el.btnSearchArea?.addEventListener('click', async () => {
    const center = mapController.getCenter();
    const label = (await reverseGeocodeNominatim(center.lat, center.lng)) || '目前地圖區域';
    const thread = getActiveThread();
    thread.center = { lat: center.lat, lng: center.lng, label };
    persistThreads();
    el.btnSearchArea.hidden = true;
    state.mapMovedAway = false;
    renderActiveTab();
    switchTab('chat');
    handleSendPrompt(`請在「${label}」目前地圖可視範圍內，幫我重新推薦合適的地點`);
  });

  el.btnOpenThreads?.addEventListener('click', openThreadsDrawer);
  el.btnCloseThreads?.addEventListener('click', closeThreadsDrawer);
  el.threadsBackdrop?.addEventListener('click', closeThreadsDrawer);

  el.btnNewThread?.addEventListener('click', () => {
    const center = mapController.getCenter() || DEFAULT_CENTER;
    const t = store.createEmptyThread({
      lat: center.lat,
      lng: center.lng,
      label: getActiveThread().center?.label || DEFAULT_CENTER.label,
    });
    state.threads.unshift(t);
    state.activeThreadId = t.id;
    state.selectedPlaceId = '';
    state.compareIds = [];
    state.routeResult = null;
    persistThreads();
    store.setActiveThreadId(t.id);
    mapController.setRoutePolyline([]);
    syncMapOverlays();
    closeThreadsDrawer();
    switchTab('chat');
    renderActiveTab({ scrollChat: true });
  });

  el.btnThemeToggle?.addEventListener('click', () => {
    const current = state.settings.theme;
    const next = current === 'dark' ? 'light' : 'dark';
    state.settings = store.saveSettings({ theme: next });
    applyTheme(next);
  });

  el.btnOpenSettings?.addEventListener('click', openSettingsModal);
  el.btnCloseSettings?.addEventListener('click', closeSettingsModal);
  el.settingsModal?.addEventListener('click', (e) => {
    if (e.target === el.settingsModal) closeSettingsModal();
  });

  el.rangeSpeechRate?.addEventListener('input', (e) => {
    el.speechRateVal.textContent = `${e.target.value}x`;
  });

  el.btnTestGemini?.addEventListener('click', async () => {
    el.geminiTestResult.textContent = '正在測試連線…';
    const res = await testGeminiConnection(el.inputGeminiKey.value, el.selectGeminiModel.value);
    el.geminiTestResult.textContent = res.ok ? `✅ ${res.message}` : `❌ ${res.message}`;
  });

  el.btnSaveSettings?.addEventListener('click', async () => {
    const prevGoogleKey = state.settings.googleMapsApiKey;
    const prevEngineMode = state.settings.mapEngineMode;
    state.settings = store.saveSettings({
      geminiApiKey: el.inputGeminiKey.value.trim(),
      googleMapsApiKey: el.inputGoogleMapsKey.value.trim(),
      model: el.selectGeminiModel.value,
      mapEngineMode: el.selectEngineMode.value,
      useMapsGrounding: el.chkMapsGrounding.checked,
      useSearchGrounding: el.chkSearchGrounding.checked,
      enableStreaming: el.chkStreaming.checked,
      autoFallbackModel: el.chkAutoFallbackModel.checked,
      autoSpeak: el.chkAutoSpeak.checked,
      continuousVoice: el.chkContinuousVoice.checked,
      voiceAutoSend: el.chkVoiceAutoSend.checked,
      voiceURI: el.selectVoiceUri.value,
      speechRate: Number(el.rangeSpeechRate.value) || 1.05,
      theme: el.selectTheme.value,
    });

    voiceController.setContinuousMode(state.settings.continuousVoice);
    applyTheme(state.settings.theme);
    closeSettingsModal();

    if (
      prevGoogleKey !== state.settings.googleMapsApiKey ||
      prevEngineMode !== state.settings.mapEngineMode
    ) {
      await mapController.switchEngine(
        state.settings.mapEngineMode,
        state.settings.googleMapsApiKey
      );
      if ((getActiveThread().routeStops || []).length >= 2) {
        recalculateRoute();
      }
    }

    renderActiveTab();
    showToast('設定已儲存');
  });

  el.btnExportBackup?.addEventListener('click', () => {
    const json = store.exportBackupJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `askMaps-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast('已匯出對話與收藏備份（不含 API Key）');
  });

  el.inputImportBackup?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      const res = store.importBackupJson(txt, { mode: 'merge' });
      state.threads = store.getThreads();
      state.favorites = store.getFavorites();
      state.settings = store.getSettings();
      syncMapOverlays();
      renderActiveTab();
      showToast(`已匯入並合併 ${res.threadCount} 筆對話與 ${res.favoriteCount} 筆收藏`);
    } catch (err) {
      showToast(err?.message || '匯入失敗', 'error');
    } finally {
      e.target.value = '';
    }
  });

  el.btnClearKeys?.addEventListener('click', () => {
    state.settings = store.clearApiKeys();
    el.inputGeminiKey.value = '';
    el.inputGoogleMapsKey.value = '';
    mapController.switchEngine('leaflet', '');
    showToast('已清除本機儲存的 API Key');
  });

  el.btnClearAll?.addEventListener('click', () => {
    if (!confirm('確定要清除本機所有對話紀錄、收藏與 API Key 嗎？')) return;
    store.clearAllData();
    location.reload();
  });

  // Mobile sheet snap cycling
  el.sheetGrabberBtn?.addEventListener('click', () => {
    const order = ['peek', 'half', 'full'];
    const next = order[(order.indexOf(state.sheetSnap) + 1) % order.length];
    setSheetSnap(next);
  });

  // Composer events
  el.chatInput?.addEventListener('input', autoResizeTextarea);
  el.chatInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSendPrompt(el.chatInput.value);
    }
  });
  el.chatComposer?.addEventListener('submit', (e) => {
    e.preventDefault();
    handleSendPrompt(el.chatInput.value);
  });

  el.btnVoiceMic?.addEventListener('click', () => {
    if (state.isListening) {
      voiceController.stopListening();
    } else {
      voiceController.startListening(getVoiceCallbacks());
    }
  });

  el.btnContinuousVoice?.addEventListener('click', () => {
    const next = !voiceController.continuousMode;
    voiceController.setContinuousMode(next);
    state.settings = store.saveSettings({ continuousVoice: next });
    updateVoiceUi();
    if (next && !state.isListening) {
      voiceController.startListening(getVoiceCallbacks());
      showToast('已開啟連續語音對話模式');
    } else if (!next) {
      voiceController.stopListening();
      showToast('已關閉連續語音對話模式');
    }
  });
}

async function bootstrap() {
  ensureActiveThread();
  applyTheme(state.settings.theme);
  voiceController.setContinuousMode(Boolean(state.settings.continuousVoice));

  // Populate Leaflet layer select
  if (el.leafletLayerSelect) {
    el.leafletLayerSelect.innerHTML = LEAFLET_LAYERS.map(
      (l) => `<option value="${l.id}">${l.name}</option>`
    ).join('');
  }

  bindStaticEvents();
  setSheetSnap('half');

  const thread = getActiveThread();
  const initialCenter = thread.center || DEFAULT_CENTER;
  state.lastSearchCenter = { ...initialCenter };

  await mapController.init(el.mapCanvas, {
    center: initialCenter,
    zoom: 13,
    engineMode: state.settings.mapEngineMode,
    googleMapsApiKey: state.settings.googleMapsApiKey,
    leafletLayer: state.settings.leafletLayer,
    onCenterChange: (newCenter) => {
      const movedKm = haversineKm(state.lastSearchCenter, newCenter);
      state.mapMovedAway = Boolean(movedKm !== null && movedKm > 1.2);
      if (el.btnSearchArea) el.btnSearchArea.hidden = !state.mapMovedAway;
    },
    onPinClick: (place) => {
      state.selectedPlaceId = place.id;
      syncMapOverlays();
      mapController.focusPlace(place);
      if (state.activeTab !== 'compare' && (getActiveThread().places || []).length) {
        state.activeTab = 'compare';
      }
      renderActiveTab();
      const card = document.querySelector(`[data-place-id="${CSS.escape(place.id)}"]`);
      card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    },
    onEngineChanged: () => updateBadgesAndHeader(),
    onNotice: (msg) => showToast(msg, 'warn'),
  });

  syncMapOverlays();
  if (thread.places?.length) {
    mapController.fitAllPlaces(thread.places);
  }
  if ((thread.routeStops || []).length >= 2) {
    recalculateRoute();
  }
  renderActiveTab({ scrollChat: true });

  // Warm voice list when available
  if (voiceController.isTtsSupported()) {
    globalThis.speechSynthesis.addEventListener?.('voiceschanged', () => {
      if (!el.settingsModal.hidden) populateSettingsForm();
    });
  }
}

bootstrap();
