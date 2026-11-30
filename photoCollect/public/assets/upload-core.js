// 上傳頁共用基礎工具：DOM、localStorage、裝置碼、畫面切換、Screen Wake Lock、錯誤訊息對照

export const $ = (id) => document.getElementById(id);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const pad = (n) => String(n).padStart(2, '0');

export function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c != null) e.append(c);
  return e;
}

export function say(text) { // aria-live 播報
  const live = $('live');
  if (!live) return;
  live.textContent = '';
  setTimeout(() => { live.textContent = text; }, 50);
}

export function fmtDateTime(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDay(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : `${d.getMonth() + 1}/${d.getDate()}`;
}

// ---------- localStorage（可能不可用，全部包 try） ----------
export const store = {
  get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* 忽略 */ } },
};

export function randomId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function getDeviceId() {
  let id = store.get('mv.device');
  if (!id) {
    id = randomId();
    store.set('mv.device', id);
  }
  return id;
}

export const VIEWS = ['loading', 'msg', 'pick', 'import', 'upload', 'done'];
export function show(name) {
  for (const v of VIEWS) $('view-' + v).hidden = v !== name;
  const focusId = { msg: 'msg-title', pick: 'pick-event', upload: 'up-title', done: 'ok-h' }[name];
  if (focusId) $(focusId).focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

export const REASONS = {
  upload_closed: '上傳已結束',
  import_daily_limit: '今天的連結匯入已達上限',
  import_disabled: '主辦者已關閉連結匯入',
  list_expired: '清單已過期，請重新貼連結',
  source_gone: 'Google 上已無法存取這個檔案',
  too_large: '檔案太大，超過上限',
  bad_type: '不支援的檔案格式',
  event_full: '本活動數量已達上限',
  video_disabled: '這個活動未開放上傳影片',
  gdrive_not_connected: '尚未連結影片雲端硬碟',
  gdrive_copy_failed: '影片轉存到雲端硬碟失敗，稍後可重試',
  drive_rate_limited: 'Google 雲端硬碟暫時限制存取，稍後可重試',
  upload_incomplete: '雲端硬碟尚未收到完整影片',
  invalid_token: '上傳憑證已過期',
  invalid: '檔案資料有誤',
  not_found: '連結已失效',
};

// ---------- Screen Wake Lock（支援才用） ----------
let wakeLock = null;
export async function acquireWakeLock() {
  try {
    if (!('wakeLock' in navigator) || wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (_) { wakeLock = null; }
}
export function releaseWakeLock() {
  try { if (wakeLock) wakeLock.release(); } catch (_) { /* 忽略 */ }
  wakeLock = null;
}
