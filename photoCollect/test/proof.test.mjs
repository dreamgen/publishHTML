// 字幕「請人校對」：修改整理與套用（純邏輯）、連結建立／播放／送回／關閉、到期清除
import { BASE, ok, eq, api, Jar, MemR2, mkUser, loginAs, runStandalone } from './helpers.mjs';
import * as P from '../public/assets/proof-core.js';
import { cleanEdits, cleanLines, purgeProofs, sniffAudio, PROOF } from '../src/proof.js';

const line = (id, text, start, src = null, end = null) => ({ id, text, start, end, src });
const code = (fn) => { try { fn(); return ''; } catch (e) { return e.code; } };

export async function proofUnitTests() {
  console.log('[請人校對：套用修改]');
  const L = [line('a', '甲乙', 1, 0), line('b', '副歌', 3, 1), line('c', '副歌', 6, 1), { ...line('d', '副歌', 8, 1), own: true }, line('e', '尾', 10, 2)];
  eq(P.applyEdits(L, { b: { text: '復歌' } }, 12).map((l) => l.text), ['甲乙', '復歌', '復歌', '副歌', '尾'], '重複的同一句一起改，標過「只改這一句」的不動');
  eq(P.applyEdits(L, { b: { start: 5 }, c: { start: 7.5 } }, 12).map((l) => l.start), [1, 5, 7.5, 8, 10], '相鄰幾句一起移動不會互相卡住');
  eq(P.applyEdits(L, { b: { start: 9 } }, 12).map((l) => l.start), [1, 9, 9.1, 9.2, 10], '順序衝突時往後推，不會亂序');
  eq(P.applyEdits(L, { a: { end: 2 }, b: { end: 6 }, e: { end: 11 } }, 12).map((l) => l.end), [2, null, null, null, 11], '結束時間：留空、碰到下一句就接上');
  const w = P.applyEdits([{ ...line('a', '一二三', 0), words: { 1: 1 } }], { a: { text: '一二四' } }, 5)[0];
  eq([w.words, P.applyEdits([{ ...line('a', '一二三', 0), words: { 1: 1 } }], { a: { text: '一二' } }, 5)[0].words], [{ 1: 1 }, undefined], '字數沒變保留逐字，變了才清掉');
  eq([P.diffText('這一斷路', '這一段路'), P.diffText('一一', '一'), P.diffText('甲', '甲乙')], [['這一', '斷', '段', '路'], ['一', '一', '', ''], ['甲', '', '乙', '']], '文字差異');

  console.log('[請人校對：整理多人的修改]');
  const rv = [
    { id: 'r1', name: '淑芬', edits: [{ id: 'a', text: '甲丙' }, { id: 'b', text: '復歌', start: 2.6, note: '聽不清楚' }] },
    { id: 'r2', name: '建宏', edits: [{ id: 'a', text: '甲丙' }, { id: 'c', text: '富歌' }, { id: 'e', end: 11 }] },
    { id: 'r3', name: '小明', edits: [] },
  ];
  let it = P.reviewItems(L, L, rv);
  eq(it.map((x) => [x.key, x.options.map((o) => o.names.join())]), [
    ['text:s0', ['淑芬,建宏']], ['text:s1', ['淑芬', '建宏']], ['start:b', ['淑芬']], ['note:r1:b', ['淑芬']], ['end:e', ['建宏']],
  ], '相同的改法合併；重複句的不同改法放在同一項');
  eq(it.filter(P.isClear).map((x) => x.key), ['text:s0', 'start:b', 'end:e'], '沒有衝突的項目');
  const mineToo = L.map((l) => (l.id === 'b' ? { ...l, start: 2.8 } : l));
  eq(P.reviewItems(L, mineToo, rv).find((x) => x.key === 'start:b').mine, true, '送出校對後自己也改過 → 標示出來');
  ok(!P.isClear(P.reviewItems(L, mineToo, rv).find((x) => x.key === 'start:b')), '自己也改過的不會被「採用沒有衝突的」帶走');
  const d = P.decide(it, { 'text:s0': 1, 'text:s1': 2, 'start:b': 0, 'note:r1:b': 0 });
  eq([d.adopted, d.edits], [2, { a: { text: '甲丙' }, b: { text: '富歌' } }], '採用的才會變成修改（重複的句子由同一處帶動）');
  const after = P.applyEdits(L, d.edits, 12);
  it = P.reviewItems(L, after, rv, d.done);
  eq(it.map((x) => x.key), ['end:e'], '處理過的不再出現，沒選的留著');
  eq(P.reviewItems(L, L.filter((l) => l.id !== 'e'), rv).at(-1).kind, 'gone', '句子已經刪除 → 只顯示說明');
  eq(P.peopleText(rv), '淑芬改了 2 句、留言 1 則；建宏改了 3 句；小明看過了，沒有要改。', '摘要文字');

  console.log('[請人校對：驗證與清除]');
  eq([code(() => cleanLines([])), code(() => cleanLines([line('a', '甲', 2), line('b', '乙', 1)])), code(() => cleanLines([line('a', '甲', 1), line('a', '乙', 2)]))], ['invalid', 'invalid', 'invalid'], '字幕：空的、順序錯、編號重複');
  const base = cleanLines(L);
  ok(base.every((l) => !('own' in l)), '只留需要的欄位');
  eq(cleanEdits([{ id: 'a', text: ' 甲\n丙 ', x: 1 }, { id: 'b' }, { id: 'e', end: null }], base), [{ id: 'a', text: '甲 丙' }, { id: 'e', end: null }], '修改：去掉多餘欄位與空的項目');
  eq([code(() => cleanEdits([{ id: 'zz', text: 'x' }], base)), code(() => cleanEdits([{ id: 'a', text: '' }], base)), code(() => cleanEdits([{ id: 'a', start: -1 }], base)), code(() => cleanEdits([{ id: 'a', note: 'x'.repeat(301) }], base))], ['invalid', 'invalid', 'invalid', 'invalid'], '修改：不存在的句子、空白、負的時間、過長的留言');
  const b = (s) => new Uint8Array(Buffer.from(s, 'latin1'));
  eq([sniffAudio(b('ID3\x04')), sniffAudio(b('\x00\x00\x00\x20ftypM4A ')), sniffAudio(b('RIFF\x00\x00\x00\x00WAVE')), sniffAudio(b('\xff\xf1\x50')), sniffAudio(b('\xff\xfb\x90')), sniffAudio(b('<html>'))], ['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/aac', 'audio/mpeg', null], '由內容判斷聲音格式');

  const env = { PHOTOS: new MemR2() };
  const now = Date.now();
  const put = (c, days, extra = {}) => env.PHOTOS.put(`proof/c/${c}/meta.json`, JSON.stringify({ owner: 'u1', expires_at: new Date(now + days * 86400000).toISOString(), ...extra }));
  await put('old', -1); await env.PHOTOS.put('proof/c/old/audio', 'x'); await env.PHOTOS.put('proof/c/old/r/1.json', '{}');
  await put('live', 3); await env.PHOTOS.put('proof/c/live/audio', 'x');
  await env.PHOTOS.put('proof/c/half/audio', 'x');
  await env.PHOTOS.put('proof/u/u1.json', JSON.stringify({ links: [{ code: 'old' }, { code: 'live' }] }));
  await env.PHOTOS.put('events/ev_x/config.json', '{}');
  eq(await purgeProofs(env, now), 1, '到期的清掉，剛開始上傳的先不動');
  eq([...env.PHOTOS.m.keys()].sort(), ['events/ev_x/config.json', 'proof/c/half/audio', 'proof/c/live/audio', 'proof/c/live/meta.json', 'proof/u/u1.json'], '聲音、字幕、修改一起刪除，不碰活動資料');
  eq(env.PHOTOS.json('proof/u/u1.json').links.map((x) => x.code), ['live'], '名額一起讓出');
  eq(await purgeProofs(env, now + 2 * 3600_000), 1, '上傳中斷超過 1 小時的清掉');
}

const MP3 = Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'latin1'), Buffer.alloc(5000, 7)]);
const LINES = [line('L1', '一起走過的這一斷路', 1, 0), line('L2', '唱吧', 4, 1), line('L3', '唱吧', 8, 1)];
function formOf(over = {}, audio = MP3) {
  const fd = new FormData();
  fd.set('data', JSON.stringify({ title: '班歌', note: '多聽副歌', dur: 12, lines: LINES, project: { name: '班歌', script: [], sections: [], lines: LINES, ktv: false }, ...over }));
  if (audio) fd.set('audio', new File([audio], 'a.mp3', { type: 'text/html' }));
  return fd;
}

export async function proofTests() {
  await proofUnitTests();
  console.log('[請人校對：建立連結]');
  const j = new Jar(); const other = new Jar();
  let r = await j.req('POST', '/api/proof', { raw: formOf() });
  ok(r.status === 401, '沒登入不能建立', r.data);
  await loginAs(j, mkUser('proof1')); await loginAs(other, mkUser('proof2'));
  r = await j.req('POST', '/api/proof', { raw: formOf(), origin: 'https://evil.example' });
  ok(r.status === 403, '不同來源 → 403', r.data);
  r = await j.req('POST', '/api/proof', { raw: formOf({}, Buffer.from('<html>不是聲音</html>')) });
  ok(r.status === 400, '不是聲音檔 → 400', r.data);
  r = await j.req('POST', '/api/proof', { raw: formOf({}, Buffer.concat([MP3, Buffer.alloc(PROOF.max_audio)])) });
  ok(r.status === 413, '超過 20 MB → 413', r.data);
  r = await j.req('POST', '/api/proof', { raw: formOf({ lines: [] }) });
  ok(r.status === 400, '沒有字幕 → 400');
  r = await j.get('/api/proof/mine');
  eq(r.data.links.length, 0, '失敗不占名額');
  r = await j.req('POST', '/api/proof', { raw: formOf() });
  ok(r.status === 201 && /^\/proof\/[\w-]{22}$/.test(r.data.url) && Math.abs(Date.parse(r.data.expires_at) - Date.now() - 7 * 86400000) < 60000, '建立成功，7 天後到期', r.data);
  const c = r.data.code; const api1 = `/api/proof/${c}`;

  console.log('[請人校對：對方打開]');
  r = await api('GET', api1);
  ok(r.status === 200 && r.data.title === '班歌' && r.data.lines.length === 3 && !('owner' in r.data) && !('project' in r.data), '不用登入就能讀字幕，不含帳號資料', r.data);
  let a = await fetch(BASE + `${api1}/audio`);
  ok(a.status === 200 && a.headers.get('content-type') === 'audio/mpeg' && a.headers.get('accept-ranges') === 'bytes' && (await a.arrayBuffer()).byteLength === MP3.length, '聲音完整；類型由內容判斷');
  a = await fetch(BASE + `${api1}/audio`, { headers: { range: 'bytes=10-19' } });
  ok(a.status === 206 && a.headers.get('content-range') === `bytes 10-19/${MP3.length}` && (await a.arrayBuffer()).byteLength === 10, '分段讀取（iPhone 播放需要）');
  a = await fetch(BASE + `${api1}/audio`, { headers: { range: 'bytes=-5' } });
  ok(a.status === 206 && (await a.arrayBuffer()).byteLength === 5, '從結尾讀取');
  a = await fetch(BASE + `${api1}/audio`, { headers: { range: 'bytes=99999-' } });
  ok(a.status === 416, '超出範圍 → 416');
  a = await fetch(BASE + `/proof/${c}`);
  ok(a.status === 200 && (a.headers.get('content-security-policy') || '').includes("script-src 'self';") && a.headers.get('referrer-policy') === 'no-referrer' && a.headers.get('x-robots-tag') === 'noindex', '校對頁：嚴格 CSP、不外洩網址、不收錄');
  a = await fetch(`${BASE}/subtitle/`);
  ok((a.headers.get('content-security-policy') || '').includes('accounts.google.com'), '字幕工具頁可以載入 Google 登入');

  console.log('[請人校對：送回修改]');
  const rid = 'AAAAAAAAAAAAAAAAAAAAAA';
  const send = (body) => api('POST', `${api1}/review`, { body });
  r = await send({ rid, name: '', edits: [] }); ok(r.status === 400, '沒填稱呼 → 400');
  r = await send({ rid: 'x', name: '淑芬', edits: [] }); ok(r.status === 400, '識別碼格式錯誤 → 400');
  r = await send({ rid, name: '淑芬', edits: [{ id: 'nope', text: 'x' }] }); ok(r.status === 400, '不存在的句子 → 400');
  r = await send({ rid, name: '淑芬', edits: [{ id: 'L1', text: '一起走過的這一段路' }] }); ok(r.status === 200, '送出成功', r.data);
  r = await send({ rid, name: '淑芬', edits: [{ id: 'L1', text: '一起走過的這一段路' }, { id: 'L2', note: '再聽一次' }] }); ok(r.status === 200, '再送一次');
  r = await send({ rid: 'BBBBBBBBBBBBBBBBBBBBBB', name: '建宏', edits: [] }); ok(r.status === 200, '看完沒有要改也能回報');
  ok((await api('GET', `${api1}/reviews`)).status === 401, '別人看不到修改（未登入）');
  ok((await other.get(`${api1}/reviews`)).status === 403 && (await other.get(`${api1}/project`)).status === 403 && (await other.del(api1)).status === 403, '其他帳號不能看修改、取回、關閉');
  r = await j.get(`${api1}/reviews`);
  ok(r.status === 200 && r.data.reviews.length === 2 && r.data.reviews.find((x) => x.name === '淑芬').edits.length === 2 && !JSON.stringify(r.data).includes(rid), '同一人再送會更新，不外洩識別碼', r.data);
  r = await j.get(`${api1}/project`);
  ok(r.status === 200 && r.data.project.lines.length === 3, '製作的人可以取回字幕');

  console.log('[請人校對：名額與關閉]');
  const two = await j.req('POST', '/api/proof', { raw: formOf({ title: '二' }) });
  const both = await Promise.all([j.req('POST', '/api/proof', { raw: formOf({ title: '三' }) }), j.req('POST', '/api/proof', { raw: formOf({ title: '四' }) })]);
  ok(two.status === 201 && both.filter((x) => x.status === 201).length === 1 && both.some((x) => x.status === 409 && x.data.error === 'proof_limit'), '每個帳號同時 3 個，同時按也不會超過', both.map((x) => x.data));
  ok((await j.del(api1, { origin: 'https://evil.example' })).status === 403, '不同來源不能關閉');
  r = await j.del(api1); ok(r.status === 200, '關閉連結');
  ok((await api('GET', api1)).status === 404 && (await fetch(BASE + `${api1}/audio`)).status === 404 && (await send({ rid, name: '淑芬', edits: [] })).status === 404, '關閉後打不開、聽不到、不能送');
  r = await j.get('/api/proof/mine');
  eq(r.data.links.length, 2, '關閉後讓出名額');
  for (const l of r.data.links) await j.del(`/api/proof/${l.code}`);
  ok((await api('GET', '/api/proof/../x')).status === 404 && (await api('GET', '/api/proof/abc')).status === 404, '亂打的連結 → 404');
}

runStandalone(import.meta.url, proofTests);
