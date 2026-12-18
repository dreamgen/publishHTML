/**
 * 互動題本｜共享檔案區的雲端服務（Cloudflare Worker）
 *
 * 講師在題本按「用 Google 登入」，這裡保存他的授權（只要 drive.file 權限：
 * 只能碰這個程式自己建立的資料夾與檔案），之後學員不用登入也能把檔案傳進講師的雲端硬碟：
 *   1. 題本送 action=start，這裡用講師的權杖向 Drive 開一個「續傳上傳」工作階段，把上傳網址交回瀏覽器。
 *   2. 瀏覽器直接把檔案 PUT 到那個網址（檔案不經過這裡）。
 *   3. 題本送 action=finish，這裡確認檔案在該組資料夾裡，回傳檢視連結。
 *
 * 也可以用「平台共用空間」：平台帳號（zi.app.service）由管理者登入一次，沒登入的講師直接用它。
 *
 * 資料夾：<帳號的雲端硬碟>／互動題本／<課程名稱>_<代碼>／00_講師公用＋各組。
 * 每天的排程把過了保存期限的課程資料夾移到垃圾桶。
 *
 * 設定方式見同資料夾的 README.md。
 */

const MAX_BYTES = 100 * 1024 * 1024;
const DEFAULT_KEEP_DAYS = 30;
const ROOT_NAME = '互動題本';
const PUBLIC_FOLDER_NAME = '00_講師公用';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SCOPES = 'openid email https://www.googleapis.com/auth/drive.file';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const COURSE_RE = /^[A-Za-z0-9_-]{3,40}$/;
const SCOPE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PLATFORM = 'platform';

// ─── 進入點 ──────────────────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    try {
      if (request.method === 'GET' && url.pathname === '/') {
        return json({ ok: true, app: 'interactiveWorkbook-drive', platform: !!(await env.TOKENS.get('acct:' + PLATFORM)) }, origin, env);
      }
      if (request.method === 'GET' && url.pathname === '/auth/start') return authStart(url, env);
      if (request.method === 'GET' && url.pathname === '/auth/callback') return authCallback(url, env);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin, env) });
      if (request.method === 'POST' && url.pathname === '/') {
        if (!allowedOrigin(origin, env)) return json({ ok: false, error: '這個網站不能使用共享檔案服務。' }, origin, env, 403);
        let body;
        try { body = JSON.parse(await request.text()); } catch { return json({ ok: false, error: '請求格式不正確。' }, origin, env, 400); }
        const handler = ACTIONS[body && body.action];
        if (!handler) return json({ ok: false, error: '不認得的動作。' }, origin, env, 400);
        const result = await handler(body, env, origin);
        return json({ ok: true, ...result }, origin, env);
      }
      return json({ ok: false, error: '找不到這個網址。' }, origin, env, 404);
    } catch (err) {
      return json({ ok: false, error: err instanceof UserError ? err.message : '雲端服務出錯了，請稍後再試。' }, origin, env, err instanceof UserError ? 400 : 500);
    }
  },

  async scheduled(_event, env) {
    await cleanup(env);
  },
};

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

// ─── 回應與來源 ──────────────────────────────────────────────────────────────

function origins(env) {
  return String(env.ALLOWED_ORIGINS || 'https://dreamgen.github.io').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
}
function allowedOrigin(origin, env) {
  return !!origin && origins(env).includes(origin);
}
function cors(origin, env) {
  const h = { 'Vary': 'Origin' };
  if (allowedOrigin(origin, env)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return h;
}
function json(obj, origin, env, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(origin, env) },
  });
}

// ─── 登入（OAuth） ───────────────────────────────────────────────────────────

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function hmac(env, text) {
  if (!env.STATE_SECRET) fail('雲端服務還沒設定完成（缺 STATE_SECRET）。');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STATE_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
}
async function signState(env, data) {
  const payload = b64url(new TextEncoder().encode(JSON.stringify(data)));
  return `${payload}.${await hmac(env, payload)}`;
}
async function readState(env, state) {
  const [payload, sig] = String(state || '').split('.');
  if (!payload || !sig || sig !== await hmac(env, payload)) fail('登入資料不正確，請回題本重新按一次登入。');
  const data = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
  if (!data.e || data.e < Date.now()) fail('登入等太久了，請回題本重新按一次登入。');
  return data;
}

function redirectUri(env, url) {
  return `${url.origin}/auth/callback`;
}

/**
 * GET /auth/start?course=CODE&origin=https://...   講師用自己的帳號
 * GET /auth/start?platform=1&key=ADMIN_KEY          管理者把平台帳號連上（一次）
 */
async function authStart(url, env) {
  if (!env.GOOGLE_CLIENT_ID) return page('雲端服務還沒設定 Google 登入憑證。');
  let data;
  if (url.searchParams.get('platform')) {
    if (!env.ADMIN_KEY || url.searchParams.get('key') !== env.ADMIN_KEY) return page('管理密鑰不正確。');
    data = { p: 1 };
  } else {
    const course = url.searchParams.get('course') || '';
    const origin = (url.searchParams.get('origin') || '').replace(/\/+$/, '');
    if (!COURSE_RE.test(course)) return page('課程代碼不正確。');
    if (!allowedOrigin(origin, env)) return page('這個網站不能使用共享檔案服務。');
    data = { c: course, o: origin };
  }
  data.n = crypto.randomUUID();
  data.e = Date.now() + 15 * 60 * 1000;
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(env, url),
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state: await signState(env, data),
  });
  return Response.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`, 302);
}

async function authCallback(url, env) {
  let data = null;
  try {
    data = await readState(env, url.searchParams.get('state'));
    if (url.searchParams.get('error')) fail('你沒有同意授權，所以沒有連上雲端硬碟。');
    const tokens = await googleToken(env, {
      grant_type: 'authorization_code',
      code: url.searchParams.get('code') || '',
      redirect_uri: redirectUri(env, url),
    });
    const granted = String(tokens.scope || '');
    if (!granted.includes('drive.file')) fail('沒有勾選「查看、編輯、建立及刪除這個應用程式使用的 Google 雲端硬碟檔案」，請重新登入並勾選。');
    if (!tokens.refresh_token) fail('Google 沒有給長期授權，請到 Google 帳戶的「第三方存取權」移除這個程式後再登入一次。');
    const idt = JSON.parse(new TextDecoder().decode(fromB64url(String(tokens.id_token || '').split('.')[1] || '')));
    const sub = String(idt.sub || '');
    const email = String(idt.email || '');
    if (!sub) fail('讀不到 Google 帳號，請再試一次。');

    const acctKey = data.p ? PLATFORM : sub;
    const before = await getJson(env, 'acct:' + acctKey);
    await putJson(env, 'acct:' + acctKey, {
      sub, email, refresh: tokens.refresh_token,
      rootId: before && before.sub === sub ? before.rootId || '' : '',
      updatedAt: Date.now(),
    });
    if (data.p) return page(`平台共用空間已連到 ${email}。`, true);

    const course = await getJson(env, 'course:' + data.c);
    if (course && course.acct && course.acct !== sub && course.courseFolder) {
      // 換帳號：舊資料夾留在原帳號，新帳號要重建
      await putJson(env, 'course:' + data.c, { mode: 'google', acct: sub, groups: {}, title: course.title || '', keepDays: course.keepDays, classDate: course.classDate || '' });
    } else {
      await putJson(env, 'course:' + data.c, { ...(course || {}), mode: 'google', acct: sub });
    }
    return page(`已連到 ${email} 的雲端硬碟，可以回到題本了。`, true, data.o, { type: 'iw-drive-auth', ok: true, course: data.c, email });
  } catch (err) {
    const msg = err instanceof UserError ? err.message : '登入時出錯了，請再試一次。';
    return page(msg, false, data && data.o, data && data.c ? { type: 'iw-drive-auth', ok: false, course: data.c, error: msg } : null);
  }
}

/** 登入完成頁：有開啟它的題本視窗就把結果送回去並關掉自己 */
function page(message, ok = false, targetOrigin = '', post = null) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const script = post && targetOrigin
    ? `<script>try{if(window.opener){window.opener.postMessage(${JSON.stringify(post).replace(/</g, '\\u003c')},${JSON.stringify(targetOrigin)});setTimeout(function(){window.close()},800)}}catch(e){}</script>`
    : '';
  const html = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>互動題本｜雲端硬碟</title><body style="font-family:system-ui,sans-serif;max-width:480px;margin:48px auto;padding:0 20px;line-height:1.6">
<h1 style="font-size:20px">${ok ? '完成' : '沒有完成'}</h1><p>${esc(message)}</p><p style="color:#57534E">這個視窗可以關掉了。</p>${script}</body></html>`;
  return new Response(html, { status: ok ? 200 : 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// ─── Google 權杖 ─────────────────────────────────────────────────────────────

async function googleToken(env, params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET || '', ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (data.error === 'invalid_grant') throw new UserError('雲端硬碟的授權已失效，請講師在「共享檔案」分頁重新用 Google 登入。');
    throw new Error('token ' + res.status);
  }
  return data;
}

const tokenCache = new Map();
async function accessToken(env, acctKey) {
  const hit = tokenCache.get(acctKey);
  if (hit && hit.exp > Date.now() + 60000) return hit.token;
  const acct = await getJson(env, 'acct:' + acctKey);
  if (!acct || !acct.refresh) {
    fail(acctKey === PLATFORM ? '平台共用空間還沒啟用，請講師改用自己的 Google 帳號登入。' : '講師還沒用 Google 登入雲端硬碟。');
  }
  const t = await googleToken(env, { grant_type: 'refresh_token', refresh_token: acct.refresh });
  tokenCache.set(acctKey, { token: t.access_token, exp: Date.now() + (t.expires_in || 3000) * 1000 });
  return t.access_token;
}

async function drive(env, acctKey, path, init = {}) {
  const token = await accessToken(env, acctKey);
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`${DRIVE}${path}${sep}supportsAllDrives=true`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (res.status === 204) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error('drive ' + res.status + ' ' + JSON.stringify(data.error || {}).slice(0, 200));
    e.status = res.status;
    throw e;
  }
  return data;
}

// ─── KV ──────────────────────────────────────────────────────────────────────

async function getJson(env, key) {
  const v = await env.TOKENS.get(key);
  return v ? JSON.parse(v) : null;
}
async function putJson(env, key, value) {
  await env.TOKENS.put(key, JSON.stringify(value));
}

// ─── 資料夾 ──────────────────────────────────────────────────────────────────

const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;
const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) || '未命名';
const groupFolderName = (n, name) => `${String(n).padStart(2, '0')}_${cleanName(name)}`;

/** 還在、沒進垃圾桶的資料夾就回傳 { id, name }，否則 null */
async function aliveFolder(env, acctKey, id) {
  if (!id) return null;
  try {
    const f = await drive(env, acctKey, `/files/${encodeURIComponent(id)}?fields=id,name,trashed,mimeType`);
    return f && !f.trashed && f.mimeType === FOLDER_MIME ? f : null;
  } catch (e) {
    if (e.status === 404 || e.status === 403) return null;
    throw e;
  }
}
async function makeFolder(env, acctKey, name, parent) {
  const body = { name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}) };
  return drive(env, acctKey, '/files?fields=id,name', { method: 'POST', body: JSON.stringify(body) });
}
async function shareByLink(env, acctKey, id, warnings) {
  try {
    await drive(env, acctKey, `/files/${encodeURIComponent(id)}/permissions?sendNotificationEmail=false`, {
      method: 'POST', body: JSON.stringify({ role: 'reader', type: 'anyone', allowFileDiscovery: false }),
    });
  } catch {
    if (!warnings.includes('share')) warnings.push('share');
  }
}

function acctOf(course) {
  return course.mode === 'shared' ? PLATFORM : course.acct;
}
async function loadCourse(env, code) {
  if (!COURSE_RE.test(String(code || ''))) fail('課程代碼不正確。');
  const course = await getJson(env, 'course:' + code);
  if (!course || !acctOf(course)) fail('講師還沒設定這門課的雲端硬碟，目前只能貼連結。');
  return course;
}

// ─── 動作 ────────────────────────────────────────────────────────────────────

const ACTIONS = {
  /** 查目前狀態：{ mode, account, platform } */
  async status(body, env) {
    const code = String(body.course || '');
    if (!COURSE_RE.test(code)) fail('課程代碼不正確。');
    const course = await getJson(env, 'course:' + code);
    const platform = await getJson(env, 'acct:' + PLATFORM);
    const out = { platform: platform ? platform.email : '', mode: '', account: '' };
    if (course && acctOf(course)) {
      const acct = await getJson(env, 'acct:' + acctOf(course));
      out.mode = course.mode;
      out.account = acct ? acct.email : '';
    }
    return out;
  },

  /** 講師選「平台共用空間」 */
  async useShared(body, env) {
    const code = String(body.course || '');
    if (!COURSE_RE.test(code)) fail('課程代碼不正確。');
    const platform = await getJson(env, 'acct:' + PLATFORM);
    if (!platform) fail('平台共用空間還沒啟用，請改用自己的 Google 帳號登入。');
    const course = (await getJson(env, 'course:' + code)) || {};
    const switching = course.mode !== 'shared' && course.courseFolder;
    await putJson(env, 'course:' + code, switching
      ? { mode: 'shared', groups: {}, title: course.title || '', keepDays: course.keepDays, classDate: course.classDate || '' }
      : { ...course, mode: 'shared', acct: '' });
    return { mode: 'shared', account: platform.email };
  },

  /**
   * 建立（或補建）資料夾：互動題本／<title>／00_講師公用＋各組。
   * body: { course, title, classDate:'YYYY-MM-DD', groups:[{gid,name}] }
   */
  async setup(body, env) {
    const code = String(body.course || '');
    const course = await loadCourse(env, code);
    const key = acctOf(course);
    const acct = await getJson(env, 'acct:' + key);
    const warnings = [];

    let root = await aliveFolder(env, key, acct.rootId);
    if (!root) {
      root = await makeFolder(env, key, ROOT_NAME, null);
      await putJson(env, 'acct:' + key, { ...acct, rootId: root.id });
    }
    const title = cleanName(body.title || code);
    let courseFolder = course.courseFolder && course.rootId === root.id ? await aliveFolder(env, key, course.courseFolder) : null;
    if (!courseFolder) {
      courseFolder = await makeFolder(env, key, title, root.id);
      course.groups = {};
      course.publicFolder = '';
    }
    await shareByLink(env, key, courseFolder.id, warnings);

    let pub = await aliveFolder(env, key, course.publicFolder);
    if (!pub) pub = await makeFolder(env, key, PUBLIC_FOLDER_NAME, courseFolder.id);

    const groups = { ...(course.groups || {}) };
    const list = Array.isArray(body.groups) ? body.groups.slice(0, 60) : [];
    for (let i = 0; i < list.length; i++) {
      const g = list[i] || {};
      const gid = String(g.gid || '');
      if (!SCOPE_RE.test(gid)) continue;
      const existing = await aliveFolder(env, key, groups[gid]);
      groups[gid] = existing ? existing.id : (await makeFolder(env, key, groupFolderName(i + 1, g.name || gid), courseFolder.id)).id;
    }

    const keepDays = Math.min(Math.max(Number(body.keepDays) || DEFAULT_KEEP_DAYS, 1), 90);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.classDate || '')) ? Date.parse(body.classDate + 'T00:00:00+08:00') : Date.now();
    const expires = day + (keepDays + 1) * 86400000;

    await putJson(env, 'course:' + code, {
      ...course, rootId: root.id, courseFolder: courseFolder.id, publicFolder: pub.id, groups,
      title, keepDays, classDate: body.classDate || '', expires,
    });
    return {
      account: acct.email,
      mode: course.mode,
      root: { id: root.id, name: ROOT_NAME, url: folderUrl(root.id) },
      course: { id: courseFolder.id, name: title, url: folderUrl(courseFolder.id) },
      public: { id: pub.id, name: PUBLIC_FOLDER_NAME, url: folderUrl(pub.id) },
      groups: Object.fromEntries(Object.entries(groups).map(([gid, id]) => [gid, { id, url: folderUrl(id) }])),
      expires,
      warnings,
    };
  },

  /** 開上傳工作階段。body: { course, scope, name, mime, size } */
  async start(body, env, origin) {
    const course = await loadCourse(env, body.course);
    const folderId = folderOf(course, body.scope);
    const size = Number(body.size) || 0;
    if (size <= 0) fail('檔案是空的。');
    if (size > MAX_BYTES) fail('檔案超過 100 MB，大影片請先放到自己的雲端，再貼分享連結。');
    const mime = String(body.mime || 'application/octet-stream').slice(0, 100);
    const token = await accessToken(env, acctOf(course));
    const res = await fetch(`${UPLOAD}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,size,mimeType`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mime,
        'X-Upload-Content-Length': String(size),
        Origin: origin,
      },
      body: JSON.stringify({ name: cleanName(body.name || '檔案'), parents: [folderId] }),
    });
    const uploadUrl = res.headers.get('Location');
    if (!res.ok || !uploadUrl) fail('雲端硬碟沒有開出上傳網址，請再試一次。');
    return { uploadUrl };
  },

  /** 上傳完成：確認位置、回傳檢視連結。body: { course, scope, fileId } */
  async finish(body, env) {
    const course = await loadCourse(env, body.course);
    const folderId = folderOf(course, body.scope);
    const key = acctOf(course);
    const f = await drive(env, key, `/files/${encodeURIComponent(String(body.fileId || ''))}?fields=id,name,size,mimeType,parents,webViewLink,trashed`);
    if (!f || f.trashed || !(f.parents || []).includes(folderId)) fail('找不到剛剛上傳的檔案。');
    return { id: f.id, name: f.name, size: Number(f.size) || 0, mime: f.mimeType, url: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view` };
  },

  /** 刪除素材時把雲端檔案移到垃圾桶。body: { course, fileId } */
  async trash(body, env) {
    const course = await loadCourse(env, body.course);
    const key = acctOf(course);
    const id = String(body.fileId || '');
    const f = await drive(env, key, `/files/${encodeURIComponent(id)}?fields=id,parents`).catch(() => null);
    if (!f) return {};
    const allowed = [course.publicFolder, ...Object.values(course.groups || {})];
    if (!(f.parents || []).some((p) => allowed.includes(p))) fail('這個檔案不在這門課的資料夾裡。');
    await drive(env, key, `/files/${encodeURIComponent(id)}?fields=id`, { method: 'PATCH', body: JSON.stringify({ trashed: true }) });
    return {};
  },

  /** 刪除課程：雲端資料夾移到垃圾桶、拿掉這門課的設定。body: { course } */
  async removeCourse(body, env) {
    const code = String(body.course || '');
    if (!COURSE_RE.test(code)) fail('課程代碼不正確。');
    const course = await getJson(env, 'course:' + code);
    if (course && course.courseFolder && acctOf(course)) {
      await drive(env, acctOf(course), `/files/${encodeURIComponent(course.courseFolder)}?fields=id`, { method: 'PATCH', body: JSON.stringify({ trashed: true }) }).catch(() => {});
    }
    await env.TOKENS.delete('course:' + code);
    return {};
  },
};

function folderOf(course, scope) {
  const s = String(scope || '');
  const id = s === 'public' ? course.publicFolder : (course.groups || {})[s];
  if (!id) fail('講師還沒建立這一組的雲端資料夾，目前只能貼連結。');
  return id;
}

// ─── 過期清理（每天一次） ───────────────────────────────────────────────────

async function cleanup(env) {
  let cursor;
  do {
    const page = await env.TOKENS.list({ prefix: 'course:', cursor });
    for (const { name } of page.keys) {
      const course = await getJson(env, name);
      if (!course || !course.expires || course.expires > Date.now()) continue;
      if (course.courseFolder && acctOf(course)) {
        try {
          await drive(env, acctOf(course), `/files/${encodeURIComponent(course.courseFolder)}?fields=id`, { method: 'PATCH', body: JSON.stringify({ trashed: true }) });
        } catch { /* 帳號已失效或資料夾不在了：照樣移除這筆 */ }
      }
      await env.TOKENS.delete(name);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}
