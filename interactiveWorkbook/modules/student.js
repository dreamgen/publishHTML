import {
  S, myGroup, fieldsOf, currentEx, exNumber, firstQid, answerSource, isPersonQ, myPid,
} from './state.js';
import { E, exLabel, notify } from './util.js';
import {
  shell, tabs, bindTabs, identityBar, bindIdentityBar, noQuestionsNotice, archiveWindow,
} from './ui.js';
import { validateAnswer } from './schema.js';
import {
  saveAnswer, savePersonAnswer, archivesFor, respondents, respondentId,
} from './data.js';
import { chartSpecs, computeChart, chartCard } from './stats.js';
import { markActivity, markEntered } from './live.js';
import {
  canEdit, myEditLock, editLockBanner, mountEditLock, unmountEditLock,
  touchLock, releaseLock, resetEditLock,
} from './editlock.js';
// 循環 import（student → teacher → ui → student）：只在函式體內使用，不在模組頂層執行期取值。
import { answerText } from './teacher.js';
import { askConfirm, askChoice } from './dialog.js';
import {
  uploadImage, deleteImage, imageIdsIn, thumbHTML, hydrateImages,
} from './images.js';

// ──────────────────────────────────────────────────────────────────────────────
// 8. 學員作答畫面
// ──────────────────────────────────────────────────────────────────────────────

/**
 * 小組題 vs. 個人題的三個差別，集中在這裡：
 * - 能不能編輯：小組題要有組內編輯權；個人題每台裝置都能填（答案是自己的）。
 * - live 標記的 key：小組題用 gid；個人題用 `<gid>~<pid>`，投影的狀態點才對得到人。
 * - 答案來源：answerSource(qid)（state.js）。
 */
export function canEditHere() {
  if (!S.session || !S.session.gid) return false;
  return isPersonQ(S.qid) || canEdit(S.session.gid);
}

function liveId() {
  return isPersonQ(S.qid) ? respondentId(S.session.gid, myPid()) : S.session.gid;
}

/** 交出後看全班結果時，「修改我的答案」切回作答表單的那一題（換題就回到結果） */
let editingAfterSubmit = null;
export function applyDefaults() {
  fieldsOf(S.qid).forEach((f) => {
    if (f.type === 'checkbox' && !Array.isArray(S.draft[f.key])) S.draft[f.key] = [];
    if (f.type === 'radio' && S.draft[f.key] == null) S.draft[f.key] = '';
    if (f.type === 'list' && !Array.isArray(S.draft[f.key])) {
      S.draft[f.key] = Array.from({ length: Math.max(1, f.minItems || 0) }, () => '');
    }
    if (f.type === 'table' && !Array.isArray(S.draft[f.key])) {
      const n = Math.max(1, Math.min(f.minRows || 1, 12));
      S.draft[f.key] = Array.from({ length: n }, () => Object.fromEntries(f.columns.map((c) => [c.key, ''])));
    }
    if (['text', 'textarea', 'number', 'date'].includes(f.type) && S.draft[f.key] == null) S.draft[f.key] = '';
    if (f.type === 'image' && typeof S.draft[f.key] !== 'string') S.draft[f.key] = '';
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// 圖片欄位（每個欄位 1 張）
//
// 上傳只是先把圖片放進 images/<CODE>/<gid>/<qid>/<imgId>，答案仍要按「儲存」才算數（與其他欄位一致）。
// 「已上傳、還沒儲存」的圖記在 pendingUploads：它從未被任何已存答案引用，所以
//   - 存檔前又換一張或按移除 → 立即刪掉前一張；
//   - 草稿被捨棄（切題確認捨棄、重新載入本題、離開本組）→ 在下一次畫面重畫／離開時刪掉。
// 已存答案裡的舊圖，要等新答案存檔成功之後才刪（見 saveDraft），而且封存紀錄還引用它時不刪。
// ──────────────────────────────────────────────────────────────────────────────
/** `${qid}|${key}` → { code, gid, qid, key, imgId }：已上傳但還沒存進答案的圖片 */
const pendingUploads = new Map();
/** `${qid}|${key}` → 目前狀態文字（壓縮中…／上傳中…）；放模組層級，重畫也不會掉 */
const uploadState = new Map();

const imgSlot = (qid, key) => `${qid}|${key}`;

function dropPending(p) {
  pendingUploads.delete(imgSlot(p.qid, p.key));
  deleteImage(p.code, p.gid, p.qid, p.imgId).catch(() => { /* 清不掉只是留下該組底下的垃圾，刪組／重置時會一併清 */ });
}

/** 草稿已經不再引用的未儲存上傳（切題、重新載入、換組）一律刪掉 */
function prunePending() {
  pendingUploads.forEach((p) => {
    const stillHere = S.session && S.session.code === p.code && S.session.gid === p.gid
      && S.qid === p.qid && S.draft[p.key] === p.imgId;
    if (!stillHere) dropPending(p);
  });
}

/** 離開本組（或更正身分）時：這台裝置所有未儲存的上傳都不會再被引用 */
function flushPending(session) {
  pendingUploads.forEach((p) => { if (!session || (p.code === session.code && p.gid === session.gid)) dropPending(p); });
}

function paintImageStatus(key, text) {
  const el = document.querySelector(`[data-image-status="${CSS.escape(key)}"]`);
  if (el) el.textContent = text;
}

export function renderImageField(f) {
  const imgId = S.draft[f.key] || '';
  const slot = imgSlot(S.qid, f.key);
  const busy = uploadState.get(slot) || '';
  const pending = pendingUploads.get(slot);
  const statusText = busy || (pending && pending.imgId === imgId ? '已上傳，請記得按「儲存」才算數。' : '');
  const id = 'img-' + f.key.replace(/[^\w-]/g, '_');
  return `<div class="form-field image-field" data-image-field="${E(f.key)}"><label for="${id}">${E(f.label)}${
    f.required ? ' <span aria-hidden="true">＊</span>' : ''}</label>${
    f.hint ? `<p class="muted">${E(f.hint)}</p>` : ''
  }<div class="img-field-body">${
    imgId
      ? thumbHTML({
        code: S.session.code, gid: S.session.gid, qid: S.qid, imgId, title: f.label, cls: 'img-thumb-student',
      })
      : '<div class="img-empty">尚未上傳圖片</div>'
  }<div class="img-actions"><label class="img-pick${busy ? ' is-busy' : ''}"><input id="${id}" type="file" accept="image/*" data-image-input="${E(f.key)}"${busy ? ' disabled' : ''}><span>${
    imgId ? '更換' : '上傳圖片'
  }</span></label>${
    imgId ? `<button type="button" class="danger small" data-image-remove="${E(f.key)}"${busy ? ' disabled' : ''}>移除</button>` : ''
  }</div></div><p class="muted img-status" role="status" data-image-status="${E(f.key)}">${E(statusText)}</p></div>`;
}

async function onImagePicked(input) {
  const key = input.dataset.imageInput;
  const file = input.files && input.files[0];
  input.value = ''; // 同一個檔案再選一次也要觸發 change
  if (!file || !S.session || !S.session.gid) return;
  if (!canEditHere() || S.course.locks[S.qid]) {
    notify('你目前沒有編輯權（或這一題已關閉），沒辦法上傳圖片。');
    return;
  }
  const { code, gid } = S.session;
  const qid = S.qid;
  const slot = imgSlot(qid, key);
  if (uploadState.has(slot)) return;
  touchMine();
  markActivity(code, liveId(), qid, key);
  uploadState.set(slot, '壓縮中…');
  renderStudent();
  try {
    const imgId = await uploadImage(code, gid, qid, key, file, (stage) => {
      const text = stage === 'upload' ? '上傳中…' : '壓縮中…';
      uploadState.set(slot, text);
      paintImageStatus(key, text);
    });
    // 上傳期間已經離開這一題／這一組：這張圖不會再被引用，直接刪掉。
    if (!S.session || S.session.code !== code || S.session.gid !== gid || S.qid !== qid) {
      deleteImage(code, gid, qid, imgId).catch(() => {});
      return;
    }
    const prev = pendingUploads.get(slot);
    if (prev && prev.imgId !== imgId) dropPending(prev); // 存檔前又換了一張：前一張從未被引用，立即刪
    pendingUploads.set(slot, {
      code, gid, qid, key, imgId,
    });
    S.draft[key] = imgId;
    markDirty();
  } catch (e) {
    notify((e && e.message) || '圖片上傳失敗，請再試一次。');
  } finally {
    uploadState.delete(slot);
    if (S.session && S.session.role === 'student' && S.qid === qid) renderStudent();
  }
}

function bindImageFields() {
  document.querySelectorAll('[data-image-input]').forEach((el) => el.addEventListener('change', () => onImagePicked(el)));
  document.querySelectorAll('[data-image-remove]').forEach((el) => el.addEventListener('click', () => {
    const key = el.dataset.imageRemove;
    const slot = imgSlot(S.qid, key);
    const pending = pendingUploads.get(slot);
    if (pending && pending.imgId === S.draft[key]) dropPending(pending); // 還沒存過的那張直接刪
    // 已存答案裡的那張要等存檔成功才刪（不按儲存就等於沒移除）
    S.draft[key] = '';
    markDirty();
    renderStudent();
  }));
  hydrateImages(document.querySelector('#fields'));
}

export function fieldBox(key, label, type, value, opts = {}) {
  const id = 'f-' + key.replace(/[^\w-]/g, '_');
  const star = opts.required ? ' <span aria-hidden="true">＊</span>' : '';
  const control = type === 'textarea'
    ? `<textarea id="${id}" data-field="${E(key)}">${E(value ?? '')}</textarea>`
    : `<input id="${id}" data-field="${E(key)}" type="${type}" ${type === 'number' ? 'min="0" step="1"' : ''} value="${E(value ?? '')}">`;
  return `<div class="form-field"><label for="${id}">${E(label)}${star}</label>${
    opts.hint ? `<p class="muted">${E(opts.hint)}</p>` : ''}${control}</div>`;
}

export function renderReference(refDef) {
  if (!refDef) return '';
  return `<div class="table-scroll"><table class="data-table">${
    refDef.caption ? `<caption>${E(refDef.caption)}</caption>` : ''
  }<thead><tr>${(refDef.columns || []).map((c) => `<th>${E(c)}</th>`).join('')}</tr></thead><tbody>${
    (refDef.rows || []).map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th>${E(c)}</th>` : `<td>${E(c)}</td>`)).join('')}</tr>`).join('')
  }</tbody></table></div>`;
}

export function renderListField(f) {
  const items = S.draft[f.key] || [];
  return `<div class="form-field"><label>${E(f.label)}${f.required ? ' <span aria-hidden="true">＊</span>' : ''}</label>${
    f.minItems ? `<p class="muted">至少填 ${f.minItems} 項。</p>` : ''
  }${items.map((v, i) => `<div class="row-card list-item"><div class="toolbar"><h3>${E(f.itemLabel || '項目')} ${i + 1}</h3>${
    items.length > 1 ? `<button type="button" class="danger small" data-list-remove="${E(f.key)}" data-idx="${i}">移除</button>` : ''
  }</div>${
    f.itemType === 'text'
      ? `<input data-list="${E(f.key)}" data-idx="${i}" type="text" value="${E(v)}">`
      : `<textarea data-list="${E(f.key)}" data-idx="${i}">${E(v)}</textarea>`
  }</div>`).join('')}<button type="button" data-list-add="${E(f.key)}">＋ 新增${E(f.itemLabel || '項目')}</button></div>`;
}

export function renderTableField(f) {
  const rows = S.draft[f.key] || [];
  return `<div class="form-field"><label>${E(f.label)}${f.required ? ' <span aria-hidden="true">＊</span>' : ''}</label>${
    f.minRows ? `<p class="muted">至少填 ${f.minRows} 列。</p>` : ''
  }${rows.map((row, i) => `<section class="row-card"><div class="toolbar"><h3>${E(f.itemLabel || '項目')} ${i + 1}</h3>${
    rows.length > 1 ? `<button type="button" class="danger small" data-table-remove="${E(f.key)}" data-idx="${i}">移除</button>` : ''
  }</div><div class="row-grid" style="grid-template-columns:repeat(${f.columns.length},minmax(0,1fr))">${
    f.columns.map((c) => `<div class="form-field"><label>${E(c.label)}</label><input data-table="${E(f.key)}" data-col="${E(c.key)}" data-idx="${i}" type="${
      c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text'
    }" ${c.type === 'number' ? 'min="0" step="1"' : ''} value="${E(row[c.key] || '')}"></div>`).join('')
  }</div></section>`).join('')}<button type="button" data-table-add="${E(f.key)}">＋ 新增${E(f.itemLabel || '項目')}</button></div>`;
}

export function renderChoiceField(f) {
  if (f.type === 'radio') {
    return `<div class="form-field"><label>${E(f.label)}${f.required ? ' <span aria-hidden="true">＊</span>' : ''}</label>${
      f.options.map((o, i) => `<label class="choice"><input type="radio" name="radio-${E(f.key)}" data-radio="${E(f.key)}" value="${E(o)}" ${
        S.draft[f.key] === o ? 'checked' : ''
      }><span>${i + 1}．${E(o)}</span></label>`).join('')
    }</div>`;
  }
  const selected = S.draft[f.key] || [];
  const limitHit = f.maxSelect != null && selected.length >= f.maxSelect;
  return `<div class="form-field"><label>${E(f.label)}${f.required ? ' <span aria-hidden="true">＊</span>' : ''}</label>${
    f.maxSelect != null ? `<p class="muted">已選 ${selected.length}／${f.maxSelect} 項${
      f.minSelect != null && f.minSelect !== f.maxSelect ? `（至少 ${f.minSelect} 項）` : ''
    }</p>` : ''
  }${f.options.map((o, i) => `<label class="choice"><input type="checkbox" data-checkbox="${E(f.key)}" data-idx="${i}" ${
    selected.includes(i) ? 'checked' : ''
  } ${limitHit && !selected.includes(i) ? 'disabled' : ''}><span>${E(o)}</span></label>`).join('')}</div>`;
}

export function renderField(f) {
  if (f.type === 'radio' || f.type === 'checkbox') return renderChoiceField(f);
  if (f.type === 'list') return renderListField(f);
  if (f.type === 'table') return renderTableField(f);
  if (f.type === 'image') return renderImageField(f);
  const inputType = f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'text' ? 'text' : 'textarea';
  return fieldBox(f.key, f.label, inputType, S.draft[f.key], { required: f.required, hint: f.hint });
}

/**
 * 封存內容提示。來源有兩種，共用同一個節點與同一個浮動視窗：
 * （1）講師合併小組時選了「兩者皆保留」的那一份；
 * （2）講師修改題目時，原題連同各組答案被封存，封存的那一份會掛在**新題**的 qid 上，
 *      所以學員一進到新題就看得到入口，可以把舊答案複製回來。
 * 封存只有該組自己看得到，也不進匯出檔——這一點要寫在畫面上，避免學員以為講師已經收到。
 */
export function archiveNotice() {
  const records = archivesFor(answerSource(S.qid), S.qid);
  if (!records.length) return '';
  const who = isPersonQ(S.qid) ? '只有你自己' : '只有你們這一組';
  return `<div class="notice archive-notice"><b>這一題有 ${records.length} 筆封存內容。</b>這是過去保留下來的答案，${who}看得到，不會出現在講師的匯出檔裡。需要的話可以複製回目前的作答欄位。<div class="toolbar"><button type="button" id="open-archives">看封存內容</button></div></div>`;
}

export function bindArchiveNotice() {
  const button = document.querySelector('#open-archives');
  if (!button) return;
  button.onclick = () => {
    const exDef = currentEx();
    const records = archivesFor(answerSource(S.qid), S.qid).map((rec) => {
      let parsed = {};
      try { parsed = JSON.parse(rec.json) || {}; } catch { parsed = {}; }
      return {
        id: rec.id,
        label: rec.label || '封存內容',
        savedAt: rec.savedAt,
        text: exDef ? answerText(exDef, parsed) : '',
      };
    });
    const n = exNumber(S.qid);
    const where = exDef ? `${n >= 0 ? `${exLabel(n)}｜` : ''}${exDef.title || ''}` : '這一題';
    archiveWindow(records, { title: `${where}｜封存內容` });
  };
}

/**
 * 編輯權變動的處理。
 *
 * 為什麼可以直接重畫：學員打的字在每一個 input 事件就寫進 S.draft 了，renderStudent() 是從 S.draft
 * 畫出來的，所以重畫不會讓畫面上的文字消失——只是欄位變成唯讀，內容留在那裡讓他自己複製。
 * 依規劃文件，被接手者未儲存的內容不做額外保護，但一定要讓他知道發生了什麼事。
 */
function handleEditLockChange(event) {
  if (!S.session || S.session.role !== 'student') return;
  if (event && event.kind === 'takenOver') {
    const who = event.holderName ? `「${event.holderName}」` : '同組的其他裝置';
    notify(`${who}已接手本組的編輯權，你的畫面已切換為唯讀。畫面上的文字會留著讓你複製，但沒辦法再儲存；要繼續填寫請跟對方講一聲，或等對方閒置 5 分鐘之後接手。`);
  }
  renderStudent();
}

/** 任何動作都讓閒置計時歸零。節流由 editlock.js 負責，這裡不必自己節流。 */
export function touchMine() {
  if (!S.session || S.session.role !== 'student' || !S.session.gid) return;
  touchLock(S.session.code, S.session.gid);
}

/**
 * 「離開本組」與身分列的「更正」都要釋放編輯權。
 * 這兩顆按鈕分別由 shell() 與 bindIdentityBar() 綁定（都在 ui.js），所以這裡用包一層的方式處理：
 * 兩者都是「真的離開了才把 S.session 清成 null」，用這一點就能分辨使用者有沒有在提示窗按取消。
 * 原 handler 是 async（要等使用者在自製提示窗按下確定，S.session 才會被清掉），
 * 所以這裡必須 await 它的回傳值之後再檢查，不能呼叫完就同步檢查。
 */
function bindLeaveRelease() {
  ['#logout', '#fix-identity'].forEach((selector) => {
    const button = document.querySelector(selector);
    if (!button || button.dataset.editlockWrapped) return;
    const original = button.onclick;
    if (typeof original !== 'function') return;
    button.dataset.editlockWrapped = '1';
    button.onclick = async (ev) => {
      const before = S.session;
      const result = await original.call(button, ev);
      if (before && before.gid && !S.session) {
        flushPending(before);
        releaseLock(before.code, before.gid);
        resetEditLock();
      }
      return result;
    };
  });
}

/**
 * 切換題目也算動作。bindTabs() 在 ui.js，這裡同樣用包一層的方式補上 touch。
 * 原 handler 是 async，這裡只是先 touch 再把它的 Promise 原樣回傳，不需要等它。
 */
function bindTabTouch() {
  document.querySelectorAll('[data-qid]').forEach((button) => {
    const original = button.onclick;
    if (typeof original !== 'function' || button.dataset.editlockWrapped) return;
    button.dataset.editlockWrapped = '1';
    button.onclick = (ev) => { touchMine(); return original.call(button, ev); };
  });
}

// ── 作答進度：必填（或有數量條件）的欄位填了幾個 ───────────────────────────
const strOf = (v) => String(v ?? '').trim();

function fieldDone(f, v) {
  if (f.type === 'checkbox') return Array.isArray(v) && v.length >= Math.max(1, f.minSelect || 0);
  if (f.type === 'list') return Array.isArray(v) && v.filter((x) => strOf(x)).length >= Math.max(1, f.minItems || 0);
  if (f.type === 'table') {
    return Array.isArray(v) && v.filter((r) => r && Object.values(r).some((x) => strOf(x))).length >= Math.max(1, f.minRows || 0);
  }
  return !!strOf(v);
}

/** { done, total }：total 是必填或有最少數量條件的欄位數 */
export function requiredProgress(exDef, draft) {
  const need = (exDef.fields || []).filter((f) => f.required || f.minSelect || f.minItems || f.minRows);
  return { done: need.filter((f) => fieldDone(f, (draft || {})[f.key])).length, total: need.length };
}

function progressHTML(exDef) {
  const { done, total } = requiredProgress(exDef, S.draft);
  if (!total) return '';
  const left = total - done;
  return `<div class="req-progress" id="req-progress" data-left="${left}">
      <div class="req-progress-row"><span>必填 <b id="req-done">${done}</b> / ${total}</span><span class="req-left" id="req-left">${left ? `還差 ${left} 題` : '必填都完成了'}</span></div>
      <div class="req-bar"><span id="req-fill" style="width:${((done / total) * 100).toFixed(1)}%"></span></div>
    </div>`;
}

/** 輸入時只更新進度條，不重畫整頁（避免輸入框失去焦點） */
function paintProgress() {
  const box = document.querySelector('#req-progress');
  const exDef = currentEx();
  if (!box || !exDef) return;
  const { done, total } = requiredProgress(exDef, S.draft);
  const left = total - done;
  box.dataset.left = String(left);
  const d = box.querySelector('#req-done');
  const l = box.querySelector('#req-left');
  const fill = box.querySelector('#req-fill');
  if (d) d.textContent = String(done);
  if (l) l.textContent = left ? `還差 ${left} 題` : '必填都完成了';
  if (fill) fill.style.width = `${total ? ((done / total) * 100).toFixed(1) : 0}%`;
}

/** 題目頂端：這題是小組一起答，還是每個人自己答 */
function modeBanner(exDef) {
  if (exDef.answerMode === 'person') {
    return `<div class="mode-banner is-person" role="note"><span class="mode-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.5 3-6 7-6s7 2.5 7 6"/></svg></span><span><b>每人各自作答</b>這題是你自己的答案，組員看不到，也不用等別人。</span></div>`;
  }
  const mine = canEdit(S.session.gid);
  return `<div class="mode-banner is-group" role="note"><span class="mode-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 19c0-3 3-5 6-5s6 2 6 5M15 14.5c3 0 6 1.5 6 4.5"/></svg></span><span><b>小組一起作答</b>${
    mine ? '全組共用一份答案，你是本組的填寫者。' : '全組共用一份答案，同時只有一台手機能填寫。'}</span></div>`;
}

/** 交出後看全班結果（題目設了 showResults）：同一套統計圖，自己的選項標成橘色 */
function resultsView(exDef, src) {
  const qid = exDef.qid;
  const list = respondents(S.course, qid);
  const person = exDef.answerMode === 'person';
  const unit = person ? '人' : '組';
  const done = list.filter(([, r]) => r.complete && r.complete[qid]).length;
  const specs = chartSpecs(exDef);
  const mine = src.answers[qid] || {};
  const when = src.updated[qid] ? new Date(src.updated[qid]).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) : '';
  const charts = specs.map((spec) => chartCard(spec, computeChart(spec, list, qid, unit), { mine, maxWall: 12 })).join('');
  return `<div class="submitted-banner" role="status"><span class="submitted-icon" aria-hidden="true">✓</span><span><b>已交出${when ? `・${E(when)}` : ''}</b>要改還是可以改，改完記得再交一次。</span></div>
    <div class="results-head"><h2>全班結果</h2><span class="muted">${done} / ${list.length} ${unit}已交・即時更新</span></div>
    <div class="results-list">${charts || '<p class="muted">這一題沒有可以統計的欄位。</p>'}</div>`;
}

/** 一題都還沒開放時的等待畫面：確認自己進對地方、看到同組的人 */
function waitingCard(group) {
  const names = Object.values(group.people || {}).map((p) => p.name).filter(Boolean);
  const me = (S.session && S.session.author) || '';
  return `<section class="card join-waiting">
      <div class="join-waiting-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></div>
      <h1>你已經進來了</h1>
      <p>講師還沒開放題目。開放之後畫面會自動跳過去，不用重新整理。</p>
      <div class="join-waiting-members"><b>${E(group.name)}</b>${names.length ? `<ul>${names.map((n) => `<li>${E(n)}${n === me ? '<span class="muted">（你）</span>' : ''}</li>`).join('')}</ul>` : ''}</div>
      <p class="muted">可以先按上方的「小組記事本」和組員討論。</p>
    </section>`;
}

export function renderStudent() {
  // 不論底下從哪一個分支 return，畫完之後都要重新判斷「前往講師的題目」按鈕要不要顯示
  queueMicrotask(refreshJump);
  const group = myGroup();
  if (!group) return;
  prunePending();
  if (!S.course.exercises.length) {
    unmountEditLock();
    shell(`${identityBar()}${noQuestionsNotice()}`);
    bindIdentityBar();
    bindLeaveRelease();
    return;
  }
  // qid 指不到任何已開放題目時（例如講師剛把這一題刪掉）先回到第一題，不要把畫面停在空白。
  if (exNumber(S.qid) < 0) S.qid = firstQid();
  const exDef = currentEx();
  if (!exDef) {
    unmountEditLock();
    shell(`${identityBar()}${noQuestionsNotice()}`);
    bindIdentityBar();
    bindLeaveRelease();
    return;
  }
  const n = exNumber(S.qid);
  const person = isPersonQ(S.qid);
  // 編輯權是小組題的事：個人題不顯示橫幅（但不交出編輯權，切回小組題時仍是自己）
  const lockBanner = person ? '' : editLockBanner(S.session.gid);
  const mountLock = () => {
    if (person) unmountEditLock();
    else mountEditLock(S.session.code, S.session.gid, { onChange: handleEditLockChange });
  };
  // 剛加入、講師一題都還沒開放：給一個「你已經進來了」的等待畫面，不要一進來就看到「練習一尚未開放」
  if (!S.dirty && !S.course.exercises.some((e) => !S.course.locks[e.qid])) {
    unmountEditLock();
    shell(`${identityBar()}${waitingCard(group)}`);
    bindIdentityBar();
    bindLeaveRelease();
    return;
  }
  if (S.course.locks[S.qid]) {
    // 鎖是**整組共用、不綁題目**，所以未開放畫面也要留著編輯權橫幅：
    // 講師關掉這一題時，持有者才還能主動交出、同組其他人才看得到狀態。
    // 橫幅拿掉的話，課程只有一題時這段空窗會整堂課存在，同組只能等閒置 5 分鐘。
    shell(`${lockBanner}${identityBar()}${tabs()}<section class="card waiting">
      <div class="eyebrow">依課程進度開放</div><h1>${exLabel(n)}尚未開放</h1>
      <p>請等候講師開放，再進入本題作答。</p><p>其他已開放的練習，可從上方按鈕進入。</p>
      ${S.dirty ? '<div class="notice warn">本題未儲存的修改暫留在此頁；請勿重新整理或離開，待講師重新開放後儲存。</div>' : ''}
      ${archiveNotice()}
      <p id="save-state" role="status" class="muted">開放狀態會即時更新，不需重新整理。</p></section>`);
    bindTabs();
    bindIdentityBar();
    bindArchiveNotice();
    bindLeaveRelease();
    bindTabTouch();
    mountLock();
    return;
  }
  // 「已進入」標記：規劃文件的判準是「進入即視為正在作答，不論有沒有輸入」，
  // 所以寫在這裡（真的看到作答畫面）而不是在欄位 focus 時。同一組同一題只會寫一次（live.js 自己去重）。
  markEntered(S.session.code, liveId(), S.qid);
  const src = answerSource(S.qid);
  if (editingAfterSubmit && editingAfterSubmit !== S.qid) editingAfterSubmit = null;
  const showResults = exDef.showResults && src.complete[S.qid] && !S.dirty && editingAfterSubmit !== S.qid;
  const head = `<span class="badge">${exLabel(n)}${exDef.time ? ' · ' + E(exDef.time) : ''}</span>
      <h1>${E(exDef.title)}</h1>`;
  if (showResults) {
    shell(`${lockBanner}${identityBar()}${tabs()}
      <div class="card results-card">${head}${resultsView(exDef, src)}</div>
      <div class="savebar savebar-results">
        <button id="edit-again">修改我的答案</button>
        ${nextQid() ? '<button class="primary" id="next-q">下一題 →</button>' : ''}
      </div>`);
    bindTabs();
    bindIdentityBar();
    bindLeaveRelease();
    bindTabTouch();
    mountLock();
    document.querySelector('#edit-again').onclick = () => { editingAfterSubmit = S.qid; renderStudent(); };
    const next = document.querySelector('#next-q');
    if (next) next.onclick = () => goToQuestion(nextQid());
    return;
  }
  const editable = canEditHere();
  const savedAt = src.updated[S.qid] ? new Date(src.updated[S.qid]).toLocaleString('zh-TW') : '';
  shell(`${lockBanner}${identityBar()}${tabs()}
    <div class="card">
      ${head}
      ${modeBanner(exDef)}
      ${exDef.goal ? `<p>${E(exDef.goal)}</p>` : ''}
      ${archiveNotice()}
      ${progressHTML(exDef)}
      <fieldset id="fields"${editable ? '' : ' disabled'} style="border:0;padding:0;margin:0;min-width:0">
        ${exDef.notice ? `<div class="notice">${E(exDef.notice)}</div>` : ''}
        ${renderReference(exDef.reference)}
        ${exDef.fields.map(renderField).join('')}
      </fieldset>
    </div>
    <div class="savebar">
      <div class="savebar-status"><span id="save-state">${S.dirty ? '尚未儲存' : (savedAt ? '已儲存 ' + savedAt : '尚未作答')}${
    src.complete[S.qid] ? ' · 已完成' : ''
  }・不會自動儲存</span><button id="reload" class="link">重新載入本題</button></div>
      <button id="save"${editable ? '' : ' disabled'}>存草稿</button>
      <button class="primary" id="complete"${editable ? '' : ' disabled'}>${person ? '交出我的答案' : '完成並交出'}</button>
    </div>`);
  bindTabs();
  bindIdentityBar();
  bindArchiveNotice();
  bindFieldEvents();
  bindLeaveRelease();
  bindTabTouch();
  mountLock();
  document.querySelector('#save').onclick = () => saveDraft(false);
  document.querySelector('#complete').onclick = () => saveDraft(true);
  document.querySelector('#reload').onclick = async () => {
    if (S.busy) return;
    if (S.dirty && !(await askConfirm('重新載入會捨棄畫面上未儲存的修改，確定繼續？', {
      title: '重新載入', okLabel: '捨棄並重新載入', danger: true,
    }))) return;
    // 提示窗開著的期間可能已經離開本組（或組別被講師刪除）。
    if (!S.session || S.session.role !== 'student') return;
    if (!myGroup()) return;
    const g = answerSource(S.qid);
    S.draft = structuredClone(g.answers[S.qid] || {});
    S.revision = g.revision[S.qid] || 0;
    S.dirty = false;
    applyDefaults();
    renderStudent();
  };
}

/** 下一個已開放的題目（看完結果按「下一題」用） */
function nextQid() {
  const list = S.course.exercises;
  const i = list.findIndex((e) => e.qid === S.qid);
  const next = list.slice(i + 1).find((e) => !S.course.locks[e.qid]);
  return next ? next.qid : null;
}

function goToQuestion(qid) {
  if (!qid || !S.course.byQid[qid]) return;
  S.qid = qid;
  S.dirty = false;
  const g = answerSource(qid);
  S.draft = structuredClone(g.answers[qid] || {});
  S.revision = g.revision[qid] || 0;
  applyDefaults();
  renderStudent();
  window.scrollTo(0, 0);
}

// ──────────────────────────────────────────────────────────────────────────────
// 前往講師的題目
//
// 講師在控制台按「請大家前往這題」→ courses/<CODE>/focus = { qid, at }（data.js setFocus）。
// 學員畫面不自動跳題（正在打字的人會被打斷），而是浮出一顆按鈕，由學員自己按。
// 按鈕掛在 body 上、不在 shell 裡，所以 renderStudent 重畫不會把它洗掉；
// 每次重畫完與每次收到 snapshot 都重新判斷一次要不要顯示。
// ──────────────────────────────────────────────────────────────────────────────
let jumpDismissedAt = 0; // 學員按 × 收起的那一次提示（focus.at）

function jumpTarget() {
  if (!S.session || S.session.role !== 'student' || !S.course || !myGroup()) return null;
  const f = S.course.focus;
  if (!f || f.qid === S.qid || !S.course.byQid[f.qid] || S.course.locks[f.qid]) return null;
  if (f.at && f.at === jumpDismissedAt) return null;
  const n = exNumber(f.qid);
  if (n < 0) return null;
  return { ...f, n, title: S.course.byQid[f.qid].title || '' };
}

export function disposeJump() {
  document.querySelector('#jump-fab')?.remove();
}

export function refreshJump() {
  const t = jumpTarget();
  let box = document.querySelector('#jump-fab');
  if (!t) { if (box) box.remove(); return; }
  const key = `${t.qid}@${t.at}`;
  if (box && box.dataset.key === key) return;
  if (!box) {
    box = document.createElement('div');
    box.id = 'jump-fab';
    box.className = 'jump-fab';
    box.setAttribute('role', 'status');
    document.body.appendChild(box);
  }
  box.dataset.key = key;
  box.innerHTML = `<button type="button" class="jump-go" data-jump-go>
      <span class="jump-eyebrow">講師請大家前往</span>
      <span class="jump-title">${E(exLabel(t.n))}　${E(t.title)}</span>
      <span class="jump-cta">前往 →</span>
    </button>
    <button type="button" class="jump-close" data-jump-close aria-label="先不要，收起提示">×</button>`;
  box.querySelector('[data-jump-close]').onclick = () => { jumpDismissedAt = t.at; disposeJump(); };
  box.querySelector('[data-jump-go]').onclick = () => goToFocus();
}

async function goToFocus() {
  if (S.busy || !S.course || !S.course.focus) return;
  const target = S.course.focus.qid;
  if (!S.course.byQid[target]) { notify('這一題已被講師刪除。'); refreshJump(); return; }
  if (S.course.locks[target]) { notify('講師還沒開放這一題，請稍候。'); refreshJump(); return; }
  if (S.dirty) {
    const here = currentEx();
    const choice = await askChoice(
      `「${here ? here.title : '這一題'}」還有沒儲存的修改。要先存起來，再前往${exLabel(exNumber(target))}嗎？`,
      {
        title: '前往講師的題目',
        cancelLabel: '留在本題',
        choices: [
          { value: 'discard', label: '不存，直接前往', danger: true },
          { value: 'complete', label: '完成後前往' },
          { value: 'save', label: '存檔後前往', primary: true },
        ],
      },
    );
    if (!choice) return;
    // 提示窗開著的期間，講師可能剛好刪掉或關閉了目標題目，或這台裝置已經離開。
    if (!S.session || !S.course || !S.course.byQid[target]) return;
    if (S.course.locks[target]) { notify('講師剛把這一題關閉了，請稍候。'); return; }
    if (choice !== 'discard') {
      const from = S.qid;
      await saveDraft(choice === 'complete');
      // 存檔失敗（必填沒填、沒有編輯權…）會留在本題，saveDraft 已經說明原因
      if (S.dirty || S.qid !== from || !S.session) return;
    }
  }
  goToQuestion(target);
}

export function bindFieldEvents() {
  document.querySelectorAll('[data-field]').forEach((el) => el.addEventListener('input', () => {
    S.draft[el.dataset.field] = el.value; markDirty();
  }));
  document.querySelectorAll('[data-radio]').forEach((el) => el.addEventListener('change', () => {
    S.draft[el.dataset.radio] = el.value; markDirty();
  }));
  document.querySelectorAll('[data-checkbox]').forEach((el) => el.addEventListener('change', () => {
    const key = el.dataset.checkbox;
    const i = Number(el.dataset.idx);
    const current = S.draft[key] || [];
    S.draft[key] = el.checked ? [...current, i] : current.filter((x) => x !== i);
    markDirty(); renderStudent();
  }));
  document.querySelectorAll('[data-list]').forEach((el) => el.addEventListener('input', () => {
    S.draft[el.dataset.list][Number(el.dataset.idx)] = el.value; markDirty();
  }));
  document.querySelectorAll('[data-list-add]').forEach((el) => el.addEventListener('click', () => {
    S.draft[el.dataset.listAdd].push(''); markDirty(); renderStudent();
  }));
  document.querySelectorAll('[data-list-remove]').forEach((el) => el.addEventListener('click', () => {
    S.draft[el.dataset.listRemove].splice(Number(el.dataset.idx), 1); markDirty(); renderStudent();
  }));
  document.querySelectorAll('[data-table]').forEach((el) => el.addEventListener('input', () => {
    S.draft[el.dataset.table][Number(el.dataset.idx)][el.dataset.col] = el.value; markDirty();
  }));
  document.querySelectorAll('[data-table-add]').forEach((el) => el.addEventListener('click', () => {
    const key = el.dataset.tableAdd;
    const f = fieldsOf(S.qid).find((x) => x.key === key);
    S.draft[key].push(Object.fromEntries(f.columns.map((c) => [c.key, ''])));
    markDirty(); renderStudent();
  }));
  document.querySelectorAll('[data-table-remove]').forEach((el) => el.addEventListener('click', () => {
    S.draft[el.dataset.tableRemove].splice(Number(el.dataset.idx), 1); markDirty(); renderStudent();
  }));
  bindImageFields();
  bindActivityMarks();
}

/**
 * 投影的橘點：欄位 focus 時寫入一次活動標記。
 *
 * 傳給 markActivity 的 key 一律是**題目定義裡 field 的 key**（renderField 把它放進
 * data-field／data-radio／data-checkbox／data-list／data-table），與 projection.js 產生
 * 點 id（`dot-<gid>-<qid>-<f.key>`）用的是同一個值——對不上的話橘點會亮在別的欄位。
 * 表格欄位的 data-col 是欄的 key，不是欄位 key，這裡刻意不取它。
 *
 * 只有握有編輯權的裝置才寫：唯讀的人只是在看，不該在投影上留下「已被點過」的訊號。
 * 去重（同一欄位只寫一次）由 live.js 自己處理；fire-and-forget，寫失敗不提示、不擋輸入。
 */
function bindActivityMarks() {
  if (!S.session || !S.session.gid) return;
  const mark = (key) => {
    if (!key || !canEditHere()) return;
    markActivity(S.session.code, liveId(), S.qid, key);
  };
  [
    ['[data-field]', 'field'],
    ['[data-radio]', 'radio'],
    ['[data-checkbox]', 'checkbox'],
    ['[data-list]', 'list'],
    ['[data-table]', 'table'],
    ['[data-image-input]', 'imageInput'],
  ].forEach(([selector, prop]) => {
    document.querySelectorAll(selector).forEach((el) => {
      el.addEventListener('focus', () => mark(el.dataset[prop]));
    });
  });
  // 圖片欄位的檔案選擇框藏在「上傳圖片」按鈕（label）裡，點按鈕時不一定會先 focus，所以 click 也算。
  document.querySelectorAll('[data-image-input]').forEach((el) => {
    el.addEventListener('click', () => mark(el.dataset.imageInput));
  });
}

export function markDirty() {
  S.dirty = true;
  // 欄位輸入、新增／移除清單列或表格列，全部都會先走到這裡，所以閒置歸零放這裡一次就夠。
  touchMine();
  const el = document.querySelector('#save-state');
  if (el) el.textContent = '尚未儲存，請按「存草稿」';
  paintProgress();
}

/**
 * 存檔成功後的圖片清理：
 * - 這一題的未儲存上傳：已被新答案引用的轉為正式（從 pending 移除）；沒被引用的（例如格式不對被清掉）刪掉。
 * - 原本已存答案裡、新答案不再引用的舊圖：刪掉——但本組封存紀錄（archives）的 json 還引用它時保留，
 *   封存紀錄要能看到當時的圖。失敗不提示：答案已經存好，留下的只是該組底下的垃圾，刪組／重置時會一併清。
 */
function cleanupImagesAfterSave(qid, previousIds, cleaned) {
  const { code, gid } = S.session;
  const nowIds = imageIdsIn(cleaned);
  pendingUploads.forEach((p) => {
    if (p.qid !== qid || p.code !== code || p.gid !== gid) return;
    if (nowIds.has(p.imgId)) pendingUploads.delete(imgSlot(p.qid, p.key));
    else dropPending(p);
  });
  const archived = Object.values(answerSource(qid).archives || {}).map((rec) => String(rec.json || ''));
  previousIds.forEach((id) => {
    if (nowIds.has(id)) return;
    if (archived.some((json) => json.includes(id))) return;
    deleteImage(code, gid, qid, id).catch(() => {});
  });
}

export async function saveDraft(complete) {
  if (S.busy || S.course.locks[S.qid]) return;
  // 唯讀狀態直接擋下，不送出任何寫入，並且講清楚為什麼與怎麼辦。
  if (!canEditHere()) {
    const info = myEditLock(S.session.gid);
    notify(info.exists
      ? `本組目前由${info.holderName ? `「${info.holderName}」` : '同組的另一台裝置'}填寫，你的畫面是唯讀的，沒辦法儲存。要換你填請按畫面上方的「接手編輯」，或請對方按「交出編輯權」。`
      : '你還沒有取得本組的編輯權，沒辦法儲存。請按畫面上方的「開始填寫（取得編輯權）」。');
    return;
  }
  touchMine();
  S.busy = true;
  const fields = document.querySelector('#fields');
  const saveBtn = document.querySelector('#save');
  const completeBtn = document.querySelector('#complete');
  if (fields) fields.disabled = true;
  if (saveBtn) saveBtn.disabled = true;
  if (completeBtn) completeBtn.disabled = true;
  try {
    const cleaned = validateAnswer(currentEx(), S.draft, complete);
    const group = myGroup();
    const person = isPersonQ(S.qid);
    // 存檔成功後要比對：原本已存的答案裡有哪些圖被換掉／移除了（見下方清理）。
    const savedQid = S.qid;
    const previousIds = imageIdsIn(answerSource(savedQid).answers[savedQid] || {});
    // 記下「這次是誰存的」：同組多人輪流操作時，講師匯出才看得出最後由誰送出。
    const savedBy = (S.session && S.session.author) || group.author;
    const newRevision = person
      ? await savePersonAnswer(S.session.code, S.session.gid, myPid(), S.qid, cleaned, S.revision, complete, savedBy)
      : await saveAnswer(S.session.code, S.session.gid, S.qid, cleaned, S.revision, complete, savedBy);
    S.revision = newRevision;
    cleanupImagesAfterSave(savedQid, previousIds, cleaned);
    S.draft = structuredClone(cleaned);
    applyDefaults();
    S.dirty = false;
    S.lastStudentSignature = '';
    if (complete && editingAfterSubmit === savedQid) editingAfterSubmit = null;
    notify(complete ? (person ? '已交出你的答案。' : '已完成並交給講師。') : '草稿已儲存。');
    renderStudent();
  } catch (e) {
    notify(e.message);
  } finally {
    S.busy = false;
    // 存檔期間可能剛好被接手，所以不是無條件解除停用，而是回到「現在到底能不能編輯」的狀態。
    const stillEditable = !!S.session && canEditHere();
    if (fields) fields.disabled = !stillEditable;
    if (saveBtn) saveBtn.disabled = !stillEditable;
    if (completeBtn) completeBtn.disabled = !stillEditable;
  }
}
