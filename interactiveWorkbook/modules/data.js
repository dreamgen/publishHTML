import { deleteNotebook, deleteNotebookPresence, withNotebookMerge } from './notebook.js';
import { deleteFilesForGroup, moveGroupFiles } from './files.js';
import {
  authReady, withAuthRetry, courseRef, liveRef, get, set, update, remove, runTransaction,
} from './firebase.js';
import {
  randomCode, randomId, derivePassword, PBKDF2_ITERATIONS,
} from './util.js';
import {
  normalizeGroupName, personKey, MAX_GROUPS, MAX_EXERCISES,
} from './schema.js';

export { personKey };
import { rememberCourse } from './storage.js';
import {
  deleteImagesForGroup, deleteImagesForQuestion, copyGroupImages, deleteImage, imageIdsIn,
} from './images.js';

// ──────────────────────────────────────────────────────────────────────────────
// 4. 資料層
// ──────────────────────────────────────────────────────────────────────────────
export const SCHEMA_VERSION = 2;

/**
 * 題目正規化：缺什麼補什麼，而且是**決定性**的。
 * 沒有 qid 的舊題目一律依索引補成 `L<i>`，所有裝置（講師與學員）在遷移前都會算出同一組 qid，
 * 不會因為誰先開啟畫面就產生不同的 ID；同時記下 legacyIndex，讓讀取端知道還有一個舊的數字 key 可退回。
 */
export function normalizeExercise(exDef, i) {
  const out = (exDef && typeof exDef === 'object') ? { ...exDef } : {};
  delete out.legacyIndex;
  if (typeof out.qid !== 'string' || !out.qid) {
    out.qid = 'L' + i;
    out.legacyIndex = i;
  }
  out.rev = Number(out.rev) || 0;
  out.status = out.status === 'archived' ? 'archived' : 'active';
  return out;
}

/** 寫回資料庫前去掉只存在於記憶體的欄位（legacyIndex 是讀取端算出來的，不入庫） */
export function stripRuntimeFields(exDef) {
  const out = { ...exDef };
  delete out.legacyIndex;
  return out;
}

let exercisesCache = { json: null, parsed: [] };
export function parseExercises(json) {
  if (!json) return [];
  if (exercisesCache.json === json) return exercisesCache.parsed;
  let parsed = [];
  try { parsed = JSON.parse(json); } catch { parsed = []; }
  if (!Array.isArray(parsed)) parsed = [];
  parsed = parsed.map(normalizeExercise);
  exercisesCache = { json, parsed };
  return parsed;
}

/**
 * 讀取端的雙軌 fallback：先找 qid，再退回舊的數字 key。
 * 只有從舊資料補號出來的題目（有 legacyIndex）才有退回來源；新題目沒有，也不該有。
 */
export function pickByQid(source, exDef) {
  if (!source || typeof source !== 'object') return undefined;
  const direct = source[exDef.qid];
  if (direct !== undefined && direct !== null) return direct;
  if (exDef.legacyIndex == null) return undefined;
  const legacy = source[String(exDef.legacyIndex)];
  return legacy === undefined || legacy === null ? undefined : legacy;
}

function parseAnswer(value) {
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

/**
 * 一份答案（JSON 字串或物件）裡有沒有真的填過東西。空字串、空清單、整列空白的表格都不算。
 * 合併小組要靠它判斷「兩組是不是都在同一題有內容」，所以放在資料層，畫面模組共用同一套判準。
 */
export function answerHasContent(value) {
  const parsed = typeof value === 'string' ? parseAnswer(value) : (value || {});
  return Object.values(parsed).some((v) => {
    if (v == null) return false;
    if (Array.isArray(v)) {
      return v.some((item) => (item && typeof item === 'object'
        ? Object.values(item).some((cell) => String(cell ?? '').trim())
        : String(item ?? '').trim()));
    }
    return !!String(v).trim();
  });
}

/**
 * 封存答案：合併小組時「兩者皆保留」的落選答案（功能二的封存題答案之後也用同一個節點）。
 * 每筆記錄自己帶 qid，不像 answers 以 qid 當 key——同一題可以有很多筆封存。
 */
function normalizeArchives(raw) {
  const out = {};
  Object.entries((raw && typeof raw === 'object') ? raw : {}).forEach(([id, rec]) => {
    if (!rec || typeof rec !== 'object') return;
    out[id] = {
      id,
      label: String(rec.label || ''),
      savedAt: Number(rec.savedAt) || 0,
      qid: String(rec.qid || ''),
      // sourceQid：這份封存是從哪一題複製過來的（功能二「修改題目」才有）。
      // 取消修改要靠它精準刪回去，不能靠 label 之類的字串猜。
      sourceQid: String(rec.sourceQid || ''),
      json: typeof rec.json === 'string' ? rec.json : JSON.stringify(rec.json ?? {}),
    };
  });
  return out;
}

/** 某一組在某一題的封存紀錄，依存入時間由舊到新 */
export function archivesFor(group, qid) {
  return Object.values((group && group.archives) || {})
    .filter((rec) => rec.qid === qid)
    .sort((a, b) => a.savedAt - b.savedAt);
}

// ──────────────────────────────────────────────────────────────────────────────
// 個人作答（answerMode: 'person'）
//
// 個人題的答案存在 groups/<gid>/people/<pid>/{answers,complete,updated,revision,archives}，
// 與小組答案同樣以 qid 為 key、同樣走 revision 樂觀鎖。
// pid 由「正規化後的姓名」雜湊而來：同組同名視為同一人（換手機也接得回自己的答案）。
// 同名但不同人時，加入流程會請學員改名分辨（見 entry.js），資料層不另外處理。
// ──────────────────────────────────────────────────────────────────────────────
export const isPersonMode = (exDef) => !!exDef && exDef.answerMode === 'person';

/** 個人題在 live/<CODE> 底下用的作答者 ID：`<gid>~<pid>`（RTDB key 可以含 ~） */
export const PERSON_SEP = '~';
export const respondentId = (gid, pid) => (pid ? `${gid}${PERSON_SEP}${pid}` : gid);

/** 一個作答者（小組或個人）節點裡以題目為單位的子節點 */
const QID_NODES = ['answers', 'complete', 'updated', 'revision'];

/** 對小組本身與它底下每一個人各套一次 fn(holder) → 新 holder；回傳新的小組節點（不改原物件） */
function mapHolders(g, fn) {
  const next = fn({ ...(g || {}) });
  if (next.people && typeof next.people === 'object') {
    const people = {};
    Object.entries(next.people).forEach(([pid, p]) => { people[pid] = fn({ ...(p || {}) }); });
    next.people = people;
  }
  return next;
}

/** 從一個作答者節點拿掉某一題的答案與（可選）掛在這一題上的封存紀錄 */
function dropQidFrom(holder, qid, archiveFilter) {
  const h = { ...holder };
  QID_NODES.forEach((node) => {
    if (!h[node] || h[node][qid] === undefined) return;
    const copy = { ...h[node] };
    delete copy[qid];
    h[node] = copy;
  });
  if (archiveFilter && h.archives) {
    const kept = {};
    Object.entries(h.archives).forEach(([id, rec]) => { if (!archiveFilter(rec)) kept[id] = rec; });
    h.archives = Object.keys(kept).length ? kept : null;
  }
  return h;
}

/** 一個小組節點（原始資料）的全部封存 json，含每個人的；圖片清理判斷「還有沒有被引用」用 */
function archiveJsonsOf(g) {
  const out = [];
  Object.values((g && g.archives) || {}).forEach((rec) => out.push(String((rec || {}).json || '')));
  Object.values((g && g.people) || {}).forEach((p) => Object.values((p && p.archives) || {})
    .forEach((rec) => out.push(String((rec || {}).json || ''))));
  return out;
}

function normalizePeople(raw, all) {
  const out = {};
  Object.entries((raw && typeof raw === 'object') ? raw : {}).forEach(([pid, p]) => {
    const src = p || {};
    const answers = {};
    const complete = {};
    const updated = {};
    const revision = {};
    all.forEach((exDef) => {
      answers[exDef.qid] = parseAnswer((src.answers || {})[exDef.qid]);
      complete[exDef.qid] = !!(src.complete || {})[exDef.qid];
      updated[exDef.qid] = Number((src.updated || {})[exDef.qid]) || 0;
      revision[exDef.qid] = Number((src.revision || {})[exDef.qid]) || 0;
    });
    out[pid] = {
      pid,
      name: String(src.name || ''),
      device: String(src.device || ''),
      joinedAt: Number(src.joinedAt) || 0,
      answers,
      complete,
      updated,
      revision,
      archives: normalizeArchives(src.archives),
    };
  });
  return out;
}

/**
 * 某一題的「作答者」清單：[[id, r], …]，投影、統計、進度共用。
 * - 小組題：每一組一筆，r 就是小組本身（多帶 gid）。
 * - 個人題：每個人一筆，id 是 `<gid>~<pid>`；r 長得跟小組一樣（name／answers／complete／updated），
 *   所以投影的各種模式不必知道自己在畫小組還是個人。name 是「組名・姓名」。
 * 依小組建立順序、組內依姓名排序。
 */
export function respondents(course, qid) {
  if (!course) return [];
  const sorted = Object.entries(course.groups || {})
    .sort((a, b) => (a[1].createdAt - b[1].createdAt) || String(a[1].name).localeCompare(String(b[1].name), 'zh-Hant'));
  const exDef = course.byQid ? course.byQid[qid] : null;
  if (!isPersonMode(exDef)) return sorted.map(([gid, g]) => [gid, { ...g, gid, groupName: g.name }]);
  const out = [];
  sorted.forEach(([gid, g]) => {
    Object.values(g.people || {})
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'))
      .forEach((p) => {
        out.push([respondentId(gid, p.pid), {
          gid,
          pid: p.pid,
          name: `${g.name}・${p.name}`,
          groupName: g.name,
          personName: p.name,
          createdAt: g.createdAt,
          answers: p.answers,
          complete: p.complete,
          updated: p.updated,
          revision: p.revision,
          archives: p.archives,
        }]);
      });
  });
  return out;
}

/**
 * 把 RTDB 原始資料轉成畫面用的結構。
 * 所有以題目為單位的資料（locks / answers / complete / updated / revision）一律改用 qid 當 key，
 * 讀取時 byQid 優先、legacyIndex 退回，因此尚未遷移的舊課程也能正確讀出答案。
 */
export function normalizeCourse(raw) {
  if (!raw) return null;
  const all = parseExercises(raw.exercisesJson);
  const byQid = {};
  all.forEach((exDef) => { byQid[exDef.qid] = exDef; });

  const locks = {};
  all.forEach((exDef) => {
    const value = pickByQid(raw.locks, exDef);
    locks[exDef.qid] = value === undefined ? true : !!value; // 預設未開放
  });

  const groups = {};
  Object.entries(raw.groups || {}).forEach(([gid, g]) => {
    const src = g || {};
    const answers = {};
    const complete = {};
    const updated = {};
    const revision = {};
    all.forEach((exDef) => {
      answers[exDef.qid] = parseAnswer(pickByQid(src.answers, exDef));
      complete[exDef.qid] = !!pickByQid(src.complete, exDef);
      updated[exDef.qid] = Number(pickByQid(src.updated, exDef)) || 0;
      revision[exDef.qid] = Number(pickByQid(src.revision, exDef)) || 0;
    });
    const name = src.name || '';
    groups[gid] = {
      name,
      // 舊小組沒有 nameKey：讀取時即時算出來就好，不必為了補欄位而多一次寫入。
      // 名稱只是標籤，答案掛在 gid 底下，因此 nameKey 只用來判斷「是不是同一組」，不影響任何答案。
      nameKey: src.nameKey || normalizeGroupName(name),
      author: src.author || '',
      createdAt: src.createdAt || 0,
      answers,
      complete,
      updated,
      revision,
      archives: normalizeArchives(src.archives),
      people: normalizePeople(src.people, all),
    };
  });

  return {
    name: raw.name || '',
    createdAt: raw.createdAt || 0,
    schemaVersion: Number(raw.schemaVersion) || 0,
    // 刻意的不對稱：**新建課程**寫入 false（新的預設是講師預先命名小組，見 createCourse），
    // 但**讀取**舊課程時，沒有這個欄位一律視為 true。
    // 理由：已經開在線上的課程，學員本來就靠「自己輸入組別」加入；若讀取端也預設 false，
    // 這些課程會在改版當下突然變成「講師尚未建立小組，請稍候」而卡住全班。
    // 只有講師在控制台按下開關、或之後新建的課程，才會真的是 false。
    allowStudentGroupNames: raw.allowStudentGroupNames !== false,
    all,                                                // 含封存題，保持原陣列順序（寫回時用）
    exercises: all.filter((exDef) => exDef.status === 'active'),
    archived: all.filter((exDef) => exDef.status === 'archived'),
    byQid,
    locks,
    groups,
    focus: normalizeFocus(raw.focus, byQid),
  };
}

/**
 * 講師的「請大家前往這題」提示：courses/<CODE>/focus = { qid, at }。
 * 指到已刪除或封存的題目就當作沒有提示；at 是講師送出的時間，學員端拿來分辨「同一次提示」，
 * 按過 × 收起的那一次不再浮出，講師再送一次（at 不同）才會重新出現。
 */
function normalizeFocus(raw, byQid) {
  if (!raw || typeof raw !== 'object') return null;
  const qid = typeof raw.qid === 'string' ? raw.qid : '';
  if (!qid || !byQid[qid] || byQid[qid].status !== 'active') return null;
  return { qid, at: Number(raw.at) || 0 };
}

export const activeExercises = (course) => ((course && course.exercises) || []);
export const exerciseIndex = (course, qid) => activeExercises(course).findIndex((exDef) => exDef.qid === qid);

export async function fetchCourse(code) {
  return withAuthRetry(async () => {
    const snap = await get(courseRef(code));
    return snap.exists() ? snap.val() : null;
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// 4.1 舊資料遷移（規約 3.3）
// ──────────────────────────────────────────────────────────────────────────────
/**
 * 把一個以數字索引為 key 的物件改寫成以 qid 為 key。
 * 對不上任何題目的舊 key 會**原樣保留**，不在遷移時默默刪掉——遷移不該是第二條讓答案消失的路徑。
 */
function remapByQid(source, all, coerce) {
  const src = (source && typeof source === 'object') ? source : {};
  const out = {};
  const consumed = new Set();
  all.forEach((exDef) => {
    let value = src[exDef.qid];
    let usedKey = exDef.qid;
    if (value === undefined || value === null) {
      if (exDef.legacyIndex == null) return;
      usedKey = String(exDef.legacyIndex);
      value = src[usedKey];
    }
    if (value === undefined || value === null) return;
    consumed.add(usedKey);
    out[exDef.qid] = coerce(value);
  });
  Object.keys(src).forEach((key) => {
    if (consumed.has(key) || out[key] !== undefined) return;
    const value = src[key];
    if (value === undefined || value === null) return;
    out[key] = value;
  });
  return out;
}

/** 由 current（整個課程節點）算出遷移後的樣子；純函式，方便重跑與測試 */
export function migratedCourseNode(current) {
  const all = parseExercises(current.exercisesJson);
  const next = { ...current };
  next.exercisesJson = JSON.stringify(all.map(stripRuntimeFields));
  next.locks = remapByQid(current.locks, all, (v) => !!v);
  const groups = {};
  Object.entries(current.groups || {}).forEach(([gid, g]) => {
    const src = g || {};
    groups[gid] = {
      ...src,
      answers: remapByQid(src.answers, all, (v) => (typeof v === 'string' ? v : JSON.stringify(v ?? {}))),
      complete: remapByQid(src.complete, all, (v) => !!v),
      updated: remapByQid(src.updated, all, (v) => Number(v) || 0),
      revision: remapByQid(src.revision, all, (v) => Number(v) || 0),
    };
  });
  if (Object.keys(groups).length) next.groups = groups;
  next.schemaVersion = SCHEMA_VERSION;
  return next;
}

/**
 * 一次性遷移，由講師端觸發（學員端靠讀取時的 fallback 就能正常作答）。
 * 用 runTransaction 在整個課程節點上一次改寫，兩台講師裝置同時開啟也只會有一份結果。
 * 幂等：已經是 v2 就什麼都不做；因為補號是決定性的（L<i>），重跑也只會算出同一組 qid。
 * 注意 RTDB 第一次呼叫回呼可能給 null（本機尚無快取），這時中止並向伺服器再確認一次。
 */
export async function migrateCourseIfNeeded(code) {
  await authReady;
  const snap = await get(courseRef(code));
  if (!snap.exists()) return false;
  if (Number((snap.val() || {}).schemaVersion) === SCHEMA_VERSION) return false;

  const runOnce = async () => {
    let already = false;
    let missing = false;
    const result = await runTransaction(courseRef(code), (current) => {
      already = false; missing = false;
      if (current === null) { missing = true; return null; } // 不中止，讓伺服器帶真值重跑（見 groupsTransaction 上方說明）
      if (Number(current.schemaVersion) === SCHEMA_VERSION) { already = true; return undefined; }
      return migratedCourseNode(current);
    }, TX_OPTS);
    return { committed: !!(result && result.committed), already, missing };
  };

  const outcome = await runOnce();
  return outcome.committed && !outcome.already && !outcome.missing;
}

// ──────────────────────────────────────────────────────────────────────────────
// 4.2 課程與組別
// ──────────────────────────────────────────────────────────────────────────────
export async function createCourse(name, password) {
  await authReady;
  let code = randomCode();
  for (let attempt = 0; attempt < 6; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    const snap = await get(courseRef(code));
    if (!snap.exists()) break;
    code = randomCode();
    if (attempt === 5) throw Error('加入代碼產生失敗，請再試一次。');
  }
  const pwSalt = randomId(16);
  const pwHash = await derivePassword(password, pwSalt);
  await set(courseRef(code), {
    name,
    pwSalt,
    pwHash,
    pwIter: PBKDF2_ITERATIONS,
    createdAt: Date.now(),
    schemaVersion: SCHEMA_VERSION,
    exercisesJson: '[]',
    // 新課程的預設是「講師預先命名小組」。舊課程沒有這個欄位時讀取端會當成 true，
    // 兩邊刻意不一致的理由寫在 normalizeCourse。
    allowStudentGroupNames: false,
  });
  rememberCourse(code, name);
  return code;
}

export async function verifyTeacher(code, password) {
  const raw = await fetchCourse(code);
  if (!raw) throw Error('找不到這個加入代碼，請確認是否輸入正確。');
  const hash = await derivePassword(password, raw.pwSalt, raw.pwIter || PBKDF2_ITERATIONS);
  if (hash !== raw.pwHash) throw Error('講師密碼不正確。');
  return raw;
}

/**
 * 重設講師密碼：先用目前的密碼驗證，再一次寫入新的 salt／hash／迭代次數（同一個 update，不會只換一半）。
 * 新密碼也順便升級到目前的 PBKDF2_ITERATIONS。已登入的其他控制台不受影響（session 不存密碼）。
 */
export async function changeTeacherPassword(code, currentPassword, nextPassword) {
  await authReady;
  if (String(nextPassword).length < 6) throw Error('新密碼至少需要 6 個字元。');
  await verifyTeacher(code, currentPassword).catch((e) => {
    throw Error(e.message === '講師密碼不正確。' ? '目前的密碼不正確。' : e.message);
  });
  const pwSalt = randomId(16);
  const pwHash = await derivePassword(nextPassword, pwSalt);
  await update(courseRef(code), { pwSalt, pwHash, pwIter: PBKDF2_ITERATIONS });
}

/**
 * 規約 3.2：live/<CODE> 底下是易變資料（活動標記、編輯鎖），刪除小組時要一併清掉，不能留孤兒。
 * 目前還沒有任何模組寫入 live（那是組內編輯鎖與投影功能的事），但清理邏輯先寫好，
 * 之後那些功能上線時就不必回頭補——漏掉的清理不會報錯，只會安靜地留下垃圾。
 */
export async function clearLiveGroup(code, gid) {
  await authReady;
  const updates = { [`activity/${gid}`]: null, [`editLocks/${gid}`]: null, [`entered/${gid}`]: null };
  // 個人題的活動標記以 `<gid>~<pid>` 為 key，也屬於這一組，要一起清。
  const prefix = gid + PERSON_SEP;
  await Promise.all(['activity', 'entered'].map(async (node) => {
    const snap = await get(liveRef(code, node));
    Object.keys((snap.exists() && snap.val()) || {}).forEach((k) => {
      if (k.startsWith(prefix)) updates[`${node}/${k}`] = null;
    });
  }));
  await update(liveRef(code), updates);
}

/** 整個課程的 live 資料（刪除課程、重置課程時用） */
export async function clearLiveCourse(code) {
  await authReady;
  await remove(liveRef(code));
}

/**
 * groups 節點的 transaction 包裝。
 * RTDB 第一次呼叫回呼時可能給 null（本機尚無快取），若直接依這個 null 判斷「小組不存在」就會誤判，
 * 因此中止後再向伺服器確認一次，真的沒有 groups 節點才回報 missing。
 * apply(groups) 回傳 { value } 表示要寫入，回傳 { missing: true } 或其他不含 value 的物件表示中止。
 */
/*
 * 關於 RTDB transaction 的「第一次給 null」：
 * 回呼第一次拿到的是這台裝置的本機快取。沒有 onValue 監聽覆蓋該路徑時（例如學員還在入口畫面），
 * 快取是空的，第一次一定是 null；而 get() 不會留下快取，所以「中止 → get() → 再試」會再拿到 null。
 * 正確做法：看到 null 時**不要中止**，回傳 null（若伺服器上真的是 null，寫入 null 等於什麼都不做）。
 * 伺服器若有資料，會發現與本機假設不同，帶著真值重跑回呼。applyLocally:false 避免本機監聽先看到那個暫時的 null。
 */
const TX_OPTS = { applyLocally: false };

async function groupsTransaction(code, apply) {
  let outcome = { missing: true };
  const result = await runTransaction(courseRef(code, 'groups'), (groups) => {
    if (groups === null) { outcome = { missing: true }; return null; } // 見上方說明：不中止
    outcome = apply(groups) || {};
    return Object.prototype.hasOwnProperty.call(outcome, 'value') ? outcome.value : undefined;
  }, TX_OPTS);
  return { ...outcome, committed: !!(result && result.committed) };
}

/** 入口畫面用：只取組別清單與「是否允許學員自訂組名」，不需要整份題目 */
export async function listGroups(code) {
  const raw = await fetchCourse(code);
  if (!raw) return null;
  const groups = Object.entries(raw.groups || {}).map(([gid, g]) => {
    const src = g || {};
    const name = src.name || '';
    const members = Object.entries(src.people || {}).map(([pid, p]) => ({
      pid,
      name: String((p || {}).name || ''),
      device: String((p || {}).device || ''),
      joinedAt: Number((p || {}).joinedAt) || 0,
      answered: Object.values((p || {}).answers || {}).some((a) => answerHasContent(a)),
    })).filter((m) => m.name).sort((a, b) => a.joinedAt - b.joinedAt);
    return {
      gid,
      name,
      nameKey: src.nameKey || normalizeGroupName(name),
      author: src.author || '',
      createdAt: Number(src.createdAt) || 0,
      members,
    };
  }).sort((a, b) => (a.createdAt - b.createdAt) || a.name.localeCompare(b.name, 'zh-Hant'));
  const active = parseExercises(raw.exercisesJson).filter((exDef) => exDef.status === 'active');
  return {
    courseName: raw.name || '',
    allowStudentGroupNames: raw.allowStudentGroupNames !== false,
    groups,
    // 加入流程的確認頁要說明「小組題／個人題」的差別，只在課程真的有個人題時才說
    hasPersonQuestions: active.some((exDef) => exDef.answerMode === 'person'),
  };
}

/** 講師開關「允許學員自訂組名」 */
export async function setAllowStudentGroupNames(code, allow) {
  await authReady;
  await set(courseRef(code, 'allowStudentGroupNames'), !!allow);
}

/**
 * 講師預先建立小組。names 可以是一個名稱，也可以是「第 1 組」～「第 N 組」一整批。
 * 正規化後已存在的名稱一律跳過（不重複建立），回傳 { created, skipped, overflow } 讓呼叫端說明結果。
 */
export async function createGroups(code, names) {
  await authReady;
  const wanted = [];
  const seen = new Set();
  (names || []).forEach((n) => {
    const name = String(n ?? '').trim();
    if (!name) return;
    if (name.length > 100) throw Error('組別名稱請控制在 100 字以內。');
    const nameKey = normalizeGroupName(name);
    if (!nameKey || seen.has(nameKey)) return; // 同一批裡自己撞號的，只留第一個
    seen.add(nameKey);
    wanted.push({ name, nameKey });
  });
  if (!wanted.length) throw Error('請先輸入要建立的組別名稱。');

  let created = [];
  let skipped = [];
  let overflow = false;
  await runTransaction(courseRef(code, 'groups'), (groups) => {
    const current = groups || {};
    // transaction 可能因為資料過期而重跑，每次都要從當下的 groups 重新計算，不能沿用上一輪的結果。
    created = []; skipped = []; overflow = false;
    const existing = new Set(Object.values(current).map((g) => ((g && g.nameKey) || normalizeGroupName((g && g.name) || ''))));
    const next = { ...current };
    let count = Object.keys(current).length;
    wanted.forEach((w) => {
      if (existing.has(w.nameKey)) { skipped.push(w.name); return; }
      if (count >= MAX_GROUPS) { overflow = true; return; }
      existing.add(w.nameKey);
      next[randomId(8)] = {
        name: w.name, nameKey: w.nameKey, author: '', createdAt: Date.now(),
      };
      created.push(w.name);
      count += 1;
    });
    if (!created.length) return undefined; // 全部都已存在或已達上限：不必寫入
    return next;
 }, TX_OPTS);
  return { created, skipped, overflow };
}

/**
 * 改名。名稱只是標籤：答案、完成狀態、revision 全部掛在 gid 底下，改名不會動到任何一筆答案。
 * 正規化後與其他組撞號時擋下來——那代表講師想要的其實是「合併小組」。
 */
export async function renameGroup(code, gid, name) {
  await authReady;
  const clean = String(name ?? '').trim();
  if (!clean) throw Error('組別名稱不可以是空白。');
  if (clean.length > 100) throw Error('組別名稱請控制在 100 字以內。');
  const nameKey = normalizeGroupName(clean);
  if (!nameKey) throw Error('組別名稱不可以只有空白或標點。');
  let clash = '';
  const outcome = await groupsTransaction(code, (groups) => {
    clash = '';
    const current = groups[gid];
    if (!current) return { missing: true };
    const hit = Object.entries(groups).find(([k, g]) => k !== gid
      && ((g && g.nameKey) || normalizeGroupName((g && g.name) || '')) === nameKey);
    if (hit) { clash = (hit[1] && hit[1].name) || ''; return { clash: true }; }
    return { value: { ...groups, [gid]: { ...current, name: clean, nameKey } } };
  });
  if (clash) {
    throw Error(`「${clean}」與現有的「${clash}」會被當成同一組（比對時會忽略空白與全形半形差異），因此不能改成這個名稱。請換一個名稱；若本來就想把兩組併在一起，請改用「合併小組」。`);
  }
  if (outcome.missing) throw Error('這一組已經不存在，可能已被其他裝置刪除。');
}

/** 刪除小組：連同該組所有答案與封存紀錄，並清掉 live/<CODE> 底下屬於這一組的資料 */
export async function deleteGroup(code, gid) {
  await authReady;
  const outcome = await groupsTransaction(code, (groups) => {
    if (!groups[gid]) return { missing: true };
    const next = { ...groups };
    delete next[gid];
    return { value: next }; // 刪到一組不剩時 next 是空物件，RTDB 會把整個 groups 節點移除，正是我們要的
  });
  if (outcome.missing) throw Error('這一組已經不存在，可能已被其他裝置刪除。');
  // 小組本身已經刪掉了，live 清不掉只是留下不會被讀到的垃圾。
  // 這裡不往外丟錯，否則畫面會顯示「刪除失敗」，與實際結果不符。
  await clearLiveGroup(code, gid).catch(() => {});
  // 圖片欄位的圖在獨立子樹 images/<CODE>/<gid>，同樣要一併清掉，理由同上。
  await deleteImagesForGroup(code, gid).catch(() => {});
  // 共享檔案的登記（files/<CODE>/items/<gid>）同理；雲端上的檔案留到保存期限由代收程式整批移到垃圾桶。
  await deleteFilesForGroup(code, gid).catch(() => {});
  await deleteNotebook(code, gid);
  await deleteNotebookPresence(code, gid);
}

export const MERGE_KEEP = 'keep';
export const MERGE_DROP = 'drop';
export const MERGE_BOTH = 'both';

/**
 * 合併小組（破壞性動作，講師專用，作為異常狀況的還原手段）。
 *
 * - 只有一邊有內容的題目：自動採用有內容的那一份，不必問講師。
 * - 兩邊都有內容的題目：依 perQuestionChoice[qid] 決定
 *   'keep'（保留組原本那份）／'drop'（改用被併入組那份）／'both'（兩者皆保留）。
 * - 'both' 的落選那一份寫進保留組的封存紀錄 archives，學員端看得到、可以複製，但不進匯出檔。
 * - 動到答案的題目一律把 revision 進位，讓還停在舊畫面的學員裝置在儲存時撞到樂觀鎖而不是默默覆蓋。
 * - 完成後刪除被併入的那一組（含它的 live 資料）。
 *
 * finalName 是講師確認後要保留的組名（原始字串）；省略時沿用保留組現有的名稱。
 */
export async function mergeGroups(code, keepGid, dropGid, perQuestionChoice, finalName) {
  if (!keepGid || !dropGid || keepGid === dropGid) throw Error('請選擇兩個不同的小組再合併。');
  return withNotebookMerge(code, keepGid, dropGid, () => mergeGroupAnswers(code, keepGid, dropGid, perQuestionChoice, finalName));
}
async function mergeGroupAnswers(code, keepGid, dropGid, perQuestionChoice, finalName) {
  await authReady;
  if (!keepGid || !dropGid || keepGid === dropGid) throw Error('請選擇兩個不同的小組再合併。');
  const choices = perQuestionChoice || {};
  // 圖片：答案裡只存 imgId，圖片路徑由「答案所在的組」決定（images/<CODE>/<gid>/<qid>/<imgId>）。
  // 被採用（或兩者皆保留而存成封存）的那一份答案搬到保留組之後，路徑要對得上，所以
  // **先**把被併入組的圖片原樣（同 qid、同 imgId）複製到保留組底下——先複製再合併，
  // 合併生效的那一刻保留組就已經讀得到圖，不會有一段「圖片讀取失敗」的空窗；引用也不必改寫。
  // 合併完成後，複製過來但沒被採用的刪掉，再刪掉被併入組的整個圖片子樹。
  const copied = await copyGroupImages(code, dropGid, keepGid);
  const outcome = await groupsTransaction(code, (groups) => {
    const keep = groups[keepGid];
    const drop = groups[dropGid];
    if (!keep || !drop) return { missing: true };
    const answers = { ...(keep.answers || {}) };
    const complete = { ...(keep.complete || {}) };
    const updated = { ...(keep.updated || {}) };
    const revision = { ...(keep.revision || {}) };
    const archives = { ...(keep.archives || {}) };
    const dropAnswers = drop.answers || {};
    const now = Date.now();
    const label = `合併自「${drop.name || '未命名小組'}」`;

    Object.keys(dropAnswers).forEach((qid) => {
      const theirs = dropAnswers[qid];
      if (!answerHasContent(theirs)) return; // 對方這一題沒填內容，什麼都不用做
      const mineHas = answerHasContent(answers[qid]);
      // 只有一邊有內容時忽略講師的選擇，直接採用有內容的那一份（畫面上也已經這樣告知）。
      const choice = mineHas ? (choices[qid] || MERGE_KEEP) : MERGE_DROP;
      if (choice === MERGE_KEEP) return;
      if (choice === MERGE_BOTH) {
        archives[randomId(8)] = {
          label, savedAt: now, qid, json: String(theirs),
        };
        return;
      }
      answers[qid] = String(theirs);
      complete[qid] = !!(drop.complete || {})[qid];
      updated[qid] = Number((drop.updated || {})[qid]) || now;
      revision[qid] = (Number(revision[qid]) || 0) + 1;
    });

    // 個人題：被併入組的人搬進保留組。同名（同 pid）的人逐題合併——
    // 只有一邊有內容就採用有內容的那一份；兩邊都有就保留原本那份，被併入組那份存進這個人的封存紀錄。
    const people = { ...(keep.people || {}) };
    Object.entries(drop.people || {}).forEach(([pid, theirP]) => {
      const tp = theirP || {};
      if (!people[pid]) { people[pid] = tp; return; }
      const mp = { ...people[pid] };
      const pAnswers = { ...(mp.answers || {}) };
      const pComplete = { ...(mp.complete || {}) };
      const pUpdated = { ...(mp.updated || {}) };
      const pRevision = { ...(mp.revision || {}) };
      const pArchives = { ...(mp.archives || {}), ...(tp.archives || {}) };
      Object.entries(tp.answers || {}).forEach(([qid, theirs]) => {
        if (!answerHasContent(theirs)) return;
        if (answerHasContent(pAnswers[qid])) {
          pArchives[randomId(8)] = {
            label, savedAt: now, qid, json: String(theirs),
          };
          return;
        }
        pAnswers[qid] = String(theirs);
        pComplete[qid] = !!(tp.complete || {})[qid];
        pUpdated[qid] = Number((tp.updated || {})[qid]) || now;
        pRevision[qid] = (Number(pRevision[qid]) || 0) + 1;
      });
      people[pid] = {
        ...mp,
        answers: pAnswers,
        complete: pComplete,
        updated: pUpdated,
        revision: pRevision,
        ...(Object.keys(pArchives).length ? { archives: pArchives } : {}),
      };
    });

    const next = { ...groups };
    next[keepGid] = {
      ...keep,
      ...(finalName ? { name: String(finalName), nameKey: normalizeGroupName(finalName) } : {}),
      answers,
      complete,
      updated,
      revision,
      ...(Object.keys(archives).length ? { archives } : {}),
      ...(Object.keys(people).length ? { people } : {}),
    };
    delete next[dropGid];
    return { value: next };
  });
  if (outcome.missing || !outcome.committed || !outcome.value || !outcome.value[keepGid]) {
    // 合併沒有發生：剛剛複製到保留組的圖片沒有任何答案引用，收回。
    await Promise.all(copied.map(({ qid, imgId }) => deleteImage(code, keepGid, qid, imgId).catch(() => {})));
    if (outcome.missing) throw Error('要合併的兩組之中有一組已經不存在，可能已被其他裝置刪除。請重新整理後再確認一次。');
    throw Error('合併未完成，請再試一次。');
  }
  await clearLiveGroup(code, dropGid).catch(() => {}); // 同 deleteGroup：合併已經完成，清不掉 live 不算失敗
  // 保留組最終的答案與封存紀錄還引用哪些圖：沒被引用的複製品刪掉（例如講師選了「保留原本那份」）。
  const kept = outcome.value[keepGid];
  const referenced = new Set();
  Object.values(kept.answers || {}).forEach((a) => imageIdsIn(a).forEach((id) => referenced.add(id)));
  Object.values(kept.people || {}).forEach((p) => Object.values((p || {}).answers || {})
    .forEach((a) => imageIdsIn(a).forEach((id) => referenced.add(id))));
  archiveJsonsOf(kept).forEach((json) => imageIdsIn(json).forEach((id) => referenced.add(id)));
  await Promise.all(copied.filter(({ imgId }) => !referenced.has(imgId))
    .map(({ qid, imgId }) => deleteImage(code, keepGid, qid, imgId).catch(() => {})));
  await deleteImagesForGroup(code, dropGid).catch(() => {});
  // 共享檔案：被併入組的素材登記搬到保留組（雲端檔案不搬，連結照樣有效）。
  await moveGroupFiles(code, dropGid, keepGid).catch(() => {});
}

/**
 * 學員加入小組。
 * - `{ gid }`：直接加入指定的小組（講師預先命名、學員從清單選的情況）。
 * - `{ name }`：在 transaction 內**再正規化比對一次**，比對到就沿用那一組、沒有才新建。
 *   兩位學員同時輸入同一組名時，後跑的那一次會拿到伺服器最新資料而沿用先建立的那一組，
 *   不會產生兩個同名小組。顯示名稱一律採用**最先建立**那一組的原始字串，後來加入者不改寫它。
 */
/** 加入時把這個人登記到組裡：沒有就新增，有就只更新裝置與時間（不改原本的顯示姓名） */
function withPerson(group, who, device) {
  const pid = personKey(who);
  if (!pid) return group;
  const people = { ...(group.people || {}) };
  const prev = people[pid] || {};
  people[pid] = {
    ...prev,
    name: prev.name || who,
    joinedAt: prev.joinedAt || Date.now(),
    lastJoinedAt: Date.now(),
    ...(device ? { device } : {}),
  };
  return { ...group, people };
}

async function joinExistingGroup(code, wantGid, who, device) {
  return withAuthRetry(async () => {
    const pid = personKey(who);
    const [nameSnap, groupNameSnap, personSnap] = await Promise.all([
      get(courseRef(code, 'name')),
      get(courseRef(code, `groups/${wantGid}/name`)),
      pid ? get(courseRef(code, `groups/${wantGid}/people/${pid}`)) : Promise.resolve(null),
    ]);
    if (!nameSnap.exists()) throw Error('找不到這個加入代碼，請確認講師提供的代碼。');
    if (!groupNameSnap.exists()) throw Error('這一組已經不存在，可能剛被講師刪除。請回上一步重新選擇組別。');
    const now = Date.now();
    const patch = { author: who };
    if (pid) {
      const prev = (personSnap && personSnap.exists() && personSnap.val()) || {};
      patch[`people/${pid}/name`] = prev.name || who;
      patch[`people/${pid}/joinedAt`] = prev.joinedAt || now;
      patch[`people/${pid}/lastJoinedAt`] = now;
      if (device) patch[`people/${pid}/device`] = device;
    }
    await update(courseRef(code, `groups/${wantGid}`), patch);
    return {
      gid: wantGid, pid, name: nameSnap.val() || '', created: false,
    };
  });
}

export async function joinGroup(code, target, author, options = {}) {
  const device = String((options && options.device) || '');
  await authReady;
  const who = String(author ?? '').trim();
  const pick = (target && typeof target === 'object') ? target : { name: target };
  const wantGid = pick.gid ? String(pick.gid) : '';
  const wantName = String(pick.name ?? '').trim();

  if (wantGid) return joinExistingGroup(code, wantGid, who, device);

  const raw = await fetchCourse(code);
  if (!raw) throw Error('找不到這個加入代碼，請確認講師提供的代碼。');
  const courseName = raw.name || '';
  const allowNames = raw.allowStudentGroupNames !== false;

  if (!wantName) throw Error('請填寫組別名稱。');
  if (wantName.length > 100) throw Error('組別名稱請控制在 100 字以內。');
  const nameKey = normalizeGroupName(wantName);
  if (!nameKey) throw Error('組別名稱不可以只有空白或標點。');

  const existingGid = Object.keys(raw.groups || {}).find((k) => {
    const g = (raw.groups || {})[k] || {};
    return ((g.nameKey || normalizeGroupName(g.name || '')) === nameKey);
  });
  if (existingGid) return joinExistingGroup(code, existingGid, who, device);

  let gid = null;
  let created = false;
  let full = false;
  let blocked = false;
  await runTransaction(courseRef(code, 'groups'), (groups) => {
    gid = null; created = false; full = false; blocked = false;
    const current = groups || {};
    const found = Object.keys(current).find((k) => {
      const g = current[k] || {};
      return ((g.nameKey || normalizeGroupName(g.name || '')) === nameKey);
    });
    if (found) {
      gid = found;
      return { ...current, [found]: withPerson({ ...current[found], author: who }, who, device) };
    }
    // 本機沒有快取時第一次會是 null：這時不能判定「找不到這一組」而中止——
    // 回傳 null 讓伺服器帶真值重跑（見 groupsTransaction 上方說明）。
    if (!allowNames) { blocked = true; return groups === null ? null : undefined; }
    if (Object.keys(current).length >= MAX_GROUPS) { full = true; return undefined; }
    gid = randomId(8);
    created = true;
    return {
      ...current,
      [gid]: withPerson({
        name: wantName, nameKey, author: who, createdAt: Date.now(),
      }, who, device),
    };
 }, TX_OPTS);
  if (blocked) throw Error('這場課程的組別由講師預先建立，找不到你輸入的這一組。請回上一步從清單中選擇，或請講師新增這一組。');
  if (full) throw Error(`這場課程的組別數已達上限 ${MAX_GROUPS} 組，無法再新增。請從現有的組別中選擇，或請講師先整理組別。`);
  if (!gid) throw Error('加入組別失敗，請再試一次。');
  return {
    gid, pid: personKey(who), name: courseName, created,
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// 4.3 題目與答案
// ──────────────────────────────────────────────────────────────────────────────
export const revisionOf = (groupRaw, qid) => Number(((groupRaw || {}).revision || {})[qid] || 0);

export async function setLock(code, qid, locked) {
  await authReady;
  await set(courseRef(code, `locks/${qid}`), !!locked);
}

/** 送出（qid）或取消（null）「請大家前往這題」的提示 */
export async function setFocus(code, qid) {
  await authReady;
  await set(courseRef(code, 'focus'), qid ? { qid, at: Date.now() } : null);
}

/**
 * 刪除單一練習：題目本身、題目開關，以及所有組別在這一題的答案都要一起移除。
 * 改用 qid 之後不再需要搬動索引——其餘題目的 key 不變，所以也不必為了防止「寫到別題」而把 revision 加一：
 * 這一題的 key 直接消失，還停在舊畫面的裝置儲存時會走 saveAnswer 的「題目已不存在」路徑並得到明確訊息。
 * 先確保課程已遷移，否則舊的數字 key 會在改寫 exercisesJson（題目從此帶 qid）之後失去退回來源。
 */
export async function deleteExercise(code, courseData, qid) {
  const target = courseData.byQid[qid];
  if (!target) throw Error('找不到這個練習，可能已被其他裝置刪除。');
  await authReady;
  await migrateCourseIfNeeded(code);
  // 圖片清理要用：哪些組、以及刪完之後還留著的封存紀錄（掛在別題、來源是這一題）引用了哪些圖。
  let imageGids = [];
  const keepImages = new Set();
  // 跟其他題目寫入路徑一樣走 transaction：用**伺服器當下**的 exercisesJson 重新算要保留的題目，
  // 不拿本機快照整份覆寫——否則別台裝置剛新增的題目會被這次刪除順手吃掉。
  const outcome = await courseTransaction(code, (current) => {
    const all = parseExercises(current.exercisesJson);
    // 別人先刪掉了：結果跟呼叫端想要的一致，當成功，不報錯。
    if (!all.some((exDef) => exDef.qid === qid)) return { alreadyGone: true };
    const next = all.filter((exDef) => exDef.qid !== qid);

    const locks = { ...(current.locks || {}) };
    delete locks[qid];

    const groups = { ...(current.groups || {}) };
    Object.keys(groups).forEach((gid) => {
      // 掛在這一題上的封存紀錄也要刪：題目沒了，這些紀錄永遠不會再被任何畫面讀到，
      // 留著就是孤兒資料。掛在**別題**上、只是來源是這一題的紀錄（sourceQid）不動——
      // 那是學員在新題上還看得到、還要拿來複製的內容。小組與組裡每個人（個人題）都一樣處理。
      const g = mapHolders(groups[gid], (h) => dropQidFrom(h, qid, (rec) => rec && rec.qid === qid));
      archiveJsonsOf(g).forEach((json) => imageIdsIn(json).forEach((id) => keepImages.add(id)));
      groups[gid] = g;
    });
    imageGids = Object.keys(groups);

    const extra = { locks: Object.keys(locks).length ? locks : null };
    if (Object.keys(groups).length) extra.groups = groups;
    return { value: writeExercises(current, next, extra) };
  });
  if (outcome.missingCourse) throw Error('這個課程已被刪除。');
  if (outcome.alreadyGone) return; // 伺服器上已經沒有這一題，視為完成
  if (!outcome.committed) throw Error('刪除練習未完成，請再試一次。');
  // 這一題的圖片（images/<CODE>/<gid>/<qid>）不再被任何答案引用；別題上的封存紀錄還引用的那幾張留著。
  // 題目已經刪掉了，清不掉只是留下垃圾，不往外丟錯。
  await deleteImagesForQuestion(code, qid, { gids: imageGids, keep: keepImages }).catch(() => {});
}

/**
 * 找出各組身上「已經不屬於任何題目」的答案節點（answers / complete / updated / revision），
 * 回傳可以直接併進 courseRef(code) 一次 update 的補丁。
 *
 * 匯入題目是整份取代，舊 qid 消失後這些節點沒有任何畫面讀得到，留著就是孤兒。
 * 一定要讀伺服器的原始資料：normalizeCourse 只留現有題目的 key，孤兒在本機快照裡根本看不到。
 * 呼叫前請先確定課程已遷移（migrateCourseIfNeeded），否則舊的數字 key 會被當成孤兒清掉。
 */
export async function orphanAnswerUpdates(code, keepQids) {
  await authReady;
  const keep = new Set(keepQids || []);
  const snap = await get(courseRef(code, 'groups'));
  if (!snap.exists()) return {};
  const updates = {};
  const scan = (holder, base) => QID_NODES.forEach((node) => {
    const box = (holder || {})[node];
    if (!box || typeof box !== 'object') return;
    Object.keys(box).forEach((qid) => {
      if (!keep.has(qid)) updates[`${base}/${node}/${qid}`] = null;
    });
  });
  Object.entries(snap.val() || {}).forEach(([gid, g]) => {
    scan(g, `groups/${gid}`);
    Object.entries((g || {}).people || {}).forEach(([pid, p]) => scan(p, `groups/${gid}/people/${pid}`));
  });
  return updates;
}

/**
 * 以 transaction 比對 revision 後寫入，避免覆蓋其他裝置較新的答案。
 * 注意：RTDB 第一次呼叫回呼時可能給 null（本機尚無快取），若直接中止會誤判成「組別已刪除」，
 * 因此中止後會再向伺服器確認一次，真的不存在才回報錯誤。
 */
export async function saveAnswerOnce(code, gid, qid, json, expectedRevision, complete, author) {
  let conflict = false;
  let missing = false;
  const result = await runTransaction(courseRef(code, `groups/${gid}`), (current) => {
    conflict = false; missing = false;
    if (current === null) { missing = true; return null; } // 不中止，讓伺服器帶真值重跑（見 groupsTransaction 上方說明）
    const rev = revisionOf(current, qid);
    if (rev !== expectedRevision) { conflict = true; return undefined; } // 中止：有較新的答案
    return {
      ...current,
      answers: { ...(current.answers || {}), [qid]: json },
      complete: { ...(current.complete || {}), [qid]: !!complete },
      revision: { ...(current.revision || {}), [qid]: rev + 1 },
      updated: { ...(current.updated || {}), [qid]: Date.now() },
      ...(author ? { author } : {}),
    };
  }, TX_OPTS);
  return { result, conflict, missing };
}

export async function saveAnswer(code, gid, qid, answerObject, expectedRevision, complete, author) {
  return withAuthRetry(async () => {
    // 題目可能在作答期間被講師刪除；只讀需要的葉節點，並以多路徑 update 寫回，
    // 不重寫整個 groups/<gid>（避免覆蓋或碰撞同組的 people/* 個人題與加入紀錄）。
    const [exSnap, groupSnap, revSnap] = await Promise.all([
      get(courseRef(code, 'exercisesJson')),
      get(courseRef(code, `groups/${gid}/name`)),
      get(courseRef(code, `groups/${gid}/revision/${qid}`)),
    ]);
    const list = parseExercises(exSnap.exists() ? exSnap.val() : '');
    if (!list.some((exDef) => exDef.qid === qid)) {
      throw Error('這一題已被講師刪除，無法儲存。請先複製保留畫面上的文字，再重新載入頁面。');
    }
    if (!groupSnap.exists()) throw Error('此組已被講師刪除或課程已重置，請重新加入。');
    const rev = Number((revSnap.exists() ? revSnap.val() : 0) || 0);
    if (rev !== expectedRevision) {
      throw Error('本題已在其他裝置更新或由講師清除。請先複製保留畫面上的文字，再按「重新載入本題」。');
    }
    const nextRev = rev + 1;
    const patch = {
      [`answers/${qid}`]: JSON.stringify(answerObject),
      [`complete/${qid}`]: !!complete,
      [`revision/${qid}`]: nextRev,
      [`updated/${qid}`]: Date.now(),
      ...(author ? { author } : {}),
    };
    await update(courseRef(code, `groups/${gid}`), patch);
    return nextRev;
  });
}

/**
 * 儲存個人題的答案。與 saveAnswer 同一套規矩（題目還在、revision 比對、null 不中止），
 * 只是寫在 groups/<gid>/people/<pid> 底下，而且不需要組內編輯權。
 * transaction 只鎖在個人節點（groups/<gid>/people/<pid>），不與同組或其他組的寫入互相碰撞。
 */
async function savePersonOnce(code, gid, pid, qid, json, expectedRevision, complete, name) {
  let conflict = false;
  let missing = false;
  const result = await runTransaction(courseRef(code, `groups/${gid}/people/${pid}`), (current) => {
    conflict = false; missing = false;
    if (current === null && expectedRevision > 0) { missing = true; return null; }
    const me = current || {};
    const rev = Number((me.revision || {})[qid] || 0);
    if (rev !== expectedRevision) { conflict = true; return undefined; }
    return {
      ...me,
      name: me.name || name || '',
      joinedAt: me.joinedAt || Date.now(),
      answers: { ...(me.answers || {}), [qid]: json },
      complete: { ...(me.complete || {}), [qid]: !!complete },
      revision: { ...(me.revision || {}), [qid]: rev + 1 },
      updated: { ...(me.updated || {}), [qid]: Date.now() },
    };
  }, TX_OPTS);
  return { result, conflict, missing };
}

export async function savePersonAnswer(code, gid, pid, qid, answerObject, expectedRevision, complete, name) {
  return withAuthRetry(async () => {
    if (!pid) throw Error('找不到你的姓名紀錄，請按「更正」重新加入。');
    const [exSnap, groupSnap] = await Promise.all([
      get(courseRef(code, 'exercisesJson')),
      get(courseRef(code, `groups/${gid}/name`)),
    ]);
    const list = parseExercises(exSnap.exists() ? exSnap.val() : '');
    if (!list.some((exDef) => exDef.qid === qid)) {
      throw Error('這一題已被講師刪除，無法儲存。請先複製保留畫面上的文字，再重新載入頁面。');
    }
    if (!groupSnap.exists()) throw Error('此組已被講師刪除或課程已重置，請重新加入。');
    const json = JSON.stringify(answerObject);
    let { result, conflict, missing } = await savePersonOnce(code, gid, pid, qid, json, expectedRevision, complete, name);
    if (missing) {
      const snap = await get(courseRef(code, `groups/${gid}/name`));
      if (!snap.exists()) throw Error('此組已被講師刪除或課程已重置，請重新加入。');
      ({ result, conflict, missing } = await savePersonOnce(code, gid, pid, qid, json, expectedRevision, complete, name));
      if (missing) throw Error('此組已被講師刪除或課程已重置，請重新加入。');
    }
    if (conflict) throw Error('你的答案已在另一台裝置更新或由講師清除。請先複製保留畫面上的文字，再按「重新載入本題」。');
    if (!result.committed) throw Error('儲存未完成，請再試一次。');
    const saved = result.snapshot.val() || {};
    return Number(((saved.revision || {})[qid]) || 0);
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// 4.4 題目編輯、封存與還原（功能二）
//
// 三個動作的語意（規劃文件第三節的表格）：
//   刪除題目：直接刪，不封存，不可逆（見 deleteExercise）。
//   修改題目：封存原題 → 以原題內容複製出一題新的 → 講師編輯新題。取消即等同沒發生。
//   還原題目：只適用於「因修改而封存」的題目；還原後即為一般題目，可再修改，可循環。
//
// 為什麼這裡一律用「整個課程節點的 transaction」而不是 multi-path update：
// 這些動作同時動到 exercisesJson、locks 與各組的 answers/archives，
// 任何一段沒跟上就會留下孤兒資料（例如封存了原題卻沒複製出新題）。
// 這些是講師偶爾才做一次的動作，用整份讀寫換原子性划算。
// ──────────────────────────────────────────────────────────────────────────────

/** 還原題目時加在標題後面的註記。講師要能一眼分辨「原版」與「修改版」。 */
export const RESTORED_SUFFIX = '（修改前版本）';

/** 加上還原註記；已經有註記就原樣回傳（冪等：還原兩次不會疊兩層） */
export function restoredTitle(title) {
  const base = String(title ?? '').trim();
  if (base.endsWith(RESTORED_SUFFIX)) return base;
  const room = 200 - RESTORED_SUFFIX.length; // schema.js 的 title 上限是 200 字
  return (base.length > room ? base.slice(0, room).trimEnd() : base) + RESTORED_SUFFIX;
}

/**
 * 這場課程裡是否已經有任何一筆答案（含封存題的答案與封存紀錄）。
 * 匯入題目的停用條件——理由見 teacher.js 匯入按鈕旁的說明。
 */
export function courseHasAnswers(courseData) {
  const holderHas = (h) => Object.keys((h && h.archives) || {}).length > 0
    || Object.values((h && h.answers) || {}).some((a) => answerHasContent(a));
  return Object.values((courseData && courseData.groups) || {})
    .some((g) => holderHas(g) || Object.values(g.people || {}).some(holderHas));
}

/**
 * 整個課程節點的 transaction 包裝，與 groupsTransaction 同一套規矩：
 * RTDB 第一次呼叫回呼可能給 null（本機尚無快取），中止後再向伺服器確認一次才回報結果。
 * apply(current) 回傳 { value } 表示要寫入，回傳其他東西表示中止（原因由呼叫端判讀）。
 */
async function courseTransaction(code, apply) {
  let outcome = { missingCourse: true };
  const result = await runTransaction(courseRef(code), (current) => {
    if (current === null) { outcome = { missingCourse: true }; return null; } // 不中止（見 groupsTransaction 上方說明）
    outcome = apply(current) || {};
    return Object.prototype.hasOwnProperty.call(outcome, 'value') ? outcome.value : undefined;
  }, TX_OPTS);
  if (outcome.missingCourse) return { missingCourse: true, committed: false };
  return { ...outcome, committed: !!(result && result.committed) };
}

const ACTIVE = (all) => all.filter((exDef) => exDef.status === 'active');

/** 產生一個不與現有題目相撞的 qid */
function freshQid(all) {
  let qid = randomId(8);
  while (all.some((exDef) => exDef.qid === qid)) qid = randomId(8);
  return qid;
}

/** 題目身分與狀態欄位（編輯只換內容，這些一律沿用資料庫裡的那一份，不接受畫面送上來的值） */
const IDENTITY_KEYS = ['qid', 'rev', 'status', 'archiveReason', 'replacedBy', 'archivedFrom', 'restoredNote'];

function withIdentity(content, stored, rev) {
  const out = { ...content, qid: stored.qid, rev };
  IDENTITY_KEYS.forEach((k) => {
    if (k === 'qid' || k === 'rev') return;
    if (stored[k] !== undefined) out[k] = stored[k];
  });
  return out;
}

function writeExercises(current, all, extra = {}) {
  return { ...current, exercisesJson: JSON.stringify(all.map(stripRuntimeFields)), ...extra };
}

/**
 * 存檔單一題目（樂觀鎖）。
 *
 * 題目**不上鎖**，改用 rev 比對：所有講師共用同一組代碼與密碼，系統無法分辨
 * 「兩位講師」與「同一人的兩台裝置」，上鎖只會讓講師被自己的另一台裝置擋住。
 * content 是 validateExercise 的輸出（完整內容），身分欄位一律沿用資料庫那一份：
 * 用整份取代而不是淺層合併，講師在編輯器裡刪掉 goal／notice 才真的刪得掉。
 */
export async function saveExercise(code, qid, content, expectedRev) {
  await authReady;
  await migrateCourseIfNeeded(code); // 改寫 exercisesJson 之前先升級，否則舊的數字 key 會失去退回來源
  const outcome = await courseTransaction(code, (current) => {
    const all = parseExercises(current.exercisesJson);
    const i = all.findIndex((exDef) => exDef.qid === qid);
    if (i < 0) return { missing: true };
    const stored = all[i];
    if ((Number(stored.rev) || 0) !== (Number(expectedRev) || 0)) return { conflict: true };
    const next = all.slice();
    next[i] = withIdentity(content, stored, (Number(stored.rev) || 0) + 1);
    return { value: writeExercises(current, next), rev: (Number(stored.rev) || 0) + 1 };
  });
  if (outcome.missingCourse) throw Error('這個課程已被刪除。');
  if (outcome.missing) throw Error('這一題已不存在，可能已被其他裝置刪除。請先複製保留畫面上的文字，再重新載入頁面。');
  if (outcome.conflict) throw Error('這一題已在其他裝置修改過。請先複製保留畫面上的文字，再重新載入頁面，確認目前內容後重做一次。');
  if (!outcome.committed) throw Error('題目儲存未完成，請再試一次。');
  return outcome.rev;
}

/**
 * 新增一題。空白題目也走同一個編輯器，所以這裡只負責寫入，內容由呼叫端驗證過再送進來。
 * 預設 locks[qid] = true（未開放）：新題不應該一存檔就出現在學員畫面上。
 */
export async function addExercise(code, content) {
  await authReady;
  await migrateCourseIfNeeded(code);
  let created = '';
  const outcome = await courseTransaction(code, (current) => {
    const all = parseExercises(current.exercisesJson);
    if (ACTIVE(all).length >= MAX_EXERCISES) return { full: true };
    created = freshQid(all);
    const next = [...all, {
      ...content, qid: created, rev: 0, status: 'active',
    }];
    return { value: writeExercises(current, next, { locks: { ...(current.locks || {}), [created]: true } }) };
  });
  if (outcome.missingCourse) throw Error('這個課程已被刪除。');
  if (outcome.full) throw Error(`練習數量已達上限 ${MAX_EXERCISES} 題，無法再新增。請先刪除不需要的練習（含已封存的舊版本）。`);
  if (!outcome.committed) throw Error('新增題目未完成，請再試一次。');
  return created;
}

/**
 * 修改題目的第一步：封存原題、複製出一題新的。
 *
 * - 原題：status='archived'、archiveReason='edit'、replacedBy=新題 qid。答案原地保留，不搬動。
 * - 新題：內容與原題相同，qid 新、rev 0、archivedFrom=原題 qid，預設未開放。
 * - 新題插在原題後面：原題轉為封存後不佔題號，新題正好接下原題的「練習幾」。
 * - 各組在原題有內容的答案，**複製**一份到該組的 archives（qid 指向新題），
 *   學員在新題上就看得到入口、可以複製回來。複製而不是搬移：原題的答案要留著，還原才拿得回去。
 */
export async function archiveForEdit(code, qid) {
  await authReady;
  await migrateCourseIfNeeded(code);
  let newQid = '';
  const outcome = await courseTransaction(code, (current) => {
    const all = parseExercises(current.exercisesJson);
    const i = all.findIndex((exDef) => exDef.qid === qid);
    if (i < 0) return { missing: true };
    const original = all[i];
    if (original.status !== 'active') return { notActive: true };
    newQid = freshQid(all);

    const archived = {
      ...original, status: 'archived', archiveReason: 'edit', replacedBy: newQid,
    };
    const copy = {
      ...original, qid: newQid, rev: 0, status: 'active', archivedFrom: qid,
    };
    delete copy.archiveReason;
    delete copy.replacedBy;
    delete copy.restoredNote; // 新題是修改版，不該帶著原題的「還原」註記旗標
    const next = all.slice();
    next[i] = archived;
    next.splice(i + 1, 0, copy);

    const now = Date.now();
    const label = `修改前的作答｜${original.title || ''}`;
    const groups = { ...(current.groups || {}) };
    // 個人題的答案掛在每個人身上，封存也就存進那個人自己的 archives（只有本人看得到）。
    Object.keys(groups).forEach((gid) => {
      groups[gid] = mapHolders(groups[gid], (h) => {
        const raw = (h.answers || {})[qid];
        if (!answerHasContent(raw)) return h; // 沒填過的組（人）不必產生一份空白封存
        return {
          ...h,
          archives: {
            ...(h.archives || {}),
            [randomId(8)]: {
              label, savedAt: now, qid: newQid, sourceQid: qid, json: typeof raw === 'string' ? raw : JSON.stringify(raw ?? {}),
            },
          },
        };
      });
    });

    const extra = { locks: { ...(current.locks || {}), [newQid]: true } };
    if (Object.keys(groups).length) extra.groups = groups;
    return { value: writeExercises(current, next, extra), newQid };
  });
  if (outcome.missingCourse) throw Error('這個課程已被刪除。');
  if (outcome.missing) throw Error('這一題已不存在，可能已被其他裝置刪除。請重新載入頁面。');
  if (outcome.notActive) throw Error('這一題目前是封存狀態，請先還原再修改。');
  if (!outcome.committed) throw Error('準備修改未完成，請再試一次。');
  return outcome.newQid || newQid;
}

/**
 * 取消修改：必須真的等同沒發生。
 * 解除原題封存、刪掉新題（連同新題上的 locks、任何答案，以及剛剛為它產生的封存紀錄）。
 * 原題**已經**被別的裝置刪掉時不當作失敗：新題還是要收乾淨，否則留下的是最難察覺的孤兒資料。
 */
export async function cancelEdit(code, newQid) {
  await authReady;
  let imageGids = [];
  const outcome = await courseTransaction(code, (current) => {
    const all = parseExercises(current.exercisesJson);
    const i = all.findIndex((exDef) => exDef.qid === newQid);
    if (i < 0) return { missing: true };
    const origQid = all[i].archivedFrom || '';
    const next = all.slice();
    next.splice(i, 1);
    const j = next.findIndex((exDef) => exDef.qid === origQid);
    let orphaned = true;
    if (j >= 0) {
      const restored = { ...next[j], status: 'active' };
      delete restored.archiveReason;
      delete restored.replacedBy;
      next[j] = restored;
      orphaned = false;
    }

    const locks = { ...(current.locks || {}) };
    delete locks[newQid];
    const groups = { ...(current.groups || {}) };
    Object.keys(groups).forEach((gid) => {
      // 只刪「這一次修改」為新題產生的那些封存，別的封存（例如合併小組留下的）不動。
      groups[gid] = mapHolders(groups[gid], (h) => dropQidFrom(h, newQid,
        (rec) => rec && rec.qid === newQid && rec.sourceQid === origQid));
    });

    imageGids = Object.keys(groups);
    const extra = { locks: Object.keys(locks).length ? locks : null };
    if (Object.keys(groups).length) extra.groups = groups;
    return { value: writeExercises(current, next, extra), orphaned };
  });
  if (outcome.missingCourse) throw Error('這個課程已被刪除。');
  if (outcome.missing) throw Error('要取消的這一題已不存在，可能已被其他裝置處理過。請重新載入頁面確認。');
  if (!outcome.committed) throw Error('取消修改未完成，請再試一次。');
  // 新題被刪掉了，它底下若有圖片（理論上新題是關閉的、不會有人上傳）也一併清，不留孤兒。
  await deleteImagesForQuestion(code, newQid, { gids: imageGids }).catch(() => {});
  return { orphaned: !!outcome.orphaned };
}

/**
 * 還原「因修改而封存」的題目。
 * 還原後預設**關閉**（locks=true）：課程裡會同時存在原版與修改版，
 * 直接開放只會讓學員在一個即將被刪掉的題目上白做工。
 * 標題加註記讓講師分辨兩者；rev 進位，讓還停在舊畫面的裝置存檔時撞到樂觀鎖。
 */
export async function restoreExercise(code, qid) {
  await authReady;
  await migrateCourseIfNeeded(code);
  const outcome = await courseTransaction(code, (current) => {
    const all = parseExercises(current.exercisesJson);
    const i = all.findIndex((exDef) => exDef.qid === qid);
    if (i < 0) return { missing: true };
    const target = all[i];
    if (target.status !== 'archived') return { notArchived: true };
    // 'edit'：修改題目時封存的原題；'import'：用 JSON 更新題目時，檔案裡沒有對應到而封存的題目
    if (target.archiveReason !== 'edit' && target.archiveReason !== 'import') return { notEditArchive: true };
    if (ACTIVE(all).length >= MAX_EXERCISES) return { full: true };
    const next = all.slice();
    const restored = {
      ...target,
      status: 'active',
      rev: (Number(target.rev) || 0) + 1,
      restoredNote: true,
      title: restoredTitle(target.title),
    };
    delete restored.archiveReason;
    delete restored.replacedBy;
    next[i] = restored;
    return { value: writeExercises(current, next, { locks: { ...(current.locks || {}), [qid]: true } }), title: restored.title };
  });
  if (outcome.missingCourse) throw Error('這個課程已被刪除。');
  if (outcome.missing) throw Error('這一題已不存在，可能已被其他裝置刪除。');
  if (outcome.notArchived) throw Error('這一題目前不是封存狀態，不需要還原。');
  if (outcome.notEditArchive) throw Error('只有「因修改而封存」的題目可以還原。');
  if (outcome.full) throw Error(`練習數量已達上限 ${MAX_EXERCISES} 題，無法再還原。請先刪除不需要的練習。`);
  if (!outcome.committed) throw Error('還原未完成，請再試一次。');
  return outcome.title;
}

// ──────────────────────────────────────────────────────────────────────────────
// 4.5 用 JSON 更新題目、保留答案（課程已有答案時的匯入路徑）
// ──────────────────────────────────────────────────────────────────────────────
/*
 * 為什麼可以安全地做：答案以「題目 qid ＋ 欄位 key」存放。只要更新後的題目沿用原本的 qid，
 * 欄位 key 沒變的答案就原封不動地接上新題目——這一步完全不改寫任何答案。
 *
 * 會受影響的只有「被移除或型別／選項改變的欄位」：答案 JSON 裡還留著舊值，但畫面不再顯示，
 * 而且該組下次在這一題按儲存時，舊值會被清掉（儲存只保留現有欄位）。
 * 所以在更新的同一個 transaction 裡，替「在這些欄位填過內容」的組別把整份舊答案存成一筆封存紀錄
 * （與合併小組、修改題目共用同一個 archives 節點）：該組自己看得到、可複製，不進匯出檔。
 *
 * 對應規則：依順序對應——檔案第 i 題 ↔ 目前第 i 個（未封存的）練習，沿用它的 qid。
 * 檔案自帶 qid 且對得上現有題目時，以檔案的 qid 為準。
 * 檔案比現有題目多：多出來的是新題，預設關閉。
 * 檔案比現有題目少：沒對應到的現有題目改為封存（archiveReason 'import'），答案保留、可還原，不會被刪除。
 */
const FIELD_SHAPE = (f) => JSON.stringify({
  type: f.type,
  options: f.type === 'checkbox' || f.type === 'radio' ? (f.options || []) : undefined,
  columns: f.type === 'table' ? (f.columns || []).map((c) => [c.key, c.type || 'text']) : undefined,
});

function fieldValueHasContent(v) {
  if (v == null) return false;
  if (Array.isArray(v)) {
    return v.some((item) => (item && typeof item === 'object'
      ? Object.values(item).some((cell) => String(cell ?? '').trim())
      : String(item ?? '').trim()));
  }
  return !!String(v).trim();
}

const CONTENT_KEYS = ['title', 'time', 'goal', 'notice', 'reference', 'fields'];
const sameContent = (a, b) => JSON.stringify(CONTENT_KEYS.map((k) => a[k] ?? null))
  === JSON.stringify(CONTENT_KEYS.map((k) => b[k] ?? null));

/**
 * 純計算：給講師預覽用，也在 transaction 內以伺服器當下資料再算一次。
 * course 是 normalizeCourse() 的結果；incoming 是 validateExercisesPayload() 的輸出。
 * 回傳 { rows, archivedRows, exercises, snapshots }：
 *   rows[i] = { kind:'update'|'new', qid, title, oldTitle, unchanged, groupsWithAnswers,
 *               affected:[{ key, label, why:'removed'|'changed', groups:[gid] }] }
 *   archivedRows = 要改為封存的現有題目 [{ qid, title, groupsWithAnswers }]
 *   snapshots = [{ gid, qid }] 需要替哪一組的哪一題存一份更新前的答案
 */
export function planExerciseUpdate(course, incoming) {
  const active = course.exercises;
  const activeQids = new Set(active.map((e) => e.qid));
  const claimed = new Set();
  // 檔案自帶、且對得上現有題目的 qid 先佔位，剩下的再依順序對應
  incoming.forEach((ex) => { if (ex.carriedQid && activeQids.has(ex.qid)) claimed.add(ex.qid); });
  const groups = Object.entries(course.groups || {});
  const answeredGroups = (qid) => groups.filter(([, g]) => {
    const a = (g.answers || {})[qid] || {};
    return Object.values(a).some(fieldValueHasContent);
  }).map(([gid]) => gid);

  const rows = [];
  const exercises = [];
  const snapshots = [];
  incoming.forEach((ex, i) => {
    let old = null;
    if (ex.carriedQid && activeQids.has(ex.qid)) old = course.byQid[ex.qid];
    else if (active[i] && !claimed.has(active[i].qid)) { old = active[i]; claimed.add(old.qid); }
    if (!old) {
      // 新題：避免與任何既有 qid（含封存題）撞號
      let qid = ex.qid;
      while (course.byQid[qid] || exercises.some((e) => e.qid === qid)) qid = randomId(8);
      exercises.push({ ...ex, qid, rev: 0, status: 'active', isNew: true });
      rows.push({ kind: 'new', qid, title: ex.title, affected: [], groupsWithAnswers: 0 });
      return;
    }
    const oldFields = Object.fromEntries((old.fields || []).map((f) => [f.key, f]));
    const newFields = Object.fromEntries((ex.fields || []).map((f) => [f.key, f]));
    const affected = [];
    Object.values(oldFields).forEach((f) => {
      const nf = newFields[f.key];
      const why = !nf ? 'removed' : (FIELD_SHAPE(nf) !== FIELD_SHAPE(f) ? 'changed' : '');
      if (!why) return;
      const hit = groups.filter(([, g]) => fieldValueHasContent(((g.answers || {})[old.qid] || {})[f.key]))
        .map(([gid]) => gid);
      affected.push({ key: f.key, label: f.label, why, groups: hit });
    });
    const snapGids = new Set(affected.flatMap((a) => a.groups));
    snapGids.forEach((gid) => snapshots.push({ gid, qid: old.qid }));
    exercises.push({ ...ex, qid: old.qid });
    rows.push({
      kind: 'update',
      qid: old.qid,
      title: ex.title,
      oldTitle: old.title,
      unchanged: sameContent(ex, old),
      groupsWithAnswers: answeredGroups(old.qid).length,
      affected,
    });
  });
  const archivedRows = active.filter((e) => !claimed.has(e.qid))
    .map((e) => ({ qid: e.qid, title: e.title, groupsWithAnswers: answeredGroups(e.qid).length }));
  return { rows, archivedRows, exercises, snapshots };
}

/**
 * 寫入。baseJson 是講師看預覽當下的 exercisesJson：若伺服器上已經不同（別台裝置剛改過題目），
 * 就中止並請講師重新匯入一次，避免依過期的預覽做決定（樂觀鎖，與單題編輯同一套規矩）。
 */
export async function updateExercisesKeepAnswers(code, incoming, baseJson) {
  await authReady;
  await migrateCourseIfNeeded(code);
  const stamp = Date.now();
  const label = `題目更新前的答案（${new Date(stamp).toLocaleString('zh-TW')}）`;
  let summary = null;
  const outcome = await courseTransaction(code, (current) => {
    if ((current.exercisesJson || '') !== (baseJson || '')) return { conflict: true };
    const course = normalizeCourse(current);
    const plan = planExerciseUpdate(course, incoming);
    const all = parseExercises(current.exercisesJson);
    const byQid = Object.fromEntries(all.map((e) => [e.qid, e]));
    const locks = { ...(current.locks || {}) };

    const mapped = plan.exercises.map((ex) => {
      const { isNew, carriedQid, ...content } = ex;
      if (isNew) { locks[content.qid] = true; return { ...content, rev: 0, status: 'active' }; }
      const stored = byQid[content.qid];
      return withIdentity(content, stored, (Number(stored.rev) || 0) + 1);
    });
    const archiveSet = new Set(plan.archivedRows.map((r) => r.qid));
    const keptQids = new Set(mapped.map((e) => e.qid));
    const rest = all.filter((e) => !keptQids.has(e.qid)).map((e) => (archiveSet.has(e.qid)
      ? { ...e, status: 'archived', archiveReason: 'import', rev: (Number(e.rev) || 0) + 1 }
      : e));

    const groupsNext = { ...(current.groups || {}) };
    // 個人題：有欄位被移除或改題型的題目，組裡每個有填的人各存一份自己的快照
    const personQids = new Set(plan.rows.filter((r) => r.kind === 'update' && r.affected.length).map((r) => r.qid));
    Object.keys(groupsNext).forEach((gid) => {
      const g = groupsNext[gid];
      if (!g || !g.people || !personQids.size) return;
      const people = { ...g.people };
      Object.keys(people).forEach((pid) => {
        const p = people[pid] || {};
        const add = {};
        personQids.forEach((qid) => {
          const raw = (p.answers || {})[qid];
          if (!answerHasContent(raw)) return;
          add[randomId(8)] = { label, savedAt: stamp, qid, json: typeof raw === 'string' ? raw : JSON.stringify(raw) };
        });
        if (Object.keys(add).length) people[pid] = { ...p, archives: { ...(p.archives || {}), ...add } };
      });
      groupsNext[gid] = { ...g, people };
    });
    plan.snapshots.forEach(({ gid, qid }) => {
      const g = groupsNext[gid];
      if (!g) return;
      const raw = (g.answers || {})[qid];
      if (raw == null) return;
      groupsNext[gid] = {
        ...g,
        archives: {
          ...(g.archives || {}),
          [randomId(8)]: { label, savedAt: stamp, qid, json: typeof raw === 'string' ? raw : JSON.stringify(raw) },
        },
      };
    });

    summary = plan;
    return {
      value: {
        ...writeExercises(current, [...mapped, ...rest], { locks }),
        ...(current.groups ? { groups: groupsNext } : {}),
      },
    };
  });
  if (outcome.missingCourse) throw Error('這個課程已被刪除。');
  if (outcome.conflict) throw Error('題目在你檢視預覽之後被其他裝置改過了。為了避免依過期的預覽更新，這次沒有寫入任何東西；請再匯入一次，確認新的預覽後再更新。');
  if (!outcome.committed) throw Error('題目更新未完成，請再試一次。');
  return summary;
}
