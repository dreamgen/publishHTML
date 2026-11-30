// 多日活動與輪站課程整合測試
import { BASE, SECRET, ok, eq, api, uploadPhoto, createEvent, makeJpeg, sha, runStandalone } from './helpers.mjs';

export async function multiDayTests() {
  const { parseSchedule, segmentOf, parseDayHeader, dateRangeText, derive } = await import('../src/config.js');
  let r;
  console.log('[多日活動：解析（單元）]');
  const segs = parseSchedule('11/20（六）\n09:00-10:00 報到\n10:00-12:00 闖關\n\n11/21（日）\n09:00-10:00 早操\n10:00-11:00 闖關', '2026-11-20');
  eq(segs.map((s) => [s.name, s.title, s.day, s.date]), [
    ['第1天・報到', '報到', 1, '2026-11-20'], ['第1天・闖關', '闖關', 1, '2026-11-20'],
    ['第2天・早操', '早操', 2, '2026-11-21'], ['第2天・闖關', '闖關', 2, '2026-11-21'],
  ], '日期標題分天、名稱加「第N天・」、同名環節各天分開');
  eq(parseSchedule('Day 1\n09:00-10:00 報到\nDay 2\n09:00-10:00 報到', '2026-12-31').map((s) => s.date), ['2026-12-31', '2027-01-01'], 'Day N 依開始日期換算（跨年）');
  eq(parseSchedule('Day 1\n09:00-10:00 報到\n第二天\n09:00-10:00 報到').map((s) => [s.name, s.date]), [['第1天・報到', null], ['第2天・報到', null]], '沒有開始日期時 date=null');
  eq(parseSchedule('09:00-10:00 報到\n11/21\n09:00-10:00 報到', '2026-11-20').map((s) => s.name), ['第1天・報到', '第2天・報到'], '標題前的環節算第 1 天');
  eq(parseSchedule('11/20\n09:00-10:00 報到\n10:00-11:00 闖關').map((s) => [s.name, s.day, s.date]), [['報到', null, null], ['闖關', null, null]], '只有一天時維持單日格式');
  eq(parseSchedule('Day 1\nDay 2\n09:00-10:00 報到\nDay 3\n09:00-10:00 報到').map((s) => s.day), [2, 3], '連續標題沿用最後一個');
  eq(['1.5 公里', '3.2 注意事項', '11-20', '12:00-13:00 午餐'].map((l) => parseDayHeader(l, '2026-11-20')), [null, null, null, null], '不把小數、時段當成日期標題');
  eq(['2026年11月20日 星期五', 'D3 戶外日', '第十二天', '【11/21】'].map((l) => parseDayHeader(l, '2026-11-20')?.date), ['2026-11-20', '2026-11-22', '2026-12-01', '2026-11-21'], '各種日期標題寫法');
  eq([
    segmentOf({ exif_time: '2026-11-21T10:30:00' }, segs), segmentOf({ exif_time: '2026-11-20T10:30:00' }, segs),
    segmentOf({ exif_time: '2026-11-22T10:30:00' }, segs), segmentOf({ segment: '第1天・報到', exif_time: '2026-11-21T10:30:00' }, segs),
  ], ['第2天・闖關', '第1天・闖關', null, '第1天・報到'], '依拍攝日期＋時間分到正確的天；不在活動日 → 未分類；手動選的優先');
  const noDate = parseSchedule('Day 1\n09:00-10:00 報到\nDay 2\n09:00-10:00 早操\n13:00-14:00 午後');
  eq([segmentOf({ exif_time: '2026-11-21T09:30:00' }, noDate), segmentOf({ exif_time: '2026-11-21T13:30:00' }, noDate)], [null, '第2天・午後'], '沒有日期：多天同時段無法判斷，唯一時段仍可判斷');
  eq([dateRangeText({ date: '2026-11-20', end_date: '2026-11-22' }), dateRangeText({ date: '2026-12-31', end_date: '2027-01-02' }), dateRangeText({ date: '2026-11-20', end_date: null })],
    ['2026/11/20–11/22', '2026/12/31–2027/01/02', '2026/11/20'], '日期區間顯示');

  console.log('[多日活動：API]');
  r = await api('POST', '/api/create', { headers: { 'x-create-secret': SECRET }, body: { name: '三天兩夜營', date: '2026-11-20', end_date: '2026-11-18' } });
  ok(r.status === 400, '結束日期早於開始 → 400');
  r = await api('POST', '/api/create', { headers: { 'x-create-secret': SECRET }, body: { name: '三天兩夜營', end_date: '2026-11-22' } });
  ok(r.status === 400, '有結束日期沒有開始日期 → 400');
  const ev = (await api('POST', '/api/create', { headers: { 'x-create-secret': SECRET }, body: { name: '三天兩夜營', date: '2026-11-20', end_date: '2026-11-22' } })).data;
  const id = ev.event_id; const tok = ev.admin_code;
  r = await api('GET', `/api/admin/${id}`, { token: tok });
  eq([r.data.config.basic.date, r.data.config.basic.end_date], ['2026-11-20', '2026-11-22'], '建立時保存結束日期');
  ok(r.data.invite_effective.message.includes('2026/11/20–11/22'), '自動邀請文字顯示日期區間');
  r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { basic: { end_date: '2026-11-19' } } });
  ok(r.status === 400, 'PATCH 結束日期早於開始 → 400');
  r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { basic: { end_date: '2027-03-01' } } });
  ok(r.status === 400, '超過 60 天 → 400');
  r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: {
    groups: ['A隊'], upload: { mode: 'open' },
    schedule_text: 'Day 1\n09:00-10:00 報到\n10:00-12:00 闖關\nDay 2\n09:00-10:00 晨操\n10:00-12:00 闖關\nDay 3\n09:00-10:00 成果發表',
  } });
  eq(r.data.config.segments.map((s) => [s.name, s.date]), [['第1天・報到', '2026-11-20'], ['第1天・闖關', '2026-11-20'], ['第2天・晨操', '2026-11-21'], ['第2天・闖關', '2026-11-21'], ['第3天・成果發表', '2026-11-22']], 'PATCH 流程表依開始日期算出每天日期');
  ok(r.data.config.shots.length === 5 && r.data.config.shots.some((s) => s.segment === '第2天・闖關'), '拍攝清單每天各自一項');
  const up = r.data.config.upload_code;
  for (const [tag, t] of [['d1', '2026-11-20T10:30:00'], ['d2', '2026-11-21T10:30:00'], ['d2b', '2026-11-21T11:00:00'], ['out', '2026-11-25T10:30:00']]) {
    await uploadPhoto(up, { bytes: makeJpeg('multi-' + tag), meta: { exif_time: t, device: 'dev-multiday-000000001' } });
  }
  r = await api('GET', `/api/u/${up}/info`);
  const bs = Object.fromEntries(r.data.progress.by_segment.map((s) => [s.name, s.have]));
  eq([bs['第1天・闖關'], bs['第2天・闖關'], r.data.progress.unclassified], [1, 2, 1], '照片依拍攝日期分到各天（活動外日期 → 未分類）');
  ok(r.data.event.end_date === '2026-11-22' && r.data.segments[2].day === 2 && r.data.segments[2].title === '晨操', '上傳頁 info 帶結束日期與每天分組資料');
  r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { basic: { date: '2026-11-21', end_date: '2026-11-23' } } });
  eq(r.data.config.segments.map((s) => s.date), ['2026-11-21', '2026-11-21', '2026-11-22', '2026-11-22', '2026-11-23'], '改開始日期後 Day N 的日期跟著變');
  r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { basic: { end_date: '2026-11-21' } } });
  ok(r.data.config.basic.end_date === null, '結束日期＝開始日期 → 視為單日');
  const sk = (await api('POST', `/api/admin/${id}/sync-key`, { token: tok })).data.sync_key;
  await api('PATCH', `/api/admin/${id}`, { token: tok, body: { basic: { end_date: '2026-11-23' } } });
  r = await api('GET', `/api/sync/${id}/manifest`, { token: sk });
  ok(r.data.event.end_date === '2026-11-23' && r.data.segments.every((s) => s.day && s.date && s.title), 'manifest 帶結束日期與每天的環節資料');

  const base = { basic: { date: '2026-11-20', end_date: '2026-11-22' }, upload: { mode: 'open', opens_at: null, closes_at: null }, segments: [], deleted_at: null };
  eq([derive(base, Date.parse('2026-11-21T12:00:00Z')).stage, derive(base, Date.parse('2026-11-23T12:00:00Z')).stage], ['open', 'grace'], '多日活動進行中是募集中，最後一天之後才是補傳期');
}

export async function rotationTests() {
  let r;
  console.log('[輪站課程]');
  const ev = await createEvent('輪站營', '2026-11-20');
  const id = ev.event_id; const tok = ev.admin_code; const up = ev.upload_code;
  const G = ['一小隊', '二小隊', '三小隊', '四小隊', '五小隊', '六小隊'];
  const f = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const slots = [0, 1, 2, 3, 4, 5].map((i) => ({ start: f(570 + i * 30), end: f(595 + i * 30) }));
  const stations = ['水火箭', '木工', '科學魔術', '植物拓印', '團隊默契'].map((name) => ({ name, place: '操場' }));
  const rows = G.map((group, g) => ({ group, cells: slots.map((_, t) => { const k = (g + t) % 6; return k < 5 ? k : -1; }) }));
  const rot = { title: '上午輪站', slots, stations, rows, bye_mode: 'free' };
  await api('PATCH', `/api/admin/${id}`, { token: tok, body: { groups: G, upload: { mode: 'open' }, schedule_text: '09:00-09:30 報到\n09:30-12:25 輪站時間\n12:25-13:30 午餐' } });
  const bad = async (patch, name) => { const x = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { rotations: [{ ...rot, ...patch }] } }); ok(x.status === 400, name, x.data); };
  await bad({ stations: [{ name: 'A' }, { name: 'A' }] }, '關卡名稱重複 → 400');
  await bad({ stations: [{ name: '自由活動' }, { name: 'B' }] }, '關卡不能叫自由活動 → 400');
  await bad({ slots: [{ start: '10:00', end: '09:00' }] }, '時段開始晚於結束 → 400');
  await bad({ slots: [{ start: '09:00', end: '10:00' }, { start: '09:30', end: '10:30' }] }, '時段重疊 → 400');
  await bad({ rows: [{ group: '一小隊', cells: [0, 1] }] }, '格數與時段數不符 → 400');
  await bad({ rows: [{ group: '一小隊', cells: [9, 0, 0, 0, 0, 0] }] }, '不存在的關卡索引 → 400');
  r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { rotations: [{ ...rot, rows: [...rows, { group: '外星隊', cells: [0, 0, 0, 0, 0, 0] }] }] } });
  ok(r.status === 200 && r.data.config.rotations[0].rows.length === 6 && r.data.config.rotations[0].id, '儲存輪站表（不存在的小隊列略過、自動給 id）');
  const segs = r.data.config.segments;
  eq(segs.map((s) => [s.name, s.kind || '']), [['報到', ''], ['輪站時間', ''], ['水火箭', 'station'], ['木工', 'station'], ['科學魔術', 'station'], ['植物拓印', 'station'], ['團隊默契', 'station'], ['自由活動', 'free'], ['午餐', '']], '關卡與自由活動展開成環節');
  ok(r.data.config.shots.some((x) => x.segment === '木工' && x.target === 8) && r.data.config.shots.some((x) => x.segment === '自由活動' && x.target === 3), '拍攝清單：每個關卡一項、自由活動 3 張');
  r = await api('GET', `/api/u/${up}/info`);
  ok(r.data.rotations.length === 1 && r.data.rotations[0].free_segment === '自由活動' && r.data.rotations[0].stations[1].segment === '木工', '上傳頁 info 帶輪站表');

  const D = 'dev-rotation-0000000001';
  const shot = async (tag, t, meta) => (await uploadPhoto(up, { bytes: makeJpeg('rot-' + tag), meta: { device: D, exif_time: `2026-11-20T${t}:00`, ...meta } })).hash;
  await shot('a', '10:05', { groups: ['二小隊'] });
  await shot('b', '10:27', { groups: ['二小隊'] });
  await shot('c', '09:35', { groups: ['六小隊'] });
  const hFixed = await shot('d', '10:10', { segment: '木工' });
  await shot('e', '10:10', {});
  await shot('f', '10:10', { groups: ['一小隊', '二小隊'] });
  await shot('g', '09:10', {});
  r = await api('GET', `/api/admin/${id}`, { token: tok });
  const bs = Object.fromEntries(r.data.stats.by_segment.map((x) => [x.name, x.have]));
  eq([bs['科學魔術'], bs['自由活動'], bs['木工'], bs['輪站時間'], bs['報到']], [2, 1, 1, 2, 1], '依小隊＋時段歸到關卡（含換站時間、輪空、無法判斷退回整段環節）');
  const rs = r.data.stats.rotations[0];
  ok(rs.counts[1][2] === 2 && rs.counts[0][1] === 1 && rs.free[5] === 1 && rs.pending === 2, '管理頁輪站熱度表：counts、自由活動、待分關卡', rs);
  const ph = (await api('GET', `/api/admin/${id}/photos`, { token: tok })).data.photos.find((x) => x.hash === hFixed);
  eq(ph.groups, ['一小隊'], '守在某一關：依時段反推小隊並記錄');
  const m = (await api('GET', `/api/sync/${id}/manifest`, { token: (await api('POST', `/api/admin/${id}/sync-key`, { token: tok })).data.sync_key })).data;
  ok(m.rotations.length === 1 && m.rotations[0].rows.length === 6 && m.segments.some((x) => x.kind === 'station'), 'manifest 帶輪站表與關卡環節');

  const hE = sha(makeJpeg('rot-e'));
  r = await api('PATCH', `/api/u/${up}/mine/${hE}`, { headers: { 'x-device': D }, body: { segment: '植物拓印' } });
  eq([r.status, r.data.groups], [200, ['三小隊']], '修改環節為關卡時反推小隊（第 2 段植物拓印＝三小隊）');

  r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { rotations: [{ ...rot, bye_mode: 'skip' }] } });
  ok(!r.data.config.segments.some((x) => x.kind === 'free'), 'bye_mode=skip 時沒有自由活動環節');
  ok(!r.data.stats.by_segment.some((x) => x.name === '自由活動') && r.data.stats.unclassified >= 1, '輪空照片改為未分類');

  r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { groups: G.slice(0, 5) } });
  ok(r.data.config.rotations[0].rows.length === 6 && r.data.stats.rotations[0].groups.length === 5, '刪除小隊後輪站表保留資料，但統計只算現有小隊');
  ok(!r.data.config.segments.some((x) => x.kind === 'free'), '五隊五關沒有輪空');

  await api('PATCH', `/api/admin/${id}`, { token: tok, body: { groups: G, basic: { end_date: '2026-11-21' }, rotations: [{ ...rot, day: 2 }] } });
  r = await api('GET', `/api/admin/${id}`, { token: tok });
  ok(r.data.config.segments.some((x) => x.name === '第2天・水火箭' && x.date === '2026-11-21'), '多日活動的輪站關卡加「第N天・」與日期');
  ok(!r.data.stats.by_segment.some((x) => x.name === '第2天・科學魔術' && x.have > 0), '第 1 天的照片不會歸到第 2 天的輪站');
  r = await api('PATCH', `/api/admin/${id}`, { token: tok, body: { rotations: [] } });
  ok(!r.data.config.segments.some((x) => x.kind), '刪除輪站後關卡環節移除');

  console.log('[輪站課程：時段取自流程表]');
  const ev2 = await createEvent('節次營', '2026-11-20');
  const id2 = ev2.event_id; const tok2 = ev2.admin_code;
  await api('PATCH', `/api/admin/${id2}`, { token: tok2, body: { groups: ['A隊', 'B隊'], upload: { mode: 'open' }, schedule_text: '09:00-09:50 第一節\n10:00-10:50 第二節\n12:00-13:00 午餐' } });
  const linked = { title: '節次輪站', slots: [{ start: '09:00', end: '09:50', seg: '第一節' }, { start: '10:00', end: '10:50', seg: '第二節' }], stations: [{ name: '甲' }, { name: '乙' }], rows: [{ group: 'A隊', cells: [0, 1] }, { group: 'B隊', cells: [1, 0] }] };
  r = await api('PATCH', `/api/admin/${id2}`, { token: tok2, body: { rotations: [linked] } });
  eq(r.data.config.rotations[0].slots.map((x) => x.seg), ['第一節', '第二節'], '保存時段來源（流程表環節）');
  ok(r.data.config.segments.find((x) => x.name === '第一節').rotation_slot === r.data.config.rotations[0].id, '被選用的流程環節標記 rotation_slot');
  ok(!r.data.config.shots.some((x) => x.segment === '第一節') && r.data.config.shots.some((x) => x.segment === '甲'), '被選用的流程環節不另產生拍攝清單，由關卡負責');
  r = await api('PATCH', `/api/admin/${id2}`, { token: tok2, body: { schedule_text: '09:10-10:00 第一節\n10:10-11:00 第二節\n12:00-13:00 午餐' } });
  eq(r.data.config.rotations[0].slots.map((x) => `${x.start}-${x.end}`), ['09:10-10:00', '10:10-11:00'], '改流程表時間，輪站時段跟著更新');
  ok(r.data.config.segments.find((x) => x.name === '甲').start === '09:10', '關卡環節的時間範圍也更新');
  const up2 = ev2.upload_code;
  await uploadPhoto(up2, { bytes: makeJpeg('link-a'), meta: { groups: ['A隊'], exif_time: '2026-11-20T10:30:00' } });
  await uploadPhoto(up2, { bytes: makeJpeg('link-b'), meta: { exif_time: '2026-11-20T10:30:00' } });
  r = await api('GET', `/api/admin/${id2}`, { token: tok2 });
  const b2 = Object.fromEntries(r.data.stats.by_segment.map((x) => [x.name, x.have]));
  eq([b2['乙'], b2['第二節']], [1, 1], '有小隊歸到關卡；沒小隊歸到那一節（收容）');
  r = await api('PATCH', `/api/admin/${id2}`, { token: tok2, body: { schedule_text: '12:00-13:00 午餐' } });
  eq(r.data.config.rotations[0].slots.map((x) => `${x.start}-${x.end}`), ['09:10-10:00', '10:10-11:00'], '流程表刪掉該環節時沿用上次時間');

  console.log('[輪站課程：跨日]');
  const ev3 = (await api('POST', '/api/create', { headers: { 'x-create-secret': SECRET }, body: { name: '兩天營', date: '2026-11-20', end_date: '2026-11-21' } })).data;
  const id3 = ev3.event_id; const tok3 = ev3.admin_code;
  await api('PATCH', `/api/admin/${id3}`, { token: tok3, body: { groups: ['A隊', 'B隊', 'C隊'], upload: { mode: 'open' }, schedule_text: '11/20\n09:00-10:00 報到\n14:00-14:50 下午第一節\n15:00-15:50 下午第二節\n11/21\n09:00-09:50 上午第一節\n10:00-11:00 閉幕' } });
  const cross = {
    title: '兩天輪站',
    slots: [{ start: '14:00', end: '14:50', day: 1, seg: '第1天・下午第一節' }, { start: '15:00', end: '15:50', day: 1, seg: '第1天・下午第二節' }, { start: '09:00', end: '09:50', day: 2, seg: '第2天・上午第一節' }],
    stations: [{ name: '甲' }, { name: '乙' }, { name: '丙' }],
    rows: [{ group: 'A隊', cells: [0, 1, 2] }, { group: 'B隊', cells: [1, 2, 0] }, { group: 'C隊', cells: [2, 0, 1] }],
  };
  r = await api('PATCH', `/api/admin/${id3}`, { token: tok3, body: { rotations: [{ ...cross, slots: [cross.slots[2], cross.slots[0]] }] } });
  ok(r.status === 400, '跨日時段需依日期排列 → 400');
  r = await api('PATCH', `/api/admin/${id3}`, { token: tok3, body: { rotations: [cross] } });
  ok(r.status === 200 && r.data.config.rotations[0].day === null, '跨日輪站：區塊 day 為 null、每段各有 day');
  const st3 = r.data.config.segments.filter((x) => x.kind === 'station');
  eq([st3.map((x) => x.name), st3[0].days, st3[0].date], [['甲', '乙', '丙'], [1, 2], null], '跨日輪站的關卡不加「第N天・」，跨天共用');
  const up3 = ev3.upload_code;
  await uploadPhoto(up3, { bytes: makeJpeg('x-d1'), meta: { groups: ['A隊'], exif_time: '2026-11-20T14:30:00' } });
  await uploadPhoto(up3, { bytes: makeJpeg('x-d2'), meta: { groups: ['A隊'], exif_time: '2026-11-21T09:30:00' } });
  await uploadPhoto(up3, { bytes: makeJpeg('x-d2b'), meta: { groups: ['A隊'], exif_time: '2026-11-21T14:30:00' } });
  r = await api('GET', `/api/admin/${id3}`, { token: tok3 });
  const b3 = Object.fromEntries(r.data.stats.by_segment.map((x) => [x.name, x.have]));
  eq([b3['甲'], b3['丙'], r.data.stats.unclassified], [1, 1, 1], '依拍攝日期找到跨日輪站的那一段');
  ok(r.data.stats.rotations[0].days.join() === '1,2' && r.data.stats.rotations[0].slots[2].date === '2026-11-21', '統計帶每段日期');
  r = await api('GET', `/api/u/${up3}/info`);
  ok(r.data.rotations[0].days.join() === '1,2' && r.data.rotations[0].slots[0].date === '2026-11-20', '上傳頁 info 帶跨日時段');
  r = await api('PATCH', `/api/admin/${id3}`, { token: tok3, body: { rotations: [{ ...cross, slots: cross.slots.map((x) => ({ ...x, day: 2, seg: undefined, start: x.start === '09:00' ? '16:00' : x.start, end: x.end === '09:50' ? '16:50' : x.end })) }] } });
  ok(r.data.config.segments.some((x) => x.name === '第2天・甲'), '全部時段在同一天時，關卡加「第N天・」');
}

export async function multidayRotationTests() {
  await multiDayTests();
  await rotationTests();
}

runStandalone(import.meta.url, multidayRotationTests);
