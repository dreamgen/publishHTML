/**
 * survey-stats.js — 課前問卷統計頁（survey-stats.html）
 *
 * 唯讀頁面：只訂閱 courses/<CODE>，把「一人一組」的問卷答案彙整成四張圖，
 * 給講師在上課前投影分享。不寫入任何資料，所以不經過 data.js；
 * 也刻意不 import data.js（它會連帶載入記事本與畫面模組），只用 firebase.js 與 util.js。
 *
 * 問卷題目見 surveys/AI的MV生成-課前問卷.json。這裡認的是欄位 key，不是題號：
 * 講師在控制台改了題目文字或順序，只要 key 不變，統計照樣正確。
 */
import { authReady, courseRef, onValue } from './firebase.js';
import { E } from './util.js';

// ──────────────────────────────────────────────────────────────────────────────
// 1. 問卷設定（以欄位 key 對應）
// ──────────────────────────────────────────────────────────────────────────────
export const LEVELS = ['沒聽過', '聽過沒做過', '做過 1 到 2 次', '常做能教別人'];

export const STAGES = [
  { name: '音樂', items: [['lv_audio', '音檔'], ['lv_lyrics', '歌詞'], ['lv_srt', '字幕 SRT']] },
  { name: '畫面', items: [['lv_image', '快速產圖'], ['lv_photo', '照片回憶'], ['lv_anim', '動畫']] },
  { name: '產出', items: [['lv_sync', '音畫同步'], ['lv_ktv', '硬字幕 KTV']] },
];
const LEVEL_KEYS = STAGES.flatMap((s) => s.items.map(([k]) => k));

/** 不算「工具」的選項：沒有用任何工具，或只是做法 */
const NOT_TOOLS = new Set(['沒做過', '都沒用過', '其他', '只用現成的歌曲', '自己寫', '手動對時']);

/** 不同題目會出現同名選項（ChatGPT 寫詞／ChatGPT 產圖），合併到同一張圖時要加上用途 */
const TOOL_LABELS = {
  tool_audio: { 'GarageBand 等編曲 App': 'GarageBand', 'Audacity 等錄音軟體': 'Audacity' },
  tool_lyrics: { ChatGPT: 'ChatGPT 寫詞', Gemini: 'Gemini 寫詞', Claude: 'Claude 寫詞' },
  tool_srt: {
    '剪映／CapCut 自動字幕': '剪映自動字幕',
    'Premiere Pro 或威力導演': 'Premiere／威力導演字幕',
    '請 ChatGPT／Gemini／Claude 產生 SRT': 'AI 產生 SRT',
    'Antigravity／Codex 等寫程式工具': 'Antigravity／Codex',
  },
  tool_image: {
    Gemini: 'Gemini 產圖', ChatGPT: 'ChatGPT 產圖', NotebookLM: 'NotebookLM 產圖',
  },
  tool_photo: {
    '剪映／CapCut': '剪映排片', 威力導演: '威力導演排片', Canva: 'Canva 排片', iMovie: 'iMovie 排片',
  },
  tool_edit: { '請 AI 寫程式自動合成': 'AI 寫程式合成' },
};

export const TOOL_PANELS = [
  { title: 'AI 助理', keys: ['ai_tools'] },
  { title: '音樂工具', keys: ['tool_audio', 'tool_lyrics', 'tool_srt'] },
  { title: '畫面工具', keys: ['tool_image', 'tool_photo', 'tool_anim'] },
  { title: '剪接輸出', keys: ['tool_edit'] },
];

export const TIERS = [
  { name: '入門', note: '平均未滿 1 分', test: (v) => v < 1 },
  { name: '有基礎', note: '1 到 2 分', test: (v) => v >= 1 && v < 2 },
  { name: '小幫手', note: '2 分以上', test: (v) => v >= 2 },
];

// ──────────────────────────────────────────────────────────────────────────────
// 2. 讀資料：找問卷題目、整理每一份答案
// ──────────────────────────────────────────────────────────────────────────────
function parseJson(value, fallback) {
  if (typeof value !== 'string') return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

function hasContent(answer) {
  return Object.values(answer || {}).some((v) => (Array.isArray(v) ? v.length > 0 : String(v ?? '').trim() !== ''));
}

/** 在課程的題目裡找出問卷那一題：第一個含有程度欄位 lv_audio 的開放中題目 */
export function findSurvey(raw) {
  const all = parseJson(raw && raw.exercisesJson, []);
  if (!Array.isArray(all)) return null;
  const i = all.findIndex((ex) => ex && ex.status !== 'archived' && Array.isArray(ex.fields)
    && ex.fields.some((f) => f && f.key === 'lv_audio'));
  if (i < 0) return null;
  // 沒有 qid 的舊格式題目，與 data.js 的 normalizeExercise 一樣補成 L<i>，答案再退回數字 key
  const ex = all[i];
  return typeof ex.qid === 'string' && ex.qid ? ex : { ...ex, qid: 'L' + i, legacyIndex: i };
}

/**
 * 每一份答案＝一個人（一人一組的小組題，或個人題）。把 radio 的文字換成選項序號、checkbox 的序號換成選項文字，統計時就不必再看題目定義。
 * 回傳 [{ name, complete, levels: {key: 0–3}, picks: {key: [選項文字]} }]
 */
export function collectResponses(raw, survey) {
  if (!raw || !survey) return [];
  const fields = {};
  survey.fields.forEach((f) => { fields[f.key] = f; });
  const out = [];
  // 問卷可能是小組題（一人一組），也可能是個人題（answerMode: 'person'，存在 groups/<gid>/people/<pid>）：兩種都收
  const holders = [];
  Object.values(raw.groups || {}).forEach((g) => {
    if (!g) return;
    holders.push(g);
    Object.values(g.people || {}).forEach((p) => { if (p) holders.push({ ...p, name: p.name || g.name }); });
  });
  holders.forEach((g) => {
    const answers = g.answers || {};
    const stored = answers[survey.qid] ?? (survey.legacyIndex != null ? answers[String(survey.legacyIndex)] : undefined);
    const answer = parseJson(stored, {});
    if (!answer || typeof answer !== 'object' || !hasContent(answer)) return;
    const levels = {};
    LEVEL_KEYS.forEach((key) => {
      const f = fields[key];
      if (!f) return;
      const i = (f.options || []).indexOf(answer[key]);
      if (i >= 0) levels[key] = Math.min(i, 3);
    });
    const picks = {};
    survey.fields.forEach((f) => {
      if (f.type === 'checkbox') {
        const idx = Array.isArray(answer[f.key]) ? answer[f.key] : [];
        picks[f.key] = [...new Set(idx)].map((i) => (f.options || [])[i]).filter(Boolean);
      } else if (f.type === 'radio' && answer[f.key]) {
        picks[f.key] = [answer[f.key]];
      }
    });
    const done = g.complete || {};
    const complete = !!(done[survey.qid] ?? (survey.legacyIndex != null ? done[String(survey.legacyIndex)] : false));
    out.push({ name: g.name || '', complete, levels, picks });
  });
  return out;
}

// ──────────────────────────────────────────────────────────────────────────────
// 3. 統計
// ──────────────────────────────────────────────────────────────────────────────
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

export function computeStats(responses) {
  const n = responses.length;
  const items = STAGES.flatMap((stage) => stage.items.map(([key, label]) => {
    const counts = [0, 0, 0, 0];
    responses.forEach((r) => { if (r.levels[key] != null) counts[r.levels[key]] += 1; });
    const answered = counts.reduce((a, b) => a + b, 0);
    return { key, label, stage: stage.name, counts, answered, notDone: counts[0] + counts[1] };
  }));

  const stages = STAGES.map((stage) => {
    const values = [];
    responses.forEach((r) => stage.items.forEach(([key]) => { if (r.levels[key] != null) values.push(r.levels[key]); }));
    return { name: stage.name, avg: avg(values) };
  });

  const tiers = TIERS.map((t) => ({ ...t, count: 0 }));
  responses.forEach((r) => {
    const v = avg(Object.values(r.levels));
    if (v == null) return;
    const tier = tiers.find((t) => t.test(v));
    if (tier) tier.count += 1;
  });

  const panels = TOOL_PANELS.map((panel) => {
    const counts = new Map();
    responses.forEach((r) => panel.keys.forEach((key) => (r.picks[key] || []).forEach((opt) => {
      if (NOT_TOOLS.has(opt)) return;
      const label = (TOOL_LABELS[key] || {})[opt] || opt;
      counts.set(label, (counts.get(label) || 0) + 1);
    })));
    const rows = [...counts.entries()].map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-Hant'));
    return { title: panel.title, rows: rows.slice(0, 4), total: rows.length };
  });

  const wantCounts = new Map();
  responses.forEach((r) => (r.picks.want || []).forEach((opt) => wantCounts.set(opt, (wantCounts.get(opt) || 0) + 1)));
  const want = [...wantCounts.entries()].map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);

  const units = new Set();
  responses.forEach((r) => (r.picks.unit || []).forEach((u) => { if (u !== '其他') units.add(u); }));

  return {
    n, complete: responses.filter((r) => r.complete).length, units: units.size, items, stages, tiers, panels, want,
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// 4. 示意數據（還沒有人填時先看版面）
// ──────────────────────────────────────────────────────────────────────────────
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

export function demoResponses(count = 40) {
  const rnd = seeded(20261219);
  const base = { lv_audio: 1.3, lv_lyrics: 1.5, lv_srt: 0.9, lv_image: 1.8, lv_photo: 1.8, lv_anim: 0.9, lv_sync: 0.8, lv_ktv: 0.6 };
  const units = '瑞周全真 瑞周天惠 先天 瑞周天曉 益新 啟化 天仁 瑞周天達 瑞周天定 瑞周金剛 瑞周精德 瑞周天罡 天嘉 天庭 天任 天新 大光寺'.split(' ');
  const wantOpts = ['音檔', '歌詞', '字幕', '快速產圖', '照片回憶', '動畫', '音畫同步', '硬字幕或 KTV 字幕', '從頭到尾完整做出一支'];
  const wantWeight = [5, 2, 11, 13, 4, 10, 9, 8, 17];
  return Array.from({ length: count }, (_, i) => {
    const skill = rnd() * 1.6 - 0.8;
    const levels = {};
    LEVEL_KEYS.forEach((key) => {
      levels[key] = Math.max(0, Math.min(3, Math.round(base[key] + skill + (rnd() - 0.5) * 1.4)));
    });
    const wants = [];
    while (wants.length < 2) {
      let t = rnd() * wantWeight.reduce((a, b) => a + b, 0);
      const idx = wantWeight.findIndex((w) => { t -= w; return t < 0; });
      if (!wants.includes(wantOpts[idx])) wants.push(wantOpts[idx]);
    }
    return {
      name: `示意 ${i + 1}`,
      complete: true,
      levels,
      picks: {
        unit: [units[Math.floor(rnd() * units.length)]],
        ai_tools: [].concat(
          rnd() < 0.78 ? ['ChatGPT'] : [], rnd() < 0.55 ? ['Gemini'] : [], rnd() < 0.15 ? ['Claude'] : [], rnd() < 0.12 ? ['Copilot'] : [],
        ),
        tool_audio: rnd() < 0.23 ? ['Suno'] : ['沒做過'],
        tool_lyrics: rnd() < 0.35 ? ['ChatGPT'] : ['沒做過'],
        tool_srt: [].concat(rnd() < 0.3 ? ['剪映／CapCut 自動字幕'] : [], rnd() < 0.18 ? ['YouTube 自動字幕'] : []),
        tool_image: [].concat(rnd() < 0.45 ? ['Gemini'] : [], rnd() < 0.4 ? ['ChatGPT'] : []),
        tool_photo: [].concat(rnd() < 0.38 ? ['Google 相簿'] : [], rnd() < 0.35 ? ['剪映／CapCut'] : []),
        tool_anim: rnd() < 0.15 ? ['Google Vids'] : ['沒做過'],
        tool_edit: [].concat(rnd() < 0.48 ? ['剪映／CapCut'] : [], rnd() < 0.18 ? ['威力導演'] : [], rnd() < 0.15 ? ['Canva'] : [], rnd() < 0.1 ? ['Premiere Pro'] : []),
        want: wants,
      },
    };
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// 5. 畫圖（純 HTML／CSS 長條，不用外部圖表函式庫，離線快取也能開）
// ──────────────────────────────────────────────────────────────────────────────
const fmt = (v) => (v == null ? '—' : (Math.round(v * 100) / 100).toString());

function card(id, title, sub, body) {
  return `<section class="ss-card" id="${id}"><h2>${title}</h2>${sub ? `<p class="ss-sub">${sub}</p>` : ''}${body}</section>`;
}

function chartExperience(st) {
  const worst = st.items.reduce((a, b) => (b.notDone > a.notDone ? b : a), st.items[0]);
  const title = st.n
    ? `${E(worst.stage)}的「${E(worst.label)}」最多人還沒做過：${worst.notDone} / ${st.n} 人`
    : '八項做過的程度';
  const legend = `<div class="ss-legend">${LEVELS.map((l, i) => `<span><i class="lv${i}"></i>${i} ${E(l)}</span>`).join('')}</div>`;
  const rows = STAGES.map((stage) => {
    const its = st.items.filter((it) => it.stage === stage.name);
    return `<div class="ss-stage"><div class="ss-stage-name">${E(stage.name)}</div><div>${its.map((it) => {
      const segs = it.counts.map((c, i) => {
        const pct = it.answered ? (c / it.answered) * 100 : 0;
        return pct > 0 ? `<span class="ss-seg lv${i}" style="width:${pct}%" title="${E(LEVELS[i])}：${c} 人">${pct >= 7 ? c : ''}</span>` : '';
      }).join('');
      return `<div class="ss-row"><span class="ss-label">${E(it.label)}</span><span class="ss-stack">${segs || '<span class="ss-seg empty"></span>'}</span><span class="ss-tail">還沒做過 ${it.notDone}</span></div>`;
    }).join('')}</div></div>`;
  }).join('');
  return card('chart-exp', title, '每一列是 100%，數字是人數；「還沒做過」＝ 0 分加 1 分。', legend + rows);
}

function chartStages(st) {
  const valid = st.stages.filter((s) => s.avg != null);
  const low = valid.length ? valid.reduce((a, b) => (b.avg < a.avg ? b : a)) : null;
  const title = low ? `「${E(low.name)}」平均最低：${fmt(low.avg)} 分（滿分 3 分）` : '三個階段的平均程度';
  const bars = st.stages.map((s) => `<div class="ss-row"><span class="ss-label">${E(s.name)}</span><span class="ss-track"><span class="ss-bar ${low && s.name === low.name ? 'accent' : ''}" style="width:${s.avg == null ? 0 : (s.avg / 3) * 100}%"></span></span><span class="ss-tail big">${fmt(s.avg)}</span></div>`).join('');
  const tiers = `<div class="ss-tiers">${st.tiers.map((t) => `<div class="ss-tier"><b>${t.count}</b><span>${E(t.name)}</span><small>${E(t.note)}</small></div>`).join('')}</div>`;
  return card('chart-stage', title, '每人八項程度的平均，分成三群：入門的人多，就先帶基本步驟；小幫手可以協助同桌。', bars + tiers);
}

function chartTools(st) {
  const first = st.panels[0] && st.panels[0].rows[0];
  const title = first ? `最多人用的 AI 助理是 ${E(first.label)}：${first.count} 人` : '各階段最多人用的工具';
  const panels = st.panels.map((p) => {
    const max = Math.max(1, ...p.rows.map((r) => r.count));
    const rows = p.rows.length
      ? p.rows.map((r, i) => `<div class="ss-row"><span class="ss-label">${E(r.label)}</span><span class="ss-track"><span class="ss-bar ${i === 0 ? 'accent' : ''}" style="width:${(r.count / max) * 100}%"></span></span><span class="ss-tail">${r.count}</span></div>`).join('')
      : '<p class="ss-empty">還沒有人用過</p>';
    return `<div class="ss-panel"><h3>${E(p.title)}</h3>${rows}</div>`;
  }).join('');
  return card('chart-tools', title, '各組只列前 4 名，數字是選了這個工具的人數。', `<div class="ss-panels">${panels}</div>`);
}

function chartWant(st) {
  const top = st.want[0];
  const title = top ? `最多人想學「${E(top.label)}」：${top.count} 票` : '最想學的段落';
  const max = Math.max(1, ...st.want.map((w) => w.count));
  const rows = st.want.length
    ? st.want.map((w, i) => `<div class="ss-row want"><span class="ss-label wide">${E(w.label)}</span><span class="ss-track"><span class="ss-bar ${i < 2 ? 'accent' : ''}" style="width:${(w.count / max) * 100}%"></span></span><span class="ss-tail">${w.count}</span></div>`).join('')
    : '<p class="ss-empty">還沒有人投票</p>';
  return card('chart-want', title, '每人最多選 2 項，依票數排序；前兩名會多花時間講。', rows);
}

export function renderCharts(st) {
  return chartExperience(st) + chartStages(st) + chartTools(st) + chartWant(st);
}

// ──────────────────────────────────────────────────────────────────────────────
// 6. 頁面
// ──────────────────────────────────────────────────────────────────────────────
const view = { code: '', demo: false, raw: null, slide: 0, proj: false, updatedAt: 0, unwatch: null };
const CODE_RE = /^[A-Z0-9]{6}$/;

function app() { return document.querySelector('#ss-app'); }

function renderEntry(message = '') {
  app().innerHTML = `<div class="card login"><div class="eyebrow">課前問卷統計</div>
    <h1>輸入課程的加入代碼</h1>
    <p class="muted">這一頁只讀取答案、不會改動任何資料。學員一交出問卷，圖表就會自動更新。</p>
    <form id="ss-form"><label for="ss-code">六碼加入代碼</label>
    <input id="ss-code" autocomplete="off" autocapitalize="characters" maxlength="6" placeholder="例如 K7M2QP">
    ${message ? `<p class="ss-error" role="alert">${E(message)}</p>` : ''}
    <div class="actions" style="margin-top:18px"><button class="primary" type="submit">看統計</button>
    <button type="button" id="ss-demo">先看示意數據</button></div></form></div>`;
  document.querySelector('#ss-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const code = document.querySelector('#ss-code').value.trim().toUpperCase();
    if (!CODE_RE.test(code)) { renderEntry('代碼是 6 個英文字母或數字，請再確認一次。'); return; }
    go({ code });
  });
  document.querySelector('#ss-demo').addEventListener('click', () => go({ demo: true }));
}

function go({ code = '', demo = false }) {
  const url = new URL(location.href);
  url.searchParams.delete('code'); url.searchParams.delete('demo');
  if (code) url.searchParams.set('code', code);
  if (demo) url.searchParams.set('demo', '1');
  history.replaceState(null, '', url);
  start({ code, demo });
}

function renderPage() {
  const raw = view.raw;
  const survey = view.demo ? null : findSurvey(raw);
  if (!view.demo && !raw) { renderEntry(`找不到加入代碼 ${view.code} 的課程，請確認代碼。`); return; }
  if (!view.demo && !survey) {
    app().innerHTML = `<div class="card login"><h1>${E(raw.name || '這場課程')}還沒有課前問卷</h1>
      <p>請先在講師控制台匯入 <b>surveys/AI的MV生成-課前問卷.json</b>，再回到這一頁。</p>
      <button id="ss-back">換一個代碼</button></div>`;
    document.querySelector('#ss-back').addEventListener('click', () => { stop(); go({}); });
    return;
  }
  const responses = view.demo ? demoResponses() : collectResponses(raw, survey);
  const st = computeStats(responses);
  const time = view.updatedAt ? new Date(view.updatedAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) : '';
  const head = view.demo
    ? '<span class="ss-tag">示意數據</span>這是 40 份假資料，只用來確認版面。'
    : `已收到 <b>${st.n}</b> 份（標記完成 ${st.complete} 份）・來自 ${st.units} 個單位${time ? `・${time} 更新` : ''}`;
  const empty = !view.demo && st.n === 0
    ? '<div class="card ss-wait"><h2>還沒有人交出問卷</h2><p>學員按下「儲存草稿」或「標記完成並儲存」後，這裡會自動出現圖表。</p></div>'
    : '';
  const keepSlide = Math.min(view.slide, 3);
  app().innerHTML = `<div class="ss-top"><div><div class="eyebrow">${E(view.demo ? '版面預覽' : (raw.name || ''))}</div>
      <h1>AI 的 MV 生成｜課前小調查結果</h1><p class="ss-meta">${head}</p></div>
      <div class="actions"><button id="ss-proj" class="primary">投影（逐張）</button><button id="ss-back">換代碼</button></div></div>
    ${empty || `<div class="ss-grid">${renderCharts(st)}</div>`}
    <div class="ss-projbar"><button id="ss-prev" aria-label="上一張">←</button><span id="ss-count"></span>
    <button id="ss-next" aria-label="下一張">→</button><button id="ss-exit">結束投影</button></div>`;
  view.slide = keepSlide;
  document.querySelector('#ss-back').addEventListener('click', () => { stop(); go({}); });
  document.querySelector('#ss-proj').addEventListener('click', () => setProj(true));
  document.querySelector('#ss-exit').addEventListener('click', () => setProj(false));
  document.querySelector('#ss-prev').addEventListener('click', () => moveSlide(-1));
  document.querySelector('#ss-next').addEventListener('click', () => moveSlide(1));
  showSlide();
}

function showSlide() {
  const cards = [...document.querySelectorAll('.ss-card')];
  cards.forEach((c, i) => c.classList.toggle('current', i === view.slide));
  const count = document.querySelector('#ss-count');
  if (count) count.textContent = cards.length ? `${view.slide + 1} / ${cards.length}` : '';
}

function moveSlide(step) {
  const total = document.querySelectorAll('.ss-card').length;
  if (!total) return;
  view.slide = Math.max(0, Math.min(total - 1, view.slide + step));
  showSlide();
}

function setProj(on) {
  view.proj = on;
  document.body.classList.toggle('ss-proj', on);
  if (on && document.documentElement.requestFullscreen && !document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
  }
  if (!on && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  showSlide();
}

function stop() {
  if (view.unwatch) { view.unwatch(); view.unwatch = null; }
  view.raw = null;
}

async function start({ code = '', demo = false }) {
  stop();
  view.code = code; view.demo = demo; view.slide = 0;
  if (demo) { renderPage(); return; }
  if (!code) { renderEntry(); return; }
  app().innerHTML = '<div class="card login"><p>讀取中…</p></div>';
  try {
    await authReady;
  } catch (e) {
    renderEntry(e.message || '無法連上資料庫。');
    return;
  }
  view.unwatch = onValue(courseRef(code), (snap) => {
    view.raw = snap.val();
    view.updatedAt = Date.now();
    renderPage();
  }, (err) => renderEntry('讀取失敗：' + (err && err.message ? err.message : err)));
}

export function boot() {
  document.addEventListener('keydown', (ev) => {
    if (!view.proj) return;
    if (['ArrowRight', 'PageDown', ' '].includes(ev.key)) { ev.preventDefault(); moveSlide(1); }
    if (['ArrowLeft', 'PageUp'].includes(ev.key)) { ev.preventDefault(); moveSlide(-1); }
    if (ev.key === 'Escape') setProj(false);
  });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && view.proj) setProj(false); });
  const params = new URLSearchParams(location.search);
  const code = (params.get('code') || '').trim().toUpperCase();
  start({ code: CODE_RE.test(code) ? code : '', demo: params.get('demo') === '1' });
}
