// 存一份到主辦者自己的 Google 雲端硬碟（訪客活動）：
// - 只要求 drive.file：只能看到、管理本程式建立的檔案，看不到使用者原有的檔案
// - 使用者自己按一次、存一次；不做自動或定期備份（Google 雲端硬碟 API 條款對備份用途有限制）
// - 連結成功後，訪客活動上限由 100 放寬到 300；中斷連結恢復 100（已收的照片不受影響）
// - 中斷連結只刪掉我們保存的授權，不呼叫 Google 的撤銷：同一個帳號若也連結了相簿或影片硬碟，撤銷會一起失效
// 資料：events/{id}/udrive.json { enc_rt, account_email, folder_id, folder_name, items:{hash:fileId}, failed:{hash:{n,msg}}, lock_until, … }
import {
  HttpError, json, readJson, safeEqual, randomCode, clip, ALL_EXT_MIME,
} from './util.js';
import { getConfig, mutateConfig } from './config.js';
import { requireRole } from './auth.js';
import { loadPhotos } from './stats.js';
import { readJsonObj, updateJson } from './store.js';
import { isGuest, enforceGuest } from './plan.js';
import {
  AUTH_URL, STATE_TTL_S, NONCE_COOKIE, CALLBACK_PATH, gphotosOAuthConfig, googleFetch, makeState,
  encryptToken, decryptToken, cookieOf, cookieAttrs, redirectAdmin, decodeIdToken, exchangeAuthCode, refreshAccessToken,
} from './oauth-common.js';

export const UDRIVE = '_udrive'; // OAuth state.e 的分流代號
const FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const SCOPES = ['openid', 'email', FILE_SCOPE];
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const ALLOWED_HOSTS = new Set(['oauth2.googleapis.com', 'www.googleapis.com']);
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const LOCK_MS = 120_000;
const MAX_FAIL = 3;
const BATCH_MAX = 10;
const key = (id) => `events/${id}/udrive.json`;
const FETCH_TXT = {
  timeoutCode: 'udrive_timeout', timeoutMsg: '連線 Google 雲端硬碟逾時，請稍後再試。',
  failCode: 'udrive_fetch_failed', failMsg: '無法連線 Google 雲端硬碟，請稍後再試。',
};
const reconnectErr = () => new HttpError(409, 'udrive_reconnect', '雲端硬碟的授權已失效，請重新連結。');

const gfetch = (env, url, init = {}, timeoutMs = 30_000) => googleFetch(env, url, { allowedHosts: ALLOWED_HOSTS, timeoutMs, ...FETCH_TXT, ...init });

const empty = () => ({ v: 1, items: {}, failed: {} });
function fix(d) {
  const s = d && typeof d === 'object' ? d : empty();
  if (!s.items || typeof s.items !== 'object') s.items = {};
  if (!s.failed || typeof s.failed !== 'object') s.failed = {};
  return s;
}
async function load(env, id) {
  const r = await readJsonObj(env, key(id));
  return r && r.data ? fix(r.data) : null;
}
const mutate = (env, id, fn) => updateJson(env, key(id), empty, (d) => fn(fix(d)));

// 連結狀態寫進活動設定，張數上限跟著調整
async function setLinked(env, id, linked) {
  const cfg = await getConfig(env, id);
  if (!cfg || !isGuest(cfg) || !!cfg.guest.drive_linked === linked) return cfg;
  return mutateConfig(env, cfg, () => getConfig(env, id), (c) => {
    if (!isGuest(c)) return;
    c.guest.drive_linked = linked;
    enforceGuest(c);
  });
}

// ---------- 狀態 ----------
async function pendingOf(env, cfg, st) {
  const { photos } = await loadPhotos(env, cfg.id);
  const ex = new Set([...(cfg.excluded || []), ...(cfg.removed || [])]);
  const all = photos.filter((p) => p.media !== 'video' && !ex.has(p.hash));
  const items = (st && st.items) || {};
  const failed = (st && st.failed) || {};
  const gaveUp = all.filter((p) => !items[p.hash] && (failed[p.hash] || {}).n >= MAX_FAIL);
  const todo = all.filter((p) => !items[p.hash] && !((failed[p.hash] || {}).n >= MAX_FAIL));
  return { all, todo, gaveUp, saved: all.length - todo.length - gaveUp.length };
}
async function view(env, cfg, st) {
  const c = await pendingOf(env, cfg, st);
  const linked = !!(st && st.enc_rt);
  return {
    enabled: gphotosOAuthConfig(env).enabled,
    connected: linked && !st.need_reconnect,
    need_reconnect: !!(st && st.need_reconnect),
    account_email: (linked && st.account_email) || '',
    folder_name: (st && st.folder_name) || '',
    folder_url: st && st.folder_id ? `https://drive.google.com/drive/folders/${st.folder_id}` : '',
    last_sync_at: (st && st.last_sync_at) || null,
    last_error: (st && st.last_error) || '',
    eligible: c.all.length, saved: c.saved, remaining: c.todo.length, failed: c.gaveUp.length,
    max_photos: cfg.upload.max_photos,
  };
}
export async function status(env, req, id) {
  const { cfg } = await requireRole(env, req, id, 'viewer');
  return json(await view(env, cfg, await load(env, cfg.id)));
}

// ---------- 授權 ----------
export async function connect(env, req, id) {
  const oa = gphotosOAuthConfig(env);
  if (!oa.enabled) throw new HttpError(404, 'udrive_disabled', '這個網站還沒有設定 Google 雲端硬碟連結，請改用「下載全部照片」。');
  const ac = await requireRole(env, req, id, 'manager');
  if (ac.cfg.deleted_at) throw new HttpError(409, 'archived', '活動已封存。');
  const url = new URL(req.url);
  const nonce = randomCode(16);
  const state = await makeState(env, { e: UDRIVE, ret: ac.cfg.id, n: nonce, x: Math.floor(Date.now() / 1000) + STATE_TTL_S });
  const p = new URLSearchParams({
    client_id: oa.clientId, redirect_uri: url.origin + CALLBACK_PATH, response_type: 'code', scope: SCOPES.join(' '),
    access_type: 'offline', prompt: 'select_account consent', include_granted_scopes: 'false', state,
  });
  return json({ auth_url: `${AUTH_URL}?${p}` }, 200, { 'set-cookie': `${NONCE_COOKIE}=${nonce}; ${cookieAttrs(url, STATE_TTL_S)}` });
}

// GET /oauth/gphotos/callback（state.e === '_udrive'）
export async function callback(env, req, st) {
  const url = new URL(req.url);
  const id = typeof st.ret === 'string' ? st.ret : '';
  const rd = (r, extra = '') => redirectAdmin(url, id, 'ud', r, extra);
  const oa = gphotosOAuthConfig(env);
  if (!oa.enabled) return rd('err', '&why=disabled');
  if (!safeEqual(cookieOf(req, NONCE_COOKIE), st.n)) return rd('err', '&why=nonce');
  if (url.searchParams.get('error')) return rd('denied');
  const code = url.searchParams.get('code') || '';
  if (!code) return rd('err', '&why=code');
  const cfg = await getConfig(env, id);
  if (!cfg || cfg.deleted_at) return rd('err', '&why=event');
  const { res, tok } = await exchangeAuthCode(env, oa, { code, redirectUri: url.origin + CALLBACK_PATH, allowedHosts: ALLOWED_HOSTS, ...FETCH_TXT });
  if (!res || !res.ok || !tok || !tok.access_token) return rd('err', '&why=token');
  if (!String(tok.scope || '').split(/\s+/).includes(FILE_SCOPE)) return rd('err', '&why=scope');
  if (!tok.refresh_token) return rd('err', '&why=refresh');
  const email = String(decodeIdToken(tok.id_token).email || '');
  const encRt = await encryptToken(env, tok.refresh_token);
  await mutate(env, id, (s) => {
    if (s.account_email && s.account_email !== email) { // 換了帳號：另外存一份
      s.items = {}; s.failed = {}; s.folder_id = ''; s.folder_name = '';
    }
    Object.assign(s, { enc_rt: encRt, account_email: email, connected_at: new Date().toISOString(), need_reconnect: false, last_error: '', lock_until: 0 });
  });
  tokens.set(id, { enc: encRt, token: tok.access_token, exp: Date.now() + (Number(tok.expires_in) || 3600) * 1000 });
  await setLinked(env, id, true);
  return rd('ok');
}

export async function disconnect(env, req, id) {
  const ac = await requireRole(env, req, id, 'manager');
  if (!await load(env, ac.cfg.id)) throw new HttpError(409, 'udrive_not_connected', '還沒有連結雲端硬碟。');
  tokens.delete(ac.cfg.id);
  const st = await mutate(env, ac.cfg.id, (s) => { delete s.enc_rt; s.need_reconnect = false; s.last_error = ''; s.lock_until = 0; });
  const cfg = (await setLinked(env, ac.cfg.id, false)) || ac.cfg;
  return json(await view(env, cfg, st));
}

// 活動刪除：清掉授權與紀錄，雲端硬碟裡的照片保留
export async function onUserDrivePurged(env, id) {
  tokens.delete(id);
  await env.PHOTOS.delete(key(id));
}

// ---------- 儲存 ----------
const tokens = new Map(); // id -> { enc, token, exp }
async function accessToken(env, id, st) {
  const hit = tokens.get(id);
  if (hit && hit.enc === st.enc_rt && hit.exp > Date.now() + 60_000) return hit.token;
  const markBad = async () => { tokens.delete(id); await mutate(env, id, (s) => { s.need_reconnect = true; }); throw reconnectErr(); };
  const rt = await decryptToken(env, st.enc_rt);
  if (!rt) return markBad();
  const { res, j } = await refreshAccessToken(env, gphotosOAuthConfig(env), rt, { allowedHosts: ALLOWED_HOSTS, ...FETCH_TXT });
  if (!res.ok || !j || !j.access_token) {
    if (j && (j.error === 'invalid_grant' || j.error === 'unauthorized_client')) return markBad();
    throw new HttpError(502, 'udrive_token_failed', '向 Google 取得授權失敗，請稍後再試。');
  }
  tokens.set(id, { enc: st.enc_rt, token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}

async function driveJson(env, token, path, init = {}) {
  const res = await gfetch(env, `${DRIVE_API}${path}`, {
    ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });
  let j = null;
  try { j = await res.json(); } catch { /* 非 JSON */ }
  return { res, j };
}
const reasonOf = (j) => (j && j.error && Array.isArray(j.error.errors) && j.error.errors[0] && j.error.errors[0].reason) || '';

// 活動資料夾：沿用；被刪掉或丟進垃圾桶就重建（已存紀錄歸零，重新存一份）
async function ensureFolder(env, token, cfg, st) {
  if (st.folder_id) {
    const { res, j } = await driveJson(env, token, `/files/${encodeURIComponent(st.folder_id)}?fields=id,trashed`);
    if (res.ok && j && !j.trashed) return st;
    if (!res.ok && res.status !== 404) throw driveFail(res, j);
  }
  const name = clip(`${cfg.basic.date ? `${cfg.basic.date} ` : ''}${cfg.basic.name}（活動照片）`, 120);
  const { res, j } = await driveJson(env, token, '/files?fields=id,name', { method: 'POST', body: JSON.stringify({ name, mimeType: FOLDER_MIME }) });
  if (!res.ok || !j || !j.id) throw driveFail(res, j);
  return mutate(env, cfg.id, (s) => { s.folder_id = j.id; s.folder_name = name; s.items = {}; s.failed = {}; });
}
function driveFail(res, j) {
  const r = reasonOf(j);
  if (r === 'storageQuotaExceeded') return new HttpError(409, 'udrive_full', '你的 Google 雲端硬碟空間不足，清出空間後再按一次。');
  if (res.status === 429 || /ateLimitExceeded/.test(r)) return new HttpError(429, 'udrive_rate_limited', 'Google 雲端硬碟暫時限制存取，請過幾分鐘再試。');
  return new HttpError(502, 'udrive_failed', `Google 雲端硬碟回應錯誤（${res.status}），請稍後再試。`);
}

const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
const fileName = (p) => safeName(clip([
  (p.exif_time || p.uploaded_at || '').slice(0, 19).replace('T', '_').replace(/[-:]/g, ''), p.uploader, p.hash.slice(0, 8),
].filter(Boolean).join('_'), 100)) + `.${p.ext}`;

async function putPhoto(env, token, cfg, folderId, p) {
  const obj = await env.PHOTOS.get(`events/${cfg.id}/p/${p.hash}.${p.ext}`);
  if (!obj) return { error: '雲端找不到這張照片' };
  const mime = ALL_EXT_MIME[p.ext] || 'application/octet-stream';
  const boundary = `mv${randomCode(16)}`;
  const meta = { name: fileName(p), parents: [folderId] };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
    await obj.arrayBuffer(), `\r\n--${boundary}--`,
  ]);
  const res = await gfetch(env, `${UPLOAD_API}/files?uploadType=multipart&fields=id`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/related; boundary=${boundary}` }, body,
  }, 60_000);
  let j = null;
  try { j = await res.json(); } catch { /* 非 JSON */ }
  if (res.ok && j && j.id) return { id: j.id };
  if (res.status === 401) { tokens.delete(cfg.id); throw new HttpError(502, 'udrive_token_failed', 'Google 授權逾時，請再按一次。'); }
  if (res.status === 403 || res.status === 429 || res.status >= 500) throw driveFail(res, j); // 整批都會失敗，直接停
  return { error: `儲存失敗（HTTP ${res.status}）` };
}

// POST /api/admin/{id}/udrive/sync { limit?, retry_failed? }：一次存一小批，前端重複呼叫到存完
export async function sync(env, req, id) {
  const { cfg } = await requireRole(env, req, id, 'manager');
  const body = await readJson(req, 4096);
  const n = Math.max(1, Math.min(BATCH_MAX, Number(body.limit) || 6));
  let st = await load(env, cfg.id);
  if (!st || (!st.enc_rt && !st.need_reconnect)) throw new HttpError(409, 'udrive_not_connected', '請先連結你的 Google 雲端硬碟。');
  if (st.need_reconnect) throw reconnectErr();
  const now = Date.now();
  st = await mutate(env, cfg.id, (s) => {
    if ((s.lock_until || 0) > now) throw new HttpError(409, 'udrive_busy', '正在儲存中，請稍候。');
    s.lock_until = now + LOCK_MS;
    if (body.retry_failed === true) s.failed = {};
  });
  const added = {};
  const failed = {};
  let fatal = null;
  try {
    const token = await accessToken(env, cfg.id, st);
    st = await ensureFolder(env, token, cfg, st);
    const { todo } = await pendingOf(env, cfg, st);
    for (const p of todo.sort((a, b) => String(a.uploaded_at).localeCompare(String(b.uploaded_at))).slice(0, n)) {
      const r = await putPhoto(env, token, cfg, st.folder_id, p);
      if (r.id) added[p.hash] = r.id; else failed[p.hash] = r.error;
    }
  } catch (e) { fatal = e; }
  const saved = await mutate(env, cfg.id, (s) => {
    Object.assign(s.items, added);
    for (const h of Object.keys(added)) delete s.failed[h];
    for (const [h, msg] of Object.entries(failed)) s.failed[h] = { n: ((s.failed[h] || {}).n || 0) + 1, msg };
    s.lock_until = 0;
    s.last_sync_at = new Date().toISOString();
    s.last_error = fatal ? (fatal instanceof HttpError ? fatal.message : '儲存失敗') : '';
  });
  if (fatal) throw fatal;
  return json({ added: Object.keys(added).length, failed_now: Object.keys(failed).length, ...await view(env, cfg, saved) });
}
