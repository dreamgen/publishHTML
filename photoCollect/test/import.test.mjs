// 貼共用連結匯入（Google 相簿／雲端硬碟）整合測試
import http from 'node:http';
import { BASE, SECRET, ok, eq, api, createEvent, makeJpeg, sha, runStandalone } from './helpers.mjs';

export async function importTests() {
  const { classifyUrl, parseAlbumHtml, normalizeVideoMime } = await import('../src/importer.js');
  console.log('[連結匯入]');
  eq(normalizeVideoMime('video/mp4'), 'video/mp4', 'normalizeVideoMime: mp4');
  eq(normalizeVideoMime('video/quicktime; codecs="avc1"'), 'video/quicktime', 'normalizeVideoMime: mov 帶參數');
  eq(normalizeVideoMime('video/x-m4v', 'clip.m4v'), 'video/mp4', 'normalizeVideoMime: x-m4v → video/mp4');
  eq(normalizeVideoMime('video/x-quicktime'), 'video/quicktime', 'normalizeVideoMime: x-quicktime → video/quicktime');
  eq(normalizeVideoMime('video/x-matroska', 'clip.mp4'), 'video/mp4', 'normalizeVideoMime: video/* 依副檔名');
  eq(normalizeVideoMime('image/jpeg', 'a.mp4'), '', 'normalizeVideoMime: image/* → 空字串');
  eq(classifyUrl('https://photos.app.goo.gl/AbCdEf123')?.source, 'gphotos', '短網址 → Google 相簿');
  eq(classifyUrl('https://photos.google.com/share/AF1QipX?key=abc')?.source, 'gphotos', 'share 網址 → Google 相簿');
  eq(classifyUrl('https://photos.google.com/photo/AF1QipX'), null, '個人相片網址（非分享）→ 不支援');
  eq(classifyUrl('https://drive.google.com/drive/folders/1AbCdEfGhIjK?usp=sharing&resourcekey=0-xyz'), { source: 'gdrive', kind: 'folder', id: '1AbCdEfGhIjK', rk: '0-xyz' }, '雲端硬碟資料夾（含 resourcekey）');
  eq(classifyUrl('https://drive.google.com/drive/u/1/folders/1AbCdEfGhIjK')?.kind, 'folder', '雲端硬碟資料夾（/u/1/）');
  eq(classifyUrl('https://drive.google.com/file/d/1ZyXwVuTsRqP/view?usp=drive_link')?.kind, 'file', '雲端硬碟單檔');
  eq(classifyUrl('https://drive.google.com/open?id=1ZyXwVuTsRqP')?.kind, 'unknown', 'open?id= 舊格式');
  eq(classifyUrl('http://photos.app.goo.gl/x'), null, '非 https → 拒絕');
  eq(classifyUrl('https://evil.example.com/share/x'), null, '非 Google 網域 → 拒絕');

  const T0 = Date.UTC(2026, 10, 20, 1, 30, 0);
  const lh = (k) => `https://lh3.googleusercontent.com/pw/${k}`;
  const item = (uid, k, t, video) => [uid, [lh(k), 4000, 3000], t, 'x', null, t + 1000, ...(video ? [{ 76647426: [[1]] }] : [{}])];
  const page1 = [null, [item('U1', 'K1', T0), item('U2', 'K2', T0 + 600000), item('UV', 'KV', T0, true)], 'TOKEN2', ['ALB1', '營隊精選']];
  const albumHtml = `<html><head><meta property="og:title" content="營隊精選 · 2026年11月20日"><link rel="canonical" href="https://photos.google.com/share/ALB1?key=KEY1"></head><body>`
    + `<script nonce="n">AF_initDataCallback({key: 'ds:0', hash: '1', data:[1,"a]b\\"c"], sideChannel: {}});</script>`
    + `<script nonce="n">AF_initDataCallback({key: 'ds:1', hash: '2', data:${JSON.stringify(page1)}, sideChannel: {}});</script></body></html>`;

  const pa = parseAlbumHtml(albumHtml, 'https://photos.google.com/share/ALB1?key=KEY1');
  ok(pa.albumId === 'ALB1' && pa.key === 'KEY1' && pa.token === 'TOKEN2' && pa.title === '營隊精選' && pa.items.length === 3 && pa.items[2].isVideo && pa.items[0].base === lh('K1'), '解析相簿頁：id、key、續頁 token、標題、影片標記');
  let threw = null;
  try { parseAlbumHtml('<html>nothing</html>', 'https://photos.google.com/share/x'); } catch (e) { threw = e.code; }
  eq(threw, 'album_parse_failed', '格式不符 → album_parse_failed');

  const page2 = JSON.stringify([null, [item('U3', 'K3', T0 + 1200000), item('U1', 'K1', T0)], null]);
  const batchBody = `)]}'\n\n[["wrb.fr","snAcKc",${JSON.stringify(page2)},null,null,null,"generic"]]\n`;
  const imgFor = (k) => makeJpeg('import-' + k);
  const stats = { batch: 0, media: 0, lh3: [], keys: new Set(), rk: [] };
  const driveFiles = {
    FOLDER0001: { id: 'FOLDER0001', name: '攝影組上傳', mimeType: 'application/vnd.google-apps.folder' },
    SUBFOLD001: { id: 'SUBFOLD001', name: '第二天', mimeType: 'application/vnd.google-apps.folder' },
    VIDFOLD001: { id: 'VIDFOLD001', name: '只有影片', mimeType: 'application/vnd.google-apps.folder' },
    FILE000001: { id: 'FILE000001', name: 'DSC_0001.JPG', mimeType: 'image/jpeg', size: '1200', imageMediaMetadata: { time: '2026:11:20 10:15:00', width: 6000, height: 4000 }, thumbnailLink: 'https://lh3.googleusercontent.com/pw/DTHUMB1=s220' },
    FILE000002: { id: 'FILE000002', name: 'DSC_0002.JPG', mimeType: 'image/jpeg', size: String(80 * 1024 * 1024), imageMediaMetadata: { time: '2026:11:20 10:20:00' } },
    FILE000003: { id: 'FILE000003', name: 'IMG_9.JPG', mimeType: 'image/jpeg', size: '900', resourceKey: '0-sub' },
    VIDFILE001: { id: 'VIDFILE001', name: 'CLIP_1.MP4', mimeType: 'video/mp4', size: '2048' },
    PRIVATE001: null,
  };
  const children = {
    FOLDER0001: ['FILE000001', 'FILE000002', 'SUBFOLD001', 'VIDFILE001'],
    SUBFOLD001: ['FILE000003'],
    VIDFOLD001: ['VIDFILE001'],
  };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, type, body, h = {}) => { res.writeHead(code, { 'content-type': type, ...h }); res.end(body); };
    const p = u.pathname;
    if (p === '/photos.app.goo.gl/SHORT1') {
      if (u.searchParams.get('_imcp') !== '1') return send(200, 'text/html', '<html>interstitial</html>');
      return send(302, 'text/html', '', { location: 'https://photos.google.com/share/ALB1?key=KEY1' });
    }
    if (p === '/photos.app.goo.gl/EVIL1') return send(302, 'text/html', '', { location: 'https://accounts.google.com/ServiceLogin' });
    if (p === '/photos.google.com/share/ALB1') return send(200, 'text/html; charset=utf-8', albumHtml);
    if (p === '/photos.google.com/share/GONE') return send(404, 'text/html', 'no');
    if (p === '/photos.google.com/_/PhotosUi/data/batchexecute') {
      stats.batch++;
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => {
        const f = JSON.parse(new URLSearchParams(b).get('f.req'));
        const args = JSON.parse(f[0][0][1]);
        if (args[0] !== 'ALB1' || args[1] !== 'TOKEN2' || args[3] !== 'KEY1') return send(400, 'text/plain', 'bad');
        send(200, 'application/json', batchBody);
      });
      return;
    }
    if (p.startsWith('/lh3.googleusercontent.com/pw/')) {
      const [k, size] = p.slice('/lh3.googleusercontent.com/pw/'.length).split('=');
      stats.lh3.push(`${k}=${size}`);
      if (k === 'KGONE') return send(403, 'text/html', 'no');
      return send(200, 'image/jpeg', /^(w320|s320)/.test(size || '') ? makeJpeg('thumb-' + k) : imgFor(k));
    }
    if (p.startsWith('/www.googleapis.com/drive/v3/files')) {
      stats.keys.add(u.searchParams.get('key'));
      if (req.headers['x-goog-drive-resource-keys']) stats.rk.push(req.headers['x-goog-drive-resource-keys']);
      const id = p.split('/')[5];
      if (!id) {
        const pid = /'([^']+)' in parents/.exec(u.searchParams.get('q') || '')[1];
        const files = (children[pid] || []).map((x) => driveFiles[x]).concat(pid === 'FOLDER0001' ? [{ id: 'PDF0000001', name: 'x.pdf', mimeType: 'application/pdf' }] : []);
        return send(200, 'application/json', JSON.stringify({ files }));
      }
      if (!(id in driveFiles) || !driveFiles[id]) return send(404, 'application/json', '{"error":{"code":404}}');
      if (u.searchParams.get('alt') === 'media') { stats.media++; return send(200, 'image/jpeg', imgFor('drive-' + id)); }
      return send(200, 'application/json', JSON.stringify(driveFiles[id]));
    }
    if (p === '/drive.google.com/thumbnail') {
      const sz = u.searchParams.get('sz');
      return send(200, 'image/jpeg', sz === 'w320' ? makeJpeg('dthumb-' + u.searchParams.get('id')) : imgFor('drive-big-' + u.searchParams.get('id')));
    }
    send(404, 'text/plain', 'not found');
  });
  await new Promise((r) => srv.listen(8799, '127.0.0.1', r));
  try {
    const ev = await createEvent('匯入營', '2026-11-20');
    const tok = ev.admin_code; const up = ev.upload_code; const id = ev.event_id;
    await api('PATCH', `/api/admin/${id}`, { token: tok, body: { groups: ['一小隊', '二小隊'], upload: { mode: 'open' }, schedule_text: '09:00-10:00 開幕\n10:00-12:00 闖關' } });
    let r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://example.com/x' } });
    ok(r.status === 400 && r.data.error === 'bad_source', '非 Google 連結 → 400 bad_source', r.data);
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://photos.app.goo.gl/EVIL1' } });
    ok(r.status === 422 && r.data.error === 'album_not_public', '短網址轉到登入頁 → 422 album_not_public', r.data);
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://photos.google.com/share/GONE?key=z' } });
    ok(r.status === 404 && r.data.error === 'album_not_found', '相簿不存在 → 404', r.data);

    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://photos.app.goo.gl/SHORT1' } });
    ok(r.status === 200 && r.data.source === 'gphotos' && r.data.title === '營隊精選' && r.data.count === 3 && /^[0-9a-f]{16}$/.test(r.data.aid), '相簿短網址 → 清單（續頁合併、影片略過、重複 uid 去掉）', r.data);
    eq(r.data.items.map((x) => [x.uid, x.taken, x.have]), [['gp:U1', '2026-11-20T09:30:00', false], ['gp:U2', '2026-11-20T09:40:00', false], ['gp:U3', '2026-11-20T09:50:00', false]], '拍攝時間換成台灣時間');
    ok(stats.batch === 1 && r.data.daily_left === 1500, '有續頁 token 才呼叫 batchexecute；每日額度 1500');
    const aid = r.data.aid;
    let t = await fetch(`${BASE}/api/u/${up}/import/thumb/${aid}/gp:U2`);
    ok(t.status === 200 && Buffer.from(await t.arrayBuffer()).equals(makeJpeg('thumb-K2')), '縮圖代理（=w320-h320）');
    t = await fetch(`${BASE}/api/u/${up}/import/thumb/${aid}/gp:NOPE`);
    ok(t.status === 404, '清單外的 uid 縮圖 → 404');
    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid, uid: 'gp:NOPE' } });
    ok(r.status === 404, '清單外的 uid 匯入 → 404（不能拿來代抓任意網址）');
    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid: '0123456789abcdef', uid: 'gp:U1' } });
    ok(r.status === 410 && r.data.error === 'list_expired', '不存在的匯入代碼 → 410');

    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid, uid: 'gp:U1', uploader: '阿明', device: 'dev-import-1', groups: ['一小隊'] } });
    ok(r.status === 201 && r.data.hash === sha(imgFor('K1')) && r.data.duplicate === false, '匯入一張（預設長邊 2560）', r.data);
    ok(stats.lh3.includes('K1=w2560-h2560') && stats.lh3.includes('K1=w320-h320'), '取 2560 主圖＋320 縮圖');
    const h1 = r.data.hash;
    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid, uid: 'gp:U2', original: true, device: 'dev-import-1' } });
    ok(r.status === 201 && stats.lh3.includes('K2=d'), '勾原圖 → =d');
    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid, uid: 'gp:U1', device: 'dev-import-1' } });
    ok(r.status === 200 && r.data.duplicate === true && r.data.hash === h1, '同一張再匯入 → duplicate（依來源 uid）');
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://photos.app.goo.gl/SHORT1' } });
    eq(r.data.items.map((x) => x.have), [true, true, false], '重新貼同一連結：已匯入的標 have');
    const sk = (await api('POST', `/api/admin/${id}/sync-key`, { token: tok })).data.sync_key;
    r = await api('GET', `/api/sync/${id}/manifest`, { token: sk });
    const ph = r.status === 200 ? (r.data.photos || []).find((x) => x.hash === h1) : null;
    ok(ph && ph.uploader === '阿明' && ph.exif_time === '2026-11-20T09:30:00' && JSON.stringify(ph.groups) === '["一小隊"]', '同步清單含匯入的照片（上傳者、拍攝時間、小隊）', ph || r.data);

    await api('PATCH', `/api/admin/${id}`, { token: tok, body: { upload: { import_daily: 2 } } });
    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid, uid: 'gp:U3', device: 'dev-import-1' } });
    ok(r.status === 429 && r.data.error === 'import_daily_limit', '超過每日匯入上限 → 429', r.data);
    r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { upload: { import_daily: 'x' } } });
    ok(r.status === 400, 'import_daily 格式錯 → 400');
    await api('PATCH', `/api/admin/${id}`, { token: tok, body: { upload: { import_daily: 1500, import_enabled: false } } });
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://photos.app.goo.gl/SHORT1' } });
    ok(r.status === 403 && r.data.error === 'import_disabled', '主辦關閉連結匯入 → 403');
    r = await api('GET', `/api/u/${up}/info`);
    ok(r.data.import === false, 'info 回報 import=false');
    await api('PATCH', `/api/admin/${id}`, { token: tok, body: { upload: { import_enabled: true } } });
    r = await api('GET', `/api/u/${up}/info`);
    ok(r.data.import === true && r.data.import_drive === true, 'info 回報 import=true、雲端硬碟可用');

    const gdCheck = await api('GET', `/api/admin/${id}/gdrive`, { token: tok });
    if (gdCheck.data && gdCheck.data.connected) {
      await api('POST', `/api/admin/${id}/gdrive/disconnect`, { token: tok, headers: { 'x-create-secret': SECRET } });
    }
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://drive.google.com/drive/folders/PRIVATE001' } });
    ok(r.status === 422 && r.data.error === 'drive_not_public', '非公開資料夾 → 422 drive_not_public', r.data);
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://drive.google.com/drive/folders/FOLDER0001?usp=sharing' } });
    ok(r.status === 200 && r.data.source === 'gdrive' && r.data.title === '攝影組上傳' && r.data.count === 3 && r.data.skipped_videos === 1 && r.data.video_reason === 'gdrive_not_connected', '雲端硬碟資料夾（含一層子資料夾、略過 PDF 與未連結時略過影片）', r.data);
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://drive.google.com/drive/folders/VIDFOLD001' } });
    ok(r.status === 503 && r.data.error === 'gdrive_not_connected', '全站影片雲端硬碟未連結：純影片資料夾 → 503 gdrive_not_connected', r.data);
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://drive.google.com/file/d/VIDFILE001/view' } });
    ok(r.status === 503 && r.data.error === 'gdrive_not_connected', '全站影片雲端硬碟未連結：單檔影片 → 503 gdrive_not_connected', r.data);
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://drive.google.com/drive/folders/FOLDER0001?usp=sharing' } });
    eq(r.data.items.map((x) => [x.uid, x.taken]), [['gd:FILE000001', '2026-11-20T10:15:00'], ['gd:FILE000002', '2026-11-20T10:20:00'], ['gd:FILE000003', '']], '依拍攝時間排序、EXIF 時間轉 ISO');
    ok([...stats.keys].every((k) => k === 'local-test-key'), 'Drive API 帶伺服器端金鑰');
    const daid = r.data.aid;
    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid: daid, uid: 'gd:FILE000001', device: 'dev-import-1' } });
    ok(r.status === 201 && r.data.hash === sha(imgFor('drive-FILE000001')) && stats.media === 1, '小檔 → 下載原檔（alt=media）', r.data);
    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid: daid, uid: 'gd:FILE000002', device: 'dev-import-1' } });
    ok(r.status === 201 && r.data.hash === sha(imgFor('drive-big-FILE000002')) && stats.media === 1, '超過大小上限 → 改取 2560 預覽', r.data);
    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid: daid, uid: 'gd:FILE000003', device: 'dev-import-1' } });
    ok(r.status === 201 && stats.rk.some((x) => x.includes('FILE000003/0-sub')), '子資料夾檔案帶 resourceKey 標頭', stats.rk);
    r = await api('POST', `/api/u/${up}/import/list`, { body: { url: 'https://drive.google.com/file/d/FILE000001/view' } });
    ok(r.status === 200 && r.data.count === 1 && r.data.items[0].have === true, '雲端硬碟單檔連結、已匯入標 have');

    await api('PATCH', `/api/admin/${id}`, { token: tok, body: { upload: { mode: 'closed' } } });
    r = await api('POST', `/api/u/${up}/import/photo`, { body: { aid: daid, uid: 'gd:FILE000001' } });
    ok(r.status === 403, '關閉上傳後不能匯入');
  } finally {
    srv.close();
  }
}

runStandalone(import.meta.url, importTests);
