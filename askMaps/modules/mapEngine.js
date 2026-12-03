import { DEFAULT_CENTER, LEAFLET_LAYERS } from './config.js';
import { escapeHtml, isValidCoord } from './parser.js';

let googleScriptPromise = null;
let loadedGoogleKey = '';

function loadGoogleMapsScript(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) return Promise.reject(new Error('缺少 Google Maps API Key'));

  if (globalThis.google?.maps?.importLibrary && loadedGoogleKey === cleanKey) {
    return Promise.resolve();
  }

  if (googleScriptPromise && loadedGoogleKey === cleanKey) {
    return googleScriptPromise;
  }

  loadedGoogleKey = cleanKey;
  googleScriptPromise = new Promise((resolve, reject) => {
    const existing = document.getElementById('askMaps-google-maps-sdk');
    if (existing) existing.remove();

    const callbackName = '__askMapsGmapsInit';
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('Google Maps SDK 載入逾時'));
    }, 10000);

    const cleanup = () => {
      clearTimeout(timeout);
      delete window[callbackName];
    };

    window[callbackName] = () => {
      cleanup();
      resolve();
    };

    const script = document.createElement('script');
    script.id = 'askMaps-google-maps-sdk';
    script.async = true;
    script.defer = true;
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      cleanKey
    )}&v=weekly&language=zh-TW&region=TW&loading=async&callback=${callbackName}`;
    script.onerror = () => {
      cleanup();
      reject(new Error('Google Maps SDK 腳本載入失敗'));
    };
    document.head.appendChild(script);
  });

  return googleScriptPromise;
}

function makeGooglePinDataUri(label, { bg = '#0F766E', selected = false, isFav = false } = {}) {
  const size = selected ? 42 : 34;
  const cx = size / 2;
  const r = selected ? 15 : 12;
  const stroke = selected ? '#FDE68A' : '#FFFFFF';
  const sw = selected ? 3 : 2.2;
  const starBadge = isFav
    ? `<circle cx="${size - 7}" cy="7" r="6" fill="#F59E0B" stroke="#FFFFFF" stroke-width="1.5"/>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size + 8}" viewBox="0 0 ${size} ${
    size + 8
  }">
    <path d="M${cx} ${size + 5} L${cx - 6} ${cx + r - 3} L${cx + 6} ${cx + r - 3} Z" fill="${bg}"/>
    <circle cx="${cx}" cy="${cx}" r="${r}" fill="${bg}" stroke="${stroke}" stroke-width="${sw}"/>
    <text x="${cx}" y="${cx + 4}" text-anchor="middle" font-family="system-ui,sans-serif" font-size="${
      selected ? 13 : 11
    }" font-weight="700" fill="#FFFFFF">${escapeHtml(label)}</text>
    ${starBadge}
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

export class MapController {
  constructor() {
    this.containerEl = null;
    this.activeEngine = 'leaflet'; // 'leaflet' | 'google'
    this.leafletMap = null;
    this.leafletTileLayer = null;
    this.leafletMarkersLayer = null;
    this.leafletRouteLayer = null;
    this.leafletUserLayer = null;
    this.leafletLayerId = 'nlsc-emap';

    this.googleMap = null;
    this.googleMarkers = [];
    this.googlePolylines = [];
    this.googleUserMarker = null;
    this.googleTrafficLayer = null;
    this.trafficEnabled = false;

    this.currentPlaces = [];
    this.currentMarkerOpts = {};
    this.currentRouteData = null;
    this.currentUserLoc = null;
    this.lastCenter = { ...DEFAULT_CENTER };
    this.callbacks = {};
    this.tileErrorCount = 0;
  }

  getActiveEngine() {
    return this.activeEngine;
  }

  async init(
    containerEl,
    {
      center = DEFAULT_CENTER,
      zoom = 13,
      engineMode = 'auto',
      googleMapsApiKey = '',
      leafletLayer = 'nlsc-emap',
      onCenterChange,
      onPinClick,
      onEngineChanged,
      onNotice,
    } = {}
  ) {
    this.containerEl = containerEl;
    this.lastCenter = { lat: Number(center.lat), lng: Number(center.lng) };
    this.leafletLayerId = leafletLayer || 'nlsc-emap';
    this.callbacks = { onCenterChange, onPinClick, onEngineChanged, onNotice };

    const wantsGoogle =
      (engineMode === 'google' || engineMode === 'auto') && Boolean(String(googleMapsApiKey || '').trim());

    if (wantsGoogle) {
      try {
        await this._initGoogleMap(googleMapsApiKey, this.lastCenter, zoom);
        this.activeEngine = 'google';
        this.callbacks.onEngineChanged?.('google');
        return 'google';
      } catch (err) {
        this.callbacks.onNotice?.(
          `Google Maps 載入失敗（${err?.message || '金鑰或權限問題'}），已自動切換為免費台灣地圖。`
        );
      }
    }

    this._initLeafletMap(this.lastCenter, zoom);
    this.activeEngine = 'leaflet';
    this.callbacks.onEngineChanged?.('leaflet');
    return 'leaflet';
  }

  async switchEngine(engineMode, googleMapsApiKey) {
    if (!this.containerEl) return this.activeEngine;
    const center = this.getCenter() || this.lastCenter;
    const zoom = this.getZoom() || 13;
    this.destroyMapInstance();
    const engine = await this.init(this.containerEl, {
      center,
      zoom,
      engineMode,
      googleMapsApiKey,
      leafletLayer: this.leafletLayerId,
      ...this.callbacks,
    });
    // Restore layers
    if (this.currentUserLoc) {
      this.setUserLocation(this.currentUserLoc.lat, this.currentUserLoc.lng);
    }
    if (this.currentPlaces.length) {
      this.setPlaces(this.currentPlaces, this.currentMarkerOpts);
    }
    if (this.currentRouteData) {
      this.setRoutePolyline(this.currentRouteData.latLngs, this.currentRouteData.opts);
    }
    return engine;
  }

  destroyMapInstance() {
    if (this.leafletMap) {
      this.leafletMap.remove();
      this.leafletMap = null;
      this.leafletTileLayer = null;
      this.leafletMarkersLayer = null;
      this.leafletRouteLayer = null;
      this.leafletUserLayer = null;
    }
    if (this.googleMap) {
      this._clearGoogleOverlays();
      if (this.googleUserMarker) {
        this.googleUserMarker.setMap(null);
        this.googleUserMarker = null;
      }
      if (this.googleTrafficLayer) {
        this.googleTrafficLayer.setMap(null);
        this.googleTrafficLayer = null;
      }
      this.googleMap = null;
    }
    if (this.containerEl) {
      this.containerEl.innerHTML = '';
    }
  }

  _initLeafletMap(center, zoom) {
    const L = globalThis.L;
    if (!L) throw new Error('Leaflet 未載入');

    this.leafletMap = L.map(this.containerEl, {
      zoomControl: false,
      attributionControl: true,
    }).setView([center.lat, center.lng], zoom);

    L.control.zoom({ position: 'bottomright' }).addTo(this.leafletMap);

    this.leafletRouteLayer = L.layerGroup().addTo(this.leafletMap);
    this.leafletMarkersLayer = L.layerGroup().addTo(this.leafletMap);
    this.leafletUserLayer = L.layerGroup().addTo(this.leafletMap);

    this.setLeafletLayer(this.leafletLayerId);

    this.leafletMap.on('moveend', () => {
      const c = this.leafletMap.getCenter();
      this.lastCenter = { lat: c.lat, lng: c.lng };
      this.callbacks.onCenterChange?.(this.lastCenter, this.getBounds());
    });
  }

  setLeafletLayer(layerId) {
    this.leafletLayerId = layerId || 'nlsc-emap';
    if (this.activeEngine !== 'leaflet' || !this.leafletMap) return;
    const L = globalThis.L;
    const layerDef = LEAFLET_LAYERS.find((l) => l.id === this.leafletLayerId) || LEAFLET_LAYERS[0];

    if (this.leafletTileLayer) {
      this.leafletMap.removeLayer(this.leafletTileLayer);
    }

    this.tileErrorCount = 0;
    const tileLayer = L.tileLayer(layerDef.url, {
      maxZoom: layerDef.maxZoom,
      minZoom: layerDef.minZoom,
      attribution: layerDef.attribution,
      crossOrigin: true,
    });

    tileLayer.on('tileerror', () => {
      this.tileErrorCount++;
      if (this.tileErrorCount === 10 && this.leafletLayerId === 'nlsc-emap') {
        this.callbacks.onNotice?.('國土測繪中心圖磚暫時無回應，已自動切換為 Carto 街道圖。');
        this.setLeafletLayer('carto-voyager');
      }
    });

    tileLayer.addTo(this.leafletMap);
    this.leafletTileLayer = tileLayer;
  }

  async _initGoogleMap(apiKey, center, zoom) {
    window.gm_authFailure = () => {
      this.callbacks.onNotice?.('Google Maps API Key 驗證失敗或未授權此網域，已自動切回免費台灣地圖。');
      this.switchEngine('leaflet', '');
    };

    await loadGoogleMapsScript(apiKey);
    const { Map } = await globalThis.google.maps.importLibrary('maps');
    this.googleMap = new Map(this.containerEl, {
      center: { lat: center.lat, lng: center.lng },
      zoom,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: false,
      zoomControl: true,
      gestureHandling: 'greedy',
    });

    this.googleMap.addListener('idle', () => {
      const c = this.googleMap.getCenter();
      if (!c) return;
      this.lastCenter = { lat: c.lat(), lng: c.lng() };
      this.callbacks.onCenterChange?.(this.lastCenter, this.getBounds());
    });

    if (this.trafficEnabled) {
      this.toggleTraffic(true);
    }
  }

  toggleTraffic(enabled) {
    this.trafficEnabled = Boolean(enabled);
    if (this.activeEngine !== 'google' || !this.googleMap || !globalThis.google?.maps) return;
    if (!this.googleTrafficLayer) {
      this.googleTrafficLayer = new globalThis.google.maps.TrafficLayer();
    }
    this.googleTrafficLayer.setMap(this.trafficEnabled ? this.googleMap : null);
  }

  getCenter() {
    if (this.activeEngine === 'google' && this.googleMap) {
      const c = this.googleMap.getCenter();
      return c ? { lat: c.lat(), lng: c.lng() } : this.lastCenter;
    }
    if (this.leafletMap) {
      const c = this.leafletMap.getCenter();
      return { lat: c.lat, lng: c.lng };
    }
    return this.lastCenter;
  }

  getZoom() {
    if (this.activeEngine === 'google' && this.googleMap) {
      return this.googleMap.getZoom() || 13;
    }
    if (this.leafletMap) {
      return this.leafletMap.getZoom() || 13;
    }
    return 13;
  }

  getBounds() {
    if (this.activeEngine === 'google' && this.googleMap) {
      const b = this.googleMap.getBounds();
      if (!b) return null;
      const ne = b.getNorthEast();
      const sw = b.getSouthWest();
      return { north: ne.lat(), east: ne.lng(), south: sw.lat(), west: sw.lng() };
    }
    if (this.leafletMap) {
      const b = this.leafletMap.getBounds();
      return {
        north: b.getNorth(),
        east: b.getEast(),
        south: b.getSouth(),
        west: b.getWest(),
      };
    }
    return null;
  }

  setUserLocation(lat, lng) {
    if (!isValidCoord(lat, lng)) return;
    this.currentUserLoc = { lat: Number(lat), lng: Number(lng) };

    if (this.activeEngine === 'google' && this.googleMap && globalThis.google?.maps) {
      if (this.googleUserMarker) this.googleUserMarker.setMap(null);
      this.googleUserMarker = new globalThis.google.maps.Marker({
        map: this.googleMap,
        position: this.currentUserLoc,
        title: '目前位置',
        zIndex: 999,
        icon: {
          path: globalThis.google.maps.SymbolPath.CIRCLE,
          scale: 8,
          fillColor: '#1A73E8',
          fillOpacity: 1,
          strokeColor: '#FFFFFF',
          strokeWeight: 3,
        },
      });
      return;
    }

    if (this.leafletMap && this.leafletUserLayer && globalThis.L) {
      this.leafletUserLayer.clearLayers();
      const icon = globalThis.L.divIcon({
        className: 'user-gps-marker',
        html: '<div class="gps-pulse"></div><div class="gps-dot"></div>',
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      globalThis.L.marker([this.currentUserLoc.lat, this.currentUserLoc.lng], {
        icon,
        zIndexOffset: 900,
      })
        .bindTooltip('目前位置')
        .addTo(this.leafletUserLayer);
    }
  }

  _clearGoogleOverlays() {
    for (const m of this.googleMarkers) m.setMap(null);
    this.googleMarkers = [];
  }

  setPlaces(places = [], opts = {}) {
    this.currentPlaces = Array.isArray(places) ? places : [];
    this.currentMarkerOpts = opts || {};

    const selectedId = opts.selectedId || '';
    const favoriteIds = new Set(opts.favoriteIds || []);
    const routeStopIds = Array.isArray(opts.routeStopIds) ? opts.routeStopIds : [];
    const routeIndexMap = new Map(routeStopIds.map((id, i) => [id, i + 1]));

    const validPlaces = this.currentPlaces.filter((p) => isValidCoord(p?.lat, p?.lng));

    if (this.activeEngine === 'google' && this.googleMap && globalThis.google?.maps) {
      this._clearGoogleOverlays();
      validPlaces.forEach((place, idx) => {
        const routeOrder = routeIndexMap.get(place.id);
        const label = routeOrder ? String(routeOrder) : String(idx + 1);
        const isSelected = place.id === selectedId;
        const isFav = favoriteIds.has(place.id) || favoriteIds.has(place.placeId);
        const bg = routeOrder ? '#1A73E8' : '#0F766E';
        const marker = new globalThis.google.maps.Marker({
          map: this.googleMap,
          position: { lat: Number(place.lat), lng: Number(place.lng) },
          title: place.name,
          zIndex: isSelected ? 500 : routeOrder ? 300 : 100 + (validPlaces.length - idx),
          icon: {
            url: makeGooglePinDataUri(label, { bg, selected: isSelected, isFav }),
          },
        });
        marker.addListener('click', () => this.callbacks.onPinClick?.(place));
        this.googleMarkers.push(marker);
      });
      return;
    }

    if (this.leafletMap && this.leafletMarkersLayer && globalThis.L) {
      this.leafletMarkersLayer.clearLayers();
      validPlaces.forEach((place, idx) => {
        const routeOrder = routeIndexMap.get(place.id);
        const label = routeOrder ? String(routeOrder) : String(idx + 1);
        const isSelected = place.id === selectedId;
        const isFav = favoriteIds.has(place.id) || favoriteIds.has(place.placeId);

        const cls = [
          'ask-pin',
          routeOrder ? 'is-route' : '',
          isSelected ? 'is-selected' : '',
        ]
          .filter(Boolean)
          .join(' ');

        const html = `<div class="${cls}"><span>${escapeHtml(label)}</span>${
          isFav ? '<i class="pin-star" aria-hidden="true">★</i>' : ''
        }</div>`;

        const icon = globalThis.L.divIcon({
          className: 'ask-pin-wrapper',
          html,
          iconSize: [34, 42],
          iconAnchor: [17, 38],
        });

        const marker = globalThis.L.marker([Number(place.lat), Number(place.lng)], {
          icon,
          zIndexOffset: isSelected ? 600 : routeOrder ? 300 : 100,
        });

        marker.bindTooltip(
          `<strong>${escapeHtml(place.name)}</strong>${place.rating ? ` · ★ ${place.rating}` : ''}`,
          { direction: 'top', offset: [0, -30] }
        );
        marker.on('click', () => this.callbacks.onPinClick?.(place));
        marker.addTo(this.leafletMarkersLayer);
      });
    }
  }

  setRoutePolyline(latLngs = [], opts = {}) {
    this.currentRouteData = latLngs?.length ? { latLngs, opts } : null;

    if (this.activeEngine === 'google' && this.googleMap && globalThis.google?.maps) {
      for (const p of this.googlePolylines) p.setMap(null);
      this.googlePolylines = [];
      if (!Array.isArray(latLngs) || latLngs.length < 2) return;

      const path = latLngs.map(([lat, lng]) => ({ lat: Number(lat), lng: Number(lng) }));
      const halo = new globalThis.google.maps.Polyline({
        path,
        geodesic: true,
        strokeColor: '#FFFFFF',
        strokeOpacity: 0.9,
        strokeWeight: 8,
        map: this.googleMap,
        zIndex: 50,
      });
      const mainLine = new globalThis.google.maps.Polyline({
        path,
        geodesic: true,
        strokeColor: opts.isEstimatedMode ? '#7C3AED' : '#1A73E8',
        strokeOpacity: 0.92,
        strokeWeight: 5,
        map: this.googleMap,
        zIndex: 55,
      });
      this.googlePolylines.push(halo, mainLine);
      this.fitCoordinates(latLngs);
      return;
    }

    if (this.leafletMap && this.leafletRouteLayer && globalThis.L) {
      this.leafletRouteLayer.clearLayers();
      if (!Array.isArray(latLngs) || latLngs.length < 2) return;

      const halo = globalThis.L.polyline(latLngs, {
        color: '#FFFFFF',
        weight: 8,
        opacity: 0.88,
        lineJoin: 'round',
      });
      const mainLine = globalThis.L.polyline(latLngs, {
        color: opts.isEstimatedMode ? '#7C3AED' : '#1A73E8',
        weight: 5,
        opacity: 0.92,
        dashArray: opts.isEstimatedMode ? '8 8' : null,
        lineJoin: 'round',
      });
      halo.addTo(this.leafletRouteLayer);
      mainLine.addTo(this.leafletRouteLayer);
      this.fitCoordinates(latLngs);
    }
  }

  fitCoordinates(coords = []) {
    const valid = (Array.isArray(coords) ? coords : []).filter(([lat, lng]) => isValidCoord(lat, lng));
    if (!valid.length) return;
    if (valid.length === 1) {
      this.panTo(valid[0][0], valid[0][1], 15);
      return;
    }

    if (this.activeEngine === 'google' && this.googleMap && globalThis.google?.maps) {
      const bounds = new globalThis.google.maps.LatLngBounds();
      valid.forEach(([lat, lng]) => bounds.extend({ lat: Number(lat), lng: Number(lng) }));
      this.googleMap.fitBounds(bounds, 52);
      return;
    }

    if (this.leafletMap && globalThis.L) {
      const bounds = globalThis.L.latLngBounds(valid);
      this.leafletMap.fitBounds(bounds, { padding: [48, 48], maxZoom: 16 });
    }
  }

  fitAllPlaces(places = this.currentPlaces) {
    const coords = (Array.isArray(places) ? places : [])
      .filter((p) => isValidCoord(p?.lat, p?.lng))
      .map((p) => [Number(p.lat), Number(p.lng)]);
    if (coords.length) this.fitCoordinates(coords);
  }

  panTo(lat, lng, zoom = null) {
    if (!isValidCoord(lat, lng)) return;
    if (this.activeEngine === 'google' && this.googleMap) {
      this.googleMap.panTo({ lat: Number(lat), lng: Number(lng) });
      if (zoom !== null) this.googleMap.setZoom(zoom);
      return;
    }
    if (this.leafletMap) {
      if (zoom !== null) {
        this.leafletMap.setView([Number(lat), Number(lng)], zoom, { animate: true });
      } else {
        this.leafletMap.panTo([Number(lat), Number(lng)], { animate: true });
      }
    }
  }

  focusPlace(place) {
    if (!place || !isValidCoord(place.lat, place.lng)) return;
    const currentZoom = this.getZoom();
    this.panTo(place.lat, place.lng, Math.max(currentZoom, 15));
  }

  invalidateSize() {
    if (this.activeEngine === 'leaflet' && this.leafletMap) {
      setTimeout(() => this.leafletMap?.invalidateSize(), 260);
    } else if (this.activeEngine === 'google' && this.googleMap && globalThis.google?.maps) {
      setTimeout(() => globalThis.google.maps.event.trigger(this.googleMap, 'resize'), 260);
    }
  }
}
