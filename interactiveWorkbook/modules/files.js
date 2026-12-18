import {
  authReady, filesRef, get, set, update, remove, onValue,
} from './firebase.js';
import { randomId } from './util.js';

// ──────────────────────────────────────────────────────────────────────────────
// 共享檔案區（2026-12 加入）
//
// 資料放在獨立子樹 files/<CODE>，不放在 courses 底下（主監聽不能被它觸發）：
//   config: { mode, account, rootId, rootUrl, proxyUrl, keepDays, classDate,
//             course:{id,url,name}, public:{id,url,name}, groups:{gid:{id,url,name}}, setupAt, expires }
//   items/<scope>/<itemId>: { kind:'link'|'file', url, title, host, fileId?, size?, mime?, by, device, createdAt }
// scope 是 'public'（講師公用，所有人可看）或小組的 gid。
//
// 公開連結只存網址；上傳的檔案經由「雲端代收程式」（tools/drive-proxy，Google Apps Script）
// 存進講師選的雲端硬碟根目錄。學員不必登入 Google。
// 這一層只負責資料與代收程式的呼叫；畫面在 files-panel.js。
// ──────────────────────────────────────────────────────────────────────────────

export const PUBLIC_SCOPE = 'public';
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const KEEP_DAYS = 30;
export const MAX_ITEMS_PER_SCOPE = 60;

/**
 * 平台提供的共用根目錄與已部署的 zi.app.service 代收程式網址。講師可以直接用，也可以換成自己的帳號與資料夾。
 */
export const SHARED_STORAGE = Object.freeze({
  account: 'zi.app.service@1-kuan-tao.org.tw',
  rootId: '1DFoQdDTF_Bc80zilFrQ5B_x8jmUtKIVK',
  proxyUrl: 'https://script.google.com/macros/s/AKfycbzdySNnL2AA1k915dXg_LIDYQ5wMdWhECzVuJQOp531ZINoFK1MaAMn8C7eEiolc34cCA/exec',
});

export const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;

/** 從雲端硬碟資料夾連結或直接的 ID 取出資料夾 ID；認不出來回傳 '' */
export function parseFolderId(input) {
  const s = String(input || '').trim();
  const m = s.match(/\/folders\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(s) ? s : '';
}

/** 代收程式網址只接受 Apps Script 網頁應用程式 */
export function isProxyUrl(input) {
  try {
    const u = new URL(String(input || '').trim());
    return u.protocol === 'https:' && u.hostname === 'script.google.com' && /\/macros\/s\/[^/]+\/exec$/.test(u.pathname);
  } catch { return false; }
}

/** 這門課實際使用的儲存設定（沒存過就是平台共用的那一組） */
export function storageOf(config) {
  const c = config || {};
  if (c.mode === 'own') return { mode: 'own', account: c.account || '', rootId: c.rootId || '', proxyUrl: c.proxyUrl || '' };
  return {
    mode: 'shared',
    account: SHARED_STORAGE.account,
    rootId: SHARED_STORAGE.rootId,
    proxyUrl: SHARED_STORAGE.proxyUrl || c.proxyUrl || '',
  };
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

/** 呼叫代收程式。用 text/plain 送出，瀏覽器不會先送預檢請求。 */
export async function callProxy(proxyUrl, action, payload = {}) {
  if (!isProxyUrl(proxyUrl)) throw Error('還沒設定雲端代收程式，目前只能貼連結。');
  let res;
  try {
    res = await fetch(proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, ...payload }),
      redirect: 'follow',
    });
  } catch { throw Error('連不到雲端代收程式，請確認網路，或請講師檢查代收程式的部署是否開放給「所有人」。'); }
  let data;
  try { data = await res.json(); } catch { throw Error('雲端代收程式沒有正確回應，可能還沒部署完成或需要重新授權。'); }
  if (!data || !data.ok) throw Error((data && data.error) || '雲端代收程式回報錯誤。');
  return data;
}

/** 把檔案 PUT 到代收程式開好的上傳網址，onProgress(0~1) */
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
  const folderId = folderFor(config, scope);
  if (!folderId) throw Error('講師還沒建立這一組的雲端資料夾，目前只能貼連結。');
  const { proxyUrl } = storageOf(config);
  await assertRoom(code, scope);
  onStage && onStage('start', 0);
  const { uploadUrl } = await callProxy(proxyUrl, 'start', {
    folderId, name: file.name, mime: file.type || 'application/octet-stream', size: file.size, origin: location.origin,
  });
  onStage && onStage('upload', 0);
  const uploaded = await putFile(uploadUrl, file, (p) => onStage && onStage('upload', p));
  onStage && onStage('finish', 1);
  const done = await callProxy(proxyUrl, 'finish', { fileId: uploaded.id, folderId });
  const id = randomId(8);
  await set(filesRef(code, `items/${scope}/${id}`), {
    kind: 'file', url: done.url, title: cleanTitle(done.name || file.name, '檔案'), host: '雲端暫存',
    fileId: done.id, size: Number(done.size) || file.size, mime: String(done.mime || file.type || '').slice(0, 100),
    by: cleanTitle(by, '講師').slice(0, 40), device: String(device || ''), createdAt: Date.now(),
  });
  return { id, warnings: done.warnings || [] };
}

/** 刪除一筆素材；上傳的檔案順便移到雲端垃圾桶（失敗不擋，題本這邊照樣移除） */
export async function removeItem(code, scope, id) {
  await authReady;
  const snap = await get(filesRef(code, `items/${scope}/${id}`));
  const item = snap.val();
  if (!item) return;
  await remove(filesRef(code, `items/${scope}/${id}`));
  if (item.kind === 'file' && item.fileId) {
    const config = await readFilesConfig(code);
    const { proxyUrl } = storageOf(config);
    if (isProxyUrl(proxyUrl)) await callProxy(proxyUrl, 'trash', { fileId: item.fileId }).catch(() => {});
  }
}

// ─── 講師：設定與建立資料夾 ──────────────────────────────────────────────────

/** 存儲存設定（換根目錄時清掉舊的資料夾對應，下次建立會在新根目錄底下重建） */
export async function saveStorage(code, { mode, account, rootId, proxyUrl, classDate }) {
  await authReady;
  const before = (await readFilesConfig(code)) || {};
  const next = mode === 'own'
    ? { mode: 'own', account: account || '', rootId, proxyUrl }
    : { mode: 'shared', account: SHARED_STORAGE.account, rootId: SHARED_STORAGE.rootId, proxyUrl: SHARED_STORAGE.proxyUrl || proxyUrl || '' };
  const moved = before.rootId && before.rootId !== next.rootId;
  await update(filesRef(code, 'config'), {
    ...next,
    rootUrl: folderUrl(next.rootId),
    classDate: classDate || before.classDate || '',
    keepDays: KEEP_DAYS,
    ...(moved ? { course: null, public: null, groups: null, setupAt: null, expires: null } : {}),
  });
  return moved;
}

/** 測試代收程式：回傳 { account, root:{id,name,url} } */
export async function pingStorage(proxyUrl, rootId) {
  return callProxy(proxyUrl, 'ping', { rootId });
}

/**
 * 建立（或補建）題本資料夾：根目錄／<課程名稱>_<代碼>／00_講師公用＋各組。
 * groups: [{gid, name}]（依小組順序）
 */
export async function setupFolders(code, courseName, groups) {
  await authReady;
  const config = (await readFilesConfig(code)) || {};
  const storage = storageOf(config);
  if (!storage.rootId) throw Error('請先選擇根目錄。');
  const result = await callProxy(storage.proxyUrl, 'setup', {
    rootId: storage.rootId,
    title: `${courseName}_${code}`,
    classDate: config.classDate || '',
    keepDays: KEEP_DAYS,
    existing: {
      courseId: config.course && config.course.id,
      publicId: config.public && config.public.id,
      groups: Object.fromEntries(Object.entries(config.groups || {}).map(([gid, g]) => [gid, g && g.id])),
    },
    groups,
  });
  await update(filesRef(code, 'config'), {
    mode: storage.mode,
    account: result.account || storage.account,
    rootId: storage.rootId,
    rootUrl: folderUrl(storage.rootId),
    proxyUrl: storage.proxyUrl,
    keepDays: KEEP_DAYS,
    course: result.course,
    public: result.public,
    groups: { ...(config.groups || {}), ...result.groups },
    setupAt: Date.now(),
    expires: result.expires || null,
  });
  return result;
}

// ─── 清理（刪小組、合併、重置、刪課程） ──────────────────────────────────────

/** 刪小組：題本這邊的素材登記一併移除；雲端檔案留在原資料夾，到期由代收程式整個移到垃圾桶 */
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

/** 刪除課程：整個 files/<CODE> 一起刪 */
export async function deleteFilesForCourse(code) {
  await authReady;
  await remove(filesRef(code));
}
