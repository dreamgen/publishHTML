import { TRAVEL_MODES } from './config.js';
import { isValidCoord } from './parser.js';
import { formatDistance, formatDuration, haversineKm } from './places.js';

function getModeMeta(travelModeId) {
  return TRAVEL_MODES.find((m) => m.id === travelModeId) || TRAVEL_MODES[0];
}

function latLngLiteral(stop) {
  return { lat: Number(stop.lat), lng: Number(stop.lng) };
}

function extractPathCoords(pathArr) {
  if (!Array.isArray(pathArr)) return [];
  return pathArr
    .map((pt) => {
      if (!pt) return null;
      const lat = typeof pt.lat === 'function' ? pt.lat() : Number(pt.lat);
      const lng = typeof pt.lng === 'function' ? pt.lng() : Number(pt.lng);
      return isValidCoord(lat, lng) ? [lat, lng] : null;
    })
    .filter(Boolean);
}

function extractTransitSteps(leg) {
  const steps = Array.isArray(leg?.steps) ? leg.steps : [];
  const badges = [];
  for (const step of steps) {
    const td = step?.transitDetails;
    if (!td) continue;
    const lineName = td.transitLine?.nameShort || td.transitLine?.name || '';
    const vehicle = td.transitLine?.vehicle?.name || td.transitLine?.vehicle?.type || '';
    const dep = td.stopDetails?.departureStop?.name || '';
    const arr = td.stopDetails?.arrivalStop?.name || '';
    const numStops = td.stopCount || '';
    badges.push({
      lineName: String(lineName || vehicle || '大眾運輸').trim(),
      vehicle: String(vehicle || '').trim(),
      departureStop: String(dep).trim(),
      arrivalStop: String(arr).trim(),
      stopCount: numStops ? Number(numStops) : null,
    });
  }
  return badges;
}

async function computeGoogleRoutesSdk(stops, modeMeta) {
  const { Route } = await globalThis.google.maps.importLibrary('routes');
  const fields = ['path', 'distanceMeters', 'durationMillis', 'legs', 'localizedValues'];

  // Google Transit does not support intermediate waypoints in a single call -> chain leg-by-leg
  if (modeMeta.googleMode === 'TRANSIT' && stops.length > 2) {
    const allPath = [];
    const legs = [];
    let totalDistance = 0;
    let totalDurationSec = 0;

    for (let i = 0; i < stops.length - 1; i++) {
      const res = await Route.computeRoutes({
        origin: latLngLiteral(stops[i]),
        destination: latLngLiteral(stops[i + 1]),
        travelMode: 'TRANSIT',
        language: 'zh-TW',
        units: 'METRIC',
        fields,
      });
      const route = res?.routes?.[0];
      if (!route) throw new Error('查無大眾運輸路線');
      const segPath = extractPathCoords(route.path);
      if (segPath.length) allPath.push(...segPath);
      const dist = Number(route.distanceMeters) || 0;
      const durSec = Math.round((Number(route.durationMillis) || 0) / 1000);
      totalDistance += dist;
      totalDurationSec += durSec;
      const firstLeg = route.legs?.[0];
      legs.push({
        fromName: stops[i].name,
        toName: stops[i + 1].name,
        distanceMeters: dist,
        durationSeconds: durSec,
        transitSteps: extractTransitSteps(firstLeg),
      });
    }

    return {
      engine: 'google',
      travelMode: modeMeta.id,
      distanceMeters: totalDistance,
      durationSeconds: totalDurationSec,
      path: allPath,
      legs,
      isEstimatedMode: false,
      note: '',
    };
  }

  const request = {
    origin: latLngLiteral(stops[0]),
    destination: latLngLiteral(stops[stops.length - 1]),
    travelMode: modeMeta.googleMode,
    language: 'zh-TW',
    units: 'METRIC',
    fields,
  };

  if (stops.length > 2) {
    request.intermediates = stops.slice(1, -1).map((s) => latLngLiteral(s));
  }
  if (modeMeta.googleMode === 'DRIVE' || modeMeta.googleMode === 'TWO_WHEELER') {
    request.routingPreference = 'TRAFFIC_AWARE';
  }

  const res = await Route.computeRoutes(request);
  const route = res?.routes?.[0];
  if (!route) throw new Error('Google Routes 未回傳路線');

  const path = extractPathCoords(route.path);
  const totalDistance = Number(route.distanceMeters) || 0;
  const totalDurationSec = Math.round((Number(route.durationMillis) || 0) / 1000);
  const rawLegs = Array.isArray(route.legs) ? route.legs : [];

  const legs = rawLegs.map((leg, i) => ({
    fromName: stops[i]?.name || `第 ${i + 1} 站`,
    toName: stops[i + 1]?.name || `第 ${i + 2} 站`,
    distanceMeters: Number(leg.distanceMeters) || 0,
    durationSeconds: Math.round((Number(leg.durationMillis) || 0) / 1000),
    transitSteps: extractTransitSteps(leg),
  }));

  return {
    engine: 'google',
    travelMode: modeMeta.id,
    distanceMeters: totalDistance,
    durationSeconds: totalDurationSec,
    path,
    legs,
    isEstimatedMode: false,
    note: '',
  };
}

async function computeOsrmRoute(stops, modeMeta) {
  const coordStr = stops.map((s) => `${Number(s.lng)},${Number(s.lat)}`).join(';');
  const endpoints = [
    `https://routing.openstreetmap.de/routed-${modeMeta.osrmProfile}/route/v1/driving/${coordStr}?overview=full&geometries=geojson&steps=false`,
    `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&steps=false`,
  ];

  let lastErr = null;
  for (const url of endpoints) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      const route = data?.routes?.[0];
      if (!route || !Array.isArray(route.geometry?.coordinates)) continue;

      const path = route.geometry.coordinates
        .map(([lng, lat]) => (isValidCoord(lat, lng) ? [lat, lng] : null))
        .filter(Boolean);

      const legs = (Array.isArray(route.legs) ? route.legs : []).map((leg, i) => {
        let durSec = Number(leg.duration) || 0;
        // Adjust duration lightly for two-wheeler or transit estimate when using OSRM car geometry
        if (modeMeta.id === 'two_wheeler') durSec = Math.round(durSec * 0.92);
        return {
          fromName: stops[i]?.name || `第 ${i + 1} 站`,
          toName: stops[i + 1]?.name || `第 ${i + 2} 站`,
          distanceMeters: Number(leg.distance) || 0,
          durationSeconds: durSec,
          transitSteps: [],
        };
      });

      const totalDistance = legs.reduce((acc, l) => acc + l.distanceMeters, 0) || Number(route.distance) || 0;
      const totalDuration = legs.reduce((acc, l) => acc + l.durationSeconds, 0) || Number(route.duration) || 0;

      let note = '';
      let isEstimatedMode = false;
      if (modeMeta.id === 'transit') {
        isEstimatedMode = true;
        note = '免費地圖模式不含即時捷運／公車時刻，目前以道路動線預估。可點下方「在 Google Maps 開啟導航」或於設定填入 Google Maps API Key 啟用真實大眾運輸路線。';
      } else if (modeMeta.id === 'two_wheeler') {
        isEstimatedMode = true;
        note = '免費地圖模式以汽車道路估算機車動線；如需機車專用禁行路段規劃，可填入 Google Maps API Key 或直接開啟 Google Maps 導航。';
      }

      return {
        engine: 'osrm',
        travelMode: modeMeta.id,
        distanceMeters: totalDistance,
        durationSeconds: totalDuration,
        path,
        legs,
        isEstimatedMode,
        note,
      };
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error('OSRM 路線服務暫時無回應');
}

function computeStraightLineFallback(stops, modeMeta, warningMsg = '') {
  const speedKmhMap = {
    driving: 32,
    two_wheeler: 28,
    transit: 22,
    cycling: 15,
    walking: 4.5,
  };
  const speedKmh = speedKmhMap[modeMeta.id] || 25;
  const path = stops.map((s) => [Number(s.lat), Number(s.lng)]);
  const legs = [];
  let totalDistance = 0;
  let totalDuration = 0;

  for (let i = 0; i < stops.length - 1; i++) {
    const km = haversineKm(stops[i], stops[i + 1]) || 0;
    const distMeters = Math.round(km * 1000 * 1.25); // Urban detour factor
    const durSec = Math.max(60, Math.round((distMeters / 1000 / speedKmh) * 3600));
    totalDistance += distMeters;
    totalDuration += durSec;
    legs.push({
      fromName: stops[i].name,
      toName: stops[i + 1].name,
      distanceMeters: distMeters,
      durationSeconds: durSec,
      transitSteps: [],
    });
  }

  return {
    engine: 'fallback',
    travelMode: modeMeta.id,
    distanceMeters: totalDistance,
    durationSeconds: totalDuration,
    path,
    legs,
    isEstimatedMode: true,
    isStraightLineFallback: true,
    note: warningMsg || '目前離線或路線伺服器暫時無法連線，改以直線距離估算預估路徑。',
  };
}

export async function computeRoute(stops, travelMode = 'driving', { mapController } = {}) {
  const validStops = (Array.isArray(stops) ? stops : []).filter((s) => isValidCoord(s?.lat, s?.lng));
  if (validStops.length < 2) {
    return null;
  }

  const modeMeta = getModeMeta(travelMode);
  const isGoogleActive =
    mapController?.getActiveEngine?.() === 'google' &&
    typeof globalThis.google?.maps?.importLibrary === 'function';

  if (isGoogleActive) {
    try {
      return await computeGoogleRoutesSdk(validStops, modeMeta);
    } catch (err) {
      // Fall back gracefully to OSRM with note
      try {
        const osrmRes = await computeOsrmRoute(validStops, modeMeta);
        return {
          ...osrmRes,
          note: `Google Routes API 暫時無法使用（${err?.message || '請確認已啟用 Routes API'}），已自動切換為免費 OSRM 路線引擎。`,
        };
      } catch {
        return computeStraightLineFallback(validStops, modeMeta);
      }
    }
  }

  try {
    return await computeOsrmRoute(validStops, modeMeta);
  } catch {
    return computeStraightLineFallback(validStops, modeMeta);
  }
}

/**
 * Keep stops[0] fixed as origin and reorder subsequent stops to minimize total Haversine distance
 * using Nearest-Neighbor + 2-opt local improvement.
 */
export function optimizeStopOrder(stops) {
  const list = Array.isArray(stops) ? [...stops] : [];
  if (list.length <= 2) return list;

  const valid = list.filter((s) => isValidCoord(s?.lat, s?.lng));
  const invalid = list.filter((s) => !isValidCoord(s?.lat, s?.lng));
  if (valid.length <= 2) return [...valid, ...invalid];

  // Nearest-neighbor starting from valid[0]
  const ordered = [valid[0]];
  const remaining = valid.slice(1);
  while (remaining.length) {
    const last = ordered[ordered.length - 1];
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineKm(last, remaining[i]) ?? Infinity;
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    ordered.push(remaining.splice(bestIdx, 1)[0]);
  }

  // 2-opt refinement on indices [1 .. n-1] (open path keeping ordered[0] fixed)
  const routeDistance = (arr) => {
    let sum = 0;
    for (let i = 0; i < arr.length - 1; i++) {
      sum += haversineKm(arr[i], arr[i + 1]) ?? 0;
    }
    return sum;
  };

  let improved = true;
  let guard = 0;
  while (improved && guard < 40) {
    improved = false;
    guard++;
    for (let i = 1; i < ordered.length - 1; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        const candidate = [
          ...ordered.slice(0, i),
          ...ordered.slice(i, j + 1).reverse(),
          ...ordered.slice(j + 1),
        ];
        if (routeDistance(candidate) + 1e-6 < routeDistance(ordered)) {
          ordered.splice(0, ordered.length, ...candidate);
          improved = true;
        }
      }
    }
  }

  return [...ordered, ...invalid];
}

function formatStopParam(stop) {
  if (isValidCoord(stop?.lat, stop?.lng)) {
    return `${Number(stop.lat).toFixed(6)},${Number(stop.lng).toFixed(6)}`;
  }
  return [stop?.name, stop?.address].filter(Boolean).join(' ').trim();
}

export function buildGoogleMapsNavUrl(stops, travelMode = 'driving') {
  const list = (Array.isArray(stops) ? stops : []).filter(Boolean);
  if (!list.length) return 'https://www.google.com/maps';

  const modeMeta = getModeMeta(travelMode);
  if (list.length === 1) {
    const s = list[0];
    if (s.mapsUrl && s.mapsUrl.startsWith('https://')) return s.mapsUrl;
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(formatStopParam(s))}`;
  }

  const params = new URLSearchParams({
    api: '1',
    origin: formatStopParam(list[0]),
    destination: formatStopParam(list[list.length - 1]),
    travelmode: modeMeta.gmapsUrlMode,
  });

  if (list.length > 2) {
    params.set('waypoints', list.slice(1, -1).map(formatStopParam).join('|'));
  }

  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export function buildRouteShareText(routeTitle, stops, routeResult, travelMode = 'driving') {
  const modeMeta = getModeMeta(travelMode);
  const title = routeTitle || '問地圖行程路線';
  const lines = [`🗺️ ${title}（${modeMeta.icon} ${modeMeta.label}）`];

  if (routeResult) {
    lines.push(
      `總預估：${formatDistance(routeResult.distanceMeters)}・約 ${formatDuration(routeResult.durationSeconds)}`
    );
  }
  lines.push('');

  (stops || []).forEach((stop, idx) => {
    lines.push(`${idx + 1}. ${stop.name}${stop.address ? `（${stop.address}）` : ''}`);
    const leg = routeResult?.legs?.[idx];
    if (leg) {
      lines.push(`   ↓ ${formatDistance(leg.distanceMeters)}（約 ${formatDuration(leg.durationSeconds)}）`);
    }
  });

  lines.push('');
  lines.push(`📍 Google Maps 導航：${buildGoogleMapsNavUrl(stops, travelMode)}`);
  return lines.join('\n');
}
