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
 *   VOW_ROOT                   資料根節點，預設 vow2026
 *
 * UI v2（2026-12）：Webhook 改回覆 Flex 卡片（星級卡／本月回報卡／歡迎卡／說明卡）＋ 快速回覆按鈕；
 * 管理端「提醒」改由 Worker 讀取講師資料後組成 Flex 提醒卡單人 Push。
 */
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
  const token = await getGoogleAccessToken(env);
  const db = (env.FIREBASE_DATABASE_URL || DEFAULT_DB_URL).replace(/\/$/, '');
  const root = env.VOW_ROOT || 'vow2026';
  const res = await fetch(`${db}/${root}/lecturers.json?access_token=${encodeURIComponent(token)}`);
  if (!res.ok) throw new Error('db read failed');
  const data = (await res.json()) || {};
  return Object.entries(data).map(([id, v]) => ({ id, ...(v || {}) }));
}

function stripLine(uid) {
  return String(uid || '').replace(/^line:/, '');
}

async function findLecturerByLineUser(env, userId) {
  try {
    const list = await fetchLecturers(env);
    if (!list) return { lec: null, ok: false };
    const lec = list.find((l) => stripLine(l.lineUid) === userId) || null;
    return { lec, ok: true };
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
function rateToStars(rate) {
  if (rate <= 0) return { stars: 0, badge: '尚未啟動' };
  if (rate < 20) return { stars: 1, badge: '發心起步' };
  if (rate < 40) return { stars: 2, badge: '持續精進' };
  if (rate < 60) return { stars: 3, badge: '穩步前行' };
  if (rate < 75) return { stars: 3.5, badge: '漸入佳境' };
  if (rate < 85) return { stars: 4, badge: '精進標竿' };
  if (rate < 100) return { stars: 4.5, badge: '即將圓滿' };
  return { stars: 5, badge: '功德圓滿' };
}
function goalStats(g) {
  const krs = g.krs || [];
  if (!krs.length) return { rate: 0, ...rateToStars(0) };
  const rate = Math.min(100, Math.round(krs.reduce((a, k) => a + krProgress(k), 0) / krs.length));
  return { rate, ...rateToStars(rate) };
}
function lecturerStats(lec) {
  const goals = lec.goals || [];
  if (!goals.length) return { rate: 0, ...rateToStars(0) };
  const rate = Math.min(100, Math.round(goals.reduce((a, g) => a + goalStats(g).rate, 0) / goals.length));
  return { rate, ...rateToStars(rate) };
}
function pendingKrs(lec, m) {
  const out = [];
  (lec.goals || []).forEach((g) => (g.krs || []).forEach((k) => { if (!hasVal(k, m)) out.push(k); }));
  return out;
}
function taipeiMonth() {
  return new Date(Date.now() + 8 * 3600 * 1000).getUTCMonth() + 1;
}

/* ---------------- Flex 訊息 ---------------- */
function appUrl(env, tab) {
  const base = env.APP_URL || `${env.ALLOWED_ORIGIN}/publishHTML/lecturerVow/pwa.html`;
  return tab ? `${base}${base.includes('?') ? '&' : '?'}tab=${tab}` : base;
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
    ['本月回報', '回報'],
    ['我的星級', '星級'],
    ['呈表列印', '呈表'],
    ['怎麼用', '怎麼用'],
  ].map(([label, text]) => ({ type: 'action', action: { type: 'message', label, text } })),
};
function flex(altText, contents) {
  return { type: 'flex', altText: altText.slice(0, 400), contents };
}

function starsCard(env, lec) {
  const st = lecturerStats(lec);
  const m = taipeiMonth();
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
        : [T('還沒有愿力目標，打開愿力表新增第一個小目標吧。', { size: 'sm', color: C.ink2 })],
    },
    footer: { type: 'box', layout: 'vertical', contents: [uriBtn(`去回報 ${m} 月`, appUrl(env, 'monthly'), 'link')] },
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
      contents: [T(head, { size: 'xs', color: C.mute }), T(`${lec.name} 講師吉祥`, { size: 'lg', weight: 'bold', color: C.ink, margin: 'xs' }), ...body],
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
      contents: [T('已完成綁定', { size: 'lg', weight: 'bold', color: '#FFFFFF' }), T('以後打開這裡就能回報', { size: 'sm', color: '#EEF1EA' })],
    },
    body: {
      type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px',
      contents: [
        row('講師', lec.name || ''),
        row('單位', lec.unit || ''),
        row('綁定碼', lec.bindCode || lec.id),
        { type: 'separator', margin: 'md' },
        T('點下方「功能選單」的「本月回報」，或直接傳「回報」兩個字給我。', { size: 'sm', color: C.ink2, margin: 'md' }),
      ],
    },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [uriBtn('打開我的愿力表', appUrl(env, 'overview')), msgBtn('怎麼使用？', '怎麼用', 'link')] },
  });
}

function unboundCard(env) {
  return flex('歡迎使用講師愿力表，請先綁定', {
    type: 'bubble',
    body: {
      type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm',
      contents: [
        T('歡迎使用講師愿力表', { size: 'lg', weight: 'bold', color: C.ink }),
        T('還找不到您的愿力表。請用下面的按鈕以 LINE 登入；在法會填過紙本的講師，登入後輸入綁定碼即可接續使用。', { size: 'sm', color: C.ink2, margin: 'md' }),
      ],
    },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [uriBtn('LINE 登入並綁定', appUrl(env)), msgBtn('怎麼使用？', '怎麼用', 'link')] },
  });
}

function helpCard() {
  return flex('需要什麼幫忙呢？可點選：本月回報、我的星級、呈表列印', {
    type: 'bubble',
    body: {
      type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm',
      contents: [
        T('需要什麼幫忙呢？', { size: 'lg', weight: 'bold', color: C.ink }),
        T('點選下面的按鈕，或傳關鍵字「回報」「星級」「呈表」給我。', { size: 'sm', color: C.ink2, margin: 'sm' }),
        { type: 'box', layout: 'vertical', spacing: 'sm', margin: 'lg', contents: [msgBtn('本月回報', '回報'), msgBtn('我的星級', '星級'), msgBtn('呈表列印', '呈表')] },
        T('有問題請洽所屬單位負責人', { size: 'xs', color: C.mute, margin: 'lg' }),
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

/** 關鍵字 → 回覆內容 */
async function buildReply(env, userId, rawText) {
  const txt = String(rawText || '').replace(/\s+/g, '');
  const want = /回報|進度|填寫|本月/.test(txt) ? 'report'
    : /星級|星等|愿力|願力|總覽|我的/.test(txt) ? 'stars'
      : /呈表|列印|印/.test(txt) ? 'print'
        : 'help';
  if (want === 'help') return [helpCard()];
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
  if (want === 'report') return [reportCard(env, lec, taipeiMonth(), false)];
  return [starsCard(env, lec)];
}

async function lineReply(env, replyToken, messages) {
  const msgs = messages.slice(0, 5);
  msgs[msgs.length - 1] = { ...msgs[msgs.length - 1], quickReply: QUICK_REPLY };
  return fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.LINE_MESSAGING_TOKEN}` },
    body: JSON.stringify({ replyToken, messages: msgs }),
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': origin === env.ALLOWED_ORIGIN ? origin : env.ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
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
    if (url.pathname === '/line/webhook') {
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
          } else if (ev.type === 'message' && ev.message?.type === 'text') {
            await lineReply(env, ev.replyToken, await buildReply(env, userId, ev.message.text));
          } else if (ev.type === 'postback') {
            await lineReply(env, ev.replyToken, await buildReply(env, userId, ev.postback?.data || ''));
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
        const { toLineUserId, messageText, kind, lecturerId, month } = await request.json();
        const to = stripLine(toLineUserId);
        if (!to) return json({ error: 'missing parameters' }, 400);
        if (!env.LINE_MESSAGING_TOKEN) return json({ error: 'LINE_MESSAGING_TOKEN not configured' }, 501);

        let messages = null;
        if (kind && lecturerId) {
          try {
            const list = await fetchLecturers(env);
            const lec = list && list.find((l) => l.id === lecturerId);
            // 只允許推給該講師本人綁定的 LINE 帳號
            if (lec && stripLine(lec.lineUid) === to) {
              const m = Math.min(12, Math.max(1, Number(month) || taipeiMonth()));
              messages = [kind === 'stars' ? starsCard(env, lec) : reportCard(env, lec, m, true)];
            } else if (lec) {
              return json({ error: '收件者與講師綁定的 LINE 帳號不符' }, 403);
            }
          } catch {
            messages = null;
          }
        }
        if (!messages) {
          if (!messageText) return json({ error: 'missing parameters' }, 400);
          messages = [{ type: 'text', text: String(messageText).slice(0, 1000) }];
        }

        const pushRes = await fetch('https://api.line.me/v2/bot/message/push', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${env.LINE_MESSAGING_TOKEN}`,
          },
          body: JSON.stringify({ to, messages: messages.map((msg, i) => (i === messages.length - 1 ? { ...msg, quickReply: QUICK_REPLY } : msg)) }),
        });
        if (!pushRes.ok) {
          const errBody = await pushRes.text();
          return json({ error: 'LINE Push 失敗', detail: errBody }, pushRes.status);
        }
        return json({ ok: true });
      } catch {
        return json({ error: 'Push 後端發生錯誤' }, 500);
      }
    }

    return json({ error: 'not found' }, 404);
  },
};

// 供本機測試使用（Cloudflare 不會呼叫）
export const __test = { starsCard, reportCard, welcomeCard, unboundCard, helpCard, printCard, buildReply, krProgress, lecturerStats };
