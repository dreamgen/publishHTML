// 字幕工具的純邏輯：解析歌詞／SRT／LRC、計算每句結束時間、匯出 SRT／LRC／ASS（KTV）
// 不碰 DOM，瀏覽器與 Node 測試共用（test/subtitle.test.mjs）
//
// 一句字幕：{ text, start: 秒|null, end: 秒|null, hold: bool }
//   end  = 使用者明確標的結束時間（按「這句唱完了」）；null = 自動推算
//   hold = true 時，不管間奏多長都顯示到下一句開始

export const MIN_GAP = 0.1;      // 相鄰兩句開始時間至少相差（秒）
export const LONG_GAP = 6;       // 距離下一句超過這個秒數，才視為有間奏、讓字幕先消失
export const TAP_DELAY = 0.15;   // 人聽到再按的平均延遲（秒），對時會自動往前修

const round = (n) => Math.round(n * 1000) / 1000;
const pad = (n, w = 2) => String(n).padStart(w, '0');
const newLine = (text, start = null, end = null) => ({ text, start, end, hold: false });

// ---------- 解析 ----------
// 去掉不可見字元、統一換行
const clean = (t) => String(t ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[\u200B\u2060]/g, '');

/** 純文字歌詞 → 每行一句；空行與 [主歌]、(間奏) 這類整行標記略過 */
export function parseLyrics(text) {
  return clean(text).split('\n').map((s) => s.trim())
    .filter((s) => s && !/^\[[^\]]*\]$/.test(s) && !/^[（(][^）)]*[）)]$/.test(s))
    .map((s) => newLine(s));
}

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
  return sortTimed(out);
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

/** 估計唱完一句要幾秒（只用在間奏前與最後一句） */
export function singSeconds(text) {
  const units = tokens(text).reduce((n, t) => n + t.weight, 0);
  return Math.min(LONG_GAP, Math.max(3, units * 0.5 + 0.5));
}

/** 每句的顯示結束時間。未對時的句子回 null */
export function endTimes(lines, duration = 0) {
  const limit = duration > 0 ? duration : Infinity;
  return lines.map((l, i) => {
    if (l.start === null) return null;
    let next = null;
    for (let j = i + 1; j < lines.length; j++) if (lines[j].start !== null) { next = lines[j].start; break; }
    const cap = Math.max(l.start + 0.05, next !== null ? next : limit);
    let end;
    if (l.hold) end = Number.isFinite(cap) ? cap : l.start + singSeconds(l.text);
    else if (l.end !== null && l.end > l.start) end = l.end;
    else if (next !== null && next - l.start <= LONG_GAP) end = next;
    else end = l.start + singSeconds(l.text);
    return round(Math.min(end, cap));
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
  return lines.map((l, k) => (k === i ? { ...l, start: v, end: l.end !== null && l.end <= v ? null : l.end } : l));
}

/** 全部一起提早／延後；第一句不會早於 0（整體少移一點，保持相對時間） */
export function shiftAll(lines, delta) {
  const first = lines.find((l) => l.start !== null);
  if (!first) return lines;
  const d = Math.max(delta, -first.start);
  const mv = (v) => (v === null ? null : round(v + d));
  return lines.map((l) => ({ ...l, start: mv(l.start), end: mv(l.end) }));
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

/** 目前時間在這一句唱到的比例（0–1），依字數平均分配 */
export function sungRatio(start, end, t) {
  return end > start ? Math.max(0, Math.min(1, (t - start) / (end - start))) : 0;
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
  return lines.map((l, i) => ({ text: l.text.replace(/\s+/g, ' ').trim(), start: l.start, end: ends[i] }))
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
    if (!next || next.start - l.end > 0.5) out.push(lrcStamp(l.end)); // 間奏：放一行空白讓歌詞消失
  });
  return out.join('\n') + '\n';
}

const assText = (s) => s.replace(/\\/g, '＼').replace(/\{/g, '｛').replace(/\}/g, '｝');

/** KTV 逐字變色字幕（ASS \kf）。一句內依字數平均分配時間 */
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
    const total = cs(l.end) - cs(l.start);
    const sum = toks.reduce((n, t) => n + t.weight, 0);
    let acc = 0;
    let used = 0;
    const body = toks.map((t) => {
      acc += t.weight;
      const upto = Math.round((total * acc) / sum); // 用累計值取整，逐字加總剛好等於整句
      const k = upto - used;
      used = upto;
      return `{\\kf${k}}${assText(t.text)}`;
    }).join('');
    return `Dialogue: 0,${assStamp(l.start)},${assStamp(l.end)},KTV,,0,0,0,,${body}`;
  });
  return [...head, ...ev].join('\n') + '\n';
}

/** 下載檔名：去掉副檔名與檔案系統不允許的字元 */
export function baseName(name) {
  return String(name || '').replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim() || '字幕';
}
