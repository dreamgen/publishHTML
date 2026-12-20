// 「標籤設定」分頁：小隊（內建集合）、集合式標籤、一般標籤、自動判斷的平衡規則
// 編輯在本機草稿，按「儲存」一次 PATCH；id 在前端先編好，讓交叉保底、連動規則能參照新集合
import { h, mount, toast } from './admin-common.js';

const MODES = [['none', '不計比例'], ['even', '均衡'], ['ratio', '指定比例'], ['min', '保底'], ['cap', '上下限']];
const SHOW = [['req', '必填'], ['opt', '選填'], ['hide', '不顯示']];
const SHOW_HINT = {
  req: '必填：直接顯示在上傳頁。建議整個活動只設 1 個必填，畫面才簡單。',
  opt: '選填：收在上傳頁的「更多標籤」裡，點開才看到。',
  hide: '不顯示：上傳者看不到，由連動規則推論或主辦者補標。設為急徵時仍會暫時顯示。',
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const nextId = (prefix, used) => { for (let i = 1; ; i++) { const id = prefix + i.toString(36); if (!used.has(id)) return id; } };

/** 解析以逗號（, 或 ，）分隔的批次標籤輸入，清理字元、去重並依上限截斷 */
export function parseBatchLabels(raw, { existing = [], maxCount = 20, maxLen = 12, stripHash = false } = {}) {
  const seen = new Set(existing);
  const added = [];
  const duplicates = [];
  const overflow = [];
  let truncated = 0;

  for (const part of String(raw ?? '').split(/[,，]/)) {
    let s = part.replace(/[\u0000-\u001f\u007f\u2028\u2029;=|]/g, ' ').replace(/\s+/g, ' ').trim();
    if (stripHash) s = s.replace(/^#\s*/, '').trim();
    if (!s) continue;

    const chars = Array.from(s);
    if (chars.length > maxLen) {
      s = chars.slice(0, maxLen).join('').trim();
      truncated++;
    }
    if (!s) continue;

    if (seen.has(s)) { duplicates.push(s); continue; }
    if (existing.length + added.length >= maxCount) { overflow.push(s); continue; }
    seen.add(s);
    added.push(s);
  }
  return { added, duplicates, overflow, truncated };
}

function notifyBatchResult(res, unit, maxCount) {
  if (!res.added.length) {
    if (res.overflow.length && !res.duplicates.length) toast(`最多 ${maxCount} 個${unit}`, 'err');
    else if (res.duplicates.length && !res.overflow.length) toast(res.duplicates.length === 1 ? `這個${unit}已經有了` : `輸入的${unit}都已經有了`, 'err');
    else if (res.duplicates.length && res.overflow.length) toast(`已達上限 ${maxCount} 個${unit}（另有 ${res.duplicates.length} 個重複）`, 'err');
    return;
  }
  const notes = [];
  if (res.duplicates.length) notes.push(`略過 ${res.duplicates.length} 個重複`);
  if (res.overflow.length) notes.push(`達上限 ${maxCount} 個，未加入 ${res.overflow.length} 個`);
  if (res.truncated) notes.push(`${res.truncated} 個超過 12 字已截斷`);
  if (notes.length) toast(`已新增 ${res.added.length} 個${unit}（${notes.join('、')}）`, res.overflow.length ? 'err' : '');
  else if (res.added.length > 1) toast(`已新增 ${res.added.length} 個${unit}`);
}

// 範本：只加上還沒有的集合名稱
export function templates(cfg) {
  const stations = [];
  for (const r of cfg.rotations || []) for (const s of r.stations || []) if (!stations.includes(s.name)) stations.push(s.name);
  return [
    { key: 'class', label: '班級課程', sets: [
      { name: '角色', multi: true, values: ['學員', '講師', '工作人員', '家長'], balance: { mode: 'ratio', targets: [60, 15, 15, 10], tol: 10 } },
      { name: '景別', values: ['全景', '中景', '特寫'], balance: { mode: 'ratio', targets: [30, 40, 30], tol: 10 } },
      { name: '人數', values: ['個人', '小組', '全體合照'], balance: { mode: 'min', min: 3 } },
    ] },
    { key: 'camp', label: '輪站營隊', sets: [
      { name: '關卡', values: stations.length ? stations.slice(0, 20) : ['第一關', '第二關', '第三關'], balance: { mode: 'even', tol: 20, min: 0 }, crossGroups: 5, mapSegment: stations.length > 0 },
      { name: '景別', values: ['全景', '中景', '特寫'], balance: { mode: 'ratio', targets: [30, 40, 30], tol: 10 } },
    ] },
    { key: 'ceremony', label: '大型活動', sets: [
      { name: '角色', multi: true, values: ['貴賓', '講師', '學員', '工作人員'], balance: { mode: 'min', min: 10 } },
      { name: '場景', values: ['台上', '台下', '會場外'], balance: { mode: 'min', min: 10 } },
      { name: '景別', values: ['全景', '中景', '特寫'], balance: { mode: 'ratio', targets: [30, 40, 30], tol: 10 } },
    ] },
  ];
}

export function renderTags(ctx, panel) {
  let draft = null;     // { tag_sets, group_rule, free_tags, auto_rules }
  let dirty = false;
  let sel = 'grp';      // 'grp' 或集合 id
  let pending = false;

  const load = () => {
    const c = ctx.cfg;
    draft = clone({
      tag_sets: c.tag_sets || [],
      group_rule: c.group_rule || { label: '小隊', show: 'opt', balance: { mode: 'none' }, cross: null },
      free_tags: c.free_tags || { list: [], allow_custom: true },
      auto_rules: c.auto_rules || { landscape_min: null, uploader_max: null },
    });
    dirty = false;
    if (sel !== 'grp' && !draft.tag_sets.some((s) => s.id === sel)) sel = 'grp';
    if (sel === 'grp' && !(c.groups || []).length && draft.tag_sets.length) sel = draft.tag_sets[0].id;
  };
  const touch = () => { dirty = true; draw(); };
  const cur = () => (sel === 'grp' ? null : draft.tag_sets.find((s) => s.id === sel));
  const dimName = (id) => (id === 'grp' ? draft.group_rule.label || '小隊' : (draft.tag_sets.find((s) => s.id === id) || {}).name || id);
  const valuesOf = (id) => (id === 'grp' ? (ctx.cfg.groups || []).map((g) => ({ id: g, label: g })) : (draft.tag_sets.find((s) => s.id === id) || { values: [] }).values);
  const ruleOf = (id) => (id === 'grp' ? draft.group_rule : draft.tag_sets.find((s) => s.id === id));

  async function save() {
    for (const s of draft.tag_sets) {
      if (s.balance && s.balance.mode === 'ratio') {
        const sum = s.values.reduce((a, v) => a + (Number(s.balance.targets?.[v.id]) || 0), 0);
        if (sum !== 100) { sel = s.id; draw(); toast(`「${s.name}」的指定比例合計需為 100％（目前 ${sum}％）`, 'err'); return; }
      }
    }
    try {
      await ctx.patch({ tag_sets: draft.tag_sets, group_rule: draft.group_rule, free_tags: draft.free_tags, auto_rules: draft.auto_rules });
      load();
      draw();
    } catch { /* 已 toast */ }
  }

  function addSet(base = {}) {
    const used = new Set(draft.tag_sets.map((s) => s.id));
    const id = nextId('s', used);
    const vUsed = new Set();
    const values = (base.values || ['選項一', '選項二']).map((label) => { const v = nextId('v', vUsed); vUsed.add(v); return { id: v, label }; });
    let balance = base.balance ? clone(base.balance) : { mode: 'none' };
    if (balance.mode === 'ratio' && Array.isArray(balance.targets)) balance.targets = Object.fromEntries(values.map((v, i) => [v.id, balance.targets[i] || 0]));
    const set = { id, name: base.name || `新集合${draft.tag_sets.length + 1}`, values, multi: !!base.multi, show: base.show || 'opt', balance, cross: null, map: null };
    if (base.crossGroups && (ctx.cfg.groups || []).length) set.cross = { with: 'grp', min: base.crossGroups };
    if (base.mapSegment) {
      const pairs = {};
      for (const r of ctx.cfg.rotations || []) (r.stations || []).forEach((st, i) => { const v = values.find((x) => x.label === st.name); const seg = (ctx.cfg.segments || []).find((x) => x.kind === 'station' && x.name.includes(st.name)); if (v) pairs[seg ? seg.name : st.name] = v.id; void i; });
      if (Object.keys(pairs).length) set.map = { from: 'segment', pairs };
    }
    draft.tag_sets.push(set);
    sel = id;
    return set;
  }

  // ---------- 元件 ----------
  const seg = (opts, value, onPick, label) => h('div', { class: 'seg-toggle', role: 'group', 'aria-label': label },
    opts.map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(v === value), onclick: () => onPick(v) }, l)));
  const num = (value, onInput, { min = 0, max = 9999, label, width = 72 } = {}) => {
    const i = h('input', { class: 'input num', type: 'number', min, max, value: value ?? '', 'aria-label': label, style: `width:${width}px` });
    i.addEventListener('change', () => { const n = i.value === '' ? null : Math.max(min, Math.min(max, Math.round(Number(i.value)))); onInput(Number.isFinite(n) ? n : null); });
    return i;
  };

  function listCard() {
    const c = ctx.cfg;
    const item = (id, name, summary, rule) => h('button', {
      type: 'button', class: `tg-item${sel === id ? ' on' : ''}`, 'aria-current': sel === id ? 'true' : null,
      onclick: () => { sel = id; draw(); },
    }, h('span', { class: 'tg-item-t' }, h('b', { text: name }), h('span', { class: 'small muted', text: summary })), h('span', { class: 'tag tag-ok', text: rule }));
    const ruleName = (b) => (MODES.find(([m]) => m === (b && b.mode)) || MODES[0])[1];
    const showName = (s) => (SHOW.find(([v]) => v === s) || SHOW[1])[1];
    return h('section', { class: 'card stack tg-list', 'aria-labelledby': 'tg-list-h' },
      h('div', { class: 'sec-head' }, h('h2', { id: 'tg-list-h', class: 'h2', text: '集合式標籤' }), h('span', { class: 'small muted', text: `${draft.tag_sets.length + ((c.groups || []).length ? 1 : 0)} 個` })),
      (c.groups || []).length
        ? item('grp', draft.group_rule.label || '小隊', `內建 · ${c.groups.length} 個選項 · ${showName(draft.group_rule.show)}`, ruleName(draft.group_rule.balance))
        : h('div', { class: 'note', text: '還沒有小隊。在「準備中心 → 小隊與人員名單」加入後，這裡會出現內建的小隊集合。' }),
      draft.tag_sets.map((s) => item(s.id, s.name, `${s.values.length} 個選項 · ${s.multi ? '複選' : '單選'} · ${showName(s.show)}`, ruleName(s.balance))),
      h('button', {
        type: 'button', class: 'btn', disabled: draft.tag_sets.length >= 12 ? true : null,
        onclick: () => { addSet(); touch(); },
      }, '＋ 新增集合'),
      h('div', { class: 'stack', style: 'gap:6px' }, h('span', { class: 'small muted', text: '套用範本（只加入還沒有的集合）' }),
        h('div', { class: 'chips' }, templates(c).map((t) => h('button', {
          type: 'button', class: 'chip',
          onclick: () => {
            const have = new Set(draft.tag_sets.map((s) => s.name));
            let n = 0;
            for (const s of t.sets) if (!have.has(s.name) && draft.tag_sets.length < 12) { addSet(s); n++; }
            if (n) { touch(); toast(`已加入 ${n} 個集合，記得按「儲存」`); } else toast('這個範本的集合都已經有了');
          },
        }, t.label)))));
  }

  function balanceBox(id, rule) {
    const b = rule.balance || { mode: 'none' };
    const vals = valuesOf(id);
    const set = (patch) => { rule.balance = { ...b, ...patch }; touch(); };
    const pick = (m) => {
      if (m === 'even') rule.balance = { mode: m, tol: 20, min: 0 };
      else if (m === 'ratio') { const each = Math.floor(100 / Math.max(1, vals.length)); rule.balance = { mode: m, tol: 10, targets: Object.fromEntries(vals.map((v, i) => [v.id, i === 0 ? 100 - each * (vals.length - 1) : each])) }; }
      else if (m === 'min') rule.balance = { mode: m, min: 10 };
      else if (m === 'cap') rule.balance = { mode: m, value: vals[0] ? vals[0].id : '', op: 'min', pct: 50 };
      else rule.balance = { mode: 'none' };
      touch();
    };
    let body = null;
    if (b.mode === 'even') {
      body = h('div', { class: 'stack', style: 'gap:8px' },
        h('label', { class: 'row' }, '每個選項與平均的差距不超過', num(b.tol, (v) => set({ tol: v || 20 }), { min: 1, max: 100, label: '容許差距百分比' }), '％'),
        h('label', { class: 'row' }, '並且每個選項至少', num(b.min, (v) => set({ min: v || 0 }), { label: '最少張數' }), '張（0＝不限）'));
    } else if (b.mode === 'ratio') {
      const sum = vals.reduce((a, v) => a + (Number(b.targets?.[v.id]) || 0), 0);
      body = h('div', { class: 'stack', style: 'gap:8px' },
        vals.map((v) => h('div', { class: 'tg-ratio' }, h('span', { text: v.label }),
          h('div', { class: 'meter', 'aria-hidden': 'true' }, h('span', { style: `width:${Math.min(100, Number(b.targets?.[v.id]) || 0)}%` })),
          h('span', { class: 'row', style: 'gap:4px;flex-wrap:nowrap' }, num(b.targets?.[v.id] ?? 0, (n) => set({ targets: { ...(b.targets || {}), [v.id]: n || 0 } }), { min: 0, max: 100, label: `${v.label} 目標百分比` }), '％'))),
        h('div', { class: `small ${sum === 100 ? 'muted' : 'form-err'}`, text: `合計 ${sum}％${sum === 100 ? '' : '（需為 100％）'}` }),
        h('label', { class: 'row' }, '容許誤差 ±', num(b.tol, (v) => set({ tol: v || 10 }), { min: 1, max: 50, label: '容許誤差' }), '％'));
    } else if (b.mode === 'min') {
      body = h('label', { class: 'row' }, '每個選項至少', num(b.min, (v) => set({ min: v || 1 }), { min: 1, label: '保底張數' }), '張');
    } else if (b.mode === 'cap') {
      const vs = h('select', { class: 'input', 'aria-label': '選項', style: 'width:auto' }, vals.map((v) => h('option', { value: v.id, selected: v.id === b.value ? true : null }, v.label)));
      vs.addEventListener('change', () => set({ value: vs.value }));
      const op = h('select', { class: 'input', 'aria-label': '至少或最多', style: 'width:auto' }, h('option', { value: 'min', selected: b.op === 'min' ? true : null }, '至少'), h('option', { value: 'max', selected: b.op === 'max' ? true : null }, '最多'));
      op.addEventListener('change', () => set({ op: op.value }));
      body = h('div', { class: 'row' }, vs, '佔', op, num(b.pct, (v) => set({ pct: v || 50 }), { min: 1, max: 100, label: '百分比' }), '％');
    }
    // 交叉保底
    const others = ['grp', ...draft.tag_sets.map((s) => s.id)].filter((x) => x !== id && (x !== 'grp' || (ctx.cfg.groups || []).length));
    const cr = rule.cross;
    const crossChk = h('input', { type: 'checkbox', checked: cr ? true : null, disabled: others.length ? null : true });
    crossChk.addEventListener('change', () => { rule.cross = crossChk.checked ? { with: others[0], min: 5 } : null; touch(); });
    let crossRow = null;
    if (cr) {
      const w = h('select', { class: 'input', 'aria-label': '交叉的集合', style: 'width:auto' }, others.map((o) => h('option', { value: o, selected: o === cr.with ? true : null }, dimName(o))));
      w.addEventListener('change', () => { rule.cross = { ...cr, with: w.value }; touch(); });
      crossRow = h('div', { class: 'row' }, '與', w, '交叉，每一格至少', num(cr.min, (v) => { rule.cross = { ...cr, min: v || 1 }; touch(); }, { min: 1, label: '每格張數' }), '張');
    }
    return h('section', { class: 'tg-box stack', 'aria-label': '平衡規則' },
      h('div', { class: 'sec-head' }, h('b', { text: '平衡規則' }), seg(MODES, b.mode || 'none', pick, '平衡模式')),
      body,
      h('label', { class: 'check-row' }, crossChk, h('span', { text: '交叉保底：兩個集合交叉的每一格都要有照片' })),
      crossRow,
      h('p', { class: 'small muted', style: 'margin:0', text: '缺口會依大小排在「拍攝平衡」分頁，由你決定哪些設為急徵、顯示在上傳頁。' }));
  }

  function mapBox(s) {
    const idx = draft.tag_sets.indexOf(s);
    const earlier = draft.tag_sets.slice(0, idx);
    const opts = [['', '不連動'], ['segment', '環節／輪站關卡'], ...((ctx.cfg.groups || []).length ? [['group', draft.group_rule.label || '小隊']] : []), ...earlier.map((e) => [e.id, e.name])];
    const m = s.map || { from: '', pairs: {} };
    const from = h('select', { class: 'input', 'aria-label': '依據', style: 'width:auto' }, opts.map(([v, l]) => h('option', { value: v, selected: v === (m.from || '') ? true : null }, l)));
    from.addEventListener('change', () => { s.map = from.value ? { from: from.value, pairs: {} } : null; touch(); });
    let rows = [];
    if (m.from) {
      const src = m.from === 'segment'
        ? (ctx.cfg.segments || []).filter((x) => !x.rotation_slot).map((x) => ({ key: x.name, label: x.title || x.name }))
        : m.from === 'group' ? (ctx.cfg.groups || []).map((g) => ({ key: g, label: g }))
          : ((draft.tag_sets.find((x) => x.id === m.from) || { values: [] }).values).map((v) => ({ key: v.id, label: v.label }));
      if (!src.length) rows = [h('div', { class: 'small muted', text: m.from === 'segment' ? '還沒有環節：到「準備中心」貼上流程表或設定輪站課程。' : '來源沒有選項。' })];
      else rows = src.slice(0, 80).map((x) => {
        const sel2 = h('select', { class: 'input', 'aria-label': `${x.label} 對應`, style: 'width:auto' },
          h('option', { value: '' }, '—'), s.values.map((v) => h('option', { value: v.id, selected: m.pairs[x.key] === v.id ? true : null }, v.label)));
        sel2.addEventListener('change', () => { const p = { ...(s.map.pairs || {}) }; if (sel2.value) p[x.key] = sel2.value; else delete p[x.key]; s.map = { ...s.map, pairs: p }; touch(); });
        return h('div', { class: 'tg-map-row' }, h('span', { text: x.label }), h('span', { 'aria-hidden': 'true', text: '→' }), sel2);
      });
    }
    return h('section', { class: 'tg-box stack', 'aria-label': '連動規則' },
      h('div', { class: 'sec-head' }, h('b', { text: '連動規則（自動帶入）' }), from),
      h('p', { class: 'small muted', style: 'margin:0', text: '上傳者沒選時，依這裡自動帶入；上傳者或主辦者標的值優先。輪站關卡已依「小隊＋時段」查輪站表，選「環節／輪站關卡」即可對到教室或主題。' }),
      rows.length ? h('div', { class: 'tg-map' }, rows) : null);
  }

  function editorCard() {
    const c = ctx.cfg;
    const s = cur();
    if (sel === 'grp' && !(c.groups || []).length) {
      return h('section', { class: 'card stack' }, h('h2', { class: 'h2', text: '開始設定' }), h('p', { class: 'lead', text: '按左邊「新增集合」或套用範本，例如班級、教室、主題、景別。' }));
    }
    if (!s) {
      const g = draft.group_rule;
      const name = h('input', { id: 'tg-name', class: 'input', value: g.label || '小隊', maxlength: '12' });
      name.addEventListener('change', () => { g.label = name.value.trim() || '小隊'; touch(); });
      return h('section', { class: 'card stack', 'aria-labelledby': 'tg-ed-h' },
        h('h2', { id: 'tg-ed-h', class: 'visually-hidden', text: '編輯小隊集合' }),
        h('label', { class: 'field', for: 'tg-name' }, h('span', { text: '名稱（例如：班級、小隊）' }), name),
        h('div', { class: 'stack', style: 'gap:6px' }, h('b', { text: '選項' }), h('div', { class: 'chips' }, (c.groups || []).map((x) => h('span', { class: 'seg-chip', text: x }))),
          h('span', { class: 'small muted' }, '選項就是小隊名單，請到「準備中心 → 小隊與人員名單」修改。', h('button', { type: 'button', class: 'link-btn', onclick: () => ctx.switchTab('setup') }, '前往'))),
        h('div', { class: 'stack', style: 'gap:6px' }, h('b', { text: '上傳頁顯示' }), seg(SHOW, g.show || 'opt', (v) => { g.show = v; touch(); }, '上傳頁顯示'), h('span', { class: 'small muted', text: SHOW_HINT[g.show || 'opt'] })),
        balanceBox('grp', g));
    }
    const name = h('input', { id: 'tg-name', class: 'input', value: s.name, maxlength: '12' });
    name.addEventListener('change', () => { s.name = name.value.trim() || s.name; touch(); });
    const add = h('input', { class: 'input', placeholder: '＋ 輸入後按 Enter，逗號分隔批次新增', 'aria-label': '新增選項', style: 'width:270px;max-width:100%' });
    add.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const res = parseBatchLabels(add.value, { existing: s.values.map((v) => v.label), maxCount: 20, maxLen: 12 });
      if (res.added.length) {
        const used = new Set(s.values.map((v) => v.id));
        for (const label of res.added) {
          const id = nextId('v', used);
          used.add(id);
          s.values.push({ id, label });
          if (s.balance && s.balance.mode === 'ratio') s.balance.targets = { ...(s.balance.targets || {}), [id]: 0 };
        }
        touch();
        panel.querySelector('[aria-label="新增選項"]')?.focus();
      }
      notifyBatchResult(res, '選項', 20);
    });
    const valueChips = s.values.map((v) => h('span', { class: 'grp-chip' }, v.label, h('button', {
      type: 'button', class: 'chip-x', 'aria-label': `移除選項 ${v.label}`,
      onclick: () => {
        if (s.values.length <= 1) { toast('至少要有一個選項', 'err'); return; }
        s.values = s.values.filter((x) => x.id !== v.id);
        if (s.balance?.targets) delete s.balance.targets[v.id];
        if (s.map?.pairs) for (const k of Object.keys(s.map.pairs)) if (s.map.pairs[k] === v.id) delete s.map.pairs[k];
        touch();
      },
    }, '×')));
    const idx = draft.tag_sets.indexOf(s);
    const move = (d) => { const j = idx + d; if (j < 0 || j >= draft.tag_sets.length) return; draft.tag_sets.splice(idx, 1); draft.tag_sets.splice(j, 0, s); for (const x of draft.tag_sets) if (x.map && x.map.from && x.map.from !== 'segment' && x.map.from !== 'group' && draft.tag_sets.findIndex((y) => y.id === x.map.from) >= draft.tag_sets.indexOf(x)) x.map = null; touch(); };
    return h('section', { class: 'card stack', 'aria-labelledby': 'tg-ed-h' },
      h('h2', { id: 'tg-ed-h', class: 'visually-hidden', text: `編輯集合 ${s.name}` }),
      h('div', { class: 'row', style: 'align-items:flex-end' },
        h('label', { class: 'field grow', for: 'tg-name' }, h('span', { text: '集合名稱' }), name),
        h('button', { type: 'button', class: 'btn btn-sm', 'aria-label': '往上移', disabled: idx === 0 ? true : null, onclick: () => move(-1) }, '↑'),
        h('button', { type: 'button', class: 'btn btn-sm', 'aria-label': '往下移', disabled: idx === draft.tag_sets.length - 1 ? true : null, onclick: () => move(1) }, '↓'),
        h('button', {
          type: 'button', class: 'btn btn-sm btn-link-danger',
          onclick: async () => {
            const okDel = await ctx.ask({ title: `刪除「${s.name}」？`, body: '照片上已標的這個集合會被忽略，急徵與連動規則也會一併移除。按「儲存」後才會生效。', okLabel: '刪除', danger: true });
            if (!okDel) return;
            draft.tag_sets = draft.tag_sets.filter((x) => x.id !== s.id);
            for (const x of draft.tag_sets) { if (x.cross?.with === s.id) x.cross = null; if (x.map?.from === s.id) x.map = null; }
            if (draft.group_rule.cross?.with === s.id) draft.group_rule.cross = null;
            sel = draft.tag_sets[0]?.id || 'grp';
            touch();
          },
        }, '刪除')),
      h('div', { class: 'stack', style: 'gap:6px' },
        h('b', { text: '選項' }),
        h('div', { class: 'chips' }, valueChips, add),
        h('span', { class: 'small muted', text: '可用「,」分隔一次新增多個選項（單一選項最多 12 字，上限 20 個）。' })),
      h('div', { class: 'grid2' },
        h('div', { class: 'stack', style: 'gap:6px' }, h('b', { text: '選取方式' }), seg([['single', '單選'], ['multi', '複選']], s.multi ? 'multi' : 'single', (v) => { s.multi = v === 'multi'; touch(); }, '選取方式')),
        h('div', { class: 'stack', style: 'gap:6px' }, h('b', { text: '上傳頁顯示' }), seg(SHOW, s.show || 'opt', (v) => { s.show = v; touch(); }, '上傳頁顯示'))),
      h('span', { class: 'small muted', text: SHOW_HINT[s.show || 'opt'] }),
      balanceBox(s.id, s),
      mapBox(s));
  }

  function freeCard() {
    const f = draft.free_tags;
    const add = h('input', { class: 'input', placeholder: '＋ 例如：笑容, 感動（逗號批次新增）', 'aria-label': '新增一般標籤', style: 'width:270px;max-width:100%' });
    add.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const res = parseBatchLabels(add.value, { existing: f.list, maxCount: 30, maxLen: 12, stripHash: true });
      if (res.added.length) {
        f.list.push(...res.added);
        touch();
        panel.querySelector('[aria-label="新增一般標籤"]')?.focus();
      }
      notifyBatchResult(res, '一般標籤', 30);
    });
    const custom = h('input', { type: 'checkbox', checked: f.allow_custom !== false ? true : null });
    custom.addEventListener('change', () => { f.allow_custom = custom.checked; touch(); });
    return h('section', { class: 'card stack', 'aria-labelledby': 'tg-free-h' },
      h('div', { class: 'sec-head' }, h('h2', { id: 'tg-free-h', class: 'h2', text: '一般標籤' }), h('span', { class: 'small muted', text: '扁平、可複選、不計比例；MV Studio 選片時會參考' })),
      h('div', { class: 'chips' }, f.list.map((t) => h('span', { class: 'grp-chip' }, `# ${t}`, h('button', { type: 'button', class: 'chip-x', 'aria-label': `移除 ${t}`, onclick: () => { f.list = f.list.filter((x) => x !== t); touch(); } }, '×'))), add),
      h('label', { class: 'check-row' }, custom, h('span', { text: '允許上傳者自行新增一般標籤' })));
  }

  function autoCard() {
    const a = draft.auto_rules;
    const row = (key, label, unit, def) => {
      const chk = h('input', { type: 'checkbox', checked: a[key] != null ? true : null });
      chk.addEventListener('change', () => { a[key] = chk.checked ? def : null; touch(); });
      return h('div', { class: 'row' }, h('label', { class: 'check-row' }, chk, h('span', { text: label })),
        a[key] != null ? [num(a[key], (v) => { a[key] = v || def; touch(); }, { min: 1, max: 100, label }), unit] : null);
    };
    return h('section', { class: 'card stack', 'aria-labelledby': 'tg-auto-h' },
      h('div', { class: 'sec-head' }, h('h2', { id: 'tg-auto-h', class: 'h2', text: '系統自動判斷' }), h('span', { class: 'small muted', text: '不需要上傳者標記' })),
      row('landscape_min', '橫幅照片至少', '％（MV 為 16:9）', 70),
      row('uploader_max', '單一拍攝者最多', '％（避免視角單一）', 40));
  }

  function draw() {
    pending = false;
    if (!draft) load();
    const bar = h('div', { class: `tg-savebar${dirty ? ' dirty' : ''}`, role: 'status' },
      h('span', { text: dirty ? '有尚未儲存的修改' : '標籤設定已儲存' }),
      h('div', { class: 'row' },
        dirty ? h('button', { type: 'button', class: 'btn', onclick: () => { load(); draw(); } }, '放棄修改') : null,
        h('button', { type: 'button', class: 'btn btn-primary', disabled: dirty ? null : true, onclick: save }, '儲存')));
    mount(panel,
      h('section', { class: 'stack', style: 'gap:6px' },
        h('h2', { class: 'h1', text: '標籤設定' }),
        h('p', { class: 'lead', text: '時間軸（環節）之外，用集合式標籤記錄「誰、在哪、哪個主題、怎麼拍」。每個集合可掛一條平衡規則，缺口會出現在「拍攝平衡」分頁。' })),
      bar,
      h('div', { class: 'tg-grid' }, listCard(), editorCard()),
      freeCard(),
      autoCard());
  }

  panel.addEventListener('focusout', () => { setTimeout(() => { if (pending && !panel.contains(document.activeElement)) draw(); }, 0); });
  ctx.on((d, src) => {
    if (dirty) return;               // 有草稿時不被背景更新蓋掉
    load();
    if (src === 'refresh' && panel.contains(document.activeElement)) { pending = true; return; }
    draw();
  });
  window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
}
