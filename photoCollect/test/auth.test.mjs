// Google 登入與角色權限整合測試
import { generateKeyPairSync } from 'node:crypto';
import {
  BASE, SECRET, CLIENT_ID, ORIGIN, RUN, TINY_PNG,
  ok, eq, Jar, mkUser, loginAs, mintIdToken, forgeSession,
  makeJpeg, sha, sha256hex, nowS, localR2Text, rawRequest, runStandalone,
} from './helpers.mjs';

export async function authTests() {
  const { CSP } = await import('../src/util.js');
  const A = mkUser('alice');
  const B = { ...mkUser('bob'), email: 'creator@example.com' }; // 在 CREATOR_EMAILS 名單
  const C = mkUser('carol', 'corp.example.com'); // @corp.example.com 網域
  const D = mkUser('dave');
  const jA = new Jar(); const jB = new Jar(); const jC = new Jar(); const jD = new Jar();
  const anon = new Jar();
  let r;

  console.log('[登入：設定與驗證失敗]');
  r = await anon.get('/api/auth/config');
  eq([r.status, r.data], [200, { google_client_id: CLIENT_ID }], 'GET /api/auth/config');
  r = await anon.get('/api/me');
  eq([r.status, r.data], [200, { user: null }], '未登入 /api/me → user:null');
  const bads = [
    ['錯誤 aud', mintIdToken(A, { aud: 'other-client.apps.googleusercontent.com' }), 'invalid_token'],
    ['已過期（exp 在 2 分鐘前）', mintIdToken(A, { exp: nowS() - 120 }), 'invalid_token'],
    ['iss 不是 Google', mintIdToken(A, { iss: 'https://evil.example.com' }), 'invalid_token'],
    ['email_verified=false', mintIdToken(A, { email_verified: false }), 'email_unverified'],
    ['缺 email_verified', mintIdToken(A, { email_verified: undefined }), 'email_unverified'],
    ['缺 sub', mintIdToken(A, { sub: undefined }), 'invalid_token'],
    ['alg=none', mintIdToken(A, {}, { alg: 'none' }), 'invalid_token'],
    ['alg=HS256', mintIdToken(A, {}, { alg: 'HS256' }), 'invalid_token'],
    ['缺 kid', mintIdToken(A, {}, { kid: null }), 'invalid_token'],
    ['非 JWT 字串', 'not.a.jwt', 'invalid_token'],
    ['非 JWT 字串（無點）', 'abc', 'invalid_token'],
  ];
  {
    const good = mintIdToken(A);
    const [h, p, s] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), email: 'admin@evil.example', sub: 'victim' })).toString('base64url');
    bads.push(['payload 被竄改（簽章沒重簽）', `${h}.${forged}.${s}`, 'invalid_token']);
    const sb = Buffer.from(s, 'base64url');
    sb[sb.length - 1] ^= 0x01;
    bads.push(['簽章被竄改', `${h}.${p}.${sb.toString('base64url')}`, 'invalid_token']);
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    bads.push(['用別把私鑰簽（kid 相同）', mintIdToken(A, {}, { key: other }), 'invalid_token']);
  }
  for (const [label, cred, code] of bads) {
    const j = new Jar();
    r = await j.post('/api/auth/google', { credential: cred });
    ok(r.status === 401 && r.data.error === code && !r.headers.get('set-cookie'), `登入失敗：${label} → 401 ${code} 且無 Set-Cookie`, { s: r.status, d: r.data });
  }
  {
    const j = new Jar();
    r = await j.post('/api/auth/google', { credential: mintIdToken(A, {}, { kid: 'unknown-kid' }) });
    ok([401, 503].includes(r.status) && !r.headers.get('set-cookie'), '登入失敗：未知 kid → 401/503（改向 Google 取金鑰）且無 Set-Cookie', r.status);
    r = await j.post('/api/auth/google', {});
    ok(r.status === 401 && r.data.error === 'invalid_token', '缺 credential → 401');
    r = await j.req('POST', '/api/auth/google', { raw: '{oops', headers: { 'content-type': 'application/json' } });
    ok(r.status === 400, '壞 JSON → 400');
    r = await j.req('POST', '/api/auth/google', { body: { credential: mintIdToken(A) }, origin: 'https://evil.example' });
    ok(r.status === 403 && r.data.error === 'bad_origin' && !r.headers.get('set-cookie'), '/api/auth/google 帶不同源 Origin → 403');
    r = await j.req('GET', '/api/auth/google');
    ok(r.status === 405, 'GET /api/auth/google 405');
  }

  console.log('[登入：成功、cookie、/api/me、登出]');
  {
    const z = mkUser('skew');
    const j = new Jar();
    r = await loginAs(j, z, { exp: nowS() - 30 });
    ok(r.status === 200 && r.data.user.email === z.email.toLowerCase(), 'exp 過期 30 秒仍在 60 秒容許時差內 → 登入成功');
  }
  r = await loginAs(jA, A);
  ok(r.status === 200 && r.data.user.sub === A.sub && r.data.user.email === A.email && r.data.user.name === A.name && r.data.user.picture === A.picture && r.data.user.can_create === false, '登入成功回 user', r.data);
  const sc = r.headers.get('set-cookie') || '';
  ok(/^mvs=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+;/.test(sc), 'Set-Cookie 名稱 mvs，值為 payload.hmac');
  ok(/HttpOnly/i.test(sc) && /SameSite=Lax/i.test(sc) && /Path=\//.test(sc) && /Max-Age=2592000/.test(sc) && !/Secure/i.test(sc), 'cookie 屬性：HttpOnly、SameSite=Lax、Path=/、Max-Age=2592000、本機 http 無 Secure', sc);
  {
    const val = sc.split(';')[0].slice(4);
    const pay = JSON.parse(Buffer.from(val.split('.')[0], 'base64url'));
    ok(pay.sub === A.sub && pay.email === A.email && pay.name === A.name && Math.abs(pay.exp - (nowS() + 2592000)) < 30, 'cookie payload 含 sub/email/name/picture/exp(秒，約 30 天後)', pay);
  }
  r = await jA.get('/api/me');
  eq([r.status, r.data], [200, { user: { sub: A.sub, email: A.email, name: A.name, picture: A.picture, can_create: false }, events: [], shared: [], uploads: [] }], '登入後 /api/me');
  ok(r.headers.get('cache-control') === 'no-store', '/api/me no-store');
  {
    const val = jA.c.get('mvs');
    const t = new Jar();
    t.c.set('mvs', val.slice(0, 5) + (val[5] === 'A' ? 'B' : 'A') + val.slice(6));
    r = await t.get('/api/me');
    eq(r.data, { user: null }, 'cookie payload 被改 → 視同未登入');
    t.c.set('mvs', val.slice(0, -2) + (val.endsWith('AA') ? 'BB' : 'AA'));
    r = await t.get('/api/me');
    eq(r.data, { user: null }, 'cookie 簽章被改 → 視同未登入');
    t.c.set('mvs', forgeSession({ sub: A.sub, email: A.email, name: 'x', picture: '', exp: nowS() - 5 }));
    r = await t.get('/api/me');
    eq(r.data, { user: null }, '簽章正確但 exp 已過期 → 視同未登入');
    t.c.set('mvs', forgeSession({ sub: A.sub, email: A.email, name: 'x', picture: '', exp: nowS() + 600 }, 'a-different-secret-0123456789abcdefgh'));
    r = await t.get('/api/me');
    eq(r.data, { user: null }, '用別的密鑰簽的 cookie → 視同未登入');
    t.c.set('mvs', forgeSession({ sub: A.sub, email: A.email, name: 'x', picture: '', exp: nowS() + 600 }));
    r = await t.get('/api/me');
    ok(r.data.user && r.data.user.sub === A.sub, '自簽的有效 cookie（格式相容）→ 已登入');
  }
  {
    const t = new Jar();
    await loginAs(t, A);
    r = await t.post('/api/auth/logout', {}, { origin: null });
    ok(r.status === 403 && r.data.error === 'bad_origin', '有 cookie 的登出缺 Origin → 403');
    r = await t.post('/api/auth/logout', {}, { origin: 'https://evil.example' });
    ok(r.status === 403, '有 cookie 的登出 Origin 不同 → 403');
    r = await t.post('/api/auth/logout', {});
    const out = r.headers.get('set-cookie') || '';
    ok(r.status === 200 && r.data.ok === true && /^mvs=;/.test(out) && /Max-Age=0/.test(out), '登出 → 200 並清除 cookie');
    r = await t.get('/api/me');
    eq(r.data, { user: null }, '登出後 /api/me → user:null');
    r = await anon.post('/api/auth/logout', {}, { origin: null });
    ok(r.status === 200, '沒登入時登出也是 200（冪等）');
    r = await anon.get('/api/auth/logout');
    ok(r.status === 405, 'GET /api/auth/logout 405');
  }
  r = await loginAs(new Jar(), { ...A, name: 'Alice Renamed' });
  ok(r.status === 200 && r.data.user.name === 'Alice Renamed', '重新登入更新姓名');
  r = await loginAs(jA, A);

  console.log('[已登入建立活動]');
  r = await jA.post('/api/create', { name: '無資格' });
  ok(r.status === 401 && r.data.error === 'bad_create_secret', '沒 can_create 也不在 CREATOR_EMAILS、無密碼 → 401');
  r = await jA.post('/api/create', { name: '無資格' }, { headers: { 'x-create-secret': 'wrong' } });
  ok(r.status === 401 && r.data.error === 'bad_create_secret', '錯誤密碼 → 401');
  r = await jA.post('/api/create', { name: 'A 的活動', date: '2026-11-08' }, { headers: { 'x-create-secret': SECRET }, origin: null });
  ok(r.status === 403 && r.data.error === 'bad_origin', '登入狀態建立活動缺 Origin → 403');
  r = await jA.post('/api/create', { name: 'A 的活動', date: '2026-11-08' }, { headers: { 'x-create-secret': SECRET }, origin: 'https://evil.example' });
  ok(r.status === 403 && r.data.error === 'bad_origin', '登入狀態建立活動 Origin 不同 → 403');
  r = await jA.post('/api/create', { name: 'A 的活動', date: '2026-11-08' }, { headers: { 'x-create-secret': SECRET } });
  ok(r.status === 201 && r.data.admin_code && r.data.upload_code, '登入 + 正確建立密碼 → 201（仍回 admin_code）');
  const evA = r.data;
  r = await jA.get('/api/me');
  ok(r.data.user.can_create === true, '帶正確密碼後 can_create = true');
  eq(r.data.events, [{ event_id: evA.event_id, name: 'A 的活動', date: '2026-11-08', end_date: null, stage: 'planning', role: 'owner' }], 'me.events 出現新活動，role=owner');
  r = await jA.post('/api/create', { name: 'A 的第二場' });
  ok(r.status === 201, '之後免密碼可建立');
  const evA2 = r.data;
  r = await jA.get('/api/me');
  eq(r.data.events.map((e) => e.event_id), [evA2.event_id, evA.event_id], 'me.events 新到舊');
  r = await jA.post('/api/create', { name: '' });
  ok(r.status === 400, '已登入可建立者：空名稱仍 400');
  r = await jA.get(`/api/admin/${evA.event_id}`);
  ok(r.status === 200 && r.data.role === 'owner' && r.data.auth === 'account' && r.data.config.owner.sub === A.sub && r.data.config.owner.email === A.email && Array.isArray(r.data.config.members) && !('admin_hash' in r.data.config), '建立者以 cookie 管理：role=owner、auth=account、config.owner 正確');

  r = await loginAs(jB, B);
  eq(r.data.user.can_create, true, 'CREATOR_EMAILS 完整 Email → can_create 有效值為 true');
  r = await jB.post('/api/create', { name: 'B 的活動' });
  ok(r.status === 201, 'CREATOR_EMAILS 內的 Email 免密碼建立');
  const evB = r.data;
  r = await jB.get(`/api/admin/${evB.event_id}`);
  eq([r.data.role, r.data.config.owner.email], ['owner', 'creator@example.com'], 'B 是自己活動的 owner');
  await loginAs(jC, C);
  r = await jC.post('/api/create', { name: 'C 的活動' });
  ok(r.status === 201, 'CREATOR_EMAILS 的 @網域 免密碼建立');
  for (const em of ['x@evilcorp.example.com', 'x@sub.corp.example.com', 'x@corp.example.com.evil.org']) {
    const j = new Jar();
    await loginAs(j, { sub: `t-${RUN}-n-${em}`, email: em, name: 'n' });
    r = await j.post('/api/create', { name: 'X' });
    ok(r.status === 401, `非名單網域 ${em} → 401`);
  }
  await loginAs(jD, D);
  r = await jD.post('/api/create', { name: 'D' });
  ok(r.status === 401, 'D（一般使用者）無法免密碼建立');

  r = await anon.post('/api/create', { name: 'legacy' }, { headers: { 'x-create-secret': SECRET }, origin: null });
  ok(r.status === 201, '未登入 + 建立密碼（不帶 Origin）行為不變');
  const evL = r.data;
  r = await anon.post('/api/create', { name: 'legacy' }, { origin: null });
  ok(r.status === 401, '未登入、沒密碼 → 401');
  r = await anon.get(`/api/admin/${evL.event_id}`, { token: evL.admin_code });
  ok(r.status === 200 && r.data.role === 'owner' && r.data.auth === 'key' && r.data.config.owner === null && Array.isArray(r.data.config.members), '舊管理碼：role=owner、auth=key、config.owner=null');
  r = await anon.get(`/api/admin/${evL.event_id}`);
  ok(r.status === 401 && r.data.error === 'unauthorized', '無 Bearer 無 cookie → 401');
  r = await anon.get(`/api/admin/ev_aaaaaaaaaaaa`);
  ok(r.status === 401, '無任何憑證、活動不存在 → 401（維持原順序）');
  r = await jA.get(`/api/admin/ev_aaaaaaaaaaaa`);
  ok(r.status === 404, '登入、活動不存在 → 404');
  r = await jA.get(`/api/admin/bad-id`);
  ok(r.status === 400, '壞 id → 400（先於授權）');

  console.log('[認領 claim]');
  r = await anon.post(`/api/admin/${evL.event_id}/claim`, {}, { token: evL.admin_code, origin: null });
  ok(r.status === 401, 'claim 只有管理碼沒登入 → 401');
  r = await jA.post(`/api/admin/${evL.event_id}/claim`, {});
  ok(r.status === 401, 'claim 只有登入沒管理碼 → 401');
  r = await jA.post(`/api/admin/${evL.event_id}/claim`, {}, { token: 'x'.repeat(32) });
  ok(r.status === 401, 'claim 管理碼錯誤 → 401');
  r = await jA.post(`/api/admin/${evL.event_id}/claim`, {}, { token: evL.admin_code, origin: null });
  ok(r.status === 403 && r.data.error === 'bad_origin', 'claim 缺 Origin → 403');
  r = await jA.post(`/api/admin/ev_aaaaaaaaaaaa/claim`, {}, { token: evL.admin_code });
  ok(r.status === 404, 'claim 活動不存在 → 404');
  r = await jA.post(`/api/admin/${evL.event_id}/claim`, {}, { token: evL.admin_code });
  ok(r.status === 200 && r.data.ok === true && r.data.owner.email === A.email, 'claim 成功');
  r = await jA.get('/api/me');
  ok(r.data.events.some((e) => e.event_id === evL.event_id && e.role === 'owner'), '認領後出現在 me.events');
  r = await anon.get(`/api/admin/${evL.event_id}`, { token: evL.admin_code });
  eq(r.data.config.owner, { sub: A.sub, email: A.email }, '認領後 config.owner 正確');
  r = await jB.post(`/api/admin/${evL.event_id}/claim`, {}, { token: evL.admin_code });
  ok(r.status === 409 && r.data.error === 'has_owner', '別人再認領 → 409 has_owner');
  r = await jB.post(`/api/admin/${evA.event_id}/claim`, {}, { token: evA.admin_code });
  ok(r.status === 409 && r.data.error === 'has_owner', '登入建立的活動被別人拿管理碼認領 → 409');
  r = await jA.post(`/api/admin/${evL.event_id}/claim`, {}, { token: evL.admin_code });
  ok(r.status === 200, '自己重複認領 → 200（冪等）');
  r = await jA.get('/api/me');
  eq(r.data.events.filter((e) => e.event_id === evL.event_id).length, 1, '重複認領不會出現兩筆');

  console.log('[成員管理：owner]');
  const E = evA.event_id;
  const mem = (jar, m, path, body, o) => jar.req(m, `/api/admin/${E}${path}`, { body, ...o });
  r = await mem(jA, 'POST', '/members', { email: 'not-an-email', role: 'viewer' });
  ok(r.status === 400, '壞 Email → 400');
  r = await mem(jA, 'POST', '/members', { email: 'x@example.org', role: 'owner' });
  ok(r.status === 400, 'role=owner → 400');
  r = await mem(jA, 'POST', '/members', { email: 'x@example.org' });
  ok(r.status === 400, '缺 role → 400');
  r = await mem(jA, 'POST', '/members', { email: A.email.toUpperCase(), role: 'viewer' });
  ok(r.status === 400, '不可加 owner 自己（不分大小寫）→ 400');
  r = await mem(jA, 'POST', '/members', { email: B.email, role: 'viewer' });
  ok(r.status === 200 && r.data.owner.email === A.email && r.data.members.length === 1 && r.data.members[0].role === 'viewer' && r.data.members[0].added_by === A.email, '新增 bob 為 viewer');
  r = await mem(jA, 'POST', '/members', { email: B.email.toUpperCase(), role: 'manager' });
  ok(r.status === 200 && r.data.members.length === 1 && r.data.members[0].role === 'manager' && r.data.members[0].email === B.email, '同一 Email（大小寫不同）改角色為 manager，不會重複');
  r = await mem(jA, 'POST', '/members', { email: C.email, role: 'viewer' });
  ok(r.status === 200 && r.data.members.length === 2, '新增 carol 為 viewer');
  r = await mem(jA, 'GET', '/members');
  ok(r.status === 200 && r.data.owner.email === A.email && r.data.members.map((m) => m.email).join() === `${B.email},${C.email}`, 'GET members');
  r = await mem(jA, 'POST', '/members', { email: 'k@example.org', role: 'viewer' }, { origin: null });
  ok(r.status === 403 && r.data.error === 'bad_origin', 'cookie 的 POST members 缺 Origin → 403');
  r = await jB.get('/api/me');
  eq(r.data.shared, [{ event_id: E, name: 'A 的活動', date: '2026-11-08', end_date: null, stage: 'planning', role: 'manager' }], 'bob 的 me.shared 看得到（manager）');
  r = await jC.get('/api/me');
  eq(r.data.shared.map((s) => [s.event_id, s.role]), [[E, 'viewer']], 'carol 的 me.shared 看得到（viewer）');
  {
    const txt = await localR2Text(`shares/${sha256hex(B.email.toLowerCase())}.json`);
    if (txt === undefined) console.log('  略過 shares 索引直讀（讀不到本機 R2）');
    else {
      const idx = JSON.parse(txt);
      ok(idx.events.length === 1 && idx.events[0].event_id === E && idx.events[0].role === 'manager' && idx.events[0].added_by === A.email && idx.events[0].added_at, 'shares/{sha256(email)}.json 已寫入（event_id、role、added_by、added_at）', idx);
    }
  }
  r = await anon.post(`/api/admin/${E}/members`, { email: 'KeyAdded@Example.org', role: 'viewer' }, { token: evA.admin_code, origin: null });
  ok(r.status === 200 && r.data.members.some((m) => m.email === 'keyadded@example.org'), '管理碼新增成員（Email 轉小寫）');
  r = await anon.del(`/api/admin/${E}/members/${encodeURIComponent('keyadded@example.org')}`, { token: evA.admin_code, origin: null });
  ok(r.status === 200 && r.data.members.length === 2, '管理碼移除成員');
  r = await anon.del(`/api/admin/${E}/members/${encodeURIComponent('nobody@example.org')}`, { token: evA.admin_code, origin: null });
  ok(r.status === 404, '移除不存在的成員 → 404');

  console.log('[manager（bob）]');
  r = await jB.get(`/api/admin/${E}`);
  ok(r.status === 200 && r.data.role === 'manager' && r.data.auth === 'account', 'manager GET：role=manager、auth=account');
  r = await jB.patch(`/api/admin/${E}`, { basic: { location: '大禮堂' } });
  ok(r.status === 200 && r.data.config.basic.location === '大禮堂' && r.data.role === 'manager', 'manager 可 PATCH');
  r = await jB.post(`/api/admin/${E}/sync-key`, {});
  ok(r.status === 200 && r.data.sync_key.length === 32, 'manager 可產生同步金鑰');
  const SYNC_KEY_A = r.data.sync_key;
  r = await jB.get(`/api/admin/${E}`);
  eq(r.data.config.sync.key, SYNC_KEY_A, 'manager 看得到同步金鑰明碼');
  r = await jB.post(`/api/admin/${E}/exclude`, { hash: 'a'.repeat(64), excluded: true });
  ok(r.status === 200, 'manager 可排除照片');
  r = await jB.req('PUT', `/api/admin/${E}/og-card?auto=1`, { raw: TINY_PNG, headers: { 'content-type': 'image/png' } });
  ok(r.status === 200 && r.data.config.invite.card_ext === 'png', 'manager 可上傳預覽卡');
  r = await jB.post(`/api/admin/${E}/purge`, { confirm: '刪除' });
  ok(r.status === 403 && r.data.error === 'forbidden', 'manager purge → 403');
  r = await jB.post(`/api/admin/${E}/rotate-upload-code`, {});
  ok(r.status === 403 && r.data.error === 'forbidden', 'manager rotate-upload-code → 403');
  r = await mem(jB, 'POST', '/members', { email: 'q@example.org', role: 'viewer' });
  ok(r.status === 403, 'manager 新增成員 → 403');
  r = await mem(jB, 'DELETE', `/members/${encodeURIComponent(C.email)}`);
  ok(r.status === 403, 'manager 移除成員 → 403');
  r = await mem(jB, 'GET', '/members');
  ok(r.status === 200 && r.data.members.length === 2, 'manager 可讀成員');
  r = await jB.get(`/api/admin/${E}/photos`);
  ok(r.status === 200 && Array.isArray(r.data.photos), 'manager 可讀照片清單');
  r = await jA.get(`/api/admin/${E}`);
  eq([r.data.role, r.data.config.sync.key], ['owner', SYNC_KEY_A], 'owner 看得到同步金鑰');
  r = await anon.get(`/api/sync/${E}/manifest`, { token: SYNC_KEY_A, origin: null });
  ok(r.status === 200, 'manager 產生的同步金鑰可用於 sync API');

  console.log('[viewer（carol）]');
  r = await jC.get(`/api/admin/${E}`);
  ok(r.status === 200 && r.data.role === 'viewer' && r.data.auth === 'account', 'viewer GET：role=viewer');
  ok(r.data.config.sync && !('key' in r.data.config.sync) && !r.text.includes(SYNC_KEY_A), 'viewer 的回應沒有 sync.key（整份回應也不含明碼）');
  ok(!('hash' in r.data.config.sync) && !('admin_hash' in r.data.config), 'viewer 回應沒有 hash');
  r = await jC.get(`/api/admin/${E}/photos`);
  ok(r.status === 200, 'viewer 可讀照片清單');
  r = await jC.get(`/api/admin/${E}/thumb/${'b'.repeat(64)}`);
  ok(r.status === 404, 'viewer 讀縮圖通過授權（照片不存在 → 404 而非 403）');
  r = await mem(jC, 'GET', '/members');
  ok(r.status === 200, 'viewer 可讀成員');
  for (const [label, m, path, body, o] of [
    ['PATCH', 'PATCH', '', { basic: { location: 'x' } }],
    ['exclude', 'POST', '/exclude', { hash: 'a'.repeat(64), excluded: false }],
    ['sync-key', 'POST', '/sync-key', {}],
    ['og-card', 'PUT', '/og-card', undefined, { raw: TINY_PNG, headers: { 'content-type': 'image/png' } }],
    ['purge', 'POST', '/purge', { confirm: '刪除' }],
    ['rotate', 'POST', '/rotate-upload-code', {}],
    ['members POST', 'POST', '/members', { email: 'q@example.org', role: 'viewer' }],
    ['members DELETE', 'DELETE', `/members/${encodeURIComponent(B.email)}`],
  ]) {
    r = await mem(jC, m, path, body, o);
    ok(r.status === 403 && r.data.error === 'forbidden', `viewer ${label} → 403`, r.status);
  }
  r = await jB.get(`/api/admin/${E}`);
  eq(r.data.config.basic.location, '大禮堂', 'viewer 的嘗試沒有改到資料');

  console.log('[非成員、未登入、Origin、憑證優先順序]');
  r = await jD.get(`/api/admin/${E}`);
  ok(r.status === 403 && r.data.error === 'forbidden', '非成員 GET → 403');
  r = await jD.patch(`/api/admin/${E}`, { basic: { location: 'x' } });
  ok(r.status === 403, '非成員 PATCH → 403');
  r = await mem(jD, 'GET', '/members');
  ok(r.status === 403, '非成員讀成員 → 403');
  r = await anon.get(`/api/admin/${E}`);
  ok(r.status === 401, '未登入 GET → 401');
  r = await anon.patch(`/api/admin/${E}`, { basic: { location: 'x' } }, { origin: null });
  ok(r.status === 401, '未登入 PATCH → 401');
  r = await mem(anon, 'GET', '/members', undefined, { origin: null });
  ok(r.status === 401, '未登入讀成員 → 401');
  r = await jB.patch(`/api/admin/${E}`, { basic: { location: 'x' } }, { origin: null });
  ok(r.status === 403 && r.data.error === 'bad_origin', 'cookie PATCH 缺 Origin → 403 bad_origin');
  r = await jB.patch(`/api/admin/${E}`, { basic: { location: 'x' } }, { origin: 'https://evil.example' });
  ok(r.status === 403 && r.data.error === 'bad_origin', 'cookie PATCH Origin 不同 → 403 bad_origin');
  r = await jB.patch(`/api/admin/${E}`, { basic: { location: 'x' } }, { origin: 'null' });
  ok(r.status === 403 && r.data.error === 'bad_origin', 'cookie PATCH Origin: null → 403 bad_origin');
  r = await jB.post(`/api/admin/${E}/sync-key`, {}, { origin: null });
  ok(r.status === 403, 'cookie POST sync-key 缺 Origin → 403');
  r = await jB.get(`/api/admin/${E}`, { origin: null });
  ok(r.status === 200, 'GET 不需要 Origin');
  r = await jB.get(`/api/admin/${E}`, { origin: 'https://evil.example' });
  ok(r.status === 200, 'GET 即使 Origin 不同也不擋（不改資料）');
  r = await jB.get(`/api/admin/${E}`);
  eq(r.data.config.basic.location, '大禮堂', 'Origin 被擋的 PATCH 沒有生效');
  r = await jB.patch(`/api/admin/${E}`, { basic: { location: '大禮堂' } }, { token: 'wrong-key-wrong-key-wrong-key-12' });
  ok(r.status === 401, '有 cookie 但 Bearer 錯誤 → 401（Bearer 優先，不退回 cookie）');
  r = await jD.get(`/api/admin/${E}`, { token: evA.admin_code });
  ok(r.status === 200 && r.data.role === 'owner' && r.data.auth === 'key', '非成員帶正確管理碼 → 以管理碼為準（owner / key）');
  r = await jB.patch(`/api/admin/${E}`, { basic: { location: '大禮堂2' } }, { token: evA.admin_code, origin: null });
  ok(r.status === 200, 'Bearer 管理碼的 PATCH 不受 Origin 規則影響');
  r = await jB.patch(`/api/admin/${E}`, { basic: { location: '大禮堂' } });
  r = await anon.get(`/api/sync/${E}/manifest`, { token: evA.admin_code, origin: null });
  ok(r.status === 401, '管理碼不能當同步金鑰（既有行為）');

  console.log('[已登入上傳記錄]');
  r = await jA.patch(`/api/admin/${E}`, { upload: { mode: 'open' } });
  eq(r.data.is_open, true, 'owner 開放上傳');
  r = await jA.patch(`/api/admin/${evA2.event_id}`, { upload: { mode: 'open' } });
  const up = async (jar, code, tag, o = {}) => {
    const bytes = makeJpeg(tag);
    const fd = new FormData();
    fd.set('photo', new File([bytes], 'x.jpg', { type: 'image/jpeg' }));
    fd.set('meta', JSON.stringify({ hash: sha(bytes), device: 'dev-' + tag }));
    const h = {};
    if (jar.header()) h.cookie = jar.header();
    if (o.origin !== null) h.origin = o.origin || ORIGIN;
    const res = await fetch(`${BASE}/api/u/${code}/photo`, { method: 'POST', body: fd, headers: h });
    return { status: res.status, data: await res.json(), bytes };
  };
  const u1 = await up(jA, evA.upload_code, `ua-${RUN}-1`);
  const u2 = await up(jA, evA.upload_code, `ua-${RUN}-2`);
  ok(u1.status === 201 && u2.status === 201, '登入者上傳 2 張');
  const dup = await fetch(`${BASE}/api/u/${evA.upload_code}/photo`, (() => {
    const fd = new FormData();
    fd.set('photo', new File([u1.bytes], 'x.jpg', { type: 'image/jpeg' }));
    fd.set('meta', JSON.stringify({ hash: sha(u1.bytes) }));
    return { method: 'POST', body: fd, headers: { cookie: jA.header(), origin: ORIGIN } };
  })());
  const dupJson = await dup.json();
  ok(dup.status === 200 && dupJson.duplicate === true, '重複上傳 → duplicate:true');
  r = await jA.get('/api/me');
  ok(r.data.uploads.length === 1 && r.data.uploads[0].event_id === E && r.data.uploads[0].count === 3 && r.data.uploads[0].valid === true
    && r.data.uploads[0].upload_url === `/u/${evA.upload_code}` && r.data.uploads[0].name === 'A 的活動' && r.data.uploads[0].last_at, '含 duplicate 在內 count=3（合併同一活動）', r.data.uploads);
  const lastAt1 = r.data.uploads[0].last_at;
  const anonUp = await up(anon, evA.upload_code, `anon-${RUN}-1`);
  ok(anonUp.status === 201, '匿名上傳照常運作');
  const noOrigin = await up(jA, evA.upload_code, `ua-${RUN}-noorigin`, { origin: null });
  const evilOrigin = await up(jA, evA.upload_code, `ua-${RUN}-evil`, { origin: 'https://evil.example' });
  ok(noOrigin.status === 201 && evilOrigin.status === 201, 'cookie 上傳缺 Origin／Origin 不同：上傳本身不受影響（201）');
  r = await jA.get('/api/me');
  eq(r.data.uploads[0].count, 3, '缺 Origin／Origin 不同的上傳不記到帳號（count 不變）');
  const u3 = await up(jB, evA.upload_code, `ub-${RUN}-1`);
  ok(u3.status === 201, 'bob 上傳');
  r = await jB.get('/api/me');
  eq(r.data.uploads.map((x) => [x.event_id, x.count]), [[E, 1]], 'bob 的 me.uploads count=1');
  r = await jA.get(`/api/u/${evA.upload_code}/info`);
  eq(r.data.me, { name: A.name, email: A.email, count: 3 }, 'info 已登入多回 me（name, email, count）');
  ok(r.data.progress.total === 6, 'info.progress.total 含所有人的照片（6 張）', r.data.progress);
  r = await jB.get(`/api/u/${evA.upload_code}/info`);
  eq(r.data.me.count, 1, 'bob 的 info.me.count=1');
  r = await jD.get(`/api/u/${evA.upload_code}/info`);
  eq(r.data.me, { name: D.name, email: D.email, count: 0 }, '登入但沒傳過 → me.count=0');
  r = await anon.get(`/api/u/${evA.upload_code}/info`);
  ok(!('me' in r.data), '未登入 info 沒有 me');
  await new Promise((res) => setTimeout(res, 20));
  await up(jA, evA2.upload_code, `ua2-${RUN}-1`);
  r = await jA.get('/api/me');
  eq(r.data.uploads.map((x) => [x.event_id, x.count]), [[evA2.event_id, 1], [E, 3]], 'me.uploads 新到舊（剛上傳的活動排最前）');
  ok(r.data.uploads[1].last_at === lastAt1, '另一個活動的 last_at 不變');
  const par = await Promise.all([1, 2, 3, 4, 5].map((i) => up(jD, evA2.upload_code, `ud-${RUN}-p${i}`)));
  ok(par.every((x) => x.status === 201), '並行 5 張上傳');
  r = await jD.get('/api/me');
  eq(r.data.uploads.map((x) => [x.event_id, x.count]), [[evA2.event_id, 5]], '並行上傳 5 張 → count=5（樂觀鎖重試不遺失）');
  r = await jA.get(`/api/admin/${E}/photos`);
  ok(!r.text.includes(A.email) && !r.text.includes(A.sub), '照片清單不含上傳者帳號資訊');
  r = await jA.post(`/api/admin/${E}/rotate-upload-code`, {});
  ok(r.status === 200, 'owner 可 rotate-upload-code');
  const newCode = r.data.upload_code;
  r = await jA.get('/api/me');
  ok(r.data.uploads.find((x) => x.event_id === E).valid === false, '換碼後該筆 valid=false');
  const up4 = await up(jA, newCode, `ua-${RUN}-4`);
  r = await jA.get('/api/me');
  const ent = r.data.uploads.find((x) => x.event_id === E);
  ok(up4.status === 201 && ent.valid === true && ent.count === 4 && ent.upload_url === `/u/${newCode}`, '用新碼上傳：upload_code 更新、count 累計、valid=true', ent);

  console.log('[DELETE /api/me/...]');
  r = await anon.del(`/api/me/uploads/${E}`, { origin: null });
  ok(r.status === 401, '未登入 DELETE me/uploads → 401');
  r = await jA.del(`/api/me/uploads/${E}`, { origin: null });
  ok(r.status === 403 && r.data.error === 'bad_origin', 'DELETE me/uploads 缺 Origin → 403');
  r = await jA.del(`/api/me/uploads/not-an-id`);
  ok(r.status === 400, 'DELETE me/uploads 壞 id → 400');
  r = await jA.del(`/api/me/uploads/${E}`);
  ok(r.status === 200 && r.data.ok === true, 'DELETE me/uploads/{id} → 200');
  r = await jA.get('/api/me');
  eq(r.data.uploads.map((x) => x.event_id), [evA2.event_id], '上傳記錄已移除，其他保留');
  r = await jA.get(`/api/u/${newCode}/info`);
  eq([r.status, r.data.progress.total], [200, 7], '移除記錄不影響活動與照片');
  r = await jA.del(`/api/me/uploads/${E}`);
  ok(r.status === 200, '重複移除 → 200（冪等）');
  r = await anon.del(`/api/me/events/${evA2.event_id}`, { origin: null });
  ok(r.status === 401, '未登入 DELETE me/events → 401');
  r = await jA.del(`/api/me/events/${evA2.event_id}`, { origin: null });
  ok(r.status === 403, 'DELETE me/events 缺 Origin → 403');
  r = await jA.del(`/api/me/events/${evA2.event_id}`);
  ok(r.status === 200, 'DELETE me/events/{id} → 200');
  r = await jA.get('/api/me');
  ok(!r.data.events.some((e) => e.event_id === evA2.event_id) && r.data.events.some((e) => e.event_id === E), 'me.events 已移除該筆，其他保留');
  r = await jA.get(`/api/admin/${evA2.event_id}`);
  ok(r.status === 200 && r.data.role === 'owner', '活動本身不受影響（仍可用 cookie 管理）');
  r = await jA.req('GET', `/api/me/events/${E}`);
  ok(r.status === 405, 'GET /api/me/events/{id} 405');
  r = await jA.req('DELETE', `/api/me`);
  ok(r.status === 405, 'DELETE /api/me 405');

  console.log('[移除成員]');
  r = await mem(jA, 'DELETE', `/members/${encodeURIComponent(B.email)}`, undefined, { origin: null });
  ok(r.status === 403 && r.data.error === 'bad_origin', 'cookie DELETE member 缺 Origin → 403');
  r = await mem(jA, 'DELETE', `/members/${encodeURIComponent(B.email.toUpperCase())}`);
  ok(r.status === 200 && r.data.members.length === 1 && r.data.members[0].email === C.email, 'owner 移除 bob（Email 不分大小寫）');
  r = await jB.get(`/api/admin/${E}`);
  ok(r.status === 403, '被移除後 bob GET → 403');
  r = await jB.patch(`/api/admin/${E}`, { basic: { location: 'x' } });
  ok(r.status === 403, '被移除後 bob PATCH → 403');
  r = await jB.get('/api/me');
  eq(r.data.shared, [], '被移除後 bob 的 me.shared 為空');
  {
    const txt = await localR2Text(`shares/${sha256hex(B.email.toLowerCase())}.json`);
    if (txt === undefined) console.log('  略過 shares 索引直讀（讀不到本機 R2）');
    else ok(txt !== null && JSON.parse(txt).events.length === 0, 'bob 的 shares 索引已同步移除', txt);
    const txtC = await localR2Text(`shares/${sha256hex(C.email.toLowerCase())}.json`);
    if (txtC !== undefined) ok(txtC !== null && JSON.parse(txtC).events.some((e) => e.event_id === E), 'carol 的 shares 索引仍在', txtC);
  }
  r = await jC.get(`/api/admin/${E}`);
  ok(r.status === 200 && r.data.role === 'viewer', 'carol 不受影響');
  r = await mem(jA, 'DELETE', `/members/${encodeURIComponent(B.email)}`);
  ok(r.status === 404, '重複移除 → 404');
  r = await mem(jA, 'POST', '/members', { email: C.email, role: 'manager' });
  ok(r.status === 200, 'carol 升為 manager');
  r = await jC.patch(`/api/admin/${E}`, { basic: { location: '大禮堂' } });
  ok(r.status === 200, 'carol 升級後可 PATCH');
  r = await mem(jA, 'POST', '/members', { email: C.email, role: 'viewer' });
  r = await jC.patch(`/api/admin/${E}`, { basic: { location: 'y' } });
  ok(r.status === 403, 'carol 降級後 PATCH → 403');
  r = await mem(jA, 'POST', '/members', { email: D.email.toUpperCase(), role: 'viewer' });
  ok(r.status === 200 && r.data.members.some((m) => m.email === D.email.toLowerCase()), '以大寫 Email 新增，儲存為小寫');
  r = await jD.get(`/api/admin/${E}`);
  ok(r.status === 200 && r.data.role === 'viewer', '成員比對不分大小寫');
  r = await jD.get('/api/me');
  ok(r.data.shared.length === 1 && r.data.shared[0].role === 'viewer', 'dave 的 me.shared 看得到（索引以小寫 Email 雜湊）');
  {
    const E2 = evA2.event_id;
    let last;
    for (let i = 1; i <= 20; i++) {
      last = await jA.post(`/api/admin/${E2}/members`, { email: `m${i}-${RUN}@example.org`, role: 'viewer' });
      if (last.status !== 200) break;
    }
    ok(last.status === 200 && last.data.members.length === 20, '成員可加到 20 位');
    r = await jA.post(`/api/admin/${E2}/members`, { email: `m21-${RUN}@example.org`, role: 'viewer' });
    ok(r.status === 400 && r.data.error === 'invalid', '第 21 位 → 400');
    r = await jA.post(`/api/admin/${E2}/members`, { email: `m1-${RUN}@example.org`, role: 'manager' });
    ok(r.status === 200, '已滿時仍可改既有成員角色');
    r = await jA.post(`/api/admin/${E2}/purge`, { confirm: '刪除' });
    ok(r.status === 200, 'owner purge（cookie）→ 200');
  }

  console.log('[CSP（§8.8）]');
  for (const path of ['/', '/admin', '/u/xxxxxxxxxxxxxxxxxxxxxx', `/u/${newCode}`]) {
    const res = await fetch(BASE + path);
    const csp = res.headers.get('content-security-policy') || '';
    ok(csp.includes("script-src 'self' https://accounts.google.com/gsi/client") && csp.includes('frame-src https://accounts.google.com/gsi/')
      && csp.includes("connect-src 'self' https://accounts.google.com/gsi/") && csp.includes("style-src 'self' https://fonts.googleapis.com https://accounts.google.com/gsi/style")
      && csp.includes("frame-ancestors 'none'") && csp.includes("base-uri 'none'"), `${path} 的 CSP 含 Google 網域`, csp);
  }
  for (const path of ['/download', '/download/']) {
    const res = await fetch(BASE + path);
    eq(res.headers.get('content-security-policy'), CSP, `${path} 的 CSP 維持原樣`);
  }
  {
    const res = await fetch(BASE + '/api/health');
    ok(!res.headers.get('content-security-policy'), 'API 回應不加 CSP');
  }

  console.log('[DEV_TEST_JWKS 只在 localhost / 127.0.0.1 採用（實際請求）]');
  {
    const tok = mintIdToken(mkUser('hostcheck'));
    const body = JSON.stringify({ credential: tok });
    const hdr = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) };
    const u = new URL(BASE);
    for (const host of [`localhost:${u.port}`, `127.0.0.1:${u.port}`]) {
      const res = await rawRequest('POST', '/api/auth/google', { host, headers: hdr, body });
      ok(res.status === 200 && res.data && res.data.user && res.headers['set-cookie'], `Host: ${host} → 採用測試金鑰，登入成功`, { s: res.status, d: res.data });
    }
    for (const host of ['example.com', 'mv-photo-collect.example.workers.dev']) {
      const res = await rawRequest('POST', '/api/auth/google', { host, headers: hdr, body });
      ok([401, 503].includes(res.status) && !res.headers['set-cookie'] && !(res.data && res.data.user), `Host: ${host} → 忽略 DEV_TEST_JWKS，登入失敗（${res.status} ${res.data && res.data.error}）`, { s: res.status, d: res.data });
    }
    const res = await rawRequest('GET', '/api/auth/config', { host: 'example.com' });
    ok(res.status === 200 && res.data.google_client_id === CLIENT_ID, '非本機 host 的 /api/auth/config 照常');
  }
}

runStandalone(import.meta.url, authTests);
