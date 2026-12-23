// 字幕工具畫面（/subtitle/）：放入歌曲歌詞 → 跟著唱按一下對時 → 微調與下載
// 歌曲、歌詞、進度都只留在這個瀏覽器（IndexedDB），沒有任何上傳
import * as S from './subtitle-core.js';
import { burnPrompt } from './tools-prompts.js';

const $ = (id) => document.getElementById(id);
const st = { step: 1, name: '', media: null, lines: [], cur: 0, dur: 0, started: false, history: [], open: -1 };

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
  if (!st.lines.length) return;
  const ok = await put('project', { name: st.name, lines: st.lines, cur: st.cur, step: st.step, at: Date.now() });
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
function go(step) {
  player.pause();
  st.step = step;
  document.body.dataset.step = String(step);
  for (const n of [1, 2, 3]) $(`s${n}`).hidden = n !== step;
  $('nav-home').hidden = step !== 1;
  $('nav-back').hidden = step === 1;
  player.playbackRate = 1;
  $('tap-slow').setAttribute('aria-pressed', 'false');
  keepAwake(step === 2);
  if (step === 1) { if (st.lines.length) lyricsBox.value = st.lines.map((l) => l.text).join('\n'); drawStep1(); }
  if (step === 2) { st.started = false; st.cur = nextUntimed(0); seekTo(resumePoint()); drawTap(); }
  if (step === 3) drawEdit();
  scrollTo(0, 0);
}
$('nav-back').addEventListener('click', () => go(st.step === 3 && st.media ? 2 : 1));

// ---------- 步驟 1 ----------
const lyricsBox = $('lyrics');
function drawStep1() {
  const has = !!st.media;
  $('media-info').hidden = !has;
  $('media-name').textContent = has ? st.media.name || '歌曲' : '';
  $('media-len').textContent = has && st.dur ? S.clock(st.dur, false) : '';
  const n = S.parseAny(lyricsBox.value);
  $('lyrics-info').textContent = n.lines.length
    ? `共 ${n.lines.length} 句${n.kind === 'text' ? '。[主歌]、[副歌] 這類標記會自動略過。' : '，已經有時間，可以直接微調。'}`
    : '[主歌]、[副歌] 這類標記會自動略過。';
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
  if (keep && st.lines.length) put('media', file);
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
  start(r.lines, 3);
});

let saved = null; // 上次的進度
async function okToReplace() {
  return !saved || confirm(`上次的「${saved.name || '字幕'}」還沒刪除。開始新的會蓋掉它，要繼續嗎？`);
}
function start(lines, step) {
  saved = null;
  $('resume').hidden = true;
  Object.assign(st, { lines, cur: 0, history: [], open: -1 });
  go(step);
  saveNow();
  if (st.media) put('media', st.media); else kv('readwrite', (s) => s.delete('media')).catch(() => {});
}
$('to-2').addEventListener('click', async () => {
  const r = S.parseAny(lyricsBox.value);
  if (!r.lines.length) { $('s1-need').textContent = '請先貼上歌詞'; lyricsBox.focus(); return; }
  if (r.kind === 'text' && !st.media) { $('s1-need').textContent = '請先選擇歌曲'; $('pick').focus(); return; }
  if (r.kind !== 'text') { if (await okToReplace()) start(r.lines, 3); return; }
  // 回上一步沒改歌詞：保留已經對好的時間
  if (st.lines.length && st.lines.length === r.lines.length && st.lines.every((l, i) => l.text === r.lines[i].text)) { go(2); save(); return; }
  if (st.lines.some((l) => l.start !== null) && !confirm('歌詞改過了，要重新對時嗎？已經對好的時間會清掉。')) return;
  if (await okToReplace()) start(r.lines, 2);
});

$('resume-go').addEventListener('click', async () => {
  const p = saved;
  const f = await load('media');
  if (f) { try { await setMedia(f); } catch { /* 檔案壞了就當沒有 */ } }
  Object.assign(st, { name: p.name, lines: p.lines, cur: p.cur || 0, history: [], open: -1 });
  lyricsBox.value = p.lines.map((l) => l.text).join('\n');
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
function resumePoint() {
  const p = st.cur > 0 ? st.lines[st.cur - 1].start : null;
  return p === null ? 0 : Math.max(0, p - 2);
}
// 下一個還沒對時的句子；全部對好就回句數
function nextUntimed(from) {
  const i = st.lines.findIndex((l, k) => k >= from && l.start === null);
  return i < 0 ? st.lines.length : i;
}
function drawTap() {
  const { lines, cur } = st;
  const n = lines.length;
  const prev = cur > 0 ? lines[cur - 1] : null;
  $('tap-ptime').textContent = prev && prev.start !== null ? S.clock(prev.start) : '';
  $('tap-prev').textContent = prev ? prev.text : '前奏';
  $('tap-cur').textContent = cur < n ? lines[cur].text : '最後一句對好了';
  $('tap-next').textContent = cur + 1 < n ? lines[cur + 1].text : '';
  $('tap-count').textContent = `已對好 ${n - S.untimed(lines)} 句，共 ${n} 句`;
  const running = st.started && !player.paused;
  $('tap').textContent = cur >= n ? '去檢查字幕' : !running ? (cur > 0 || st.started ? '繼續播放' : '開始播放') : '這一句開始了';
  $('tap-guide').textContent = cur >= n ? '全部對好了，下一頁可以逐句試聽和修正' : running ? '聽到中間這一句開始唱，就按一下' : '先按播放。聽到中間這一句開始唱，就按一下大按鈕';
  $('tap-pause').disabled = !running;
  $('tap-undo').disabled = cur === 0;
  $('tap-end').disabled = !running || !prev || prev.end !== null;
}
function tick2() {
  $('tap-clock').textContent = `${S.clock(player.currentTime, false)} / ${S.clock(st.dur, false)}`;
  $('tap-bar').style.width = `${st.dur ? (player.currentTime / st.dur) * 100 : 0}%`;
}
const tapTime = () => Math.max(0, player.currentTime - S.TAP_DELAY * player.playbackRate);
async function tap() {
  if (st.cur >= st.lines.length) { go(3); save(); return; }
  if (player.paused) {
    if (player.ended) seekTo(resumePoint());
    st.started = await play() || st.started;
    drawTap();
    return;
  }
  const i = st.cur;
  const prev = i > 0 ? st.lines[i - 1].start : null;
  const t = Math.round(Math.max(tapTime(), prev === null ? 0 : prev + S.MIN_GAP) * 1000) / 1000;
  st.lines = st.lines.map((l, k) => {
    if (k === i) return { ...l, start: t, end: null };
    if (k === i - 1 && l.end !== null && l.end > t) return { ...l, end: null };
    // 後面已對好、卻早於這一下的句子要重新對時
    return k > i && l.start !== null && l.start <= t ? { ...l, start: null, end: null } : l;
  });
  st.cur = nextUntimed(i + 1);
  $('tap').classList.add('hit');
  setTimeout(() => $('tap').classList.remove('hit'), 120);
  if (navigator.vibrate) navigator.vibrate(15);
  drawTap();
  save();
}
$('tap').addEventListener('click', tap);
$('tap-end').addEventListener('click', () => {
  const i = st.cur - 1;
  if (i < 0) return;
  const t = tapTime();
  if (t > st.lines[i].start + 0.2) { st.lines = st.lines.map((l, k) => (k === i ? { ...l, end: Math.round(t * 1000) / 1000 } : l)); drawTap(); save(); toast('字幕會在這裡先消失'); }
});
$('tap-undo').addEventListener('click', async () => {
  if (!st.cur) return;
  st.cur = Math.min(st.cur, st.lines.length) - 1;
  const was = st.lines[st.cur].start;
  st.lines = st.lines.map((l, k) => (k === st.cur ? { ...l, start: null, end: null } : l));
  if (was !== null) seekTo(was - 3);
  drawTap();
  st.started = await play() || st.started;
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
  if (st.cur > 0 && !confirm('要清掉已經對好的時間，從第一句重來嗎？')) return;
  player.pause();
  st.lines = st.lines.map((l) => ({ ...l, start: null, end: null, hold: false }));
  st.cur = 0;
  st.started = false;
  seekTo(0);
  drawTap();
  save();
});
// 空白鍵＝大按鈕（不論焦點在哪個按鈕上）；Enter 仍可操作其他按鈕
for (const type of ['keydown', 'keyup']) {
  document.addEventListener(type, (e) => {
    if (st.step !== 2 || e.code !== 'Space') return;
    e.preventDefault();
    if (type === 'keydown' && !e.repeat) tap();
  });
}

// ---------- 步驟 3：微調 ----------
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const SVG = {
  play: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.5v11l9-5.5z"/></svg>',
  pause: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z"/></svg>',
};
let ends = [];
let rowEls = [];
let nowIdx = -2;

function edit(fn, { redraw = true } = {}) {
  const before = st.lines;
  const next = fn(before);
  if (next === before) return;
  st.history.push(before);
  if (st.history.length > 100) st.history.shift();
  st.lines = next;
  $('undo').disabled = false;
  if (redraw) drawRows(); else refreshTimes();
  save();
}
$('undo').addEventListener('click', () => {
  if (!st.history.length) return;
  st.lines = st.history.pop();
  st.open = -1;
  $('undo').disabled = !st.history.length;
  drawRows();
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
  drawRows();
  frame3(true);
}
$('add-media').addEventListener('click', () => $('file').click());

function refreshTimes() { // 只更新時間文字與間奏提示，不重建輸入框（保留焦點）
  ends = S.endTimes(st.lines, st.dur);
  st.lines.forEach((l, i) => {
    const r = rowEls[i];
    if (!r) return;
    r.time.textContent = l.start === null ? '未對時' : S.clock(l.start);
    r.root.classList.toggle('miss', l.start === null);
    r.minus.disabled = r.plus.disabled = l.start === null;
    r.play.disabled = !st.media || l.start === null;
    const g = i + 1 < st.lines.length ? S.gapAfter(st.lines, i, st.dur) : 0;
    r.gap.hidden = !(g >= 2 || l.hold);
    r.gapText.textContent = l.hold ? '字幕會留到下一句。' : `這裡有 ${Math.round(g)} 秒沒有字幕。`;
    r.gapBtn.textContent = l.hold ? '改成唱完就消失' : '讓上一句留著';
  });
  const miss = S.untimed(st.lines);
  $('dl-warn').hidden = !miss;
  $('dl-warn').textContent = miss ? `還有 ${miss} 句沒有對時，下載時會略過這幾句。` : '';
  nowIdx = -2;
}

function drawRows() {
  const box = $('rows');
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
    input.addEventListener('change', () => edit((L) => L.map((x, k) => (k === i ? { ...x, text: input.value.trim() } : x)), { redraw: false }));
    const more = btn('sb-ic num', `${nth}的更多操作`, '⋯', () => { st.open = st.open === i ? -1 : i; drawRows(); });
    more.setAttribute('aria-expanded', String(st.open === i));
    const root = el('div', { className: 'sb-line' }, el('div', { className: 'sb-cells' }, playB, el('div', { className: 'sb-adj' }, minus, time, plus), input, more));
    if (st.open === i) {
      const t = (text, fn, off) => el('button', { type: 'button', className: 'btn', textContent: text, onclick: fn, disabled: !!off });
      root.append(el('div', { className: 'sb-tools' },
        t('開始時間設為目前播放位置', () => edit((L) => S.setStart(L, i, player.currentTime, st.dur)), !st.media),
        t('從這句重新對時', () => {
          if (!confirm(`第 ${i + 1} 句之後的時間會清掉，要重新對時嗎？`)) return;
          st.history = [];
          st.lines = st.lines.map((x, k) => (k >= i ? { ...x, start: null, end: null, hold: false } : x));
          st.cur = i; st.open = -1;
          go(2);
          save();
        }, !st.media),
        t('在後面加一句', () => { st.open = -1; edit((L) => [...L.slice(0, i + 1), { text: '新的一句', start: null, end: null, hold: false }, ...L.slice(i + 1)]); rowEls[i + 1].input.select(); }),
        t('刪除這句', () => { st.open = -1; edit((L) => L.filter((_, k) => k !== i)); toast('已刪除，按「復原」可以拿回來'); }, st.lines.length < 2)));
    }
    const gapText = el('span');
    const gapBtn = el('button', { type: 'button', className: 'sb-link', onclick: () => edit((L) => L.map((x, k) => (k === i ? { ...x, hold: !x.hold } : x)), { redraw: false }) });
    const gap = el('div', { className: 'sb-gap' }, gapText, gapBtn);
    return { root, play: playB, minus, plus, time, input, gap, gapText, gapBtn };
  });
  box.replaceChildren(...rowEls.flatMap((r) => [r.root, r.gap]));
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
  const toks = S.tokens(st.lines[i].text);
  const sum = toks.reduce((n, x) => n + x.weight, 0);
  const r = S.sungRatio(st.lines[i].start, ends[i], t) * sum;
  let acc = 0;
  let done = '';
  let rest = '';
  for (const k of toks) { if (acc < r) done += k.text; else rest += k.text; acc += k.weight; }
  cap.replaceChildren(el('span', { className: 'on', textContent: done }), rest);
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

// ---------- 啟動 ----------
(async () => {
  drawStep1();
  saved = await load('project');
  if (saved && Array.isArray(saved.lines) && saved.lines.length) {
    $('resume-name').textContent = `上次做到一半：${saved.name || '字幕'}`;
    $('resume-info').textContent = `已對好 ${saved.lines.length - S.untimed(saved.lines)} 句，共 ${saved.lines.length} 句`;
    $('resume').hidden = false;
  } else saved = null;
})();
