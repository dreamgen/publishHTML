/* 講師愿力表系統 — 講師個人 PWA（UI v2：2026-12 改版）
 * 總覽 / 月度回報 / 新增關鍵成果 / 呈表列印，含長輩大字版（一次一項）
 */
(function (global) {
  'use strict';

  const { computeKrProgress, computeGoalStats, computeLecturerStats } = global.VowEngine;
  const MY_ID_KEY = 'vow_my_lecturer_id_v1';
  const ELDER_KEY = 'vow_elder_mode_v2';
  const YEAR = (global.VOW_CONFIG && global.VOW_CONFIG.year) || new Date().getFullYear();
  const NOW_M = new Date().getMonth() + 1;
  // 沒登入時存的愿力表另外留一份 { 講師 id: 愿力表 }：登入後雲端名單會蓋掉本機名單，靠這份才能帶上雲端
  const LOCAL_KEY = 'lecturer_vow_local_only_v1';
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
      const lec = (JSON.parse(localStorage.getItem('lecturer_vow_pwa_v1')) || []).find((l) => l && l.id === state.myId);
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
  const BIND_KEY = 'lecturer_vow_bind_code';
  function savedBind() {
    try {
      const b = JSON.parse(localStorage.getItem(BIND_KEY));
      return b && Date.now() - b.at < 3600000 ? String(b.code) : '';
    } catch { return ''; }
  }
  function setBind(code) {
    state.bindCode = code || '';
    try {
      if (code) localStorage.setItem(BIND_KEY, JSON.stringify({ code, at: Date.now() }));
      else localStorage.removeItem(BIND_KEY);
    } catch { /* 只影響登入後是否自動帶入 */ }
  }
  const state = {
    myId: localStorage.getItem(MY_ID_KEY) || '',
    tab: ['overview', 'monthly', 'new', 'print'].includes(urlTab) ? urlTab : 'overview',
    activeGoalIndex: 0,
    activeMonth: NOW_M,
    openReflectionIds: {},
    elderMode: localStorage.getItem(ELDER_KEY) === '1',
    elderStep: 0,
    printLayout: 'single',
    cloudMode: 'local',
    cloudUid: null,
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
  const DOTS = '<svg class="i" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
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
        showToast(code === 'PERMISSION_DENIED' ? '這次沒有存到：沒有權限，請洽單位負責人' : '這次沒有存到雲端，請檢查網路後再按一次');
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
    if (!state.cloudUid) return null;
    // 直接查雲端：在瀏覽器送出、改從 LINE 打開時也認得
    const all = global.VowStore.get('bindRequests') || {};
    for (const lec of global.VowStore.getLecturers()) {
      const req = !lec.lineUid && all[lec.id] && all[lec.id][state.cloudUid];
      if (req) return { lec, req };
    }
    return null;
  }

  /** 真的登入雲端才算同步；沒登入時資料只在這支手機 */
  function isSynced() {
    return state.cloudMode === 'firebase' && Boolean(state.cloudUid);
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
  function typeChip(kr) {
    let extra = '';
    if (kr.type === 'PERIODIC') extra = ` · 期限 ${durOf(kr)} 個月`;
    if (kr.type === 'COUNT') extra = ` · 目標 ${kr.targetValue || 10} ${esc(kr.unitLabel || '次')}`;
    return `<span class="v2-type ${esc(kr.type)}">${TYPE_NAME[kr.type] || '百分比進度'}${extra}</span>`;
  }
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
    const badUnit = !diff && !unitsList().includes(lec.unit);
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
      : { ...lec, unit: unitEl ? unitEl.value : lec.unit, lineUid: state.cloudUid, lineBound: true, status: 'active' };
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
            <div style="font-size:13px;color:#D8D3C6;">講師愿力表 · ${YEAR} 年度</div>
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
              ${renderLoginHelp()}
              <div class="v2-or">或</div>
            ` : ''}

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
                  <span class="v2-mute" style="font-size:13px;">填姓名、單位與年度愿景，約 1 分鐘</span>
                </span>
                <span class="chev">${icon('right')}</span>
              </summary>
              <form id="createSelfForm" style="display:flex;flex-direction:column;gap:12px;">
                <label class="v2-q" style="display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:700;">講師姓名
                  <input id="selfName" class="v2-input" type="text" required placeholder="請輸入您的姓名" />
                </label>
                <label style="display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:700;">所屬單位
                  <select id="selfUnit" class="v2-input">${unitsList().map((u) => `<option value="${esc(u)}">${esc(u)}</option>`).join('')}</select>
                </label>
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
    const found = global.VowEngine.findByBindCode(global.VowStore.getLecturers(), state.bindCode);
    const problem = !found ? `找不到綁定碼「${esc(state.bindCode)}」，請核對後再輸入一次。`
      : found.lineUid ? '這組綁定碼已被其他 LINE 帳號使用，請洽單位負責人。' : '';
    return `
      <div class="v2 v2-onb">
        <section class="v2-onb-hero"><div class="v2-onb-hero-in">
          <div class="v2-logo">愿</div>
          <h1>${problem ? '無法綁定' : '這是您的愿力表嗎？'}</h1>
          <p>綁定碼 ${esc(state.bindCode)}</p>
        </div></section>
        <div class="v2-onb-body"><div class="v2-onb-body-in">
          <div class="v2-card" style="padding:18px;line-height:1.8;">
            ${problem || `<div style="font-size:22px;font-weight:700;">${esc(found.name)} 講師</div><div class="v2-mute">${esc(found.unit)}</div>`}
          </div>
          ${problem ? '' : '<button type="button" class="v2-btn v2-btn-primary" style="height:56px;font-size:17px;" data-action="bind-yes">這是我，送出綁定</button>'}
          <button type="button" class="v2-btn v2-btn-line" data-action="bind-no">${problem ? '重新輸入綁定碼' : '不是我，重新輸入'}</button>
        </div></div>
      </div>`;
  }

  function renderBindWaiting(pb) {
    return `
      <div class="v2 v2-onb">
        <section class="v2-onb-hero"><div class="v2-onb-hero-in">
          <div class="v2-logo">愿</div>
          <h1>綁定申請已送出</h1>
          <p>已請 ${esc(pb.lec.unit)} 的負責人確認「${esc(pb.lec.name)}」是您本人。確認後這個畫面會自動進入您的愿力表，通常一兩天內完成。</p>
        </div></section>
        <div class="v2-onb-body"><div class="v2-onb-body-in">
          <div class="v2-card" style="padding:16px;line-height:1.8;font-size:15px;">
            <strong>為什麼要確認？</strong><br>避免有人輸入錯誤的綁定碼，看到或改到別人的愿力表。
          </div>
          <button type="button" class="v2-btn v2-btn-line" data-action="cancel-bind">輸入錯了，重新輸入綁定碼</button>
        </div></div>
      </div>`;
  }

  /* ---------------- shell ---------------- */
  function renderTop(lec) {
    const tabs = [['overview', '總覽'], ['monthly', '月度回報'], ['new', '新增目標'], ['print', '呈表列印']];
    return `
      <header class="v2-top no-print">
        <div class="v2-top-in">
          <div class="v2-id">
            <div class="v2-logo">愿</div>
            <div style="min-width:0;">
              <div class="v2-id-name">${esc(lec.name)} 講師</div>
              <div class="v2-id-sub">${isSynced() ? icon('check') : ''}<span>${esc(lec.unit)} · ${isSynced() ? '雲端已同步' : '本機儲存'}</span></div>
            </div>
          </div>
          <nav class="v2-deskNav" aria-label="功能導覽">
            ${tabs.map(([k, t]) => `<button type="button" class="${state.tab === k ? 'on' : ''}" data-action="go-tab" data-tab="${k}" ${state.tab === k ? 'aria-current="page"' : ''}>${t}</button>`).join('')}
          </nav>
          <button type="button" class="v2-pill-btn" data-action="toggle-elder" aria-pressed="${state.elderMode}">
            <span class="v2-serif">${state.elderMode ? '小' : '大'}</span><span style="font-size:13px;font-weight:500;">${state.elderMode ? '標準字' : '字版'}</span>
          </button>
        </div>
      </header>`;
  }

  function renderNav(lec) {
    const pend = pendingCount(lec, NOW_M);
    const btn = (tab, ic, label, badge) => `
      <button type="button" class="${state.tab === tab ? 'on' : ''}" data-action="go-tab" data-tab="${tab}" ${state.tab === tab ? 'aria-current="page"' : ''}>
        <span class="ico">${icon(ic, '')}${badge ? `<span class="dotnum" aria-label="${badge} 項待回報">${badge}</span>` : ''}</span>${label}
      </button>`;
    if (state.elderMode) {
      return `
        <nav class="v2-nav no-print" aria-label="主要功能">
          ${btn('overview', 'home', '總覽')}
          ${btn('monthly', 'cal', '回報', pend)}
          <button type="button" data-action="toggle-elder"><span class="ico"><span class="v2-serif" style="font-size:22px;font-weight:700;">小</span></span>標準字</button>
        </nav>`;
    }
    return `
      <nav class="v2-nav no-print" aria-label="主要功能">
        ${btn('overview', 'home', '總覽')}
        ${btn('monthly', 'cal', '回報', pend)}
        ${btn('new', 'plus', '新增')}
        ${btn('print', 'print', '呈表')}
      </nav>`;
  }

  /* ---------------- overview ---------------- */
  function renderOverview(lec) {
    const overall = computeLecturerStats(lec);
    const C = 326.7;
    const offset = C - (overall.rate / 100) * C;
    const krList = allKrs(lec);
    const pend = pendingCount(lec, NOW_M);
    const done = krList.length - pend;
    const goals = lec.goals || [];

    const goalCards = goals.map((g, idx) => {
      const st = computeGoalStats(g);
      const krs = g.krs || [];
      const reported = krs.filter((kr) => hasVal(kr, NOW_M)).length;
      return `
        <div class="v2-goal" role="link" tabindex="0" data-action="open-goal-monthly" data-idx="${idx}" aria-label="回報目標：${esc(g.title)}">
          <div class="v2-goal-top">
            <div class="v2-goal-n">${String(idx + 1).padStart(2, '0')}</div>
            <div style="flex:1;min-width:0;">
              <div class="v2-goal-t">${esc(g.title)}</div>
              <div class="v2-label" style="margin-top:2px;">${krs.length} 項關鍵成果 · ${NOW_M} 月${reported ? `已回報 ${reported} 項` : '尚未回報'}</div>
            </div>
            <div class="v2-goal-r"><b>${st.rate}%</b><span>★ ${st.stars.toFixed(1)}</span></div>
            <details class="v2-more">
              <summary aria-label="更多操作">${DOTS}</summary>
              <div class="v2-more-menu"><button type="button" class="danger" data-action="delete-goal" data-id="${esc(g.id)}">刪除這個目標</button></div>
            </details>
          </div>
          <div class="v2-bar"><i style="width:${st.rate}%"></i></div>
        </div>`;
    }).join('');

    return `
      <section class="v2-card v2-hero">
        <div class="v2-hero-top">
          <div class="v2-ring">
            <svg viewBox="0 0 120 120" role="img" aria-label="總達成率 ${overall.rate}%">
              <circle cx="60" cy="60" r="52" fill="none" stroke="#EFECE5" stroke-width="10"/>
              <circle cx="60" cy="60" r="52" fill="none" stroke="#5F6F58" stroke-width="10" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${offset.toFixed(1)}"/>
            </svg>
            <div class="v2-ring-txt"><b>${overall.rate}<small>%</small></b><span>總達成率</span></div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;min-width:0;">
            ${starsSvg(overall.stars)}
            <div style="font-size:14px;"><strong>${overall.stars.toFixed(1)} 星</strong><span class="v2-mute"> · ${YEAR} 年度</span></div>
            <span class="v2-chip" style="align-self:flex-start;">${esc(overall.badge)}</span>
          </div>
        </div>
        <div class="v2-vision">
          <div style="min-width:0;">
            <div class="v2-label">年度核心精進愿景</div>
            <div class="v2-vision-t">${esc(lec.coreVision || '尚未填寫')}</div>
          </div>
          <button type="button" class="v2-iconbtn" data-action="edit-vision" aria-label="修改愿景">${icon('edit')}</button>
        </div>
      </section>

      ${(() => { const n = latestNote(lec); return n ? `
      <section class="v2-card v2-encourage">
        <div class="v2-label">${n.m} 月 · ${esc(n.by || '單位負責人')} 給您的勉勵</div>
        <div class="v2-encourage-t">${esc(n.text)}</div>
      </section>` : ''; })()}

      ${krList.length ? `
      <section class="v2-cta ${pend === 0 ? 'done' : ''}">
        <div>
          <div class="v2-cta-k">本月回報 · ${NOW_M} 月</div>
          <div class="v2-cta-t">${pend === 0 ? '這個月都回報完了' : `還有 ${pend} 項尚未回報`}</div>
          <div class="v2-cta-dots" aria-hidden="true">${krList.map((_, i) => `<i class="${i < done ? 'on' : ''}"></i>`).join('')}</div>
        </div>
        <button type="button" data-action="go-report-now">${pend === 0 ? '再看看' : '前往回報'} ${icon('right')}</button>
      </section>` : ''}

      <div class="v2-row" style="padding:4px 2px 0;">
        <h2 class="v2-h2">我的愿力目標 <small>${goals.length}</small></h2>
        <button type="button" class="v2-btn v2-btn-text" style="height:44px;" data-action="go-tab" data-tab="new">${icon('plus')}新增</button>
      </div>

      ${goals.length ? `<div class="v2-goals">${goalCards}</div>` : `
        <div class="v2-card v2-empty">
          <div>還沒有愿力目標，從第一個小目標開始吧。</div>
          <button type="button" class="v2-btn v2-btn-primary" data-action="go-tab" data-tab="new">${icon('plus')} 新增目標</button>
        </div>`}

      <button type="button" class="v2-btn v2-btn-text v2-mute" style="align-self:center;font-size:13px;font-weight:500;color:var(--v-mute);" data-action="switch-identity">${icon('swap')} 切換或重新綁定講師身分</button>
    `;
  }

  /* ---------------- monthly ---------------- */
  function krControl(goalId, kr) {
    const m = state.activeMonth;
    const mv = kr.monthlyValues || {};
    const cur = hasVal(kr, m) ? Number(mv[m]) : null;
    const da = dataAttrs(goalId, kr);
    const progress = computeKrProgress(kr, 12);

    if (kr.type === 'COUNT') {
      const v = cur || 0;
      return `
        <div class="v2-step">
          <div class="v2-step-l">${m} 月新增<br><b>累計 ${countSum(kr)} / ${esc(kr.targetValue)} ${esc(kr.unitLabel || '次')}</b></div>
          <div class="v2-step-c">
            <button type="button" aria-label="減少一${esc(kr.unitLabel || '次')}" data-action="set-kr-val" ${da} data-val="${Math.max(0, v - 1)}">−</button>
            <div class="v2-step-v">${v}<small> ${esc(kr.unitLabel || '次')}</small></div>
            <button type="button" class="plus" aria-label="增加一${esc(kr.unitLabel || '次')}" data-action="set-kr-val" ${da} data-val="${v + 1}">+</button>
          </div>
        </div>`;
    }
    if (kr.type === 'PERIODIC') {
      const dur = durOf(kr);
      const opt = (val, label, cls) => `<button type="button" role="radio" aria-checked="${cur === val}" class="${cls} ${cur === val ? 'on' : ''}" data-action="set-kr-val" ${da} data-val="${val}">${label}</button>`;
      return `
        <div class="v2-periodic-head">
          <span>${m} 月有做到嗎？</span>
          <select data-action="set-periodic-duration" ${da} aria-label="完成期限">
            ${[3, 4, 5, 6, 9, 12].map((d) => `<option value="${d}" ${dur === d ? 'selected' : ''}>期限 ${d} 個月</option>`).join('')}
          </select>
        </div>
        <div class="v2-seg c3" role="radiogroup" aria-label="${m} 月狀態">
          ${opt(100, '已達成', 'ok')}${opt(50, '進行中', 'mid')}${opt(0, '未執行', 'no')}
        </div>`;
    }
    if (kr.type === 'MILESTONE') {
      const steps = stepsOf(kr);
      let latest = 0;
      for (let i = 1; i <= 12; i++) if (hasVal(kr, i)) latest = Math.max(latest, Number(mv[i]));
      const doneCount = cur !== null ? Math.max(cur, latest) : latest;
      return `
        <ol class="v2-ms">
          ${steps.map((name, idx) => {
            const n = idx + 1;
            const isDone = n <= doneCount;
            const next = isDone && doneCount === n ? n - 1 : n;
            return `<li><button type="button" class="${isDone ? 'done' : ''}" aria-pressed="${isDone}" data-action="set-kr-val" ${da} data-val="${next}"><i>${isDone ? '✓' : n}</i>階段 ${n}　${esc(name)}</button></li>`;
          }).join('')}
        </ol>`;
    }
    if (kr.type === 'QUALITATIVE') {
      return `
        <div class="v2-seg c5" role="radiogroup" aria-label="${m} 月自評分數">
          ${[1, 2, 3, 4, 5].map((n) => `<button type="button" role="radio" aria-checked="${cur === n}" class="${cur === n ? 'on' : ''}" data-action="set-kr-val" ${da} data-val="${n}">${n}</button>`).join('')}
        </div>
        <div class="v2-scale-ends"><span>還在摸索</span><span>得心應手</span></div>`;
    }
    const v = cur !== null ? cur : progress;
    return `
      <div class="v2-range">
        <div class="v2-row" style="font-size:13px;"><span class="v2-mute">${m} 月進度</span><strong data-range-out>${v}%</strong></div>
        <input type="range" min="0" max="100" step="5" value="${v}" aria-label="${m} 月進度百分比" data-action="range-kr" ${da} />
      </div>`;
  }

  function renderKr(goal, kr) {
    const m = state.activeMonth;
    const progress = computeKrProgress(kr, 12);
    const refText = (kr.reflections && kr.reflections[m]) || '';
    const isRefOpen = Boolean(state.openReflectionIds[kr.id]);
    const reported = hasVal(kr, m);
    const da = dataAttrs(goal.id, kr);
    return `
      <article class="v2-kr ${reported ? 'reported' : ''}">
        <div class="v2-kr-top">
          <div style="min-width:0;">
            ${typeChip(kr)}${reported ? `<span class="v2-kr-done">✓ ${m} 月已回報</span>` : ''}
            <div class="v2-kr-t">${esc(kr.title)}</div>
          </div>
          <div class="v2-kr-p">${progress}%</div>
        </div>
        <div class="v2-bar"><i style="width:${progress}%"></i></div>
        ${krControl(goal.id, kr)}
        <div class="v2-kr-foot">
          <button type="button" class="v2-sbtn ${refText ? 'has' : ''}" data-action="toggle-reflection" data-kr="${esc(kr.id)}" aria-expanded="${isRefOpen}">
            ${icon('chat')} ${refText ? '已寫心得' : '寫心得'}
          </button>
          ${(kr.action || kr.reason) ? `
          <details class="v2-why">
            <summary>做法與考量</summary>
            <div class="v2-why-body">
              ${kr.action ? `<div><strong>做法：</strong>${esc(kr.action)}</div>` : ''}
              ${kr.reason ? `<div><strong>考量：</strong>${esc(kr.reason)}</div>` : ''}
            </div>
          </details>` : ''}
          <details class="v2-more">
            <summary aria-label="更多操作">${DOTS}</summary>
            <div class="v2-more-menu"><button type="button" class="danger" data-action="delete-kr" ${da}>刪除這個小目標</button></div>
          </details>
        </div>
        ${isRefOpen ? `
          <div class="v2-ref">
            <label class="v2-label" for="ref_${esc(kr.id)}">${m} 月心得</label>
            <div class="v2-ref-row">
              <textarea id="ref_${esc(kr.id)}" class="v2-input" rows="2" placeholder="這個月做了什麼？有什麼體會？" data-action="reflection-input" ${da}>${esc(refText)}</textarea>
              <button type="button" class="v2-iconbtn" style="background:#fff;border:1px solid var(--v-line-2);" aria-label="語音輸入心得" data-action="voice-reflection" ${da}>${icon('mic')}</button>
            </div>
          </div>` : ''}
      </article>`;
  }

  function renderMonthStrip(lec) {
    const pills = Array.from({ length: 12 }, (_, i) => {
      const m = i + 1;
      const st = monthStatus(lec, m);
      const on = m === state.activeMonth;
      return `<button type="button" class="v2-m ${on ? 'on' : ''}" role="tab" aria-selected="${on}" data-action="select-month" data-month="${m}" aria-label="${m} 月${st === 'done' ? '，已回報' : st === 'part' ? '，部分回報' : ''}"><b>${m}</b><small>月</small><i class="${st}"></i></button>`;
    }).join('');
    return `
      <div class="v2-mstrip-wrap">
        <div class="v2-mstrip" role="tablist" aria-label="選擇月份">${pills}</div>
        <div class="v2-mlegend" aria-hidden="true">
          <span><i style="background:#7C8B74"></i>已回報</span><span><i style="background:#B8902F"></i>部分</span><span><i style="background:#D9D4C8"></i>未回報</span>
        </div>
      </div>`;
  }

  function renderMonthly(lec) {
    const goals = lec.goals || [];
    if (!goals.length) {
      return `
        <div class="v2-card v2-empty">
          <div>尚未建立任何愿力目標與關鍵成果。</div>
          <button type="button" class="v2-btn v2-btn-primary" data-action="go-tab" data-tab="new">${icon('plus')} 新增目標</button>
        </div>`;
    }
    if (state.activeGoalIndex >= goals.length) state.activeGoalIndex = 0;
    const cur = goals[state.activeGoalIndex];
    const st = computeGoalStats(cur);
    const krs = cur.krs || [];
    const reported = krs.filter((kr) => hasVal(kr, state.activeMonth)).length;
    const tabs = goals.map((g, i) => `
      <button type="button" class="v2-gtab ${i === state.activeGoalIndex ? 'on' : ''}" aria-pressed="${i === state.activeGoalIndex}" data-action="select-goal-tab" data-idx="${i}">
        <span style="font-weight:700;">${String(i + 1).padStart(2, '0')}</span><span>${esc(g.title)}</span>
      </button>`).join('');
    return `
      ${renderMonthStrip(lec)}
      <div class="v2-gtabs">${tabs}<button type="button" class="v2-gtab add" data-action="go-tab" data-tab="new">${icon('plus')}新增</button></div>
      <section class="v2-gsum">
        <div style="min-width:0;">
          <div class="v2-label">目標 ${state.activeGoalIndex + 1} / ${goals.length} · ${state.activeMonth} 月已回報 ${reported} / ${krs.length} 項</div>
          <h2>${esc(cur.title)}</h2>
        </div>
        <div class="v2-gsum-r"><b>${st.rate}%</b><span>★ ${st.stars.toFixed(1)}</span></div>
      </section>
      <div class="v2-krs">${krs.map((kr) => renderKr(cur, kr)).join('')}</div>
    `;
  }

  /* ---------------- elder mode: one item at a time ---------------- */
  function elderControl(goalId, kr) {
    const m = state.activeMonth;
    const mv = kr.monthlyValues || {};
    const cur = hasVal(kr, m) ? Number(mv[m]) : null;
    const da = dataAttrs(goalId, kr);
    if (kr.type === 'COUNT') {
      const v = cur || 0;
      const unit = esc(kr.unitLabel || '次');
      return `
        <div class="v2-eld-q">這個月做了幾${unit}？</div>
        <div class="v2-eld-step">
          <button type="button" aria-label="減少一${unit}" data-action="set-kr-val" ${da} data-val="${Math.max(0, v - 1)}">−</button>
          <div class="v"><b>${v}</b><span>${unit}</span></div>
          <button type="button" class="plus" aria-label="增加一${unit}" data-action="set-kr-val" ${da} data-val="${v + 1}">+</button>
        </div>
        <div class="v2-eld-sum"><span>全年累計</span><b>${countSum(kr)} / ${esc(kr.targetValue)} ${unit}</b></div>`;
    }
    if (kr.type === 'PERIODIC') {
      const o = (val, label) => `<button type="button" class="${cur === val ? 'on' : ''}" aria-pressed="${cur === val}" data-action="set-kr-val" ${da} data-val="${val}">${label}</button>`;
      return `<div class="v2-eld-q">這個月有做到嗎？</div><div class="v2-eld-opts">${o(100, '有，做到了')}${o(50, '做了一部分')}${o(0, '這個月沒做')}</div>`;
    }
    if (kr.type === 'MILESTONE') {
      const steps = stepsOf(kr);
      let latest = 0;
      for (let i = 1; i <= 12; i++) if (hasVal(kr, i)) latest = Math.max(latest, Number(mv[i]));
      return `<div class="v2-eld-q">目前完成到哪個階段？</div>
        <div class="v2-eld-opts">${steps.map((s, i) => `<button type="button" class="${latest === i + 1 ? 'on' : ''}" data-action="set-kr-val" ${da} data-val="${i + 1}">${i + 1}. ${esc(s)}</button>`).join('')}</div>`;
    }
    if (kr.type === 'QUALITATIVE') {
      return `<div class="v2-eld-q">給自己打幾分？（1 還在摸索，5 得心應手）</div>
        <div class="v2-eld-opts row">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="${cur === n ? 'on' : ''}" aria-pressed="${cur === n}" data-action="set-kr-val" ${da} data-val="${n}">${n}</button>`).join('')}</div>`;
    }
    const v = cur !== null ? cur : computeKrProgress(kr, 12);
    return `<div class="v2-eld-q">目前完成多少？</div>
      <div class="v2-eld-opts row">${[0, 25, 50, 75, 100].map((n) => `<button type="button" class="${v === n ? 'on' : ''}" data-action="set-kr-val" ${da} data-val="${n}" style="font-size:18px;">${n}%</button>`).join('')}</div>`;
  }

  function renderElderMonthly(lec) {
    const list = allKrs(lec);
    if (!list.length) return renderMonthly(lec);
    const m = state.activeMonth;
    if (state.elderStep > list.length) state.elderStep = list.length;
    const head = `
      <div class="v2-eld-top">
        <button type="button" aria-label="上個月" data-action="elder-month" data-delta="-1" ${m <= 1 ? 'disabled' : ''}>${icon('left', '')}</button>
        <div class="v2-eld-month"><b>${m} 月回報</b><span>${isSynced() ? '已自動儲存' : '已存在這支手機'}</span></div>
        <button type="button" aria-label="下個月" data-action="elder-month" data-delta="1" ${m >= 12 ? 'disabled' : ''}>${icon('right', '')}</button>
      </div>`;
    if (state.elderStep === list.length) {
      const pend = list.filter(({ kr }) => !hasVal(kr, m)).length;
      return `${head}
        <div class="v2-eld-card" style="text-align:center;align-items:center;">
          <h2>${pend ? `還有 ${pend} 項沒填` : `${m} 月都回報完了`}</h2>
          <div class="v2-eld-q">${pend ? '可以按「從頭再看一次」補填。' : '感恩您的用心，下個月再來記錄。'}</div>
        </div>
        <button type="button" class="v2-eld-btn" data-action="elder-restart">從頭再看一次</button>
        <button type="button" class="v2-eld-next" data-action="go-tab" data-tab="overview">回到總覽</button>`;
    }
    const { goal, kr } = list[state.elderStep];
    const bars = list.map((x, i) => `<i class="${i === state.elderStep ? 'cur' : (hasVal(x.kr, m) ? 'on' : '')}"></i>`).join('');
    const refText = (kr.reflections && kr.reflections[m]) || '';
    return `${head}
      <div class="v2-eld-prog"><span>第 <strong>${state.elderStep + 1}</strong> 項，共 ${list.length} 項</span><span class="bars" aria-hidden="true">${bars}</span></div>
      <article class="v2-eld-card">
        <div>
          <div style="font-size:16px;color:var(--v-ink-2);">目標：${esc(goal.title)}</div>
          <h2>${esc(kr.title)}</h2>
        </div>
        ${elderControl(goal.id, kr)}
      </article>
      <button type="button" class="v2-eld-btn" data-action="voice-reflection" ${dataAttrs(goal.id, kr)}>${icon('mic', '')} ${refText ? '重新用說的寫心得' : '用說的寫心得'}</button>
      ${refText ? `<div class="v2-card" style="font-size:17px;line-height:1.7;">心得：${esc(refText)}</div>` : ''}
      <div style="display:flex;gap:10px;">
        ${state.elderStep > 0 ? `<button type="button" class="v2-eld-btn" style="width:auto;padding:0 20px;" data-action="elder-prev">上一項</button>` : ''}
        <button type="button" class="v2-eld-next" data-action="elder-next">${state.elderStep === list.length - 1 ? '完成' : '下一項'} ${icon('right', '')}</button>
      </div>`;
  }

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
        <h1 class="v2-h2" style="font-size:20px;">新增關鍵成果</h1>
        <fieldset>
          <legend>1　放在哪個愿力目標底下</legend>
          ${goalRadios}
          <label class="v2-radio"><input type="radio" name="mGoal" value="NEW" ${goals.length ? '' : 'checked'}><span class="dot"></span>＋ 建立新的愿力目標</label>
          <input id="mNewGoalInput" class="v2-input ${goals.length ? 'hidden' : ''}" type="text" aria-label="新的愿力目標名稱" placeholder="例：對道義問題能夠思考" />
        </fieldset>

        <div style="display:flex;flex-direction:column;gap:8px;">
          <label class="v2-q" for="mKrTitle">2　關鍵成果（要做到什麼）</label>
          <input id="mKrTitle" class="v2-input" type="text" placeholder="例如：讀一貫道疑問解答" />
        </div>

        <fieldset>
          <legend>3　怎麼衡量進度</legend>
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

        <div style="display:flex;flex-direction:column;gap:8px;">
          <label class="v2-q" for="mKrAction">4　實際做法<small>選填</small></label>
          <textarea id="mKrAction" class="v2-input" rows="2" placeholder="例：每週讀一篇，寫下看法與心得"></textarea>
          <label class="v2-q" for="mKrReason" style="margin-top:6px;">5　原因與考量<small>選填</small></label>
          <textarea id="mKrReason" class="v2-input" rows="2" placeholder="例：從已有的文本開始練習"></textarea>
        </div>
        <div id="mNewError" class="hidden" role="alert" style="padding:10px 12px;border-radius:12px;background:#F6ECEC;color:#8F3F22;font-size:14px;font-weight:600;line-height:1.5;"></div>
        <div class="v2-actionbar no-print">
          <div class="v2-actionbar-in">
            <button type="button" class="v2-btn v2-btn-line" data-action="go-tab" data-tab="overview">取消</button>
            <button type="button" class="v2-btn v2-btn-primary" style="flex:1;" data-action="submit-new-kr">確認新增</button>
          </div>
        </div>
      </form>`;
  }

  /* ---------------- print ---------------- */
  function renderPrint(lec) {
    const lay = state.printLayout;
    return `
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
    document.body.classList.toggle('v2-elder', state.elderMode);
    document.body.classList.remove('elder-mode');
    const lec = getMyLecturer();
    if (!lec) {
      const pb = pendingBind();
      if (pb) {
        root.innerHTML = renderBindWaiting(pb);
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
      showToast(mineToo ? '您已完成綁定' : `這個 LINE 已綁定「${lec.name}」，要換人請洽單位負責人`);
    }
    if (state.elderMode && (state.tab === 'new' || state.tab === 'print')) state.tab = 'overview';

    let body = '';
    if (state.tab === 'overview') body = renderOverview(lec);
    else if (state.tab === 'monthly') body = state.elderMode ? renderElderMonthly(lec) : renderMonthly(lec);
    else if (state.tab === 'new') body = renderNew(lec);
    else if (state.tab === 'print') body = renderPrint(lec);

    const notice = ['overview', 'monthly'].includes(state.tab) ? (renderLocalNotice() + (state.cloudUid ? renderLocalCard(lec) : '')).trim() : '';
    root.innerHTML = `
      <div class="v2 v2-shell">
        ${renderTop(lec)}
        <main class="v2-main">${notice && state.tab === 'monthly' ? `<div style="display:grid;gap:14px;padding-bottom:16px;">${notice}</div>` : notice}${body}</main>
        ${state.tab === 'new' ? '' : renderNav(lec)}
      </div>`;
    bindEvents();
    if (state.tab === 'print') fitPreview();
    const strip = root.querySelector('.v2-mstrip');
    const onM = strip && strip.querySelector('.v2-m.on');
    if (onM) strip.scrollLeft = Math.max(0, onM.offsetLeft - strip.clientWidth / 2 + onM.clientWidth / 2);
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
        refuse(`${m} 月已於 ${dl.getMonth() + 1}/${dl.getDate()} 截止，需要修改請洽單位負責人`);
        return;
      }
      if (policy === 'reason') {
        state.lateReason = state.lateReason || {};
        let reason = state.lateReason[m];
        if (!reason) {
          reason = (global.prompt(`${m} 月的回報已於 ${dl.getMonth() + 1}/${dl.getDate()} 截止。\n請簡單寫下補登或修改的原因（單位負責人會看到）：`) || '').trim();
          if (!reason) { refuse(keepText ? '沒有填原因，心得未儲存（文字先保留）' : '沒有填原因，這次修改未儲存'); return; }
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
    const notes = { PERCENT: '不需其他設定。每月回報時拖動滑桿調整進度即可。', QUALITATIVE: '不需其他設定。每月回報時點選 1～5 分，並可寫下心得。' };
    const t = document.getElementById('mSetupTitle');
    if (t) t.textContent = titles[type] || '';
    document.querySelectorAll('[data-setup]').forEach((el) => {
      const k = el.dataset.setup;
      const show = k === type || (k === 'SIMPLE' && (type === 'PERCENT' || type === 'QUALITATIVE'));
      el.classList.toggle('hidden', !show);
    });
    const note = document.getElementById('mSimpleNote');
    if (note) note.textContent = notes[type] || '';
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
    state.tab = 'monthly';
    saveMine(lec);
    render();
    global.scrollTo({ top: 0, behavior: 'smooth' });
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
        if (state.cloudUid && !global.VowStore.isLecturersLoaded()) { showToast('正在讀取雲端資料，請稍候幾秒再按一次'); return; }
        const found = global.VowEngine.findByBindCode(global.VowStore.getLecturers(), code);
        if (!found) {
          showToast('找不到此綁定碼，請確認後再試');
          return;
        }
        if (state.cloudUid) { setBind(code); render(); return; } // 先看姓名、單位再送出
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
        const newId = 'L_' + (global.VowStore.newId ? global.VowStore.newId() : Date.now().toString(36));
        const newLec = {
          id: newId,
          name,
          unit: document.getElementById('selfUnit').value,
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
        submitNewKr();
      };
    }

    root.querySelectorAll('input[data-action="range-kr"]').forEach((inp) => {
      inp.oninput = (e) => {
        const out = inp.closest('.v2-range') && inp.closest('.v2-range').querySelector('[data-range-out]');
        if (out) out.textContent = `${e.target.value}%`;
      };
      inp.onchange = (e) => {
        const val = Number(e.target.value);
        mutateKr(inp.dataset.goal, inp.dataset.kr, (kr) => {
          if (!kr.monthlyValues) kr.monthlyValues = {};
          kr.monthlyValues[state.activeMonth] = val;
        }, `已更新 ${state.activeMonth} 月進度 ${val}%`);
      };
    });

    root.querySelectorAll('select[data-action="set-periodic-duration"]').forEach((s) => {
      s.onchange = (e) => {
        const dur = Math.min(12, Math.max(3, Number(e.target.value)));
        mutateKr(s.dataset.goal, s.dataset.kr, (kr) => {
          kr.durationMonths = dur;
          kr.targetValue = dur;
        }, `期限已設為 ${dur} 個月`);
      };
    });

    root.querySelectorAll('[data-action="reflection-input"]').forEach((inp) => {
      inp.onchange = (e) => {
        const txt = e.target.value;
        const saved = mutateKr(inp.dataset.goal, inp.dataset.kr, (kr) => {
          if (!kr.reflections) kr.reflections = {};
          kr.reflections[state.activeMonth] = txt;
        }, `已儲存 ${state.activeMonth} 月心得`, true);
        if (!saved) return;
        inp.defaultValue = txt; // 已存檔，不再算草稿
        const btn = inp.closest('.v2-kr') && inp.closest('.v2-kr').querySelector('[data-action="toggle-reflection"]');
        if (btn) {
          btn.classList.toggle('has', Boolean(txt));
          btn.innerHTML = `${icon('chat')} ${txt ? '已寫心得' : '寫心得'}`;
        }
      };
    });

    root.onkeydown = (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.v2-goal[data-action]')) {
        e.preventDefault();
        e.target.click();
      }
    };

    root.onclick = (e) => {
      // 點「⋯」選單或「做法與考量」只開合，不觸發外層卡片
      const summary = e.target.closest('summary');
      if (summary) return;
      const btn = e.target.closest('[data-action]');
      if (btn && btn.dataset.action === 'cancel-bind') {
        const pb = pendingBind();
        if (pb) global.VowStore.set(`bindRequests/${pb.lec.id}/${state.cloudUid}`, null);
        render();
        return;
      }
      if (!btn) return;
      if (btn.tagName === 'INPUT' || btn.tagName === 'SELECT' || btn.tagName === 'TEXTAREA') return;
      const action = btn.dataset.action;

      if (action === 'line-login') {
        global.VowStore.markLoginTry(); // 由 <a href> 直接前往，不用 JS 轉址
      } else if (action === 'bind-no') {
        setBind('');
        render();
      } else if (action === 'bind-yes') {
        const found = global.VowEngine.findByBindCode(global.VowStore.getLecturers(), state.bindCode);
        if (!found || found.lineUid || btn.disabled) { render(); return; }
        btn.disabled = true;
        // 由單位負責人在管理端確認後才生效
        global.VowStore.set(`bindRequests/${found.id}/${state.cloudUid}`, { name: global.VowStore.getLineName() || '', at: Date.now() }).then((r) => {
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
      } else if (action === 'submit-new-kr') {
        submitNewKr();
      } else if (action === 'go-tab') {
        state.tab = btn.dataset.tab;
        if (state.tab === 'monthly') state.elderStep = 0;
        render();
        global.scrollTo({ top: 0 });
      } else if (action === 'go-report-now') {
        state.activeMonth = NOW_M;
        state.tab = 'monthly';
        const lec = getMyLecturer();
        if (lec) {
          const list = allKrs(lec);
          const firstPending = list.findIndex(({ kr }) => !hasVal(kr, NOW_M));
          state.elderStep = Math.max(0, firstPending);
          if (firstPending >= 0) {
            const gi = (lec.goals || []).indexOf(list[firstPending].goal);
            if (gi >= 0) state.activeGoalIndex = gi;
          }
        }
        render();
        global.scrollTo({ top: 0 });
      } else if (action === 'select-goal-tab') {
        state.activeGoalIndex = Number(btn.dataset.idx);
        render();
      } else if (action === 'open-goal-monthly') {
        state.activeGoalIndex = Number(btn.dataset.idx);
        state.tab = 'monthly';
        state.elderStep = 0;
        render();
        global.scrollTo({ top: 0 });
      } else if (action === 'delete-goal') {
        e.stopPropagation();
        const lec = getMyLecturer();
        if (!lec || !Array.isArray(lec.goals)) return;
        const gId = btn.dataset.id;
        const target = lec.goals.find((g) => g.id === gId);
        if (!target) return;
        if (!global.confirm(`確定要刪除目標「${target.title}」嗎？底下的小目標也會一起刪除。`)) return;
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
        if (!global.confirm(`確定要刪除小目標「${kr.title}」嗎？`)) return;
        goal.krs = goal.krs.filter((k) => k.id !== btn.dataset.kr);
        if (goal.krs.length === 0) {
          lec.goals = lec.goals.filter((g) => g.id !== goal.id);
          if (state.activeGoalIndex >= lec.goals.length) state.activeGoalIndex = Math.max(0, lec.goals.length - 1);
        }
        saveMine(lec);
        render();
        showToast('已刪除小目標');
      } else if (action === 'select-month') {
        state.activeMonth = Number(btn.dataset.month);
        render();
      } else if (action === 'toggle-reflection') {
        const krId = btn.dataset.kr;
        state.openReflectionIds[krId] = !state.openReflectionIds[krId];
        render();
        if (state.openReflectionIds[krId]) {
          const ta = document.getElementById(`ref_${krId}`);
          if (ta) ta.focus();
        }
      } else if (action === 'set-kr-val') {
        const val = Number(btn.dataset.val);
        mutateKr(btn.dataset.goal, btn.dataset.kr, (kr) => {
          if (!kr.monthlyValues) kr.monthlyValues = {};
          kr.monthlyValues[state.activeMonth] = val;
        }, `已記錄 ${state.activeMonth} 月進度`);
      } else if (action === 'elder-next') {
        state.elderStep += 1;
        render();
        global.scrollTo({ top: 0 });
      } else if (action === 'elder-prev') {
        state.elderStep = Math.max(0, state.elderStep - 1);
        render();
        global.scrollTo({ top: 0 });
      } else if (action === 'elder-restart') {
        state.elderStep = 0;
        render();
      } else if (action === 'elder-month') {
        state.activeMonth = Math.min(12, Math.max(1, state.activeMonth + Number(btn.dataset.delta)));
        state.elderStep = 0;
        render();
      } else if (action === 'voice-reflection') {
        const SpeechRec = global.SpeechRecognition || global.webkitSpeechRecognition;
        if (SpeechRec) {
          const rec = new SpeechRec();
          rec.lang = 'zh-TW';
          rec.onresult = (ev) => {
            const spoken = ev.results[0][0].transcript;
            mutateKr(btn.dataset.goal, btn.dataset.kr, (kr) => {
              if (!kr.reflections) kr.reflections = {};
              kr.reflections[state.activeMonth] = spoken;
            }, '語音已轉成文字並儲存');
          };
          rec.start();
          showToast('請開始說話…');
        } else {
          showToast('這個瀏覽器不支援語音輸入，請改用鍵盤');
        }
      } else if (action === 'edit-vision') {
        const lec = getMyLecturer();
        const next = global.prompt('修改年度核心精進愿景：', lec.coreVision);
        if (next && next.trim()) {
          lec.coreVision = next.trim();
          saveMine(lec);
          render();
          showToast('已更新核心精進愿景');
        }
      } else if (action === 'toggle-elder') {
        state.elderMode = !state.elderMode;
        localStorage.setItem(ELDER_KEY, state.elderMode ? '1' : '0');
        state.elderStep = 0;
        render();
        global.scrollTo({ top: 0 });
      } else if (action === 'switch-identity') {
        if (!global.confirm('要切換成別的講師身分嗎？目前的資料仍會保留。')) return;
        localStorage.removeItem(MY_ID_KEY);
        state.myId = '';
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
    const notes = lec ? Object.values(global.VowStore.get(`reviews/${lec.unit}`) || {}).map((r) => r && r.notes && r.notes[lec.id]) : null;
    return JSON.stringify([lec, st, pb && pb.req, notes, global.VowStore.isLecturersLoaded() && Object.keys(localOnly())]);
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
    render();
  }

  // 從 LINE 登入頁按「返回」時，瀏覽器可能直接還原舊畫面，需重畫才會出現替代登入方式
  global.addEventListener('pageshow', (e) => {
    if (e.persisted && !state.cloudUid && !hasDraft()) render();
  });

  global.addEventListener('DOMContentLoaded', boot);
})(window);
