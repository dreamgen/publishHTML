/* 講師愿力表 — 判斷現在是哪一個團隊，並把資料位置與年度填進 VOW_CONFIG（要在 config.js、teams.js 之後載入） */
(function (global) {
  'use strict';

  const cfg = global.VOW_CONFIG || (global.VOW_CONFIG = {});
  const list = global.VOW_TEAMS;
  const home = list[0];
  const isPwa = /pwa\.html$/.test(global.location.pathname);
  const KEEP = isPwa ? 'vow_team_pwa' : 'vow_team_admin'; // 兩端分開記：同一人在兩邊的團隊可以不同
  const byId = (id) => list.find((t) => t.id === String(id || '').toLowerCase()) || null;
  const read = (store) => { try { return byId(global[store].getItem(KEEP)); } catch { return null; } };
  const write = (store, id) => { try { global[store].setItem(KEEP, id); } catch { /* 只影響下次打開 */ } };

  const q = new URLSearchParams(global.location.search);
  // LIFF 第一次轉入時，原本的參數包在 liff.state 裡
  const inner = new URLSearchParams((q.get('liff.state') || '').replace(/^[^?]*\??/, ''));
  const param = (k) => q.get(k) || inner.get(k) || '';
  const oauth = /\.([a-z0-9]+)\.([01])$/.exec(q.get('state') || ''); // LINE 登入回來

  /** chosen：這個團隊是連結指定或使用者選過的，不用再問 */
  function resolve() {
    const url = byId(param('team'));
    if (url) return [url, true];
    if (oauth && byId(oauth[1])) return [byId(oauth[1]), oauth[2] === '1'];
    // 還沒有團隊之前發出去的圖文選單、綁定 QR Code、邀請連結
    if (q.has('liff.state') || param('bind') || param('invite')) return [home, true];
    if (read('sessionStorage')) return [read('sessionStorage'), true];
    return [read('localStorage') || home, false];
  }
  const [current, chosen] = resolve();
  if (chosen) write('sessionStorage', current.id);
  write('localStorage', current.id);
  cfg.root = current.root;
  cfg.year = current.year;

  global.VowTeam = {
    list,
    home,
    current,
    chosen,
    isHome: current === home,
    many: list.length > 1,
    noUnit: current.noUnit === true,
    /** 這支手機或電腦的暫存資料依團隊分開；原本的團隊沿用舊名稱，資料不會不見 */
    key: (name) => (current === home ? name : `${name}@${current.id}`),
    url: (page, id, extra) => `./${page}?${new URLSearchParams({ team: id, ...(extra || {}) })}`,
    switchTo(id) {
      const t = byId(id);
      if (!t) return;
      write('sessionStorage', t.id);
      write('localStorage', t.id);
      global.location.href = `${global.location.pathname}?team=${t.id}`;
    }
  };
})(window);
