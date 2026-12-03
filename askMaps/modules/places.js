import { isValidCoord } from './parser.js';

export function haversineKm(a, b) {
  if (!a || !b || !isValidCoord(a.lat, a.lng) || !isValidCoord(b.lat, b.lng)) {
    return null;
  }
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(Number(b.lat) - Number(a.lat));
  const dLng = toRad(Number(b.lng) - Number(a.lng));
  const lat1 = toRad(Number(a.lat));
  const lat2 = toRad(Number(b.lat));
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function formatDistance(meters) {
  const m = Number(meters);
  if (!Number.isFinite(m) || m < 0) return '—';
  if (m < 1000) return `${Math.round(m)} 公尺`;
  return `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} 公里`;
}

export function formatDuration(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '—';
  const totalMin = Math.max(1, Math.round(s / 60));
  if (totalMin < 60) return `${totalMin} 分鐘`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins ? `${hrs} 小時 ${mins} 分` : `${hrs} 小時`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function geocodeQueryNominatim(query, { store, center } = {}) {
  const clean = String(query || '').trim();
  if (!clean) return null;

  const cache = store?.getGeoCache?.() || {};
  const cacheKey = clean.toLowerCase();
  if (cache[cacheKey] && isValidCoord(cache[cacheKey].lat, cache[cacheKey].lng)) {
    return cache[cacheKey];
  }

  const params = new URLSearchParams({
    format: 'json',
    limit: '1',
    countrycodes: 'tw',
    'accept-language': 'zh-TW',
    q: clean,
  });

  if (center && isValidCoord(center.lat, center.lng)) {
    const delta = 0.25;
    params.set(
      'viewbox',
      `${center.lng - delta},${center.lat + delta},${center.lng + delta},${center.lat - delta}`
    );
  }

  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) return null;
    const hit = rows[0];
    const lat = Number(hit.lat);
    const lng = Number(hit.lon);
    if (!isValidCoord(lat, lng)) return null;
    const entry = {
      lat,
      lng,
      displayName: String(hit.display_name || clean),
    };
    store?.setGeoCacheEntry?.(clean, entry);
    return entry;
  } catch {
    return null;
  }
}

export async function reverseGeocodeNominatim(lat, lng) {
  if (!isValidCoord(lat, lng)) return null;
  try {
    const params = new URLSearchParams({
      format: 'json',
      lat: String(lat),
      lon: String(lng),
      zoom: '15',
      'accept-language': 'zh-TW',
    });
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const addr = data?.address || {};
    const city = addr.city || addr.county || addr.state || '';
    const district = addr.suburb || addr.town || addr.district || addr.city_district || '';
    const label = [city, district].filter(Boolean).join('');
    return label || data?.name || null;
  } catch {
    return null;
  }
}

export async function geocodeManualLocation(query, { mapController, store, center } = {}) {
  const clean = String(query || '').trim();
  if (!clean) return null;

  const isGoogleActive =
    mapController?.getActiveEngine?.() === 'google' &&
    typeof globalThis.google?.maps?.importLibrary === 'function';

  if (isGoogleActive) {
    try {
      const { Place } = await globalThis.google.maps.importLibrary('places');
      const req = {
        textQuery: clean,
        fields: ['displayName', 'formattedAddress', 'location'],
        language: 'zh-TW',
        maxResultCount: 1,
      };
      if (center && isValidCoord(center.lat, center.lng)) {
        req.locationBias = {
          center: { lat: Number(center.lat), lng: Number(center.lng) },
          radius: 30000,
        };
      }
      const { places } = await Place.searchByText(req);
      const hit = Array.isArray(places) && places.length ? places[0] : null;
      if (hit?.location) {
        const lat = typeof hit.location.lat === 'function' ? hit.location.lat() : Number(hit.location.lat);
        const lng = typeof hit.location.lng === 'function' ? hit.location.lng() : Number(hit.location.lng);
        if (isValidCoord(lat, lng)) {
          return {
            lat,
            lng,
            label: String(hit.displayName || clean).trim(),
          };
        }
      }
    } catch {
      // Fall back to Nominatim
    }
  }

  const geo = await geocodeQueryNominatim(clean, { store, center });
  if (!geo) return null;
  return {
    lat: geo.lat,
    lng: geo.lng,
    label: clean,
  };
}

function mapGooglePriceLevel(priceLevel) {
  const map = {
    PRICE_LEVEL_FREE: '免費',
    PRICE_LEVEL_INEXPENSIVE: '$',
    PRICE_LEVEL_MODERATE: '$$',
    PRICE_LEVEL_EXPENSIVE: '$$$',
    PRICE_LEVEL_VERY_EXPENSIVE: '$$$$',
  };
  return map[priceLevel] || '';
}

function stripPlacePrefix(placeId) {
  return String(placeId || '').replace(/^places\//, '').trim();
}

async function fetchGooglePlaceDetails(Place, item, center) {
  const fields = [
    'displayName',
    'formattedAddress',
    'location',
    'rating',
    'userRatingCount',
    'regularOpeningHours',
    'priceLevel',
    'photos',
    'reviews',
    'googleMapsURI',
    'nationalPhoneNumber',
    'websiteURI',
    'businessStatus',
  ];

  let gPlace = null;
  const bareId = stripPlacePrefix(item.placeId);

  if (bareId) {
    try {
      const candidate = new Place({ id: bareId, requestedLanguage: 'zh-TW' });
      await candidate.fetchFields({ fields });
      gPlace = candidate;
    } catch {
      gPlace = null;
    }
  }

  if (!gPlace) {
    const query = [item.name, item.address].filter(Boolean).join(' ').trim();
    if (!query) return null;
    const req = {
      textQuery: query,
      fields,
      language: 'zh-TW',
      maxResultCount: 1,
    };
    if (center && isValidCoord(center.lat, center.lng)) {
      req.locationBias = {
        center: { lat: Number(center.lat), lng: Number(center.lng) },
        radius: 20000,
      };
    }
    const { places } = await Place.searchByText(req);
    gPlace = Array.isArray(places) && places.length ? places[0] : null;
  }

  if (!gPlace) return null;

  const loc = gPlace.location;
  const lat = typeof loc?.lat === 'function' ? loc.lat() : Number(loc?.lat);
  const lng = typeof loc?.lng === 'function' ? loc.lng() : Number(loc?.lng);

  let openStatus = item.openStatus || 'unknown';
  try {
    if (typeof gPlace.isOpen === 'function') {
      const isOpenNow = await gPlace.isOpen();
      if (isOpenNow === true) openStatus = 'open';
      else if (isOpenNow === false) openStatus = 'closed';
    }
  } catch {
    // ignore
  }

  const weekdayDesc = gPlace.regularOpeningHours?.weekdayDescriptions;
  const hoursSummary = Array.isArray(weekdayDesc) && weekdayDesc.length
    ? weekdayDesc.slice(0, 2).join('；')
    : item.hoursSummary;

  let photoUrl = item.photoUrl || '';
  try {
    if (Array.isArray(gPlace.photos) && gPlace.photos.length && typeof gPlace.photos[0].getURI === 'function') {
      photoUrl = gPlace.photos[0].getURI({ maxWidth: 480 });
    }
  } catch {
    // ignore
  }

  const reviewSnippets = Array.isArray(item.reviewSnippets) ? [...item.reviewSnippets] : [];
  if (Array.isArray(gPlace.reviews) && gPlace.reviews.length && !reviewSnippets.length) {
    for (const r of gPlace.reviews.slice(0, 2)) {
      const txt = String(r?.text || '').trim();
      if (txt) {
        reviewSnippets.push({
          title: txt.slice(0, 80) + (txt.length > 80 ? '…' : ''),
          url: gPlace.googleMapsURI || item.mapsUrl,
        });
      }
    }
  }

  return {
    ...item,
    placeId: gPlace.id ? `places/${gPlace.id}` : item.placeId,
    name: gPlace.displayName || item.name,
    address: gPlace.formattedAddress || item.address,
    lat: isValidCoord(lat, lng) ? lat : item.lat,
    lng: isValidCoord(lat, lng) ? lng : item.lng,
    coordSource: isValidCoord(lat, lng) ? 'google' : item.coordSource,
    rating: Number.isFinite(Number(gPlace.rating)) ? Number(Number(gPlace.rating).toFixed(1)) : item.rating,
    reviewCount: Number.isFinite(Number(gPlace.userRatingCount)) ? gPlace.userRatingCount : item.reviewCount,
    priceLevel: mapGooglePriceLevel(gPlace.priceLevel) || item.priceLevel,
    openStatus,
    hoursSummary,
    photoUrl,
    phone: gPlace.nationalPhoneNumber || item.phone || '',
    website: gPlace.websiteURI || item.website || '',
    mapsUrl: gPlace.googleMapsURI || item.mapsUrl,
    reviewSnippets,
  };
}

/**
 * Enrich places with exact coordinates, photos, and live status.
 * Uses Google Places JS Library when Google Maps engine is active,
 * and falls back gracefully to Nominatim geocoding for missing coordinates.
 */
export async function enrichPlaces(
  places,
  { mapController, center, store, onPlaceUpdated, onWarning } = {}
) {
  const list = Array.isArray(places) ? places : [];
  if (!list.length) return list;

  const isGoogleActive =
    mapController?.getActiveEngine?.() === 'google' &&
    typeof globalThis.google?.maps?.importLibrary === 'function';

  let googleFailed = false;

  if (isGoogleActive) {
    try {
      const { Place } = await globalThis.google.maps.importLibrary('places');
      const concurrency = 3;
      for (let i = 0; i < list.length; i += concurrency) {
        const batch = list.slice(i, i + concurrency);
        await Promise.all(
          batch.map(async (item, offset) => {
            try {
              const enriched = await fetchGooglePlaceDetails(Place, item, center);
              if (enriched) {
                list[i + offset] = enriched;
                onPlaceUpdated?.(enriched);
              }
            } catch (err) {
              if (!googleFailed) {
                googleFailed = true;
                const msg = String(err?.message || err || '');
                if (/denied|not enabled|api|key/i.test(msg)) {
                  onWarning?.('Google Places API (New) 尚未啟用或受限，已自動改用免費座標補齊。');
                }
              }
            }
          })
        );
      }
    } catch {
      googleFailed = true;
    }
  }

  // Fallback Nominatim geocoding for any place still lacking valid coordinates
  let queriedCount = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (isValidCoord(item.lat, item.lng)) continue;

    if (queriedCount > 0) await sleep(1100);
    const query = [item.address || item.name, '台灣'].filter(Boolean).join(' ');
    let geo = await geocodeQueryNominatim(query, { store, center });
    if (!geo && item.address && item.name) {
      await sleep(1100);
      geo = await geocodeQueryNominatim(`${item.name} ${center?.label || '台灣'}`, { store, center });
    }
    queriedCount++;

    if (geo) {
      const updated = {
        ...item,
        lat: geo.lat,
        lng: geo.lng,
        coordSource: 'osm',
      };
      list[i] = updated;
      onPlaceUpdated?.(updated);
    }
  }

  return list;
}
