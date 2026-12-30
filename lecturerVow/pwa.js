/* 講師愿力表系統 — 講師個人 PWA（UI v2：2026-12 改版）
 * 兩種畫面，選擇記在講師帳號（lec.uiMode）：
 * - 家常版：一次只做一件事，一題一題記、最後說心得；其他功能收在「需要幫忙」
 * - 一般版：上方身分與今年成績，下面是自己寫的目標清單，一次填一項；其他功能收在「其他功能」
 */
(function (global) {
  'use strict';

  const { computeKrProgress, computeGoalStats, computeLecturerStats } = global.VowEngine;
  const TEAM = global.VowTeam;
  const MY_ID_KEY = TEAM.key('vow_my_lecturer_id_v1');
  const YEAR = (global.VOW_CONFIG && global.VOW_CONFIG.year) || new Date().getFullYear();
  // 跨年後（下一年度還沒啟用前）停在 12 月，才能補填上一年度的最後一個月
  const NOW_M = global.VowEngine.currentMonth(YEAR);
  // 沒登入時存的愿力表另外留一份 { 講師 id: 愿力表 }：登入後雲端名單會蓋掉本機名單，靠這份才能帶上雲端
  const LOCAL_KEY = TEAM.key('lecturer_vow_local_only_v1');
  const HAS_CLOUD = Boolean(global.VOW_CONFIG && global.VOW_CONFIG.firebase && global.VOW_CONFIG.firebase.apiKey);
  const isDemo = (id) => global.VowEngine.DEFAULT_LECTURERS.some((l) => l.id === id);
  let importing = false;
  function localOnly() {
    try { return JSON.parse(localStorage.getItem(LOCAL_KEY)) || {}; } catch { return {}; }
  }
  function setLocalOnly(id, lec) {
    const all = localOnly();
    if (lec) all[id] = lec;
    else delete all[id];
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(all)); } catch { /* 空間不足時維持原狀 */ }
  }
  /** 舊版沒登入就建立的資料只在本機名單裡，要在雲端名單蓋掉之前先留下來 */
  function rescueLegacyLocal() {
    if (!HAS_CLOUD || !state.myId || isDemo(state.myId) || localOnly()[state.myId]) return;
    try {
      const lec = (JSON.parse(localStorage.getItem(TEAM.key('lecturer_vow_pwa_v1'))) || []).find((l) => l && l.id === state.myId);
      if (lec && !lec.lineUid) setLocalOnly(lec.id, lec);
    } catch { /* 沒有舊資料 */ }
  }
  /** 登入後，下一份可以帶上雲端的本機愿力表 */
  function nextImport(mine) {
    if (!state.cloudUid || importing || !global.VowStore.isLecturersLoaded()) return null;
    const list = global.VowStore.getLecturers();
    for (const lec of Object.values(localOnly())) {
      const same = list.find((l) => l.id === lec.id);
      if (same && same.lineUid !== state.cloudUid) continue; // 雲端那份不是這個帳號的，不能動
      if (!mine) return { lec };
      const diff = global.VowEngine.mergeLecturer(mine, lec);
      if (diff.goals + diff.krs + diff.months) return { lec, diff };
      setLocalOnly(lec.id, null); // 雲端都有了
    }
    return null;
  }

  const NO_UNIT = TEAM.noUnit; // 全團隊同一個單位：不顯示、也不用選
  const LEAD = NO_UNIT ? '負責人' : '單位負責人';
  function unitsList() {
    const E = global.VowEngine;
    const list = E && E.activeUnits ? E.activeUnits() : [];
    return list.length ? list : ['瑞周全真', '瑞周天惠', '先天', '瑞周天曉', '益新', '啟化', '天仁', '瑞周天達', '瑞周天定', '瑞周金剛', '瑞周精德', '瑞周天罡', '天嘉', '天庭', '天任', '天新', '大光寺'];
  }

  // LIFF 第一次轉入時，原本的參數包在 liff.state 裡
  const urlParam = (k) => {
    const q = new URLSearchParams(global.location.search);
    return q.get(k) || new URLSearchParams((q.get('liff.state') || '').replace(/^[^?]*\??/, '')).get(k) || '';
  };
  const urlTab = urlParam('tab');
  /* 掃 QR Code 或點機器人按鈕帶來的綁定碼；登入會離開頁面，所以先記著，一小時內有效 */
  const BIND_KEY = TEAM.key('lecturer_vow_bind_code');
  function savedBind() {
    try {
      const b = JSON.parse(localStorage.getItem(BIND_KEY));
      return b && Date.now() - b.at < 3600000 ? String(b.code) : '';
    } catch { return ''; }
  }
  function setBind(code) {
    state.bindCode = code || '';
    state.bindHit = undefined; // 換一組碼就重新查
    try {
      if (code) localStorage.setItem(BIND_KEY, JSON.stringify({ code, at: Date.now() }));
      else localStorage.removeItem(BIND_KEY);
    } catch { /* 只影響登入後是否自動帶入 */ }
  }
  const state = {
    myId: localStorage.getItem(MY_ID_KEY) || '',
tab: ['new', 'print'].includes(urlTab) ? urlTab : 'overview', // 舊連結 ?tab=monthly 也是到首頁
    activeGoalIndex: 0,
    activeMonth: NOW_M,
    fill: null, // 正在填的那一項 { goalId, krId, val, note }
    flow: null, // 家常版：一題一題記 { m, items:[{goalId, krId}], i, note, single, noteOnly }
    edit: null,
    newStep: 1,
    printLayout: 'single',
    cloudMode: 'local',
    cloudUid: null,
    teams: [], // 這個帳號有愿力表的團隊
    teamPick: null, // 要請使用者選團隊時的選項
    bindHit: undefined, // 綁定碼查詢結果：undefined 還沒查、null 查詢中、{ found } 或 { error }
    bindCode: ''
  };
  setBind(global.VowEngine.normalizeBindCode(urlParam('bind')).slice(0, 12) || savedBind());

  const SAVE_SLOW_MS = 8000;
  let toastTimer = null;

  /* ---------------- helpers ---------------- */
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const ICON = {
    check: '<path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/>',
    home: '<path stroke-linecap="round" stroke-linejoin="round" d="M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1v-9.5z"/>',
    cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path stroke-linecap="round" d="M8 3v4M16 3v4M3.5 10h17"/>',
    plus: '<path stroke-linecap="round" d="M12 5v14M5 12h14"/>',
    print: '<path stroke-linecap="round" stroke-linejoin="round" d="M7 9V3.5h10V9M7 17H5a2 2 0 01-2-2v-4a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2h-2M7 14h10v6.5H7z"/>',
    edit: '<path stroke-linecap="round" stroke-linejoin="round" d="M16.9 4.6l2.5 2.5M4 20l4.2-.9L19.1 8.2a1.8 1.8 0 000-2.5l-.8-.8a1.8 1.8 0 00-2.5 0L4.9 15.8 4 20z"/>',
    right: '<path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/>',
    left: '<path stroke-linecap="round" stroke-linejoin="round" d="M15 5l-7 7 7 7"/>',
    swap: '<path stroke-linecap="round" stroke-linejoin="round" d="M16 4l4 4-4 4M20 8H8M8 20l-4-4 4-4M4 16h12"/>',
    chat: '<path stroke-linecap="round" stroke-linejoin="round" d="M4 5h16v11H9l-5 4z"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path stroke-linecap="round" d="M5 11a7 7 0 0014 0M12 18v3"/>',
    line: '<path stroke-linejoin="round" d="M12 4C7 4 3 7.2 3 11.2c0 3.6 3.2 6.6 7.5 7.1l.4 2.2c.1.5.6.6 1 .3 2.3-1.6 6.8-4.7 8.3-7.2.5-.8.8-1.6.8-2.4C21 7.2 17 4 12 4z"/>'
  };
  function icon(name, cls) {
    return `<svg class="${cls || 'i'}" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true">${ICON[name] || ''}</svg>`;
  }
  const GOOGLE_G = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.8 6.1C12.3 13.5 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.5 5.8c4.4-4 6.8-10 6.8-17.2z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.7-2.9-.7-4.7s.3-3.2.7-4.7l-7.8-6.1C1 16.5 0 20.1 0 24s1 7.5 2.6 10.8l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.7-4-13.6-9.8l-7.8 6.1C6.6 42.6 14.6 48 24 48z"/></svg>';
  const STAR_PATH = 'M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z';
  let starUid = 0;

  /** 真正的半顆星（SVG 裁切），取代舊版 ☆ 同時代表半星與空星 */
  function starsSvg(stars) {
    const s = Number(stars) || 0;
    const items = [];
    for (let i = 0; i < 5; i++) {
      const fill = Math.max(0, Math.min(1, s - i));
      if (fill >= 1) {
        items.push(`<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#B8902F" d="${STAR_PATH}"/></svg>`);
      } else if (fill > 0) {
        const id = `vs${++starUid}`;
        items.push(`<svg viewBox="0 0 24 24" aria-hidden="true"><defs><clipPath id="${id}"><rect x="0" y="0" width="12" height="24"/></clipPath></defs><path fill="#E4DFD3" d="${STAR_PATH}"/><path fill="#B8902F" clip-path="url(#${id})" d="${STAR_PATH}"/></svg>`);
      } else {
        items.push(`<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#E4DFD3" d="${STAR_PATH}"/></svg>`);
      }
    }
    return `<span class="v2-stars" role="img" aria-label="${s.toFixed(1)} 顆星">${items.join('')}</span>`;
  }

  function showToast(msg) {
    const box = document.getElementById('toastBox');
    const txt = document.getElementById('toastText');
    if (!box || !txt) return;
    txt.textContent = msg;
    box.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.classList.add('hidden'), 2600);
  }

  /** 存講師資料；雲端沒存到時提示使用者（多人同時使用時，失敗不能靜默） */
  function saveMine(lec) {
    if (HAS_CLOUD && !state.cloudUid) setLocalOnly(lec.id, lec);
    // 斷線時 Firebase 不會回報失敗，只會一直等到恢復連線，所以逾時也要提示
    const slow = setTimeout(() => showToast('網路不穩，還沒存到雲端，請先不要關閉這個畫面'), SAVE_SLOW_MS);
    return Promise.resolve(global.VowStore.saveLecturer(lec)).then((r) => {
      clearTimeout(slow);
      if (r && r.ok === false) {
        const code = (r.error && r.error.code) || '';
        showToast(code === 'PERMISSION_DENIED' ? `這次沒有存到：沒有權限，請洽${LEAD}` : '這次沒有存到雲端，請檢查網路後再按一次');
      }
      return r;
    });
  }

  function getMyLecturer() {
    const list = global.VowStore.getLecturers();
    if (state.cloudUid) {
      const byUid = list.find((l) => l.lineUid === state.cloudUid);
      if (byUid) {
        state.myId = byUid.id;
        localStorage.setItem(MY_ID_KEY, byUid.id);
        return byUid;
      }
      return null; // 已登入就只認綁定的那一份，不沿用這支手機以前開過的
    }
    if (state.myId && !(HAS_CLOUD && isDemo(state.myId))) {
      const found = list.find((l) => l.id === state.myId);
      if (found) return found;
    }
    return null;
  }

  function enabledType(k) {
    const st = global.VowEngine.getSettings ? global.VowEngine.getSettings() : null;
    return !st || !st.types || st.types[k] !== false;
  }
  /** 最近一則檢閱者勉勵（reviews/{單位}/{月}/notes/{講師}） */
  function latestNote(lec) {
    const byUnit = global.VowStore.get ? global.VowStore.get(`reviews/${lec.unit}`) : null;
    let best = null;
    Object.entries(byUnit || {}).forEach(([m, r]) => {
      const n = r && r.notes && r.notes[lec.id];
      if (n && n.text && (!best || Number(m) > best.m)) best = { m: Number(m), ...n };
    });
    return best;
  }
  /** 這個 LINE 帳號送出、尚待審核的綁定申請 */
  function pendingBind() {
    return state.cloudUid ? global.VowStore.getMyBind() : null; // 由後端查：在瀏覽器送出、改從 LINE 打開時也認得
  }

  /** 真的登入雲端才算同步；沒登入時資料只在這支手機 */
  function isSynced() {
    return state.cloudMode === 'firebase' && Boolean(state.cloudUid);
  }

  /* ---------------- 家常版／一般版 ----------------
   * 選擇記在講師帳號（lec.uiMode），換手機也一樣；沒登入時先記在這支手機。
   * 負責人可在管理端先幫講師選；家常版的字大小、自動唸題目只記在這支手機。 */
  const MODE_KEY = 'vow_ui_mode_v1';
  const ZOOM_KEY = 'vow_ui_zoom_v1';
  const TTS_KEY = 'vow_ui_tts_v1';
  const MODES = ['home', 'general'];
  function uiMode(lec) {
    if (lec && MODES.includes(lec.uiMode)) return lec.uiMode;
    const local = localStorage.getItem(MODE_KEY);
    return MODES.includes(local) ? local : '';
  }
  function setMode(mode) {
    const lec = getMyLecturer();
    if (!lec || !MODES.includes(mode)) return;
    try { localStorage.setItem(MODE_KEY, mode); } catch { /* 只影響這支手機的記憶 */ }
    if (lec.uiMode !== mode) {
      lec.uiMode = mode;
      saveMine(lec);
    }
    state.tab = 'overview';
    state.flow = null;
    state.fill = null;
    render();
    global.scrollTo({ top: 0 });
    if (history.state && history.state.vow) history.back();
  }
  function uiZoom() {
    const z = Number(localStorage.getItem(ZOOM_KEY));
    return [1, 1.12, 1.25].includes(z) ? z : 1;
  }
  function ttsOn() {
    return localStorage.getItem(TTS_KEY) === '1' && 'speechSynthesis' in global;
  }
  function speak(text) {
    if (!('speechSynthesis' in global) || !text) return;
    try {
      global.speechSynthesis.cancel();
      const u = new global.SpeechSynthesisUtterance(String(text));
      u.lang = 'zh-TW';
      u.rate = 0.9;
      global.speechSynthesis.speak(u);
    } catch { /* 這個瀏覽器不能唸 */ }
  }

  function hasVal(kr, m) {
    const mv = kr.monthlyValues || {};
    return mv[m] !== undefined && mv[m] !== null && mv[m] !== '';
  }
  function allKrs(lec) {
    const out = [];
    (lec.goals || []).forEach((g) => (g.krs || []).forEach((kr) => out.push({ goal: g, kr })));
    return out;
  }
  function monthStatus(lec, m) {
    const list = allKrs(lec);
    if (!list.length) return 'none';
    const n = list.filter(({ kr }) => hasVal(kr, m)).length;
    if (n === 0) return 'none';
    return n === list.length ? 'done' : 'part';
  }
  function pendingCount(lec, m) {
    return allKrs(lec).filter(({ kr }) => !hasVal(kr, m)).length;
  }
  function durOf(kr) {
    return Math.min(12, Math.max(3, Number(kr.durationMonths || kr.targetValue || 12)));
  }
  function stepsOf(kr) {
    if (Array.isArray(kr.milestones) && kr.milestones.length) return kr.milestones;
    const n = Math.max(1, Number(kr.targetValue || 4));
    const defaults = ['資料準備', '初稿撰寫', '演練修正', '正式圓滿'];
    return Array.from({ length: n }, (_, i) => defaults[i] || `階段 ${i + 1}`);
  }
  function countSum(kr) {
    return Object.values(kr.monthlyValues || {}).reduce((a, b) => a + Number(b || 0), 0);
  }
  const TYPE_NAME = { PERCENT: '百分比進度', COUNT: '累積次數', PERIODIC: '週期達成', MILESTONE: '階段里程碑', QUALITATIVE: '心得自評' };
  function dataAttrs(goalId, kr) {
    return `data-goal="${esc(goalId)}" data-kr="${esc(kr.id)}"`;
  }

  /* ---------------- onboarding ---------------- */
  /** 按過 LINE 登入卻沒成功時，提供不會再卡在同一頁的替代方式 */
  function renderLoginHelp() {
    const S0 = global.VowStore;
    if (!S0.hasFailedLogin()) return '';
    return `
      <div class="v2-card v2-login-help" role="status">
        <b>剛才 LINE 登入沒有成功嗎？</b>
        ${S0.getLoginError() ? `<p>${esc(S0.getLoginError())}</p>` : ''}
        <p>如果出現紅字「無法登入」，請在那一頁<strong>長按</strong>最下方的「使用LINE應用程式登入」，再選「在LINE中打開」。</p>
        ${(global.VOW_CONFIG || {}).liffId ? `<p>如果愿力表已經在 LINE 裡打開，這一頁可以直接關掉。想在這個瀏覽器使用：</p>
        <a class="v2-btn v2-btn-line" data-action="line-login" href="${esc(S0.lineLoginUrl())}">在這個瀏覽器登入</a>` : ''}
        <p>還是不行，可改用 LINE 的電子郵件帳號與密碼登入：</p>
        <a class="v2-btn v2-btn-line" data-action="line-login" href="${esc(S0.lineLoginUrl({ disableAuto: true }))}">改用帳號密碼登入</a>
      </div>`;
  }

  /** 本機資料卡：未登入時可重新打開；登入後可帶上雲端或併入 */
  function renderLocalCard(mine) {
    if (HAS_CLOUD && !state.cloudUid) {
      return Object.values(localOnly()).map((l) => `
        <div class="v2-card v2-login-help">
          <b>這支手機有「${esc(l.name)}」的愿力表</b>
          <button type="button" class="v2-btn v2-btn-line" data-action="open-local" data-id="${esc(l.id)}">打開</button>
        </div>`).join('');
    }
    const it = nextImport(mine);
    if (!it) return '';
    const { lec, diff } = it;
    const krs = (lec.goals || []).reduce((n, g) => n + (g.krs || []).length, 0);
    const what = diff
      ? [diff.goals && `${diff.goals} 個目標`, diff.krs && `${diff.krs} 項關鍵成果`, diff.months && `${diff.months} 筆月度回報`].filter(Boolean).join('、')
      : `${(lec.goals || []).length} 個目標、${krs} 項關鍵成果`;
    const badUnit = !NO_UNIT && !diff && !unitsList().includes(lec.unit);
    return `
      <div class="v2-card v2-login-help no-print">
        <b>這支手機有還沒上傳的資料</b>
        <p>「${esc(lec.name)}」：${what}。</p>
        <p class="v2-mute">${diff ? '併入時只補雲端沒有的，已有的回報以雲端為準。' : '在法會填過紙本的講師，請先用下面的綁定碼；通過後還是可以把這些資料併進去。'}</p>
        ${badUnit ? `<label>所屬單位<select id="importUnit" class="v2-input">${unitsList().map((u) => `<option value="${esc(u)}">${esc(u)}</option>`).join('')}</select></label>` : ''}
        <button type="button" class="v2-btn v2-btn-primary" data-action="import-local" data-id="${esc(lec.id)}">${diff ? '併入我的愿力表' : '帶上雲端繼續使用'}</button>
        <button type="button" class="v2-btn v2-btn-text" data-action="drop-local" data-id="${esc(lec.id)}">不需要，從這支手機刪除</button>
      </div>`;
  }
  /** 沒登入就建立的人，提醒登入並提供入口 */
  function renderLocalNotice() {
    const cfg = global.VOW_CONFIG || {};
    if (!HAS_CLOUD || state.cloudUid || !cfg.lineChannelId || !cfg.lineWorkerUrl) return '';
    return `
      <div class="v2-card v2-login-help no-print">
        <b>資料目前只存在這支手機</b>
        <p>登入 LINE 後可以帶上雲端，換手機也不會遺失。請直接在現在這個畫面登入，不要換瀏覽器。</p>
        <a class="v2-btn v2-btn-primary" data-action="line-login" href="${esc(global.VowStore.lineLoginUrl())}">${icon('line')} 使用 LINE 帳號登入</a>
      </div>
      ${renderLoginHelp()}`;
  }
  function importLocal(id) {
    const lec = localOnly()[id];
    if (!lec || importing) return;
    const mine = getMyLecturer();
    const unitEl = document.getElementById('importUnit');
    const rec = mine
      ? global.VowEngine.mergeLecturer(mine, lec).merged
      : { ...lec, unit: NO_UNIT ? unitsList()[0] : unitEl ? unitEl.value : lec.unit, lineUid: state.cloudUid, lineBound: true, status: 'active' };
    const before = mine ? JSON.parse(JSON.stringify(mine)) : null;
    importing = true;
    saveMine(rec).then((r) => {
      if (r && r.ok !== false) {
        setLocalOnly(id, null); // 確定存進雲端才刪本機這份
        showToast(mine ? '已併入您的愿力表' : '已帶上雲端');
      } else {
        // 沒存成：畫面名單退回原狀，否則會誤判成雲端已經有了而刪掉本機這份
        const rest = global.VowStore.getLecturers().filter((l) => l.id !== rec.id);
        global.VowStore.setLecturers(before ? [...rest, before] : rest);
      }
      importing = false;
      render();
    });
    render();
  }

  function renderOnboarding() {
    const cfg = global.VOW_CONFIG || {};
    const hasLineLogin = Boolean(cfg.lineChannelId && cfg.lineWorkerUrl);
    return `
      <div class="v2 v2-onb">
        <section class="v2-onb-hero">
          <div class="v2-onb-hero-in">
            <div class="v2-logo">愿</div>
            <div style="font-size:13px;color:#D8D3C6;">${TEAM.isHome ? '' : `${esc(TEAM.current.name)} · `}講師愿力表 · ${YEAR} 年度</div>
            <h1>法會誠心立愿<br>平時自主精進</h1>
            <p>不用記帳號密碼。每月隨時回報進度，系統自動換算星級，年底一鍵列印呈表。</p>
          </div>
        </section>
        <div class="v2-onb-body">
          <div class="v2-onb-body-in">
            ${hasLineLogin && !state.cloudUid ? `
              <a class="v2-btn v2-btn-primary" style="height:56px;font-size:17px;border-radius:16px;" data-action="line-login" href="${esc(global.VowStore.lineLoginUrl({ liff: !Object.keys(localOnly()).length, bind: state.bindCode }))}">
                ${icon('line')} 使用 LINE 帳號登入
              </a>
              <div class="v2-mute" style="font-size:12px;text-align:center;margin-top:-8px;">登入後資料會自動同步，換手機也不會遺失</div>
              ${global.VowStore.hasGoogleLogin() ? `
              <button type="button" class="v2-btn v2-btn-line" style="height:52px;font-size:16px;display:flex;align-items:center;justify-content:center;gap:8px;" data-action="google-login">${GOOGLE_G} 使用 Google 帳號登入</button>
              <div class="v2-mute" style="font-size:12px;text-align:center;margin-top:-8px;">在電腦上沒有 LINE 時使用；要先在 LINE 打開愿力表綁定 Google 帳號</div>` : ''}
              ${renderLoginHelp()}
              <div class="v2-or">或</div>
            ` : ''}

            ${otherTeams().map((t) => teamBtn(t, '您在這裡已經有愿力表，按這裡打開')).join('')}
            ${renderLocalCard(null)}
            ${HAS_CLOUD && !state.cloudUid ? `
            <div class="v2-card" style="padding:16px;">
              <div style="font-size:15px;font-weight:700;">在法會填過紙本？</div>
              <div class="v2-mute" style="font-size:13px;line-height:1.6;margin-top:4px;">請先按上面的「使用 LINE 帳號登入」，${state.bindCode ? `登入後會自動帶入綁定碼 <b>${esc(state.bindCode)}</b>。` : '登入後這裡就可以輸入綁定碼。'}</div>
            </div>` : `
            <form id="claimCodeForm" class="v2-card" style="padding:16px;display:flex;flex-direction:column;gap:10px;">
              <label for="claimCodeInput" style="font-size:15px;font-weight:700;">在法會填過紙本？</label>
              <div class="v2-mute" style="font-size:13px;line-height:1.6;margin-top:-4px;" id="claimHint">輸入服務人員給您的綁定碼，就能接續使用。大小寫、有沒有「VOW-」都可以。</div>
              <div style="display:flex;gap:8px;">
                <div class="v2-code"><input id="claimCodeInput" type="text" autocomplete="off" autocapitalize="characters" aria-describedby="claimHint" placeholder="例：V7K2P" style="padding-left:14px;" /></div>
                <button type="submit" class="v2-btn v2-btn-line" style="border-color:var(--v-moss);">認領</button>
              </div>
            </form>`}

            <details class="v2-card v2-create" style="padding:16px;" ${hasLineLogin ? '' : 'open'}>
              <summary>
                <span class="v2-iconbtn" aria-hidden="true">${icon('plus')}</span>
                <span style="flex:1;display:flex;flex-direction:column;gap:2px;">
                  <b style="font-size:15px;">第一次使用，直接建立</b>
                  <span class="v2-mute" style="font-size:13px;">填姓名${NO_UNIT ? '' : '、單位'}與年度愿景，約 1 分鐘</span>
                </span>
                <span class="chev">${icon('right')}</span>
              </summary>
              <form id="createSelfForm" style="display:flex;flex-direction:column;gap:12px;">
                <label class="v2-q" style="display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:700;">講師姓名
                  <input id="selfName" class="v2-input" type="text" required placeholder="請輸入您的姓名" />
                </label>
                ${NO_UNIT ? '' : `<label style="display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:700;">所屬單位
                  <select id="selfUnit" class="v2-input">${unitsList().map((u) => `<option value="${esc(u)}">${esc(u)}</option>`).join('')}</select>
                </label>`}
                <label style="display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:700;">${YEAR} 年度核心精進愿景
                  <input id="selfVision" class="v2-input" type="text" required placeholder="例如：讓自己的道學更精進" />
                </label>
                <button type="submit" class="v2-btn v2-btn-deep">建立愿力表</button>
              </form>
            </details>

            <a href="./index.html" class="v2-btn v2-btn-text" style="align-self:center;font-size:13px;">先看看範例講師的愿力表</a>
          </div>
        </div>
      </div>
    `;
  }

  /** 送出前先確認是不是本人的資料 */
  function renderBindConfirm() {
    if (state.bindHit === undefined) {
      const code = state.bindCode;
      state.bindHit = null;
      global.VowStore.lookupBind(code).then((r) => {
        if (state.bindCode !== code) return;
        state.bindHit = r;
        render();
      });
    }
    if (!state.bindHit) return simplePage('正在查詢綁定碼…', `綁定碼 ${esc(state.bindCode)}`, '');
    if (state.bindHit.error) return simplePage('連線不穩，查不到綁定碼', '請確認網路後再試一次。', '<button type="button" class="v2-btn v2-btn-primary" data-action="bind-retry">再試一次</button>');
    const found = state.bindHit.found;
    const problem = !found ? `找不到綁定碼「${esc(state.bindCode)}」，請核對後再輸入一次。`
      : found.lineUid ? `這組綁定碼已被其他 LINE 帳號使用，請洽${LEAD}。` : '';
    return `
      <div class="v2 v2-onb">
        <section class="v2-onb-hero"><div class="v2-onb-hero-in">
          <div class="v2-logo">愿</div>
          <h1>${problem ? '無法綁定' : '這是您的愿力表嗎？'}</h1>
          <p>綁定碼 ${esc(state.bindCode)}</p>
        </div></section>
        <div class="v2-onb-body"><div class="v2-onb-body-in">
          <div class="v2-card" style="padding:18px;line-height:1.8;">
            ${problem || `<div style="font-size:22px;font-weight:700;">${esc(found.name)} 講師</div>${NO_UNIT ? '' : `<div class="v2-mute">${esc(found.unit)}</div>`}`}
          </div>
          ${problem ? '' : '<button type="button" class="v2-btn v2-btn-primary" style="height:56px;font-size:17px;" data-action="bind-yes">這是我，送出綁定</button>'}
          <button type="button" class="v2-btn v2-btn-line" data-action="bind-no">${problem ? '重新輸入綁定碼' : '不是我，重新輸入'}</button>
        </div></div>
      </div>`;
  }

  /** 只有標題、說明和按鈕的頁面（內容須先 esc） */
  function simplePage(title, desc, buttons) {
    return `
      <div class="v2 v2-onb">
        <section class="v2-onb-hero"><div class="v2-onb-hero-in">
          <div class="v2-logo">愿</div>
          <h1>${title}</h1>
          <p>${desc}</p>
        </div></section>
        <div class="v2-onb-body"><div class="v2-onb-body-in">${buttons}</div></div>
      </div>`;
  }

  /* ---------------- 團隊 ----------------
   * 只參與一個團隊的人不會看到任何團隊畫面。 */
  const teamBtn = (t, sub) => `<button type="button" class="v2-btn v2-btn-line v2-teambtn" data-action="team" data-id="${esc(t.id)}"><b>${esc(t.name)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</button>`;
  const otherTeams = () => state.teams.filter((t) => t !== TEAM.current);
  function renderTeamPick() {
    const has = state.teams.length > 1;
    return simplePage(has ? '您要打開哪一份愿力表？' : '您是哪一個團隊的講師？',
      has ? '兩邊的目標和紀錄是分開的，之後隨時可以換。' : '選好後就可以開始填寫。',
      state.teamPick.map((t) => teamBtn(t, has ? `${t.year} 年度愿力表` : '')).join(''));
  }
  function renderTeamBar() {
    return state.teams.length > 1 ? `<div class="v2-teambar no-print"><b>${esc(TEAM.current.name)}</b>${otherTeams().map((t) => `<button type="button" data-action="team" data-id="${esc(t.id)}">換到${esc(t.name)}</button>`).join('')}</div>` : '';
  }
  /** 打開時沒有指定團隊：只有一邊有愿力表就直接進去，兩邊都有（或都沒有）才問 */
  async function pickTeam() {
    if (!TEAM.many || !state.cloudUid) return;
    const work = global.VowStore.myTeams('lecturers').then((hits) => { state.teams = hits.map((h) => h.team); });
    if (TEAM.chosen) { work.then(() => { if (state.teams.length && !isEditing() && !hasDraft()) render(); }); return; }
    const done = await Promise.race([work.then(() => true), new Promise((r) => { setTimeout(() => r(false), 6000); })]);
    if (!done) return; // 網路慢就先照上次的團隊打開
    if (state.teams.length === 1) {
      if (state.teams[0] !== TEAM.current) { TEAM.switchTo(state.teams[0].id); await new Promise(() => {}); }
      return;
    }
    const options = state.teams.length ? state.teams : TEAM.list.filter((t) => t.open);
    if (options.length > 1) state.teamPick = options;
    else if (options.length === 1 && options[0] !== TEAM.current && !global.VowStore.getMyBind()) { TEAM.switchTo(options[0].id); await new Promise(() => {}); }
  }

  /** 用 Google 登入，但這個 Google 帳號還沒綁到任何講師 */
  function renderGoogleUnbound() {
    return `
      <div class="v2 v2-onb">
        <section class="v2-onb-hero"><div class="v2-onb-hero-in">
          <div class="v2-logo">愿</div>
          <h1>這個 Google 帳號還沒綁定</h1>
          <p>${esc(global.VowStore.googleEmail())}</p>
        </div></section>
        <div class="v2-onb-body"><div class="v2-onb-body-in">
          <div class="v2-card" style="padding:16px;line-height:1.8;font-size:15px;">
            <strong>怎麼綁定？</strong><br>
            1. 用手機的 LINE 打開愿力表。<br>
            2. 一般版按「其他功能」，家常版按「需要幫忙」。<br>
            3. 按「綁定 Google 帳號」，選這個 Google 帳號。<br>
            之後在電腦上用 Google 登入，就會打開同一份愿力表。
          </div>
          <button type="button" class="v2-btn v2-btn-line" data-action="sign-out">登出，改用 LINE 登入</button>
        </div></div>
      </div>`;
  }

  function renderBindWaiting(pb) {
    return `
      <div class="v2 v2-onb">
        <section class="v2-onb-hero"><div class="v2-onb-hero-in">
          <div class="v2-logo">愿</div>
          <h1>綁定申請已送出</h1>
          <p>已請${NO_UNIT ? '' : ` ${esc(pb.lec.unit)} 的`}負責人確認「${esc(pb.lec.name)}」是您本人。確認後這個畫面會自動進入您的愿力表，通常一兩天內完成。</p>
        </div></section>
        <div class="v2-onb-body"><div class="v2-onb-body-in">
          <div class="v2-card" style="padding:16px;line-height:1.8;font-size:15px;">
            <strong>為什麼要確認？</strong><br>避免有人輸入錯誤的綁定碼，看到或改到別人的愿力表。
          </div>
          <button type="button" class="v2-btn v2-btn-line" data-action="cancel-bind">輸入錯了，重新輸入綁定碼</button>
        </div></div>
      </div>`;
  }



  /* ---------------- 首頁：自己寫的目標與關鍵成果，一項一顆按鈕 ---------------- */
  const unitOf = (kr) => kr.unitLabel || '次';
  function reachedStep(kr) {
    return Object.values(kr.monthlyValues || {}).reduce((a, b) => Math.max(a, Number(b) || 0), 0);
  }
  /** 這個月填了什麼，用平常說話的方式寫 */
  function valueText(kr, m) {
    const v = Number(kr.monthlyValues[m]);
    if (kr.type === 'COUNT') return `${v} ${unitOf(kr)}`;
    if (kr.type === 'PERIODIC') return v >= 100 ? '有做到' : v >= 50 ? '做了一部分' : '這個月沒有做';
    if (kr.type === 'MILESTONE') return v ? `做到「${stepsOf(kr)[v - 1] || `階段 ${v}`}」` : '還沒開始';
    if (kr.type === 'QUALITATIVE') return `給自己 ${v} 分`;
    return `完成 ${v}%`;
  }
  const backBar = () => `<div class="vh-back no-print"><button type="button" data-action="go-home">${icon('left', '')}回首頁</button></div>`;

  function renderHome(lec, opt) {
    const goals = lec.goals || [];
    const m = state.activeMonth;
    const list = allKrs(lec);
    const top = opt && opt.noName ? '' : `<div class="vh-name">${esc(lec.name)} 講師</div>`;
    if (!list.length) {
      return `
        <div class="vh-head">${top}
          <h1>先寫下今年的第一個目標</h1>
          <p>一次回答一題，共 5 題。</p>
        </div>
        <button type="button" class="vh-primary" data-action="go-tab" data-tab="new">開始寫</button>
        <section class="vh-goal">
          <h2>別人是這樣寫的</h2>
          <div class="vh-eg">
            <div><small>目標</small><b>對道義問題能夠思考</b></div>
            <div><small>要做到什麼</small><b>讀一貫道疑問解答 24 篇</b></div>
            <div><small>平常怎麼做</small>每週日晚上讀一篇，寫下心得</div>
          </div>
        </section>`;
    }
    const left = pendingCount(lec, m);
    // 月初時，上個月還沒截止又沒填完，先提醒
    const E = global.VowEngine;
    const pm = NOW_M - 1;
    const prevLeft = m === NOW_M && pm >= 1 && !E.isMonthLocked(YEAR, pm) ? pendingCount(lec, pm) : 0;
    const dl = prevLeft ? E.deadlineOf(YEAR, pm) : null;
    const note = latestNote(lec);
    return `
      <div class="vh-head">${top}
        <h1>${left ? `${m} 月做得怎麼樣？` : `${m} 月都填好了`}</h1>
        <p>${left ? `還有 ${left} 項，按「填寫」就可以開始。` : m === NOW_M ? '感恩您的用心，下個月再來就可以。' : '感恩您的用心。'}</p>
      </div>
      ${m !== NOW_M ? `<button type="button" class="vh-second" data-action="home-month" data-month="${NOW_M}">回到 ${NOW_M} 月</button>` : ''}
      ${prevLeft ? `<div class="vh-remind"><span>${pm} 月還有 ${prevLeft} 項沒填，${dl.getMonth() + 1} 月 ${dl.getDate()} 日截止。</span><button type="button" class="vh-second" data-action="home-month" data-month="${pm}">先填 ${pm} 月</button></div>` : ''}
      ${goals.filter((g) => (g.krs || []).length).map((g) => `
        <section class="vh-goal">
          <h2>${esc(g.title)}</h2>
          ${g.krs.map((kr) => {
            const done = hasVal(kr, m);
            return `
            <button type="button" class="vh-item ${done ? 'done' : ''}" data-action="open-fill" ${dataAttrs(g.id, kr)}>
              <span class="t"><b>${esc(kr.title)}</b><span>${done ? `${m} 月：${esc(valueText(kr, m))}` : `${m} 月還沒填`}</span></span>
              ${done
                ? '<span class="ok"><svg viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="16" fill="#4C5F44"/><path d="M10 17.5l5 5 9.5-10.5" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>修改</span>'
                : '<span class="go">填寫</span>'}
            </button>`;
          }).join('')}
        </section>`).join('')}
      ${note ? `
      <section class="v2-card v2-encourage">
        <div class="v2-label" style="font-size:16px;">${note.m} 月 · ${esc(note.by || LEAD)} 給您的勉勵</div>
        <div class="v2-encourage-t">${esc(note.text)}</div>
      </section>` : ''}`;
  }

  function renderHomeBar(lec) {
    const has = allKrs(lec).length;
    return `
      <nav class="vh-bar no-print" aria-label="其他操作"><div>
        ${has ? '<button type="button" class="vh-second" data-action="go-tab" data-tab="new">新增目標</button>' : ''}
        <button type="button" class="vh-second" data-action="go-tab" data-tab="more">其他功能</button>
      </div></nav>`;
  }

  /* ---------------- 填寫：一次只問一項 ---------------- */
  function findKr(lec, goalId, krId) {
    return allKrs(lec).find((x) => x.goal.id === goalId && x.kr.id === krId) || null;
  }
  function openFill(goalId, krId) {
    if (!loadFill(goalId, krId)) return;
    go('fill');
  }
  function loadFill(goalId, krId) {
    const hit = findKr(getMyLecturer(), goalId, krId);
    if (!hit) return false;
    const { kr } = hit;
    const m = state.activeMonth;
    const has = hasVal(kr, m);
    let val = has ? Number(kr.monthlyValues[m]) : null;
    if (!has && kr.type === 'COUNT') val = 0;
    if (!has && !TYPE_NAME[kr.type]) val = computeKrProgress(kr, m);
    if (!has && kr.type === 'PERCENT') val = computeKrProgress(kr, m);
    state.fill = { goalId, krId, val, note: (kr.reflections && kr.reflections[m]) || '' };
    return true;
  }
  const PCT_HINTS = [[25, '剛開始'], [50, '差不多一半'], [75, '快好了'], [100, '已經完成']];
  function fillControl(kr) {
    const m = state.activeMonth;
    const v = state.fill.val;
    const stepper = (step, max, unit, label) => `
      <div class="vh-step">
        <button type="button" data-action="fill-add" data-by="${-step}" data-max="${max}" aria-label="減少 ${step}${esc(unit)}">−</button>
        <label><input type="number" id="fillNum" inputmode="numeric" min="0" max="${max}" step="1" value="${v}" data-max="${max}" aria-label="${label}"><span>${esc(unit)}</span></label>
        <button type="button" class="plus" data-action="fill-add" data-by="${step}" data-max="${max}" aria-label="增加 ${step}${esc(unit)}">＋</button>
      </div>`;
    const choices = (list) => `<div class="vh-choices">${list.map(([n, t, sub]) => `<button type="button" class="${v === n ? 'on' : ''}" aria-pressed="${v === n}" data-action="fill-pick" data-val="${n}">${esc(t)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`).join('')}</div>`;
    const homeMode = uiMode(getMyLecturer()) === 'home';
    if (kr.type === 'COUNT') {
      const chips = homeMode ? `<div class="vk-chips" aria-label="常用數字">${[0, 1, 2, 3, 4, 5].map((n) => `<button type="button" class="${v === n ? 'on' : ''}" aria-pressed="${v === n}" data-action="fill-pick" data-val="${n}">${n}</button>`).join('')}</div>` : '';
      return `<h2>${m} 月做了幾${esc(unitOf(kr))}？</h2>${stepper(1, 9999, unitOf(kr), `${m} 月的數量`)}${chips}<p id="fillSum">${countLine(kr)}</p>`;
    }
    if (kr.type === 'PERIODIC') {
      return `<h2>${m} 月有做到嗎？</h2>${choices(homeMode
        ? [[100, '有做到', '差不多都有做'], [50, '做了一部分', '有幾次沒做到'], [0, '這個月沒有做', '沒關係，下個月再加油']]
        : [[100, '有做到'], [50, '做了一部分'], [0, '這個月沒有做']])}`;
    }
    if (kr.type === 'MILESTONE') return `<h2>做到哪一步了？</h2>${choices([...stepsOf(kr).map((s, i) => [i + 1, `${i + 1}. ${s}`]), [0, '還沒開始']])}`;
    if (kr.type === 'QUALITATIVE') return `<h2>${m} 月給自己打幾分？</h2>${choices([[5, '5 分　得心應手'], [4, '4 分'], [3, '3 分'], [2, '2 分'], [1, '1 分　還在摸索']])}`;
    let last = null;
    for (let i = m - 1; i >= 1 && last === null; i--) if (hasVal(kr, i)) last = [i, Number(kr.monthlyValues[i])];
    return `<h2>到現在一共完成多少？</h2>
      ${stepper(5, 100, '%', '完成百分比')}
      ${last ? `<p>${last[0]} 月填到 ${last[1]}%</p>` : ''}
      <div class="vh-hint">不確定的話，可以選一個接近的：</div>
      <div class="vh-pct">${PCT_HINTS.map(([n, t]) => `<button type="button" class="${v === n ? 'on' : ''}" aria-pressed="${v === n}" data-action="fill-pick" data-val="${n}"><b>${t}</b><span>${n}%</span></button>`).join('')}</div>`;
  }
  function countLine(kr) {
    const m = state.activeMonth;
    const others = countSum(kr) - (hasVal(kr, m) ? Number(kr.monthlyValues[m]) : 0);
    return `今年一共 ${others + (Number(state.fill.val) || 0)} ${esc(unitOf(kr))}，目標 ${esc(kr.targetValue || 10)} ${esc(unitOf(kr))}`;
  }
  function renderFill(lec) {
    const { goal, kr } = findKr(lec, state.fill.goalId, state.fill.krId);
    const ready = state.fill.val !== null;
    return `
      ${backBar()}
      <div class="vh-head"><div class="vh-name">${esc(goal.title)}</div><h1 class="sm">${esc(kr.title)}</h1>
        ${kr.action ? `<p>做法：${esc(kr.action)}</p>` : ''}</div>
      <section class="vh-ask">${fillControl(kr)}</section>
      <div class="vh-note">
        <label for="fillNote">想寫幾句心得嗎？<small>不寫也可以</small></label>
        <textarea id="fillNote" class="v2-input" rows="3">${esc(state.fill.note)}</textarea>
        ${global.SpeechRecognition || global.webkitSpeechRecognition ? `<button type="button" class="vh-second" data-action="fill-voice">${icon('mic', '')} 用說的</button>` : ''}
      </div>
      <div class="vh-bar no-print"><div><button type="button" class="vh-primary" data-action="fill-save" ${ready ? '' : 'disabled'}>${ready ? '存好' : '請先選一個'}</button></div></div>`;
  }
  /** 只更新數字與按鈕狀態，不整頁重畫，打到一半的心得不會動 */
  function syncFill(writeNumber) {
    const v = state.fill.val;
    const num = document.getElementById('fillNum');
    if (num && writeNumber) num.value = v === null ? '' : v;
    document.querySelectorAll('[data-action="fill-pick"]').forEach((b) => {
      const on = v === Number(b.dataset.val);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const sum = document.getElementById('fillSum');
    const hit = findKr(getMyLecturer(), state.fill.goalId, state.fill.krId);
    if (sum && hit) sum.innerHTML = countLine(hit.kr);
    const btn = document.querySelector('[data-action="fill-save"], [data-action="flow-next"]');
    if (!btn) return;
    btn.disabled = v === null;
    btn.textContent = v === null ? (num ? '請先填數字' : '請先選一個') : (btn.dataset.ready || '存好');
  }
  function saveFill() {
    const f = state.fill;
    if (!f || f.val === null) return;
    const m = state.activeMonth;
    const ok = mutateKr(f.goalId, f.krId, (kr) => {
      if (!kr.monthlyValues) kr.monthlyValues = {};
      kr.monthlyValues[m] = f.val;
      const note = f.note.trim();
      if (note || (kr.reflections && kr.reflections[m])) {
        if (!kr.reflections) kr.reflections = {};
        kr.reflections[m] = note;
      }
    }, '', true);
    if (!ok) return; // 已截止或沒填原因：留在這一頁，填的內容還在
    state.fill = null;
    goHome();
    showToast(isSynced() ? '存好了' : '存好了，資料在這支手機');
  }

  /* ---------------- 其他功能 ---------------- */
  function renderMore(lec) {
    const row = (tab, t, d) => `<button type="button" data-action="${tab === 'switch' ? 'switch-identity' : 'go-tab'}" data-tab="${tab}"><b>${t}</b><span>${d}</span></button>`;
    const has = allKrs(lec).length;
    return `
      ${backBar()}
      <div class="vh-head"><h1 class="sm">其他功能</h1></div>
      <div class="vh-menu">
        ${has && NOW_M > 1 ? row('months', '補填以前的月份', `1 月到 ${NOW_M - 1} 月`) : ''}
        ${has ? row('score', '看今年的成績', '星級和達成率') : ''}
        ${row('edit', '修改我寫的內容', '目標、關鍵成果、做法和愿景')}
        ${row('print', '列印呈表', '印出來呈給母堂')}
        ${state.cloudUid ? '' : row('switch', '換人使用', '這支手機改給別位講師用')}
        ${googleRow()}
        ${teamRow()}
      </div>
      <div class="vh-menu"><button type="button" data-action="set-mode" data-mode="home"><b>換成家常版</b><span>字更大，一次只問一題，隨時可以換回來</span></button></div>
      ${accountFoot(lec)}`;
  }
  function teamRow() {
    return otherTeams().map((t) => `<button type="button" data-action="team" data-id="${esc(t.id)}"><b>換到${esc(t.name)}</b><span>打開您在那邊的愿力表</span></button>`).join('');
  }
  function googleRow() {
    const S0 = global.VowStore;
    if (!isSynced() || !S0.hasGoogleLogin() || S0.googleEmail()) return '';
    return '<button type="button" data-action="google-link"><b>綁定 Google 帳號</b><span>在沒有 LINE 的電腦上，也能用 Google 打開愿力表</span></button>';
  }
  function accountFoot(lec) {
    const g = isSynced() && global.VowStore.googleEmail();
    return `${g ? `<p class="vh-foot">已綁定 Google：${esc(g)}</p>` : ''}
      <p class="vh-foot">${esc(lec.name)} 講師${NO_UNIT ? '' : ` · ${esc(lec.unit)}`}<br>${isSynced() ? '資料已存到雲端' : '資料只存在這支手機'}</p>
      ${isSynced() ? `<p class="vh-foot">${lec.profileReq ? '您申請的資料修改，管理員處理中。' : lec.profileResult ? (lec.profileResult.ok ? '您申請的資料修改已經處理好了。' : `您申請的資料修改沒有通過。${lec.profileResult.reason ? `原因：${esc(lec.profileResult.reason)}` : ''}`) : '姓名或單位要更正，請在 LINE 傳「修改資料」給我們。'}</p>` : ''}`;
  }
  function renderMonths(lec) {
    const word = { done: '填好了', part: '填了一部分', none: '還沒填' };
    return `
      ${backBar()}
      <div class="vh-head"><h1 class="sm">要填哪一個月？</h1></div>
      <div class="vh-months">${Array.from({ length: NOW_M }, (_, i) => NOW_M - i).map((m) => {
        const st = monthStatus(lec, m);
        return `<button type="button" class="${st}" data-action="home-month" data-month="${m}"><b>${m} 月</b><span>${st === 'done' ? '✓ ' : ''}${word[st]}</span></button>`;
      }).join('')}</div>`;
  }
  function renderScore(lec) {
    const o = computeLecturerStats(lec);
    const C = 326.7;
    return `
      ${backBar()}
      <div class="vh-head"><h1 class="sm">今年的成績</h1></div>
      <section class="v2-card v2-hero">
        <div class="v2-hero-top">
          <div class="v2-ring">
            <svg viewBox="0 0 120 120" role="img" aria-label="總達成率 ${o.rate}%">
              <circle cx="60" cy="60" r="52" fill="none" stroke="#EFECE5" stroke-width="10"/>
              <circle cx="60" cy="60" r="52" fill="none" stroke="#5F6F58" stroke-width="10" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${(C - (o.rate / 100) * C).toFixed(1)}"/>
            </svg>
            <div class="v2-ring-txt"><b>${o.rate}<small>%</small></b><span>總達成率</span></div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;min-width:0;">
            ${starsSvg(o.stars)}
            <div style="font-size:18px;"><strong>${o.stars.toFixed(1)} 星</strong></div>
            <span class="v2-chip" style="align-self:flex-start;font-size:16px;">${esc(o.badge)}</span>
          </div>
        </div>
      </section>
      ${(lec.goals || []).map((g) => `
        <section class="vh-goal"><h2>${esc(g.title)}</h2>
          <div class="vh-scores">${(g.krs || []).map((kr) => {
            const p = computeKrProgress(kr, 12);
            return `<div><div class="r"><b>${esc(kr.title)}</b><span>${p}%</span></div><div class="v2-bar"><i style="width:${p}%"></i></div></div>`;
          }).join('')}</div>
        </section>`).join('')}`;
  }

  /* ================= 家常版：一次只做一件事 ================= */
  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  const NUM_WORD = ['零', '一', '二', '三', '四', '五'];
  function starWords(stars) {
    const s = Math.round((Number(stars) || 0) * 2) / 2;
    if (!s) return '還沒有星星';
    const whole = Math.floor(s);
    return whole ? `${NUM_WORD[whole]}顆${s % 1 ? '半' : ''}星` : '半顆星';
  }
  /** 家常版首頁要記的月份：上個月還沒截止又沒記完，先記上個月 */
  function homeTarget(lec) {
    const E = global.VowEngine;
    const pm = NOW_M - 1;
    if (pm >= 1 && !E.isMonthLocked(YEAR, pm) && pendingCount(lec, pm)) return pm;
    return NOW_M;
  }
  function kTop(back) {
    return `
      <div class="vk-top no-print">
        ${back ? `<button type="button" class="vk-back" data-action="${back[0]}">${icon('left', '')}${esc(back[1])}</button>` : '<span class="vk-brand">講師愿力表</span>'}
        <button type="button" class="vk-help" data-action="go-tab" data-tab="help">${icon('chat', '')}需要幫忙</button>
      </div>`;
  }
  function renderKHome(lec) {
    const d = new Date();
    const hello = `
      <div class="vk-hello"><span>${d.getMonth() + 1} 月 ${d.getDate()} 日 星期${WEEK[d.getDay()]}</span><h1>${esc(lec.name)} 講師，吉祥</h1></div>`;
    if (!allKrs(lec).length) {
      return `${kTop()}${hello}
        <section class="vk-main">
          <h2>先寫下今年的第一個目標</h2>
          <p>一次回答一題，共 5 題，寫完就可以開始記錄。</p>
          <button type="button" class="vk-go" data-action="go-tab" data-tab="new">開始寫</button>
        </section>`;
    }
    const m = homeTarget(lec);
    const left = pendingCount(lec, m);
    const dl = global.VowEngine.deadlineOf(YEAR, m);
    const o = computeLecturerStats(lec);
    const months = Array.from({ length: NOW_M }, (_, i) => i + 1).filter((x) => monthStatus(lec, x) !== 'none').length;
    const note = latestNote(lec);
    const canSpeak = 'speechSynthesis' in global;
    // 先讓講師看到自己寫的目標和要做到的事，點一項就只記那一項
    const mine = `
      <div class="vk-label">我今年的目標</div>
      ${lec.coreVision ? `<div class="vk-vision"><small>我的愿景</small><b>${esc(lec.coreVision)}</b></div>` : ''}
      ${(lec.goals || []).filter((g) => (g.krs || []).length).map((g) => `
        <section class="vh-goal">
          <h2>${esc(g.title)}</h2>
          ${g.krs.map((kr) => {
            const done = hasVal(kr, m);
            return `
            <button type="button" class="vh-item ${done ? 'done' : ''}" data-action="flow-one" data-month="${m}" ${dataAttrs(g.id, kr)}>
              <span class="t"><b>${esc(kr.title)}</b><span>${done ? `${m} 月記好了：${esc(valueText(kr, m))}` : `${m} 月還沒記`}</span></span>
              ${done
                ? '<span class="ok"><svg viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="16" fill="#4C5F44"/><path d="M10 17.5l5 5 9.5-10.5" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>修改</span>'
                : '<span class="go">記錄</span>'}
            </button>`;
          }).join('')}
        </section>`).join('')}`;
    return `${kTop()}${hello}${mine}
      <section class="vk-main">
        ${left ? `
          <h2>${m} 月還有 ${left} 項沒記錄</h2>
          <p>${dl.getMonth() + 1} 月 ${dl.getDate()} 日以前記好就可以</p>
          <button type="button" class="vk-go" data-action="flow-start" data-month="${m}">開始記錄 ${icon('right', '')}</button>` : `
          <h2>${m} 月都記好了</h2>
          <p>感恩您的用心，負責人會看到</p>
          <button type="button" class="vk-go" data-action="flow-done" data-month="${m}">看看記了什麼</button>`}
      </section>
      <section class="vk-card">
        <div class="vk-label">今年到現在</div>
        ${starsSvg(o.stars)}
        <b class="vk-big">${starWords(o.stars)} · ${esc(o.badge)}</b>
        <span>${months ? `已經記了 ${months} 個月，很棒` : '還沒有記錄，從這個月開始就好'}</span>
      </section>
      ${note ? `
      <section class="vk-card vk-note">
        <div class="vk-label">${esc(note.by || LEAD)}對您說</div>
        <p>${esc(note.text)}</p>
        ${canSpeak ? `<button type="button" class="vh-second" data-action="speak" data-text="${esc(note.text)}">${icon('chat', '')}唸給我聽</button>` : ''}
      </section>` : ''}`;
  }

  /* 一題一題記：先問還沒記的每一項，最後問心得 */
  function startFlow(m, opt) {
    const lec = getMyLecturer();
    if (!lec) return;
    const o = opt || {};
    let items = allKrs(lec).filter(({ kr }) => !hasVal(kr, m));
    if (!items.length) items = allKrs(lec);
    if (o.only) items = items.concat(allKrs(lec)).filter((x) => x.kr.id === o.only.krId && x.goal.id === o.only.goalId).slice(0, 1);
    if (o.noteOnly) items = [];
    state.activeMonth = m;
    state.flow = { m, items: items.map(({ goal, kr }) => ({ goalId: goal.id, krId: kr.id })), i: 0, note: '', single: Boolean(o.only), noteOnly: Boolean(o.noteOnly), first: items[0] ? { goalId: items[0].goal.id, krId: items[0].kr.id } : null };
    flowLoad();
    go('flow');
  }
  function flowLoad() {
    const f = state.flow;
    const it = f && f.items[f.i];
    state.fill = null;
    if (it && !loadFill(it.goalId, it.krId)) { f.items.splice(f.i, 1); flowLoad(); }
  }
  function flowTotal(f) {
    return f.items.length + (f.single ? 0 : 1);
  }
  function renderFlow(lec) {
    const f = state.flow;
    if (!f) return renderKHome(lec);
    const total = flowTotal(f);
    const stepLine = `<div class="vk-stepline"><b>${f.m} 月</b> · 第 ${f.i + 1} 題，共 ${total} 題</div>`;
    const back = f.i > 0 ? ['flow-prev', '上一題'] : ['go-home', '回首頁'];
    if (f.i < f.items.length && state.fill) {
      const { goal, kr } = findKr(lec, state.fill.goalId, state.fill.krId);
      const ready = state.fill.val !== null;
      const last = f.single;
      return `${kTop(back)}${stepLine}
        <div class="vk-q"><span>為了「${esc(goal.title)}」</span><h1>${esc(kr.title)}</h1></div>
        <section class="vh-ask">${fillControl(kr)}</section>
        <div class="vh-bar no-print"><div class="vk-col">
          <button type="button" class="vh-primary" data-action="flow-next" data-ready="${last ? '存好' : '好了，下一題'}" ${ready ? '' : 'disabled'}>${ready ? (last ? '存好' : '好了，下一題') : '請先選一個'}</button>
          ${last ? '' : '<button type="button" class="vk-skip" data-action="flow-skip">這題先跳過，晚點再記</button>'}
        </div></div>`;
    }
    const canTalk = Boolean(global.SpeechRecognition || global.webkitSpeechRecognition);
    const phrases = ['感恩有機會服務', '道親有進步', '這個月比較忙', '會繼續努力'];
    return `${kTop(f.i > 0 ? ['flow-prev', '上一題'] : ['go-home', '回首頁'])}${stepLine}
      <div class="vk-q"><h1>這個月有什麼心得嗎？</h1><p>想說就說，不說也可以</p></div>
      ${canTalk ? `<button type="button" class="vk-mic" data-action="flow-voice">${icon('mic', '')}按這裡，用說的</button>` : ''}
      <div class="vh-note"><label for="flowNote">${canTalk ? '或用打的' : '寫幾句就好'}</label><textarea id="flowNote" class="v2-input" rows="3">${esc(f.note)}</textarea></div>
      <div class="vk-label">或點一句常用的話</div>
      <div class="vk-phrases">${phrases.map((t) => `<button type="button" data-action="flow-phrase" data-text="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <div class="vh-bar no-print"><div><button type="button" class="vh-primary" data-action="flow-finish">好了，全部完成</button></div></div>`;
  }
  function flowNext() {
    const f = state.flow;
    if (!f || !state.fill || state.fill.val === null) return;
    const { goalId, krId, val } = state.fill;
    const ok = mutateKr(goalId, krId, (kr) => {
      if (!kr.monthlyValues) kr.monthlyValues = {};
      kr.monthlyValues[f.m] = val;
    }, '', true);
    if (!ok) return;
    if (f.single) { showToast('改好了'); state.tab = 'done'; state.fill = null; render(); return; }
    f.i += 1;
    flowLoad();
    render();
    global.scrollTo({ top: 0 });
    flowSpeak();
  }
  function flowFinish() {
    const f = state.flow;
    if (!f) return;
    const box = document.getElementById('flowNote');
    const note = (box ? box.value : f.note).trim();
    // 心得記在這個月第一項的心得欄，呈表與負責人頁面都看得到
    const target = f.first || (allKrs(getMyLecturer())[0] && { goalId: allKrs(getMyLecturer())[0].goal.id, krId: allKrs(getMyLecturer())[0].kr.id });
    if (note && target) {
      const ok = mutateKr(target.goalId, target.krId, (kr) => {
        if (!kr.reflections) kr.reflections = {};
        const old = String(kr.reflections[f.m] || '').trim();
        kr.reflections[f.m] = old && !old.includes(note) ? `${old}\n${note}` : (old || note);
      }, '', true);
      if (!ok) return;
    }
    state.tab = 'done';
    state.fill = null;
    render();
    global.scrollTo({ top: 0 });
    showToast(isSynced() ? '記好了' : '記好了，資料在這支手機');
  }
  function flowSpeak() {
    if (!ttsOn() || state.tab !== 'flow') return;
    const q = document.querySelector('.vk-q');
    const ask = document.querySelector('.vh-ask h2');
    speak([q && q.textContent.replace(/\s+/g, ' ').trim(), ask && ask.textContent].filter(Boolean).join('。'));
  }
  function monthNote(lec, m) {
    return allKrs(lec).map(({ kr }) => String((kr.reflections || {})[m] || '').trim()).filter(Boolean).join('　');
  }
  function renderDone(lec) {
    const m = (state.flow && state.flow.m) || state.activeMonth;
    const left = pendingCount(lec, m);
    const o = computeLecturerStats(lec);
    const note = monthNote(lec, m);
    const next = o.stars >= 5 ? '已經是五顆星了，感恩您' : `現在是${starWords(o.stars)}，再多做一點就會更多星`;
    return `${kTop()}
      <div class="vk-done">
        <svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#2F3A2B"/><path d="M19 33l9 9 17-19" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <h1>${left ? `${m} 月還有 ${left} 項沒記` : `${m} 月記好了`}</h1>
        <p>${left ? '跳過的可以現在補，也可以晚點再來' : '感恩您的用心，負責人會看到'}</p>
      </div>
      <div class="vk-label">想改哪一項，點它就能改</div>
      <div class="vk-list">
        ${allKrs(lec).map(({ goal, kr }) => `
          <button type="button" data-action="flow-one" data-goal="${esc(goal.id)}" data-kr="${esc(kr.id)}">
            <span>${esc(kr.title)}</span><b class="${hasVal(kr, m) ? '' : 'todo'}">${hasVal(kr, m) ? esc(valueText(kr, m)) : '還沒記'}</b>
          </button>`).join('')}
        <button type="button" data-action="flow-note"><span>心得</span><b class="${note ? '' : 'todo'}">${note ? '已經寫好' : '還沒寫'}</b></button>
      </div>
      <section class="vk-card"><b class="vk-mid">${esc(next)}</b></section>
      <div class="vh-bar no-print"><div>
        ${left ? `<button type="button" class="vh-second" data-action="go-home">回首頁</button><button type="button" class="vh-primary" data-action="flow-start" data-month="${m}">繼續記</button>` : '<button type="button" class="vh-primary" data-action="go-home">回首頁</button>'}
      </div></div>`;
  }
  function renderHelp(lec) {
    const has = allKrs(lec).length;
    const st = global.VowEngine.getSettings ? global.VowEngine.getSettings() : null;
    const u = st && (st.units || []).find((x) => x.name === lec.unit);
    const lead = (u && u.lead) || '';
    const z = uiZoom();
    const row = (tab, t, d) => `<button type="button" data-action="go-tab" data-tab="${tab}"><b>${t}</b><span>${d}</span></button>`;
    return `${kTop(['go-home', '回去'])}
      <div class="vh-head"><h1 class="sm">需要幫忙嗎？</h1></div>
      <section class="vk-main vk-ask-lead">
        <h2>不會用，可以問人</h2>
        <ol class="vk-ask">
          <li><b>問${NO_UNIT ? '' : '單位的'}負責人</b><span>${NO_UNIT ? esc(lead) : `${esc(lec.unit)}${lead ? ` ${esc(lead)}` : ''}`}</span></li>
          <li><b>問 LINE 小幫手</b><span>在 LINE 傳「怎麼用」三個字給小幫手，它會告訴您可以怎麼做</span></li>
        </ol>
      </section>
      <div class="vk-label">想做下面這些事，直接按</div>
      <div class="vh-menu">
        ${has && NOW_M > 1 ? row('months', '補記以前的月份', `1 月到 ${NOW_M - 1} 月`) : ''}
        ${row('new', '新增目標', '一次回答一題，共 5 題')}
        ${has ? row('score', '看今年的成績', '星級和每一項做到多少') : ''}
        ${row('edit', '修改我寫的內容', '目標、要做到什麼、做法和愿景')}
        ${row('print', '列印呈表', '印出來呈給母堂')}
        <button type="button" data-action="go-tab" data-tab="switch"><b>換成一般版</b><span>一頁看到全部，隨時可以換回來</span></button>
        ${state.cloudUid ? '' : '<button type="button" data-action="switch-identity"><b>換人使用</b><span>這支手機改給別位講師用</span></button>'}
        ${googleRow()}
        ${teamRow()}
      </div>
      <div class="vk-label">字的大小</div>
      <div class="vk-zoom" role="radiogroup" aria-label="字的大小">
        ${[[1, '標準'], [1.12, '大'], [1.25, '特大']].map(([v, t], i) => `<button type="button" role="radio" aria-checked="${z === v}" class="${z === v ? 'on' : ''}" data-action="set-zoom" data-z="${v}"><b style="font-size:${22 + i * 6}px">字</b>${t}</button>`).join('')}
      </div>
      ${'speechSynthesis' in global ? `
      <button type="button" class="vk-toggle" role="switch" aria-checked="${ttsOn()}" data-action="set-tts">
        <span><b>自動唸出題目</b><small>每一題出現時唸給您聽</small></span><i class="${ttsOn() ? 'on' : ''}" aria-hidden="true"></i>
      </button>` : ''}
      ${accountFoot(lec)}`;
  }
  const miniHome = '<span class="vk-mini home" aria-hidden="true"><i></i><i class="box"></i><i class="dark"></i><i class="soft"></i></span>';
  const miniGeneral = '<span class="vk-mini" aria-hidden="true"><i></i><i class="row"></i><i class="dark"></i><i class="row"></i><i class="row"></i><i class="soft"></i></span>';
  function renderSwitch() {
    return `${kTop(['go-home', '回去'])}
      <div class="vh-head"><h1 class="sm">要換成一般版嗎？</h1></div>
      <div class="vk-compare">
        <div>${miniHome}<span>現在：家常版</span></div>
        <span class="arrow" aria-hidden="true">${icon('right', '')}</span>
        <div class="to">${miniGeneral}<b>換成：一般版</b></div>
      </div>
      <ul class="vk-checks">
        <li>記過的資料都還在，不會不見</li>
        <li>換手機也會記得您選的畫面</li>
        <li>想換回來，按一般版右上角的「家常版」</li>
      </ul>
      <div class="vh-bar no-print"><div class="vk-col">
        <button type="button" class="vh-primary" data-action="set-mode" data-mode="general">換成一般版</button>
        <button type="button" class="vh-second" data-action="go-home">先不要，留在家常版</button>
      </div></div>`;
  }
  function renderModePick() {
    return `
      <div class="vk-top no-print"><span class="vk-brand">講師愿力表</span></div>
      <div class="vh-head"><h1 class="sm">您想用哪一種畫面？</h1><p>選了以後，隨時都可以換。</p></div>
      <button type="button" class="vk-pick rec" data-action="set-mode" data-mode="home">
        ${miniHome}<span class="t"><em>大多數講師選這個</em><b>家常版</b><span>字大、按鈕大，一次只問一題，跟著按就好。</span></span>
      </button>
      <button type="button" class="vk-pick" data-action="set-mode" data-mode="general">
        ${miniGeneral}<span class="t"><b>一般版</b><span>一頁看到所有目標、星級和進度，適合常用手機的人。</span></span>
      </button>
      <p class="vk-later">之後想換：<br>家常版按右上角「需要幫忙」，一般版按右上角「家常版」。</p>`;
  }

  /* ================= 一般版：上方是身分與今年成績，下面是自己寫的清單 ================= */
  function renderGeneralHome(lec) {
    const o = computeLecturerStats(lec);
    const C = 326.7;
    const has = allKrs(lec).length;
    return `
      <header class="vg-top no-print">
        <div class="v2-logo" aria-hidden="true">愿</div>
        <div class="vg-id"><b>${esc(lec.name)} 講師</b><span>${NO_UNIT ? '' : `${esc(lec.unit)} · `}${isSynced() ? '雲端已同步' : '資料在這支手機'}</span></div>
        <button type="button" class="vg-mode" data-action="set-mode" data-mode="home" aria-label="換成家常版">家常版</button>
      </header>
      ${has ? `
      <section class="v2-card vg-hero">
        <div class="vg-hero-top">
          <div class="v2-ring vg-ring">
            <svg viewBox="0 0 120 120" role="img" aria-label="總達成率 ${o.rate}%">
              <circle cx="60" cy="60" r="52" fill="none" stroke="#EFECE5" stroke-width="10"/>
              <circle cx="60" cy="60" r="52" fill="none" stroke="#5F6F58" stroke-width="10" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${(C - (o.rate / 100) * C).toFixed(1)}"/>
            </svg>
            <div class="v2-ring-txt"><b>${o.rate}<small>%</small></b><span>總達成率</span></div>
          </div>
          <div class="vg-stars">${starsSvg(o.stars)}<div><strong>${o.stars.toFixed(1)} 星</strong> · ${YEAR} 年度</div><span class="v2-chip">${esc(o.badge)}</span></div>
        </div>
        ${lec.coreVision ? `<button type="button" class="vg-vision" data-action="open-edit" data-kind="vision"><span>年度核心精進愿景</span><b>${esc(lec.coreVision)}</b></button>` : ''}
      </section>` : ''}
      ${renderHome(lec, { noName: true })}`;
  }

  /* ---------------- 修改我寫的內容 ---------------- */
  function renderEdit(lec) {
    const row = (kind, label, text, g, k) => `
      <button type="button" class="vh-item" data-action="open-edit" data-kind="${kind}" data-goal="${esc(g || '')}" data-kr="${esc(k || '')}">
        <span class="t"><span>${label}</span><b>${esc(text)}</b></span><span class="ed">修改</span>
      </button>`;
    return `
      ${backBar()}
      <div class="vh-head"><h1 class="sm">要修改哪一項？</h1></div>
      <section class="vh-goal">${row('vision', '年度愿景', lec.coreVision || '還沒寫')}</section>
      ${(lec.goals || []).map((g) => `<section class="vh-goal">${row('goal', '目標', g.title, g.id)}${(g.krs || []).map((kr) => row('kr', '關鍵成果', kr.title, g.id, kr.id)).join('')}</section>`).join('')}`;
  }
  function editTarget(lec) {
    const e = state.edit;
    if (!e) return null;
    if (e.kind === 'vision') return { kind: 'vision' };
    const goal = (lec.goals || []).find((g) => g.id === e.goalId);
    if (!goal) return null;
    if (e.kind === 'goal') return { kind: 'goal', goal };
    const kr = (goal.krs || []).find((k) => k.id === e.krId);
    return kr ? { kind: 'kr', goal, kr } : null;
  }
  function renderEditOne(lec) {
    const { kind, goal, kr } = editTarget(lec);
    const area = (id, label, val, rows) => `<div class="vh-note"><label for="${id}">${label}</label><textarea id="${id}" class="v2-input" rows="${rows}">${esc(val || '')}</textarea></div>`;
    let body = '';
    if (kind === 'vision') body = area('edTitle', '年度愿景', lec.coreVision, 3);
    if (kind === 'goal') body = area('edTitle', '目標', goal.title, 2);
    if (kind === 'kr') {
      body = `${area('edTitle', '關鍵成果', kr.title, 2)}
        ${kr.type === 'COUNT' ? `<div class="vh-two"><div class="vh-note"><label for="edTarget">全年要做到</label><input id="edTarget" class="v2-input" type="number" inputmode="numeric" min="1" value="${esc(kr.targetValue || 10)}"></div><div class="vh-note"><label for="edUnit">單位</label><input id="edUnit" class="v2-input" type="text" value="${esc(unitOf(kr))}"></div></div>` : ''}
        ${kr.type === 'PERIODIC' ? `<div class="vh-note"><label for="edDur">要持續幾個月</label><select id="edDur" class="v2-input">${Array.from({ length: 10 }, (_, i) => i + 3).map((d) => `<option value="${d}" ${durOf(kr) === d ? 'selected' : ''}>${d} 個月</option>`).join('')}</select></div>` : ''}
        ${area('edAction', '平常怎麼做', kr.action, 3)}${area('edReason', '為什麼想做', kr.reason, 3)}`;
    }
    return `
      ${backBar()}
      <div class="vh-head"><h1 class="sm">修改內容</h1></div>
      ${body}
      ${kind === 'vision' ? '' : `<button type="button" class="vh-del" data-action="${kind === 'goal' ? 'delete-goal' : 'delete-kr'}" ${kind === 'goal' ? `data-id="${esc(goal.id)}"` : dataAttrs(goal.id, kr)}>刪除這一項</button>`}
      <div class="vh-bar no-print"><div><button type="button" class="vh-second" data-action="go-tab" data-tab="edit">不改了</button><button type="button" class="vh-primary" data-action="edit-save">存好</button></div></div>`;
  }
  function saveEdit() {
    const lec = getMyLecturer();
    const hit = lec && editTarget(lec);
    if (!hit) return;
    const val = (id) => { const el = document.getElementById(id); return el ? el.value.trim() : null; };
    const title = val('edTitle');
    if (!title) { showToast('內容不能空白'); return; }
    if (hit.kind === 'vision') lec.coreVision = title;
    if (hit.kind === 'goal') hit.goal.title = title;
    if (hit.kind === 'kr') {
      const { kr } = hit;
      if (kr.type === 'COUNT') {
        const n = Math.round(Number(val('edTarget')));
        if (!(n >= 1)) { showToast('請填 1 以上的數量'); return; }
        kr.targetValue = n;
        kr.unitLabel = val('edUnit') || '次';
      }
      if (kr.type === 'PERIODIC') { kr.durationMonths = Number(val('edDur')); kr.targetValue = kr.durationMonths; }
      kr.title = title;
      kr.action = val('edAction');
      kr.reason = val('edReason');
    }
    saveMine(lec);
    state.edit = null;
    go('edit');
    showToast('存好了');
  }

  /* ---------------- 換頁：手機的返回鍵一律回首頁，不會離開愿力表 ---------------- */
  function go(tab) {
    state.tab = tab;
    if (tab !== 'overview' && !(history.state && history.state.vow)) history.pushState({ vow: 1 }, '');
    render();
    global.scrollTo({ top: 0 });
  }
  function goHome() {
    state.tab = 'overview';
    state.fill = null;
    state.edit = null;
    state.flow = null;
    render();
    global.scrollTo({ top: 0 });
    if (history.state && history.state.vow) history.back();
  }
  global.addEventListener('popstate', () => {
    if (state.tab !== 'overview' && getMyLecturer()) goHome();
  });

  /* ---------------- new KR ---------------- */
  function renderNew(lec) {
    const goals = lec.goals || [];
    const goalRadios = goals.map((g, i) => `
      <label class="v2-radio"><input type="radio" name="mGoal" value="${esc(g.id)}" ${i === state.activeGoalIndex ? 'checked' : ''}><span class="dot"></span>${String(i + 1).padStart(2, '0')}　${esc(g.title)}</label>`).join('');
    const types = [
      ['PERCENT', '%', '百分比進度', '自己估計完成多少，0～100%', '#2C465A', '#EAF0F5'],
      ['COUNT', '次', '累積次數', '累計做了幾次，例：讀 40 篇、講 12 堂', '#3F4D39', '#EFF3ED'],
      ['PERIODIC', '月', '週期達成', '每月回報有沒有做到，期限 3～12 個月', '#4E3F6B', '#F1EEF6'],
      ['MILESTONE', '階', '階段里程碑', '分成幾個階段，一步步打勾完成', '#6A4813', '#F7F0E2'],
      ['QUALITATIVE', '評', '心得自評', '每月給自己 1～5 分，搭配心得', '#6E3333', '#F6ECEC']
    ];
    return `
      <form id="mobileAddForm" class="v2-form" novalidate>
        ${backBar()}
        <div class="vh-name" id="newCount"></div>
        <fieldset data-step="1">
          <legend>${goals.length ? '要放在哪個目標底下？' : '今年想在哪方面精進？'}</legend>
          ${goalRadios}
          <label class="v2-radio ${goals.length ? '' : 'hidden'}"><input type="radio" name="mGoal" value="NEW" ${goals.length ? '' : 'checked'}><span class="dot"></span>寫一個新的目標</label>
          <input id="mNewGoalInput" class="v2-input ${goals.length ? 'hidden' : ''}" type="text" aria-label="新的愿力目標名稱" placeholder="例：對道義問題能夠思考" />
        </fieldset>

        <div data-step="2" class="vh-note">
          <label class="v2-q" for="mKrTitle">要做到什麼？</label>
          <input id="mKrTitle" class="v2-input" type="text" placeholder="例：讀一貫道疑問解答 24 篇" />
          <p>先寫一項就好，之後可以再加。</p>
        </div>

        <div data-step="3" class="vh-form3">
        <fieldset>
          <legend>每個月要怎麼看進度？</legend>
          ${types.filter(([k]) => enabledType(k)).map(([k, b, n, d, c, bg], i, arr) => `
            <label class="v2-radio v2-type-card"><input type="radio" name="mKrType" value="${k}" ${(arr.some((x) => x[0] === 'COUNT') ? k === 'COUNT' : i === 0) ? 'checked' : ''}>
              <span class="badge" style="color:${c};background:${bg};">${b}</span>
              <span class="t"><b>${n}</b><span>${d}</span></span>
            </label>`).join('')}
        </fieldset>

        <section class="v2-setup">
          <div class="v2-setup-t" id="mSetupTitle">設定目標數量</div>
          <div data-setup="COUNT" class="v2-setup-row">
            <label style="flex:1;">目標數量<input id="mKrTarget" class="v2-input" type="number" min="1" value="12" inputmode="numeric" /></label>
            <label style="width:96px;">單位<input id="mKrUnit" class="v2-input" type="text" value="次" style="text-align:center;" /></label>
          </div>
          <div data-setup="PERIODIC" class="hidden">
            <div class="v2-seg c6" role="radiogroup" aria-label="完成期限（月）">
              ${[3, 4, 5, 6, 9, 12].map((d) => `<label><input type="radio" name="mDur" value="${d}" ${d === 6 ? 'checked' : ''}><span>${d}</span></label>`).join('')}
            </div>
            <div class="v2-label" style="margin-top:8px;">單位：個月。達成率 = 已達成月數 ÷ 期限</div>
          </div>
          <div data-setup="MILESTONE" class="hidden" style="display:flex;flex-direction:column;gap:6px;">
            ${['資料準備', '初稿撰寫', '演練修正', '正式圓滿'].map((s, i) => `<input class="v2-input" type="text" id="mMs${i + 1}" aria-label="階段 ${i + 1} 名稱" value="${s}" />`).join('')}
          </div>
          <div data-setup="SIMPLE" class="hidden v2-mute" style="font-size:13px;line-height:1.6;" id="mSimpleNote"></div>
        </section>
        </div>

        <div data-step="4" class="vh-note">
          <label class="v2-q" for="mKrAction">平常會怎麼做？<small>不寫也可以</small></label>
          <textarea id="mKrAction" class="v2-input" rows="2" placeholder="例：每週讀一篇，寫下看法與心得"></textarea>
        </div>
        <div data-step="5" class="vh-note">
          <label class="v2-q" for="mKrReason">為什麼想做這件事？<small>不寫也可以</small></label>
          <textarea id="mKrReason" class="v2-input" rows="2" placeholder="例：從已有的文本開始練習"></textarea>
        </div>
        <div id="mNewError" class="hidden" role="alert" style="padding:10px 12px;border-radius:12px;background:#F6ECEC;color:#8F3F22;font-size:14px;font-weight:600;line-height:1.5;"></div>
        <div class="v2-actionbar no-print">
          <div class="v2-actionbar-in">
            <button type="button" class="vh-second" id="newPrev" data-action="new-prev">上一題</button>
            <button type="button" class="vh-primary" id="newNext" data-action="new-next">下一題</button>
          </div>
        </div>
      </form>`;
  }

  /* ---------------- print ---------------- */
  function renderPrint(lec) {
    const lay = state.printLayout;
    return `
      ${backBar()}
      <section class="v2-card no-print" style="display:flex;flex-direction:column;gap:12px;">
        <div>
          <h1 class="v2-h2">母堂呈表</h1>
          <div class="v2-label" style="margin-top:4px;">可在法會現場直接列印，或存成 PDF。</div>
        </div>
        <div class="v2-printbar">
          <div class="v2-segtog" role="radiogroup" aria-label="列印版型">
            <button type="button" role="radio" aria-checked="${lay === 'single'}" class="${lay === 'single' ? 'on' : ''}" data-action="set-print-layout" data-layout="single">單聯 · A4 橫</button>
            <button type="button" role="radio" aria-checked="${lay === 'dual'}" class="${lay === 'dual' ? 'on' : ''}" data-action="set-print-layout" data-layout="dual">雙聯 · A4 直</button>
          </div>
          <button type="button" class="v2-btn v2-btn-primary" style="height:44px;margin-left:auto;" data-action="do-print">${icon('print')} 列印 / 存 PDF</button>
        </div>
        <div class="v2-label">${lay === 'dual' ? '雙聯：上半張呈母堂、下半張講師留存，沿虛線裁開。' : '單聯：一張 A4 橫式，含做法與考量完整欄位。'}</div>
      </section>
      <div class="vp-preview" id="vpPreview">${global.VowPrint.render([lec], { layout: lay, blank: false })}</div>`;
  }

  function fitPreview() {
    const box = document.getElementById('vpPreview');
    if (!box) return;
    const sheetPx = state.printLayout === 'dual' ? 794 : 1123;
    const z = Math.min(1, (box.clientWidth - 32) / sheetPx);
    box.querySelectorAll('.vp-sheet').forEach((s) => { s.style.zoom = String(z); });
  }

  /* ---------------- render ---------------- */
  function render() {
    renderPending = false;
    lastSig = mySig();
    const root = document.getElementById('pwaApp');
    document.body.classList.remove('elder-mode');
    if (state.teamPick) { root.innerHTML = renderTeamPick(); bindEvents(); return; }
    if (global.VowStore.isTeamMissing()) {
      root.innerHTML = simplePage('這個團隊還沒開放', `「${esc(TEAM.current.name)}」的愿力表還在準備中，請洽您的${LEAD}。`, `<button type="button" class="v2-btn v2-btn-line" data-action="team" data-id="${esc(TEAM.home.id)}">到${esc(TEAM.home.name)}</button>`);
      bindEvents();
      return;
    }
    const lec = getMyLecturer();
    if (!lec) {
      if (!['new', 'print'].includes(state.tab)) state.tab = 'overview';
      if (state.cloudUid && !global.VowStore.isLecturersLoaded()) {
        // 已登入但名單還沒到：先不顯示「建立愿力表」，免得已有資料的人又建一份
        root.innerHTML = `
          <div class="v2 vh"><main class="vh-main"><div class="vh-head" role="status">
            <h1 class="sm">${state.slow ? '連線比平常久' : '正在打開您的愿力表…'}</h1>
            ${state.slow ? '<p>請確認網路後重新整理。如果一直出現，請換一個網路或瀏覽器再試。</p>' : ''}</div>
            ${state.slow ? '<button type="button" class="vh-primary" data-action="reload">重新整理</button>' : ''}
          </main></div>`;
        bindEvents();
        return;
      }
      const pb = pendingBind();
      if (pb) {
        root.innerHTML = renderBindWaiting(pb);
        bindEvents();
        return;
      }
      if (state.cloudUid && global.VowStore.isGoogleOnly() && global.VowStore.isLecturersLoaded()) {
        root.innerHTML = renderGoogleUnbound();
        bindEvents();
        return;
      }
      root.innerHTML = state.bindCode && state.cloudUid && global.VowStore.isLecturersLoaded() ? renderBindConfirm() : renderOnboarding();
      bindEvents();
      return;
    }
    if (state.bindCode && state.cloudUid && global.VowStore.isLecturersLoaded()) {
      const mineToo = global.VowEngine.normalizeBindCode(lec.bindCode) === state.bindCode;
      setBind('');
      showToast(mineToo ? '您已完成綁定' : `這個 LINE 已綁定「${lec.name}」，要換人請洽${LEAD}`);
    }
    // 別的裝置刪掉了正在看的那一項
    if (state.tab === 'fill' && !(state.fill && findKr(lec, state.fill.goalId, state.fill.krId))) state.tab = 'overview';
    if (state.tab === 'flow' && state.flow && state.flow.i < state.flow.items.length && !(state.fill && findKr(lec, state.fill.goalId, state.fill.krId))) flowLoad();
    if (state.tab === 'flow' && !state.flow) state.tab = 'overview';
    if (state.tab === 'editone' && !editTarget(lec)) state.tab = 'edit';

    const mode = uiMode(lec);
    const kMode = mode === 'home';
    if (kMode && ['more'].includes(state.tab)) state.tab = 'help';
    if (!kMode && ['help', 'switch', 'flow', 'done'].includes(state.tab)) state.tab = 'overview';
    const picking = !mode && state.tab === 'overview';
    const pages = {
      overview: picking ? renderModePick : kMode ? renderKHome : renderGeneralHome,
      fill: renderFill, more: renderMore, months: renderMonths, score: renderScore, edit: renderEdit, editone: renderEditOne, new: renderNew, print: renderPrint,
      flow: renderFlow, done: renderDone, help: renderHelp, switch: renderSwitch
    };
    const home = state.tab === 'overview';
    root.innerHTML = `
      <div class="v2 vh ${kMode ? 'vk' : 'vg'} ${state.tab === 'print' ? 'wide' : ''}" style="${uiZoom() !== 1 && state.tab !== 'print' ? `zoom:${uiZoom()}` : ''}">
        ${home && !picking ? renderTeamBar() : ''}
        <main class="vh-main">${home && !picking && state.cloudUid ? renderLocalCard(lec) : ''}${pages[state.tab](lec)}${home && !picking ? renderLocalNotice() : ''}</main>
        ${home && !picking && !kMode ? renderHomeBar(lec) : ''}
      </div>`;
    bindEvents();
    if (state.tab === 'print') fitPreview();
  }

  function mutateKr(goalId, krId, updater, toastMsg, keepText) {
    // keepText：沒存成時不重畫，讓打好的心得留在畫面上
    const refuse = (msg) => { if (!keepText) render(); showToast(msg); };
    const lec = getMyLecturer();
    if (!lec) return;
    const goal = (lec.goals || []).find((g) => g.id === goalId);
    const kr = goal && (goal.krs || []).find((k) => k.id === krId);
    if (!kr) return;
    const m = state.activeMonth;
    const snap = (k) => JSON.stringify([(k.monthlyValues || {})[m], (k.reflections || {})[m]]);
    const draft = JSON.parse(JSON.stringify(kr));
    updater(draft);
    const E = global.VowEngine;
    if (snap(draft) !== snap(kr) && E.isMonthLocked && E.isMonthLocked(YEAR, m)) {
      const policy = (E.getSettings().lateEditPolicy) || 'reason';
      const dl = E.deadlineOf(YEAR, m);
      if (policy === 'lock') {
        refuse(`${m} 月已於 ${dl.getMonth() + 1}/${dl.getDate()} 截止，需要修改請洽${LEAD}`);
        return;
      }
      if (policy === 'reason') {
        state.lateReason = state.lateReason || {};
        let reason = state.lateReason[m];
        if (!reason) {
          reason = (global.prompt(`${m} 月的回報已於 ${dl.getMonth() + 1}/${dl.getDate()} 截止。\n請簡單寫下補登或修改的原因（${LEAD}會看到）：`) || '').trim();
          if (!reason) { refuse(keepText ? '沒有填原因，還沒有存。填的內容還在，可以再按一次「存好」' : '沒有填原因，這次修改未儲存'); return; }
          state.lateReason[m] = reason;
          if (!lec.lateEdits || typeof lec.lateEdits !== 'object') lec.lateEdits = {};
          lec.lateEdits[`e${Date.now().toString(36)}`] = { m, kr: kr.title, reason, at: Date.now() };
        }
      }
    }
    Object.keys(kr).forEach((k) => { delete kr[k]; });
    Object.assign(kr, draft);
    saveMine(lec);
    if (keepText) {
      // 心得是在「離開欄位」時存的，這時手指可能正按著別的按鈕；重畫會讓那一下沒反應
      lastSig = mySig();
      holdUntil = Date.now() + 400;
    } else {
      render();
    }
    if (toastMsg) showToast(toastMsg);
    return true;
  }

  function updateSetupFor(type) {
    const titles = { PERCENT: '設定完成', COUNT: '設定目標數量', PERIODIC: '設定完成期限', MILESTONE: '設定各階段名稱', QUALITATIVE: '設定完成' };
    const notes = { PERCENT: '不需其他設定。每個月填完成到百分之幾就可以。', QUALITATIVE: '不需其他設定。每個月給自己 1～5 分，也可以寫心得。' };
    const t = document.getElementById('mSetupTitle');
    if (t) t.textContent = titles[type] || '';
    document.querySelectorAll('[data-setup]').forEach((el) => {
      const k = el.dataset.setup;
      const show = k === type || (k === 'SIMPLE' && (type === 'PERCENT' || type === 'QUALITATIVE'));
      el.classList.toggle('hidden', !show);
    });
    // 數量、期限等欄位接在選到的項目下面，不用往下找
    const picked = document.querySelector('input[name="mKrType"]:checked');
    const setup = document.querySelector('#mobileAddForm .v2-setup');
    if (picked && setup) picked.closest('label').after(setup);
    const note = document.getElementById('mSimpleNote');
    if (note) note.textContent = notes[type] || '';
  }

  function showNewStep(n) {
    state.newStep = Math.min(5, Math.max(1, n));
    document.querySelectorAll('#mobileAddForm [data-step]').forEach((el) => el.classList.toggle('hidden', Number(el.dataset.step) !== state.newStep));
    document.getElementById('newCount').textContent = `新增目標 · 第 ${state.newStep} 題，共 5 題`;
    document.getElementById('newPrev').classList.toggle('hidden', state.newStep === 1);
    document.getElementById('newNext').textContent = state.newStep === 5 ? '存好' : '下一題';
    document.getElementById('mNewError').classList.add('hidden');
    global.scrollTo({ top: 0 });
  }
  function newNext() {
    const v = (id) => document.getElementById(id).value.trim();
    const stop = (msg, id) => {
      const box = document.getElementById('mNewError');
      box.textContent = msg;
      box.classList.remove('hidden');
      document.getElementById(id).focus();
    };
    if (state.newStep === 1 && document.querySelector('input[name="mGoal"]:checked').value === 'NEW' && !v('mNewGoalInput')) { stop('請先寫下目標', 'mNewGoalInput'); return; }
    if (state.newStep === 2 && !v('mKrTitle')) { stop('請先寫下要做到什麼', 'mKrTitle'); return; }
    if (state.newStep === 5) { submitNewKr(); return; }
    showNewStep(state.newStep + 1);
    if (state.newStep === 3) prefillCount(v('mKrTitle'));
  }
  /** 第 2 題寫了「24 篇」這類數量，就先帶進目標數量 */
  function prefillCount(title) {
    const hit = /(\d{1,4})\s*(小時|分鐘|人次|次|篇|堂|本|位|場|章|則|集|部|課|回|遍|天|人|頁|卷|品|題)/.exec(title.normalize('NFKC'));
    const t = document.getElementById('mKrTarget');
    const u = document.getElementById('mKrUnit');
    if (hit && Number(hit[1]) && t.value === t.defaultValue && u.value === u.defaultValue) { t.value = Number(hit[1]); u.value = hit[2]; }
  }

  function submitNewKr() {
    const addForm = document.getElementById('mobileAddForm');
    if (!addForm) return;
    const errBox = document.getElementById('mNewError');
    const showFormError = (msg, targetEl) => {
      if (errBox) {
        errBox.textContent = msg;
        errBox.classList.remove('hidden');
      }
      showToast(msg);
      if (targetEl) {
        try { targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
        try { targetEl.focus(); } catch (_) {}
      }
    };
    if (errBox) errBox.classList.add('hidden');

    const lec = getMyLecturer();
    if (!lec) { showFormError('請先建立或認領講師身分'); return; }
    if (!Array.isArray(lec.goals)) lec.goals = [];

    const newGoalInp = document.getElementById('mNewGoalInput');
    const choiceEl = addForm.querySelector('input[name="mGoal"]:checked');
    const choice = choiceEl ? choiceEl.value : 'NEW';
    if (choice === 'NEW' && newGoalInp && !newGoalInp.value.trim()) {
      showFormError('請先輸入「新的愿力目標名稱」', newGoalInp);
      return;
    }

    const krTitleInp = document.getElementById('mKrTitle');
    const krTitle = krTitleInp ? krTitleInp.value.trim() : '';
    if (!krTitle) {
      showFormError('請先輸入「關鍵成果（小目標）名稱」', krTitleInp);
      return;
    }

    const typeEl = addForm.querySelector('input[name="mKrType"]:checked') || addForm.querySelector('input[name="mKrType"]');
    if (!typeEl) { showFormError('請先選擇衡量進度的方式'); return; }
    const type = typeEl.value;

    const newKr = {
      id: 'KR_' + Date.now(),
      title: krTitle,
      action: (document.getElementById('mKrAction') || {}).value ? document.getElementById('mKrAction').value.trim() : '',
      reason: (document.getElementById('mKrReason') || {}).value ? document.getElementById('mKrReason').value.trim() : '',
      type,
      targetValue: 100,
      unitLabel: '%',
      monthlyValues: {},
      reflections: {}
    };
    if (type === 'COUNT') {
      newKr.targetValue = Math.max(1, Number((document.getElementById('mKrTarget') || {}).value || 12));
      newKr.unitLabel = ((document.getElementById('mKrUnit') || {}).value || '').trim() || '次';
    } else if (type === 'PERIODIC') {
      const dur = Number((addForm.querySelector('input[name="mDur"]:checked') || {}).value || 6);
      newKr.targetValue = dur;
      newKr.durationMonths = dur;
      newKr.unitLabel = '月';
    } else if (type === 'MILESTONE') {
      newKr.milestones = [1, 2, 3, 4].map((i) => ((document.getElementById(`mMs${i}`) || {}).value || '').trim()).filter(Boolean);
      if (!newKr.milestones.length) newKr.milestones = ['階段 1'];
      newKr.targetValue = newKr.milestones.length;
      newKr.unitLabel = '階段';
    } else if (type === 'QUALITATIVE') {
      newKr.targetValue = 5;
      newKr.unitLabel = '分';
    }

    if (choice === 'NEW') {
      const gTitle = newGoalInp ? newGoalInp.value.trim() : '';
      if (!gTitle) { showFormError('請先輸入「新的愿力目標名稱」', newGoalInp); return; }
      lec.goals.push({ id: 'G_' + Date.now(), title: gTitle, krs: [newKr] });
      state.activeGoalIndex = lec.goals.length - 1;
    } else {
      const idx = lec.goals.findIndex((g) => g.id === choice);
      if (idx < 0) { showFormError('這個目標已在別的裝置刪除，請改選其他目標'); return; }
      if (!Array.isArray(lec.goals[idx].krs)) lec.goals[idx].krs = [];
      lec.goals[idx].krs.push(newKr);
      state.activeGoalIndex = idx;
    }
    state.activeMonth = NOW_M;
    saveMine(lec);
    goHome();
    showToast(`已新增「${newKr.title}」`);
  }

  function bindEvents() {
    const root = document.getElementById('pwaApp');

    const claimForm = document.getElementById('claimCodeForm');
    if (claimForm) {
      claimForm.onsubmit = (e) => {
        e.preventDefault();
        const code = global.VowEngine.normalizeBindCode(document.getElementById('claimCodeInput').value);
        if (!code) { showToast('請輸入綁定碼'); return; }
        if (state.cloudUid) { setBind(code); render(); return; } // 先看姓名、單位再送出
        const found = global.VowEngine.findByBindCode(global.VowStore.getLecturers(), code);
        if (!found) {
          showToast('找不到此綁定碼，請確認後再試');
          return;
        }
        state.myId = found.id;
        localStorage.setItem(MY_ID_KEY, found.id);
        state.tab = 'overview';
        render();
        showToast(`已成功認領「${found.name}」講師愿力表！`);
      };
    }

    const createForm = document.getElementById('createSelfForm');
    if (createForm) {
      createForm.onsubmit = (e) => {
        e.preventDefault();
        const name = document.getElementById('selfName').value.trim();
        const vision = document.getElementById('selfVision').value.trim();
        if (!name || !vision) { showToast('請填寫姓名與年度愿景'); return; }
        if (state.cloudUid) {
          // 雲端名單還沒下載完就建立，會讓已有資料的人多出第二份
          if (!global.VowStore.isLecturersLoaded()) { showToast('正在讀取雲端資料，請稍候幾秒再按一次'); return; }
          if (getMyLecturer()) { render(); showToast('已找到您原本的愿力表，不需要重新建立'); return; }
        }
        // 團隊的單位還沒讀到就建立，會填成別團隊的預設單位
        if (NO_UNIT && HAS_CLOUD && !global.VowStore.get('settings')) { showToast('正在讀取雲端資料，請稍候幾秒再按一次'); return; }
        const newId = 'L_' + (global.VowStore.newId ? global.VowStore.newId() : Date.now().toString(36));
        const newLec = {
          id: newId,
          name,
          unit: NO_UNIT ? unitsList()[0] : document.getElementById('selfUnit').value,
          role: 'lecturer',
          inputMode: 'digital',
          lineBound: Boolean(state.cloudUid),
          bindCode: 'V' + Math.random().toString(36).slice(2, 6).toUpperCase(),
          status: 'active',
          coreVision: vision,
          goals: []
        };
        if (state.cloudUid) newLec.lineUid = state.cloudUid;
        saveMine(newLec);
        state.myId = newId;
        state.tab = 'new';
        localStorage.setItem(MY_ID_KEY, newId);
        render();
        showToast('個人愿力表建立成功！請新增您的第一個目標');
      };
    }

    const addForm = document.getElementById('mobileAddForm');
    if (addForm) {
      const newGoalInp = document.getElementById('mNewGoalInput');
      addForm.querySelectorAll('input[name="mGoal"]').forEach((r) => {
        r.onchange = () => {
          const isNew = addForm.querySelector('input[name="mGoal"]:checked').value === 'NEW';
          newGoalInp.classList.toggle('hidden', !isNew);
          if (isNew) newGoalInp.focus();
        };
      });
      addForm.querySelectorAll('input[name="mKrType"]').forEach((r) => {
        r.onchange = () => {
          const t = addForm.querySelector('input[name="mKrType"]:checked').value;
          updateSetupFor(t);
        };
      });
      updateSetupFor((addForm.querySelector('input[name="mKrType"]:checked') || {}).value || 'COUNT');

      addForm.onsubmit = (e) => {
        e.preventDefault();
        newNext();
      };
      showNewStep(state.newStep);
    }

    root.oninput = (e) => {
      const err = document.getElementById('mNewError');
      if (err) err.classList.add('hidden');
      if (e.target.id === 'flowNote' && state.flow) { state.flow.note = e.target.value; return; }
      if (!state.fill) return;
      if (e.target.id === 'fillNote') state.fill.note = e.target.value;
      if (e.target.id === 'fillNum') {
        const n = Math.round(Number(e.target.value));
        state.fill.val = e.target.value === '' || !Number.isFinite(n) ? null : Math.min(Number(e.target.dataset.max), Math.max(0, n));
        syncFill(false);
      }
    };
    root.onchange = (e) => {
      if (e.target.id === 'fillNum' && state.fill) syncFill(true); // 離開欄位時把超出範圍的數字改回來
    };

    root.onclick = (e) => {
      // 點「⋯」選單或「做法與考量」只開合，不觸發外層卡片
      const summary = e.target.closest('summary');
      if (summary) return;
      const btn = e.target.closest('[data-action]');
      if (btn && btn.dataset.action === 'cancel-bind') {
        global.VowStore.cancelBind().then((r) => { if (!r.ok) showToast('取消失敗，請稍後再試'); render(); });
        return;
      }
      if (!btn) return;
      if (btn.tagName === 'INPUT' || btn.tagName === 'SELECT' || btn.tagName === 'TEXTAREA') return;
      const action = btn.dataset.action;

      if (action === 'google-login') {
        global.VowStore.googleSignIn().then((r) => {
          if (!r.ok) { showToast(r.msg); return; }
          if (!r.redirect) global.location.reload();
        });
      } else if (action === 'google-link') {
        global.VowStore.linkGoogle().then((r) => {
          if (!r.ok) { showToast(r.msg); return; }
          render();
          showToast(`已綁定 ${r.email}，在電腦上也可以用 Google 打開`);
        });
      } else if (action === 'sign-out') {
        global.VowStore.signOut().then(() => { global.location.href = global.location.pathname; });
      } else if (action === 'line-login') {
        global.VowStore.markLoginTry(); // 由 <a href> 直接前往，不用 JS 轉址
      } else if (action === 'team') {
        TEAM.switchTo(btn.dataset.id);
      } else if (action === 'bind-retry') {
        state.bindHit = undefined;
        render();
      } else if (action === 'bind-no') {
        setBind('');
        render();
      } else if (action === 'bind-yes') {
        const found = state.bindHit && state.bindHit.found;
        if (!found || found.lineUid || btn.disabled) { render(); return; }
        btn.disabled = true;
        // 由單位負責人在管理端確認後才生效
        global.VowStore.submitBind({ id: found.id, name: found.name, unit: found.unit }).then((r) => {
          if (r && r.ok === false) { showToast('送出失敗，請稍後再試'); btn.disabled = false; return; }
          setBind('');
          render();
        });
      } else if (action === 'open-local') {
        const lec = localOnly()[btn.dataset.id];
        if (!lec) return;
        state.myId = lec.id;
        localStorage.setItem(MY_ID_KEY, lec.id);
        global.VowStore.saveLecturer(lec);
        render();
      } else if (action === 'import-local') {
        importLocal(btn.dataset.id);
      } else if (action === 'drop-local') {
        if (!global.confirm('確定刪除這支手機上還沒上傳的資料？刪除後無法復原。')) return;
        setLocalOnly(btn.dataset.id, null);
        render();
      } else if (action === 'go-tab') {
        if (btn.dataset.tab === 'new') state.newStep = 1;
        go(btn.dataset.tab);
      } else if (action === 'reload') {
        global.location.reload();
      } else if (action === 'go-home') {
        goHome();
      } else if (action === 'home-month') {
        state.activeMonth = Number(btn.dataset.month);
        if (uiMode(getMyLecturer()) === 'home') {
          const lecH = getMyLecturer();
          if (pendingCount(lecH, state.activeMonth)) startFlow(state.activeMonth);
          else { state.flow = { m: state.activeMonth, items: [], i: 0, note: '' }; go('done'); }
          return;
        }
        goHome();
      } else if (action === 'set-mode') {
        const to = btn.dataset.mode;
        const from = uiMode(getMyLecturer());
        setMode(to);
        if (from && from !== to) showToast(to === 'home' ? '已換成家常版，想換回來請按「需要幫忙」' : '已換成一般版，想換回來請按右上角「家常版」');
      } else if (action === 'set-zoom') {
        try { localStorage.setItem(ZOOM_KEY, btn.dataset.z); } catch { /* 只影響這次 */ }
        render();
      } else if (action === 'set-tts') {
        try { localStorage.setItem(TTS_KEY, ttsOn() ? '0' : '1'); } catch { /* 只影響這次 */ }
        render();
        if (ttsOn()) speak('好，之後每一題都會唸給您聽');
      } else if (action === 'speak') {
        speak(btn.dataset.text);
      } else if (action === 'flow-start') {
        startFlow(Number(btn.dataset.month));
        flowSpeak();
      } else if (action === 'flow-done') {
        state.flow = { m: Number(btn.dataset.month), items: [], i: 0, note: '' };
        state.activeMonth = state.flow.m;
        go('done');
      } else if (action === 'flow-one') {
        const m = Number(btn.dataset.month) || (state.flow && state.flow.m) || state.activeMonth;
        startFlow(m, { only: { goalId: btn.dataset.goal, krId: btn.dataset.kr } });
      } else if (action === 'flow-note') {
        const m = (state.flow && state.flow.m) || state.activeMonth;
        startFlow(m, { noteOnly: true });
      } else if (action === 'flow-next') {
        flowNext();
      } else if (action === 'flow-skip') {
        state.flow.i += 1;
        flowLoad();
        render();
        global.scrollTo({ top: 0 });
        flowSpeak();
      } else if (action === 'flow-prev') {
        if (state.flow.i > 0) state.flow.i -= 1;
        flowLoad();
        render();
        global.scrollTo({ top: 0 });
      } else if (action === 'flow-finish') {
        flowFinish();
      } else if (action === 'flow-phrase') {
        const box = document.getElementById('flowNote');
        const t = btn.dataset.text;
        state.flow.note = box ? box.value : state.flow.note;
        state.flow.note = state.flow.note.includes(t) ? state.flow.note : `${state.flow.note}${state.flow.note ? '，' : ''}${t}`;
        if (box) box.value = state.flow.note;
      } else if (action === 'flow-voice') {
        const rec = new (global.SpeechRecognition || global.webkitSpeechRecognition)();
        rec.lang = 'zh-TW';
        rec.onresult = (ev) => {
          const box = document.getElementById('flowNote');
          if (!state.flow || !box) return;
          state.flow.note = `${box.value}${box.value ? '，' : ''}${ev.results[0][0].transcript}`;
          box.value = state.flow.note;
        };
        rec.onerror = () => showToast('沒有聽清楚，請再按一次，或用打的');
        rec.start();
        showToast('請開始說話…');
      } else if (action === 'open-fill') {
        openFill(btn.dataset.goal, btn.dataset.kr);
      } else if (action === 'fill-add') {
        state.fill.val = Math.min(Number(btn.dataset.max), Math.max(0, (state.fill.val || 0) + Number(btn.dataset.by)));
        syncFill(true);
      } else if (action === 'fill-pick') {
        state.fill.val = Number(btn.dataset.val);
        syncFill(true);
      } else if (action === 'fill-save') {
        saveFill();
      } else if (action === 'fill-voice') {
        const rec = new (global.SpeechRecognition || global.webkitSpeechRecognition)();
        rec.lang = 'zh-TW';
        rec.onresult = (ev) => {
          const box = document.getElementById('fillNote');
          if (!state.fill || !box) return;
          state.fill.note = `${state.fill.note}${state.fill.note ? '\n' : ''}${ev.results[0][0].transcript}`;
          box.value = state.fill.note;
        };
        rec.onerror = () => showToast('沒有聽清楚，請再按一次，或用打字的');
        rec.start();
        showToast('請開始說話…');
      } else if (action === 'open-edit') {
        state.edit = { kind: btn.dataset.kind, goalId: btn.dataset.goal, krId: btn.dataset.kr };
        go('editone');
      } else if (action === 'edit-save') {
        saveEdit();
      } else if (action === 'new-next') {
        newNext();
      } else if (action === 'new-prev') {
        showNewStep(state.newStep - 1);
      } else if (action === 'delete-goal') {
        e.stopPropagation();
        const lec = getMyLecturer();
        if (!lec || !Array.isArray(lec.goals)) return;
        const gId = btn.dataset.id;
        const target = lec.goals.find((g) => g.id === gId);
        if (!target) return;
        if (!global.confirm(`確定要刪除目標「${target.title}」嗎？底下的關鍵成果也會一起刪除。`)) return;
        lec.goals = lec.goals.filter((g) => g.id !== gId);
        if (state.activeGoalIndex >= lec.goals.length) state.activeGoalIndex = Math.max(0, lec.goals.length - 1);
        saveMine(lec);
        render();
        showToast('已刪除目標');
      } else if (action === 'delete-kr') {
        const lec = getMyLecturer();
        if (!lec || !Array.isArray(lec.goals)) return;
        const goal = lec.goals.find((g) => g.id === btn.dataset.goal);
        if (!goal || !Array.isArray(goal.krs)) return;
        const kr = goal.krs.find((k) => k.id === btn.dataset.kr);
        if (!kr) return;
        if (!global.confirm(`確定要刪除「${kr.title}」嗎？`)) return;
        goal.krs = goal.krs.filter((k) => k.id !== btn.dataset.kr);
        if (goal.krs.length === 0) {
          lec.goals = lec.goals.filter((g) => g.id !== goal.id);
          if (state.activeGoalIndex >= lec.goals.length) state.activeGoalIndex = Math.max(0, lec.goals.length - 1);
        }
        saveMine(lec);
        render();
        showToast('已刪除');
      } else if (action === 'switch-identity') {
        if (!global.confirm('要切換成別的講師身分嗎？目前的資料仍會保留。')) return;
        localStorage.removeItem(MY_ID_KEY);
        state.myId = '';
        state.tab = 'overview';
        render();
      } else if (action === 'set-print-layout') {
        state.printLayout = btn.dataset.layout === 'dual' ? 'dual' : 'single';
        render();
      } else if (action === 'do-print') {
        const lec = getMyLecturer();
        if (!lec) return;
        global.VowPrint.print(global.VowPrint.render([lec], { layout: state.printLayout, blank: false }), state.printLayout);
      }
    };
  }

  global.addEventListener('resize', () => { if (state.tab === 'print') fitPreview(); });

  /* 300 人同時使用時，別人每存一次，這支手機就會收到一次通知。
   * 原本每次都整頁重畫，打到一半的字會消失；改成只看和自己有關的資料。 */
  let lastSig = '';
  let renderPending = false;
  let holdUntil = 0; // 這個時間之前先不因雲端更新重畫
  function mySig() {
    const lec = getMyLecturer();
    const st = global.VowEngine.getSettings ? global.VowEngine.getSettings() : null;
    const pb = pendingBind();
    const missing = global.VowStore.isTeamMissing();
    const notes = lec ? Object.values(global.VowStore.get(`reviews/${lec.unit}`) || {}).map((r) => r && r.notes && r.notes[lec.id]) : null;
    return JSON.stringify([lec, st, pb && pb.req, notes, missing, global.VowStore.isLecturersLoaded() && Object.keys(localOnly())]);
  }
  function isEditing() {
    const a = document.activeElement;
    return Boolean(a && a.closest && a.closest('#pwaApp') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  }
  /** 畫面上有還沒送出的內容（鍵盤收起、焦點已離開也算） */
  function hasDraft() {
    return Array.from(document.querySelectorAll('#pwaApp input, #pwaApp textarea')).some((el) => (
      el.type === 'radio' || el.type === 'checkbox' ? el.checked !== el.defaultChecked : el.value !== el.defaultValue
    ));
  }
  function onCloudChange() {
    const hold = holdUntil - Date.now();
    if (hold > 0) { setTimeout(onCloudChange, hold); return; }
    if (mySig() === lastSig) return;
    if (isEditing() || hasDraft()) { renderPending = true; return; }
    render();
  }
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (renderPending && !isEditing() && !hasDraft()) render();
    }, 300);
  });

  async function boot() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    rescueLegacyLocal();
    const status = await global.VowStore.initCloudIfConfigured(onCloudChange);
    state.cloudMode = status.mode;
    state.cloudUid = status.uid;
    await pickTeam();
    render();
    setTimeout(() => { if (state.cloudUid && !global.VowStore.isLecturersLoaded() && !getMyLecturer()) { state.slow = true; render(); } }, 10000);
  }

  // 從 LINE 登入頁按「返回」時，瀏覽器可能直接還原舊畫面，需重畫才會出現替代登入方式
  global.addEventListener('pageshow', (e) => {
    if (e.persisted && !state.cloudUid && !hasDraft()) render();
  });

  global.addEventListener('DOMContentLoaded', boot);
})(window);
