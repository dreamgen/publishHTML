// 請人校對的純邏輯：套用修改、把多人的修改整理成要決定的項目、文字差異
// 不碰 DOM，校對頁、字幕工具與 Node 測試共用（test/proof.test.mjs）
//
// 修改 edits：{ [句子 id]: { text?, start?, end?: 秒|null, note? } }，只有動過的欄位；end = null 表示接到下一句
import * as S from './subtitle-core.js';

const round = (n) => Math.round(n * 1000) / 1000;
export const sameValue = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.005 : a === b);
const hasSrc = (l) => l.src !== null && l.src !== undefined && !l.own;

/** 套用修改。改字時其他重複的同一句一起改；全部時間先放好再整理順序，相鄰幾句一起移動也不會互相卡住 */
export function applyEdits(lines, edits, duration = 0) {
  let out = lines;
  for (const l of lines) {
    const e = l.id && edits[l.id];
    if (!e || e.text === undefined) continue;
    out = out.map((x) => (x.id === l.id || (hasSrc(l) && hasSrc(x) && x.src === l.src) ? S.setText(x, e.text) : x));
  }
  let touched = false;
  out = out.map((l) => {
    const e = l.id && edits[l.id];
    if (!e || l.start === null || (e.start === undefined && e.end === undefined)) return l;
    touched = true;
    return { ...l, ...(e.start !== undefined ? { start: round(e.start) } : {}), ...(e.end !== undefined ? { end: e.end === null ? null : round(e.end) } : {}) };
  });
  if (!touched) return out;
  let prev = null;
  out = out.map((l) => {
    if (l.start === null) return l;
    let start = prev === null ? l.start : Math.max(l.start, round(prev + S.MIN_GAP));
    if (duration > 0) start = Math.min(start, duration);
    prev = start;
    return start === l.start ? l : { ...l, start };
  });
  // 結束時間碰到下一句（或歌曲結尾）、早於開始，就改回接續
  return out.map((l, i) => {
    if (l.start === null || l.end === null) return l;
    const next = out.slice(i + 1).find((x) => x.start !== null);
    const cap = next ? next.start : duration > 0 ? duration : Infinity;
    return l.end >= cap - 0.001 || l.end <= l.start + 0.05 ? { ...l, end: null } : l;
  });
}

/** 前後相同的部分去掉，只留中間不同的字：回 [前, 原來, 改成, 後] */
export function diffText(a, b) {
  const A = Array.from(a);
  const B = Array.from(b);
  let i = 0;
  while (i < A.length && i < B.length && A[i] === B[i]) i++;
  let j = 0;
  while (j < A.length - i && j < B.length - i && A[A.length - 1 - j] === B[B.length - 1 - j]) j++;
  return [A.slice(0, i).join(''), A.slice(i, A.length - j).join(''), B.slice(i, B.length - j).join(''), A.slice(A.length - j).join('')];
}

const KINDS = ['text', 'start', 'end'];

/**
 * 整理成要決定的項目。
 * base：建立連結當時的句子；lines：現在的字幕；reviews：[{id,name,edits:[]}]；done：處理過的 { 'key|值': 1 }
 * 回 [{ key, kind, id, index, base, now, mine（送出校對後自己也改過）, options: [{ value, names }] }]
 *   kind 'note'：留言，value 是內容；kind 'gone'：那一句已經不在字幕裡
 */
export function reviewItems(base, lines, reviews, done = {}) {
  const at = new Map(lines.map((l, i) => [l.id, i]).filter(([id]) => id));
  const was = new Map(base.map((l) => [l.id, l]));
  const order = new Map(base.map((l, i) => [l.id, i]));
  const items = new Map();
  const add = (key, make, value, name) => {
    if (done[doneKey(key, value)]) return;
    const it = items.get(key) || make();
    items.set(key, it);
    const o = it.options.find((x) => sameValue(x.value, value));
    if (!o) it.options.push({ value, names: [name] });
    else if (!o.names.includes(name)) o.names.push(name);
  };
  for (const r of reviews) {
    for (const e of r.edits) {
      const b = was.get(e.id);
      if (!b) continue;
      const index = at.has(e.id) ? at.get(e.id) : -1;
      const l = index >= 0 ? lines[index] : null;
      for (const kind of KINDS) {
        if (e[kind] === undefined) continue;
        if (!l || l.start === null) {
          add(`gone:${kind}:${e.id}`, () => ({ kind: 'gone', field: kind, id: e.id, index: -1, base: b[kind], text: b.text, options: [] }), e[kind], r.name);
          continue;
        }
        if (sameValue(l[kind], e[kind])) continue; // 已經是這個內容
        const key = kind === 'text' && hasSrc(l) ? `text:s${l.src}` : `${kind}:${e.id}`;
        add(key, () => ({ kind, id: e.id, index, base: b[kind], now: l[kind], mine: !sameValue(l[kind], b[kind]), options: [] }), e[kind], r.name);
      }
      if (e.note) add(`note:${r.id}:${e.id}`, () => ({ kind: 'note', id: e.id, index, text: b.text, options: [] }), e.note, r.name);
    }
  }
  const rank = (x) => (order.get(x.id) ?? 0) * 10 + ['text', 'start', 'end', 'note', 'gone'].indexOf(x.kind);
  return [...items].map(([key, it]) => ({ key, ...it })).sort((a, b) => rank(a) - rank(b));
}
export const doneKey = (key, value) => `${key}|${typeof value === 'number' ? value.toFixed(2) : value}`;

/** 沒有衝突：只有一種改法，自己也沒改過 */
export const isClear = (it) => KINDS.includes(it.kind) && it.options.length === 1 && !it.mine;

/** 把決定變成 { edits, done }。picks：{ key: 第幾個選項（0 = 不用改／知道了，1 起算是第幾種改法） } */
export function decide(items, picks) {
  const edits = {};
  const done = {};
  let adopted = 0;
  for (const it of items) {
    const p = picks[it.key];
    if (p === undefined) continue;
    for (const o of it.options) done[doneKey(it.key, o.value)] = 1;
    if (p < 1 || !KINDS.includes(it.kind)) continue;
    edits[it.id] = { ...edits[it.id], [it.kind]: it.options[p - 1].value };
    adopted++;
  }
  return { edits, done, adopted };
}

/** 每位校對者改了幾句、留言幾則 */
export function people(reviews) {
  return reviews.map((r) => ({
    name: r.name,
    edits: r.edits.filter((e) => KINDS.some((k) => e[k] !== undefined)).length,
    notes: r.edits.filter((e) => e.note).length,
  }));
}
export function peopleText(reviews) {
  return people(reviews).map((p) => (p.edits || p.notes
    ? `${p.name}${p.edits ? `改了 ${p.edits} 句` : ''}${p.edits && p.notes ? '、' : ''}${p.notes ? `留言 ${p.notes} 則` : ''}`
    : `${p.name}看過了，沒有要改`)).join('；') + '。';
}
