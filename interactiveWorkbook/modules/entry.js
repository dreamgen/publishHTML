import { S } from './state.js';
import { shell } from './ui.js';
import {
  LS, loadJSON, saveJSON, rememberCourse, forgetCourse, deviceId,
} from './storage.js';
import {
  listGroups, joinGroup, verifyTeacher, createCourse,
} from './data.js';
import { normalizeGroupName, personKey } from './schema.js';
import { onValue, courseRef } from './firebase.js';
import { startSession, urlCode, urlGroup } from './session.js';
import { notify, CODE_LENGTH, E } from './util.js';
import { downloadTemplate } from './teacher.js';

// ──────────────────────────────────────────────────────────────────────────────
// 6. 入口畫面（學員 / 講師）
// ──────────────────────────────────────────────────────────────────────────────
export function renderEntry(view = 'student', prefill = {}) {
  document.querySelector('#jump-fab')?.remove(); // 學員的「前往講師的題目」浮動按鈕
  S.session = null; S.course = null;
  if (view === 'student') return renderStudentEntry(prefill);
  return renderTeacherEntry(prefill);
}

/**
 * 入口畫面的即時訂閱（等待講師建立小組時用）。
 * 這裡還沒有 session，所以不能借用 S.unwatch；用模組內的變數自己管，
 * 每次重畫入口畫面都先取消，避免留下背景訂閱。
 */
let entryWatch = null;
function stopEntryWatch() {
  if (entryWatch) { entryWatch(); entryWatch = null; }
}

/**
 * 等待畫面：課程不允許學員自訂組名、而講師又還沒建立任何小組。
 * 沿用「尚未匯入題目」的等待畫面樣式，並以 onValue 即時更新——
 * 講師一建立組別，學員的畫面就會自己接上，不必請全班重新整理。
 */
export function renderJoinWaiting(code, courseName) {
  stopEntryWatch();
  shell(`<div class="login"><section class="card waiting">
      <div class="eyebrow">尚未建立小組</div>
      <h1>講師尚未建立小組，請稍候</h1>
      <p>這場課程的組別由講師預先建立。講師一建立組別，這個畫面就會自己更新，你不需要重新整理。</p>
      <p class="muted">課程：${E(courseName || '')}　加入代碼：${E(code)}</p>
      <div class="toolbar"><button id="waiting-back" class="link">← 回上一步，改用其他加入代碼</button></div>
    </section></div>`, { subtitle: courseName || '線上小組練習' });
  document.querySelector('#waiting-back').onclick = () => {
    stopEntryWatch();
    renderStudentEntry({ code, skipLookup: true });
  };
  entryWatch = onValue(courseRef(code), (snap) => {
    const raw = snap.exists() ? snap.val() : null;
    if (!raw) {
      stopEntryWatch();
      notify('這個課程已被刪除，請向講師確認加入代碼。');
      renderStudentEntry({ code, skipLookup: true });
      return;
    }
    const hasGroups = Object.keys(raw.groups || {}).length > 0;
    const allowNames = raw.allowStudentGroupNames !== false;
    if (!hasGroups && !allowNames) return; // 還是沒有組別，繼續等
    stopEntryWatch();
    renderStudentEntry({ code, autoNext: true });
  }, (err) => {
    notify('連線中斷：' + err.message);
  });
}

/**
 * 學員加入：一個畫面只做一件事，三步進場。
 *   1. 代碼：輸入六碼（或掃 QR 帶入），打完自動查課程；這台手機加入過就直接給「回到我的小組」。
 *   2. 小組：大卡片列出每一組與組員，點選；允許自訂組名時可以新增。
 *   3. 姓名：填姓名，確認內容直接寫在頁面上（不再跳確認視窗）；組裡已有同名的人時先問清楚。
 * 講師還沒建立任何小組（且不允許自訂）時，停在等待畫面，即時接上。
 */
const STEP_LABEL = { code: 1, group: 2, name: 3 };

function stepHead(step, courseName, backLabel, quick = false) {
  const n = quick ? 3 : STEP_LABEL[step];
  return `<div class="join-head">
      <div class="join-head-row">${backLabel ? `<button type="button" class="link join-back" id="join-back">← ${E(backLabel)}</button>` : '<span></span>'}<span class="join-step">${quick ? '掃小組 QR・只差姓名' : `步驟 ${n} / 3`}</span></div>
      ${courseName ? `<div class="join-course">${E(courseName)}</div>` : ''}
      <div class="join-progress" aria-hidden="true">${[1, 2, 3].map((i) => `<i class="${i <= n ? 'is-on' : ''}"></i>`).join('')}</div>
    </div>`;
}

/** 這台手機上次加入的紀錄（LS.LAST）；舊版只存 code／group／name，新版多存 gid 與時間 */
function lastJoin() {
  const last = loadJSON(LS.LAST, {}) || {};
  return (last && typeof last === 'object') ? last : {};
}

function rememberJoin(record) {
  saveJSON(LS.LAST, { ...record, at: Date.now() });
}

async function finishJoin(code, target, author, info, displayGroup) {
  const { gid, pid, name } = await joinGroup(code, target, author, { device: deviceId() });
  rememberJoin({
    code, group: displayGroup, name: author, gid, courseName: name || (info && info.courseName) || '',
  });
  startSession({
    role: 'student', code, gid, pid, courseName: name, author,
  });
}

// 小組 QR 只在第一次進入畫面時用一次：學員之後離開課程、回到入口，就照一般三步走。
let groupLinkUsed = false;

export function renderStudentEntry(prefill = {}) {
  stopEntryWatch();
  const last = lastJoin();
  const groupLink = (!groupLinkUsed && urlCode && urlGroup && !prefill.code) ? urlGroup : '';
  groupLinkUsed = true;
  const state = {
    step: 'code',
    code: prefill.code || urlCode || last.code || '',
    info: null, // listGroups() 的結果
    choice: null, // { gid } 或 { name }
    newGroup: false,
    newGroupName: '',
    filter: '',
    name: last.name || '',
    sameNameOk: false,
    viaGroupQR: false, // 由小組 QR 直接帶到填姓名
  };

  const groupsOf = () => (state.info ? state.info.groups : []);
  const chosenGroup = () => (state.choice && state.choice.gid ? groupsOf().find((g) => g.gid === state.choice.gid) : null);
  const chosenName = () => (state.choice ? (state.choice.gid ? (chosenGroup() || {}).name || '' : state.choice.name) : '');

  // ── 步驟 1：代碼 ─────────────────────────────────────────────────────────
  function renderCode(message = '') {
    const resume = last.code && last.gid && last.name && last.group;
    shell(`<div class="login join">
        ${stepHead('code', '', '')}
        <div class="eyebrow">互動題本 · 線上小組練習</div>
        <h1>輸入加入代碼</h1>
        ${resume ? `<section class="join-resume card">
          <div class="join-resume-label">這台手機上次的紀錄</div>
          <b class="join-resume-course">${E(last.courseName || `加入代碼 ${last.code}`)}</b>
          <span class="muted">${E(last.group)}・${E(last.name)}${last.at ? `・${E(new Date(last.at).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}` : ''}</span>
          <button type="button" class="primary" id="join-resume">回到我的小組 →</button>
        </section>
        <div class="join-or"><span>或加入其他課程</span></div>` : ''}
        <form id="join-form" class="card join-code-card" novalidate>
          <label for="in-code">輸入講師給的六碼代碼</label>
          <input id="in-code" class="code-input join-code-input" required maxlength="6" autocapitalize="characters" autocomplete="off" spellcheck="false" inputmode="text" placeholder="ABC234" value="${E(state.code)}">
          <p class="muted">不分大小寫；代碼不會出現 0、O、1、I。用手機相機掃講師投影的 QR Code，會自動帶入。</p>
          <p id="course-hint" class="join-hint" role="status">${message ? E(message) : ''}</p>
          <button class="primary" type="submit" id="join-next" disabled>下一步：選小組</button>
        </form>
        <button id="switch-login" class="link">我是講師 →</button>
      </div>`, { subtitle: '線上小組練習' });
    const input = document.querySelector('#in-code');
    const hint = document.querySelector('#course-hint');
    const next = document.querySelector('#join-next');
    const paintFound = () => {
      const info = state.info;
      if (!info || info.code !== state.code) { next.disabled = true; return; }
      hint.className = 'join-hint is-found';
      hint.innerHTML = `<b>找到課程</b><span>${E(info.courseName)}${info.groups.length ? `・${info.groups.length} 組` : ''}</span>`;
      next.disabled = false;
    };
    let seq = 0;
    const lookup = async () => {
      const value = input.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (input.value !== value) input.value = value;
      state.code = value;
      if (value.length !== CODE_LENGTH) {
        state.info = null;
        hint.className = 'join-hint';
        hint.textContent = value ? `還差 ${CODE_LENGTH - value.length} 碼` : '';
        next.disabled = true;
        return;
      }
      if (state.info && state.info.code === value) { paintFound(); return; }
      const mine = ++seq;
      hint.className = 'join-hint';
      hint.textContent = '查詢中…';
      try {
        const info = await listGroups(value);
        if (mine !== seq) return;
        if (!info) {
          state.info = null;
          hint.className = 'join-hint is-error';
          hint.textContent = '找不到這個代碼，請再確認一次。';
          next.disabled = true;
          return;
        }
        state.info = { code: value, ...info };
        paintFound();
        // 掃的是某一桌的小組 QR：組別還在就直接填姓名；被刪除或合併了就退回選小組
        if (groupLink && value === urlCode && !state.viaGroupQR && !state.groupLinkTried) {
          state.groupLinkTried = true;
          const hit = info.groups.find((g) => g.gid === groupLink);
          if (hit) {
            state.choice = { gid: hit.gid };
            state.viaGroupQR = true;
            state.step = 'name';
            renderName();
            return;
          }
          notify('這張 QR Code 的小組已經不在了（可能被講師改組或合併），請從清單選你的小組。');
          goGroup();
          return;
        }
        // 從等待畫面接回來的：代碼早就確認過了，直接到選小組
        if (prefill.autoNext) { prefill.autoNext = false; goGroup(); }
      } catch (e) {
        if (mine !== seq) return;
        hint.className = 'join-hint is-error';
        hint.textContent = '查詢失敗：' + e.message;
      }
    };
    input.addEventListener('input', lookup);
    input.addEventListener('change', lookup);
    if (state.code.length === CODE_LENGTH) lookup();
    document.querySelector('#switch-login').onclick = () => renderEntry('teacher');
    document.querySelector('#join-form').onsubmit = async (e) => {
      e.preventDefault();
      if (!state.info || state.info.code !== state.code) { await lookup(); if (!state.info) return; }
      goGroup();
    };
    const resumeBtn = document.querySelector('#join-resume');
    if (resumeBtn) {
      resumeBtn.onclick = async () => {
        if (S.busy) return;
        S.busy = true;
        resumeBtn.disabled = true;
        try {
          await finishJoin(last.code, { gid: last.gid }, last.name, null, last.group);
        } catch (err) {
          notify(`${err.message} 請重新選擇小組。`);
          state.code = last.code;
          resumeBtn.disabled = false;
          renderCode();
        } finally { S.busy = false; }
      };
    }
  }

  // ── 步驟 2：小組 ─────────────────────────────────────────────────────────
  function goGroup() {
    const info = state.info;
    if (!info.allowStudentGroupNames && !info.groups.length) {
      renderJoinWaiting(state.code, info.courseName);
      return;
    }
    // 上次在這門課的小組還在，就先幫忙選起來
    if (!state.choice && last.code === state.code) {
      const hit = info.groups.find((g) => g.gid === last.gid)
        || info.groups.find((g) => g.nameKey === normalizeGroupName(last.group || ''));
      if (hit) state.choice = { gid: hit.gid };
    }
    state.step = 'group';
    renderGroup();
  }

  function groupCards() {
    const q = normalizeGroupName(state.filter);
    const list = groupsOf().filter((g) => !q || g.nameKey.includes(q)
      || (g.members || []).some((m) => normalizeGroupName(m.name).includes(q)));
    if (!list.length) {
      return `<p class="muted join-empty">${groupsOf().length ? '找不到符合的組別或組員。' : '目前還沒有任何小組。'}</p>`;
    }
    return list.map((g) => {
      const on = state.choice && state.choice.gid === g.gid;
      const names = (g.members || []).map((m) => m.name);
      return `<button type="button" class="join-group${on ? ' is-on' : ''}" data-pick-group="${E(g.gid)}" aria-pressed="${on}">
          <span class="join-group-top"><b>${E(g.name)}</b>${names.length ? `<span class="join-group-n">${names.length} 人</span>` : ''}</span>
          <span class="join-group-members">${names.length ? E(names.join('、')) : '還沒有人'}</span>
        </button>`;
    }).join('');
  }

  function renderGroup() {
    const info = state.info;
    const many = info.groups.length > 8;
    const canNew = info.allowStudentGroupNames;
    shell(`<div class="login join">
        ${stepHead('group', info.courseName, '換代碼')}
        <h1>你坐哪一組？</h1>
        <p class="join-sub">看桌上的組牌，或問旁邊的人。點了也還能改。</p>
        ${many ? `<label class="sr-only" for="join-filter">搜尋組別或組員姓名</label><input id="join-filter" class="join-filter" type="search" placeholder="搜尋組別或組員姓名" value="${E(state.filter)}">` : ''}
        <div class="join-groups" id="join-groups">${groupCards()}</div>
        ${canNew ? `<div class="join-new${state.newGroup ? ' is-open' : ''}">
          ${state.newGroup ? `<label for="in-group">新的小組名稱</label>
            <input id="in-group" maxlength="100" placeholder="例如：第 ${info.groups.length + 1} 組" value="${E(state.newGroupName)}">
            <p class="muted">新增之後，其他組員也會在清單上看到這一組。</p>`
    : `<button type="button" class="join-new-btn" id="join-new">＋ ${info.groups.length ? '找不到？新增一個小組' : '新增一個小組'}</button>`}
        </div>` : '<p class="muted">找不到你們這一組時，請告訴講師。</p>'}
        <div class="join-actions"><button type="button" class="primary" id="join-next" disabled>下一步</button></div>
      </div>`, { subtitle: info.courseName || '線上小組練習' });
    const next = document.querySelector('#join-next');
    const paintNext = () => {
      const typed = state.newGroup ? state.newGroupName.trim() : '';
      if (state.newGroup && typed) {
        const hit = groupsOf().find((g) => g.nameKey === normalizeGroupName(typed));
        state.choice = hit ? { gid: hit.gid } : { name: typed };
      }
      const name = chosenName();
      next.disabled = !name;
      next.textContent = name ? `下一步：加入${name}` : '下一步';
    };
    const bindCards = () => {
      document.querySelectorAll('[data-pick-group]').forEach((b) => {
        b.onclick = () => {
          state.choice = { gid: b.dataset.pickGroup };
          state.newGroup = false;
          state.newGroupName = '';
          state.sameNameOk = false;
          renderGroup();
        };
      });
    };
    bindCards();
    const filter = document.querySelector('#join-filter');
    if (filter) {
      filter.addEventListener('input', () => {
        state.filter = filter.value;
        document.querySelector('#join-groups').innerHTML = groupCards();
        bindCards();
      });
    }
    const newBtn = document.querySelector('#join-new');
    if (newBtn) newBtn.onclick = () => { state.newGroup = true; state.choice = null; renderGroup(); document.querySelector('#in-group').focus(); };
    const newInput = document.querySelector('#in-group');
    if (newInput) newInput.addEventListener('input', () => { state.newGroupName = newInput.value; state.sameNameOk = false; paintNext(); });
    document.querySelector('#join-back').onclick = () => { state.step = 'code'; renderCode(); };
    next.onclick = () => { if (!next.disabled) { state.step = 'name'; renderName(); } };
    paintNext();
  }

  // ── 步驟 3：姓名與確認 ───────────────────────────────────────────────────
  function sameNameMember() {
    const g = chosenGroup();
    if (!g) return null;
    const key = personKey(state.name.trim());
    if (!key) return null;
    const hit = (g.members || []).find((m) => m.pid === key);
    // 同一台裝置之前用這個名字加入過：就是本人，不必問
    if (!hit || (hit.device && hit.device === deviceId())) return null;
    return hit;
  }

  function renderName() {
    const info = state.info;
    const g = chosenGroup();
    const groupName = chosenName();
    const members = g ? (g.members || []).map((m) => m.name) : [];
    shell(`<div class="login join">
        ${stepHead('name', info.courseName, state.viaGroupQR ? '不是這一組？' : '換小組', state.viaGroupQR)}
        ${state.viaGroupQR ? `<div class="join-quick-group"><span>你要加入</span><b>${E(groupName)}</b></div>` : ''}
        <h1>你的名字</h1>
        <form id="join-name-form" novalidate>
          <label for="in-name">姓名（講師和組員會看到）</label>
          <input id="in-name" class="join-name-input" required maxlength="100" autocomplete="name" placeholder="請寫全名" value="${E(state.name)}">
          <p class="muted">寫全名，同組有兩位同姓時比較好分辨。</p>
          <div id="same-name"></div>
          <section class="card join-confirm">
            <div class="join-confirm-label">請確認</div>
            <dl>
              <dt>課程</dt><dd>${E(info.courseName)}</dd>
              <dt>小組</dt><dd><b>${E(groupName)}</b>${state.choice && state.choice.name ? '（新增）' : ''}</dd>
              <dt>組員</dt><dd>${members.length ? E(members.join('、')) : '你是第一位'}</dd>
              <dt>你</dt><dd><b id="confirm-name">${E(state.name || '—')}</b></dd>
            </dl>
            ${info.hasPersonQuestions ? '<p class="join-modes"><b>小組題</b>全組共用一份答案；<b>個人題</b>每個人自己作答。進去之後每一題的頂端都會標出是哪一種。</p>' : '<p class="join-modes">同一組共用一份答案，你填的內容同組的人都看得到。</p>'}
          </section>
          <div class="join-actions"><button class="primary" type="submit" id="join-submit">加入${E(groupName)}，開始作答</button></div>
        </form>
      </div>`, { subtitle: info.courseName || '線上小組練習' });
    const input = document.querySelector('#in-name');
    const box = document.querySelector('#same-name');
    const submit = document.querySelector('#join-submit');
    const paint = () => {
      document.querySelector('#confirm-name').textContent = state.name.trim() || '—';
      const hit = state.sameNameOk ? null : sameNameMember();
      input.classList.toggle('is-warn', !!hit);
      box.innerHTML = hit ? `<section class="join-same" role="alert">
          <b>${E(groupName)}已經有一位「${E(hit.name)}」</b>
          <span>${hit.answered ? '他已經交過個人題的答案。' : '他之前用另一台裝置加入過。'}</span>
          <button type="button" class="primary" id="same-me"><b>是我，我換了手機</b><span>接回我之前的個人答案</span></button>
          <button type="button" id="same-other"><b>不是我，是另一位同名的人</b><span>請改名分辨，例如「${E(hit.name)}（台中）」</span></button>
          <p class="muted">小組題是全組共用，同名沒關係；但個人題是照名字存的，選錯了答案會混在一起。</p>
        </section>` : '';
      submit.disabled = !state.name.trim() || !!hit;
      const me = document.querySelector('#same-me');
      if (me) me.onclick = () => { state.sameNameOk = true; paint(); };
      const other = document.querySelector('#same-other');
      if (other) other.onclick = () => { input.focus(); input.select(); };
    };
    input.addEventListener('input', () => { state.name = input.value; state.sameNameOk = false; paint(); });
    document.querySelector('#join-back').onclick = () => { state.viaGroupQR = false; state.step = 'group'; renderGroup(); };
    document.querySelector('#join-name-form').onsubmit = async (e) => {
      e.preventDefault();
      if (S.busy || submit.disabled) return;
      const author = state.name.trim();
      if (!author) { notify('請填寫姓名。'); return; }
      S.busy = true;
      submit.disabled = true;
      try {
        // 送出當下再查一次：從打開畫面到按下送出之間，講師可能剛建立或刪除了組別。
        const fresh = await listGroups(state.code);
        if (!fresh) throw Error('找不到這個加入代碼，請確認講師提供的代碼。');
        state.info = { code: state.code, ...fresh };
        if (!fresh.allowStudentGroupNames && !fresh.groups.length) { renderJoinWaiting(state.code, fresh.courseName); return; }
        let target = state.choice;
        if (target && target.gid && !fresh.groups.some((x) => x.gid === target.gid)) {
          throw Error('這一組剛剛被講師刪除或合併了，請回上一步重新選擇。');
        }
        if (target && target.name) {
          const hit = fresh.groups.find((x) => x.nameKey === normalizeGroupName(target.name));
          if (hit) target = { gid: hit.gid };
          else if (!fresh.allowStudentGroupNames) throw Error('這場課程的組別由講師預先建立，請回上一步從清單中選擇。');
        }
        await finishJoin(state.code, target, author, fresh, chosenName());
      } catch (err) {
        notify(err.message);
        submit.disabled = false;
      } finally { S.busy = false; }
    };
    paint();
    if (!state.name) input.focus();
  }

  renderCode();
}

export function renderTeacherEntry(prefill = {}) {
  stopEntryWatch();
  const mine = loadJSON(LS.COURSES, []);
  const tab = prefill.tab || 'login';
  shell(`<div class="login">
      <div class="eyebrow">互動題本 · 講師控制台</div>
      <h1>開課與管理</h1>
      <div class="seg">
        <button id="tab-login" class="${tab === 'login' ? 'active' : ''}">登入既有課程</button>
        <button id="tab-create" class="${tab === 'create' ? 'active' : ''}">建立新課程</button>
      </div>
      ${tab === 'login' ? `
      <form id="teacher-form" class="card">
        <label for="in-code">加入代碼</label>
        <input id="in-code" class="code-input" required maxlength="6" autocapitalize="characters" autocomplete="off" placeholder="ABC123" value="${E(prefill.code || '')}">
        <label for="in-password">講師密碼</label>
        <input id="in-password" type="password" autocomplete="current-password" required>
        <button class="primary" type="submit">進入講師控制台</button>
      </form>
      ${mine.length ? `<div class="card"><h2>這台裝置開過的課程</h2><div class="course-list">${
        mine.map((c) => `<div class="course-item"><b>${E(c.name)}</b><span><code>${E(c.code)}</code> <button class="small" data-pick="${E(c.code)}">填入</button> <button class="small danger" data-forget="${E(c.code)}">移除紀錄</button></span></div>`).join('')
      }</div><p class="muted">此清單只存在這台裝置的瀏覽器，移除紀錄不會刪除課程。</p></div>` : ''}
      ` : `
      <form id="create-form" class="card">
        <label for="new-name">課程名稱</label>
        <input id="new-name" required maxlength="100" placeholder="例如：114 年幹部研習">
        <label for="new-password">講師密碼（至少 6 個字元）</label>
        <input id="new-password" type="password" required minlength="6" autocomplete="new-password">
        <label for="new-password2">再輸入一次密碼</label>
        <input id="new-password2" type="password" required minlength="6" autocomplete="new-password">
        <p class="muted">建立後會取得一組六碼加入代碼，學員以這組代碼進入。請抄下代碼並妥善保管密碼；密碼不會以明文儲存，遺失無法還原。</p>
        <button class="primary" type="submit">建立課程</button>
      </form>`}
      <div class="toolbar">
        <button id="switch-login" class="link">← 返回學員入口</button>
        <button id="dl-template" class="link">下載題目範本 JSON</button>
      </div>
    </div>`, { subtitle: '講師控制台' });

  document.querySelector('#tab-login').onclick = () => renderEntry('teacher', { tab: 'login' });
  document.querySelector('#tab-create').onclick = () => renderEntry('teacher', { tab: 'create' });
  document.querySelector('#switch-login').onclick = () => renderEntry('student');
  document.querySelector('#dl-template').onclick = downloadTemplate;

  document.querySelectorAll('[data-pick]').forEach((b) => {
    b.onclick = () => { document.querySelector('#in-code').value = b.dataset.pick; document.querySelector('#in-password').focus(); };
  });
  document.querySelectorAll('[data-forget]').forEach((b) => {
    b.onclick = () => { forgetCourse(b.dataset.forget); renderEntry('teacher', { tab: 'login' }); };
  });

  const loginForm = document.querySelector('#teacher-form');
  if (loginForm) {
    loginForm.onsubmit = async (e) => {
      e.preventDefault();
      if (S.busy) return;
      S.busy = true;
      const button = loginForm.querySelector('button[type=submit]');
      button.disabled = true; button.textContent = '驗證中…';
      try {
        const code = document.querySelector('#in-code').value.trim().toUpperCase();
        const password = document.querySelector('#in-password').value;
        if (code.length !== CODE_LENGTH) throw Error('加入代碼是六個英數字。');
        const raw = await verifyTeacher(code, password);
        rememberCourse(code, raw.name || '');
        startSession({ role: 'teacher', code, gid: null, courseName: raw.name || '' });
      } catch (err) {
        notify(err.message);
        button.disabled = false; button.textContent = '進入講師控制台';
      } finally { S.busy = false; }
    };
  }

  const createForm = document.querySelector('#create-form');
  if (createForm) {
    createForm.onsubmit = async (e) => {
      e.preventDefault();
      if (S.busy) return;
      S.busy = true;
      const button = createForm.querySelector('button[type=submit]');
      button.disabled = true; button.textContent = '建立中…';
      try {
        const name = document.querySelector('#new-name').value.trim();
        const password = document.querySelector('#new-password').value;
        const password2 = document.querySelector('#new-password2').value;
        if (!name) throw Error('請輸入課程名稱。');
        if (password.length < 6) throw Error('講師密碼至少需要 6 個字元。');
        if (password !== password2) throw Error('兩次輸入的密碼不一致。');
        const code = await createCourse(name, password);
        renderCourseCreated(code, name);
      } catch (err) {
        notify(err.message);
        button.disabled = false; button.textContent = '建立課程';
      } finally { S.busy = false; }
    };
  }
}

export function renderCourseCreated(code, name) {
  shell(`<div class="login">
      <div class="eyebrow">課程已建立</div>
      <h1>${E(name)}</h1>
      <div class="card">
        <p>學員加入代碼（請抄下，或稍後在控制台隨時查看）：</p>
        <div class="code-display">${E(code)}</div>
        <div class="notice warn">密碼以不可還原的方式儲存，若遺失只能重新建立課程。建議把代碼與密碼記在您的備忘錄。</div>
        <button class="primary" id="go-console">進入講師控制台，開始匯入題目</button>
      </div>
    </div>`, { subtitle: name });
  document.querySelector('#go-console').onclick = () => startSession({ role: 'teacher', code, gid: null, courseName: name });
}
