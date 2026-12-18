// ──────────────────────────────────────────────────────────────────────────────
// 功能三：投影呈現（題目頁 ＋ 狀態點 ＋ 四個固定分享模式）
//
// 這個模組只負責「讀取與呈現」：活動標記（橘點）的寫入端在 student.js，
// 訂閱生命週期由 session.js 的 watchLive / stopWatchLive 管。
//
// 兩條鐵律（規約第五節第 3、4 條）：
//   1. 投影字數：1920×1080、28px 以上、每組只有 150～200 字就滿版。截斷是必要條件，不是美化。
//   2. 狀態點只做局部更新：每顆點有固定 id，onLiveChange 進來時只改 class，不重畫頁面。
//      答案儲存造成的整頁重繪是可接受的，刻意不把局部更新推廣到答案儲存格。
// ──────────────────────────────────────────────────────────────────────────────
import { S, fieldsOf, currentEx, exNumber } from './state.js';
import { E, exLabel, notify } from './util.js';
import { expandDialog, truncate } from './ui.js';
import { onLiveChange, hasActivity } from './live.js';
import { loadJSON, saveJSON } from './storage.js';
import { rerender } from './render.js';
import { answerRows, hasContent } from './teacher.js';
import { respondents, isPersonMode } from './data.js';
import {
  chartSpecs, computeChart, chartCard, canSplit, groupBreakdown,
} from './stats.js';
import { isImageId, thumbHTML, hydrateImages } from './images.js';
import {
  isProjectorWindow, onProjState, setSnapshotProvider, publishProjState, bindProjectorStatus, startProjectorBeacon,
  publishScreens, onScreens, projectorConnected,
} from './projwin.js';

// ──────────────────────────────────────────────────────────────────────────────
// 截斷字數的具名常數
//
// 推算基準：整個投影畫面約容納 900～1200 個中文字。以下每個數字都是
// 「1000 字 ÷ 這個模式同時出現的儲存格數」再往下取整，留一點給欄位標題與組名。
// 一題大約 3～5 個欄位、一場課大約 6 組，都以這個規模估算。
// ──────────────────────────────────────────────────────────────────────────────

/** 單組模式：1 組獨佔整個畫面，最多 4 個欄位分 1200 字 → 每欄 280。這是四個模式裡最寬鬆的。 */
const MAX_ONE_GROUP = 280;

/** 單題模式：1 個欄位 × 6 組 → 1000 ÷ 6 ≈ 166。取 160，留空間給組名與狀態。 */
const MAX_ONE_FIELD = 160;

/** 比較模式：4 欄位 × 3 組 = 12 格 → 1000 ÷ 12 ≈ 83。取 90（比較模式刻意不久留）。 */
const MAX_COMPARE = 90;

/**
 * 全覽模式：4 欄位 × 6 組 = 24 格 → 1000 ÷ 24 ≈ 41。
 * 實測（6 組 × 4 欄位的練習一）取 40 時整頁約 1216 字，剛好越過 1200 的上限，
 * 因此收到 34：整頁約 1070 字、每組約 180 字，落在「每組 150～200 字」之內。
 * 全覽是用來「發現特殊」，不是用來讀完。
 */
const MAX_OVERVIEW = 34;

/** 單題模式的清單題：合併後最多約 24 條（6 組 × 4 條）→ 1000 ÷ 24 ≈ 41。取 44。 */
const MAX_LIST_ITEM = 44;

/** 複選題矩陣的選項標籤：選項是題目自己的文字，只需要能認得出來。 */
const MAX_OPTION_LABEL = 40;

/** 狀態點展開的行內預覽：這是講師「臨時想看一眼」，不是投影內容，可以比分享模式寬鬆。 */
const MAX_DOT_PREVIEW = 200;

// 字級倍率（App 內字級，不是瀏覽器縮放）。
// 下限 0.8：再小就比 App 預設還小，投影已經沒有意義；
// 上限 2.4：以 28px 基準放大到約 67px，一個 160 字的儲存格剛好還塞得進 1080p。
const SCALE_KEY = 'iw_projScale';
const SCALE_MIN = 0.8;
const SCALE_MAX = 2.4;
const SCALE_STEP = 0.1;

// 投影底色：深色（教室燈光暗、投影機亮度不足時對比較好）／淺色（白天、燈全開）。存 localStorage，下次沿用。
const THEME_KEY = 'iw_projTheme';
const THEMES = [['dark', '深色'], ['light', '淺色']];

// 按鈕順序就是上課的時間順序：先投影題目，學員作答時看狀態點，之後依「欄位範圍 × 組別範圍」由窄到寬排列，
// 答案模式的順序與規劃文件第四節的表格一致，講師看文件與看畫面不用換一套心智模型。
const MODES = [
  { key: 'question', label: '題目', hint: '先投影題目：目標、說明與要填的欄位' },
  { key: 'dots', label: '狀態點', hint: '作答中監看：誰動了哪個欄位' },
  { key: 'single', label: '單題', hint: '一個欄位 × 全部組別' },
  { key: 'group', label: '單組', hint: '全部欄位 × 一組（發表用）' },
  { key: 'compare', label: '比較', hint: '全部欄位 × 2～3 組' },
  { key: 'all', label: '全覽', hint: '全部欄位 × 全部組別' },
  { key: 'stats', label: '統計', hint: '選擇題、數字題的統計圖（一張一頁）' },
];

const COMPARE_MAX_GROUPS = 3;

/** 題目頁的參考資料表最多投幾列：再多就擠不下 28px 的字，完整資料請學員看自己的手機 */
const MAX_REF_ROWS = 10;
/** 選項題在題目頁最多列出幾個選項（超過時以「等 N 項」帶過） */
const MAX_Q_OPTIONS = 8;

const isAnswerMode = (key) => key !== 'question' && MODES.some((m) => m.key === key);

const DOT_FILLED = 'proj-dot is-filled';
const DOT_TOUCHED = 'proj-dot is-touched';
const DOT_IDLE = 'proj-dot is-idle';
const DOT_TEXT = {
  [DOT_FILLED]: '已有內容',
  [DOT_TOUCHED]: '已被點過，尚未儲存',
  [DOT_IDLE]: '未填',
};

// ──────────────────────────────────────────────────────────────────────────────
// 模組內狀態
// ──────────────────────────────────────────────────────────────────────────────
/** 每次重畫後重建：{ id, gid, qid, key, filled } */
let dotRegistry = [];
/** 展開視窗要用的完整文字。放在這裡而不是塞進 data-* 屬性，避免把整篇答案編碼進 HTML。 */
let expandStore = [];
/** onLiveChange 的取消函式；重畫前一定要呼叫，否則殭屍訂閱會對已移除的 DOM 做更新。 */
let liveUnsub = null;
let keyBound = false;
/** 「只顯示已作答的組別」。刻意留在模組內而不進 state.js：它是投影當下的臨時開關。 */
let onlyAnswered = false;
let scaleLoaded = false;
/** 狀態點目前展開的那一格（gid|key）；重畫後用來還原選取 */
let openCell = null;

/**
 * 預設 1.2 而不是 1：投影字級要 28px 以上才看得到，
 * 「簡潔投影」的基準是 24px，1.2 倍剛好到 28.8px，第一次投影就已經合格。
 * 講師調過之後存進 localStorage，下次開課沿用。
 */
const SCALE_DEFAULT = 1.2;

function ensureScale() {
  if (scaleLoaded) return;
  scaleLoaded = true;
  S.projScale = clampScale(Number(loadJSON(SCALE_KEY, SCALE_DEFAULT)) || SCALE_DEFAULT);
  const theme = loadJSON(THEME_KEY, 'dark');
  S.projTheme = THEMES.some(([k]) => k === theme) ? theme : 'dark';
}

function clampScale(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round(n * 10) / 10));
}

// ──────────────────────────────────────────────────────────────────────────────
// 資料整理
// ──────────────────────────────────────────────────────────────────────────────
function groupHasAnswer(g, qid) {
  return Object.values((g.answers || {})[qid] || {}).some(hasContent);
}

function groupStatus(g, qid) {
  if (g.complete && g.complete[qid]) return '✓ 已完成';
  if (g.updated && g.updated[qid]) return '草稿';
  return '尚未作答';
}

/**
 * 可見組別：先套用工具列原本的「組別」下拉（維持既有行為，等於一個前置過濾），
 * 再套用「只顯示已作答的組別」。各模式再從這個清單裡取自己要的組。
 */
function baseGroups() {
  const qid = S.qid;
  // 個人題：每個人一筆（id 是 `<gid>~<pid>`），組別篩選看的是他所在的小組
  return respondents(S.course, qid)
    .filter(([, r]) => S.groupFilter === 'all' || r.gid === S.groupFilter)
    .filter(([, g]) => !onlyAnswered || groupHasAnswer(g, qid));
}

/** 目前這一題的作答單位：個人題數「人」，小組題數「組」 */
const unitOf = (qid) => (isPersonMode(S.course && S.course.byQid[qid]) ? '人' : '組');

/** 用 id 找回作答者（狀態點展開用；個人題的 id 不是小組 gid） */
function respondentById(id) {
  const hit = respondents(S.course, S.qid).find(([rid]) => rid === id);
  return hit ? hit[1] : null;
}

/** 一個欄位在一組的純文字值（沿用 answerRows，題型的文字化規則只有一套） */
function fieldText(field, answer) {
  return answerRows([field], answer || {})[0][1] || '';
}

/** 把選擇狀態修正到合法範圍：題目換了、組別被刪了都會走到這裡 */
function normalizeSelection(fields, list) {
  if (!fields.some((f) => f.key === S.projField)) S.projField = fields.length ? fields[0].key : null;
  const alive = list.map(([gid]) => gid);
  S.projGroups = (S.projGroups || []).filter((gid) => alive.includes(gid));
  if (S.projMode === 'group' && !S.projGroups.length && alive.length) S.projGroups = [alive[0]];
  if (S.projMode === 'group' && S.projGroups.length > 1) S.projGroups = [S.projGroups[0]];
  if (S.projMode === 'compare') {
    if (!S.projGroups.length) S.projGroups = alive.slice(0, Math.min(2, alive.length));
    if (S.projGroups.length > COMPARE_MAX_GROUPS) S.projGroups = S.projGroups.slice(0, COMPARE_MAX_GROUPS);
  }
}

function selectedGroups(list) {
  if (S.projMode === 'group' || S.projMode === 'compare') {
    return list.filter(([gid]) => S.projGroups.includes(gid));
  }
  return list;
}

function dotId(gid, qid, key) {
  return `dot-${gid}-${qid}-${key}`;
}

/** 登記一段完整文字，回傳「展開」按鈕的 HTML（沒被截斷就回傳空字串） */
function expandButton(truncated, title, text) {
  if (!truncated) return '';
  const idx = expandStore.push({ title, text }) - 1;
  // 按鈕字樣刻意只有兩個字：全覽模式同時會出現二十幾顆，四個字就吃掉近百字的畫面預算。
  return `<button type="button" class="link proj-expand" data-proj-expand="${idx}">展開</button>`;
}

function cellHTML(title, text, max, extraClass = '') {
  const value = String(text || '');
  if (!value.trim()) return `<td class="answer empty ${extraClass}">— 尚未填寫</td>`;
  const cut = truncate(value, max);
  return `<td class="answer ${extraClass}">${E(cut.shown)}${expandButton(cut.truncated, title, value)}</td>`;
}

/**
 * 圖片欄位的縮圖（每個欄位 1 張）。只放佔位，圖片在元素進入畫面時才讀（images.js 的 hydrateImages），
 * 所以全覽模式就算有幾十格，也不會一次把全部圖片下載下來。沒上傳回傳空字串，由呼叫端顯示「尚未上傳」。
 */
function imageThumb(gid, g, field) {
  const imgId = ((g.answers || {})[S.qid] || {})[field.key];
  if (!isImageId(imgId)) return '';
  // 圖片路徑掛在小組底下；個人題的 id 是 `<gid>~<pid>`，要用 r.gid
  return thumbHTML({
    code: S.session.code, gid: g.gid || gid, qid: S.qid, imgId, title: `${g.name}｜${field.label}`, cls: 'img-thumb-proj',
  });
}

function groupHeadHTML(g) {
  // 完成狀態放在組名下方，不另外用顏色表示：投影距離下四色難辨。
  // 個人題：姓名為主、組名放小字
  if (g.pid) {
    return `<th scope="col"><span class="proj-group-name">${E(g.personName)}</span><span class="proj-group-state">${E(g.groupName)}・${E(groupStatus(g, S.qid))}</span></th>`;
  }
  return `<th scope="col"><span class="proj-group-name">${E(g.name)}</span><span class="proj-group-state">${E(groupStatus(g, S.qid))}</span></th>`;
}

function emptyNotice(text) {
  return `<div class="notice">${E(text)}</div>`;
}

// ──────────────────────────────────────────────────────────────────────────────
// 監看階段：狀態點
// ──────────────────────────────────────────────────────────────────────────────
function renderDots(list, fields) {
  if (!list.length) return emptyNotice('目前沒有可顯示的組別。學員加入後，這裡會出現每一組的作答狀態。');
  if (!fields.length) return emptyNotice('這一題沒有作答欄位。');
  const qid = S.qid;
  const body = fields.map((f) => `<tr><th scope="row">${E(f.label)}</th>${
    list.map(([gid, g]) => {
      const filled = hasContent((g.answers[qid] || {})[f.key]);
      const cls = filled ? DOT_FILLED : (hasActivity(gid, qid, f.key) ? DOT_TOUCHED : DOT_IDLE);
      const id = dotId(gid, qid, f.key);
      const prefix = `${g.name}｜${f.label}：`;
      dotRegistry.push({ id, gid, qid, key: f.key, filled, prefix });
      return `<td class="proj-dot-cell" data-dot-gid="${E(gid)}" data-dot-key="${E(f.key)}" tabindex="0" role="button" aria-expanded="false"><span class="${cls}" id="${E(id)}" aria-label="${E(prefix + DOT_TEXT[cls])}"></span></td>`;
    }).join('')
  }</tr>`).join('');
  return `<div class="table-scroll"><table class="data-table proj-table proj-dots"><thead><tr><th scope="col">作答欄位</th>${
  list.map(([, g]) => groupHeadHTML(g)).join('')
}</tr></thead><tbody>${body}</tbody></table></div>
    <div class="proj-dot-detail" id="proj-dot-detail" hidden></div>`;
}

/** 圖例：控制台的監看卡片標頭與投影舞台的頁尾共用 */
function legendHTML() {
  return `<span class="proj-legend"><span class="proj-legend-item"><span class="proj-legend-dot is-filled"></span>已有內容</span><span class="proj-legend-item"><span class="proj-legend-dot is-touched"></span>點過未儲存</span><span class="proj-legend-item"><span class="proj-legend-dot is-idle"></span>未填</span></span>`;
}

// ──────────────────────────────────────────────────────────────────────────────
// 分享階段：單組（全部欄位 × 一組）——發表用，欄位標題在左、答案在右
// ──────────────────────────────────────────────────────────────────────────────
function renderOneGroup(list, fields) {
  if (!list.length) return emptyNotice('目前沒有可顯示的組別。');
  if (!fields.length) return emptyNotice('這一題沒有作答欄位。');
  const [gid, g] = list[0];
  const rows = answerRows(fields, g.answers[S.qid] || {});
  return `<div class="proj-one">
      <div class="proj-one-head"><b class="proj-one-name">${E(g.name)}</b><span class="proj-group-state">${E(groupStatus(g, S.qid))}</span></div>
      ${rows.map(([label, text], i) => {
    if (fields[i].type === 'image') {
      const thumb = imageThumb(gid, g, fields[i]);
      return `<div class="proj-one-row"><span class="proj-one-label">${E(label)}</span>${
        thumb ? `<span class="answer">${thumb}</span>` : '<span class="answer empty">— 尚未上傳</span>'
      }</div>`;
    }
    const value = String(text || '');
    const cut = truncate(value, MAX_ONE_GROUP);
    return `<div class="proj-one-row"><span class="proj-one-label">${E(label)}</span>${
      value.trim() ? `<span class="answer">${E(cut.shown)}${expandButton(cut.truncated, `${g.name}｜${label}`, value)}</span>`
        : '<span class="answer empty">— 尚未填寫</span>'
    }</div>`;
  }).join('')}
    </div>`;
}

// ──────────────────────────────────────────────────────────────────────────────
// 分享階段：欄位 × 組別的表格（單組／比較／全覽共用）
// ──────────────────────────────────────────────────────────────────────────────
function renderRowsTable(list, fields, max, modeClass) {
  if (!list.length) return emptyNotice('目前沒有可顯示的組別。');
  if (!fields.length) return emptyNotice('這一題沒有作答欄位。');
  const qid = S.qid;
  const cache = new Map(list.map(([gid, g]) => [gid, answerRows(fields, g.answers[qid] || {})]));
  const body = fields.map((f, i) => `<tr><th scope="row">${E(f.label)}</th>${
    list.map(([gid, g]) => {
      if (f.type !== 'image') return cellHTML(`${g.name}｜${f.label}`, cache.get(gid)[i][1], max);
      const thumb = imageThumb(gid, g, f);
      return thumb ? `<td class="answer proj-img-cell">${thumb}</td>` : '<td class="answer empty">— 尚未上傳</td>';
    }).join('')
  }</tr>`).join('');
  return `<div class="table-scroll"><table class="data-table proj-table ${modeClass}"><thead><tr><th scope="col">作答欄位</th>${
    list.map(([, g]) => groupHeadHTML(g)).join('')
  }</tr></thead><tbody>${body}</tbody></table></div>`;
}

// ──────────────────────────────────────────────────────────────────────────────
// 分享階段：單題（1 個欄位 × 全部組別），依題型換渲染方式
// ──────────────────────────────────────────────────────────────────────────────
function renderCheckboxMatrix(list, field) {
  // 打勾矩陣只在單題模式出現：唯有這個模式的橫軸是組別，矩陣才排得出來。
  const qid = S.qid;
  const picks = list.map(([gid, g]) => [gid, new Set((((g.answers[qid] || {})[field.key]) || []).map(Number))]);
  const rows = (field.options || []).map((opt, i) => {
    const count = picks.filter(([, set]) => set.has(i)).length;
    const label = truncate(opt, MAX_OPTION_LABEL);
    return `<tr><th scope="row">${E(label.shown)}</th>${
      picks.map(([, set]) => `<td class="proj-tick ${set.has(i) ? 'on' : ''}">${set.has(i) ? '<span aria-label="已選">✓</span>' : '<span aria-label="未選">·</span>'}</td>`).join('')
    }<td class="proj-tick-count">${count} 組</td></tr>`;
  }).join('');
  return `<div class="table-scroll"><table class="data-table proj-table proj-matrix"><thead><tr><th scope="col">${E(field.label)}</th>${
    list.map(([, g]) => groupHeadHTML(g)).join('')
  }<th scope="col">合計</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderMergedList(list, field) {
  const qid = S.qid;
  const items = [];
  list.forEach(([, g]) => {
    (((g.answers[qid] || {})[field.key]) || []).forEach((raw) => {
      const text = String(raw || '').trim();
      if (text) items.push({ text, from: g.name });
    });
  });
  if (!items.length) return emptyNotice('目前還沒有任何一組在這個欄位填入內容。');
  return `<ol class="proj-merged">${items.map((it) => {
    const cut = truncate(it.text, MAX_LIST_ITEM);
    return `<li><span class="proj-merged-text">${E(cut.shown)}</span>${
      expandButton(cut.truncated, `${it.from}｜${field.label}`, it.text)
    }<span class="proj-source">${E(it.from)}</span></li>`;
  }).join('')}</ol>`;
}

/** 單題模式的圖片欄位：各組縮圖格狀排列，點縮圖放大 */
function renderImageGrid(list, field) {
  const qid = S.qid;
  return `<div class="proj-img-grid">${list.map(([gid, g]) => {
    const thumb = imageThumb(gid, g, field);
    return `<article class="proj-img-card"><h3>${E(g.name)}<span class="proj-group-state">${E(groupStatus(g, qid))}</span></h3>${
      thumb || '<div class="answer empty">— 尚未上傳</div>'
    }</article>`;
  }).join('')}</div>`;
}

function renderSingleField(list, fields) {
  if (!list.length) return emptyNotice('目前沒有可顯示的組別。');
  const field = fields.find((f) => f.key === S.projField);
  if (!field) return emptyNotice('這一題沒有作答欄位。');
  if (field.type === 'checkbox') return renderCheckboxMatrix(list, field);
  if (field.type === 'list') return renderMergedList(list, field);
  if (field.type === 'image') return renderImageGrid(list, field);
  // 表格題在這裡也走這條文字路徑：「工作項目」是各組自由輸入的文字，列與列之間無法對齊，
  // 強行攤平成矩陣只會排出一張對不起來的表；字數必然超額，因此依賴截斷加展開。
  const qid = S.qid;
  return `<div class="proj-cards">${list.map(([, g]) => {
    const text = fieldText(field, g.answers[qid] || {});
    const cut = truncate(text, MAX_ONE_FIELD);
    return `<article class="proj-card"><h3>${E(g.name)}<span class="proj-group-state">${E(groupStatus(g, qid))}</span></h3>${
      text.trim() ? `<div class="answer">${E(cut.shown)}</div>${expandButton(cut.truncated, `${g.name}｜${field.label}`, text)}`
        : '<div class="answer empty">— 尚未填寫</div>'
    }</article>`;
  }).join('')}</div>`;
}

// ──────────────────────────────────────────────────────────────────────────────
// 投影控制（控制台右欄）
// ──────────────────────────────────────────────────────────────────────────────
// ──────────────────────────────────────────────────────────────────────────────
// 分享階段：統計（選擇題、數字題）——一張圖一頁，← → 翻張
// ──────────────────────────────────────────────────────────────────────────────
function statsSpecs() {
  return chartSpecs(currentEx());
}

function normalizeChart(specs) {
  if (!specs.length) { S.projChart = null; return null; }
  let spec = specs.find((x) => x.id === S.projChart);
  if (!spec) { spec = specs[0]; S.projChart = spec.id; }
  return spec;
}

function renderStats(list) {
  const ex = currentEx();
  const specs = statsSpecs();
  const spec = normalizeChart(specs);
  if (!spec) return emptyNotice('這一題沒有可以統計的欄位。單選、複選、數字題會自動出圖；文字題要在題目編輯器把「統計圖」設成文字牆。');
  const unit = unitOf(S.qid);
  const byGroup = S.projStatsView === 'group' && isPersonMode(ex) && canSplit(spec);
  const data = computeChart(spec, list, S.qid, unit);
  const answered = list.filter(([, r]) => groupHasAnswer(r, S.qid)).length;
  const meta = `<p class="st-meta">已收到 ${answered} ${unit}${byGroup ? '・依小組比較' : ''}・圖 ${specs.indexOf(spec) + 1} / ${specs.length}</p>`;
  if (byGroup) {
    return `<section class="st-card st-kind-${spec.kind}"><div class="st-eyebrow">${E(spec.title)}</div><h3 class="st-headline">${E(data.headline)}</h3>${groupBreakdown(spec, list, S.qid)}</section>${meta}`;
  }
  return `${chartCard(spec, data, { maxWall: 24 })}${meta}`;
}

function moveChart(step) {
  const specs = statsSpecs();
  const i = Math.max(0, specs.findIndex((x) => x.id === S.projChart));
  const j = i + step;
  if (j < 0 || j >= specs.length) return false;
  S.projChart = specs[j].id;
  return true;
}

function switchHTML(on) {
  return `<span class="sw-track${on ? ' is-on' : ''}" aria-hidden="true"><span class="sw-knob"></span></span>`;
}

function pickerHTML(fields, list) {
  let title = '';
  let note = '';
  let items = '';
  if (S.projMode === 'single') {
    if (!fields.length) return '';
    title = '顯示欄位';
    note = '← → 切換';
    items = fields.map((f) => `<button type="button" class="chip${S.projField === f.key ? ' is-on' : ''}" data-proj-field="${E(f.key)}" aria-pressed="${S.projField === f.key}" title="${E(f.label)}">${E(truncate(f.label, 10).shown)}</button>`).join('');
  } else if (S.projMode === 'stats') {
    const specs = statsSpecs();
    if (!specs.length) return '';
    normalizeChart(specs);
    const person = isPersonMode(currentEx());
    title = '統計圖';
    note = '← → 切換';
    items = specs.map((x) => `<button type="button" class="chip${S.projChart === x.id ? ' is-on' : ''}" data-proj-chart="${E(x.id)}" aria-pressed="${S.projChart === x.id}" title="${E(x.title)}">${E(truncate(x.title.replace(/^【[^】]*】\s*/, ''), 10).shown)}</button>`).join('');
    if (person) {
      items += `</div><div class="proj-ctl-row"><span class="proj-ctl-name">看法</span><div class="seg" role="group" aria-label="統計看法">${
        [['all', '全班'], ['group', '依小組']].map(([k, label]) => `<button type="button" data-proj-stats-view="${k}" class="${(S.projStatsView || 'all') === k ? 'is-on' : ''}" aria-pressed="${(S.projStatsView || 'all') === k}">${label}</button>`).join('')
      }</div>`;
    }
  } else if (S.projMode === 'group' || S.projMode === 'compare') {
    if (!list.length) return '';
    const isCompare = S.projMode === 'compare';
    title = isCompare ? '比較組別' : '顯示組別';
    note = isCompare ? `已選 ${S.projGroups.length}／${COMPARE_MAX_GROUPS}` : '← → 切換';
    items = list.map(([gid, g]) => `<button type="button" class="chip${S.projGroups.includes(gid) ? ' is-on' : ''}" data-proj-group="${E(gid)}" aria-pressed="${S.projGroups.includes(gid)}">${E(g.name)}</button>`).join('');
  } else return '';
  return `<div class="proj-ctl-block">
      <div class="proj-ctl-row"><span class="proj-ctl-label">${title}</span><span class="proj-ctl-note">${note}</span></div>
      <div class="chip-row" role="group" aria-label="${title}">${items}</div>
    </div>`;
}

/** 控制台右欄：投影視窗、顯示方式、欄位／組別、字級、底色、只顯示已作答 */
export function projectionControls() {
  ensureScale();
  const fields = fieldsOf(S.qid);
  const list = baseGroups();
  normalizeSelection(fields, list);
  return `<div class="proj-controls" id="proj-controls">
      <div class="proj-ctl-block">
        <div class="proj-ctl-row"><b class="proj-ctl-title">投影</b><span class="status-pill" id="proj-win-status">投影視窗未開啟</span></div>
        <div class="proj-win-buttons">
          <button type="button" class="navy-btn" id="open-projector">另開投影視窗</button>
          <button type="button" class="ghost-btn" id="project">本機全螢幕</button>
        </div>
        <p class="proj-ctl-hint">延伸螢幕：把投影視窗拖到投影機，這裡繼續操作。只有一個螢幕：按全螢幕，Esc 回控制台。</p>
      </div>
      <div class="proj-ctl-block">
        <span class="proj-ctl-label">顯示方式</span>
        <div class="proj-mode-list" role="group" aria-label="投影模式">${
  MODES.map((m) => `<button type="button" class="proj-mode-btn${S.projMode === m.key ? ' is-on' : ''}" data-proj-mode="${m.key}" aria-pressed="${S.projMode === m.key}"><b>${E(m.label)}</b><span>${E(m.hint)}</span></button>`).join('')
}</div>
        <div class="proj-screen-ctl" id="proj-screen-ctl">
          <span class="proj-ctl-name">捲動畫面</span>
          <div class="proj-screen-nav" role="group" aria-label="投影畫面上下捲動">
            <button type="button" data-proj-screen="-1" aria-label="投影往上捲一屏">▲</button>
            <output id="proj-screen-value">一屏放得下</output>
            <button type="button" data-proj-screen="1" aria-label="投影往下捲一屏">▼</button>
          </div>
        </div>
      </div>
      ${pickerHTML(fields, list)}
      <div class="proj-ctl-block proj-ctl-settings">
        <div class="proj-ctl-row"><span class="proj-ctl-name">字級</span>
          <div class="proj-scale" role="group" aria-label="投影字級">
            <button type="button" data-proj-scale="-1" aria-label="縮小投影字級">－</button>
            <output id="proj-scale-value">${Math.round(S.projScale * 100)}%</output>
            <button type="button" data-proj-scale="1" aria-label="放大投影字級">＋</button>
          </div>
        </div>
        <div class="proj-ctl-row"><span class="proj-ctl-name">底色</span>
          <div class="seg" role="group" aria-label="投影底色">${
  THEMES.map(([k, label]) => `<button type="button" data-proj-theme="${k}" class="${S.projTheme === k ? 'is-on' : ''}" aria-pressed="${S.projTheme === k}">${label}</button>`).join('')
}</div>
        </div>
        <label class="proj-ctl-row proj-check"><span class="proj-ctl-name">只顯示已作答的組別</span><input type="checkbox" role="switch" class="switch-input switch-sm" id="proj-only-answered" ${onlyAnswered ? 'checked' : ''}></label>
        <div class="proj-key-hint">鍵盤 ← → 或簡報筆翻頁：先投影題目，按 → 進入答案；單題逐欄、單組逐組往後翻，翻到最前面再按 ← 回到題目。內容超出一屏時，→ 先往下捲、捲到底才翻頁；↑ ↓ 只捲動不翻頁。</div>
      </div>
    </div>`;
}

// ──────────────────────────────────────────────────────────────────────────────
// 題目頁：投影的第一頁。學員還沒開始作答前，全班一起看題目
// ──────────────────────────────────────────────────────────────────────────────
function fieldHint(f) {
  if (f.type === 'radio' || f.type === 'checkbox') {
    const opts = f.options || [];
    const shown = opts.slice(0, MAX_Q_OPTIONS).map((o) => truncate(o, MAX_OPTION_LABEL).shown).join('、');
    const more = opts.length > MAX_Q_OPTIONS ? ` 等 ${opts.length} 項` : '';
    let pick = f.type === 'radio' ? '單選' : '可複選';
    if (f.type === 'checkbox' && f.minSelect && f.minSelect === f.maxSelect) pick = `選 ${f.minSelect} 項`;
    else if (f.type === 'checkbox' && (f.minSelect || f.maxSelect)) pick = `選 ${f.minSelect || 1}～${f.maxSelect || opts.length} 項`;
    return `${pick}：${shown}${more}`;
  }
  if (f.type === 'list') return f.minItems ? `至少 ${f.minItems} 項` : '可列多項';
  if (f.type === 'image') return '上傳 1 張圖片';
  if (f.type === 'table') {
    const cols = (f.columns || []).map((c) => c.label).join('、');
    return `表格：${cols}${f.minRows ? `（至少 ${f.minRows} 列）` : ''}`;
  }
  return '';
}

function renderQuestion(ex) {
  if (!ex) return emptyNotice('目前沒有可投影的練習。');
  const ref = ex.reference;
  const rows = ref ? (ref.rows || []) : [];
  const refHTML = ref ? `<div class="proj-q-ref"><table>${ref.caption ? `<caption>${E(ref.caption)}</caption>` : ''}<thead><tr>${
    (ref.columns || []).map((c) => `<th scope="col">${E(c)}</th>`).join('')
  }</tr></thead><tbody>${
    rows.slice(0, MAX_REF_ROWS).map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row">${E(c)}</th>` : `<td>${E(c)}</td>`)).join('')}</tr>`).join('')
  }</tbody></table>${rows.length > MAX_REF_ROWS ? `<p class="proj-q-more">共 ${rows.length} 列，這裡只列前 ${MAX_REF_ROWS} 列；完整資料請看作答頁。</p>` : ''}</div>` : '';
  const fields = ex.fields || [];
  return `<div class="proj-q">
      ${ex.time ? `<div class="proj-q-time">${E(ex.time)}</div>` : ''}
      ${ex.goal ? `<p class="proj-q-goal">${E(ex.goal)}</p>` : ''}
      ${ex.notice ? `<div class="proj-q-notice">${E(ex.notice)}</div>` : ''}
      ${refHTML}
      ${fields.length ? `<div class="proj-q-fields-head">各組要完成</div><ol class="proj-q-fields">${fields.map((f) => {
    const hint = fieldHint(f);
    return `<li><b>${E(f.label)}</b>${hint ? `<span>${E(hint)}</span>` : ''}</li>`;
  }).join('')}</ol>` : ''}
    </div>`;
}

// ──────────────────────────────────────────────────────────────────────────────
// 對外：投影內容
// ──────────────────────────────────────────────────────────────────────────────
function areaBody() {
  dotRegistry = [];
  expandStore = [];
  if (!MODES.some((m) => m.key === S.projMode)) S.projMode = 'question';
  if (S.projMode === 'question') return renderQuestion(currentEx());
  const fields = fieldsOf(S.qid);
  const list = baseGroups();
  normalizeSelection(fields, list);
  const shown = selectedGroups(list);
  if (S.projMode === 'dots') return renderDots(list, fields);
  if (S.projMode === 'single') {
    const field = fields.find((f) => f.key === S.projField);
    return `${field ? `<div class="proj-field-title">${E(field.label)}</div>` : ''}${renderSingleField(list, fields)}`;
  }
  if (S.projMode === 'stats') return renderStats(list);
  if (S.projMode === 'group') return renderOneGroup(shown, fields);
  if (S.projMode === 'compare') return renderRowsTable(shown, fields, MAX_COMPARE, 'proj-compare');
  return renderRowsTable(shown, fields, MAX_OVERVIEW, 'proj-overview');
}

/** 投影內容本體（控制台中欄與投影舞台共用同一份渲染） */
export function projectionArea() {
  ensureScale();
  const body = areaBody();
  return `<div class="proj-root" id="proj-root"><div class="proj-area proj-mode-${S.projMode}" id="proj-area" style="--proj-scale:${S.projScale}">${body}</div></div>`;
}

export function projModeLabel() {
  return (MODES.find((m) => m.key === S.projMode) || MODES[0]).label;
}

export { legendHTML as projectionLegend };

/** 目前題目的各組進度：控制台摘要卡與投影頁尾共用 */
export function projectionCounts() {
  const qid = S.qid;
  const counts = {
    done: 0, draft: 0, none: 0, total: 0, unit: unitOf(qid),
  };
  respondents(S.course, qid).forEach(([, g]) => {
    counts.total += 1;
    if (g.complete && g.complete[qid]) counts.done += 1;
    else if (g.updated && g.updated[qid]) counts.draft += 1;
    else counts.none += 1;
  });
  return counts;
}

/**
 * 投影舞台：本機全螢幕或另開的投影視窗。只有投影內容，沒有任何控制項；
 * 1920×1080、字級以 --proj-scale 調整（投影字級 28px 以上的門檻見檔頭）。
 */
export function projectionStage() {
  ensureScale();
  const ex = currentEx();
  const n = exNumber(S.qid);
  const body = ex ? areaBody() : emptyNotice('目前沒有可投影的練習。');
  const c = projectionCounts();
  const shown = selectedGroups(baseGroups());
  const field = fieldsOf(S.qid).find((f) => f.key === S.projField);
  const fields = fieldsOf(S.qid);
  const unit = c.unit;
  let foot = `${shown.length} ${unit}`;
  if (S.projMode === 'question') foot = `${unit === '人' ? '每人' : '各組'}要完成 ${fields.length} 個欄位`;
  else if (S.projMode === 'dots') foot = `已完成 ${c.done} ${unit} · 草稿 ${c.draft} ${unit} · 尚未作答 ${c.none} ${unit}`;
  else if (S.projMode === 'stats') foot = `已收到 ${c.done + c.draft} ${unit}（完成 ${c.done}）`;
  else if (S.projMode === 'single') foot = `欄位 ${Math.max(1, fields.indexOf(field) + 1)}／${fields.length}`;
  else if (S.projMode === 'group') foot = shown.length ? `${shown[0][1].name} 發表中` : '';
  return `<div class="proj-stage" data-proj-theme="${E(S.projTheme)}">
      <div class="proj-stage-head">
        <div class="proj-stage-title"><span class="proj-stage-eyebrow">${n >= 0 ? exLabel(n) : ''} · ${E(projModeLabel())}</span><b>${E(ex ? ex.title : '')}</b></div>
        <button type="button" class="proj-stage-code" id="stage-join-qr" title="顯示學員加入的 QR Code" aria-label="加入代碼 ${E(S.session.code)}，按一下顯示 QR Code"><span>加入代碼</span><b>${E(S.session.code)}</b></button>
      </div>
      <div class="proj-stage-body proj-root" id="proj-root"><div class="proj-area proj-mode-${S.projMode}" id="proj-area" style="--proj-scale:${S.projScale}">${body}</div></div>
      <div class="proj-stage-foot"><span>${E(foot)}</span>${S.projMode === 'dots' ? legendHTML() : ''}<span class="proj-stage-screens" id="proj-stage-screens" hidden></span></div>
      <div class="proj-stage-tools">${isProjectorWindow
    ? '<button type="button" id="stage-fullscreen">全螢幕</button>'
    : '<button type="button" id="project">回控制台（Esc）</button>'}</div>
    </div>`;
}

// ──────────────────────────────────────────────────────────────────────────────
// 局部更新：只改 class，不重畫頁面
// ──────────────────────────────────────────────────────────────────────────────
function updateDots() {
  dotRegistry.forEach((d) => {
    // 綠點（已有內容）只有答案儲存才會變，而那會整頁重繪，不必在這裡處理。
    if (d.filled) return;
    const el = document.getElementById(d.id);
    if (!el) return;
    const cls = hasActivity(d.gid, d.qid, d.key) ? DOT_TOUCHED : DOT_IDLE;
    if (el.className === cls) return;
    el.className = cls;
    el.setAttribute('aria-label', d.prefix + DOT_TEXT[cls]);
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// 事件綁定
// ──────────────────────────────────────────────────────────────────────────────
function applyScale(step) {
  const next = clampScale(S.projScale + step * SCALE_STEP);
  if (next === S.projScale) return;
  S.projScale = next;
  saveJSON(SCALE_KEY, next);
  // 字級只動一個 CSS 變數，不必重畫：重畫會讓捲動位置跳掉，投影中最不該發生。
  const area = document.querySelector('#proj-area');
  if (area) area.style.setProperty('--proj-scale', String(next));
  const out = document.querySelector('#proj-scale-value');
  if (out) out.textContent = `${Math.round(next * 100)}%`;
  applyScreen();
  publishProjState(projSnapshot());
}

// ──────────────────────────────────────────────────────────────────────────────
// 分屏：內容比投影畫面高時，按 → 先往下捲一屏，捲到底才翻到下一頁
//
// 投影畫面不方便用滑鼠捲，所以把「往下捲」併進翻頁：簡報筆只有上一頁／下一頁兩顆鍵也能用。
// 只同步「第幾屏」不同步像素：控制台預覽與投影的字級、視窗高度都不同，像素對不起來。
// 共幾屏只有舞台（本機全螢幕或投影視窗）量得出來；投影視窗量好再回報給控制台。
// ──────────────────────────────────────────────────────────────────────────────

/** 每往下捲一屏，保留上一屏底部這個比例的高度，讀起來接得上 */
const SCREEN_OVERLAP = 0.12;

/** 投影視窗回報的 { at, total }；控制台沒有舞台時用它判斷 → 要捲動還是翻頁 */
let remoteScreens = null;
let screenObserver = null;

function stageBody() { return document.querySelector('.proj-stage-body'); }

function measure(el) {
  const view = el.clientHeight;
  const max = Math.max(0, el.scrollHeight - view);
  const step = Math.max(1, Math.round(view * (1 - SCREEN_OVERLAP)));
  const total = max <= 2 ? 1 : Math.ceil(max / step) + 1;
  return { max, step, total };
}

/** 目前第幾屏／共幾屏：這個視窗有舞台就自己量，否則用投影視窗回報的 */
function screens() {
  const el = stageBody();
  if (el) {
    const { total } = measure(el);
    return { at: Math.min(S.projScreen || 0, total - 1), total };
  }
  if (remoteScreens && projectorConnected()) return remoteScreens;
  return { at: 0, total: 1 };
}

/** 只改提示文字與按鈕狀態，不重畫 */
function paintScreens(at, total) {
  const tag = document.querySelector('#proj-stage-screens');
  if (tag) {
    tag.hidden = total <= 1;
    tag.textContent = at < total - 1 ? `▼ 還有內容　${at + 1}／${total}` : `${at + 1}／${total}`;
  }
  const ctl = document.querySelector('#proj-screen-ctl');
  if (!ctl) return;
  ctl.classList.toggle('is-single', total <= 1);
  ctl.querySelector('#proj-screen-value').textContent = total > 1 ? `第 ${at + 1}／${total} 屏` : '一屏放得下';
  ctl.querySelector('[data-proj-screen="-1"]').disabled = at <= 0;
  ctl.querySelector('[data-proj-screen="1"]').disabled = at >= total - 1;
}

/** 把舞台捲到 S.projScreen 那一屏（超出範圍就夾回來），更新提示並回報給控制台 */
function applyScreen() {
  const el = stageBody();
  if (!el) { const sc = screens(); paintScreens(sc.at, sc.total); return; }
  const { max, step, total } = measure(el);
  S.projScreen = Math.min(Math.max(0, S.projScreen || 0), total - 1);
  const top = Math.min(S.projScreen * step, max);
  if (Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
  paintScreens(S.projScreen, total);
  publishScreens(S.projScreen, total);
}

/** 講師直接用滑鼠或觸控板捲舞台：換算成第幾屏，提示與控制台跟著更新 */
function onStageScroll() {
  const el = stageBody();
  if (!el) return;
  const { max, step, total } = measure(el);
  const at = el.scrollTop >= max - 2 ? total - 1 : Math.round(el.scrollTop / step);
  if (at === S.projScreen) return;
  S.projScreen = at;
  paintScreens(at, total);
  publishScreens(at, total);
}

/** 往下（step=1）或往上捲一屏；已在最底／最上就回傳 false，交給翻頁 */
function moveScreen(step) {
  const { at, total } = screens();
  const n = at + step;
  if (n < 0 || n >= total) return false;
  S.projScreen = n;
  if (remoteScreens) remoteScreens = { at: n, total: remoteScreens.total };
  applyScreen();
  publishProjState(projSnapshot());
  return true;
}

/** 換頁時回到第一屏；投影視窗重畫後會回報新頁面的屏數 */
function resetScreen() {
  S.projScreen = 0;
  remoteScreens = null;
}

onScreens((at, total) => {
  // 控制台自己開著本機全螢幕時，以自己的舞台為準
  if (stageBody()) return;
  remoteScreens = { at, total };
  S.projScreen = at;
  paintScreens(at, total);
});

// ──────────────────────────────────────────────────────────────────────────────
// 與投影視窗同步（見 projwin.js）
// ──────────────────────────────────────────────────────────────────────────────
function projSnapshot() {
  return {
    qid: S.qid, projMode: S.projMode, projLastMode: S.projLastMode, projField: S.projField, projGroups: [...(S.projGroups || [])],
    projScreen: S.projScreen || 0, projScale: S.projScale, projTheme: S.projTheme, onlyAnswered,
    projChart: S.projChart || null, projStatsView: S.projStatsView || 'all',
  };
}

/** 除了捲到第幾屏以外的呈現狀態：一樣的話只要捲動，不必重畫 */
function pageKey() {
  const { projScreen, ...rest } = projSnapshot();
  return JSON.stringify(rest);
}

/** 講師改了投影呈現方式：先通知另一個視窗，再重畫自己 */
function commit() {
  publishProjState(projSnapshot());
  rerender();
}

/** 控制台換了題目等不經過這個模組的改動，也要讓投影視窗跟上 */
export function syncProjection() {
  publishProjState(projSnapshot());
}

function applyIncoming(st) {
  if (!S.course || !S.session || S.session.role !== 'teacher') return;
  ensureScale();
  const before = pageKey();
  if (st.qid && S.course.byQid[st.qid] && exNumber(st.qid) >= 0) S.qid = st.qid;
  if (MODES.some((m) => m.key === st.projMode)) S.projMode = st.projMode;
  if (isAnswerMode(st.projLastMode)) S.projLastMode = st.projLastMode;
  if (typeof st.projField === 'string') S.projField = st.projField;
  if (Array.isArray(st.projGroups)) S.projGroups = st.projGroups.filter((x) => typeof x === 'string');
  if (st.projScale) S.projScale = clampScale(st.projScale);
  if (THEMES.some(([k]) => k === st.projTheme)) S.projTheme = st.projTheme;
  if (typeof st.projChart === 'string' || st.projChart === null) S.projChart = st.projChart;
  if (st.projStatsView === 'all' || st.projStatsView === 'group') S.projStatsView = st.projStatsView;
  onlyAnswered = !!st.onlyAnswered;
  if (Number.isInteger(st.projScreen) && st.projScreen >= 0) S.projScreen = st.projScreen;
  if (pageKey() === before) { applyScreen(); return; }
  rerender();
}

setSnapshotProvider(projSnapshot);
onProjState(applyIncoming);

function setTheme(theme) {
  S.projTheme = theme;
  saveJSON(THEME_KEY, theme);
  commit();
}

/** 切換投影模式；記下最後用的答案模式，從題目頁按 → 時回到它 */
function setMode(key) {
  S.projMode = key;
  if (isAnswerMode(key)) S.projLastMode = key;
  openCell = null;
  resetScreen();
}

/** 控制台「投影統計圖」按鈕：直接切到統計模式的第一張圖 */
export function showStats() {
  setMode('stats');
  const specs = statsSpecs();
  S.projChart = specs.length ? specs[0].id : null;
  commit();
}

/** 換題、開始投影時呼叫：回到題目頁（「先投影題目，再看答案」） */
export function showQuestionFirst() {
  S.projMode = 'question';
  openCell = null;
  resetScreen();
}

/** 單題模式往前／後一個欄位；已在第一個／最後一個就回傳 false（不繞回去） */
function moveField(step) {
  const fields = fieldsOf(S.qid);
  const i = Math.max(0, fields.findIndex((f) => f.key === S.projField));
  const j = i + step;
  if (j < 0 || j >= fields.length) return false;
  S.projField = fields[j].key;
  return true;
}

function moveGroup(step) {
  const ids = baseGroups().map(([gid]) => gid);
  const i = Math.max(0, ids.indexOf(S.projGroups[0]));
  const j = i + step;
  if (j < 0 || j >= ids.length) return false;
  S.projGroups = [ids[j]];
  return true;
}

/** 從題目頁進入答案：上次用的答案模式，從第一個欄位／第一組開始 */
function enterAnswers() {
  const mode = isAnswerMode(S.projLastMode) ? S.projLastMode : 'single';
  setMode(mode);
  const fields = fieldsOf(S.qid);
  if (mode === 'single' && fields.length) S.projField = fields[0].key;
  if (mode === 'group') {
    const first = baseGroups()[0];
    if (first) S.projGroups = [first[0]];
  }
  if (mode === 'stats') {
    const specs = statsSpecs();
    S.projChart = specs.length ? specs[0].id : null;
  }
}

/**
 * 翻頁順序像一份簡報：題目 → 答案的第一頁 → … → 最後一頁。
 * 單題逐欄、單組逐組；其他模式只有一頁。在答案第一頁再往前就回到題目。
 */
function stepPage(step) {
  if (S.projMode === 'question') {
    if (step < 0) return false;
    enterAnswers();
    return true;
  }
  if (S.projMode === 'single' && moveField(step)) return true;
  if (S.projMode === 'group' && moveGroup(step)) return true;
  if (S.projMode === 'stats' && moveChart(step)) return true;
  if (step > 0) return false;
  showQuestionFirst();
  return true;
}

function onKeyDown(e) {
  if (!S.session || S.session.role !== 'teacher') return;
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  const t = e.target;
  if (t instanceof Element && t.closest('input, textarea, select')) return;
  // ↑ ↓ 只捲動，不翻頁
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    if (moveScreen(e.key === 'ArrowDown' ? 1 : -1)) e.preventDefault();
    return;
  }
  // 簡報筆的上一頁／下一頁送的是 PageUp／PageDown，跟左右鍵同義
  let step = 0;
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') step = -1;
  else if (e.key === 'ArrowRight' || e.key === 'PageDown') step = 1;
  if (!step) return;
  // 這一頁還有沒捲到的內容：先捲，捲到底（或頂）才翻頁
  if (moveScreen(step)) { e.preventDefault(); return; }
  if (!stepPage(step)) return;
  resetScreen();
  e.preventDefault();
  commit();
}

function showDotDetail(root, cell) {
  const panel = root.querySelector('#proj-dot-detail');
  root.querySelectorAll('.proj-dot-cell.is-selected').forEach((c) => {
    c.classList.remove('is-selected');
    c.setAttribute('aria-expanded', 'false');
  });
  if (!panel) return;
  const gid = cell && cell.dataset.dotGid;
  const key = cell && cell.dataset.dotKey;
  const g = gid ? respondentById(gid) : null;
  const field = key ? fieldsOf(S.qid).find((f) => f.key === key) : null;
  if (!cell || !g || !field || openCell === `${gid}|${key}`) {
    openCell = null;
    panel.hidden = true;
    panel.innerHTML = '';
    return;
  }
  openCell = `${gid}|${key}`;
  cell.classList.add('is-selected');
  cell.setAttribute('aria-expanded', 'true');
  const text = fieldText(field, g.answers[S.qid] || {});
  const cut = truncate(text, MAX_DOT_PREVIEW);
  panel.innerHTML = `<div class="proj-dot-detail-head"><b>${E(g.name)}｜${E(field.label)}</b><button type="button" class="link" data-dot-close>收合</button></div>${
    String(text).trim() ? `<div class="answer">${E(cut.shown)}</div>` : '<div class="empty">— 尚未填寫</div>'
  }`;
  if (cut.truncated) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'link';
    b.textContent = '展開全文';
    b.onclick = () => expandDialog(`${g.name}｜${field.label}`, text);
    panel.appendChild(b);
  }
  panel.querySelector('[data-dot-close]').onclick = () => { openCell = `${gid}|${key}`; showDotDetail(root, null); };
  panel.hidden = false;
}

function bindDotCells(root) {
  root.querySelectorAll('.proj-dot-cell').forEach((cell) => {
    const toggle = () => {
      if (openCell === `${cell.dataset.dotGid}|${cell.dataset.dotKey}`) showDotDetail(root, null);
      else showDotDetail(root, cell);
    };
    cell.onclick = toggle;
    cell.onkeydown = (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      toggle();
    };
  });
  // 重畫（例如別組剛存檔）之後還原原本展開的那一格，講師不用再點一次。
  if (openCell) {
    const [gid, key] = openCell.split('|');
    const cell = [...root.querySelectorAll('.proj-dot-cell')].find((c) => c.dataset.dotGid === gid && c.dataset.dotKey === key);
    openCell = null;
    if (cell) showDotDetail(root, cell);
  }
}

export function bindProjection() {
  disposeProjection();
  const root = document.querySelector('#proj-root');
  if (!root) return;
  const controls = document.querySelector('#proj-controls') || root;

  controls.querySelectorAll('[data-proj-mode]').forEach((b) => {
    b.onclick = () => { setMode(b.dataset.projMode); commit(); };
  });
  controls.querySelectorAll('[data-proj-scale]').forEach((b) => {
    b.onclick = () => applyScale(Number(b.dataset.projScale));
  });
  controls.querySelectorAll('[data-proj-theme]').forEach((b) => {
    b.onclick = () => setTheme(b.dataset.projTheme);
  });
  controls.querySelectorAll('[data-proj-screen]').forEach((b) => {
    b.onclick = () => moveScreen(Number(b.dataset.projScreen));
  });
  const only = controls.querySelector('#proj-only-answered');
  if (only) only.onchange = () => { onlyAnswered = only.checked; resetScreen(); commit(); };
  controls.querySelectorAll('[data-proj-chart]').forEach((b) => {
    b.onclick = () => { S.projChart = b.dataset.projChart; resetScreen(); commit(); };
  });
  controls.querySelectorAll('[data-proj-stats-view]').forEach((b) => {
    b.onclick = () => { S.projStatsView = b.dataset.projStatsView; resetScreen(); commit(); };
  });
  controls.querySelectorAll('[data-proj-field]').forEach((b) => {
    b.onclick = () => { S.projField = b.dataset.projField; resetScreen(); commit(); };
  });
  controls.querySelectorAll('[data-proj-group]').forEach((b) => {
    b.onclick = () => {
      const gid = b.dataset.projGroup;
      resetScreen();
      if (S.projMode === 'group') { S.projGroups = [gid]; commit(); return; }
      if (S.projGroups.includes(gid)) {
        if (S.projGroups.length === 1) { notify('比較模式至少要選一組。'); return; }
        S.projGroups = S.projGroups.filter((x) => x !== gid);
      } else {
        if (S.projGroups.length >= COMPARE_MAX_GROUPS) {
          notify(`比較模式最多同時顯示 ${COMPARE_MAX_GROUPS} 組。請先取消一組再選。`);
          return;
        }
        S.projGroups = [...S.projGroups, gid];
      }
      commit();
    };
  });
  root.querySelectorAll('[data-proj-expand]').forEach((b) => {
    b.onclick = (ev) => {
      ev.stopPropagation();
      const rec = expandStore[Number(b.dataset.projExpand)];
      if (rec) expandDialog(rec.title, rec.text);
    };
  });
  bindDotCells(root);
  hydrateImages(root);
  if (document.querySelector('#proj-win-status')) bindProjectorStatus();
  if (isProjectorWindow) startProjectorBeacon();

  // 活動標記的訂閱：回呼裡只改狀態點的 class，絕不 rerender()。
  // root 已經不在文件裡（畫面被其他模組重畫過）就自己解除訂閱，避免殭屍訂閱對已移除的 DOM 動手。
  liveUnsub = onLiveChange(() => {
    if (!root.isConnected) { disposeProjection(); return; }
    updateDots();
  });

  document.addEventListener('keydown', onKeyDown);
  keyBound = true;

  // 分屏：重畫後回到原本那一屏（例如別組剛存檔），視窗大小或內容高度變了就重新量
  const body = stageBody();
  if (body) {
    body.onscroll = onStageScroll;
    if ('ResizeObserver' in window) {
      screenObserver = new ResizeObserver(() => { if (body.isConnected) applyScreen(); });
      screenObserver.observe(body);
      const area = body.querySelector('#proj-area');
      if (area) screenObserver.observe(area);
    }
  }
  applyScreen();
}

/** 重畫前務必呼叫：解除 live 訂閱與鍵盤監聽，避免殭屍訂閱。 */
export function disposeProjection() {
  if (liveUnsub) { liveUnsub(); liveUnsub = null; }
  if (keyBound) { document.removeEventListener('keydown', onKeyDown); keyBound = false; }
  if (screenObserver) { screenObserver.disconnect(); screenObserver = null; }
  dotRegistry = [];
}
