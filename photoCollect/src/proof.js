// 網頁字幕工具「請人校對」：製作的人（Google 登入）上傳字幕與聲音，產生 7 天有效的連結；
// 拿到連結的人不用登入就能聽、送回修改與留言。修改不會直接動到原字幕，由製作的人在自己的瀏覽器決定要不要採用。
//
// R2：
//   proof/c/{code}/meta.json      連結內容（最後才寫，寫好才算生效）
//   proof/c/{code}/audio          聲音
//   proof/c/{code}/r/{hash}.json  每位校對者一份；hash = sha256(校對者瀏覽器自己產生的 rid)，同一人再送就覆蓋
//   proof/u/{sub}.json            這個帳號有哪些連結（名額）
import {
  HttpError, UPLOAD_CODE_RE, json, limitedBody, randomCode, readJson, sha256Hex,
} from './util.js';
import { assertSameOrigin, loginEnabled, requireSession } from './session.js';
import { NO_CHANGE, readJsonObj, updateJson } from './store.js';

const DAY = 86_400_000;
export const PROOF = Object.freeze({
  days: 7, // 連結保留幾天
  per_user: 3, // 每個帳號同時幾個
  site_max: 100, // 全站同時幾個
  max_audio: 20 * 1024 * 1024,
  max_data: 1024 * 1024, // 字幕資料
  max_lines: 2000,
  max_reviews: 30, // 每個連結最多幾位校對者
  text: 200, note: 300, name: 20, title: 60,
});
const ORPHAN_MS = 3600_000; // 上傳中斷留下的檔案，超過這個時間就清掉

const CODES = 'proof/c/';
const dir = (code) => `${CODES}${code}/`;
const metaKey = (code) => `${dir(code)}meta.json`;
const userKey = (sub) => `proof/u/${encodeURIComponent(sub)}.json`;

export const proofEnabled = (env) => String(env.PROOF_SHARE ?? '1').trim() !== '0' && loginEnabled(env);
const gone = () => new HttpError(404, 'proof_gone', '這個校對連結已經到期或關閉。');
const invalid = (msg) => new HttpError(400, 'invalid', msg);

// ---------- 讀取 ----------
async function load(env, code, now = Date.now()) {
  if (!UPLOAD_CODE_RE.test(code)) throw gone();
  const m = (await readJsonObj(env, metaKey(code)))?.data;
  if (!m || !(Date.parse(m.expires_at) > now)) throw gone();
  return m;
}

// 製作的人才能看修改、取回字幕、關閉
async function own(env, req, code) {
  const sess = await requireSession(env, req);
  assertSameOrigin(req);
  const m = await load(env, code);
  if (!m.owner || m.owner !== sess.sub) throw new HttpError(403, 'forbidden', '這個連結不是你建立的，請用建立時的 Google 帳號登入。');
  return { m, sess };
}

async function wipe(env, code) {
  for (;;) {
    const page = await env.PHOTOS.list({ prefix: dir(code), limit: 1000 });
    const keys = page.objects.map((o) => o.key);
    if (!keys.length) return;
    // 先刪 meta，連結立刻失效
    if (keys.includes(metaKey(code))) await env.PHOTOS.delete(metaKey(code));
    await env.PHOTOS.delete(keys);
    if (!page.truncated) return;
  }
}

async function listCodes(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.PHOTOS.list({ prefix: CODES, delimiter: '/', cursor, limit: 1000 });
    for (const p of page.delimitedPrefixes || []) out.push(p.slice(CODES.length).replace(/\/$/, ''));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

// ---------- 驗證 ----------
const flat = (s) => String(s).replace(/\s+/g, ' ').trim();
const len = (s) => Array.from(s).length;
const isTime = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 86_400;
const ID = /^[A-Za-z0-9_-]{1,16}$/;

/** 給校對者看的句子：只留需要的欄位 */
export function cleanLines(input) {
  if (!Array.isArray(input) || !input.length || input.length > PROOF.max_lines) throw invalid(`字幕需為 1 到 ${PROOF.max_lines} 句。`);
  const seen = new Set();
  let prev = -1;
  return input.map((l) => {
    if (!l || typeof l !== 'object' || !ID.test(l.id) || seen.has(l.id) || typeof l.text !== 'string' || !isTime(l.start) || l.start < prev) throw invalid('字幕資料格式不正確。');
    if (l.end !== null && !isTime(l.end)) throw invalid('字幕資料格式不正確。');
    seen.add(l.id);
    prev = l.start;
    const text = flat(l.text);
    if (!text || len(text) > PROOF.text) throw invalid(`每句字幕需為 1 到 ${PROOF.text} 字。`);
    return {
      id: l.id, text, start: l.start, end: l.end,
      src: Number.isInteger(l.src) && l.src >= 0 ? l.src : null,
      ...(typeof l.head === 'string' && l.head ? { head: flat(l.head).slice(0, 80) } : {}),
    };
  });
}

/** 校對者送回的修改；沒有任何欄位的略過 */
export function cleanEdits(input, lines) {
  if (!Array.isArray(input) || input.length > lines.length) throw invalid('修改內容格式不正確。');
  const ids = new Set(lines.map((l) => l.id));
  const out = [];
  for (const e of input) {
    if (!e || typeof e !== 'object' || !ids.delete(e.id)) throw invalid('修改內容格式不正確。');
    const o = { id: e.id };
    if (e.text !== undefined) {
      const t = typeof e.text === 'string' ? flat(e.text) : '';
      if (!t || len(t) > PROOF.text) throw invalid(`每句字幕需為 1 到 ${PROOF.text} 字。`);
      o.text = t;
    }
    if (e.start !== undefined) { if (!isTime(e.start)) throw invalid('時間格式不正確。'); o.start = e.start; }
    if (e.end !== undefined) { if (e.end !== null && !isTime(e.end)) throw invalid('時間格式不正確。'); o.end = e.end; }
    if (e.note !== undefined) {
      if (typeof e.note !== 'string' || len(e.note.trim()) > PROOF.note) throw invalid(`留言最多 ${PROOF.note} 字。`);
      if (e.note.trim()) o.note = e.note.trim();
    }
    if (Object.keys(o).length > 1) out.push(o);
  }
  return out;
}

/** 由檔案開頭判斷聲音格式（不相信瀏覽器送來的類型）；認不得回 null */
export function sniffAudio(b) {
  const s = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
  if (s(0, 3) === 'ID3') return 'audio/mpeg';
  if (s(4, 4) === 'ftyp') return 'audio/mp4';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WAVE') return 'audio/wav';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac';
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  return null;
}

// ---------- 名額 ----------
const alive = (d, now) => (Array.isArray(d.links) ? d.links : []).filter((x) => x && Date.parse(x.expires_at) > now);

async function takeSeat(env, sub, entry, now) {
  await updateJson(env, userKey(sub), () => ({ links: [] }), (d) => {
    d.links = alive(d, now);
    if (d.links.length >= PROOF.per_user) throw new HttpError(409, 'proof_limit', `你已經有 ${PROOF.per_user} 個校對連結。先關閉一個，才能再建立。`);
    d.links.unshift(entry);
  });
}
const dropSeat = (env, sub, code) => updateJson(env, userKey(sub), () => ({ links: [] }), (d) => {
  const before = Array.isArray(d.links) ? d.links : [];
  d.links = before.filter((x) => x.code !== code);
  return d.links.length === before.length ? NO_CHANGE : undefined;
});

// ---------- 製作的人 ----------
// POST /api/proof（multipart：data＝JSON、audio＝聲音檔）
export async function create(env, req, url) {
  if (!proofEnabled(env)) throw new HttpError(403, 'proof_disabled', '目前沒有開放請人校對。');
  const sess = await requireSession(env, req);
  assertSameOrigin(req, url);
  const limit = PROOF.max_audio + PROOF.max_data * 2;
  const tooBig = () => new HttpError(413, 'too_large', '聲音檔超過 20 MB，請換短一點或壓縮過的檔案。');
  if (Number(req.headers.get('content-length') || 0) > limit) throw tooBig();
  const lb = limitedBody(req, limit);
  let fd;
  try {
    fd = await new Response(lb.body, { headers: { 'content-type': req.headers.get('content-type') || '' } }).formData();
  } catch {
    if (lb.exceeded()) throw tooBig();
    throw invalid('上傳內容不完整，請再試一次。');
  }
  const audio = fd.get('audio');
  const raw = fd.get('data');
  if (!audio || typeof audio === 'string' || typeof raw !== 'string') throw invalid('缺少字幕或聲音。');
  if (audio.size > PROOF.max_audio) throw tooBig();
  if (raw.length > PROOF.max_data) throw invalid('字幕資料過大。');
  let data;
  try { data = JSON.parse(raw); } catch { throw invalid('字幕資料格式不正確。'); }
  if (!data || typeof data !== 'object') throw invalid('字幕資料格式不正確。');
  const lines = cleanLines(data.lines);
  const title = flat(data.title || '');
  if (!title || len(title) > PROOF.title) throw invalid(`名稱需為 1 到 ${PROOF.title} 字。`);
  const note = typeof data.note === 'string' ? data.note.trim() : '';
  if (len(note) > PROOF.note) throw invalid(`說明最多 ${PROOF.note} 字。`);
  const buf = await audio.arrayBuffer();
  const type = sniffAudio(new Uint8Array(buf, 0, Math.min(16, buf.byteLength)));
  if (!type) throw invalid('這個聲音格式無法使用，請換成 MP3 或 M4A。');

  const now = Date.now();
  const code = randomCode(16);
  const expires_at = new Date(now + PROOF.days * DAY).toISOString();
  const created_at = new Date(now).toISOString();
  await takeSeat(env, sess.sub, { code, title, created_at, expires_at }, now);
  try {
    if ((await listCodes(env)).length >= PROOF.site_max) {
      await purgeProofs(env, now); // 可能只是到期的還沒清
      if ((await listCodes(env)).length >= PROOF.site_max) throw new HttpError(409, 'proof_full', '校對連結的名額目前滿了，請過幾天再試。');
    }
    await env.PHOTOS.put(`${dir(code)}audio`, buf, { httpMetadata: { contentType: type } });
    await env.PHOTOS.put(metaKey(code), JSON.stringify({
      v: 1, code, owner: sess.sub, title, note, created_at, expires_at,
      dur: isTime(data.dur) ? data.dur : 0, audio: { type, size: buf.byteLength }, lines,
      project: data.project && typeof data.project === 'object' ? data.project : null,
    }), { httpMetadata: { contentType: 'application/json; charset=utf-8' } });
  } catch (e) {
    await wipe(env, code).catch(() => {});
    await dropSeat(env, sess.sub, code).catch(() => {});
    throw e;
  }
  return json({ code, url: `/proof/${code}`, title, created_at, expires_at }, 201);
}

// GET /api/proof/mine：我還有效的連結
export async function mine(env, req) {
  const sess = await requireSession(env, req);
  const d = (await readJsonObj(env, userKey(sess.sub)))?.data;
  return json({ links: d ? alive(d, Date.now()) : [], max: PROOF.per_user });
}

// GET /api/proof/{code}/reviews：收到的修改，連同建立連結當時的句子（判斷哪些是之後改的）
export async function reviews(env, req, code) {
  const { m } = await own(env, req, code);
  const page = await env.PHOTOS.list({ prefix: `${dir(code)}r/`, limit: 1000 });
  const list = await Promise.all(page.objects.map((o) => readJsonObj(env, o.key).then((r) => r && r.data)));
  return json({
    title: m.title, expires_at: m.expires_at, lines: m.lines,
    reviews: list.filter(Boolean).sort((a, b) => (a.at < b.at ? -1 : 1)).map(({ id, name, at, edits }) => ({ id, name, at, edits })),
  });
}

// GET /api/proof/{code}/project：換電腦、或已經開始做別首歌時，把字幕拿回來
export async function project(env, req, code) {
  const { m } = await own(env, req, code);
  if (!m.project) throw new HttpError(404, 'not_found', '這個連結沒有存字幕內容。');
  return json({ project: m.project, title: m.title, expires_at: m.expires_at });
}

// DELETE /api/proof/{code}：關閉並刪除
export async function close(env, req, code) {
  const { sess } = await own(env, req, code);
  await wipe(env, code);
  await dropSeat(env, sess.sub, code);
  return json({ ok: true });
}

// ---------- 拿到連結的人 ----------
export async function info(env, code) {
  const m = await load(env, code);
  return json({ title: m.title, note: m.note, expires_at: m.expires_at, dur: m.dur, lines: m.lines });
}

// 支援 Range：iPhone 播放與拖曳進度都需要
export async function audio(env, req, code) {
  const m = await load(env, code);
  const size = m.audio.size;
  const headers = {
    'content-type': m.audio.type, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600', 'content-disposition': 'inline',
  };
  const h = req.headers.get('range');
  const r = h ? /^bytes=(\d*)-(\d*)$/.exec(h.trim()) : null;
  let start = 0;
  let end = size - 1;
  if (r && (r[1] || r[2])) {
    if (r[1]) { start = Number(r[1]); if (r[2]) end = Math.min(end, Number(r[2])); } else start = Math.max(0, size - Number(r[2]));
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  }
  const o = await env.PHOTOS.get(`${dir(code)}audio`, { range: { offset: start, length: end - start + 1 } });
  if (!o) throw gone();
  headers['content-length'] = String(end - start + 1);
  if (r) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  return new Response(o.body, { status: r ? 206 : 200, headers });
}

// 每 IP 每分鐘 20 次（單一 isolate 內的軟性防護）
const rate = new Map();
function limited(ip, now = Date.now()) {
  if (rate.size > 2000) for (const [k, v] of rate) if (now - v.at > 60_000) rate.delete(k);
  const r = rate.get(ip);
  if (!r || now - r.at > 60_000) { rate.set(ip, { at: now, n: 1 }); return false; }
  return ++r.n > 20;
}

// POST /api/proof/{code}/review {rid, name, edits}
export async function submit(env, req, code) {
  if (limited(req.headers.get('cf-connecting-ip') || 'local')) throw new HttpError(429, 'rate_limited', '送出太頻繁，請稍候一分鐘再試。');
  const m = await load(env, code);
  const body = await readJson(req, 512 * 1024);
  if (typeof body.rid !== 'string' || !UPLOAD_CODE_RE.test(body.rid)) throw invalid('請重新整理頁面後再送一次。');
  const name = typeof body.name === 'string' ? flat(body.name) : '';
  if (!name || len(name) > PROOF.name) throw invalid(`請填寫稱呼，最多 ${PROOF.name} 字。`);
  const edits = cleanEdits(body.edits, m.lines);
  const id = (await sha256Hex(body.rid)).slice(0, 32);
  const key = `${dir(code)}r/${id}.json`;
  const have = (await env.PHOTOS.list({ prefix: `${dir(code)}r/`, limit: 1000 })).objects;
  if (have.length >= PROOF.max_reviews && !have.some((o) => o.key === key)) throw new HttpError(409, 'proof_reviews_full', '這份字幕收到的校對已經滿了，請直接聯絡傳連結給你的人。');
  const at = new Date().toISOString();
  await env.PHOTOS.put(key, JSON.stringify({ id, name, at, edits }), { httpMetadata: { contentType: 'application/json; charset=utf-8' } });
  return json({ ok: true, at });
}

// ---------- 排程：清掉到期與上傳中斷的 ----------
export async function purgeProofs(env, now = Date.now()) {
  let n = 0;
  for (const code of await listCodes(env)) {
    try {
      const m = (await readJsonObj(env, metaKey(code)))?.data;
      if (m) { if (Date.parse(m.expires_at) > now) continue; } else {
        const o = (await env.PHOTOS.list({ prefix: dir(code), limit: 1 })).objects[0];
        if (o && now - new Date(o.uploaded).getTime() < ORPHAN_MS) continue; // 可能正在建立
      }
      await wipe(env, code);
      if (m && m.owner) await dropSeat(env, m.owner, code);
      n++;
    } catch (e) {
      console.error('proof purge failed', e && e.message);
    }
  }
  return n;
}
