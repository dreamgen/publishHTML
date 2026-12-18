import {
  authReady, filesRef, get, set, update, remove, onValue,
} from './firebase.js';
import { randomId } from './util.js';

// ──────────────────────────────────────────────────────────────────────────────
// 共享檔案區（2026-12 加入）
//
// 資料放在獨立子樹 files/<CODE>，不放在 courses 底下（主監聽不能被它觸發）：
//   config: { mode:'google'|'shared', account, keepDays, classDate, root:{id,url,name},
//             course:{id,url,name}, public:{id,url,name}, groups:{gid:{id,url,name}}, setupAt, expires }
//   items/<scope>/<itemId>: { kind:'link'|'file', url, title, host, fileId?, size?, mime?, by, device, createdAt }
// scope 是 'public'（講師公用，所有人可看）或小組的 gid。
//
// 公開連結只存網址；上傳的檔案經由雲端服務（tools/drive-worker，Cloudflare Worker）
// 存進講師用 Google 登入的雲端硬碟（或平台共用空間）。學員不必登入 Google。
// 這一層只負責資料與雲端服務的呼叫；畫面在 files-panel.js。
// ──────────────────────────────────────────────────────────────────────────────

export const PUBLIC_SCOPE = 'public';
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const KEEP_DAYS = 30;
export const MAX_ITEMS_PER_SCOPE = 60;

/**
 * 共享檔案的雲端服務（tools/drive-worker，Cloudflare Worker）。
 * 講師在題本按「用 Google 登入」，檔案就存進講師自己的雲端硬碟；
 * 不想登入的講師可以用平台共用空間（平台帳號由管理者登入一次）。
 * 服務部署好之前留空：這時只能貼連結，不能上傳檔案。
 */
export const DRIVE_SERVICE_URL = '';
export const PLATFORM_ACCOUNT = 'zi.app.service@1-kuan-tao.org.tw';

export const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;

/** 雲端服務部署好了嗎 */
export const serviceReady = () => /^https:\/\/[^/]+/.test(DRIVE_SERVICE_URL);

/** 這門課有沒有能用的雲端空間（已選帳號且建過資料夾） */
export function storageReady(config) {
  return serviceReady() && !!(config && config.mode && config.course && config.course.id);
}

/** 這一組（或講師公用）的雲端資料夾 ID；還沒建立回傳 '' */
export function folderFor(config, scope) {
  if (!config) return '';
  if (scope === PUBLIC_SCOPE) return (config.public && config.public.id) || '';
  return (config.groups && config.groups[scope] && config.groups[scope].id) || '';
}

const KNOWN_HOSTS = [
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, 'YouTube'],
  [/(^|\.)drive\.google\.com$|(^|\.)docs\.google\.com$/, 'Google 雲端'],
  [/(^|\.)canva\.com$/, 'Canva'],
  [/(^|\.)suno\.(com|ai)$/, 'Suno'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)facebook\.com$|(^|\.)fb\.watch$/, 'Facebook'],
  [/(^|\.)dropbox\.com$/, 'Dropbox'],
  [/(^|\.)onedrive\.live\.com$|(^|\.)1drv\.ms$|sharepoint\.com$/, 'OneDrive'],
];

/** 檢查並整理學員貼上的連結 → { url, host, label }；不是 https 網址就丟錯 */
export function checkLink(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { throw Error('這不是完整的網址，請貼上以 https:// 開頭的分享連結。'); }
  if (u.protocol !== 'https:') throw Error('只接受 https:// 開頭的連結。');
  if (u.href.length > 2000) throw Error('連結太長了，請改用分享按鈕產生的短連結。');
  const host = u.hostname.toLowerCase();
  const known = KNOWN_HOSTS.find(([re]) => re.test(host));
  return { url: u.href, host, label: known ? known[1] : host.replace(/^www\./, '') };
}

export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024) return `${(v / 1024 / 1024).toFixed(v >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (v >= 1024) return `${Math.round(v / 1024)} KB`;
  return `${v} B`;
}

const cleanTitle = (t, fallback) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 120) || fallback;

// ─── 訂閱 ─────────────────────────────────────────────────────────────────────

/** 訂閱設定與指定範圍的素材；回傳取消函式。cb({ config, items:{scope:{id:item}} }) */
export function watchFiles(code, scopes, cb) {
  const state = { config: null, items: {} };
  const offs = [];
  const emit = () => cb({ config: state.config, items: { ...state.items } });
  offs.push(onValue(filesRef(code, 'config'), (snap) => { state.config = snap.val(); emit(); }, () => emit()));
  scopes.forEach((scope) => {
    offs.push(onValue(filesRef(code, `items/${scope}`), (snap) => { state.items[scope] = snap.val() || {}; emit(); }, () => emit()));
  });
  return () => offs.forEach((off) => { try { off(); } catch { /* ignore */ } });
}

export async function readFilesConfig(code) {
  await authReady;
  return (await get(filesRef(code, 'config'))).val();
}

/** 講師端：讀全部範圍的素材（總覽用） */
export function watchAllFiles(code, cb) {
  return onValue(filesRef(code), (snap) => {
    const v = snap.val() || {};
    cb({ config: v.config || null, items: v.items || {} });
  }, () => cb({ config: null, items: {} }));
}

// ─── 新增／刪除 ───────────────────────────────────────────────────────────────

async function assertRoom(code, scope) {
  const snap = await get(filesRef(code, `items/${scope}`));
  if (Object.keys(snap.val() || {}).length >= MAX_ITEMS_PER_SCOPE) throw Error(`這裡已經有 ${MAX_ITEMS_PER_SCOPE} 個素材，請先刪掉用不到的再新增。`);
}

/** 貼公開連結：只存網址、標題與誰貼的 */
export async function addLink(code, scope, { url, title, by, device }) {
  await authReady;
  const link = checkLink(url);
  await assertRoom(code, scope);
  const id = randomId(8);
  const item = {
    kind: 'link', url: link.url, host: link.label, title: cleanTitle(title, link.label),
    by: cleanTitle(by, '講師').slice(0, 40), device: String(device || ''), createdAt: Date.now(),
  };
  await set(filesRef(code, `items/${scope}/${id}`), item);
  return id;
}

/** 呼叫雲端服務。用 text/plain 送出，瀏覽器不會先送預檢請求。 */
export async function callService(action, payload = {}) {
  if (!serviceReady()) throw Error('共享檔案的雲端服務還沒啟用，目前只能貼連結。');
  let res;
  try {
    res = await fetch(DRIVE_SERVICE_URL.replace(/\/+$/, '') + '/', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, ...payload }),
    });
  } catch { throw Error('連不到雲端服務，請確認網路後再試一次。'); }
  let data;
  try { data = await res.json(); } catch { throw Error('雲端服務沒有正確回應，請稍後再試。'); }
  if (!data || !data.ok) throw Error((data && data.error) || '雲端服務回報錯誤。');
  return data;
}

/** 把檔案 PUT 到雲端服務開好的上傳網址，onProgress(0~1) */
function putFile(uploadUrl, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); } catch { reject(Error('上傳完成，但雲端硬碟回應看不懂。')); }
      } else reject(Error(`上傳失敗（${xhr.status}），請再試一次。`));
    };
    xhr.onerror = () => reject(Error('上傳中斷了，請確認網路後再試一次。'));
    xhr.send(file);
  });
}

/**
 * 上傳一個檔案到這一組（或講師公用）的雲端資料夾，完成後在題本登記一筆。
 * onStage('start'|'upload'|'finish', progress)
 */
export async function uploadFile(code, scope, file, { by, device, onStage } = {}) {
  await authReady;
  if (!file || !file.size) throw Error('請選擇一個檔案。');
  if (file.size > MAX_FILE_BYTES) throw Error(`「${file.name}」有 ${formatBytes(file.size)}，超過 100 MB。大影片請先放到自己的雲端，再貼分享連結。`);
  const config = await readFilesConfig(code);
  if (!storageReady(config) || !folderFor(config, scope)) throw Error('講師還沒建立這一組的雲端資料夾，目前只能貼連結。');
  await assertRoom(code, scope);
  onStage && onStage('start', 0);
  const { uploadUrl } = await callService('start', {
    course: code, scope, name: file.name, mime: file.type || 'application/octet-stream', size: file.size,
  });
  onStage && onStage('upload', 0);
  const uploaded = await putFile(uploadUrl, file, (p) => onStage && onStage('upload', p));
  onStage && onStage('finish', 1);
  const done = await callService('finish', { course: code, scope, fileId: uploaded.id });
  const id = randomId(8);
  await set(filesRef(code, `items/${scope}/${id}`), {
    kind: 'file', url: done.url, title: cleanTitle(done.name || file.name, '檔案'), host: '雲端暫存',
    fileId: done.id, size: Number(done.size) || file.size, mime: String(done.mime || file.type || '').slice(0, 100),
    by: cleanTitle(by, '講師').slice(0, 40), device: String(device || ''), createdAt: Date.now(),
  });
  return { id };
}

/** 刪除一筆素材；上傳的檔案順便移到雲端垃圾桶（失敗不擋，題本這邊照樣移除） */
export async function removeItem(code, scope, id) {
  await authReady;
  const snap = await get(filesRef(code, `items/${scope}/${id}`));
  const item = snap.val();
  if (!item) return;
  await remove(filesRef(code, `items/${scope}/${id}`));
  if (item.kind === 'file' && item.fileId && serviceReady()) {
    await callService('trash', { course: code, fileId: item.fileId }).catch(() => {});
  }
}

// ─── 講師：設定與建立資料夾 ──────────────────────────────────────────────────

/** 查雲端服務上這門課的狀態：{ mode:'google'|'shared'|'', account, platform } */
export async function storageStatus(code) {
  return callService('status', { course: code });
}

/** 講師用自己的 Google 帳號登入（開新視窗）；完成時 resolve({ email }) */
export function loginWithGoogle(code) {
  if (!serviceReady()) return Promise.reject(Error('共享檔案的雲端服務還沒啟用。'));
  const base = DRIVE_SERVICE_URL.replace(/\/+$/, '');
  const url = `${base}/auth/start?course=${encodeURIComponent(code)}&origin=${encodeURIComponent(location.origin)}`;
  const win = window.open(url, 'iw-drive-auth', 'width=520,height=680');
  if (!win) return Promise.reject(Error('瀏覽器擋住了登入視窗，請允許這個網站開啟彈出視窗後再按一次。'));
  const serviceOrigin = new URL(base).origin;
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (win.closed) { cleanup(); reject(Error('登入視窗關掉了，還沒完成登入。')); }
    }, 800);
    function onMsg(e) {
      if (e.origin !== serviceOrigin || !e.data || e.data.type !== 'iw-drive-auth' || e.data.course !== code) return;
      cleanup();
      if (e.data.ok) resolve({ email: String(e.data.email || '') });
      else reject(Error(String(e.data.error || '沒有完成登入。')));
    }
    function cleanup() { clearInterval(timer); window.removeEventListener('message', onMsg); }
    window.addEventListener('message', onMsg);
  });
}

/** 講師改用平台共用空間 */
export async function useSharedStorage(code) {
  return callService('useShared', { course: code });
}

/** 記下帳號選擇與上課日期（換帳號時清掉舊的資料夾對應，要重新建立） */
export async function saveStorage(code, { mode, account, classDate }) {
  await authReady;
  const before = (await readFilesConfig(code)) || {};
  const moved = !!before.mode && (before.mode !== mode || (before.account || '') !== (account || ''));
  await update(filesRef(code, 'config'), {
    mode, account: account || '', classDate: classDate || before.classDate || '', keepDays: KEEP_DAYS,
    ...(moved ? { root: null, course: null, public: null, groups: null, setupAt: null, expires: null } : {}),
  });
  return moved;
}

/**
 * 建立（或補建）題本資料夾：<帳號的雲端硬碟>／互動題本／<課程名稱>_<代碼>／00_講師公用＋各組。
 * groups: [{gid, name}]（依小組順序）
 */
export async function setupFolders(code, courseName, groups) {
  await authReady;
  const config = (await readFilesConfig(code)) || {};
  const result = await callService('setup', {
    course: code, title: `${courseName}_${code}`, classDate: config.classDate || '', keepDays: KEEP_DAYS, groups,
  });
  const names = Object.fromEntries(groups.map((g) => [g.gid, g.name]));
  await update(filesRef(code, 'config'), {
    mode: result.mode,
    account: result.account || '',
    keepDays: KEEP_DAYS,
    root: result.root,
    course: result.course,
    public: result.public,
    groups: Object.fromEntries(Object.entries(result.groups || {}).filter(([gid]) => gid in names).map(([gid, g]) => [gid, { ...g, name: names[gid] }])),
    setupAt: Date.now(),
    expires: result.expires || null,
  });
  return result;
}

// ─── 清理（刪小組、合併、重置、刪課程） ──────────────────────────────────────

/** 刪小組：題本這邊的素材登記一併移除；雲端檔案留在原資料夾，到期由雲端服務整個移到垃圾桶 */
export async function deleteFilesForGroup(code, gid) {
  await authReady;
  await update(filesRef(code), { [`items/${gid}`]: null, [`config/groups/${gid}`]: null });
}

/** 合併小組：被併入組的素材搬到保留組（雲端檔案不搬，連結照樣有效） */
export async function moveGroupFiles(code, fromGid, toGid) {
  await authReady;
  const snap = await get(filesRef(code, `items/${fromGid}`));
  const items = snap.val() || {};
  const updates = { [`items/${fromGid}`]: null, [`config/groups/${fromGid}`]: null };
  Object.entries(items).forEach(([id, item]) => { updates[`items/${toGid}/${id}`] = item; });
  await update(filesRef(code), updates);
}

/** 重置課程：清掉各組的素材登記與資料夾對應，講師公用與儲存設定保留 */
export async function resetFilesForCourse(code) {
  await authReady;
  const snap = await get(filesRef(code, 'items'));
  const updates = { 'config/groups': null };
  Object.keys(snap.val() || {}).forEach((scope) => { if (scope !== PUBLIC_SCOPE) updates[`items/${scope}`] = null; });
  await update(filesRef(code), updates);
}

/** 刪除課程：整個 files/<CODE> 一起刪，雲端上的課程資料夾移到垃圾桶 */
export async function deleteFilesForCourse(code) {
  await authReady;
  const config = (await get(filesRef(code, 'config'))).val();
  await remove(filesRef(code));
  if (config && config.mode && serviceReady()) await callService('removeCourse', { course: code }).catch(() => {});
}
