/**
 * 講師愿力表系統 — LINE Login × Messaging API (單人 Push / Webhook) Cloudflare Worker
 *
 * 環境變數（透過 `wrangler secret put` 設定）：
 *   LINE_CHANNEL_ID            LINE Login Channel ID
 *   LINE_CHANNEL_SECRET        LINE Login Channel Secret
 *   LINE_MESSAGING_TOKEN       LINE Official Account Messaging API Channel Access Token
 *   LINE_MESSAGING_SECRET      LINE Official Account Channel Secret（建議設定，用於 Webhook 簽章驗證）
 *   FIREBASE_CLIENT_EMAIL      新 Firebase 專案服務帳戶 client_email
 *   FIREBASE_PRIVATE_KEY       新 Firebase 專案服務帳戶 private_key（PEM 格式）
 *   ALLOWED_ORIGIN             前端網域 origin，例如 https://dreamgen.github.io
 *
 * 選填（wrangler.toml [vars] 或 secret）：
 *   APP_URL                    講師 PWA 網址，預設 `${ALLOWED_ORIGIN}/publishHTML/lecturerVow/pwa.html`
 *   FIREBASE_DATABASE_URL      Realtime Database 網址，預設 lecturervow 專案
 *   LINE_MESSAGING_TOKEN_<團隊代號大寫>、LINE_MESSAGING_SECRET_<團隊代號大寫>
 *                              其他團隊的官方帳號金鑰，例如 LINE_MESSAGING_TOKEN_TDMID；團隊清單與資料位置在 ../teams.js
 *   GEMINI_API_KEY、INTENT_MODE  對話意圖判斷，見 intent.js；沒設定就照原本的關鍵字規則
 *   LIFF_ID                    LIFF ID；設定後卡片按鈕改用 LIFF 開啟（自動登入）
 *
 * UI v2（2026-12）：Webhook 改回覆 Flex 卡片（星級卡／本月回報卡／歡迎卡／說明卡）＋ 快速回覆按鈕；
 * 管理端「提醒」改由 Worker 讀取講師資料後組成 Flex 提醒卡單人 Push。
 */
import '../teams.js';
import { handleProfile, parseIntent } from './profile-flow.js';
import { handleChat, isStart, mergeGoals, RE_MENU, TYPES } from './chat-flow.js';
import { judge, levelOf, MAX_LEN, modeOf } from './intent.js';

/* ---------------- 團隊 ----------------
 * 每個團隊有自己的資料位置和 LINE 官方帳號。進到各功能前先用 teamEnv 換成該團隊的設定，後面的程式不用再分團隊。 */
const TEAMS = globalThis.VOW_TEAMS;
const HOME = TEAMS[0];
const teamOf = (id) => (id ? TEAMS.find((t) => t.id === id) || null : HOME);
function teamEnv(env, team) {
  const key = (name) => (team === HOME ? env[name] : env[`${name}_${team.id.toUpperCase()}`]); // 沒設定就是沒有，不能退回別團隊的金鑰
  return { ...env, TEAM: team, VOW_ROOT: team.root, VOW_YEAR: team.year, STARS: null, LINE_MESSAGING_TOKEN: key('LINE_MESSAGING_TOKEN'), LINE_MESSAGING_SECRET: key('LINE_MESSAGING_SECRET') };
}

const DEFAULT_DB_URL = 'https://lecturervow-default-rtdb.asia-southeast1.firebasedatabase.app';
const C = {
  deep: '#2F3A2B',
  moss: '#5F6F58',
  bar: '#7C8B74',
  track: '#EFECE5',
  ink: '#2B2B2B',
  ink2: '#3D3B37',
  mute: '#6B6862',
  soft: '#F5F2EC',
  goldOnDark: '#E9D49C',
  alert: '#8F3F22',
};

/* ---------------- crypto helpers ---------------- */
const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const enc = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));

async function importServiceKey(env) {
  const pem = env.FIREBASE_PRIVATE_KEY
    .replace(/\\n/g, '\n')
    .replace(/-----[A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  return crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

async function signJwt(env, claims) {
  const key = await importServiceKey(env);
  const body = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc(claims);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(body));
  return body + '.' + b64url(sig);
}

async function createFirebaseCustomToken(env, uid) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(env, {
    iss: env.FIREBASE_CLIENT_EMAIL,
    sub: env.FIREBASE_CLIENT_EMAIL,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: now,
    exp: now + 3600,
    uid,
  });
}

let cachedAccess = { token: '', exp: 0 };
/** 服務帳戶 OAuth Access Token（讀取 Realtime Database 用） */
async function getGoogleAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccess.token && cachedAccess.exp - 60 > now) return cachedAccess.token;
  const assertion = await signJwt(env, {
    iss: env.FIREBASE_CLIENT_EMAIL,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error('no access token');
  cachedAccess = { token: data.access_token, exp: now + Number(data.expires_in || 3600) };
  return cachedAccess.token;
}

async function fetchLecturers(env) {
  if (!env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) return null;
  const data = (await dbGet(env, 'lecturers')) || {};
  return Object.entries(data).map(([id, v]) => ({ id, ...(v || {}) }));
}

function dbBase(env) {
  return `${(env.FIREBASE_DATABASE_URL || DEFAULT_DB_URL).replace(/\/$/, '')}/${env.VOW_ROOT}`;
}
async function dbGet(env, path) {
  const token = await getGoogleAccessToken(env);
  const res = await fetch(`${dbBase(env)}/${path}.json?access_token=${encodeURIComponent(token)}`);
  if (!res.ok) throw new Error('db read failed');
  return res.json();
}
async function dbPut(env, path, value) {
  const token = await getGoogleAccessToken(env);
  const res = await fetch(`${dbBase(env)}/${path}.json?access_token=${encodeURIComponent(token)}`, { method: 'PUT', body: JSON.stringify(value) });
  return res.ok;
}
/** 建立整個資料區；已經有任何資料就不寫（if-match 空值），不會蓋掉現有團隊或年度 */
async function dbCreateRoot(env, root, value) {
  const token = await getGoogleAccessToken(env);
  const url = `${dbBase({ ...env, VOW_ROOT: root })}.json?access_token=${encodeURIComponent(token)}`;
  const cur = await fetch(`${url}&shallow=true`);
  if (!cur.ok) return 'error';
  if ((await cur.json()) !== null) return 'exists';
  const res = await fetch(url, { method: 'PUT', headers: { 'if-match': 'null_etag' }, body: JSON.stringify(value) });
  return res.ok ? 'ok' : res.status === 412 ? 'exists' : 'error';
}
/** 讀出目前值 → 修改 → 只在期間沒人改過時寫回（ETag），避免蓋掉網頁端同時存的內容 */
async function dbTransact(env, path, change) {
  const token = await getGoogleAccessToken(env);
  const url = `${dbBase(env)}/${path}.json?access_token=${encodeURIComponent(token)}`;
  for (let i = 0; i < 4; i++) {
    const cur = await fetch(url, { headers: { 'X-Firebase-ETag': 'true' } });
    if (!cur.ok) return false;
    const next = change(await cur.json());
    const res = await fetch(url, { method: 'PUT', headers: { 'if-match': cur.headers.get('ETag') }, body: JSON.stringify(next) });
    if (res.ok) return next;
    if (res.status !== 412) return false;
  }
  return false;
}
async function loadSettings(env) {
  try {
    const st = (await dbGet(env, 'settings')) || {};
    const arr = Array.isArray(st.stars) ? st.stars : (st.stars ? Object.values(st.stars) : null);
    if ((arr && arr.length) || st.zeroBadge) env.STARS = { zero: st.zeroBadge || '尚未啟動', table: (arr || []).map((r) => ({ from: Number(r.from) || 0, stars: Number(r.stars) || 0, badge: String(r.badge || '') })).sort((a, b) => a.from - b.from) };
    return st;
  } catch {
    return {};
  }
}

/** 驗證網頁送來的 Firebase ID Token，回傳 uid（例：line:Uxxxx） */
async function verifyFirebaseIdToken(env, idToken) {
  if (!idToken || !env.FIREBASE_API_KEY) return null;
  try {
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return (data.users && data.users[0] && data.users[0].localId) || null;
  } catch {
    return null;
  }
}

function fillTpl(tpl, lec, m, deadline) {
  const pending = pendingKrs(lec, m).length;
  return String(tpl || '')
    .replace(/\{姓名\}/g, lec.name || '')
    .replace(/\{單位\}/g, lec.unit || '')
    .replace(/\{月份\}/g, `${m} 月`)
    .replace(/\{未回報數\}/g, String(pending))
    .replace(/\{截止日\}/g, deadline ? `${deadline.getUTCMonth() + 1}/${deadline.getUTCDate()}` : '');
}

async function linePush(env, to, messages) {
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.LINE_MESSAGING_TOKEN}` },
    body: JSON.stringify({ to, messages: messages.map((msg, i) => (i === messages.length - 1 ? { ...msg, quickReply: QUICK_REPLY } : msg)) }),
  });
  return res;
}

/* ---------------- 自動提醒排程（Cron 每小時） ---------------- */
function taipeiNow() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), ymd: `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}` };
}
/** 某回報月的截止日（以台北日期表示，存成 UTC 欄位） */
function deadlineOf(st, y, m) {
  if (st.deadlineMode === 'monthEnd') return new Date(Date.UTC(y, m, 0));
  return new Date(Date.UTC(y, m, Math.max(1, Number(st.deadlineDay) || 5)));
}
function reportStatus(lec, m) {
  const krs = [];
  (lec.goals || []).forEach((g) => (g.krs || []).forEach((k) => krs.push(k)));
  if (!krs.length) return 'none';
  const n = krs.filter((k) => hasVal(k, m)).length;
  return n === 0 ? 'todo' : (n === krs.length ? 'done' : 'part');
}
/** 這個排程今天這個小時要不要跑？回傳目標回報月份或 null */
function ruleTargetMonth(rule, st, now, year = now.y) {
  if (!rule || !rule.active) return null;
  if (Number(rule.hour || 19) !== now.hour) return null;
  if (rule.day === 'quarter') return [1, 4, 7, 10].includes(now.m) && now.day === 1 ? (now.y === year ? now.m : (now.y === year + 1 && now.m === 1 ? 12 : null)) : null;
  if (rule.day === 'deadline-1') {
    // 找出截止日是「明天」的回報月份
    const tomorrow = new Date(Date.UTC(now.y, now.m - 1, now.day + 1));
    for (const cand of [now.m - 1, now.m]) {
      const yy = cand < 1 ? now.y - 1 : now.y;
      const mm = cand < 1 ? 12 : cand;
      const dl = deadlineOf(st, yy, mm);
      if (dl.getUTCFullYear() === tomorrow.getUTCFullYear() && dl.getUTCMonth() === tomorrow.getUTCMonth() && dl.getUTCDate() === tomorrow.getUTCDate()) return yy === year ? mm : null;
    }
    return null;
  }
  return Number(rule.day) === now.day && now.y === year ? now.m : null; // 不是這個年度的月份就不提醒
}
/* Workers 免費方案每次執行最多 50 次對外連線，一次推完整批會有人收不到。
 * 所以每 5 分鐘執行一次，每次最多推 PUSH_BATCH 位，沒推完的記在 reminderLogs 的 left，下次接著推。 */
const PUSH_BATCH = 30;
async function runAllSchedules(env) {
  let budget = PUSH_BATCH;
  for (const team of TEAMS) {
    try {
      budget -= await runSchedules(teamEnv(env, team), budget);
    } catch { /* 一個團隊出錯，不影響其他團隊 */ }
    if (budget <= 0) return;
  }
}
/** 回傳這次推了幾位 */
async function runSchedules(env, budget) {
  if (!env.LINE_MESSAGING_TOKEN || !env.FIREBASE_CLIENT_EMAIL) return 0;
  const now = taipeiNow();
  const year = vowYear(env);
  const rules = Object.entries((await dbGet(env, 'reminderRules')) || {}).filter(([, r]) => r && r.active && now.hour >= Number(r.hour || 19));
  if (!rules.length) return 0;
  const st = await loadSettings(env);
  const saved = st.line && st.line.greeting;
  const greeting = saved && saved !== '{姓名} 講師吉祥' ? saved : '{姓名} 講師道安'; // 存過舊版預設問候語的，一起換新
  const body = (st.line && st.line.body) || '這個月還有 {未回報數} 項尚未回報，花一分鐘記錄一下吧。';
  let lecturers = null;
  let used = 0;
  for (const [id, rule] of rules) {
    if (used >= budget) break;
    const m = ruleTargetMonth(rule, st, { ...now, hour: Number(rule.hour || 19) }, year);
    if (!m) continue;
    const logPath = `reminderLogs/auto_${id}_${now.ymd}`;
    let log = await dbGet(env, logPath);
    if (log ? !log.left : now.hour !== Number(rule.hour || 19)) continue; // 今天已推完；或時間已過又沒開始過
    lecturers = lecturers || (await fetchLecturers(env)) || [];
    const kind = rule.kind === 'stars' ? 'stars' : 'reminder';
    if (!log) {
      const ids = lecturers.filter((l) => l.lineUid && l.status !== 'disabled').filter((l) => {
        if (rule.target === 'all') return true;
        const s = reportStatus(l, m);
        return rule.target === 'todo' ? s === 'todo' : (s === 'todo' || s === 'part');
      }).map((l) => l.id);
      log = { t: Date.now(), who: '自動排程', what: `${rule.name || id}（${m} 月）`, ok: 0, fail: 0, ids: ids.join(','), kind, ruleId: id, left: ids.join(',') };
    }
    const queue = log.left ? log.left.split(',') : [];
    const batch = queue.slice(0, budget - used);
    log.left = queue.slice(batch.length).join(',') || null;
    // 先記下「這批已處理」再推：中途中斷時寧可少推，也不要重複打擾
    if (!(await dbPut(env, logPath, log))) continue;
    const dl = deadlineOf(st, year, m);
    for (const l of batch.map((x) => lecturers.find((y) => y.id === x)).filter(Boolean)) {
      const msgs = kind === 'stars'
        ? [starsCard(env, l)]
        : [{ type: 'text', text: fillTpl(`${greeting}\n${body}`, l, m, dl).slice(0, 1000) }, reportCard(env, l, m, true)];
      try {
        const r = await linePush(env, stripLine(l.lineUid), msgs);
        if (r.ok) log.ok += 1; else log.fail += 1;
      } catch {
        log.fail += 1;
      }
    }
    used += batch.length;
    if (batch.length) await dbPut(env, logPath, log);
  }
  return used;
}

function stripLine(uid) {
  return String(uid || '').replace(/^line:/, '');
}

/** 只抓這個帳號的講師資料，不下載整份名冊 */
async function lecturersOf(env, uid) {
  if (!env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) throw new Error('no service account');
  const token = await getGoogleAccessToken(env);
  const q = `orderBy=${encodeURIComponent('"lineUid"')}&equalTo=${encodeURIComponent(JSON.stringify(uid))}`;
  const res = await fetch(`${dbBase(env)}/lecturers.json?${q}&access_token=${encodeURIComponent(token)}`);
  if (!res.ok) throw new Error('db read failed');
  return res.json();
}
async function findLecturerByLineUser(env, userId) {
  try {
    const hit = Object.entries((await lecturersOf(env, `line:${userId}`)) || {})[0];
    return { lec: hit ? { id: hit[0], ...hit[1] } : null, ok: true };
  } catch {
    return { lec: null, ok: false };
  }
}

async function verifyLineSignature(env, rawBody, signature) {
  if (!env.LINE_MESSAGING_SECRET) return true;
  if (!signature) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.LINE_MESSAGING_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
  return expected === signature;
}

async function verifyLineIdToken(idToken, channelId) {
  const res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
  });
  return res.json();
}

/* ---------------- 計算（與前端 engine.js 相同規則） ---------------- */
function hasVal(kr, m) {
  const mv = kr.monthlyValues || {};
  return mv[m] !== undefined && mv[m] !== null && mv[m] !== '';
}
function krProgress(kr) {
  const mv = kr.monthlyValues || {};
  const vals = [];
  for (let m = 1; m <= 12; m++) if (hasVal(kr, m)) vals.push([m, Number(mv[m])]);
  if (kr.type === 'COUNT') {
    const sum = vals.reduce((a, [, v]) => a + v, 0);
    return Math.min(100, Math.round((sum / Math.max(1, Number(kr.targetValue || 10))) * 100));
  }
  if (kr.type === 'PERIODIC') {
    const dur = Math.min(12, Math.max(3, Number(kr.durationMonths || kr.targetValue || 12)));
    const earned = vals.reduce((a, [, v]) => a + (v >= 100 ? 1 : v >= 50 ? 0.5 : 0), 0);
    return Math.min(100, Math.round((earned / dur) * 100));
  }
  if (kr.type === 'MILESTONE') {
    const step = vals.reduce((a, [, v]) => Math.max(a, v), 0);
    const total = Math.max(1, Number(kr.targetValue || (kr.milestones ? kr.milestones.length : 4)));
    return Math.min(100, Math.round((step / total) * 100));
  }
  if (kr.type === 'QUALITATIVE') {
    const last = vals.filter(([, v]) => v > 0).pop();
    return last ? Math.min(100, Math.round((last[1] / 5) * 100)) : 0;
  }
  const last = vals.pop();
  return last ? Math.min(100, Math.max(0, Math.round(last[1]))) : 0;
}
/** cfg：後台參數的星級門檻 { zero, table }，由 loadSettings 放在 env.STARS；各團隊不同，所以不存成共用變數 */
function rateToStars(rate, cfg) {
  const zero = { stars: 0, badge: (cfg && cfg.zero) || '尚未啟動' };
  if (rate <= 0) return zero;
  if (cfg && cfg.table.length) {
    let hit = null;
    cfg.table.forEach((r) => { if (rate >= r.from) hit = r; });
    return hit ? { stars: hit.stars, badge: hit.badge } : zero;
  }
  if (rate < 20) return { stars: 1, badge: '發心起步' };
  if (rate < 40) return { stars: 2, badge: '持續精進' };
  if (rate < 60) return { stars: 3, badge: '穩步前行' };
  if (rate < 75) return { stars: 3.5, badge: '漸入佳境' };
  if (rate < 85) return { stars: 4, badge: '精進標竿' };
  if (rate < 100) return { stars: 4.5, badge: '即將圓滿' };
  return { stars: 5, badge: '功德圓滿' };
}
function goalStats(g, cfg) {
  const krs = g.krs || [];
  if (!krs.length) return { rate: 0, ...rateToStars(0, cfg) };
  const rate = Math.min(100, Math.round(krs.reduce((a, k) => a + krProgress(k), 0) / krs.length));
  return { rate, ...rateToStars(rate, cfg) };
}
function lecturerStats(lec, cfg) {
  const goals = lec.goals || [];
  if (!goals.length) return { rate: 0, ...rateToStars(0, cfg) };
  const rate = Math.min(100, Math.round(goals.reduce((a, g) => a + goalStats(g).rate, 0) / goals.length));
  return { rate, ...rateToStars(rate, cfg) };
}
function pendingKrs(lec, m) {
  const out = [];
  (lec.goals || []).forEach((g) => (g.krs || []).forEach((k) => { if (!hasVal(k, m)) out.push(k); }));
  return out;
}
/** 愿力表年度 */
function vowYear(env) {
  return env.VOW_YEAR;
}
/** 目前的回報月份，與網頁一致：跨年後停在 12 月，新年度提早啟用時停在 1 月 */
function vowMonth(env) {
  const now = taipeiNow();
  const y = vowYear(env);
  return now.y > y ? 12 : now.y < y ? 1 : now.m;
}

/* ---------------- Flex 訊息 ---------------- */
/** 設定 LIFF_ID 時一律給 LIFF 網址：在 LINE 裡點開就自動登入 */
function appUrl(env, tab, bind) {
  if (env.LIFF_ID) {
    const q = new URLSearchParams({ ...(tab ? { tab } : {}), ...(bind ? { bind } : {}), team: env.TEAM.id }).toString();
    return `https://liff.line.me/${env.LIFF_ID}?${q}`;
  }
  const base = env.APP_URL || `${env.ALLOWED_ORIGIN}/publishHTML/lecturerVow/pwa.html`;
  return `${base}${base.includes('?') ? '&' : '?'}${tab ? `tab=${tab}&` : ''}team=${env.TEAM.id}`;
}
const T = (text, o = {}) => ({ type: 'text', text: String(text), wrap: true, ...o });
const uriBtn = (label, uri, style = 'primary') => ({ type: 'button', style, color: style === 'primary' ? C.deep : undefined, height: 'md', action: { type: 'uri', label, uri } });
const msgBtn = (label, text, style = 'secondary') => ({ type: 'button', style, height: 'md', action: { type: 'message', label, text } });
function bar(rate) {
  return {
    type: 'box', layout: 'vertical', height: '6px', backgroundColor: C.track, cornerRadius: '3px', margin: 'sm',
    contents: [{ type: 'box', layout: 'vertical', height: '6px', width: `${Math.max(1, Math.min(100, rate))}%`, backgroundColor: C.bar, cornerRadius: '3px', contents: [] }],
  };
}

const QUICK_REPLY = {
  items: [
    ['新增目標', '新增目標'],
    ['本月回報', '回報'],
    ['修改資料', '修改資料'],
    ['我的星級', '星級'],
    ['呈表列印', '呈表'],
    ['怎麼用', '怎麼用'],
  ].map(([label, text]) => ({ type: 'action', action: { type: 'message', label, text } })),
};
function flex(altText, contents) {
  return { type: 'flex', altText: altText.slice(0, 400), contents };
}

function starsCard(env, lec) {
  const st = lecturerStats(lec, env.STARS);
  const m = vowMonth(env);
  const goals = (lec.goals || []).slice(0, 6);
  return flex(`${lec.name} 講師：年度達成率 ${st.rate}%，★ ${st.stars.toFixed(1)} 星`, {
    type: 'bubble',
    header: {
      type: 'box', layout: 'vertical', backgroundColor: C.deep, paddingAll: '16px', spacing: 'xs',
      contents: [
        T(`${lec.name} 講師 · 年度愿力表`, { size: 'xs', color: '#D8D3C6' }),
        {
          type: 'box', layout: 'baseline', spacing: 'md',
          contents: [T(`${st.rate}%`, { size: '3xl', weight: 'bold', color: '#FFFFFF', flex: 0 }), T(`★ ${st.stars.toFixed(1)} 星`, { size: 'md', weight: 'bold', color: C.goldOnDark, flex: 0 })],
        },
        T(st.badge, { size: 'sm', color: '#FFFFFF' }),
      ],
    },
    body: {
      type: 'box', layout: 'vertical', spacing: 'lg', paddingAll: '16px',
      contents: goals.length
        ? goals.map((g) => {
          const gs = goalStats(g);
          return {
            type: 'box', layout: 'vertical',
            contents: [
              { type: 'box', layout: 'horizontal', contents: [T(g.title, { size: 'sm', color: C.ink, flex: 5, wrap: false }), T(`${gs.rate}%`, { size: 'sm', weight: 'bold', align: 'end', flex: 2, color: C.ink })] },
              bar(gs.rate),
            ],
          };
        })
        : [T('還沒有愿力目標。按「新增目標」，我會一題一題陪您填。', { size: 'sm', color: C.ink2 })],
    },
    footer: { type: 'box', layout: 'vertical', contents: [goals.length ? uriBtn(`去回報 ${m} 月`, appUrl(env, 'monthly'), 'link') : msgBtn('新增目標', '新增目標')] },
  });
}

function reportCard(env, lec, month, isReminder) {
  const pend = pendingKrs(lec, month);
  const done = pend.length === 0;
  const head = isReminder ? `${month} 月回報提醒` : `本月回報 · ${month} 月`;
  const body = done
    ? [T(`${month} 月都回報完了，感恩您的用心。`, { size: 'sm', color: C.ink2, margin: 'md' })]
    : [
      { type: 'box', layout: 'baseline', margin: 'md', contents: [T('這個月還有 ', { size: 'sm', color: C.ink2, flex: 0 }), T(`${pend.length} 項`, { size: 'sm', weight: 'bold', color: C.alert, flex: 0 }), T(' 尚未回報，花一分鐘記錄一下吧。', { size: 'sm', color: C.ink2 })] },
      {
        type: 'box', layout: 'vertical', spacing: 'sm', margin: 'lg',
        contents: pend.slice(0, 5).map((k) => ({ type: 'box', layout: 'baseline', spacing: 'sm', contents: [T('○', { size: 'xs', color: C.mute, flex: 0 }), T(k.title, { size: 'sm', color: C.ink })] })).concat(pend.length > 5 ? [T(`…還有 ${pend.length - 5} 項`, { size: 'xs', color: C.mute })] : []),
      },
    ];
  return flex(done ? `${month} 月都回報完了` : `${lec.name} 講師：${month} 月還有 ${pend.length} 項尚未回報`, {
    type: 'bubble',
    body: {
      type: 'box', layout: 'vertical', paddingAll: '18px',
      contents: [T(head, { size: 'xs', color: C.mute }), T(`${lec.name} 講師道安`, { size: 'lg', weight: 'bold', color: C.ink, margin: 'xs' }), ...body],
    },
    footer: { type: 'box', layout: 'vertical', contents: [uriBtn(done ? '看看我的愿力表' : '前往回報', appUrl(env, done ? 'overview' : 'monthly'))] },
  });
}

function welcomeCard(env, lec) {
  const row = (k, v) => ({ type: 'box', layout: 'horizontal', contents: [T(k, { size: 'sm', color: C.mute, flex: 2 }), T(v, { size: 'sm', weight: 'bold', align: 'end', flex: 5, color: C.ink })] });
  return flex(`${lec.name} 講師已完成綁定`, {
    type: 'bubble',
    header: {
      type: 'box', layout: 'vertical', backgroundColor: C.moss, paddingAll: '18px',
      contents: [T('已完成綁定', { size: 'lg', weight: 'bold', color: '#FFFFFF' }), T(modeOf(env) === 'on' ? '以後有事，直接在這裡跟我說' : '以後打開這裡就能回報', { size: 'sm', color: '#EEF1EA' })],
    },
    body: {
      type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px',
      contents: [
        row('講師', lec.name || ''),
        ...(env.TEAM.noUnit ? [] : [row('單位', lec.unit || '')]),
        row('綁定碼', lec.bindCode || lec.id),
        { type: 'separator', margin: 'md' },
        ...(modeOf(env) === 'on'
          ? [T('像平常傳訊息一樣打字就可以，例如（點一下也可以）：', { size: 'sm', color: C.ink2, margin: 'md' }), sayBox(['add', 'report', 'stars'], env)]
          : [T('點下方「功能選單」的「本月回報」，或直接傳「回報」兩個字給我。', { size: 'sm', color: C.ink2, margin: 'md' })]),
      ],
    },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [uriBtn('打開我的愿力表', appUrl(env, 'overview')), msgBtn(modeOf(env) === 'on' ? '還可以說什麼？' : '怎麼使用？', '怎麼用', 'link')] },
  });
}

function unboundCard(env) {
  return flex('歡迎使用講師愿力表，請先綁定', {
    type: 'bubble',
    body: {
      type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm',
      contents: [
        ...(TEAMS.length > 1 ? [T(env.TEAM.name, { size: 'xs', color: C.mute })] : []),
        T('歡迎使用講師愿力表', { size: 'lg', weight: 'bold', color: C.ink }),
        T('還找不到您的愿力表。請用下面的按鈕以 LINE 登入；在法會填過紙本的講師，登入後輸入綁定碼即可接續使用，也可以直接把綁定碼傳給我。', { size: 'sm', color: C.ink2, margin: 'md' }),
        ...(modeOf(env) === 'on' ? [T(`綁定好以後，想做什麼直接打字跟我說就可以，例如「${EXAMPLES.add}」。`, { size: 'sm', color: C.ink2, margin: 'md' })] : []),
      ],
    },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [uriBtn('LINE 登入並綁定', appUrl(env)), msgBtn('怎麼使用？', '怎麼用', 'link')] },
  });
}

const leadOf = (env) => (env.TEAM && env.TEAM.noUnit ? '負責人' : '所屬單位負責人');
/** 示範說法：點一下就會照樣傳出，看過就知道可以怎麼說。這幾句不需要意圖判斷也能處理 */
const EXAMPLES = {
  add: '我想新增一個目標',
  report: '我要回報這個月的進度',
  stars: '我想看我的星級',
  edit: '我想改之前寫的目標',
  profile: '我的單位要更正',
  print: '我要列印呈表',
};
const sayBox = (keys, env) => {
  const say = { ...EXAMPLES, ...(env.TEAM.noUnit ? { profile: '我的姓名要更正' } : {}) };
  return ({
  type: 'box', layout: 'vertical', spacing: 'sm', margin: 'md',
  contents: keys.map((k) => ({
    type: 'box', layout: 'vertical', backgroundColor: C.soft, cornerRadius: '8px', paddingAll: '12px',
    action: { type: 'message', label: say[k], text: say[k] },
    contents: [T(`「${say[k]}」`, { size: 'md', color: C.ink })],
  })),
  });
};

/** missed：剛才那句沒聽懂；直接對話沒開啟時，維持關鍵字說明 */
function helpCard(env = {}, missed = false) {
  if (modeOf(env) !== 'on') {
    return flex('需要什麼幫忙呢？可點選：新增目標、本月回報、我的星級、呈表列印', {
      type: 'bubble',
      body: {
        type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm',
        contents: [
          T('需要什麼幫忙呢？', { size: 'lg', weight: 'bold', color: C.ink }),
          T('點選下面的按鈕，或傳關鍵字「新增目標」「回報」「星級」「呈表」「修改資料」給我。', { size: 'sm', color: C.ink2, margin: 'sm' }),
          { type: 'box', layout: 'vertical', spacing: 'sm', margin: 'lg', contents: [msgBtn('新增目標（一問一答）', '新增目標'), msgBtn('本月回報', '回報'), msgBtn(env.TEAM.noUnit ? '修改我的資料' : '修改姓名或單位', '修改資料'), msgBtn('我的星級', '星級'), msgBtn('呈表列印', '呈表')] },
          T(`有問題請洽${leadOf(env)}`, { size: 'xs', color: C.mute, margin: 'lg' }),
        ],
      },
    });
  }
  const title = missed ? '不好意思，我沒聽懂這句' : '想做什麼，直接跟我說';
  return flex(`${title}，例如「${EXAMPLES.add}」「${EXAMPLES.report}」`, {
    type: 'bubble',
    body: {
      type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm',
      contents: [
        T(title, { size: 'lg', weight: 'bold', color: C.ink }),
        T(missed ? '請換個說法再傳一次，或點下面的句子：' : '像平常傳訊息一樣打字就可以，不用記指令。例如（點一下也可以）：', { size: 'sm', color: C.ink2, margin: 'sm' }),
        sayBox(Object.keys(EXAMPLES), env),
        ...(missed ? [] : [T('填寫目標時，看不懂可以直接問「這題要寫什麼」；想休息就說「晚點再填」，填好的會幫您留著。', { size: 'sm', color: C.ink2, margin: 'lg' })]),
        T('不方便打字，可以按手機鍵盤上的麥克風，用說的變成文字。', { size: 'sm', color: C.ink2, margin: 'md' }),
        T(`其他問題請洽${leadOf(env)}`, { size: 'xs', color: C.mute, margin: 'lg' }),
      ],
    },
  });
}

function printCard(env, lec) {
  return flex('母堂呈表：可選單聯（A4 橫）或雙聯（A4 直）', {
    type: 'bubble',
    body: {
      type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm',
      contents: [
        T('母堂呈表', { size: 'lg', weight: 'bold', color: C.ink }),
        T(`${lec ? `${lec.name} 講師，` : ''}可選「單聯」（一張 A4 橫式）或「雙聯」（上半張呈母堂、下半張自己留存），直接列印或存成 PDF。`, { size: 'sm', color: C.ink2, margin: 'md' }),
      ],
    },
    footer: { type: 'box', layout: 'vertical', contents: [uriBtn('開啟呈表列印', appUrl(env, 'print'))] },
  });
}

/** 傳綁定碼（或「綁定」）給機器人 → 一鍵綁定按鈕；不是綁定碼就回傳 null */
const normCode = (s) => String(s || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^VOW(?=.)/, '');
async function bindReply(env, userId, rawText) {
  const s = String(rawText || '').normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  const hit = /^(綁定碼?[:：]?)?(VOW-?)?([A-Z0-9]{3,8})$/.exec(s);
  const bare = /^(我要)?綁定碼?$/.test(s);
  // 沒有「綁定」或 VOW 開頭時，只認 V 加 4 碼，一般英文字不處理
  if (!bare && !(hit && (hit[1] || hit[2] || /^V[A-Z0-9]{4}$/.test(hit[3])))) return null;
  let list;
  try { list = await fetchLecturers(env); } catch { list = null; }
  if (!list) return [{ type: 'text', text: '連線不穩，請稍後再傳一次綁定碼。' }];
  const mine = list.find((l) => stripLine(l.lineUid) === userId);
  if (mine) return [welcomeCard(env, mine)];
  if (bare) return [unboundCard(env)];
  const code = normCode(hit[3]);
  const lec = list.find((l) => normCode(l.bindCode) === code);
  if (!lec) return hit[1] || hit[2] || /\d/.test(code) ? [{ type: 'text', text: `找不到綁定碼「${code}」，請核對呈表上的綁定碼，或洽${leadOf(env)}。` }] : null;
  if (lec.lineUid) return [{ type: 'text', text: `這組綁定碼已被其他 LINE 帳號使用，請洽${leadOf(env)}。` }];
  return [flex(`收到綁定碼 ${code}，請按「一鍵綁定」`, {
    type: 'bubble',
    body: {
      type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm',
      contents: [T(`收到綁定碼 ${code}`, { size: 'lg', weight: 'bold', color: C.ink }), T(`按下方按鈕，確認${env.TEAM.noUnit ? '姓名' : '姓名和單位'}後送出。負責人確認後就完成綁定。`, { size: 'sm', color: C.ink2, margin: 'md' })],
    },
    footer: { type: 'box', layout: 'vertical', contents: [uriBtn('一鍵綁定', appUrl(env, '', code))] },
  })];
}

/** 關鍵字 → 回覆內容 */
async function buildReply(env, userId, rawText) {
  const txt = String(rawText || '').replace(/\s+/g, '');
  const want = /回報|進度|填寫|本月/.test(txt) ? 'report'
    : /星級|星等|愿力|願力|總覽|我的/.test(txt) ? 'stars'
      : /呈表|列印|印/.test(txt) ? 'print'
        : 'help';
  if (want === 'help') return [helpCard(env)];
  const { lec, ok } = await findLecturerByLineUser(env, userId);
  if (want === 'print') return [printCard(env, lec)];
  if (!lec) {
    if (!ok) {
      // 讀不到資料庫時仍給出可用的入口
      return [want === 'report'
        ? flex('本月回報', { type: 'bubble', body: { type: 'box', layout: 'vertical', paddingAll: '18px', contents: [T('本月回報', { size: 'lg', weight: 'bold' }), T('點下方按鈕打開愿力表，記錄這個月的進度與心得。', { size: 'sm', color: C.ink2, margin: 'md' })] }, footer: { type: 'box', layout: 'vertical', contents: [uriBtn('前往回報', appUrl(env, 'monthly'))] } })
        : flex('我的愿力表', { type: 'bubble', body: { type: 'box', layout: 'vertical', paddingAll: '18px', contents: [T('我的愿力表', { size: 'lg', weight: 'bold' }), T('點下方按鈕查看星級、達成率與各項目標。', { size: 'sm', color: C.ink2, margin: 'md' })] }, footer: { type: 'box', layout: 'vertical', contents: [uriBtn('打開我的愿力表', appUrl(env, 'overview'))] } })];
    }
    return [unboundCard(env)];
  }
  if (want === 'report') return [reportCard(env, lec, vowMonth(env), false)];
  await loadSettings(env); // 星級門檻各團隊不同
  return [starsCard(env, lec)];
}

/**
 * 資料修改申請的處理結果：不主動推播，等講師下次在 1 對 1 傳訊息時先回報
 * 管理端處理時寫入 lecturers/{id}/profileResult；回覆成功後才清掉，沒送到下次會再說
 */
async function pendingResult(env, ev) {
  if (!ev.source || ev.source.type !== 'user' || !ev.source.userId || !env.FIREBASE_CLIENT_EMAIL) return null;
  try {
    const hit = Object.entries((await lecturersOf(env, `line:${ev.source.userId}`)) || {}).find(([, l]) => l && l.profileResult);
    return hit ? { path: `lecturers/${hit[0]}/profileResult`, result: hit[1].profileResult } : null;
  } catch {
    return null; // 查不到就照常回答，下次再回報
  }
}
function resultMessage(x) {
  const lines = Object.values(x.changes || {});
  return { type: 'text', text: (x.ok
    ? ['您申請的資料修改，管理員已經處理好了。', ...lines]
    : ['您申請的資料修改沒有通過。', ...lines, ...(x.reason ? [`原因：${x.reason}`] : []), '有疑問請洽負責人，或傳「修改資料」重新申請。']).join('\n').slice(0, 1000) };
}

/** 1 對 1 問答填寫；與填寫無關時回傳 null，由關鍵字回覆接手 */
async function chatReply(env, ev) {
  const userId = ev.source && ev.source.userId;
  if (!userId || !env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) return null;
  const text = ev.type === 'message' ? ev.message.text : '';
  const data = ev.type === 'postback' ? (ev.postback && ev.postback.data) || '' : '';
  const isPro = data.startsWith('pro|') || Boolean(text && parseIntent(text, true));
  if (ev.source.type !== 'user') {
    if (isPro) return [{ type: 'text', text: '為了保護您的資料，請到和我的 1 對 1 聊天室傳「修改資料」。' }];
    return isStart(text) || data.startsWith('vow|') ? [{ type: 'text', text: '為了保護您的內容，請到和我的 1 對 1 聊天室傳「新增目標」。' }] : null;
  }
  // 問答會寫入資料，沒有簽章驗證就無法確認訊息真的來自本人
  if (!env.LINE_MESSAGING_SECRET) {
    if (isPro) return [{ type: 'text', text: `線上申請尚未啟用，請洽${leadOf(env)}修改資料。` }];
    return isStart(text) || data.startsWith('vow|') ? [{ type: 'text', text: '問答填寫尚未啟用，請先從愿力表網頁新增目標。' }] : null;
  }
  const draftPath = `chatDrafts/${userId}`;
  const io = {
    ...(modeOf(env) === 'off' ? {} : { judge: async (ctx, t) => { const r = await judge(env, ctx, t); return r && { intent: r.intent, level: levelOf(env, r) }; } }),
    smart: modeOf(env) === 'on',
    getDraft: () => dbGet(env, draftPath),
    putDraft: async (d) => { if (!(await dbPut(env, draftPath, d))) throw new Error('draft write failed'); },
    getLecturer: async () => {
      const { lec, ok } = await findLecturerByLineUser(env, userId);
      if (!ok) throw new Error('db read failed');
      return lec;
    },
    getTypes: async () => {
      const on = (await dbGet(env, 'settings/types')) || {};
      return TYPES.map((t) => t[0]).filter((k) => on[k] !== false);
    },
    save: async (d) => {
      const lec = await dbGet(env, `lecturers/${d.lecId}`);
      if (!lec || lec.status === 'disabled' || stripLine(lec.lineUid) !== userId) return { ok: false, unbound: true };
      const goals = await dbTransact(env, `lecturers/${d.lecId}/goals`, (cur) => mergeGoals(cur, d));
      if (!goals) return { ok: false };
      return { ok: true, goalId: goals.find((g) => g.krs.some((k) => k.id === `KR_${d.id}`)).id, url: appUrl(env, 'overview') };
    },
  };
  let proEnded = false;
  const proPath = `profileDrafts/${userId}`;
  const proIo = {
    noUnit: env.TEAM.noUnit === true,
    getDraft: () => dbGet(env, proPath),
    putDraft: async (d) => { if (!(await dbPut(env, proPath, d))) throw new Error('draft write failed'); proEnded = !d; },
    getLecturer: io.getLecturer,
    getUnits: async () => Object.values((await dbGet(env, 'settings/units')) || {}).filter((u) => u && u.name && u.active !== false).map((u) => u.name),
    submit: async (d) => {
      const lec = await dbGet(env, `lecturers/${d.lecId}`);
      if (!lec || lec.status === 'disabled' || stripLine(lec.lineUid) !== userId) return { ok: false, unbound: true };
      // 還沒處理的申請就併在一起，同一項以最新的為準
      return { ok: Boolean(await dbTransact(env, `lecturers/${d.lecId}/profileReq`, (cur) => ({ ...(cur || {}), ...d.req, at: Date.now() }))) };
    },
    withdraw: async (lecId) => { if (!(await dbPut(env, `lecturers/${lecId}/profileReq`, null))) throw new Error('withdraw failed'); },
  };
  try {
    const goalDraft = await io.getDraft();
    if (goalDraft && goalDraft.paused && Date.now() - goalDraft.updatedAt < 7 * 24 * 3600 * 1000) ev.paused = true;
    const pro = await handleProfile(proIo, { text, data, eventId: ev.webhookEventId }, Boolean(goalDraft));
    if (pro && pro.unbound) return [unboundCard(env)];
    if (pro && proEnded && goalDraft) pro.push({ type: 'text', text: '剛才的目標還沒填完，傳「繼續」就可以接著填。' });
    if (pro) return pro;
    const out = await handleChat(io, { text, data, eventId: ev.webhookEventId });
    return out && out.unbound ? [unboundCard(env)] : out;
  } catch {
    return [{ type: 'text', text: '連線不穩，剛才那一則沒有記到，請再傳一次。' }];
  }
}

/**
 * 平時的一般訊息：關鍵字對不上時，用意圖判斷決定要給哪一張卡片。
 * 回傳 null 表示照原本的關鍵字規則（未開啟、試跑、連不上、群組、本來就是明確關鍵字）
 */
const IDLE_CMD = { add_goal: ['新增目標', '新增目標'], edit_goal: ['修改立好的目標', '修改目標'], report: ['回報本月進度', '回報'], stars: ['看我的星級', '星級'], print: ['列印呈表', '呈表'], profile: ['修改我的資料', '修改資料'], bind: ['綁定愿力表', '綁定'] };
const RE_EDIT_GOAL = /^(我要|我想)?(修改|更改|改)(我的|之前寫的)?(目標|關鍵成果)$/;
function editGoalCard(env) {
  return flex('修改立好的目標：請打開愿力表', {
    type: 'bubble',
    body: { type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm', contents: [T('修改立好的目標', { size: 'lg', weight: 'bold', color: C.ink }), T('打開愿力表後，到「其他功能」按「修改我寫的內容」。', { size: 'sm', color: C.ink2, margin: 'md' })] },
    footer: { type: 'box', layout: 'vertical', contents: [uriBtn('打開我的愿力表', appUrl(env, 'overview'))] },
  });
}
async function smartReply(env, ev) {
  if (modeOf(env) === 'off' || ev.type !== 'message' || ev.source?.type !== 'user') return null;
  const s = String(ev.message.text || '').normalize('NFKC').replace(/\s+/g, '');
  if (!s || Array.from(s).length > MAX_LEN || RE_MENU.test(s)) return null;
  const on = modeOf(env) === 'on';
  if (on && RE_EDIT_GOAL.test(s)) return [editGoalCard(env)];
  if ([...Object.values(EXAMPLES), '我的姓名要更正'].includes(s)) return null; // 示範句照關鍵字規則就能處理
  const r = await judge(env, { kind: 'idle' }, ev.message.text);
  if (!r) return null;
  const level = levelOf(env, r);
  const cmd = IDLE_CMD[r.intent];
  if (level === 'do' && r.intent === 'thanks') return [{ type: 'text', text: '收到，感謝您。需要時再傳訊息給我就可以。' }];
  if (level === 'unsure' || !cmd) return [helpCard(env, r.intent !== 'help')];
  if (level === 'ask') {
    const picks = Object.entries(r.probs).filter(([k, p]) => IDLE_CMD[k] && (k === r.intent || p >= 0.15)).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => IDLE_CMD[k]);
    if (!picks.length) picks.push(cmd);
    return [flex(`您是想要「${picks[0][0]}」嗎？`, {
      type: 'bubble',
      body: { type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm', contents: [T('跟您確認一下', { size: 'xs', color: C.mute }), T(picks.length > 1 ? '您想做的是哪一件？' : `您是想要「${picks[0][0]}」嗎？`, { size: 'lg', weight: 'bold', color: C.ink })] },
      footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [...picks.map(([label, t], i) => ({ ...msgBtn(label, t, i ? 'secondary' : 'primary'), ...(i ? {} : { color: C.deep }) })), msgBtn('都不是，看其他功能', '怎麼用')] },
    })];
  }
  if (r.intent === 'edit_goal') return [editGoalCard(env)];
  if (r.intent === 'bind') return bindReply(env, ev.source.userId, cmd[1]);
  if (r.intent === 'add_goal' || r.intent === 'profile') return chatReply(env, { ...ev, message: { ...ev.message, text: cmd[1] } });
  return buildReply(env, ev.source.userId, cmd[1]);
}

/* ---------------- 綁定碼、團隊與年度 ---------------- */
/** 講師端讀不到別人的資料，所以由這裡比對綁定碼，只回傳姓名、單位、是否已被綁定 */
async function bindLookup(env, raw) {
  const code = normCode(raw);
  if (!code) return { found: null };
  const lec = (await fetchLecturers(env)).find((l) => normCode(l.bindCode) === code);
  return { found: lec ? { id: lec.id, name: lec.name || '', unit: lec.unit || '', lineUid: Boolean(lec.lineUid) } : null };
}
/** 這個帳號送出、還沒審核的綁定申請 */
async function bindStatus(env, uid) {
  const all = (await dbGet(env, 'bindRequests')) || {};
  for (const id of Object.keys(all).filter((k) => all[k] && all[k][uid])) {
    const lec = await dbGet(env, `lecturers/${id}`);
    if (lec && !lec.lineUid) return { pending: { id, name: lec.name || '', unit: lec.unit || '' } };
  }
  return { pending: null };
}
async function isSys(env, uid) {
  const a = await dbGet(env, `admins/${encodeURIComponent(uid)}`);
  return Boolean(a && a.role === 'sys' && a.status === 'active');
}
/** 建立新團隊的資料區；只有原本團隊的系統管理員可以做，建立的人先當第一位系統管理員 */
async function createTeam(env, uid, body) {
  if (env.TEAM === HOME) return { error: '這個團隊不能從這裡建立', status: 400 };
  if (!(await isSys({ ...env, VOW_ROOT: HOME.root }, uid))) return { error: `只有${HOME.name}的系統管理員可以建立新團隊`, status: 403 };
  const units = (Array.isArray(body.units) ? body.units : []).map((u) => String(u).trim()).filter(Boolean);
  if (!units.length || units.length > 60 || new Set(units).size !== units.length) return { error: '請填單位，每行一個，不能重複', status: 400 };
  if (units.some((u) => u.length > 30 || /[.#$/[\]]/.test(u))) return { error: '單位名稱最多 30 字，不能有 . # $ / [ ]', status: 400 };
  const name = String(body.name || '').trim().slice(0, 30) || '系統管理員';
  const title = String(body.title || '').trim().slice(0, 40);
  const r = await dbCreateRoot(env, env.VOW_ROOT, {
    settings: { bootstrapped: true, units: units.map((u) => ({ name: u, lead: '', active: true })), ...(title ? { print: { title } } : {}) },
    admins: { [uid]: { name, role: 'sys', status: 'active', createdAt: Date.now() } },
    // 先關著，由該團隊自己決定要不要開
    reminderRules: {
      r1: { name: '每月提醒未回報', day: 25, hour: 19, target: 'pending', kind: 'reminder', active: false },
      r2: { name: '截止前一天提醒', day: 'deadline-1', hour: 19, target: 'pending', kind: 'reminder', active: false },
    },
    audit: { a0: { t: Date.now(), uid, who: name, type: '帳號', what: `建立團隊「${env.TEAM.name}」`, from: '', to: '' } },
  });
  return r === 'ok' ? { ok: true } : r === 'exists' ? { error: '這個團隊已經建立過了', status: 409 } : { error: '寫入失敗，請稍後再試', status: 502 };
}
/** 年度結轉：資料庫規則不允許網頁直接建立新的資料位置，所以由這裡寫入 */
async function rollover(env, uid, body) {
  if (!(await isSys(env, uid))) return { error: '只有系統管理員可以做年度結轉', status: 403 };
  const d = body.data;
  if (!d || !d.settings || !d.lecturers || !d.admins || !d.admins[uid]) return { error: '結轉資料不完整，請重新整理後再試', status: 400 };
  const next = env.TEAM.root.replace(/20\d\d$/, String(env.TEAM.year + 1));
  if (next === env.TEAM.root) return { error: 'teams.js 的 root 沒有以年度結尾', status: 400 };
  const pick = Object.fromEntries(['settings', 'admins', 'lecturers', 'reminderRules', 'unitMeta', 'bindRequests'].filter((k) => d[k]).map((k) => [k, d[k]]));
  const r = await dbCreateRoot(env, next, pick);
  return r === 'ok' ? { ok: true, root: next } : r === 'exists' ? { error: `「${next}」已經建立過了，沒有覆蓋`, status: 409 } : { error: '寫入失敗，請稍後再試', status: 502 };
}

async function lineReply(env, replyToken, messages) {
  const msgs = messages.slice(0, 5);
  // 問答填寫中的題目自帶「上一題／取消」，不要換成一般選單
  msgs[msgs.length - 1] = { quickReply: QUICK_REPLY, ...msgs[msgs.length - 1] };
  return fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.LINE_MESSAGING_TOKEN}` },
    body: JSON.stringify({ replyToken, messages: msgs }),
  });
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runAllSchedules(env));
  },

  async fetch(request, baseEnv) {
    let env = teamEnv(baseEnv, HOME);
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': origin === env.ALLOWED_ORIGIN ? origin : env.ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      Vary: 'Origin',
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), {
        status,
        headers: { 'Content-Type': 'application/json', ...cors },
      });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

    // 1. LINE Official Account Webhook (由 LINE 平台呼叫，不檢查瀏覽器 Origin)
    //    原本的團隊用 /line/webhook，其他團隊用 /line/webhook/<團隊代號>
    const hook = /^\/line\/webhook(?:\/([a-z0-9]+))?$/.exec(url.pathname);
    if (hook) {
      const team = teamOf(hook[1]);
      if (!team) return json({ error: 'unknown team' }, 404);
      env = teamEnv(baseEnv, team);
      if (team !== HOME && !(env.LINE_MESSAGING_TOKEN && env.LINE_MESSAGING_SECRET)) return json({ error: 'team not configured' }, 503);
      try {
        const raw = await request.text();
        const okSig = await verifyLineSignature(env, raw, request.headers.get('x-line-signature'));
        if (!okSig) return json({ error: 'bad signature' }, 401);
        const payload = JSON.parse(raw || '{}');
        const events = Array.isArray(payload.events) ? payload.events : [];
        for (const ev of events) {
          if (!ev.replyToken || !env.LINE_MESSAGING_TOKEN) continue;
          const userId = ev.source && ev.source.userId;
          if (ev.type === 'follow') {
            const { lec } = await findLecturerByLineUser(env, userId);
            await lineReply(env, ev.replyToken, [lec ? welcomeCard(env, lec) : unboundCard(env)]);
          } else if (ev.type === 'message' && ev.message?.type === 'audio' && ev.source?.type === 'user') {
            await lineReply(env, ev.replyToken, [{ type: 'text', text: '不好意思，我還聽不懂語音訊息。\n請用打字的，或按手機鍵盤上的麥克風，用說的變成文字再傳給我。' }]);
          } else if ((ev.type === 'message' && ev.message?.type === 'text') || ev.type === 'postback') {
            const done = await pendingResult(env, ev);
            let out = await chatReply(env, ev);
            const other = !out;
            if (!out && ev.type === 'message' && ev.source?.type === 'user') out = await bindReply(env, userId, ev.message.text);
            if (!out) out = await smartReply(env, ev);
            if (!out) out = await buildReply(env, userId, ev.type === 'postback' ? ev.postback?.data || '' : ev.message.text);
            if (other && ev.paused && out.length) out = [...out, { type: 'text', text: '剛才的目標還沒填完，傳「繼續」就可以接著填。' }];
            if (!out.length) continue; // LINE 重送的同一則
            const sent = await lineReply(env, ev.replyToken, done ? [resultMessage(done.result), ...out] : out);
            if (done && sent.ok) await dbPut(env, done.path, null).catch(() => {});
          }
        }
        return json({ ok: true });
      } catch {
        return json({ error: 'webhook error' }, 500);
      }
    }

    // 其餘端點限允許的前端 Origin 呼叫
    if (origin !== env.ALLOWED_ORIGIN) return json({ error: 'origin not allowed' }, 403);

    // 2. LINE Login OAuth / LIFF 換取 Firebase Custom Token
    if (url.pathname === '/auth/line' || url.pathname === '/') {
      try {
        const { code, redirectUri, idToken: directIdToken } = await request.json();
        let idToken = directIdToken;

        if (!idToken) {
          if (!code || !redirectUri || !String(redirectUri).startsWith(env.ALLOWED_ORIGIN)) {
            return json({ error: 'bad request' }, 400);
          }
          const tok = await fetch('https://api.line.me/oauth2/v2.1/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              grant_type: 'authorization_code',
              code,
              redirect_uri: redirectUri,
              client_id: env.LINE_CHANNEL_ID,
              client_secret: env.LINE_CHANNEL_SECRET,
            }),
          }).then((r) => r.json());
          idToken = tok.id_token;
        }

        if (!idToken) return json({ error: 'LINE 沒有回傳身分，請重新登入' }, 401);
        const who = await verifyLineIdToken(idToken, env.LINE_CHANNEL_ID);
        if (!who.sub) return json({ error: 'LINE 身分驗證失敗' }, 401);

        const token = await createFirebaseCustomToken(env, `line:${who.sub}`);
        return json({ token, lineUserId: who.sub, name: who.name || '' });
      } catch {
        return json({ error: '登入後端發生錯誤' }, 500);
      }
    }

    // 3. 單人 Push API（僅發送給單一指定 LINE User ID，不使用群發推播）
    //    { toLineUserId, kind: 'reminder' | 'stars', lecturerId, month } → Flex 卡片
    //    { toLineUserId, messageText } → 純文字（舊版相容）
    if (url.pathname === '/line/push') {
      try {
        const { team: teamId, toLineUserId, messageText, kind, lecturerId, month } = await request.json();
        if (!teamOf(teamId)) return json({ error: '找不到這個團隊' }, 400);
        env = teamEnv(baseEnv, teamOf(teamId));
        const to = stripLine(toLineUserId);
        if (!to) return json({ error: 'missing parameters' }, 400);
        if (!env.LINE_MESSAGING_TOKEN) return json({ error: 'LINE_MESSAGING_TOKEN not configured' }, 501);

        // 只有已登入的管理者可以推播：驗證 Firebase ID Token → 查 admins/{uid}
        const idToken = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
        const uid = await verifyFirebaseIdToken(env, idToken);
        if (!uid) return json({ error: '請先登入' }, 401);
        const admin = await dbGet(env, `admins/${encodeURIComponent(uid)}`).catch(() => null);
        const isSelf = stripLine(uid) === to;
        if (!admin || admin.status !== 'active') {
          if (!isSelf) return json({ error: '沒有推播權限' }, 403);
        }
        const wide = admin && (admin.role === 'sys' || admin.role === 'super');
        if (admin && !wide && admin.role !== 'unit' && !isSelf) return json({ error: '你的角色不能發送提醒' }, 403);

        await loadSettings(env);
        let messages = null;
        if (kind && lecturerId) {
          const list = await fetchLecturers(env);
          const lec = list && list.find((l) => l.id === lecturerId);
          if (!lec) return json({ error: '找不到講師' }, 404);
          // 只允許推給該講師本人綁定的 LINE 帳號，且單位負責人只能推自己單位
          if (stripLine(lec.lineUid) !== to) return json({ error: '收件者與講師綁定的 LINE 帳號不符' }, 403);
          if (!wide && !(admin && admin.units && admin.units[lec.unit])) return json({ error: '不是你負責的單位' }, 403);
          const m = Math.min(12, Math.max(1, Number(month) || vowMonth(env)));
          const card = kind === 'stars' ? starsCard(env, lec) : reportCard(env, lec, m, true);
          messages = messageText ? [{ type: 'text', text: String(messageText).slice(0, 1000) }, card] : [card];
        } else {
          // 純文字只允許傳給自己（「先傳給自己看」測試用）
          if (!isSelf) return json({ error: '純文字訊息只能傳給自己測試' }, 403);
          if (!messageText) return json({ error: 'missing parameters' }, 400);
          messages = [{ type: 'text', text: String(messageText).slice(0, 1000) }];
        }

        const pushRes = await linePush(env, to, messages);
        if (!pushRes.ok) {
          const errBody = await pushRes.text();
          return json({ error: 'LINE Push 失敗', detail: errBody }, pushRes.status);
        }
        return json({ ok: true });
      } catch {
        return json({ error: 'Push 後端發生錯誤' }, 500);
      }
    }

    // 4. 綁定碼查詢、建立團隊、年度結轉（都要登入）
    if (['/bind/lookup', '/bind/status', '/team/create', '/team/rollover'].includes(url.pathname)) {
      try {
        const body = await request.json();
        const team = teamOf(body.team);
        if (!team) return json({ error: '找不到這個團隊' }, 400);
        env = teamEnv(baseEnv, team);
        const uid = await verifyFirebaseIdToken(env, (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''));
        if (!uid) return json({ error: '請先登入' }, 401);
        if (url.pathname === '/bind/lookup') return json(await bindLookup(env, body.code));
        if (url.pathname === '/bind/status') return json(await bindStatus(env, uid));
        const r = await (url.pathname === '/team/create' ? createTeam(env, uid, body) : rollover(env, uid, body));
        return json(r.error ? { error: r.error } : r, r.status || 200);
      } catch {
        return json({ error: '後端發生錯誤，請稍後再試' }, 500);
      }
    }

    return json({ error: 'not found' }, 404);
  },
};

// 供本機測試使用（Cloudflare 不會呼叫）
export const __test = { ruleTargetMonth, deadlineOf, reportStatus, fillTpl, rateToStars, teamEnv, runAllSchedules, starsCard, reportCard, welcomeCard, unboundCard, helpCard, printCard, buildReply, krProgress, lecturerStats };
