export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return '';
  } catch {
    return '';
  }
}

export function isValidCoord(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  return (
    Number.isFinite(la) &&
    Number.isFinite(ln) &&
    Math.abs(la) <= 90 &&
    Math.abs(ln) <= 180 &&
    !(la === 0 && ln === 0)
  );
}

export function normalizePlaceName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[\s\-_·・.,，。()（）「」『』\[\]【】'"’‘!！?？:：/\\]+/g, '');
}

export function buildFallbackMapsUrl(name, address = '', lat = null, lng = null) {
  if (isValidCoord(lat, lng) && !name) {
    return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  }
  const q = [name, address].filter(Boolean).join(' ').trim();
  if (!q) return 'https://www.google.com/maps';
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

/**
 * During SSE streaming, strip out the trailing ```askmaps-data ... JSON block
 * (including partial opening fence) so raw JSON never flickers in chat.
 */
export function extractStreamingDisplay(rawText) {
  const text = String(rawText || '');
  const fullFenceIdx = text.search(/```askmaps-data\b/i);
  if (fullFenceIdx !== -1) {
    return {
      displayMarkdown: text.slice(0, fullFenceIdx).trimEnd(),
      isStructuringJson: true,
    };
  }

  // Handle partial trailing fence such as "\n```askmaps" or "\n```ask"
  const partialMatch = text.match(/\n?```(?:a(?:s(?:k(?:m(?:a(?:p(?:s(?:-d(?:a(?:t(?:a)?)?)?)?)?)?)?)?)?)?)?$/i);
  if (partialMatch && partialMatch.index !== undefined) {
    const suffix = partialMatch[0];
    // Only strip if it looks like the beginning of ```askmaps-data, not a normal ```
    if (suffix.length >= 4 && /```a/i.test(suffix)) {
      return {
        displayMarkdown: text.slice(0, partialMatch.index).trimEnd(),
        isStructuringJson: true,
      };
    }
  }

  return {
    displayMarkdown: text,
    isStructuringJson: false,
  };
}

function tryParseJsonLenient(jsonStr) {
  const cleaned = String(jsonStr || '')
    .trim()
    .replace(/^\uFEFF/, '')
    .replace(/,\s*([}\]])/g, '$1');
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    // Try extracting outermost {...}
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      const sub = cleaned.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
      try {
        return JSON.parse(sub);
      } catch {
        return null;
      }
    }
    return null;
  }
}

function makePlaceId(name, address, idx) {
  const base = normalizePlaceName(name).slice(0, 24) || `place_${idx}`;
  const addrHash = normalizePlaceName(address).slice(0, 8);
  return `p_${base}_${addrHash || idx}`;
}

function toCleanStringArray(val) {
  if (!Array.isArray(val)) return [];
  return val.map((item) => String(item || '').trim()).filter(Boolean);
}

function normalizePlace(raw, idx = 0) {
  const name = String(raw?.name || '').trim() || `地點 ${idx + 1}`;
  const address = String(raw?.address || '').trim();
  const lat = isValidCoord(raw?.lat, raw?.lng) ? Number(raw.lat) : null;
  const lng = isValidCoord(raw?.lat, raw?.lng) ? Number(raw.lng) : null;
  const ratingNum = Number(raw?.rating);
  const reviewCountNum = Number(raw?.reviewCount);
  const durNum = Number(raw?.recommendedDurationMin);
  const openRaw = String(raw?.openStatus || 'unknown').toLowerCase();
  const openStatus = ['open', 'closed', 'unknown'].includes(openRaw) ? openRaw : 'unknown';

  const safeUrl = sanitizeUrl(raw?.mapsUrl || raw?.url) || buildFallbackMapsUrl(name, address, lat, lng);

  return {
    id: String(raw?.id || makePlaceId(name, address, idx)),
    placeId: String(raw?.placeId || raw?.place_id || '').trim(),
    name,
    category: String(raw?.category || '推薦地點').trim(),
    address,
    lat,
    lng,
    rating: Number.isFinite(ratingNum) && ratingNum > 0 && ratingNum <= 5 ? Number(ratingNum.toFixed(1)) : null,
    reviewCount: Number.isFinite(reviewCountNum) && reviewCountNum > 0 ? Math.round(reviewCountNum) : null,
    priceLevel: String(raw?.priceLevel || '').trim(),
    openStatus,
    hoursSummary: String(raw?.hoursSummary || '').trim(),
    tags: toCleanStringArray(raw?.tags),
    highlights: String(raw?.highlights || '').trim(),
    reviewPros: toCleanStringArray(raw?.reviewPros),
    reviewCons: toCleanStringArray(raw?.reviewCons),
    parkingTip: String(raw?.parkingTip || '').trim(),
    recommendedDurationMin: Number.isFinite(durNum) && durNum > 0 ? Math.round(durNum) : null,
    mapsUrl: safeUrl,
    reviewSnippets: Array.isArray(raw?.reviewSnippets) ? raw.reviewSnippets : [],
    coordSource: lat !== null ? String(raw?.coordSource || 'ai') : 'none',
    photoUrl: sanitizeUrl(raw?.photoUrl || ''),
  };
}

function findMatchingPlace(targetList, gPlace) {
  const gPid = String(gPlace?.place_id || gPlace?.placeId || '').trim();
  const gNorm = normalizePlaceName(gPlace?.name);
  if (gPid) {
    const byPid = targetList.find((p) => p.placeId && p.placeId === gPid);
    if (byPid) return byPid;
  }
  if (!gNorm) return null;
  const exact = targetList.find((p) => normalizePlaceName(p.name) === gNorm);
  if (exact) return exact;
  return (
    targetList.find((p) => {
      const pNorm = normalizePlaceName(p.name);
      return pNorm && (pNorm.includes(gNorm) || gNorm.includes(pNorm));
    }) || null
  );
}

/**
 * Parse a completed Gemini Ask Maps response, separating prose markdown,
 * ```askmaps-data``` JSON, and merging Google Maps Grounding sources/citations.
 */
export function parseAskMapsResponse(rawText, groundingInfo = {}) {
  const text = String(rawText || '').trim();
  const fenceRegex = /```askmaps-data\s*([\s\S]*?)```/i;
  const match = text.match(fenceRegex);

  let markdown = text;
  let parsedJson = null;

  if (match) {
    markdown = (text.slice(0, match.index) + text.slice(match.index + match[0].length)).trim();
    parsedJson = tryParseJsonLenient(match[1]);
  } else {
    // Fallback: check if model wrapped JSON in generic ```json fence at the very end
    const genericMatch = text.match(/```json\s*(\{[\s\S]*"places"[\s\S]*\})\s*```\s*$/i);
    if (genericMatch) {
      markdown = text.slice(0, genericMatch.index).trim();
      parsedJson = tryParseJsonLenient(genericMatch[1]);
    }
  }

  const structuredPlaces = Array.isArray(parsedJson?.places)
    ? parsedJson.places.map((p, idx) => normalizePlace(p, idx))
    : [];

  // Merge Google Maps grounding places & place citations
  const rawMapsItems = [
    ...(Array.isArray(groundingInfo?.mapsPlaces) ? groundingInfo.mapsPlaces : []),
    ...(Array.isArray(groundingInfo?.placeCitations) ? groundingInfo.placeCitations : []),
  ];

  const mapsSourceMap = new Map();

  for (const item of rawMapsItems) {
    const name = String(item?.name || '').trim();
    const url = sanitizeUrl(item?.url);
    const placeId = String(item?.place_id || item?.placeId || '').trim();
    const snippets = Array.isArray(item?.review_snippets)
      ? item.review_snippets
          .map((s) => ({
            title: String(s?.title || '').trim(),
            url: sanitizeUrl(s?.url),
          }))
          .filter((s) => s.title || s.url)
      : [];

    if (name || url) {
      const sourceKey = placeId || normalizePlaceName(name) || url;
      const prev = mapsSourceMap.get(sourceKey) || { name, url, placeId };
      mapsSourceMap.set(sourceKey, {
        name: prev.name || name || 'Google Maps 地點',
        url: prev.url || url || buildFallbackMapsUrl(name),
        placeId: prev.placeId || placeId,
      });
    }

    if (!name && !placeId) continue;

    const matched = findMatchingPlace(structuredPlaces, { name, place_id: placeId });
    if (matched) {
      if (placeId && !matched.placeId) matched.placeId = placeId;
      if (url) matched.mapsUrl = url;
      if (isValidCoord(item?.lat, item?.lng)) {
        matched.lat = Number(item.lat);
        matched.lng = Number(item.lng);
        if (item.coordSource) matched.coordSource = String(item.coordSource);
      }
      if (item?.address && !matched.address) matched.address = String(item.address).trim();
      if (Number.isFinite(Number(item?.rating)) && Number(item.rating) > 0) {
        matched.rating = Number(Number(item.rating).toFixed(1));
      }
      if (Number.isFinite(Number(item?.reviewCount)) && Number(item.reviewCount) > 0) {
        matched.reviewCount = Math.round(Number(item.reviewCount));
      }
      if (item?.priceLevel && !matched.priceLevel) matched.priceLevel = String(item.priceLevel).trim();
      if (item?.openStatus && item.openStatus !== 'unknown') matched.openStatus = String(item.openStatus);
      if (item?.hoursSummary && !matched.hoursSummary) matched.hoursSummary = String(item.hoursSummary).trim();
      if (item?.phone && !matched.phone) matched.phone = String(item.phone).trim();
      if (item?.website && !matched.website) matched.website = sanitizeUrl(item.website);
      const safePhoto = sanitizeUrl(item?.photoUrl);
      if (safePhoto && !matched.photoUrl) matched.photoUrl = safePhoto;

      if (snippets.length) {
        const existingUrls = new Set(matched.reviewSnippets.map((s) => s.url || s.title));
        for (const s of snippets) {
          if (!existingUrls.has(s.url || s.title)) {
            matched.reviewSnippets.push(s);
          }
        }
      }
    } else if (name) {
      structuredPlaces.push(
        normalizePlace(
          {
            ...item,
            name,
            placeId,
            mapsUrl: url || buildFallbackMapsUrl(name),
            category: item?.category || 'Maps 參考地點',
            reviewSnippets: snippets,
          },
          structuredPlaces.length
        )
      );
    }
  }

  // Deduplicate web sources
  const webSourceMap = new Map();
  for (const w of Array.isArray(groundingInfo?.webCitations) ? groundingInfo.webCitations : []) {
    const url = sanitizeUrl(w?.url);
    if (!url) continue;
    if (!webSourceMap.has(url)) {
      webSourceMap.set(url, {
        title: String(w?.title || url).trim(),
        url,
      });
    }
  }

  const route =
    parsedJson?.route && typeof parsedJson.route === 'object'
      ? {
          title: String(parsedJson.route.title || '建議路線').trim(),
          travelMode: String(parsedJson.route.travelMode || 'driving').toLowerCase(),
          stopNames: toCleanStringArray(parsedJson.route.stopNames),
        }
      : null;

  const followUps = toCleanStringArray(parsedJson?.followUps).slice(0, 4);
  const voiceSummary = String(parsedJson?.voiceSummary || '').trim();

  return {
    markdown,
    places: structuredPlaces,
    route,
    followUps,
    voiceSummary,
    mapsSources: Array.from(mapsSourceMap.values()),
    webSources: Array.from(webSourceMap.values()),
  };
}

export function buildVoiceText(parsed) {
  if (parsed?.voiceSummary) return parsed.voiceSummary;
  const raw = String(parsed?.markdown || '');
  const stripped = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[#*_`>~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.slice(0, 320);
}

function renderInlineMarkdown(escapedLine) {
  let out = escapedLine;
  // Links [label](url)
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, rawUrl) => {
    const unescapedUrl = rawUrl.replace(/&amp;/g, '&');
    const safe = sanitizeUrl(unescapedUrl);
    if (!safe) return label;
    return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  // Bold **text**
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Inline code `code`
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Italic *text*
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  return out;
}

/**
 * Converts untrusted markdown string into sanitized HTML.
 */
export function renderSafeMarkdown(md) {
  const src = String(md || '').replace(/\r\n/g, '\n').trim();
  if (!src) return '';

  const lines = src.split('\n');
  const html = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      html.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      html.push('</ol>');
      inOl = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      closeLists();
      continue;
    }

    const escaped = escapeHtml(trimmed);

    // Headings
    const hMatch = escaped.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      closeLists();
      const level = hMatch[1].length <= 2 ? 'h3' : 'h4';
      html.push(`<${level}>${renderInlineMarkdown(hMatch[2])}</${level}>`);
      continue;
    }

    // Unordered list
    const ulMatch = escaped.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) {
        html.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        html.push('<ul>');
        inUl = true;
      }
      html.push(`<li>${renderInlineMarkdown(ulMatch[1])}</li>`);
      continue;
    }

    // Ordered list
    const olMatch = escaped.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (inUl) {
        html.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        html.push('<ol>');
        inOl = true;
      }
      html.push(`<li>${renderInlineMarkdown(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    html.push(`<p>${renderInlineMarkdown(escaped)}</p>`);
  }

  closeLists();
  return html.join('\n');
}

/**
 * Mandatory Google Maps Grounding source attribution block.
 * Keeps exact "Google Maps" capitalization, single-line, translate="no".
 */
export function buildMapsAttributionHtml(mapsSources = [], webSources = []) {
  const safeMaps = (Array.isArray(mapsSources) ? mapsSources : [])
    .map((s) => ({
      name: String(s?.name || '').trim(),
      url: sanitizeUrl(s?.url),
    }))
    .filter((s) => s.name && s.url);

  const safeWeb = (Array.isArray(webSources) ? webSources : [])
    .map((w) => ({
      title: String(w?.title || '').trim(),
      url: sanitizeUrl(w?.url),
    }))
    .filter((w) => w.url);

  if (!safeMaps.length && !safeWeb.length) return '';

  const parts = [];
  if (safeMaps.length) {
    const chips = safeMaps
      .map(
        (s) =>
          `<a class="source-chip" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.name)} ↗</a>`
      )
      .join('');
    parts.push(
      `<div class="maps-attribution">` +
        `<span class="attribution-label">資料來源：<span translate="no" class="gm-brand">Google Maps</span></span>` +
        `<div class="source-chips">${chips}</div>` +
      `</div>`
    );
  }

  if (safeWeb.length) {
    const webChips = safeWeb
      .slice(0, 4)
      .map(
        (w) =>
          `<a class="source-chip is-web" href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(w.title || '網頁來源')} ↗</a>`
      )
      .join('');
    parts.push(
      `<div class="web-attribution">` +
        `<span class="attribution-label">網頁參考：</span>` +
        `<div class="source-chips">${webChips}</div>` +
      `</div>`
    );
  }

  return `<div class="grounding-sources">${parts.join('')}</div>`;
}
