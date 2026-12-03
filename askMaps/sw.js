const SW_VERSION = 'v2';
const CACHE_PREFIX = 'askMaps-';
const CACHE_NAME = `${CACHE_PREFIX}${SW_VERSION}`;

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icons/askMaps-192.svg',
  './icons/askMaps-512.svg',
  './icons/askMaps-192.png',
  './icons/askMaps-512.png',
  './icons/askMaps-512-maskable.png',
  './icons/apple-touch-icon.png',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './modules/config.js',
  './modules/storage.js',
  './modules/parser.js',
  './modules/gemini.js',
  './modules/places.js',
  './modules/routing.js',
  './modules/mapEngine.js',
  './modules/voice.js',
  './modules/ui.js',
  './modules/app.js',
];

const NETWORK_FIRST_SUFFIXES = [
  '/index.html',
  '/styles.css',
  '/manifest.webmanifest',
  '/modules/config.js',
  '/modules/storage.js',
  '/modules/parser.js',
  '/modules/gemini.js',
  '/modules/places.js',
  '/modules/routing.js',
  '/modules/mapEngine.js',
  '/modules/voice.js',
  '/modules/ui.js',
  '/modules/app.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'get-sw-version') {
    event.ports?.[0]?.postMessage({ version: SW_VERSION, cacheName: CACHE_NAME });
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Never intercept or cache cross-origin APIs, map tiles, OSRM, Nominatim, or Google Maps SDK
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
          }
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  if (NETWORK_FIRST_SUFFIXES.some((suffix) => url.pathname.endsWith(suffix))) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(() => caches.match(request, { ignoreSearch: true }))
    );
    return;
  }

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((res) => {
          if (res && res.ok && (url.pathname.includes('/vendor/') || url.pathname.includes('/icons/'))) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(() => cached);
    })
  );
});
