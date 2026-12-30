// 執行：node --test worker/team.test.mjs（用假的 LINE 與 Firebase，不會連線）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync } from 'node:crypto';

const { default: worker, __test } = await import('./worker.js');
const [HOME, TEAM] = globalThis.VOW_TEAMS;
const UP = TEAM.id.toUpperCase();
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const env = { LINE_MESSAGING_TOKEN: 'home', LINE_MESSAGING_SECRET: 'hs', [`LINE_MESSAGING_TOKEN_${UP}`]: 'mid', [`LINE_MESSAGING_SECRET_${UP}`]: 'ms', FIREBASE_API_KEY: 'k', FIREBASE_CLIENT_EMAIL: 'a', FIREBASE_PRIVATE_KEY: privateKey, ALLOWED_ORIGIN: 'https://x.test', LIFF_ID: 'L-1' };
const lec = (id, title) => ({ id, name: id, unit: '甲', status: 'active', bindCode: `V${id}`, lineUid: `line:${id}`, goals: [{ id: 'g', title: 'g', krs: [{ id: 'k', title, type: 'COUNT', targetValue: 5 }] }] });
let db; let sent; let calls;
const at = (p, o = db) => p.split('/').filter(Boolean).reduce((x, k) => (x == null ? null : x[k] ?? null), o);
const put = (p, v) => { const a = p.split('/').filter(Boolean); let o = db; a.slice(0, -1).forEach((k) => { o = o[k] ??= {}; }); o[a.at(-1)] = v; };
globalThis.fetch = async (url, o = {}) => {
  calls += 1;
  if (url.includes('oauth2.googleapis')) return Response.json({ access_token: 'g', expires_in: 3600 });
  if (url.includes('identitytoolkit')) return Response.json({ users: [{ localId: JSON.parse(o.body).idToken }] });
  if (url.includes('api.line.me')) { sent.push({ token: o.headers.Authorization, ...JSON.parse(o.body) }); return Response.json({}); }
  const u = new URL(url); const p = decodeURIComponent(u.pathname).replace(/\.json$/, '');
  if (o.method === 'PUT') {
    if (o.headers?.['if-match'] === 'null_etag' && at(p) !== null) return new Response('{}', { status: 412 });
    put(p, JSON.parse(o.body)); return Response.json({});
  }
  const eq = u.searchParams.get('equalTo');
  return Response.json(eq ? Object.fromEntries(Object.entries(at(p) || {}).filter(([, l]) => l.lineUid === JSON.parse(eq))) : at(p));
};
test.beforeEach(() => {
  sent = []; calls = 0;
  db = { [HOME.root]: { settings: { bootstrapped: true }, admins: { 'line:S': { role: 'sys', status: 'active' }, 'line:U': { role: 'unit', status: 'active' } }, lecturers: { A: lec('A', '學院成果') } }, [TEAM.root]: { lecturers: { A: lec('A', '中級成果') } } };
});
const hook = async (path, secret, e = env) => {
  const body = JSON.stringify({ events: [{ type: 'message', replyToken: 'r', webhookEventId: 'e', source: { type: 'user', userId: 'A' }, message: { type: 'text', text: '回報' } }] });
  return (await worker.fetch(new Request(`https://w.test${path}`, { method: 'POST', body, headers: { 'x-line-signature': createHmac('sha256', secret).update(body).digest('base64') } }), e)).status;
};
const api = async (path, uid, body) => {
  const r = await worker.fetch(new Request(`https://w.test${path}`, { method: 'POST', headers: { Origin: env.ALLOWED_ORIGIN, Authorization: uid ? `Bearer ${uid}` : '' }, body: JSON.stringify(body) }), env);
  return [r.status, await r.json()];
};

test('兩個機器人各用自己的金鑰與資料', async () => {
  assert.equal(await hook('/line/webhook', 'hs'), 200);
  assert.equal(sent[0].token, 'Bearer home'); assert.match(JSON.stringify(sent[0]), /學院成果/); assert.match(JSON.stringify(sent[0]), new RegExp(`team=${HOME.id}`));
  assert.equal(await hook(`/line/webhook/${TEAM.id}`, 'ms'), 200);
  assert.equal(sent[1].token, 'Bearer mid'); assert.match(JSON.stringify(sent[1]), /中級成果/); assert.match(JSON.stringify(sent[1]), new RegExp(`team=${TEAM.id}`));
});
test('金鑰不對、沒設定、團隊不存在都不處理', async () => {
  assert.equal(await hook(`/line/webhook/${TEAM.id}`, 'hs'), 401);
  assert.equal(await hook(`/line/webhook/${TEAM.id}`, 'ms', { ...env, [`LINE_MESSAGING_SECRET_${UP}`]: undefined }), 503);
  assert.equal(await hook('/line/webhook/nope', 'hs'), 404);
  assert.equal(sent.length, 0);
});
test('綁定碼查詢要登入，只回姓名與單位', async () => {
  assert.equal((await api('/bind/lookup', '', { code: 'VA' }))[0], 401);
  assert.deepEqual((await api('/bind/lookup', 'line:Z', { code: 'vow-va' }))[1], { found: { id: 'A', name: 'A', unit: '甲', lineUid: true } });
});
test('建立團隊：只有原團隊系統管理員，且不覆蓋', async () => {
  const body = { team: TEAM.id, units: ['一班'], name: '管理' };
  assert.equal((await api('/team/create', 'line:U', body))[0], 403);
  assert.equal((await api('/team/create', 'line:S', body))[0], 409);
  delete db[TEAM.root];
  assert.equal((await api('/team/create', 'line:S', body))[0], 200);
  assert.equal(db[TEAM.root].admins['line:S'].role, 'sys');
});
test('年度結轉：只有該團隊系統管理員，且不覆蓋', async () => {
  const data = { settings: {}, admins: { 'line:S': {} }, lecturers: { A: {} } };
  assert.equal((await api('/team/rollover', 'line:U', { data }))[0], 403);
  const [st, r] = await api('/team/rollover', 'line:S', { data });
  assert.equal(st, 200); assert.ok(db[r.root].lecturers.A);
  assert.equal((await api('/team/rollover', 'line:S', { data }))[0], 409);
});
test('自動提醒分批：全部送到、不重複，每次連線少於 50', async () => {
  const Real = Date; const y = HOME.year;
  db[HOME.root].reminderRules = { r1: { name: '提醒', day: 25, hour: 19, target: 'pending', kind: 'reminder', active: true } };
  for (let i = 0; i < 99; i++) db[HOME.root].lecturers[`Q${i}`] = lec(`Q${i}`, 'x');
  try {
    for (const mm of ['00', '05', '10', '15', '20']) {
      const iso = `${y}-12-25T11:${mm}:00Z`;
      globalThis.Date = class extends Real { constructor(...x) { if (x.length) super(...x); else super(iso); } static now() { return Real.parse(iso); } };
      calls = 0; await __test.runAllSchedules(env); assert.ok(calls < 50, String(calls));
    }
  } finally { globalThis.Date = Real; }
  assert.equal(sent.length, 100); assert.equal(new Set(sent.map((s) => s.to)).size, 100);
});
test('不分單位的團隊：機器人不提單位；分單位的團隊照舊', async () => {
  const say = async (team, text) => {
    const [path, secret] = team === HOME ? ['/line/webhook', 'hs'] : [`/line/webhook/${team.id}`, 'ms'];
    db[team.root].settings = { units: [{ name: '甲' }, { name: '乙' }] };
    const body = JSON.stringify({ events: [{ type: 'message', replyToken: 'r', webhookEventId: String(Math.random()), source: { type: 'user', userId: 'A' }, message: { type: 'text', text } }] });
    sent = [];
    await worker.fetch(new Request(`https://w.test${path}`, { method: 'POST', body, headers: { 'x-line-signature': createHmac('sha256', secret).update(body).digest('base64') } }), env);
    return JSON.stringify(sent[0]);
  };
  assert.ok(TEAM.noUnit);
  for (const t of ['綁定', '怎麼用', '修改資料', '修改單位']) assert.doesNotMatch(await say(TEAM, t), /單位/, t);
  assert.match(await say(TEAM, '修改單位'), /要修改哪一項/);
  assert.match(await say(HOME, '綁定'), /單位/);
  assert.match(await say(HOME, '修改單位'), /正確的單位是哪一個/);
});
