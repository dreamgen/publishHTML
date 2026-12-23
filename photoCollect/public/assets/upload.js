// 攝影師手機上傳頁：協調層（選擇畫面、輪站選項、Google 登入、完成摘要）
// 所有伺服器／使用者字串一律用 textContent 插入，不使用 innerHTML。
import { dateRangeText, groupByDay } from './days.js';
import { $, el, say, fmtDateTime, fmtDay, store, getDeviceId, show } from './upload-core.js';
import { postVideo } from './upload-video.js';
import { createTagController } from './upload-tags.js';
import { postImport, createImportController } from './upload-import.js';
import { createUploadQueue } from './upload-queue.js';
import { buildTagPicker, newTagState, tagsPayload, missingRequired, urgentBanner, tagDims } from './upload-tagui.js';

const NO_CODE = new Set(['', '_app']);

// 其餘畫面（訊息、選擇、上傳中、完成）預先放在 <template>，爬蟲讀不到這些 UI 字樣；這裡先載入，後面的程式才抓得到元素
{
  const tpl = $('tpl-views');
  if (tpl && tpl.content) $('app').append(tpl.content);
}

const deviceId = getDeviceId();
const path = location.pathname.replace(/\/+$/, '');
const code = decodeURIComponent(path.split('/')[2] || '');
const API = `/api/u/${encodeURIComponent(code)}`;
let info = null;

// ============ 狀態一：選擇 ============
const P = { groups: new Set(), segment: 'auto', files: [], inited: false, rotMode: 'follow', rotStation: '', tagState: newTagState() };
const groupBtns = new Map(); // 小隊名稱 → 上方小隊 chip（輪站「跟著小隊走」會同步）

const curRot = () => (P.segment.startsWith('rot:') ? ((info && info.rotations) || []).find((r) => `rot:${r.id}` === P.segment) : null);
function segmentValue() {
  const r = curRot();
  if (!r) return P.segment;
  return P.rotMode === 'fixed' && P.rotStation ? P.rotStation : 'auto';
}
function setOnlyGroup(g) {
  P.groups = new Set([g]);
  for (const [name, b] of groupBtns) b.setAttribute('aria-pressed', name === g ? 'true' : 'false');
}

function applySummary() {
  const parts = [];
  const r = curRot();
  if (P.groups.size) parts.push([...P.groups].join('、'));
  if (r) parts.push(P.rotMode === 'fixed' && P.rotStation ? `關卡：${r.stations.find((x) => x.segment === P.rotStation)?.name || ''}` : `${r.title}（依小隊判斷關卡）`);
  else parts.push(P.segment === 'auto' ? '環節：自動' : `環節：${((info && info.segments) || []).find((x) => x.name === P.segment)?.title || P.segment}`);
  return parts;
}

const tagCtrl = createTagController({
  getSession: () => queue.getSession(),
  getInfo: () => info,
  api: API,
  deviceId,
  say,
});

const importCtrl = createImportController({
  getInfo: () => info,
  getUploaderName: () => $('uploader').value.trim(),
  api: API,
  show,
  say,
  applySummary,
  onStartImport: (quick, sel) => queue.startUpload(null, quick, sel),
});

const queue = createUploadQueue({
  code,
  api: API,
  deviceId,
  getInfo: () => info,
  getFiles: () => P.files,
  getQuickMeta: () => ({ uploader: $('uploader').value.trim(), groups: [], segment: 'auto', original: false, quick: true }),
  getBatchMeta: () => { const t = tagsPayload(P.tagState); return { uploader: $('uploader').value.trim(), groups: [...P.groups], tags: t.tags, ftags: t.ftags, segment: segmentValue(), original: $('original').checked }; },
  show,
  say,
  tagCtrl,
  postImportFn: postImport,
  postVideoFn: postVideo,
  onBackToPick: backToPick,
  onDone: showDone,
});

function showMsg(title, text, retry, albumUrl) {
  $('msg-title').textContent = title;
  $('msg-text').textContent = text;
  $('msg-event').textContent = info?.event?.name || '活動照片上傳';
  $('msg-retry').hidden = !retry;
  // 有開放相簿時，以「開啟活動相簿」為主要動作
  $('msg-album').hidden = !albumUrl;
  if (albumUrl) $('msg-album').href = albumUrl;
  show('msg');
}
$('msg-retry').addEventListener('click', () => { show('loading'); boot(); });

async function fetchInfo() {
  const r = await fetch(`${API}/info?device=${encodeURIComponent(deviceId)}`, { cache: 'no-store' });
  if (r.status === 404) return { notFound: true };
  if (!r.ok) throw new Error('http ' + r.status);
  return { data: await r.json() };
}

async function boot() {
  let res;
  try {
    res = await fetchInfo();
  } catch (_) {
    return showMsg('無法連線', '目前連不上伺服器，請檢查網路後再試一次。', true);
  }
  if (res.notFound) return showMsg('連結無效或已更換', '連結無效或已更換，請向主辦者索取新連結。');
  info = res.data;
  store.set('mv.lastCode', code);
  if (!info.is_open) {
    if (info.stage === 'planning') {
      const when = info.opens_at ? fmtDateTime(info.opens_at) : '';
      return showMsg('尚未開放', when ? `尚未開放，將於 ${when} 開放。` : '尚未開放，請等主辦者通知。');
    }
    if (info.album_url) {
      return showMsg('上傳已結束', '上傳已結束，謝謝你的參與。大家拍的照片都整理在活動相簿，歡迎去看看！', false, info.album_url);
    }
    return showMsg('上傳已結束', '上傳已結束，謝謝你的參與。');
  }
  initPick();
  show('pick');
  queue.checkPending();
  initAuthBlock();
  if (location.hash === '#import' && info.import !== false) $('imp-open').click(); // 從管理頁的「貼連結匯入」過來
}

function paintRot() {
  const box = $('rot-panel');
  const r = curRot();
  box.hidden = !r;
  if (!r) return;
  const radio = (v, label, hint) => el('button', {
    type: 'button',
    role: 'radio',
    class: 'rot-mode',
    'aria-checked': String(P.rotMode === v),
    onclick: () => { P.rotMode = v; paintRot(); },
  }, el('b', {}, label), el('span', {}, hint));
  const kids = [
    el('h2', { class: 'sec-h', id: 'rot-h' }, `你是怎麼拍「${r.title}」的？`),
    el('div', { class: 'rot-modes', role: 'radiogroup', 'aria-labelledby': 'rot-h' },
      radio('follow', '跟著小隊走', '例如帶隊老師、家長'), radio('fixed', '固定在某一關', '例如關主、駐點攝影')),
  ];
  const groupsInRot = r.rows.map((x) => x.group);
  if (P.rotMode === 'follow') {
    kids.push(el('div', { class: 'rot-q' }, '跟著哪一隊？'), el('div', { class: 'chips' }, ...groupsInRot.map((g) => el('button', {
      type: 'button',
      class: 'chip',
      'aria-pressed': String(P.groups.has(g)),
      onclick: () => { setOnlyGroup(g); paintRot(); },
    }, g))));
  } else {
    kids.push(el('div', { class: 'rot-q' }, '守在哪一關？'), el('div', { class: 'rot-stations' }, ...r.stations.map((s) => el('button', {
      type: 'button',
      class: 'rot-station',
      'aria-pressed': String(P.rotStation === s.segment),
      onclick: () => { P.rotStation = s.segment; paintRot(); },
    }, el('span', { class: 'rot-name' }, s.name), el('span', { class: 'rot-place' }, s.place || '')))));
  }
  const rows = [];
  const follow = P.rotMode === 'follow';
  const picked = groupsInRot.filter((g) => P.groups.has(g));
  r.slots.forEach((sl, t) => {
    let text = '';
    let muted = false;
    if (follow) {
      if (picked.length !== 1) { text = picked.length ? '勾了多隊，無法判斷' : '請先選小隊'; muted = true; }
      else {
        const c = r.rows.find((x) => x.group === picked[0]).cells[t];
        if (c < 0) { text = r.free_segment ? '輪空 → 自由活動' : '輪空'; muted = true; } else text = r.stations[c].name;
      }
    } else {
      const si = r.stations.findIndex((s) => s.segment === P.rotStation);
      if (si < 0) { text = '請先選關卡'; muted = true; }
      else {
        const gs = r.rows.filter((x) => x.cells[t] === si).map((x) => x.group);
        if (gs.length) text = `${r.stations[si].name} · ${gs.join('、')}`; else { text = '本段無隊伍（空檔）'; muted = true; }
      }
    }
    const dayTag = r.days && r.days.length > 1 && sl.day ? `第${sl.day}天 ` : '';
    rows.push(el('div', { class: 'rot-row' }, el('span', { class: 'rot-t' }, `${dayTag}${sl.start}–${sl.end}`), el('span', { class: muted ? 'rot-v muted' : 'rot-v' }, text)));
  });
  kids.push(el('div', { class: 'rot-preview', role: 'status' }, el('div', { class: 'rot-pt' }, '照片會這樣歸類'), ...rows));
  box.replaceChildren(...kids);
}

function paintWho() {
  const n = $('uploader').value.trim();
  $('who-text').textContent = n ? `${n}（記在這支手機）` : '未填（可之後補）';
}

// 分批模式：還沒選照片，或必填的標籤還沒選（輪站「固定關卡」時小隊由輪站表反推，不檢查）
function missingHint() {
  if (!P.files.length) return '請先選擇照片';
  const st = { ...P.tagState, groups: P.groups };
  const miss = missingRequired(info, st, { skipGroups: !!(curRot() && P.rotMode === 'fixed') });
  return miss.length ? `請先選擇${miss.join('、')}` : '';
}
const readyToStart = () => !missingHint();

function refreshPick() {
  const n = P.files.length;
  $('pick-label').textContent = n ? `已選 ${n} ${info?.video ? '個檔案' : '張'}，點此重選` : (info?.video ? '從相簿選擇照片或影片（可多選）' : '從相簿選擇（可多選）');
  const hint = missingHint();
  const b = $('start-btn');
  b.disabled = !!hint;
  b.setAttribute('aria-disabled', hint ? 'true' : 'false');
  b.textContent = hint || `上傳 ${n} ${info?.video ? '個檔案' : '張'} ↑`;
  if (!info) return;
  const parts = applySummary();
  $('more-sum').textContent = parts.join(' · ');
  const line = $('apply-line');
  line.replaceChildren(...(n ? [el('span', {}, '套用：'), ...parts.map((t, i) => el('span', { class: i === parts.length - 1 && !P.groups.size ? 'apply-chip muted' : 'apply-chip' }, t))] : []));
}

function setMode(m, user) {
  P.mode = m;
  if (user) store.set('mv.uploadMode', m);
  $('quick').hidden = m !== 'quick';
  $('batch').hidden = m !== 'batch';
  $('batch-foot').hidden = m !== 'batch';
  $('who-sec').hidden = m !== 'batch';
  if (user) { say(m === 'batch' ? '已切換到分批分類上傳' : '已切換到快速上傳'); (m === 'batch' ? $('pick-btn') : $('quick-btn')).focus(); }
  refreshPick();
}

function initPick() {
  const ev = info.event || {};
  $('pick-event').textContent = ev.name || '活動照片上傳';
  document.title = (ev.name ? ev.name + '｜' : '') + '活動照片上傳';
  const sub = [];
  if (ev.date) sub.push(dateRangeText(ev));
  if (ev.location) sub.push(ev.location);
  if (info.closes_at) sub.push('開放上傳至 ' + fmtDay(info.closes_at));
  $('pick-sub').textContent = sub.join(' · ');
  const mineN = Math.max(info.device_count || 0, info.me?.count || 0);
  $('pick-mine').hidden = !mineN;
  $('pick-mine').href = `/u/${encodeURIComponent(code)}/mine`;
  $('pick-mine').textContent = `查看、修改我上傳的 ${mineN} 張照片`;
  const albumUrl = info.album_url || '';
  $('pick-album').hidden = !albumUrl;
  if (albumUrl) $('pick-album').href = albumUrl;
  $('pick-actions').hidden = !mineN && !albumUrl;

  const notice = (info.notice || '').trim();
  const short = Array.from(notice).length > 60 ? Array.from(notice).slice(0, 58).join('') + '…' : notice;
  $('notice-short').textContent = short;
  $('notice-text').textContent = notice;
  $('notice-more').hidden = short === notice;
  const vOn = !!info.video;
  $('file-input').accept = vOn ? 'image/*,video/mp4,video/quicktime,video/webm,video/*' : 'image/*';
  const ql = document.querySelector('#quick-btn .quick-label');
  const qs = document.querySelector('#quick-btn .quick-sub');
  if (ql) ql.textContent = vOn ? '選照片／影片，馬上上傳' : '選照片，馬上上傳';
  if (qs) qs.textContent = vOn ? '可一次選多張照片或短片；影片直接存入雲端硬碟' : '可一次選很多張，會自動壓縮、保留拍攝時間';
  paintQuota();
  $('urgent-slot').replaceChildren(...[urgentBanner(info)].filter(Boolean));
  paintBatchTags();
  if (P.inited) { paintWho(); return refreshPick(); }
  P.inited = true;

  const saved = store.get('mv.name');
  if (saved) $('uploader').value = saved;
  prefillName();
  $('uploader').addEventListener('input', () => { store.set('mv.name', $('uploader').value.trim()); paintWho(); refreshPick(); });
  $('notice-more').addEventListener('click', () => {
    const open = $('notice-text').hidden;
    $('notice-text').hidden = !open;
    $('notice-more').setAttribute('aria-expanded', String(open));
    $('notice-more').textContent = open ? '收合' : '完整說明';
  });
  $('to-batch').addEventListener('click', () => setMode('batch', true));
  $('to-quick').addEventListener('click', () => setMode('quick', true));
  $('who-edit').addEventListener('click', () => { $('who-sec').hidden = !$('who-sec').hidden; if (!$('who-sec').hidden) $('uploader').focus(); });
  $('quick-btn').addEventListener('click', () => { P.quickPick = true; $('file-input').click(); });
  paintWho();
  $('original').addEventListener('change', () => {
    $('pick-sub2').textContent = $('original').checked ? '會傳送原始檔案，檔案較大、需要較多時間' : '會自動壓縮到 2560 像素，保留拍攝時間';
  });

  const groups = info.groups || [];
  $('sec-groups').hidden = !groups.length;
  for (const g of groups) {
    const b = el('button', { type: 'button', class: 'chip', 'aria-pressed': 'false' }, g);
    b.addEventListener('click', () => {
      if (P.groups.has(g)) P.groups.delete(g); else P.groups.add(g);
      b.setAttribute('aria-pressed', P.groups.has(g) ? 'true' : 'false');
      paintRot();
      refreshPick();
    });
    groupBtns.set(g, b);
    $('group-list').append(b);
  }

  const segs = info.segments || [];
  $('sec-segments').hidden = !segs.length;
  const opts = [{ value: 'auto', name: '依拍攝時間自動判斷', time: '建議' }];
  const rots = info.rotations || [];
  const listSegs = segs.filter((s) => !s.kind && !s.rotation_slot);
  for (const r of rots) {
    const days = r.days && r.days.length > 1 ? r.days : [r.day];
    for (const d of days) {
      const sl = r.slots.filter((x) => !d || x.day === d);
      listSegs.push({ name: `rot:${r.id}`, title: days.length > 1 ? `${r.title}（跨日）` : r.title, day: d, date: (sl[0] && sl[0].date) || r.date, start: sl[0].start, end: sl[sl.length - 1].end, rot: r });
    }
  }
  listSegs.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.day || 0) - (b.day || 0) || a.start.localeCompare(b.start));
  for (const g of groupByDay(listSegs)) {
    if (g.label) opts.push({ head: g.label + (g.today ? ' · 今天' : ''), today: g.today });
    opts.push(...g.items.map((s) => ({
      value: s.name,
      name: g.label || s.rot ? s.title || s.name : s.name,
      time: `${s.start}–${s.end}`,
      aria: s.rot ? `${s.title}，${s.rot.stations.length} 個關卡同時進行` : s.name,
      sub: s.rot ? `${s.rot.stations.length} 個關卡同時進行${s.rot.rows.some((x) => x.cells.includes(-1)) ? '，有輪空' : ''}` : '',
    })));
  }
  const btns = [];
  for (const o of opts) {
    if (o.head) {
      $('segment-list').append(el('div', { class: 'seg-day' + (o.today ? ' is-today' : '') }, o.head));
      btns.push(null);
      continue;
    }
    const b = el('button', { type: 'button', class: 'seg', role: 'radio', 'aria-checked': o.value === P.segment ? 'true' : 'false', 'aria-label': o.aria ? `${o.aria} ${o.time}` : null },
      el('span', { class: 'seg-dot' }),
      o.sub ? el('span', { class: 'seg-name' }, el('b', {}, o.name), el('span', { class: 'seg-sub' }, o.sub)) : el('span', { class: 'seg-name' }, o.name),
      el('span', { class: 'seg-time' }, o.time));
    b.addEventListener('click', () => {
      P.segment = o.value;
      btns.forEach((x, i) => { if (x) x.setAttribute('aria-checked', opts[i].value === P.segment ? 'true' : 'false'); });
      paintRot();
      refreshPick();
    });
    btns.push(b);
    $('segment-list').append(b);
  }
  paintRot();
  paintBatchTags();

  $('pick-btn').addEventListener('click', () => { P.quickPick = false; $('file-input').click(); });
  $('file-input').addEventListener('change', () => {
    P.files = Array.from($('file-input').files || []);
    if (P.quickPick && P.files.length) { P.quickPick = false; queue.startUpload(null, true); return; }
    refreshPick();
    say(`已選 ${P.files.length} 張照片`);
  });
  $('start-btn').addEventListener('click', () => { if (readyToStart()) queue.startUpload(); });
  $('again-btn').addEventListener('click', backToPick);
  setMode(store.get('mv.uploadMode') === 'batch' ? 'batch' : 'quick');
  importCtrl.initImport();
}

// 訪客活動：顯示還能收幾張，不提供原圖
function paintQuota() {
  const g = info.guest;
  const box = $('quota');
  box.hidden = !g;
  $('original-row').hidden = !!g;
  if (!g) return;
  $('original').checked = false;
  box.classList.toggle('low', g.left < 20);
  box.replaceChildren(el('b', {}, g.left ? `還可以收 ${g.left} 張` : '已經收滿了'),
    el('span', {}, g.left ? `這場活動最多收 ${g.max_photos} 張，請先挑最好的幾張再傳。只收照片，不收影片。` : `這場活動最多收 ${g.max_photos} 張。還想傳照片，請聯絡主辦者。`));
}
async function refreshQuota() {
  if (!info?.guest) return;
  try { const r = await fetchInfo(); if (r.data) { info = r.data; paintQuota(); } } catch (_) { /* 沿用舊數字 */ }
}

// 分批模式的標籤：小隊沿用原本的區塊（必填或急徵時移到上方），集合與一般標籤由 upload-tagui 畫
function paintBatchTags() {
  if (!info) return;
  const gd = tagDims(info).find((d) => d.id === 'grp');
  const secG = $('sec-groups');
  if (gd) {
    secG.hidden = gd.place === 'none';
    secG.classList.toggle('urgent', !!gd.urgent);
    secG.querySelector('.sec-hint').textContent = gd.urgent ? '急徵' : '可複選';
    secG.querySelector('.sec-hint').className = gd.urgent ? 'sec-hint urgent-badge' : 'sec-hint';
    const h3 = $('grp-h');
    h3.textContent = `照片裡有哪些${gd.name}？`;
    if (gd.show === 'req') h3.append(el('span', { class: 'req-mark', 'aria-label': '必填' }, ' *'));
  }
  const { main, moreInner } = buildTagPicker(info, P.tagState, () => refreshPick(), { skip: ['grp'], bare: true });
  const top = [];
  if (gd && gd.place === 'main') top.push(secG);
  $('req-tags').replaceChildren(...top, ...main);
  if (gd && gd.place !== 'main') $('more').querySelector('.more-body').prepend(secG);
  $('opt-tags').replaceChildren(...moreInner);
  $('req-tags').hidden = !$('req-tags').children.length;
}

function backToPick() {
  queue.endSession();
  P.files = [];
  $('file-input').value = '';
  refreshPick();
  show('pick');
  queue.checkPending();
  refreshQuota();
}

// ---------- Google 登入（選用；整段失敗也不能影響上傳） ----------
let authMod = null;
let authStarted = false;
let acctKey = '';

function prefillName() {
  const n = info?.me?.name;
  const inp = $('uploader');
  if (n && inp && !inp.value.trim()) { inp.value = String(n).slice(0, 24); if (P.inited) { paintWho(); refreshPick(); } }
}

async function initAuthBlock() {
  if (authStarted) return;
  authStarted = true;
  try {
    authMod = await import('./auth.js'); // 動態載入：離線或檔案載入失敗時，上傳頁照常運作
    if (!(await authMod.initAuth())) return;
    authMod.onAuthChange(onAuthChanged);
    $('acct-sec').hidden = false;
    paintAcct();
  } catch (_) { authMod = null; }
}

async function onAuthChanged() {
  try {
    const r = await fetchInfo();
    if (r.data) info = r.data;
  } catch (_) { /* 用舊資料 */ }
  prefillName();
  paintAcct();
}

function paintAcct() {
  if (!authMod) return;
  const box = $('acct-sec');
  const user = authMod.currentMe().user;
  const key = user ? `u:${user.sub}:${info?.me?.count ?? 0}` : 'anon';
  if (key === acctKey) return;
  acctKey = key;
  if (!user) {
    box.replaceChildren(el('div', { class: 'ac-up-line' }, '登入 Google 可記錄你上傳過的活動（選用）'), authMod.googleButton({ size: 'medium' }));
    return;
  }
  const name = info?.me?.name || user.name || user.email || '';
  const count = info?.me?.count ?? 0;
  const out = el('button', { type: 'button', class: 'ac-link' }, '登出');
  out.addEventListener('click', () => { out.disabled = true; authMod.logout(); });
  box.replaceChildren(el('div', { class: 'ac-up-line' }, `已登入：${name}，你在這個活動上傳了 ${count} 張`, out));
}

// ============ 狀態三：完成 ============
function paintNeed() {
  const list = (info.progress?.by_segment || []).filter((s) => s.target > 0);
  $('need-sec').hidden = !list.length;
  const box = $('need-list');
  box.replaceChildren();
  const missing = [];
  for (const s of list) {
    const ok = s.have >= s.target;
    if (!ok) missing.push(s.name);
    const pct = Math.min(100, Math.round((s.have / s.target) * 100));
    const note = el('span', { class: 'need-note ' + (ok ? 'ok' : 'low') });
    note.textContent = ok ? `${s.have} 張 · 足夠` : `${s.have} / ${s.target} 張 · 還缺`;
    const name = el('span', { class: 'need-name' });
    name.textContent = s.name;
    const fill = el('span', {});
    fill.style.width = pct + '%';
    box.append(el('div', { class: 'need-item' },
      el('div', { class: 'need-top' }, name, note),
      el('div', { class: 'need-bar' + (ok ? '' : ' low'), role: 'progressbar', 'aria-label': s.name, 'aria-valuemin': '0', 'aria-valuemax': String(s.target), 'aria-valuenow': String(Math.min(s.have, s.target)) }, fill)));
  }
  const warn = $('need-warn');
  if (missing.length) {
    const q = missing.map((n) => `「${n}」`);
    const joined = q.length > 1 ? q.slice(0, -1).join('、') + '與' + q[q.length - 1] : q[0];
    warn.textContent = `還缺${joined}的照片，有拍到的話歡迎補傳。`;
    warn.hidden = false;
  } else {
    warn.hidden = true;
  }
}

async function showDone() {
  const c = queue.getCounts();
  const prevDevice = info.device_count || 0;
  const prevMe = info.me?.count || 0;
  const uploaded = c.done;
  const skipped = c.skip;
  const failed = c.fail + c.toobig;
  let fresh = null;
  try { fresh = (await fetchInfo()).data || null; } catch (_) { /* 用舊資料 */ }
  if (fresh) info = fresh;
  const deviceTotal = Math.max(info.device_count || 0, prevDevice + uploaded);
  info.device_count = deviceTotal;

  $('ok-h').textContent = uploaded ? `謝謝你，已上傳 ${uploaded} 張` : '沒有新的照片需要上傳';
  const sub = $('ok-sub');
  sub.replaceChildren();
  const lines = [];
  if (skipped) lines.push(`另有 ${skipped} 張已經有人傳過，自動略過。`);
  if (failed) lines.push(`有 ${failed} 張沒有傳成功，之後可以再試一次。`);
  lines.push(`這支手機累計上傳 ${deviceTotal} 張。`);
  if (info.me) {
    info.me.count = Math.max(info.me.count || 0, prevMe + uploaded);
    lines.push(`你的帳號累計上傳 ${info.me.count} 張。`);
    paintAcct();
  }
  lines.forEach((t, i) => { if (i) sub.append(document.createElement('br')); sub.append(t); });

  $('mine-link').href = `/u/${encodeURIComponent(code)}/mine`;
  const albumUrl = info.album_url || '';
  $('done-album-link').hidden = !albumUrl;
  if (albumUrl) $('done-album-link').href = albumUrl;
  paintNeed();
  show('done');
  say($('ok-h').textContent);
}

// ---------- 啟動與 PWA ----------
if (NO_CODE.has(code)) {
  const last = store.get('mv.lastCode');
  if (last && !NO_CODE.has(last)) location.replace('/u/' + encodeURIComponent(last));
  else showMsg('找不到上傳連結', '請從主辦者提供的連結或 QR Code 開啟這個頁面。');
} else {
  boot();
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => { /* 不支援或被封鎖就算了 */ });
}
