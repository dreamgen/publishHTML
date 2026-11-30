// 單元測試（直接呼叫 src 與 public/shared 模組，不經 wrangler）
import { generateKeyPairSync } from 'node:crypto';
import { ok, eq, CLIENT_ID, SESSION_SECRET, PRIV_JWK, mintIdToken, mkUser, nowS, sha256hex, MemR2, runStandalone } from './helpers.mjs';

export async function unitTests() {
  const { verifyIdToken, resetJwksCache, devJwksAllowed, ttlFromCacheControl, GOOGLE_CERTS_URL } = await import('../src/auth-google.js');
  const sess = await import('../src/session.js');
  const { updateJson, NO_CHANGE } = await import('../src/store.js');
  const acct = await import('../src/account.js');
  const { handleApi } = await import('../src/router.js');
  const { CSP, LOGIN_CSP } = await import('../src/util.js');
  const cfgMod = await import('../src/config.js');
  const shared = await import('../public/shared/schedule.js');
  const adminCommonUrl = new URL('../public/assets/admin-common.js', import.meta.url);
  const oauth = await import('../src/oauth-common.js');
  const { cleanExpiredImports, runPurge } = await import('../src/schedule.js');
  const { purgePhotos } = await import('../src/stats.js');
  const { onDriveEventPurged } = await import('../src/gdrive.js');

  const pubOf = (jwk, kid) => ({ kty: 'RSA', kid, use: 'sig', alg: 'RS256', n: jwk.n, e: jwk.e });
  const devJwks = JSON.stringify({ keys: [pubOf(PRIV_JWK, PRIV_JWK.kid)] });
  const baseEnv = { GOOGLE_CLIENT_ID: CLIENT_ID, SESSION_SECRET, DEV_TEST_JWKS: devJwks, DEV_MODE: '1' };
  const u = mkUser('unit');

  console.log('[單元：GOOGLE_CLIENT_ID 空值 = 功能關閉]');
  for (const [label, v] of [['空字串', ''], ['只有空白', '   '], ['未設定', undefined]]) {
    const env = { GOOGLE_CLIENT_ID: v, SESSION_SECRET };
    const res = await handleApi(new Request('http://localhost/api/auth/config'), env, new URL('http://localhost/api/auth/config'));
    eq([res.status, await res.json()], [200, { google_client_id: null }], `GOOGLE_CLIENT_ID ${label} → /api/auth/config 回 null`);
  }
  {
    const env = { GOOGLE_CLIENT_ID: '', SESSION_SECRET, DEV_TEST_JWKS: devJwks, DEV_MODE: '1' };
    const url = new URL('http://localhost/api/auth/google');
    let st = 0;
    try {
      await handleApi(new Request(url, { method: 'POST', body: JSON.stringify({ credential: mintIdToken(u) }), headers: { 'content-type': 'application/json' } }), env, url);
    } catch (e) { st = e.status; }
    eq(st, 404, '功能關閉時 POST /api/auth/google 404');
    const good = await sess.makeSessionValue({ ...baseEnv }, u);
    const meRes = await handleApi(new Request('http://localhost/api/me', { headers: { cookie: `mvs=${good}` } }), env, new URL('http://localhost/api/me'));
    eq(await meRes.json(), { user: null }, '功能關閉時即使 cookie 簽章有效也視同未登入');
  }
  {
    const env = { GOOGLE_CLIENT_ID: CLIENT_ID, SESSION_SECRET: 'short' };
    const res = await handleApi(new Request('http://localhost/api/auth/config'), env, new URL('http://localhost/api/auth/config'));
    eq((await res.json()).google_client_id, null, 'SESSION_SECRET 不足 32 字元 → 視同關閉（config 回 null）');
  }

  console.log('[單元：DEV_TEST_JWKS 只在 localhost / 127.0.0.1 採用]');
  eq([devJwksAllowed(baseEnv, 'localhost'), devJwksAllowed(baseEnv, '127.0.0.1')], [true, true], 'localhost 與 127.0.0.1 允許');
  eq([devJwksAllowed(baseEnv, 'example.com'), devJwksAllowed(baseEnv, 'x.workers.dev'), devJwksAllowed(baseEnv, 'localhost.evil.com'), devJwksAllowed(baseEnv, '0.0.0.0'), devJwksAllowed(baseEnv, '')],
    [false, false, false, false, false], '其他主機名稱一律不允許');
  eq(devJwksAllowed({ GOOGLE_CLIENT_ID: CLIENT_ID }, 'localhost'), false, '沒設 DEV_TEST_JWKS 時不允許');
  eq(devJwksAllowed({ GOOGLE_CLIENT_ID: CLIENT_ID, DEV_TEST_JWKS: devJwks }, 'localhost'), false, '沒設 DEV_MODE=1 時不允許');
  {
    resetJwksCache();
    const calls = [];
    const fetchFn = async (url) => { calls.push(url); return new Response(JSON.stringify({ keys: [{ ...pubOf(PRIV_JWK, 'some-other-google-kid') }] }), { status: 200 }); };
    const tok = mintIdToken(u);
    let err;
    try { await verifyIdToken(baseEnv, tok, { hostname: 'example.com', fetchFn }); } catch (e) { err = e; }
    ok(err && err.status === 401 && err.code === 'invalid_token', '非 localhost：測試金鑰簽的 token 被拒（401 invalid_token）', err && err.code);
    ok(calls.length >= 1 && calls[0] === GOOGLE_CERTS_URL, '非 localhost：改向 Google 取金鑰', calls);
    resetJwksCache();
    calls.length = 0;
    const r1 = await verifyIdToken(baseEnv, tok, { hostname: 'localhost', fetchFn });
    const r2 = await verifyIdToken(baseEnv, tok, { hostname: '127.0.0.1', fetchFn });
    ok(r1.sub === u.sub && r2.email === u.email.toLowerCase() && calls.length === 0, 'localhost / 127.0.0.1：採用測試金鑰且不需連 Google');
  }

  console.log('[單元：Google JWKS 快取]');
  {
    const gk = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const gPriv = gk.privateKey;
    const gJwk = gk.publicKey.export({ format: 'jwk' });
    const tok = mintIdToken(u, { exp: nowS() + 7 * 86400 }, { kid: 'g-key-1', key: gPriv });
    const env = { GOOGLE_CLIENT_ID: CLIENT_ID, SESSION_SECRET };
    let n = 0;
    let cc = 'public, max-age=100, must-revalidate';
    const fetchFn = async () => { n++; return new Response(JSON.stringify({ keys: [pubOf(gJwk, 'g-key-1')] }), { status: 200, headers: cc ? { 'cache-control': cc } : {} }); };
    resetJwksCache();
    const t0 = Date.now();
    const r = await verifyIdToken(env, tok, { hostname: 'x.workers.dev', fetchFn, now: t0 });
    ok(r.sub === u.sub && n === 1, 'Google 金鑰驗證通過、抓取 1 次');
    await verifyIdToken(env, tok, { hostname: 'x.workers.dev', fetchFn, now: t0 + 99_000 });
    eq(n, 1, 'max-age 內不重抓');
    await verifyIdToken(env, tok, { hostname: 'x.workers.dev', fetchFn, now: t0 + 101_000 });
    eq(n, 2, '超過 max-age 重抓');
    cc = '';
    resetJwksCache();
    n = 0;
    await verifyIdToken(env, tok, { hostname: 'x.workers.dev', fetchFn, now: t0 });
    await verifyIdToken(env, tok, { hostname: 'x.workers.dev', fetchFn, now: t0 + 3_599_000 });
    eq(n, 1, '沒有 Cache-Control：預設 1 小時內不重抓');
    await verifyIdToken(env, tok, { hostname: 'x.workers.dev', fetchFn, now: t0 + 3_601_000 });
    eq(n, 2, '沒有 Cache-Control：超過 1 小時重抓');
    eq([ttlFromCacheControl('public, max-age=19000'), ttlFromCacheControl(''), ttlFromCacheControl('no-cache')], [19000, 3600, 3600], 'ttlFromCacheControl');
    const failing = async () => { throw new Error('network down'); };
    const r3 = await verifyIdToken(env, tok, { hostname: 'x.workers.dev', fetchFn: failing, now: t0 + 9_000_000 });
    ok(r3.sub === u.sub, '重抓失敗時沿用舊快取');
    resetJwksCache();
    let e2;
    try { await verifyIdToken(env, tok, { hostname: 'x.workers.dev', fetchFn: failing, now: t0 }); } catch (e) { e2 = e; }
    ok(e2 && e2.status === 503, '無快取且抓取失敗 → 503 auth_unavailable', e2 && e2.status);
    resetJwksCache();
  }

  console.log('[單元：session cookie]');
  {
    const v = await sess.makeSessionValue(baseEnv, u);
    const reqOf = (val) => new Request('http://localhost/api/me', { headers: { cookie: `a=1; mvs=${val}; b=2` } });
    const s = await sess.getSession(baseEnv, reqOf(v));
    ok(s && s.sub === u.sub && s.exp > nowS() + 29 * 86400, 'makeSessionValue → getSession 往返，exp 約 30 天');
    eq(await sess.getSession(baseEnv, reqOf(v + 'x')), null, '簽章被改 → null');
    eq(await sess.getSession(baseEnv, reqOf(v), Date.now() + 31 * 86400_000), null, '超過 30 天 → null');
    eq(await sess.getSession({ ...baseEnv, SESSION_SECRET: SESSION_SECRET + 'z' }, reqOf(v)), null, 'SESSION_SECRET 不同 → null');
  }

  console.log('[單元：CREATOR_EMAILS 與 SITE_ADMIN_EMAILS 比對]');
  {
    const env = { CREATOR_EMAILS: ' A@B.com , @corp.example.com;\n@x.org ', SITE_ADMIN_EMAILS: ' admin@site.org , @ops.org ' };
    const m = (e) => acct.creatorEmailMatch(env, e);
    eq([m('a@b.com'), m('A@B.COM'), m('z@corp.example.com'), m('q@x.org')], [true, true, true, true], '完整 Email（不分大小寫）與 @網域');
    eq([m('z@sub.corp.example.com'), m('z@evilcorp.example.com'), m('b.com'), m(''), m('xa@b.com')], [false, false, false, false, false], '子網域、相似網域、殘缺字串不符');
    eq(acct.creatorEmailMatch({ CREATOR_EMAILS: '' }, 'a@b.com'), false, '空名單不符');

    const sm = (e) => acct.siteAdminEmailMatch(env, e);
    eq([sm('ADMIN@site.org'), sm('bob@ops.org'), sm('bob@sub.ops.org'), sm('')], [true, true, false, false], 'siteAdminEmailMatch 比對規則');
    eq(acct.siteAdminEmailMatch({}, 'admin@site.org'), false, 'SITE_ADMIN_EMAILS 未設時不符');
  }

  console.log('[單元：updateJson 樂觀鎖]');
  {
    const env = { PHOTOS: new MemR2() };
    await Promise.all(Array.from({ length: 12 }, () => updateJson(env, 'users/x.json', () => ({ n: 0 }), (d) => { d.n++; })));
    eq(env.PHOTOS.json('users/x.json').n, 12, '12 個並行讀改寫全部生效（衝突時重試）');
    const before = env.PHOTOS.m.get('users/x.json').etag;
    await updateJson(env, 'users/x.json', () => ({ n: 0 }), () => NO_CHANGE);
    eq(env.PHOTOS.m.get('users/x.json').etag, before, 'NO_CHANGE 不寫入');
  }

  console.log('[單元：/api/me 清掉過期索引、上傳記錄寫入失敗不影響]');
  {
    const R2 = new MemR2();
    const env = { ...baseEnv, PHOTOS: R2 };
    const me = mkUser('ghost');
    const cookie = `mvs=${await sess.makeSessionValue(env, me)}`;
    await R2.put(`users/${me.sub}.json`, JSON.stringify({
      sub: me.sub, email: me.email, events: [{ event_id: 'ev_aaaaaaaaaaaa', added_at: 'x' }],
      uploads: [{ event_id: 'ev_bbbbbbbbbbbb', upload_code: 'c'.repeat(22), name: '舊活動', count: 3, last_at: '2026-01-01T00:00:00Z' }],
    }));
    await R2.put(await acct.sharesKey(me.email), JSON.stringify({ events: [{ event_id: 'ev_cccccccccccc', role: 'viewer' }] }));
    const url = new URL('http://localhost/api/me');
    const res = await handleApi(new Request(url, { headers: { cookie } }), env, url);
    const d = await res.json();
    eq([d.events, d.shared], [[], []], '活動已不存在 → events / shared 略過');
    eq(d.uploads, [{ event_id: 'ev_bbbbbbbbbbbb', name: '舊活動', upload_url: `/u/${'c'.repeat(22)}`, count: 3, last_at: '2026-01-01T00:00:00Z', valid: false }], '活動不存在的上傳記錄保留但 valid=false');
    eq(R2.json(`users/${me.sub}.json`).events, [], '順手清掉 users.events 的過期索引');
    eq(R2.json(await acct.sharesKey(me.email)).events, [], '順手清掉 shares 的過期索引');
    R2.failPut = true;
    let threw = false;
    const orig = console.error;
    console.error = () => {};
    try {
      await acct.recordUploadSafe(env, new Request('http://localhost/api/u/x/photo', { method: 'POST', headers: { cookie, origin: 'http://localhost' } }), { id: 'ev_dddddddddddd', basic: { name: 'n' } }, 'c'.repeat(22));
    } catch { threw = true; }
    console.error = orig;
    ok(!threw, 'recordUploadSafe：R2 寫入失敗只記 log、不丟例外');
  }

  console.log('[單元：前後端共用流程表與日期模組（消除 B13 差異）]');
  {
    ok(cfgMod.parseSchedule === shared.parseSchedule && cfgMod.parseDayHeader === shared.parseDayHeader
      && cfgMod.dateRangeText === shared.dateRangeText && cfgMod.inviteAuto === shared.inviteAuto,
    'src/config.js 直接使用 public/shared/schedule.js 同一份函式');
    const adminCommon = await import(adminCommonUrl);
    ok(adminCommon.parseSchedule === shared.parseScheduleDetailed && adminCommon.autoInvite === shared.inviteAuto
      && adminCommon.dateRangeText === shared.dateRangeText && adminCommon.dayLabel === shared.dayLabel,
    'public/assets/admin-common.js 直接使用 public/shared/schedule.js 同一份函式');

    const textCrlf = '11/20\r\n09:00-10:00 【C++ 實作】\r\n09:00-10:00 【C++ 實作】\r10:00-11:00 🎉 破冰！！\n壞行\n11/21\n09:00-10:00 早操';
    const detailed = shared.parseScheduleDetailed(textCrlf, '2026-11-20');
    const segs = cfgMod.parseSchedule(textCrlf, '2026-11-20');
    eq(segs, detailed.segments, '後端 parseSchedule 與前端 parseScheduleDetailed.segments 完全一致');
    eq(segs.map((s) => s.title), ['C++ 實作', '🎉 破冰', '早操'], '保留符號（C++）與 emoji，僅移除頭尾標點空白（消除 B13）');
    eq(detailed.ignored, ['壞行', '09:00-10:00 【C++ 實作】'], 'ignored 正確記錄重複行與無效行');
    eq(detailed.multi, true, '多日標記 multi=true');
    eq(shared.taipeiMD('2026-11-20T18:30:00Z'), '11/21', 'taipeiMD 依 UTC+8 換算');
    eq(shared.dayLabel(2, '2026-11-21'), '第2天 11/21（六）', 'dayLabel 含星期幾');
    eq(shared.groupByDay(segs).map((g) => [g.day, g.label, g.items.length]), [[1, '第1天 11/20（五）', 2], [2, '第2天 11/21（六）', 1]], 'groupByDay 分天');
  }

  console.log('[單元：oauth-common.js 與獨立 Drive Client 介面]');
  {
    const env = { GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: 'sec-1', SESSION_SECRET };
    const stStr = await oauth.makeState(env, { e: '_gdrive', ret: 'ev_123456789012', n: 'nonce1', x: nowS() + 60 });
    const parsed = await oauth.readState(env, stStr);
    ok(parsed && parsed.e === '_gdrive' && parsed.n === 'nonce1', 'makeState / readState 往返');
    eq(await oauth.readState(env, stStr.slice(0, -1) + (stStr.endsWith('a') ? 'b' : 'a')), null, '竄改 state 簽章 → null');
    eq(await oauth.readState(env, stStr, Date.now() + 120_000), null, '過期 state → null');

    const enc = await oauth.encryptToken(env, 'rt-secret-token');
    eq(await oauth.decryptToken(env, enc), 'rt-secret-token', 'encryptToken / decryptToken AES-GCM 往返');
    eq(await oauth.decryptToken({ ...env, SESSION_SECRET: SESSION_SECRET + 'x' }, enc), null, '錯誤 SESSION_SECRET 解密回 null');

    const gpCfg = oauth.gphotosOAuthConfig(env);
    const gdFallback = oauth.gdriveOAuthConfig(env);
    eq([gpCfg.enabled, gpCfg.clientId, gpCfg.callbackPath], [true, CLIENT_ID, '/oauth/gphotos/callback'], 'gphotosOAuthConfig');
    eq([gdFallback.enabled, gdFallback.dedicated, gdFallback.clientId, gdFallback.callbackPath], [true, false, CLIENT_ID, '/oauth/gphotos/callback'], 'gdriveOAuthConfig 未設獨立 Client 時 fallback 共用 Client');

    const gdDedicated = oauth.gdriveOAuthConfig({ ...env, GOOGLE_DRIVE_CLIENT_ID: 'drive-client.apps.googleusercontent.com', GOOGLE_DRIVE_CLIENT_SECRET: 'drive-sec' });
    eq([gdDedicated.enabled, gdDedicated.dedicated, gdDedicated.clientId, gdDedicated.callbackPath], [true, true, 'drive-client.apps.googleusercontent.com', '/oauth/gdrive/callback'], '設定 GOOGLE_DRIVE_CLIENT_ID 時啟用獨立 Client 與 /oauth/gdrive/callback');

    const gdNoSec = oauth.gdriveOAuthConfig({ ...env, GOOGLE_DRIVE_CLIENT_ID: 'drive-client.apps.googleusercontent.com', GOOGLE_DRIVE_CLIENT_SECRET: '' });
    eq([gdNoSec.dedicated, gdNoSec.enabled], [true, false], '獨立 Client 缺 GOOGLE_DRIVE_CLIENT_SECRET 時 enabled=false');

    eq(oauth.cookieOf(new Request('http://x', { headers: { cookie: 'a=1; gpn=abc123; b=2' } }), 'gpn'), 'abc123', 'cookieOf 擷取指定 cookie');
    const b64 = Buffer.from(JSON.stringify({ email: 'u@example.com' })).toString('base64url');
    eq(oauth.decodeIdToken(`h.${b64}.s`).email, 'u@example.com', 'decodeIdToken');
  }

  console.log('[單元：R2 生命週期清理（imports/、codes/a/、event_folders）]');
  {
    const R2 = new MemR2();
    const env = { PHOTOS: R2 };
    const now = Date.now();
    const oldMs = now - 25 * 3600 * 1000;
    const freshMs = now - 1 * 3600 * 1000;
    const id = 'ev_clean123456';
    await R2.put(`events/${id}/config.json`, JSON.stringify({
      id,
      version: 1,
      basic: { name: '清理測試', date: '2026-11-20', end_date: null },
      segments: [],
      upload: { mode: 'open', opens_at: null, closes_at: new Date(now + 10 * 86400000).toISOString(), retention_days: 30 },
      upload_code: 'u'.repeat(22),
      album: { enabled: true, code: 'a'.repeat(22) },
      deleted_at: null,
    }));
    await R2.put(`codes/u/${'u'.repeat(22)}`, id);
    await R2.put(`codes/a/${'a'.repeat(22)}`, id);
    await R2.put(`events/${id}/imports/old0000000000001.json`, JSON.stringify({ at: oldMs }));
    R2.m.get(`events/${id}/imports/old0000000000001.json`).uploaded = new Date(oldMs);
    await R2.put(`events/${id}/imports/new0000000000002.json`, JSON.stringify({ at: freshMs }));
    R2.m.get(`events/${id}/imports/new0000000000002.json`).uploaded = new Date(freshMs);
    await R2.put('site/gdrive.json', JSON.stringify({ v: 1, enc_rt: '', event_folders: { [id]: 'FOLD1', ev_other123456: 'FOLD2' } }));

    const impCleaned = await cleanExpiredImports(env, id, now);
    eq(impCleaned, 1, 'cleanExpiredImports 只刪超過 24 小時的 imports 快取');
    ok(!R2.m.has(`events/${id}/imports/old0000000000001.json`) && R2.m.has(`events/${id}/imports/new0000000000002.json`), '過期 imports 已刪、未過期保留');

    // 活動過期後 runPurge 應同時刪 codes/u/、codes/a/、imports/ 與 site/gdrive.json event_folders[id]
    const sum = await runPurge(env, now + 45 * 86400000);
    ok(sum.purged.includes(id), 'runPurge 標記過期活動');
    ok(!R2.m.has(`codes/u/${'u'.repeat(22)}`), 'runPurge 刪除 codes/u/');
    ok(!R2.m.has(`codes/a/${'a'.repeat(22)}`), 'runPurge 刪除 codes/a/');
    ok(!R2.m.has(`events/${id}/imports/new0000000000002.json`), 'runPurge 透過 purgePhotos 刪除殘留 imports/');
    const siteAfter = R2.json('site/gdrive.json');
    ok(!siteAfter.event_folders[id] && siteAfter.event_folders.ev_other123456 === 'FOLD2', 'runPurge 清掉該活動的 event_folders 映射並保留其他活動');

    // purgePhotos 回傳只計 p/ 物件數，但清掉 imports/
    const id2 = 'ev_clean234567';
    await R2.put(`events/${id2}/p/${'a'.repeat(64)}.jpg`, 'x');
    await R2.put(`events/${id2}/imports/abc1234567890123.json`, '{}');
    eq(await purgePhotos(env, id2), 1, 'purgePhotos 回傳值只計照片數，同時清空 imports/');
    ok(!R2.m.has(`events/${id2}/imports/abc1234567890123.json`), 'purgePhotos 刪除 imports/');

    // site/gdrive.json 不存在時 onDriveEventPurged 不應主動建立空檔
    const R2empty = new MemR2();
    await onDriveEventPurged({ PHOTOS: R2empty }, 'ev_nofile123456');
    ok(!R2empty.m.has('site/gdrive.json'), 'site/gdrive.json 不存在時 onDriveEventPurged 不建立空檔');
  }

  console.log('[單元：CSP]');
  ok(LOGIN_CSP.includes("script-src 'self' https://accounts.google.com/gsi/client") && LOGIN_CSP.includes('frame-src https://accounts.google.com/gsi/')
    && LOGIN_CSP.includes("connect-src 'self' https://accounts.google.com/gsi/") && LOGIN_CSP.includes('https://accounts.google.com/gsi/style'), 'LOGIN_CSP 含 §8.8 的四項');
  ok(!CSP.includes('google.com'), '基本 CSP 不含 Google');
}

runStandalone(import.meta.url, unitTests);
