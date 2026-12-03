import { FALLBACK_MODEL_ORDER } from './config.js';

const INTERACTIONS_ENDPOINTS = [
  'https://generativelanguage.googleapis.com/v1/interactions',
  'https://generativelanguage.googleapis.com/v1beta/interactions',
];

const INTERACTION_TTL_MS = 23 * 60 * 60 * 1000;

// Session cache of API key fingerprints whose project is on Gemini Free Tier
// (where built-in google_maps / google_search grounding has 0 quota and returns 429).
const freeTierGroundingBlockedKeys = new Set();

function getKeyFingerprint(apiKey) {
  const s = String(apiKey || '').trim();
  return s ? `${s.length}:${s.slice(-6)}` : '';
}

export function clearFreeTierGroundingCache() {
  freeTierGroundingBlockedKeys.clear();
}

export const SEARCH_GOOGLE_PLACES_TOOL = {
  type: 'function',
  name: 'search_google_places',
  description:
    '搜尋台灣真實 Google Maps 商家與地點（回傳即時評分、評論數、營業時間、座標、網友評論內容與 Google Maps 連結）。查詢餐廳、咖啡廳、景點或任何地點時務必先呼叫此工具。',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '繁體中文搜尋關鍵字，請帶入地區名稱，例如「台北市南港區 素食 餐廳 久坐」',
      },
      radius_meters: {
        type: 'integer',
        description: '搜尋半徑（公尺），預設 3000，最大 20000',
      },
    },
    required: ['query'],
  },
};

export function isQuotaOrRateLimitError(err) {
  if (!err) return false;
  if (Number(err.status) === 429) return true;
  const msg = String(err.message || err || '');
  return /quota|rate.?limit|resource.?exhausted|exceeded your current quota/i.test(msg);
}

export function isTransientOverloadError(err) {
  if (!err) return false;
  const status = Number(err.status);
  if (status === 401 || status === 403) return false;
  if ([500, 502, 503, 504].includes(status)) return true;
  const msg = String(err.message || err || '');
  return /high demand|overloaded|temporarily unavailable|unavailable|try again later|capacity/i.test(msg);
}

export function buildModelFallbackChain(primaryModel, autoFallback = true) {
  const primary = String(primaryModel || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen';
  if (!autoFallback) return [primary];
  return [primary, ...FALLBACK_MODEL_ORDER.filter((m) => m !== primary)];
}

export function sleepAbortable(ms, signal) {
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

export function buildSystemInstruction() {
  return [
    '你是「問地圖 (Ask Maps Taiwan)」，一位熟悉台灣各地生活圈、美食、咖啡廳、景點、交通與停車資訊的專業在地地圖嚮導。',
    '請務必使用繁體中文（台灣用語，例如：捷運、公車、機車、高鐵、素食、好停車、有插座、不限時）回答。',
    '',
    '【核心原則】',
    '1. 支援連續對話：記住使用者在前面輪次選定的店家、偏好條件、預算、交通方式與行程起迄點，針對追問精準篩選、比較或串接路線。',
    '2. 事實查證：只要查詢真實地點、營業時間、評分、評論重點或路線，請優先使用環境提供的地圖／搜尋工具（`google_maps`、`google_search` 或 `search_google_places`，查詢詞請帶入明確台灣縣市區域名稱以確保精準）。若使用 `search_google_places`，請嚴格依據工具回傳的真實店家、座標、評分、營業時間與評論內容回答；絕不捏造不存在的店家，若即時座位或公休日不確定請明確提醒使用者出發前再確認。',
    '3. 回覆結構清晰：正文先用親切精簡的條列說明推薦原因、優缺點比較與交通／停車建議；在所有回覆的最後，務必附加單一個 ```askmaps-data``` JSON 區塊（不要加其他解釋文字在區塊後），讓地圖與比較面板能精準同步。',
    '',
    '【```askmaps-data``` JSON 格式規範】',
    '```askmaps-data',
    '{',
    '  "places": [',
    '    {',
    '      "name": "店家完整名稱",',
    '      "category": "咖啡廳 / 餐廳 / 景點 / 書店 / 停車場 等",',
    '      "address": "完整台灣地址",',
    '      "lat": 25.0330,',
    '      "lng": 121.5435,',
    '      "rating": 4.5,',
    '      "reviewCount": 320,',
    '      "priceLevel": "$ / $$ / $$$",',
    '      "openStatus": "open | closed | unknown",',
    '      "hoursSummary": "10:00 - 21:00（週二公休）",',
    '      "tags": ["有插座", "安靜", "好停車", "素食友善"],',
    '      "highlights": "一句話精準特色亮點",',
    '      "reviewPros": ["評論常稱讚的優點1", "優點2"],',
    '      "reviewCons": ["評論提醒的注意事項1"],',
    '      "parkingTip": "附近停車或捷運出口步行建議",',
    '      "recommendedDurationMin": 60,',
    '      "mapsUrl": ""',
    '    }',
    '  ],',
    '  "route": {',
    '    "title": "路線名稱（僅在規劃路線或順路行程時填寫，否則為 null）",',
    '    "travelMode": "driving | two_wheeler | transit | walking | cycling",',
    '    "stopNames": ["第1站名稱", "第2站名稱"]',
    '  },',
    '  "followUps": ["自然的下一輪追問建議1", "追問建議2", "追問建議3"],',
    '  "voiceSummary": "適合語音朗讀的 1 到 3 句口語重點總結（不含網址與符號）"',
    '}',
    '```',
  ].join('\n');
}

export function buildContextualInput(userText, context = {}, historyDigest = '') {
  const nowStr = new Date().toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

  const lines = [`[目前空間與對話脈絡]`];
  lines.push(`- 台灣時間：${nowStr}`);

  if (context?.center && Number.isFinite(Number(context.center.lat)) && Number.isFinite(Number(context.center.lng))) {
    const label = context.center.label ? `（${context.center.label}）` : '';
    lines.push(
      `- 參考位置：${Number(context.center.lat).toFixed(5)}, ${Number(context.center.lng).toFixed(5)} ${label}`.trim()
    );
  }

  if (context?.bounds) {
    const b = context.bounds;
    lines.push(
      `- 目前地圖可視範圍：北 ${b.north.toFixed(4)}、南 ${b.south.toFixed(4)}、東 ${b.east.toFixed(4)}、西 ${b.west.toFixed(4)}`
    );
  }

  if (Array.isArray(context?.places) && context.places.length) {
    const summary = context.places
      .slice(0, 12)
      .map((p, idx) => `${idx + 1}. ${p.name}${p.address ? `（${p.address}）` : ''}`)
      .join('；');
    lines.push(`- 目前地圖上的地點清單：${summary}`);
  }

  if (Array.isArray(context?.routeStops) && context.routeStops.length) {
    const stopsText = context.routeStops.map((s, i) => `${i + 1}. ${s.name}`).join(' → ');
    lines.push(`- 目前路線停靠點（交通方式：${context.travelMode || 'driving'}）：${stopsText}`);
  }

  if (Array.isArray(context?.favorites) && context.favorites.length) {
    const favNames = context.favorites.slice(0, 15).map((f) => f.name).join('、');
    lines.push(`- 使用者收藏地點參考：${favNames}`);
  }

  if (historyDigest) {
    lines.push('');
    lines.push('[先前對話摘要]');
    lines.push(historyDigest);
  }

  lines.push('');
  lines.push('[使用者提問]');
  lines.push(String(userText || '').trim());

  return lines.join('\n');
}

export function buildLocalHistoryDigest(messages = []) {
  const recent = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && !m.isStreaming && !m.isError)
    .slice(-6);
  if (!recent.length) return '';
  return recent
    .map((m) => {
      const role = m.role === 'user' ? '使用者' : '問地圖';
      const content = m.role === 'user' ? m.text : m.markdown || m.voiceSummary || '';
      const compact = String(content || '').replace(/\s+/g, ' ').trim().slice(0, 280);
      const placeNames = Array.isArray(m.places) && m.places.length
        ? ` [推薦地點: ${m.places.map((p) => p.name).join('、')}]`
        : '';
      return `${role}：${compact}${placeNames}`;
    })
    .join('\n');
}

export function createSseParserState() {
  return {
    buffer: '',
    interactionId: null,
    text: '',
    mapsPlaces: [],
    placeCitations: [],
    webCitations: [],
    completedInteraction: null,
    usage: null,
  };
}

function collectAnnotations(annotations, state) {
  if (!Array.isArray(annotations)) return;
  for (const ann of annotations) {
    if (!ann || typeof ann !== 'object') continue;
    if (ann.type === 'place_citation') {
      state.placeCitations.push(ann);
    } else if (ann.type === 'url_citation' || ann.url) {
      state.webCitations.push({
        title: ann.title || ann.domain || ann.url,
        url: ann.url,
      });
    }
  }
}

export function processSseChunk(chunkStr, state, callbacks = {}) {
  state.buffer += String(chunkStr || '');
  const events = [];

  // Process complete lines
  while (true) {
    const newlineIdx = state.buffer.indexOf('\n');
    if (newlineIdx === -1) break;
    const rawLine = state.buffer.slice(0, newlineIdx).replace(/\r$/, '');
    state.buffer = state.buffer.slice(newlineIdx + 1);

    if (!rawLine.startsWith('data:')) continue;
    const payloadStr = rawLine.slice(5).trim();
    if (!payloadStr || payloadStr === '[DONE]') continue;

    let event;
    try {
      event = JSON.parse(payloadStr);
    } catch {
      continue;
    }
    events.push(event);
    handleSseEvent(event, state, callbacks);
  }

  return events;
}

export function flushSseBuffer(state, callbacks = {}) {
  if (!state.buffer.trim()) return [];
  const trailing = state.buffer + '\n';
  state.buffer = '';
  return processSseChunk(trailing, state, callbacks);
}

function handleSseEvent(event, state, callbacks) {
  const type = event?.event_type;
  if (type === 'interaction.created') {
    if (event.interaction?.id) {
      state.interactionId = event.interaction.id;
    }
    return;
  }

  if (type === 'step.start') {
    const stepType = event.step?.type;
    if (stepType === 'google_maps_call') {
      callbacks.onStatus?.('正在查詢 Google Maps 地點與評論…');
    } else if (stepType === 'google_search_call') {
      callbacks.onStatus?.('正在搜尋最新營業與在地資訊…');
    } else if (stepType === 'thought') {
      callbacks.onStatus?.('正在整理條件與動線…');
    } else if (stepType === 'model_output') {
      callbacks.onStatus?.('正在生成回覆…');
    }
    return;
  }

  if (type === 'step.delta') {
    const delta = event.delta;
    if (!delta) return;

    if (delta.type === 'text' && typeof delta.text === 'string') {
      state.text += delta.text;
      callbacks.onTextDelta?.(delta.text, state.text);
    } else if (delta.type === 'text_annotation_delta') {
      collectAnnotations(delta.annotations, state);
    } else if (delta.type === 'google_maps_result' && Array.isArray(delta.result)) {
      for (const r of delta.result) {
        if (Array.isArray(r?.places)) {
          state.mapsPlaces.push(...r.places);
        }
      }
    } else if (delta.type === 'google_search_result' && Array.isArray(delta.result)) {
      for (const item of delta.result) {
        if (item?.url) {
          state.webCitations.push({ title: item.title || item.url, url: item.url });
        }
      }
    }
    return;
  }

  if (type === 'interaction.completed') {
    state.completedInteraction = event.interaction || null;
    if (event.interaction?.id) state.interactionId = event.interaction.id;
    if (event.interaction?.usage) state.usage = event.interaction.usage;
  }
}

export function extractFromInteractionObject(interaction) {
  const out = {
    interactionId: interaction?.id || null,
    text: '',
    mapsPlaces: [],
    placeCitations: [],
    webCitations: [],
    functionCalls: [],
    usage: interaction?.usage || null,
  };

  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    if (step.type === 'function_call' && step.id && step.name) {
      out.functionCalls.push({
        id: step.id,
        name: step.name,
        arguments: step.arguments || {},
      });
    } else if (step.type === 'google_maps_result' && Array.isArray(step.result)) {
      for (const res of step.result) {
        if (Array.isArray(res?.places)) {
          out.mapsPlaces.push(...res.places);
        }
      }
    } else if (step.type === 'google_search_result' && Array.isArray(step.result)) {
      for (const item of step.result) {
        if (item?.url) {
          out.webCitations.push({ title: item.title || item.url, url: item.url });
        }
      }
    } else if (step.type === 'model_output' && Array.isArray(step.content)) {
      for (const block of step.content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string') {
          out.text += block.text;
          if (Array.isArray(block.annotations)) {
            for (const ann of block.annotations) {
              if (ann?.type === 'place_citation') {
                out.placeCitations.push(ann);
              } else if (ann?.type === 'url_citation' || ann?.url) {
                out.webCitations.push({
                  title: ann.title || ann.domain || ann.url,
                  url: ann.url,
                });
              }
            }
          }
        }
      }
    }
  }

  return out;
}

function buildToolVariants(
  settings,
  center,
  { hasClientPlacesTool = false, skipBuiltInGrounding = false } = {}
) {
  const lat = Number(center?.lat);
  const lng = Number(center?.lng);
  const hasCoord = Number.isFinite(lat) && Number.isFinite(lng);

  const mapsTool = hasCoord
    ? { type: 'google_maps', latitude: lat, longitude: lng }
    : { type: 'google_maps' };
  const searchTool = { type: 'google_search' };

  const variants = [];
  if (!skipBuiltInGrounding) {
    if (settings.useMapsGrounding && settings.useSearchGrounding) {
      variants.push({ mode: 'maps+search', tools: [mapsTool, searchTool], isBuiltInGrounding: true });
    }
    if (settings.useMapsGrounding) {
      variants.push({ mode: 'maps', tools: [mapsTool], isBuiltInGrounding: true });
    }
    if (settings.useSearchGrounding) {
      variants.push({ mode: 'search', tools: [searchTool], isBuiltInGrounding: true });
    }
  }
  if (hasClientPlacesTool) {
    variants.push({
      mode: 'places_sdk',
      tools: [SEARCH_GOOGLE_PLACES_TOOL],
      isClientTool: true,
    });
  }
  variants.push({ mode: 'none', tools: [] });
  return variants;
}

async function postInteraction({ endpoint, apiKey, payload, stream, signal, onStatus, onTextDelta }) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    let errMsg = `HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      errMsg = errJson?.error?.message || errJson?.message || errMsg;
    } catch {
      try {
        errMsg = (await res.text()) || errMsg;
      } catch {
        // ignore
      }
    }
    const err = new Error(errMsg);
    err.status = res.status;
    throw err;
  }

  if (!stream) {
    const data = await res.json();
    const extracted = extractFromInteractionObject(data);
    if (extracted.text) onTextDelta?.(extracted.text, extracted.text);
    return extracted;
  }

  const reader = res.body?.getReader();
  if (!reader) {
    const data = await res.json();
    return extractFromInteractionObject(data);
  }

  const decoder = new TextDecoder('utf-8');
  const state = createSseParserState();

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunkText = decoder.decode(value, { stream: true });
    processSseChunk(chunkText, state, { onStatus, onTextDelta });
  }
  const tail = decoder.decode();
  if (tail) processSseChunk(tail, state, { onStatus, onTextDelta });
  flushSseBuffer(state, { onStatus, onTextDelta });

  if (state.completedInteraction?.steps) {
    const finalExtracted = extractFromInteractionObject(state.completedInteraction);
    return {
      interactionId: finalExtracted.interactionId || state.interactionId,
      text: finalExtracted.text || state.text,
      mapsPlaces: finalExtracted.mapsPlaces.length ? finalExtracted.mapsPlaces : state.mapsPlaces,
      placeCitations: finalExtracted.placeCitations.length
        ? finalExtracted.placeCitations
        : state.placeCitations,
      webCitations: finalExtracted.webCitations.length ? finalExtracted.webCitations : state.webCitations,
      usage: finalExtracted.usage || state.usage,
    };
  }

  return {
    interactionId: state.interactionId,
    text: state.text,
    mapsPlaces: state.mapsPlaces,
    placeCitations: state.placeCitations,
    webCitations: state.webCitations,
    usage: state.usage,
  };
}

async function runClientToolLoop({
  endpoint,
  apiKey,
  targetModel,
  initialPayload,
  systemInstruction,
  variant,
  useStream,
  signal,
  onStatus,
  onTextDelta,
  onClientToolCall,
}) {
  // First hop uses non-streaming so function_call steps are extracted cleanly
  let result = await postInteraction({
    endpoint,
    apiKey,
    payload: { ...initialPayload, stream: false },
    stream: false,
    signal,
    onStatus,
  });

  const collectedPlaces = [];
  let rounds = 0;

  while (Array.isArray(result.functionCalls) && result.functionCalls.length > 0 && rounds < 2) {
    rounds++;
    const fnCalls = result.functionCalls;
    const toolResults = await Promise.all(
      fnCalls.map(async (fc) => {
        const queryLabel = fc.arguments?.query || fc.name;
        onStatus?.(`正在透過 Google Places 搜尋「${queryLabel}」…`);
        try {
          const toolRes = await onClientToolCall(fc);
          if (Array.isArray(toolRes?.places)) {
            collectedPlaces.push(...toolRes.places);
          }
          const summaryPayload = toolRes?.rawSummaryForModel ?? toolRes ?? { places: [] };
          return {
            type: 'function_result',
            call_id: fc.id,
            name: fc.name,
            result: JSON.stringify(summaryPayload),
          };
        } catch (toolErr) {
          return {
            type: 'function_result',
            call_id: fc.id,
            name: fc.name,
            is_error: true,
            result: JSON.stringify({ error: toolErr?.message || '查詢失敗' }),
          };
        }
      })
    );

    const nextPayload = {
      model: targetModel,
      previous_interaction_id: result.interactionId,
      input: toolResults,
      system_instruction: systemInstruction,
      tools: variant.tools,
      stream: useStream,
    };

    onStatus?.(`正在根據即時 Google Places 資料整理推薦與比較…`);
    result = await postInteraction({
      endpoint,
      apiKey,
      payload: nextPayload,
      stream: useStream,
      signal,
      onStatus,
      onTextDelta,
    });
  }

  if (result.text && !useStream) {
    // Non-streamed final hop already fired onTextDelta inside postInteraction
  } else if (result.text && rounds === 0) {
    // Model answered directly without calling a function on the non-streamed hop
    onTextDelta?.(result.text, result.text);
  }

  return {
    ...result,
    mapsPlaces: [...collectedPlaces, ...(result.mapsPlaces || [])],
  };
}

async function executeModelTurn({
  targetModel,
  apiKey,
  userText,
  context,
  priorMessages,
  prevIdToUse,
  systemInstruction,
  toolVariants,
  useStream,
  signal,
  onStatus,
  onTextDelta,
  onClientToolCall,
}) {
  const historyDigest = prevIdToUse ? '' : buildLocalHistoryDigest(priorMessages);
  const fullInput = buildContextualInput(userText, context, historyDigest);
  const keyFp = getKeyFingerprint(apiKey);
  let activePrevId = prevIdToUse;
  let lastError = null;
  let builtInHitQuota = false;

  for (const endpoint of INTERACTIONS_ENDPOINTS) {
    for (const variant of toolVariants) {
      if (variant.isBuiltInGrounding && (builtInHitQuota || freeTierGroundingBlockedKeys.has(keyFp))) {
        continue;
      }

      const payload = {
        model: targetModel,
        input: fullInput,
        system_instruction: systemInstruction,
        stream: variant.isClientTool ? false : useStream,
      };
      if (variant.tools.length) payload.tools = variant.tools;
      if (activePrevId) payload.previous_interaction_id = activePrevId;

      try {
        onStatus?.(
          variant.mode === 'places_sdk'
            ? `正在連線 ${targetModel} 並啟用 Google Places 即時搜尋…`
            : variant.mode.includes('maps')
            ? `正在連線 ${targetModel} 並啟用 Google Maps 查詢…`
            : `正在連線 ${targetModel}…`
        );

        const result = variant.isClientTool && onClientToolCall
          ? await runClientToolLoop({
              endpoint,
              apiKey,
              targetModel,
              initialPayload: payload,
              systemInstruction,
              variant,
              useStream,
              signal,
              onStatus,
              onTextDelta,
              onClientToolCall,
            })
          : await postInteraction({
              endpoint,
              apiKey,
              payload,
              stream: useStream,
              signal,
              onStatus,
              onTextDelta,
            });

        return {
          ...result,
          groundingMode: variant.mode,
          usedModel: targetModel,
          freeTierFallback: builtInHitQuota && variant.mode !== 'none',
        };
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        lastError = err;

        if (err.status === 401 || err.status === 403) {
          throw err;
        }
        if (isTransientOverloadError(err)) {
          throw err;
        }

        // On 429 from built-in grounding (Free Tier quota = 0), fall back to Google Places SDK / none
        if (isQuotaOrRateLimitError(err)) {
          if (variant.isBuiltInGrounding) {
            builtInHitQuota = true;
            if (keyFp) freeTierGroundingBlockedKeys.add(keyFp);
            onStatus?.('偵測到 Gemini 免費方案配額限制，自動改用備援查詢模式…');
            continue;
          }
          // Model-level RPM/RPD limit hit -> let sendAskMapsTurn rotate to next model
          throw err;
        }

        // If previous_interaction_id expired/invalid, drop it and retry with local history digest
        if (activePrevId && (err.status === 400 || err.status === 404)) {
          activePrevId = undefined;
          const fallbackDigest = buildLocalHistoryDigest(priorMessages);
          const retryInput = buildContextualInput(userText, context, fallbackDigest);
          try {
            const retryPayload = {
              model: targetModel,
              input: retryInput,
              system_instruction: systemInstruction,
              stream: variant.isClientTool ? false : useStream,
            };
            if (variant.tools.length) retryPayload.tools = variant.tools;
            const result = variant.isClientTool && onClientToolCall
              ? await runClientToolLoop({
                  endpoint,
                  apiKey,
                  targetModel,
                  initialPayload: retryPayload,
                  systemInstruction,
                  variant,
                  useStream,
                  signal,
                  onStatus,
                  onTextDelta,
                  onClientToolCall,
                })
              : await postInteraction({
                  endpoint,
                  apiKey,
                  payload: retryPayload,
                  stream: useStream,
                  signal,
                  onStatus,
                  onTextDelta,
                });
            return {
              ...result,
              groundingMode: variant.mode,
              usedModel: targetModel,
              freeTierFallback: builtInHitQuota && variant.mode !== 'none',
            };
          } catch (retryErr) {
            if (retryErr.name === 'AbortError') throw retryErr;
            lastError = retryErr;
            if (isTransientOverloadError(retryErr)) throw retryErr;
            if (isQuotaOrRateLimitError(retryErr)) {
              if (variant.isBuiltInGrounding) {
                builtInHitQuota = true;
                if (keyFp) freeTierGroundingBlockedKeys.add(keyFp);
                continue;
              }
              throw retryErr;
            }
          }
        }

        // If 400 is due to unsupported tool combination, try next variant
        if (err.status === 400) {
          continue;
        }
        // If 404 on endpoint, try next endpoint (v1 -> v1beta)
        if (err.status === 404) {
          break;
        }
        throw err;
      }
    }
  }

  throw lastError || new Error(`${targetModel} 呼叫失敗`);
}

export async function sendAskMapsTurn({
  apiKey,
  model,
  userText,
  context,
  thread,
  settings,
  signal,
  onStatus,
  onTextDelta,
  hasClientPlacesTool = false,
  onClientToolCall = null,
}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new Error('請先在設定中輸入您的 Gemini API Key');
  }

  const canUsePrevId =
    Boolean(thread?.lastInteractionId) &&
    thread?.lastInteractionModel === model &&
    Date.now() - (thread?.updatedAt || 0) < INTERACTION_TTL_MS;

  const priorMessages = Array.isArray(thread?.messages) ? thread.messages : [];
  const systemInstruction = buildSystemInstruction();
  const keyFp = getKeyFingerprint(cleanKey);
  const toolVariants = buildToolVariants(settings, context?.center, {
    hasClientPlacesTool: Boolean(hasClientPlacesTool && onClientToolCall),
    skipBuiltInGrounding: freeTierGroundingBlockedKeys.has(keyFp),
  });
  const useStream = settings?.enableStreaming !== false;
  const modelsToTry = buildModelFallbackChain(model, settings?.autoFallbackModel !== false);

  let lastError = null;

  for (let i = 0; i < modelsToTry.length; i++) {
    const targetModel = modelsToTry[i];
    const prevIdForModel = i === 0 && canUsePrevId ? thread.lastInteractionId : undefined;

    if (i > 0) {
      onStatus?.(`${model} 暫時無法使用，自動切換為 ${targetModel} 繼續查詢…`);
    }

    try {
      const res = await executeModelTurn({
        targetModel,
        apiKey: cleanKey,
        userText,
        context,
        priorMessages,
        prevIdToUse: prevIdForModel,
        systemInstruction,
        toolVariants,
        useStream,
        signal,
        onStatus,
        onTextDelta,
        onClientToolCall,
      });
      return {
        ...res,
        fallbackFrom: i > 0 ? model : null,
      };
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      if (err.status === 401 || err.status === 403) {
        throw err;
      }
      lastError = err;

      if (isQuotaOrRateLimitError(err)) {
        continue;
      }

      if (isTransientOverloadError(err)) {
        // Retry primary model once after brief backoff before falling back
        if (i === 0) {
          onStatus?.(`${targetModel} 目前尖峰負載較高，1 秒後自動重試…`);
          await sleepAbortable(1200, signal);
          try {
            const retryRes = await executeModelTurn({
              targetModel,
              apiKey: cleanKey,
              userText,
              context,
              priorMessages,
              prevIdToUse: prevIdForModel,
              systemInstruction,
              toolVariants,
              useStream,
              signal,
              onStatus,
              onTextDelta,
              onClientToolCall,
            });
            return {
              ...retryRes,
              fallbackFrom: null,
            };
          } catch (retryErr) {
            if (retryErr.name === 'AbortError') throw retryErr;
            lastError = retryErr;
            if (!isTransientOverloadError(retryErr) && !isQuotaOrRateLimitError(retryErr) && retryErr.status !== 404) {
              throw retryErr;
            }
          }
        }
        continue;
      }

      // If a fallback model isn't available on the user's tier (404), keep trying remaining models
      if (i > 0 && err.status === 404) {
        continue;
      }
      throw err;
    }
  }

  if (isQuotaOrRateLimitError(lastError)) {
    const wrapped = new Error(
      `Gemini API 目前配額已達上限（${lastError.message}）。免費版金鑰不支援內建 Google Maps/Search Grounding；若需即時店家查詢請確認 Google Maps API Key 已填入，或至 Google AI Studio 檢查額度。`
    );
    wrapped.isQuotaExceeded = true;
    throw wrapped;
  }

  if (isTransientOverloadError(lastError)) {
    const wrapped = new Error(
      `Google Gemini 伺服器目前尖峰高負載（${lastError.message}）。系統已自動重試並嘗試備援模型仍暫時忙碌，請稍候點擊「重新嘗試」或於設定改選其他模型。`
    );
    wrapped.isTransientOverload = true;
    throw wrapped;
  }

  throw lastError || new Error('Gemini API 呼叫失敗，請稍後再試');
}

async function probeModel(cleanKey, model) {
  const start = Date.now();
  let lastErr = null;
  for (const endpoint of INTERACTIONS_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey,
        },
        body: JSON.stringify({
          model,
          input: '請只回覆「連線正常」四個字。',
          store: false,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        const msg = j?.error?.message || `HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        if (res.status === 404) {
          lastErr = err;
          continue;
        }
        return { ok: false, err, message: msg };
      }
      const data = await res.json();
      const extracted = extractFromInteractionObject(data);
      const latencyMs = Date.now() - start;
      return {
        ok: true,
        latencyMs,
        text: extracted.text ? extracted.text.trim() : '',
      };
    } catch (err) {
      lastErr = err;
    }
  }
  return { ok: false, err: lastErr, message: lastErr?.message || '無法連線至 Gemini API' };
}

export async function testGeminiConnection(apiKey, model = 'gemini-4-hydrogen') {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) return { ok: false, message: '請先填入 Gemini API Key' };

  const primary = await probeModel(cleanKey, model);
  if (primary.ok) {
    return {
      ok: true,
      message: `驗證成功（${model}，延遲 ${primary.latencyMs} ms）${primary.text ? `：${primary.text}` : ''}`,
      latencyMs: primary.latencyMs,
    };
  }

  if (isTransientOverloadError(primary.err)) {
    const backupModel = model === 'gemini-3.5-flash-lite' ? 'gemini-4-argon' : 'gemini-3.5-flash-lite';
    const backup = await probeModel(cleanKey, backupModel);
    if (backup.ok) {
      return {
        ok: true,
        overloadedModel: model,
        fallbackModel: backupModel,
        latencyMs: backup.latencyMs,
        message: `金鑰有效！但 ${model} 目前高負載，實測備援模型 ${backupModel} 連線正常（${backup.latencyMs} ms）。對話時會自動切換備援，或可直接改選 ${backupModel}。`,
      };
    }
    return {
      ok: false,
      message: `金鑰格式已送達但 Google 伺服器目前尖峰高負載（${primary.message}），請稍後再試或改選其他模型。`,
    };
  }

  return { ok: false, message: primary.message };
}
