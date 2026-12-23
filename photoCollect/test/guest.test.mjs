// 訪客模式：建立、名額、限制、升級，以及存到主辦者自己的 Google 雲端硬碟（drive.file）
import http from 'node:http';
import {
  BASE, SECRET, ok, eq, api, uploadPhoto, createEvent, makeJpeg, sha, iso, b64u, Jar, mkUser, loginAs, runStandalone,
} from './helpers.mjs';

const DAY = 86400000;
// 整套測試會碰到「每 IP 每分鐘 120 次」的上傳限制：被擋就等一分鐘再傳
async function upload(code, o) {
  for (;;) {
    const r = await uploadPhoto(code, o);
    if (r.status !== 429) return r;
    await new Promise((res) => setTimeout(res, 15_000));
  }
}

export async function guestUnitTests() {
  console.log('[訪客模式：單元]');
  const { enforceGuest, checkGuestPatch, guestUsed, GUEST } = await import('../src/plan.js');
  const { isOpenNow, albumVotingOpen, applyPatch, newConfig } = await import('../src/config.js');
  const now = Date.now();
  const mk = () => { const c = newConfig('ev_x', { name: 'n', date: null }, { adminHash: 'h', uploadCode: 'u' }); c.plan = 'guest'; c.guest = {}; return enforceGuest(c, now); };
  let c = mk();
  ok(c.upload.max_photos === 100 && c.upload.retention_days === 14 && c.upload.video_enabled === false && Math.abs(Date.parse(c.upload.closes_at) - now - 30 * DAY) < 5000, '建立時套用 100 張、14 天、不收影片、30 天截止');
  c.guest.drive_linked = true; enforceGuest(c);
  ok(c.upload.max_photos === 300, '連結雲端硬碟 → 300 張');
  c = mk(); applyPatch(c, { upload: { mode: 'open' } });
  ok(isOpenNow(c) && !isOpenNow(c, Date.parse(c.upload.closes_at) + 1), '手動開放也會在截止時間關閉');
  c = mk(); applyPatch(c, { upload: { opens_at: iso(80), closes_at: iso(89) } });
  ok(Math.abs(Date.parse(c.upload.closes_at) - now - 89 * DAY) < 5000, '建立後 90 天內的活動可以設定');
  const code = (fn) => { try { fn(); return ''; } catch (e) { return e.code; } };
  eq(code(() => checkGuestPatch(mk(), { upload: { opens_at: iso(1), closes_at: iso(32) } })), 'guest_limit', '開放超過 30 天 → guest_limit');
  eq(code(() => checkGuestPatch(mk(), { upload: { opens_at: iso(80), closes_at: iso(95) } })), 'guest_limit', '建立後超過 90 天才截止 → guest_limit');
  c = mk(); applyPatch(c, { upload: { closes_at: null, max_photos: 9000, retention_days: 180, max_mb: 50 } });
  ok(c.upload.closes_at && c.upload.max_photos === 100 && c.upload.retention_days === 14 && c.upload.max_mb === GUEST.max_mb, '清空截止、調高上限都會被改回');
  c = mk(); c.album.enabled = true;
  ok(!albumVotingOpen(c), '相簿開放但不能票選');
  eq([guestUsed(mk(), 100, 10), guestUsed(mk(), 150, 60), guestUsed(mk(), 40, 0)], [90, 100, 40], '排除的照片空出名額，但總量不超過 1.5 倍');
}

export async function guestTests() {
  await guestUnitTests();
  const fake = { folders: new Map(), files: [], refresh: 0, revoked: 0, badRefresh: false, quota: false, n: 0 };
  const read = (req) => new Promise((r) => { const b = []; req.on('data', (x) => b.push(x)); req.on('end', () => r(Buffer.concat(b))); });
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const body = await read(req);
    const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/oauth2.googleapis.com/token') {
      const f = new URLSearchParams(body.toString());
      if (f.get('grant_type') === 'refresh_token') { fake.refresh++; return fake.badRefresh ? send(400, { error: 'invalid_grant' }) : send(200, { access_token: 'UAT', expires_in: 3599 }); }
      const scope = f.get('code') === 'NOSCOPE' ? 'openid email' : 'openid email https://www.googleapis.com/auth/drive.file';
      return send(200, { access_token: 'UAT', expires_in: 3599, refresh_token: 'URT', scope, id_token: `x.${b64u(JSON.stringify({ email: 'me@gmail.com' }))}.y` });
    }
    if (u.pathname.endsWith('/revoke')) { fake.revoked++; return send(200, {}); }
    if (req.headers.authorization !== 'Bearer UAT') return send(401, {});
    if (u.pathname === '/www.googleapis.com/upload/drive/v3/files') {
      if (fake.quota) return send(403, { error: { errors: [{ reason: 'storageQuotaExceeded' }] } });
      const t = body.toString('latin1');
      const meta = JSON.parse(Buffer.from(/\r\n\r\n(\{[^\r]*\})\r\n/.exec(t)[1], 'latin1').toString('utf8'));
      const start = t.indexOf('\r\n\r\n', t.indexOf('image/')) + 4;
      fake.files.push({ ...meta, sha: sha(body.subarray(start, t.lastIndexOf('\r\n--'))) });
      return send(200, { id: `F${++fake.n}` });
    }
    if (u.pathname === '/www.googleapis.com/drive/v3/files' && req.method === 'POST') {
      const id = `FOLDER${++fake.n}`; fake.folders.set(id, { ...JSON.parse(body), trashed: false }); return send(200, { id });
    }
    const m = /^\/www\.googleapis\.com\/drive\/v3\/files\/(.+)$/.exec(u.pathname);
    if (m) { const f = fake.folders.get(m[1]); return f ? send(200, { id: m[1], trashed: f.trashed }) : send(404, {}); }
    return send(404, {});
  });
  await new Promise((r) => srv.listen(8799, '127.0.0.1', r));
  try {
    console.log('[訪客模式：建立與名額]');
    let r = await api('GET', '/api/plans');
    ok(r.status === 200 && r.data.guest.enabled === true && r.data.guest.max_photos === 100 && r.data.guest.linked_photos === 300, 'GET /api/plans', r.data);
    r = await api('POST', '/api/create', { body: { name: '訪客', guest: true } });
    ok(r.status === 401 && r.data.error === 'login_required', '沒登入不能建立訪客活動', r.data);
    const U = mkUser('guest1'); const j = new Jar();
    await loginAs(j, U);
    r = await j.post('/api/create', { name: '訪客活動', guest: true }, { origin: 'https://evil.example' });
    ok(r.status === 403, '不同來源 → 403');
    const [a, b] = await Promise.all([j.post('/api/create', { name: '訪客活動', date: '2027-01-10', guest: true }), j.post('/api/create', { name: '訪客活動二', guest: true })]);
    ok([a, b].filter((x) => x.status === 201).length === 1 && [a, b].some((x) => x.status === 409 && x.data.error === 'guest_exists'), '同時按兩次只會建立一場', [a.data, b.data]);
    const ev = (a.status === 201 ? a : b).data; const id = ev.event_id; const adm = `/api/admin/${id}`;
    r = await j.post('/api/create', { name: '第二場', guest: true });
    ok(r.status === 409 && r.data.error === 'guest_exists', '已有一場 → 409');
    r = await j.post('/api/create', { name: '正式' });
    ok(r.status === 401, '訪客帳號不會因此取得正式建立資格');
    r = await j.get('/api/me');
    ok(r.data.events.length === 1 && r.data.events[0].plan === 'guest' && r.data.user.can_create === false, '/api/me 標示 plan=guest');
    r = await j.del(`/api/me/events/${id}`);
    ok(r.status === 409 && r.data.error === 'guest_active', '進行中的訪客活動不能從清單移除');

    console.log('[訪客模式：限制]');
    r = await j.get(adm);
    ok(r.data.guest.max_photos === 100 && r.data.guest.left === 100 && r.data.guest.gphotos === false && r.data.config.upload.video_enabled === false, '管理頁回傳方案資訊', r.data.guest);
    for (const [label, body] of [
      ['輪站課程', { rotations: [{ title: 'x' }] }], ['標籤集合', { tag_sets: [{ id: 's1', name: 'x', values: [] }] }],
      ['小隊平衡', { group_rule: { balance: { mode: 'even' } } }], ['急徵', { urgent: ['g:x'] }], ['影片', { upload: { video_enabled: true } }],
      ['開放太久', { upload: { opens_at: iso(0), closes_at: iso(40) } }],
    ]) { r = await j.patch(adm, body); ok(r.status === 403 && r.data.error === 'guest_limit', `${label} → 403 guest_limit`, r.data); }
    r = await j.post(`${adm}/members`, { email: 'x@example.com', role: 'viewer' });
    ok(r.status === 403 && r.data.error === 'guest_limit', '共同管理 → 403');
    r = await j.post(`${adm}/gphotos/connect`, {});
    ok(r.status === 403 && r.data.error === 'guest_limit', '存回 Google 相簿預設不開放 → 403');
    r = await j.patch(adm, { schedule_text: '09:00-10:00 報到', groups: ['一隊'], upload: { ...(await j.get(adm)).data.config.upload, mode: 'open', max_photos: 5000 } });
    ok(r.status === 200 && r.data.is_open && r.data.config.upload.max_photos === 100 && r.data.config.segments.length === 1, '流程、小隊、開放可以設定，上限維持 100', r.data.error);
    const up = ev.upload_code;
    const p1 = await upload(up, { bytes: makeJpeg('gu-1'), meta: { uploader: '小明', device: 'dev-guest-000001', original: true, exif_time: '2027-01-10T09:10:00' } });
    const p2 = await upload(up, { bytes: makeJpeg('gu-2'), meta: { device: 'dev-guest-000001' } });
    r = await api('GET', `/api/u/${up}/info`);
    eq([p1.status, p2.status, r.data.guest, r.data.video], [201, 201, { max_photos: 100, left: 98 }, false], '上傳者不用登入；info 回剩餘張數、不收影片');
    r = await j.get(`${adm}/photos`);
    ok(r.data.photos.every((p) => !p.original), '要求原圖也會記成壓縮照片');
    r = await api('POST', `/api/u/${up}/video/init`, { body: { hash: 'a'.repeat(64), mime: 'video/mp4', size: 10 } });
    ok(r.status === 403 && r.data.error === 'video_disabled', '影片上傳 → 403');
    r = await j.patch(adm, { album: { enabled: true, show_votes: 'live' } });
    const ac = r.data.config.album.code;
    r = await j.get(`/api/a/${ac}/info`);
    ok(r.status === 200 && r.data.album.voting === false && r.data.album.voting_open === false && !r.data.album.votes_visible, '相簿可以看，沒有票選');
    r = await api('POST', `/api/a/${ac}/vote`, { headers: { 'x-device': 'dev-guest-000002' }, body: { hash: p1.hash, on: true, name: 'a' } });
    ok(r.status === 403 && r.data.error === 'guest_limit', '投票 → 403');

    console.log('[訪客模式：存到自己的雲端硬碟]');
    r = await j.get(`${adm}/udrive`);
    ok(r.data.enabled && !r.data.connected && r.data.eligible === 2 && r.data.max_photos === 100, '尚未連結', r.data);
    r = await j.post(`${adm}/udrive/sync`, {});
    ok(r.status === 409 && r.data.error === 'udrive_not_connected', '沒連結就儲存 → 409');
    r = await j.post(`${adm}/udrive/connect`, {});
    const au = new URL(r.data.auth_url); const state = au.searchParams.get('state');
    ok(au.searchParams.get('scope') === 'openid email https://www.googleapis.com/auth/drive.file' && au.searchParams.get('redirect_uri') === `${BASE}/oauth/gphotos/callback`, '只要求 drive.file 權限');
    const nonce = `gpn=${j.c.get('gpn')}`;
    const cb = async (qs, ck) => { const x = await fetch(`${BASE}/oauth/gphotos/callback?${qs}`, { redirect: 'manual', headers: ck ? { cookie: ck } : {} }); return new URLSearchParams((x.headers.get('location') || '').split('#')[1]); };
    const q = (code) => `code=${code}&state=${encodeURIComponent(state)}`;
    eq((await cb(q('OK'))).get('why'), 'nonce', '缺 nonce → 擋下');
    eq((await cb(q('NOSCOPE'), nonce)).get('why'), 'scope', '沒勾權限 → why=scope');
    let f = await cb(q('OK'), nonce);
    ok(f.get('ud') === 'ok' && f.get('e') === id, '授權成功回管理頁');
    r = await j.get(adm);
    ok(r.data.guest.max_photos === 300 && r.data.guest.drive_linked && !JSON.stringify(r.data).includes('URT'), '連結後上限變 300，回應不含授權');
    r = await j.post(`${adm}/udrive/sync`, { limit: 1 });
    ok(r.status === 200 && r.data.added === 1 && r.data.remaining === 1, '分批儲存：第一批', r.data);
    r = await j.post(`${adm}/udrive/sync`, {});
    ok(r.data.added === 1 && r.data.remaining === 0 && r.data.saved === 2 && fake.folders.size === 1, '第二批存完，只建立一個資料夾');
    eq(fake.files.map((x) => x.sha).sort(), [p1.hash, p2.hash].sort(), '存進去的檔案內容與原檔一致');
    ok(fake.files.some((x) => x.name === `20270110_091000_小明_${p1.hash.slice(0, 8)}.jpg`), '檔名含拍攝時間與上傳者', fake.files.map((x) => x.name));
    r = await j.post(`${adm}/udrive/sync`, {});
    ok(r.data.added === 0 && fake.files.length === 2, '再按一次不會重複存');
    [...fake.folders.values()][0].trashed = true;
    r = await j.post(`${adm}/udrive/sync`, {});
    ok(r.data.added === 2 && fake.folders.size === 2, '資料夾被丟進垃圾桶 → 重建並重新存');
    await upload(up, { bytes: makeJpeg('gu-3'), meta: {} });
    fake.quota = true;
    r = await j.post(`${adm}/udrive/sync`, {});
    ok(r.status === 409 && r.data.error === 'udrive_full', '對方空間不足 → 說明原因', r.data);
    fake.quota = false;
    r = await j.post(`${adm}/udrive/sync`, {});
    ok(r.data.added === 1, '清出空間後可以繼續');
    r = await j.post(`${adm}/udrive/disconnect`, {});
    ok(r.status === 200 && !r.data.connected && r.data.max_photos === 100 && fake.revoked === 0, '中斷連結 → 回到 100，不撤銷整個帳號的授權');

    console.log('[訪客模式：收滿、升級、刪除]');
    for (let i = 0; i < 97; i += 10) await Promise.all(Array.from({ length: Math.min(10, 97 - i) }, (_, n) => upload(up, { bytes: makeJpeg(`fill-${i + n}`), meta: {}, thumb: false })));
    r = await api('GET', `/api/u/${up}/info`);
    eq(r.data.guest.left, 0, '收滿 100 張後剩 0');
    let over = await upload(up, { bytes: makeJpeg('over'), meta: {} });
    ok(over.status === 409 && over.data.error === 'event_full', '第 101 張 → 409 event_full', over.data);
    await j.post(`${adm}/exclude`, { hash: p2.hash, excluded: true });
    over = await upload(up, { bytes: makeJpeg('over'), meta: {} });
    ok(over.status === 201, '排除一張後空出位置');
    r = await j.post(`${adm}/upgrade`, {});
    ok(r.status === 401 && r.data.error === 'bad_create_secret', '沒有建立密碼不能升級');
    r = await j.post(`${adm}/upgrade`, {}, { headers: { 'x-create-secret': SECRET } });
    ok(r.status === 200 && r.data.guest === null && r.data.config.upload.max_photos === 5000 && r.data.config.upload.video_enabled && r.data.stats.total === 100 && r.data.config.upload_code === up, '升級：上限放寬，照片與連結不變', r.data.guest);
    r = await j.post(`${adm}/upgrade`, {}, { headers: { 'x-create-secret': SECRET } });
    ok(r.status === 409 && r.data.error === 'not_guest', '重複升級 → 409');
    r = await j.post(`${adm}/members`, { email: 'x@example.com', role: 'viewer' });
    ok(r.status === 200, '升級後可以加成員');
    r = await j.post('/api/create', { name: '再試一場', guest: true });
    ok(r.status === 201, '升級後讓出訪客名額');
    const id2 = r.data.event_id;
    r = await j.post(`/api/admin/${id2}/purge`, { confirm: '刪除' });
    r = await j.post('/api/create', { name: '刪除後再建', guest: true });
    ok(r.status === 201, '刪除照片後可以再建一場');
    await j.post(`/api/admin/${r.data.event_id}/purge`, { confirm: '刪除' });
    const full = await createEvent('正式活動不受影響', '2027-01-20');
    r = await api('GET', `/api/admin/${full.event_id}`, { token: full.admin_code });
    ok(r.data.guest === null && r.data.config.upload.max_photos === 5000 && !('plan' in r.data.config), '正式活動維持原本設定');
  } finally {
    await new Promise((r) => srv.close(r));
  }
}
await runStandalone(import.meta.url, guestTests);
