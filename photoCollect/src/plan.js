// 訪客方案：Google 登入就能建立的小型活動（不需建立密碼）。限制一律在伺服器端強制，前端只負責顯示。
// config：cfg.plan = 'guest'；cfg.guest = { drive_linked: bool }。沒有 plan 欄位＝正式活動（舊資料不受影響）。
// 名額索引：guest/u/{sub} → { event_id, at }；一個帳號一把鑰匙，用條件寫入確保同時只有一場，全站場數＝鑰匙數。
import { HttpError, json } from './util.js';

const DAY = 86_400_000;
export const GUEST = Object.freeze({
  max_photos: 100, // 一開始的張數
  linked_photos: 300, // 連結自己的雲端硬碟後
  open_days: 30, // 從開放起最長幾天
  retention_days: 14, // 截止後幾天刪除
  within_days: 90, // 建立後最晚幾天內要截止（避免名額被長期占住）
  max_mb: 15, // 單張上限（一律壓縮，正常約 1 MB）
  import_daily: 300,
  site_max: 50, // 全站同時幾場
});
const HOLD_MS = 60_000; // 剛占名額、設定還沒寫好的寬限

export const GUEST_NOTICE = '照片只用於製作本活動回顧 MV；雲端照片將於 {delete_date} 自動刪除。上傳的照片只有主辦者看得到。';

export const isGuest = (cfg) => !!cfg && cfg.plan === 'guest';
export const guestLimit = (msg) => new HttpError(403, 'guest_limit', msg);
export const guestEnabled = (env) => String(env.GUEST_MODE ?? '1').trim() !== '0';
export const guestGphotos = (env) => String(env.GUEST_GPHOTOS ?? '0').trim() === '1';
export const guestMaxPhotos = (cfg) => (cfg.guest && cfg.guest.drive_linked ? GUEST.linked_photos : GUEST.max_photos);

// ---------- 名額 ----------
const PREFIX = 'guest/u/';
const seatKey = (sub) => `${PREFIX}${encodeURIComponent(sub)}`;

export async function seatCount(env) {
  return (await env.PHOTOS.list({ prefix: PREFIX, limit: 1000 })).objects.length;
}

// 占名額；getConfig 由呼叫端傳入（避免循環引用）。同帳號已有一場進行中 → 409 guest_exists
export async function takeSeat(env, sub, eventId, getConfig) {
  const body = JSON.stringify({ event_id: eventId, at: Date.now() });
  const cur = await env.PHOTOS.get(seatKey(sub));
  if (cur) {
    const d = await cur.json().catch(() => null);
    const old = d && d.event_id ? await getConfig(env, d.event_id) : null;
    const alive = old ? isGuest(old) && !old.deleted_at : !!d && Date.now() - (d.at || 0) < HOLD_MS;
    if (alive) throw new HttpError(409, 'guest_exists', '你已經有一場訪客活動。刪除它的照片，或升級成正式活動後，才能再建立一場。');
    const r = await env.PHOTOS.put(seatKey(sub), body, { onlyIf: { etagMatches: cur.etag } });
    if (r === null) throw new HttpError(409, 'guest_exists', '另一個視窗正在建立訪客活動，請稍候再試。');
    return;
  }
  if (await seatCount(env) >= GUEST.site_max) throw new HttpError(409, 'guest_full', '訪客活動的名額目前滿了，請過幾天再試，或用建立密碼建立正式活動。');
  const r = await env.PHOTOS.put(seatKey(sub), body, { onlyIf: { etagDoesNotMatch: '*' } });
  if (r === null) throw new HttpError(409, 'guest_exists', '另一個視窗正在建立訪客活動，請稍候再試。');
}

// 活動刪除或升級時讓出名額；只刪仍指向這場活動的鑰匙
export async function releaseSeat(env, cfg) {
  const sub = cfg && cfg.guest && cfg.owner && cfg.owner.sub;
  if (!sub) return;
  const cur = await env.PHOTOS.get(seatKey(sub));
  if (!cur) return;
  const d = await cur.json().catch(() => null);
  if (d && d.event_id === cfg.id) await env.PHOTOS.delete(seatKey(sub));
}

// ---------- 設定 ----------
const iso = (ms) => new Date(ms).toISOString();

// 把訪客活動固定的欄位寫回去（建立、每次修改設定後都跑）
export function enforceGuest(cfg, now = Date.now()) {
  if (!isGuest(cfg)) return cfg;
  const u = cfg.upload;
  u.max_photos = guestMaxPhotos(cfg);
  u.retention_days = GUEST.retention_days;
  u.max_mb = GUEST.max_mb;
  u.import_daily = GUEST.import_daily;
  u.video_enabled = false;
  // 手動開放：從現在起算
  if (u.mode === 'open' && (!u.opens_at || Date.parse(u.opens_at) > now)) u.opens_at = iso(now);
  const created = Date.parse(cfg.created_at);
  const from = u.opens_at ? Date.parse(u.opens_at) : created;
  const last = Math.min(from + GUEST.open_days * DAY, created + GUEST.within_days * DAY);
  if (!u.closes_at || Date.parse(u.closes_at) > last) u.closes_at = iso(last);
  return cfg;
}

export function makeGuest(cfg) {
  cfg.plan = 'guest';
  cfg.guest = { drive_linked: false };
  cfg.upload.notice = GUEST_NOTICE; // 不收影片，告知文字不提影片
  return enforceGuest(cfg);
}

// 修改設定前的檢查：不開放的功能直接說明，不要默默忽略
const some = (v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null);
export function checkGuestPatch(cfg, body) {
  if (!isGuest(cfg)) return;
  if (some(body.rotations)) throw guestLimit('輪站課程是正式活動的功能，升級後就能使用。');
  if (some(body.tag_sets) || some(body.urgent) || body.group_rule !== undefined || body.auto_rules !== undefined || body.free_tags !== undefined) {
    throw guestLimit('自訂標籤與拍攝平衡是正式活動的功能，升級後就能使用。');
  }
  const u = body.upload;
  if (!u || typeof u !== 'object') return;
  if (u.video_enabled === true) throw guestLimit('訪客活動不能收影片，升級成正式活動後就能使用。');
  const ms = (v) => (typeof v === 'string' ? Date.parse(v) : NaN);
  const opens = u.opens_at !== undefined ? ms(u.opens_at) : ms(cfg.upload.opens_at);
  const closes = u.closes_at !== undefined ? ms(u.closes_at) : NaN;
  if (isNaN(closes)) return;
  const created = Date.parse(cfg.created_at);
  if (closes > (isNaN(opens) ? created : opens) + GUEST.open_days * DAY + 60_000) throw guestLimit(`訪客活動最長開放 ${GUEST.open_days} 天，請把截止時間改早一點。`);
  if (closes > created + GUEST.within_days * DAY) throw guestLimit(`訪客活動要在建立後 ${GUEST.within_days} 天內截止。`);
}

// 升級成正式活動：照片、連結、QR Code 都不變，只換限制
export function upgradeToFull(cfg, fullNotice) {
  cfg.plan = 'full';
  if (cfg.upload.notice === GUEST_NOTICE) cfg.upload.notice = fullNotice; // 沒改過就換成含影片說明的範本
  Object.assign(cfg.upload, { max_photos: 5000, max_mb: 30, import_daily: 1500, video_enabled: true });
}

// 用掉幾個名額：已排除的不算，讓主辦者能空出位置；但雲端實際存放的總量最多是上限的 1.5 倍
export function guestUsed(cfg, total, excluded) {
  return Math.max(total - excluded, total - Math.floor(cfg.upload.max_photos / 2));
}

// 管理頁要顯示的方案資訊；正式活動回 null
export function guestView(env, cfg, used) {
  if (!isGuest(cfg)) return null;
  return {
    max_photos: cfg.upload.max_photos, linked_photos: GUEST.linked_photos, used, left: Math.max(0, cfg.upload.max_photos - used),
    drive_linked: !!(cfg.guest && cfg.guest.drive_linked), open_days: GUEST.open_days, retention_days: GUEST.retention_days, gphotos: guestGphotos(env),
  };
}

// GET /api/plans：首頁用來決定要不要顯示訪客選項
export async function plans(env, loginOn) {
  const on = guestEnabled(env) && loginOn;
  return json({
    guest: {
      enabled: on, full: on ? await seatCount(env) >= GUEST.site_max : false,
      max_photos: GUEST.max_photos, linked_photos: GUEST.linked_photos, open_days: GUEST.open_days, retention_days: GUEST.retention_days,
    },
  });
}
