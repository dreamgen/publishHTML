// 字幕工具的純邏輯：解析歌詞／SRT／LRC、計算每句結束時間、匯出 SRT／LRC／ASS（KTV）
// 不碰 DOM，瀏覽器與 Node 測試共用（test/subtitle.test.mjs）
//
// 歌詞稿 script：{ text, sec }[] ＋ sections：{ name, auto }[]；每句只有一份
// 一句字幕（依演唱順序，重複的段落各有一份）：
//   { text, src: 對應歌詞稿第幾句|null, start: 秒|null, end: 秒|null, words?: { 第幾字的邊界: 秒 } }
//   end   = 使用者設定的結束時間（「這句後要留空」）；null = 接續到下一句，最後一句留到播完
//   words = KTV 微調過的邊界：key k 是第 k 個字的開始（k = 字數時是整句唱完），沒列到的平均分配

export const MIN_GAP = 0.1;      // 相鄰兩句開始時間至少相差（秒）
export const LONG_LINE = 10;     // 一句停留超過這個秒數，微調時提醒是不是要留空（不會自動改）
export const JOIN_GAP = 0.5;     // 匯入字幕檔時，短於這個秒數的空隙直接接上
export const WORD_STEP = 0.05;   // KTV 逐字微調每次的秒數，也是一個字最短的長度
export const TAP_DELAY = 0.15;   // 人聽到再按的平均延遲（秒），對時會自動往前修

const round = (n) => Math.round(n * 1000) / 1000;
const pad = (n, w = 2) => String(n).padStart(w, '0');
const newLine = (text, start = null, end = null) => ({ text, start, end });

// ---------- 解析 ----------
// 去掉不可見字元、統一換行
const clean = (t) => String(t ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[\u200B\u2060]/g, '');

const BREAK = /^(?:間奏|前奏|尾奏|intro|interlude|solo|outro)\b|^(?:間奏|前奏|尾奏)/i;

/**
 * 純文字歌詞 → { script, sections }。空行分段；[副歌]、(副歌) 這類整行標記當段落名稱，間奏標記只分段。
 * 每句之間都空一行的歌詞（網頁複製常見）改成連續兩個空行才分段。
 */
export function parseScript(text) {
  const rows = clean(text).split('\n').map((s) => s.trim());
  const build = (minBlank) => {
    const script = [];
    const sections = [];
    let blank = 0;
    let name = null; // 等著給下一段用的名稱
    let fresh = true;
    for (const s of rows) {
      if (!s) { blank++; continue; }
      const m = /^\[([^\]]*)\]$/.exec(s) || /^[（(]([^）)]*)[）)]$/.exec(s);
      if (m) { fresh = true; name = m[1].trim() && !BREAK.test(m[1].trim()) ? m[1].trim() : null; blank = 0; continue; }
      if (blank >= minBlank) fresh = true;
      blank = 0;
      if (fresh) { sections.push({ name: name || '', auto: !name }); fresh = false; name = null; }
      script.push({ text: s, sec: sections.length - 1 });
    }
    return { script, sections };
  };
  let out = build(1);
  if (out.sections.length >= 4 && out.sections.length === out.script.length && out.sections.every((x) => x.auto)) out = build(2);
  const seen = {};
  out.sections.forEach((x, i) => {
    if (x.auto) x.name = `第 ${i + 1} 段`;
    else { seen[x.name] = (seen[x.name] || 0) + 1; if (seen[x.name] > 1) x.name += ` ${seen[x.name]}`; }
  });
  return out;
}

/** 歌詞稿還原成文字（回到步驟 1 時用） */
export function scriptText({ script, sections }) {
  let sec = -1;
  return script.map((l) => {
    if (l.sec === sec) return l.text;
    const head = sections[l.sec] && !sections[l.sec].auto ? `[${sections[l.sec].name}]\n` : '';
    const gap = sec < 0 ? '' : '\n';
    sec = l.sec;
    return gap + head + l.text;
  }).join('\n');
}

/** 純文字歌詞 → 每行一句；空行與整行標記略過 */
export const parseLyrics = (text) => parseScript(text).script.map((l) => newLine(l.text));

/** 由已有時間的字幕反推歌詞稿（匯入字幕檔、舊版進度）：一句對一句，不分段 */
export function scriptFrom(lines) {
  return { script: lines.map((l) => ({ text: l.text, sec: 0 })), sections: lines.length ? [{ name: '第 1 段', auto: true }] : [] };
}

/** 每個段落在演唱順序中的標題：回 { 第幾句: '副歌　第 2 次' }；只有一段又沒重複時不標 */
export function headings(lines, { script, sections }) {
  const marks = [];
  let sec = -1;
  let src = -1;
  lines.forEach((l, i) => {
    if (l.src === null || l.src === undefined || !script[l.src]) return;
    const s = script[l.src].sec;
    if (s !== sec || l.src <= src) marks.push([i, s]);
    sec = s;
    src = l.src;
  });
  const total = {};
  for (const [, s] of marks) total[s] = (total[s] || 0) + 1;
  if (marks.length < 2) return {};
  const nth = {};
  return Object.fromEntries(marks.map(([i, s]) => {
    nth[s] = (nth[s] || 0) + 1;
    return [i, sections[s].name + (total[s] > 1 ? `　第 ${nth[s]} 次` : '')];
  }));
}

/** 匯入的字幕：幾乎連著的句子直接接上，不當成留空 */
const joinClose = (lines) => lines.map((l, i) => {
  const next = lines[i + 1];
  return l.end !== null && next && next.start - l.end < JOIN_GAP ? { ...l, end: null } : l;
});

const srtTime = (s) => {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(s.trim());
  return m ? round(+m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0') / 1000) : null;
};

export function parseSrt(text) {
  const out = [];
  for (const block of clean(text).trim().split(/\n[ \t]*\n+/)) {
    const rows = block.split('\n');
    const at = rows.findIndex((r) => r.includes('-->'));
    if (at < 0) continue;
    const [a, b] = rows[at].split('-->');
    const start = srtTime(a);
    const end = srtTime((b || '').trim().split(/\s+/)[0]);
    const body = rows.slice(at + 1).map((r) => r.replace(/<[^>]+>/g, '').trim()).filter(Boolean).join(' ');
    if (start === null || !body) continue;
    out.push(newLine(body, start, end !== null && end > start ? end : null));
  }
  return joinClose(sortTimed(out));
}

export function parseLrc(text) {
  const out = [];
  const marks = []; // 只有時間、沒有歌詞的行 = 前一句在這裡結束
  for (const raw of clean(text).split('\n')) {
    const times = [...raw.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!times.length) continue;
    const body = raw.replace(/\[[^\]]*\]/g, '').replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
    for (const m of times) {
      const t = round(+m[1] * 60 + +m[2] + (m[3] ? +m[3].padEnd(3, '0') / 1000 : 0));
      if (body) out.push(newLine(body, t)); else marks.push(t);
    }
  }
  sortTimed(out);
  for (const t of marks) {
    let prev = null;
    let next = null;
    for (const l of out) { if (l.start < t) prev = l; else { next = l; break; } }
    if (prev && prev.end === null && (!next || next.start >= t)) prev.end = t;
  }
  return out;
}

const sortTimed = (a) => a.sort((x, y) => x.start - y.start);

/** 依內容判斷是 SRT、LRC 還是純文字 */
export function parseAny(text) {
  const t = clean(text);
  if (/\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(t)) return { kind: 'srt', lines: parseSrt(t) };
  if (/^\s*\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/m.test(t)) return { kind: 'lrc', lines: parseLrc(t) };
  return { kind: 'text', lines: parseLyrics(t) };
}

// ---------- 時間 ----------
const isCjk = (c) => /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]|[\ud840-\ud87f][\udc00-\udfff]/.test(c);

/** 估計唱完一句要幾秒（設定留空的預設值；沒有歌曲時的最後一句） */
export function singSeconds(text) {
  const units = tokens(text).reduce((n, t) => n + t.weight, 0);
  return Math.min(6, Math.max(3, units * 0.5 + 0.5));
}

/** 這一句最晚可以顯示到哪裡：下一句開始，或整首歌播完 */
function capOf(lines, i, duration = 0) {
  for (let j = i + 1; j < lines.length; j++) if (lines[j].start !== null) return Math.max(lines[i].start + 0.05, lines[j].start);
  return Math.max(lines[i].start + 0.05, duration > 0 ? duration : lines[i].end ?? lines[i].start + singSeconds(lines[i].text));
}

/** 每句的顯示結束時間：接續到下一句，除非設定了留空。未對時的句子回 null */
export function endTimes(lines, duration = 0) {
  return lines.map((l, i) => {
    if (l.start === null) return null;
    const cap = capOf(lines, i, duration);
    return round(l.end !== null && l.end > l.start ? Math.min(l.end, cap) : cap);
  });
}

/** 某句之後的空白秒數（字幕已消失、下一句還沒開始）；沒有就回 0 */
export function gapAfter(lines, i, duration = 0) {
  const ends = endTimes(lines, duration);
  if (ends[i] === null || i + 1 >= lines.length || lines[i + 1].start === null) return 0;
  return round(Math.max(0, lines[i + 1].start - ends[i]));
}

/** 調整某句的開始時間；不會越過前後句 */
export function setStart(lines, i, t, duration = 0) {
  let lo = 0;
  let hi = duration > 0 ? duration : Infinity;
  for (let j = i - 1; j >= 0; j--) if (lines[j].start !== null) { lo = lines[j].start + MIN_GAP; break; }
  for (let j = i + 1; j < lines.length; j++) if (lines[j].start !== null) { hi = lines[j].start - MIN_GAP; break; }
  const v = round(Math.max(lo, Math.min(hi, t)));
  if (hi < lo) return lines;
  return lines.map((l, k) => {
    if (k === i) return { ...l, start: v, end: l.end !== null && l.end <= v ? null : l.end };
    return k < i && l.end !== null && l.end >= v ? { ...l, end: null } : l; // 前一句的留空被蓋過就接上
  });
}

/** 設定某句的結束時間（後面留空）；調到碰到下一句或歌曲結尾，就變回接續 */
export function setEnd(lines, i, t, duration = 0) {
  if (lines[i].start === null) return lines;
  const v = round(Math.max(lines[i].start + 0.2, t));
  const last = !lines.slice(i + 1).some((l) => l.start !== null);
  const open = last && !(duration > 0); // 沒有歌曲長度的最後一句：沒有上限
  return lines.map((l, k) => (k === i ? { ...l, end: !open && v >= capOf(lines, i, duration) - 0.001 ? null : v } : l));
}

/** 按「這句後要留空」時的預設結束時間：播放位置在這句裡就用它，否則依字數估計 */
export function defaultEnd(lines, i, now, duration = 0) {
  const { start, text } = lines[i];
  const cap = capOf(lines, i, duration);
  if (now > start + 0.3 && now < cap - 0.1) return round(now);
  return round(Math.max(start + (cap - start) / 2, Math.min(start + singSeconds(text), cap - 1)));
}

/** 全部一起提早／延後；第一句不會早於 0（整體少移一點，保持相對時間） */
export function shiftAll(lines, delta) {
  const first = lines.find((l) => l.start !== null);
  if (!first) return lines;
  const d = Math.max(delta, -first.start);
  const mv = (v) => (v === null ? null : round(v + d));
  return lines.map((l) => ({ ...l, start: mv(l.start), end: mv(l.end), ...(l.words ? { words: Object.fromEntries(Object.entries(l.words).map(([k, v]) => [k, mv(v)])) } : {}) }));
}

/** 目前時間落在哪一句；沒有就回 -1 */
export function activeIndex(lines, ends, t) {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].start !== null && t >= lines[i].start) return t < ends[i] ? i : -1;
  }
  return -1;
}

export const untimed = (lines) => lines.filter((l) => l.start === null).length;

// ---------- KTV 逐字 ----------
/** 拆成逐字單位：中日文一字一單位，英數以單字為單位；空白與標點併入前一單位，不佔時間 */
export function tokens(text) {
  const out = [];
  let lead = '';
  for (const m of String(text).matchAll(/[A-Za-z0-9\u00c0-\u024f'’-]+|[\s\S]/gu)) {
    const s = m[0];
    const word = /^[A-Za-z0-9\u00c0-\u024f]/.test(s);
    if (word || isCjk(s) || /[\p{L}\p{N}]/u.test(s)) {
      out.push({ text: lead + s, weight: word ? Math.max(1, Math.round(s.length / 3)) : 1 });
      lead = '';
    } else if (out.length) out[out.length - 1].text += s;
    else lead += s;
  }
  if (!out.length && lead) out.push({ text: lead, weight: 1 });
  return out;
}

/**
 * 每個字的邊界時間（長度 = 字數 + 1）。微調過的邊界照設定，其餘在兩個邊界之間平均分配。
 * 超出這一句、或前後順序不對的設定略過（例如之後又改了句子的時間）。
 */
export function wordTimes(line, end) {
  const toks = tokens(line.text);
  const n = toks.length;
  const sum = [0];
  toks.forEach((t) => sum.push(sum[sum.length - 1] + t.weight));
  const pins = [[0, line.start]];
  const own = Object.entries(line.words || {}).map(([k, v]) => [+k, v]).filter(([k]) => k > 0 && k <= n).sort((a, b) => a[0] - b[0]);
  for (const [k, v] of own) if (v > pins[pins.length - 1][1] && (k === n ? v <= end : v < end)) pins.push([k, v]);
  if (pins[pins.length - 1][0] !== n) pins.push([n, end]);
  const out = [];
  for (let p = 0; p + 1 < pins.length; p++) {
    const [a, ta] = pins[p];
    const [b, tb] = pins[p + 1];
    for (let k = a; k < b; k++) out[k] = ta + ((tb - ta) * (sum[k] - sum[a])) / (sum[b] - sum[a]);
  }
  out[n] = pins[pins.length - 1][1];
  return out;
}

/** 移動第 k 個邊界（1 = 第二個字的開始，字數 = 整句唱完）；前後的字至少保留 WORD_STEP。
 *  hold：調的是第 k 個字的長度，連同它的開始一起固定，之後調別的字不會跟著變 */
export function moveWord(line, end, k, delta, hold = false) {
  const b = wordTimes(line, end);
  const n = b.length - 1;
  if (k < 1 || k > n) return line;
  const keys = Object.keys(line.words || {}).map(Number).filter((x) => x > 0 && x <= n && Math.abs(line.words[x] - b[x]) < 0.0005);
  if (hold && k > 1 && !keys.includes(k - 1)) keys.push(k - 1);
  const lo = Math.max(0, ...keys.filter((x) => x < k));
  const hi = Math.min(n, ...keys.filter((x) => x > k));
  const min = b[lo] + WORD_STEP * (k - lo);
  const max = k === n ? end : b[hi] - WORD_STEP * (hi - k);
  if (max < min) return line;
  const v = round(Math.max(min, Math.min(max, b[k] + delta)));
  const words = Object.fromEntries(keys.map((x) => [x, round(b[x])]));
  return { ...line, words: { ...words, [k]: v } };
}

/**
 * 校準：把第 k 個字（1 起算是第二個字）的開始指定在 t。以這次指定的為準，
 * 前後順序衝突的舊設定會清掉，其餘沒固定的字重新平均。t 不在這一句裡就原樣回傳。
 */
export function pinWord(line, end, k, t) {
  const n = tokens(line.text).length;
  const v = round(t);
  if (k < 1 || k >= n || v < line.start + WORD_STEP * k || v > end - WORD_STEP * (n - k)) return line;
  const keep = Object.entries(line.words || {}).filter(([x, w]) => {
    const d = +x - k;
    return +x > 0 && +x <= n && d !== 0 && (d < 0 ? w <= v + WORD_STEP * d + 0.0005 : w >= v + WORD_STEP * d - 0.0005);
  });
  return { ...line, words: { ...Object.fromEntries(keep), [k]: v } };
}

/** 改歌詞文字；字數變了，逐字微調就對不上，要清掉 */
export function setText(line, text) {
  const next = { ...line, text };
  if (next.words && tokens(text).length !== tokens(line.text).length) { delete next.words; delete next.tuned; }
  return next;
}

// ---------- 匯出 ----------
export function srtStamp(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}
const cs = (sec) => Math.max(0, Math.round(sec * 100));
const lrcStamp = (sec) => { const c = cs(sec); return `[${pad(Math.floor(c / 6000))}:${pad(Math.floor(c / 100) % 60)}.${pad(c % 100)}]`; };
const assStamp = (sec) => { const c = cs(sec); return `${Math.floor(c / 360000)}:${pad(Math.floor(c / 6000) % 60)}:${pad(Math.floor(c / 100) % 60)}.${pad(c % 100)}`; };

// 畫面用：1:23.4
export function clock(sec, tenth = true) {
  if (sec === null || !Number.isFinite(sec)) return '--:--';
  const d = Math.max(0, tenth ? Math.round(sec * 10) : Math.floor(sec) * 10);
  return `${Math.floor(d / 600)}:${pad(Math.floor(d / 10) % 60)}${tenth ? '.' + (d % 10) : ''}`;
}

const timed = (lines, duration) => {
  const ends = endTimes(lines, duration);
  return lines.map((l, i) => ({ text: l.text.replace(/\s+/g, ' ').trim(), start: l.start, end: ends[i], words: l.words }))
    .filter((l) => l.start !== null && l.text);
};

export function toSrt(lines, duration = 0) {
  return timed(lines, duration).map((l, i) => `${i + 1}\n${srtStamp(l.start)} --> ${srtStamp(l.end)}\n${l.text}\n`).join('\n');
}

export function toLrc(lines, duration = 0, title = '') {
  const L = timed(lines, duration);
  const out = title ? [`[ti:${title.replace(/[[\]\n]/g, ' ').trim()}]`] : [];
  L.forEach((l, i) => {
    out.push(lrcStamp(l.start) + l.text);
    const next = L[i + 1];
    if (!next || next.start - l.end > 0.5) out.push(lrcStamp(l.end)); // 留空：放一行空白讓歌詞消失
  });
  return out.join('\n') + '\n';
}

const assText = (s) => s.replace(/\\/g, '＼').replace(/\{/g, '｛').replace(/\}/g, '｝');

/** KTV 逐字變色字幕（ASS \kf）。沒微調過的字平均分配 */
export function toAss(lines, duration = 0, title = '') {
  const head = [
    '[Script Info]', `Title: ${title.replace(/\s+/g, ' ').trim() || 'KTV'}`, 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080',
    'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // 已唱（Primary）青綠、未唱（Secondary）白、黑框；顏色是 &HAABBGGRR
    'Style: KTV,Noto Sans TC,84,&H00CCD67F,&H00FFFFFF,&H00101010,&H80000000,-1,0,0,0,100,100,2,0,1,6,2,2,80,80,80,1', '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const ev = timed(lines, duration).map((l) => {
    const toks = tokens(l.text);
    const at = wordTimes(l, l.end);
    let used = 0;
    const body = toks.map((t, k) => {
      const upto = cs(at[k + 1]) - cs(l.start); // 用累計值取整，逐字加總不會累積誤差
      const kf = upto - used;
      used = upto;
      return `{\\kf${kf}}${assText(t.text)}`;
    }).join('');
    return `Dialogue: 0,${assStamp(l.start)},${assStamp(l.end)},KTV,,0,0,0,,${body}`;
  });
  return [...head, ...ev].join('\n') + '\n';
}

/** 下載檔名：去掉副檔名與檔案系統不允許的字元 */
export function baseName(name) {
  return String(name || '').replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim() || '字幕';
}
