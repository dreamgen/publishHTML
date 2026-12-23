// 訪客活動：頁首的剩餘張數與升級、「存回自己的帳號」（自己的 Google 雲端硬碟）、從自己的帳號匯入
import { h, mount, fmtDateTime, toast } from './admin-common.js';

const WHY = {
  scope: '授權時沒有勾選「查看、編輯、建立及刪除這個應用程式使用的 Google 雲端硬碟檔案」，請再連結一次並勾選。',
  refresh: 'Google 沒有發出長期授權。請到 Google 帳號的「第三方應用程式與服務」移除本站後，再連結一次。',
  nonce: '請在同一個瀏覽器完成授權。',
  state: '授權逾時，請再連結一次。',
  event: '活動不存在或已刪除。',
};
const LOCKED = '影片上傳、照片票選、輪站課程、標籤平衡、多人一起管理';

/** 頁首下方的配額列；正式活動隱藏 */
export function renderGuestBar(ctx, box) {
  let open = false;
  let busy = false;
  async function upgrade(secret) {
    if (busy) return;
    busy = true;
    try {
      const d = await ctx.api('/upgrade', { method: 'POST', headers: secret ? { 'X-Create-Secret': secret } : {} });
      open = false;
      toast('已升級成正式活動');
      ctx.apply(d);
      setTimeout(() => location.reload(), 900); // 各面板依正式活動重畫
    } catch (e) {
      if (e.status === 401) { if (!open) { open = true; draw(); } else if (secret) toast('建立密碼不正確', 'err'); } else toast(`升級失敗：${e.message}`, 'err');
    } finally { busy = false; }
  }
  function draw() {
    const g = ctx.data?.guest;
    box.hidden = !g;
    if (!g) { box.replaceChildren(); return; }
    if (box.contains(document.activeElement) && document.activeElement.matches('input')) return; // 正在輸入密碼
    const pct = Math.min(100, Math.round((g.used / g.max_photos) * 100));
    const pw = h('input', { class: 'input', type: 'password', autocomplete: 'off', 'aria-label': '建立密碼', placeholder: '建立密碼' });
    const form = h('form', { class: 'gs-up' }, pw, h('button', { type: 'submit', class: 'btn btn-primary' }, '升級'), h('button', { type: 'button', class: 'btn', onclick: () => { open = false; draw(); } }, '取消'));
    form.addEventListener('submit', (e) => { e.preventDefault(); if (pw.value.trim()) upgrade(pw.value.trim()); else pw.focus(); });
    mount(box,
      h('div', { class: 'gs-main' },
        h('span', { class: 'tag tag-role', text: '訪客活動' }),
        h('div', { class: 'gs-num' },
          h('b', { text: g.left ? `已收 ${g.used} 張，還可以收 ${g.left} 張` : `已收滿 ${g.max_photos} 張` }),
          h('div', { class: `meter${g.left <= g.max_photos * 0.1 ? ' low' : ''}`, 'aria-hidden': 'true' }, h('span', { style: `width:${pct}%` })),
          h('span', { class: 'small muted', text: !g.left
            ? `排除不要的照片可以空出位置${g.drive_linked ? '' : `；連結自己的雲端硬碟，上限會變成 ${g.linked_photos} 張`}。`
            : g.drive_linked ? `已連結雲端硬碟，上限 ${g.max_photos} 張。` : `連結自己的雲端硬碟，上限會從 ${g.max_photos} 變成 ${g.linked_photos} 張。` })),
        ctx.canWrite && !g.drive_linked ? h('button', { type: 'button', class: 'btn', onclick: () => ctx.switchTab('gphotos') }, '連結雲端硬碟') : null,
        ctx.isOwner && !open ? h('button', { type: 'button', class: 'btn', onclick: () => upgrade('') }, '升級成正式活動') : null),
      open ? h('div', { class: 'gs-open' }, form,
        h('p', { class: 'small muted', text: `升級後可以使用${LOCKED}。已收的照片、連結和 QR Code 都不變。` })) : null);
  }
  ctx.on(() => draw());
}

/** 「存回自己的帳號」面板用的卡片 */
export function createGuestCards(ctx, redraw) {
  let st = null;
  let err = '';
  let running = false;
  let stop = false;
  let msg = '';
  const ret = ctx.udReturn;
  if (ret) {
    if (ret.status === 'ok') toast(ctx.data?.guest ? `已連結雲端硬碟，照片上限變成 ${ctx.data.guest.linked_photos} 張` : '已連結雲端硬碟');
    else err = ret.status === 'denied' ? '你取消了授權，雲端硬碟還沒有連結。' : (WHY[ret.why] || '雲端硬碟連結失敗，請再試一次。');
  }

  async function load() {
    try { st = await ctx.api('/udrive'); } catch (e) { err = `讀取失敗：${e.message}`; }
    redraw();
  }
  async function connect() {
    try {
      const r = await ctx.api('/udrive/connect', { method: 'POST' });
      try { sessionStorage.setItem('mv.gp.return', location.hash); } catch { /* 私密模式 */ }
      location.href = r.auth_url;
    } catch (e) { toast(`無法開始連結：${e.message}`, 'err'); }
  }
  async function disconnect() {
    const ok = await ctx.ask({
      title: '中斷雲端硬碟連結', okLabel: '中斷連結', danger: true,
      body: `已經存進雲端硬碟的照片會留著。${ctx.data.guest ? '活動的照片上限會回到 100 張，已收的照片不受影響。' : ''}若要連授權也一起移除，請到 Google 帳號的「第三方應用程式與服務」移除本站。`,
    });
    if (!ok) return;
    try { st = await ctx.api('/udrive/disconnect', { method: 'POST' }); toast('已中斷連結'); await ctx.refresh(); } catch (e) { toast(`失敗：${e.message}`, 'err'); }
    redraw();
  }
  async function save(retry = false) {
    if (running) return;
    running = true; stop = false; err = ''; msg = '儲存中…'; redraw();
    let total = 0;
    let first = true;
    try {
      for (;;) {
        const r = await ctx.api('/udrive/sync', { method: 'POST', body: { limit: 6, retry_failed: retry && first } });
        first = false; st = r; total += r.added;
        msg = r.remaining ? `已存 ${total} 張，剩 ${r.remaining} 張` : '';
        redraw();
        if (!r.remaining || stop || (!r.added && !r.failed_now)) break;
      }
      toast(stop ? `已暫停，這次存了 ${total} 張` : `已存好，這次 ${total} 張`);
    } catch (e) { err = e.message; await load(); } finally { running = false; msg = ''; redraw(); }
  }

  function driveCard() {
    const del = ctx.data.delete_at ? fmtDateTime(ctx.data.delete_at).slice(0, 10) : '';
    const kids = [h('h2', { id: 'ud-h', class: 'h2', text: '存到我的 Google 雲端硬碟' })];
    if (err) kids.push(h('div', { class: 'warn', role: 'alert', text: err }));
    if (!st) return h('section', { class: 'card stack' }, ...kids, err ? null : h('div', { class: 'muted', text: '讀取中…' }));
    if (!st.enabled) return h('section', { class: 'card stack' }, ...kids, h('div', { class: 'warn', text: '這個網站還沒有設定雲端硬碟連結，請先用下方的「下載全部照片」。' }));
    if (!st.connected) {
      kids.push(
        h('div', { text: `${del ? `活動的照片會在 ${del} 自動刪除，` : ''}先存一份到自己的雲端硬碟，存過的照片不會跟著刪除。${ctx.data.guest ? '連結後，照片上限也會從 100 張變成 300 張。' : '只存照片，影片不會存。'}` }),
        h('div', { class: 'note', text: '本站只能看到自己建立的資料夾，看不到你原有的檔案。照片會用掉你的雲端硬碟空間。' }),
        ctx.canWrite ? h('div', {}, h('button', { type: 'button', class: 'btn btn-primary', onclick: connect }, st.need_reconnect ? '重新連結雲端硬碟' : '連結我的雲端硬碟')) : null);
      return h('section', { class: 'card stack', 'aria-labelledby': 'ud-h' }, ...kids);
    }
    const pct = st.eligible ? Math.round((st.saved / st.eligible) * 100) : 0;
    kids.push(
      h('div', { class: 'small muted', text: `已連結 ${st.account_email}` }),
      h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(st.eligible), 'aria-valuenow': String(st.saved), 'aria-label': '儲存進度' }, h('span', { style: `width:${pct}%` })),
      h('div', { role: 'status', text: msg || (!st.eligible ? '還沒有照片可以存。' : st.remaining ? `已存 ${st.saved} 張，還有 ${st.remaining} 張沒存。` : `${st.saved} 張都存好了。`) }),
      st.failed ? h('div', { class: 'gp-fail', text: `${st.failed} 張存不進去` }) : null,
      h('div', { class: 'row' },
        running ? h('button', { type: 'button', class: 'btn', onclick: () => { stop = true; msg = '這一批存完就停…'; redraw(); } }, '暫停')
          : h('button', { type: 'button', class: 'btn btn-primary', disabled: !ctx.canWrite || !st.remaining, onclick: () => save() }, st.saved ? '存新的照片' : '存一份到雲端硬碟'),
        st.failed && !running ? h('button', { type: 'button', class: 'btn', disabled: !ctx.canWrite, onclick: () => save(true) }, '重試') : null,
        st.folder_url && st.saved ? h('a', { class: 'btn', href: st.folder_url, target: '_blank', rel: 'noopener' }, '打開資料夾') : null),
      h('div', { class: 'small muted', text: '按一次存一次，不會自動存。之後又收到新照片，要再按一次。' }),
      ctx.canWrite && !running ? h('div', {}, h('button', { type: 'button', class: 'linklike', onclick: disconnect }, '中斷連結')) : null);
    return h('section', { class: 'card stack', 'aria-labelledby': 'ud-h' }, ...kids);
  }

  function importCard() {
    return h('section', { class: 'card stack', 'aria-labelledby': 'ui-h' },
      h('h2', { id: 'ui-h', class: 'h2', text: '從自己的帳號匯入' }),
      h('div', { text: '照片已經在你的 Google 相簿或雲端硬碟？在上傳頁貼上共用連結，就能勾選要用的照片。' }),
      ctx.data.is_open
        ? h('div', {}, h('a', { class: 'btn', href: `${ctx.uploadUrl()}#import`, target: '_blank', rel: 'noopener' }, '貼連結匯入'))
        : h('div', { class: 'note', text: '開放上傳後才能匯入。' }));
  }
  return { load, driveCard, importCard };
}
