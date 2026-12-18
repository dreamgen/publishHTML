import assert from 'assert/strict';
// 執行：node test/drive-worker.mjs（不連網，Google 與 KV 都是假的）
const W = (await import(new URL('../tools/drive-worker/src/index.js', import.meta.url))).default;
const store = new Map();
const KV = { get: async k => store.has(k) ? store.get(k) : null, put: async (k,v) => { store.set(k,v); }, delete: async k => { store.delete(k); },
  list: async ({prefix}) => ({ keys: [...store.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})), list_complete: true }) };
const env = { TOKENS: KV, GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', STATE_SECRET: 's3cret', ADMIN_KEY: 'adm', ALLOWED_ORIGINS: 'https://dreamgen.github.io' };
const ORIGIN = 'https://dreamgen.github.io';
// fake Google
const files = new Map(); let nid = 0; const perms = []; const calls = [];
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
globalThis.fetch = async (url, init = {}) => {
  url = String(url); calls.push([init.method||'GET', url]);
  const J = (o, s=200, h={}) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type':'application/json', ...h } });
  if (url === 'https://oauth2.googleapis.com/token') {
    const p = new URLSearchParams(String(init.body));
    if (p.get('grant_type') === 'authorization_code') {
      const who = p.get('code') === 'plat' ? { sub: 'P1', email: 'zi.app.service@1-kuan-tao.org.tw' } : { sub: 'T1', email: 'teacher@x.org' };
      return J({ access_token: 'at', refresh_token: 'rt-'+who.sub, scope: 'openid email https://www.googleapis.com/auth/drive.file', id_token: 'h.'+b64(who)+'.s' });
    }
    if (p.get('refresh_token') === 'rt-bad') return J({ error: 'invalid_grant' }, 400);
    return J({ access_token: 'at2', expires_in: 3600 });
  }
  if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable')) {
    assert.equal(init.headers.Origin, ORIGIN);
    const meta = JSON.parse(init.body);
    return new Response('', { status: 200, headers: { Location: 'https://upload.example/session1?parent='+meta.parents[0] } });
  }
  const m = url.match(/^https:\/\/www\.googleapis\.com\/drive\/v3\/files(?:\/([^/?]+))?(\/permissions)?\?/);
  assert.ok(m, 'unexpected '+url);
  if (m[2]) { perms.push(m[1]); return J({ id: 'perm' }); }
  if (!m[1] && init.method === 'POST') { const b = JSON.parse(init.body); const id = 'F'+(++nid); files.set(id, { id, name: b.name, mimeType: b.mimeType, parents: b.parents||[], trashed:false }); return J({ id, name: b.name }); }
  const f = files.get(decodeURIComponent(m[1]));
  if (!f) return J({ error: { code: 404 } }, 404);
  if (init.method === 'PATCH') { Object.assign(f, JSON.parse(init.body)); return J({ id: f.id }); }
  return J({ ...f, size: f.size, webViewLink: 'https://drive.google.com/file/d/'+f.id+'/view' });
};
const req = (path, opt={}) => W.fetch(new Request('https://iw-drive.example.workers.dev'+path, opt), env);
const post = async (body, origin=ORIGIN) => { const r = await req('/', { method:'POST', headers: { Origin: origin, 'Content-Type':'text/plain' }, body: JSON.stringify(body) }); return [r.status, await r.json(), r]; };

// CORS / origin
let [st, d] = await post({ action:'status', course:'ABC123' }, 'https://evil.com'); assert.equal(st, 403);
[st, d] = await post({ action:'status', course:'ABC123' }); assert.equal(st, 200); assert.deepEqual(d, { ok:true, platform:'', mode:'', account:'' });
// no course yet
[st, d] = await post({ action:'setup', course:'ABC123', groups:[] }); assert.equal(st, 400); assert.match(d.error, /還沒設定/);
[st, d] = await post({ action:'useShared', course:'ABC123' }); assert.equal(st, 400); assert.match(d.error, /平台共用空間還沒啟用/);

// auth start: bad origin, bad admin key
let r = await req('/auth/start?course=ABC123&origin=https://evil.com'); assert.equal(r.status, 400);
r = await req('/auth/start?platform=1&key=nope'); assert.equal(r.status, 400);
// platform connect
r = await req('/auth/start?platform=1&key=adm', { redirect:'manual' }); assert.equal(r.status, 302);
let loc = new URL(r.headers.get('Location')); assert.equal(loc.searchParams.get('access_type'), 'offline'); assert.match(loc.searchParams.get('scope'), /drive\.file/);
assert.equal(loc.searchParams.get('redirect_uri'), 'https://iw-drive.example.workers.dev/auth/callback');
r = await req('/auth/callback?code=plat&state='+encodeURIComponent(loc.searchParams.get('state'))); assert.equal(r.status, 200);
assert.equal(JSON.parse(store.get('acct:platform')).email, 'zi.app.service@1-kuan-tao.org.tw');
// tampered state
r = await req('/auth/callback?code=x&state='+encodeURIComponent(loc.searchParams.get('state').replace(/.$/, 'A'))); assert.equal(r.status, 400);

// teacher login for course
r = await req('/auth/start?course=ABC123&origin='+encodeURIComponent(ORIGIN), { redirect:'manual' });
loc = new URL(r.headers.get('Location'));
r = await req('/auth/callback?code=t&state='+encodeURIComponent(loc.searchParams.get('state')));
let html = await r.text(); assert.equal(r.status, 200); assert.match(html, /postMessage/); assert.match(html, /"https:\/\/dreamgen.github.io"/); assert.match(html, /teacher@x.org/);
[st, d] = await post({ action:'status', course:'ABC123' }); assert.equal(d.mode, 'google'); assert.equal(d.account, 'teacher@x.org'); assert.equal(d.platform, 'zi.app.service@1-kuan-tao.org.tw');

// setup
[st, d] = await post({ action:'setup', course:'ABC123', title:'MV分享課_ABC123', classDate:'2026-12-19', keepDays:30, groups:[{gid:'g1',name:'第一組'},{gid:'g2',name:'第二組'},{gid:'bad/x',name:'x'}] });
assert.equal(st, 200, JSON.stringify(d));
assert.equal(d.account, 'teacher@x.org'); assert.equal(Object.keys(d.groups).length, 2);
assert.equal(files.get(d.root.id).name, '互動題本'); assert.equal(files.get(d.course.id).parents[0], d.root.id);
assert.equal(files.get(d.groups.g1.id).name, '01_第一組'); assert.equal(files.get(d.public.id).name, '00_講師公用');
assert.ok(perms.includes(d.course.id)); assert.equal(d.expires, Date.parse('2026-12-19T00:00:00+08:00') + 31*86400000);
const first = d;
// setup again is idempotent, adds new group
[st, d] = await post({ action:'setup', course:'ABC123', title:'MV分享課_ABC123', classDate:'2026-12-19', groups:[{gid:'g1',name:'第一組'},{gid:'g2',name:'第二組'},{gid:'g3',name:'第三組'}] });
assert.equal(d.course.id, first.course.id); assert.equal(d.groups.g1.id, first.groups.g1.id); assert.equal(files.get(d.groups.g3.id).name, '03_第三組');

// upload flow
[st, d] = await post({ action:'start', course:'ABC123', scope:'g1', name:'mv.mp4', mime:'video/mp4', size: 1000 }); assert.equal(st, 200); assert.match(d.uploadUrl, /parent=/);
[st, d] = await post({ action:'start', course:'ABC123', scope:'g9', name:'a', size: 10 }); assert.equal(st, 400);
[st, d] = await post({ action:'start', course:'ABC123', scope:'g1', name:'a', size: 200*1024*1024 }); assert.equal(st, 400);
files.set('UP1', { id:'UP1', name:'mv.mp4', mimeType:'video/mp4', size:'1000', parents:[first.groups.g1.id], trashed:false });
files.set('OTHER', { id:'OTHER', name:'x', parents:['elsewhere'], trashed:false });
[st, d] = await post({ action:'finish', course:'ABC123', scope:'g1', fileId:'UP1' }); assert.equal(st, 200); assert.equal(d.size, 1000); assert.match(d.url, /UP1/);
[st, d] = await post({ action:'finish', course:'ABC123', scope:'g2', fileId:'UP1' }); assert.equal(st, 400);
[st, d] = await post({ action:'trash', course:'ABC123', fileId:'OTHER' }); assert.equal(st, 400); assert.equal(files.get('OTHER').trashed, false);
[st, d] = await post({ action:'trash', course:'ABC123', fileId:'UP1' }); assert.equal(st, 200); assert.equal(files.get('UP1').trashed, true);

// switch to shared: folder map resets, new root in platform drive
[st, d] = await post({ action:'useShared', course:'ABC123' }); assert.equal(d.account, 'zi.app.service@1-kuan-tao.org.tw');
assert.ok(!JSON.parse(store.get('course:ABC123')).courseFolder);
[st, d] = await post({ action:'setup', course:'ABC123', title:'MV', classDate:'2026-12-19', groups:[{gid:'g1',name:'一'}] });
assert.notEqual(d.course.id, first.course.id); assert.equal(d.account, 'zi.app.service@1-kuan-tao.org.tw');

// expired token message
store.set('acct:T9', JSON.stringify({ sub:'T9', email:'old@x', refresh:'rt-bad' }));
store.set('course:OLD001', JSON.stringify({ mode:'google', acct:'T9', groups:{g1:'zz'}, publicFolder:'pp' }));
[st, d] = await post({ action:'start', course:'OLD001', scope:'g1', name:'a', size: 5 }); assert.equal(st, 400); assert.match(d.error, /重新用 Google 登入/);

// cleanup trashes expired course
const c = JSON.parse(store.get('course:ABC123')); c.expires = Date.now() - 1; store.set('course:ABC123', JSON.stringify(c));
await W.scheduled({}, env);
assert.ok(!store.has('course:ABC123')); assert.equal(files.get(c.courseFolder).trashed, true);

// removeCourse
[st, d] = await post({ action:'removeCourse', course:'OLD001' }); assert.equal(st, 200); assert.ok(!store.has('course:OLD001'));
// OPTIONS
r = await req('/', { method:'OPTIONS', headers:{ Origin: ORIGIN } }); assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
console.log('WORKER OK');
