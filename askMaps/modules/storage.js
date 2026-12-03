import { DEFAULT_CENTER, DEFAULT_SETTINGS } from './config.js';

const KEYS = {
  settings: 'askMaps_v1_settings',
  threads: 'askMaps_v1_threads',
  activeThreadId: 'askMaps_v1_active_thread',
  favorites: 'askMaps_v1_favorites',
  geoCache: 'askMaps_v1_geo_cache',
};

const MAX_THREADS = 30;
const MAX_GEO_CACHE = 200;

function resolveBackend(customBackend) {
  if (customBackend) return customBackend;
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  const memory = new Map();
  return {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => memory.set(k, String(v)),
    removeItem: (k) => memory.delete(k),
  };
}

function readJson(backend, key, fallback) {
  try {
    const raw = backend.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(backend, key, value) {
  try {
    backend.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function createStore(customBackend) {
  const backend = resolveBackend(customBackend);

  function getSettings() {
    const saved = readJson(backend, KEYS.settings, {});
    return { ...DEFAULT_SETTINGS, ...(saved && typeof saved === 'object' ? saved : {}) };
  }

  function saveSettings(nextSettings) {
    const merged = { ...getSettings(), ...(nextSettings || {}) };
    writeJson(backend, KEYS.settings, merged);
    return merged;
  }

  function getThreads() {
    const list = readJson(backend, KEYS.threads, []);
    return Array.isArray(list) ? list : [];
  }

  function saveThreads(threads) {
    const normalized = Array.isArray(threads) ? threads.slice(0, MAX_THREADS) : [];
    writeJson(backend, KEYS.threads, normalized);
    return normalized;
  }

  function getActiveThreadId() {
    return backend.getItem(KEYS.activeThreadId) || '';
  }

  function setActiveThreadId(id) {
    if (!id) {
      backend.removeItem(KEYS.activeThreadId);
    } else {
      backend.setItem(KEYS.activeThreadId, String(id));
    }
  }

  function createEmptyThread(center = DEFAULT_CENTER) {
    const now = Date.now();
    return {
      id: `t_${now}_${Math.random().toString(36).slice(2, 7)}`,
      title: '新對話',
      updatedAt: now,
      lastInteractionId: null,
      lastInteractionModel: null,
      travelMode: 'driving',
      center: {
        lat: Number(center?.lat) || DEFAULT_CENTER.lat,
        lng: Number(center?.lng) || DEFAULT_CENTER.lng,
        label: String(center?.label || DEFAULT_CENTER.label),
      },
      places: [],
      routeStops: [],
      messages: [],
    };
  }

  function getFavorites() {
    const list = readJson(backend, KEYS.favorites, []);
    return Array.isArray(list) ? list : [];
  }

  function saveFavorites(favorites) {
    const list = Array.isArray(favorites) ? favorites : [];
    writeJson(backend, KEYS.favorites, list);
    return list;
  }

  function getGeoCache() {
    const cache = readJson(backend, KEYS.geoCache, {});
    return cache && typeof cache === 'object' ? cache : {};
  }

  function setGeoCacheEntry(query, entry) {
    if (!query || !entry) return;
    const key = String(query).trim().toLowerCase();
    const cache = getGeoCache();
    cache[key] = { ...entry, cachedAt: Date.now() };
    const keys = Object.keys(cache);
    if (keys.length > MAX_GEO_CACHE) {
      keys.sort((a, b) => (cache[a]?.cachedAt || 0) - (cache[b]?.cachedAt || 0));
      for (const oldKey of keys.slice(0, keys.length - MAX_GEO_CACHE)) {
        delete cache[oldKey];
      }
    }
    writeJson(backend, KEYS.geoCache, cache);
  }

  function exportBackupJson() {
    const settings = getSettings();
    // Never export API keys!
    const safePrefs = { ...settings };
    delete safePrefs.geminiApiKey;
    delete safePrefs.googleMapsApiKey;

    return JSON.stringify(
      {
        app: 'askMaps',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        preferences: safePrefs,
        threads: getThreads(),
        favorites: getFavorites(),
      },
      null,
      2
    );
  }

  function importBackupJson(jsonStr, { mode = 'merge' } = {}) {
    let parsed;
    try {
      parsed = JSON.parse(jsonStr);
    } catch {
      throw new Error('備份檔案不是有效的 JSON 格式');
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('備份檔案內容無效');
    }
    if (parsed.app && parsed.app !== 'askMaps') {
      throw new Error('此 JSON 檔案不是「問地圖 Ask Maps」的備份檔');
    }

    const incomingThreads = Array.isArray(parsed.threads) ? parsed.threads : [];
    const incomingFavs = Array.isArray(parsed.favorites) ? parsed.favorites : [];

    let finalThreads;
    let finalFavs;

    if (mode === 'replace') {
      finalThreads = saveThreads(incomingThreads);
      finalFavs = saveFavorites(incomingFavs);
    } else {
      const existingThreads = getThreads();
      const threadMap = new Map(existingThreads.map((t) => [t.id, t]));
      for (const t of incomingThreads) {
        if (!t || !t.id) continue;
        const prev = threadMap.get(t.id);
        if (!prev || (t.updatedAt || 0) > (prev.updatedAt || 0)) {
          threadMap.set(t.id, t);
        }
      }
      finalThreads = saveThreads(
        Array.from(threadMap.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      );

      const existingFavs = getFavorites();
      const favMap = new Map(existingFavs.map((f) => [f.id || f.name, f]));
      for (const f of incomingFavs) {
        if (!f || !f.name) continue;
        const key = f.id || f.name;
        if (!favMap.has(key)) favMap.set(key, f);
      }
      finalFavs = saveFavorites(Array.from(favMap.values()));
    }

    if (parsed.preferences && typeof parsed.preferences === 'object') {
      const safePrefs = { ...parsed.preferences };
      delete safePrefs.geminiApiKey;
      delete safePrefs.googleMapsApiKey;
      saveSettings(safePrefs);
    }

    return {
      threadCount: finalThreads.length,
      favoriteCount: finalFavs.length,
    };
  }

  function clearApiKeys() {
    return saveSettings({ geminiApiKey: '', googleMapsApiKey: '' });
  }

  function clearAllData() {
    Object.values(KEYS).forEach((k) => backend.removeItem(k));
  }

  return {
    getSettings,
    saveSettings,
    getThreads,
    saveThreads,
    getActiveThreadId,
    setActiveThreadId,
    createEmptyThread,
    getFavorites,
    saveFavorites,
    getGeoCache,
    setGeoCacheEntry,
    exportBackupJson,
    importBackupJson,
    clearApiKeys,
    clearAllData,
  };
}

export const defaultStore = createStore();
