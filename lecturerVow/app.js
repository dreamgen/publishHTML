/* 講師愿力表系統 — 管理端 v3（2026-12）
 * 登入與權限、首頁待辦、單位檢閱、講師名冊、紙本代登、呈表列印、LINE 提醒、使用者與權限、後台參數、操作紀錄
 */
(function (global) {
  'use strict';

  const E = global.VowEngine;
  const S = global.VowStore;
  const { computeKrProgress, computeGoalStats, computeLecturerStats } = E;
  const cfg = global.VOW_CONFIG || {};
  const YEAR = cfg.year || new Date().getFullYear();
  // 跨年後、新年度還沒啟用前停在 12 月，才能檢閱、簽核、代登最後一個月
  const NOW_M = global.VowEngine.currentMonth(YEAR);
  const LAST_M = global.VowEngine.previousMonth(YEAR);
  const DAY = 86400000;
  const DEMO_KEY = 'vow_admin_demo_role';
  const TEAM = global.VowTeam;
  const DRAFT_KEY = TEAM.key('vow_paper_draft_v3');
  const INVITE_KEY = TEAM.key('vow_pending_invite');

  const NO_UNIT = TEAM.noUnit; // 全團隊同一個單位：不顯示單位，管轄範圍自動帶入
  const ROLES = {
    sys: { label: '系統管理員', desc: '帳號權限、後台參數、年度結轉' },
    super: { label: '總管理員', desc: NO_UNIT ? '檢閱與作業，不能改系統參數' : '跨單位檢閱與作業，不能改系統參數' },
    unit: { label: NO_UNIT ? '負責人' : '單位負責人', desc: NO_UNIT ? '檢閱、簽核、提醒講師' : '檢閱、簽核、提醒本單位講師' },
    paper: { label: '代登服務員', desc: '只做紙本建檔、月度代登與列印' },
    viewer: { label: '檢閱者', desc: NO_UNIT ? '看檢閱與呈表，可留勉勵' : '看單位檢閱與呈表，可留勉勵' }
  };
  const DEMO_USERS = {
    sys: { uid: 'demo-sys', name: '黃秀琴', role: 'sys', units: {}, status: 'active' },
    super: { uid: 'demo-super', name: '李玉芬', role: 'super', units: {}, status: 'active' },
    unit: { uid: 'demo-unit', name: '林志成', role: 'unit', units: { '瑞周全真': true }, status: 'active', remind: true },
    paper: { uid: 'demo-paper', name: '陳美華', role: 'paper', units: { '瑞周天曉': true, '瑞周全真': true }, status: 'active' },
    viewer: { uid: 'demo-viewer', name: '王明德', role: 'viewer', units: { '瑞周全真': true, '瑞周天曉': true }, status: 'active' }
  };
  const TYPE_CODES = [['A', 'PERCENT', '百分比'], ['B', 'COUNT', '次數'], ['C', 'PERIODIC', '週期'], ['D', 'MILESTONE', '里程碑'], ['E', 'QUALITATIVE', '自評']];
  const TYPE_NAME = { PERCENT: '百分比進度', COUNT: '累積次數', PERIODIC: '週期達成', MILESTONE: '階段里程碑', QUALITATIVE: '心得自評' };
  const STATUS = {
    done: ['已回報', 'st-done', '✓'],
    part: ['部分回報', 'st-part', '◐'],
    todo: ['未回報', 'st-todo', '✕'],
    none: ['未設定目標', 'st-none', '–']
  };

  const urlParams = new URLSearchParams(global.location.search);
  const VIEWS = ['home', 'review', 'lecturers', 'paper', 'print', 'remind', 'users', 'settings', 'audit'];
  const inviteFromUrl = urlParams.get('invite');
  if (inviteFromUrl) sessionStorage.setItem(INVITE_KEY, inviteFromUrl.toUpperCase());

  const state = {
    view: VIEWS.includes(urlParams.get('view')) ? urlParams.get('view') : 'home',
    mode: 'local',
    uid: null,
    me: null,
    gate: null,
    teams: [], // 這個帳號可以管理的團隊 { team, role }
    demoRole: localStorage.getItem(DEMO_KEY) || 'sys',
    homeUnit: 'ALL',
    review: { unit: '', month: LAST_M, sel: '' },
    lect: { tab: 'all', q: '', unit: 'ALL', line: 'ALL', care: 'ALL', sort: { key: 'unit', dir: 1 } },
    selected: {},
    drawer: null,
    paper: { tab: 'new', step: 1, created: null, month: LAST_M, unit: 'ALL', draft: null },
    print: { mode: 'units', units: {}, layout: '', copies: 10, sort: 'unit', summary: true, notes: true, skipDisabled: true, target: '' },
    remind: { unit: 'ALL', status: 'pending', excl7: true, kind: 'reminder', text: '' },
    users: { edit: null, invite: { name: '', role: 'unit', units: {} }, inviteResult: null },
    settingsDraft: null,
    audit: { who: 'ALL', type: 'ALL', days: 30 },
    simple: { tab: 'vows', unit: '', area: 'ALL', tags: {}, recent: {}, q: '', sel: '', editTags: '', filterOpen: false, showDone: false, phone: {}, noteDraft: {} }
  };

  let toastTimer = null;

  /* ================= helpers ================= */
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function showToast(msg) {
    const box = document.getElementById('toastBox');
    const txt = document.getElementById('toastText');
    if (!box || !txt) return;
    txt.textContent = msg;
    box.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.classList.add('hidden'), 3000);
  }
  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    const now = new Date();
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
    if (d.toDateString() === new Date(now - DAY).toDateString()) return `昨天 ${hm}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  }
  function objVals(o) {
    return o && typeof o === 'object' ? Object.entries(o).map(([id, v]) => ({ id, ...(v || {}) })) : [];
  }
  const GOOGLE_G = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.8 6.1C12.3 13.5 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.5 5.8c4.4-4 6.8-10 6.8-17.2z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.7-2.9-.7-4.7s.3-3.2.7-4.7l-7.8-6.1C1 16.5 0 20.1 0 24s1 7.5 2.6 10.8l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.7-4-13.6-9.8l-7.8 6.1C6.6 42.6 14.6 48 24 48z"/></svg>';
  const ICON = {
    home: 'M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1v-9.5z',
    grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
    search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4',
    users: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21v-1a6 6 0 0112 0v1M16 3.5a4 4 0 010 7.5M18 14a5 5 0 014 5v2',
    paper: 'M5 4h11l3 3v13H5zM9 10h6M9 14h6M9 18h3',
    print: 'M7 9V3.5h10V9M7 17H5a2 2 0 01-2-2v-4a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2h-2M7 14h10v6.5H7z',
    chat: 'M4 5h16v11H9l-5 4z',
    shield: 'M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6zM9 12l2 2 4-4',
    gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1',
    clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2',
    down: 'M12 4v11m0 0l-4-4m4 4l4-4M5 19h14',
    plus: 'M12 5v14M5 12h14',
    chev: 'M15 18l-6-6 6-6',
    mic: 'M12 3a3 3 0 013 3v6a3 3 0 01-6 0V6a3 3 0 013-3zM5 11a7 7 0 0014 0M12 18v3',
    x: 'M6 6l12 12M18 6L6 18',
    line: 'M12 4C7 4 3 7.2 3 11.2c0 3.6 3.2 6.6 7.5 7.1l.4 2.2c.1.5.6.6 1 .3 2.3-1.6 6.8-4.7 8.3-7.2.5-.8.8-1.6.8-2.4C21 7.2 17 4 12 4z'
  };
  function ic(name, cls) {
    return `<svg class="${cls || 'i'}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[name] || ''}"/></svg>`;
  }

  /* ================= data access ================= */
  function allLecturers() {
    return S.getLecturers();
  }
  function settings() {
    return E.getSettings();
  }
  function unitsAll() {
    return settings().units.filter((u) => u.active !== false).map((u) => u.name);
  }
  /** 不分單位的團隊：管轄範圍就是全部 */
  const allUnits = () => Object.fromEntries(unitsAll().map((u) => [u, true]));
  const HIDE = NO_UNIT ? 'style="display:none;"' : '';
  const unitTag = (l) => (NO_UNIT || !l.unit ? '' : ` · ${esc(l.unit)}`);
  function role() {
    return state.me ? state.me.role : null;
  }
  function isWide() {
    return role() === 'sys' || role() === 'super';
  }
  /* ---- 版面切換：系統管理員／總管理員常常同時是某個單位的負責人 ----
   * 切到「單位負責人版面」時，畫面與權限都照單位負責人顯示（只看那個單位）；資料庫權限不變。
   * 選擇記在這台電腦。 */
  const VIEW_KEY = TEAM.key('vow_admin_view_v1');
  function canSwitchView() {
    const r = state.realMe && state.realMe.role;
    return r === 'sys' || r === 'super';
  }
  function applyView() {
    if (!state.me) return;
    if (!state.realMe || state.realMe.uid !== state.me.uid || !state.me.viewAs) state.realMe = state.me;
    const real = state.realMe;
    let u = '';
    try { u = localStorage.getItem(VIEW_KEY) || ''; } catch { u = ''; }
    if (u && canSwitchView() && unitsAll().concat(allLecturers().map((l) => l.unit)).includes(u)) {
      state.me = { ...real, role: 'unit', units: { [u]: true }, viewAs: u };
    } else {
      state.me = real;
    }
  }
  function switchView(u) {
    try {
      if (u) localStorage.setItem(VIEW_KEY, u);
      else localStorage.removeItem(VIEW_KEY);
    } catch { /* 只影響這次 */ }
    state.me = state.realMe || state.me;
    applyView();
    state.drawer = null;
    state.selected = {};
    state.review.unit = '';
    state.print.units = {};
    state.lect.unit = 'ALL';
    if (!canView(state.view)) state.view = 'home';
    render();
    showToast(u ? `已切換為${ROLES.unit.label}版面${NO_UNIT ? '' : `（${u}）`}` : '已切回系統管理版面');
  }
  /** 參數裡寫的負責人是自己的單位，排在前面 */
  function myLeadUnits() {
    const real = state.realMe || state.me;
    const name = real && real.name;
    return settings().units.filter((x) => x.active !== false && name && x.lead && x.lead.includes(name)).map((x) => x.name);
  }
  function inScope(unit) {
    if (!state.me) return false;
    if (isWide()) return true;
    return Boolean(state.me.units && state.me.units[unit]);
  }
  function scopeUnits() {
    const list = unitsAll();
    // 名冊中有、但參數已停用的單位，仍讓有權者看得到
    allLecturers().forEach((l) => { if (l.unit && !list.includes(l.unit)) list.push(l.unit); });
    return list.filter(inScope);
  }
  function scopeLecturers(includeDisabled) {
    return allLecturers().filter((l) => inScope(l.unit) && (includeDisabled || l.status !== 'disabled'));
  }

  /** 權限矩陣（與 database.rules.json 一致） */
  function can(action, unit) {
    const r = role();
    if (!r) return false;
    const scoped = unit === undefined ? true : inScope(unit);
    const M = {
      'view:review': ['sys', 'super', 'unit', 'viewer'],
      'review:sign': ['sys', 'super', 'unit'],
      'review:note': ['sys', 'super', 'unit', 'viewer'],
      'review:unsign': ['sys', 'super'],
      'view:reflections': ['sys', 'super', 'unit', 'viewer'],
      'view:lecturers': ['sys', 'super', 'unit', 'paper'],
      'lect:edit': ['sys', 'super', 'unit', 'paper'],
      'lect:manage': ['sys', 'super', 'unit'],
      'view:paper': ['sys', 'super', 'unit', 'paper'],
      'view:print': ['sys', 'super', 'unit', 'paper', 'viewer'],
      'print:blank': ['sys', 'super', 'unit', 'paper'],
      'view:remind': ['sys', 'super', 'unit'],
      'remind:rules': ['sys', 'super'],
      'export:csv': ['sys', 'super', 'unit'],
      'view:users': ['sys'],
      'view:settings': ['sys', 'super'],
      'settings:edit': ['sys'],
      'view:audit': ['sys', 'super', 'unit'],
      'data:admin': ['sys']
    };
    return (M[action] || []).includes(r) && scoped;
  }
  function canView(view) {
    if (view === 'home') return true;
    const map = { review: 'view:review', lecturers: 'view:lecturers', paper: 'view:paper', print: 'view:print', remind: 'view:remind', users: 'view:users', settings: 'view:settings', audit: 'view:audit' };
    return can(map[view]);
  }

  async function audit(type, what, from, to) {
    if (!state.me) return;
    await S.push('audit', {
      t: Date.now(), uid: state.me.uid, who: state.me.name, type, what,
      from: from === undefined || from === null ? '' : String(from),
      to: to === undefined || to === null ? '' : String(to)
    });
  }
  async function saveLec(lec, type, what, from, to) {
    const res = await S.saveLecturer(lec);
    if (res && res.ok === false) {
      showToast('儲存失敗：沒有權限或網路中斷');
      return false;
    }
    if (what) await audit(type || '講師資料', what, from, to);
    return true;
  }
  function genCode(prefix) {
    const cs = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const taken = new Set(allLecturers().map((l) => (l.bindCode || '').toUpperCase()));
    for (let n = 0; n < 50; n++) {
      let c = prefix;
      for (let i = 0; i < 4; i++) c += cs[Math.floor(Math.random() * cs.length)];
      if (!taken.has(c)) return c;
    }
    return prefix + Date.now().toString(36).slice(-5).toUpperCase();
  }
  function bindRequestsInScope() {
    const out = [];
    const reqs = S.get('bindRequests') || {};
    Object.entries(reqs).forEach(([lecId, byUid]) => {
      const lec = allLecturers().find((l) => l.id === lecId);
      if (!lec || !inScope(lec.unit) || lec.lineUid) return;
      Object.entries(byUid || {}).forEach(([uid, r]) => out.push({ lec, uid, name: (r && r.name) || '', at: (r && r.at) || 0 }));
    });
    return out.sort((a, b) => a.at - b.at);
  }
  /** 講師在 LINE 提出的資料修改申請（lecturers/{id}/profileReq） */
  const REQ_FIELDS = [['name', '姓名'], ['unit', '單位'], ['phone', '電話']];
  function profileRequestsInScope() {
    return allLecturers().filter((l) => l.profileReq && inScope(l.unit) && can('lect:manage', l.unit)).sort((a, b) => (a.profileReq.at || 0) - (b.profileReq.at || 0));
  }
  function review(unit, m) {
    return S.get(`reviews/${unit}/${m}`) || {};
  }
  function latestNote(lec) {
    const byUnit = S.get(`reviews/${lec.unit}`) || {};
    let best = null;
    Object.entries(byUnit).forEach(([m, r]) => {
      const n = r && r.notes && r.notes[lec.id];
      if (n && n.text && (!best || Number(m) > best.m)) best = { m: Number(m), ...n };
    });
    return best;
  }
  function rateFor(lecs, m) {
    if (!lecs.length) return 0;
    const ok = lecs.filter((l) => ['done', 'part'].includes(E.reportStatus(l, m))).length;
    return Math.round((ok / lecs.length) * 100);
  }
  function unitLead(unit) {
    const u = settings().units.find((x) => x.name === unit);
    return (u && u.lead) || '';
  }

  /* ================= gate (登入與授權) ================= */
  /** 按過 LINE 登入卻沒成功時，提供不會再卡在同一頁的替代方式 */
  function renderLoginHelp() {
    const S0 = global.VowStore;
    if (!S0.hasFailedLogin()) return '';
    return `
      <div class="v2-card v2-login-help" role="status">
        <b>剛才 LINE 登入沒有成功嗎？</b>
        ${S0.getLoginError() ? `<p>${esc(S0.getLoginError())}</p>` : ''}
        <p>如果出現紅字「無法登入」，請在那一頁<strong>長按</strong>最下方的「使用LINE應用程式登入」，再選「在LINE中打開」。</p>
        <p>還是不行，可改用 LINE 的電子郵件帳號與密碼登入：</p>
        <a class="v2-btn v2-btn-line" data-action="gate-login" href="${esc(S0.lineLoginUrl({ disableAuto: true }))}">改用帳號密碼登入</a>
      </div>`;
  }

  function renderGate() {
    const g = state.gate;
    const name = S.getLineName();
    let body = '';
    if (g.kind === 'login') {
      body = `
        <h1>管理端登入</h1>
        <p>請用 LINE 登入。登入後依你的角色顯示可以使用的功能。</p>
        <a class="v2-btn v2-btn-primary" style="height:52px;" data-action="gate-login" href="${esc(S.lineLoginUrl())}">${ic('line')} 使用 LINE 登入</a>
        ${S.hasGoogleLogin() ? `
        <button type="button" class="v2-btn v2-btn-line a3-gbtn" style="height:52px;" data-action="gate-google">${GOOGLE_G} 使用 Google 帳號登入</button>
        <p class="v2-mute" style="font-size:13px;">這台電腦沒有 LINE？Google 帳號要先綁定：在有 LINE 的手機或電腦登入管理端，按左下角「綁定 Google 帳號」。收到邀請連結的新管理者，也可以直接用 Google 登入後接受邀請。</p>` : ''}
        ${renderLoginHelp()}
        ${sessionStorage.getItem(INVITE_KEY) ? '<p class="v2-mute">你收到的邀請會在登入後自動套用。</p>' : ''}`;
    } else if (g.kind === 'create') {
      body = `
        <h1>建立「${esc(TEAM.current.name)}」</h1>
        <p>${YEAR} 年度。名冊、權限、參數和提醒都和${esc(TEAM.home.name)}分開。你會先成為這個團隊的系統管理員，之後再邀請其他人。</p>
        <label class="v2-field">你的姓名<input id="ctName" class="v2-input" value="${esc(name)}"></label>
        <label class="v2-field">單位（每行一個，之後可以在後台參數修改）<textarea id="ctUnits" class="v2-input" rows="6" style="height:auto;"></textarea></label>
        <label class="v2-field">呈表標題<input id="ctTitle" class="v2-input" value="講師精進愿力表"></label>
        <button type="button" class="v2-btn v2-btn-primary" data-action="gate-create">建立團隊</button>`;
    } else if (g.kind === 'missing') {
      body = `<h1>這個團隊還沒建立</h1><p>${TEAM.isHome ? '資料庫裡還沒有管理帳號，請依 README「第一次上線」設定第一位系統管理員。' : `「${esc(TEAM.current.name)}」要由${esc(TEAM.home.name)}的系統管理員登入後建立。`}</p><button type="button" class="v2-btn v2-btn-line" data-action="gate-logout">改用其他帳號</button>`;
    } else if (g.kind === 'invite') {
      const inv = g.invite;
      body = `
        <h1>接受邀請</h1>
        <p>${esc(inv.createdByName || '系統管理員')} 邀請「${esc(inv.name)}」擔任 <strong>${esc(ROLES[inv.role] ? ROLES[inv.role].label : inv.role)}</strong>${Object.keys(inv.units || {}).length && !NO_UNIT ? `，管轄：${esc(Object.keys(inv.units).join('、'))}` : ''}。</p>
        <button type="button" class="v2-btn v2-btn-primary" data-action="gate-accept">接受邀請</button>`;
    } else if (g.kind === 'invalid-invite') {
      body = `<h1>邀請連結無法使用</h1><p>${esc(g.reason)}請向系統管理員索取新的邀請連結。</p><button type="button" class="v2-btn v2-btn-line" data-action="gate-clear-invite">回到登入狀態</button>`;
    } else if (g.kind === 'pending') {
      body = `<h1>等待系統管理員啟用</h1><p>已收到你的申請（${esc(ROLES[g.role] ? ROLES[g.role].label : '')}）。系統管理員在「使用者與權限」啟用後，重新整理這一頁即可使用。</p><button type="button" class="v2-btn v2-btn-line" data-action="gate-reload">重新整理</button>`;
    } else if (g.kind === 'disabled') {
      body = '<h1>帳號已停用</h1><p>你的管理帳號已被停用，如有需要請洽系統管理員。</p>';
    } else {
      body = S.isGoogleOnly()
        ? `<h1>這個 Google 帳號還沒綁定</h1><p>Google 帳號（${esc(S.googleEmail())}）還不是管理帳號。</p><p>已經是管理者：請在有 LINE 的手機或電腦用 LINE 登入管理端，按左下角「綁定 Google 帳號」，選這個 Google 帳號。</p><p>新的管理者：請向系統管理員索取邀請連結，打開連結後再用 Google 登入。</p><p class="v2-mute" style="font-size:12px;">帳號識別碼：${esc(state.uid || '')}</p><button type="button" class="v2-btn v2-btn-line" data-action="gate-logout">登出，改用 LINE 或其他帳號</button>`
        : `<h1>尚未授權</h1><p>你的 LINE 帳號（${esc(name || '')}）還不是管理帳號。請向系統管理員索取邀請連結。</p><p class="v2-mute" style="font-size:12px;">帳號識別碼：${esc(state.uid || '')}</p><button type="button" class="v2-btn v2-btn-line" data-action="gate-logout">改用其他 LINE 帳號</button>`;
    }
    return `<div class="v2 a3-gate"><div class="a3-gate-card"><div class="v2-logo" style="width:48px;height:48px;font-size:22px;">愿</div>${TEAM.many ? `<div class="v2-mute">${esc(TEAM.current.name)}</div>` : ''}${body}${state.teams.filter((x) => x.team !== TEAM.current).map((x) => `<button type="button" class="v2-btn v2-btn-line" data-action="gate-team" data-id="${esc(x.team.id)}">到${esc(x.team.name)}管理端</button>`).join('')}</div></div>`;
  }

  async function resolveGate() {
    if (state.mode !== 'firebase') {
      state.me = { ...DEMO_USERS[state.demoRole] || DEMO_USERS.sys };
      state.realMe = null;
      applyView();
      state.gate = null;
      return;
    }
    if (!state.uid) { state.gate = { kind: 'login' }; return; }
    const mine = await fetchOnce(`admins/${state.uid}`);
    const inviteCode = sessionStorage.getItem(INVITE_KEY);
    if (mine && mine.status === 'active') {
      state.me = { uid: state.uid, ...mine, units: mine.units || {} };
      state.realMe = null;
      applyView();
      state.gate = null;
      S.set(`admins/${state.uid}/lastLogin`, Date.now());
      return;
    }
    if (mine && mine.status === 'pending') { state.gate = { kind: 'pending', role: mine.role }; return; }
    if (mine && mine.status === 'disabled') { state.gate = { kind: 'disabled' }; return; }
    if (inviteCode) {
      const inv = S.get(`invites/${inviteCode}`) || await fetchOnce(`invites/${inviteCode}`);
      if (!inv) { state.gate = { kind: 'invalid-invite', reason: '找不到這個邀請碼。' }; return; }
      if (inv.usedBy && inv.usedBy !== state.uid) { state.gate = { kind: 'invalid-invite', reason: '這個邀請已被使用。' }; return; }
      if (inv.expiresAt && inv.expiresAt < Date.now()) { state.gate = { kind: 'invalid-invite', reason: '這個邀請已過期。' }; return; }
      state.gate = { kind: 'invite', code: inviteCode, invite: inv };
      return;
    }
    if (await adminsExist()) { state.gate = { kind: 'unauthorized' }; return; }
    // 第一位管理員由後端寫入，網頁不能自己登記，避免被不相干的人搶先
    state.gate = { kind: !TEAM.isHome && homeSys() ? 'create' : 'missing' };
  }

  const homeSys = () => state.teams.some((x) => x.team === TEAM.home && x.role === 'sys');
  // 未授權者讀不到 admins 清單：用「寫入第一位」能否成立來判斷太危險，改讀 settings.bootstrapped 旗標
  async function adminsExist() {
    const s = await fetchOnce('settings');
    return Boolean(s && s.bootstrapped);
  }
  function fetchOnce(path) {
    return new Promise((resolve) => {
      try {
        const db = global.firebase && global.firebase.database ? global.firebase.database() : null;
        if (!db || !S.getRoot()) { resolve(S.get(path)); return; }
        db.ref(`${S.getRoot()}/${path}`).once('value').then((snap) => resolve(snap.val())).catch(() => resolve(null));
      } catch {
        resolve(null);
      }
    });
  }

  /* ================= shell ================= */
  /** 管理兩個以上團隊的人才看得到；原本團隊的系統管理員也看得到還沒建立的團隊 */
  function renderTeamSelect() {
    const mine = state.teams.map((x) => x.team);
    const list = TEAM.list.filter((t) => t === TEAM.current || mine.includes(t) || homeSys());
    return list.length < 2 ? '' : `
        <div class="a3-teamsel"><label for="teamSel">團隊</label>
          <select id="teamSel">${list.map((t) => `<option value="${esc(t.id)}" ${t === TEAM.current ? 'selected' : ''}>${esc(t.name)}${mine.includes(t) || t === TEAM.current ? '' : '（未加入）'}</option>`).join('')}</select></div>`;
  }
  function renderSidebar() {
    const badges = homeTodos().reduce((a, t) => a + t.n, 0);
    const pendingUnits = homeTodos().find((t) => t.key === 'review');
    const pendingAdmins = objVals(S.get('admins')).filter((a) => a.status === 'pending').length;
    const groups = [
      ['總覽', [['home', '首頁・今日待辦', 'home', badges]]],
      ['檢閱', [['review', NO_UNIT ? '每月檢閱' : '單位檢閱', 'grid', pendingUnits ? pendingUnits.n : 0], ['lecturers', '講師名冊', 'users', 0]]],
      ['作業', [['paper', '紙本代登', 'paper', 0], ['print', '呈表列印', 'print', 0], ['remind', 'LINE 提醒', 'chat', 0]]],
      ['系統', [['users', '使用者與權限', 'shield', pendingAdmins], ['settings', '後台參數', 'gear', 0], ['audit', '操作紀錄', 'clock', 0]]]
    ];
    const me = state.me;
    const unitText = isWide() ? '全部單位' : Object.keys(me.units || {}).join('、');
    return `
      <aside class="v2-side no-print">
        <div class="v2-side-brand">
          <div class="v2-logo" style="background:#FAF9F6;color:#2F3A2B;">愿</div>
          <div><div style="font-weight:700;font-size:15px;">講師愿力表</div><div style="font-size:12px;color:#D8D3C6;">管理端 · ${YEAR} 年度</div></div>
        </div>
 ${renderTeamSelect()}
        <nav class="v2-side-nav a3-nav" aria-label="管理端功能">
          ${groups.map(([label, items]) => {
            const vis = items.filter(([v]) => canView(v));
            if (!vis.length) return '';
            return `<div class="a3-navgroup"><div class="a3-navlabel">${label}</div>${vis.map(([v, t, i, b]) => `
              <button type="button" class="${state.view === v ? 'on' : ''}" data-action="nav" data-view="${v}" ${state.view === v ? 'aria-current="page"' : ''}>${ic(i)}<span>${t}</span>${b ? `<em class="a3-badge">${b}</em>` : ''}</button>`).join('')}</div>`;
          }).join('')}
        </nav>
        <div class="v2-side-foot">
          ${state.mode !== 'firebase' ? `
            <label for="demoRole">試用模式 · 切換角色</label>
            <select id="demoRole">${Object.keys(DEMO_USERS).map((k) => `<option value="${k}" ${state.demoRole === k ? 'selected' : ''}>${ROLES[k].label}（${DEMO_USERS[k].name}）</option>`).join('')}</select>` : ''}
          ${canSwitchView() ? (() => {
            const lead = myLeadUnits();
            const rest = unitsAll().filter((u) => NO_UNIT || !lead.includes(u));
            const opt = (u, tag) => `<option value="${esc(u)}" ${me.viewAs === u ? 'selected' : ''}>${NO_UNIT ? ROLES.unit.label : `單位負責人：${esc(u)}${tag || ''}`}</option>`;
            return `
            <label for="viewAs">版面</label>
            <select id="viewAs">
              <option value="" ${me.viewAs ? '' : 'selected'}>${esc(ROLES[state.realMe.role].label)}（全部功能）</option>
              ${lead.length && !NO_UNIT ? `<optgroup label="您負責的單位">${lead.map((u) => opt(u)).join('')}</optgroup><optgroup label="其他單位">${rest.map((u) => opt(u)).join('')}</optgroup>` : rest.map((u) => opt(u)).join('')}
            </select>`;
          })() : ''}
          <div class="a3-me">
            <div class="a3-avatar">${esc((me.name || '?').slice(0, 1))}</div>
            <div style="min-width:0;"><div style="font-size:13px;font-weight:700;">${esc(me.name)}</div><div style="font-size:11px;color:#D8D3C6;">${esc(ROLES[me.role].label)}${NO_UNIT ? '' : ` · ${esc(unitText || '未指派單位')}`}</div></div>
          </div>
          ${simpleAvailable() ? '<button type="button" class="v2-btn a3-simplebtn" data-action="simple-on">切換到簡易模式</button>' : ''}
          ${state.mode === 'firebase' && S.hasGoogleLogin() ? (S.googleEmail()
            ? `<div class="a3-google">Google：${esc(S.googleEmail())}${S.isGoogleOnly() ? '' : ' <button type="button" class="a3-linkbtn" data-action="google-unlink">解除</button>'}</div>`
            : '<button type="button" class="a3-linkbtn" data-action="google-link" title="綁定後，在沒有 LINE 的電腦也能用 Google 登入">綁定 Google 帳號</button>') : ''}
          ${state.mode === 'firebase' ? '<button type="button" class="a3-linkbtn" data-action="gate-logout">登出</button>' : ''}
          <a href="${esc(TEAM.url('pwa.html', TEAM.current.id))}" class="v2-side-link">開啟講師端</a>
        </div>
      </aside>`;
  }

  function head(kicker, title, actions) {
    return `<div class="v2-adm-head"><div><div class="v2-label">${kicker}</div><h1 class="v2-adm-h1">${title}</h1></div>${actions ? `<div class="v2-adm-actions">${actions}</div>` : ''}</div>`;
  }

  /* ================= HOME ================= */
  function homeTodos() {
    if (!state.me) return [];
    const lecs = scopeLecturers();
    const todos = [];
    if (can('lect:manage')) {
      const n = bindRequestsInScope().length;
      if (n) todos.push({ key: 'binds', n, title: '待審核綁定', d: '講師已用 LINE 輸入綁定碼，核對姓名後通過。', cta: '逐一確認', view: 'lecturers', tab: 'pending' });
    }
    if (can('lect:manage')) {
      const n = profileRequestsInScope().length;
      if (n) todos.push({ key: 'profile', n, title: '資料修改申請', d: '講師在 LINE 提出要更正資料。', cta: '逐一處理', view: 'lecturers', tab: 'pending' });
    }
    if (NOW_M > 1 && can('view:review')) {
      const prev = LAST_M - 1;
      const care = lecs.filter((l) => ['todo', 'none'].includes(E.reportStatus(l, LAST_M)) && (prev < 1 || ['todo', 'none'].includes(E.reportStatus(l, prev))));
      if (care.length) todos.push({ key: 'care', n: care.length, warn: true, title: '需要關心', d: `${prev >= 1 ? `${prev}、` : ''}${LAST_M} 月都沒有回報。建議先電話關懷，再發提醒。`, cta: '看名單', view: 'remind' });
    }
    if (NOW_M > 1 && can('view:review') && E.isMonthLocked(YEAR, LAST_M)) {
      const units = scopeUnits().filter((u) => !review(u, LAST_M).signedAt && lecs.some((l) => l.unit === u));
      if (units.length) todos.push({ key: 'review', n: units.length, title: NO_UNIT ? '待檢閱' : '待檢閱單位', d: `${LAST_M} 月已截止，${NO_UNIT ? '' : `${units.join('、')} `}尚未簽核。`, cta: '開始檢閱', view: 'review', unit: units[0] });
    }
    if (can('view:review')) {
      const since = Date.now() - 14 * DAY;
      const late = lecs.filter((l) => objVals(l.lateEdits).some((x) => x.at >= since));
      if (late.length) todos.push({ key: 'late', n: late.length, title: '截止後修改', d: `${late.map((l) => l.name).slice(0, 3).join('、')}${late.length > 3 ? ' 等' : ''}在截止後補登或修改，已附原因。`, cta: '去看看', view: 'review', unit: late[0].unit });
    }
    if (NOW_M > 1 && can('view:paper')) {
      const paper = lecs.filter((l) => l.inputMode === 'paper' && E.reportStatus(l, LAST_M) !== 'done');
      if (paper.length) todos.push({ key: 'paper', n: paper.length, title: '紙本組待代登', d: `紙本組講師 ${LAST_M} 月進度還沒補齊。`, cta: '前往代登', view: 'paper', tab: 'monthly' });
    }
    if (can('view:users')) {
      const p = objVals(S.get('admins')).filter((a) => a.status === 'pending').length;
      if (p) todos.push({ key: 'admins', n: p, title: '待啟用帳號', d: '受邀者已用 LINE 接受邀請，等你啟用。', cta: '審核帳號', view: 'users' });
    }
    return todos;
  }

  function renderHome() {
    const me = state.me;
    const lecs = scopeLecturers();
    const todos = homeTodos();
    const dl = E.deadlineOf(YEAR, NOW_M);
    const daysLeft = Math.max(0, Math.ceil((dl - new Date()) / DAY));
    const rateNow = rateFor(lecs, NOW_M);
    const unitsChips = scopeUnits();
    const chartLecs = state.homeUnit === 'ALL' ? lecs : lecs.filter((l) => l.unit === state.homeUnit);
    const bars = Array.from({ length: 12 }, (_, i) => {
      const m = i + 1;
      const r = m <= NOW_M ? rateFor(chartLecs, m) : null;
      return { m, r };
    });
    const feed = can('view:audit') ? objVals(S.get('audit')).filter((a) => isWide() || !a.unit || inScope(a.unit)).sort((a, b) => b.t - a.t).slice(0, 6) : [];
    const today = new Date();
    const weekday = '日一二三四五六'[today.getDay()];
    return `
      ${head(`${today.getFullYear()} 年 ${today.getMonth() + 1} 月 ${today.getDate()} 日（${weekday}）`, `${esc(me.name)}，平安`, `
        <div class="a3-deadline"><span class="v2-mute" style="font-size:13px;">${NOW_M} 月回報</span><strong>截止 ${dl.getMonth() + 1} 月 ${dl.getDate()} 日${E.isMonthLocked(YEAR, NOW_M) ? '（已截止）' : ` · 還有 ${daysLeft} 天`}</strong><span class="v2-bar" style="width:110px;"><i style="width:${rateNow}%"></i></span><span style="font-size:13px;">${rateNow}%</span></div>`)}

      <section class="a3-sec">
        <h2 class="a3-h2">今日待辦 <small>${todos.length ? `${todos.length} 類 · ${todos.reduce((a, t) => a + t.n, 0)} 件` : '目前沒有待辦'}</small></h2>
        ${todos.length ? `<div class="a3-todos">${todos.map((t) => `
          <button type="button" class="a3-todo ${t.warn ? 'warn' : ''}" data-action="nav" data-view="${t.view}" ${t.tab ? `data-tab="${t.tab}"` : ''} ${t.unit ? `data-unit="${esc(t.unit)}"` : ''}>
            <span class="a3-todo-top"><b>${t.title}</b><em>${t.n}</em></span>
            <span class="a3-todo-d">${esc(t.d)}</span>
            <span class="a3-todo-cta">${t.cta} ›</span>
          </button>`).join('')}</div>` : '<div class="v2-card v2-mute">都處理完了，感恩。</div>'}
      </section>

      <div class="a3-cols">
        <section class="v2-card a3-chart" style="flex:1 1 520px;">
          <div class="v2-row" style="flex-wrap:wrap;">
            <h2 class="a3-h2">全年回報率 <small>至少回報一項的講師比例</small></h2>
            <div class="v2-chips">${(NO_UNIT ? [] : ['ALL', ...unitsChips]).map((u) => `<button type="button" class="${state.homeUnit === u ? 'on' : ''}" data-action="home-unit" data-unit="${esc(u)}">${u === 'ALL' ? '全部' : esc(u)}</button>`).join('')}</div>
          </div>
          <div class="a3-bars" role="img" aria-label="1 到 ${NOW_M} 月回報率">
            ${bars.map((b) => `<div class="a3-bar"><span>${b.r === null ? '' : `${b.r}%`}</span><i class="${b.r === null ? 'future' : (b.m === NOW_M ? 'cur' : (b.r < 70 ? 'low' : ''))}" style="height:${b.r === null ? 4 : Math.max(4, Math.round(b.r * 1.3))}px"></i><small>${b.m} 月</small></div>`).join('')}
          </div>
        </section>
        ${can('view:audit') ? `
        <section class="v2-card" style="flex:1 1 340px;display:flex;flex-direction:column;gap:8px;">
          <div class="v2-row"><h2 class="a3-h2">最近動態</h2><button type="button" class="a3-linkbtn dark" data-action="nav" data-view="audit">全部紀錄 ›</button></div>
          ${feed.length ? feed.map((f) => `<div class="a3-feed"><span>${fmtTime(f.t)}</span><span><strong>${esc(f.who)}</strong> ${esc(f.what)}</span></div>`).join('') : '<div class="v2-mute" style="font-size:13px;">還沒有紀錄。</div>'}
        </section>` : ''}
      </div>

      <section class="v2-card v2-tablecard" ${NO_UNIT ? 'style="display:none;"' : ''}>
        <div class="a3-thead a3-grid-units"><span>單位</span><span>負責人</span><span>講師</span><span>${LAST_M} 月回報率</span><span>${LAST_M} 月檢閱</span><span></span></div>
        ${unitsChips.map((u) => {
          const inU = lecs.filter((l) => l.unit === u);
          const r = rateFor(inU, LAST_M);
          const rv = review(u, LAST_M);
          return `<div class="a3-trow a3-grid-units">
            <strong>${esc(u)}</strong><span>${esc(unitLead(u) || '—')}</span><span>${inU.length} 位</span>
            <span class="v2-trate"><span class="v2-bar"><i style="width:${r}%;${r < 50 ? 'background:#C9A24D' : ''}"></i></span><b>${r}%</b></span>
            <span><span class="v2-tag ${rv.signedAt ? 'st-done' : 'st-part'}">${rv.signedAt ? '已簽核' : '待檢閱'}</span></span>
            ${can('view:review') ? `<button type="button" class="a3-linkbtn dark" data-action="nav" data-view="review" data-unit="${esc(u)}">檢閱 ›</button>` : '<span></span>'}
          </div>`;
        }).join('')}
      </section>`;
  }

  /* ================= REVIEW ================= */
  function renderReview() {
    const units = scopeUnits();
    if (!units.length) return `${head('單位檢閱', '沒有可檢閱的單位')}<div class="v2-card">你的帳號還沒有指派單位。</div>`;
    if (!units.includes(state.review.unit)) state.review.unit = units[0];
    const unit = state.review.unit;
    const m = state.review.month;
    const lecs = scopeLecturers().filter((l) => l.unit === unit).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    const rv = review(unit, m);
    const seen = rv.seen || {};
    const notes = rv.notes || {};
    if (!lecs.find((l) => l.id === state.review.sel)) state.review.sel = lecs[0] ? lecs[0].id : '';
    const sel = lecs.find((l) => l.id === state.review.sel);
    const seenCount = lecs.filter((l) => seen[l.id]).length;
    const unreported = lecs.filter((l) => E.reportStatus(l, m) !== 'done');
    const locked = E.isMonthLocked(YEAR, m);

    const heat = lecs.map((l) => {
      const st = computeLecturerStats(l);
      return `<div class="a3-heatrow ${l.id === state.review.sel ? 'sel' : ''}" role="button" tabindex="0" data-action="rv-select" data-id="${esc(l.id)}">
        <span class="a3-heatname"><strong>${esc(l.name)}</strong><small>${l.inputMode === 'paper' ? '紙本組' : '電子'}</small></span>
        ${Array.from({ length: 12 }, (_, i) => {
          const mm = i + 1;
          if (mm > NOW_M) return '<span class="a3-cell future"></span>';
          const s = E.reportStatus(l, mm);
          return `<span class="a3-cell c-${s} ${mm === m ? 'cur' : ''}" title="${mm} 月：${STATUS[s][0]}">${STATUS[s][2]}</span>`;
        }).join('')}
        <span class="a3-heatnum">${st.rate}%</span>
        <span class="a3-heatseen ${seen[l.id] ? 'ok' : ''}">${seen[l.id] ? '✓ 已看' : '未看'}</span>
      </div>`;
    }).join('');

    let panel = `<div class="v2-card v2-mute">${NO_UNIT ? '' : '這個單位'}還沒有講師。</div>`;
    if (sel) {
      const st = computeLecturerStats(sel);
      const refl = [];
      (sel.goals || []).forEach((g) => (g.krs || []).forEach((k) => {
        const t = k.reflections && k.reflections[m];
        if (t) refl.push({ kr: k.title, t });
      }));
      const late = objVals(sel.lateEdits).filter((x) => Number(x.m) === m);
      const note = notes[sel.id];
      panel = `
        <section class="v2-card a3-panel">
          <div class="v2-row" style="align-items:flex-start;">
            <div><div class="v2-label">選取的講師</div><div class="a3-serif-name">${esc(sel.name)}</div>
            <div style="font-size:12px;color:#3D3B37;">${sel.inputMode === 'paper' ? '紙本組' : '電子自填'} · ${sel.lineUid ? 'LINE 已綁定' : 'LINE 未綁定'} · ★ ${st.stars.toFixed(1)} · ${st.rate}%</div></div>
            ${can('view:lecturers') ? `<button type="button" class="a3-linkbtn dark" data-action="open-lecturer" data-id="${esc(sel.id)}">名冊 ›</button>` : ''}
          </div>
          ${(sel.goals || []).map((g) => { const gs = computeGoalStats(g); return `<div class="a3-goalbar"><div class="v2-row" style="font-size:13px;"><span>${esc(g.title)}</span><strong>${gs.rate}%</strong></div><div class="v2-bar"><i style="width:${gs.rate}%"></i></div></div>`; }).join('')}
          ${can('view:reflections') ? (refl.length ? refl.map((r) => `<div class="a3-quote"><small>${m} 月心得 · ${esc(r.kr)}</small>${esc(r.t)}</div>`).join('') : `<div class="v2-mute" style="font-size:13px;">${m} 月沒有寫心得。</div>`) : ''}
          ${late.length ? late.map((x) => `<div class="a3-warnbox">截止後修改「${esc(x.kr)}」：${esc(x.reason)}（${fmtTime(x.at)}）</div>`).join('') : ''}
          ${can('review:note', unit) ? `
            <label class="v2-field">給講師的勉勵（講師端總覽與呈表會顯示）
              <textarea id="rvNote" class="v2-input" rows="3" placeholder="例：分享時加入自己的生活例子，道親更有共鳴。">${esc(note ? note.text : '')}</textarea>
            </label>
            ${note ? `<div class="v2-mute" style="font-size:12px;">上次由 ${esc(note.by)} 於 ${fmtTime(note.at)} 留言</div>` : ''}
            <div style="display:flex;gap:8px;">
              <button type="button" class="v2-btn v2-btn-primary" style="flex:1;height:44px;" data-action="rv-save">${can('review:sign', unit) ? '儲存並標記已看' : '儲存勉勵'}</button>
              <button type="button" class="v2-btn v2-btn-line" style="height:44px;" data-action="rv-next">下一位 ›</button>
            </div>` : ''}
        </section>`;
    }

    return `
      ${head(NO_UNIT ? '每月檢閱' : `單位檢閱 · ${isWide() ? '全部單位' : '只顯示你負責的單位'}`, `${NO_UNIT ? '' : `${esc(unit)} · `}${m} 月`, `
        <select id="rvUnit" ${HIDE} class="a3-select" aria-label="單位">${units.map((u) => `<option ${u === unit ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select>
        <select id="rvMonth" class="a3-select" aria-label="月份">${Array.from({ length: NOW_M }, (_, i) => i + 1).map((mm) => `<option value="${mm}" ${mm === m ? 'selected' : ''}>${mm} 月${E.isMonthLocked(YEAR, mm) ? '（已截止）' : '（進行中）'}</option>`).join('')}</select>
        ${can('view:remind') && unreported.some((l) => l.lineUid) ? `<button type="button" class="v2-btn v2-btn-line" style="height:40px;border-color:#5F6F58;" data-action="rv-remind">提醒 ${unreported.filter((l) => l.lineUid).length} 位未完成</button>` : ''}`)}
      <div class="a3-cols">
        <section class="v2-card v2-tablecard" style="flex:999 1 560px;">
          <div class="a3-legend">
            <strong>講師 × 月份回報</strong>
            <span><i class="a3-cell c-done">✓</i>全部回報</span><span><i class="a3-cell c-part">◐</i>部分</span><span><i class="a3-cell c-todo">✕</i>未回報</span><span><i class="a3-cell c-none">–</i>未設目標</span>
            <span style="margin-left:auto;">已看 ${seenCount} / ${lecs.length} 位</span>
          </div>
          <div class="v2-tscroll"><div style="min-width:760px;">
            <div class="a3-heatrow head"><span>講師</span>${Array.from({ length: 12 }, (_, i) => `<span class="a3-cellh ${i + 1 === m ? 'cur' : ''}">${i + 1}</span>`).join('')}<span class="a3-heatnum">達成率</span><span class="a3-heatseen">已看</span></div>
            ${heat || '<div class="v2-mute" style="padding:20px;">沒有講師</div>'}
          </div></div>
        </section>
        <aside style="flex:1 1 340px;min-width:300px;display:flex;flex-direction:column;gap:12px;">
          ${panel}
          <section class="v2-card a3-panel">
            <div style="font-size:15px;font-weight:700;">${m} 月${NO_UNIT ? '' : '單位'}簽核</div>
            ${rv.signedAt ? `
              <div class="a3-okbox">已由 ${esc(rv.signedByName || '')} 於 ${fmtTime(rv.signedAt)} 簽核</div>
              ${can('review:unsign', unit) ? '<button type="button" class="v2-btn v2-btn-line" data-action="rv-unsign">撤回簽核</button>' : ''}` : `
              <div style="font-size:13px;color:#3D3B37;line-height:1.6;">全部講師標記已看後即可簽核${locked ? '。' : '（本月尚未截止，簽核後講師仍可回報）。'}</div>
              <div class="v2-bar" style="height:8px;"><i style="width:${lecs.length ? Math.round((seenCount / lecs.length) * 100) : 0}%"></i></div>
              ${can('review:sign', unit) ? `<button type="button" class="v2-btn ${seenCount === lecs.length && lecs.length ? 'v2-btn-deep' : 'v2-btn-line'}" ${seenCount === lecs.length && lecs.length ? '' : 'disabled'} data-action="rv-sign">${seenCount === lecs.length && lecs.length ? `簽核 ${m} 月` : `還有 ${lecs.length - seenCount} 位未看，暫不能簽核`}</button>` : '<div class="v2-mute" style="font-size:12px;">你的角色只能留勉勵，簽核由單位負責人進行。</div>'}`}
          </section>
        </aside>
      </div>`;
  }

  /* ================= LECTURERS ================= */
  function renderLecturers() {
    const all = scopeLecturers(true);
    const reqs = bindRequestsInScope();
    const preqs = profileRequestsInScope();
    const tabs = [
      ['all', '全部', all.filter((l) => l.status !== 'disabled').length],
      ['pending', '待處理申請', reqs.length + preqs.length],
      ['paper', '紙本組', all.filter((l) => l.status !== 'disabled' && l.inputMode === 'paper').length],
      ['unbound', '未綁定 LINE', all.filter((l) => l.status !== 'disabled' && !l.lineUid).length],
      ['disabled', '已停用', all.filter((l) => l.status === 'disabled').length]
    ];
    const f = state.lect;
    const q = f.q.trim().toLowerCase();
    let list = all.filter((l) => (f.tab === 'disabled' ? l.status === 'disabled' : l.status !== 'disabled'));
    if (f.tab === 'paper') list = list.filter((l) => l.inputMode === 'paper');
    if (f.tab === 'unbound') list = list.filter((l) => !l.lineUid);
    if (f.unit !== 'ALL') list = list.filter((l) => l.unit === f.unit);
    if (f.line === 'bound') list = list.filter((l) => l.lineUid);
    if (f.line === 'unbound') list = list.filter((l) => !l.lineUid);
    if (q) list = list.filter((l) => `${l.name} ${l.bindCode || ''} ${l.phone || ''}`.toLowerCase().includes(q));
    // 需要關心的狀況：未填目標／本月未達成（本月還沒回報完整）／申請或提問未答（綁定待審、LINE 資料修改或其他問題）
    const waitingIds = new Set(Object.keys(S.get('bindRequests') || {}).filter((id) => Object.keys((S.get('bindRequests') || {})[id] || {}).length));
    const noGoal = (l) => !(l.goals || []).length;
    const monthTodo = (l) => ['todo', 'part'].includes(E.reportStatus(l, NOW_M));
    const waiting = (l) => !!l.profileReq || (!l.lineUid && waitingIds.has(l.id));
    if (f.care === 'nogoal') list = list.filter(noGoal);
    if (f.care === 'month') list = list.filter(monthTodo);
    if (f.care === 'waiting') list = list.filter(waiting);
    // 標題列排序：再點一次反向；同值時依單位、姓名
    const zh = (a, b) => String(a || '').localeCompare(String(b || ''), 'zh-Hant');
    const rateOf = {};
    list.forEach((l) => { rateOf[l.id] = computeLecturerStats(l).rate; });
    const SORTERS = {
      name: (a, b) => zh(a.name, b.name),
      unit: (a, b) => zh(a.unit, b.unit),
      mode: (a, b) => zh(a.inputMode === 'paper' ? 1 : 0, b.inputMode === 'paper' ? 1 : 0),
      line: (a, b) => (a.lineUid ? 1 : 0) - (b.lineUid ? 1 : 0),
      rate: (a, b) => rateOf[a.id] - rateOf[b.id],
      status: (a, b) => (a.status === 'disabled' ? 1 : 0) - (b.status === 'disabled' ? 1 : 0)
    };
    const sk = SORTERS[f.sort.key] ? f.sort.key : 'unit';
    list.sort((a, b) => (SORTERS[sk](a, b) * f.sort.dir) || zh(a.unit, b.unit) || zh(a.name, b.name));
    const th = (key, label) => {
      const on = sk === key;
      const arrow = on ? (f.sort.dir > 0 ? '▲' : '▼') : '';
      return `<span role="columnheader" aria-sort="${on ? (f.sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="a3-sortbtn ${on ? 'on' : ''}" data-action="lect-sort" data-key="${key}" title="依${label}排序">${label}<i aria-hidden="true">${arrow}</i></button></span>`;
    };
    const selIds = Object.keys(state.selected).filter((id) => state.selected[id] && all.find((l) => l.id === id));
    const allChecked = list.length && list.every((l) => state.selected[l.id]);

    const pendingBox = (f.tab === 'all' || f.tab === 'pending') && reqs.length ? `
      <div class="a3-pending">
        <div style="font-size:14px;font-weight:700;">待審核綁定 ${reqs.length} 位 <span style="font-weight:400;font-size:13px;color:#5A5751;">請核對 LINE 名稱與名冊姓名是否同一人，避免有人認領別人的愿力表</span></div>
        ${reqs.map((r) => `
          <div class="a3-pendrow">
            <span><strong>${esc(r.lec.name)}</strong><br><small>${esc(r.lec.bindCode || r.lec.id)}${unitTag(r.lec)}</small></span>
            <span style="font-size:13px;">LINE 名稱：<strong>${esc(r.name || '（未提供）')}</strong></span>
            <span style="font-size:12px;color:#6B6862;">${fmtTime(r.at)}</span>
            <span style="display:flex;gap:6px;">
              <button type="button" class="v2-tbtn" data-action="bind-reject" data-id="${esc(r.lec.id)}" data-uid="${esc(r.uid)}">不是本人</button>
              <button type="button" class="v2-tbtn a3-primary" data-action="bind-approve" data-id="${esc(r.lec.id)}" data-uid="${esc(r.uid)}">確認綁定</button>
            </span>
          </div>`).join('')}
      </div>` : (f.tab === 'pending' && !preqs.length ? '<div class="v2-card v2-mute">目前沒有待處理的申請。</div>' : '');
    const profileBox = (f.tab === 'all' || f.tab === 'pending') && preqs.length ? renderProfileRequests(preqs) : '';

    const table = f.tab === 'pending' ? '' : `
      <div class="v2-card v2-tablecard">
        <div class="v2-filters">
          <div class="v2-search">${ic('search')}<input id="lectSearch" type="search" placeholder="搜尋姓名、綁定碼或電話" aria-label="搜尋講師" value="${esc(f.q)}"></div>
          <div class="v2-filters-r">
            <select id="lectUnit" ${HIDE} aria-label="單位"><option value="ALL">全部單位</option>${scopeUnits().map((u) => `<option ${f.unit === u ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select>
            <select id="lectLine" aria-label="LINE 綁定"><option value="ALL">LINE：全部</option><option value="bound" ${f.line === 'bound' ? 'selected' : ''}>已綁定</option><option value="unbound" ${f.line === 'unbound' ? 'selected' : ''}>未綁定</option></select>
            <select id="lectCare" aria-label="需要關心"><option value="ALL">狀況：全部</option><option value="nogoal" ${f.care === 'nogoal' ? 'selected' : ''}>未填目標</option><option value="month" ${f.care === 'month' ? 'selected' : ''}>本月未達成（${NOW_M} 月）</option><option value="waiting" ${f.care === 'waiting' ? 'selected' : ''}>申請或提問未答</option></select>
          </div>
        </div>
        ${selIds.length ? `
          <div class="v2-bulk"><strong>已選 ${selIds.length} 位</strong><span class="v2-bulk-sep"></span>
            <div class="v2-bulk-r">
              <button type="button" class="v2-btn v2-btn-text" data-action="clear-select">取消選取</button>
              ${can('view:remind') ? '<button type="button" class="v2-btn v2-btn-line" data-action="bulk-remind">LINE 提醒</button>' : ''}
              <button type="button" class="v2-btn v2-btn-primary" data-action="bulk-print">${ic('print')} 列印呈表</button>
            </div></div>` : ''}
        <div class="v2-tscroll"><div style="min-width:780px;">
          <div class="a3-thead a3-grid-lect${NO_UNIT ? ' nounit' : ''}"><span><input type="checkbox" class="v2-check" id="lectAll" ${allChecked ? 'checked' : ''} aria-label="全選"></span>${th('name', '講師')}${NO_UNIT ? '' : th('unit', '單位')}${th('mode', '立愿方式')}${th('line', 'LINE')}${th('rate', '年度達成率')}${th('status', '狀態')}</div>
          ${list.map((l) => {
            const st = { rate: rateOf[l.id] };
            return `<div class="a3-trow a3-grid-lect${NO_UNIT ? ' nounit' : ''} clickable ${state.drawer && state.drawer.id === l.id ? 'sel' : ''} ${l.status === 'disabled' ? 'off' : ''}" data-action="open-lecturer" data-id="${esc(l.id)}">
              <span><input type="checkbox" class="v2-check" data-select-id="${esc(l.id)}" ${state.selected[l.id] ? 'checked' : ''} aria-label="選取 ${esc(l.name)}"></span>
              <span class="v2-tname"><b>${esc(l.name)}</b><small>${esc(l.bindCode || l.id)}</small></span>
              ${NO_UNIT ? '' : `<span>${esc(l.unit)}</span>`}
              <span><span class="v2-tag ${l.inputMode === 'paper' ? 'tg-paper' : 'tg-digital'}">${l.inputMode === 'paper' ? '紙本組' : '電子自填'}</span></span>
              <span style="font-size:13px;color:${l.lineUid ? '#3F4D39' : '#8F3F22'};">${l.lineUid ? '✓ 已綁定' : '未綁定'}</span>
              <span class="v2-trate"><span class="v2-bar"><i style="width:${st.rate}%"></i></span><b>${st.rate}%</b></span>
              <span><span class="v2-tag ${l.status === 'disabled' ? 'st-none' : 'st-done'}">${l.status === 'disabled' ? '已停用' : '啟用'}</span></span>
            </div>`;
          }).join('') || '<div class="v2-mute" style="padding:24px;text-align:center;">沒有符合條件的講師</div>'}
        </div></div>
        <div class="v2-tfoot"><span>顯示 ${list.length} 位</span></div>
      </div>`;

    return `
      ${head(`講師名冊 · ${YEAR} 年度${isWide() || NO_UNIT ? '' : ` · ${esc(Object.keys(state.me.units).join('、'))}`}`, `${all.filter((l) => l.status !== 'disabled').length} 位講師`, `
        ${can('export:csv') ? `<button type="button" class="v2-btn v2-btn-line" data-action="export-csv">${ic('down')} 匯出 CSV</button>` : ''}
        ${can('lect:edit') ? `<button type="button" class="v2-btn v2-btn-primary" data-action="new-lecturer">${ic('plus')} 新增講師</button>` : ''}`)}
      <div class="a3-tabs" role="tablist" aria-label="名冊分類">${tabs.map(([k, t, n]) => `<button type="button" role="tab" aria-selected="${f.tab === k}" class="${f.tab === k ? 'on' : ''}" data-action="lect-tab" data-tab="${k}">${t} <em class="${k === 'pending' && n ? 'hot' : ''}">${n}</em></button>`).join('')}</div>
      <div class="a3-cols">
        <div style="flex:999 1 560px;min-width:0;display:flex;flex-direction:column;gap:12px;">${pendingBox}${profileBox}${table}</div>
        ${state.drawer ? renderDrawer() : ''}
      </div>`;
  }

  function renderProfileRequests(list) {
    return `
      <div class="a3-pending">
        <div style="font-size:14px;font-weight:700;">資料修改申請 ${list.length} 件 <span style="font-weight:400;font-size:13px;color:#5A5751;">講師在 LINE 提出；不會主動推播，講師下次在 LINE 傳訊息時會告訴他結果</span></div>
        ${list.map((l) => {
          const r = l.profileReq;
          const diffs = REQ_FIELDS.filter(([k]) => r[k]);
          const badUnit = r.unit && !unitsAll().includes(r.unit);
          return `
          <div class="a3-pendrow">
            <span><strong>${esc(l.name)}</strong><br><small>${esc(l.bindCode || l.id)}${unitTag(l)}</small></span>
            <span style="font-size:14px;line-height:1.7;min-width:0;overflow-wrap:anywhere;">
              ${diffs.map(([k, n]) => `${n}：${esc(l[k] || '未填')} → <strong>${esc(r[k])}</strong>`).join('<br>')}
              ${r.note ? `${diffs.length ? '<br>' : ''}其他：<strong>${esc(r.note)}</strong>` : ''}
              ${badUnit ? '<br><small style="color:#8F3F22;">這個單位已停用或改名，請開啟資料手動修改</small>' : ''}
            </span>
            <span style="font-size:12px;color:#6B6862;">${fmtTime(r.at)}</span>
            <span style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="v2-tbtn" data-action="profile-reject" data-id="${esc(l.id)}">退回</button>
              <button type="button" class="v2-tbtn" data-action="open-lecturer" data-id="${esc(l.id)}">開啟資料</button>
              <button type="button" class="v2-tbtn a3-primary" data-action="profile-approve" data-id="${esc(l.id)}">${diffs.length && !badUnit ? '照申請修改' : '已處理完成'}</button>
            </span>
          </div>`;
        }).join('')}
      </div>`;
  }

  function renderDrawer() {
    const d = state.drawer;
    const isNew = d.mode === 'new';
    const lec = isNew ? { name: '', unit: scopeUnits()[0] || '', inputMode: 'digital', phone: '', note: '', status: 'active' } : allLecturers().find((l) => l.id === d.id);
    if (!lec) return '';
    const manage = can('lect:manage', lec.unit) || isNew;
    const unitOpts = isWide() ? unitsAll() : scopeUnits();
    if (lec.unit && !unitOpts.includes(lec.unit)) unitOpts.push(lec.unit);
    const allUnitsForTransfer = can('lect:manage', lec.unit) ? Array.from(new Set([...unitOpts, ...unitsAll()])) : unitOpts;
    return `
      <aside class="v2-card a3-drawer" aria-label="${isNew ? '新增講師' : '編修講師'}">
        <div class="v2-row" style="align-items:flex-start;">
          <div><div class="v2-label">${isNew ? '新增講師' : '編修講師'}</div><div class="a3-serif-name">${esc(lec.name || '新講師')}</div></div>
          <button type="button" class="v2-iconbtn" aria-label="關閉" data-action="close-drawer">${ic('x')}</button>
        </div>
        <label class="v2-field">姓名<input id="dName" class="v2-input" value="${esc(lec.name)}" required></label>
        <label class="v2-field" ${unitOpts.length < 2 ? HIDE : ''}>所屬單位
          <select id="dUnit" class="v2-input">${allUnitsForTransfer.map((u) => `<option ${u === lec.unit ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select>
          ${isNew ? '' : '<span class="a3-hint">轉單位後，原單位負責人就看不到這位講師；歷史回報會一起移過去。</span>'}
        </label>
        ${isNew ? '<label class="v2-field">年度核心精進愿景<input id="dVision" class="v2-input" placeholder="選填，講師登入後也能自己填"></label>' : ''}
        <div class="v2-field">立愿方式
          <div class="v2-segtog a3-seg2">
            <button type="button" class="${lec.inputMode !== 'paper' ? 'on' : ''}" data-action="d-mode" data-mode="digital">電子自填</button>
            <button type="button" class="${lec.inputMode === 'paper' ? 'on' : ''}" data-action="d-mode" data-mode="paper">紙本組（代登）</button>
          </div>
          <input type="hidden" id="dMode" value="${lec.inputMode === 'paper' ? 'paper' : 'digital'}">
        </div>
        ${isNew ? '' : `
        <div class="a3-softbox">
          <div class="v2-row"><span><strong>綁定碼</strong>　${esc(lec.bindCode || '—')}</span>${manage ? '<button type="button" class="v2-tbtn" data-action="d-recode">重發新碼</button>' : ''}</div>
          <div class="v2-row"><span><strong>LINE</strong>　${lec.lineUid ? '已綁定' : '尚未綁定'}</span>${lec.lineUid && manage ? '<button type="button" class="v2-tbtn" data-action="d-unbind">解除綁定</button>' : (!lec.lineUid ? '<button type="button" class="v2-tbtn" data-action="d-printbind">列印雙聯（含綁定碼）</button>' : '')}</div>
        </div>`}
        <label class="v2-field">講師手機畫面
          <select id="dUiMode" class="v2-input">
            <option value="" ${!lec.uiMode ? 'selected' : ''}>讓講師第一次打開時自己選</option>
            <option value="home" ${lec.uiMode === 'home' ? 'selected' : ''}>家常版：字大、一次只問一題</option>
            <option value="general" ${lec.uiMode === 'general' ? 'selected' : ''}>一般版：一頁看到全部</option>
          </select>
          <span class="a3-hint">講師之後仍可自己換；以講師最後一次的選擇為準。</span>
        </label>
        <label class="v2-field">聯絡電話（選填，僅管理端可見）<input id="dPhone" class="v2-input" value="${esc(lec.phone || '')}" inputmode="tel"></label>
        <label class="v2-field">備註<textarea id="dNote" class="v2-input" rows="2">${esc(lec.note || '')}</textarea></label>
        <div style="display:flex;gap:8px;">
          ${!isNew && manage ? `<button type="button" class="v2-btn a3-danger" data-action="d-toggle-status">${lec.status === 'disabled' ? '恢復啟用' : '停用講師'}</button>` : ''}
          <button type="button" class="v2-btn v2-btn-primary" style="flex:1;" data-action="d-save">${isNew ? '建立講師' : '儲存變更'}</button>
        </div>
        <div class="a3-hint">停用不會刪除資料，可隨時恢復；每次變更都寫入操作紀錄。</div>
      </aside>`;
  }

  /* ================= PAPER 紙本代登 ================= */
  function emptyDraft() {
    return { name: '', unit: scopeUnits()[0] || '', vision: '', phone: '', goals: [{ title: '', krs: [emptyKr()] }] };
  }
  function emptyKr() {
    return { title: '', code: 'B', target: 12, unitLabel: '次', duration: 6, steps: 4, action: '', reason: '' };
  }
  function loadDraft() {
    if (state.paper.draft) return state.paper.draft;
    try { state.paper.draft = JSON.parse(localStorage.getItem(DRAFT_KEY)) || null; } catch { state.paper.draft = null; }
    if (!state.paper.draft) state.paper.draft = emptyDraft();
    if (NO_UNIT) state.paper.draft.unit = scopeUnits()[0] || ''; // 畫面上沒得選，草稿存的可能是改名前的
    return state.paper.draft;
  }
  function saveDraft() {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(state.paper.draft)); } catch { /* ignore */ }
  }
  function setByPath(obj, path, val) {
    const parts = path.split('.');
    let o = obj;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
    o[parts[parts.length - 1]] = val;
  }
  function draftToKr(k, i) {
    const type = (TYPE_CODES.find((t) => t[0] === k.code) || TYPE_CODES[1])[1];
    const kr = { id: `KR_${Date.now()}_${i}`, title: k.title.trim(), action: k.action.trim(), reason: k.reason.trim(), type, targetValue: 100, unitLabel: '%', monthlyValues: {}, reflections: {} };
    if (type === 'COUNT') { kr.targetValue = Math.max(1, Number(k.target) || 12); kr.unitLabel = (k.unitLabel || '次').trim(); }
    if (type === 'PERIODIC') { kr.durationMonths = Math.min(12, Math.max(3, Number(k.duration) || 6)); kr.targetValue = kr.durationMonths; }
    if (type === 'MILESTONE') { kr.targetValue = Math.max(2, Number(k.steps) || 4); kr.milestones = Array.from({ length: kr.targetValue }, (_, n) => `階段 ${n + 1}`); }
    if (type === 'QUALITATIVE') { kr.targetValue = 5; kr.unitLabel = '分'; }
    return kr;
  }
  function draftErrors(d, step) {
    const errs = [];
    if (step >= 1) {
      if (!d.name.trim()) errs.push('請填講師姓名');
      if (!d.unit) errs.push('請選單位');
      const dup = allLecturers().find((l) => l.name === d.name.trim() && l.unit === d.unit);
      if (dup) errs.push(`${NO_UNIT ? '名冊' : d.unit} 已有「${d.name.trim()}」，若是同一人請到名冊編修`);
    }
    if (step >= 2) {
      const goals = d.goals.filter((g) => g.title.trim());
      if (!goals.length) errs.push('至少要有一個大目標');
      goals.forEach((g, gi) => { if (!g.krs.some((k) => k.title.trim())) errs.push(`大目標 ${gi + 1} 至少要有一項小目標`); });
    }
    return errs;
  }

  function renderPaper() {
    const tab = state.paper.tab;
    return `
      ${head('紙本代登', tab === 'new' ? '紙本立愿建檔' : `${state.paper.month} 月進度代登`, '')}
      <div class="a3-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${tab === 'new'}" class="${tab === 'new' ? 'on' : ''}" data-action="paper-tab" data-tab="new">新講師建檔</button>
        <button type="button" role="tab" aria-selected="${tab === 'monthly'}" class="${tab === 'monthly' ? 'on' : ''}" data-action="paper-tab" data-tab="monthly">月度批次代登</button>
      </div>
      ${tab === 'new' ? renderPaperWizard() : renderPaperMonthly()}`;
  }

  function renderPaperWizard() {
    const d = loadDraft();
    const step = state.paper.step;
    if (state.paper.created) {
      const lec = allLecturers().find((l) => l.id === state.paper.created);
      return `<section class="v2-card a3-done">
        <div class="a3-done-ic">✓</div>
        <h2 class="a3-h2">已建立 ${esc(lec ? lec.name : '')} 的愿力表</h2>
        <p>綁定碼 <strong class="a3-code">${esc(lec ? lec.bindCode : '')}</strong>　講師日後想改用手機，可在 LINE 輸入這組碼申請綁定。</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
          <button type="button" class="v2-btn v2-btn-line" data-action="print-one" data-id="${esc(state.paper.created)}" data-layout="dual">${ic('print')} 列印雙聯（講師留存聯含綁定碼）</button>
          <button type="button" class="v2-btn v2-btn-primary" data-action="paper-again">再建一位</button>
        </div></section>`;
    }
    const steps = ['基本資料', '目標與小目標', '確認建檔'];
    let body = '';
    if (step === 1) {
      body = `
        <div class="a3-form2">
          <label class="v2-field">講師姓名<input class="v2-input" data-pf="name" value="${esc(d.name)}" placeholder="照紙本上的簽名填寫"></label>
          <label class="v2-field" ${HIDE}>所屬單位<select class="v2-input" data-pf="unit">${scopeUnits().map((u) => `<option ${u === d.unit ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select></label>
          <label class="v2-field" style="grid-column:1/-1;">年度核心精進愿景<input class="v2-input" data-pf="vision" value="${esc(d.vision)}" placeholder="紙本第一欄"></label>
          <label class="v2-field">聯絡電話（選填）<input class="v2-input" data-pf="phone" value="${esc(d.phone)}" inputmode="tel"></label>
        </div>`;
    } else if (step === 2) {
      body = `
        <div class="a3-codes">紙本類型代號：${TYPE_CODES.map(([c, , n]) => `<span><b>${c}</b> ${n}</span>`).join('')}</div>
        ${d.goals.map((g, gi) => `
          <div class="a3-goalbox">
            <div class="v2-row"><label class="v2-field" style="flex:1;">大目標 ${gi + 1}<input class="v2-input" data-pf="goals.${gi}.title" value="${esc(g.title)}"></label>
              ${d.goals.length > 1 ? `<button type="button" class="v2-tbtn" data-action="pw-del-goal" data-gi="${gi}">刪除</button>` : ''}</div>
            ${g.krs.map((k, ki) => `
              <div class="a3-krbox">
                <div class="a3-krhead">
                  <label class="v2-field" style="flex:1;">小目標 ${gi + 1}-${ki + 1}<input class="v2-input" data-pf="goals.${gi}.krs.${ki}.title" value="${esc(k.title)}"></label>
                  <div class="v2-field">類型<div class="a3-codebtns">${TYPE_CODES.map(([c, , n]) => `<button type="button" title="${n}" class="${k.code === c ? 'on' : ''}" data-action="pw-code" data-gi="${gi}" data-ki="${ki}" data-code="${c}">${c}</button>`).join('')}</div></div>
                  ${g.krs.length > 1 ? `<button type="button" class="v2-iconbtn" aria-label="刪除小目標" data-action="pw-del-kr" data-gi="${gi}" data-ki="${ki}">${ic('x')}</button>` : ''}
                </div>
                <div class="a3-form3">
                  ${k.code === 'B' ? `<label class="v2-field">全年目標次數<input class="v2-input" type="number" min="1" data-pf="goals.${gi}.krs.${ki}.target" value="${esc(k.target)}"></label><label class="v2-field">單位<input class="v2-input" data-pf="goals.${gi}.krs.${ki}.unitLabel" value="${esc(k.unitLabel)}"></label>` : ''}
                  ${k.code === 'C' ? `<label class="v2-field">完成期限（月）<select class="v2-input" data-pf="goals.${gi}.krs.${ki}.duration">${[3, 6, 9, 12].map((n) => `<option ${Number(k.duration) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>` : ''}
                  ${k.code === 'D' ? `<label class="v2-field">階段數<input class="v2-input" type="number" min="2" max="8" data-pf="goals.${gi}.krs.${ki}.steps" value="${esc(k.steps)}"></label>` : ''}
                  <label class="v2-field">實際做法<input class="v2-input" data-pf="goals.${gi}.krs.${ki}.action" value="${esc(k.action)}"></label>
                  <label class="v2-field">原因與考量<input class="v2-input" data-pf="goals.${gi}.krs.${ki}.reason" value="${esc(k.reason)}"></label>
                </div>
              </div>`).join('')}
            ${g.krs.length < 4 ? `<button type="button" class="a3-addbtn" data-action="pw-add-kr" data-gi="${gi}">${ic('plus')} 加一項小目標</button>` : ''}
          </div>`).join('')}
        ${d.goals.length < 3 ? `<button type="button" class="a3-addbtn" data-action="pw-add-goal">${ic('plus')} 加一個大目標</button>` : ''}`;
    } else {
      body = `
        <div class="a3-softbox" style="gap:6px;">
          <div><strong>${esc(d.name)}</strong>${unitTag(d)}${d.phone ? ` · ${esc(d.phone)}` : ''}</div>
          <div class="v2-mute">愿景：${esc(d.vision || '（未填）')}</div>
        </div>
        ${d.goals.filter((g) => g.title.trim()).map((g, gi) => `
          <div class="a3-confirm"><strong>${gi + 1}. ${esc(g.title)}</strong>
            <ul>${g.krs.filter((k) => k.title.trim()).map((k) => `<li><span class="a3-code sm">${k.code}</span> ${esc(k.title)}<small>${k.code === 'B' ? ` · 全年 ${esc(k.target)} ${esc(k.unitLabel)}` : ''}${k.code === 'C' ? ` · ${esc(k.duration)} 個月` : ''}${k.code === 'D' ? ` · ${esc(k.steps)} 階段` : ''}</small></li>`).join('')}</ul></div>`).join('')}
        <div class="a3-hint">建檔後會自動產生綁定碼，並寫入操作紀錄。</div>`;
    }
    const errs = draftErrors(d, step === 3 ? 2 : step);
    return `
      <section class="v2-card a3-wizard">
        <ol class="a3-steps">${steps.map((s, i) => `<li class="${i + 1 === step ? 'on' : (i + 1 < step ? 'done' : '')}"><span>${i + 1 < step ? '✓' : i + 1}</span>${s}</li>`).join('')}</ol>
        ${body}
        <div class="a3-wizfoot">
          <span class="a3-hint">草稿自動儲存在這台裝置${d.name ? `（${esc(d.name)}）` : ''}。</span>
          <span style="display:flex;gap:8px;">
            <button type="button" class="v2-btn v2-btn-text" data-action="pw-reset">清空重填</button>
            ${step > 1 ? '<button type="button" class="v2-btn v2-btn-line" data-action="pw-prev">上一步</button>' : ''}
            ${step < 3 ? '<button type="button" class="v2-btn v2-btn-primary" data-action="pw-next">下一步</button>' : `<button type="button" class="v2-btn v2-btn-deep" ${errs.length ? 'disabled' : ''} data-action="pw-create">建立愿力表</button>`}
          </span>
        </div>
        <div id="pwErr" class="a3-err" role="alert"></div>
      </section>`;
  }

  function monthInput(lec, kr, m) {
    const key = `${lec.id}|${kr.id}`;
    const edits = state.paper.edits || {};
    const v = key in edits ? edits[key] : (kr.monthlyValues || {})[m];
    const val = v === undefined || v === null ? '' : v;
    const attrs = `data-mv="${esc(lec.id)}|${esc(kr.id)}" aria-label="${esc(lec.name)} ${esc(kr.title)}"`;
    if (kr.type === 'PERIODIC') {
      return `<select class="a3-mv" ${attrs}><option value="">—</option>${[[100, '達成'], [50, '部分'], [0, '未達']].map(([n, t]) => `<option value="${n}" ${String(val) === String(n) ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
    }
    if (kr.type === 'MILESTONE') {
      const n = Math.max(1, Number(kr.targetValue) || 4);
      return `<select class="a3-mv" ${attrs}><option value="">—</option>${Array.from({ length: n + 1 }, (_, i) => `<option value="${i}" ${String(val) === String(i) ? 'selected' : ''}>第 ${i} 階段</option>`).join('')}</select>`;
    }
    if (kr.type === 'QUALITATIVE') {
      return `<select class="a3-mv" ${attrs}><option value="">—</option>${[1, 2, 3, 4, 5].map((i) => `<option value="${i}" ${String(val) === String(i) ? 'selected' : ''}>${i} 分</option>`).join('')}</select>`;
    }
    const max = kr.type === 'PERCENT' ? 100 : 999;
    return `<span class="a3-mvwrap"><input class="a3-mv" type="number" min="0" max="${max}" inputmode="numeric" value="${esc(val)}" ${attrs}><small>${kr.type === 'PERCENT' ? '%' : esc(kr.unitLabel || '次')}</small></span>`;
  }

  function renderPaperMonthly() {
    const m = state.paper.month;
    const unit = state.paper.unit;
    const lecs = scopeLecturers().filter((l) => l.inputMode === 'paper' && (unit === 'ALL' || l.unit === unit)).sort((a, b) => a.unit.localeCompare(b.unit, 'zh-Hant') || a.name.localeCompare(b.name, 'zh-Hant'));
    const done = lecs.filter((l) => E.reportStatus(l, m) === 'done').length;
    const locked = E.isMonthLocked(YEAR, m);
    return `
      <section class="v2-card v2-tablecard">
        <div class="v2-filters">
          <div class="v2-filters-r">
            <select id="pmMonth" aria-label="月份">${Array.from({ length: NOW_M }, (_, i) => i + 1).map((mm) => `<option value="${mm}" ${mm === m ? 'selected' : ''}>${mm} 月</option>`).join('')}</select>
            <select id="pmUnit" ${HIDE} aria-label="單位"><option value="ALL">全部單位</option>${scopeUnits().map((u) => `<option ${unit === u ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select>
          </div>
          <span style="font-size:13px;">已完成 ${done} / ${lecs.length} 位${locked ? ' · <span class="v2-tag st-part">已過截止日，代登會記錄為補登</span>' : ''}</span>
        </div>
        <div class="a3-hint" style="padding:0 16px 8px;">照紙本逐格輸入；跳到下一格用 Tab。紙本上沒寫的請留空，不要填 0。</div>
        ${lecs.length ? lecs.map((l) => `
          <div class="a3-pmlec">
            <div class="a3-pmname"><strong>${esc(l.name)}</strong><small>${NO_UNIT ? '' : `${esc(l.unit)} · `}<span class="${STATUS[E.reportStatus(l, m)][1]}">${STATUS[E.reportStatus(l, m)][0]}</span></small></div>
            <div class="a3-pmkrs">${(l.goals || []).flatMap((g) => (g.krs || []).map((k) => `
              <label class="a3-pmkr"><span><span class="a3-code sm">${(TYPE_CODES.find((t) => t[1] === k.type) || ['?'])[0]}</span> ${esc(k.title)}</span>${monthInput(l, k, m)}</label>`)).join('') || '<span class="v2-mute">尚未設定小目標</span>'}</div>
          </div>`).join('') : '<div class="v2-mute" style="padding:24px;text-align:center;">沒有紙本組講師。到「講師名冊」把立愿方式改為紙本組，或先在「新講師建檔」建立。</div>'}
        ${lecs.length ? `<div class="a3-stickybar"><span id="pmDirty" class="v2-mute">尚未修改</span><button type="button" class="v2-btn v2-btn-primary" data-action="pm-save">儲存 ${m} 月代登</button></div>` : ''}
      </section>`;
  }

  /* ================= PRINT 呈表列印 ================= */
  function printTargets() {
    const p = state.print;
    let list;
    if (p.mode === 'selected') list = scopeLecturers(true).filter((l) => state.selected[l.id]);
    else if (p.mode === 'units') list = scopeLecturers(true).filter((l) => NO_UNIT || p.units[l.unit]);
    else list = [];
    if (p.skipDisabled) list = list.filter((l) => l.status !== 'disabled');
    return list;
  }
  function printOpts(list) {
    const p = state.print;
    const s = settings();
    const notes = {};
    if (p.notes) list.forEach((l) => { const n = latestNote(l); if (n) notes[l.id] = n.text; });
    return { layout: p.layout || s.print.defaultLayout, blank: p.mode === 'blank', copies: p.copies, sort: p.sort, summary: p.summary && p.mode !== 'blank', notes, title: s.print.title, subtitle: s.print.subtitle, year: YEAR };
  }

  function renderPrint() {
    const p = state.print;
    const s = settings();
    if (!p.layout) p.layout = s.print.defaultLayout || 'single';
    const units = scopeUnits();
    if (p.mode === 'units' && !Object.keys(p.units).length) units.forEach((u) => { p.units[u] = true; });
    const list = printTargets();
    const selCount = Object.keys(state.selected).filter((k) => state.selected[k]).length;
    const logs = objVals(S.get('printLogs')).sort((a, b) => b.t - a.t).slice(0, 8);
    const pages = p.mode === 'blank' ? p.copies : list.length + (p.summary ? new Set(list.map((l) => l.unit)).size : 0);
    return `
      ${head('呈表列印中心', '列印愿力表', '')}
      <div class="a3-cols">
        <section class="v2-card a3-panel" style="flex:1 1 420px;">
          <div class="v2-field">要印什麼
            <div class="a3-radiocards">
              ${[NO_UNIT ? ['units', '全部講師', '整份名冊一起印，法會前最常用'] : ['units', '依單位', '整個單位一起印，法會前最常用'], ['selected', '名冊勾選', `在講師名冊勾選的 ${selCount} 位`], ['blank', '空白表', '給還沒建檔的講師手寫']].filter(([k]) => k !== 'blank' || can('print:blank')).map(([k, t, d]) => `
                <button type="button" class="${p.mode === k ? 'on' : ''}" data-action="pr-mode" data-mode="${k}"><b>${t}</b><small>${d}</small></button>`).join('')}
            </div>
          </div>
          ${p.mode === 'units' && !NO_UNIT ? `<div class="v2-field">單位<div class="a3-checks">${units.map((u) => `<label><input type="checkbox" class="v2-check" data-pr-unit="${esc(u)}" ${p.units[u] ? 'checked' : ''}> ${esc(u)} <small>${scopeLecturers().filter((l) => l.unit === u).length} 位</small></label>`).join('')}</div></div>` : ''}
          ${p.mode === 'selected' && !selCount ? '<div class="a3-warnbox">還沒勾選講師。到「講師名冊」勾選後按「列印呈表」。</div>' : ''}
          ${p.mode === 'blank' ? `<label class="v2-field">份數<input id="prCopies" class="v2-input" type="number" min="1" max="200" value="${p.copies}"></label>` : ''}
          <div class="v2-field">版型
            <div class="v2-segtog a3-seg2">
              <button type="button" class="${p.layout === 'single' ? 'on' : ''}" data-action="pr-layout" data-layout="single">單聯 · A4 橫式</button>
              <button type="button" class="${p.layout === 'dual' ? 'on' : ''}" data-action="pr-layout" data-layout="dual">雙聯 · A4 直式</button>
            </div>
            <span class="a3-hint">${p.layout === 'dual' ? `上聯呈${NO_UNIT ? '母堂' : '單位'}、下聯講師留存（含綁定碼），沿虛線裁開。` : '一人一張，適合呈表與歸檔。'}</span>
          </div>
          ${p.mode !== 'blank' ? `
          <div class="v2-field">選項
            <div class="a3-checks col">
              <label><input type="checkbox" class="v2-check" data-pr-opt="summary" ${p.summary ? 'checked' : ''}> ${NO_UNIT ? '前面' : '每個單位前'}加一頁彙總（人數、回報率、星級分布）</label>
              ${can('view:reflections') ? `<label><input type="checkbox" class="v2-check" data-pr-opt="notes" ${p.notes ? 'checked' : ''}> 印上檢閱者給的勉勵</label>` : ''}
              <label><input type="checkbox" class="v2-check" data-pr-opt="skipDisabled" ${p.skipDisabled ? 'checked' : ''}> 略過已停用講師</label>
            </div>
          </div>
          <label class="v2-field">排序<select id="prSort" class="v2-input">${NO_UNIT ? '' : `<option value="unit" ${p.sort === 'unit' ? 'selected' : ''}>單位 → 姓名</option>`}<option value="name" ${p.sort === 'name' ? 'selected' : ''}>姓名筆畫</option><option value="rate" ${p.sort === 'rate' ? 'selected' : ''}>達成率高到低</option></select></label>` : ''}
          <div class="a3-printsum"><span>共 <strong>${pages}</strong> 頁${p.mode !== 'blank' ? ` · ${list.length} 位講師` : ''}</span>
            <button type="button" class="v2-btn v2-btn-primary" ${pages ? '' : 'disabled'} data-action="pr-go">${ic('print')} 預覽並列印</button></div>
          <div class="a3-hint">列印對話框請選「無邊界／邊界：無」、縮放 100%。</div>
        </section>
        <section class="v2-card a3-panel" style="flex:1 1 340px;">
          <h2 class="a3-h2">列印紀錄</h2>
          ${logs.length ? logs.map((g) => `<div class="a3-logrow"><span><strong>${esc(g.what)}</strong><small>${fmtTime(g.t)} · ${esc(g.who)} · ${g.layout === 'dual' ? '雙聯' : '單聯'} · ${g.count} 頁</small></span>${g.ids ? `<button type="button" class="v2-tbtn" data-action="pr-reprint" data-id="${esc(g.id)}">重印</button>` : ''}</div>`).join('') : '<div class="v2-mute" style="font-size:13px;">還沒有列印紀錄。</div>'}
        </section>
      </div>`;
  }

  function doPrint(list, opts, what) {
    if (!global.VowPrint) { showToast('列印模組未載入'); return; }
    const html = global.VowPrint.render(list.length ? list : [{}], opts);
    global.VowPrint.print(html, opts.layout);
    const count = opts.blank ? opts.copies : list.length;
    S.push('printLogs', { t: Date.now(), uid: state.me.uid, who: state.me.name, what, layout: opts.layout, count, ids: opts.blank ? null : list.map((l) => l.id).join(','), blank: Boolean(opts.blank) });
  }

  /* ================= REMIND LINE 提醒 ================= */
  function fillTpl(tpl, lec, m) {
    const pending = (lec.goals || []).reduce((a, g) => a + (g.krs || []).filter((k) => { const v = (k.monthlyValues || {})[m]; return v === undefined || v === null || v === ''; }).length, 0);
    const dl = E.deadlineOf(YEAR, m);
    return String(tpl || '')
      .replace(/\{姓名\}/g, lec.name || '')
      .replace(/\{單位\}/g, lec.unit || '')
      .replace(/\{月份\}/g, `${m} 月`)
      .replace(/\{未回報數\}/g, String(pending))
      .replace(/\{截止日\}/g, `${dl.getMonth() + 1}/${dl.getDate()}`)
      .replace(/\{年度\}/g, String(YEAR));
  }
  function lastReminded(lecId) {
    let t = 0;
    objVals(S.get('reminderLogs')).forEach((g) => { if (g.ids && String(g.ids).split(',').includes(lecId) && g.t > t) t = g.t; });
    return t;
  }
  function remindTargets() {
    const r = state.remind;
    const m = NOW_M;
    let list = scopeLecturers().filter((l) => r.unit === 'ALL' || l.unit === r.unit);
    if (r.status === 'pending') list = list.filter((l) => ['todo', 'part'].includes(E.reportStatus(l, m)));
    if (r.status === 'todo') list = list.filter((l) => E.reportStatus(l, m) === 'todo');
    if (r.status === 'care') list = list.filter((l) => ['todo', 'none'].includes(E.reportStatus(l, LAST_M)) && (LAST_M < 2 || ['todo', 'none'].includes(E.reportStatus(l, LAST_M - 1))));
    if (r.status === 'selected') list = list.filter((l) => state.selected[l.id]);
    if (r.excl7) list = list.filter((l) => Date.now() - lastReminded(l.id) > 7 * DAY);
    return list;
  }

  function renderRemind() {
    const r = state.remind;
    const s = settings();
    const list = remindTargets();
    const bound = list.filter((l) => l.lineUid);
    const unbound = list.filter((l) => !l.lineUid);
    const sample = bound[0] || list[0] || { name: '王小明', unit: scopeUnits()[0] || '', goals: [] };
    const text = r.text || `${s.line.greeting}\n${s.line.body}`;
    const rules = objVals(S.get('reminderRules')).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const logs = objVals(S.get('reminderLogs')).filter((g) => isWide() || !g.unit || inScope(g.unit)).sort((a, b) => b.t - a.t).slice(0, 8);
    const RULE_COND = { pending: '本月未完成', todo: '本月完全未回報', all: '全部已綁定' };
    const ruleWhen = (x) => (x.day === 'deadline-1' ? '截止前一天' : x.day === 'quarter' ? '每季第一天' : `每月 ${x.day} 日`) + ` ${x.hour || 19}:00`;
    return `
      ${head('LINE 提醒中心', `${NOW_M} 月提醒`, '')}
      <div class="a3-cols">
        <section class="v2-card a3-panel" style="flex:1 1 440px;">
          <h2 class="a3-h2">1. 誰要收到</h2>
          <div class="a3-form2">
            <label class="v2-field" ${HIDE}>單位<select id="rmUnit" class="v2-input"><option value="ALL">我負責的全部單位</option>${scopeUnits().map((u) => `<option ${r.unit === u ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select></label>
            <label class="v2-field">條件<select id="rmStatus" class="v2-input">
              ${[['pending', `${NOW_M} 月尚未完成（含部分）`], ['todo', `${NOW_M} 月完全未回報`], ['care', '連續兩個月沒回報（需要關心）'], ['selected', '名冊勾選的講師'], ['all', '全部講師']].map(([k, t]) => `<option value="${k}" ${r.status === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
          </div>
          <label class="a3-checks"><span><input type="checkbox" class="v2-check" id="rmExcl7" ${r.excl7 ? 'checked' : ''}> 排除 7 天內已提醒過的人</span></label>
          <div class="a3-targets">
            <div><strong>${bound.length}</strong> 位會收到 LINE</div>
            <div class="${unbound.length ? 'warn' : ''}"><strong>${unbound.length}</strong> 位沒綁 LINE，需要電話或當面提醒 ${unbound.length ? '<button type="button" class="a3-linkbtn dark" data-action="rm-unbound-csv">下載名單</button>' : ''}</div>
          </div>
          ${list.length ? `<div class="a3-namechips">${list.slice(0, 40).map((l) => `<span class="${l.lineUid ? '' : 'off'}">${esc(l.name)}</span>`).join('')}${list.length > 40 ? `<span>…等 ${list.length} 位</span>` : ''}</div>` : '<div class="v2-mute" style="font-size:13px;">沒有符合條件的講師。</div>'}
          <h2 class="a3-h2">2. 傳什麼</h2>
          <div class="v2-segtog a3-seg2">
            <button type="button" class="${r.kind === 'reminder' ? 'on' : ''}" data-action="rm-kind" data-kind="reminder">回報提醒卡</button>
            <button type="button" class="${r.kind === 'stars' ? 'on' : ''}" data-action="rm-kind" data-kind="stars">星級鼓勵卡</button>
          </div>
          <label class="v2-field">卡片上方的文字（可用 {姓名}${NO_UNIT ? '' : '{單位}'}{月份}{未回報數}{截止日}）<textarea id="rmText" class="v2-input" rows="3">${esc(text)}</textarea></label>
          <div class="a3-bubble"><small>預覽（${esc(sample.name)}）</small>${esc(fillTpl(text, sample, NOW_M)).replace(/\n/g, '<br>')}<div class="a3-bubble-card">${r.kind === 'stars' ? '★ 年度星級卡' : `${NOW_M} 月回報卡 · 一鍵開啟回報`}</div></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${state.mode === 'firebase' ? '<button type="button" class="v2-btn v2-btn-line" data-action="rm-test">先傳給自己看</button>' : ''}
            <button type="button" class="v2-btn v2-btn-primary" style="flex:1;" ${bound.length ? '' : 'disabled'} data-action="rm-send">${ic('line')} 傳送給 ${bound.length} 位</button>
          </div>
          <div class="a3-hint">每位講師個別收到自己的卡片，不會出現在群組；每次傳送都記錄在下方。</div>
        </section>
        <div style="flex:1 1 340px;display:flex;flex-direction:column;gap:12px;">
          <section class="v2-card a3-panel">
            <div class="v2-row"><h2 class="a3-h2">自動提醒排程</h2>${can('remind:rules') ? '<button type="button" class="v2-tbtn" data-action="rule-add">新增</button>' : ''}</div>
            ${rules.map((x) => `
              <div class="a3-rule ${x.active ? '' : 'off'}">
                <span><strong>${esc(ruleWhen(x))}</strong><small>${esc(RULE_COND[x.target] || x.target)} · ${x.kind === 'stars' ? '星級卡' : '提醒卡'}</small></span>
                ${can('remind:rules') ? `<span style="display:flex;gap:6px;align-items:center;">
                  <button type="button" class="v2-tbtn" data-action="rule-edit" data-id="${esc(x.id)}">編輯</button>
                  <button type="button" role="switch" aria-checked="${Boolean(x.active)}" class="a3-switch ${x.active ? 'on' : ''}" data-action="rule-toggle" data-id="${esc(x.id)}" aria-label="啟用"><i></i></button></span>` : `<span class="v2-tag ${x.active ? 'st-done' : 'st-none'}">${x.active ? '啟用' : '停用'}</span>`}
              </div>
              ${state.remind.editRule === x.id ? renderRuleForm(x) : ''}`).join('') || '<div class="v2-mute" style="font-size:13px;">尚未設定排程。</div>'}
            ${state.remind.editRule === '__new' ? renderRuleForm({ id: '__new', day: 25, hour: 19, target: 'pending', kind: 'reminder', active: true }) : ''}
            <div class="a3-hint">排程由 LINE 機器人每天台北時間整點檢查並自動送出，只會傳給已綁定 LINE 的講師。</div>
          </section>
          <section class="v2-card a3-panel">
            <h2 class="a3-h2">傳送紀錄</h2>
            ${logs.length ? logs.map((g) => `<div class="a3-logrow"><span><strong>${esc(g.what || '提醒')}</strong><small>${fmtTime(g.t)} · ${esc(g.who)} · 成功 ${g.ok || 0}${g.fail ? ` · 失敗 ${g.fail}` : ''}</small></span></div>`).join('') : '<div class="v2-mute" style="font-size:13px;">還沒有傳送紀錄。</div>'}
          </section>
        </div>
      </div>`;
  }
  function renderRuleForm(x) {
    return `<div class="a3-ruleform" data-rule-id="${esc(x.id)}">
      <label class="v2-field">時間<select id="rfWhen" class="v2-input"><option value="day" ${x.day !== 'deadline-1' && x.day !== 'quarter' ? 'selected' : ''}>每月固定日</option><option value="deadline-1" ${x.day === 'deadline-1' ? 'selected' : ''}>截止前一天</option><option value="quarter" ${x.day === 'quarter' ? 'selected' : ''}>每季第一天</option></select></label>
      <label class="v2-field">日<input id="rfDay" class="v2-input" type="number" min="1" max="28" value="${esc(typeof x.day === 'number' ? x.day : 25)}"></label>
      <label class="v2-field">時<input id="rfHour" class="v2-input" type="number" min="6" max="22" value="${esc(x.hour || 19)}"></label>
      <label class="v2-field">對象<select id="rfCond" class="v2-input"><option value="pending" ${x.target === 'pending' ? 'selected' : ''}>本月未完成（提醒卡）</option><option value="todo" ${x.target === 'todo' ? 'selected' : ''}>本月完全未回報（提醒卡）</option><option value="stars" ${x.target === 'all' ? 'selected' : ''}>全部已綁定（星級卡）</option></select></label>
      <div style="display:flex;gap:6px;grid-column:1/-1;justify-content:flex-end;">
        ${x.id !== '__new' ? `<button type="button" class="v2-tbtn" data-action="rule-del" data-id="${esc(x.id)}">刪除</button>` : ''}
        <button type="button" class="v2-tbtn" data-action="rule-cancel">取消</button>
        <button type="button" class="v2-tbtn a3-primary" data-action="rule-save" data-id="${esc(x.id)}">儲存</button>
      </div></div>`;
  }

  /* ================= USERS 使用者與權限 ================= */
  function renderUsers() {
    const admins = objVals(S.get('admins')).sort((a, b) => (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0) || Object.keys(ROLES).indexOf(a.role) - Object.keys(ROLES).indexOf(b.role));
    const invites = objVals(S.get('invites')).filter((i) => !i.usedBy && (!i.expiresAt || i.expiresAt > Date.now())).sort((a, b) => b.createdAt - a.createdAt);
    const sysActive = admins.filter((a) => a.role === 'sys' && a.status === 'active').length;
    const inv = state.users.invite;
    const u = state.users;
    const editRow = (a) => {
      const e = u.editDraft;
      return `<div class="a3-useredit">
        <label class="v2-field">姓名<input id="ueName" class="v2-input" value="${esc(e.name)}"></label>
        <label class="v2-field">角色<select id="ueRole" class="v2-input">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${e.role === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label>
        ${['unit', 'paper', 'viewer'].includes(e.role) && !NO_UNIT ? `<div class="v2-field" style="grid-column:1/-1;">管轄單位<div class="a3-checks">${unitsAll().map((n) => `<label><input type="checkbox" class="v2-check" data-ue-unit="${esc(n)}" ${e.units[n] ? 'checked' : ''}> ${esc(n)}</label>`).join('')}</div></div>` : ''}
        ${e.role === 'unit' ? `<label class="a3-checks" style="grid-column:1/-1;"><span><input type="checkbox" class="v2-check" id="ueRemind" ${e.remind ? 'checked' : ''}> 提醒負責人：簡易模式多一頁「記錄與提醒」，可以看誰還沒記、用 LINE 提醒（沒有提醒負責人時，由總管理員提醒）</span></label>` : ''}
        <label class="v2-field">狀態<select id="ueStatus" class="v2-input">${[['active', '啟用'], ['pending', '待啟用'], ['disabled', '停用']].map(([k, t]) => `<option value="${k}" ${e.status === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <div style="display:flex;gap:6px;align-items:flex-end;justify-content:flex-end;">
          <button type="button" class="v2-tbtn" data-action="ue-cancel">取消</button>
          <button type="button" class="v2-tbtn a3-primary" data-action="ue-save" data-uid="${esc(a.id)}">儲存</button>
        </div></div>`;
    };
    return `
      ${head('使用者與權限 · 僅系統管理員', `${admins.filter((a) => a.status === 'active').length} 位管理者`, '')}
      ${sysActive < 2 ? '<div class="a3-warnbox">目前只有 1 位系統管理員。建議再邀請一位，避免帳號遺失時無人能管理。</div>' : ''}
      <div class="a3-cols">
        <section class="v2-card v2-tablecard" style="flex:999 1 560px;">
          <div class="a3-thead a3-grid-users${NO_UNIT ? ' nounit' : ''}"><span>姓名</span><span>角色</span>${NO_UNIT ? '' : '<span>管轄單位</span>'}<span>狀態</span><span>最近登入</span><span></span></div>
          ${admins.map((a) => `
            <div class="a3-trow a3-grid-users${NO_UNIT ? ' nounit' : ''} ${a.status === 'pending' ? 'hl' : ''} ${a.status === 'disabled' ? 'off' : ''}">
              <span class="v2-tname"><b>${esc(a.name)}${a.id === state.me.uid ? '（你）' : ''}</b><small>${esc(a.lineName || '')}</small></span>
              <span>${esc(ROLES[a.role] ? ROLES[a.role].label : a.role)}</span>
              ${NO_UNIT ? '' : `<span style="font-size:13px;">${['sys', 'super'].includes(a.role) ? '全部' : esc(Object.keys(a.units || {}).join('、') || '—')}</span>`}
              <span><span class="v2-tag ${a.status === 'active' ? 'st-done' : a.status === 'pending' ? 'st-part' : 'st-none'}">${{ active: '啟用', pending: '待啟用', disabled: '停用' }[a.status] || a.status}</span></span>
              <span style="font-size:12px;color:#6B6862;">${fmtTime(a.lastLogin)}</span>
              <span style="display:flex;gap:6px;justify-content:flex-end;">
                ${a.status === 'pending' ? `<button type="button" class="v2-tbtn a3-primary" data-action="ue-activate" data-uid="${esc(a.id)}">啟用</button>` : ''}
                <button type="button" class="v2-tbtn" data-action="ue-edit" data-uid="${esc(a.id)}">編輯</button>
              </span>
            </div>
            ${u.edit === a.id ? editRow(a) : ''}`).join('') || '<div class="v2-mute" style="padding:20px;">還沒有其他管理者。</div>'}
        </section>
        <aside style="flex:1 1 340px;display:flex;flex-direction:column;gap:12px;">
          <section class="v2-card a3-panel">
            <h2 class="a3-h2">邀請新的管理者</h2>
            <label class="v2-field">對方姓名<input id="ivName" class="v2-input" value="${esc(inv.name)}" placeholder="例：林志成"></label>
            <label class="v2-field">角色<select id="ivRole" class="v2-input">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${inv.role === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select><span class="a3-hint">${esc(ROLES[inv.role].desc)}</span></label>
            ${['unit', 'paper', 'viewer'].includes(inv.role) && !NO_UNIT ? `<div class="v2-field">管轄單位<div class="a3-checks">${unitsAll().map((n) => `<label><input type="checkbox" class="v2-check" data-iv-unit="${esc(n)}" ${inv.units[n] ? 'checked' : ''}> ${esc(n)}</label>`).join('')}</div></div>` : ''}
            <button type="button" class="v2-btn v2-btn-primary" data-action="iv-create">產生邀請連結</button>
            ${u.inviteResult ? `<div class="a3-okbox" style="word-break:break-all;">邀請連結（7 天內有效、限用一次）：<br><strong>${esc(u.inviteResult)}</strong><br><button type="button" class="v2-tbtn" data-action="iv-copy">複製連結</button></div>` : ''}
            <div class="a3-hint">對方用 LINE 開啟連結並登入後，會出現在左側清單的「待啟用」，你按「啟用」才生效。</div>
          </section>
          <section class="v2-card a3-panel">
            <h2 class="a3-h2">未使用的邀請</h2>
            ${invites.length ? invites.map((i) => `<div class="a3-logrow"><span><strong>${esc(i.name)}</strong><small>${esc(ROLES[i.role] ? ROLES[i.role].label : i.role)} · ${Math.max(0, Math.ceil((i.expiresAt - Date.now()) / DAY))} 天後到期</small></span><button type="button" class="v2-tbtn" data-action="iv-revoke" data-id="${esc(i.id)}">作廢</button></div>`).join('') : '<div class="v2-mute" style="font-size:13px;">沒有。</div>'}
          </section>
          <section class="v2-card a3-panel">
            <h2 class="a3-h2">角色能做什麼</h2>
            <table class="a3-matrix"><thead><tr><th></th><th>系統</th><th>總管</th><th>${NO_UNIT ? '負責' : '單位'}</th><th>代登</th><th>檢閱</th></tr></thead><tbody>
              ${[['帳號與參數', 1, 0, 0, 0, 0], ...(NO_UNIT ? [] : [['跨單位檢閱', 1, 1, 0, 0, 0]]), ['檢閱、簽核', 1, 1, 1, 0, 0], ['看心得、留勉勵', 1, 1, 1, 0, 1], ['名冊編修', 1, 1, 1, 1, 0], ['紙本代登', 1, 1, 1, 1, 0], ['LINE 提醒', 1, 1, 1, 0, 0], ['列印呈表', 1, 1, 1, 1, 1]].map(([t, ...v]) => `<tr><th>${t}</th>${v.map((x) => `<td>${x ? '●' : ''}</td>`).join('')}</tr>`).join('')}
            </tbody></table>
          </section>
        </aside>
      </div>`;
  }

  /* ================= SETTINGS 後台參數 ================= */
  function renderSettings() {
    const ro = !can('settings:edit');
    if (!state.settingsDraft) state.settingsDraft = JSON.parse(JSON.stringify(settings()));
    const d = state.settingsDraft;
    const dirty = JSON.stringify(d) !== JSON.stringify(settings());
    const dis = ro ? 'disabled' : '';
    const sample = { name: '王小明', unit: (d.units[0] || {}).name || '', goals: [] };
    return `
      ${head(`後台參數${ro ? ' · 唯讀（僅系統管理員可修改）' : ''}`, `${YEAR} 年度設定`, '')}
      <div class="a3-settings">
        <section class="v2-card a3-panel">
          <h2 class="a3-h2">回報期程</h2>
          <div class="a3-form3">
            <label class="v2-field">每月開放日<input class="v2-input" type="number" min="1" max="28" data-sf="openDay" value="${esc(d.openDay)}" ${dis}></label>
            <label class="v2-field">截止方式<select class="v2-input" data-sf="deadlineMode" ${dis}><option value="next" ${d.deadlineMode === 'next' ? 'selected' : ''}>次月固定日</option><option value="monthEnd" ${d.deadlineMode === 'monthEnd' ? 'selected' : ''}>當月月底</option></select></label>
            ${d.deadlineMode === 'next' ? `<label class="v2-field">次月截止日<input class="v2-input" type="number" min="1" max="28" data-sf="deadlineDay" value="${esc(d.deadlineDay)}" ${dis}></label>` : ''}
          </div>
          <label class="v2-field">截止後講師修改<select class="v2-input" data-sf="lateEditPolicy" ${dis}>
            <option value="reason" ${d.lateEditPolicy === 'reason' ? 'selected' : ''}>可以改，但要填理由（會通知${ROLES.unit.label}）</option>
            <option value="lock" ${d.lateEditPolicy === 'lock' ? 'selected' : ''}>鎖定，只能由管理端代改</option>
            <option value="free" ${d.lateEditPolicy === 'free' ? 'selected' : ''}>不限制</option></select></label>
          <div class="a3-hint">例：11 月的回報從 11/${esc(d.openDay)} 開放，${d.deadlineMode === 'next' ? `12/${esc(d.deadlineDay)}` : '11/30'} 23:59 截止。</div>
        </section>

        <section class="v2-card a3-panel">
          <div class="v2-row"><h2 class="a3-h2">單位</h2>${ro || NO_UNIT ? '' : '<button type="button" class="v2-tbtn" data-action="sf-add-unit">新增單位</button>'}</div>
          <div class="a3-thead a3-grid-unitset"><span>單位名稱</span><span>負責人（顯示用）</span><span>講師</span><span>啟用</span></div>
          ${d.units.map((un, i) => `<div class="a3-trow a3-grid-unitset">
            <input class="v2-input" data-sf="units.${i}.name" value="${esc(un.name)}" ${dis} aria-label="單位名稱">
            <input class="v2-input" data-sf="units.${i}.lead" value="${esc(un.lead || '')}" ${dis} aria-label="負責人">
            <span style="font-size:13px;">${allLecturers().filter((l) => l.unit === (settings().units[i] || {}).name).length} 位</span>
            <button type="button" role="switch" aria-checked="${un.active !== false}" class="a3-switch ${un.active !== false ? 'on' : ''}" ${dis} data-action="sf-unit-active" data-i="${i}" aria-label="啟用 ${esc(un.name)}"><i></i></button>
          </div>`).join('')}
          <div class="a3-hint">${NO_UNIT ? '這個團隊設定為不分單位，其他畫面、呈表和機器人都不會顯示單位。' : ''}改名會同步更新講師與管理者的單位；停用的單位不會出現在新增選單，但舊資料保留。</div>
        </section>

        <section class="v2-card a3-panel">
          <h2 class="a3-h2">星級門檻</h2>
          <div class="a3-thead a3-grid-stars"><span>達成率 ≥</span><span>星數</span><span>稱號</span></div>
          ${d.stars.map((st, i) => `<div class="a3-trow a3-grid-stars">
            <input class="v2-input" type="number" min="0" max="100" data-sf="stars.${i}.from" value="${esc(st.from)}" ${dis} aria-label="門檻">
            <span>${'★'.repeat(Math.floor(st.stars))}${st.stars % 1 ? '½' : ''} <small>(${st.stars})</small></span>
            <input class="v2-input" data-sf="stars.${i}.badge" value="${esc(st.badge)}" ${dis} aria-label="稱號">
          </div>`).join('')}
          <label class="v2-field">0% 的稱號<input class="v2-input" data-sf="zeroBadge" value="${esc(d.zeroBadge)}" ${dis}></label>
        </section>

        <section class="v2-card a3-panel">
          <h2 class="a3-h2">可用的小目標類型</h2>
          <div class="a3-checks col">${Object.keys(TYPE_NAME).map((k) => `<label><input type="checkbox" class="v2-check" data-sf-type="${k}" ${d.types[k] !== false ? 'checked' : ''} ${dis}> ${TYPE_NAME[k]}</label>`).join('')}</div>
          <div class="a3-hint">關掉的類型講師端不能新增，已建立的不受影響。</div>
        </section>

        <section class="v2-card a3-panel">
          <h2 class="a3-h2">呈表列印</h2>
          <label class="v2-field">標題<input class="v2-input" data-sf="print.title" value="${esc(d.print.title)}" ${dis}></label>
          <label class="v2-field">副標（可用 {年度}）<input class="v2-input" data-sf="print.subtitle" value="${esc(d.print.subtitle)}" ${dis}></label>
          <label class="v2-field">預設版型<select class="v2-input" data-sf="print.defaultLayout" ${dis}><option value="single" ${d.print.defaultLayout === 'single' ? 'selected' : ''}>單聯 · A4 橫式</option><option value="dual" ${d.print.defaultLayout === 'dual' ? 'selected' : ''}>雙聯 · A4 直式</option></select></label>
        </section>

        <section class="v2-card a3-panel">
          <h2 class="a3-h2">LINE 提醒文字</h2>
          <label class="v2-field">開頭問候<input class="v2-input" data-sf="line.greeting" value="${esc(d.line.greeting)}" ${dis}></label>
          <label class="v2-field">內容<textarea class="v2-input" rows="3" data-sf="line.body" ${dis}>${esc(d.line.body)}</textarea></label>
          <div class="a3-hint">可用變數：{姓名}${NO_UNIT ? '' : '{單位}'}{月份}{未回報數}{截止日}</div>
          <div class="a3-bubble"><small>預覽</small>${esc(fillTpl(`${d.line.greeting}\n${d.line.body}`, sample, NOW_M)).replace(/\n/g, '<br>')}</div>
        </section>
      </div>
      ${!ro && dirty ? `<div class="a3-savebar"><span>有尚未儲存的變更</span><span style="display:flex;gap:8px;"><button type="button" class="v2-btn v2-btn-text" data-action="sf-discard">放棄</button><button type="button" class="v2-btn v2-btn-primary" data-action="sf-save">儲存參數</button></span></div>` : ''}`;
  }

  /* ================= AUDIT 操作紀錄・資料與年度 ================= */
  function auditRows() {
    const a = state.audit;
    const since = Date.now() - a.days * DAY;
    return objVals(S.get('audit'))
      .filter((r) => r.t >= since && (a.who === 'ALL' || r.who === a.who) && (a.type === 'ALL' || r.type === a.type))
      .sort((x, y) => y.t - x.t);
  }
  function renderAudit() {
    const all = objVals(S.get('audit'));
    const rows = auditRows();
    const whos = Array.from(new Set(all.map((r) => r.who))).filter(Boolean);
    const types = Array.from(new Set(all.map((r) => r.type))).filter(Boolean);
    const a = state.audit;
    return `
      ${head('操作紀錄・資料與年度', '操作紀錄', can('export:csv') ? `<button type="button" class="v2-btn v2-btn-line" data-action="audit-csv">${ic('down')} 匯出紀錄 CSV</button>` : '')}
      <section class="v2-card v2-tablecard">
        <div class="v2-filters"><div class="v2-filters-r">
          <select id="auWho" aria-label="操作者"><option value="ALL">所有人</option>${whos.map((w) => `<option ${a.who === w ? 'selected' : ''}>${esc(w)}</option>`).join('')}</select>
          <select id="auType" aria-label="類型"><option value="ALL">所有類型</option>${types.map((t) => `<option ${a.type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
          <select id="auDays" aria-label="期間">${[[7, '近 7 天'], [30, '近 30 天'], [90, '近 90 天'], [3650, '全部']].map(([n, t]) => `<option value="${n}" ${a.days === n ? 'selected' : ''}>${t}</option>`).join('')}</select>
        </div><span style="font-size:13px;">${rows.length} 筆</span></div>
        <div class="v2-tscroll"><div style="min-width:720px;">
          <div class="a3-thead a3-grid-audit"><span>時間</span><span>操作者</span><span>類型</span><span>內容</span><span>變更</span></div>
          ${rows.slice(0, 200).map((r) => `<div class="a3-trow a3-grid-audit">
            <span style="font-size:12px;">${fmtTime(r.t)}</span><span>${esc(r.who)}</span><span><span class="v2-tag st-none">${esc(r.type)}</span></span><span style="font-size:13px;">${esc(r.what)}</span>
            <span class="a3-diff">${r.from ? `<del>${esc(r.from)}</del>` : ''}${r.from && r.to ? ' → ' : ''}${r.to ? `<ins>${esc(r.to)}</ins>` : ''}</span>
          </div>`).join('') || '<div class="v2-mute" style="padding:24px;text-align:center;">這段期間沒有紀錄</div>'}
        </div></div>
      </section>
      ${can('data:admin') ? `
      <div class="a3-cols">
        <section class="v2-card a3-panel" style="flex:1 1 360px;">
          <h2 class="a3-h2">資料備份</h2>
          <p class="a3-p">下載目前年度全部資料（名冊、回報、心得、檢閱、參數、管理者）為 JSON 檔。建議每季與年度結轉前各備份一次。</p>
          <button type="button" class="v2-btn v2-btn-line" data-action="backup-json">${ic('down')} 下載完整備份</button>
        </section>
        <section class="v2-card a3-panel" style="flex:1 1 360px;">
          <h2 class="a3-h2">年度結轉</h2>
          <p class="a3-p">建立新年度：複製講師名冊（姓名、單位、立愿方式、LINE 綁定、區域與標籤）、後台參數與管理者，<strong>不含</strong>目標與回報。舊年度保留可查詢。</p>
          <p class="a3-p">新年度資料位置：<strong>${esc(nextRoot())}</strong></p>
          <label class="a3-checks"><span><input type="checkbox" class="v2-check" id="roConfirm"> 我已下載備份，了解結轉後需修改 teams.js 並重新部署</span></label>
          <button type="button" class="v2-btn a3-danger" data-action="rollover">建立 ${YEAR + 1} 年度</button>
        </section>
      </div>` : ''}`;
  }

  /* ================= render ================= */
  let renderPending = false;
  function render() {
    const app = document.getElementById('app');
    if (!app) return;
    const active = document.activeElement;
    const focusId = active && active.id && app.contains(active) ? active.id : null;
    const caret = focusId && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
    const scrollY = global.scrollY;

    if (!state.me) {
      app.innerHTML = state.gate ? renderGate() : `<div class="v2 a3-gate"><div class="a3-gate-card"><div class="v2-logo">愿</div><p>${state.slow ? '連線比平常久，請確認網路後重新整理。如果一直出現，請換一個網路或瀏覽器再試。' : '載入中…'}</p>${state.slow ? '<button type="button" class="v2-btn v2-btn-primary" data-action="gate-reload">重新整理</button>' : ''}</div></div>`;
      return;
    }
    if (simpleOn()) {
      app.innerHTML = renderSimple();
      if (focusId) {
        const el = document.getElementById(focusId);
        if (el) {
          el.focus({ preventScroll: true });
          if (caret && typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(caret[0], caret[1]); } catch { /* ignore */ } }
        }
      }
      global.scrollTo(0, scrollY);
      return;
    }
    if (!canView(state.view)) state.view = 'home';
    const views = { home: renderHome, review: renderReview, lecturers: renderLecturers, paper: renderPaper, print: renderPrint, remind: renderRemind, users: renderUsers, settings: renderSettings, audit: renderAudit };
    app.innerHTML = `
      <div class="v2 v2-adm a3">
        ${renderSidebar()}
        <main class="v2-adm-main" id="main">${state.me.viewAs ? `<div class="a3-viewas no-print" role="status"><span>目前是<strong>${ROLES.unit.label}版面</strong>${NO_UNIT ? '' : `（${esc(state.me.viewAs)}）：只看到這個單位`}，功能和${ROLES.unit.label}一樣。</span><button type="button" class="v2-tbtn" data-action="view-reset">切回${esc(ROLES[state.realMe.role].label)}版面</button></div>` : ''}${views[state.view]()}</main>
      </div>`;
    if (focusId) {
      const el = document.getElementById(focusId);
      if (el) {
        el.focus({ preventScroll: true });
        if (caret && typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(caret[0], caret[1]); } catch { /* ignore */ } }
      }
    }
    global.scrollTo(0, scrollY);
  }
  function go(view, extra) {
    state.view = view;
    Object.assign(state, extra || {});
    const url = new URL(global.location.href);
    url.searchParams.set('view', view);
    url.searchParams.delete('invite');
    global.history.replaceState({}, '', url.toString());
    render();
    global.scrollTo(0, 0);
  }
  function isEditing() {
    const a = document.activeElement;
    return a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) && a.type !== 'checkbox' && document.getElementById('app').contains(a);
  }
  /** 雲端資料更新時重畫；使用者正在輸入就等離開欄位再畫，避免打字被覆蓋 */
  function onDataChange() {
    if (isEditing()) { renderPending = true; return; }
    render();
  }

  /* ================= files ================= */
  function download(name, content, type) {
    const blob = new Blob([content], { type: type || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function csv(rows) {
    return '﻿' + rows.map((r) => r.map((c) => {
      const s = String(c ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',')).join('\r\n');
  }
  function stamp() {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  }

  /* ================= actions ================= */
  async function gateAction(action, ds) {
    if (action === 'gate-team') { TEAM.switchTo(ds.id); return; }
    if (action === 'gate-login') {
      S.markLoginTry(); // 由 <a href> 直接前往，不用 JS 轉址
      return;
    }
    if (action === 'gate-reload') { global.location.reload(); return; }
    if (action === 'gate-google') {
      const r = await S.googleSignIn();
      if (!r.ok) { showToast(r.msg); return; }
      if (!r.redirect) global.location.reload();
      return;
    }
    if (action === 'gate-clear-invite') { sessionStorage.removeItem(INVITE_KEY); await resolveGate(); render(); return; }
    if (action === 'gate-logout') { await S.signOut(); global.location.href = global.location.pathname; return; }
    if (action === 'gate-create') {
      const val = (id) => document.getElementById(id).value.trim();
      const btn = document.querySelector('[data-action="gate-create"]');
      btn.disabled = true;
      const r = await S.callWorker('/team/create', { name: val('ctName'), title: val('ctTitle'), units: val('ctUnits').split(/\n+/).map((x) => x.trim()).filter(Boolean) });
      if (!r.ok) { btn.disabled = false; showToast(r.msg || '建立失敗，請稍後再試'); return; }
      global.location.reload();
      return;
    }
    if (action === 'gate-accept') {
      const g = state.gate;
      const inv = g.invite;
      const r1 = await S.set(`invites/${g.code}/usedBy`, state.uid);
      if (r1.ok === false) { showToast('邀請已失效'); return; }
      const r2 = await S.set(`admins/${state.uid}`, { name: inv.name, lineName: S.getLineName() || '', role: inv.role, units: inv.units || {}, status: 'pending', inviteCode: g.code, createdAt: Date.now() });
      if (r2.ok === false) { showToast('接受邀請失敗，請洽系統管理員'); return; }
      sessionStorage.removeItem(INVITE_KEY);
      state.gate = { kind: 'pending', role: inv.role };
      render();
    }
  }

  function currentLecFromDrawer() {
    const d = state.drawer;
    return d && d.mode === 'edit' ? allLecturers().find((l) => l.id === d.id) : null;
  }

  async function handleAction(action, el) {
    const ds = el.dataset;
    if (action.startsWith('gate-')) { await gateAction(action, ds); return; }
    if (action.startsWith('sm-')) { await simpleAction(action, ds); return; }
    if (action === 'simple-on') { setSimple(true); render(); return; }

    switch (action) {
      /* ---- nav ---- */
      case 'nav': {
        const extra = {};
        if (ds.view === 'lecturers' && ds.tab) state.lect.tab = ds.tab;
        if (ds.view === 'paper' && ds.tab) state.paper.tab = ds.tab;
        if (ds.view === 'review') { if (ds.unit) state.review.unit = ds.unit; state.review.month = LAST_M; }
        if (ds.view === 'remind' && !ds.unit && ds.view !== state.view) state.remind.status = 'care';
        go(ds.view, extra);
        return;
      }
      case 'home-unit': state.homeUnit = ds.unit; break;

      /* ---- review ---- */
      case 'rv-select': state.review.sel = ds.id; break;
      case 'rv-next': rvNext(false); break;
      case 'rv-save': {
        const { unit, month: m, sel } = state.review;
        const text = (document.getElementById('rvNote').value || '').trim();
        const prev = (review(unit, m).notes || {})[sel];
        const map = {};
        map[`reviews/${unit}/${m}/notes/${sel}`] = text ? { text, by: state.me.name, uid: state.me.uid, at: Date.now() } : null;
        if (can('review:sign', unit)) map[`reviews/${unit}/${m}/seen/${sel}`] = true;
        const r = await S.update(map);
        if (r.ok === false) { showToast('儲存失敗'); return; }
        const lec = allLecturers().find((l) => l.id === sel);
        if (text && (!prev || prev.text !== text)) await audit('檢閱', `留勉勵給 ${lec ? lec.name : sel}（${m} 月）`, prev ? prev.text : '', text);
        showToast(can('review:sign', unit) ? '已儲存並標記已看' : '已儲存勉勵');
        rvNext(true);
        break;
      }
      case 'rv-sign': {
        const { unit, month: m } = state.review;
        await S.update({ [`reviews/${unit}/${m}/signedAt`]: Date.now(), [`reviews/${unit}/${m}/signedBy`]: state.me.uid, [`reviews/${unit}/${m}/signedByName`]: state.me.name });
        await audit('檢閱', `簽核 ${unit} ${m} 月`, '', '已簽核');
        showToast(`${unit} ${m} 月已簽核`);
        break;
      }
      case 'rv-unsign': {
        const { unit, month: m } = state.review;
        if (!global.confirm(`撤回 ${unit} ${m} 月的簽核？`)) return;
        await S.update({ [`reviews/${unit}/${m}/signedAt`]: null, [`reviews/${unit}/${m}/signedBy`]: null, [`reviews/${unit}/${m}/signedByName`]: null });
        await audit('檢閱', `撤回 ${unit} ${m} 月簽核`, '已簽核', '待檢閱');
        break;
      }
      case 'rv-remind':
        state.remind.unit = state.review.unit;
        state.remind.status = 'pending';
        go('remind');
        return;

      /* ---- lecturers ---- */
      case 'open-lecturer': {
        if (state.view !== 'lecturers') { state.lect.tab = 'all'; state.drawer = { mode: 'edit', id: ds.id }; go('lecturers'); return; }
        state.drawer = { mode: 'edit', id: ds.id };
        break;
      }
      case 'view-reset': switchView(''); return;
      case 'google-link': {
        const r = await S.linkGoogle();
        if (!r.ok) { showToast(r.msg); return; }
        await audit('帳號', `${state.me.name} 綁定 Google 帳號`, '', r.email);
        showToast(`已綁定 ${r.email}，在電腦上也可以用 Google 登入`);
        break;
      }
      case 'google-unlink': {
        if (!global.confirm(`解除 Google 帳號（${S.googleEmail()}）？之後只能用 LINE 登入。`)) return;
        const old = S.googleEmail();
        const r = await S.unlinkGoogle();
        if (!r.ok) { showToast(r.msg); return; }
        await audit('帳號', `${state.me.name} 解除 Google 帳號`, old, '');
        showToast('已解除');
        break;
      }
      case 'lect-tab': state.lect.tab = ds.tab; break;
      case 'lect-sort': {
        const cur = state.lect.sort;
        state.lect.sort = cur.key === ds.key ? { key: ds.key, dir: -cur.dir } : { key: ds.key, dir: ds.key === 'rate' ? -1 : 1 };
        break;
      }
      case 'new-lecturer': state.drawer = { mode: 'new' }; break;
      case 'close-drawer': state.drawer = null; break;
      case 'clear-select': state.selected = {}; break;
      case 'bulk-print': state.print.mode = 'selected'; go('print'); return;
      case 'bulk-remind': state.remind.status = 'selected'; state.remind.unit = 'ALL'; go('remind'); return;
      case 'export-csv': {
        const rows = [['姓名', ...(NO_UNIT ? [] : ['單位']), '綁定碼', '立愿方式', 'LINE', '年度達成率', '星級', '狀態', ...Array.from({ length: NOW_M }, (_, i) => `${i + 1}月`)]];
        scopeLecturers(true).forEach((l) => {
          const st = computeLecturerStats(l);
          rows.push([l.name, ...(NO_UNIT ? [] : [l.unit]), l.bindCode || '', l.inputMode === 'paper' ? '紙本組' : '電子自填', l.lineUid ? '已綁定' : '未綁定', `${st.rate}%`, st.stars, l.status === 'disabled' ? '停用' : '啟用', ...Array.from({ length: NOW_M }, (_, i) => STATUS[E.reportStatus(l, i + 1)][0])]);
        });
        download(`講師名冊_${YEAR}_${stamp()}.csv`, csv(rows), 'text/csv;charset=utf-8');
        await audit('匯出', `匯出講師名冊 CSV（${rows.length - 1} 位）`);
        return;
      }
      case 'd-mode': {
        document.getElementById('dMode').value = ds.mode;
        el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el));
        return;
      }
      case 'd-save': await drawerSave(); break;
      case 'd-recode': {
        const lec = currentLecFromDrawer();
        if (!lec || !global.confirm(`重發 ${lec.name} 的綁定碼？舊碼會立即失效。`)) return;
        const old = lec.bindCode;
        lec.bindCode = genCode('V');
        if (await saveLec(lec, '講師資料', `重發 ${lec.name} 綁定碼`, old, lec.bindCode)) showToast(`新綁定碼：${lec.bindCode}`);
        break;
      }
      case 'd-unbind': {
        const lec = currentLecFromDrawer();
        if (!lec || !global.confirm(`解除 ${lec.name} 的 LINE 綁定？講師需重新輸入綁定碼才能用手機回報。`)) return;
        delete lec.lineUid;
        lec.lineBound = false;
        if (await saveLec(lec, '綁定', `解除 ${lec.name} 的 LINE 綁定`, '已綁定', '未綁定')) showToast('已解除綁定');
        break;
      }
      case 'd-printbind': {
        const lec = currentLecFromDrawer();
        if (lec) doPrint([lec], { ...printOpts([lec]), layout: 'dual', summary: false, blank: false }, `${lec.name} 雙聯（綁定碼）`);
        return;
      }
      case 'd-toggle-status': {
        const lec = currentLecFromDrawer();
        if (!lec) return;
        const to = lec.status === 'disabled' ? 'active' : 'disabled';
        if (to === 'disabled' && !global.confirm(`停用 ${lec.name}？資料會保留，可隨時恢復。`)) return;
        lec.status = to;
        if (await saveLec(lec, '講師資料', `${to === 'disabled' ? '停用' : '恢復'} ${lec.name}`, to === 'disabled' ? '啟用' : '停用', to === 'disabled' ? '停用' : '啟用')) showToast(to === 'disabled' ? '已停用' : '已恢復');
        break;
      }
      case 'bind-approve': {
        const lec = allLecturers().find((l) => l.id === ds.id);
        if (!lec) return;
        lec.lineUid = ds.uid;
        lec.lineBound = true;
        if (!(await saveLec(lec, '綁定', `通過 ${lec.name} 的 LINE 綁定`, '未綁定', '已綁定'))) return;
        await S.set(`bindRequests/${ds.id}`, null);
        showToast(`${lec.name} 已綁定，講師端會自動進入`);
        break;
      }
      case 'bind-reject': {
        const lec = allLecturers().find((l) => l.id === ds.id);
        await S.set(`bindRequests/${ds.id}/${ds.uid}`, null);
        await audit('綁定', `退回 ${lec ? lec.name : ds.id} 的綁定申請`, '', '不是本人');
        showToast('已退回申請');
        break;
      }

      case 'profile-approve': {
        const lec = allLecturers().find((l) => l.id === ds.id);
        if (!lec || !lec.profileReq) return;
        const r = lec.profileReq;
        const badUnit = r.unit && !unitsAll().includes(r.unit);
        const apply = badUnit ? [] : REQ_FIELDS.filter(([k]) => r[k] && r[k] !== (lec[k] || ''));
        const newName = apply.some(([k]) => k === 'name') ? r.name : lec.name;
        const newUnit = apply.some(([k]) => k === 'unit') ? r.unit : lec.unit;
        const dup = apply.length && allLecturers().some((l) => l.id !== lec.id && l.status !== 'disabled' && l.name === newName && l.unit === newUnit);
        const ask = [
          apply.length ? `修改 ${lec.name} 的資料？\n${apply.map(([k, n]) => `${n}：${lec[k] || '未填'} → ${r[k]}`).join('\n')}` : `把 ${lec.name} 的申請標示為已處理？${badUnit ? '\n（姓名、單位等欄位不會自動修改）' : ''}`,
          r.note ? `\n另外提到：「${r.note}」，請確認已經處理。` : '',
          dup ? `\n注意：${newUnit} 已經有另一位「${newName}」。` : '',
          apply.some(([k]) => k === 'unit') && !inScope(newUnit) ? '\n轉單位後，你就看不到這位講師了。' : ''
        ].join('');
        if (!global.confirm(ask)) return;
        const before = Object.fromEntries(REQ_FIELDS.map(([k]) => [k, lec[k] || '']));
        apply.forEach(([k]) => { lec[k] = r[k]; });
        delete lec.profileReq;
        lec.profileResult = { ok: true, at: Date.now(), changes: apply.map(([k, n]) => `${n}：${before[k] || '未填'} → ${lec[k]}`) };
        if (!(await saveLec(lec))) return;
        for (const [k, n] of apply) await audit(k === 'unit' ? '轉單位' : '講師資料', `${lec.name} 的${n}（講師申請）`, before[k], lec[k]);
        if (!apply.length || r.note) await audit('講師資料', `處理完成 ${lec.name} 的修改申請`, r.note || '', '已處理');
        if (state.drawer && state.drawer.id === lec.id) state.drawer = null;
        showToast('已處理，講師下次在 LINE 對話時會知道結果');
        break;
      }
      case 'profile-reject': {
        const lec = allLecturers().find((l) => l.id === ds.id);
        if (!lec || !lec.profileReq) return;
        const why = global.prompt(`退回 ${lec.name} 的修改申請。\n原因（講師下次在 LINE 對話時會看到，可以不填）：`, '');
        if (why === null) return;
        const r = lec.profileReq;
        delete lec.profileReq;
        lec.profileResult = { ok: false, at: Date.now(), reason: why.trim().slice(0, 200), changes: REQ_FIELDS.filter(([k]) => r[k]).map(([k, n]) => `${n}改為：${r[k]}`) };
        if (!(await saveLec(lec, '講師資料', `退回 ${lec.name} 的修改申請`, [...REQ_FIELDS.filter(([k]) => r[k]).map(([k, n]) => `${n}：${r[k]}`), r.note || ''].filter(Boolean).join('；'), why.trim() || '退回'))) return;
        showToast('已退回，講師下次在 LINE 對話時會知道結果');
        break;
      }

      /* ---- paper ---- */
      case 'paper-tab': state.paper.tab = ds.tab; state.paper.created = null; break;
      case 'paper-again': state.paper.created = null; state.paper.step = 1; state.paper.draft = emptyDraft(); saveDraft(); break;
      case 'print-one': {
        const lec = allLecturers().find((l) => l.id === ds.id);
        if (lec) doPrint([lec], { ...printOpts([lec]), layout: ds.layout || 'dual', summary: false, blank: false }, `${lec.name} ${ds.layout === 'single' ? '單聯' : '雙聯'}`);
        return;
      }
      case 'pw-code': loadDraft().goals[ds.gi].krs[ds.ki].code = ds.code; saveDraft(); break;
      case 'pw-add-kr': loadDraft().goals[ds.gi].krs.push(emptyKr()); saveDraft(); break;
      case 'pw-del-kr': loadDraft().goals[ds.gi].krs.splice(ds.ki, 1); saveDraft(); break;
      case 'pw-add-goal': loadDraft().goals.push({ title: '', krs: [emptyKr()] }); saveDraft(); break;
      case 'pw-del-goal': loadDraft().goals.splice(ds.gi, 1); saveDraft(); break;
      case 'pw-reset': if (!global.confirm('清空這份草稿？')) return; state.paper.draft = emptyDraft(); state.paper.step = 1; saveDraft(); break;
      case 'pw-prev': state.paper.step = Math.max(1, state.paper.step - 1); break;
      case 'pw-next': {
        const errs = draftErrors(loadDraft(), state.paper.step);
        if (errs.length) { const box = document.getElementById('pwErr'); if (box) box.textContent = errs.join('；'); return; }
        state.paper.step += 1;
        break;
      }
      case 'pw-create': await paperCreate(); break;
      case 'pm-save': await paperMonthlySave(); break;

      /* ---- print ---- */
      case 'pr-mode': state.print.mode = ds.mode; break;
      case 'pr-layout': state.print.layout = ds.layout; break;
      case 'pr-go': {
        const list = printTargets();
        const opts = printOpts(list);
        const what = state.print.mode === 'blank' ? `空白表 ${opts.copies} 份` : state.print.mode === 'units' ? `${Object.keys(state.print.units).filter((u) => state.print.units[u]).join('、')} 呈表` : `勾選 ${list.length} 位呈表`;
        doPrint(list, opts, what);
        break;
      }
      case 'pr-reprint': {
        const g = (S.get('printLogs') || {})[ds.id];
        if (!g || !g.ids) return;
        const ids = String(g.ids).split(',');
        const list = allLecturers().filter((l) => ids.includes(l.id) && inScope(l.unit));
        doPrint(list, { ...printOpts(list), layout: g.layout }, `重印：${g.what}`);
        break;
      }

      /* ---- remind ---- */
      case 'rm-kind': state.remind.kind = ds.kind; break;
      case 'rm-unbound-csv': {
        const rows = [['姓名', ...(NO_UNIT ? [] : ['單位']), '電話', '綁定碼', `${NOW_M}月狀態`]];
        remindTargets().filter((l) => !l.lineUid).forEach((l) => rows.push([l.name, ...(NO_UNIT ? [] : [l.unit]), l.phone || '', l.bindCode || '', STATUS[E.reportStatus(l, NOW_M)][0]]));
        download(`未綁定LINE名單_${stamp()}.csv`, csv(rows), 'text/csv;charset=utf-8');
        return;
      }
      case 'rm-test': {
        const uid = S.getUid();
        const sample = remindTargets()[0] || { name: state.me.name, unit: '', goals: [] };
        const text = state.remind.text || `${settings().line.greeting}\n${settings().line.body}`;
        const r = await S.sendSinglePush(uid, `【測試】${fillTpl(text, sample, NOW_M)}`);
        showToast(r.ok ? '已傳到你的 LINE' : '傳送失敗：請確認已加機器人好友');
        return;
      }
      case 'rm-send': await remindSend(); break;
      case 'rule-add': state.remind.editRule = '__new'; break;
      case 'rule-edit': state.remind.editRule = ds.id; break;
      case 'rule-cancel': state.remind.editRule = null; break;
      case 'rule-toggle': {
        const cur = S.get(`reminderRules/${ds.id}`);
        if (!cur) return;
        await S.set(`reminderRules/${ds.id}/active`, !cur.active);
        await audit('提醒', `${cur.active ? '停用' : '啟用'}排程「${cur.name || ds.id}」`);
        break;
      }
      case 'rule-del': {
        const cur = S.get(`reminderRules/${ds.id}`);
        if (!global.confirm('刪除這個排程？')) return;
        await S.set(`reminderRules/${ds.id}`, null);
        await audit('提醒', `刪除排程「${(cur && cur.name) || ds.id}」`);
        state.remind.editRule = null;
        break;
      }
      case 'rule-save': await ruleSave(ds.id); break;

      /* ---- users ---- */
      case 'ue-edit': {
        const a = S.get(`admins/${ds.uid}`);
        state.users.edit = ds.uid;
        state.users.editDraft = { name: a.name || '', role: a.role, units: { ...(a.units || {}) }, status: a.status, remind: Boolean(a.remind) };
        break;
      }
      case 'ue-cancel': state.users.edit = null; break;
      case 'ue-activate': {
        const a = S.get(`admins/${ds.uid}`);
        await S.set(`admins/${ds.uid}/status`, 'active');
        await audit('帳號', `啟用 ${a.name}（${ROLES[a.role] ? ROLES[a.role].label : a.role}）`, '待啟用', '啟用');
        showToast(`${a.name} 已啟用`);
        break;
      }
      case 'ue-save': await userSave(ds.uid); break;
      case 'iv-create': {
        const inv = state.users.invite;
        inv.name = (document.getElementById('ivName').value || '').trim();
        if (!inv.name) { showToast('請填對方姓名'); return; }
        const scoped = ['unit', 'paper', 'viewer'].includes(inv.role);
        if (scoped && NO_UNIT) inv.units = allUnits();
        if (scoped && !Object.keys(inv.units).some((k) => inv.units[k])) { showToast('請勾選管轄單位'); return; }
        const cs = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
        let code = '';
        for (let i = 0; i < 8; i++) code += cs[Math.floor(Math.random() * cs.length)];
        const units = {};
        if (scoped) Object.keys(inv.units).forEach((k) => { if (inv.units[k]) units[k] = true; });
        await S.set(`invites/${code}`, { name: inv.name, role: inv.role, units, createdBy: state.me.uid, createdByName: state.me.name, createdAt: Date.now(), expiresAt: Date.now() + 7 * DAY });
        state.users.inviteResult = `${global.location.origin}${global.location.pathname}?team=${TEAM.current.id}&invite=${code}`;
        await audit('帳號', `邀請 ${inv.name} 擔任${ROLES[inv.role].label}`, '', Object.keys(units).join('、'));
        state.users.invite = { name: '', role: inv.role, units: {} };
        break;
      }
      case 'iv-copy': {
        try { await navigator.clipboard.writeText(state.users.inviteResult); showToast('已複製，可貼到 LINE 傳給對方'); } catch { showToast('請長按連結手動複製'); }
        return;
      }
      case 'iv-revoke': {
        const i = S.get(`invites/${ds.id}`);
        await S.set(`invites/${ds.id}`, null);
        await audit('帳號', `作廢給 ${i ? i.name : ''} 的邀請`);
        break;
      }

      /* ---- settings ---- */
      case 'sf-add-unit': state.settingsDraft.units.push({ name: `新單位${state.settingsDraft.units.length + 1}`, lead: '', active: true }); break;
      case 'sf-unit-active': { const u = state.settingsDraft.units[ds.i]; u.active = u.active === false; break; }
      case 'sf-discard': state.settingsDraft = null; break;
      case 'sf-save': await settingsSave(); break;

      /* ---- audit / data ---- */
      case 'audit-csv': {
        const rows = [['時間', '操作者', '類型', '內容', '原值', '新值']];
        auditRows().forEach((r) => rows.push([new Date(r.t).toLocaleString('zh-TW'), r.who, r.type, r.what, r.from, r.to]));
        download(`操作紀錄_${stamp()}.csv`, csv(rows), 'text/csv;charset=utf-8');
        return;
      }
      case 'backup-json': {
        download(`講師愿力表備份_${S.getRoot()}_${stamp()}.json`, JSON.stringify(S.exportAll(), null, 2), 'application/json');
        await audit('資料', '下載完整備份');
        return;
      }
      case 'rollover': await rollover(); break;
      default: return;
    }
    render();
  }

  function rvNext(onlyUnseen) {
    const { unit, month: m } = state.review;
    const lecs = scopeLecturers().filter((l) => l.unit === unit).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    const seen = review(unit, m).seen || {};
    const idx = lecs.findIndex((l) => l.id === state.review.sel);
    for (let i = 1; i <= lecs.length; i++) {
      const c = lecs[(idx + i) % lecs.length];
      if (!onlyUnseen || !seen[c.id]) { state.review.sel = c.id; return; }
    }
  }

  async function drawerSave() {
    const d = state.drawer;
    const name = document.getElementById('dName').value.trim();
    const unit = document.getElementById('dUnit').value;
    const mode = document.getElementById('dMode').value;
    const phone = document.getElementById('dPhone').value.trim();
    const note = document.getElementById('dNote').value.trim();
    const uiMode = (document.getElementById('dUiMode') || {}).value || '';
    const MODE_NAME = { '': '講師自己選', home: '家常版', general: '一般版' };
    if (!name) { showToast('請填姓名'); return; }
    if (d.mode === 'new') {
      if (allLecturers().some((l) => l.name === name && l.unit === unit)) { showToast(`${NO_UNIT ? '名冊' : unit} 已有 ${name}`); return; }
      const vision = (document.getElementById('dVision') || {}).value || '';
      const lec = { id: `L_${Date.now().toString(36)}`, name, unit, role: 'lecturer', inputMode: mode, lineBound: false, bindCode: genCode('V'), coreVision: vision.trim(), phone, note, status: 'active', goals: [], createdAt: Date.now() };
      if (uiMode) lec.uiMode = uiMode;
      if (await saveLec(lec, '講師資料', `新增講師 ${name}（${unit}）`, '', lec.bindCode)) {
        showToast(`已新增，綁定碼 ${lec.bindCode}`);
        state.drawer = { mode: 'edit', id: lec.id };
      }
      return;
    }
    const lec = currentLecFromDrawer();
    if (!lec) return;
    const changes = [];
    if (lec.name !== name) changes.push(['姓名', lec.name, name]);
    if (lec.unit !== unit) changes.push(['單位', lec.unit, unit]);
    if ((lec.inputMode || 'digital') !== mode) changes.push(['立愿方式', lec.inputMode === 'paper' ? '紙本組' : '電子自填', mode === 'paper' ? '紙本組' : '電子自填']);
    if ((lec.phone || '') !== phone) changes.push(['電話', lec.phone || '', phone]);
    if ((lec.note || '') !== note) changes.push(['備註', lec.note || '', note]);
    if ((lec.uiMode || '') !== uiMode) changes.push(['手機畫面', MODE_NAME[lec.uiMode || ''] || '講師自己選', MODE_NAME[uiMode]]);
    if (!changes.length) { showToast('沒有變更'); return; }
    if (lec.unit !== unit && !global.confirm(`把 ${lec.name} 從 ${lec.unit} 轉到 ${unit}？`)) return;
    Object.assign(lec, { name, unit, inputMode: mode, phone, note });
    if (uiMode) lec.uiMode = uiMode;
    else delete lec.uiMode;
    const ok = await saveLec(lec);
    if (!ok) return;
    for (const [f, from, to] of changes) await audit(f === '單位' ? '轉單位' : '講師資料', `${name} 的${f}`, from, to);
    if (!inScope(unit)) state.drawer = null;
    showToast('已儲存');
  }

  async function paperCreate() {
    const d = loadDraft();
    const errs = draftErrors(d, 2);
    if (errs.length) { showToast(errs[0]); return; }
    let n = 0;
    const goals = d.goals.filter((g) => g.title.trim()).map((g, gi) => ({
      id: `G_${Date.now().toString(36)}_${gi}`,
      title: g.title.trim(),
      krs: g.krs.filter((k) => k.title.trim()).map((k) => draftToKr(k, n++))
    }));
    const lec = { id: `L_${Date.now().toString(36)}`, name: d.name.trim(), unit: d.unit, role: 'lecturer', inputMode: 'paper', lineBound: false, bindCode: genCode('V'), coreVision: d.vision.trim(), phone: d.phone.trim(), status: 'active', goals, createdAt: Date.now() };
    if (!(await saveLec(lec, '代登', `紙本建檔 ${lec.name}（${lec.unit}，${n} 項小目標）`, '', lec.bindCode))) return;
    localStorage.removeItem(DRAFT_KEY);
    state.paper.draft = emptyDraft();
    state.paper.step = 1;
    state.paper.created = lec.id;
    showToast(`已建立 ${lec.name}`);
  }

  async function paperMonthlySave() {
    const m = state.paper.month;
    const edits = state.paper.edits || {};
    const byLec = {};
    Object.entries(edits).forEach(([key, val]) => {
      const [lecId, krId] = key.split('|');
      (byLec[lecId] = byLec[lecId] || {})[krId] = val;
    });
    const ids = Object.keys(byLec);
    if (!ids.length) { showToast('沒有變更'); return; }
    const late = E.isMonthLocked(YEAR, m);
    let saved = 0;
    for (const id of ids) {
      const lec = allLecturers().find((l) => l.id === id);
      if (!lec) continue;
      const parts = [];
      (lec.goals || []).forEach((g) => (g.krs || []).forEach((k) => {
        if (!(k.id in byLec[id])) return;
        const v = byLec[id][k.id];
        if (!k.monthlyValues) k.monthlyValues = {};
        const old = k.monthlyValues[m];
        if (v === '') delete k.monthlyValues[m]; else k.monthlyValues[m] = Number(v);
        if (String(old ?? '') !== String(v)) parts.push(`${k.title}：${old ?? '—'}→${v === '' ? '—' : v}`);
      }));
      if (!parts.length) continue;
      if (await saveLec(lec, late ? '補登' : '代登', `${late ? '補登' : '代登'} ${lec.name} ${m} 月（${parts.length} 項）`, '', parts.join('；'))) saved += 1;
    }
    state.paper.edits = {};
    showToast(saved ? `已儲存 ${saved} 位的 ${m} 月進度` : '沒有變更');
  }

  async function remindSend() {
    const r = state.remind;
    const list = remindTargets().filter((l) => l.lineUid);
    if (!list.length) return;
    const text = r.text || `${settings().line.greeting}\n${settings().line.body}`;
    if (!global.confirm(`傳送${r.kind === 'stars' ? '星級鼓勵卡' : '回報提醒卡'}給 ${list.length} 位講師？`)) return;
    let ok = 0;
    let fail = 0;
    let simulated = false;
    for (const l of list) {
      const res = await S.sendSinglePush(l.lineUid, fillTpl(text, l, NOW_M), { kind: r.kind, lecturerId: l.id, month: NOW_M });
      if (res.simulated) simulated = true;
      if (res.ok || res.simulated) ok += 1; else fail += 1;
    }
    await S.push('reminderLogs', { t: Date.now(), uid: state.me.uid, who: state.me.name, what: `${r.kind === 'stars' ? '星級卡' : '回報提醒'} · ${r.unit === 'ALL' ? (NO_UNIT ? '全部講師' : '全部單位') : r.unit}`, unit: r.unit === 'ALL' ? '' : r.unit, ok, fail, ids: list.map((l) => l.id).join(','), kind: r.kind, manual: true });
    await audit('提醒', `手動傳送${r.kind === 'stars' ? '星級卡' : '提醒'}給 ${list.length} 位`, '', `成功 ${ok}${fail ? `，失敗 ${fail}` : ''}`);
    showToast(simulated ? `試用模式：模擬傳送 ${ok} 位（未設定 LINE Worker）` : `已傳送 ${ok} 位${fail ? `，${fail} 位失敗` : ''}`);
  }

  async function ruleSave(id) {
    const when = document.getElementById('rfWhen').value;
    const day = when === 'day' ? Math.min(28, Math.max(1, Number(document.getElementById('rfDay').value) || 25)) : when;
    const hour = Math.min(22, Math.max(6, Number(document.getElementById('rfHour').value) || 19));
    const target = document.getElementById('rfCond').value;
    const kind = target === 'stars' ? 'stars' : 'reminder';
    const name = (when === 'deadline-1' ? '截止前一天' : when === 'quarter' ? '每季第一天' : `每月 ${day} 日`) + (kind === 'stars' ? '星級卡' : '提醒');
    const rid = id === '__new' ? `r${Date.now().toString(36)}` : id;
    const prev = S.get(`reminderRules/${rid}`) || {};
    await S.set(`reminderRules/${rid}`, { ...prev, name, day, hour, target: target === 'stars' ? 'all' : target, kind, active: prev.active !== undefined ? prev.active : true });
    await audit('提醒', `${id === '__new' ? '新增' : '修改'}排程「${name}」`, prev.name || '', `${name} ${hour}:00`);
    state.remind.editRule = null;
  }

  async function userSave(uid) {
    const e = state.users.editDraft;
    e.name = (document.getElementById('ueName').value || '').trim() || e.name;
    const admins = objVals(S.get('admins'));
    const before = admins.find((a) => a.id === uid);
    const sysLeft = admins.filter((a) => a.role === 'sys' && a.status === 'active' && a.id !== uid).length + (e.role === 'sys' && e.status === 'active' ? 1 : 0);
    if (sysLeft < 1) { showToast('至少要保留一位啟用中的系統管理員'); return; }
    if (uid === state.me.uid && (e.role !== 'sys' || e.status !== 'active') && !global.confirm('你正在移除自己的系統管理員權限，確定？')) return;
    const units = ['unit', 'paper', 'viewer'].includes(e.role) ? NO_UNIT ? allUnits() : Object.fromEntries(Object.entries(e.units).filter(([, v]) => v)) : {};
    if (['unit', 'paper', 'viewer'].includes(e.role) && !Object.keys(units).length) { showToast('請勾選管轄單位'); return; }
    const remindBox = document.getElementById('ueRemind');
    const remind = e.role === 'unit' && Boolean(remindBox ? remindBox.checked : e.remind);
    await S.update({ [`admins/${uid}/name`]: e.name, [`admins/${uid}/role`]: e.role, [`admins/${uid}/units`]: units, [`admins/${uid}/status`]: e.status, [`admins/${uid}/remind`]: remind || null });
    const fmt = (a) => `${ROLES[a.role] ? ROLES[a.role].label : a.role}${a.remind ? '（提醒負責人）' : ''}／${Object.keys(a.units || {}).join('、') || '全部'}／${{ active: '啟用', pending: '待啟用', disabled: '停用' }[a.status]}`;
    await audit('權限', `變更 ${e.name} 的權限`, fmt(before), fmt({ ...e, units, remind }));
    state.users.edit = null;
    if (uid === state.me.uid) Object.assign(state.me, { name: e.name, role: e.role, units, status: e.status, remind });
    showToast('已儲存');
  }

  async function settingsSave() {
    const d = state.settingsDraft;
    const old = settings();
    const names = d.units.map((u) => u.name.trim());
    if (names.some((n) => !n) || new Set(names).size !== names.length) { showToast('單位名稱不能空白或重複'); return; }
    d.units.forEach((u) => { u.name = u.name.trim(); });
    d.openDay = Number(d.openDay) || 1;
    d.deadlineDay = Number(d.deadlineDay) || 5;
    d.stars = d.stars.map((s) => ({ ...s, from: Number(s.from) || 0 }));
    // 單位改名：同步講師、管理者、檢閱紀錄
    const renames = [];
    old.units.forEach((u, i) => { if (d.units[i] && d.units[i].name !== u.name) renames.push([u.name, d.units[i].name]); });
    const r = await S.set('settings', { ...d, bootstrapped: true });
    if (r.ok === false) { showToast('儲存失敗：沒有權限'); return; }
    for (const [from, to] of renames) {
      for (const l of allLecturers().filter((x) => x.unit === from)) { l.unit = to; await S.saveLecturer(l); }
      const map = {};
      objVals(S.get('admins')).forEach((a) => { if (a.units && a.units[from]) { map[`admins/${a.id}/units/${from}`] = null; map[`admins/${a.id}/units/${to}`] = true; } });
      const rv = S.get(`reviews/${from}`);
      // 規則只開放到月份這一層，要逐月搬，整包寫會被拒絕
      Object.entries(rv || {}).forEach(([m, v]) => { map[`reviews/${to}/${m}`] = v; map[`reviews/${from}/${m}`] = null; });
      const meta = S.get(`unitMeta/${from}`);
      if (meta) { map[`unitMeta/${to}`] = meta; map[`unitMeta/${from}`] = null; }
      if (Object.keys(map).length && (await S.update(map)).ok === false) showToast('單位已改名，但管理者或檢閱紀錄沒有一起更新，請再檢查');
      await audit('參數', '單位改名', from, to);
    }
    const changed = ['openDay', 'deadlineMode', 'deadlineDay', 'lateEditPolicy', 'zeroBadge'].filter((k) => String(old[k]) !== String(d[k]));
    ['types', 'print', 'line', 'stars'].forEach((k) => { if (JSON.stringify(old[k]) !== JSON.stringify(d[k])) changed.push(k); });
    const LABEL = { openDay: '開放日', deadlineMode: '截止方式', deadlineDay: '截止日', lateEditPolicy: '截止後修改', zeroBadge: '0% 稱號', types: '小目標類型', print: '列印設定', line: 'LINE 文字', stars: '星級門檻' };
    if (changed.length) await audit('參數', `修改後台參數：${changed.map((k) => LABEL[k]).join('、')}`, changed.filter((k) => typeof old[k] !== 'object').map((k) => `${LABEL[k]} ${old[k]}`).join('；'), changed.filter((k) => typeof d[k] !== 'object').map((k) => `${LABEL[k]} ${d[k]}`).join('；'));
    state.settingsDraft = null;
    showToast('參數已儲存，講師端會立即套用');
  }

  const nextRoot = () => S.getRoot().replace(/20\d\d$/, String(YEAR + 1));
  async function rollover() {
    if (!document.getElementById('roConfirm').checked) { showToast('請先勾選確認'); return; }
    if (state.mode !== 'firebase') { showToast('試用模式不會建立雲端年度；正式環境才會寫入'); return; }
    if (!global.confirm(`建立新年度「${nextRoot()}」？目前年度「${S.getRoot()}」的資料不會被修改。`)) return;
    const lecturers = {};
    allLecturers().filter((l) => l.status !== 'disabled').forEach((l) => {
      const c = { id: l.id, name: l.name, unit: l.unit, role: 'lecturer', inputMode: l.inputMode || 'digital', lineBound: Boolean(l.lineUid), bindCode: l.bindCode || genCode('V'), coreVision: '', status: 'active', goals: [] };
      if (l.lineUid) c.lineUid = l.lineUid;
      ['phone', 'note', 'area', 'tags', 'uiMode'].forEach((k) => { if (l[k]) c[k] = l[k]; });
      if (l.profileReq) c.profileReq = l.profileReq; // 還沒處理的申請、還沒告訴講師的結果一起帶過去
      if (l.profileResult) c.profileResult = l.profileResult;
      lecturers[l.id] = c;
    });
    const data = { settings: { ...settings(), bootstrapped: true }, admins: S.get('admins') || {}, lecturers, reminderRules: S.get('reminderRules') || {}, unitMeta: S.get('unitMeta') || {}, bindRequests: S.get('bindRequests') || {} };
    const res = await S.callWorker('/team/rollover', { data });
    if (!res.ok) { showToast(`建立失敗：${res.msg || '請稍後再試'}`); return; }
    const target = res.data.root;
    await audit('年度', `建立新年度 ${target}（${Object.keys(lecturers).length} 位講師）`, S.getRoot(), target);
    global.alert(`已建立「${target}」。\n\n下一步：把 teams.js 裡「${TEAM.current.name}」的 root 改成 "${target}"、year 改成 ${YEAR + 1}，再重新部署網頁和 LINE 機器人（worker），兩邊會一起切到新年度。`);
  }

  /* ================= 單位負責人簡易模式 =================
   * 給單位負責人：看大家的愿心、找積極的講師、分區關心；提醒負責人另有「記錄與提醒」。
   * 區域（每位講師一個）與標籤（可多個）由各單位負責人自己設定：
   *   unitMeta/{單位}/areas/{id} = 名稱、unitMeta/{單位}/tags/{id} = 名稱
   *   lecturers/{id}/area = 區域 id、lecturers/{id}/tags/{標籤 id} = true
   * 「很積極」：最近 3 個月都有記錄，或年度達成率在單位前 25%。
   * 「記錄與提醒」：系統管理員、總管理員，或在「使用者與權限」勾了「提醒負責人」的單位負責人。 */
  const SIMPLE_KEY = 'vow_admin_simple_v1';
  const SIMPLE_ZOOM_KEY = 'vow_admin_simple_zoom_v1';
  function simpleAvailable() {
    return Boolean(state.me) && role() === 'unit' && scopeUnits().length > 0;
  }
  function simpleOn() {
    if (!simpleAvailable()) return false;
    let v = null;
    try { v = localStorage.getItem(SIMPLE_KEY); } catch { v = null; }
    return v !== '0';
  }
  function setSimple(on) {
    try { localStorage.setItem(SIMPLE_KEY, on ? '1' : '0'); } catch { /* 只影響這次 */ }
    state.drawer = null;
    global.scrollTo(0, 0);
  }
  function canRecord() {
    const real = state.realMe || state.me;
    return Boolean(real && (real.role === 'sys' || real.role === 'super' || real.remind));
  }
  function simpleUnit() {
    const units = scopeUnits();
    if (!units.includes(state.simple.unit)) state.simple.unit = units[0] || '';
    return state.simple.unit;
  }
  function unitMeta(unit) {
    const m = S.get(`unitMeta/${unit}`) || {};
    const list = (o) => Object.entries(o || {}).map(([id, v]) => ({ id, name: typeof v === 'string' ? v : (v && v.name) || '' })).filter((x) => x.name).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    return { areas: list(m.areas), tags: list(m.tags) };
  }
  function lecTags(l) {
    return Object.keys(l.tags || {}).filter((k) => l.tags[k]);
  }
  function recentMonths() {
    return [LAST_M, LAST_M - 1, LAST_M - 2].filter((m) => m >= 1);
  }
  /** 很積極的原因；不是就回傳空字串 */
  function activeReason(l, topCut) {
    const ms = recentMonths();
    if (ms.length === 3 && ms.every((m) => ['done', 'part'].includes(E.reportStatus(l, m)))) return '連續 3 個月都有記錄';
    const rate = computeLecturerStats(l).rate;
    if (rate > 0 && rate >= topCut) return `達成率 ${rate}%，${NO_UNIT ? '' : '單位'}前 25%`;
    return '';
  }
  function topCutOf(lecs) {
    const rates = lecs.map((l) => computeLecturerStats(l).rate).filter((r) => r > 0).sort((a, b) => b - a);
    if (!rates.length) return 101;
    return rates[Math.max(0, Math.ceil(rates.length * 0.25) - 1)];
  }
  function monthWord(l) {
    const s = E.reportStatus(l, NOW_M);
    if (s === 'none') return ['還沒立愿', 'sm-st-none'];
    if (s === 'done') return [`${NOW_M} 月記好了`, 'sm-st-done'];
    if (s === 'part') return [`${NOW_M} 月記了一部分`, 'sm-st-part'];
    return [`${NOW_M} 月還沒記`, 'sm-st-todo'];
  }
  function krWords(kr, m) {
    const v = (kr.monthlyValues || {})[m];
    if (v === undefined || v === null || v === '') return '還沒記';
    const n = Number(v);
    const unitL = kr.unitLabel || '次';
    if (kr.type === 'COUNT') {
      const sum = Object.values(kr.monthlyValues || {}).reduce((a, b) => a + (Number(b) || 0), 0);
      return `${n} ${unitL}（今年 ${sum} ${unitL}）`;
    }
    if (kr.type === 'PERIODIC') return n >= 100 ? '有做到' : n >= 50 ? '做了一部分' : '這個月沒有做';
    if (kr.type === 'MILESTONE') return n ? `做到第 ${n} 個階段` : '還沒開始';
    if (kr.type === 'QUALITATIVE') return `給自己 ${n} 分`;
    return `完成 ${n}%`;
  }
  function lastRecordedMonth(l) {
    for (let m = NOW_M; m >= 1; m -= 1) if (['done', 'part'].includes(E.reportStatus(l, m))) return m;
    return 0;
  }
  function simpleStars(stars) {
    const s = Math.round((Number(stars) || 0) * 2) / 2;
    return Array.from({ length: 5 }, (_, i) => `<i class="${s >= i + 1 ? 'on' : s >= i + 0.5 ? 'half' : ''}">★</i>`).join('');
  }

  /** 篩選後的講師；回傳 { all, list, cut, active } */
  function simpleList(unit) {
    const f = state.simple;
    const all = scopeLecturers().filter((l) => l.unit === unit).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    const cut = topCutOf(all);
    const active = all.filter((l) => activeReason(l, cut));
    let list = all;
    if (f.area === '__none') list = list.filter((l) => !l.area);
    else if (f.area !== 'ALL') list = list.filter((l) => l.area === f.area);
    const tagSel = Object.keys(f.tags).filter((k) => f.tags[k]);
    if (tagSel.length) list = list.filter((l) => tagSel.every((t) => (l.tags || {})[t]));
    if (f.recent.active) list = list.filter((l) => activeReason(l, cut));
    if (f.recent.todo) list = list.filter((l) => ['todo', 'part'].includes(E.reportStatus(l, NOW_M)));
    if (f.recent.nogoal) list = list.filter((l) => !(l.goals || []).length);
    if (f.recent.refl) list = list.filter((l) => (l.goals || []).some((g) => (g.krs || []).some((k) => k.reflections && (k.reflections[NOW_M] || k.reflections[LAST_M]))));
    const q = f.q.trim().toLowerCase();
    if (q) list = list.filter((l) => l.name.toLowerCase().includes(q));
    return { all, list, cut, active };
  }

  function renderSimple() {
    const unit = simpleUnit();
    const f = state.simple;
    if (f.tab === 'record' && !canRecord()) f.tab = 'vows';
    const units = scopeUnits();
    const z = Number(localStorage.getItem(SIMPLE_ZOOM_KEY)) || 1;
    const tabs = [['vows', '大家的愿心'], ...(canRecord() ? [['record', '記錄與提醒']] : []), ['tags', '區域與標籤']];
    const body = f.tab === 'record' ? renderSimpleRecord(unit) : f.tab === 'tags' ? renderSimpleTags(unit) : renderSimpleVows(unit);
    return `
      <div class="v2 sm ${f.sel && f.tab === 'vows' ? 'sm-has-sel' : ''}" style="${z !== 1 ? `zoom:${z}` : ''}">
        <header class="sm-head no-print">
          <div class="sm-brand"><div class="v2-logo" aria-hidden="true">愿</div><div><b>講師愿力表</b><span>${units.length > 1 ? `<select id="smUnit" aria-label="單位">${units.map((u) => `<option ${u === unit ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select>` : NO_UNIT ? '' : `${esc(unit)} · `}${ROLES.unit.label}</span></div></div>
          <nav class="sm-tabs" aria-label="簡易模式">${tabs.map(([k, t]) => `<button type="button" class="${f.tab === k ? 'on' : ''}" ${f.tab === k ? 'aria-current="page"' : ''} data-action="sm-tab" data-tab="${k}">${t}</button>`).join('')}</nav>
          <div class="sm-tools">
            <div class="sm-zoom" role="group" aria-label="字的大小">${[[1, '字'], [1.12, '字'], [1.25, '字']].map(([v, t], i) => `<button type="button" class="${z === v ? 'on' : ''}" aria-pressed="${z === v}" data-action="sm-zoom" data-z="${v}" style="font-size:${15 + i * 3}px" aria-label="${['標準', '大', '特大'][i]}">${t}</button>`).join('')}</div>
            ${renderTeamSelect()}
            <button type="button" class="sm-full" data-action="sm-full">完整管理端</button>
          </div>
        </header>
        ${state.me.viewAs ? `<div class="a3-viewas sm-viewas no-print" role="status"><span>目前是<strong>${ROLES.unit.label}版面</strong>${NO_UNIT ? '' : `（${esc(state.me.viewAs)}）`}</span><button type="button" class="v2-tbtn" data-action="view-reset">切回${esc(ROLES[state.realMe.role].label)}版面</button></div>` : ''}
        <main class="sm-main" id="main">${body}</main>
      </div>`;
  }

  function simpleFilters(unit, all, withRecent) {
    const f = state.simple;
    const meta = unitMeta(unit);
    const cnt = (fn) => all.filter(fn).length;
    const noArea = cnt((l) => !l.area);
    const recent = [
      ['active', '這陣子很積極'], ['todo', `${NOW_M} 月還沒記`], ['nogoal', '還沒立愿'], ['refl', '最近有寫心得']
    ];
    return `
      <div class="sm-fgroup"><div class="sm-flabel">區域</div>
        <div class="sm-arealist">
          <button type="button" class="${f.area === 'ALL' ? 'on' : ''}" data-action="sm-area" data-area="ALL"><span>全部</span><em>${all.length}</em></button>
          ${meta.areas.map((a) => `<button type="button" class="${f.area === a.id ? 'on' : ''}" data-action="sm-area" data-area="${esc(a.id)}"><span>${esc(a.name)}</span><em>${cnt((l) => l.area === a.id)}</em></button>`).join('')}
          ${noArea && meta.areas.length ? `<button type="button" class="${f.area === '__none' ? 'on' : ''}" data-action="sm-area" data-area="__none"><span>還沒分區域</span><em>${noArea}</em></button>` : ''}
        </div>
        ${meta.areas.length ? '' : '<p class="sm-hint">還沒有區域。人多的話，可以到「區域與標籤」分區。</p>'}
      </div>
      ${meta.tags.length ? `<div class="sm-fgroup"><div class="sm-flabel">標籤</div>
        <div class="sm-tagpills">${meta.tags.map((t) => `<button type="button" class="${f.tags[t.id] ? 'on' : ''}" aria-pressed="${Boolean(f.tags[t.id])}" data-action="sm-tagf" data-tag="${esc(t.id)}">#${esc(t.name)} <em>${cnt((l) => (l.tags || {})[t.id])}</em></button>`).join('')}</div></div>` : ''}
      ${withRecent ? `<div class="sm-fgroup"><div class="sm-flabel">最近的樣子</div>
        <div class="sm-checks">${recent.map(([k, t]) => `<label><input type="checkbox" class="v2-check" data-sm-recent="${k}" ${f.recent[k] ? 'checked' : ''}> ${t}</label>`).join('')}</div></div>` : ''}
      <button type="button" class="sm-link" data-action="sm-tab" data-tab="tags">設定區域與標籤 ›</button>`;
  }

  function renderSimpleVows(unit) {
    const f = state.simple;
    const { all, list, cut, active } = simpleList(unit);
    const meta = unitMeta(unit);
    const areaName = (id) => (meta.areas.find((a) => a.id === id) || {}).name || '';
    const tagName = (id) => (meta.tags.find((t) => t.id === id) || {}).name || '';
    if (f.sel && !all.find((l) => l.id === f.sel)) f.sel = '';
    const sel = all.find((l) => l.id === f.sel) || null;
    const filtered = f.area !== 'ALL' || Object.values(f.tags).some(Boolean) || Object.values(f.recent).some(Boolean) || f.q;
    const filterCount = (f.area !== 'ALL' ? 1 : 0) + Object.values(f.tags).filter(Boolean).length + Object.values(f.recent).filter(Boolean).length;
    const card = (l) => {
      const st = computeLecturerStats(l);
      const [mw, mc] = monthWord(l);
      const goals = l.goals || [];
      return `<button type="button" class="sm-card ${f.sel === l.id ? 'sel' : ''}" data-action="sm-sel" data-id="${esc(l.id)}">
        <span class="sm-card-top"><b>${esc(l.name)}</b>${l.area ? `<span class="sm-area">${esc(areaName(l.area))}</span>` : ''}<span class="sm-st ${mc}">${mw}</span></span>
        ${lecTags(l).length ? `<span class="sm-tags">${lecTags(l).map((t) => tagName(t) ? `<i>#${esc(tagName(t))}</i>` : '').join('')}</span>` : ''}
        ${l.coreVision ? `<span class="sm-vision">${esc(l.coreVision)}</span>` : (goals.length ? '' : '<span class="sm-vision muted">還沒寫下今年的愿景</span>')}
        ${goals.length ? `<span class="sm-goals">${goals.length} 個目標：${esc(goals.map((g) => g.title).join('、'))}</span>
        <span class="sm-rate"><span class="sm-stars" aria-label="${st.stars} 星">${simpleStars(st.stars)}</span><span class="v2-bar"><i style="width:${st.rate}%"></i></span><b>${st.rate}%</b></span>` : ''}
      </button>`;
    };
    const activeRow = active.length && !filtered ? `
      <section class="sm-active">
        <h2>這陣子很積極 <small>${active.length} 位</small></h2>
        <div class="sm-active-row">${active.slice(0, 8).map((l) => `<button type="button" class="sm-act" data-action="sm-sel" data-id="${esc(l.id)}"><b>${esc(l.name)}</b><span>${esc(activeReason(l, cut))}</span></button>`).join('')}</div>
      </section>` : '';
    return `
      <div class="sm-cols">
        <aside class="sm-side">
          <details class="sm-fdetails" ${state.simple.filterOpen ? 'open' : ''}>
            <summary data-action="sm-filter-toggle">更多篩選：區域、標籤、最近的樣子${filterCount ? `<em>${filterCount}</em>` : ''}</summary>
            ${simpleFilters(unit, all, true)}
          </details>
          <div class="sm-fdesk">${simpleFilters(unit, all, true)}</div>
        </aside>
        <section class="sm-center">
          <div class="sm-searchrow">
            <div class="v2-search">${ic('search')}<input id="smSearch" type="search" placeholder="找講師的名字" aria-label="找講師" value="${esc(f.q)}"></div>
            ${filtered ? '<button type="button" class="sm-link" data-action="sm-clear">清除篩選</button>' : ''}
          </div>
          ${activeRow}
          <h2 class="sm-h2">大家立的愿 <small>${filtered ? `符合 ${list.length} 位 / 共 ${all.length} 位` : `${all.length} 位`}</small></h2>
          <div class="sm-grid">${list.map(card).join('') || '<div class="v2-card v2-mute">沒有符合的講師。</div>'}</div>
        </section>
        <aside class="sm-detail">${sel ? renderSimpleDetail(sel, meta) : '<div class="sm-empty">點左邊一位講師，就能看他的愿心、目標和心得。</div>'}</aside>
      </div>`;
  }

  function renderSimpleDetail(l, meta) {
    const f = state.simple;
    const st = computeLecturerStats(l);
    const areaName = (meta.areas.find((a) => a.id === l.area) || {}).name || '';
    const tags = lecTags(l).map((t) => (meta.tags.find((x) => x.id === t) || {}).name).filter(Boolean);
    const m = lastRecordedMonth(l) || NOW_M;
    const refl = [];
    (l.goals || []).forEach((g) => (g.krs || []).forEach((k) => { const t = k.reflections && k.reflections[m]; if (t) refl.push(t); }));
    const note = (review(l.unit, NOW_M).notes || {})[l.id];
    const canTalk = Boolean(global.SpeechRecognition || global.webkitSpeechRecognition);
    const canSpeak = 'speechSynthesis' in global;
    const editing = f.editTags === l.id;
    const manage = can('lect:manage', l.unit);
    return `
      <div class="sm-dhead">
        <button type="button" class="sm-back" data-action="sm-sel" data-id="">${ic('chev')}回到大家的愿心</button>
        <h2>${esc(l.name)}</h2>
        <div class="sm-dsub">${NO_UNIT ? '' : `${esc(l.unit)} · `}${areaName ? `${esc(areaName)} · ` : ''}${l.lineUid ? 'LINE 已綁定' : 'LINE 未綁定'}</div>
        <div class="sm-tags">${tags.map((t) => `<i>#${esc(t)}</i>`).join('')}${manage ? `<button type="button" class="sm-addtag" data-action="sm-edit-tags" data-id="${esc(l.id)}">${editing ? '收起' : '＋ 標籤與區域'}</button>` : ''}</div>
      </div>
      ${editing ? `
      <div class="sm-tagedit">
        <label class="v2-field">區域<select id="smArea" class="v2-input"><option value="">還沒分區域</option>${meta.areas.map((a) => `<option value="${esc(a.id)}" ${l.area === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
        <div class="sm-flabel">標籤（可以選好幾個）</div>
        <div class="sm-tagpills">${meta.tags.map((t) => `<button type="button" class="${(l.tags || {})[t.id] ? 'on' : ''}" aria-pressed="${Boolean((l.tags || {})[t.id])}" data-action="sm-toggle-tag" data-id="${esc(l.id)}" data-tag="${esc(t.id)}">#${esc(t.name)}</button>`).join('') || '<span class="sm-hint">還沒有標籤，先到「區域與標籤」新增。</span>'}</div>
      </div>` : ''}
      <div class="sm-dblock">
        <div class="sm-flabel">今年的愿景</div>
        <p class="sm-dvision">${l.coreVision ? esc(l.coreVision) : '還沒寫'}</p>
        <div class="sm-rate big"><span class="sm-stars">${simpleStars(st.stars)}</span><b>${st.rate}%</b><span>${esc(st.badge)}</span></div>
      </div>
      <div class="sm-dblock">
        <div class="sm-flabel">目標 · ${m} 月記了什麼</div>
        ${(l.goals || []).map((g) => `
          <div class="sm-goal"><b>${esc(g.title)}</b>
            ${(g.krs || []).map((k) => `<div class="sm-kr"><span>${esc(k.title)}</span><em>${esc(krWords(k, m))}</em></div>`).join('')}
          </div>`).join('') || '<p class="sm-hint">還沒立愿。可以問問他今年想精進什麼。</p>'}
      </div>
      ${can('view:reflections') ? `
      <div class="sm-dblock">
        <div class="sm-flabel">${m} 月的心得</div>
        ${refl.length ? `<p class="sm-refl">${refl.map(esc).join('<br>')}</p>${canSpeak ? `<button type="button" class="v2-btn v2-btn-line sm-speak" data-action="sm-speak" data-text="${esc(refl.join('。'))}">唸給我聽</button>` : ''}` : '<p class="sm-hint">這個月沒有寫心得。</p>'}
      </div>` : ''}
      ${can('review:note', l.unit) ? `
      <div class="sm-dblock">
        <div class="sm-flabel">給他勉勵（講師打開愿力表就會看到）</div>
        <div class="sm-noterow">
          <textarea id="smNote" class="v2-input" rows="3" placeholder="例：感恩您這個月的用心，道親都有感受到。">${esc(f.noteDraft[l.id] !== undefined ? f.noteDraft[l.id] : (note ? note.text : ''))}</textarea>
          ${canTalk ? `<button type="button" class="sm-mic" data-action="sm-voice" aria-label="用說的">${ic('mic')}<span>用說的</span></button>` : ''}
        </div>
        ${note ? `<div class="sm-hint">上次由 ${esc(note.by)} 在 ${fmtTime(note.at)} 留的</div>` : ''}
        <button type="button" class="v2-btn v2-btn-primary sm-send" data-action="sm-note" data-id="${esc(l.id)}">送出勉勵</button>
      </div>` : ''}
      ${manage ? `
      <div class="sm-dblock">
        <label class="v2-field">講師手機畫面
          <select id="smUiMode" class="v2-input" data-id="${esc(l.id)}">
            <option value="" ${!l.uiMode ? 'selected' : ''}>讓講師自己選</option>
            <option value="home" ${l.uiMode === 'home' ? 'selected' : ''}>家常版：字大、一次只問一題</option>
            <option value="general" ${l.uiMode === 'general' ? 'selected' : ''}>一般版：一頁看到全部</option>
          </select>
        </label>
      </div>` : ''}`;
  }

  function renderSimpleRecord(unit) {
    const f = state.simple;
    const meta = unitMeta(unit);
    const all = scopeLecturers().filter((l) => l.unit === unit).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    const notYet = (l) => E.reportStatus(l, NOW_M) !== 'done';
    let list = all;
    if (f.area === '__none') list = list.filter((l) => !l.area);
    else if (f.area !== 'ALL') list = list.filter((l) => l.area === f.area);
    const tagSel = Object.keys(f.tags).filter((k) => f.tags[k]);
    if (tagSel.length) list = list.filter((l) => tagSel.every((t) => (l.tags || {})[t]));
    const done = list.filter((l) => !notYet(l));
    const shown = f.showDone ? list : list.filter(notYet);
    const bound = list.filter((l) => notYet(l) && l.lineUid);
    const dl = E.deadlineOf(YEAR, NOW_M);
    const tagName = (id) => (meta.tags.find((t) => t.id === id) || {}).name || '';
    const areaCount = (fn) => all.filter((l) => fn(l) && notYet(l)).length;
    return `
      <div class="sm-cols two">
        <aside class="sm-side">
          <div class="sm-fgroup"><div class="sm-flabel">區域 · 還沒記好的人數</div>
            <div class="sm-arealist">
              <button type="button" class="${f.area === 'ALL' ? 'on' : ''}" data-action="sm-area" data-area="ALL"><span>全部</span><em>還沒 ${areaCount(() => true)}</em></button>
              ${meta.areas.map((a) => `<button type="button" class="${f.area === a.id ? 'on' : ''}" data-action="sm-area" data-area="${esc(a.id)}"><span>${esc(a.name)}</span><em>還沒 ${areaCount((l) => l.area === a.id)}</em></button>`).join('')}
              ${meta.areas.length && all.some((l) => !l.area) ? `<button type="button" class="${f.area === '__none' ? 'on' : ''}" data-action="sm-area" data-area="__none"><span>還沒分區域</span><em>還沒 ${areaCount((l) => !l.area)}</em></button>` : ''}
            </div>
          </div>
        </aside>
        <section class="sm-center">
          <h2 class="sm-h2">${NOW_M} 月還沒記好的講師 <small>${list.filter(notYet).length} 位 · ${dl.getMonth() + 1} 月 ${dl.getDate()} 日截止</small></h2>
          <div class="v2-card sm-table">
            <div class="sm-tr sm-th"><span>講師</span><span>標籤</span><span>${NOW_M} 月</span><span>上次提醒</span><span></span></div>
            ${shown.map((l) => {
              const [mw, mc] = monthWord(l);
              const last = lastReminded(l.id);
              return `<div class="sm-tr">
                <span><b>${esc(l.name)}</b></span>
                <span class="sm-tags">${lecTags(l).map((t) => tagName(t) ? `<i>#${esc(tagName(t))}</i>` : '').join('')}</span>
                <span><span class="sm-st ${mc}">${mw}</span></span>
                <span class="sm-muted">${last ? fmtTime(last) : '還沒提醒過'}</span>
                <span class="sm-acts">
                  ${l.phone ? (f.phone[l.id] ? `<a class="v2-tbtn" href="tel:${esc(l.phone.replace(/[^\d+]/g, ''))}">${esc(l.phone)}</a>` : `<button type="button" class="v2-tbtn" data-action="sm-phone" data-id="${esc(l.id)}">看電話</button>`) : ''}
                  ${notYet(l) ? (l.lineUid ? `<button type="button" class="v2-tbtn a3-primary" data-action="sm-remind" data-id="${esc(l.id)}">LINE 提醒</button>` : '<span class="sm-muted">沒綁 LINE</span>') : ''}
                </span>
              </div>`;
            }).join('') || '<div class="v2-mute" style="padding:20px;">大家都記好了，感恩！</div>'}
          </div>
          <div class="sm-recfoot">
            <label class="sm-checks"><span><input type="checkbox" class="v2-check" id="smShowDone" ${f.showDone ? 'checked' : ''}> 也顯示已經記好的 ${done.length} 位</span></label>
            ${bound.length > 1 ? `<button type="button" class="v2-btn v2-btn-primary" data-action="sm-remind-all">用 LINE 一起提醒有綁定的 ${bound.length} 位</button>` : ''}
          </div>
          <p class="sm-hint">每位講師個別收到自己的提醒卡；每次傳送都會記在操作紀錄。</p>
        </section>
      </div>`;
  }

  function renderSimpleTags(unit) {
    const meta = unitMeta(unit);
    const all = scopeLecturers().filter((l) => l.unit === unit).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    const manage = can('lect:manage', unit);
    const row = (kind, x, n) => `
      <div class="sm-metarow"><span><b>${kind === 'tags' ? '#' : ''}${esc(x.name)}</b><em>${n} 位</em></span>
        ${manage ? `<span class="sm-acts"><button type="button" class="v2-tbtn" data-action="sm-meta-rename" data-kind="${kind}" data-id="${esc(x.id)}">改名</button><button type="button" class="v2-tbtn" data-action="sm-meta-del" data-kind="${kind}" data-id="${esc(x.id)}">刪除</button></span>` : ''}
      </div>`;
    return `
      <div class="sm-tagpage">
        <section class="v2-card sm-meta">
          <h2 class="sm-h2">區域 <small>每位講師一個，例如住的地方或負責的佛堂</small></h2>
          ${meta.areas.map((a) => row('areas', a, all.filter((l) => l.area === a.id).length)).join('') || '<p class="sm-hint">還沒有區域。</p>'}
          ${all.some((l) => !l.area) ? `<div class="sm-metarow muted"><span><b>還沒分區域</b><em>${all.filter((l) => !l.area).length} 位</em></span></div>` : ''}
          ${manage ? '<button type="button" class="v2-btn v2-btn-line" data-action="sm-meta-add" data-kind="areas">＋ 新增區域</button>' : ''}
        </section>
        <section class="v2-card sm-meta">
          <h2 class="sm-h2">標籤 <small>可以有好幾個，例如 #資深 #經典</small></h2>
          ${meta.tags.map((t) => row('tags', t, all.filter((l) => (l.tags || {})[t.id]).length)).join('') || '<p class="sm-hint">還沒有標籤。</p>'}
          ${manage ? '<button type="button" class="v2-btn v2-btn-line" data-action="sm-meta-add" data-kind="tags">＋ 新增標籤</button>' : ''}
        </section>
        ${manage && (meta.areas.length || meta.tags.length) ? `
        <section class="v2-card sm-meta wide">
          <h2 class="sm-h2">幫講師分區域、貼標籤 <small>改了就存好</small></h2>
          <div class="sm-assign">
            ${all.map((l) => `
              <div class="sm-arow">
                <b>${esc(l.name)}</b>
                ${meta.areas.length ? `<select class="v2-input" data-sm-assign-area="${esc(l.id)}" aria-label="${esc(l.name)} 的區域"><option value="">還沒分區域</option>${meta.areas.map((a) => `<option value="${esc(a.id)}" ${l.area === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>` : '<span></span>'}
                <span class="sm-tagpills">${meta.tags.map((t) => `<button type="button" class="${(l.tags || {})[t.id] ? 'on' : ''}" aria-pressed="${Boolean((l.tags || {})[t.id])}" data-action="sm-toggle-tag" data-id="${esc(l.id)}" data-tag="${esc(t.id)}">#${esc(t.name)}</button>`).join('')}</span>
              </div>`).join('')}
          </div>
        </section>` : ''}
      </div>`;
  }

  async function simpleRemind(list) {
    const targets = list.filter((l) => l.lineUid);
    if (!targets.length) return;
    const text = `${settings().line.greeting}\n${settings().line.body}`;
    if (!global.confirm(targets.length === 1 ? `用 LINE 提醒 ${targets[0].name}？` : `用 LINE 提醒 ${targets.length} 位講師？`)) return;
    let ok = 0;
    let fail = 0;
    let simulated = false;
    for (const l of targets) {
      const res = await S.sendSinglePush(l.lineUid, fillTpl(text, l, NOW_M), { kind: 'reminder', lecturerId: l.id, month: NOW_M });
      if (res.simulated) simulated = true;
      if (res.ok || res.simulated) ok += 1; else fail += 1;
    }
    const unit = simpleUnit();
    await S.push('reminderLogs', { t: Date.now(), uid: state.me.uid, who: state.me.name, what: `回報提醒 · ${unit}（簡易模式）`, unit, ok, fail, ids: targets.map((l) => l.id).join(','), kind: 'reminder', manual: true });
    await audit('提醒', `簡易模式提醒 ${targets.length} 位`, '', `成功 ${ok}${fail ? `，失敗 ${fail}` : ''}`);
    showToast(simulated ? `試用模式：模擬傳送 ${ok} 位` : `已提醒 ${ok} 位${fail ? `，${fail} 位沒有送到` : ''}`);
  }

  async function simpleAction(action, ds) {
    const f = state.simple;
    const unit = simpleUnit();
    const findLec = (id) => allLecturers().find((l) => l.id === id);
    switch (action) {
      case 'sm-tab': f.tab = ds.tab; f.sel = ''; f.area = 'ALL'; f.tags = {}; global.scrollTo(0, 0); break;
      case 'sm-full': setSimple(false); break;
      case 'sm-zoom': try { localStorage.setItem(SIMPLE_ZOOM_KEY, ds.z); } catch { /* 只影響這次 */ } break;
      case 'sm-area': f.area = ds.area; break;
      case 'sm-tagf': f.tags[ds.tag] = !f.tags[ds.tag]; break;
      case 'sm-clear': f.area = 'ALL'; f.tags = {}; f.recent = {}; f.q = ''; break;
      case 'sm-filter-toggle': f.filterOpen = !f.filterOpen; break;
      case 'sm-sel': f.sel = ds.id || ''; f.editTags = ''; if (global.innerWidth < 1100) global.scrollTo(0, 0); break;
      case 'sm-edit-tags': f.editTags = f.editTags === ds.id ? '' : ds.id; break;
      case 'sm-phone': f.phone[ds.id] = true; break;
      case 'sm-speak': speakText(ds.text); return;
      case 'sm-voice': {
        const Rec = global.SpeechRecognition || global.webkitSpeechRecognition;
        if (!Rec) return;
        const rec = new Rec();
        rec.lang = 'zh-TW';
        rec.onresult = (ev) => {
          const box = document.getElementById('smNote');
          if (!box) return;
          box.value = `${box.value}${box.value ? '，' : ''}${ev.results[0][0].transcript}`;
          f.noteDraft[f.sel] = box.value;
        };
        rec.onerror = () => showToast('沒有聽清楚，請再按一次，或用打的');
        rec.start();
        showToast('請開始說話…');
        return;
      }
      case 'sm-note': {
        const l = findLec(ds.id);
        const box = document.getElementById('smNote');
        const text = (box ? box.value : '').trim();
        if (!l) return;
        if (!text) { showToast('請先寫幾句話'); return; }
        const prev = (review(l.unit, NOW_M).notes || {})[l.id];
        const r = await S.update({ [`reviews/${l.unit}/${NOW_M}/notes/${l.id}`]: { text, by: state.me.name, uid: state.me.uid, at: Date.now() } });
        if (r.ok === false) { showToast('沒有存到，請再試一次'); return; }
        delete f.noteDraft[l.id];
        await audit('檢閱', `留勉勵給 ${l.name}（${NOW_M} 月）`, prev ? prev.text : '', text);
        showToast(`已送出，${l.name}打開愿力表就會看到`);
        break;
      }
      case 'sm-toggle-tag': {
        const l = findLec(ds.id);
        if (!l) return;
        l.tags = { ...(l.tags || {}) };
        if (l.tags[ds.tag]) delete l.tags[ds.tag]; else l.tags[ds.tag] = true;
        if (!Object.keys(l.tags).length) delete l.tags;
        await saveLec(l);
        break;
      }
      case 'sm-remind': { const l = findLec(ds.id); if (l) await simpleRemind([l]); break; }
      case 'sm-remind-all': {
        const list = scopeLecturers().filter((l) => l.unit === unit && E.reportStatus(l, NOW_M) !== 'done' && (f.area === 'ALL' || (f.area === '__none' ? !l.area : l.area === f.area)));
        await simpleRemind(list);
        break;
      }
      case 'sm-meta-add': {
        const word = ds.kind === 'areas' ? '區域' : '標籤';
        const name = (global.prompt(`新的${word}名稱`) || '').trim().replace(/^#/, '');
        if (!name) return;
        if (unitMeta(unit)[ds.kind].some((x) => x.name === name)) { showToast(`已經有「${name}」了`); return; }
        const id = `${ds.kind === 'areas' ? 'a' : 't'}${Date.now().toString(36)}`;
        const r = await S.set(`unitMeta/${unit}/${ds.kind}/${id}`, name);
        if (r && r.ok === false) { showToast('沒有存到：資料庫規則可能還沒更新'); return; }
        await audit('區域標籤', `${unit} 新增${word}「${name}」`);
        break;
      }
      case 'sm-meta-rename': {
        const word = ds.kind === 'areas' ? '區域' : '標籤';
        const cur = unitMeta(unit)[ds.kind].find((x) => x.id === ds.id);
        if (!cur) return;
        const name = (global.prompt(`把「${cur.name}」改成`, cur.name) || '').trim().replace(/^#/, '');
        if (!name || name === cur.name) return;
        await S.set(`unitMeta/${unit}/${ds.kind}/${ds.id}`, name);
        await audit('區域標籤', `${unit} ${word}改名`, cur.name, name);
        break;
      }
      case 'sm-meta-del': {
        const word = ds.kind === 'areas' ? '區域' : '標籤';
        const cur = unitMeta(unit)[ds.kind].find((x) => x.id === ds.id);
        if (!cur) return;
        const used = scopeLecturers(true).filter((l) => l.unit === unit && (ds.kind === 'areas' ? l.area === ds.id : (l.tags || {})[ds.id]));
        if (!global.confirm(`刪除${word}「${cur.name}」？${used.length ? `\n${used.length} 位講師會拿掉這個${word}。` : ''}`)) return;
        for (const l of used) {
          if (ds.kind === 'areas') delete l.area;
          else { l.tags = { ...l.tags }; delete l.tags[ds.id]; if (!Object.keys(l.tags).length) delete l.tags; }
          await saveLec(l);
        }
        await S.set(`unitMeta/${unit}/${ds.kind}/${ds.id}`, null);
        await audit('區域標籤', `${unit} 刪除${word}「${cur.name}」`);
        if (f.area === ds.id) f.area = 'ALL';
        delete f.tags[ds.id];
        break;
      }
      default: return;
    }
    render();
  }
  function speakText(text) {
    if (!('speechSynthesis' in global) || !text) return;
    try {
      global.speechSynthesis.cancel();
      const u = new global.SpeechSynthesisUtterance(String(text));
      u.lang = 'zh-TW';
      u.rate = 0.9;
      global.speechSynthesis.speak(u);
    } catch { /* 這個瀏覽器不能唸 */ }
  }
  /** 簡易模式的下拉選單與勾選 */
  async function simpleChange(t) {
    const f = state.simple;
    if (t.id === 'smUnit') { f.unit = t.value; f.sel = ''; f.area = 'ALL'; f.tags = {}; render(); return true; }
    if (t.dataset.smRecent) { f.recent[t.dataset.smRecent] = t.checked; render(); return true; }
    if (t.id === 'smShowDone') { f.showDone = t.checked; render(); return true; }
    if (t.id === 'smArea' || t.dataset.smAssignArea) {
      const l = allLecturers().find((x) => x.id === (t.dataset.smAssignArea || f.sel));
      if (!l) return true;
      if (t.value) l.area = t.value; else delete l.area;
      await saveLec(l);
      showToast('已存好');
      render();
      return true;
    }
    if (t.id === 'smUiMode') {
      const l = allLecturers().find((x) => x.id === t.dataset.id);
      if (!l) return true;
      const old = l.uiMode || '';
      if (t.value) l.uiMode = t.value; else delete l.uiMode;
      const NAME = { '': '講師自己選', home: '家常版', general: '一般版' };
      await saveLec(l, '講師資料', `${l.name} 的手機畫面`, NAME[old], NAME[t.value]);
      showToast('已存好，講師下次打開就會換');
      return true;
    }
    return false;
  }

  /* ================= events ================= */
  function bindEvents() {
    const app = document.getElementById('app');
    app.addEventListener('click', (e) => {
      if (e.target.closest('input[type="checkbox"], label input, select')) return;
      const el = e.target.closest('[data-action]');
      if (!el || el.disabled) return;
      if (el.dataset.action !== 'gate-login') e.preventDefault(); // LINE 登入要讓連結自己前往
      handleAction(el.dataset.action, el).catch((err) => { console.error(err); showToast('發生錯誤，請重試'); });
    });
    app.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"][data-action]')) { e.preventDefault(); e.target.click(); }
    });
    // 中文輸入法（倉頡、注音等）選字期間不要重畫畫面，否則每按一鍵就被當成一個字送出
    let composing = false;
    app.addEventListener('compositionstart', () => { composing = true; });
    app.addEventListener('compositionend', (e) => {
      composing = false;
      const t = e.target;
      if (t.id === 'lectSearch' && state.lect.q !== t.value) { state.lect.q = t.value; render(); }
      if (t.id === 'smSearch' && state.simple.q !== t.value) { state.simple.q = t.value; render(); }
    });
    app.addEventListener('input', (e) => {
      const t = e.target;
      if ((t.id === 'lectSearch' || t.id === 'smSearch') && (composing || e.isComposing)) return;
      if (t.id === 'smSearch') { state.simple.q = t.value; render(); return; }
      if (t.id === 'smNote') { state.simple.noteDraft[state.simple.sel] = t.value; return; }
      if (t.dataset.pf !== undefined) { setByPath(loadDraft(), t.dataset.pf, t.value); saveDraft(); return; }
      if (t.dataset.sf !== undefined && state.settingsDraft) { setByPath(state.settingsDraft, t.dataset.sf, t.value); return; }
      if (t.dataset.mv !== undefined) {
        state.paper.edits = state.paper.edits || {};
        state.paper.edits[t.dataset.mv] = t.value;
        const dirty = document.getElementById('pmDirty');
        if (dirty) dirty.textContent = `已修改 ${Object.keys(state.paper.edits).length} 格，記得儲存`;
        return;
      }
      if (t.id === 'lectSearch') { state.lect.q = t.value; render(); return; }
      if (t.id === 'rmText') { state.remind.text = t.value; return; }
      if (t.id === 'ivName') { state.users.invite.name = t.value; return; }
      if (t.id === 'ueName' && state.users.editDraft) { state.users.editDraft.name = t.value; }
    });
    app.addEventListener('change', (e) => {
      const t = e.target;
      if (['smUnit', 'smShowDone', 'smArea', 'smUiMode'].includes(t.id) || t.dataset.smRecent || t.dataset.smAssignArea) { simpleChange(t); return; }
      const id = t.id;
      const v = t.value;
      if (id === 'teamSel') { TEAM.switchTo(v); return; }
      if (id === 'viewAs') { switchView(v); return; }
      if (id === 'demoRole') {
        state.demoRole = v;
        localStorage.setItem(DEMO_KEY, v);
        state.me = { ...DEMO_USERS[v] };
        state.realMe = null;
        applyView();
        state.selected = {}; state.drawer = null; state.settingsDraft = null; state.review.unit = '';
        state.print.units = {};
        render();
        showToast(`已切換為 ${ROLES[v].label}（${DEMO_USERS[v].name}）`);
        return;
      }
      if (t.dataset.selectId) { state.selected[t.dataset.selectId] = t.checked; render(); return; }
      if (id === 'lectAll') {
        document.querySelectorAll('[data-select-id]').forEach((c) => { state.selected[c.dataset.selectId] = t.checked; });
        render();
        return;
      }
      if (t.dataset.prUnit) { state.print.units[t.dataset.prUnit] = t.checked; render(); return; }
      if (t.dataset.prOpt) { state.print[t.dataset.prOpt] = t.checked; render(); return; }
      if (t.dataset.ivUnit) { state.users.invite.units[t.dataset.ivUnit] = t.checked; return; }
      if (t.dataset.ueUnit) { state.users.editDraft.units[t.dataset.ueUnit] = t.checked; return; }
      if (t.dataset.sfType) { state.settingsDraft.types[t.dataset.sfType] = t.checked; render(); return; }
      if (t.dataset.sf !== undefined) { setByPath(state.settingsDraft, t.dataset.sf, t.value); render(); return; }
      if (t.dataset.pf !== undefined) { setByPath(loadDraft(), t.dataset.pf, t.value); saveDraft(); if (t.tagName === 'SELECT') render(); return; }
      if (t.dataset.mv !== undefined) return;
      const map = {
        rvUnit: () => { state.review.unit = v; state.review.sel = ''; },
        rvMonth: () => { state.review.month = Number(v); },
        lectUnit: () => { state.lect.unit = v; },
        lectLine: () => { state.lect.line = v; },
        lectCare: () => { state.lect.care = v; },
        pmMonth: () => { state.paper.month = Number(v); state.paper.edits = {}; },
        pmUnit: () => { state.paper.unit = v; },
        prCopies: () => { state.print.copies = Math.min(200, Math.max(1, Number(v) || 1)); },
        prSort: () => { state.print.sort = v; },
        rmUnit: () => { state.remind.unit = v; },
        rmStatus: () => { state.remind.status = v; },
        rmExcl7: () => { state.remind.excl7 = t.checked; },
        ivRole: () => { state.users.invite.role = v; state.users.invite.name = (document.getElementById('ivName') || {}).value || state.users.invite.name; },
        ueRole: () => { state.users.editDraft.role = v; },
        ueStatus: () => { state.users.editDraft.status = v; return 'skip'; },
        auWho: () => { state.audit.who = v; },
        auType: () => { state.audit.type = v; },
        auDays: () => { state.audit.days = Number(v); }
      };
      if (map[id]) { if (map[id]() !== 'skip') render(); }
    });
    app.addEventListener('focusout', () => {
      setTimeout(() => { if (renderPending && !isEditing()) { renderPending = false; render(); } }, 50);
    });
  }

  /* ================= init ================= */
  async function init() {
    render();
    bindEvents();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
    setTimeout(() => { if (!state.me && !state.gate) { state.slow = true; render(); } }, 10000);
    const res = await S.initCloudIfConfigured(onDataChange, { nodes: ['admins', 'invites', 'bindRequests', 'reviews', 'audit', 'printLogs', 'reminderRules', 'reminderLogs', 'unitMeta'], all: true });
    state.mode = res.mode === 'firebase' ? 'firebase' : 'local';
    state.uid = res.uid;
    if (state.mode !== 'firebase') {
      // 試用模式：放入示範管理者，讓「使用者與權限」有內容可看
      const admins = S.get('admins') || {};
      if (!Object.keys(admins).length) {
        const seed = {};
        Object.values(DEMO_USERS).forEach((u) => { seed[u.uid] = { name: u.name, role: u.role, units: u.units, status: 'active', lastLogin: Date.now() - Math.floor(Math.random() * 5) * DAY }; });
        await S.set('admins', seed);
      }
    }
    if (TEAM.many && state.uid) {
      state.teams = await S.myTeams('admins');
      // 沒指定團隊時，只管理另一個團隊的人直接過去
      if (!TEAM.chosen && state.teams.length === 1 && state.teams[0].team !== TEAM.current) { TEAM.switchTo(state.teams[0].team.id); return; }
    }
    await resolveGate();
    render();
  }

  // 從 LINE 登入頁按「返回」還原舊畫面時，重畫以顯示替代登入方式
  global.addEventListener('pageshow', (e) => {
    if (e.persisted && state.gate && state.gate.kind === 'login') render();
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
