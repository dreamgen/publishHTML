// 排程（Cron 每天 03:17 UTC）：清除過期活動的照片與過期匯入清單
import { deleteAt, getConfig, saveConfig } from './config.js';
import { purgePhotos } from './stats.js';
import { onEventPurged } from './gphotos.js';
import { onDriveEventPurged } from './gdrive.js';
import { onUserDrivePurged } from './userdrive.js';
import { releaseSeat } from './plan.js';

const IMPORT_TTL_MS = 24 * 3600 * 1000;

export async function cleanExpiredImports(env, id, now = Date.now()) {
  let deleted = 0;
  let cursor;
  do {
    const page = await env.PHOTOS.list({ prefix: `events/${id}/imports/`, cursor, limit: 1000 });
    const expired = [];
    for (const o of page.objects || []) {
      let isExpired = false;
      if (o.uploaded) {
        const upMs = new Date(o.uploaded).getTime();
        if (Number.isFinite(upMs) && now - upMs > IMPORT_TTL_MS) isExpired = true;
      }
      if (!isExpired) {
        try {
          const obj = await env.PHOTOS.get(o.key);
          const d = obj ? await obj.json() : null;
          if (!d || now - (d.at || 0) > IMPORT_TTL_MS) isExpired = true;
        } catch {
          isExpired = true;
        }
      }
      if (isExpired) expired.push(o.key);
    }
    if (expired.length) {
      await env.PHOTOS.delete(expired);
      deleted += expired.length;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return deleted;
}

export async function runPurge(env, now = Date.now()) {
  const summary = { checked: 0, purged: [], expired_imports: 0 };
  let cursor;
  do {
    // 用 delimiter 只列出各活動資料夾，避免掃過所有照片
    const page = await env.PHOTOS.list({ prefix: 'events/', delimiter: '/', cursor, limit: 1000 });
    for (const prefix of page.delimitedPrefixes || []) {
      const id = prefix.slice('events/'.length).replace(/\/$/, '');
      try {
        const cfg = await getConfig(env, id);
        if (!cfg) continue;
        summary.checked++;
        if (cfg.deleted_at) {
          // 已刪除的活動：補刪先前中斷或上傳途中留下的殘檔與索引
          await purgePhotos(env, id);
          if (cfg.album && cfg.album.code) await env.PHOTOS.delete(`codes/a/${cfg.album.code}`);
          await onEventPurged(env, id);
          await onDriveEventPurged(env, id);
          await onUserDrivePurged(env, id);
          await releaseSeat(env, cfg);
          continue;
        }
        const del = deleteAt(cfg);
        if (!del || Date.parse(del) > now) {
          summary.expired_imports += await cleanExpiredImports(env, id, now);
          continue;
        }
        // 先標記 deleted_at 讓上傳立即關閉（條件寫入，與管理端並行修改時本次跳過、明天再試）
        cfg.deleted_at = new Date(now).toISOString();
        await saveConfig(env, cfg);
        await env.PHOTOS.delete(`codes/u/${cfg.upload_code}`); // 上傳連結失效
        if (cfg.album && cfg.album.code) await env.PHOTOS.delete(`codes/a/${cfg.album.code}`); // 相簿連結失效
        await purgePhotos(env, id);
        await onEventPurged(env, id); // 撤銷 Google 相簿授權（相簿裡的照片保留在主辦者帳號）
        await onDriveEventPurged(env, id); // 清除全站雲端硬碟資料夾映射（影片實體保留在 Drive）
        await onUserDrivePurged(env, id); // 清掉主辦者雲端硬碟的授權（已存的照片保留）
        await releaseSeat(env, cfg); // 訪客活動讓出名額
        summary.purged.push(id);
      } catch (e) {
        console.error('purge failed', id, e && e.message);
      }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  console.log('scheduled purge', JSON.stringify(summary));
  return summary;
}
