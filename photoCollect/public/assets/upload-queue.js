// 上傳佇列與重試引擎：雜湊去重、IndexedDB 斷線續傳、並發排程、進度／ETA、網路狀態監聽
import { readExifTime, mtimeToLocalIso } from './upload-exif.js';
import { sha256Hex, guessMime, guessVideoMime, isVideoMime, processImage, processVideo } from './upload-image.js';
import { putPending, delPending, listPending, clearPending } from './upload-db.js';
import { $, el, sleep, REASONS, acquireWakeLock, releaseWakeLock } from './upload-core.js';
import { hasAnyTags } from './upload-tagui.js';

const CONCURRENCY = 2; // 同時上傳張數
const RETRY_DELAYS = [2000, 5000, 10000]; // 失敗自動重試的間隔
const CHECK_CHUNK = 40; // 每批計算雜湊並呼叫 /check 的張數
const CANCEL = Symbol('cancel');
const TONES = ['#9DB8B3', '#C7B299', '#A8B5C9', '#B9C7A3', '#C9A9A6', '#A3BFC2'];

export function createUploadQueue({
  code, api, deviceId, getInfo, getFiles, getQuickMeta, getBatchMeta, show, say, tagCtrl, postImportFn, postVideoFn, onBackToPick, onDone,
}) {
  let S = null;
  const maxBytes = () => ((getInfo() && getInfo().max_mb) || 30) * 1024 * 1024;

  function newSession(opts) {
    return {
      opts, items: [], paused: false, cancelled: false, active: 0, prepDone: false,
      finished: false, startedAt: 0, dirty: new Set(), flushTimer: 0, gate: [], seen: new Set(), xhrs: new Set(),
    };
  }

  function makeItem(file, i) {
    return { id: i, file, name: (file && file.name) || '照片', status: 'queued', text: '等待中', tone: 'muted', pct: 0, el: null, thumbUrl: '' };
  }

  function counts() {
    const c = { done: 0, skip: 0, fail: 0, toobig: 0, open: 0, total: 0 };
    if (!S) return c;
    for (const it of S.items) {
      if (it.status === 'done') c.done++;
      else if (it.status === 'skip') c.skip++;
      else if (it.status === 'fail') c.fail++;
      else if (it.status === 'toobig') c.toobig++;
      else c.open++;
    }
    c.total = S.items.length - c.skip - c.toobig;
    return c;
  }

  function buildRow(it) {
    const img = el('img', { class: 'row-thumb', alt: '', width: '48', height: '48' });
    img.style.background = TONES[it.id % TONES.length];
    img.addEventListener('error', () => { img.removeAttribute('src'); });
    const name = el('span', { class: 'row-name' });
    name.textContent = it.name;
    const status = el('span', { class: 'row-status' });
    const fill = el('span', {});
    const li = el('li', { class: 'row' }, img,
      el('div', { class: 'row-body' }, el('div', { class: 'row-top' }, name, status), el('div', { class: 'row-bar' }, fill)));
    it.el = { li, img, status, fill };
    $('up-list').append(li);
  }

  function paintRow(it) {
    if (!it.el) return;
    const { li, img, status, fill } = it.el;
    status.textContent = it.text;
    status.className = 'row-status st-' + (it.tone === 'active' ? 'ink' : it.tone);
    li.className = 'row' + (it.tone === 'warn' ? ' is-warn' : it.tone === 'muted' ? ' is-muted' : it.tone === 'err' ? ' is-err' : '');
    fill.style.width = it.pct + '%';
    if (it.thumbUrl && img.getAttribute('src') !== it.thumbUrl) img.src = it.thumbUrl;
  }

  function paintOverall() {
    if (!S) return;
    const c = counts();
    $('up-done').textContent = c.done;
    $('up-total').textContent = c.total;
    const bar = $('up-bar');
    bar.setAttribute('aria-valuemax', c.total);
    bar.setAttribute('aria-valuenow', c.done);
    $('up-bar-fill').style.width = (c.total ? Math.round((c.done / c.total) * 100) : 0) + '%';
    const left = c.total - c.done - c.fail;
    let eta = '';
    if (S.finished) eta = c.fail ? `${c.fail} 張未成功` : '全部完成';
    else if (S.paused) eta = '已暫停';
    else if (!navigator.onLine) eta = '等待網路';
    else if (c.done > 0 && left > 0) {
      const perItem = (performance.now() - S.startedAt) / c.done;
      eta = `約剩 ${Math.max(1, Math.ceil((perItem * left) / 60000))} 分鐘`;
    }
    $('up-eta').textContent = eta;
    const parts = [];
    const extra = c.skip ? `已略過 ${c.skip} 張重複照片` : '已略過 0 張重複照片';
    parts.push(extra);
    if (c.toobig) parts.push(`${c.toobig} 張超過大小上限`);
    if (S.opts.groups.length) parts.push(S.opts.groups.join('、'));
    parts.push(S.opts.segment === 'auto' ? '依拍攝時間自動判斷環節' : S.opts.segment);
    $('up-summary').textContent = parts.join(' · ');
  }

  function flush() {
    if (!S) return;
    S.flushTimer = 0;
    for (const it of S.dirty) paintRow(it);
    S.dirty.clear();
    paintOverall();
  }

  function paintAll() {
    if (!S) return;
    S.items.forEach(paintRow);
    paintOverall();
  }

  function setItem(it, patch) {
    Object.assign(it, patch);
    if (!S) return;
    if (S.opts.quick) tagCtrl.scheduleTags();
    S.dirty.add(it);
    if (!S.flushTimer) S.flushTimer = setTimeout(flush, 80);
  }

  function checkFinished() {
    if (!S || S.finished || !S.prepDone) return;
    const c = counts();
    if (c.open > 0) return;
    S.finished = true;
    flush(); // 先把列的狀態畫完，避免按鈕出現時列表還是舊字
    releaseWakeLock();
    $('pause-btn').hidden = true;
    $('stay-warn').hidden = true;
    $('finish-btn').hidden = false;
    $('retry-btn').hidden = !S.items.some((it) => it.status === 'fail' && it.retryable && (it.blob || it.imp || (it.isVideo && it.file)));
    paintOverall();
    say(c.fail ? `上傳結束，有 ${c.fail} 張沒有成功` : `全部完成，已上傳 ${c.done} 張`);
  }

  function releaseBlobs(it) { it.blob = null; it.thumb = null; it.file = null; it.videoUploaded = null; }
  function doneItem(it) {
    setItem(it, { status: 'done', text: '完成', tone: 'ok', pct: 100 });
    if (it.patchAfter) { it.patchAfter = false; tagCtrl.patchTags(it); } // 上傳途中補的標籤，傳完再寫回
    if (!it.imp && !it.isVideo) delPending(code, it.hash);
    releaseBlobs(it);
  }
  function skipItem(it) {
    setItem(it, { status: 'skip', text: '已存在，略過', tone: 'muted', pct: 100 });
    if (it.hash && !it.imp && !it.isVideo) delPending(code, it.hash);
    releaseBlobs(it);
  }
  function failItem(it, text, retryable, drop) {
    setItem(it, { status: 'fail', text, tone: 'err', pct: 100 });
    it.retryable = !!retryable;
    if (drop && it.hash && !it.imp && !it.isVideo) delPending(code, it.hash); // 4xx 再試也不會成功，不留在續傳佇列
    if (drop) releaseBlobs(it);
  }

  function wake() { S?.gate.splice(0).forEach((f) => f()); }
  async function gate() { // 暫停或離線時在此等待
    while (S && !S.cancelled && (S.paused || !navigator.onLine)) await new Promise((r) => S.gate.push(r));
    if (!S || S.cancelled) throw CANCEL;
  }

  // 以 XHR 上傳以取得進度；回傳 {ok,status,body}，網路錯誤 status=0
  function postPhoto(sess, it) {
    if (it.imp) return postImportFn(sess, it, { api, deviceId, setItem });
    if (it.isVideo) return postVideoFn(sess, it, { api, setItem });
    return new Promise((resolve) => {
      const fd = new FormData();
      const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'image/gif': 'gif' }[it.blob.type] || 'jpg';
      fd.append('photo', it.blob, `${it.hash.slice(0, 12)}.${ext}`);
      if (it.thumb) fd.append('thumb', it.thumb, 'thumb.jpg');
      fd.append('meta', JSON.stringify(it.meta));
      const x = new XMLHttpRequest();
      sess.xhrs.add(x);
      x.open('POST', `${api}/photo`);
      x.timeout = 180000;
      x.upload.onprogress = (e) => {
        if (e.lengthComputable) setItem(it, { pct: Math.max(2, Math.min(98, Math.round((e.loaded / e.total) * 100))) });
      };
      const end = (status, text) => {
        sess.xhrs.delete(x);
        let body = null;
        try { body = JSON.parse(text); } catch (_) { /* 非 JSON */ }
        resolve({ ok: status >= 200 && status < 300, status, body });
      };
      x.onload = () => end(x.status, x.responseText);
      x.onerror = () => end(0, '');
      x.ontimeout = () => end(0, '');
      x.onabort = () => end(0, '');
      x.send(fd);
    });
  }

  async function uploadWithRetry(sess, it) {
    let tries = 0; // 已重試次數
    for (;;) {
      await gate();
      setItem(it, { text: tries ? `重試中（第 ${tries} 次）` : '上傳中', tone: tries ? 'warn' : 'active', pct: 2 });
      const res = await postPhoto(sess, it);
      if (sess.cancelled) throw CANCEL;
      if (res.ok) {
        if (it.imp && res.body && res.body.hash) it.hash = res.body.hash;
        if (res.body && res.body.duplicate) skipItem(it);
        else doneItem(it);
        return;
      }
      const st = res.status;
      if (st >= 400 && st < 500 && st !== 429) { // 不重試的錯誤
        const code4 = res.body && res.body.error;
        failItem(it, REASONS[code4] || (res.body && res.body.message) || `上傳失敗（${st}）`, false, true);
        return;
      }
      if (st === 0 && !navigator.onLine) { // 離線造成的失敗不算重試次數，等網路回來
        setItem(it, { text: '等待網路', tone: 'warn', pct: 0 });
        continue;
      }
      if (tries >= RETRY_DELAYS.length) {
        const code5 = res.body && res.body.error;
        failItem(it, REASONS[code5] || (res.body && res.body.message) || (st === 429 ? '上傳太頻繁，稍後可重試' : '網路不穩，稍後可重試'), true);
        return;
      }
      setItem(it, { text: `重試中（第 ${tries + 1} 次）`, tone: 'warn', pct: 15 });
      await sleep(RETRY_DELAYS[tries]);
      tries++;
    }
  }

  async function runItem(sess, it) {
    const info = getInfo();
    try {
      if (it.imp) { await uploadWithRetry(sess, it); return; }
      if (it.isVideo) {
        if (!it.meta) {
          setItem(it, { text: '準備影片縮圖', tone: 'active', pct: 3 });
          const r = await processVideo(it.file);
          it.thumb = r.thumb;
          if (r.thumb) { it.thumbUrl = URL.createObjectURL(r.thumb); setItem(it, {}); }
          it.meta = {
            hash: it.hash,
            mime: it.mime,
            size: it.file.size,
            orig_name: it.name,
            uploader: sess.opts.uploader,
            device: deviceId,
            groups: it.groups || sess.opts.groups,
            tags: it.tags || sess.opts.tags || {},
            ftags: it.ftags || sess.opts.ftags || [],
            segment: sess.opts.segment,
            exif_time: it.exifTime || '',
            time_src: it.timeSrc,
            w: r.w || '',
            h: r.h || '',
            duration: r.duration || 0,
          };
        }
        await uploadWithRetry(sess, it);
        return;
      }
      if (!it.blob) {
        setItem(it, { text: '壓縮中', tone: 'active', pct: 5 });
        const r = await processImage(it.file, it.mime, sess.opts.original);
        it.blob = r.blob;
        it.thumb = r.thumb;
        if (r.thumb) { it.thumbUrl = URL.createObjectURL(r.thumb); setItem(it, {}); }
        it.meta = {
          hash: it.hash,
          orig_name: it.name,
          uploader: sess.opts.uploader,
          device: deviceId,
          groups: it.groups || sess.opts.groups,
          tags: it.tags || sess.opts.tags || {},
          ftags: it.ftags || sess.opts.ftags || [],
          segment: sess.opts.segment,
          exif_time: it.exifTime || '',
          time_src: it.timeSrc,
          w: r.w || '',
          h: r.h || '',
          original: sess.opts.original ? '1' : '',
        };
        it.file = null; // 放掉原檔參照
        // 超過上限（以實際要送出的檔案為準）前端先擋下
        if (it.blob.size > maxBytes()) {
          setItem(it, { status: 'toobig', text: `超過 ${info.max_mb} MB 上限`, tone: 'err', pct: 100 });
          it.blob = it.thumb = null;
          return;
        }
        await putPending({ code, hash: it.hash, blob: it.blob, thumb: it.thumb, meta: it.meta, name: it.name, size: it.blob.size });
      }
      await uploadWithRetry(sess, it);
    } catch (e) {
      if (e !== CANCEL) failItem(it, '發生錯誤，請稍後重試', true);
    }
  }

  function pump() {
    const sess = S;
    if (!sess || sess.cancelled || sess.paused || !navigator.onLine) return;
    while (sess.active < CONCURRENCY) {
      const it = sess.items.find((x) => x.status === 'wait');
      if (!it) break;
      it.status = 'busy';
      sess.active++;
      runItem(sess, it).catch(() => {}).finally(() => {
        sess.active--;
        if (S === sess) { pump(); checkFinished(); }
      });
    }
  }

  // 準備階段：分批計算雜湊 → /check 排除已存在 → 轉為待傳
  async function prepare(sess) {
    const info = getInfo();
    const items = sess.items;
    for (let i = 0; i < items.length; i += CHECK_CHUNK) {
      const chunk = items.slice(i, i + CHECK_CHUNK);
      for (const it of chunk) {
        if (sess.cancelled) return;
        setItem(it, { status: 'hash', text: '檢查中', tone: 'muted' });
        try {
          let mime = guessMime(it.file);
          if (!mime && info.video) mime = guessVideoMime(it.file);
          if (!mime) {
            failItem(it, !guessMime(it.file) && guessVideoMime(it.file) ? '這個活動未開放上傳影片' : '不支援的檔案格式');
            continue;
          }
          it.mime = mime;
          it.isVideo = isVideoMime(mime);
          if (it.isVideo && it.file.size > (info.video_max_mb || 200) * 1024 * 1024) {
            setItem(it, { status: 'toobig', text: `超過 ${info.video_max_mb || 200} MB 影片上限`, tone: 'err', pct: 100 });
            it.file = null;
            continue;
          }
          const buf = await it.file.arrayBuffer();
          it.hash = await sha256Hex(buf);
          it.exifTime = it.isVideo ? '' : readExifTime(buf); // 只有 JPEG 會有值；HEIC／影片不解析 EXIF
          it.timeSrc = it.exifTime ? 'exif' : 'mtime';
          if (!it.exifTime) it.exifTime = mtimeToLocalIso(it.file.lastModified);
        } catch (_) {
          failItem(it, '讀取檔案失敗');
        }
      }
      if (sess.cancelled) return;
      const cand = chunk.filter((it) => it.status === 'hash');
      for (const it of cand) {
        if (sess.seen.has(it.hash)) skipItem(it); else sess.seen.add(it.hash);
      }
      const hashes = cand.filter((it) => it.status === 'hash').map((it) => it.hash);
      let existing = new Set();
      if (hashes.length) {
        try {
          const r = await fetch(`${api}/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hashes }) });
          if (r.ok) existing = new Set((await r.json()).existing || []);
        } catch (_) { /* 檢查失敗就直接傳，伺服器端也會去重 */ }
      }
      for (const it of cand) {
        if (it.status !== 'hash') continue;
        if (existing.has(it.hash)) skipItem(it);
        else setItem(it, { status: 'wait', text: '等待中', tone: 'muted' });
      }
      pump();
    }
    sess.prepDone = true;
    checkFinished();
  }

  function setPauseLabel() { $('pause-btn').textContent = S && S.paused ? '繼續上傳' : '暫停'; }

  function updateNet() {
    const on = navigator.onLine;
    $('net-tag').className = 'net ' + (on ? 'net-ok' : 'net-off');
    $('net-text').textContent = on ? '網路正常' : '離線，已暫停';
    if (S) paintOverall();
  }

  function endSession() {
    if (!S) return;
    S.cancelled = true;
    for (const x of S.xhrs) { try { x.abort(); } catch (_) { /* 忽略 */ } }
    wake();
    for (const it of S.items) if (it.thumbUrl && it.thumbUrl.startsWith('blob:')) URL.revokeObjectURL(it.thumbUrl);
    clearTimeout(S.flushTimer);
    tagCtrl.reset();
    S = null;
    releaseWakeLock();
  }

  async function checkPending() {
    const list = await listPending(code);
    const box = $('resume-box');
    if (!list.length) { box.hidden = true; return; }
    $('resume-text').textContent = `有 ${list.length} 張尚未傳完，繼續上傳？`;
    box.hidden = false;
    $('resume-go').onclick = () => { box.hidden = true; startUpload(list); };
    $('resume-drop').onclick = async () => {
      if (!confirm('確定捨棄這些尚未傳完的照片嗎？')) return;
      await clearPending(code);
      box.hidden = true;
      say('已捨棄未傳完的照片');
    };
  }

  async function startUpload(resumed, quick = false, imports = null) {
    const info = getInfo();
    const opts = resumed
      ? { uploader: '', groups: [], segment: 'auto', original: false }
      : quick
        ? getQuickMeta()
        : getBatchMeta();
    S = newSession(opts);
    $('up-event').textContent = info.event?.name || '';
    $('up-list').replaceChildren();
    $('finish-btn').hidden = true;
    $('retry-btn').hidden = true;
    $('pause-btn').hidden = false;
    $('stay-warn').hidden = false;
    setPauseLabel();
    S.startedAt = performance.now();

    if (resumed) {
      resumed.forEach((rec, i) => {
        const it = makeItem(null, i);
        Object.assign(it, { name: rec.name || '照片', status: 'wait', blob: rec.blob, thumb: rec.thumb, meta: rec.meta, hash: rec.hash });
        if (rec.thumb) it.thumbUrl = URL.createObjectURL(rec.thumb);
        S.items.push(it);
      });
      S.prepDone = true;
      const m0 = resumed[0]?.meta || {};
      S.opts.groups = m0.groups || [];
      S.opts.tags = m0.tags || {};
      S.opts.ftags = m0.ftags || [];
      S.opts.segment = m0.segment || 'auto';
    } else if (imports) {
      imports.forEach((x, i) => {
        const it = makeItem(null, i);
        Object.assign(it, {
          name: x.name, status: 'wait', imp: x, isVideo: x.media === 'video', hash: `imp:${x.uid}`, exifTime: x.taken || '', thumbUrl: x.thumb,
        });
        S.items.push(it);
      });
      S.prepDone = true;
    } else {
      getFiles().forEach((f, i) => S.items.push(makeItem(f, i)));
    }
    S.items.forEach(buildRow);
    $('tag-panel').hidden = !(opts.quick && ((info.groups || []).length || hasAnyTags(info)));
    $('tag-groups').replaceChildren();
    show('upload');
    updateNet();
    acquireWakeLock();
    paintAll();
    say(`開始上傳 ${S.items.length} 張`);
    if (!resumed && !imports) prepare(S).catch(() => {});
    pump();
  }

  $('pause-btn').addEventListener('click', () => {
    if (!S) return;
    S.paused = !S.paused;
    setPauseLabel();
    paintOverall();
    say(S.paused ? '已暫停上傳' : '繼續上傳');
    if (!S.paused) { wake(); pump(); }
  });
  $('retry-btn').addEventListener('click', () => {
    if (!S) return;
    S.finished = false;
    for (const it of S.items) {
      if (it.status === 'fail' && it.retryable && (it.blob || it.imp || (it.isVideo && it.file))) setItem(it, { status: 'wait', text: '等待中', tone: 'muted', pct: 0 });
    }
    $('retry-btn').hidden = true;
    $('finish-btn').hidden = true;
    $('pause-btn').hidden = false;
    $('stay-warn').hidden = false;
    acquireWakeLock();
    pump();
  });
  $('finish-btn').addEventListener('click', () => onDone());
  $('back-btn').addEventListener('click', () => {
    if (S && !S.finished && !confirm('要離開上傳畫面嗎？已壓縮好、尚未傳完的照片會保留，下次打開可以繼續。')) return;
    onBackToPick();
  });

  window.addEventListener('offline', () => { updateNet(); if (S && !S.finished) say('網路已中斷，已暫停上傳，恢復後會自動繼續'); });
  window.addEventListener('online', () => { updateNet(); if (S && !S.finished) say('網路已恢復，繼續上傳'); wake(); pump(); });
  window.addEventListener('beforeunload', (e) => {
    if (S && !S.finished) { e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S && !S.finished) acquireWakeLock();
  });

  return {
    startUpload,
    checkPending,
    endSession,
    getSession: () => S,
    getCounts: counts,
  };
}
