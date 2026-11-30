// 前後端共用純邏輯模組（零外部依賴，Worker、Node 測試與瀏覽器皆可直接匯入）
// 日期區間顯示、台灣時間 M/D、自動邀請文字、多日流程表解析（合約 §4）

const WD = '日一二三四五六';
const LINE_RE = /^(\d{1,2}):(\d{2})\s*[-–~～至到]\s*(\d{1,2}):(\d{2})\s+(.+)$/;
const EDGE_RE = /^[\s\p{P}]+|[\s\p{P}]+$/gu;
// 有年份時「2026/11/20」「2026-11-20」「2026年11月20日」；沒年份只認「11/20」「11月20日」（避免把「1.5 公里」當日期）
const DATE_HEAD_RE = /^(?:(\d{4})\s*[/\-.年]\s*(\d{1,2})\s*[/\-.月]\s*(\d{1,2})|(\d{1,2})\s*\/\s*(\d{1,2})|(\d{1,2})\s*月\s*(\d{1,2}))\s*日?(?![\d:./])(.{0,30})$/;
const DAY_HEAD_RE = /^(?:day\s*(\d{1,2})|d(\d{1,2})|第\s*([一二三四五六七八九十\d]{1,3})\s*[天日])(?![\d:])(.{0,30})$/i;
const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

export const clip = (s, n) => Array.from(String(s ?? '')).slice(0, n).join('');

/** 判斷字串是否為合法的「YYYY-MM-DD」日期 */
export function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 單日「2026/11/20」；多日「2026/11/20–11/22」（跨年時兩端都寫年份） */
export function dateRangeText(b) {
  const s = b && b.date;
  if (!s) return '';
  const e = b.end_date && b.end_date > s ? b.end_date : null;
  const f = (d) => d.replace(/-/g, '/');
  if (!e) return f(s);
  return e.slice(0, 4) === s.slice(0, 4)
    ? `${f(s)}–${Number(e.slice(5, 7))}/${Number(e.slice(8, 10))}`
    : `${f(s)}–${f(e)}`;
}

/** 「第2天 11/21（六）」；沒有日期只回「第2天」 */
export function dayLabel(day, date) {
  const d = date ? new Date(`${date}T00:00:00Z`) : null;
  return [`第${day}天`, d ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WD[d.getUTCDay()]}）` : '']
    .filter(Boolean)
    .join(' ');
}

/** 今天（使用者本地日期）YYYY-MM-DD */
export function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 依天分組：[{ day, date, label, today, items }]；單日活動回一組（day 0、label 空字串） */
export function groupByDay(segments) {
  const out = [];
  const today = todayStr();
  for (const s of segments || []) {
    const key = s.day || 0;
    let g = out.find((x) => x.day === key);
    if (!g) {
      g = { day: key, date: s.date || null, label: key ? dayLabel(key, s.date) : '', today: !!s.date && s.date === today, items: [] };
      out.push(g);
    }
    g.items.push(s);
  }
  return out;
}

/** 台灣時間（UTC+8）的 M/D；開放截止日以台灣日期顯示，避免瀏覽器送來的 UTC 時間差一天 */
export function taipeiMD(iso) {
  const ms = Date.parse(iso);
  if (isNaN(ms)) return '';
  const d = new Date(ms + 8 * 3600000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/** 自動產生的邀請文字；空欄位省略、不留多餘符號 */
export function inviteAuto(cfg) {
  const b = (cfg && cfg.basic) || {};
  const name = b.name || '';
  const where = [dateRangeText(b), b.location || ''].filter(Boolean).join(' ');
  const until = cfg && cfg.upload && cfg.upload.closes_at ? taipeiMD(cfg.upload.closes_at) : '';
  const tail = [where, until ? `開放至 ${until}` : ''].filter(Boolean).join('・');
  const head = `邀請你上傳【${name}】拍到的照片，我們會一起做成回顧 MV。`;
  return { title: name, message: tail ? `${head}${tail}` : head };
}

function cnToInt(s) {
  if (/^\d+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  const m = /^(?:([一二三四五六七八九])?十)?([一二三四五六七八九])?$/.exec(s);
  if (!m) return NaN;
  return (s.includes('十') ? (m[1] ? CN_NUM[m[1]] : 1) * 10 : 0) + (m[2] ? CN_NUM[m[2]] : 0);
}

/** 判斷一行是不是日期標題；是的話回 { date: 'YYYY-MM-DD'|null, n: 第幾天|null } */
export function parseDayHeader(line, startDate) {
  const t = String(line || '').trim().replace(/^[#*\s【\[（(]+/, '').replace(/[】\]）)]/, ' ').trim();
  if (!t || LINE_RE.test(t)) return null;
  let m = DATE_HEAD_RE.exec(t);
  if (m) {
    const mo = Number(m[2] || m[4] || m[6]);
    const da = Number(m[3] || m[5] || m[7]);
    if (mo < 1 || mo > 12 || da < 1 || da > 31) return null;
    let y = m[1] ? Number(m[1]) : startDate ? Number(startDate.slice(0, 4)) : new Date().getUTCFullYear();
    const mk = (yy) => `${yy}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    // 沒寫年份、而月份比開始日期早很多（例如 12/31 → 1/1 跨年）：算下一年
    if (!m[1] && startDate && mk(y) < addDays(startDate, -180)) y += 1;
    const date = mk(y);
    return isValidDate(date) ? { date, n: null } : null;
  }
  m = DAY_HEAD_RE.exec(t);
  if (m) {
    const n = m[1] ? Number(m[1]) : m[2] ? Number(m[2]) : cnToInt(m[3]);
    if (!Number.isInteger(n) || n < 1 || n > 60) return null;
    return { date: startDate ? addDays(startDate, n - 1) : null, n };
  }
  return null;
}

/**
 * 解析流程表，回傳 { segments:[{start,end,name,title,day,date}], ignored:[行], multi }
 * 單日活動 day、date 為 null、name＝title；兩天以上自動加上「第N天・」。
 */
export function parseScheduleDetailed(text, startDate = null) {
  const blocks = []; // [{ n, date, items: [] }]
  const ignored = [];
  let cur = null;
  const lines = String(text || '').split(/\r\n|\r|\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const hd = parseDayHeader(line, startDate);
    if (hd) {
      const n = hd.n || (cur && cur.items.length ? cur.n + 1 : cur ? cur.n : 1);
      const date = hd.date || (startDate ? addDays(startDate, n - 1) : null);
      if (cur && !cur.items.length) { cur.n = n; cur.date = date; } // 連續標題或標題前沒有環節：沿用同一天
      else { cur = { n, date, items: [] }; blocks.push(cur); }
      continue;
    }
    const m = LINE_RE.exec(line);
    if (!m) { ignored.push(line); continue; }
    if (!cur) { cur = { n: 1, date: startDate, items: [] }; blocks.push(cur); }
    const pad = (h, mi) => `${h.padStart(2, '0')}:${mi}`;
    const title = clip(m[5].replace(EDGE_RE, ''), 20);
    if (title) cur.items.push({ start: pad(m[1], m[2]), end: pad(m[3], m[4]), title, line });
    else ignored.push(line);
  }
  const used = blocks.filter((b) => b.items.length);
  const multi = used.length >= 2;
  const segments = [];
  const seen = new Set();
  for (const b of used) {
    for (const it of b.items) {
      const name = multi ? `第${b.n}天・${it.title}` : it.title;
      if (seen.has(name)) { ignored.push(it.line); continue; }
      seen.add(name);
      segments.push({
        start: it.start,
        end: it.end,
        name,
        title: it.title,
        day: multi ? b.n : null,
        date: multi ? b.date : null,
      });
    }
  }
  return { segments, ignored, multi };
}

/** 回傳環節陣列 [{start, end, name, title, day, date}] */
export function parseSchedule(text, startDate = null) {
  return parseScheduleDetailed(text, startDate).segments;
}
