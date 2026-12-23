// 建立活動的設定精靈：1 活動資料（建立）→ 2 收照片時間 → 3 活動流程＋分類方式 → 4 分享上傳頁
// 只有第 1 步必填；2、3 步可「之後再補」，之後在管理頁的「現在要做的」會提醒
import {
  h, mount, apiFetch, adminApi, ApiError, upsertEvent, getCreateSecret, setCreateSecret, adminHref,
  parseSchedule, isoToLocalInput, localInputToIso, fmtDateTime, dateRangeText, copyText, flashLabel, toast,
} from './admin-common.js';
import { qrSvgNode, lineMessage, printPoster } from './admin-setup.js';
import { templates } from './admin-tags.js';

const STEPS = [
  { t: '活動資料', sub: '名稱、日期、地點' },
  { t: '收照片時間', sub: '開放、截止、保存' },
  { t: '活動流程', sub: '貼上手冊文字' },
  { t: '分享上傳頁', sub: 'QR Code、LINE 公告' },
];
const KINDS = [
  { key: 'general', label: '一般活動', desc: '只依流程表的環節分類，上傳頁最簡單。' },
  { key: 'class', label: '班級課程', desc: '加上角色、景別、人數標籤，檢查入鏡是否均衡。' },
  { key: 'camp', label: '輪站營隊', desc: '加上關卡、景別標籤，確認每一關都有照片。' },
  { key: 'ceremony', label: '大型活動', desc: '加上角色、場景（台上／台下／會場外）、景別標籤。' },
];
const KEEPS = [30, 90, 180];
const pad = (n) => String(n).padStart(2, '0');
const addDaysStr = (ymd, n) => { const d = new Date(`${ymd}T00:00:00`); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/** 由活動標籤範本建立 tag_sets（新活動：沒有小隊、輪站，不帶交叉與連動） */
function setsFromTemplate(cfg, key) {
  const tpl = templates(cfg).find((t) => t.key === key);
  if (!tpl) return null;
  const have = new Set((cfg.tag_sets || []).map((s) => s.name));
  const out = [...(cfg.tag_sets || [])];
  for (const base of tpl.sets) {
    if (have.has(base.name) || out.length >= 12) continue;
    const id = `s${(out.length + 1).toString(36)}`;
    const values = base.values.map((label, j) => ({ id: `v${(j + 1).toString(36)}`, label }));
    let balance = base.balance ? JSON.parse(JSON.stringify(base.balance)) : { mode: 'none' };
    if (balance.mode === 'ratio' && Array.isArray(balance.targets)) balance.targets = Object.fromEntries(values.map((v, i) => [v.id, balance.targets[i] || 0]));
    out.push({ id, name: base.name, values, multi: !!base.multi, show: 'opt', balance, cross: null, map: null });
  }
  return out;
}

/**
 * @param {{ canFree: () => boolean, loggedIn: () => boolean, rejectFree: () => void, onCreated: () => void }} env
 */
export function createWizard(env) {
  const root = h('div', { class: 'wz', id: 'wz', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'wz-step-h', hidden: true });
  document.body.append(root);

  let step = 0;
  let ev = null;          // { id, k, api, data }
  let busy = false;
  let returnFocus = null;
  let guest = null;       // 訪客活動：{ max_photos, linked_photos, open_days, retention_days }
  const f = { name: '', date: '', end: '', location: '', organizer: '', secret: getCreateSecret(), opens: '', closes: '', keep: 90, video: true, text: '', kind: 'general', timesTouched: false };

  const cfg = () => ev?.data?.config;
  const ctxLike = () => ({ cfg: ev.data.config, data: ev.data, uploadUrl: () => new URL(ev.data.upload_url || `/u/${ev.data.config.upload_code}`, location.origin).href });

  function defaultTimes() {
    if (f.timesTouched || !f.date) return;
    f.opens = `${f.date}T00:00`;
    f.closes = `${addDaysStr(f.end || f.date, 2)}T23:59`;
  }
  const deleteDate = () => {
    if (!f.closes) return '';
    const d = new Date(f.closes);
    if (isNaN(d)) return '';
    d.setDate(d.getDate() + f.keep);
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
  };
  const segs = () => { try { return parseSchedule(f.text, f.date || null).segments; } catch { return []; } };

  // ---------- 共用元件 ----------
  const field = (label, hint, control) => h('label', { class: 'field' }, h('span', {}, label, hint ? h('span', { class: 'muted small', text: ` ${hint}` }) : null), control);
  const input = (key, attrs = {}) => {
    const e = h('input', { class: 'input', ...attrs });
    e.value = f[key] ?? '';
    e.addEventListener('input', () => { f[key] = e.value; if (key === 'opens' || key === 'closes') f.timesTouched = true; preview(); });
    return e;
  };
  const errBox = h('div', { class: 'form-err', role: 'alert', hidden: true });
  const showErr = (msg) => { errBox.textContent = msg || ''; errBox.hidden = !msg; };

  // ---------- 各步驟 ----------
  function step0() {
    const free = env.canFree();
    return [
      h('h2', { class: 'wz-h', id: 'wz-step-h', tabindex: '-1', text: '這是什麼活動？' }),
      h('p', { class: 'lead', text: '名稱與日期會出現在上傳頁、分享預覽圖和 MV 片頭。日期還不確定可以先空著。' }),
      field('活動名稱', '必填', input('name', { type: 'text', maxlength: '60', autocomplete: 'off', placeholder: '例如：2027 親子成長營', id: 'wz-name' })),
      h('div', { class: 'grid2' },
        field('開始日期', '', input('date', { type: 'date' })),
        field('結束日期', '單日活動留空', input('end', { type: 'date' }))),
      h('div', { class: 'grid2' },
        field('地點', '選填', input('location', { type: 'text', maxlength: '100' })),
        field('主辦單位', '選填', input('organizer', { type: 'text', maxlength: '60' }))),
      ev ? null : guest ? h('div', { class: 'wz-ok', text: `訪客活動，不用建立密碼。最多收 ${guest.max_photos} 張照片，不收影片。` }) : free
        ? h('div', { class: 'wz-ok', text: '已登入，這個帳號可以直接建立活動，不需要建立密碼。' })
        : field('建立密碼', env.loggedIn() ? '輸入一次後，這個 Google 帳號以後就不用再輸入' : '只存在這個瀏覽器', input('secret', { type: 'password', autocomplete: 'off' })),
    ];
  }

  function step1() {
    defaultTimes();
    const keeps = h('div', { class: 'wz-seg', role: 'group', 'aria-label': '照片保存天數' }, KEEPS.map((n) => h('button', {
      type: 'button', 'aria-pressed': String(f.keep === n), onclick: () => { f.keep = n; draw(); },
    }, `${n} 天`)));
    const vid = h('input', { type: 'checkbox' });
    vid.checked = f.video;
    vid.addEventListener('change', () => { f.video = vid.checked; });
    const del = deleteDate();
    return [
      h('h2', { class: 'wz-h', id: 'wz-step-h', tabindex: '-1', text: '什麼時候收照片？' }),
      h('p', { class: 'lead', text: f.date ? '已依活動日期填好建議值：活動當天開放，結束後 2 天截止方便補傳。通常不用改。' : '還沒有活動日期，請填開放與截止時間，或按「之後再補」。' }),
      h('div', { class: 'grid2' },
        field('開始開放', '', input('opens', { type: 'datetime-local' })),
        field('截止時間', '', input('closes', { type: 'datetime-local' }))),
      guest ? null : h('div', { class: 'field' }, h('span', {}, '照片保存', h('span', { class: 'muted small', text: ' 截止後幾天自動刪除雲端照片' })), keeps),
      h('div', { class: 'note' }, del ? ['照片將於 ', h('b', { text: del }), ' 自動刪除。'] : '設定截止時間後，照片才會自動刪除。',
        guest ? ` 訪客活動最長開放 ${guest.open_days} 天，截止後保存 ${guest.retention_days} 天。` : null,
        h('br'), '上傳前告知文字已套用預設範本（含刪除日），之後可在「活動設定 → 上傳設定與告知」修改。'),
      guest ? null : h('label', { class: 'check-row' }, vid, '允許上傳影片（存入全站共用雲端硬碟）'),
    ];
  }

  function step2() {
    const ta = h('textarea', { class: 'textarea mono-area', rows: '7', placeholder: '09:00-09:30 報到相見歡\n10:30-12:00 闖關遊戲\n13:30-15:00 分組實作', 'aria-label': '活動流程' });
    ta.value = f.text;
    const found = h('div', { class: 'wz-found', 'aria-live': 'polite' });
    const renderFound = () => {
      const list = segs();
      mount(found, list.length
        ? [h('b', { text: `已辨識 ${list.length} 個環節，會成為上傳頁的選項` }), h('div', { class: 'chips' }, list.slice(0, 30).map((s) => h('span', { class: 'seg-chip', text: s.name })))]
        : h('span', { class: 'muted small', text: '每行一個環節，格式「時間-時間 名稱」；多日活動在每天前加一行日期（例如「11/20」或「Day 2」）。' }));
    };
    ta.addEventListener('input', () => { f.text = ta.value; renderFound(); preview(); });
    renderFound();
    const kind = KINDS.find((k) => k.key === f.kind) || KINDS[0];
    return [
      h('h2', { class: 'wz-h', id: 'wz-step-h', tabindex: '-1', text: '貼上活動流程' }),
      h('p', { class: 'lead', text: '直接從手冊（Word／PDF）複製流程文字貼上，系統會挑出「時間-時間 名稱」的行。' }),
      ta, found,
      guest ? null : h('div', { class: 'field' },
        h('span', {}, '分類方式', h('span', { class: 'muted small', text: ' 預設一般活動，之後可在「標籤」改' })),
        h('div', { class: 'wz-seg wz-kinds', role: 'group', 'aria-label': '分類方式' }, KINDS.map((k) => h('button', {
          type: 'button', 'aria-pressed': String(f.kind === k.key), onclick: () => { f.kind = k.key; draw(); },
        }, k.label))),
        h('span', { class: 'small muted', text: kind.desc })),
    ];
  }

  function step3() {
    const c = ctxLike();
    const url = c.uploadUrl();
    const qr = h('div', { class: 'hm-qr', role: 'img', 'aria-label': '上傳頁 QR Code' });
    try { qr.append(qrSvgNode(url, '上傳頁 QR Code')); } catch { qr.textContent = 'QR Code 產生失敗'; }
    const cp = (label, get, cls = 'btn') => {
      const b = h('button', { type: 'button', class: cls, text: label });
      b.addEventListener('click', async () => { if (await copyText(get())) flashLabel(b, '已複製'); else toast('無法複製，請手動選取', 'err'); });
      return b;
    };
    const cf = cfg();
    const later = [];
    if (!(cf.segments || []).length) later.push(['活動流程表', '上傳頁的環節選項']);
    if (!cf.upload?.opens_at) later.push(['收照片時間', '開放前必填']);
    later.push([guest ? '小隊與人員名單' : '小隊與人員名單、輪站課程', '選填'], ['拍攝清單', (cf.segments || []).length ? '已依流程表自動產生' : '貼上流程表後自動產生'], [guest ? 'MV 製作者與歌曲' : 'MV 製作者與歌曲、共同管理成員', '選填']);
    const opens = cf.upload?.opens_at;
    return [
      h('h2', { class: 'wz-h', id: 'wz-step-h', tabindex: '-1', text: '完成！上傳頁已經準備好' }),
      h('p', { class: 'lead', text: `連結與 QR Code 現在就固定了，可以先印進手冊。${opens ? `${fmtDateTime(opens)} 自動開放上傳。` : '設定開放時間後才能上傳。'}` }),
      h('div', { class: 'card wz-share' }, qr, h('div', { class: 'stack', style: 'gap:10px;flex:1;min-width:0' },
        h('div', { class: 'mono small muted', style: 'overflow-wrap:anywhere', text: url }),
        h('div', { class: 'row' }, cp('複製 LINE 公告', () => lineMessage(c), 'btn btn-primary'), cp('複製連結', () => url),
          h('button', { type: 'button', class: 'btn', onclick: () => printPoster(c) }, '列印海報')))),
      h('b', { text: '之後可以補的（不影響開放上傳）' }),
      h('div', { class: 'stack', style: 'gap:6px' }, later.map(([a, b]) => h('div', { class: 'wz-later' }, h('span', { text: a }), h('span', { class: 'muted small', text: b })))),
    ];
  }

  // ---------- 上傳頁預覽 ----------
  const pv = h('aside', { class: 'wz-pv', 'aria-label': '上傳頁預覽' });
  function preview() {
    const list = step >= 2 ? segs() : [];
    const range = f.date ? dateRangeText({ date: f.date, end_date: f.end && f.end !== f.date ? f.end : null }) : '日期未定';
    const del = deleteDate();
    mount(pv, h('div', { class: 'small muted', text: '上傳頁預覽' }),
      h('div', { class: 'wz-phone', 'aria-hidden': 'true' },
        h('div', { class: 'wz-ph-top' }, h('div', { class: 'small', text: '活動照片募集' }), h('div', { class: 'wz-ph-name', text: f.name.trim() || '活動名稱' }),
          h('div', { class: 'small', text: [range, f.location.trim()].filter(Boolean).join(' · ') })),
        h('div', { class: 'wz-ph-body' },
          h('div', { class: 'wz-ph-drop', text: '選擇照片' }),
          list.length ? h('div', { class: 'small', style: 'font-weight:700', text: '拍的是哪個環節？（選填）' }) : null,
          list.length ? h('div', { class: 'chips' }, list.slice(0, 6).map((s) => h('span', { class: 'wz-ph-chip', text: s.name }))) : null,
          h('div', { class: 'wz-ph-foot small muted' }, f.closes && step >= 1 ? `開放至 ${f.closes.replace('T', ' ').replaceAll('-', '/')}` : '', del && step >= 1 ? h('br') : null, del && step >= 1 ? `照片於 ${del} 自動刪除` : ''),
          h('div', { class: 'wz-ph-btn', text: '上傳' }))));
  }

  // ---------- 動作 ----------
  async function saveBasicOrCreate() {
    const name = f.name.trim();
    const date = f.date || null;
    const end = f.end && f.end !== f.date ? f.end : null;
    if (!name) { showErr('請先輸入活動名稱'); root.querySelector('#wz-name')?.focus(); return false; }
    if (end && !date) { showErr('多日活動請先填開始日期'); return false; }
    if (end && end < date) { showErr('結束日期不能早於開始日期'); return false; }
    const extra = { location: f.location.trim(), organizer: f.organizer.trim() };
    if (ev) {
      ev.data = await ev.api('', { method: 'PATCH', body: { basic: { name, date, end_date: end, ...extra } } });
      return true;
    }
    const free = !!guest || env.canFree();
    const secret = f.secret.trim();
    if (!free && !secret) { showErr('請輸入建立密碼'); return false; }
    let r;
    try {
      r = await apiFetch('/api/create', { method: 'POST', headers: free ? {} : { 'X-Create-Secret': secret }, body: { name, date, end_date: end, ...(guest ? { guest: true } : {}) } });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        if (guest) showErr('登入已過期，請重新登入後再試'); else if (free) { env.rejectFree(); showErr('這個帳號目前沒有免密碼建立的資格，請輸入建立密碼'); draw(); } else showErr('建立密碼不正確');
        return false;
      }
      throw e;
    }
    if (!free) setCreateSecret(secret);
    const li = env.loggedIn();
    const k = li ? '' : r.admin_code;
    if (!li) upsertEvent({ event_id: r.event_id, admin_code: r.admin_code, name, date, end_date: end, created_at: new Date().toISOString() });
    ev = { id: r.event_id, k, api: adminApi(r.event_id, k), data: null };
    env.onCreated();
    ev.data = (extra.location || extra.organizer)
      ? await ev.api('', { method: 'PATCH', body: { basic: extra } })
      : await ev.api();
    f.video = ev.data.config.upload?.video_enabled !== false;
    return true;
  }
  async function saveTimes() {
    const opens = localInputToIso(f.opens);
    const closes = localInputToIso(f.closes);
    if (opens && closes && closes <= opens) { showErr('截止時間必須晚於開始開放時間'); return false; }
    ev.data = await ev.api('', { method: 'PATCH', body: { upload: { opens_at: opens, closes_at: closes, ...(guest ? {} : { retention_days: f.keep, video_enabled: f.video }) } } });
    return true;
  }
  async function saveFlow() {
    const body = {};
    if (f.text.trim() && f.text !== (cfg().schedule_text || '')) body.schedule_text = f.text;
    if (!guest && f.kind !== 'general') { const sets = setsFromTemplate(cfg(), f.kind); if (sets && sets.length !== (cfg().tag_sets || []).length) body.tag_sets = sets; }
    if (Object.keys(body).length) ev.data = await ev.api('', { method: 'PATCH', body });
    return true;
  }

  async function next(skip = false) {
    if (busy) return;
    if (step === 3) { location.href = adminHref(ev.id, ev.k); return; }
    showErr('');
    busy = true;
    draw();
    try {
      const ok = skip ? true : step === 0 ? await saveBasicOrCreate() : step === 1 ? await saveTimes() : await saveFlow();
      if (ok) step += 1;
    } catch (e) {
      showErr(e.message || '儲存失敗，請稍後再試');
    }
    busy = false;
    draw(true);
  }
  function back() { if (step > 0 && !busy) { step -= 1; showErr(''); draw(true); } }
  function goStep(i) { if (busy || i === step || (!ev && i > 0)) return; step = i; showErr(''); draw(true); }

  // ---------- 畫面 ----------
  function draw(focus = false) {
    const bodies = [step0, step1, step2, step3];
    const nav = h('ol', { class: 'wz-steps' }, STEPS.map((s, i) => {
      const done = i < step || (i > 0 && i === 3 && step === 3);
      const locked = !ev && i > 0;
      return h('li', {}, h('button', {
        type: 'button', class: 'wz-step', 'aria-current': i === step ? 'step' : null, disabled: locked ? true : null, onclick: () => goStep(i),
      }, h('span', { class: `wz-dot${i < step ? ' done' : i === step ? ' now' : ''}`, 'aria-hidden': 'true', text: i < step ? '✓' : String(i + 1) }),
      h('span', { class: 'wz-step-t' }, h('b', { text: s.t }), h('span', { class: 'small muted', text: s.sub }))));
      void done;
    }));
    const nextLabel = busy ? '儲存中…' : step === 0 ? (ev ? '儲存，下一步' : '建立活動，下一步') : step === 2 ? '完成' : step === 3 ? '進入管理頁' : '下一步';
    const foot = h('div', { class: 'wz-foot' },
      step > 0 && step < 3 ? h('button', { type: 'button', class: 'btn', onclick: back }, '上一步') : null,
      h('span', { class: 'grow' }),
      step === 1 || step === 2 ? h('button', { type: 'button', class: 'linklike', onclick: () => next(true) }, '之後再補') : null,
      h('button', { type: 'button', class: 'btn btn-primary wz-next', disabled: busy ? true : null, onclick: () => next(false) }, nextLabel));
    const form = h('form', { class: 'wz-form', novalidate: true }, h('div', { class: 'wz-count', text: `第 ${step + 1} 步，共 4 步` }), ...bodies[step](), errBox);
    form.addEventListener('submit', (e) => { e.preventDefault(); next(false); });
    mount(root,
      h('div', { class: 'wz-side' },
        h('div', { class: 'small muted', text: '活動照片募集' }),
        h('h1', { class: 'h1', text: ev ? '活動設定' : guest ? '建立訪客活動' : '建立新活動' }),
        nav,
        h('div', { class: 'note wz-tip', text: '只有第 1 步必填。其他步驟都能按「之後再補」，管理頁的「現在要做的」會提醒你。' })),
      h('div', { class: 'wz-main' },
        h('div', { class: 'wz-body' }, form, pv),
        foot),
      h('button', { type: 'button', class: 'sheet-close wz-close', 'aria-label': ev ? '關閉精靈（活動已建立）' : '取消建立', onclick: close },
        h('span', { 'aria-hidden': 'true', text: '×' })));
    preview();
    if (focus) root.querySelector('#wz-step-h')?.focus();
  }

  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
  function open(opts = {}) {
    guest = opts.guest || null;
    returnFocus = document.activeElement;
    step = 0; ev = null; busy = false; showErr('');
    Object.assign(f, { name: '', date: '', end: '', location: '', organizer: '', secret: getCreateSecret(), opens: '', closes: '', keep: guest ? guest.retention_days : 90, video: !guest, text: '', kind: 'general', timesTouched: false });
    root.hidden = false;
    document.body.classList.add('sheet-open');
    document.addEventListener('keydown', onKey);
    draw();
    root.querySelector('#wz-name')?.focus();
  }
  function close() {
    if (ev && step < 3 && !confirm('活動已經建立，之後可以在管理頁繼續設定。要關閉精靈嗎？')) return;
    root.hidden = true;
    document.body.classList.remove('sheet-open');
    document.removeEventListener('keydown', onKey);
    if (returnFocus?.isConnected) returnFocus.focus();
  }
  return { open, refreshMode: () => { if (!root.hidden && step === 0) draw(); } };
}
