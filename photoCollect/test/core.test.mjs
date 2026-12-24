// 核心功能端對端測試（health、建立、PATCH、邀請與預覽卡、上傳、統計、同步、purge、靜態路由、排程清理）
import { readFileSync } from 'node:fs';
import {
  BASE, SECRET, DEFAULT_PNG, TINY_PNG, TINY_JPG, JPEG,
  ok, eq, api, uploadPhoto, createEvent, getPage, makeJpeg, sha,
  metaOf, titleOf, pngSize, tpeMD, iso, localR2Keys, runStandalone,
} from './helpers.mjs';

export async function coreTests() {
  console.log(`BASE_URL = ${BASE}`);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

  console.log('[health]');
  let r = await api('GET', '/api/health');
  eq([r.status, r.data], [200, { ok: true, version: '1', app_version: pkg.version }], 'GET /api/health（含 app_version）');
  ok(r.headers.get('x-robots-tag') === 'noindex', 'health 有 X-Robots-Tag');
  ok(r.headers.get('cache-control') === 'no-store', 'health Cache-Control: no-store');
  r = await api('OPTIONS', '/api/health');
  ok(r.status === 204 && !r.headers.get('access-control-allow-origin'), 'OPTIONS 204 且無 CORS');

  console.log('[建立活動]');
  r = await api('POST', '/api/events', { headers: { 'x-create-secret': 'wrong' }, body: { name: 'X', date: null } });
  ok(r.status === 401 && r.data.error === 'bad_create_secret', '錯誤建立密碼 401');
  r = await api('POST', '/api/events', { headers: { 'x-create-secret': SECRET }, body: { name: '', date: null } });
  ok(r.status === 400 && r.data.error === 'invalid', '空名稱 400');
  r = await api('POST', '/api/events', { headers: { 'x-create-secret': SECRET }, body: { name: 'X', date: '2026-13-40' } });
  ok(r.status === 400, '壞日期 400');
  const today = new Date().toISOString().slice(0, 10);
  const ev = await createEvent('測試活動', today);
  ok(/^ev_[A-Za-z0-9_-]{12}$/.test(ev.event_id), 'event_id 格式');
  ok(ev.admin_code.length === 32 && ev.upload_code.length === 22, '管理碼 32 字、上傳碼 22 字');
  ok(ev.admin_url === `/admin#e=${ev.event_id}&k=${ev.admin_code}` && ev.upload_url === `/u/${ev.upload_code}`, 'admin_url / upload_url');
  const { event_id: id, admin_code: AK, upload_code: UC } = ev;

  console.log('[管理 GET / 驗證]');
  r = await api('GET', `/api/admin/${id}`, { token: AK });
  ok(r.status === 201 || r.status === 200, 'GET 管理 200');
  ok(r.data.config && !('admin_hash' in r.data.config) && !('hash' in (r.data.config.sync || {})), 'config 不含 admin_hash / sync.hash');
  eq(r.data.stage, 'planning', '初始 stage=planning');
  eq(r.data.must_missing, ['upload'], 'must_missing=[upload]');
  eq(r.data.stats.total, 0, '初始 total=0');
  eq(r.data.config.invite, { title: '', message: '', card_updated_at: null, card_ext: null, card_auto: false }, '初始 config.invite');
  eq(r.data.invite_effective.title, '測試活動', '預設 invite_effective.title = 活動名稱');
  eq(r.data.invite_effective.message, `邀請你上傳【測試活動】拍到的照片，我們會一起做成回顧 MV。${today.replace(/-/g, '/')}`,
    '預設 invite_effective.message 只留有值的欄位（無地點、無截止日）');
  ok(r.data.invite_effective.image_url.startsWith(`${BASE}/og/${UC}?v=`), 'invite_effective.image_url 為絕對網址 /og/{code}?v=');
  r = await api('GET', `/api/admin/${id}`, { token: 'x'.repeat(32) });
  ok(r.status === 401, '錯誤 bearer 401');
  r = await api('GET', `/api/admin/${id}`);
  ok(r.status === 401, '無 bearer 401');
  r = await api('GET', `/api/admin/ev_notexist1234`, { token: AK });
  ok(r.status === 404, '不存在活動 404');
  r = await api('GET', `/api/admin/bad-id`, { token: AK });
  ok(r.status === 400, '壞 id 400');

  console.log('[PATCH]');
  const schedule = '09:00-09:30 報到相見歡\n09:30～10:30 闖關遊戲\n10:30至11:00 。午餐!\n11：00 無效行\n11:00到12:00 閉幕式\n09:00-09:30 報到相見歡\n垃圾行';
  const opens = iso(-1);
  const closes = iso(30);
  r = await api('PATCH', `/api/admin/${id}`, {
    token: AK,
    body: {
      basic: { location: '台北', organizer: '天達堂' },
      schedule_text: schedule,
      groups: [' 第一小隊 ', '第二小隊', '第一小隊', ''],
      upload: { opens_at: opens, closes_at: closes, max_mb: 5, retention_days: 30 },
      upload_code: 'hack',
    },
  });
  eq(r.status, 200, 'PATCH 200');
  eq(r.data.config.segments, [
    { start: '09:00', end: '09:30', name: '報到相見歡', title: '報到相見歡', day: null, date: null },
    { start: '09:30', end: '10:30', name: '闖關遊戲', title: '闖關遊戲', day: null, date: null },
    { start: '10:30', end: '11:00', name: '午餐', title: '午餐', day: null, date: null },
    { start: '11:00', end: '12:00', name: '閉幕式', title: '閉幕式', day: null, date: null },
  ], 'segments 解析（全形～、至、到、去重、忽略壞行）');
  eq(r.data.config.shots.map((s) => [s.segment, s.target, s.source]), [
    ['報到相見歡', 8, 'auto'], ['闖關遊戲', 8, 'auto'], ['午餐', 8, 'auto'], ['閉幕式', 8, 'auto'],
  ], 'auto 拍攝清單');
  eq(r.data.config.groups, ['第一小隊', '第二小隊'], 'groups 去空白去重');
  eq(r.data.config.upload_code, UC, 'upload_code 不可被 PATCH 改');
  eq(r.data.stage, 'open', '開放後 stage=open（活動日=今天）');
  eq(r.data.must_missing, [], 'must_missing 已空');
  ok(!!r.data.delete_at, 'delete_at 有值');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { upload: { max_mb: 1 } } });
  ok(r.status === 400, 'max_mb 超出範圍 400');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { upload: { opens_at: '2026-01-01' } } });
  ok(r.status === 400, 'opens_at 無時區 400');
  r = await api('PATCH', `/api/admin/${id}`, {
    token: AK,
    body: { shots: [
      { segment: '報到相見歡', target: 2, tip: '入場笑臉', source: 'manual' },
      { segment: '闖關遊戲', target: 3, tip: '', source: 'auto' },
      { segment: '午餐', target: 8, tip: '', source: 'auto' },
      { segment: '閉幕式', target: 8, tip: '', source: 'auto' },
      { segment: '額外鏡頭', target: 1, tip: '', source: 'manual' },
    ] },
  });
  eq(r.status, 200, 'PATCH shots');
  r = await api('PATCH', `/api/admin/${id}`, {
    token: AK,
    body: { schedule_text: '09:00-09:30 報到相見歡\n09:30-10:30 闖關遊戲\n11:00-12:00 閉幕式' },
  });
  eq(r.data.config.shots.map((s) => s.segment), ['報到相見歡', '闖關遊戲', '閉幕式', '額外鏡頭'], '環節刪除時 auto shot 一併刪除、manual 保留');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { schedule_text: schedule } });
  ok(r.data.config.shots.some((s) => s.segment === '午餐' && s.source === 'auto'), '午餐 auto shot 重新產生');

  console.log('[邀請與預覽卡]');
  r = await api('GET', `/api/admin/${id}`, { token: AK });
  eq(r.data.invite_effective.message,
    `邀請你上傳【測試活動】拍到的照片，我們會一起做成回顧 MV。${today.replace(/-/g, '/')} 台北・開放至 ${tpeMD(closes)}`,
    '有地點與截止日時 message 完整（日期 地點・開放至 M/D）');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { invite: { title: 'x'.repeat(41) } } });
  ok(r.status === 400, 'invite.title 超過 40 字 400');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { invite: { message: '字'.repeat(121) } } });
  ok(r.status === 400, 'invite.message 超過 120 字 400');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { invite: { title: 5 } } });
  ok(r.status === 400, 'invite.title 非字串 400');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { invite: { title: '  自訂\u0000標題 ', message: '第一行\n第二行\t\u0007結尾' } } });
  eq([r.status, r.data.config.invite.title, r.data.config.invite.message], [200, '自訂 標題', '第一行 第二行 結尾'], 'PATCH invite 去控制字元並修剪');
  eq([r.data.invite_effective.title, r.data.invite_effective.message], ['自訂 標題', '第一行 第二行 結尾'], '自訂值覆蓋 invite_effective');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { invite: { title: '', message: '' } } });
  eq([r.data.invite_effective.title, r.data.config.invite.title], ['測試活動', ''], '留空回到自動產生');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { invite: { card_updated_at: 'x', card_ext: 'exe' } } });
  eq([r.data.config.invite.card_updated_at, r.data.config.invite.card_ext], [null, null], 'card_updated_at / card_ext 不可由 PATCH 改');

  r = await fetch(`${BASE}/og/${UC}`);
  let ogBuf = Buffer.from(await r.arrayBuffer());
  ok(r.status === 200 && r.headers.get('content-type') === 'image/png' && ogBuf.equals(DEFAULT_PNG), '無卡片時 /og/{code} 回預設 PNG');
  eq(pngSize(ogBuf), [1200, 630], '預設圖為 1200×630');
  ok(r.headers.get('cache-control') === 'public, max-age=300', '/og Cache-Control: public, max-age=300');
  r = await fetch(`${BASE}/og/${'z'.repeat(22)}`);
  ok(r.status === 200 && Buffer.from(await r.arrayBuffer()).equals(DEFAULT_PNG), '無效碼 /og 回預設 PNG');
  r = await fetch(`${BASE}/og/bad`);
  ok(r.status === 200 && Buffer.from(await r.arrayBuffer()).equals(DEFAULT_PNG), '格式錯誤的碼 /og 回預設 PNG');

  const putCard = (body, type, { token = AK, query = '' } = {}) => api('PUT', `/api/admin/${id}/og-card${query}`, { token, raw: body, headers: type ? { 'content-type': type } : {} });
  r = await putCard(TINY_PNG, 'image/png', { token: '' });
  ok(r.status === 401, 'og-card 無金鑰 401');
  r = await putCard(TINY_PNG, 'text/plain');
  ok(r.status === 415 && r.data.error === 'bad_type', 'og-card 錯 MIME 415');
  r = await putCard(TINY_PNG, 'image/gif');
  ok(r.status === 415, 'og-card image/gif 415');
  r = await putCard(TINY_JPG, 'image/png');
  ok(r.status === 415, 'og-card 內容與 MIME 不符 415');
  r = await putCard(Buffer.concat([TINY_PNG, Buffer.alloc(2 * 1024 * 1024)]), 'image/png');
  ok(r.status === 413 && r.data.error === 'too_large', 'og-card 超過 1.5MB 回 413');
  r = await api('POST', `/api/admin/${id}/og-card`, { token: AK, raw: TINY_PNG });
  ok(r.status === 405, 'og-card 非 PUT 405');
  r = await fetch(`${BASE}/og/${UC}`);
  ok(Buffer.from(await r.arrayBuffer()).equals(DEFAULT_PNG), '失敗的 PUT 不改變預覽圖');

  r = await putCard(TINY_PNG, 'image/png', { query: '?auto=1' });
  ok(r.status === 200 && r.data.config.invite.card_ext === 'png' && r.data.config.invite.card_auto === true, 'PUT og-card PNG 200（auto=1）');
  const cardAt = r.data.config.invite.card_updated_at;
  ok(!!cardAt && !isNaN(Date.parse(cardAt)), 'card_updated_at 已更新');
  eq(r.data.invite_effective.image_url, `${BASE}/og/${UC}?v=${Date.parse(cardAt)}`, 'image_url 的 v = card_updated_at 時間戳');
  r = await fetch(`${BASE}/og/${UC}?v=1`);
  ogBuf = Buffer.from(await r.arrayBuffer());
  ok(r.status === 200 && r.headers.get('content-type') === 'image/png' && ogBuf.equals(TINY_PNG), '有卡片時 /og/{code} 回自訂 PNG');
  ok(r.headers.get('cache-control') === 'public, max-age=300', '自訂圖 Cache-Control: public, max-age=300');

  await new Promise((res) => setTimeout(res, 5));
  r = await putCard(TINY_JPG, 'image/jpeg', { query: '?auto=0' });
  ok(r.status === 200 && r.data.config.invite.card_ext === 'jpg' && r.data.config.invite.card_auto === false, 'PUT og-card JPEG（auto=0）');
  ok(r.data.config.invite.card_updated_at > cardAt, '換圖後 card_updated_at 變新');
  r = await fetch(`${BASE}/og/${UC}`);
  ogBuf = Buffer.from(await r.arrayBuffer());
  ok(r.headers.get('content-type') === 'image/jpeg' && ogBuf.equals(TINY_JPG), '/og 回自訂 JPEG');
  r = await putCard(TINY_PNG, 'image/png; charset=binary', { query: '?auto=1' });
  eq([r.status, r.data.config.invite.card_ext], [200, 'png'], '換回 PNG（Content-Type 帶參數也可）');
  const card1 = r.data.config.invite;

  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { invite: { title: '自訂標題', message: '歡迎來上傳 "照片" & <b>回憶</b>' } } });
  let pg = await getPage(`/u/${UC}`);
  ok(pg.status === 200, '/u/{code} 200');
  eq(titleOf(pg.html), '自訂標題｜照片募集', '<title> = {title}｜照片募集');
  eq(metaOf(pg.html, 'og:title'), '自訂標題', 'og:title');
  eq(metaOf(pg.html, 'og:description'), '歡迎來上傳 "照片" & <b>回憶</b>', 'og:description（HTML 已跳脫、可還原）');
  eq(metaOf(pg.html, 'description'), '歡迎來上傳 "照片" & <b>回憶</b>', 'meta description');
  eq(metaOf(pg.html, 'og:image'), `${BASE}/og/${UC}?v=${Date.parse(card1.card_updated_at)}`, 'og:image 為絕對網址 /og/{code}?v=卡片時間戳');
  eq(metaOf(pg.html, 'og:url'), `${BASE}/u/${UC}`, 'og:url 絕對網址');
  eq([metaOf(pg.html, 'og:type'), metaOf(pg.html, 'og:site_name'), metaOf(pg.html, 'twitter:card')], ['website', '活動照片募集', 'summary_large_image'], 'og:type / site_name / twitter:card');
  eq([metaOf(pg.html, 'og:image:width'), metaOf(pg.html, 'og:image:height')], ['1200', '630'], 'og:image 寬高');
  eq(metaOf(pg.html, 'og:image:alt'), '自訂標題｜活動照片募集', 'og:image:alt');
  ok((pg.html.match(/property="og:title"/g) || []).length === 1 && (pg.html.match(/<title>/g) || []).length === 1, 'meta 與 title 沒有重複');
  const bodyBeforeTpl = pg.html.split('<template')[0].split('<body')[1] || '';
  ok(bodyBeforeTpl.includes('活動照片上傳頁') && !/載入中|重新載入|繼續上傳|捨棄/.test(bodyBeforeTpl), '初始 body 只有簡短說明，沒有載入中／重新載入／繼續上傳等 UI 字');
  r = await fetch(`${BASE}/u/${UC}`, { method: 'HEAD' });
  ok(r.status === 200 && (r.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"), 'HEAD /u/{code} 200 且有 CSP');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { invite: { title: '', message: '' } } });
  pg = await getPage(`/u/${UC}/`);
  eq([titleOf(pg.html), metaOf(pg.html, 'og:title')], ['測試活動｜照片募集', '測試活動'], '留空 → 預設用活動名稱（網址尾端斜線也可）');
  ok(metaOf(pg.html, 'og:description').startsWith('邀請你上傳【測試活動】拍到的照片'), '留空 → og:description 為自動文字');
  for (const bad of ['a'.repeat(22), 'bad', '_app']) {
    pg = await getPage(`/u/${bad}`);
    ok(pg.status === 200 && titleOf(pg.html) === '活動照片募集' && metaOf(pg.html, 'og:title') === '活動照片募集'
      && metaOf(pg.html, 'og:image') === `${BASE}/assets/og-default.png` && !pg.html.includes('測試活動'), `/u/${bad} 用通用文字`);
  }

  console.log('[info / check]');
  r = await api('GET', `/api/u/${UC}/info?device=dev-1`);
  eq(r.status, 200, 'info 200');
  ok(r.data.is_open === true && r.data.stage === 'open', 'info is_open=true');
  ok(r.data.notice.includes('只用於製作本活動回顧 MV') && !r.data.notice.includes('{delete_date}'), 'notice 已代入 delete_date');
  eq(r.data.progress.total, 0, '初始 progress.total=0');
  eq(r.data.device_count, 0, 'device_count=0');
  eq(r.data.max_mb, 5, 'max_mb');
  r = await api('GET', `/api/u/${'a'.repeat(22)}/info`);
  ok(r.status === 404 && r.data.error === 'not_found', '不存在上傳碼 404');
  r = await api('POST', `/api/u/${UC}/check`, { body: { hashes: ['0'.repeat(64)] } });
  eq(r.data, { existing: [] }, 'check 空');
  r = await api('POST', `/api/u/${UC}/check`, { body: { hashes: ['zz'] } });
  ok(r.status === 400, 'check 壞 hash 400');
  r = await api('POST', `/api/u/${UC}/check`, { body: { hashes: Array(201).fill('0'.repeat(64)) } });
  ok(r.status === 400, 'check 超過 200 個 400');

  console.log('[上傳]');
  const b1 = makeJpeg('photo-one');
  const b2 = makeJpeg('photo-two');
  const day = today;
  let u = await uploadPhoto(UC, { bytes: b1, meta: {
    orig_name: 'a.jpg', uploader: '小明', device: 'dev-1', groups: ['第一小隊'], segment: 'auto',
    exif_time: `${day}T09:10:00`, time_src: 'exif', w: 1, h: 1,
  } });
  ok(u.status === 201 && u.data.duplicate === false, '上傳第 1 張 201');
  u = await uploadPhoto(UC, { bytes: b2, meta: {
    orig_name: 'b.jpg', uploader: '小華', device: 'dev-2', groups: ['第二小隊'], segment: 'auto',
    exif_time: `${day}T10:00:00`, time_src: 'exif', w: 1, h: 1,
  } });
  ok(u.status === 201, '上傳第 2 張 201');
  const h1 = sha(b1);
  const h2 = sha(b2);
  u = await uploadPhoto(UC, { bytes: b1, meta: { device: 'dev-1' } });
  ok(u.status === 200 && u.data.duplicate === true, '重複上傳回 duplicate');
  u = await uploadPhoto(UC, { bytes: Buffer.alloc(6 * 1024 * 1024, 1), type: 'image/jpeg', meta: {}, thumb: false });
  ok(u.status === 413 && u.data.error === 'too_large', '過大回 413');
  u = await uploadPhoto(UC, { bytes: makeJpeg('txt'), type: 'text/html', meta: {} });
  ok(u.status === 415 && u.data.error === 'bad_type', '錯 MIME 回 415');
  u = await uploadPhoto(UC, { bytes: makeJpeg('nohash'), hash: 'xyz', meta: {} });
  ok(u.status === 400, '壞 meta.hash 回 400');
  {
    const fd = new FormData();
    fd.set('meta', JSON.stringify({ hash: '1'.repeat(64) }));
    const res = await fetch(`${BASE}/api/u/${UC}/photo`, { method: 'POST', body: fd });
    ok(res.status === 400, '缺 photo 回 400');
  }
  r = await api('POST', `/api/u/${UC}/check`, { body: { hashes: [h1, h2, '0'.repeat(64)] } });
  eq(r.data.existing.sort(), [h1, h2].sort(), 'check 回傳已存在');

  console.log('[info progress]');
  r = await api('GET', `/api/u/${UC}/info?device=dev-1`);
  eq(r.data.progress.total, 2, 'progress.total=2');
  eq(r.data.progress.by_segment.find((s) => s.name === '報到相見歡').have, 1, '09:10 歸「報到相見歡」');
  eq(r.data.progress.by_segment.find((s) => s.name === '闖關遊戲').have, 1, '10:00 歸「闖關遊戲」');
  eq(r.data.progress.unclassified, 0, 'unclassified=0');
  eq(r.data.device_count, 1, 'device_count(dev-1)=1');

  console.log('[管理統計]');
  r = await api('GET', `/api/admin/${id}`, { token: AK });
  const st = r.data.stats;
  eq([st.total, st.uploaders, st.excluded_count], [2, 2, 0], 'stats total/uploaders/excluded');
  ok(st.bytes > 0 && !!st.last_upload_at, 'bytes / last_upload_at');
  eq(Object.fromEntries(st.by_group.map((g) => [g.name, g.have])), { 第一小隊: 1, 第二小隊: 1 }, 'by_group');
  eq(st.recent.length, 2, 'recent 兩張');
  ok(st.recent.every((p) => p.has_thumb === true && p.excluded === false), 'recent has_thumb / excluded');
  eq(st.recent.find((p) => p.hash === h1).segment, '報到相見歡', 'recent segment 為生效環節');
  eq(st.recent.find((p) => p.hash === h1).groups, ['第一小隊'], 'recent groups');

  console.log('[排除 / 縮圖 / photos]');
  r = await api('POST', `/api/admin/${id}/exclude`, { token: AK, body: { hash: h2, excluded: true } });
  eq(r.data, { ok: true, excluded_count: 1 }, 'exclude');
  r = await api('POST', `/api/admin/${id}/exclude`, { token: AK, body: { hash: 'bad', excluded: true } });
  ok(r.status === 400, 'exclude 壞 hash 400');
  r = await api('GET', `/api/admin/${id}`, { token: AK });
  eq([r.data.stats.total, r.data.stats.excluded_count], [1, 1], '排除後 total=1、excluded_count=1');
  ok(r.data.stats.recent.find((p) => p.hash === h2).excluded === true, 'recent 標示 excluded');
  r = await api('GET', `/api/admin/${id}/thumb/${h1}`, { token: AK });
  ok(r.status === 200 && r.headers.get('content-type') === 'image/jpeg' && r.buf.equals(JPEG), 'thumb 回 JPEG');
  ok(r.headers.get('cache-control') === 'private, max-age=3600', 'thumb Cache-Control');
  r = await api('GET', `/api/admin/${id}/thumb/${'0'.repeat(64)}`, { token: AK });
  ok(r.status === 404, 'thumb 不存在 404');
  r = await api('GET', `/api/admin/${id}/thumb/xyz`, { token: AK });
  ok(r.status === 400, 'thumb 壞 hash 400');
  r = await api('GET', `/api/admin/${id}/photos`, { token: AK });
  eq([r.data.photos.length, r.data.cursor], [2, null], 'photos 列表');

  console.log('[同步]');
  r = await api('POST', `/api/admin/${id}/sync-key`, { token: AK });
  ok(r.status === 200 && r.data.sync_key.length === 32 && r.data.sync_url === `${BASE}/api/sync/${id}`, 'sync-key');
  const SK1 = r.data.sync_key;
  r = await api('POST', `/api/admin/${id}/sync-key`, { token: AK });
  const SK = r.data.sync_key;
  ok(SK !== SK1, '重發 sync-key 不同');
  r = await api('GET', `/api/sync/${id}/manifest`, { token: SK1 });
  ok(r.status === 401, '舊 sync_key 失效 401');
  r = await api('GET', `/api/sync/${id}/manifest`, { token: AK });
  ok(r.status === 401, '管理碼不能當同步金鑰');
  r = await api('GET', `/api/sync/${id}/manifest`, { token: SK });
  ok(r.data.event.upload_url === `${BASE}/u/${UC}` && 'is_open' in r.data.event && 'closes_at' in r.data.event && 'delete_at' in r.data.event, 'manifest 帶上傳連結與收照片狀態', r.data.event);
  eq(r.status, 200, 'manifest 200');
  eq(r.data.photos.length, 1, 'manifest 不含已排除');
  const mp = r.data.photos[0];
  eq([mp.hash, mp.ext, mp.uploader, mp.device, mp.groups, mp.segment, mp.time_src, mp.original], [h1, 'jpg', '小明', 'dev-1', ['第一小隊'], 'auto', 'exif', false], 'manifest 欄位');
  eq(r.data.excluded, [h2], 'manifest.excluded');
  eq(r.data.event.id, id, 'manifest.event.id');
  eq(r.data.cursor, null, 'manifest.cursor=null');
  r = await api('GET', `/api/sync/${id}/photo/${h1}`, { token: SK });
  ok(r.status === 200 && r.buf.equals(b1), 'sync photo 位元組相同');
  ok(r.headers.get('content-type') === 'image/jpeg' && r.headers.get('etag') === `"${h1}"`, 'sync photo Content-Type / ETag');
  r = await api('GET', `/api/sync/${id}/photo/xyz`, { token: SK });
  ok(r.status === 400, 'sync photo 壞 hash 400');
  r = await api('GET', `/api/sync/${id}/photo/${'0'.repeat(64)}`, { token: SK });
  ok(r.status === 404, 'sync photo 不存在 404');
  r = await api('POST', `/api/sync/${id}/requirements`, { token: SK, body: { requirements: { 闖關遊戲: { photos_needed: 15 }, 不存在: { photos_needed: 3 } } } });
  eq(r.data, { ok: true, updated: 1 }, 'requirements 回寫');
  r = await api('GET', `/api/admin/${id}`, { token: AK });
  eq(r.data.config.shots.filter((s) => s.segment === '闖關遊戲').map((s) => [s.target, s.source]), [[15, 'mv']], 'shots target=15 source=mv');

  console.log('[換上傳碼]');
  r = await api('POST', `/api/admin/${id}/rotate-upload-code`, { token: AK });
  ok(r.status === 200 && r.data.upload_code.length === 22 && r.data.upload_url === `/u/${r.data.upload_code}`, 'rotate-upload-code');
  const UC2 = r.data.upload_code;
  r = await api('GET', `/api/u/${UC}/info`);
  ok(r.status === 404, '舊上傳碼 404');
  r = await api('GET', `/api/u/${UC2}/info`);
  ok(r.status === 200, '新上傳碼 200');
  u = await uploadPhoto(UC, { bytes: makeJpeg('old-code'), meta: {} });
  ok(u.status === 404, '舊碼上傳 404');
  r = await fetch(`${BASE}/og/${UC}`);
  ok(r.status === 200 && Buffer.from(await r.arrayBuffer()).equals(DEFAULT_PNG), '換上傳碼後舊碼 /og 回預設圖');
  r = await fetch(`${BASE}/og/${UC2}`);
  ok(r.status === 200 && Buffer.from(await r.arrayBuffer()).equals(TINY_PNG), '新碼 /og 回自訂圖');
  pg = await getPage(`/u/${UC}`);
  ok(titleOf(pg.html) === '活動照片募集' && !pg.html.includes('測試活動'), '舊碼 /u 頁面用通用文字');
  pg = await getPage(`/u/${UC2}`);
  eq(metaOf(pg.html, 'og:image'), `${BASE}/og/${UC2}?v=${Date.parse(card1.card_updated_at)}`, '新碼 og:image 指向新碼');

  console.log('[mode=closed]');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { upload: { mode: 'closed' } } });
  eq([r.data.stage, r.data.is_open], ['closed', false], 'mode=closed → stage closed');
  u = await uploadPhoto(UC2, { bytes: makeJpeg('closed'), meta: {} });
  ok(u.status === 403 && u.data.error === 'upload_closed', 'closed 時上傳 403');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { upload: { mode: 'auto' } } });
  eq(r.data.is_open, true, 'mode=auto 恢復開放');

  console.log('[purge]');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { album: { enabled: true } } });
  const purgeAlbumCode = r.data.album_url.split('/')[2];
  {
    const keys = await localR2Keys();
    if (keys !== null) {
      ok(keys.includes(`events/${id}/og.png`) && !keys.includes(`events/${id}/og.jpg`), 'purge 前 R2 只有 og.png（換格式時舊 og.jpg 已清掉）', keys.filter((k) => k.includes(id)));
      ok(keys.includes(`codes/a/${purgeAlbumCode}`), 'purge 前 R2 含 codes/a/ 索引');
    }
  }
  r = await api('POST', `/api/admin/${id}/purge`, { token: AK, body: { confirm: 'no' } });
  ok(r.status === 400, 'purge 未確認 400');
  r = await api('POST', `/api/admin/${id}/purge`, { token: AK, body: { confirm: '刪除' } });
  ok(r.status === 200 && r.data.ok === true && r.data.deleted === 2, 'purge 刪除 2 張', r.data);
  r = await api('GET', `/api/admin/${id}`, { token: AK });
  eq([r.data.stats.total, r.data.stage, r.data.is_open], [0, 'purged', false], 'purge 後照片清空、stage=purged');
  ok(!!r.data.config.deleted_at, 'deleted_at 已設');
  r = await api('GET', `/api/admin/${id}/thumb/${h1}`, { token: AK });
  ok(r.status === 404, 'purge 後縮圖也沒了');
  r = await fetch(`${BASE}/og/${UC2}`);
  ok(r.status === 200 && Buffer.from(await r.arrayBuffer()).equals(DEFAULT_PNG), 'purge 後 /og 回預設圖');
  pg = await getPage(`/u/${UC2}`);
  ok(titleOf(pg.html) === '活動照片募集' && !pg.html.includes('測試活動'), 'purge 後 /u 頁面用通用文字');
  r = await putCard(TINY_PNG, 'image/png');
  ok(r.status === 409, 'purge 後不能再上傳預覽圖 409');
  {
    const keys = await localR2Keys();
    if (keys === null) console.log('  skip 讀不到本機 R2 sqlite，略過「og / codes/a 物件已刪除」檢查');
    else {
      ok(keys.some((k) => k === `events/${id}/config.json`), '（對照）本機 R2 讀得到 config.json');
      ok(!keys.some((k) => k.startsWith(`events/${id}/og.`)), 'purge 後 R2 的 og.png / og.jpg 已刪除', keys.filter((k) => k.includes(id)));
      ok(!keys.includes(`codes/a/${purgeAlbumCode}`), 'purge 後 R2 的 codes/a/ 索引已刪除');
    }
  }

  console.log('[靜態路由]');
  for (const [path, label] of [['/u/xxxxxxxxxxxxxxxxxxxxxx', '/u/xxx'], ['/admin', '/admin'], ['/download', '/download'], ['/download/', '/download/']]) {
    r = await fetch(BASE + path);
    const text = await r.text();
    const csp = r.headers.get('content-security-policy') || '';
    ok(r.status === 200 && (r.headers.get('content-type') || '').includes('text/html'), `${label} 200 HTML`, r.status);
    ok(csp.includes("default-src 'self'") && csp.includes("frame-ancestors 'none'"), `${label} 有 CSP`);
    ok(r.headers.get('x-robots-tag') === 'noindex' && r.headers.get('x-content-type-options') === 'nosniff' && r.headers.get('referrer-policy') === 'no-referrer', `${label} 安全標頭`);
    ok(text.length > 0, `${label} 有內容`);
  }
  r = await fetch(BASE + '/u/abc');
  ok((await r.text()).includes('<'), '/u/abc 為 HTML');
  r = await fetch(BASE + '/assets/base.css');
  ok(r.status === 200 && r.headers.get('x-robots-tag') === 'noindex', '/assets/base.css 靜態檔 200');
  r = await api('GET', '/api/nothing');
  ok(r.status === 404 && r.data.error === 'not_found', '未知 API 404');

  console.log('[排程]');
  const ev2 = await createEvent('過期活動', null);
  const id2 = ev2.event_id;
  r = await api('PATCH', `/api/admin/${id2}`, { token: ev2.admin_code, body: { upload: { opens_at: iso(-300), closes_at: iso(30), retention_days: 30 }, album: { enabled: true } } });
  eq(r.status, 200, '排程活動設定開放');
  const ev2AlbumCode = r.data.album_url.split('/')[2];
  const sb = makeJpeg('sched');
  u = await uploadPhoto(ev2.upload_code, { bytes: sb, meta: { device: 'd' } });
  ok(u.status === 201, '排程活動上傳 1 張');
  const ev3 = await createEvent('未過期活動', null);
  await api('PATCH', `/api/admin/${ev3.event_id}`, { token: ev3.admin_code, body: { upload: { opens_at: iso(-1), closes_at: iso(5), retention_days: 30 } } });
  u = await uploadPhoto(ev3.upload_code, { bytes: makeJpeg('keep'), meta: {} });
  ok(u.status === 201, '對照活動上傳 1 張');
  r = await api('PATCH', `/api/admin/${id2}`, { token: ev2.admin_code, body: { upload: { closes_at: iso(-200) } } });
  eq(r.data.stage, 'closed', 'closes_at 已過 → stage=closed');
  r = await fetch(`${BASE}/cdn-cgi/handler/scheduled`);
  ok(r.status === 200, '觸發 scheduled', r.status);
  let gone = false;
  for (let i = 0; i < 20 && !gone; i++) {
    r = await api('GET', `/api/admin/${id2}`, { token: ev2.admin_code });
    gone = r.data && r.data.stage === 'purged';
    if (!gone) await new Promise((res) => setTimeout(res, 250));
  }
  ok(gone, 'scheduled 後活動 stage=purged');
  eq(r.data.stats.total, 0, 'scheduled 後照片已刪');
  r = await api('GET', `/api/u/${ev2.upload_code}/info`);
  ok(r.status === 404, 'scheduled 後上傳碼失效 404');
  r = await api('GET', `/api/a/${ev2AlbumCode}/info`);
  ok(r.status === 404, 'scheduled 後相簿碼失效 404');
  {
    const keys = await localR2Keys();
    if (keys !== null) {
      ok(!keys.includes(`codes/a/${ev2AlbumCode}`), 'scheduled 後 R2 的 codes/a/ 索引已刪除');
    }
  }
  r = await api('GET', `/api/u/${ev3.upload_code}/info`);
  ok(r.status === 200 && r.data.progress.total === 1, '未過期活動不受影響');
  r = await fetch(`${BASE}/og/${ev3.upload_code}`);
  ok(Buffer.from(await r.arrayBuffer()).equals(DEFAULT_PNG), '沒有卡片的活動 /og 回預設圖');
  pg = await getPage(`/u/${ev3.upload_code}`);
  ok(metaOf(pg.html, 'og:title') === '未過期活動' && /\/og\/[A-Za-z0-9_-]{22}\?v=\d+$/.test(metaOf(pg.html, 'og:image')), '沒有卡片的活動 og:image 用 updated_at 當版本');
  r = await fetch(`${BASE}/og/${ev2.upload_code}`);
  ok(Buffer.from(await r.arrayBuffer()).equals(DEFAULT_PNG), '排程刪除後 /og 回預設圖');
  pg = await getPage(`/u/${ev2.upload_code}`);
  ok(titleOf(pg.html) === '活動照片募集' && !pg.html.includes('過期活動'), '排程刪除後 /u 用通用文字');
}

runStandalone(import.meta.url, coreTests);
