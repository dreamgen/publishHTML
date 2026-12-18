/**
 * stats.js — 選擇題／數字題的統計圖（純計算＋純 HTML，不讀寫資料庫、不碰 S）。
 *
 * 三個地方共用同一套圖：
 *   1. 投影的「統計」模式（projection.js）：講師逐張投影，個人題可以切換「依小組」。
 *   2. 學員交出後看全班結果（student.js，題目設了 showResults）。
 *   3. 控制台「進行中」卡片的即時小圖（teacher.js）。
 *
 * 輸入一律是 respondents()（data.js）的 [[id, r]]：小組題一組一筆、個人題一人一筆，
 * r.answers[qid] 是該作答者的答案物件。這裡不分小組或個人，只負責「數」與「畫」。
 *
 * 圖的種類由欄位的 chart 設定決定（schema.js 的 resolveChart）：
 *   bar 長條（依選項順序；數字題是數值分布）、rank 排行（依票數）、
 *   scale 程度堆疊（同一題裡選項相同的 scale 欄位合併成一張）、wall 文字牆。
 *
 * 純 HTML／CSS 長條，不用外部圖表函式庫：離線快取也能開，投影字級跟著 --proj-scale 走。
 */
import { E } from './util.js';
import { resolveChart } from './schema.js';

// ──────────────────────────────────────────────────────────────────────────────
// 1. 小工具
// ──────────────────────────────────────────────────────────────────────────────
const fmt = (v) => (v == null || !Number.isFinite(v) ? '—' : String(Math.round(v * 100) / 100));
const pct = (n, total) => (total ? (n / total) * 100 : 0);
const textOf = (v) => String(v ?? '').trim();

/** 程度堆疊的色階：由淺到深，選項數 2～7 都排得出來。淺色段用深字、深色段用白字。 */
const SCALE_COLORS = ['#e3ecf3', '#bcd3e4', '#8fb3cc', '#5b8db2', '#336d96', '#1d5781', '#124e73'];
function scaleColors(k) {
  if (k <= 1) return [SCALE_COLORS[6]];
  return Array.from({ length: k }, (_, i) => SCALE_COLORS[Math.round((i * 6) / (k - 1))]);
}
const darkSeg = (color) => ['#336d96', '#1d5781', '#124e73'].includes(color);

/** 欄位在圖上的短名稱：chartLabel 優先；否則拿掉「【音樂】5-1.」這類前綴，太長就截斷 */
export function shortLabel(field) {
  if (field.chartLabel) return field.chartLabel;
  let s = String(field.label || '').replace(/^【[^】]*】\s*/, '').replace(/^[0-9０-９]+([-－.．][0-9０-９]+)*[.．、]?\s*/, '');
  const colon = s.search(/[：:]/);
  if (colon > 0 && colon <= 12) s = s.slice(0, colon);
  return s.length > 16 ? `${s.slice(0, 15)}…` : s;
}

// ──────────────────────────────────────────────────────────────────────────────
// 2. 計算
// ──────────────────────────────────────────────────────────────────────────────
function answersOf(list, qid) {
  return list.map(([id, r]) => ({ id, r, a: ((r && r.answers) || {})[qid] || {} }));
}

function countChoice(field, rows) {
  const counts = field.options.map(() => 0);
  let n = 0;
  rows.forEach(({ a }) => {
    const v = a[field.key];
    if (field.type === 'radio') {
      const i = field.options.indexOf(v);
      if (i >= 0) { counts[i] += 1; n += 1; }
    } else {
      const picks = Array.isArray(v) ? [...new Set(v)].filter((i) => Number.isInteger(i) && i >= 0 && i < counts.length) : [];
      if (picks.length) n += 1;
      picks.forEach((i) => { counts[i] += 1; });
    }
  });
  return { counts, n };
}

function numberValues(field, rows) {
  return rows.map(({ a }) => textOf(a[field.key])).filter((v) => /^-?\d+$/.test(v)).map(Number);
}

/** 數字題：不同值 12 個以內就逐值列出，否則分成 8 段 */
function numberBins(values) {
  const distinct = [...new Set(values)].sort((a, b) => a - b);
  if (distinct.length <= 12) {
    return distinct.map((v) => ({ label: String(v), count: values.filter((x) => x === v).length }));
  }
  const min = distinct[0];
  const max = distinct[distinct.length - 1];
  const width = Math.max(1, Math.ceil((max - min + 1) / 8));
  const bins = [];
  for (let lo = min; lo <= max; lo += width) {
    const hi = Math.min(max, lo + width - 1);
    bins.push({ label: lo === hi ? String(lo) : `${lo}–${hi}`, count: values.filter((x) => x >= lo && x <= hi).length });
  }
  return bins;
}

/**
 * 一題可以畫出哪些圖。回傳圖的描述（spec）陣列，順序跟欄位順序一致；
 * scale 欄位依選項分群，每群一張，放在該群第一個欄位的位置。
 * spec：{ id, kind, title, sub, fields:[field], n }
 */
export function chartSpecs(exDef) {
  if (!exDef) return [];
  const specs = [];
  const scaleGroups = new Map();
  (exDef.fields || []).forEach((f) => {
    const kind = resolveChart(f);
    if (kind === 'off') return;
    if (kind === 'scale') {
      const key = JSON.stringify(f.options || []);
      if (!scaleGroups.has(key)) {
        const spec = {
          id: `scale-${f.key}`, kind: 'scale', title: exDef.scaleTitle || '程度分布', fields: [],
        };
        scaleGroups.set(key, spec);
        specs.push(spec);
      }
      scaleGroups.get(key).fields.push(f);
      return;
    }
    specs.push({
      id: `${kind}-${f.key}`, kind, title: f.label, fields: [f],
    });
  });
  // 只有一個欄位的程度堆疊：標題用欄位本身的題目
  specs.forEach((s) => { if (s.kind === 'scale' && s.fields.length === 1 && !exDef.scaleTitle) s.title = s.fields[0].label; });
  return specs;
}

/** 依 spec 統計。unit 是「人」或「組」。回傳 { headline, n, ...畫圖需要的資料 } */
export function computeChart(spec, list, qid, unit = '組') {
  const rows = answersOf(list, qid);
  const field = spec.fields[0];
  if (spec.kind === 'wall') {
    const items = [];
    rows.forEach(({ r, a }) => {
      const v = a[field.key];
      const texts = Array.isArray(v) ? v.map(textOf) : [textOf(v)];
      texts.filter(Boolean).forEach((t) => items.push({ who: r.name || '', text: t }));
    });
    const who = new Set(items.map((x) => x.who)).size;
    return {
      items, n: who, headline: items.length ? `收到 ${items.length} 則（${who} ${unit}）` : '還沒有人填寫',
    };
  }
  if (spec.kind === 'bar' && field.type === 'number') {
    const values = numberValues(field, rows);
    const bins = numberBins(values);
    const n = values.length;
    const sorted = [...values].sort((a, b) => a - b);
    const avg = n ? values.reduce((a, b) => a + b, 0) / n : null;
    const median = n ? (n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2) : null;
    const max = Math.max(1, ...bins.map((b) => b.count));
    return {
      n,
      rows: bins.map((b) => ({ ...b, w: pct(b.count, max), top: b.count === max && n > 0 })),
      headline: n ? `平均 ${fmt(avg)}，中位數 ${fmt(median)}（${n} ${unit}）` : '還沒有人填寫',
    };
  }
  if (spec.kind === 'bar' || spec.kind === 'rank') {
    const { counts, n } = countChoice(field, rows);
    let items = field.options.map((label, i) => ({ label, count: counts[i], index: i }));
    if (spec.kind === 'rank') items = items.filter((x) => x.count > 0).sort((a, b) => b.count - a.count || a.index - b.index);
    const max = Math.max(1, ...items.map((x) => x.count));
    const best = items.reduce((a, b) => (b.count > a.count ? b : a), { count: 0 });
    let headline = '還沒有人作答';
    if (n && best.count) {
      headline = field.type === 'checkbox'
        ? `最多人選「${best.label}」：${best.count} 票（共 ${n} ${unit}）`
        : `最多人選「${best.label}」：${best.count} / ${n} ${unit}`;
    }
    return {
      n,
      rows: items.map((x) => ({
        ...x, w: pct(x.count, max), top: n > 0 && x.count === best.count && best.count > 0,
      })),
      headline,
    };
  }
  // scale：每個欄位一列，列內依選項堆疊成 100%
  const options = field.options || [];
  const k = options.length;
  const items = spec.fields.map((f) => {
    const { counts, n } = countChoice(f, rows);
    const score = n ? counts.reduce((sum, c, i) => sum + c * i, 0) / n : null;
    // 「還不熟」＝落在前半段選項（4 級量表就是 0、1 分）
    const low = counts.slice(0, Math.ceil(k / 2)).reduce((a, b) => a + b, 0);
    return {
      key: f.key, label: shortLabel(f), counts, n, score, low,
    };
  });
  const n = Math.max(0, ...items.map((x) => x.n));
  const worst = items.filter((x) => x.n).reduce((a, b) => (!a || b.low > a.low ? b : a), null);
  const lowName = options.slice(0, Math.ceil(k / 2)).map((o) => o.replace(/^\d+\s*/, '')).join('或');
  return {
    n,
    options,
    items,
    headline: worst && worst.low
      ? `「${worst.label}」最多人還在「${lowName}」：${worst.low} / ${worst.n} ${unit}`
      : (n ? `平均分數（滿分 ${k - 1}）` : '還沒有人作答'),
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// 3. 畫圖
// ──────────────────────────────────────────────────────────────────────────────
/**
 * 畫一張圖。options：
 *   mine：這台裝置自己的答案（學員看全班結果時，自己的選項標成橘色並註明「你」）
 *   maxWall：文字牆最多列幾則（投影預設 24、學員 12）
 */
export function chartBody(spec, data, options = {}) {
  const mine = options.mine || null;
  const field = spec.fields[0];
  if (spec.kind === 'wall') {
    const max = options.maxWall || 24;
    if (!data.items.length) return '<p class="st-empty">還沒有人填寫。</p>';
    return `<ul class="st-wall">${data.items.slice(0, max).map((it) => `<li><span class="st-wall-text">${E(it.text.length > 80 ? `${it.text.slice(0, 79)}…` : it.text)}</span>${
      it.who ? `<span class="st-wall-who">${E(it.who)}</span>` : ''}</li>`).join('')}</ul>${
      data.items.length > max ? `<p class="st-more">還有 ${data.items.length - max} 則沒有列出。</p>` : ''}`;
  }
  if (spec.kind === 'bar' || spec.kind === 'rank') {
    if (!data.rows.length || !data.n) return '<p class="st-empty">還沒有人作答。</p>';
    const minePicks = new Set();
    if (mine && field.type === 'radio') minePicks.add(field.options.indexOf(mine[field.key]));
    if (mine && field.type === 'checkbox' && Array.isArray(mine[field.key])) mine[field.key].forEach((i) => minePicks.add(i));
    if (mine && field.type === 'number') minePicks.add(textOf(mine[field.key]));
    return `<div class="st-bars">${data.rows.map((row) => {
      const isMine = field.type === 'number' ? minePicks.has(row.label) : minePicks.has(row.index);
      const cls = isMine ? 'is-mine' : (!mine && row.top ? 'is-top' : '');
      return `<div class="st-row ${cls}"><span class="st-label">${E(row.label)}${isMine ? '<em class="st-you">你</em>' : ''}</span><span class="st-track"><span class="st-fill" style="width:${row.w.toFixed(1)}%"></span></span><span class="st-num">${row.count}</span></div>`;
    }).join('')}</div>`;
  }
  // scale
  const colors = scaleColors(data.options.length);
  const legend = `<div class="st-legend">${data.options.map((o, i) => `<span><i style="background:${colors[i]}"></i>${E(o)}</span>`).join('')}</div>`;
  const rows = data.items.map((it) => {
    const mineIdx = mine ? (spec.fields.find((f) => f.key === it.key) || { options: [] }).options.indexOf(mine[it.key]) : -1;
    const segs = it.counts.map((c, i) => {
      if (!c || !it.n) return '';
      const w = pct(c, it.n);
      return `<span class="st-seg${darkSeg(colors[i]) ? ' is-dark' : ''}${i === mineIdx ? ' is-mine' : ''}" style="width:${w.toFixed(1)}%;background:${colors[i]}" title="${E(data.options[i])}：${c}">${w >= 8 ? c : ''}</span>`;
    }).join('');
    return `<div class="st-srow"><span class="st-label">${E(it.label)}</span><span class="st-stack">${segs || '<span class="st-seg is-empty"></span>'}</span><span class="st-num st-score">${fmt(it.score)}</span></div>`;
  }).join('');
  return `${legend}<div class="st-scale">${rows}</div><p class="st-note">最右邊是平均分數（滿分 ${data.options.length - 1}）。${mine && mineIdxNote(spec, mine) ? ' 框起來的是你選的。' : ''}</p>`;
}

function mineIdxNote(spec, mine) {
  return spec.fields.some((f) => (f.options || []).includes(mine[f.key]));
}

/** 一張完整的圖卡：標題（重點句）＋題目＋圖 */
export function chartCard(spec, data, options = {}) {
  return `<section class="st-card st-kind-${spec.kind}" data-chart="${E(spec.id)}">
    <div class="st-eyebrow">${E(spec.title)}</div>
    <h3 class="st-headline">${E(data.headline)}</h3>
    ${chartBody(spec, data, options)}
  </section>`;
}

// ──────────────────────────────────────────────────────────────────────────────
// 4. 依小組切分（只對個人題有意義：同一組裡的人會被放在一起比較）
// ──────────────────────────────────────────────────────────────────────────────
/** 把個人作答者依 r.gid 分組，回傳 [{ gid, name, list }]，依原本順序 */
export function splitByGroup(list) {
  const out = [];
  const at = new Map();
  list.forEach((entry) => {
    const r = entry[1] || {};
    const gid = r.gid || entry[0];
    if (!at.has(gid)) { at.set(gid, out.length); out.push({ gid, name: r.groupName || r.name || '', list: [] }); }
    out[at.get(gid)].list.push(entry);
  });
  return out;
}

/** 這一張圖能不能「依小組」看：長條（單選）與程度堆疊可以 */
export const canSplit = (spec) => spec.kind === 'scale' || (spec.kind === 'bar' && spec.fields[0].type === 'radio');

export function groupBreakdown(spec, list, qid) {
  const groups = splitByGroup(list);
  if (!groups.length) return '<p class="st-empty">還沒有人作答。</p>';
  if (spec.kind === 'scale') {
    const k = (spec.fields[0].options || []).length;
    const head = spec.fields.map((f) => `<th scope="col">${E(shortLabel(f))}</th>`).join('');
    const body = groups.map((g) => {
      const cells = spec.fields.map((f) => {
        const { counts, n } = countChoice(f, answersOf(g.list, qid));
        const score = n ? counts.reduce((sum, c, i) => sum + c * i, 0) / n : null;
        const level = score == null ? -1 : Math.min(SCALE_COLORS.length - 1, Math.round((score / Math.max(1, k - 1)) * 6));
        if (level < 0) return '<td class="st-heat is-none">—</td>';
        return `<td class="st-heat${level >= 4 ? ' is-dark' : ''}" style="background:${SCALE_COLORS[level]}">${fmt(score)}</td>`;
      }).join('');
      return `<tr><th scope="row">${E(g.name)}</th>${cells}<td class="st-heat-n">${g.list.length}</td></tr>`;
    }).join('');
    return `<div class="st-heat-scroll"><table class="st-heat-table"><thead><tr><th scope="col">小組</th>${head}<th scope="col">人數</th></tr></thead><tbody>${body}</tbody></table></div>
      <p class="st-note">各組平均分數（滿分 ${k - 1}），顏色越深越熟。</p>`;
  }
  const field = spec.fields[0];
  const colors = scaleColors(field.options.length);
  const legend = `<div class="st-legend">${field.options.map((o, i) => `<span><i style="background:${colors[i]}"></i>${E(o)}</span>`).join('')}</div>`;
  const rows = groups.map((g) => {
    const { counts, n } = countChoice(field, answersOf(g.list, qid));
    const segs = counts.map((c, i) => (c && n ? `<span class="st-seg${darkSeg(colors[i]) ? ' is-dark' : ''}" style="width:${pct(c, n).toFixed(1)}%;background:${colors[i]}">${c}</span>` : '')).join('');
    return `<div class="st-srow"><span class="st-label">${E(g.name)}</span><span class="st-stack">${segs || '<span class="st-seg is-empty"></span>'}</span><span class="st-num">${n} 人</span></div>`;
  }).join('');
  return `${legend}<div class="st-scale st-groups">${rows}</div>`;
}
