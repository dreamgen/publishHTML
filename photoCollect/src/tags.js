// 集合式標籤、一般標籤、平衡規則與急徵
//
// 設定（存在活動 config）：
//   tag_sets:   [{ id, name, values: [{ id, label }], multi, show: 'req'|'opt'|'hide',
//                  balance: { mode, ... }, cross: { with, min } | null,
//                  map: { from: 'segment'|'group'|<前面集合的 id>, pairs: { 來源名稱或值 id: 值 id } } | null }]
//   group_rule: 內建的「小隊」集合（值 = cfg.groups）：{ label, show, balance, cross }
//   auto_rules: 系統自動判斷的維度：{ landscape_min: 橫幅至少 %|null, uploader_max: 單一拍攝者最多 %|null }
//   free_tags:  一般標籤：{ list: [文字], allow_custom }
//   urgent:     主辦者勾選的急徵項目（缺口的 key），不會自動加入或移除
//
// 照片上的標籤：
//   上傳者標的存在 R2 customMetadata：tags = "s1=a.b;s2=c"（集合 id=值 id），ftags = JSON 陣列
//   主辦者批次補標的存在 events/{id}/tags.json，優先於上傳者，不必重寫照片物件
//   都沒有時，依 map 由環節（輪站關卡）、小隊或前面的集合推論
import { HttpError, clip } from './util.js';

const bad = (msg) => new HttpError(400, 'invalid', msg);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const intIn = (v, lo, hi, def) => (isInt(v) && v >= lo && v <= hi ? v : def);
export const cleanLabel = (v, n) => clip(String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029;=|]/g, ' ').replace(/\s+/g, ' ').trim(), n);

export const SHOW = ['req', 'opt', 'hide'];
export const MODES = ['none', 'even', 'ratio', 'min', 'cap'];
const ID_RE = /^[a-z0-9]{1,6}$/;
export const MAX_SETS = 12;
export const MAX_VALUES = 20;
export const MAX_URGENT = 30;

export const defaultGroupRule = () => ({ label: '小隊', show: 'opt', balance: { mode: 'none' }, cross: null });
export const defaultAutoRules = () => ({ landscape_min: null, uploader_max: null });
export const defaultFreeTags = () => ({ list: [], allow_custom: true });

// 舊活動沒有標籤欄位時補上預設值
export function ensureTagFields(cfg) {
  if (!Array.isArray(cfg.tag_sets)) cfg.tag_sets = [];
  const g = defaultGroupRule();
  if (!cfg.group_rule || typeof cfg.group_rule !== 'object') cfg.group_rule = g;
  else for (const k of Object.keys(g)) if (cfg.group_rule[k] === undefined) cfg.group_rule[k] = g[k];
  const a = defaultAutoRules();
  if (!cfg.auto_rules || typeof cfg.auto_rules !== 'object') cfg.auto_rules = a;
  else for (const k of Object.keys(a)) if (cfg.auto_rules[k] === undefined) cfg.auto_rules[k] = a[k];
  const f = defaultFreeTags();
  if (!cfg.free_tags || typeof cfg.free_tags !== 'object') cfg.free_tags = f;
  else for (const k of Object.keys(f)) if (cfg.free_tags[k] === undefined) cfg.free_tags[k] = f[k];
  if (!Array.isArray(cfg.urgent)) cfg.urgent = [];
  return cfg;
}

// ---------- 設定驗證 ----------

// 平衡規則；valueIds：這個維度所有值的 id（小隊為名稱）
export function normBalance(b, valueIds, label, { strict = true } = {}) {
  if (!b || typeof b !== 'object') return { mode: 'none' };
  const mode = MODES.includes(b.mode) ? b.mode : 'none';
  if (mode === 'even') return { mode, tol: intIn(b.tol, 1, 100, 20), min: intIn(b.min, 0, 9999, 0) };
  if (mode === 'min') return { mode, min: intIn(b.min, 1, 9999, 10) };
  if (mode === 'cap') {
    if (!valueIds.length) return { mode: 'none' };
    return { mode, value: valueIds.includes(b.value) ? b.value : valueIds[0], op: b.op === 'max' ? 'max' : 'min', pct: intIn(b.pct, 1, 100, 50) };
  }
  if (mode === 'ratio') {
    const targets = {};
    let sum = 0;
    const src = b.targets && typeof b.targets === 'object' ? b.targets : {};
    for (const id of valueIds) {
      const p = intIn(src[id], 0, 100, 0);
      targets[id] = p;
      sum += p;
    }
    if (sum !== 100) {
      if (strict) throw bad(`「${label}」的指定比例合計需為 100％（目前 ${sum}％）。`);
      return { mode: 'even', tol: 20, min: 0 }; // 選項變動後比例對不上：退回均衡，避免整份設定存不了
    }
    return { mode, tol: intIn(b.tol, 1, 50, 10), targets };
  }
  return { mode: 'none' };
}

function normCross(c, selfId, dimIds) {
  if (!c || typeof c !== 'object' || typeof c.with !== 'string') return null;
  if (c.with === selfId || !dimIds.includes(c.with)) return null;
  return { with: c.with, min: intIn(c.min, 1, 9999, 5) };
}

function nextId(prefix, used) {
  for (let i = 1; ; i++) {
    const id = `${prefix}${i.toString(36)}`;
    if (!used.has(id)) { used.add(id); return id; }
  }
}

// PATCH tag_sets：保留送來的 id（讓照片上的標籤不失效），新項目產生新 id
export function normalizeTagSets(list, cfg) {
  if (!Array.isArray(list) || list.length > MAX_SETS) throw bad(`tag_sets 需為陣列（最多 ${MAX_SETS} 個集合）。`);
  const usedSet = new Set(list.map((s) => s && s.id).filter((x) => typeof x === 'string' && ID_RE.test(x)));
  const seenSet = new Set();
  const names = new Set();
  if (cfg.group_rule && cfg.group_rule.label) names.add(cfg.group_rule.label);
  const out = list.map((s) => {
    if (!s || typeof s !== 'object') throw bad('集合格式錯誤。');
    let id = typeof s.id === 'string' && ID_RE.test(s.id) && !seenSet.has(s.id) ? s.id : null;
    if (!id) id = nextId('s', usedSet);
    seenSet.add(id);
    const name = cleanLabel(s.name, 12);
    if (!name) throw bad('每個集合都需要名稱。');
    if (names.has(name)) throw bad(`集合名稱「${name}」重複了。`);
    names.add(name);
    if (!Array.isArray(s.values) || s.values.length < 1 || s.values.length > MAX_VALUES) throw bad(`「${name}」需要 1–${MAX_VALUES} 個選項。`);
    const usedVal = new Set(s.values.map((v) => v && v.id).filter((x) => typeof x === 'string' && ID_RE.test(x)));
    const seenVal = new Set();
    const labels = new Set();
    const values = s.values.map((v) => {
      const label = cleanLabel(v && typeof v === 'object' ? v.label : v, 12);
      if (!label) throw bad(`「${name}」有空白的選項。`);
      if (labels.has(label)) throw bad(`「${name}」的選項「${label}」重複了。`);
      labels.add(label);
      let vid = v && typeof v === 'object' && typeof v.id === 'string' && ID_RE.test(v.id) && !seenVal.has(v.id) ? v.id : null;
      if (!vid) vid = nextId('v', usedVal);
      seenVal.add(vid);
      return { id: vid, label };
    });
    const ids = values.map((v) => v.id);
    return {
      id, name, values,
      multi: s.multi === true,
      show: SHOW.includes(s.show) ? s.show : 'opt',
      balance: normBalance(s.balance, ids, name),
      cross: s.cross || null, // 等全部集合都確定後再驗證
      map: s.map || null,
    };
  });
  const dimIds = ['grp', ...out.map((s) => s.id)];
  out.forEach((s, i) => {
    s.cross = normCross(s.cross, s.id, dimIds);
    s.map = normMap(s.map, s, out.slice(0, i).map((x) => x.id), cfg);
  });
  return out;
}

// 連動規則：from = 'segment'（環節／輪站關卡名稱）、'group'（小隊名稱）或前面某個集合的 id（值 id）
function normMap(m, set, earlierIds, cfg) {
  if (!m || typeof m !== 'object' || !m.pairs || typeof m.pairs !== 'object') return null;
  const from = m.from === 'segment' || m.from === 'group' || earlierIds.includes(m.from) ? m.from : null;
  if (!from) return null;
  const ok = new Set(set.values.map((v) => v.id));
  const pairs = {};
  let n = 0;
  for (const [k, v] of Object.entries(m.pairs)) {
    const key = from === 'segment' || from === 'group' ? cleanLabel(k, 30) : (ID_RE.test(k) ? k : '');
    if (!key || typeof v !== 'string' || !ok.has(v)) continue;
    pairs[key] = v;
    if (++n >= 80) break;
  }
  void cfg;
  return n ? { from, pairs } : null;
}

export function normalizeGroupRule(r, cfg, { strict = true } = {}) {
  const cur = cfg.group_rule || defaultGroupRule();
  const src = r && typeof r === 'object' ? r : {};
  const label = src.label !== undefined ? cleanLabel(src.label, 12) || '小隊' : cur.label || '小隊';
  const show = SHOW.includes(src.show) ? src.show : (SHOW.includes(cur.show) ? cur.show : 'opt');
  const balance = normBalance(src.balance !== undefined ? src.balance : cur.balance, cfg.groups || [], label, { strict });
  const dimIds = ['grp', ...(cfg.tag_sets || []).map((s) => s.id)];
  const cross = normCross(src.cross !== undefined ? src.cross : cur.cross, 'grp', dimIds);
  return { label, show, balance, cross };
}

export function normalizeAutoRules(a) {
  const src = a && typeof a === 'object' ? a : {};
  const pct = (v) => (v === null || v === undefined ? null : intIn(v, 1, 100, null));
  return { landscape_min: pct(src.landscape_min), uploader_max: pct(src.uploader_max) };
}

export function normalizeFreeTags(f) {
  if (!f || typeof f !== 'object') throw bad('free_tags 格式錯誤。');
  const list = [];
  for (const t of Array.isArray(f.list) ? f.list : []) {
    const c = cleanLabel(t, 12).replace(/^#\s*/, '');
    if (c && !list.includes(c)) list.push(c);
    if (list.length >= 30) break;
  }
  return { list, allow_custom: f.allow_custom !== false };
}

export function normalizeUrgent(list) {
  if (!Array.isArray(list) || list.length > MAX_URGENT) throw bad(`urgent 需為陣列（最多 ${MAX_URGENT} 項）。`);
  const out = [];
  for (const k of list) {
    if (typeof k !== 'string' || !k || k.length > 160 || /[\u0000-\u001f]/.test(k)) throw bad('urgent 項目格式錯誤。');
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

// 小隊或集合改了之後，修正失效的規則與照片之外的參照（不丟錯）
export function reconcileTagRules(cfg) {
  ensureTagFields(cfg);
  cfg.group_rule = normalizeGroupRule({}, cfg, { strict: false });
  const dimIds = ['grp', ...cfg.tag_sets.map((s) => s.id)];
  for (const s of cfg.tag_sets) s.cross = normCross(s.cross, s.id, dimIds);
}

// ---------- 照片上的標籤 ----------

export function encodeTags(tags) {
  return Object.entries(tags || {})
    .filter(([s, v]) => ID_RE.test(s) && Array.isArray(v) && v.length)
    .map(([s, v]) => `${s}=${v.filter((x) => ID_RE.test(x)).join('.')}`)
    .join(';');
}

export function decodeTags(str) {
  const out = {};
  for (const part of String(str || '').split(';')) {
    const m = /^([a-z0-9]{1,6})=([a-z0-9.]{1,140})$/.exec(part);
    if (m) {
      const vals = m[2].split('.').filter((x) => ID_RE.test(x));
      if (vals.length) out[m[1]] = vals;
    }
  }
  return out;
}

// 上傳者送來的 { 集合 id: [值 id] | 值 id }：只留設定中存在的；單選集合只留第一個
export function cleanPhotoTags(input, cfg) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const s of cfg.tag_sets || []) {
    let v = input[s.id];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v)) v = [v];
    const ok = new Set(s.values.map((x) => x.id));
    const vals = [...new Set(v.filter((x) => typeof x === 'string' && ok.has(x)))];
    if (vals.length) out[s.id] = s.multi ? vals.slice(0, MAX_VALUES) : [vals[0]];
  }
  return out;
}

export function cleanFreeTags(list, cfg) {
  if (!Array.isArray(list)) return [];
  const ft = (cfg && cfg.free_tags) || defaultFreeTags();
  const allowed = new Set(ft.list || []);
  const out = [];
  for (const t of list) {
    const c = cleanLabel(t, 12).replace(/^#\s*/, '');
    if (!c || (!allowed.has(c) && ft.allow_custom === false)) continue;
    if (!out.includes(c)) out.push(c);
    if (out.length >= 6) break;
  }
  return out;
}

export function parseFreeTags(s) {
  try {
    const a = JSON.parse(s || '[]');
    return Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, 6) : [];
  } catch { return []; }
}

// 主辦者補標（events/{id}/tags.json）
export const overridesKey = (id) => `events/${id}/tags.json`;

// 一張照片實際採用的標籤：主辦者 > 上傳者 > 推論；src 標示來源
export function effectiveOf(p, cfg, ovr, segOf) {
  const o = (ovr && ovr[p.hash]) || null;
  const allGroups = cfg.groups || [];
  const groups = o && Array.isArray(o.g) ? o.g.filter((g) => allGroups.includes(g)) : (p.groups || []);
  const free = o && Array.isArray(o.f) ? o.f : (p.ftags || []);
  const sets = {};
  const src = {};
  let seg;
  for (const s of cfg.tag_sets || []) {
    let vals = o && o.t && Array.isArray(o.t[s.id]) ? o.t[s.id] : null;
    let from = 'admin';
    if (!vals) { vals = p.tags && p.tags[s.id]; from = 'user'; }
    if (!vals || !vals.length) {
      vals = null;
      from = 'auto';
      const m = s.map;
      if (m && m.from === 'segment') {
        if (seg === undefined) seg = segOf ? segOf(p) : null;
        if (seg && m.pairs[seg]) vals = [m.pairs[seg]];
      } else if (m && m.from === 'group') {
        const vs = [...new Set(groups.map((g) => m.pairs[g]).filter(Boolean))];
        if (vs.length && (s.multi || vs.length === 1)) vals = vs;
      } else if (m && m.from && sets[m.from]) {
        const vs = [...new Set(sets[m.from].map((v) => m.pairs[v]).filter(Boolean))];
        if (vs.length && (s.multi || vs.length === 1)) vals = vs;
      }
    }
    if (vals && vals.length) {
      const ok = new Set(s.values.map((v) => v.id));
      let clean = vals.filter((v) => ok.has(v));
      if (!s.multi) clean = clean.slice(0, 1);
      if (clean.length) { sets[s.id] = clean; src[s.id] = from; }
    }
  }
  return { groups, sets, src, free };
}

// 給 MV Studio：{ 集合名稱: [值名稱] }
export function labelTags(cfg, sets) {
  const out = {};
  for (const s of cfg.tag_sets || []) {
    const v = sets[s.id];
    if (!v) continue;
    const m = new Map(s.values.map((x) => [x.id, x.label]));
    out[s.name] = v.map((id) => m.get(id)).filter(Boolean);
  }
  return out;
}

// ---------- 平衡與缺口 ----------

const pctOf = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
const orientationOf = (p) => (p.w && p.h ? (p.w >= p.h ? 'l' : 'p') : null);

// 一個維度：values [{id,label}]、get(eff, p) → 值 id 陣列
function evalDim(dim, rows, keyOf) {
  const counts = new Map(dim.values.map((v) => [v.id, 0]));
  let tagged = 0;
  for (const r of rows) {
    const vs = (dim.get(r.e, r.p) || []).filter((v) => counts.has(v));
    if (vs.length) tagged++;
    for (const v of vs) counts.set(v, counts.get(v) + 1);
  }
  const rule = dim.rule || { mode: 'none' };
  const gaps = [];
  const n = dim.values.length;
  const values = dim.values.map((v) => {
    const c = counts.get(v.id);
    const out = { id: v.id, label: v.label, count: c, pct: pctOf(c, tagged), state: 'ok', target: null };
    // size：缺口大小（0–1，越大越缺），用來排序與提示
    const gap = (size, need, why) => {
      out.state = 'low';
      gaps.push({ key: keyOf(v.id), dim: dim.id, label: `${dim.name}：${v.label}`, why, need, size: Math.max(0, Math.min(1, size)) });
    };
    if (rule.mode === 'even' && n > 1 && tagged) {
      const avg = tagged / n;
      const floor = Math.max(rule.min || 0, Math.ceil(avg * (1 - rule.tol / 100)));
      out.target = floor;
      if (c < floor) gap((floor - c) / floor, `缺 ${floor - c} 張`, `均衡：各${dim.name}差距 ±${rule.tol}％${rule.min ? `，至少 ${rule.min} 張` : ''}`);
    } else if (rule.mode === 'even' && rule.min && c < rule.min) {
      out.target = rule.min;
      gap((rule.min - c) / rule.min, `缺 ${rule.min - c} 張`, `均衡：至少 ${rule.min} 張`);
    } else if (rule.mode === 'min') {
      out.target = rule.min;
      if (c < rule.min) gap((rule.min - c) / rule.min, `缺 ${rule.min - c} 張`, `保底：每個至少 ${rule.min} 張`);
    } else if (rule.mode === 'ratio') {
      const t = rule.targets[v.id] || 0;
      out.target = t;
      const share = pctOf(c, tagged);
      if (t > 0 && share < t - rule.tol) {
        const missing = Math.max(1, Math.ceil(((t / 100) * tagged - c) / (1 - t / 100 || 1)));
        gap((t - share) / t, `約 ${missing} 張`, `指定比例：目標 ${t}％，目前 ${share}％`);
      } else if (share > t + rule.tol) out.state = 'over';
    } else if (rule.mode === 'cap' && rule.value === v.id) {
      out.target = rule.pct;
      const share = pctOf(c, tagged);
      if (rule.op === 'min' && tagged && share < rule.pct) {
        const missing = Math.max(1, Math.ceil(((rule.pct / 100) * tagged - c) / (1 - rule.pct / 100 || 1)));
        gap((rule.pct - share) / rule.pct, `約 ${missing} 張`, `下限：${v.label}至少 ${rule.pct}％，目前 ${share}％`);
      }
      if (rule.op === 'max' && share > rule.pct) {
        out.state = 'over';
        gaps.push({ key: keyOf(v.id), dim: dim.id, label: `${dim.name}：${v.label}`, why: `上限：最多 ${rule.pct}％，目前 ${share}％`, need: '請其他人多拍', size: Math.min(1, (share - rule.pct) / rule.pct) });
      }
    }
    return out;
  });
  const cnts = values.map((v) => v.count);
  const evenness = n > 1 && Math.max(...cnts) > 0 ? Math.round((Math.min(...cnts) / Math.max(...cnts)) * 100) / 100 : null;
  return {
    id: dim.id, name: dim.name, kind: dim.kind, rule, values, tagged, untagged: rows.length - tagged,
    evenness, ok: rule.mode === 'none' ? null : !gaps.length, gaps,
  };
}

// 主辦者批次補標、急徵等功能用到的所有維度
export function dimensionsOf(cfg) {
  const dims = [];
  const gr = cfg.group_rule || defaultGroupRule();
  if ((cfg.groups || []).length) {
    dims.push({ id: 'grp', kind: 'grp', name: gr.label || '小隊', values: cfg.groups.map((g) => ({ id: g, label: g })), rule: gr.balance, cross: gr.cross, get: (e) => e.groups });
  }
  for (const s of cfg.tag_sets || []) {
    dims.push({ id: s.id, kind: 'set', name: s.name, values: s.values, rule: s.balance, cross: s.cross, get: (e) => e.sets[s.id] || [] });
  }
  return dims;
}

export const gapKey = {
  value: (dimId, vid) => (dimId === 'grp' ? `g:${vid}` : `s:${dimId}:${vid}`),
  cross: (a, va, b, vb) => `x:${a}=${va}|${b}=${vb}`,
  land: () => 'land',
  dev: (d) => `dev:${d}`,
};

// 完整報告：各維度比例、交叉矩陣、依缺口大小排序的清單、急徵狀態
export function balanceReport(cfg, counted, ovr, segOf) {
  ensureTagFields(cfg);
  const rows = counted.filter((p) => p.media !== 'video').map((p) => ({ p, e: effectiveOf(p, cfg, ovr, segOf) }));
  const dims = dimensionsOf(cfg);
  const out = [];
  let gaps = [];
  for (const d of dims) {
    const r = evalDim(d, rows, (vid) => gapKey.value(d.id, vid));
    out.push(r);
    gaps = gaps.concat(r.gaps);
  }
  // 自動維度：畫面方向
  const ar = cfg.auto_rules || {};
  if (ar.landscape_min) {
    const d = {
      id: 'land', kind: 'auto', name: '畫面方向', values: [{ id: 'l', label: '橫幅' }, { id: 'p', label: '直幅' }],
      rule: { mode: 'cap', value: 'l', op: 'min', pct: ar.landscape_min }, get: (_, p) => { const o = orientationOf(p); return o ? [o] : []; },
    };
    const r = evalDim(d, rows, () => 'land');
    out.push(r);
    gaps = gaps.concat(r.gaps);
  }
  // 自動維度：拍攝者（上傳裝置）
  if (ar.uploader_max) {
    const byDev = new Map();
    for (const r of rows) {
      const k = r.p.device || '';
      if (!k) continue;
      if (!byDev.has(k)) byDev.set(k, { id: k, label: r.p.uploader || `裝置 ${k.slice(0, 6)}`, count: 0 });
      byDev.get(k).count++;
    }
    const total = [...byDev.values()].reduce((a, v) => a + v.count, 0);
    const values = [...byDev.values()].sort((a, b) => b.count - a.count).map((v) => {
      const pct = pctOf(v.count, total);
      const over = byDev.size > 1 && pct > ar.uploader_max;
      if (over) {
        gaps.push({ key: gapKey.dev(v.id), dim: 'dev', label: `拍攝者：${v.label}`, why: `單一拍攝者最多 ${ar.uploader_max}％，目前 ${pct}％`, need: '請其他人多拍', size: Math.min(1, (pct - ar.uploader_max) / ar.uploader_max) });
      }
      return { id: v.id, label: v.label, count: v.count, pct, state: over ? 'over' : 'ok', target: ar.uploader_max };
    });
    out.push({ id: 'dev', name: '拍攝者', kind: 'auto', rule: { mode: 'cap', op: 'max', pct: ar.uploader_max }, values, tagged: total, untagged: rows.length - total, evenness: null, ok: !values.some((v) => v.state === 'over'), gaps: [] });
  }
  // 交叉保底
  const crosses = [];
  for (const d of dims) {
    if (!d.cross) continue;
    const w = dims.find((x) => x.id === d.cross.with);
    if (!w) continue;
    const counts = d.values.map(() => w.values.map(() => 0));
    const ri = new Map(d.values.map((v, i) => [v.id, i]));
    const ci = new Map(w.values.map((v, i) => [v.id, i]));
    for (const r of rows) {
      const a = (d.get(r.e, r.p) || []).filter((v) => ri.has(v));
      const b = (w.get(r.e, r.p) || []).filter((v) => ci.has(v));
      for (const x of a) for (const y of b) counts[ri.get(x)][ci.get(y)]++;
    }
    const min = d.cross.min;
    d.values.forEach((rv, i) => w.values.forEach((cv, j) => {
      const c = counts[i][j];
      if (c < min) gaps.push({ key: gapKey.cross(d.id, rv.id, w.id, cv.id), dim: `${d.id}x${w.id}`, label: `${rv.label} × ${cv.label}`, why: `交叉保底：${d.name} × ${w.name} 每格至少 ${min} 張`, need: `缺 ${min - c} 張`, size: (min - c) / min });
    }));
    crosses.push({ row: { id: d.id, name: d.name }, col: { id: w.id, name: w.name }, rows: d.values, cols: w.values, counts, min });
  }
  gaps.sort((a, b) => b.size - a.size || a.label.localeCompare(b.label));
  const gapByKey = new Map(gaps.map((g) => [g.key, g]));
  const urgent = (cfg.urgent || []).map((key) => ({ key, label: keyLabel(cfg, key), gap: gapByKey.get(key) || null }));
  for (const g of gaps) g.urgent = (cfg.urgent || []).includes(g.key);
  const ruleCount = out.filter((d) => d.ok !== null).length + crosses.length;
  const okCount = out.filter((d) => d.ok === true).length + crosses.filter((x) => x.counts.every((r) => r.every((c) => c >= x.min))).length;
  for (const d of out) delete d.gaps;
  return { total: rows.length, dims: out, crosses, gaps, urgent, rules: { total: ruleCount, ok: okCount } };
}

// 由 key 還原給人看的名稱（缺口已補齊時，清單裡找不到，也要能顯示）
export function keyLabel(cfg, key) {
  const dimName = (id) => (id === 'grp' ? ((cfg.group_rule && cfg.group_rule.label) || '小隊') : ((cfg.tag_sets || []).find((s) => s.id === id) || {}).name || id);
  const valLabel = (id, v) => {
    if (id === 'grp') return v;
    const s = (cfg.tag_sets || []).find((x) => x.id === id);
    const val = s && s.values.find((x) => x.id === v);
    return val ? val.label : v;
  };
  if (key === 'land') return '畫面方向：橫幅';
  if (key.startsWith('dev:')) return `拍攝者：${key.slice(4, 14)}`;
  if (key.startsWith('g:')) return `${dimName('grp')}：${key.slice(2)}`;
  let m = /^s:([a-z0-9]{1,6}):([a-z0-9]{1,6})$/.exec(key);
  if (m) return `${dimName(m[1])}：${valLabel(m[1], m[2])}`;
  m = /^x:([^=|]+)=([^|]+)\|([^=|]+)=(.+)$/.exec(key);
  if (m) return `${valLabel(m[1], m[2])} × ${valLabel(m[3], m[4])}`;
  return key;
}

// 上傳頁要直接顯示的急徵項目：集合的某個值（或某個小隊）就把那個集合拉出來
export function urgentPublic(cfg, report) {
  return (cfg.urgent || []).map((key) => {
    const g = report ? report.gaps.find((x) => x.key === key) : null;
    const item = { key, label: keyLabel(cfg, key), need: g ? g.need : '', met: report ? !g : false };
    let m = /^s:([a-z0-9]{1,6}):([a-z0-9]{1,6})$/.exec(key);
    if (m) { item.set = m[1]; item.value = m[2]; }
    else if (key.startsWith('g:')) { item.set = 'grp'; item.value = key.slice(2); }
    else if ((m = /^x:([^=|]+)=([^|]+)\|([^=|]+)=(.+)$/.exec(key))) item.cross = [[m[1], m[2]], [m[3], m[4]]];
    return item;
  }).filter((x) => !x.met);
}

// 上傳頁與「我上傳的照片」用的公開設定（show='hide' 的集合也送出：被設為急徵時要能直接顯示）
export function tagsPublic(cfg) {
  ensureTagFields(cfg);
  return {
    tag_sets: cfg.tag_sets.map((s) => ({ id: s.id, name: s.name, values: s.values, multi: s.multi, show: s.show })),
    group_rule: { label: cfg.group_rule.label, show: cfg.group_rule.show },
    free_tags: { list: cfg.free_tags.list, allow_custom: cfg.free_tags.allow_custom !== false },
  };
}
