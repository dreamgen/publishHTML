import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { FALLBACK_MODEL_ORDER, GEMINI_MODELS, createDemoThread } from '../modules/config.js';
import {
  buildContextualInput,
  buildLocalHistoryDigest,
  buildModelFallbackChain,
  clearFreeTierGroundingCache,
  createSseParserState,
  extractFromInteractionObject,
  flushSseBuffer,
  isTransientOverloadError,
  processSseChunk,
  sendAskMapsTurn,
} from '../modules/gemini.js';
import {
  buildMapsAttributionHtml,
  buildVoiceText,
  escapeHtml,
  extractStreamingDisplay,
  parseAskMapsResponse,
  renderSafeMarkdown,
  sanitizeUrl,
} from '../modules/parser.js';
import { geocodeManualLocation, haversineKm } from '../modules/places.js';
import {
  buildGoogleMapsNavUrl,
  buildRouteShareText,
  optimizeStopOrder,
} from '../modules/routing.js';
import { createStore } from '../modules/storage.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..');

test('parser: XSS escaping and URL sanitization', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(sanitizeUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeUrl('data:text/html,<script>1</script>'), '');
  assert.equal(sanitizeUrl('https://maps.google.com/?q=Taipei'), 'https://maps.google.com/?q=Taipei');

  const mdHtml = renderSafeMarkdown('Hello [evil](javascript:alert(1)) & **bold** <img src=x onerror=alert(1)>');
  assert.ok(!mdHtml.includes('javascript:'));
  assert.ok(!mdHtml.includes('<img'));
  assert.ok(mdHtml.includes('<strong>bold</strong>'));
});

test('parser: extractStreamingDisplay hides partial and full askmaps-data blocks', () => {
  const partial1 = extractStreamingDisplay('推薦這兩間店：\n1. 好咖啡\n```askmaps');
  assert.equal(partial1.isStructuringJson, true);
  assert.equal(partial1.displayMarkdown, '推薦這兩間店：\n1. 好咖啡');

  const full = extractStreamingDisplay('推薦這兩間店\n```askmaps-data\n{"places":[]}\n```');
  assert.equal(full.isStructuringJson, true);
  assert.equal(full.displayMarkdown, '推薦這兩間店');

  const normal = extractStreamingDisplay('正常對話內容 **粗體**');
  assert.equal(normal.isStructuringJson, false);
});

test('parser: parseAskMapsResponse merges grounding places, handles trailing commas, and preserves attribution', () => {
  const raw = `推薦 **AGCT apartment** 與 **Congrats Café**：\n\n\`\`\`askmaps-data
{
  "places": [
    {
      "name": "AGCT apartment",
      "address": "台北市大安區溫州街49巷2-2號3樓",
      "lat": 25.0209,
      "lng": 121.5339,
      "rating": 4.5,
      "tags": ["有插座", "安靜"],
    },
  ],
  "followUps": ["找附近書店"],
  "voiceSummary": "推薦 AGCT apartment，安靜又有插座。",
}
\`\`\``;

  const parsed = parseAskMapsResponse(raw, {
    mapsPlaces: [
      {
        name: 'AGCT apartment',
        place_id: 'places/ChIJ123',
        url: 'https://maps.google.com/?cid=999',
        review_snippets: [{ title: '綠意窗景超安靜', url: 'https://maps.google.com/review/1' }],
      },
      {
        name: 'Congrats Café',
        place_id: 'places/ChIJ456',
        url: 'https://maps.google.com/?cid=888',
      },
    ],
  });

  assert.equal(parsed.places.length, 2);
  assert.equal(parsed.places[0].placeId, 'places/ChIJ123');
  assert.equal(parsed.places[0].mapsUrl, 'https://maps.google.com/?cid=999');
  assert.equal(parsed.places[0].reviewSnippets.length, 1);
  assert.equal(parsed.places[1].name, 'Congrats Café');
  assert.equal(parsed.followUps[0], '找附近書店');
  assert.equal(buildVoiceText(parsed), '推薦 AGCT apartment，安靜又有插座。');

  const attrHtml = buildMapsAttributionHtml(parsed.mapsSources);
  assert.ok(attrHtml.includes('translate="no"'));
  assert.ok(attrHtml.includes('>Google Maps<'));
  assert.ok(attrHtml.includes('https://maps.google.com/?cid=999'));
});

test('gemini: SSE chunk parser handles split chunks and final interaction object', () => {
  const state = createSseParserState();
  const eventsSeen = [];
  const c1 = 'data: {"event_type":"interaction.created","interaction":{"id":"int_001"}}\n\ndata: {"event_type":"step.delta","delta":{"type":"text","text":"台北"';
  const c2 = '}}\n\ndata: {"event_type":"step.delta","delta":{"type":"text","text":"咖啡"}}\n\ndata: {"event_type":"step.delta","delta":{"type":"google_maps_result","result":[{"places":[{"name":"Fika","url":"https://maps.google.com/?cid=1"}]}]}}\n\n';

  processSseChunk(c1, state, { onTextDelta: (d) => eventsSeen.push(d) });
  processSseChunk(c2, state, { onTextDelta: (d) => eventsSeen.push(d) });
  flushSseBuffer(state);

  assert.equal(state.interactionId, 'int_001');
  assert.equal(state.text, '台北咖啡');
  assert.deepEqual(eventsSeen, ['台北', '咖啡']);
  assert.equal(state.mapsPlaces.length, 1);

  const extracted = extractFromInteractionObject({
    id: 'int_001',
    steps: [
      {
        type: 'google_maps_result',
        result: [{ places: [{ name: 'Fika', place_id: 'places/abc', url: 'https://maps.google.com/?cid=1' }] }],
      },
      {
        type: 'model_output',
        content: [
          {
            type: 'text',
            text: '推薦 Fika',
            annotations: [{ type: 'place_citation', name: 'Fika', url: 'https://maps.google.com/?cid=1' }],
          },
        ],
      },
    ],
  });

  assert.equal(extracted.text, '推薦 Fika');
  assert.equal(extracted.placeCitations.length, 1);
  assert.equal(extracted.mapsPlaces.length, 1);
});

test('gemini: model list excludes deprecated models and context builder works', () => {
  for (const m of GEMINI_MODELS) {
    assert.ok(!/gemini-(1\.5|2\.0|2\.5)/.test(m.id), `Deprecated model found: ${m.id}`);
  }
  const ctxInput = buildContextualInput('附近素食', {
    center: { lat: 25.033, lng: 121.5435, label: '大安區' },
    places: [{ name: 'A店', address: '忠孝東路' }],
  });
  assert.ok(ctxInput.includes('大安區'));
  assert.ok(ctxInput.includes('附近素食'));
});

test('routing: optimizeStopOrder reduces detour while keeping origin fixed, and nav URL builds cleanly', () => {
  const origin = { id: 'o', name: '台北車站', lat: 25.0478, lng: 121.517 };
  const farEast = { id: 'e', name: '南港展覽館', lat: 25.0553, lng: 121.6175 };
  const midZhongshan = { id: 'm', name: '中山站', lat: 25.0527, lng: 121.5204 };
  const midXinyi = { id: 'x', name: '台北101', lat: 25.0339, lng: 121.5645 };

  const suboptimal = [origin, farEast, midZhongshan, midXinyi];
  const optimized = optimizeStopOrder(suboptimal);

  assert.equal(optimized[0].id, 'o');
  assert.equal(optimized[1].id, 'm');

  const dist = (arr) =>
    arr.slice(0, -1).reduce((sum, cur, i) => sum + (haversineKm(cur, arr[i + 1]) || 0), 0);
  assert.ok(dist(optimized) < dist(suboptimal));

  const navUrl = buildGoogleMapsNavUrl(optimized, 'walking');
  assert.ok(navUrl.startsWith('https://www.google.com/maps/dir/?'));
  assert.ok(navUrl.includes('travelmode=walking'));
  assert.ok(navUrl.includes('waypoints='));

  const shareText = buildRouteShareText(
    '台北一日遊',
    [origin, midZhongshan],
    {
      distanceMeters: 1200,
      durationSeconds: 900,
      legs: [{ distanceMeters: 1200, durationSeconds: 900 }],
    },
    'walking'
  );
  assert.ok(shareText.includes('台北一日遊'));
  assert.ok(shareText.includes('台北車站'));
  assert.ok(shareText.includes('https://www.google.com/maps/dir/'));
});

test('storage: backup export strips API keys and import restores data safely', () => {
  const mem = new Map();
  const backend = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };

  const store = createStore(backend);
  store.saveSettings({
    geminiApiKey: 'SECRET_GEMINI_KEY',
    googleMapsApiKey: 'SECRET_GMAPS_KEY',
    theme: 'dark',
  });
  const demo = createDemoThread();
  store.saveThreads([demo]);
  store.saveFavorites([{ id: 'fav1', name: 'AGCT apartment', savedCategory: '咖啡廳' }]);

  const backupStr = store.exportBackupJson();
  assert.ok(!backupStr.includes('SECRET_GEMINI_KEY'));
  assert.ok(!backupStr.includes('SECRET_GMAPS_KEY'));

  const store2 = createStore(
    (() => {
      const m2 = new Map();
      return {
        getItem: (k) => (m2.has(k) ? m2.get(k) : null),
        setItem: (k, v) => m2.set(k, String(v)),
        removeItem: (k) => m2.delete(k),
      };
    })()
  );

  const imported = store2.importBackupJson(backupStr);
  assert.equal(imported.threadCount, 1);
  assert.equal(imported.favoriteCount, 1);
  assert.equal(store2.getSettings().theme, 'dark');
  assert.equal(store2.getSettings().geminiApiKey, '');
});

test('gemini: isTransientOverloadError, fallback chain, and history digest filtering', () => {
  assert.equal(
    isTransientOverloadError({
      status: 503,
      message: 'gemini-4-hydrogen is currently experiencing high demand, spikes in demand are usually temporary.',
    }),
    true
  );
  assert.equal(isTransientOverloadError({ status: 401, message: 'API key invalid' }), false);
  assert.equal(isTransientOverloadError({ status: 403, message: 'Permission denied' }), false);

  const chainEnabled = buildModelFallbackChain('gemini-4-hydrogen', true);
  assert.equal(chainEnabled[0], 'gemini-4-hydrogen');
  assert.ok(chainEnabled.includes('gemini-3.5-flash-lite'));
  assert.equal(new Set(chainEnabled).size, chainEnabled.length);
  for (const id of FALLBACK_MODEL_ORDER) {
    assert.ok(!/gemini-(1\.5|2\.0|2\.5)/.test(id));
  }

  const chainDisabled = buildModelFallbackChain('gemini-4-hydrogen', false);
  assert.deepEqual(chainDisabled, ['gemini-4-hydrogen']);

  const digest = buildLocalHistoryDigest([
    { role: 'user', text: '找大安區咖啡廳' },
    { role: 'assistant', markdown: '推薦 Fika Fika' },
    { role: 'assistant', markdown: '發生錯誤', isError: true },
    { role: 'assistant', markdown: '生成中', isStreaming: true },
  ]);
  assert.ok(digest.includes('找大安區咖啡廳'));
  assert.ok(digest.includes('推薦 Fika Fika'));
  assert.ok(!digest.includes('發生錯誤'));
  assert.ok(!digest.includes('生成中'));
});

test('gemini: sendAskMapsTurn retries once on 503 overload and falls back to next model preserving history', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, model: body.model, prevId: body.previous_interaction_id, input: body.input });

    if (body.model === 'gemini-4-hydrogen') {
      return new Response(
        JSON.stringify({
          error: {
            message:
              'gemini-4-hydrogen is currently experiencing high demand, spikes in demand are usually temporary. Please try again later.',
          },
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        id: 'int_fallback_1',
        steps: [
          {
            type: 'model_output',
            content: [{ type: 'text', text: '為您推薦台北車站旁咖啡廳！' }],
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    const statuses = [];
    const res = await sendAskMapsTurn({
      apiKey: 'TEST_KEY',
      model: 'gemini-4-hydrogen',
      userText: '再找一間近一點的',
      context: { center: { lat: 25.0478, lng: 121.517, label: '台北車站' } },
      thread: {
        lastInteractionId: 'int_prev_hydrogen',
        lastInteractionModel: 'gemini-4-hydrogen',
        updatedAt: Date.now(),
        messages: [
          { role: 'user', text: '找台北車站咖啡廳' },
          { role: 'assistant', markdown: '推薦京站附近兩間' },
        ],
      },
      settings: {
        useMapsGrounding: true,
        useSearchGrounding: false,
        enableStreaming: false,
        autoFallbackModel: true,
      },
      onStatus: (s) => statuses.push(s),
    });

    // Should have tried primary twice (initial + 1 retry) then succeeded on fallback model
    assert.equal(calls.length, 3);
    assert.equal(calls[0].model, 'gemini-4-hydrogen');
    assert.equal(calls[0].prevId, 'int_prev_hydrogen');
    assert.equal(calls[1].model, 'gemini-4-hydrogen');
    assert.equal(calls[2].model, 'gemini-3.5-flash-lite');
    assert.equal(calls[2].prevId, undefined);
    assert.ok(calls[2].input.includes('找台北車站咖啡廳'));

    assert.equal(res.usedModel, 'gemini-3.5-flash-lite');
    assert.equal(res.fallbackFrom, 'gemini-4-hydrogen');
    assert.equal(res.text, '為您推薦台北車站旁咖啡廳！');
    assert.ok(statuses.some((s) => s.includes('自動重試')));
    assert.ok(statuses.some((s) => s.includes('自動切換為 gemini-3.5-flash-lite')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('places: geocodeManualLocation resolves Taiwan landmark via Nominatim fallback and caches result', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount++;
    return new Response(
      JSON.stringify([{ lat: '25.0935', lon: '121.5262', display_name: '捷運士林站, 台北市' }]),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const mem = new Map();
  const store = createStore({
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  });

  try {
    const first = await geocodeManualLocation('捷運士林站', { store });
    assert.equal(first.lat, 25.0935);
    assert.equal(first.lng, 121.5262);
    assert.equal(first.label, '捷運士林站');
    assert.equal(fetchCount, 1);

    const second = await geocodeManualLocation('捷運士林站', { store });
    assert.equal(second.lat, 25.0935);
    assert.equal(fetchCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('gemini: 429 on built-in grounding falls back to places_sdk client function calling and preserves rich Places fields', async () => {
  clearFreeTierGroundingCache();
  const originalFetch = globalThis.fetch;
  const requests = [];

  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);

    const hasBuiltInGrounding = (body.tools || []).some(
      (t) => t.type === 'google_maps' || t.type === 'google_search'
    );
    if (hasBuiltInGrounding) {
      return new Response(
        JSON.stringify({ error: { message: 'You exceeded your current quota, please check your plan.' } }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Turn 1 of client tool loop -> model requests search_google_places
    if (typeof body.input === 'string') {
      return new Response(
        JSON.stringify({
          id: 'int_tool_call_1',
          steps: [
            {
              type: 'function_call',
              id: 'fc_places_1',
              name: 'search_google_places',
              arguments: { query: '南港區 素食 久坐餐廳', radius_meters: 3000 },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Turn 2 of client tool loop -> final model output after receiving function_result
    return new Response(
      JSON.stringify({
        id: 'int_tool_done_2',
        steps: [
          {
            type: 'model_output',
            content: [
              {
                type: 'text',
                text: '推薦 **蔬漫小姐 Miss Green 南港**！\n\n```askmaps-data\n{"places":[{"name":"蔬漫小姐 Miss Green 南港","category":"蔬食餐廳","highlights":"不限時、空間寬敞"}],"followUps":["看停車資訊"]}\n```',
              },
            ],
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    let toolCalledWith = null;
    const res = await sendAskMapsTurn({
      apiKey: 'FREE_TIER_KEY_A',
      model: 'gemini-3.1-flash-lite',
      userText: '附近素食且可以久坐的餐廳',
      context: { center: { lat: 25.055, lng: 121.607, label: '臺北市南港區' } },
      thread: { messages: [] },
      settings: {
        useMapsGrounding: true,
        useSearchGrounding: true,
        enableStreaming: false,
        autoFallbackModel: true,
      },
      hasClientPlacesTool: true,
      onClientToolCall: async (fc) => {
        toolCalledWith = fc;
        return {
          places: [
            {
              name: '蔬漫小姐 Miss Green 南港',
              placeId: 'places/ChIJ_NANGANG_1',
              place_id: 'places/ChIJ_NANGANG_1',
              address: '台北市南港區忠孝東路七段',
              lat: 25.0531,
              lng: 121.6068,
              rating: 4.6,
              reviewCount: 410,
              openStatus: 'open',
              hoursSummary: '11:30 - 21:00',
              photoUrl: 'https://lh3.googleusercontent.com/sample-photo',
              url: 'https://maps.google.com/?cid=777',
              coordSource: 'google',
              review_snippets: [{ title: '座位寬敞適合久坐聊天', url: 'https://maps.google.com/?cid=777' }],
            },
          ],
          rawSummaryForModel: [{ name: '蔬漫小姐 Miss Green 南港', rating: 4.6 }],
        };
      },
    });

    assert.equal(res.groundingMode, 'places_sdk');
    assert.equal(res.usedModel, 'gemini-3.1-flash-lite');
    assert.equal(res.freeTierFallback, true);
    assert.equal(toolCalledWith.name, 'search_google_places');

    // Verify function_result request payload matches Interactions v1 schema
    const finalReq = requests[requests.length - 1];
    assert.equal(finalReq.previous_interaction_id, 'int_tool_call_1');
    assert.equal(finalReq.input[0].type, 'function_result');
    assert.equal(finalReq.input[0].call_id, 'fc_places_1');

    const parsed = parseAskMapsResponse(res.text, { mapsPlaces: res.mapsPlaces });
    assert.equal(parsed.places.length, 1);
    assert.equal(parsed.places[0].lat, 25.0531);
    assert.equal(parsed.places[0].coordSource, 'google');
    assert.equal(parsed.places[0].photoUrl, 'https://lh3.googleusercontent.com/sample-photo');
    assert.equal(parsed.places[0].openStatus, 'open');
  } finally {
    globalThis.fetch = originalFetch;
    clearFreeTierGroundingCache();
  }
});

test('gemini: 429 on built-in grounding without client Places SDK falls back cleanly to knowledge mode (none)', async () => {
  clearFreeTierGroundingCache();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if ((body.tools || []).length > 0) {
      return new Response(
        JSON.stringify({ error: { message: 'You exceeded your current quota' } }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        id: 'int_none_1',
        steps: [{ type: 'model_output', content: [{ type: 'text', text: '備援模式回覆成功' }] }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    const res = await sendAskMapsTurn({
      apiKey: 'FREE_TIER_KEY_B',
      model: 'gemini-3.1-flash-lite',
      userText: '推薦南港素食',
      context: {},
      thread: { messages: [] },
      settings: { useMapsGrounding: true, useSearchGrounding: true, enableStreaming: false },
      hasClientPlacesTool: false,
    });
    assert.equal(res.groundingMode, 'none');
    assert.equal(res.text, '備援模式回覆成功');
  } finally {
    globalThis.fetch = originalFetch;
    clearFreeTierGroundingCache();
  }
});

test('PWA assets: manifest icons and sw.js APP_SHELL entries exist on disk', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT_DIR, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.id, 'askMaps');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.start_url, './');
  for (const icon of manifest.icons) {
    const rel = icon.src.replace(/^\.\//, '');
    assert.ok(existsSync(join(ROOT_DIR, rel)), `Missing manifest icon: ${rel}`);
  }

  const swSrc = readFileSync(join(ROOT_DIR, 'sw.js'), 'utf8');
  const shellMatch = swSrc.match(/const APP_SHELL = \[([\s\S]*?)\];/);
  assert.ok(shellMatch, 'APP_SHELL array missing in sw.js');
  const entries = [...shellMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const entry of entries) {
    if (entry === './') continue;
    const rel = entry.replace(/^\.\//, '');
    assert.ok(existsSync(join(ROOT_DIR, rel)), `Missing SW APP_SHELL asset: ${rel}`);
  }
});
