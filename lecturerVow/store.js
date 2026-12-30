/* 講師愿力表系統 — 資料持久層（localStorage 試用模式 + Firebase Realtime Database + LINE Login / Push）
 *
 * 節點（皆在團隊的資料位置之下，例如 vow2026/；見 teams.js）：
 *   lecturers/{id}            講師與目標、月度進度
 *   settings                  後台參數（單位、星級門檻、期程、文案…）
 *   admins/{uid}              管理帳號 { name, lineName, role, units:{單位:true}, status }
 *   invites/{code}            管理帳號邀請
 *   bindRequests/{lecId}/{uid} 講師 LINE 綁定申請（待審核）
 *   reviews/{unit}/{month}    單位檢閱 { seen:{lecId}, notes:{lecId}, signedBy, signedAt }
 *   audit/{id}                操作紀錄
 *   printLogs/{id}            列印紀錄
 *   reminderRules/{id}        LINE 提醒排程規則（Worker 依此發送）
 *   reminderLogs/{id}         LINE 提醒發送紀錄
 */
(function (global) {
  'use strict';

  const TEAM = global.VowTeam;
  const STORAGE_KEY = TEAM.key('lecturer_vow_pwa_v1');
  const NODES_KEY = TEAM.key('lecturer_vow_nodes_v1');
  const NAME_KEY = 'lecturer_vow_line_name';
  const LOGIN_TRY_KEY = 'lecturer_vow_line_login_try';
  const LOGIN_TRY_TTL = 30 * 60 * 1000;
  const cfg = global.VOW_CONFIG || {};
  const rootPath = cfg.root || 'vow2026';
  const NODE_NAMES = ['settings', 'admins', 'invites', 'bindRequests', 'reviews', 'audit', 'printLogs', 'reminderRules', 'reminderLogs'];

  let lecturers = [];
  let lecturersLoaded = false;
  let settingsLoaded = false;
  let readAll = false; // 管理端讀整份名冊；講師端只讀自己的
  let myBind = null; // 自己送出、待審核的綁定申請 { lec: {id, name, unit}, req }
  let bindChecked = false;
  let offBind = null;
  let notesKey = '';
  let offNotes = [];
  let flushLecturers = null; // 有尚未套用的雲端名單時，立即套用
  let nodes = {};
  let fbApp = null;
  let fbDb = null;
  let fbAuth = null;
  let currentUid = null;
  let lineLoginError = '';
  let inLiff = false; // 已在 LIFF 裡：再開 LIFF 網址也沒用，登入失敗要改走網頁登入
  let currentLineName = localStorage.getItem(NAME_KEY) || '';
  let mode = 'local';
  let onDataChangeCb = null;
  let notifyTimer = null;

  function clone(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function cloneDefaults() {
    return clone(global.VowEngine.DEFAULT_LECTURERS);
  }

  function defaultNodes() {
    return {
      settings: null,
      admins: {},
      invites: {},
      bindRequests: {},
      reviews: {},
      audit: {},
      printLogs: {},
      reminderRules: {
        r1: { name: '每月提醒未回報', day: 25, hour: 19, target: 'pending', kind: 'reminder', active: true },
        r2: { name: '截止前一天提醒', day: 'deadline-1', hour: 19, target: 'pending', kind: 'reminder', active: true },
        r3: { name: '每季星級卡', day: 'quarter', hour: 9, target: 'all', kind: 'stars', active: false }
      },
      reminderLogs: {},
      unitMeta: {}
    };
  }

  function loadLocal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      lecturers = raw ? JSON.parse(raw) : cloneDefaults();
    } catch {
      lecturers = cloneDefaults();
    }
    lecturers = lecturers.map(normalizeLecturer);
    try {
      const rawN = localStorage.getItem(NODES_KEY);
      nodes = { ...defaultNodes(), ...(rawN ? JSON.parse(rawN) : {}) };
    } catch {
      nodes = defaultNodes();
    }
    global.VowEngine.setSettings(nodes.settings);
    return lecturers;
  }

  function saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(lecturers));
      localStorage.setItem(NODES_KEY, JSON.stringify(nodes));
    } catch {
      // Ignore quota errors
    }
  }

  function notify() {
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      if (typeof onDataChangeCb === 'function') onDataChangeCb(lecturers);
    }, 30);
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function waitForAuth() {
    return new Promise((resolve) => {
      const off = fbAuth.onAuthStateChanged((u) => {
        off();
        resolve(u);
      });
    });
  }

  /**
   * @param {Function} onChange 資料變更時呼叫
   * @param {{nodes?: string[], all?: boolean}} opts nodes：要即時同步的節點；all：讀整份名冊（管理端）
   */
  async function initCloudIfConfigured(onChange, opts) {
    onDataChangeCb = onChange;
    loadLocal();
    const wanted = (opts && opts.nodes) || ['settings'];
    readAll = Boolean(opts && opts.all);
    if (!cfg.firebase || !cfg.firebase.apiKey) {
      mode = 'local';
      return { mode, uid: null };
    }

    try {
      if (!global.firebase) {
        await loadScript('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
        await loadScript('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js');
        await loadScript('https://www.gstatic.com/firebasejs/10.14.1/firebase-database-compat.js');
      }
      fbApp = global.firebase.apps.length ? global.firebase.app() : global.firebase.initializeApp(cfg.firebase);
      fbAuth = global.firebase.auth();
      fbDb = global.firebase.database();
      mode = 'firebase';

      // 若網址帶有 LINE Login OAuth 回傳的 code，向 Worker 交換 Firebase Custom Token
      const params = new URLSearchParams(global.location.search);
      const code = params.get('code');
      if (!code && params.get('error') && params.get('state')) {
        lineLoginError = params.get('error') === 'access_denied' ? '您在 LINE 取消了授權，尚未登入。' : 'LINE 沒有完成登入，請再試一次。';
        global.history.replaceState({}, '', global.location.origin + global.location.pathname);
      }
      if (code && cfg.lineWorkerUrl) {
        const cleanRedirect = global.location.origin + global.location.pathname;
        global.history.replaceState({}, '', cleanRedirect);
        try {
          const res = await fetch(`${cfg.lineWorkerUrl.replace(/\/$/, '')}/auth/line`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, redirectUri: cleanRedirect })
          });
          const data = await res.json();
          if (data.token) {
            await fbAuth.signInWithCustomToken(data.token);
            if (data.name) {
              currentLineName = data.name;
              localStorage.setItem(NAME_KEY, data.name);
            }
          } else {
            lineLoginError = 'LINE 已授權，但系統登入沒有完成，請再試一次。';
          }
        } catch {
          // 登入失敗時維持未登入，由登入畫面顯示原因
          lineLoginError = '連線不穩，登入沒有完成，請再試一次。';
        }
      }

      // 重新整理後 Firebase 需要一點時間還原登入狀態
      let user = fbAuth.currentUser || await waitForAuth();

      // 從 LIFF 開啟時自動登入。帶 liff.state 時就算已登入也要 init，由 SDK 還原 ?tab=、?bind=
      // 只用在講師端：LIFF 的 Endpoint 是 pwa.html
      const viaLiff = /\bLine\//i.test(global.navigator.userAgent) || params.has('liff.state');
      if (cfg.liffId && cfg.lineWorkerUrl && /pwa\.html$/.test(global.location.pathname) && viaLiff && (!user || params.has('liff.state'))) {
        try {
          await loadScript('https://static.line-scdn.net/liff/edge/2/sdk.js');
          await global.liff.init({ liffId: cfg.liffId });
          inLiff = Boolean(global.liff.isInClient && global.liff.isInClient());
          const idToken = !user && global.liff.isLoggedIn() ? global.liff.getIDToken() : '';
          if (idToken) {
            const res = await fetch(`${cfg.lineWorkerUrl.replace(/\/$/, '')}/auth/line`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ idToken })
            });
            const data = await res.json();
            if (data.token) {
              await fbAuth.signInWithCustomToken(data.token);
              user = fbAuth.currentUser;
              if (data.name) {
                currentLineName = data.name;
                localStorage.setItem(NAME_KEY, data.name);
              }
            }
          }
          if (!user && inLiff) lineLoginError = '自動登入沒有完成。請關閉這個頁面，再從官方帳號重新打開。';
        } catch {
          // LIFF 打不開時，退回一般網頁登入
          if (!user && inLiff) lineLoginError = '自動登入沒有完成。請關閉這個頁面，再從官方帳號重新打開。';
        }
      }

      // settings 對所有人公開，先同步
      subscribeNode('settings');
      if (user) {
        currentUid = user.uid;
        // 用 Google 登入時沒有 LINE 名稱，改用 Google 的名字
        if (!currentLineName && user.displayName && (user.providerData || []).some((x) => x.providerId === 'google.com')) currentLineName = user.displayName;
        lineLoginError = '';
        clearLoginTry();
        if (!readAll) { nodes.reviews = {}; nodes.bindRequests = {}; } // 舊版在手機留過別人的資料，清掉
        subscribeCloudLecturers();
        wanted.filter((n) => n !== 'settings').forEach(subscribeNode);
      }
      return { mode, uid: currentUid };
    } catch {
      mode = 'local-fallback';
      return { mode, uid: null };
    }
  }

  function normalizeLecturer(lec) {
    if (!lec || typeof lec !== 'object') return lec;
    if (!Array.isArray(lec.goals)) lec.goals = lec.goals && typeof lec.goals === 'object' ? Object.values(lec.goals) : [];
    lec.goals.forEach((g) => {
      if (!Array.isArray(g.krs)) g.krs = g.krs && typeof g.krs === 'object' ? Object.values(g.krs) : [];
    });
    if (!lec.status) lec.status = 'active';
    return lec;
  }

  /* 多人同時存檔時，每筆都整份解析＋寫 localStorage 會讓手機卡住，
   * 所以合併成最多每 LECTURERS_THROTTLE_MS 處理一次，且只處理最新一份。
   * 自己存檔時 Firebase 會同步送來含自己修改的快照，不會被舊資料蓋回去。 */
  const LECTURERS_THROTTLE_MS = 1000;
  function subscribeCloudLecturers() {
    if (!fbDb) return;
    let latest = null;
    let timer = null;
    let lastAt = 0;
    const apply = () => {
      clearTimeout(timer);
      timer = null;
      flushLecturers = null;
      const val = latest.val();
      lecturersLoaded = true;
      lecturers = val && typeof val === 'object' ? Object.values(val).map(normalizeLecturer) : [];
      if (!readAll) syncMine();
      saveLocal();
      notify();
      lastAt = Date.now();
    };
    // 規則只讓講師用「lineUid 等於自己」查詢，讀不到別人的
    const all = fbDb.ref(`${rootPath}/lecturers`);
    (readAll ? all : all.orderByChild('lineUid').equalTo(currentUid)).on('value', (snap) => {
      latest = snap;
      if (timer) return;
      const wait = Math.min(LECTURERS_THROTTLE_MS, Math.max(0, lastAt + LECTURERS_THROTTLE_MS - Date.now()));
      if (!lecturersLoaded || wait === 0) apply();
      else {
        timer = setTimeout(apply, wait);
        flushLecturers = apply;
      }
    }, () => {});
  }

  /** 講師端：找到自己的愿力表後，只訂閱給自己的勉勵；還沒有愿力表時，查有沒有待審核的綁定 */
  function syncMine() {
    const lec = lecturers.find((l) => l.lineUid === currentUid);
    const key = lec ? `${lec.unit}/${lec.id}` : '';
    if (key !== notesKey) {
      notesKey = key;
      offNotes.forEach((f) => f());
      offNotes = [];
      nodes.reviews = {};
      for (let m = 1; lec && m <= 12; m++) {
        const parts = ['reviews', lec.unit, String(m), 'notes', lec.id];
        const ref = fbDb.ref(`${rootPath}/${parts.join('/')}`);
        ref.on('value', (snap) => { setIn(nodes, parts, snap.val()); saveLocal(); notify(); }, () => {});
        offNotes.push(() => ref.off());
      }
    }
    if (lec) { myBind = null; return; }
    if (bindChecked) return;
    bindChecked = true;
    callWorker('/bind/status', {}).then((r) => { if (r.ok && r.data.pending && !myBind) watchBind(r.data.pending); });
  }
  function watchBind(lec) {
    if (offBind) offBind();
    const ref = fbDb.ref(`${rootPath}/bindRequests/${lec.id}/${currentUid}`);
    ref.on('value', (snap) => { myBind = snap.val() ? { lec, req: snap.val() } : null; notify(); }, () => {});
    offBind = () => ref.off();
  }
  function getMyBind() {
    return myBind;
  }
  async function submitBind(lec) {
    const r = await set(`bindRequests/${lec.id}/${currentUid}`, { name: currentLineName || '', at: Date.now() });
    if (r.ok) watchBind(lec);
    return r;
  }
  async function cancelBind() {
    if (!myBind) return { ok: true };
    const r = await set(`bindRequests/${myBind.lec.id}/${currentUid}`, null);
    if (r.ok) myBind = null;
    return r;
  }
  /** 用綁定碼找講師，只拿得到姓名和單位。回傳 { found } 或 { error: true } */
  async function lookupBind(code) {
    if (!(fbAuth && fbAuth.currentUser)) return { found: global.VowEngine.findByBindCode(lecturers, code) };
    const r = await callWorker('/bind/lookup', { code });
    return r.ok ? { found: r.data.found || null } : { error: true };
  }

  /** 呼叫後端，附上登入憑證與目前團隊 */
  async function callWorker(path, body) {
    if (!cfg.lineWorkerUrl) return { ok: false, msg: '還沒設定後端網址' };
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (fbAuth && fbAuth.currentUser) headers.Authorization = `Bearer ${await fbAuth.currentUser.getIdToken()}`;
      const res = await fetch(`${cfg.lineWorkerUrl.replace(/\/$/, '')}${path}`, { method: 'POST', headers, body: JSON.stringify({ team: TEAM.current.id, ...body }) });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, data, msg: data.error || '' };
    } catch {
      return { ok: false, msg: '連線不穩，請再試一次' };
    }
  }

  /** 這個帳號在哪些團隊有資料：kind 為 lecturers（愿力表）或 admins（管理帳號） */
  async function myTeams(kind) {
    if (!fbDb || !currentUid) return [];
    const hits = await Promise.all(TEAM.list.map(async (t) => {
      try {
        const ref = kind === 'admins' ? fbDb.ref(`${t.root}/admins/${currentUid}`) : fbDb.ref(`${t.root}/lecturers`).orderByChild('lineUid').equalTo(currentUid);
        const val = (await ref.once('value')).val();
        return val && (kind !== 'admins' || val.status === 'active') ? { team: t, role: val.role } : null;
      } catch {
        return null;
      }
    }));
    return hits.filter(Boolean);
  }

  // 使用者一操作就先套用最新名單（capture 階段，早於畫面的事件處理），
  // 避免用最多 1 秒前的舊資料，蓋掉同帳號另一支手機剛存的修改
  ['click', 'change', 'submit'].forEach((type) => {
    document.addEventListener(type, () => { if (flushLecturers) flushLecturers(); }, true);
  });

  function subscribeNode(name) {
    if (!fbDb) return;
    fbDb.ref(`${rootPath}/${name}`).on('value', (snap) => {
      nodes[name] = snap.val() || (name === 'settings' ? null : {});
      if (name === 'settings') { settingsLoaded = true; global.VowEngine.setSettings(nodes.settings); }
      saveLocal();
      notify();
    }, () => {
      // 沒有讀取權限：保持空值
      if (name !== 'settings') nodes[name] = {};
    });
  }

  function getLecturers() {
    return lecturers;
  }

  /** 雲端講師名單是否已下載完成 */
  function isLecturersLoaded() {
    return lecturersLoaded;
  }

  /** 團隊的資料區還沒建立（雲端已回覆、但沒有任何參數） */
  function isTeamMissing() {
    return !TEAM.isHome && settingsLoaded && !nodes.settings;
  }

  function setLecturers(next) {
    lecturers = next;
    saveLocal();
  }

  async function saveLecturer(lec) {
    const clean = normalizeLecturer(clone(lec));
    const idx = lecturers.findIndex((item) => item.id === clean.id);
    if (idx >= 0) lecturers[idx] = clean;
    else lecturers.push(clean);
    saveLocal();

    if (fbDb && fbAuth && fbAuth.currentUser) {
      try {
        await fbDb.ref(`${rootPath}/lecturers/${clean.id}`).set(clean);
        return { ok: true };
      } catch (err) {
        console.error('Firebase save error:', err);
        return { ok: false, error: err };
      }
    }
    notify();
    return { ok: true, local: true };
  }

  /* ---------- 通用節點存取 ---------- */
  function splitPath(path) {
    return String(path).split('/').filter(Boolean);
  }
  function getIn(obj, parts) {
    return parts.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
  }
  function setIn(obj, parts, val) {
    let o = obj;
    parts.slice(0, -1).forEach((k) => {
      if (!o[k] || typeof o[k] !== 'object') o[k] = {};
      o = o[k];
    });
    const last = parts[parts.length - 1];
    if (val === null || val === undefined) delete o[last];
    else o[last] = val;
  }

  /** 讀取節點，例如 get('reviews/瑞周全真/11') */
  function get(path) {
    const parts = splitPath(path);
    return clone(getIn(nodes, parts));
  }

  /** 寫入節點；value 為 null 代表刪除 */
  async function set(path, value) {
    const parts = splitPath(path);
    setIn(nodes, parts, clone(value));
    if (parts[0] === 'settings') global.VowEngine.setSettings(nodes.settings);
    saveLocal();
    if (fbDb && fbAuth && fbAuth.currentUser) {
      try {
        await fbDb.ref(`${rootPath}/${parts.join('/')}`).set(value === undefined ? null : value);
        return { ok: true };
      } catch (err) {
        console.error('Firebase set error:', path, err);
        return { ok: false, error: err };
      }
    }
    notify();
    return { ok: true, local: true };
  }

  /** 一次寫入多個路徑（Firebase 為原子操作） */
  async function update(map) {
    Object.entries(map).forEach(([path, value]) => setIn(nodes, splitPath(path), clone(value)));
    if (Object.keys(map).some((p) => p.startsWith('settings'))) global.VowEngine.setSettings(nodes.settings);
    saveLocal();
    if (fbDb && fbAuth && fbAuth.currentUser) {
      try {
        const payload = {};
        Object.entries(map).forEach(([p, v]) => { payload[`${rootPath}/${splitPath(p).join('/')}`] = v === undefined ? null : v; });
        await fbDb.ref().update(payload);
        return { ok: true };
      } catch (err) {
        console.error('Firebase update error:', err);
        return { ok: false, error: err };
      }
    }
    notify();
    return { ok: true, local: true };
  }

  function newId() {
    if (fbDb) return fbDb.ref().push().key;
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  /** 新增一筆（id 自動產生） */
  async function push(path, value) {
    const id = newId();
    const res = await set(`${path}/${id}`, value);
    return { ...res, id };
  }

  function exportAll() {
    return { root: rootPath, exportedAt: new Date().toISOString(), lecturers: clone(lecturers), ...clone(nodes) };
  }

  function getUid() {
    return currentUid;
  }
  function getLineName() {
    return currentLineName;
  }
  function getMode() {
    return mode;
  }
  function getRoot() {
    return rootPath;
  }

  /* ---------------- Google 帳號 ----------------
   * 在電腦上不一定有 LINE：把 Google 帳號「綁」到原本 LINE 登入的同一個帳號（Firebase linkWithPopup），
   * 之後用 Google 登入就是同一個帳號，權限與講師資料都不用另外設定。
   * 需在 Firebase 主控台開啟 Google 登入，並把網站網域加入「已授權的網域」。 */
  function googleProvider() {
    const p = new global.firebase.auth.GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    return p;
  }
  function googleError(e) {
    const code = (e && e.code) || '';
    const map = {
      'auth/credential-already-in-use': '這個 Google 帳號已經單獨登入過，變成另一個帳號，不能再綁定。請換一個 Google 帳號，或請系統管理員協助。',
      'auth/provider-already-linked': '這個帳號已經綁定 Google 了。',
      'auth/popup-closed-by-user': '視窗關掉了，沒有完成。',
      'auth/cancelled-popup-request': '視窗關掉了，沒有完成。',
      'auth/unauthorized-domain': '這個網址還沒加入 Firebase 的「已授權的網域」，請系統管理員設定。',
      'auth/operation-not-allowed': 'Firebase 還沒開啟 Google 登入，請系統管理員設定。',
      'auth/network-request-failed': '網路不穩，請再試一次。',
      'auth/requires-recent-login': '請先登出再用 LINE 登入一次，然後馬上綁定。'
    };
    return map[code] || `Google 登入沒有完成${code ? `（${code}）` : ''}，請再試一次。`;
  }
  async function googleSignIn() {
    if (!fbAuth) return { ok: false, msg: '雲端還沒連上，請稍後再試。' };
    try {
      await fbAuth.signInWithPopup(googleProvider());
      return { ok: true };
    } catch (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) {
        await fbAuth.signInWithRedirect(googleProvider());
        return { ok: true, redirect: true };
      }
      return { ok: false, code: e && e.code, msg: googleError(e) };
    }
  }
  async function linkGoogle() {
    const u = fbAuth && fbAuth.currentUser;
    if (!u) return { ok: false, msg: '請先登入。' };
    try {
      await u.linkWithPopup(googleProvider());
      await u.reload();
      return { ok: true, email: googleEmail() };
    } catch (e) {
      return { ok: false, code: e && e.code, msg: googleError(e) };
    }
  }
  async function unlinkGoogle() {
    const u = fbAuth && fbAuth.currentUser;
    if (!u) return { ok: false, msg: '請先登入。' };
    try {
      await u.unlink('google.com');
      return { ok: true };
    } catch (e) {
      return { ok: false, code: e && e.code, msg: googleError(e) };
    }
  }
  /** 這個帳號綁定的 Google 信箱；沒綁定回傳空字串 */
  function googleEmail() {
    const u = fbAuth && fbAuth.currentUser;
    const g = u && (u.providerData || []).find((x) => x && x.providerId === 'google.com');
    return g ? (g.email || 'Google 帳號') : '';
  }
  /** 只用 Google 登入、沒有 LINE 的帳號（LINE 登入的帳號 uid 以 line: 開頭） */
  function isGoogleOnly() {
    const u = fbAuth && fbAuth.currentUser;
    return Boolean(u && !/^line:/i.test(u.uid) && googleEmail());
  }
  function hasGoogleLogin() {
    return Boolean(cfg.firebase && cfg.firebase.apiKey && cfg.googleLogin !== false);
  }

  async function signOut() {
    if (fbAuth) {
      try { await fbAuth.signOut(); } catch { /* ignore */ }
    }
    currentUid = null;
  }

  function liffUrl(query) {
    if (!cfg.liffId) return '';
    const q = new URLSearchParams({ ...(query || {}), ...(TEAM.chosen ? { team: TEAM.current.id } : {}) }).toString();
    return `https://liff.line.me/${encodeURIComponent(cfg.liffId)}${q ? `?${q}` : ''}`;
  }

  /**
   * LINE 登入網址。請放在 <a href> 讓使用者直接點：iOS 的 Universal Link 用 JS 轉址時，
   * 常常叫不出 LINE App，會停在「無法登入」的帳號密碼頁。
   * opts.disableAuto：關閉自動登入（自動登入失敗後重試用，否則會一直失敗）
   * opts.liff：手機改以 LIFF 網址在 LINE 內開啟（需設定 liffId）；opts.bind：一併帶過去的綁定碼
   */
  function lineLoginUrl(opts) {
    if (!cfg.lineChannelId) return '';
    const o = opts || {};
    const ua = global.navigator.userAgent;
    const isIOS = /iPhone|iPad|iPod/i.test(ua);
    // 「加入主畫面」的 App 跳去 LINE 就回不來，不能用 LIFF
    const standalone = global.navigator.standalone === true || (global.matchMedia && global.matchMedia('(display-mode: standalone)').matches);
    if (o.liff && cfg.liffId && !o.disableAuto && !inLiff && !standalone && (isIOS || /Android/i.test(ua))) {
      return liffUrl(o.bind ? { bind: o.bind } : null);
    }
    const redirectUri = encodeURIComponent(global.location.origin + global.location.pathname);
    const state = `${Math.random().toString(36).slice(2)}.${TEAM.current.id}.${TEAM.chosen ? 1 : 0}`; // 回來時才知道是哪個團隊
    // iPhone「加入主畫面」的 App 跳去 LINE 後只會回到 Safari，登不進來，所以一律關閉自動登入
    const noAuto = o.disableAuto || (isIOS && global.navigator.standalone === true);
    return `https://access.line.me/oauth2/v2.1/authorize?response_type=code&client_id=${encodeURIComponent(cfg.lineChannelId)}&redirect_uri=${redirectUri}&state=${state}&scope=profile%20openid${noAuto ? '&disable_auto_login=true' : ''}`;
  }

  /** 記下「按過登入」；回到登入畫面仍未登入時，據此顯示替代登入方式 */
  function markLoginTry() {
    try { localStorage.setItem(LOGIN_TRY_KEY, String(Date.now())); } catch { /* ignore */ }
  }
  function clearLoginTry() {
    try { localStorage.removeItem(LOGIN_TRY_KEY); } catch { /* ignore */ }
  }
  function hasFailedLogin() {
    if (currentUid) return false;
    if (lineLoginError) return true;
    try { return Date.now() - Number(localStorage.getItem(LOGIN_TRY_KEY) || 0) < LOGIN_TRY_TTL; } catch { return false; }
  }
  function getLoginError() {
    return lineLoginError;
  }

  /**
   * 單人 Push API（僅針對單一講師發送星級小卡或提醒，不做群發推播）
   */
  async function sendSinglePush(toLineUserId, messageText, extra) {
    if (!cfg.lineWorkerUrl) {
      return { ok: false, simulated: true };
    }
    // extra：{ kind: 'reminder' | 'stars', lecturerId, month } → 由 Worker 讀取講師資料後組成 Flex 卡片，用該團隊的官方帳號發送
    const r = await callWorker('/line/push', { toLineUserId, messageText, ...(extra || {}) });
    return { ok: r.ok, simulated: false };
  }

  global.VowStore = {
    NODE_NAMES,
    initCloudIfConfigured,
    getLecturers,
    isLecturersLoaded,
    isTeamMissing,
    myTeams,
    callWorker,
    lookupBind,
    getMyBind,
    submitBind,
    cancelBind,
    setLecturers,
    saveLecturer,
    get,
    set,
    update,
    push,
    newId,
    exportAll,
    getUid,
    getLineName,
    getMode,
    getRoot,
    signOut,
    googleSignIn,
    linkGoogle,
    unlinkGoogle,
    googleEmail,
    isGoogleOnly,
    hasGoogleLogin,
    lineLoginUrl,
    markLoginTry,
    hasFailedLogin,
    getLoginError,
    sendSinglePush
  };
})(window);
