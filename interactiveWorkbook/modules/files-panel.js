import { S } from './state.js';
import { E, notify } from './util.js';
import { deviceId } from './storage.js';
import { askConfirm } from './dialog.js';
import {
  PUBLIC_SCOPE, KEEP_DAYS, MAX_FILE_BYTES, watchFiles, watchAllFiles, addLink, uploadFile, removeItem,
  folderFor, formatBytes, storageReady, serviceReady,
  saveStorage, setupFolders, loginWithGoogle, useSharedStorage, PLATFORM_ACCOUNT,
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

function listSection(title, sc, note) {
  const rows = sortedItems(data.items[sc]);
  return `<section class="fp-section${sc === PUBLIC_SCOPE ? ' is-public' : ''}">
      <h3>${E(title)}（${rows.length}）</h3>
      ${rows.length ? `<ul class="fp-list">${rows.map(([id, it]) => itemRow(sc, id, it)).join('')}</ul>` : `<p class="fp-empty">${E(note)}</p>`}
    </section>`;
}

function canUpload(sc) {
  return storageReady(data.config) && !!folderFor(data.config, sc);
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
  lists.innerHTML = `${own !== PUBLIC_SCOPE ? listSection('講師提供・所有人可用', PUBLIC_SCOPE, '講師還沒放公用檔案。') : ''}
    ${listSection(ownTitle, own, '還沒有素材。貼一個分享連結，或上傳做好的檔案。')}`;
  panel.querySelector('#fp-note').textContent = whereNote(own);
  panel.querySelector('#fp-add-file').disabled = busy || !canUpload(own);
  const sel = panel.querySelector('#fp-scope');
  if (sel && document.activeElement !== sel) sel.innerHTML = scopeOptions();
  bindDeletes();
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
    notify('已上傳到雲端暫存。');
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
let prepDate = ''; // 還沒存的課程日期

const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** 課前準備分頁的內容（renderTeacher 呼叫）；資料靠 bindFilesPrep 的訂閱補上 */
export function filesPrepSection() {
  const c = prepData.config;
  if (!prepDate) prepDate = (c && c.classDate) || todayStr();
  const ready = serviceReady();
  const groups = Object.entries(S.course.groups || {});
  const linked = !!(c && c.mode);
  const made = !!(c && c.course && c.course.id);
  const missing = groups.filter(([gid]) => !(c && c.groups && c.groups[gid])).length;
  const who = !linked ? '' : c.mode === 'shared'
    ? `目前使用平台共用空間（${E(c.account || PLATFORM_ACCOUNT)}）。`
    : `目前存到 ${E(c.account)} 的雲端硬碟。`;
  const storageCard = `<div class="prep-card fp-prep-card">
      <b>步驟 1｜連結雲端硬碟</b>
      <span class="prep-card-note">${ready ? '學員不用登入。上傳的檔案存進你選的雲端硬碟，題本只會碰它自己建立的「互動題本」資料夾。' : '共享檔案的雲端服務還沒啟用，目前只能貼連結。'}</span>
      <div class="fp-choice${linked && c.mode === 'google' ? ' is-on' : ''}">
        <span><b>用我的 Google 帳號</b><small>按一次登入，檔案存在你自己的雲端硬碟</small></span>
        <button type="button" class="navy-btn" id="fp-login"${ready ? '' : ' disabled'}>${linked && c.mode === 'google' ? '換帳號重新登入' : '用 Google 登入'}</button>
      </div>
      <div class="fp-choice${linked && c.mode === 'shared' ? ' is-on' : ''}">
        <span><b>用平台共用空間</b><small>不用登入，檔案存在 ${E(PLATFORM_ACCOUNT)}</small></span>
        <button type="button" class="outline-btn" id="fp-shared"${ready && !(linked && c.mode === 'shared') ? '' : ' disabled'}>${linked && c.mode === 'shared' ? '使用中' : '改用共用空間'}</button>
      </div>
      <p class="fp-ping" role="status">${who}</p>
    </div>`;
  const rulesCard = `<div class="prep-card fp-prep-card">
      <b>步驟 2｜規則</b>
      <div class="fp-rules"><span>單檔上限</span><b>${formatBytes(MAX_FILE_BYTES)}</b><span>誰能開資料夾</span><b>講師＋同組學員（知道連結的人）</b><span>保存期限</span><b>課程日期後 ${KEEP_DAYS} 天</b><span>公開連結</span><b>只存網址，不搬檔案</b></div>
    </div>`;
  const folderTiles = made ? `<div class="fp-folders">
      <a class="fp-folder" href="${E(c.public.url)}" target="_blank" rel="noopener"><b>${E(c.public.name)}</b><small>所有人可看・講師放檔案</small></a>
      ${groups.map(([gid, g]) => { const f = c.groups && c.groups[gid]; return f ? `<a class="fp-folder" href="${E(f.url)}" target="_blank" rel="noopener"><b>${E(g.name)}</b><small>同組可上傳</small></a>` : `<div class="fp-folder is-missing"><b>${E(g.name)}</b><small>還沒建立</small></div>`; }).join('')}
    </div>` : '';
  const setupCard = `<div class="prep-card fp-prep-card">
      <b>步驟 3｜建立公用與各組資料夾</b>
      <span class="prep-card-note">${made ? `已建立在「<a href="${E(c.course.url)}" target="_blank" rel="noopener">${E(c.course.name)}</a>」。之後新增小組，再按一次只會補建缺少的。` : `會在「互動題本」資料夾下建「${E(S.course.name)}_${E(S.session.code)}」，裡面放 00_講師公用和各組資料夾。`}</span>
      <label for="fp-date">課程日期（從這天起算 ${KEEP_DAYS} 天後移到垃圾桶）</label><input id="fp-date" type="date" value="${E(prepDate)}">
      <div class="prep-row"><button type="button" class="navy-btn" id="fp-setup"${groups.length && linked && ready ? '' : ' disabled'}>${made ? (missing ? `補建 ${missing} 組資料夾` : '重新檢查資料夾') : `建立公用＋${groups.length} 組資料夾`}</button>${!linked ? '<span class="prep-card-note">先完成步驟 1。</span>' : (groups.length ? '' : '<span class="prep-card-note">先到「小組」分頁建立小組。</span>')}</div>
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

/** 綁定課前準備「共享檔案」分頁；rerender 會自己重畫 */
export function bindFilesPrep(rerenderFn) {
  const code = S.session.code;
  if (prepCode !== code || !prepOff) {
    if (prepOff) prepOff();
    prepCode = code; prepDate = '';
    prepOff = watchAllFiles(code, (next) => {
      prepData = next;
      if (S.session && S.session.role === 'teacher' && S.prepTab === 'f') rerenderFn();
    });
  }
  const dateEl = document.querySelector('#fp-date');
  if (dateEl) dateEl.oninput = () => { prepDate = dateEl.value; };
  const busy = (btn, text) => { btn.disabled = true; btn.textContent = text; };
  document.querySelector('#fp-login').onclick = async (ev) => {
    const btn = ev.currentTarget;
    try {
      const pending = loginWithGoogle(code); // 先開視窗，避免被擋
      busy(btn, '等待登入…');
      const { email } = await pending;
      const moved = await saveStorage(code, { mode: 'google', account: email, classDate: prepDate });
      notify(`已連到 ${email} 的雲端硬碟。${moved ? '帳號換了，' : ''}請按步驟 3 建立資料夾。`);
    } catch (err) { notify(err.message); }
    rerenderFn();
  };
  document.querySelector('#fp-shared').onclick = async (ev) => {
    const btn = ev.currentTarget;
    try {
      busy(btn, '切換中…');
      const r = await useSharedStorage(code);
      await saveStorage(code, { mode: 'shared', account: r.account, classDate: prepDate });
      notify('已改用平台共用空間，請按步驟 3 建立資料夾。');
    } catch (err) { notify(err.message); }
    rerenderFn();
  };
  document.querySelector('#fp-setup').onclick = async (ev) => {
    const btn = ev.currentTarget;
    try {
      busy(btn, '建立中…');
      const c = prepData.config || {};
      await saveStorage(code, { mode: c.mode, account: c.account, classDate: prepDate });
      const groups = Object.entries(S.course.groups || {}).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0)).map(([gid, g]) => ({ gid, name: g.name }));
      const r = await setupFolders(code, S.course.name, groups);
      notify(r.warnings && r.warnings.length ? '資料夾已建立，但無法開啟「知道連結的人可檢視」，學員可能打不開檔案。請在雲端硬碟手動開啟分享。' : '公用與各組資料夾都已建立。');
    } catch (err) { notify(err.message); }
    rerenderFn();
  };
  document.querySelector('#fp-open-public').onclick = () => openFilesPanel(PUBLIC_SCOPE);
}

/** 離開講師控制台或換課程時收掉課前準備分頁的訂閱 */
export function disposeFilesPrep() {
  if (prepOff) { prepOff(); prepOff = null; }
  prepCode = ''; prepDate = ''; prepData = { config: null, items: {} };
}
