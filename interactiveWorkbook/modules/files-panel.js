import { S } from './state.js';
import { E, notify } from './util.js';
import { deviceId } from './storage.js';
import { askConfirm } from './dialog.js';
import {
  PUBLIC_SCOPE, KEEP_DAYS, MAX_FILE_BYTES, watchFiles, watchAllFiles, addLink, uploadFile, removeItem,
  storageOf, folderFor, formatBytes, parseFolderId, isProxyUrl, folderUrl,
  saveStorage, pingStorage, setupFolders, SHARED_STORAGE,
} from './files.js';

// ──────────────────────────────────────────────────────────────────────────────
// 共享檔案區的畫面
//   - 側邊面板（#files-panel）：學員看「講師提供」與自己這組；講師可以切換到任何一組或講師公用。
//   - 講師課前準備的「共享檔案」分頁：選代收帳號與根目錄、建立資料夾、管理公用檔案、看各組總覽。
// 面板跟記事本一樣掛在 body 上、不在 #app 裡，題目快照更新不會把它重畫掉。
// ──────────────────────────────────────────────────────────────────────────────

let panel = null;
let off = null;
let data = { config: null, items: {} };
let scope = null;          // 目前看的範圍：學員固定是自己的 gid；講師可切換
let busy = false;
let publicCollapsed = false;

const isTeacher = () => S.session && S.session.role === 'teacher';
const myName = () => (isTeacher() ? '講師' : ((S.session && S.session.author) || ''));
const groupName = (gid) => (gid === PUBLIC_SCOPE ? '講師公用' : ((S.course && S.course.groups[gid] && S.course.groups[gid].name) || '已移除的小組'));
const sortedItems = (bucket) => Object.entries(bucket || {}).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
const hhmm = (ts) => { const d = new Date(ts || 0); return `${String(d.getMonth() + 1)}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

function canDelete(item) {
  if (isTeacher()) return true;
  return item.device && item.device === deviceId();
}

function itemRow(sc, id, item) {
  const isFile = item.kind === 'file';
  const meta = [item.host || '', item.by || '', hhmm(item.createdAt), isFile && item.size ? formatBytes(item.size) : ''].filter(Boolean).map(E).join(' · ');
  return `<li class="fp-item${isFile ? ' is-file' : ''}">
      <span class="fp-icon" aria-hidden="true">${isFile ? '檔' : '連'}</span>
      <div class="fp-text"><a href="${E(item.url)}" target="_blank" rel="noopener noreferrer">${E(item.title)}</a><small>${meta}</small></div>
      ${canDelete(item) ? `<button type="button" class="small fp-del" data-fp-del="${E(sc)}|${E(id)}" aria-label="刪除「${E(item.title)}」">刪除</button>` : ''}
    </li>`;
}

function listSection(title, sc, note, opts = {}) {
  const rows = sortedItems(data.items[sc]);
  const body = rows.length
    ? `<ul class="fp-list">${rows.map(([id, it]) => itemRow(sc, id, it)).join('')}</ul>`
    : `<p class="fp-empty">${E(note)}</p>`;
  if (opts.collapsible) {
    const collapsed = publicCollapsed;
    return `<section class="fp-section${sc === PUBLIC_SCOPE ? ' is-public' : ''}${collapsed ? ' is-collapsed' : ''}">
      <h3><button type="button" class="fp-toggle" id="fp-public-toggle" aria-expanded="${!collapsed}" aria-controls="fp-public-body"><span>${E(title)}（${rows.length}）</span><span class="fp-toggle-label">${collapsed ? '展開' : '收合'}<span class="fp-chevron" aria-hidden="true">${collapsed ? '▸' : '▾'}</span></span></button></h3>
      <div id="fp-public-body"${collapsed ? ' hidden' : ''}>${body}</div>
    </section>`;
  }
  return `<section class="fp-section${sc === PUBLIC_SCOPE ? ' is-public' : ''}">
      <h3>${E(title)}（${rows.length}）</h3>
      ${body}
    </section>`;
}

function canUpload(sc) {
  return !!folderFor(data.config, sc) && isProxyUrl(storageOf(data.config).proxyUrl);
}

function whereNote(sc) {
  const c = data.config;
  if (!canUpload(sc)) return '講師還沒建立這裡的雲端資料夾，目前可以先貼公開連結。';
  const folder = sc === PUBLIC_SCOPE ? c.public : c.groups[sc];
  return `公開連結只存網址。上傳的檔案存到雲端「${(c.course && c.course.name) || ''}／${(folder && folder.name) || ''}」，${sc === PUBLIC_SCOPE ? '所有人' : '同組'}都看得到，課後 ${KEEP_DAYS} 天移到垃圾桶。`;
}

function scopeOptions() {
  const gids = Object.keys((S.course && S.course.groups) || {});
  return [[PUBLIC_SCOPE, '講師公用・所有人'], ...gids.map((g) => [g, groupName(g)])]
    .map(([v, l]) => `<option value="${E(v)}"${v === scope ? ' selected' : ''}>${E(l)}（${Object.keys(data.items[v] || {}).length}）</option>`).join('');
}

/** 整個面板內容：只在開啟或切換範圍時重畫，表單才不會被別人的新素材洗掉 */
function render() {
  if (!panel || panel.hidden) return;
  const body = panel.querySelector('#fp-body');
  body.innerHTML = `${isTeacher() ? `<label class="fp-scope"><span>看哪裡</span><select id="fp-scope">${scopeOptions()}</select></label>` : ''}
    <div class="fp-actions">
      <button type="button" id="fp-add-link">貼連結</button>
      <button type="button" id="fp-add-file" class="primary">上傳檔案</button>
      <input type="file" id="fp-file" hidden>
    </div>
    <form id="fp-link-form" class="fp-link-form" hidden>
      <label for="fp-url">分享連結</label>
      <input id="fp-url" type="url" inputmode="url" placeholder="https://youtu.be/…" required>
      <label for="fp-title">名稱（可不填）</label>
      <input id="fp-title" type="text" maxlength="120" placeholder="例如：第一版 MV">
      <div class="fp-row"><button type="button" id="fp-link-cancel">取消</button><button type="submit" class="primary">加入</button></div>
    </form>
    <div id="fp-progress" class="fp-progress" hidden><span id="fp-progress-text"></span><progress id="fp-progress-bar" max="1" value="0"></progress></div>
    <p class="fp-note" id="fp-note"></p>
    <div id="fp-lists"></div>`;
  bind();
  renderLists();
}

/** 資料變動時只更新清單、說明與按鈕狀態 */
function renderLists() {
  if (!panel || panel.hidden) return;
  const own = scope;
  const lists = panel.querySelector('#fp-lists');
  if (!lists) return;
  const ownTitle = own === PUBLIC_SCOPE ? '講師公用檔案' : (isTeacher() ? `${groupName(own)}的素材` : '這組的素材');
  lists.innerHTML = `${own !== PUBLIC_SCOPE ? listSection('講師提供・所有人可用', PUBLIC_SCOPE, '講師還沒放公用檔案。', { collapsible: true }) : ''}
    ${listSection(ownTitle, own, '還沒有素材。貼一個分享連結，或上傳做好的檔案。')}`;
  panel.querySelector('#fp-note').textContent = whereNote(own);
  panel.querySelector('#fp-add-file').disabled = busy || !canUpload(own);
  const sel = panel.querySelector('#fp-scope');
  if (sel && document.activeElement !== sel) sel.innerHTML = scopeOptions();
  bindDeletes();
  const toggle = panel.querySelector('#fp-public-toggle');
  if (toggle) toggle.onclick = () => { publicCollapsed = !publicCollapsed; renderLists(); };
}

function setProgress(text, value) {
  const box = panel.querySelector('#fp-progress');
  if (!box) return;
  box.hidden = text == null;
  if (text != null) { panel.querySelector('#fp-progress-text').textContent = text; panel.querySelector('#fp-progress-bar').value = value || 0; }
}

function bind() {
  const form = panel.querySelector('#fp-link-form');
  panel.querySelector('#fp-add-link').onclick = () => { form.hidden = false; panel.querySelector('#fp-url').focus(); };
  panel.querySelector('#fp-link-cancel').onclick = () => { form.hidden = true; form.reset(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      await addLink(S.session.code, scope, {
        url: panel.querySelector('#fp-url').value, title: panel.querySelector('#fp-title').value, by: myName(), device: deviceId(),
      });
      form.hidden = true; form.reset();
      notify('連結已加入。');
    } catch (err) { notify(err.message); }
    busy = false;
  };
  const fileInput = panel.querySelector('#fp-file');
  panel.querySelector('#fp-add-file').onclick = () => fileInput.click();
  fileInput.onchange = () => { const f = fileInput.files && fileInput.files[0]; fileInput.value = ''; if (f) startUpload(f); };
  const sel = panel.querySelector('#fp-scope');
  if (sel) sel.onchange = () => { scope = sel.value; render(); };
}

function bindDeletes() {
  panel.querySelectorAll('[data-fp-del]').forEach((b) => {
    b.onclick = async () => {
      const [sc, id] = b.dataset.fpDel.split('|');
      const item = (data.items[sc] || {})[id];
      if (!item) return;
      const msg = item.kind === 'file' ? `「${item.title}」會從題本移除，雲端上的檔案也會移到垃圾桶。` : `「${item.title}」會從題本移除，原本的連結內容不受影響。`;
      if (!(await askConfirm(msg, { title: '刪除素材', okLabel: '刪除', danger: true }))) return;
      try { await removeItem(S.session.code, sc, id); } catch (err) { notify(err.message); }
    };
  });
}

async function startUpload(file) {
  if (busy) return;
  if (file.size > MAX_FILE_BYTES) { notify(`「${file.name}」有 ${formatBytes(file.size)}，超過 100 MB。大影片請先放到自己的雲端，再貼分享連結。`); return; }
  busy = true;
  renderLists();
  const target = scope;
  try {
    const result = await uploadFile(S.session.code, target, file, {
      by: myName(),
      device: deviceId(),
      onStage: (stage, p) => setProgress(stage === 'upload' ? `上傳中 ${Math.round(p * 100)}%｜${file.name}` : (stage === 'start' ? `準備上傳｜${file.name}` : `完成登記｜${file.name}`), p),
    });
    setProgress(null);
    notify(result.warnings.length ? `已上傳，但${result.warnings[0]}。請講師檢查雲端分享設定。` : '已上傳到雲端暫存。');
  } catch (err) {
    setProgress(null);
    notify(err.message);
  }
  busy = false;
  renderLists();
}

function mount() {
  if (panel) return;
  panel = document.createElement('aside');
  panel.id = 'files-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', '共享檔案');
  panel.innerHTML = `<div class="fp-heading"><div><strong>共享檔案</strong><small id="fp-sub"></small></div><button type="button" id="fp-close">收合</button></div><div id="fp-body" class="fp-body"></div>`;
  document.body.appendChild(panel);
  panel.querySelector('#fp-close').onclick = closeFilesPanel;
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); closeFilesPanel(); } });
}

/** 開啟面板。學員固定看自己這組；講師預設看講師公用，可切換。 */
export function openFilesPanel(startScope) {
  if (!S.session) return;
  mount();
  if (off) { off(); off = null; }
  const code = S.session.code;
  scope = isTeacher() ? (startScope || PUBLIC_SCOPE) : S.session.gid;
  if (!scope) { notify('請先加入小組。'); return; }
  panel.querySelector('#fp-sub').textContent = isTeacher() ? '講師公用與各組素材' : '同組共用・自動同步';
  panel.hidden = false;
  document.body.classList.add('files-open');
  data = { config: null, items: {} };
  render();
  off = isTeacher()
    ? watchAllFiles(code, (next) => { data = next; renderLists(); })
    : watchFiles(code, [PUBLIC_SCOPE, scope], (next) => { data = next; renderLists(); });
  panel.querySelector('#fp-close').focus();
}

export function closeFilesPanel() {
  if (off) { off(); off = null; }
  if (!panel) return;
  panel.hidden = true;
  document.body.classList.remove('files-open');
  setProgress(null);
}

/** 小組被刪掉或離開課程時，面板跟著收起 */
export function refreshFilesPanel() {
  if (!panel || panel.hidden) return;
  if (!S.session) { closeFilesPanel(); return; }
  if (!isTeacher() && scope !== S.session.gid) { closeFilesPanel(); return; }
  if (isTeacher() && scope !== PUBLIC_SCOPE && !(S.course && S.course.groups[scope])) { scope = PUBLIC_SCOPE; render(); return; }
  renderLists();
}

// ──────────────────────────────────────────────────────────────────────────────
// 講師課前準備「共享檔案」分頁
// ──────────────────────────────────────────────────────────────────────────────
let prepOff = null;
let prepData = { config: null, items: {} };
let prepCode = '';
let prepDraft = null; // 還沒存的選擇（模式、網址、根目錄、日期）
let pingInfo = null;

const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function draftFromConfig(c) {
  const st = storageOf(c);
  return {
    mode: 'shared', // 「用自己的帳號」開發中，暫時一律用平台共用空間
    proxyUrl: (c && c.proxyUrl) || st.proxyUrl || '',
    root: st.mode === 'own' && c && c.rootId ? folderUrl(c.rootId) : '',
    account: (c && c.mode === 'own' && c.account) || '',
    classDate: (c && c.classDate) || todayStr(),
  };
}

/** 課前準備分頁的內容（renderTeacher 呼叫）；資料靠 bindFilesPrep 的訂閱補上 */
export function filesPrepSection() {
  const c = prepData.config;
  if (!prepDraft) prepDraft = draftFromConfig(c);
  const d = prepDraft;
  const groups = Object.entries(S.course.groups || {});
  const made = c && c.course && c.course.id;
  const missing = groups.filter(([gid]) => !(c && c.groups && c.groups[gid])).length;
  const sharedProxyFixed = !!SHARED_STORAGE.proxyUrl;
  const storageCard = `<div class="prep-card fp-prep-card">
      <b>步驟 1｜雲端空間</b>
      <span class="prep-card-note">學員不用登入，上傳的檔案存進平台共用空間底下這門課的資料夾。</span>
      <div class="fp-choice is-on">
        <span><b>平台共用空間（預設）</b><small>${E(SHARED_STORAGE.account)}・<a href="${E(folderUrl(SHARED_STORAGE.rootId))}" target="_blank" rel="noopener">共用根目錄</a></small></span></div>
      <div class="fp-choice is-disabled" aria-disabled="true">
        <span><b>用自己的帳號 <em class="fp-dev">開發中</em></b><small>之後可以改用講師自己的 Google 雲端硬碟</small></span></div>
      ${!sharedProxyFixed ? `<label for="fp-proxy">代收程式網址（共用帳號部署後的網址）</label><input id="fp-proxy" type="url" value="${E(d.proxyUrl)}" placeholder="https://script.google.com/macros/s/…/exec">` : ''}
      <label for="fp-date">課程日期（從這天起算 ${KEEP_DAYS} 天後移到垃圾桶）</label><input id="fp-date" type="date" value="${E(d.classDate)}">
      <div class="prep-row"><button type="button" class="outline-btn" id="fp-ping">測試連線</button><button type="button" class="navy-btn" id="fp-save">儲存設定</button></div>
      <p class="fp-ping" id="fp-ping-result" role="status">${pingInfo ? E(pingInfo) : (c && c.account ? `目前使用：${E(c.account)}` : '')}</p>
    </div>`;
  const rulesCard = `<div class="prep-card fp-prep-card">
      <b>步驟 2｜規則</b>
      <div class="fp-rules"><span>單檔上限</span><b>${formatBytes(MAX_FILE_BYTES)}</b><span>誰能開資料夾</span><b>講師＋同組學員（知道連結的人）</b><span>保存期限</span><b>課程日期後 ${KEEP_DAYS} 天</b><span>公開連結</span><b>只存網址，不搬檔案</b></div>
    </div>`;
  const folderTiles = made ? `<div class="fp-folders">
      <a class="fp-folder" href="${E(c.public.url)}" target="_blank" rel="noopener"><b>${E(c.public.name)}</b><small>所有人可看・講師放檔案</small></a>
      ${groups.map(([gid, g]) => { const f = c.groups && c.groups[gid]; return f ? `<a class="fp-folder" href="${E(f.url)}" target="_blank" rel="noopener"><b>${E(f.name)}</b><small>${E(g.name)}・同組可上傳</small></a>` : `<div class="fp-folder is-missing"><b>${E(g.name)}</b><small>還沒建立</small></div>`; }).join('')}
    </div>` : '';
  const setupCard = `<div class="prep-card fp-prep-card">
      <b>步驟 3｜建立公用與各組資料夾</b>
      <span class="prep-card-note">${made ? `已建立在「<a href="${E(c.course.url)}" target="_blank" rel="noopener">${E(c.course.name)}</a>」。之後新增小組，再按一次只會補建缺少的。` : `會在根目錄下建「${E(S.course.name)}_${E(S.session.code)}」，裡面放 00_講師公用和各組資料夾。`}</span>
      <div class="prep-row"><button type="button" class="navy-btn" id="fp-setup"${groups.length ? '' : ' disabled'}>${made ? (missing ? `補建 ${missing} 組資料夾` : '重新檢查資料夾') : `建立公用＋${groups.length} 組資料夾`}</button>${groups.length ? '' : '<span class="prep-card-note">先到「小組」分頁建立小組。</span>'}</div>
      ${folderTiles}
    </div>`;
  const counts = groups.map(([gid, g]) => `<li><span>${E(g.name)}</span><b>${Object.keys((prepData.items || {})[gid] || {}).length}</b></li>`).join('');
  const overview = `<div class="prep-card fp-prep-card">
      <b>講師公用檔案與各組素材</b>
      <span class="prep-card-note">講師公用目前 ${Object.keys((prepData.items || {})[PUBLIC_SCOPE] || {}).length} 個。上課中也可以從上方的「共享檔案」打開。</span>
      <div class="prep-row"><button type="button" class="navy-btn" id="fp-open-public">管理講師公用檔案</button></div>
      ${groups.length ? `<ul class="fp-counts">${counts}</ul>` : ''}
    </div>`;
  return `<section class="prep-pane prep-files"><h2>共享檔案</h2>${storageCard}${rulesCard}${setupCard}${overview}</section>`;
}

function readDraft() {
  const v = (id) => { const el = document.querySelector(id); return el ? el.value.trim() : undefined; };
  const mode = 'shared'; // 「用自己的帳號」開發中
  prepDraft = {
    ...prepDraft,
    mode,
    root: v('#fp-root') ?? prepDraft.root,
    proxyUrl: v('#fp-proxy') ?? prepDraft.proxyUrl,
    classDate: v('#fp-date') || prepDraft.classDate,
  };
  return prepDraft;
}

function draftStorage(d) {
  if (d.mode === 'own') {
    const rootId = parseFolderId(d.root);
    if (!rootId) throw Error('請貼上雲端硬碟資料夾的連結。');
    if (!isProxyUrl(d.proxyUrl)) throw Error('代收程式網址要像 https://script.google.com/macros/s/…/exec。');
    return { mode: 'own', rootId, proxyUrl: d.proxyUrl };
  }
  const proxyUrl = SHARED_STORAGE.proxyUrl || d.proxyUrl;
  if (!isProxyUrl(proxyUrl)) throw Error('共用帳號的代收程式還沒部署。部署後把網址貼在這裡，學員才能上傳檔案；貼連結不受影響。');
  return { mode: 'shared', rootId: SHARED_STORAGE.rootId, proxyUrl };
}

/** 綁定課前準備「共享檔案」分頁；rerender 會自己重畫 */
export function bindFilesPrep(rerenderFn) {
  const code = S.session.code;
  if (prepCode !== code || !prepOff) {
    if (prepOff) prepOff();
    prepCode = code; prepDraft = null; pingInfo = null;
    let first = true;
    prepOff = watchAllFiles(code, (next) => {
      prepData = next;
      if (first) { first = false; prepDraft = null; }
      if (S.session && S.session.role === 'teacher' && S.prepTab === 'f') rerenderFn();
    });
  }
  ['#fp-root', '#fp-proxy', '#fp-date'].forEach((id) => { const el = document.querySelector(id); if (el) el.oninput = () => readDraft(); });
  document.querySelector('#fp-ping').onclick = async (ev) => {
    const btn = ev.currentTarget;
    try {
      const st = draftStorage(readDraft());
      btn.disabled = true; btn.textContent = '測試中…';
      const r = await pingStorage(st.proxyUrl, st.rootId);
      pingInfo = `連線成功：代收帳號 ${r.account}，根目錄「${(r.root && r.root.name) || ''}」可以使用。`;
      if (prepDraft.mode === 'own') prepDraft.account = r.account;
    } catch (err) { pingInfo = err.message; }
    rerenderFn();
  };
  document.querySelector('#fp-save').onclick = async (ev) => {
    const btn = ev.currentTarget;
    try {
      const d = readDraft();
      const st = draftStorage(d);
      btn.disabled = true;
      const moved = await saveStorage(code, { ...st, account: d.account, classDate: d.classDate });
      notify(moved ? '設定已儲存。根目錄換了，請再按一次「建立公用與各組資料夾」。' : '設定已儲存。');
    } catch (err) { notify(err.message); btn.disabled = false; }
  };
  document.querySelector('#fp-setup').onclick = async (ev) => {
    const btn = ev.currentTarget;
    try {
      const d = readDraft();
      const st = draftStorage(d);
      btn.disabled = true; btn.textContent = '建立中…';
      await saveStorage(code, { ...st, account: d.account, classDate: d.classDate });
      const groups = Object.entries(S.course.groups || {}).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0)).map(([gid, g]) => ({ gid, name: g.name }));
      const r = await setupFolders(code, S.course.name, groups);
      notify(r.warnings && r.warnings.length ? `資料夾已建立，但有 ${r.warnings.length} 個無法開啟連結分享，學員可能打不開檔案。請在雲端硬碟手動開啟「知道連結的人可檢視」。` : '公用與各組資料夾都已建立。');
    } catch (err) { notify(err.message); }
    rerenderFn();
  };
  document.querySelector('#fp-open-public').onclick = () => openFilesPanel(PUBLIC_SCOPE);
}

/** 離開講師控制台或換課程時收掉課前準備分頁的訂閱 */
export function disposeFilesPrep() {
  if (prepOff) { prepOff(); prepOff = null; }
  prepCode = ''; prepDraft = null; pingInfo = null; prepData = { config: null, items: {} };
}
