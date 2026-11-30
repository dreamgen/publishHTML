// 端對端與單元測試共用工具與常數
import { createHash, createHmac, createPrivateKey, randomBytes, sign as rsaSign } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

export const BASE = process.env.BASE_URL || 'http://localhost:8787';
export const SECRET = process.env.CREATE_SECRET || 'local-dev-secret';
export const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'test-client.apps.googleusercontent.com';
export const SESSION_SECRET = process.env.SESSION_SECRET || 'local-dev-session-secret-0123456789abcdef';
export const ORIGIN = new URL(BASE).origin;
export const RUN = randomBytes(3).toString('hex');

let pass = 0;
let fail = 0;

export function ok(cond, name, extra) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`, extra === undefined ? '' : JSON.stringify(extra));
  }
}

export const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });
export const getResult = () => ({ pass, fail });
export const resetResult = () => { pass = 0; fail = 0; };

export async function runStandalone(metaUrl, fn) {
  if (!process.argv[1] || metaUrl !== pathToFileURL(process.argv[1]).href) return;
  try {
    await fn();
  } catch (e) {
    console.error('測試異常', e);
    process.exit(1);
  }
  const r = getResult();
  console.log(`\n結果：通過 ${r.pass} 項，失敗 ${r.fail} 項`);
  process.exit(r.fail ? 1 : 0);
}

export const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);
export const makeJpeg = (tag) => Buffer.concat([JPEG, Buffer.from(tag)]);
export const sha = (b) => createHash('sha256').update(b).digest('hex');
export const sha256hex = (s) => createHash('sha256').update(s).digest('hex');
export const b64u = (b) => Buffer.from(b).toString('base64url');
export const nowS = () => Math.floor(Date.now() / 1000);
export const iso = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString();
export const tpeMD = (isoStr) => {
  const d = new Date(Date.parse(isoStr) + 8 * 3600000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
};

export const DEFAULT_PNG = readFileSync(new URL('../public/assets/og-default.png', import.meta.url));
export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
export const TINY_JPG = makeJpeg('og-card');
export const pngSize = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
export const BOT = { 'user-agent': 'facebookexternalhit/1.1' };

export function metaOf(html, key) {
  const m = new RegExp(`<meta\\s+(?:property|name)="${key}"\\s+content="([^"]*)"`).exec(html);
  return m ? m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null;
}
export const titleOf = (html) => (/<title>([^<]*)<\/title>/.exec(html) || [])[1] ?? null;

export async function api(method, path, { token, body, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload = raw;
  if (body !== undefined) {
    h['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + path, { method, headers: h, body: payload });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = null;
  if ((res.headers.get('content-type') || '').includes('json')) data = JSON.parse(buf.toString('utf8'));
  return { status: res.status, headers: res.headers, data, buf };
}

export async function uploadPhoto(code, { bytes, type = 'image/jpeg', meta = {}, thumb = true, hash }) {
  const h = hash || sha(bytes);
  const fd = new FormData();
  fd.set('photo', new File([bytes], 'x.jpg', { type }));
  if (thumb) fd.set('thumb', new File([JPEG], 't.jpg', { type: 'image/jpeg' }));
  fd.set('meta', JSON.stringify({ hash: h, ...meta }));
  const res = await fetch(`${BASE}/api/u/${code}/photo`, { method: 'POST', body: fd });
  return { status: res.status, data: await res.json(), hash: h };
}

export async function createEvent(name, date) {
  const r = await api('POST', '/api/create', { headers: { 'x-create-secret': SECRET }, body: { name, date } });
  if (r.status !== 201) throw new Error('建立活動失敗 ' + JSON.stringify(r.data));
  return r.data;
}

export async function getPage(path) {
  const res = await fetch(BASE + path, { headers: BOT });
  return { status: res.status, html: await res.text() };
}

export async function localR2Keys() {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const base = new URL('../.wrangler/state/v3/r2/', import.meta.url);
    const keys = [];
    const walk = (dir) => {
      for (const f of readdirSync(dir, { withFileTypes: true })) {
        const full = new URL(f.name + (f.isDirectory() ? '/' : ''), dir);
        if (f.isDirectory()) walk(full);
        else if (f.name.endsWith('.sqlite')) {
          const db = new DatabaseSync(full.pathname, { readOnly: true });
          try { for (const r of db.prepare('SELECT key FROM _mf_objects').all()) keys.push(r.key); } catch { /* 不是物件表 */ }
          db.close();
        }
      }
    };
    if (!existsSync(base)) return null;
    walk(base);
    return keys;
  } catch {
    return null;
  }
}

export async function localR2Text(key) {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const root = new URL('../.wrangler/state/v3/r2/', import.meta.url);
    const dir = new URL('miniflare-R2BucketObject/', root);
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.sqlite') || f === 'metadata.sqlite') continue;
      const db = new DatabaseSync(new URL(f, dir).pathname, { readOnly: true });
      let row;
      try { row = db.prepare('SELECT blob_id FROM _mf_objects WHERE key = ?').get(key); } catch { /* 不是物件表 */ }
      db.close();
      if (row) return readFileSync(new URL(`mv-photo-collect/blobs/${row.blob_id}`, root), 'utf8');
    }
    return null;
  } catch {
    return undefined;
  }
}

export const PRIV_JWK = JSON.parse(readFileSync(new URL('./fixtures/test-jwk-private.json', import.meta.url), 'utf8'));
export const PRIV_KEY = createPrivateKey({ key: PRIV_JWK, format: 'jwk' });

export function mintIdToken(user, overrides = {}, opts = {}) {
  const claims = {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub: user.sub,
    email: user.email,
    email_verified: true,
    name: user.name,
    picture: user.picture || 'https://lh3.googleusercontent.com/a/test',
    iat: nowS(),
    exp: nowS() + 3600,
    ...overrides,
  };
  for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
  const header = { alg: opts.alg || 'RS256', typ: 'JWT', kid: opts.kid === undefined ? PRIV_JWK.kid : opts.kid };
  if (opts.kid === null) delete header.kid;
  const data = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
  if (opts.alg === 'none') return data + '.';
  const sig = rsaSign('RSA-SHA256', Buffer.from(data), opts.key || PRIV_KEY);
  return `${data}.${b64u(sig)}`;
}

export const mkUser = (tag, domain = 'example.org') => ({
  sub: `t-${RUN}-${tag}`,
  email: `${tag}-${RUN}@${domain}`,
  name: `User ${tag}`,
  picture: `https://lh3.googleusercontent.com/a/${tag}`,
});

export class Jar {
  constructor() {
    this.c = new Map();
    this.setCookies = [];
  }
  header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, path, { body, headers = {}, origin = ORIGIN, token, raw } = {}) {
    const h = { ...headers };
    if (origin) h.origin = origin;
    const ck = this.header();
    if (ck) h.cookie = ck;
    if (token) h.authorization = `Bearer ${token}`;
    let payload = raw;
    if (body !== undefined) {
      h['content-type'] = h['content-type'] || 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(BASE + path, { method, headers: h, body: payload });
    const buf = Buffer.from(await res.arrayBuffer());
    let data = null;
    if ((res.headers.get('content-type') || '').includes('json')) data = JSON.parse(buf.toString('utf8'));
    this.setCookies = res.headers.getSetCookie();
    for (const sc of this.setCookies) {
      const [kv] = sc.split(';');
      const i = kv.indexOf('=');
      const name = kv.slice(0, i).trim();
      const val = kv.slice(i + 1).trim();
      if (/;\s*Max-Age=0/i.test(sc) || val === '') this.c.delete(name);
      else this.c.set(name, val);
    }
    return { status: res.status, headers: res.headers, data, buf, text: buf.toString('utf8') };
  }
  get(path, o) { return this.req('GET', path, o); }
  post(path, body, o = {}) { return this.req('POST', path, { body, ...o }); }
  patch(path, body, o = {}) { return this.req('PATCH', path, { body, ...o }); }
  del(path, o) { return this.req('DELETE', path, o); }
}

export async function loginAs(jar, user, overrides, opts) {
  return jar.post('/api/auth/google', { credential: mintIdToken(user, overrides, opts) });
}

export function forgeSession(payload, secret = SESSION_SECRET) {
  const p = b64u(JSON.stringify(payload));
  return `${p}.${createHmac('sha256', secret).update(p).digest('base64url')}`;
}

export function rawRequest(method, path, { host, headers = {}, body } = {}) {
  const u = new URL(BASE);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: u.hostname,
      port: u.port,
      path,
      method,
      headers: { host, ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, data, text });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// 記憶體版 R2（單元測試用）：支援 get/put(onlyIf)/delete/list
export class MemR2 {
  constructor() {
    this.m = new Map();
    this.n = 0;
    this.failPut = false;
  }
  async get(key) {
    await null;
    const o = this.m.get(key);
    if (!o) return null;
    return { key, etag: o.etag, size: o.body.length, uploaded: o.uploaded, text: async () => o.body, json: async () => JSON.parse(o.body) };
  }
  async put(key, value, opts = {}) {
    if (this.failPut) throw new Error('R2 put failed (測試注入)');
    await null;
    const cur = this.m.get(key);
    const c = opts.onlyIf || {};
    if (c.etagMatches && (!cur || cur.etag !== c.etagMatches)) return null;
    if (c.etagDoesNotMatch === '*' && cur) return null;
    const etag = 'e' + ++this.n;
    const body = typeof value === 'string' ? value : String(value);
    this.m.set(key, { body, etag, uploaded: new Date() });
    return { etag };
  }
  async delete(key) {
    for (const k of [].concat(key)) this.m.delete(k);
  }
  async list({ prefix = '', delimiter = '' } = {}) {
    const keys = [...this.m.keys()].filter((k) => k.startsWith(prefix)).sort();
    if (!delimiter) {
      return {
        objects: keys.map((k) => {
          const o = this.m.get(k);
          return { key: k, size: o.body.length, uploaded: o.uploaded };
        }),
        delimitedPrefixes: [],
        truncated: false,
      };
    }
    const objects = [];
    const prefixes = new Set();
    for (const k of keys) {
      const rest = k.slice(prefix.length);
      const di = rest.indexOf(delimiter);
      if (di >= 0) prefixes.add(prefix + rest.slice(0, di + 1));
      else {
        const o = this.m.get(k);
        objects.push({ key: k, size: o.body.length, uploaded: o.uploaded });
      }
    }
    return { objects, delimitedPrefixes: [...prefixes], truncated: false };
  }
  json(key) {
    const o = this.m.get(key);
    return o ? JSON.parse(o.body) : null;
  }
}
