// 執行：node --test worker/chat-flow.test.mjs（用假的 LINE 與 Firebase，不會連線）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { hintsFor, isStart, parseCount, parseMonths, parseSteps, suggestType } from './chat-flow.js';

const { default: worker, __test } = await import('./worker.js');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const env = { LINE_MESSAGING_TOKEN: 't', LINE_MESSAGING_SECRET: 'sec', FIREBASE_CLIENT_EMAIL: 'a@b', FIREBASE_PRIVATE_KEY: privateKey, ALLOWED_ORIGIN: 'https://x.test' };

let db; let replies; let failGoalsPut = 0; let onGoalsGet = null; let failReply = false; let evNo = 0; let ai = null; let aiCalls = [];
const parts = (u) => new URL(u).pathname.replace(/^\/vow2026\//, '').replace(/\.json$/, '').split('/');
const getIn = (p) => p.reduce((o, k) => (o == null ? null : o[k] ?? null), db);
// 模擬 Firebase：null、空物件、空陣列不會留下
const prune = (v) => {
  if (v === null || typeof v !== 'object') return v;
  const e = Object.entries(v).map(([k, x]) => [k, prune(x)]).filter(([, x]) => x !== null && x !== undefined);
  if (!e.length) return null;
  return Array.isArray(v) ? e.map(([, x]) => x) : Object.fromEntries(e);
};
globalThis.fetch = async (url, o = {}) => {
  if (url.includes('oauth2.googleapis')) return Response.json({ access_token: 'g', expires_in: 3600 });
  if (url.includes('api.line.me')) { if (failReply) { failReply = false; return new Response('{}', { status: 500 }); } replies.push(JSON.parse(o.body)); return Response.json({}); }
  if (url.includes('generativelanguage')) {
    const b = JSON.parse(o.body); aiCalls.push({ body: b, key: o.headers['x-goog-api-key'] });
    if (ai === 'timeout') throw new DOMException('t', 'TimeoutError');
    if (typeof ai === 'number') return Response.json({ error: { message: 'User location is not supported for the API use.' } }, { status: ai });
    const [choice, p] = ai; return Response.json({ answers: { intent: { type: 'choice', choice, probabilities: { [choice]: p }, confidence: p } } });
  }
  const eq = new URL(url).searchParams.get('equalTo');
  if (eq) return Response.json(Object.fromEntries(Object.entries(db.lecturers).filter(([, l]) => l.lineUid === JSON.parse(eq))));
  const p = parts(url); const isGoals = p[2] === 'goals';
  const tag = () => JSON.stringify(getIn(p));
  if (o.method === 'PUT') {
    if (isGoals && failGoalsPut > 0) { failGoalsPut -= 1; return new Response('{}', { status: 500 }); }
    if (o.headers?.['if-match'] && o.headers['if-match'] !== encodeURIComponent(tag())) return new Response('{}', { status: 412 });
    const v = prune(JSON.parse(o.body)); let c = db;
    p.slice(0, -1).forEach((k) => { c = c[k] ??= {}; });
    if (v === null) delete c[p.at(-1)]; else c[p.at(-1)] = v;
    return Response.json(v);
  }
  const res = new Response(tag(), { headers: { ETag: encodeURIComponent(tag()) } });
  if (isGoals && onGoalsGet) { const f = onGoalsGet; onGoalsGet = null; f(); }
  return res;
};
const reset = (goals) => {
  db = { settings: { types: {} }, lecturers: { L1: { id: 'L1', name: '王小明', unit: '先天', status: 'active', lineUid: 'line:U1', ...(goals ? { goals } : {}) } } };
  replies = []; aiCalls = []; ai = null; failGoalsPut = 0; onGoalsGet = null;
};
async function post(ev, e = env) {
  const body = JSON.stringify({ events: [{ replyToken: 'r', source: { type: 'user', userId: 'U1' }, webhookEventId: `e${++evNo}`, ...ev }] });
  const sig = createHmac('sha256', 'sec').update(body).digest('base64');
  const n = replies.length;
  const res = await worker.fetch(new Request('https://w.test/line/webhook', { method: 'POST', body, headers: { 'x-line-signature': sig } }), e);
  assert.equal(res.status, 200);
  const r = replies[n]; if (r) checkLimits(r.messages);
  return r ? JSON.stringify(r.messages) : '';
}
const say = (t, x = {}) => post({ type: 'message', message: { type: 'text', text: t }, ...x });
const tapData = (data) => post({ type: 'postback', postback: { data } });
function actions(msgs, out = []) {
  if (msgs && typeof msgs === 'object') { if (msgs.type && (msgs.data || msgs.uri || msgs.label)) out.push(msgs); Object.values(msgs).forEach((v) => actions(v, out)); }
  return out;
}
const find = (label) => { const a = actions(replies.at(-1).messages).find((x) => x.label?.includes(label)); assert.ok(a, `找不到按鈕 ${label}：${JSON.stringify(replies.at(-1).messages)}`); return a; };
const tap = (label) => tapData(find(label).data);
/** LINE 的長度限制 */
function checkLimits(msgs) {
  assert.ok(msgs.length <= 5);
  msgs.forEach((m) => { if (m.type === 'flex') assert.ok(m.altText && m.altText.length <= 400); assert.ok((m.quickReply?.items.length || 0) <= 13); });
  actions(msgs).forEach((a) => { assert.ok(a.label.length <= 20, a.label); if (a.data) assert.ok(a.data.length <= 300); });
  (function walk(v) { if (v && typeof v === 'object') { if (v.type === 'text') assert.ok(v.text, '空白文字'); Object.values(v).forEach(walk); } }(msgs));
}
const goals = () => db.lecturers.L1.goals;

test('文字解析', () => {
  assert.deepEqual(parseCount('讀一貫道疑問解答 40 篇'), { n: 40, unit: '篇' });
  assert.deepEqual(parseCount('十二堂'), { n: 12, unit: '堂' });
  assert.deepEqual(parseCount('兩百四十次'), { n: 240, unit: '次' });
  assert.deepEqual(parseCount('２４篇'), { n: 24, unit: '篇' });
  assert.deepEqual(parseCount('24'), { n: 24, unit: '次' });
  for (const t of ['讀一貫道疑問解答', '第一堂課', '2026年', '0次', '很多']) assert.equal(parseCount(t), null, t);
  assert.equal(parseMonths('半年'), 6); assert.equal(parseMonths('十二個月'), 12); assert.equal(parseMonths('2'), null);
  assert.deepEqual(parseSteps('1. 蒐集資料\n2. 寫稿\n3. 上台'), ['蒐集資料', '寫稿', '上台']);
  const all = ['COUNT', 'PERIODIC', 'MILESTONE', 'PERCENT', 'QUALITATIVE'];
  assert.equal(suggestType('每月參與班會', all), 'PERIODIC'); assert.equal(suggestType('讀 24 篇', all), 'COUNT');
  assert.equal(suggestType('每月參與班會', ['PERCENT']), 'PERCENT');
  for (const t of ['新增目標', '新增', '我要設定目標', '新增關鍵成果', '填寫愿力']) assert.ok(isStart(t), t);
  for (const t of ['填寫', '回報', '目標', '我的愿力']) assert.ok(!isStart(t), t);
  assert.equal(hintsFor('action', '每週日晚上和同修一起讀，寫心得').length, 0);
  assert.ok(hintsFor('goal', '讀經').length);
});

test('第一次填寫：補充提示、完整存檔', async () => {
  reset();
  assert.match(await say('新增目標'), /今年想在哪方面精進/);
  assert.match(await say('讀經'), /可以再補充/);
  assert.match(await say('能夠自己講解'), /要做到什麼/);
  assert.match(await say('讀疑問解答24篇'), /累積次數（建議）/);
  await tap('累積次數');
  assert.match(await tap('24 篇'), /平常會怎麼做/);
  assert.match(await say('讀一篇'), /多久做一次/);
  assert.match(await tap('這樣就好'), /為什麼想做/);
  assert.match(await tap('跳過'), /最後確認/);
  assert.equal(goals(), undefined, '確認前不可寫入');
  const old = find('確認儲存').data;
  assert.match(await tap('確認儲存'), /已存進愿力表/);
  const [g] = goals(); const [k] = g.krs;
  assert.equal(g.title, '讀經，能夠自己講解');
  assert.deepEqual([k.title, k.type, k.targetValue, k.unitLabel, k.action, k.reason], ['讀疑問解答24篇', 'COUNT', 24, '篇', '讀一篇', '']);
  assert.equal(db.chatDrafts?.U1, undefined);
  const again = find('同目標再加一項').data;
  assert.match(await tapData(old), /已經存好或取消/);
  assert.equal(goals()[0].krs.length, 1);
  assert.match(await tapData(again), /要做到什麼/);
  await say('每月參與研究班會後成全討論'); await say('1'); await say('半年'); await say('跳過'); await say('跳過'); await say('確認');
  assert.equal(goals().length, 1); assert.equal(goals()[0].krs[1].durationMonths, 6);
});

test('已有目標：選數字、里程碑、修改、上一題', async () => {
  reset([{ id: 'G1', title: '舊目標', krs: [{ id: 'K1', title: 'a', type: 'PERCENT', monthlyValues: { 1: 30 } }] }]);
  assert.match(await say('新增目標'), /要放在哪個/);
  assert.match(await say('9'), /請回覆 1～1/);
  assert.match(await say('1'), /目標：舊目標/);
  await say('準備一個新講題並正式上台');
  assert.match(await say('隨便'), /請點選其中一種/);
  await tap('階段里程碑');
  assert.match(await say('只有一個'), /目前看到 1 個/);
  await say('蒐集、寫稿、上台');
  assert.match(await say('上一題'), /會分成哪幾個階段/);
  await say('蒐集、寫稿、試講、上台');
  await tap('跳過'); await tap('跳過');
  await tap('我要修改'); await tap('目標');
  await tap('建立新的目標');
  assert.match(await say('能夠落實講台實務'), /最後確認/);
  await tap('我要修改'); await tap('衡量方式'); await tap('心得自評');
  assert.match(JSON.stringify(replies.at(-1)), /最後確認/);
  await tap('我要修改'); await tap('衡量方式'); await tap('累積次數');
  assert.match(await say('上一題'), /怎麼看進度/);
  assert.match(await say('上一題'), /心得自評/); assert.match(JSON.stringify(replies.at(-1)), /最後確認/);
  await tap('確認儲存');
  assert.deepEqual(goals().map((g) => g.title), ['舊目標', '能夠落實講台實務']);
  assert.equal(goals()[1].krs[0].targetValue, 5);
  assert.deepEqual(goals()[0].krs[0].monthlyValues, { 1: 30 });
});

async function toConfirm() { await say('新增目標'); await say('能夠思考道義問題'); await say('讀完一本書並完成筆記'); await tap('百分比'); await tap('跳過'); await tap('跳過'); }

test('存檔失敗保留草稿；同時有人改資料不會被蓋掉', async () => {
  reset(); await toConfirm();
  failGoalsPut = 1;
  assert.match(await tap('確認儲存'), /沒有存成功/);
  onGoalsGet = () => { db.lecturers.L1.goals = [{ id: 'GW', title: '網頁剛存的', krs: [{ id: 'KW', title: 'x' }] }]; };
  assert.match(await tap('確認儲存'), /已存進/);
  assert.deepEqual(goals().map((g) => g.title), ['網頁剛存的', '能夠思考道義問題']);
});

test('中途：重送、舊按鈕、選單、閒置、取消、過長', async () => {
  reset(); await say('新增目標');
  const ev = { type: 'message', message: { type: 'text', text: '能夠思考道義問題' }, webhookEventId: 'dup' };
  await post(ev); assert.equal(await post(ev), ''); assert.equal(db.chatDrafts.U1.step, 'krTitle');
  const stale = find('取消填寫').data;
  assert.match(await say('字'.repeat(61)), /縮短到 60 字/);
  await say('讀完一本書並完成筆記');
  assert.match(await tapData(stale), /前面題目的按鈕/);
  assert.match(await say('回報'), /本月回報/); assert.equal(db.chatDrafts.U1.step, 'type');
  assert.match(await say('新增目標'), /要接著填嗎/);
  assert.match(await tap('接著填'), /怎麼看進度/);
  db.chatDrafts.U1.updatedAt -= 13 * 3600e3;
  assert.match(await say('大家早安'), /要接著填嗎/);
  assert.match(await say('繼續'), /怎麼看進度/);
  assert.match(await say('取消'), /已取消/); assert.equal(goals(), undefined);
  assert.match(await say('哈囉'), /需要什麼幫忙/);
});

test('安全：群組、未綁定、停用、無簽章密鑰、換綁', async () => {
  reset();
  assert.match(await say('新增目標', { source: { type: 'group', groupId: 'g', userId: 'U1' } }), /1 對 1/);
  assert.match(await say('新增目標', { source: { type: 'user', userId: 'U2' } }), /請先綁定/);
  const { LINE_MESSAGING_SECRET, ...noSec } = env;
  assert.match(JSON.stringify((await post({ type: 'message', message: { type: 'text', text: '新增目標' } }, noSec))), /尚未啟用/);
  await toConfirm(); db.lecturers.L1.lineUid = 'line:U9';
  assert.match(await tap('確認儲存'), /請先綁定/); assert.equal(goals(), undefined);
  reset(); db.lecturers.L1.status = 'disabled'; assert.match(await say('新增目標'), /停用/);
});

test('傳綁定碼：一鍵綁定、找不到、已被使用、一般文字不誤判', async () => {
  reset(); const e2 = { ...env, LIFF_ID: '123-abc' };
  const send = (x, u = 'U5') => post({ type: 'message', message: { type: 'text', text: x }, source: { type: 'user', userId: u } }, e2);
  db.lecturers.L2 = { id: 'L2', name: '陳老師', unit: '天仁', bindCode: 'V7K2P' };
  for (const x of ['V7K2P', 'vow-v7k2p', 'Ｖ７Ｋ２Ｐ', '綁定碼：V7K2P']) assert.match(await send(x), /liff\.line\.me\/123-abc\?bind=V7K2P/, x);
  assert.doesNotMatch(await send('V7K2P'), /陳老師/);
  assert.match(await send('V9999'), /找不到綁定碼/);
  assert.match(await send('綁定'), /請先綁定/);
  assert.match(await send('video'), /需要什麼幫忙/);
  assert.match(await send('hello'), /需要什麼幫忙/);
  assert.match(await send('V7K2P', 'U1'), /已完成綁定/);
  db.lecturers.L2.lineUid = 'line:U8'; assert.match(await send('V7K2P'), /其他 LINE 帳號/);
  assert.match(await send('回報', 'U1'), /liff\.line\.me\/123-abc\?tab=/);
});

test('跨年：回報停在 12 月，提醒不催新年度的月份', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 2, 4) });
  reset([{ id: 'G1', title: 'g', krs: [{ id: 'K1', title: 'a', type: 'PERCENT' }] }]);
  assert.match(await say('回報'), /本月回報 · 12 月/);
  t.mock.timers.setTime(Date.UTC(2026, 11, 28)); assert.match(await say('回報'), /本月回報 · 12 月/);
  t.mock.timers.setTime(Date.UTC(2026, 10, 30, 17)); assert.match(await say('回報'), /本月回報 · 12 月/); // 台北已是 12/1
  const st = { deadlineMode: 'next', deadlineDay: 5 };
  const at = (y, m, day, rule, year) => __test.ruleTargetMonth({ active: true, hour: 19, ...rule }, st, { y, m, day, hour: 19 }, year);
  assert.equal(at(2026, 12, 25, { day: 25 }, 2026), 12);
  assert.equal(at(2027, 1, 25, { day: 25 }, 2026), null);
  assert.equal(at(2027, 1, 25, { day: 25 }, 2027), 1);
  assert.equal(at(2027, 1, 4, { day: 'deadline-1' }, 2026), 12);
  assert.equal(at(2027, 1, 4, { day: 'deadline-1' }, 2027), null);
  assert.equal(at(2027, 2, 4, { day: 'deadline-1' }, 2027), 1);
  assert.equal(at(2027, 1, 1, { day: 'quarter' }, 2026), 12);
  assert.equal(at(2027, 4, 1, { day: 'quarter' }, 2026), null);
  assert.equal(at(2026, 10, 1, { day: 'quarter' }, 2026), 10);
});

test('跨年：1/4 自動提醒推的是 12 月、截止日 1/5', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 4, 11) }); // 台北 19:00
  reset([{ id: 'G1', title: 'g', krs: [{ id: 'K1', title: 'a', type: 'PERCENT' }] }]);
  db.settings.deadlineDay = 5; db.settings.deadlineMode = 'next';
  db.settings.line = { greeting: '{姓名}', body: '{月份} 截止 {截止日}' };
  db.reminderRules = { r1: { name: 'a', day: 25, hour: 19, target: 'pending', kind: 'reminder', active: true }, r2: { name: 'b', day: 'deadline-1', hour: 19, target: 'pending', kind: 'reminder', active: true } };
  const jobs = []; await worker.scheduled({}, env, { waitUntil: (p) => jobs.push(p) }); await Promise.all(jobs);
  assert.equal(replies.length, 1);
  assert.match(JSON.stringify(replies[0].messages), /12 月 截止 1\/5/);
  t.mock.timers.setTime(Date.UTC(2027, 0, 25, 11));
  await worker.scheduled({}, env, { waitUntil: (p) => jobs.push(p) }); await Promise.all(jobs);
  assert.equal(replies.length, 1);
});

test('修改資料：逐題申請、一句話申請、合併、撤回、併發安全', async () => {
  reset(); db.settings.units = [{ name: '先天', active: true }, { name: '天仁' }, { name: '瑞周天達' }, { name: '瑞周天定' }, { name: '舊單位', active: false }];
  const req = () => db.lecturers.L1.profileReq;
  let r = await say('修改資料'); assert.match(r, /要修改哪一項/);
  r = await tap('單位'); assert.match(r, /現在是：先天/); assert.match(r, /1\. 天仁/); assert.doesNotMatch(r, /舊單位|\. 先天/);
  assert.match(await say('瑞周'), /2 個相近的單位/); assert.match(await say('先天'), /找不到|已經是/);
  assert.match(await say('天達'), /先天 → 瑞周天達/); assert.equal(req(), undefined);
  await tap('還要改別的'); await tap('姓名'); assert.match(await say('王小明'), /已經是/); assert.match(await say('王大明講師'), /王小明 → 王大明/);
  assert.match(await tap('送出申請'), /已送給管理員/);
  assert.equal(req().name, '王大明'); assert.equal(req().unit, '瑞周天達'); assert.equal(db.lecturers.L1.name, '王小明', '不可直接改名冊'); assert.equal(db.profileDrafts?.U1, undefined);
  assert.match(await say('修改資料'), /已經送出修改申請/);
  assert.match(await say('我想把單位改成天仁，謝謝'), /先天 → 天仁/); await say('送出'); assert.equal(req().unit, '天仁'); assert.equal(req().name, '王大明');
  await say('修改資料'); await tap('撤回申請'); assert.equal(req(), undefined);
  assert.match(await say('我的名字打錯了，應該是王曉明'), /王小明 → 王曉明/); await say('取消'); assert.equal(req(), undefined);
  assert.match(await say('換電話'), /新的電話/); assert.match(await say('123'), /完整的電話/); assert.match(await say('0912-345-678'), /0912345678/);
  assert.match(await say('回報'), /本月回報/); assert.equal(db.profileDrafts?.U1, undefined);
  assert.match(await say('你好'), /需要什麼幫忙/);
});

test('修改資料：不干擾填目標；群組、未綁定、無密鑰', async () => {
  reset(); db.settings.units = [{ name: '先天' }, { name: '天仁' }];
  await say('新增目標'); await say('能夠協助單位更換講師資料'); assert.equal(db.chatDrafts.U1.goal, '能夠協助單位更換講師資料');
  assert.match(await say('修改單位'), /現在是：先天/); await say('1'); assert.match(await tap('送出申請'), /傳「繼續」/);
  assert.match(await say('讀完一本書並完成筆記'), /怎麼看進度/); assert.equal(db.chatDrafts.U1.krTitle, '讀完一本書並完成筆記');
  assert.match(await say('修改資料', { source: { type: 'group', groupId: 'g', userId: 'U1' } }), /1 對 1/);
  assert.match(await say('修改資料', { source: { type: 'user', userId: 'U7' } }), /請先綁定/);
  const { LINE_MESSAGING_SECRET, ...noSec } = env;
  assert.match(await post({ type: 'message', message: { type: 'text', text: '修改資料' } }, noSec), /尚未啟用/);
});

test('處理結果：下次對話先回報一次，再照常回答；不推播', async () => {
  reset(); const L = db.lecturers.L1; const first = () => replies.at(-1).messages[0].text || '';
  L.profileResult = { ok: true, at: 1, changes: ['單位：先天 → 天仁'] };
  assert.equal(replies.length, 0);
  assert.doesNotMatch(await say('回報', { source: { type: 'group', groupId: 'g', userId: 'U1' } }), /處理好了/); assert.ok(L.profileResult);
  await say('哈囉', { source: { type: 'user', userId: 'U2' } }); assert.ok(L.profileResult);
  failReply = true; await say('回報'); assert.ok(L.profileResult, '沒送到要保留');
  assert.match(await say('回報'), /本月回報/); assert.match(first(), /處理好了。\n單位：先天 → 天仁/); assert.ok(replies.at(-1).replyToken && !replies.at(-1).to);
  assert.equal(L.profileResult, undefined); await say('回報'); assert.doesNotMatch(first(), /處理好了/);
  L.profileResult = { ok: false, at: 2, reason: '名字與簽名不同', changes: ['姓名改為：王大明'] };
  assert.match(await say('新增目標'), /哪方面精進/); assert.match(first(), /沒有通過.*\n姓名改為：王大明\n原因：名字與簽名不同/);
  L.profileResult = { ok: true, at: 3 }; await tapData(find('取消填寫').data); assert.match(first(), /處理好了/); assert.match(JSON.stringify(replies.at(-1)), /已取消/);
});

/* ---------------- 意圖判斷（假的模型回應） ---------------- */
const aiEnv = { ...env, GEMINI_API_KEY: 'k', INTENT_MODE: 'on' };
const quiet = (t) => { t.mock.method(console, 'log', () => {}); t.mock.method(console, 'warn', () => {}); };
const sayAi = (t, r, e = aiEnv) => { ai = r; return post({ type: 'message', message: { type: 'text', text: t } }, e); };
const tapAi = (label) => post({ type: 'postback', postback: { data: find(label).data } }, aiEnv);
const draft = () => db.chatDrafts?.U1;

test('意圖：關閉或沒有金鑰時完全不呼叫', async () => {
  for (const e of [env, { ...aiEnv, INTENT_MODE: 'off' }, { ...env, INTENT_MODE: 'on' }]) {
    reset();
    assert.match(await sayAi('我想多加一項目標', ['add_goal', 0.99], e), /需要什麼幫忙/);
    assert.equal(aiCalls.length, 0);
  }
});

test('意圖：試跑會呼叫但回覆不變；記錄不含講師文字', async (t) => {
  const lines = []; t.mock.method(console, 'log', (x) => lines.push(x));
  reset();
  assert.match(await sayAi('我想多加一項目標', ['add_goal', 0.99], { ...aiEnv, INTENT_MODE: 'shadow' }), /需要什麼幫忙/);
  assert.equal(aiCalls.length, 1);
  assert.match(lines[0], /add_goal/); assert.doesNotMatch(lines[0], /多加|U1/);
});

test('意圖：平時把握高直接給卡片、中等先問、低給選單', async (t) => {
  quiet(t); reset();
  assert.match(await sayAi('我想多加一項目標', ['add_goal', 0.95]), /今年想在哪方面精進/);
  reset(); assert.match(await sayAi('我要改我的目標', ['edit_goal', 0.95]), /修改我寫的內容/);
  assert.match(await sayAi('我搬到天仁了', ['profile', 0.9]), /要修改哪一項/);
  reset(); assert.match(await sayAi('印象中我有填過', ['stars', 0.6]), /您是想要「看我的星級」嗎/);
  assert.equal(find('看我的星級').text, '星級');
  assert.match(await sayAi('嗯嗯那個', ['print', 0.3]), /沒聽懂這句/);
  assert.match(await sayAi('感恩喔', ['thanks', 0.95]), /收到，感謝您/);
  const n = aiCalls.length;
  for (const k of ['回報', '星級', '呈表', '怎麼用', '修改目標', '新增目標']) await sayAi(k, ['other', 1]);
  assert.equal(aiCalls.length, n, '明確關鍵字不該呼叫');
});

test('意圖：逾時、地區錯誤、格式不對都退回原規則', async (t) => {
  quiet(t);
  for (const bad of ['timeout', 400, 500, ['不存在的選項', 0.9]]) {
    reset(); assert.match(await sayAi('謝謝，我的進度很慢', bad), /回報/);
    ai = null; await sayAi('新增目標', null);
    assert.match(await sayAi('對道義問題能夠思考', bad), /第 2 題/);
    assert.equal(draft().goal, '對道義問題能夠思考');
  }
});

test('意圖：號碼與信箱不送出，太長不送出；群組不呼叫', async (t) => {
  quiet(t); reset();
  await sayAi('請打 0912-345-678 或 a.b@c.com 給我', ['other', 0.9]);
  assert.doesNotMatch(JSON.stringify(aiCalls), /345|c\.com|王小明|U1/);
  const n = aiCalls.length;
  await sayAi('長'.repeat(121), ['other', 0.9]);
  ai = ['other', 0.9]; await post({ type: 'message', message: { type: 'text', text: '大家好呀' }, source: { type: 'group', groupId: 'G', userId: 'U1' } }, aiEnv);
  assert.equal(aiCalls.length, n);
});

test('意圖：填寫中說的話不會被當成答案', async (t) => {
  quiet(t); reset(); await sayAi('新增目標', null); await sayAi('對道義問題能夠思考', ['answer', 0.97]);
  assert.match(await sayAi('我不太懂這題要寫什麼', ['help', 0.95]), /疑問解答 24 篇[\s\S]*第 2 題/);
  assert.equal(draft().krTitle, undefined);
  // 沒把握：先問；按「是」才記下
  assert.match(await sayAi('慢慢來', ['later', 0.6]), /這句是這一題的答案嗎/);
  assert.equal(draft().krTitle, undefined);
  await tapAi('是，這是答案'); assert.equal(draft().krTitle, '慢慢來');
  // 不想填：一定再確認，不直接刪
  assert.match(await sayAi('算了不想弄了', ['cancel', 0.99]), /要放棄這次填寫嗎/); assert.ok(draft());
  await tapAi('放棄'); assert.equal(draft(), undefined);
});

test('意圖：晚點再填 → 之後的閒聊不當答案，傳「繼續」接回', async (t) => {
  quiet(t); reset(); await sayAi('新增目標', null); await sayAi('對道義問題能夠思考', ['answer', 0.97]);
  assert.match(await sayAi('等一下再填', ['later', 0.95]), /傳「繼續」/);
  assert.match(await sayAi('今天天氣好', ['thanks', 0.9]), /收到，感謝您[\s\S]*還沒填完/);
  assert.equal(draft().krTitle, undefined);
  assert.match(await sayAi('繼續', null), /第 2 題/);
  await sayAi('讀疑問解答 24 篇', ['answer', 0.98]); assert.equal(draft().krTitle, '讀疑問解答 24 篇');
});

test('意圖：改前面的題目，改好回到原本那一題', async (t) => {
  quiet(t); reset(); await sayAi('新增目標', null); await sayAi('對道義問題能夠思考', ['answer', 0.97]); await sayAi('讀疑問解答 24 篇', ['answer', 0.97]);
  await tapAi('累積次數'); await tapAi('24 篇'); assert.equal(draft().step, 'action');
  await sayAi('我想改前面的目標', ['edit', 0.95]); await tapAi('目標');
  assert.equal(draft().step, 'goal');
  await sayAi('能夠帶領班員一起研究道義', ['answer', 0.97]);
  assert.equal(draft().step, 'action'); assert.equal(draft().goal, '能夠帶領班員一起研究道義');
  // 改衡量方式改到一半退回：原本的保留
  await sayAi('衡量方式選錯了', ['edit', 0.95]); await tapAi('衡量方式'); await tapAi('階段里程碑'); assert.equal(draft().step, 'detail');
  await tapAi('上一題'); await tapAi('上一題'); assert.equal(draft().step, 'action'); assert.equal(draft().type, 'COUNT');
  // 改成需要細項的衡量方式，填完回來
  await sayAi('衡量方式選錯了', ['edit', 0.95]); await tapAi('衡量方式'); await tapAi('週期達成'); await tapAi('6 個月');
  assert.equal(draft().step, 'action');
  await sayAi('每週日晚上和同修讀一篇，寫心得', ['answer', 0.97]); await tapAi('跳過'); assert.equal(draft().step, 'confirm');
  // 確認頁：模型不能代替本人儲存
  assert.match(await sayAi('看起來沒問題了', ['answer', 0.99]), /確認儲存/); assert.equal(goals(), undefined);
  await tapAi('確認儲存'); assert.equal(goals()[0].krs[0].durationMonths, 6);
});

test('意圖：補充提示時說「差不多了」就往下；修改資料途中不呼叫', async (t) => {
  quiet(t); reset(); await sayAi('新增目標', null); await sayAi('讀書', ['answer', 0.97]); assert.equal(draft().sup, true);
  await sayAi('差不多這樣了', ['done', 0.9]); assert.equal(draft().step, 'krTitle'); assert.equal(draft().goal, '讀書');
  reset(); await sayAi('改名字', null); const n = aiCalls.length;
  await sayAi('陳大同', ['other', 0.9]); assert.equal(aiCalls.length, n, '姓名不該送出');
});

test('歡迎與說明：引導直接對話；示範句沒有模型也能用；語音訊息有回應', async (t) => {
  quiet(t); reset();
  const follow = (e) => post({ type: 'follow' }, e);
  assert.match(await follow(aiEnv), /直接在這裡跟我說[\s\S]*我想新增一個目標/);
  assert.match(await follow(env), /直接傳「回報」兩個字/);
  const help = await sayAi('怎麼用', 'timeout');
  assert.match(help, /想做什麼，直接跟我說/);
  const says = actions(replies.at(-1).messages[0].contents).filter((a) => a.type === 'message').map((a) => a.text);
  assert.equal(says.length, 6);
  const want = [/今年想在哪方面精進/, /記錄|回報/, /達成|星/, /修改我寫的內容/, /正確的單位是哪一個|單位/, /母堂呈表/];
  for (const [i, s] of says.entries()) { reset(); const r = await sayAi(s, 'timeout'); assert.match(r, want[i], s); assert.doesNotMatch(r, /想做什麼，直接跟我說/, s); assert.equal(aiCalls.length, 0, s); }
  reset(); assert.match(await sayAi('嗯嗯那個', ['other', 0.9]), /沒聽懂這句/);
  assert.match(await sayAi('我不會用', ['help', 0.95]), /想做什麼，直接跟我說/);
  assert.match(await sayAi('新增目標', null), /想休息就說「晚點再填」/);
  assert.match(await post({ type: 'message', message: { type: 'audio', id: '1' } }, aiEnv), /聽不懂語音訊息/);
  reset(); db.lecturers = {}; assert.match(await follow(aiEnv), /綁定好以後/);
});
