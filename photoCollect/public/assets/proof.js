// 校對頁（/proof/{code}）：不用登入，邊聽邊改字、調時間、留言，送回給製作字幕的人決定要不要採用
// 改到一半的內容與這個瀏覽器的識別碼只存在 localStorage，同一人再送一次會更新原本那份
import * as S from './subtitle-core.js';
import { applyEdits, sameValue } from './proof-core.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const SVG = {
  play: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.5v11l9-5.5z"/></svg>',
  pause: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z"/></svg>',
};
const code = location.pathname.split('/')[2] || '';
const KEY = `proof:${code}`;
const player = new Audio();
player.preload = 'auto';

let base = [];
let dur = 0;
let view = []; // 套用修改後的句子
let ends = [];
let rows = [];
let open = -1;
let now = -2;
let stopAt = null;
let sent = '';
const newRid = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let mine = { rid: newRid(), name: '', edits: {}, sent: '' };

function store() { try { localStorage.setItem(KEY, JSON.stringify(mine)); } catch { /* 無痕模式：不保存草稿 */ } }
try {
  const d = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (d && typeof d.rid === 'string' && d.edits && typeof d.edits === 'object') mine = d;
} catch { /* 讀不到就當新的 */ }

const lineOf = (id) => base.findIndex((l) => l.id === id);
function setField(i, field, value) {
  const id = base[i].id;
  const e = { ...mine.edits[id] };
  if (value === undefined || sameValue(value, field === 'note' ? '' : base[i][field])) delete e[field]; else e[field] = value;
  if (Object.keys(e).length) mine.edits[id] = e; else delete mine.edits[id];
  if (field === 'text' && base[i].src !== null) { // 相同的句子一起改：只留最後改的那一處
    for (const l of base) {
      if (l.id === id || l.src !== base[i].src || !mine.edits[l.id]) continue;
      delete mine.edits[l.id].text;
      if (!Object.keys(mine.edits[l.id]).length) delete mine.edits[l.id];
    }
  }
  store();
  refresh();
}
const payload = () => Object.entries(mine.edits).map(([id, e]) => ({ id, ...e }));

const grow = (t) => { t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 2}px`; };
function refresh() {
  view = applyEdits(base, mine.edits, dur);
  ends = S.endTimes(view, dur);
  rows.forEach((r, i) => {
    const l = view[i];
    if (document.activeElement !== r.text && r.text.value !== l.text) { r.text.value = l.text; grow(r.text); }
    r.was.hidden = l.text === base[i].text;
    const same = base[i].src === null ? 0 : base.filter((x) => x.src === base[i].src).length - 1;
    r.wasText.textContent = `原來：${base[i].text}${same ? `（另外 ${same} 句相同的一起改）` : ''}`;
    const moved = !sameValue(l.start, base[i].start) || !sameValue(l.end, base[i].end);
    r.time.textContent = `${S.clock(l.start)} 到 ${S.clock(ends[i])}${moved ? '（改過）' : ''}`;
    r.start.textContent = S.clock(l.start);
    r.end.textContent = S.clock(ends[i]);
    const note = (mine.edits[base[i].id] || {}).note;
    r.more.textContent = open === i ? '收起' : note ? '時間、留言（1）' : '時間、留言';
    r.more.classList.toggle('on', !!note || moved);
    r.more.setAttribute('aria-expanded', String(open === i));
    r.panel.hidden = open !== i;
  });
  const p = payload();
  const n = p.filter((e) => e.text !== undefined || e.start !== undefined || e.end !== undefined).length;
  const m = p.filter((e) => e.note).length;
  const same = mine.sent && mine.sent === JSON.stringify([mine.name.trim(), p]);
  $('sum').textContent = same ? '已經送出，謝謝你。之後再改，可以再送一次。' : n + m ? `${n ? `改了 ${n} 句` : ''}${n && m ? '，' : ''}${m ? `留言 ${m} 則` : ''}，還沒送出` : '目前沒有修改';
  if (sent !== 'busy') { $('send').disabled = same; $('send').textContent = same ? '已送出' : n + m ? '送出校對' : '看完了，沒有要改'; }
  now = -2;
  frame();
}

function build() {
  rows = base.map((l, i) => {
    const nth = `第 ${i + 1} 句`;
    const b = (cls, text, fn, label) => { const n = el('button', { type: 'button', className: cls, textContent: text, onclick: fn }); if (label) n.setAttribute('aria-label', label); return n; };
    const play = b('pr-ic', '', () => playLine(i), `播放${nth}`);
    play.innerHTML = SVG.play;
    const text = el('textarea', { rows: 1, value: l.text, maxLength: 200, spellcheck: false });
    text.setAttribute('aria-label', `${nth}字幕`);
    text.addEventListener('input', () => { if (/\n/.test(text.value)) text.value = text.value.replace(/\s*\n\s*/g, ' '); grow(text); const v = text.value.trim(); if (v) setField(i, 'text', v.replace(/\s+/g, ' ')); });
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); text.blur(); } });
    text.addEventListener('blur', () => { text.value = view[i].text; grow(text); });
    const wasText = el('span');
    const was = el('div', { className: 'pr-was' }, wasText, b('btn', '改回來', () => {
      const src = base[i].src;
      for (const x of base) if (x.id === l.id || (src !== null && x.src === src)) setField(lineOf(x.id), 'text', undefined);
    }));
    const time = el('span', { className: 'mono' });
    const more = b('btn', '', () => { open = open === i ? -1 : i; refresh(); });
    const start = el('span', { className: 'mono' });
    const end = el('span', { className: 'mono' });
    const setStart = (t) => setField(i, 'start', S.setStart(view, i, t, dur)[i].start);
    const setEnd = (t) => setField(i, 'end', S.setEnd(view, i, t, dur)[i].end);
    const inside = (t) => t > (i ? view[i - 1].start : -1) && t < (i + 1 < view.length ? view[i + 1].start : Infinity);
    const here = (fn, ok) => () => { if (ok(player.currentTime)) fn(player.currentTime); else say('播放位置不在這一句，先播到這句再按。'); };
    const num = (label, v, minus, plus, at) => el('div', { className: 'pr-num' }, label, b('pr-ic', '−', minus, `${nth}${label}提早 0.1 秒`), v, b('pr-ic', '＋', plus, `${nth}${label}延後 0.1 秒`), b('btn', '設為播放位置', at));
    const note = el('textarea', { className: 'textarea', rows: 2, maxLength: 300, placeholder: '留言給對方', value: (mine.edits[l.id] || {}).note || '' });
    note.setAttribute('aria-label', `${nth}留言`);
    note.addEventListener('input', () => setField(i, 'note', note.value.trim()));
    const hint = el('div', { className: 'pr-err', hidden: true });
    const say = (t) => { hint.textContent = t; hint.hidden = false; setTimeout(() => { hint.hidden = true; }, 4000); };
    const panel = el('div', { className: 'pr-more', hidden: true },
      num('開始', start, () => setStart(view[i].start - 0.1), () => setStart(view[i].start + 0.1), here(setStart, inside)),
      num('結束', end, () => setEnd(ends[i] - 0.1), () => setEnd(ends[i] + 0.1), here(setEnd, (t) => t > view[i].start + 0.2 && inside(t))), hint, note);
    const root = el('div', { className: 'pr-row' }, el('div', { className: 'pr-line' }, play, text), was, el('div', { className: 'pr-sub' }, time, more), panel);
    return { root, play, text, was, wasText, time, more, start, end, panel };
  });
  $('rows').replaceChildren(...rows.flatMap((r, i) => [...(base[i].head ? [el('h2', { className: 'pr-sec', textContent: base[i].head })] : []), r.root]));
  rows.forEach((r) => grow(r.text));
}

// ---------- 播放 ----------
async function start() { try { await player.play(); } catch (e) { if (e && e.name !== 'AbortError') { $('cap').textContent = '聲音無法播放，請再按一次'; } } }
function playLine(i) { // 只播那一句；正在播這句就暫停
  if (!player.paused && stopAt !== null && now === i) { player.pause(); return; }
  player.currentTime = view[i].start;
  stopAt = ends[i];
  start();
}
$('play').addEventListener('click', () => { stopAt = null; if (player.paused) start(); else player.pause(); });
$('seek').addEventListener('input', (e) => { stopAt = null; if (dur) player.currentTime = (e.target.value / 1000) * dur; });
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let was = null;
function frame() {
  const t = player.currentTime || 0;
  const playing = !player.paused;
  if (playing && stopAt !== null && t >= stopAt - 0.02) { player.pause(); player.currentTime = Math.max(0, stopAt - 0.03); stopAt = null; return; }
  $('time').textContent = `${S.clock(t, false)} / ${S.clock(dur, false)}`;
  $('seek').value = String(dur ? Math.round((t / dur) * 1000) : 0);
  const i = S.activeIndex(view, ends, t);
  if (i === now && was === playing) return;
  rows.forEach((r, k) => { r.root.classList.toggle('now', k === i); r.play.innerHTML = k === i && playing ? SVG.pause : SVG.play; });
  $('cap').textContent = i >= 0 ? view[i].text : '';
  $('play').innerHTML = playing ? SVG.pause : SVG.play;
  $('play').setAttribute('aria-label', playing ? '暫停' : '播放');
  if (playing && i >= 0 && i !== now && stopAt === null && !/^(TEXTAREA|INPUT)$/.test(document.activeElement?.tagName || '')) {
    const b = rows[i].root.getBoundingClientRect();
    if (b.top < 130 || b.bottom > innerHeight - 20) rows[i].root.scrollIntoView({ block: 'center', behavior: calm.matches ? 'auto' : 'smooth' });
  }
  now = i;
  was = playing;
}
let raf = 0;
const loop = () => { raf = 0; frame(); if (!player.paused) raf = requestAnimationFrame(loop); };
for (const ev of ['play', 'pause', 'seeked', 'ended', 'timeupdate']) player.addEventListener(ev, () => { if (!raf) raf = requestAnimationFrame(loop); });
player.addEventListener('durationchange', () => { if (!dur && Number.isFinite(player.duration)) { dur = player.duration; refresh(); } });

// ---------- 送出 ----------
$('who').addEventListener('input', () => { mine.name = $('who').value; store(); refresh(); });
$('send').addEventListener('click', async () => {
  const fail = (t) => { $('err').textContent = t; $('err').hidden = !t; };
  fail('');
  if (!mine.name.trim()) { fail('請填寫你的稱呼，讓對方知道是誰改的。'); $('who').focus(); return; }
  const edits = payload();
  sent = 'busy';
  $('send').disabled = true;
  $('send').textContent = '正在送出…';
  try {
    const r = await fetch(`/api/proof/${code}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rid: mine.rid, name: mine.name.trim(), edits }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) fail(j.message || `送出失敗（${r.status}），請稍後再試。`);
    else { mine.sent = JSON.stringify([mine.name.trim(), edits]); store(); }
  } catch { fail('無法連線，修改還留在這裡，請檢查網路後再送一次。'); }
  sent = '';
  refresh();
});

// ---------- 啟動 ----------
async function boot() {
  $('gone').hidden = true;
  let r;
  try { r = await fetch(`/api/proof/${encodeURIComponent(code)}`, { cache: 'no-store' }); } catch { r = null; }
  if (!r || !r.ok) {
    if (!r || r.status !== 404) { $('gone-h').textContent = '現在打不開'; $('gone-p').textContent = '請檢查網路，再試一次。'; $('retry').hidden = false; }
    $('gone').hidden = false;
    return;
  }
  const d = await r.json();
  base = d.lines;
  dur = d.dur || 0;
  for (const id of Object.keys(mine.edits)) if (lineOf(id) < 0) delete mine.edits[id];
  document.title = `幫忙校對「${d.title}」`;
  $('title').textContent = document.title;
  $('note').textContent = d.note;
  $('note').hidden = !d.note;
  $('who').value = mine.name;
  const x = new Date(d.expires_at);
  $('until').textContent = `你的修改會先給製作字幕的人看，由對方決定要不要採用。連結可以用到 ${x.getMonth() + 1}/${x.getDate()}。`;
  $('app').hidden = false;
  player.src = `/api/proof/${code}/audio`;
  build();
  refresh();
}
$('retry').addEventListener('click', boot);
boot();
