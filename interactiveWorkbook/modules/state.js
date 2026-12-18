import { personKey } from './schema.js';

// ──────────────────────────────────────────────────────────────────────────────
// 5. 畫面狀態
// ──────────────────────────────────────────────────────────────────────────────
/**
 * 共用可變狀態集中在單一物件 S。ES modules 的 import 是唯讀繫結，
 * 其他模組一律讀寫 S.xxx，不可以 import { xxx } 再賦值。
 *
 * 目前題目以穩定 ID（S.qid）表示，不再用數字索引：題號會因刪除與封存而位移，標題也可能重複，
 * 只有 qid 能在題目清單變動後仍指向同一題。「練習一／二／三」的題號由 exNumber(qid) 現算。
 */
export const S = {
  notebook: null,      // independent group document, panel/filter and outbox lifecycle
  session: null,      // {role:'teacher'|'student', code, gid, courseName}
  course: null,        // normalizeCourse() 的結果
  unwatch: null,        // onValue 取消訂閱
  unwatchLive: null,
  qid: null,            // 目前題目的穩定 ID
  draft: {},
  dirty: false,
  revision: 0,
  groupFilter: 'all',
  projection: false,
  busy: false,
  joinOpen: false,
  projMode: 'question', // 投影一律先顯示題目，再往後翻到答案（見 projection.js 的翻頁順序）
  projLastMode: 'single', // 從題目頁按 → 時要進入的答案模式：講師上次用的那一個
  projScreen: 0, // 內容比投影畫面高時，目前捲到第幾屏（0 起算；換頁就回到 0）
  projScale: 1.2,   // 投影字級倍率；1.2 讓簡潔投影的 24px 基準達到 28px 門檻（見 projection.js）
  projField: null,
  projGroups: [],
  projChart: null,     // 統計模式目前投影哪一張圖（stats.js 的 spec.id）
  projStatsView: 'all', // 統計模式：'all' 全班｜'group' 依小組（只有個人題有）
  projTheme: 'dark',  // 投影底色 'dark'|'light'，存 localStorage（見 projection.js）
  teacherMode: null,  // 講師控制台：'prep' 課前準備｜'live' 上課中；null 表示依題目數自動決定
  prepTab: 'q',       // 課前準備的分頁：'q' 題目｜'g' 小組｜'d' 匯入／匯出｜'s' 課程設定
  prepMenu: null,     // 課前準備題目列「···」選單目前展開的 qid
  live: { activity: {}, editLocks: {} },
  lastStudentSignature: '',
};

export const myGroup = () => (S.course && S.session && S.session.gid ? S.course.groups[S.session.gid] : null);

/** 目前題目物件；qid 為 null 或指到已不存在的題目時回傳 null */
export const currentEx = () => ((S.course && S.qid && S.course.byQid[S.qid]) || null);

/** 題目在 active 陣列中的位置（給「練習一／二／三」用）；找不到回傳 -1 */
export const exNumber = (qid) => (S.course ? S.course.exercises.findIndex((exDef) => exDef.qid === qid) : -1);

export const fieldsOf = (qid) => (((S.course && S.course.byQid[qid]) || {}).fields || []);

/** 第一個已開放（active）題目的 qid，沒有題目時為 null */
export const firstQid = () => ((S.course && S.course.exercises.length) ? S.course.exercises[0].qid : null);

// ──────────────────────────────────────────────────────────────────────────────
// 個人題（answerMode: 'person'）
// 學員端讀寫答案前一律先問 answerSource(qid)：小組題回傳小組本身，個人題回傳「我」在組裡的那一筆。
// 兩者都有 answers／complete／updated／revision／archives，畫面程式不必分兩套。
// ──────────────────────────────────────────────────────────────────────────────
const EMPTY_SOURCE = Object.freeze({
  answers: {}, complete: {}, updated: {}, revision: {}, archives: {},
});

/** 這一題是不是「每人各自作答」 */
export const isPersonQ = (qid) => !!(S.course && S.course.byQid[qid] && S.course.byQid[qid].answerMode === 'person');

/** 這台裝置的作答者 pid：加入時算好存在 session；舊的 session 沒有就由姓名現算（同一套規則） */
export const myPid = () => (S.session ? (S.session.pid || personKey(S.session.author || '')) : '');

export const myPerson = () => {
  const g = myGroup();
  const pid = myPid();
  return (g && pid && g.people && g.people[pid]) || null;
};

/** 某一題的答案來源（學員端） */
export const answerSource = (qid) => {
  if (isPersonQ(qid)) return myPerson() || EMPTY_SOURCE;
  return myGroup() || EMPTY_SOURCE;
};
