// 貼共用連結匯入（Google 相簿／雲端硬碟）
import { $, el, pad } from './upload-core.js';

const SRC_NAME = { gphotos: 'Google 相簿', gdrive: '雲端硬碟' };
const IMP_ERR = {
  bad_source: '這不是可以匯入的連結。請貼 Google 相簿的分享連結（photos.app.goo.gl/…），或雲端硬碟資料夾連結（drive.google.com/drive/folders/…）。',
  album_not_public: '這個相簿沒有公開分享。請在 Google 相簿按「分享 → 建立連結」後，貼上新的連結。',
  drive_not_public: '讀不到這個雲端硬碟連結。請把一般存取權改成「知道連結的任何人」後再試。',
  drive_disabled: '這個活動還沒開放雲端硬碟匯入，請改貼 Google 相簿連結或直接上傳。',
  rate_limited: '操作太頻繁，請等一分鐘再試。',
};
const THUMB_PAGE = 120; // 一次畫幾格（其餘捲到底再補）
const fmtDur = (s) => {
  const sec = Math.round(Number(s) || 0);
  return sec ? `▶ ${Math.floor(sec / 60)}:${pad(sec % 60)}` : '▶ 影片';
};

// 連結匯入一張：伺服器向 Google 取檔，沒有上傳進度，用假進度條表示「處理中」
export async function postImport(sess, it, { api, deviceId, setItem }) {
  const ctrl = new AbortController();
  const fake = { abort: () => ctrl.abort() };
  sess.xhrs.add(fake);
  const isVid = it.imp.media === 'video';
  setItem(it, { text: isVid ? '從雲端硬碟轉存影片中' : '從 Google 取得中', pct: 30 });
  const t = setTimeout(() => ctrl.abort(), isVid ? 180000 : 120000);
  try {
    const x = it.imp;
    const r = await fetch(`${api}/import/photo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        aid: x.aid,
        uid: x.uid,
        original: !!x.original,
        uploader: sess.opts.uploader,
        device: deviceId,
        groups: it.groups || sess.opts.groups,
        tags: it.tags || sess.opts.tags || {},
        ftags: it.ftags || sess.opts.ftags || [],
        segment: sess.opts.segment,
      }),
    });
    let body = null;
    try { body = await r.json(); } catch (_) { /* 非 JSON */ }
    return { ok: r.ok, status: r.status, body };
  } catch (_) {
    return { ok: false, status: 0, body: null };
  } finally {
    clearTimeout(t);
    sess.xhrs.delete(fake);
  }
}

export function createImportController({ getInfo, getUploaderName, api, show, say, applySummary, onStartImport }) {
  const I = { albums: [], inited: false, busy: false, batch: false };
  const impReadLabel = () => (getInfo()?.video ? '讀取照片／影片' : '讀取照片');

  function impError(text) {
    $('imp-err').hidden = !text;
    $('imp-err').textContent = text || '';
  }

  function impSelected() {
    const out = [];
    for (const a of I.albums) {
      for (const x of a.items) {
        if (!a.sel.has(x.uid) || x.have || x.too_large) continue;
        out.push({
          aid: a.aid,
          uid: x.uid,
          media: x.media || 'photo',
          taken: x.taken,
          original: a.original,
          name: x.name || `${a.title}・${out.length + 1}`,
          thumb: `${api}/import/thumb/${a.aid}/${encodeURIComponent(x.uid)}`,
        });
      }
    }
    return out;
  }

  function paintImpFoot() {
    const sel = impSelected();
    const n = sel.length;
    const vn = sel.filter((x) => x.media === 'video').length;
    const pn = n - vn;
    $('imp-foot').hidden = !I.albums.length;
    const b = $('imp-start');
    const left = getInfo()?.guest?.left; // 訪客活動：不能超過剩餘張數
    const over = left !== undefined && n > left;
    b.disabled = !n || over;
    b.setAttribute('aria-disabled', n && !over ? 'false' : 'true');
    b.textContent = over ? `最多還能收 ${left} 張，請少選 ${n - left} 張` : !n ? '請先勾選要匯入的項目'
      : pn && vn ? `匯入 ${pn} 張照片、${vn} 支影片 ↓`
      : vn ? `匯入 ${vn} 支影片 ↓`
      : `匯入 ${n} 張 ↓`;
    const parts = I.batch ? applySummary() : ['環節：依拍攝時間自動判斷', '小隊可在匯入時補'];
    const who = getUploaderName();
    $('imp-line').replaceChildren(
      ...(n ? [el('span', {}, '套用：'), ...(who ? [el('span', { class: 'apply-chip' }, who)] : []), ...parts.map((t) => el('span', { class: 'apply-chip' }, t))] : []),
    );
  }

  function albumCard(a) {
    const info = getInfo();
    const videoN = a.items.filter((x) => x.media === 'video').length;
    const photoN = a.count - videoN;
    const haveN = a.items.filter((x) => x.have).length;
    const bigN = a.items.filter((x) => x.too_large).length;
    const countTxt = videoN && photoN ? `${photoN} 張照片 · ${videoN} 支影片` : videoN ? `${videoN} 支影片` : `${a.count} 張`;
    const unit = videoN ? '項' : '張';
    const meta = [`${SRC_NAME[a.source] || ''} · ${countTxt}`];
    if (haveN) meta.push(`${haveN} ${unit}已匯入過`);
    if (a.truncated) meta.push(`只列出前 1000 ${unit}`);
    const grid = el('div', { class: 'imp-grid', role: 'group', 'aria-label': `${a.title} 的項目` });
    const all = el('input', { type: 'checkbox' });
    const count = el('span', {});
    const cells = new Map();
    const paintSel = () => {
      const pick = a.items.filter((x) => !x.have && !x.too_large);
      all.checked = pick.length > 0 && pick.every((x) => a.sel.has(x.uid));
      all.indeterminate = !all.checked && pick.some((x) => a.sel.has(x.uid));
      count.textContent = `全選（已勾 ${a.sel.size} ${unit}）`;
      for (const [uid, b] of cells) if (!b.disabled) b.setAttribute('aria-pressed', String(a.sel.has(uid)));
      paintImpFoot();
    };
    let drawn = 0;
    const drawMore = () => {
      const next = a.items.slice(drawn, drawn + THUMB_PAGE);
      drawn += next.length;
      for (const x of next) {
        const t = x.taken ? `${x.taken.slice(5, 10).replace('-', '/')} ${x.taken.slice(11, 16)}` : '沒有拍攝時間';
        const isVid = x.media === 'video';
        const img = el('img', { src: `${api}/import/thumb/${a.aid}/${encodeURIComponent(x.uid)}`, alt: '', loading: 'lazy', decoding: 'async' });
        const b = el('button', {
          type: 'button',
          class: 'imp-cell',
          'aria-pressed': String(a.sel.has(x.uid)),
          'aria-label': `${x.name || (isVid ? '影片' : '照片')}，${t}${x.have ? '，已匯入過' : x.too_large ? '，超過影片大小上限' : ''}`,
          title: t,
        }, img);
        img.addEventListener('error', () => {
          img.remove();
          b.prepend(el('span', { class: 'imp-noimg' }, isVid ? fmtDur(x.duration) : '無預覽'));
        });
        if (isVid) b.append(el('span', { class: 'imp-vid' }, fmtDur(x.duration)));
        if (x.have) { b.disabled = true; b.append(el('span', { class: 'imp-have' }, '已匯入')); }
        else if (x.too_large) { b.disabled = true; b.append(el('span', { class: 'imp-have imp-big' }, `超過 ${info?.video_max_mb || 200}MB`)); }
        b.addEventListener('click', () => { if (a.sel.has(x.uid)) a.sel.delete(x.uid); else a.sel.add(x.uid); paintSel(); });
        cells.set(x.uid, b);
        grid.append(b);
      }
    };
    drawMore();
    grid.addEventListener('scroll', () => { if (drawn < a.items.length && grid.scrollTop + grid.clientHeight > grid.scrollHeight - 200) drawMore(); });
    all.addEventListener('change', () => {
      for (const x of a.items) if (!x.have && !x.too_large) { if (all.checked) a.sel.add(x.uid); else a.sel.delete(x.uid); }
      paintSel();
    });
    const kids = [
      el('div', { class: 'imp-card-top' },
        el('div', { class: 'imp-card-name' }, el('b', {}, a.title), el('span', {}, meta.join(' · '))),
        el('button', { type: 'button', class: 'imp-card-x', onclick: () => { I.albums = I.albums.filter((y) => y !== a); card.remove(); paintImpFoot(); } }, '移除')),
      el('label', { class: 'check' }, all, count),
    ];
    if (a.source === 'gphotos' && !info?.guest) { // 訪客活動一律用 2560 版本
      const orig = el('input', { type: 'checkbox' });
      orig.addEventListener('change', () => { a.original = orig.checked; });
      kids.push(el('label', { class: 'check' }, orig, el('span', {}, '取原始檔（攝影師用；預設長邊 2560 像素）')));
    }
    kids.push(grid);
    if (a.skipped_videos > 0) {
      const reason = a.video_reason === 'video_disabled' ? '這個活動未開放上傳影片' : '主辦單位尚未連結影片雲端硬碟';
      kids.push(el('div', { class: 'imp-more' }, `另有 ${a.skipped_videos} 支影片無法匯入（${reason}）`));
    }
    if (bigN > 0) kids.push(el('div', { class: 'imp-more' }, `有 ${bigN} 支影片超過 ${info?.video_max_mb || 200} MB 上限，無法匯入`));
    if (a.daily_left < a.count) kids.push(el('div', { class: 'imp-more' }, `這個活動今天還能匯入 ${a.daily_left} ${unit}`));
    const card = el('section', { class: 'imp-card', 'aria-label': a.title }, ...kids);
    setTimeout(paintSel, 0);
    return card;
  }

  async function readLinks() {
    if (I.busy) return;
    const urls = [...new Set(($('imp-url').value.match(/https:\/\/[^\s<>"']+/g) || []))];
    if (!urls.length) { impError('請先貼上分享連結。'); $('imp-url').focus(); return; }
    impError('');
    I.busy = true;
    $('imp-read').disabled = true;
    const errs = [];
    for (const url of urls.slice(0, 10)) {
      if (I.albums.some((a) => a.url === url)) continue;
      const ph = el('div', { class: 'imp-card imp-loading' }, `正在讀取 ${url.length > 48 ? url.slice(0, 46) + '…' : url}`);
      $('imp-albums').append(ph);
      $('imp-read').textContent = '讀取中…';
      try {
        const r = await fetch(`${api}/import/list`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(IMP_ERR[d.error] || d.message || `讀取失敗（${r.status}）`);
        const a = { ...d, url, original: false, sel: new Set(d.items.filter((x) => !x.have && !x.too_large).map((x) => x.uid)) };
        const left = getInfo()?.guest?.left;
        if (left !== undefined) a.sel = new Set([...a.sel].slice(0, Math.max(0, left - impSelected().length)));
        I.albums.push(a);
        ph.replaceWith(albumCard(a));
        const vn = d.items.filter((x) => x.media === 'video').length;
        const pn = a.count - vn;
        say(vn ? `${a.title}：${pn ? `${pn} 張照片、` : ''}${vn} 支影片` : `${a.title}：${a.count} 張照片`);
      } catch (e) {
        ph.remove();
        errs.push(urls.length > 1 ? `${url}\n→ ${e.message}` : e.message);
      }
    }
    I.busy = false;
    $('imp-read').disabled = false;
    $('imp-read').textContent = impReadLabel();
    if (errs.length) impError(errs.join('\n\n'));
    else $('imp-url').value = '';
    paintImpFoot();
  }

  function startImport() {
    const sel = impSelected();
    if (!sel.length) return;
    for (const a of I.albums) for (const x of a.items) if (a.sel.has(x.uid)) { x.have = true; a.sel.delete(x.uid); }
    I.albums = [];
    $('imp-albums').replaceChildren();
    onStartImport(!I.batch, sel);
  }

  function initImport() {
    const info = getInfo();
    const on = info.import !== false;
    $('imp-open').hidden = !on;
    $('imp-open2').hidden = !on;
    if (!on) return;
    const vOn = !!info.video;
    const openSpan = $('imp-open').querySelector('span');
    if (openSpan) openSpan.textContent = vOn ? '照片／影片已在 Google 相簿或雲端硬碟？貼連結匯入' : '照片已在 Google 相簿或雲端硬碟？貼連結匯入';
    $('imp-open2').textContent = vOn ? '或貼 Google 相簿／雲端硬碟連結匯入（支援雲端硬碟影片，套用下方小隊、環節）' : '或貼 Google 相簿／雲端硬碟連結匯入（套用下方小隊、環節）';
    $('imp-read').textContent = impReadLabel();
    if (vOn) {
      $('imp-help-drive').replaceChildren(
        el('b', {}, 'Google 雲端硬碟'),
        '：在資料夾或影片檔案按右鍵 →「共用」→ 一般存取權改成「知道連結的任何人」→「複製連結」。會讀取資料夾內的照片與影片（MP4、MOV、WebM、3GP），以及往下一層子資料夾。',
      );
    }
    if (I.inited) return;
    I.inited = true;
    $('imp-help-drive').hidden = !info.import_drive;
    $('imp-url').placeholder = info.import_drive ? 'https://photos.app.goo.gl/…\nhttps://drive.google.com/drive/folders/…' : 'https://photos.app.goo.gl/…';
    const open = () => {
      $('imp-event').textContent = getInfo()?.event?.name || '';
      show('import');
      paintImpFoot();
      $('imp-title').focus();
    };
    $('imp-open').addEventListener('click', () => { I.batch = false; open(); });
    $('imp-open2').addEventListener('click', () => { I.batch = true; open(); });
    $('imp-back').addEventListener('click', () => { show('pick'); });
    $('imp-read').addEventListener('click', readLinks);
    $('imp-url').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) readLinks(); });
    if (navigator.clipboard && navigator.clipboard.readText) {
      $('imp-paste').hidden = false;
      $('imp-paste').addEventListener('click', async () => {
        try { const t = await navigator.clipboard.readText(); if (t) { $('imp-url').value = t.trim(); readLinks(); } } catch (_) { $('imp-url').focus(); }
      });
    }
    $('imp-start').addEventListener('click', startImport);
  }

  return { initImport, paintImpFoot };
}
