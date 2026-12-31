// 字幕工具第三步的「請人校對」：建立連結、看別人的修改、決定採用
// 由 subtitle.js 呼叫 mountProof(ctx)；ctx 提供目前的字幕、播放器與改字幕的方法
import * as S from './subtitle-core.js';
import * as P from './proof-core.js';
import { initAuth, currentMe, onAuthChange, googleButton, displayName, logout } from './auth.js';

export function mountProof(ctx) {
  const { st, $, el, toast, player } = ctx;
  const card = $('proof');
  const view = $('proof-review');
  let enabled = false;
  let mode = 'idle'; // idle | form | busy
  let busyText = '';
  let busyRatio = 0;
  let error = '';
  let form = { title: '', note: '' };
  let links = []; // 我所有的連結
  let got = null; // 收到的修改 { code, lines, reviews }
  let loadError = '';
  let picks = {};
  let stopAt = null;

  const user = () => currentMe().user;
  const btn = (text, fn, cls = 'btn') => el('button', { type: 'button', className: cls, textContent: text, onclick: fn });
  const para = (text, cls = 'pf-p') => el('p', { className: cls, textContent: text });
  const day = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const expired = () => !!st.proof && Date.parse(st.proof.expires_at) <= Date.now();
  const urlOf = (code) => `${location.origin}/proof/${code}`;

  async function api(method, path) {
    let r;
    try { r = await fetch(`/api/proof${path}`, { method, cache: 'no-store' }); } catch { throw new Error('無法連線，請檢查網路後再試。'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.message || `發生錯誤（${r.status}）`), { code: j.error, status: r.status });
    return j;
  }
  async function copy(text, msg) {
    try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('無法自動複製，請長按連結手動複製', 4000); }
  }

  // ---------- 卡片 ----------
  const pending = () => (got && st.proof && got.code === st.proof.code ? P.reviewItems(got.lines, st.lines, got.reviews, st.proof.done || {}) : []);

  function draw() {
    card.hidden = !enabled;
    if (!enabled) return;
    const kids = [el('h2', { className: 'sb-h2', textContent: '請人校對' })];
    if (mode === 'busy') {
      kids.push(para(busyText), el('div', { className: 'pf-bar' }, Object.assign(el('span'), { style: `width:${Math.round(busyRatio * 100)}%` })), para('完成前請不要關閉這一頁。', 'pf-p small'));
    } else if (mode === 'form') kids.push(...drawForm());
    else if (st.proof) kids.push(...drawReady());
    else {
      kids.push(para('傳一個連結，請別人邊聽邊幫你看錯字和時間。'));
      const b = btn('請人校對', () => { form.title ||= st.name || '字幕'; error = ''; mode = 'form'; draw(); }, 'btn btn-primary pf-big');
      b.disabled = !st.media || !st.lines.some((l) => l.start !== null);
      kids.push(b);
      if (!st.media) kids.push(para('要先放入歌曲。', 'pf-p small'));
    }
    if (error) { const e = para(error, 'sb-err'); e.setAttribute('role', 'alert'); kids.push(e); }
    kids.push(...drawOthers());
    card.replaceChildren(...kids);
  }

  function drawForm() {
    const field = (label, node) => el('label', { className: 'pf-field' }, el('span', { textContent: label }), node);
    const title = el('input', { className: 'input', value: form.title, maxLength: 60, oninput: (e) => { form.title = e.target.value; } });
    const note = el('textarea', { className: 'textarea', rows: 2, value: form.note, maxLength: 300, oninput: (e) => { form.note = e.target.value; } });
    const u = user();
    const out = [
      el('div', { className: 'warn pf-warn', textContent: '會上傳字幕和聲音，影片畫面不會上傳。拿到連結的人都聽得到，7 天後自動刪除。' }),
      field('給對方看的名稱', title), field('想請對方注意什麼（可以不填）', note),
    ];
    if (u) out.push(btn('建立連結', share, 'btn btn-primary pf-big'), el('div', { className: 'pf-user small' }, `登入帳號：${displayName(u)}`, btn('登出', () => logout(), 'sb-link')));
    else out.push(para('先用 Google 登入，再建立連結。校對的人不用登入。'), googleButton());
    out.push(btn('先不要', () => { mode = 'idle'; error = ''; draw(); }));
    return out;
  }

  function drawReady() {
    const p = st.proof;
    if (expired()) {
      return [para('校對連結已經到期，上傳的聲音會自動刪除。'), btn('再請人校對', () => { st.proof = null; got = null; ctx.save(); draw(); }, 'btn btn-primary')];
    }
    const url = urlOf(p.code);
    const link = el('input', { className: 'input mono', value: url, readOnly: true, onclick: (e) => e.target.select() });
    link.setAttribute('aria-label', '校對連結');
    const out = [
      para(`連結可以用到 ${day(p.expires_at)}，之後自動刪除。`),
      el('div', { className: 'pf-link' }, link, btn('複製連結', () => copy(url, '已複製連結'), 'btn btn-primary')),
      btn('複製 LINE 訊息', () => copy(`請幫忙校對「${p.title}」的字幕\n${url}\n手機打開就能邊聽邊改，不用登入。${day(p.expires_at)} 前有效。`, '已複製，可以貼到 LINE')),
    ];
    const box = el('div', { className: 'pf-got' });
    if (!user()) box.append(para('用建立連結的 Google 帳號登入，才能看別人的修改。'), googleButton());
    else if (loadError) box.append(para(loadError), btn('再試一次', refresh));
    else if (!got) box.append(para('正在看有沒有人送回修改…'));
    else if (!got.reviews.length) box.append(para('還沒有人送回修改。'), btn('重新整理', refresh));
    else {
      const n = pending().length;
      box.append(el('strong', { textContent: `收到 ${got.reviews.length} 個人的校對` }), para(P.peopleText(got.reviews)));
      if (n) box.append(btn(`看修改（${n} 項要決定）`, openReview, 'btn btn-primary pf-big'));
      else box.append(para('都處理好了。'));
      box.append(btn('重新整理', refresh));
    }
    out.push(box, btn('關閉連結並刪除上傳的聲音', () => closeLink(p.code)));
    return out;
  }

  function drawOthers() {
    const others = links.filter((l) => !st.proof || l.code !== st.proof.code);
    if (!others.length || mode === 'busy') return [];
    return [el('details', { className: 'sb-more' }, el('summary', { textContent: `我的其他校對連結（${others.length}）` }),
      ...others.map((l) => el('div', { className: 'pf-other' }, el('div', {}, el('b', { textContent: l.title }), el('span', { className: 'small muted', textContent: `到 ${day(l.expires_at)}` })),
        el('div', { className: 'sb-row' }, btn('打開這份', () => openOther(l)), btn('關閉', () => closeLink(l.code))))))];
  }

  // ---------- 建立 ----------
  function upload(fd) {
    return new Promise((ok, no) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/proof');
      x.upload.onprogress = (e) => { if (e.lengthComputable) busy('正在上傳聲音', e.loaded / e.total); };
      x.onerror = () => no(new Error('上傳中斷，請檢查網路後再試。'));
      x.onload = () => {
        let j = {};
        try { j = JSON.parse(x.responseText); } catch { /* 非 JSON */ }
        if (x.status === 201) ok(j); else no(new Error(j.message || `上傳失敗（${x.status}），請稍後再試。`));
      };
      x.send(fd);
    });
  }
  function busy(text, ratio) { mode = 'busy'; busyText = text; busyRatio = ratio; draw(); }

  async function share() {
    const title = form.title.trim();
    if (!title) { error = '請填寫給對方看的名稱。'; draw(); return; }
    error = '';
    player.pause();
    busy('正在取出聲音', 0);
    try {
      const { prepareAudio } = await import('./proof-audio.js');
      const audio = await prepareAudio(st.media, { video: player.videoWidth > 0, duration: st.dur, onProgress: (r) => busy('正在取出聲音', r) });
      // 給每一句固定的編號，之後就算加句、刪句，也對得回去
      const used = new Set(st.lines.map((l) => l.id).filter(Boolean));
      let n = 0;
      const next = () => { do n++; while (used.has(`L${n}`)); return `L${n}`; };
      const lines = st.lines.map((l) => (l.id ? l : { ...l, id: next() }));
      const heads = S.headings(lines, st);
      const pub = lines.flatMap((l, i) => (l.start === null || !l.text.trim() ? [] : [{
        id: l.id, text: l.text.replace(/\s+/g, ' ').trim(), start: l.start, end: l.end, src: l.own ? null : l.src ?? null, ...(heads[i] ? { head: heads[i] } : {}),
      }]));
      const fd = new FormData();
      fd.set('data', JSON.stringify({
        title, note: form.note.trim(), dur: st.dur, lines: pub,
        project: { name: st.name, script: st.script, sections: st.sections, lines, ktv: st.ktv },
      }));
      fd.set('audio', audio, 'audio');
      busy('正在上傳聲音', 0);
      const r = await upload(fd);
      st.lines = lines;
      st.history = []; // 之前的步驟沒有句子編號，復原回去會對不上
      st.proof = { code: r.code, title: r.title, expires_at: r.expires_at, done: {} };
      got = { code: r.code, lines: pub, reviews: [] };
      links.unshift(r);
      mode = 'idle';
      form = { title: '', note: '' };
      ctx.saveNow();
      ctx.redraw();
      draw();
      toast('連結建立好了，傳給對方就可以開始校對');
    } catch (e) {
      mode = 'form';
      error = e.message || '建立失敗，請稍後再試。';
      draw();
    }
  }

  async function closeLink(code) {
    if (!confirm('要關閉這個連結嗎？對方會打不開，上傳的聲音和還沒採用的修改會一起刪除。')) return;
    try { await api('DELETE', `/${code}`); } catch (e) {
      if (e.status === 401) { toast('請先用建立連結的 Google 帳號登入', 4000); return; }
      if (e.code !== 'proof_gone') { toast(e.message, 4000); return; }
    }
    links = links.filter((l) => l.code !== code);
    if (st.proof && st.proof.code === code) { st.proof = null; got = null; ctx.save(); }
    draw();
    toast('已關閉連結');
  }

  async function openOther(l) {
    if (!confirm(`要打開「${l.title}」嗎？會換掉現在這份字幕。現在這份如果還要用，請先下載字幕檔。`)) return;
    busy('正在打開字幕', 0);
    try {
      const [p, a] = await Promise.all([api('GET', `/${l.code}/project`), fetch(`/api/proof/${l.code}/audio`).then((r) => { if (!r.ok) throw new Error('聲音讀不到，請再試一次。'); return r.blob(); })]);
      mode = 'idle';
      got = null;
      await ctx.adopt({ ...p.project, proof: { code: l.code, title: l.title, expires_at: p.expires_at, done: {} } }, a);
    } catch (e) { mode = 'idle'; toast(e.message, 4000); draw(); }
  }

  // ---------- 收到的修改 ----------
  let loading = false;
  let lastAt = 0;
  async function refresh() {
    if (loading) return;
    loading = true;
    loadError = '';
    try {
      if (user()) {
        const m = await api('GET', '/mine');
        links = m.links;
        if (st.proof && !expired()) {
          const code = st.proof.code;
          try { got = { code, ...await api('GET', `/${code}/reviews`) }; } catch (e) {
            if (e.code === 'proof_gone') { st.proof = null; got = null; ctx.save(); toast('校對連結已經關閉'); } else loadError = e.message;
          }
        }
      }
      lastAt = Date.now();
    } catch (e) { loadError = e.message; } finally { loading = false; }
    if (st.reviewing) drawReview(); else draw();
  }

  function openReview() {
    picks = {};
    player.pause();
    st.reviewing = true;
    $('s3').hidden = true;
    view.hidden = false;
    $('nav-back').textContent = '回到微調';
    drawReview();
    scrollTo(0, 0);
  }
  function closeReview() {
    player.pause();
    stopAt = null;
    st.reviewing = false;
    view.hidden = true;
    $('s3').hidden = false;
    $('nav-back').textContent = '回上一步';
    ctx.redraw();
    draw();
  }

  const FIELD = { text: '', start: '開始時間', end: '結束時間' };
  function show(kind, value, ref) { // 選項的內容；ref = 現在的值，用來標出差異
    if (kind === 'text') {
      if (ref === undefined || ref === value) return [value];
      const [a, cut, b, c] = P.diffText(ref, value);
      return [a, ...(b ? [el('ins', { textContent: b })] : [el('del', { textContent: cut })]), c];
    }
    if (value === null) return [ref === undefined ? '接到下一句' : el('ins', { textContent: '接到下一句' })];
    const t = S.clock(value);
    if (ref === undefined) return [t];
    const d = typeof ref === 'number' ? value - ref : 0;
    return [el('ins', { textContent: t }), d ? `，${d < 0 ? '提早' : '延後'} ${Math.abs(d).toFixed(1)} 秒` : ''];
  }

  function drawReview() {
    const items = pending();
    const keep = Object.fromEntries(items.filter((x) => picks[x.key] !== undefined && picks[x.key] <= x.options.length).map((x) => [x.key, picks[x.key]]));
    picks = keep;
    const edits = items.filter((x) => x.kind !== 'note' && x.kind !== 'gone');
    const left = edits.filter((x) => picks[x.key] === undefined).length;
    const adopted = edits.filter((x) => picks[x.key] > 0).length;
    const chosen = Object.keys(picks).length;
    const pick = (key, v) => { if (picks[key] === v) delete picks[key]; else picks[key] = v; const id = document.activeElement?.dataset.k; drawReview(); if (id) view.querySelector(`[data-k="${CSS.escape(id)}"]`)?.focus(); };
    const choice = (it, v, text, on) => {
      const b = btn(on ? (v === 0 && (it.kind === 'note' || it.kind === 'gone') ? '看過了' : '已選') : text, () => pick(it.key, v), 'btn pf-pick');
      b.setAttribute('aria-pressed', String(on));
      b.dataset.k = `${it.key}#${v}`;
      return b;
    };
    const row = (who, body, b) => el('div', { className: 'pf-opt' }, el('div', {}, el('span', { className: 'small muted', textContent: who }), el('div', { className: 'pf-val' }, ...body)), b);

    const cards = items.map((it) => {
      const l = it.index >= 0 ? st.lines[it.index] : null;
      const nth = l ? `第 ${it.index + 1} 句` : '已刪除的句子';
      const flags = [it.options.length > 1 && it.kind !== 'note' && it.kind !== 'gone' ? '改法不同，請選一種' : '', it.mine ? '你也改過這句' : ''].filter(Boolean).join('　');
      const head = el('div', { className: 'pf-head' });
      if (l && l.start !== null) {
        const p = btn('', () => playLine(it.index), 'sb-ic');
        p.innerHTML = ctx.SVG.play;
        p.setAttribute('aria-label', `播放${nth}`);
        p.disabled = !st.media;
        head.append(p, el('span', { className: 'mono', textContent: S.clock(l.start) }));
      }
      head.append(el('strong', { textContent: nth }));
      if (it.kind !== 'text' && l) head.append(el('span', { className: 'pf-line', textContent: l.text }));
      if (flags) head.append(el('span', { className: 'pf-flag', textContent: flags }));
      const box = el('section', { className: 'card pf-item' }, head);
      box.setAttribute('aria-label', nth);
      if (it.kind === 'note') box.append(row(`${it.options[0].names[0]}的留言`, [it.options[0].value], choice(it, 0, '知道了', picks[it.key] === 0)));
      else if (it.kind === 'gone') {
        box.append(row(`原來是「${it.text}」，${it.options.flatMap((o) => o.names).join('、')}建議`, it.options.flatMap((o, i) => [...(i ? ['／'] : []), ...show(it.field, o.value)]), choice(it, 0, '知道了', picks[it.key] === 0)));
      } else {
        const label = FIELD[it.kind];
        box.append(row(`${it.mine ? '你改的' : '現在'}${label}`, show(it.kind, it.now), choice(it, 0, '不用改', picks[it.key] === 0)));
        it.options.forEach((o, i) => box.append(row(`${o.names.join('、')}${label ? `改的${label}` : ''}`, show(it.kind, o.value, it.now), choice(it, i + 1, '採用', picks[it.key] === i + 1))));
      }
      return box;
    });

    const sum = el('p', { className: 'sb-lead', textContent: `${P.peopleText(got ? got.reviews : [])}${left ? `還有 ${left} 處要決定。` : items.length ? '都決定好了。' : '都處理好了。'}` });
    sum.setAttribute('role', 'status');
    const clear = items.filter(P.isClear);
    const all = btn('採用沒有衝突的修改', () => { for (const it of clear) picks[it.key] = 1; drawReview(); }, 'btn btn-primary');
    all.disabled = !clear.length;
    const apply = btn(adopted ? `套用 ${adopted} 處修改` : chosen ? '完成' : '回到微調', () => commit(items), 'btn btn-primary pf-big');
    view.replaceChildren(
      el('div', { className: 'sb-headrow' }, el('div', {}, el('h1', { className: 'sb-h1', textContent: '看看別人改了什麼' }), sum),
        el('div', { className: 'sb-row' }, btn('全部重選', () => { picks = {}; drawReview(); }), all)),
      ...cards,
      el('div', { className: 'pf-foot' }, el('span', { className: 'small', textContent: '沒有選的會留著，下次再決定。套用後可以按「復原」拿回來。' }), apply),
    );
  }

  function commit(items) {
    const d = P.decide(items, picks);
    const done = { ...(st.proof.done || {}), ...d.done };
    if (d.adopted) {
      let script = st.script;
      for (const [id, e] of Object.entries(d.edits)) {
        const l = st.lines.find((x) => x.id === id);
        if (e.text !== undefined && !l.own && l.src !== null && l.src !== undefined) script = script.map((x, k) => (k === l.src ? { ...x, text: e.text } : x));
      }
      ctx.edit((L) => P.applyEdits(L, d.edits, st.dur), { script });
    }
    st.proof = { ...st.proof, done };
    ctx.save();
    closeReview();
    if (d.adopted) toast(`已套用 ${d.adopted} 處修改，按「復原」可以拿回來`, 4000);
  }

  // 校對時只播那一句
  async function playLine(i) {
    const end = S.endTimes(st.lines, st.dur)[i];
    ctx.seekTo(st.lines[i].start);
    stopAt = end;
    await ctx.play();
  }
  player.addEventListener('timeupdate', () => { if (stopAt !== null && player.currentTime >= stopAt) { stopAt = null; if (st.reviewing) player.pause(); } });

  // ---------- 啟動 ----------
  const ready = initAuth().then((on) => {
    enabled = on;
    onAuthChange(() => { got = null; draw(); if (user()) refresh(); });
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && st.step === 3 && st.proof && user() && Date.now() - lastAt > 30_000) refresh();
  });
  return {
    closeReview,
    /** 進入第三步時呼叫 */
    enter() {
      if (st.reviewing) closeReview();
      if (got && (!st.proof || got.code !== st.proof.code)) got = null;
      if (mode !== 'busy') mode = 'idle';
      error = '';
      draw();
      ready.then(() => { draw(); if (enabled && user()) refresh(); });
    },
    /** 字幕改過之後，更新還有幾項要決定 */
    changed() { if (enabled && !st.reviewing && mode === 'idle' && got && got.reviews.length) draw(); },
  };
}
