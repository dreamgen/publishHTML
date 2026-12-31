// 字幕工具畫面（/subtitle/）：放入歌曲歌詞 → 跟著唱按一下對時 → 微調與下載
// 歌曲、歌詞、進度都只留在這個瀏覽器（IndexedDB）；只有按「請人校對」時才會上傳字幕與聲音（subtitle-proof.js）
import * as S from './subtitle-core.js';
import { burnPrompt } from './tools-prompts.js';
import { mountProof } from './subtitle-proof.js';

const $ = (id) => document.getElementById(id);
// script／sections：歌詞稿（每句一份）。lines：依演唱順序的字幕，重複的段落會有多份
// next：下一下要記的是歌詞稿第幾句；at：記到 lines 的哪個位置；stop：補一段時，記到第幾句為止
const st = {
  step: 1, name: '', media: null, dur: 0, script: [], sections: [], lines: [], ktv: false,
  next: 0, at: 0, stop: null, started: false, taps: [],
  history: [], open: -1, word: -1, char: 0, insert: false, note: null,
  proof: null, reviewing: false, // 請人校對：{ code, title, expires_at, done }
};

// ---------- 提示 ----------
function toast(msg, ms = 2400) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------- 本機保存 ----------
const DB = 'mv-subtitle';
function db() {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
}
async function kv(mode, fn) {
  const d = await db();
  try {
    return await new Promise((ok, no) => {
      const tx = d.transaction('kv', mode);
      const rq = fn(tx.objectStore('kv'));
      tx.oncomplete = () => ok(rq && rq.result);
      tx.onerror = () => no(tx.error);
      tx.onabort = () => no(tx.error);
    });
  } finally { d.close(); }
}
const load = (k) => kv('readonly', (s) => s.get(k)).catch(() => null);
let saveWarned = false;
const put = (k, v) => kv('readwrite', (s) => s.put(v, k)).then(() => true, () => false);
let saveTimer = 0;
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (!st.script.length) return;
  const { name, script, sections, lines, ktv, next, at, stop, step, proof } = st;
  const ok = await put('project', { v: 2, name, script, sections, lines, ktv, next, at, stop, step, proof, saved: Date.now() });
  if (!ok && !saveWarned) { saveWarned = true; toast('這個瀏覽器無法保存進度，請做完再關閉頁面', 5000); }
}
const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); };
addEventListener('pagehide', () => { if (saveTimer) saveNow(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) saveNow(); });

// ---------- 播放器（音檔與影片共用一個 <video>） ----------
const player = document.createElement('video');
player.playsInline = true;
player.preload = 'auto';
player.preservesPitch = true;
$('media-slot').append(player);
let mediaUrl = '';

function setMedia(file) {
  return new Promise((ok, no) => {
    const url = URL.createObjectURL(file);
    const done = (fn, v) => { player.onloadedmetadata = null; player.onerror = null; fn(v); };
    player.onloadedmetadata = () => {
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      mediaUrl = url;
      st.media = file;
      st.dur = Number.isFinite(player.duration) ? player.duration : 0;
      done(ok);
    };
    player.onerror = () => { URL.revokeObjectURL(url); done(no, new Error('media')); };
    player.src = url;
  });
}
player.addEventListener('durationchange', () => { if (st.media && Number.isFinite(player.duration)) st.dur = player.duration; });
const seekTo = (t) => { player.currentTime = Math.max(0, st.dur ? Math.min(t, st.dur) : t); };
async function play() {
  try { await player.play(); return true; } catch (e) {
    if (e && e.name !== 'AbortError') toast('無法播放，請再按一次');
    return false;
  }
}

let lock = null; // 對時時不要讓手機螢幕關掉
async function keepAwake(on) {
  try {
    if (on && !lock && navigator.wakeLock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); }
    if (!on && lock) { await lock.release(); lock = null; }
  } catch { /* 不支援就算了 */ }
}

// ---------- 步驟切換 ----------
function go(step, from = null) {
  if (st.reviewing) proof.closeReview();
  player.pause();
  st.step = step;
  document.body.dataset.step = String(step);
  for (const n of [1, 2, 3]) $(`s${n}`).hidden = n !== step;
  $('nav-home').hidden = step !== 1;
  $('nav-back').hidden = step === 1;
  player.playbackRate = 1;
  $('tap-slow').setAttribute('aria-pressed', 'false');
  keepAwake(step === 2);
  if (step === 1) { if (st.script.length) lyricsBox.value = S.scriptText(st); drawStep1(); }
  if (step === 2) { st.started = false; st.taps = []; buildJump(); seekTo(from ?? resumePoint()); drawTap(); tick2(); }
  if (step === 3) { drawEdit(); proof.enter(); }
  scrollTo(0, 0);
}
$('nav-back').addEventListener('click', () => { if (st.reviewing) { proof.closeReview(); return; } if (st.step === 3 && st.media) { continueTap(); go(2); } else go(1); save(); });

// ---------- 步驟 1 ----------
const lyricsBox = $('lyrics');
function drawStep1() {
  const has = !!st.media;
  $('media-info').hidden = !has;
  $('media-name').textContent = has ? st.media.name || '歌曲' : '';
  $('media-len').textContent = has && st.dur ? S.clock(st.dur, false) : '';
  const n = S.parseAny(lyricsBox.value);
  const secs = n.kind === 'text' ? S.parseScript(lyricsBox.value).sections.length : 0;
  $('lyrics-info').textContent = !n.lines.length ? '寫 [主歌]、[副歌] 會當成段落名稱。'
    : n.kind !== 'text' ? `共 ${n.lines.length} 句，已經有時間，可以直接微調。`
      : `共 ${n.lines.length} 句${secs > 1 ? `，${secs} 段` : ''}。重複唱的段落，對時的時候再跳回去。`;
  $('to-2').textContent = n.kind !== 'text' && n.lines.length ? '下一步：微調' : '開始對時';
  if (has && n.lines.length) $('s1-need').textContent = '';
}
async function takeMedia(file, keep = true) {
  if (!file) return false;
  $('media-err').hidden = true;
  try { await setMedia(file); } catch {
    $('media-err').textContent = `「${file.name}」無法在這個瀏覽器播放。請換成 MP3 或 M4A 再試。`;
    $('media-err').hidden = false;
    if (st.step !== 1) toast($('media-err').textContent, 4000);
    if (st.media) { player.src = mediaUrl; }
    drawStep1();
    return false;
  }
  st.name = S.baseName(file.name);
  drawStep1();
  if (keep && st.script.length) put('media', file);
  return true;
}
$('pick').addEventListener('click', () => $('file').click());
$('repick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (await takeMedia(f) && st.step === 3) { await put('media', f); drawEdit(); }
});
const drop = $('drop');
for (const ev of ['dragover', 'drop']) addEventListener(ev, (e) => e.preventDefault()); // 拖到框外時不要讓瀏覽器直接打開檔案
drop.addEventListener('dragover', () => drop.classList.add('over'));
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { drop.classList.remove('over'); takeMedia(e.dataTransfer.files[0]); });
lyricsBox.addEventListener('input', drawStep1);

async function readText(file) {
  const buf = await file.arrayBuffer();
  for (const enc of ['utf-8', 'big5']) {
    try { return new TextDecoder(enc, { fatal: true }).decode(buf); } catch { /* 換下一種編碼 */ }
  }
  const b = new Uint8Array(buf);
  return new TextDecoder(b[0] === 0xFE ? 'utf-16be' : 'utf-16le').decode(buf);
}
$('open-srt').addEventListener('click', () => $('srt-file').click());
$('srt-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const r = S.parseAny(await readText(f));
  if (!r.lines.length || r.kind === 'text') { toast('這個檔案裡找不到字幕時間，請確認是 SRT 或 LRC', 4000); return; }
  if (!await okToReplace()) return;
  if (!st.media) st.name = S.baseName(f.name);
  startTimed(r.lines);
});

let saved = null; // 上次的進度
async function okToReplace() {
  return !saved || confirm(`上次的「${saved.name || '字幕'}」還沒刪除。開始新的會蓋掉它，要繼續嗎？`);
}
function start(doc, step) {
  saved = null;
  $('resume').hidden = true;
  Object.assign(st, { lines: [], ktv: false, next: 0, at: 0, stop: null, history: [], open: -1, word: -1, note: null, proof: null }, doc);
  go(step);
  saveNow();
  if (st.media) put('media', st.media); else kv('readwrite', (s) => s.delete('media')).catch(() => {});
}
const withSrc = (lines) => lines.map((l, i) => ({ ...l, src: i }));
const startTimed = (lines) => start({ ...S.scriptFrom(lines), lines: withSrc(lines), next: lines.length, at: lines.length }, 3);
$('to-2').addEventListener('click', async () => {
  const r = S.parseAny(lyricsBox.value);
  if (!r.lines.length) { $('s1-need').textContent = '請先貼上歌詞'; lyricsBox.focus(); return; }
  if (r.kind === 'text' && !st.media) { $('s1-need').textContent = '請先選擇歌曲'; $('pick').focus(); return; }
  if (r.kind !== 'text') { if (await okToReplace()) startTimed(r.lines); return; }
  const doc = S.parseScript(lyricsBox.value);
  // 回上一步沒改歌詞：保留已經對好的時間（段落名稱可以改）
  if (st.script.length === doc.script.length && st.script.every((l, i) => l.text === doc.script[i].text)) { Object.assign(st, doc); continueTap(); go(2); save(); return; }
  if (st.lines.length && !confirm('歌詞改過了，要重新對時嗎？已經對好的時間會清掉。')) return;
  if (await okToReplace()) start(doc, 2);
});

// 舊版進度：一句歌詞對一句字幕，還沒對時的句子也放在 lines 裡
function fromV1(p) {
  const all = withSrc(p.lines.map(({ text, start: a, end }) => ({ text, start: a, end })));
  const first = all.findIndex((l) => l.start === null);
  const next = first < 0 ? all.length : first;
  return { ...S.scriptFrom(all), lines: p.step === 3 ? all : all.filter((l) => l.start !== null), ktv: false, next, at: next, stop: null };
}
$('resume-go').addEventListener('click', async () => {
  const p = saved;
  const f = await load('media');
  if (f) { try { await setMedia(f); } catch { /* 檔案壞了就當沒有 */ } }
  Object.assign(st, { name: p.name, history: [], open: -1, word: -1, note: null, proof: p.proof || null }, p.v === 2
    ? { script: p.script, sections: p.sections, lines: p.lines, ktv: !!p.ktv, next: p.next, at: p.at, stop: p.stop ?? null }
    : fromV1(p));
  lyricsBox.value = S.scriptText(st);
  saved = null;
  $('resume').hidden = true;
  const step = p.step === 2 && st.media ? 2 : 3;
  go(step);
  if (!st.media) toast('請重新放入歌曲檔', 4000);
});
$('resume-drop').addEventListener('click', async () => {
  if (!confirm('要刪除上次的字幕和歌曲嗎？刪除後無法復原。')) return;
  await kv('readwrite', (s) => s.clear()).catch(() => {});
  saved = null;
  $('resume').hidden = true;
});

// ---------- 步驟 2：對時 ----------
const lastTimed = (n) => { for (let i = n - 1; i >= 0; i--) if (st.lines[i].start !== null) return i; return -1; };
function resumePoint() {
  const i = lastTimed(st.at);
  return i < 0 ? 0 : Math.max(0, st.lines[i].start - 2);
}
// 從微調或步驟 1 回來：接在最後一句後面繼續
function continueTap() {
  st.at = st.lines.length;
  st.stop = null;
  const i = lastTimed(st.at);
  if (i < 0) st.next = 0;
  else if (st.lines[i].src !== null && st.lines[i].src !== undefined) st.next = st.lines[i].src + 1;
}
const tapDone = () => st.next >= (st.stop ?? st.script.length) || (player.ended && st.lines.length > 0);

let jumpRows = [];
function buildJump() {
  const chip = (text, i, key) => {
    const b = el('button', { type: 'button', className: 'sb-dark sb-chip', onclick: () => jumpTo(i) }, ...(key ? [el('span', { className: 'mono only-key', textContent: key })] : []), text);
    b.dataset.i = i;
    return b;
  };
  const firsts = st.sections.map((_, k) => st.script.findIndex((l) => l.sec === k));
  $('jump-secs').replaceChildren(chip('回第一句', 0, ''), ...(st.sections.length > 1 ? st.sections.map((x, k) => chip(x.name, firsts[k], k < 9 ? String(k + 1) : '')) : []));
  jumpRows = st.script.map((l, i) => {
    const time = el('span', { className: 'sb-lt' });
    const root = el('button', { type: 'button', className: 'sb-pick', onclick: () => jumpTo(i) }, el('span', { textContent: l.text }), time);
    return { root, time };
  });
  $('jump-list').replaceChildren(...jumpRows.flatMap((r, i) => (st.sections.length > 1 && firsts.includes(i)
    ? [el('h3', { textContent: st.sections[st.script[i].sec].name }), r.root] : [r.root])));
}
function drawTap() {
  const { lines, script, next } = st;
  const p = lastTimed(st.at);
  const prev = p < 0 ? null : lines[p];
  const blank = !!prev && prev.end !== null;
  const done = tapDone();
  const running = st.started && !player.paused;
  $('tap-plabel').textContent = prev && !blank ? '畫面上' : '';
  $('tap-ptime').textContent = prev && !blank ? S.clock(prev.start) : '';
  $('tap-prev').textContent = !prev ? '前奏，還沒有字幕' : blank ? '留空中，畫面沒有字幕' : prev.text;
  const cur = done ? null : script[next];
  const sung = {};
  const lastAt = {};
  for (const l of lines) if (l.start !== null && l.src !== null && l.src !== undefined) { sung[l.src] = (sung[l.src] || 0) + 1; lastAt[l.src] = l.start; }
  const nth = cur ? (sung[next] || 0) + 1 : 0;
  $('tap-where').textContent = cur && (st.sections.length > 1 || nth > 1) ? (st.sections.length > 1 ? st.sections[cur.sec].name : '') + (nth > 1 ? `　第 ${nth} 次` : '') : '';
  $('tap-cur').textContent = cur ? cur.text : player.ended ? '歌曲播完了' : st.stop !== null ? '這一段補好了' : '歌詞到最後了';
  $('tap-next').textContent = cur && next + 1 < (st.stop ?? script.length) ? `再下一句　${script[next + 1].text}` : '';
  $('tap-count').textContent = `已記 ${lines.filter((l) => l.start !== null).length} 句`;
  $('tap').textContent = done ? '唱完了，去檢查' : !running ? (lines.length || st.started ? '繼續播放' : '開始播放') : '這一句開始了';
  $('tap-guide').textContent = done ? (player.ended || st.stop !== null ? '下一頁可以逐句試聽和修正' : '還有重複的段落，就點段落繼續；沒有就去檢查')
    : running ? '聽到中間這一句開始唱，就按一下' : '先按播放。聽到中間這一句開始唱，就按一下大按鈕';
  $('tap-pause').disabled = !running;
  $('tap-undo').disabled = !st.taps.length;
  $('tap-end').disabled = !running || !prev || blank;
  $('tap-end').textContent = blank ? '已留空，等下一句開始' : '這句唱完，後面留空';
  $('tap-check').disabled = !lines.some((l) => l.start !== null);
  const sec = cur ? cur.sec : -1;
  [...$('jump-secs').children].forEach((b, k) => b.setAttribute('aria-pressed', String(!!cur && (k === 0 ? next === 0 : k - 1 === sec))));
  jumpRows.forEach((r, i) => {
    const on = !!cur && i === next;
    r.root.setAttribute('aria-pressed', String(on));
    r.time.textContent = [sung[i] > 1 ? `唱 ${sung[i]} 次` : '', on ? '下一句' : lastAt[i] !== undefined ? S.clock(lastAt[i]) : ''].filter(Boolean).join('　');
    if (on) { // 只捲動清單本身，不動整個頁面
      const box = $('jump-list');
      const y = r.root.offsetTop - box.offsetTop;
      if (box.scrollHeight > box.clientHeight + 4 && (y < box.scrollTop + 40 || y > box.scrollTop + box.clientHeight - 100)) box.scrollTop = y - box.clientHeight / 3;
    }
  });
}
function tick2() {
  $('tap-clock').textContent = `${S.clock(player.currentTime, false)} / ${S.clock(st.dur, false)}`;
  $('tap-bar').style.width = `${st.dur ? (player.currentTime / st.dur) * 100 : 0}%`;
}
const ms = (t) => Math.round(t * 1000) / 1000;
const tapTime = () => Math.max(0, player.currentTime - S.TAP_DELAY * player.playbackRate);
function tapStep(change, seek = null) { // 每一步都能退回：記時、跳段落、留空
  st.taps.push({ lines: st.lines, next: st.next, at: st.at, stop: st.stop, seek });
  if (st.taps.length > 200) st.taps.shift();
  Object.assign(st, change);
  drawTap();
  save();
}
function jumpTo(i) {
  if (i < 0 || i >= st.script.length || (i === st.next && !tapDone())) return;
  if (player.ended) { toast('歌曲已經播完。要補一段，請到微調頁用「在後面插入段落」', 4000); return; }
  tapStep({ next: i, stop: null });
}
function toCheck() { go(3); save(); }
async function tap() {
  if (tapDone()) { toCheck(); return; }
  if (player.paused) {
    st.started = await play() || st.started;
    drawTap();
    return;
  }
  const p = lastTimed(st.at);
  const t = ms(Math.max(tapTime(), p < 0 ? 0 : st.lines[p].start + S.MIN_GAP));
  const head = st.lines.slice(0, st.at).map((l) => (l.end !== null && l.end > t ? { ...l, end: null } : l));
  // 補段落時，後面已經對好、卻早於這一下的句子會被蓋掉（可退回）
  const tail = st.lines.slice(st.at).filter((l) => l.start === null || l.start > t + S.MIN_GAP);
  tapStep({ lines: [...head, { text: st.script[st.next].text, src: st.next, start: t, end: null }, ...tail], next: st.next + 1, at: st.at + 1 }, t - 3);
  $('tap').classList.add('hit');
  setTimeout(() => $('tap').classList.remove('hit'), 120);
  if (navigator.vibrate) navigator.vibrate(15);
}
$('tap').addEventListener('click', tap);
function tapEnd() {
  const i = lastTimed(st.at);
  if (i < 0 || st.lines[i].end !== null || player.paused) return;
  const t = ms(tapTime());
  if (t > st.lines[i].start + 0.2) tapStep({ lines: st.lines.map((l, k) => (k === i ? { ...l, end: t } : l)) });
}
$('tap-end').addEventListener('click', tapEnd);
$('tap-undo').addEventListener('click', async () => {
  const u = st.taps.pop();
  if (!u) return;
  const { seek, ...back } = u;
  Object.assign(st, back);
  if (seek !== null) { // 退回一次記時：倒回幾秒重聽
    seekTo(seek);
    drawTap();
    st.started = await play() || st.started;
  }
  drawTap();
  save();
});
$('tap-pause').addEventListener('click', () => player.pause());
$('tap-slow').addEventListener('click', (e) => {
  const on = player.playbackRate === 1;
  player.playbackRate = on ? 0.75 : 1;
  e.currentTarget.setAttribute('aria-pressed', String(on));
});
$('tap-restart').addEventListener('click', () => {
  if (st.lines.length && !confirm('要清掉已經對好的時間，從第一句重來嗎？')) return;
  player.pause();
  Object.assign(st, { lines: [], next: 0, at: 0, stop: null, taps: [], started: false });
  seekTo(0);
  drawTap();
  save();
});
$('tap-check').addEventListener('click', toCheck);
// 空白鍵＝大按鈕（不論焦點在哪個按鈕上）；Enter 仍可操作其他按鈕
for (const type of ['keydown', 'keyup']) {
  document.addEventListener(type, (e) => {
    if (st.step !== 2 || e.code !== 'Space') return;
    e.preventDefault();
    if (type === 'keydown' && !e.repeat && !(tapDone() && !player.paused)) tap(); // 歌還在播時不會誤按到下一頁
  });
}
document.addEventListener('keydown', (e) => {
  if (st.step !== 2 || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (e.code === 'KeyE' && !e.repeat) tapEnd();
  else if (/^(?:Digit|Numpad)[1-9]$/.test(e.code)) jumpTo(st.script.findIndex((l) => l.sec === +e.code.slice(-1) - 1));
  else if (e.code === 'ArrowDown' || e.code === 'ArrowUp') { e.preventDefault(); jumpTo(Math.min(st.next, st.script.length) + (e.code === 'ArrowDown' ? 1 : -1)); }
});

// ---------- 步驟 3：微調 ----------
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const SVG = {
  play: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.5v11l9-5.5z"/></svg>',
  pause: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z"/></svg>',
};
let ends = [];
let rowEls = [];
let nowIdx = -2;

const snap = () => ({ lines: st.lines, script: st.script, done: st.proof && st.proof.done });
function edit(fn, { redraw = true, script = st.script, note = null } = {}) {
  const before = snap();
  const next = fn(before.lines);
  if (next === before.lines) return;
  st.history.push(before);
  if (st.history.length > 100) st.history.shift();
  Object.assign(st, { lines: next, script, note });
  $('undo').disabled = false;
  if (redraw) drawRows(); else refreshTimes();
  proof.changed();
  save();
}
$('undo').addEventListener('click', () => {
  if (!st.history.length) return;
  const { done, ...back } = st.history.pop();
  Object.assign(st, back, { open: -1, note: null });
  if (st.proof && done) st.proof = { ...st.proof, done }; // 採用過的校對也一起退回
  $('undo').disabled = !st.history.length;
  drawRows();
  proof.changed();
  save();
});
$('all-minus').addEventListener('click', () => edit((L) => S.shiftAll(L, -0.1), { redraw: false }));
$('all-plus').addEventListener('click', () => edit((L) => S.shiftAll(L, 0.1), { redraw: false }));

function drawEdit() {
  const has = !!st.media;
  $('nomedia').hidden = has;
  $('play').disabled = !has;
  $('seek').disabled = !has;
  $('undo').disabled = !st.history.length;
  drawMode();
  drawRows();
  frame3(true);
}
$('add-media').addEventListener('click', () => $('file').click());

function drawMode() {
  $('mode-plain').setAttribute('aria-pressed', String(!st.ktv));
  $('mode-ktv').setAttribute('aria-pressed', String(st.ktv));
  $('mode-tip').textContent = st.ktv ? '每個字已自動平均分配。聽起來不準的句子，按「逐字」微調。' : '整句一起出現，沒有逐字動畫。';
  const srt = $('s3').querySelector('[data-dl="srt"]');
  $('s3').querySelector('[data-dl="ass"]').hidden = !st.ktv;
  srt.classList.toggle('sb-file-main', !st.ktv);
  srt.querySelector('span').textContent = st.ktv ? '沒有逐字變色' : '放進 MV Studio、剪映或 YouTube';
}
for (const [id, on] of [['mode-plain', false], ['mode-ktv', true]]) {
  $(id).addEventListener('click', () => {
    if (st.ktv === on) return;
    st.ktv = on;
    drawMode();
    drawRows();
    frame3(true);
    save();
  });
}

function refreshTimes() { // 只更新時間文字與提示，不重建輸入框（保留焦點）
  ends = S.endTimes(st.lines, st.dur);
  const last = lastTimed(st.lines.length);
  st.lines.forEach((l, i) => {
    const r = rowEls[i];
    if (!r) return;
    const off = l.start === null;
    r.time.textContent = off ? '未對時' : S.clock(l.start);
    r.root.classList.toggle('miss', off);
    r.minus.disabled = r.plus.disabled = r.end.disabled = off;
    r.play.disabled = !st.media || off;
    if (r.word) { r.word.disabled = off; r.word.textContent = l.words ? '逐字 ●' : '逐字'; }
    r.end.textContent = off ? '' : `到 ${S.clock(ends[i])}`;
    const cut = !off && l.end !== null;
    r.end.setAttribute('aria-expanded', String(cut));
    r.tail.hidden = !cut;
    r.tailTime.textContent = cut ? S.clock(ends[i]) : '';
    const gap = i === last ? (st.dur ? st.dur - ends[i] : 0) : S.gapAfter(st.lines, i, st.dur);
    r.tailGap.textContent = gap > 0.04 ? `留空 ${gap.toFixed(1)} 秒` : '';
    const long = off ? 0 : ends[i] - l.start;
    r.hint.hidden = cut || !!l.ok || long <= S.LONG_LINE;
    r.hintText.textContent = i === last ? `最後一句會留到整首歌播完（${Math.round(long)} 秒）。` : `這句停了 ${Math.round(long)} 秒。`;
    const nt = st.note && st.note.i === i ? st.note : null;
    r.note.hidden = !nt;
    if (nt) r.noteText.textContent = `另外 ${nt.n} 句相同的歌詞也一起改了。`;
    if (r.words) refreshWords(i, r.words);
  });
  const miss = S.untimed(st.lines);
  $('dl-warn').hidden = !miss;
  $('dl-warn').textContent = miss ? `還有 ${miss} 句沒有對時，下載時會略過這幾句。` : '';
  nowIdx = -2;
}

// 改歌詞：其他重複的同一句一起改（按過「只改這一句」的除外）
function changeText(i, text) {
  const l = st.lines[i];
  if (text === l.text) return;
  const same = (x, k) => k !== i && !l.own && !x.own && l.src !== null && l.src !== undefined && x.src === l.src;
  const n = st.lines.filter(same).length;
  const script = l.own || l.src === null || l.src === undefined ? st.script : st.script.map((x, k) => (k === l.src ? { ...x, text } : x));
  edit((L) => L.map((x, k) => (k === i || same(x, k) ? S.setText(x, text) : x)), { redraw: false, script, note: n ? { i, n, before: snap() } : null });
  rowEls.forEach((r, k) => { if (r.input.value !== st.lines[k].text) r.input.value = st.lines[k].text; });
  frame3(true);
}
function onlyThis(i) {
  const { before } = st.note;
  const mine = { ...st.lines[i], own: true };
  st.history.pop(); // 和剛才的修改算同一步
  st.lines = before.lines;
  st.script = before.script;
  edit((L) => L.map((x, k) => (k === i ? mine : x)));
}

function wordPanel(i) {
  const toks = S.tokens(st.lines[i].text);
  st.char = Math.min(st.char, toks.length - 1);
  const chars = toks.map((t, k) => {
    const len = el('span', { className: 'cl' });
    const mark = el('span', { className: 'cm' });
    const root = el('button', { type: 'button', className: 'sb-ch', onclick: () => { st.char = k; refreshWords(i, rowEls[i].words); } }, el('b', { textContent: t.text.trim() }), len, mark);
    return { root, len, mark };
  });
  const rest = el('span', { className: 'sb-rest' });
  const nudge = (k, d) => () => edit((L) => L.map((x, j) => {
    if (j !== i) return x;
    const y = S.moveWord(x, ends[i], st.char + k, d, k === 1);
    return y === x ? x : { ...y, tuned: [...new Set([...(x.tuned || []), st.char])] };
  }), { redraw: false });
  const num = (label, k) => {
    const v = el('span', { className: 'sb-t' });
    const b = (text, d, say) => { const n = el('button', { type: 'button', className: 'sb-ic num', textContent: text, onclick: nudge(k, d) }); n.setAttribute('aria-label', say); return n; };
    const m = b('−', -S.WORD_STEP, k ? '這個字縮短 0.05 秒' : '這個字提早 0.05 秒');
    const p = b('＋', S.WORD_STEP, k ? '這個字拉長 0.05 秒' : '這個字延後 0.05 秒');
    return { v, m, p, root: el('div', { className: 'sb-num' }, label, m, v, p) };
  };
  const from = num('開始', 0);
  const len = num('長度', 1);
  const name = el('strong');
  const cal = el('button', { type: 'button', className: 'btn sb-cal', disabled: !st.media, onclick: () => calibrate() }, '校準', el('span', { className: 'only-key', textContent: '(W)' }));
  cal.title = '把這個字的開始，設在目前播放的位置';
  const even = el('button', { type: 'button', className: 'btn', textContent: '整句恢復平均', onclick: () => edit((L) => L.map((x, j) => { if (j !== i) return x; const { words, tuned, ...y } = x; return y; }), { redraw: false }) });
  const root = el('div', { className: 'sb-words' }, el('div', { className: 'sb-strip' }, ...chars.map((c) => c.root), rest),
    el('div', { className: 'sb-wordctl' }, name, cal, from.root, len.root, even),
    el('p', { textContent: '邊播邊按「校準」，選到的字就從那一刻開始，並自動換到下一個字。沒調過的字會重新平均。' }));
  return { root, chars, rest, from, len, name, even, text: st.lines[i].text };
}
function refreshWords(i, w) {
  const l = st.lines[i];
  if (l.start === null) return;
  if (w.text !== l.text) { const n = wordPanel(i); w.root.replaceWith(n.root); rowEls[i].words = n; w = n; }
  const b = S.wordTimes(l, ends[i]);
  const k = st.char;
  w.chars.forEach((c, j) => {
    c.root.style.flexGrow = String(b[j + 1] - b[j]);
    c.root.setAttribute('aria-pressed', String(j === k));
    c.len.textContent = (b[j + 1] - b[j]).toFixed(2);
    c.mark.textContent = l.words && (l.tuned || []).includes(j) ? '已調' : '';
  });
  w.rest.style.flexGrow = String(Math.max(0, ends[i] - b[b.length - 1]));
  w.name.textContent = `「${S.tokens(l.text)[k].text.trim()}」`;
  w.from.v.textContent = `${Math.floor(b[k] / 60)}:${(Math.floor((b[k] % 60) * 100) / 100).toFixed(2).padStart(5, '0')}`;
  w.len.v.textContent = `${(b[k + 1] - b[k]).toFixed(2)} 秒`;
  w.from.m.disabled = w.from.p.disabled = k === 0;
  w.even.disabled = !l.words;
}

// 校準：選到的字從目前播放位置開始。播放中會扣掉按鍵延遲，並接著選下一個字，可以跟著唱一路按
function calibrate() {
  const i = st.word;
  const l = st.lines[i];
  if (!st.ktv || !l || l.start === null || !st.media || !rowEls[i].words) return;
  const k = st.char;
  const playing = !player.paused;
  const t = playing ? tapTime() : player.currentTime;
  const mark = (x) => ({ ...x, tuned: [...new Set([...(x.tuned || []), k])] });
  if (k === 0) { // 第一個字的開始就是整句的開始
    const p = lastTimed(i);
    if (t >= ends[i] - 0.1 || (p >= 0 && t < st.lines[p].start + S.MIN_GAP)) { toast('播放位置不在這一句，先播到這句再按'); return; }
    edit((L) => S.setStart(L, i, t, st.dur), { redraw: false });
  } else {
    const y = S.pinWord(l, ends[i], k, t);
    if (y === l) { toast('播放位置不在這個字的範圍，先播到這句再按'); return; }
    edit((L) => L.map((x, j) => (j === i ? mark(y) : x)), { redraw: false });
  }
  const chars = rowEls[i].words.chars;
  if (playing && k + 1 < chars.length) {
    st.char = k + 1;
    refreshWords(i, rowEls[i].words);
    const c = chars[k + 1].root;
    const strip = c.parentElement;
    if (strip.scrollWidth > strip.clientWidth) strip.scrollLeft = c.offsetLeft - strip.offsetLeft - strip.clientWidth / 3;
  }
}
document.addEventListener('keydown', (e) => {
  if (st.step !== 3 || st.reviewing || e.code !== 'KeyW' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (e.target.closest?.('input:not([type="range"]), textarea') || !st.ktv || st.word < 0) return; // 正在打字時不觸發
  e.preventDefault();
  calibrate();
});

function insertSection(i, k) { // 在第 i 句後面補一段：回到對時，只記這一段
  const before = snap();
  const a = st.script.findIndex((l) => l.sec === k);
  const z = st.script.findLastIndex((l) => l.sec === k) + 1;
  Object.assign(st, { next: a, stop: z, at: i + 1, open: -1, note: null });
  go(2, st.lines[i].start ?? undefined);
  st.history.push(before);
  save();
}

function drawRows() {
  const box = $('rows');
  const heads = S.headings(st.lines, st);
  rowEls = st.lines.map((l, i) => {
    const nth = `第 ${i + 1} 句`;
    const btn = (cls, label, text, fn) => { const b = el('button', { type: 'button', className: cls, textContent: text, onclick: fn }); b.setAttribute('aria-label', label); return b; };
    const playB = btn('sb-ic pl', `播放${nth}`, '', () => {
      if (nowIdx === i && !player.paused) { player.pause(); return; }
      seekTo(st.lines[i].start);
      play();
    });
    playB.innerHTML = SVG.play;
    const nudge = (d) => edit((L) => S.setStart(L, i, L[i].start + d, st.dur), { redraw: false });
    const minus = btn('sb-ic num', `${nth}提早 0.1 秒`, '−', () => nudge(-0.1));
    const plus = btn('sb-ic num', `${nth}延後 0.1 秒`, '＋', () => nudge(0.1));
    const time = el('span', { className: 'sb-t' });
    const input = el('input', { className: 'input', type: 'text', value: l.text, spellcheck: false });
    input.setAttribute('aria-label', `${nth}歌詞`);
    input.addEventListener('change', () => { const v = input.value.trim(); if (v) changeText(i, v); else input.value = st.lines[i].text; });

    const leave = () => { edit((L) => S.setEnd(L, i, S.defaultEnd(L, i, player.currentTime || 0, st.dur), st.dur), { redraw: false }); };
    const join = () => edit((L) => L.map((x, k) => (k === i ? { ...x, end: null, ok: true } : x)), { redraw: false });
    const end = btn('sb-end', `${nth}的結束時間，這句後要留空`, '', () => { if (st.lines[i].end === null) leave(); tailMinus.focus(); });
    end.title = '這句後要留空';
    const nudgeEnd = (d) => edit((L) => S.setEnd(L, i, ends[i] + d, st.dur), { redraw: false });
    const tailMinus = btn('sb-ic num', `${nth}提早 0.1 秒消失`, '−', () => nudgeEnd(-0.1));
    const tailTime = el('span', { className: 'sb-t' });
    const tailGap = el('span', { className: 'sb-gapsec' });
    const tail = el('div', { className: 'sb-tail' }, el('strong', { textContent: '這句後要留空' }),
      el('div', { className: 'sb-num' }, '結束', tailMinus, tailTime, btn('sb-ic num', `${nth}延後 0.1 秒消失`, '＋', () => nudgeEnd(0.1))), tailGap,
      ...(st.media ? [el('button', { type: 'button', className: 'btn', textContent: '設為播放位置', onclick: () => {
        if (player.currentTime <= st.lines[i].start + 0.2) { toast('播放位置還沒到這一句'); return; }
        edit((L) => S.setEnd(L, i, player.currentTime, st.dur), { redraw: false });
      } })] : []),
      el('button', { type: 'button', className: 'btn', textContent: '取消留空', onclick: () => { join(); end.focus(); } }));
    const hintText = el('span');
    const hint = el('div', { className: 'sb-hint' }, hintText,
      el('button', { type: 'button', className: 'sb-link', textContent: '這句後要留空', onclick: () => { leave(); tailMinus.focus(); } }),
      el('button', { type: 'button', className: 'sb-link', textContent: '不用', onclick: () => edit((L) => L.map((x, k) => (k === i ? { ...x, ok: true } : x)), { redraw: false }) }));
    const noteText = el('span');
    const note = el('div', { className: 'sb-hint sb-same', hidden: true }, noteText, el('button', { type: 'button', className: 'sb-link', textContent: '只改這一句', onclick: () => onlyThis(i) }));

    let word = null;
    if (st.ktv) {
      word = btn('sb-word', `${nth}逐字微調`, '逐字', () => { st.word = st.word === i ? -1 : i; st.char = 0; drawRows(); rowEls[i].word.focus(); });
      word.setAttribute('aria-expanded', String(st.word === i));
    }
    const more = btn('sb-ic num', `${nth}的更多操作`, '⋯', () => { st.open = st.open === i ? -1 : i; st.insert = false; drawRows(); rowEls[i].more.focus(); });
    more.setAttribute('aria-expanded', String(st.open === i));
    const root = el('div', { className: 'sb-line' }, el('div', { className: `sb-cells${st.ktv ? ' ktv' : ''}` }, playB, el('div', { className: 'sb-adj' }, minus, time, plus), end, input, ...(word ? [word] : []), more));
    const words = st.ktv && st.word === i && l.start !== null ? wordPanel(i) : null;
    if (words) root.append(words.root);
    if (st.open === i) {
      const t = (text, fn, off) => el('button', { type: 'button', className: 'btn', textContent: text, onclick: fn, disabled: !!off });
      root.append(el('div', { className: 'sb-tools' },
        t(l.end === null ? '這句後要留空' : '取消留空', () => { st.open = -1; if (l.end === null) leave(); else join(); drawRows(); }, l.start === null),
        t('開始時間設為目前播放位置', () => edit((L) => S.setStart(L, i, player.currentTime, st.dur)), !st.media),
        t('在後面插入段落', () => { if (st.sections.length > 1) { st.insert = !st.insert; drawRows(); } else insertSection(i, 0); }, !st.media || l.start === null),
        t('在後面加一句', () => { st.open = -1; edit((L) => [...L.slice(0, i + 1), { text: '新的一句', src: null, start: null, end: null }, ...L.slice(i + 1)]); rowEls[i + 1].input.select(); }),
        t('從這句重新對時', () => {
          if (!confirm(`第 ${i + 1} 句之後的時間會清掉，要重新對時嗎？`)) return;
          const before = snap();
          const at = l.start;
          const known = st.lines.slice(i).find((x) => x.src !== null && x.src !== undefined);
          Object.assign(st, { lines: st.lines.slice(0, i), at: i, next: known ? known.src : 0, stop: null, open: -1, note: null });
          go(2, at === null ? undefined : at - 2);
          st.history.push(before);
          save();
        }, !st.media),
        t('刪除這句', () => { st.open = -1; edit((L) => L.filter((_, k) => k !== i)); toast('已刪除，按「復原」可以拿回來'); }, st.lines.length < 2),
        ...(st.insert ? [el('div', { className: 'sb-insert' }, el('span', { textContent: '要插入哪一段？接著會回到對時，只補這一段。' }), ...st.sections.map((x, k) => t(x.name, () => insertSection(i, k))))] : [])));
    }
    return { root, play: playB, minus, plus, time, input, end, tail, tailTime, tailGap, hint, hintText, note, noteText, word, words, more };
  });
  box.replaceChildren(...rowEls.flatMap((r, i) => [...(heads[i] ? [el('h2', { className: 'sb-sec', textContent: heads[i] })] : []), r.root, r.note, r.tail, r.hint]));
  refreshTimes();
}

$('play').addEventListener('click', () => { if (player.paused) play(); else player.pause(); });
$('seek').addEventListener('input', (e) => { if (st.dur) seekTo((e.target.value / 1000) * st.dur); });

function frame3(force = false) {
  const t = player.currentTime || 0;
  $('time').textContent = `${S.clock(t, false)} / ${S.clock(st.dur, false)}`;
  if (document.activeElement !== $('seek') || !player.paused) $('seek').value = String(st.dur ? Math.round((t / st.dur) * 1000) : 0);
  const i = S.activeIndex(st.lines, ends, t);
  const playing = !player.paused;
  if (force || i !== nowIdx || frame3.playing !== playing) {
    rowEls.forEach((r, k) => {
      const on = k === i;
      r.root.classList.toggle('now', on);
      const p = on && playing;
      r.play.innerHTML = p ? SVG.pause : SVG.play;
      r.play.setAttribute('aria-label', `${p ? '暫停' : '播放'}第 ${k + 1} 句`);
    });
    if (playing && i >= 0 && i !== nowIdx && !$('rows').contains(document.activeElement?.closest('input'))) follow(rowEls[i].root);
    nowIdx = i;
    frame3.playing = playing;
    $('play').innerHTML = playing ? SVG.pause : SVG.play;
    $('play').setAttribute('aria-label', playing ? '暫停' : '播放');
  }
  const cap = $('cap');
  if (i < 0) { if (cap.firstChild) cap.replaceChildren(); return; }
  if (!st.ktv) { if (cap.children.length || cap.textContent !== st.lines[i].text) cap.replaceChildren(st.lines[i].text); return; }
  const toks = S.tokens(st.lines[i].text).map((x) => x.text);
  const at = S.wordTimes(st.lines[i], ends[i]);
  const n = toks.filter((_, k) => at[k] <= t).length;
  cap.replaceChildren(el('span', { className: 'on', textContent: toks.slice(0, n).join('') }), toks.slice(n).join(''));
}
const calm = matchMedia('(prefers-reduced-motion: reduce)');
function follow(node) { // 播到的句子不在畫面中才捲動
  const b = node.getBoundingClientRect();
  if (b.top < 150 || b.bottom > innerHeight - 40) node.scrollIntoView({ block: 'center', behavior: calm.matches ? 'auto' : 'smooth' });
}

// ---------- 畫面更新迴圈（只在播放時跑） ----------
let raf = 0;
function loop() {
  raf = 0;
  if (st.step === 2) tick2();
  if (st.step === 3) frame3();
  if (!player.paused) raf = requestAnimationFrame(loop);
}
const kick = () => { if (!raf) raf = requestAnimationFrame(loop); };
for (const ev of ['play', 'pause', 'seeked', 'ended', 'loadedmetadata', 'durationchange']) {
  player.addEventListener(ev, () => { if (st.step === 2 && ev !== 'seeked') drawTap(); kick(); });
}

// ---------- 下載 ----------
$('s3').addEventListener('click', (e) => {
  const b = e.target.closest('[data-dl]');
  if (!b) return;
  const make = { srt: () => S.toSrt(st.lines, st.dur), lrc: () => S.toLrc(st.lines, st.dur, st.name), ass: () => S.toAss(st.lines, st.dur, st.name) };
  if (S.untimed(st.lines) === st.lines.length) { toast('還沒有任何一句對好時間'); return; }
  const url = URL.createObjectURL(new Blob([make[b.dataset.dl]()], { type: 'application/octet-stream' }));
  const a = el('a', { href: url, download: `${S.baseName(st.name + '.x')}.${b.dataset.dl}` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast(`已下載 ${a.download}`);
});
$('copy-burn').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(burnPrompt()); toast('已複製，請貼給你的 AI'); } catch { toast('無法自動複製，請換一個瀏覽器再試'); }
});

// ---------- 請人校對 ----------
const proof = mountProof({
  st, $, el, toast, player, SVG, edit, save, saveNow, seekTo, play,
  redraw: () => { drawEdit(); },
  // 從校對連結拿回字幕與聲音，換掉現在這份
  async adopt(p, blob) {
    const file = new File([blob], `${p.name || '字幕'}.${{ 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/aac': 'aac' }[blob.type] || 'm4a'}`, { type: blob.type });
    await setMedia(file);
    Object.assign(st, { name: p.name, script: p.script, sections: p.sections, lines: p.lines, ktv: !!p.ktv, proof: p.proof, next: p.script.length, at: p.lines.length, stop: null, history: [], open: -1, word: -1, note: null });
    await saveNow();
    await put('media', file);
    go(3);
  },
});

// ---------- 啟動 ----------
(async () => {
  drawStep1();
  saved = await load('project');
  if (saved && Array.isArray(saved.lines) && (saved.lines.length || (saved.script || []).length)) {
    $('resume-name').textContent = `上次做到一半：${saved.name || '字幕'}`;
    $('resume-info').textContent = `已對好 ${saved.lines.length - S.untimed(saved.lines)} 句`;
    $('resume').hidden = false;
  } else saved = null;
})();
