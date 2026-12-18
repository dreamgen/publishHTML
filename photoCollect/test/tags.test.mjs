// 集合式標籤、平衡規則、急徵、主辦者批次補標
//   tags-unit：直接呼叫 src/tags.js（不需要 wrangler）
//   tags：端對端（需要 BASE_URL 的 wrangler dev）
import { ok, eq, api, uploadPhoto, createEvent, makeJpeg, runStandalone } from './helpers.mjs';

export async function tagsUnitTests() {
  const T = await import('../src/tags.js');
  console.log('[標籤：設定驗證]');
  const cfg = { groups: ['A班', 'B班', 'C班'], segments: [] };
  T.ensureTagFields(cfg);
  eq([cfg.tag_sets, cfg.group_rule.show, cfg.urgent], [[], 'opt', []], '舊活動補上預設值');
  cfg.tag_sets = T.normalizeTagSets([
    { name: '教室', values: ['甲', '乙', '丙'], balance: { mode: 'min', min: 3 }, map: { from: 'segment', pairs: { 甲教室: 'v1', 乙教室: 'v2', 不存在: 'zz' } } },
    { name: '主題', values: [{ label: '第一關' }, { label: '第二關' }, { label: '第三關' }], balance: { mode: 'even' }, cross: { with: 'grp', min: 2 } },
    { name: '景別', show: 'req', values: ['全景', '中景', '特寫'], balance: { mode: 'ratio', targets: { v1: 30, v2: 40, v3: 30 } } },
  ], cfg);
  eq(cfg.tag_sets.map((s) => s.id), ['s1', 's2', 's3'], '新集合自動編 id');
  eq(cfg.tag_sets[0].values.map((v) => v.id), ['v1', 'v2', 'v3'], '新選項自動編 id');
  eq(cfg.tag_sets[0].map, { from: 'segment', pairs: { 甲教室: 'v1', 乙教室: 'v2' } }, '連動規則丟掉不存在的值');
  eq(cfg.tag_sets[1].cross, { with: 'grp', min: 2 }, '交叉保底參照小隊');
  eq([cfg.tag_sets[2].show, cfg.tag_sets[0].show], ['req', 'opt'], '顯示方式預設選填');
  const again = T.normalizeTagSets([{ ...cfg.tag_sets[0], values: [{ id: 'v2', label: '乙' }, { label: '丁' }] }], cfg);
  eq(again[0].values, [{ id: 'v2', label: '乙' }, { id: 'v1', label: '丁' }], '保留既有 id，新選項補上未用的 id');
  let err = '';
  try { T.normalizeTagSets([{ name: 'X', values: ['a', 'b'], balance: { mode: 'ratio', targets: { v1: 50, v2: 40 } } }], cfg); } catch (e) { err = e.message; }
  ok(err.includes('100'), '指定比例合計不是 100 → 400');
  err = '';
  try { T.normalizeTagSets([{ name: '小隊', values: ['a'] }], cfg); } catch (e) { err = e.message; }
  ok(err.includes('重複'), '集合名稱不能與小隊相同');
  err = '';
  try { T.normalizeTagSets([{ name: 'X', values: ['a', 'a'] }], cfg); } catch (e) { err = e.message; }
  ok(err.includes('重複'), '選項不能重複');
  eq(T.normalizeUrgent(['s:s1:v1', 's:s1:v1', 'land']), ['s:s1:v1', 'land'], 'urgent 去重');
  eq(T.normalizeAutoRules({ landscape_min: 70, uploader_max: 'x' }), { landscape_min: 70, uploader_max: null }, 'auto_rules 驗證');
  // 小隊改名後指定比例對不上：退回均衡，不丟錯
  const c2 = { groups: ['A', 'B'], tag_sets: [] };
  T.ensureTagFields(c2);
  c2.group_rule = T.normalizeGroupRule({ balance: { mode: 'ratio', targets: { A: 50, B: 50 } } }, c2);
  c2.groups = ['A', 'C'];
  T.reconcileTagRules(c2);
  eq(c2.group_rule.balance.mode, 'even', '小隊變動後比例失效 → 退回均衡');

  console.log('[標籤：照片上的標籤]');
  eq(T.encodeTags({ s1: ['v1'], s2: ['v2', 'v3'], bad: [] }), 's1=v1;s2=v2.v3', 'encodeTags');
  eq(T.decodeTags('s1=v1;s2=v2.v3;壞=x;s9='), { s1: ['v1'], s2: ['v2', 'v3'] }, 'decodeTags 忽略壞資料');
  eq(T.cleanPhotoTags({ s1: ['v1', 'v2'], s3: 'v2', s9: ['v1'], s2: ['zz'] }, cfg), { s1: ['v1'], s3: ['v2'] }, '單選只留一個、不存在的丟掉');
  eq(T.cleanFreeTags(['# 笑容', '笑容', '很長很長很長很長很長很長的標籤'], cfg), ['笑容', '很長很長很長很長很長很長'], '一般標籤去 # 去重、截斷');
  eq(T.cleanFreeTags(['亂寫'], { free_tags: { list: ['笑容'], allow_custom: false } }), [], '不允許自訂時只收清單內的');

  console.log('[標籤：實際採用的標籤]');
  cfg.tag_sets[1].map = { from: 's1', pairs: { v1: 'v1', v2: 'v2', v3: 'v3' } };
  const segOf = (p) => p.segment;
  const p = { hash: 'h1', groups: ['A班'], tags: { s3: ['v2'] }, ftags: ['笑容'], segment: '甲教室' };
  let e = T.effectiveOf(p, cfg, {}, segOf);
  eq([e.sets, e.src], [{ s1: ['v1'], s2: ['v1'], s3: ['v2'] }, { s1: 'auto', s2: 'auto', s3: 'user' }], '環節 → 教室 → 主題 連動推論');
  e = T.effectiveOf(p, cfg, { h1: { t: { s1: ['v3'], s3: ['v1'] }, g: ['C班'], f: [] } }, segOf);
  eq([e.sets, e.src.s1, e.groups, e.free], [{ s1: ['v3'], s2: ['v3'], s3: ['v1'] }, 'admin', ['C班'], []], '主辦者補標優先，連動跟著補標結果');
  eq(T.labelTags(cfg, e.sets), { 教室: ['丙'], 主題: ['第三關'], 景別: ['全景'] }, 'labelTags 給 MV Studio 用名稱');

  console.log('[標籤：平衡與缺口]');
  cfg.group_rule = T.normalizeGroupRule({ balance: { mode: 'even', tol: 20 } }, cfg);
  cfg.auto_rules = { landscape_min: 70, uploader_max: 40 };
  const photos = [];
  for (let i = 0; i < 30; i++) {
    photos.push({
      hash: String(i).padStart(64, '0'), groups: [['A班', 'B班', 'C班'][i < 20 ? i % 2 : 2]], tags: i < 10 ? { s3: ['v2'] } : {},
      w: i < 25 ? 400 : 300, h: i < 25 ? 300 : 400, device: i < 20 ? 'd1' : 'd2', uploader: i < 20 ? '小美' : '阿哲', segment: i % 2 ? '甲教室' : '乙教室',
    });
  }
  photos.push({ hash: 'vid', media: 'video', groups: ['C班'], tags: {}, segment: '甲教室' });
  const r = T.balanceReport(cfg, photos, {}, segOf);
  eq(r.total, 30, '影片不計入平衡');
  const dim = (id) => r.dims.find((d) => d.id === id);
  eq(dim('grp').values.map((v) => [v.label, v.count, v.state]), [['A班', 10, 'ok'], ['B班', 10, 'ok'], ['C班', 10, 'ok']], '小隊均衡');
  eq(dim('s1').values.map((v) => v.state), ['ok', 'ok', 'low'], '教室保底：丙 0 張不足');
  eq(dim('s3').values.map((v) => v.state), ['low', 'over', 'low'], '景別指定比例：中景超出、其他不足');
  ok(r.gaps.every((g, i) => i === 0 || r.gaps[i - 1].size >= g.size), '缺口依大小排序');
  ok(r.gaps.some((g) => g.key === 'x:s2=v3|grp=A班' && g.need === '缺 2 張'), '交叉保底空格');
  ok(r.gaps.some((g) => g.key === 'dev:d1' && g.need === '請其他人多拍'), '單一拍攝者超過上限');
  ok(!r.gaps.some((g) => g.key === 'land'), '橫幅 83％ ≥ 70％ 不列缺口');
  eq(r.crosses[0].counts.map((row) => row.join(',')), ['0,10,5', '10,0,5', '0,0,0'], '交叉矩陣計數（第一關＝甲教室＝奇數張）');
  ok(r.rules.total > 0 && r.rules.ok < r.rules.total, '達標規則數');

  console.log('[標籤：急徵]');
  cfg.urgent = ['s:s3:v1', 'x:s2=v3|grp=C班', 'g:A班', 's:s9:v1'];
  const r2 = T.balanceReport(cfg, photos, {}, segOf);
  eq(r2.urgent.map((u) => [u.key, !!u.gap]), [['s:s3:v1', true], ['x:s2=v3|grp=C班', true], ['g:A班', false], ['s:s9:v1', false]], '報告標示哪些急徵已補齊');
  ok(r2.gaps.find((g) => g.key === 's:s3:v1').urgent === true, '缺口清單標示急徵中');
  const pub = T.urgentPublic(cfg, r2);
  eq(pub.map((u) => [u.key, u.set || null, u.value || null]), [['s:s3:v1', 's3', 'v1'], ['x:s2=v3|grp=C班', null, null]], '上傳頁只收未補齊的急徵；集合值帶 set/value');
  eq(pub[1].label, '第三關 × C班', '交叉急徵顯示名稱');
  eq(T.keyLabel(cfg, 'g:A班'), '小隊：A班', '補齊後仍能顯示名稱');
  const tp = T.tagsPublic({ ...cfg, tag_sets: [...cfg.tag_sets, { id: 's4', name: '隱藏', values: [{ id: 'v1', label: 'x' }], show: 'hide', balance: { mode: 'none' } }] });
  eq(tp.tag_sets.map((s) => [s.id, s.show]), [['s1', 'opt'], ['s2', 'opt'], ['s3', 'req'], ['s4', 'hide']], '公開設定也帶隱藏集合（急徵時要能顯示）');
  ok(!('balance' in tp.tag_sets[0]), '公開設定不帶平衡規則');

  console.log('[標籤：批次新增解析]');
  const { parseBatchLabels } = await import('../public/assets/admin-tags.js');
  eq(
    parseBatchLabels(' 北區, 中區，南區 , , ', { existing: ['東區'], maxCount: 20, maxLen: 12 }),
    { added: ['北區', '中區', '南區'], duplicates: [], overflow: [], truncated: 0 },
    '支援半形與全形逗號分隔並忽略空白項目',
  );
  eq(
    parseBatchLabels('選項二, 甲, 乙, 甲', { existing: ['選項二'], maxCount: 20, maxLen: 12 }),
    { added: ['甲', '乙'], duplicates: ['選項二', '甲'], overflow: [], truncated: 0 },
    '自動略過與既有項目或同批次重複的標籤',
  );
  eq(
    parseBatchLabels('A, B, C', { existing: ['1', '2'], maxCount: 4, maxLen: 12 }),
    { added: ['A', 'B'], duplicates: [], overflow: ['C'], truncated: 0 },
    '達上限時僅加入至上限並回傳 overflow',
  );
  eq(
    parseBatchLabels('X', { existing: ['1', '2'], maxCount: 2, maxLen: 12 }),
    { added: [], duplicates: [], overflow: ['X'], truncated: 0 },
    '已達上限時不再新增',
  );
  eq(
    parseBatchLabels('一二三四五六七八九十甲乙丙丁, 😀😀😀😀😀😀😀😀😀😀😀😀😀', { maxCount: 20, maxLen: 12 }),
    { added: ['一二三四五六七八九十甲乙', '😀😀😀😀😀😀😀😀😀😀😀😀'], duplicates: [], overflow: [], truncated: 2 },
    '單筆超過 12 字（含 emoji）依碼點截斷並計入 truncated',
  );
  eq(
    parseBatchLabels('甲;乙=丙|丁', { maxCount: 20, maxLen: 12 }),
    { added: ['甲 乙 丙 丁'], duplicates: [], overflow: [], truncated: 0 },
    '清理不合法字元（;=|）與後端 cleanLabel 一致',
  );
  eq(
    parseBatchLabels('#笑容, # 感動, 笑容', { maxCount: 30, maxLen: 12, stripHash: true }),
    { added: ['笑容', '感動'], duplicates: ['笑容'], overflow: [], truncated: 0 },
    '一般標籤支援移除前導 # 並去重',
  );
  eq(
    parseBatchLabels(' , ， , ', { maxCount: 20, maxLen: 12 }),
    { added: [], duplicates: [], overflow: [], truncated: 0 },
    '純空白或僅逗號輸入不新增任何項目',
  );
}

export async function tagsTests() {
  console.log('[標籤：端對端]');
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const ev = await createEvent('標籤測試', today);
  const id = ev.event_id;
  const AK = ev.admin_code;
  const code = ev.upload_code;
  let r = await api('PATCH', `/api/admin/${id}`, {
    token: AK,
    body: {
      groups: ['A班', 'B班', 'C班'],
      schedule_text: '09:00-10:00 甲教室\n10:00-11:00 乙教室\n11:00-12:00 丙教室',
      upload: { mode: 'open' },
      tag_sets: [
        { name: '教室', values: ['甲', '乙', '丙'], balance: { mode: 'min', min: 2 }, map: { from: 'segment', pairs: { 甲教室: 'v1', 乙教室: 'v2', 丙教室: 'v3' } } },
        { name: '景別', show: 'opt', values: ['全景', '中景', '特寫'], balance: { mode: 'ratio', targets: { v1: 30, v2: 40, v3: 30 } } },
      ],
      group_rule: { label: '班級', show: 'req', balance: { mode: 'even' } },
      free_tags: { list: ['笑容', '感動'], allow_custom: false },
    },
  });
  eq(r.status, 200, 'PATCH 標籤設定 200');
  eq(r.data.config.tag_sets.map((s) => s.name), ['教室', '景別'], '設定已儲存');
  eq(r.data.config.group_rule.label, '班級', '小隊改稱班級');
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { tag_sets: [{ name: 'X', values: ['a', 'b'], balance: { mode: 'ratio', targets: { v1: 10 } } }] } });
  eq(r.status, 400, '比例合計錯誤 400');

  // 上傳：帶集合標籤與一般標籤
  const up = async (tag, meta) => uploadPhoto(code, { bytes: makeJpeg(`tags-${id}-${tag}`), meta: { device: 'devtags0000000001', uploader: '測試', ...meta } });
  const a = await up('a', { groups: ['A班'], tags: { s2: ['v1'], s9: ['v1'] }, ftags: ['笑容', '亂寫'], exif_time: `${today}T09:30:00` });
  eq(a.status, 201, '上傳帶標籤 201');
  const b = await up('b', { groups: ['B班'], exif_time: `${today}T10:30:00` });
  const c = await up('c', { groups: ['B班'], tags: { s2: 'v2' }, exif_time: `${today}T10:40:00` });
  void c;

  r = await api('GET', `/api/admin/${id}`, { token: AK });
  const bal = r.data.stats.balance;
  ok(bal && bal.total === 3, '管理頁統計含平衡報告');
  const rec = r.data.stats.recent.find((x) => x.hash === a.hash);
  eq([rec.tags, rec.tag_src, rec.ftags], [{ s1: ['v1'], s2: ['v1'] }, { s1: 'auto', s2: 'user' }, ['笑容']], '照片：上傳者標籤＋環節推論教室；不在清單的一般標籤被丟掉');
  ok(bal.gaps.some((g) => g.key === 's:s1:v3'), '缺口：教室丙');
  ok(bal.gaps.some((g) => g.key === 'g:C班'), '缺口：C班');

  // 主辦者批次補標
  r = await api('POST', `/api/admin/${id}/tags`, { token: AK, body: { hashes: [b.hash, 'f'.repeat(64)], set: { id: 's2', values: ['v3'] }, groups: ['C班'], ftags: { add: ['感動'] } } });
  eq([r.status, r.data.updated, r.data.skipped], [200, 1, 1], '批次補標：不存在的照片略過');
  r = await api('GET', `/api/admin/${id}/photos`, { token: AK });
  const pb = r.data.photos.find((x) => x.hash === b.hash);
  eq([pb.tags.s2, pb.tag_src.s2, pb.groups, pb.ftags], [['v3'], 'admin', ['C班'], ['感動']], '補標優先於上傳者');
  r = await api('POST', `/api/admin/${id}/tags`, { token: AK, body: { hashes: [b.hash], set: { id: 's2', values: [] }, groups: null } });
  r = await api('GET', `/api/admin/${id}/photos`, { token: AK });
  const pb2 = r.data.photos.find((x) => x.hash === b.hash);
  eq([pb2.tags.s2 || null, pb2.groups, pb2.ftags], [null, ['B班'], ['感動']], '清除集合與小隊補標，回到上傳者的值');
  r = await api('POST', `/api/admin/${id}/tags`, { token: AK, body: { hashes: [b.hash], set: { id: 's2', values: ['zz'] } } });
  eq(r.status, 400, '補標不存在的選項 400');
  r = await api('POST', `/api/admin/${id}/tags`, { token: code, body: { hashes: [b.hash], reset: true } });
  ok(r.status === 401 || r.status === 403, '補標需要管理權限');

  // 急徵：只送給上傳頁、未補齊的
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { urgent: ['s:s2:v3', 's:s1:v2', 'g:C班'] } });
  eq(r.data.config.urgent, ['s:s2:v3', 's:s1:v2', 'g:C班'], '儲存急徵');
  r = await api('GET', `/api/u/${code}/info`);
  eq(r.status, 200, '上傳頁 info');
  eq(r.data.group_rule, { label: '班級', show: 'req' }, '上傳頁拿到班級的顯示方式');
  eq(r.data.tag_sets.map((s) => [s.id, s.show]), [['s1', 'opt'], ['s2', 'opt']], '上傳頁拿到集合');
  ok(!('balance' in r.data.tag_sets[0]), '上傳頁不拿平衡規則');
  eq(r.data.free_tags, { list: ['笑容', '感動'], allow_custom: false }, '上傳頁拿到一般標籤');
  const keys = r.data.urgent.map((u) => u.key);
  ok(keys.includes('s:s2:v3') && keys.includes('g:C班') && !keys.includes('s:s1:v2'), '急徵：已補齊的（教室乙 2 張 ≥ 保底 2）不送');
  ok(r.data.urgent.find((u) => u.key === 's:s2:v3').set === 's2', '集合值急徵帶 set');

  // 我上傳的照片：部分更新集合標籤
  r = await api('PATCH', `/api/u/${code}/mine/${a.hash}`, { headers: { 'x-device': 'devtags0000000001', origin: 'http://localhost:8787' }, body: { tags: { s1: ['v3'] }, ftags: ['感動'] } });
  eq(r.status, 200, 'mine PATCH tags');
  eq([r.data.tags, r.data.ftags], [{ s2: ['v1'], s1: ['v3'] }, ['感動']], 'tags 部分更新：保留沒送的集合');
  r = await api('PATCH', `/api/u/${code}/mine/${a.hash}`, { headers: { 'x-device': 'devtags0000000001' }, body: { tags: { s2: [] } } });
  eq(r.data.tags, { s1: ['v3'] }, '空陣列清除該集合');
  r = await api('GET', `/api/u/${code}/mine`, { headers: { 'x-device': 'devtags0000000001' } });
  ok(r.data.tag_sets && r.data.photos.find((x) => x.hash === a.hash).tags.s1[0] === 'v3', '我上傳的照片帶標籤與設定');

  // 同步給 MV Studio
  r = await api('POST', `/api/admin/${id}/sync-key`, { token: AK });
  const SK = r.data.sync_key;
  r = await api('GET', `/api/sync/${id}/manifest`, { token: SK });
  eq(r.status, 200, 'manifest 200');
  const ma = r.data.photos.find((x) => x.hash === a.hash);
  eq([ma.tags, ma.free_tags], [{ 教室: ['丙'] }, ['感動']], 'manifest 帶標籤名稱');
  ok(Array.isArray(r.data.tag_sets) && r.data.tag_sets[1].balance.mode === 'ratio' && r.data.group_rule.label === '班級', 'manifest 帶集合與平衡規則');
  const mb = r.data.photos.find((x) => x.hash === b.hash);
  eq(mb.free_tags, ['感動'], 'manifest 含主辦者補標');

  // 刪除集合後，照片上殘留的 id 不影響
  r = await api('PATCH', `/api/admin/${id}`, { token: AK, body: { tag_sets: [r.data.tag_sets[1]] } });
  eq(r.status, 200, '刪除一個集合');
  r = await api('GET', `/api/admin/${id}/photos`, { token: AK });
  eq(r.data.photos.find((x) => x.hash === a.hash).tags, {}, '殘留標籤被忽略');
}

await runStandalone(import.meta.url, async () => { await tagsUnitTests(); await tagsTests(); });
