// 上傳頁的標籤選擇：必填與急徵直接顯示，選填收在「更多標籤」，急徵只加橘框＋急徵圖標
// state：{ groups: Set, tags: { 集合 id: Set }, ftags: Set }
import { el } from './upload-core.js';

// 由 info 整理出所有維度：'grp'（小隊）＋集合；place = main（必填或急徵）／more（選填）／none（不顯示）
export function tagDims(info) {
  if (!info) return [];
  const urgent = new Map(); // dim id → Set(值)
  for (const u of info.urgent || []) {
    if (!u.set) continue;
    if (!urgent.has(u.set)) urgent.set(u.set, new Set());
    urgent.get(u.set).add(u.value);
  }
  const dims = [];
  const gr = info.group_rule || { label: '小隊', show: 'opt' };
  if ((info.groups || []).length) {
    dims.push({ id: 'grp', name: gr.label || '小隊', values: info.groups.map((g) => ({ id: g, label: g })), multi: true, show: gr.show || 'opt' });
  }
  for (const s of info.tag_sets || []) dims.push({ id: s.id, name: s.name, values: s.values, multi: !!s.multi, show: s.show || 'opt' });
  for (const d of dims) {
    d.urgent = urgent.has(d.id);
    d.place = d.show === 'req' || d.urgent ? 'main' : d.show === 'opt' ? 'more' : 'none';
  }
  return dims;
}

// 有沒有任何要給上傳者選的標籤（舊活動沒設定時，上傳頁維持原樣）
export const hasAnyTags = (info) => tagDims(info).some((d) => d.place !== 'none') || !!(info && info.free_tags && (info.free_tags.list || []).length);

export function newTagState() {
  return { groups: new Set(), tags: {}, ftags: new Set() };
}
export function stateFromItem(it) {
  const s = newTagState();
  for (const g of it.groups || []) s.groups.add(g);
  for (const [k, v] of Object.entries(it.tags || {})) s.tags[k] = new Set(v);
  for (const f of it.ftags || []) s.ftags.add(f);
  return s;
}
// 送給伺服器的格式
export function tagsPayload(state) {
  const tags = {};
  for (const [k, v] of Object.entries(state.tags)) tags[k] = [...v];
  return { groups: [...state.groups], tags, ftags: [...state.ftags] };
}
const valsOf = (state, id) => (id === 'grp' ? state.groups : (state.tags[id] || (state.tags[id] = new Set())));

// 還沒選的必填維度名稱（給「請先選擇…」提示用）
export function missingRequired(info, state, { skipGroups = false } = {}) {
  return tagDims(info).filter((d) => d.show === 'req' && !(skipGroups && d.id === 'grp') && !valsOf(state, d.id).size).map((d) => d.name);
}

// 頂端提示：主辦者急徵（只有後台勾選、還沒補齊的）
export function urgentBanner(info) {
  const items = (info && info.urgent) || [];
  if (!items.length) return null;
  return el('section', { class: 'urgent-bar', 'aria-label': '主辦者急徵' },
    el('b', {}, `主辦者急徵 ${items.length} 項`),
    el('span', {}, items.map((u) => `${u.label}${u.need && /^缺/.test(u.need) ? `（還${u.need.replace(/^缺/, '差')}）` : ''}`).join(' · ')));
}

// 一個維度的選擇區；opts.single 強制單選（輪站時小隊一次一隊）
function dimSection(d, state, onChange, opts = {}) {
  const set = valsOf(state, d.id);
  const single = opts.single || !d.multi;
  const head = el('div', { class: 'sec-row' },
    el('h3', { class: 'sec-h' }, d.name, d.show === 'req' ? el('span', { class: 'req-mark', 'aria-label': '必填' }, ' *') : null),
    d.urgent ? el('span', { class: 'urgent-badge' }, '急徵') : el('span', { class: 'sec-hint' }, single ? '單選' : '可複選'));
  const chips = el('div', { class: 'chips', role: single ? 'radiogroup' : 'group', 'aria-label': d.name });
  for (const v of d.values) {
    const b = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(set.has(v.id)) }, v.label);
    b.addEventListener('click', () => {
      const on = set.has(v.id);
      if (single) set.clear();
      if (!on) set.add(v.id); else set.delete(v.id);
      [...chips.children].forEach((x, i) => x.setAttribute('aria-pressed', String(set.has(d.values[i].id))));
      onChange(d, v, !on);
    });
    chips.append(b);
  }
  return el('section', { class: `sec tg-sec${d.urgent ? ' urgent' : ''}`, 'data-dim': d.id }, head, chips);
}

function freeSection(info, state, onChange) {
  const ft = (info && info.free_tags) || { list: [], allow_custom: false };
  // 只有「允許自訂」但沒有清單、也沒有其他標籤時不顯示，避免舊活動多出一個空欄位
  if (!(ft.list || []).length && !(ft.allow_custom && tagDims(info).some((d) => d.place !== 'none'))) return null;
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': '一般標籤' });
  const paint = () => {
    const all = [...new Set([...(ft.list || []), ...state.ftags])];
    chips.replaceChildren(...all.map((t) => {
      const b = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.ftags.has(t)) }, `# ${t}`);
      b.addEventListener('click', () => { if (state.ftags.has(t)) state.ftags.delete(t); else if (state.ftags.size < 6) state.ftags.add(t); paint(); onChange(); });
      return b;
    }));
    if (ft.allow_custom) {
      const inp = el('input', { class: 'input tag-input', type: 'text', maxlength: '12', placeholder: '＋ 自訂', 'aria-label': '自訂一般標籤', enterkeyhint: 'done' });
      inp.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        const t = inp.value.trim().replace(/^#\s*/, '').slice(0, 12);
        if (t && state.ftags.size < 6) { state.ftags.add(t); paint(); onChange(); chips.querySelector('.tag-input')?.focus(); }
      });
      chips.append(inp);
    }
  };
  paint();
  return el('section', { class: 'sec tg-sec' }, el('div', { class: 'sec-row' }, el('h3', { class: 'sec-h' }, '一般標籤'), el('span', { class: 'sec-hint' }, '可複選')), chips);
}

// 回傳 { main: [直接顯示的區塊], more: 收合區（沒有選填項目時 null） }
//   skip：不由這裡畫的維度（例如分批模式的小隊有自己的區塊）
//   extraMore：要一起放進收合區的其他元素（例如環節、輪站）
//   bare：不包 <details>，回傳 moreInner 讓呼叫端放進自己的收合區
export function buildTagPicker(info, state, onChange, { skip = [], singleGroup = false, autoText = '', extraMore = [], open = false, bare = false } = {}) {
  const dims = tagDims(info).filter((d) => !skip.includes(d.id));
  const sum = el('span', { class: 'more-tags-sum' });
  const paintSum = () => {
    const bits = [];
    if (autoText) bits.push(autoText);
    const left = dims.filter((d) => d.place === 'more' && !valsOf(state, d.id).size).map((d) => d.name);
    const chosen = dims.filter((d) => d.place === 'more' && valsOf(state, d.id).size).map((d) => `${d.name}：${[...valsOf(state, d.id)].map((id) => (d.values.find((v) => v.id === id) || {}).label).join('、')}`);
    bits.push(...chosen);
    if (state.ftags.size) bits.push([...state.ftags].map((t) => `#${t}`).join(' '));
    if (left.length) bits.push(`${left.join('、')}未選`);
    sum.textContent = bits.join('｜');
  };
  const changed = (...a) => { paintSum(); onChange(...a); };
  const main = dims.filter((d) => d.place === 'main').map((d) => dimSection(d, state, changed, { single: d.id === 'grp' && singleGroup }));
  const moreDims = dims.filter((d) => d.place === 'more').map((d) => dimSection(d, state, changed, { single: d.id === 'grp' && singleGroup }));
  const free = freeSection(info, state, changed);
  const inner = [...extraMore.filter(Boolean), ...moreDims, free].filter(Boolean);
  paintSum();
  if (bare) return { main, moreInner: inner, more: null, paintSum };
  if (!inner.length) return { main, more: null, paintSum };
  const more = el('details', { class: 'more-tags' },
    el('summary', {}, el('span', { class: 'more-tags-t' }, el('b', {}, '更多標籤'), el('span', { class: 'sec-hint' }, ' 選填 · 可略過'), sum),
      el('span', { class: 'more-chev', 'aria-hidden': 'true' }, '⌄')),
    el('div', { class: 'more-tags-body' }, ...inner));
  if (open) more.open = true;
  return { main, more, paintSum };
}
