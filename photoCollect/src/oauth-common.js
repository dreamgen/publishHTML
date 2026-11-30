// Google OAuth 共用工具（由 gphotos.js 與 gdrive.js 共用，避免循環依賴）
// - State HMAC-SHA256 簽章／驗證
// - Refresh Token AES-GCM 加密／解密（HKDF salt/info 與既有資料相容）
// - Nonce cookie、Admin redirect helper、ID token 解碼
// - Google OAuth HTTP 存取（僅允許白名單網域；本機 DEV_MODE 導向 IMPORT_TEST_ORIGIN）
// - 預留獨立 GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET 介面，方便第三階段解耦 Restricted drive scope
import {
  HttpError, bytesToB64u, b64uToBytes, strToB64u, b64uToStr, safeEqual,
} from './util.js';
import { googleClientId, sessionSecret } from './session.js';

export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const STATE_TTL_S = 600;
export const NONCE_COOKIE = 'gpn';
export const CALLBACK_PATH = '/oauth/gphotos/callback';
export const GDRIVE_CALLBACK_PATH = '/oauth/gdrive/callback';

const enc = new TextEncoder();
const keyCache = new Map();

export function gphotosOAuthConfig(env) {
  const clientId = googleClientId(env) || '';
  const clientSecret = typeof env?.GOOGLE_CLIENT_SECRET === 'string' ? env.GOOGLE_CLIENT_SECRET.trim() : '';
  const enabled = !!clientId && !!clientSecret && sessionSecret(env).length >= 32;
  return {
    enabled,
    clientId,
    clientSecret,
    callbackPath: CALLBACK_PATH,
    dedicated: false,
  };
}

// 若有設定獨立 GOOGLE_DRIVE_CLIENT_ID，優先改用獨立 Client 與 /oauth/gdrive/callback；
// 否則回退至共用 GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET + /oauth/gphotos/callback。
export function gdriveOAuthConfig(env) {
  const driveId = typeof env?.GOOGLE_DRIVE_CLIENT_ID === 'string' ? env.GOOGLE_DRIVE_CLIENT_ID.trim() : '';
  if (driveId) {
    const driveSecret = typeof env?.GOOGLE_DRIVE_CLIENT_SECRET === 'string' ? env.GOOGLE_DRIVE_CLIENT_SECRET.trim() : '';
    return {
      enabled: !!driveSecret && sessionSecret(env).length >= 32,
      clientId: driveId,
      clientSecret: driveSecret,
      callbackPath: GDRIVE_CALLBACK_PATH,
      dedicated: true,
    };
  }
  return gphotosOAuthConfig(env);
}

export function testOrigin(env) {
  return env && env.DEV_MODE === '1' && typeof env.IMPORT_TEST_ORIGIN === 'string' && env.IMPORT_TEST_ORIGIN
    ? env.IMPORT_TEST_ORIGIN.replace(/\/+$/, '')
    : '';
}

export async function googleFetch(env, url, {
  allowedHosts,
  timeoutMs = 30_000,
  timeoutCode = 'oauth_timeout',
  timeoutMsg = '連線 Google 逾時，請稍後再試。',
  failCode = 'oauth_fetch_failed',
  failMsg = '無法連線 Google，請稍後再試。',
  ...init
} = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || (allowedHosts && !allowedHosts.has(u.hostname))) {
    throw new Error('host not allowed');
  }
  const origin = testOrigin(env);
  const target = origin ? `${origin}/${u.hostname}${u.pathname}${u.search}` : url;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(target, { ...init, signal: ctrl.signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new HttpError(504, timeoutCode, timeoutMsg);
    throw new HttpError(502, failCode, failMsg);
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 簽章與加密 ----------
async function hmacKey(env) {
  const s = sessionSecret(env);
  const k = `h:${s}`;
  if (!keyCache.has(k)) {
    keyCache.set(
      k,
      await crypto.subtle.importKey('raw', enc.encode(`gphotos-state:${s}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
    );
  }
  return keyCache.get(k);
}

async function hmac(env, text) {
  return bytesToB64u(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(text))));
}

async function aesKey(env) {
  const s = sessionSecret(env);
  const k = `a:${s}`;
  if (!keyCache.has(k)) {
    const base = await crypto.subtle.importKey('raw', enc.encode(s), 'HKDF', false, ['deriveKey']);
    keyCache.set(
      k,
      await crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('mv-photo-collect'), info: enc.encode('gphotos-refresh-token') },
        base,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      ),
    );
  }
  return keyCache.get(k);
}

export async function encryptToken(env, plain) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(plain)));
  return `${bytesToB64u(iv)}.${bytesToB64u(ct)}`;
}

export async function decryptToken(env, s) {
  try {
    const [iv, ct] = String(s || '').split('.');
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64uToBytes(iv) }, await aesKey(env), b64uToBytes(ct));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

export async function makeState(env, data) {
  const payload = strToB64u(JSON.stringify(data));
  return `${payload}.${await hmac(env, payload)}`;
}

export async function readState(env, s, now = Date.now()) {
  const str = String(s || '');
  const dot = str.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = str.slice(0, dot);
  if (!safeEqual(str.slice(dot + 1), await hmac(env, payload))) return null;
  let p;
  try { p = JSON.parse(b64uToStr(payload)); } catch { return null; }
  if (!p || typeof p.e !== 'string' || typeof p.n !== 'string' || typeof p.x !== 'number' || p.x * 1000 < now) return null;
  return p;
}

// ---------- Cookie 與 Redirect ----------
export function cookieOf(req, name) {
  for (const part of (req.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

export function cookieAttrs(url, maxAge, path = CALLBACK_PATH) {
  return `Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${url.protocol === 'https:' ? '; Secure' : ''}`;
}

export function redirectAdmin(url, id, paramKey, result, extra = '', cookiePath = CALLBACK_PATH) {
  const frag = `e=${encodeURIComponent(id || '')}&${paramKey}=${encodeURIComponent(result)}${extra}`;
  return new Response(null, {
    status: 302,
    headers: {
      location: `${url.origin}/admin#${frag}`,
      'set-cookie': `${NONCE_COOKIE}=; ${cookieAttrs(url, 0, cookiePath)}`,
      'cache-control': 'no-store',
    },
  });
}

export function decodeIdToken(t) {
  try {
    const p = JSON.parse(b64uToStr(String(t).split('.')[1]));
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}

// ---------- Token 交換、更新與撤銷 ----------
export async function exchangeAuthCode(env, oauthCfg, { code, redirectUri, allowedHosts, ...fetchOpts }) {
  const res = await googleFetch(env, TOKEN_URL, {
    allowedHosts,
    ...fetchOpts,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: oauthCfg.clientId,
      client_secret: oauthCfg.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  }).catch(() => null);
  let tok = null;
  try { tok = res ? await res.json() : null; } catch { /* 非 JSON */ }
  return { res, tok };
}

export async function refreshAccessToken(env, oauthCfg, refreshToken, { allowedHosts, ...fetchOpts } = {}) {
  const res = await googleFetch(env, TOKEN_URL, {
    allowedHosts,
    ...fetchOpts,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: oauthCfg.clientId,
      client_secret: oauthCfg.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  let j = null;
  try { j = await res.json(); } catch { /* 非 JSON */ }
  return { res, j };
}

export async function revokeOAuthToken(env, token, allowedHosts) {
  await googleFetch(env, REVOKE_URL, {
    allowedHosts,
    timeoutMs: 10_000,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }),
  });
}
