/* 天達排班協作 — 階段一、二完整版（B1–B6、A6、M8）
 * 僅使用 tdAssign 雲端資料結構（td116/*），支援本機試用與 Firebase 即時協作。
 */
(() => {
  'use strict';
  const BASE = window.BASE_DATA;
  const E = window.TDEngine(BASE);
  const store = window.TDStore.create();
  const CFG = window.TD_CONFIG || {};
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const getPath = window.TDStore.getPath;
  // 資料庫鍵的白名單格式（讀進來的鍵一律過濾，避免被拿來做屬性注入）
  const RE_PID = /^[0-9]{1,9}$/, RE_SID = /^[A-Za-z0-9_]{1,24}$/, RE_EXID = /^EX_[A-Za-z0-9_]{1,20}$/, RE_PROPID = /^[A-Za-z0-9_]{1,24}$/, RE_ACK = /^[A-Za-z0-9_~\-]{1,200}$/, RE_DATE = /^\d{4}-\d{2}-\d{2}$/, RE_UID = /^[A-Za-z0-9:_-]{1,128}$/;
  // v31 多位小組長：帶隊方式與隊號
  const LEAD_MODES = ['split', 'co', 'single'];
  const LEAD_MODE_TXT = { split: '分隊負責', co: '共同負責', single: '單一小組長' };
  const LEAD_MODE_DESC = { split: '每位小組長只帶領、聯絡自己這一隊', co: '多位小組長共用一份名單，自行分工', single: '一位小組長負責整格' };
  const TEAM_NO = ['①', '②', '③', '④', '⑤', '⑥'];
  // 取出某節點底下「鍵為純數字人員編號、值為物件」的紀錄（髒資料的鍵或值一律略過）
  const pidRecs = (node) => Object.keys(node && typeof node === 'object' ? node : {}).filter((k) => /^\d+$/.test(k) && RE_PID.test(k) && node[k] && typeof node[k] === 'object').map((k) => [k, node[k]]);
  const BASE_MAX_ID = BASE.people.reduce((mx, p) => Math.max(mx, +p.id || 0), 0);
  const AREAS = E.AREAS;
  const WORK_AREAS = E.ALL_WORK_AREAS; // 六區＋青年班、新民班、機動、交通隊
  const KINDS = [['jz', '忠恕輪值與依日期勤務'], ['k', '廚務組'], ['srv', '服務組'], ['lj', '禮節隊'], ['tr', '交通隊'], ['pov', '人員狀態']];
  const RITUAL_POSTS = ['操持', '燒香禮', '請壇禮', '辦道禮', '獻供人員', '填表／掛號'];
  const PROPOSAL_TYPES = [
    ['換區', '由另一區承接，或兩區對調'],
    ['換日', '同一項任務移到另一天'],
    ['調整人數', '降到需求下限，或請求支援人數'],
    ['合併支援', '兩區合併出勤，名額依人數比例'],
    ['不便時段', '整區在某段期間不排，系統找可對調的日期'],
    ['新單位認領', '班級或青年班認領某一場']
  ];

  const UI = {
    filter: '全部', q: '', out: false, outArea: '', outQ: '', showAll: false,
    person: null, acctOpen: false, lyPick: null, newPerOpen: false, apptQ: '', bindQ: '', famQ: '', toast: '',
    b6Mode: '', b1NomOpen: false, b1ShowCook: false,
    b3Mode: 'group', b3CalYm: '', b3FocusId: '',
    pAddOptOpen: false, a6RemindOpen: false, a6PickAreaOpen: false,
    viewAs: '', guestQ: '', myFamPid: 0, r1RemindOpen: false,
    sysQ: '', sysRoleFilter: 'all', sysAddUidOpen: false, sysLogAll: false,
    anncAsk: '', anncRedo: '' // v25 區長回覆排區公告
  };

  /* ---------------- 設定與狀態工具 ---------------- */
  function isLargeMode() {
    try { return localStorage.getItem('tdAssign-large') === '1'; } catch (e) { return false; }
  }
  function applyLargeMode(on) {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.classList.toggle('large-mode', !!on);
    }
  }
  function toggleLargeMode() {
    const on = !(typeof document !== 'undefined' && document.documentElement && document.documentElement.classList.contains('large-mode'));
    applyLargeMode(on);
    try { localStorage.setItem('tdAssign-large', on ? '1' : '0'); } catch (e) { }
    toast(on ? '已切換為大字版' : '已切換為標準字級');
    render();
  }
  applyLargeMode(isLargeMode());

  // M8 測試開關：以資料庫 td116/config/autoApproveBind（只有總召可寫）為準；
  // 資料庫沒有設定時才用 config.js 的值（本機試用模式的預設）。不再接受 localStorage 覆寫。
  try { localStorage.removeItem('tdAssign-test-autoBind'); } catch (e) { }
  function autoApproveBind() {
    const c = (D().config || {}).autoApproveBind;
    if (typeof c === 'boolean') return c;
    return CFG.autoApproveBind !== false;
  }
  function setAutoApproveBind(val) {
    if (!need(isAdmin(), '只有總召可切換綁定審核方式')) return;
    if (!confirm(val ? '改為「測試期：姓名綁定立即生效」？所有人的綁定將不需區長確認。' : '改為「正式審核：綁定需區長或小組長確認」？')) return;
    store.update(Object.assign({ 'config/autoApproveBind': !!val }, logOp('總召', val ? '綁定審核切為測試期立即生效' : '綁定審核切為正式審核')));
    toast(val ? '已切為測試模式：姓名綁定立即生效' : '已切為正式審核：綁定需區長或小組長確認');
  }
  // v25：排區草稿作用域（draftScope）內，D() 的 edits／extra 換成總召的草稿
  let draftDepth = 0, draftData = null, renderAfterDraft = false;
  const D = () => (draftDepth && draftData) ? draftData : (store.data || {});
  const draftVer = () => (D().meta && D().meta.version) || CFG.draftVersion || 'v9.3';
  function nextDraftVer(cur) {
    const m = String(cur || 'v9.3').match(/^v?(\d+)\.(\d+)$/);
    return m ? `v${m[1]}.${+m[2] + 1}` : 'v9.4';
  }
  const rec = (kind, key, pid) => ((D()[kind] || {})[key] || {})[pid];

  /* ---------------- 由雲端資料算出排班模型 ---------------- */
  let M = null, ISS = [], bySlot = {}, byPid = {}, slotProps = {};
  // #20：模型只在「會影響排班模型的資料」變動時重算（presence、log 等變動不重算）
  const MODEL_KEYS = ['rules', 'groups', 'assign', 'edits', 'extra', 'addedPeople', 'pov', 'acks', 'proposals', 'sysadmins', 'admins', 'sched'];
  MODEL_KEYS.push('hold'); // v23 排人狀態
  MODEL_KEYS.push('slotMeta'); // v23 忠恕輪值職務（指定小組長影響 P12）
  MODEL_KEYS.push('annc', 'adj'); // v25 排區公告與草稿（草稿模型 DM）
  let lastModelSig = null;
  function dataSigs() {
    const d = D(), parts = {};
    for (const k in d) if (k !== 'presence') parts[k] = JSON.stringify(d[k]);
    const uid = me() ? me().uid : '';
    const model = uid + '|' + MODEL_KEYS.map((k) => k + ':' + (parts[k] || '')).join('|');
    const view = model + '|' + Object.keys(parts).filter((k) => !MODEL_KEYS.includes(k)).sort().map((k) => k + ':' + parts[k]).join('|')
      + '|' + [me() ? me().name : '', store.mode, store.online, store.pending, store.foreignPending, store.error, store.notice, store.ready, store.authReady].join('/');
    return { model, view };
  }
  function recompute(force, sg) {
    const msig = (sg || dataSigs()).model;
    if (!force && M && msig === lastModelSig) return false;
    lastModelSig = msig;
    const st = E.freshState();
    const d = D();
    st.rules = E.mergeRules(d.rules);
    st.groups = {};
    for (const gm of BASE.groupsMeta) st.groups[gm.id] = Object.keys((d.groups || {})[gm.id] || {}).filter((k) => RE_PID.test(k)).map(Number);
    st.assign = {};
    for (const sid in d.assign || {}) if (RE_SID.test(sid) && d.assign[sid] && typeof d.assign[sid] === 'object') st.assign[sid] = { p: Object.keys(d.assign[sid]).filter((k) => RE_PID.test(k)).map(Number), lk: [] };
    st.edits = cleanEdits(d.edits);
    st.extra = cleanExtra(d.extra);
    st.addedPeople = addedPeopleList(d.addedPeople);
    // P-01：與資料庫讀取規則一致，只有總召或排班人員（sched）才把 pov 放進模型；否則公開畫面不會出現暫停／不方便的訊息
    st.pov = me() && (isAdmin() || (d.sched || {})[me().uid]) ? (d.pov || {}) : {};
    st.acks = normAcks();
    st.hold = cleanHold(d.hold); // v23
    st.slotMeta = cleanSlotMeta(d.slotMeta); // v23 忠恕輪值職務
    E.setState(st);
    M = E.buildModel();
    ISS = E.allIssues(M);
    bySlot = {}; byPid = {};
    for (const c of ISS) {
      c.ack = st.acks[c.key] || null;
      c.accepted = !!(c.ack && c.ack.st === '接受例外');
      for (const sid of c.slots) (bySlot[sid] = bySlot[sid] || []).push(c);
      if (c.pid != null) (byPid[c.pid] = byPid[c.pid] || []).push(c);
    }
    adjBuildDraft(st); // v25 總召的排區草稿模型
    slotProps = {};
    for (const pr of propList()) {
      if (pr.status === 'resolved') continue;
      for (const sid of Array.isArray(pr.slotIds) ? pr.slotIds : []) (slotProps[sid] = slotProps[sid] || []).push(pr);
    }
    return true;
  }

  /* ---------------- v25 排區公告與微調草稿（annc／adj） ----------------
   * edits／extra＝已公告、大家使用的版本；公告 v1 之後，總召的排區調整一律寫進 adj/draft（只有總召讀寫），
   * 每一次調整記一步 adj/steps/{i}＝{k, t, at, by, name, fx?, ch:[{p:'edits/S014', o, n}]}，adj/ptr＝已套用步數。
   * 「公告變更」時把草稿與公告版的淨差異寫進 annc/cur，草稿一次寫回 edits／extra，adj 清空。 */
  const ADJ_MAX_STEPS = 500;
  const RE_ADJ_P = /^(edits|extra)\/[A-Za-z0-9_]{1,24}$/;
  let DM = null, DISS = [], DbySlot = {}, DbyPid = {}, draftSt = null, liveSt = null, LM = null, LISS = [];
  let adjBypass = false, adjKindHint = '';
  const jclone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  function anncCur() {
    const c = ((store.data || {}).annc || {}).cur;
    return c && typeof c === 'object' && Number.isInteger(+c.ver) && +c.ver >= 1 ? c : null;
  }
  // 草稿只認目前公告版號（別處已公告新版時，舊草稿視為不存在）
  function adjRaw() {
    const a = (store.data || {}).adj, c = anncCur();
    return a && typeof a === 'object' && c && +a.v === +c.ver ? a : null;
  }
  function adjSteps(a) {
    const o = (a && a.steps) || {}, out = [];
    for (let i = 0; i < ADJ_MAX_STEPS; i++) {
      const x = o[i];
      if (!x || typeof x !== 'object') break;
      out.push({ k: String(x.k || ''), t: String(x.t || ''), at: +x.at || 0, by: String(x.by || ''), name: String(x.name || ''), fx: String(x.fx || ''),
        ch: (Array.isArray(x.ch) ? x.ch : Object.values(x.ch || {})).filter((c) => c && RE_ADJ_P.test(String(c.p))).map((c) => ({ p: c.p, o: c.o == null ? null : c.o, n: c.n == null ? null : c.n })) });
    }
    return out;
  }
  const adjPtr = (a, steps) => Math.max(0, Math.min((steps || adjSteps(a)).length, Math.floor(+((a || {}).ptr) || 0)));
  const adjOn = () => !!anncCur() && isAdmin();
  const hasDraft = () => isAdmin() && !!adjRaw();
  const draftNodes = (a) => ({ edits: (a && a.draft && a.draft.edits) || {}, extra: (a && a.draft && a.draft.extra) || {} });
  function stateWith(src) { return Object.assign({}, liveSt || E.getState(), { edits: cleanEdits(src.edits), extra: cleanExtra(src.extra) }); }
  /** 以指定的 edits／extra 建一份模型（引擎狀態用完一定還原） */
  function modelWith(src) {
    const save = E.getState();
    try { E.setState(stateWith(src)); return E.buildModel(); } finally { E.setState(save); }
  }
  function adjBuildDraft(st) {
    liveSt = st; LM = M; LISS = ISS;
    DM = null; DISS = []; DbySlot = {}; DbyPid = {}; draftSt = null;
    const a = hasDraft() ? adjRaw() : null;
    if (!a) return;
    draftSt = stateWith(draftNodes(a));
    try {
      E.setState(draftSt);
      DM = E.buildModel();
      DISS = E.allIssues(DM);
    } finally { E.setState(st); }
    for (const c of DISS) {
      c.ack = st.acks[c.key] || null;
      c.accepted = !!(c.ack && c.ack.st === '接受例外');
      for (const sid of c.slots) (DbySlot[sid] = DbySlot[sid] || []).push(c);
      if (c.pid != null) (DbyPid[c.pid] = DbyPid[c.pid] || []).push(c);
    }
  }
  /** 在草稿作用域內執行：M／ISS／引擎狀態／D() 的 edits、extra 都換成草稿；期間的重繪延到結束後 */
  function draftScope(fn) {
    if (draftDepth || !DM || !draftSt) return fn();
    const sv = { M, ISS, bySlot, byPid, st: E.getState() };
    const dn = draftNodes(adjRaw());
    draftData = Object.assign({}, store.data || {}, { edits: dn.edits, extra: dn.extra });
    draftDepth++;
    M = DM; ISS = DISS; bySlot = DbySlot; byPid = DbyPid; E.setState(draftSt);
    try { return fn(); }
    finally {
      draftDepth--; draftData = null;
      M = sv.M; ISS = sv.ISS; bySlot = sv.bySlot; byPid = sv.byPid; E.setState(sv.st);
      if (renderAfterDraft) { renderAfterDraft = false; render(); }
    }
  }
  function adjGuessKind(t) {
    t = String(t || '');
    if (/互換/.test(t)) return 'swap';
    if (/合作/.test(t)) return 'jt';
    if (/改派/.test(t)) return 'move';
    if (/名額|人數/.test(t)) return 'need';
    if (/組別/.test(t)) return 'grp';
    if (/新增勤務/.test(t)) return 'add';
    if (/不需要|恢復/.test(t)) return 'cancel';
    if (/鎖定/.test(t)) return 'lock';
    if (/提案/.test(t)) return 'prop';
    return 'edit';
  }
  /** 區層級違規／注意與場次（不含接受例外）：{ 區: {v, n, cnt} } */
  function areaStatOf(Mx) {
    const acks = normAcks(), out = {};
    for (const a of AREAS) out[a] = { v: 0, n: 0, cnt: 0 };
    for (const s of Mx.slots) if (!s.cancel && out[s.area]) out[s.area].cnt++;
    for (const c of E.areaIssues(Mx)) {
      const ak = acks[E.issueKey(c)];
      if ((ak && ak.st === '接受例外') || !out[c.area]) continue;
      if (c.lvl === '違規') out[c.area].v++; else out[c.area].n++;
    }
    return out;
  }
  function slotAreasIn(Mx, sid) {
    const s = Mx.byId[sid]; if (!s) return [];
    return E.jointParts(Mx, s).map((x) => x.area).filter((a) => AREAS.includes(a));
  }
  function adjEffect(before, after, ch) {
    try {
      const m0 = modelWith(before), m1 = modelWith(after);
      const areas = new Set();
      for (const c of ch) { const sid = c.p.split('/')[1]; for (const a of slotAreasIn(m0, sid).concat(slotAreasIn(m1, sid))) areas.add(a); }
      if (!areas.size) return '';
      const s0 = areaStatOf(m0), s1 = areaStatOf(m1);
      return [...areas].map((a) => `${a} 違規 ${s0[a].v}→${s1[a].v}`).join('；').slice(0, 200);
    } catch (e) { return ''; }
  }
  /** 全域寫入攔截：公告 v1 之後，總召對 edits／extra 的寫入改寫進草稿並記一步 */
  function routeModelWrites(map) {
    if (adjBypass || !map || typeof map !== 'object') return map;
    const isModel = (p) => /^(edits|extra)(\/|$)/.test(p);
    const keys = Object.keys(map);
    if (!keys.some(isModel)) return map;
    const kind = adjKindHint; adjKindHint = '';
    if (!adjOn() || !me() || isPublished()) return map; // 定版後的異動（C2 調度台）照舊直接生效
    const a0 = adjRaw(), cur = anncCur();
    const base = jclone(a0 ? draftNodes(a0) : { edits: (store.data || {}).edits || {}, extra: (store.data || {}).extra || {} });
    const next = jclone(base);
    const out = {}, touched = new Set();
    for (const p of keys) {
      if (!isModel(p)) { out[p] = map[p]; continue; }
      const segs = p.split('/');
      if (segs.length === 1) {
        next[segs[0]] = jclone(map[p]) || {};
        for (const k of Object.keys(base[segs[0]]).concat(Object.keys(next[segs[0]]))) touched.add(segs[0] + '/' + k);
        continue;
      }
      touched.add(segs[0] + '/' + segs[1]);
      window.TDStore.setPath(next, p, jclone(map[p]));
      next.edits = next.edits || {}; next.extra = next.extra || {}; // setPath 刪到空時會連上層一起清掉
    }
    const ch = [];
    for (const k of touched) {
      if (!RE_ADJ_P.test(k)) continue;
      const [n0, sid] = k.split('/');
      const o = base[n0][sid] == null ? null : base[n0][sid], nv = next[n0][sid] == null ? null : next[n0][sid];
      if (!sameVal(o, nv)) ch.push({ p: k, o, n: nv });
    }
    // 移除合作 extra 格時的「移出排班」延到公告時才做（草稿可復原）
    const removedEx = ch.filter((c) => c.p.startsWith('extra/') && c.o && !c.n).map((c) => c.p.slice(6));
    for (const p of Object.keys(out)) {
      const sg = p.split('/');
      if ((sg[0] === 'assign' || sg[0] === 'slotMeta') && removedEx.includes(sg[1]) && out[p] === null) delete out[p];
    }
    if (!ch.length) return out;
    const steps = a0 ? adjSteps(a0) : [], ptr = a0 ? adjPtr(a0, steps) : 0;
    if (ptr >= ADJ_MAX_STEPS) { toast(`微調已達 ${ADJ_MAX_STEPS} 步上限，請先公告或退回`); return {}; }
    const logKey = Object.keys(out).find((p) => /^log\/[^/]+$/.test(p) && out[p] && typeof out[p].msg === 'string') || '';
    const msg = logKey ? out[logKey].msg : '調整排區';
    const step = { k: kind || adjGuessKind(msg), t: String(msg).slice(0, 200), at: Date.now(), by: me().uid, name: String(me().name || '').slice(0, 40), ch };
    const fx = adjEffect(base, next, ch);
    if (fx) step.fx = fx;
    if (!a0) {
      out.adj = { v: +cur.ver, ptr: 1, at: Date.now(), by: me().uid, steps: { 0: step }, draft: { edits: next.edits, extra: next.extra } };
    } else {
      for (const c of ch) out['adj/draft/' + c.p] = c.n;
      out['adj/steps/' + ptr] = step;
      for (let i = ptr + 1; i < steps.length; i++) out['adj/steps/' + i] = null;
      out['adj/ptr'] = ptr + 1;
    }
    // v25 review fix：log 為公開可讀，草稿調整的內容（互換／改派…）不可寫進去；操作內容已記在 adj/steps（只有總召讀得到）
    if (logKey) delete out[logKey];
    return out;
  }
  { const raw = store.update; store.update = (map) => raw(routeModelWrites(map)); }

  /** 上一步／重做／回到第 n 步（0＝已公告版本）：一次寫入 */
  function adjGoto(target) {
    if (!need(isAdmin(), '只有總召可復原排區草稿')) return;
    if (isPublished()) return toast('已定版鎖定，無法調整排區');
    const a = adjRaw(); if (!a) return;
    const steps = adjSteps(a), ptr = adjPtr(a, steps);
    target = Math.max(0, Math.min(steps.length, Math.floor(+target || 0)));
    if (target === ptr) return;
    const vals = {};
    if (target < ptr) { for (let i = ptr - 1; i >= target; i--) for (const c of steps[i].ch) vals[c.p] = c.o; }
    else { for (let i = ptr; i < target; i++) for (const c of steps[i].ch) vals[c.p] = c.n; }
    const up = { 'adj/ptr': target };
    for (const p in vals) up['adj/draft/' + p] = vals[p] == null ? null : vals[p];
    store.update(Object.assign(up, logOp('總召', target < ptr ? `排區草稿：復原到第 ${target} 步（v${a.v} 之後）` : `排區草稿：重做到第 ${target} 步`)));
    toast(target < ptr ? (target ? `已復原到第 ${target} 步` : `已退回 v${a.v} 公告版本`) : `已重做到第 ${target} 步`);
  }

  /* ---- 淨差異（公告版 Ma 與草稿 Mb） ---- */
  const unitOf = (s) => { const u = { a: s.area || '', n: +s.need || 0 }; if (s.grp) u.g = String(s.grp); return u; };
  function anncDiff(Ma, Mb) {
    if (!Ma || !Mb) return [];
    const par = {};
    const f = (x) => { if (par[x] === undefined) par[x] = x; while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
    const un = (x, y) => { const rx = f(x), ry = f(y); if (rx !== ry) par[rx] = ry; };
    for (const Mx of [Ma, Mb]) {
      const byJt = {};
      for (const s of Mx.slots) { f(s.id); if (s.jt) (byJt[s.jt] = byJt[s.jt] || []).push(s.id); }
      for (const k in byJt) for (const id of byJt[k]) un(id, byJt[k][0]);
    }
    const sig = (Mx, id) => { const s = Mx.byId[id]; return s ? JSON.stringify([s.area || '', s.grp || '', +s.need || 0, !!s.cancel, !!s.lock]) : '-'; };
    const groups = {};
    for (const id in par) (groups[f(id)] = groups[f(id)] || []).push(id);
    const out = [];
    for (const r in groups) {
      const ids = groups[r];
      if (!ids.some((id) => sig(Ma, id) !== sig(Mb, id))) continue;
      const side = (Mx) => {
        const xs = ids.map((id) => Mx.byId[id]).filter(Boolean)
          .sort((x, y) => ((BASE.slots || []).some((b) => b.id === x.id) ? 0 : 1) - ((BASE.slots || []).some((b) => b.id === y.id) ? 0 : 1) || x.id.localeCompare(y.id));
        const live = xs.filter((s) => !s.cancel);
        const o = { units: live.map(unitOf) };
        if (xs.length && !live.length) o.cancel = true;
        if (live.some((s) => s.lock)) o.lock = true;
        return { o, ref: live[0] || xs[0] || null };
      };
      const A = side(Ma), B = side(Mb), ref = B.ref || A.ref;
      if (!ref) continue;
      const F = A.o.units, T = B.o.units;
      let kind = 'jt';
      if (!F.length && T.length) kind = 'add';
      else if (F.length && !T.length) kind = 'rm';
      else if (F.length === 1 && T.length === 1) kind = F[0].a !== T[0].a ? 'move' : F[0].n !== T[0].n ? 'need' : (F[0].g || '') !== (T[0].g || '') ? 'grp' : 'lock';
      else if (sameVal(F, T)) kind = 'lock';
      out.push({ sid: ref.id, d: ref.d, label: String((BASE.days[ref.d] || {}).act || ref.label || ref.cat).slice(0, 60), cat: ref.cat, from: A.o, to: B.o, kind });
    }
    out.sort((x, y) => String(x.d).localeCompare(String(y.d)) || x.sid.localeCompare(y.sid));
    return out;
  }
  function anncUnitsText(units, cat) {
    const cook = E.isCookSlot({ cat });
    return (units || []).map((u) => (cook && u.g ? (u.g === '機動' ? '機動組' : u.g + '組') + '（' + u.a + '）' : u.a) + ' ' + (+u.n || 0)).join('＋') + ' 人';
  }
  const anncAreasOf = (e) => [...new Set(((e.from || {}).units || []).concat(((e.to || {}).units || [])).map((u) => u.a).filter((a) => AREAS.includes(a)))];
  const anncTitle = (e) => `${E.fmtD(e.d)}（${E.WD[E.wdOf(e.d)]}）${e.label} · ${e.cat}`;
  /** 從某一區的角度描述一格變更：{k: 承接／移出／人數／合作／取消／新增…, t} */
  function anncLine(e, area) {
    const F = (e.from || {}).units || [], T = (e.to || {}).units || [];
    const inF = !area || F.some((u) => u.a === area), inT = !area || T.some((u) => u.a === area);
    if (!inF && !inT) return null;
    if (!F.length && T.length) return { k: (e.from || {}).cancel ? '恢復' : '新增', t: anncUnitsText(T, e.cat) };
    if (F.length && !T.length) return { k: '取消', t: `此日不需要（原 ${anncUnitsText(F, e.cat)}）` };
    if (F.length === 1 && T.length === 1) {
      if (F[0].a !== T[0].a) return area && inT && !inF ? { k: '承接', t: `原 ${F[0].a}` } : area && inF && !inT ? { k: '移出', t: `改由 ${T[0].a}` } : { k: '改派', t: `${F[0].a} → ${T[0].a}` };
      if ((+F[0].n || 0) !== (+T[0].n || 0)) return { k: '人數', t: `${+F[0].n || 0} → ${+T[0].n || 0} 人` };
      if ((F[0].g || '') !== (T[0].g || '')) return { k: '組別', t: `${F[0].g || '無'} → ${T[0].g || '無'}` };
      return { k: '鎖定', t: (e.to || {}).lock ? '鎖定這一格' : '解除鎖定' };
    }
    if (sameVal(F, T)) return { k: '鎖定', t: (e.to || {}).lock ? '鎖定這一格' : '解除鎖定' };
    return { k: '合作', t: `${anncUnitsText(T, e.cat)}（原 ${anncUnitsText(F, e.cat)}）` };
  }
  const anncCount = (Mx, area) => Mx ? Mx.slots.filter((s) => !s.cancel && s.area === area).length : 0;
  function anncDiffNow() { return hasDraft() && DM && LM ? anncDiff(LM, DM) : []; }

  /** 公告：沒有 annc 時公告 v1 初稿；之後公告草稿為 v(n+1) */
  function anncPublish(opts) {
    opts = opts || {};
    if (!need(isAdmin(), '只有總召可以公告排區')) return false;
    if (isPublished()) { toast('已定版鎖定，無法公告排區'); return false; }
    const cur = anncCur(), now = Date.now(), nm = String(me().name || '').slice(0, 40);
    const note = String(opts.note || '').trim().slice(0, 500);
    const up = {};
    if (!cur) {
      const conf = {}; for (const a of AREAS) conf[a] = { st: 'wait' };
      up['annc/cur'] = { ver: 1, at: now, by: me().uid, name: nm, note, init: true, conf };
      up['annc/hist/1'] = { at: now, by: me().uid, name: nm, note, init: true, steps: 0 };
      up.adj = null;
      Object.assign(up, logOp('總召', '公告排區 v1（初稿），請六區區長確認'));
      adjBypass = true; try { store.update(up); } finally { adjBypass = false; }
      toast('已公告排區 v1（初稿）');
      return true;
    }
    const a = adjRaw();
    const diff = anncDiffNow();
    if (!a || !diff.length) { toast('草稿與已公告版本相同，沒有可公告的變更'); return false; }
    const ver = +cur.ver + 1;
    const dn = draftNodes(a), L = store.data || {};
    for (const n0 of ['edits', 'extra']) {
      const live = L[n0] || {}, dr = dn[n0];
      for (const sid of new Set(Object.keys(live).concat(Object.keys(dr)))) {
        if (!RE_SID.test(sid) || sameVal(live[sid], dr[sid])) continue;
        up[n0 + '/' + sid] = dr[sid] == null ? null : dr[sid];
        if (n0 === 'extra' && live[sid] && dr[sid] == null) { // 公告移除的合作 extra 格：這時才移出排班、清職務
          for (const pid of Object.keys((L.assign || {})[sid] || {})) up['assign/' + sid + '/' + pid] = null;
          if ((L.slotMeta || {})[sid]) up['slotMeta/' + sid] = null;
        }
      }
    }
    const notify = opts.notify || {}, conf = {};
    let k = 0;
    for (const ar of AREAS) {
      const hit = diff.some((e) => anncAreasOf(e).includes(ar));
      if (hit && notify[ar] !== false) { conf[ar] = { st: 'wait' }; k++; } else conf[ar] = { st: 'na' };
    }
    const steps = adjSteps(a).length;
    up['annc/cur'] = { ver, at: now, by: me().uid, name: nm, note, conf, diff };
    up['annc/hist/' + ver] = { at: now, by: me().uid, name: nm, note, diff, steps };
    up.adj = null;
    Object.assign(up, logOp('總召', `公告排區 v${ver}：變更 ${diff.length} 格，通知 ${k} 區確認`));
    adjBypass = true; try { store.update(up); } finally { adjBypass = false; }
    toast(`已公告排區 v${ver}，通知 ${k} 區`);
    return true;
  }
  /** 區長回覆：st 'ok'｜'q'（附說明） */
  function anncAnswer(area, st, msg) {
    const cur = anncCur(); if (!cur) return;
    if (!need(isLead(area), '只有本區區長可以回覆排區公告')) return;
    const rec = { st: st === 'q' ? 'q' : 'ok', by: me().uid, name: String(me().name || '').slice(0, 40), at: Date.now(), v: +cur.ver };
    if (rec.st === 'q') {
      rec.msg = String(msg || '').trim().slice(0, 300);
      if (!rec.msg) return toast('請寫下要向總召反映的內容');
    }
    UI.anncAsk = ''; UI.anncRedo = '';
    store.update(Object.assign({ ['annc/cur/conf/' + area]: rec }, logOp(area, rec.st === 'ok' ? `確認排區 v${cur.ver} 無誤` : `對排區 v${cur.ver} 提出問題`)));
    toast(rec.st === 'ok' ? `已確認排區 v${cur.ver}` : '已送出問題給總召');
  }
  const ANNC_ST = { ok: ['ok', '已確認'], q: ['wn', '有疑問'], wait: ['pl', '待確認'], na: ['no', '無變更'] };
  /** B 端版本標籤 */
  function anncVerLabel() {
    const c = anncCur();
    if (!c) return tag('wn', '排區草案（尚未公告）');
    return +c.ver === 1 ? tag('pl', '排區 v1 初稿（草案）') : tag('ok', `排區 v${+c.ver} 公告版`);
  }
  /** B1：排區公告卡（區長可回覆；其他人唯讀） */
  function anncCardHtml(area) {
    const c = anncCur();
    if (!c || !AREAS.includes(area)) return '';
    const cf = (c.conf || {})[area] || {};
    const st = ANNC_ST[cf.st] ? cf.st : 'na';
    if (st === 'na') return '';
    const ver = +c.ver;
    const diff = Array.isArray(c.diff) ? c.diff : Object.values(c.diff || {});
    const mine = diff.map((e) => ({ e, ln: anncLine(e, area) })).filter((x) => x.ln && x.e && x.e.d);
    const before = mine.filter((x) => ((x.e.from || {}).units || []).some((u) => u.a === area)).length;
    const after = mine.filter((x) => ((x.e.to || {}).units || []).some((u) => u.a === area)).length;
    const cnt = anncCount(M, area);
    const lead = isLead(area);
    const kCls = { 承接: 'ok', 新增: 'ok', 恢復: 'ok', 移出: 'bad', 取消: 'bad', 人數: 'pl', 組別: 'pl', 合作: 'pre', 鎖定: 'no', 改派: 'pl' };
    const asking = UI.anncAsk === area;
    const answered = (st === 'ok' || st === 'q') && UI.anncRedo !== area;
    let actions = '';
    if (!lead) actions = `<div class="small muted">${st === 'wait' ? '等待區長確認' : ANNC_ST[st][1] + (cf.name ? `（${esc(cf.name)}）` : '')}。只有 ${esc(area)} 區長可以回覆。</div>`;
    else if (asking) {
      actions = `<div class="card" style="background:var(--sunk)">
        <label>哪一格有問題？<select id="anncQSlot">${mine.map((x) => `<option value="${esc(anncTitle(x.e))}">${esc(anncTitle(x.e))}</option>`).join('')}<option value="">其他</option></select></label>
        <label>說明<textarea id="anncQMsg" rows="3" maxlength="260" placeholder="例：當天本區另有活動，人力只有一半"></textarea></label>
        <div class="acts"><button type="button" class="btn" data-act="annc-ask" data-area="${esc(area)}" data-v="">取消</button><button type="button" class="btn warn" data-act="annc-send-q" data-area="${esc(area)}">送出給總召</button></div>
      </div>`;
    } else if (answered) {
      actions = `<div class="iss ${st === 'ok' ? '' : 'warn'}" style="${st === 'ok' ? 'background:var(--ok-soft);color:var(--ok)' : ''}">
        <b>${st === 'ok' ? `已確認排區 v${ver}` : '已送出問題給總召'}</b>${cf.at ? ` · ${esc(ago(cf.at))}` : ''}
        <div class="small">${st === 'ok' ? `總召會在 A2 看到 ${esc(area)}「已確認」。` : `「${esc(cf.msg || '')}」總召會在 A2 看到「有疑問」與你的說明，微調後再公告新版本。`}</div>
      </div>
      <div class="acts"><button type="button" class="btn sm" data-act="annc-redo" data-area="${esc(area)}">重新選擇</button></div>`;
    } else {
      actions = `<div class="acts"><button type="button" class="btn pri" data-act="annc-ok" data-area="${esc(area)}">本區確認無誤</button><button type="button" class="btn warn-out" data-act="annc-ask" data-area="${esc(area)}" data-v="1">有問題，向總召反映</button></div>`;
    }
    return `<section class="card annc-card" style="border-left:4px solid var(--info)" aria-label="排區公告 v${ver}">
      <div class="row-h"><h2 style="margin:0">排區公告 v${ver}${ver === 1 ? ' 初稿' : ''}</h2><span class="small muted">${c.at ? esc(new Date(+c.at).toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })) : ''} ${esc(c.name || '總召')}</span>${tag(ANNC_ST[st][0], ANNC_ST[st][1])}</div>
      ${c.note ? `<div>「${esc(c.note)}」</div>` : ''}
      ${ver === 1 ? `<div class="small muted">這是排區初稿（草案），請確認本區負責的場次。全年場次 ${cnt} 場，可在 <a href="#/b1/${esc(area)}">B1</a> 任務表查看。</div>`
        : `<div class="row-h"><b>本區變更 ${mine.length} 格</b><span class="small muted">全年場次 ${cnt - after + before} → ${cnt}</span></div>
      <div style="display:flex;flex-direction:column;gap:6px">${mine.map((x) => `<div class="row-h" style="justify-content:flex-start;align-items:flex-start">${tag(kCls[x.ln.k] || 'pl', x.ln.k)}<span>${esc(anncTitle(x.e))}<br><span class="small muted">${esc(x.ln.t)}</span></span></div>`).join('') || '<div class="small muted">本區沒有變更</div>'}</div>`}
      ${actions}
      <div class="small muted">確認後總召在 A2「各區確認」會看到本區的狀態。之後總召再公告新版本時，本區有變更才會再請你確認。</div>
    </section>`;
  }
  /** B3：唯讀一行 */
  function anncLineHtml(area) {
    const c = anncCur();
    if (!c) return `<div class="small muted">${anncVerLabel()} 排區（負責區）仍在調整，總召公告 v1 後各區確認。</div>`;
    const cf = (c.conf || {})[area] || {};
    const st = ANNC_ST[cf.st] ? cf.st : 'na';
    return `<div class="small muted">${anncVerLabel()} ${st !== 'na' ? `本區：${tag(ANNC_ST[st][0], ANNC_ST[st][1])}${st === 'wait' && isLead(area) ? ` <a href="#/b1/${esc(area)}">到 B1 回覆</a>` : ''}` : ''}</div>`;
  }
  const ADJ = {
    cur: anncCur, raw: adjRaw, steps: adjSteps, ptr: adjPtr, hasDraft, on: adjOn, scope: draftScope,
    liveM: () => LM, liveIss: () => LISS, draftM: () => DM, diff: anncDiffNow, line: anncLine, title: anncTitle, unitsText: anncUnitsText, areasOf: anncAreasOf,
    count: anncCount, statOf: areaStatOf, modelWith, nodes: () => { const a = adjRaw(); return a ? draftNodes(a) : { edits: (store.data || {}).edits || {}, extra: (store.data || {}).extra || {} }; },
    publish: anncPublish, go: adjGoto, hint: (k) => { adjKindHint = String(k || ''); }, ST: ANNC_ST, MAX: ADJ_MAX_STEPS
  };

  /* ---------------- 讀入資料的清理（X-03、R-04、#14） ---------------- */
  const str = (v, n) => (v == null ? '' : String(v)).slice(0, n || 60);
  function cleanEdits(src) {
    const out = {};
    for (const sid in src || {}) {
      const e = src[sid];
      if (!RE_SID.test(sid) || !e || typeof e !== 'object') continue;
      const o = {};
      if (e.area !== undefined && WORK_AREAS.includes(e.area)) o.area = e.area;
      if (e.grp !== undefined) o.grp = str(e.grp, 20);
      if (e.need !== undefined && e.need !== '' && Number.isFinite(+e.need)) o.need = +e.need;
      if (e.loc) o.loc = str(e.loc, 40);
      if (e.d && RE_DATE.test(e.d)) o.d = e.d;
      if (e.e && RE_DATE.test(e.e)) o.e = e.e;
      if (e.lock !== undefined) o.lock = !!e.lock;
      if (e.cancel) o.cancel = true;
      if (e.note) o.note = str(e.note, 300);
      if (typeof e.jt === 'string' && /^[A-Za-z0-9_]*$/.test(e.jt)) o.jt = e.jt.slice(0, 24); // v22 合作格
      out[sid] = o;
    }
    return out;
  }
  function cleanExtra(src) {
    const out = {};
    for (const k in src || {}) {
      const x = src[k];
      if (!RE_EXID.test(k) || !x || typeof x !== 'object' || !RE_DATE.test(x.d || '') || !WORK_AREAS.includes(x.area)) continue;
      out[k] = Object.assign({}, x, {
        id: k, d: x.d, e: RE_DATE.test(x.e || '') ? x.e : x.d, area: x.area,
        cat: str(x.cat, 20) || '服務', grp: str(x.grp, 20), loc: str(x.loc, 40), label: str(x.label, 60), src: str(x.src, 40),
        need: Number.isFinite(+x.need) && +x.need >= 0 && x.need !== '' && x.need != null ? +x.need : 1, jt: typeof x.jt === 'string' && /^[A-Za-z0-9_]*$/.test(x.jt) ? x.jt.slice(0, 24) : '', share: Number.isFinite(+x.share) && +x.share > 0 ? +x.share : 1
      });
    }
    return out;
  }
  // addedPeople：以鍵為準、不得蓋掉 data.js 的編號；只有 status 為 ok（或舊資料沒有 status）的人才進名冊
  function addedPeopleList(src, all) {
    const out = [];
    for (const k in src || {}) {
      const p = src[k];
      if (!RE_PID.test(k) || +k <= BASE_MAX_ID || !p || typeof p !== 'object') continue;
      const status = p.status || 'ok';
      if (!all && status !== 'ok') continue;
      out.push({
        id: +k, n: str(p.n, 20) || '（未命名）', a: E.PERSON_AREAS.includes(p.a) ? p.a : '瑞芳', sx: p.sx === '乾' || p.sx === '坤' ? p.sx : '',
        age: Number.isFinite(+p.age) && p.age !== null && p.age !== '' ? +p.age : null, src: 'N',
        lead: str(p.lead, 40), cg: [], cr: str(p.cr, 40), sg: str(p.sg, 40), li: str(p.li, 60), zr: str(p.zr, 40), tr: str(p.tr, 40),
        n115: 0, wd115: 0, cls: '', note: str(p.note, 60), status, by: str(p.by, 128)
      });
    }
    return out;
  }
  // acks：舊鍵含「.」，一律換成新格式的鍵讀取（S-01）
  function normAcks() {
    const out = {};
    for (const k in D().acks || {}) { const v = D().acks[k]; if (v && typeof v === 'object') out[E.normAckKey(k)] = v; }
    return out;
  }
  // 提案：鍵需符合格式，id 以鍵為準（X-02）
  function propList() {
    const out = [];
    for (const k in D().proposals || {}) {
      const p = D().proposals[k];
      if (!RE_PROPID.test(k) || !p || typeof p !== 'object') continue;
      out.push(Object.assign({}, p, { id: k, title: String(p.title || k) }));
    }
    return out;
  }
  const propById = (id) => (RE_PROPID.test(String(id || '')) && D().proposals && D().proposals[id] && typeof D().proposals[id] === 'object') ? Object.assign({}, D().proposals[id], { id, title: String(D().proposals[id].title || id) }) : null;

  /* ---------------- 身分、綁定與權限 ---------------- */
  const me = () => store.user;
  const myUserRec = () => (me() && (D().users || {})[me().uid]) || null;
  function myBoundPerson() {
    const u = myUserRec();
    if (!u || !u.pid || !M) return null;
    // status：ok｜pending｜rejected（#13：被退回的不算已綁定）
    return { p: M.pById[+u.pid] || null, status: u.bindStatus || 'ok', rec: u };
  }
  const boundOk = (bp) => !!(bp && bp.p && bp.status === 'ok');
  const isSysAdmin = () => !!(me() && (D().sysadmins || {})[me().uid]);
  const isCoordAdmin = () => !!(me() && (D().admins || {})[me().uid]);
  const isAdmin = () => isSysAdmin() || isCoordAdmin();
  const safeDomUid = (u) => String(u || '').replace(/[^A-Za-z0-9-]/g, (c) => '_' + c.codePointAt(0).toString(16) + '_');
  const memberOf = (area, uid) => ((D().members || {})[area] || {})[uid || (me() && me().uid)];
  const isLead = (area) => { const m = memberOf(area); return !!(m && m.status === 'ok' && m.role === 'lead'); };
  function can(area, kind) {
    if (!me()) return false;
    if (isAdmin()) return true;
    const m = memberOf(area);
    if (!m || m.status !== 'ok') return false;
    return !m.scope || !!m.scope[kind];
  }
  const kindOfGroup = (gk) => String(gk).split('_')[0];
  const gmOf = (gk) => E.GROUP_META_BY_ID[gk];

  /* ---------------- 共用權限工具（階段 1；掛在 window.TDApp 給 console.js 與後續階段用） ---------------- */
  // 總召替「六區」排人＝預排；總召若本身是該區排班人員則直接排入
  const isPreFor = (area) => isAdmin() && !(memberOf(area) && memberOf(area).status === 'ok') && AREAS.includes(area);
  // 預排只有該區區長能確認；六區以外的單位（青年班、新民班、機動、交通隊）總召可確認
  const canConfirmPre = (area) => isLead(area) || (isAdmin() && !AREAS.includes(area));
  const isPublished = () => !!(D().meta && D().meta.published);
  // 一個寫入路徑需要的權限（undo 與前端判斷共用，與 database.rules.json 一致）
  const EDIT_FIELDS = ['area', 'grp', 'need', 'loc', 'd', 'e', 'lock', 'cancel', 'note', 'jt'];
  const RITUAL_POST_SET = new Set(['操持', '燒香禮', '請壇禮', '辦道禮', '獻供人員', '填表／掛號']);
  function pathInfo(p) {
    const k = String(p).split('/');
    if (k[0] === 'hold' && k.length === 3 && ((k[1] === 's' && RE_SID.test(k[2]) && M && M.byId[k[2]] && !M.byId[k[2]].groupKey) || (k[1] === 'g' && gmOf(k[2])))) return { type: 'hold', area: k[1] === 's' ? M.byId[k[2]].area : gmOf(k[2]).area, kind: k[1] === 's' ? 'jz' : kindOfGroup(k[2]) }; // v23
    if (k[0] === 'groups' && k.length === 3 && gmOf(k[1]) && RE_PID.test(k[2])) return { type: 'rec', area: gmOf(k[1]).area, kind: kindOfGroup(k[1]) };
    if (k[0] === 'assign' && k.length === 3 && RE_SID.test(k[1]) && RE_PID.test(k[2]) && M && M.byId[k[1]]) return { type: 'rec', area: M.byId[k[1]].area, kind: 'jz' };
    if (k[0] === 'groupMeta' && gmOf(k[1]) && ((k.length === 3 && k[2] === 'leadPid') || (k.length === 4 && k[2] === 'posts' && RITUAL_POST_SET.has(k[3])))) return { type: 'meta', area: gmOf(k[1]).area, kind: kindOfGroup(k[1]) };
    if (k[0] === 'groupMeta' && gmOf(k[1]) && k.length === 4 && k[2] === 'roles' && RE_PID.test(k[3])) return { type: 'role', area: gmOf(k[1]).area, kind: kindOfGroup(k[1]) }; // v23 負責角色
    if (k[0] === 'slotMeta' && RE_SID.test(k[1] || '') && M && M.byId[k[1]] && !M.byId[k[1]].groupKey && ((k.length === 3 && k[2] === 'leadPid') || (k.length === 4 && k[2] === 'roles' && RE_PID.test(k[3])))) return { type: k[2] === 'leadPid' ? 'meta' : 'role', area: M.byId[k[1]].area, kind: 'jz' }; // v23 忠恕輪值職務
    if (k[0] === 'slotMeta' && RE_SID.test(k[1] || '') && M && M.byId[k[1]] && !M.byId[k[1]].groupKey) { // v31 多位小組長
      const area = M.byId[k[1]].area;
      if (k.length === 3 && k[2] === 'leadMode') return { type: 'smode', area, kind: 'jz' };
      if (k.length === 3 && k[2] === 'teams') return { type: 'steams', area, kind: 'jz' };
      if (k.length === 4 && k[2] === 'leads' && RE_PID.test(k[3])) return { type: 'slead', area, kind: 'jz' };
      if (k.length === 4 && k[2] === 'team' && RE_PID.test(k[3])) return { type: 'steam', area, kind: 'jz' };
    }
    return null;
  }
  const canPath = (p) => { const i = pathInfo(p); return !!(i && can(i.area, i.kind)); };
  // undo 的舊值只接受排班紀錄的形狀（避免被塞入任意資料）
  const REC_KEYS = { by: 'string', n: 'string', at: 'number', pre: 'boolean', okBy: 'string', okAt: 'number', byAuto: 'string' };
  function undoValueOk(info, v) {
    if (info.type === 'hold') return v == null || holdValOk(v); // v23
    if (v == null) return true;
    if (info.type === 'smode') return LEAD_MODES.includes(v); // v31
    if (info.type === 'steams') return Number.isInteger(v) && v >= 2 && v <= 6;
    if (info.type === 'slead') return v === true;
    if (info.type === 'steam') return Number.isInteger(v) && v >= 1 && v <= 6;
    if (info.type === 'role') return typeof v === 'string' && v.length <= 80; // v23 負責角色
    if (info.type === 'meta') return typeof v === 'number' && Number.isFinite(v);
    if (typeof v !== 'object' || Array.isArray(v)) return false;
    return Object.keys(v).every((k) => REC_KEYS[k] && typeof v[k] === REC_KEYS[k]) && (v.pre === undefined || v.pre === true);
  }
  // 新 undo 格式：[{ p: 'groups/k_1/12', v: 舊值, a: 寫入後的值 }]（null 會被 RTDB 省略，讀取時視為 null）
  function mkUndo(up, paths) {
    const list = [];
    for (const p of paths || Object.keys(up)) {
      const it = { p };
      const v = getPath(D(), p); if (v != null) it.v = JSON.parse(JSON.stringify(v));
      if (up[p] != null) it.a = JSON.parse(JSON.stringify(up[p]));
      list.push(it);
    }
    return list;
  }
  function normUndo(undo) {
    if (!Array.isArray(undo)) {
      // RTDB 會把陣列存成 {0:…,1:…}；舊版物件格式（路徑為鍵）無法比對現值，不提供復原
      if (undo && typeof undo === 'object' && Object.keys(undo).every((k) => /^\d+$/.test(k))) undo = Object.keys(undo).sort((a, b) => a - b).map((k) => undo[k]);
      else return null;
    }
    const out = [];
    for (const u of undo) {
      if (!u || typeof u.p !== 'string') return null;
      const info = pathInfo(u.p);
      if (!info) return null;
      const v = u.v == null ? null : u.v, a = u.a == null ? null : u.a;
      if (!undoValueOk(info, v) || !undoValueOk(info, a)) return null;
      out.push({ p: u.p, v, a, info });
    }
    return out.length ? out : null;
  }
  function sameVal(x, y) {
    if (x == null && y == null) return true;
    if (x == null || y == null || typeof x !== typeof y) return false;
    if (typeof x !== 'object') return x === y;
    const kx = Object.keys(x).filter((k) => x[k] != null), ky = Object.keys(y).filter((k) => y[k] != null);
    return kx.length === ky.length && kx.every((k) => sameVal(x[k], y[k]));
  }
  // 誰看得到「復原」：本人或本區區長、總召，且每一個路徑都有權限
  function canUndo(l) {
    if (!me() || !l || l.undone) return false;
    const list = normUndo(l.undo);
    if (!list) return false;
    if (!(l.uid === me().uid || isLead(l.area) || isAdmin())) return false;
    return list.every((u) => canPath(u.p));
  }
  const groupSlots = (gk) => M.slots.filter((s) => s.groupKey === gk && !s.cancel);
  const areaGroups = (area) => BASE.groupsMeta.filter((g) => g.area === area);
  const areaDated = (area) => M.slots.filter((s) => !s.groupKey && s.area === area && !s.cancel);

  /* ---------------- v23 排人狀態（不預排／後補 N 人）：hold/s/{sid}、hold/g/{gk} ---------------- */
  const HOLD_KEYS = { m: 'string', n: 'number', by: 'string', name: 'string', at: 'number', note: 'string' };
  function holdValOk(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    if (!Object.keys(v).every((k) => HOLD_KEYS[k] && typeof v[k] === HOLD_KEYS[k])) return false;
    if (v.m === 'np') return v.n === undefined;
    return v.m === 'later' && Number.isInteger(v.n) && v.n >= 1 && v.n <= 99;
  }
  // 讀入清理：只收合法 sid／組別與合法形狀
  function cleanHold(src) {
    const out = { s: {}, g: {} };
    const one = (r) => {
      if (!r || typeof r !== 'object' || (r.m !== 'np' && r.m !== 'later')) return null;
      const o = { m: r.m, by: str(r.by, 128), name: str(r.name, 40), at: Number.isFinite(+r.at) ? +r.at : 0 };
      if (r.m === 'later') { const n = +r.n; if (!Number.isInteger(n) || n < 1 || n > 99) return null; o.n = n; }
      if (r.note) o.note = str(r.note, 100);
      return o;
    };
    const S = src && typeof src === 'object' ? src : {};
    for (const sid in (S.s && typeof S.s === 'object' ? S.s : {})) if (RE_SID.test(sid)) { const o = one(S.s[sid]); if (o) out.s[sid] = o; }
    for (const gk in (S.g && typeof S.g === 'object' ? S.g : {})) if (gmOf(gk)) { const o = one(S.g[gk]); if (o) out.g[gk] = o; }
    return out;
  }
  const holdRaw = (kind, key) => ((((E.getState() || {}).hold || {})[kind]) || {})[key] || null;
  const holdTag = (h) => (h ? tag('hold', E.holdLabel(h)) : '');
  const slotGap = (s, got, nd) => E.holdGap(E.holdOf(s), got, nd);
  // 誰能設定：與排人相同（依日期格 can(區,'jz')；組別 can(區, 組別種類)）；已取消的格只能清除
  function holdCanEdit(kind, key, clearing) {
    if (!M) return false;
    if (kind === 's') { const s = M.byId[key]; return !!(s && !s.groupKey && (clearing || !s.cancel) && can(s.area, 'jz')); }
    if (kind === 'g') { const gm = gmOf(key); return !!(gm && can(gm.area, kindOfGroup(key))); }
    return false;
  }
  function holdBlock(kind, key, nd, got) {
    const h = holdRaw(kind, key), ed = holdCanEdit(kind, key, false);
    if (!h && !ed) return '';
    const gap = Math.max(1, Math.min(99, (nd || 0) - (got || 0) || 1));
    const who = h ? `<span class="muted small">${esc(h.name || '')}${h.at ? ' · ' + esc(ago(h.at)) : ''}${h.note ? ' · ' + esc(h.note) : ''}</span>` : '';
    const btn = (on, act, m, txt, dis) => `<button type="button" class="btn sm ${on ? 'pri' : ''}" data-act="${act}" data-hk="${kind}" data-key="${esc(key)}"${m ? ` data-m="${m}"` : ''}${dis ? ' disabled' : ''}>${txt}</button>`;
    return `<section class="card hold-box"><div class="row-h"><h2>排人狀態</h2><div>${h ? holdTag(h) : '<span class="muted small">正常排人</span>'} ${who}</div></div>
      ${ed ? `<div class="muted small">設為「不預排」或「後補 N 人」即算完成排人任務、不列缺人，保留本區之後補人的彈性；之後仍可加人，取消請按「正常排人」。</div>
      <div class="hold-acts">${btn(!h, 'hold-clear', '', '正常排人', !h)}${btn(h && h.m === 'np', 'hold-set', 'np', '不預排')}
        <span class="hold-later">${btn(h && h.m === 'later', 'hold-set', 'later', '後補')}<input id="holdN" type="number" min="1" max="99" step="1" value="${h && h.m === 'later' ? +h.n : gap}" aria-label="後補人數"> 人</span></div>
      <label class="small hold-note">備註（選填）<input id="holdNote" type="text" maxlength="100" value="${esc((h && h.note) || '')}"></label>` : ''}</section>`;
  }
  function holdSave(kind, key, m) {
    if (kind !== 's' && kind !== 'g') return;
    if (!need(holdCanEdit(kind, key, !m), '沒有權限，或這一格已取消')) return;
    const s0 = kind === 's' ? M.byId[key] : null, gm = kind === 'g' ? gmOf(key) : null;
    const area = s0 ? s0.area : gm.area, label = s0 ? slotName(s0) : gm.name;
    let v = null;
    if (m === 'np' || m === 'later') {
      v = { m, by: me().uid, name: String(me().name || '').slice(0, 40), at: Date.now() };
      if (m === 'later') {
        const n = Number((($('#holdN') || {}).value) || 0);
        if (!Number.isInteger(n) || n < 1 || n > 99) return toast('後補人數請填 1～99 的整數');
        v.n = n;
      }
      const note = String((($('#holdNote') || {}).value) || '').trim().slice(0, 100);
      if (note) v.note = note;
    } else if (!(getPath(D(), `hold/${kind}/${key}`))) return;
    const up = { [`hold/${kind}/${key}`]: v };
    store.update(Object.assign(up, logOp(area, v ? `${label} 設為「${E.holdLabel(v)}」` : `${label} 取消排人狀態`, mkUndo(up)), touchArea(area)));
    toast(v ? `已設為「${E.holdLabel(v)}」` : '已恢復正常排人');
  }

  /* ---------------- v22 合作格（jtReq 請求、補充權限、顯示用小工具） ---------------- */
  // 合作單位標示：廚務「6組（基隆）」，其餘為區名
  function jtUnit(x) {
    if (E.isCookSlot(x)) {
      const gm = x.groupKey ? gmOf(x.groupKey) : null;
      return (x.grp === '機動' || x.area === '機動' ? '機動組' : x.grp ? x.grp + '組' : (gm ? gm.name : '')) + '（' + x.area + '）';
    }
    return x.area;
  }
  const jtOthers = (s) => (s && s.joint ? E.jointParts(M, s).filter((x) => x.id !== s.id) : []);
  const jtOtherLabel = (s) => uniq(jtOthers(s).map(jtUnit)).join('＋');
  const jtTag = (s) => (s && s.joint && !s.cancel ? ' ' + tag('jt', '合作：與 ' + jtOtherLabel(s)) : '');
  // 合作進度：本格與同組合計（只算未取消的格）
  function jtProg(s) {
    const parts = E.jointParts(M, s), cnt = (x) => (M.asg[x.id] ? M.asg[x.id].p.length : 0);
    return { n: cnt(s), need: E.slotNeed(M, s), tn: parts.reduce((t, x) => t + cnt(x), 0), tneed: parts.reduce((t, x) => t + E.slotNeed(M, x), 0) };
  }
  // 讀 jtReq：只收格式合法者 → [{sid, area, n, from, name, at, st, msg}]
  function jtAllReqs(src) {
    const out = [], T = (src || D().jtReq) || {};
    for (const sid of Object.keys(T)) {
      if (!RE_SID.test(sid) || !T[sid] || typeof T[sid] !== 'object') continue;
      for (const area of Object.keys(T[sid])) {
        const r = T[sid][area];
        if (!AREAS.includes(area) || !r || typeof r !== 'object') continue;
        out.push({ sid, area, n: Math.max(1, Math.min(50, Math.round(+r.n) || 1)), from: str(r.from, 10), name: str(r.name, 40), at: +r.at || 0, st: r.st === 'done' ? 'done' : 'open', msg: str(r.msg, 200) });
      }
    }
    return out;
  }
  const jtReqOf = (sid, area) => jtAllReqs().find((r) => r.sid === sid && r.area === area) || null;
  // 只算「這次請求之後」補進的人（assign.at >= 請求 at）；取消後重請求不會把舊的算進來
  const jtHelpedCount = (sid, area) => {
    const q = jtReqOf(sid, area);
    if (!q) return 0;
    return pidRecs(((D().assign || {})[sid])).filter(([, r]) => r.help === area && (+r.at || 0) >= q.at).length;
  };
  // 被請求方的未完成請求（供 B1、B3 提醒）：格存在、未取消、仍是合作格、該區確實是合作區
  function jtPending(area) {
    return jtAllReqs().filter((r) => r.area === area && r.st === 'open').map((r) => ({ r, s: M.byId[r.sid] }))
      .filter((x) => x.s && !x.s.cancel && !x.s.groupKey && x.s.joint && x.s.area !== area && E.jointAreas(M, x.s).includes(area))
      .sort((a, b) => a.s.d.localeCompare(b.s.d) || a.s.id.localeCompare(b.s.id));
  }
  // 我（以排班人員身分）可補充這一格的合作區；與資料庫規則相同：open 請求＋我是該區 status ok 的成員
  function jtHelpAreas(s) {
    if (!s || !me() || s.cancel || s.groupKey || !s.joint) return [];
    const ja = E.jointAreas(M, s);
    return AREAS.filter((a) => a !== s.area && ja.includes(a) && jtReqOf(s.id, a) && jtReqOf(s.id, a).st === 'open' && (memberOf(a) || {}).status === 'ok');
  }
  // 這筆排班紀錄（assign）我能不能移出：本區排班人員（照舊）或是「我所屬合作區補進的人」
  const jtCanRemoveHelp = (s, r) => !!(r && r.help && s && !s.groupKey && (memberOf(r.help) || {}).status === 'ok' && E.jointAreas(M, s).includes(r.help) && r.help !== s.area);
  function jtRemindHtml(area) {
    const L = jtPending(area);
    if (!L.length) return '';
    return `<section class="card jt-remind"><div class="row-h"><b>合作區請你們補充（${L.length} 件）</b></div>${L.slice(0, 6).map(({ r, s }) => {
      const got = jtHelpedCount(s.id, area);
      return `<a class="jt-rem-row" href="#/s/${esc(s.id)}"><span><b class="c-${esc(r.from)}">${esc(r.from)}</b> 請你們補 ${r.n} 人：${esc(slotName(s))}${got ? `（已補 ${got} 人）` : ''}</span>${r.msg ? `<span class="muted small">${esc(r.msg)}</span>` : ''}</a>`;
    }).join('')}${L.length > 6 ? `<span class="muted small">還有 ${L.length - 6} 件</span>` : ''}</section>`;
  }
  // 唯讀合作區名單＋請求／補充區塊（B4 專用）
  function jtSlotBlock(s, canEdit, helpAreas) {
    if (!s.joint || s.cancel) return '';
    const others = jtOthers(s), pr = jtProg(s);
    const rosterOf = (x) => {
      const ids = (M.asg[x.id] ? M.asg[x.id].p : []).map((id) => M.pById[id]).filter(Boolean);
      const lead = ids.filter((p) => E.canLead(p, x));
      const jzL = isJzSlot(x) ? slotLeadLabel(x.id) : ''; // v31：分隊顯示 ①②
      return `<div class="jt-part"><div class="row-h"><b class="c-${esc(x.area)}">${esc(jtUnit(x))}</b><span class="num small ${ids.length < E.slotNeed(M, x) ? 't-bad' : ''}">${ids.length}／${E.slotNeed(M, x)}</span></div>
        ${E.needsLead(x) ? `<div class="small"><span class="muted">${E.isCookSlot(x) ? '主廚' : '小組長'}：</span>${jzL ? esc(jzL) : lead.length ? esc(lead.map((p) => p.n).join('、')) : '<span class="t-warn">尚未排</span>'}</div>` : ''}
        <div class="small jt-names">${ids.length ? ids.map((p) => { const r = rec('assign', x.id, p.id); return `<span class="jt-name">${esc(p.n)}${r && r.help ? `<i>由${esc(r.help)}補</i>` : ''}</span>`; }).join('') : '<span class="muted">還沒有排人</span>'}</div></div>`;
    };
    let h = `<section class="card jt-box"><div class="row-h"><h2>合作區名單（唯讀）</h2>${tag('jt', '合作：與 ' + jtOtherLabel(s))}</div>
      <div class="muted small">本區 ${pr.n}／${pr.need}・合計 ${pr.tn}／${pr.tneed}。各單位各設自己的小組長；對方名單只能看，不能改。</div>
      ${others.map(rosterOf).join('')}</section>`;
    // 請求方：缺人時請合作區補充
    if (canEdit && !s.groupKey) {
      const short = Math.max(0, pr.need - pr.n);
      const cand = uniq(others.map((x) => x.area)).filter((a) => AREAS.includes(a) && a !== s.area);
      const reqs = cand.map((a) => jtReqOf(s.id, a)).filter(Boolean);
      const openReqs = reqs.filter((r) => r.st === 'open');
      const rows = openReqs.map((r) => `<div class="row-h jt-req-row"><span>已請 <b class="c-${esc(r.area)}">${esc(r.area)}</b> 補 ${r.n} 人（等待中${jtHelpedCount(s.id, r.area) ? `，已補 ${jtHelpedCount(s.id, r.area)} 人` : ''}）${r.msg ? `<span class="muted small"> · ${esc(r.msg)}</span>` : ''}</span>
        <button type="button" class="btn sm bad-out" data-act="jt-req-cancel" data-sid="${esc(s.id)}" data-area="${esc(r.area)}">取消請求</button></div>`).join('');
      const doneRows = reqs.filter((r) => r.st === 'done').map((r) => `<div class="muted small">${esc(r.area)} 已補完（原請求 ${r.n} 人）</div>`).join('');
      const freeAreas = cand.filter((a) => !openReqs.some((r) => r.area === a));
      const form = freeAreas.length && short > 0 ? `<div class="jt-req-form">
          <div class="grid2">
            <label>請哪一區補充${freeAreas.length > 1 ? `<select id="jtArea">${freeAreas.map((a) => `<option>${esc(a)}</option>`).join('')}</select>` : `<input id="jtArea" type="text" value="${esc(freeAreas[0])}" readonly>`}</label>
            <label>補幾人<input id="jtN" type="number" min="1" max="50" value="${Math.min(50, short)}"></label>
          </div>
          <label>備註（選填）<input id="jtMsg" type="text" maxlength="200" placeholder="例如：需要會洗碗的坤眾"></label>
          <button type="button" class="btn pri" data-act="jt-req-send" data-sid="${esc(s.id)}">請合作區補充</button></div>` : '';
      if (rows || doneRows || form) h += `<section class="card jt-box jt-req"><h2>請合作區補充</h2>${rows}${doneRows}${form}</section>`;
    }
    // 被請求方：補充模式提示
    for (const a of helpAreas || []) {
      const r = jtReqOf(s.id, a); if (!r) continue;
      const got = jtHelpedCount(s.id, a);
      h = `<section class="card jt-help"><div class="row-h"><b><span class="c-${esc(s.area)}">${esc(s.area)}</span> 請 <span class="c-${esc(a)}">${esc(a)}</span> 補 ${r.n} 人</b><span class="num ${got >= r.n ? 't-ok' : ''}">已補 ${got}／${r.n}</span></div>
        <div class="small">補充模式：右側列出 ${esc(a)} 的人員，加入後會算進 ${esc(s.area)} 這一格的名單，並標「由${esc(a)}補」。你只能移出自己補的人。${r.msg ? `<br>備註：${esc(r.msg)}` : ''}</div>
        <div class="act-bar2"><button type="button" class="btn pri-out" data-act="jt-done" data-sid="${esc(s.id)}" data-area="${esc(a)}">補充完成</button></div></section>` + h;
    }
    return h;
  }
  const myAreas = () => WORK_AREAS.filter((a) => { const m = memberOf(a); return m && m.status === 'ok'; });
  function defaultArea() {
    const lead = WORK_AREAS.find((a) => isLead(a));
    if (lead) return lead;
    const mine = myAreas().filter((a) => AREAS.includes(a));
    if (mine.length) return mine[0];
    const m0 = myAreas()[0];
    if (m0) return m0;
    const bp = myBoundPerson();
    if (bp && bp.p && AREAS.includes(bp.p.a)) return bp.p.a;
    return '瑞芳';
  }
  function detectRole() {
    const bp = myBoundPerson();
    const u = myUserRec() || {};
    const famCnt = Object.keys(u.family || {}).length;
    const leadAreas = me() ? WORK_AREAS.filter((a) => isLead(a)) : [];
    const schedAreas = me() ? myAreas() : [];
    const hasPersonal = !!(me() && (boundOk(bp) || (bp && bp.p && bp.status === 'pending') || famCnt > 0));
    let role = 'guest';
    if (isSysAdmin()) role = 'sysadmin';
    else if (isAdmin()) role = 'admin';
    else if (leadAreas.length) role = 'lead';
    else if (schedAreas.length) role = 'sched';
    else if (hasPersonal) role = 'member';
    else if (me()) role = 'unbound';
    return {
      role,
      primaryArea: leadAreas[0] || schedAreas[0] || defaultArea(),
      leadAreas,
      schedAreas,
      bp,
      famCnt,
      hasPersonal,
      isSysAdmin: isSysAdmin(),
      isCoordAdmin: isCoordAdmin()
    };
  }
  function activeRole() {
    const dr = detectRole();
    if (UI.viewAs === 'my' && me() && ['sysadmin', 'admin', 'lead', 'sched'].includes(dr.role)) return 'member';
    if (UI.viewAs === 'admin' && me() && dr.role === 'sysadmin') return 'admin';
    return dr.role;
  }
  function roleBadges(area) {
    const d = D();
    const seeded = !!(d.meta || {}).seeded;
    let allPendMem = 0;
    for (const wa of WORK_AREAS) {
      allPendMem += Object.values((d.members || {})[wa] || {}).filter((m) => m && m.status === 'pending').length;
    }
    const allPendBind = Object.values(d.users || {}).filter((u) => u && u.bindStatus === 'pending').length;
    const sysTotal = allPendMem + allPendBind;
    if (!seeded || !M) {
      return { submitted: 0, openProps: 0, clashes: 0, openCoord: 0, orphanBinds: 0, afterAreas: 0, a6Total: 0, pre: 0, approvals: 0, needVoteProps: 0, leadClashes: 0, myTodo: 0, allPendMem, allPendBind, sysTotal };
    }
    const a = WORK_AREAS.includes(area) ? area : defaultArea();
    let submitted = 0, afterAreas = 0;
    for (const wa of WORK_AREAS) {
      const hasItems = areaGroups(wa).length + areaDated(wa).length > 0;
      if (!hasItems) continue;
      const st = ((d.areas || {})[wa] || {}).status;
      if (st === 'submitted') submitted++;
      if (afterCount(wa) > 0) afterAreas++;
    }
    const props = propList().filter((p) => p.status !== 'resolved');
    const openProps = props.length;
    const clashes = ISS.filter(isClash).length;
    const openCoord = Object.values(d.coord || {}).filter((c) => c && c.st !== 'done').length;
    const orphanBinds = Object.values(d.users || {}).filter((u) => u && u.bindStatus === 'pending' && !AREAS.includes(u.bindArea)).length;
    const a6Total = submitted + openCoord + orphanBinds + afterAreas;

    const S = areaStats(a);
    const pendMem = Object.values((d.members || {})[a] || {}).filter((m) => m && m.status === 'pending').length;
    const pendBind = Object.values(d.users || {}).filter((u) => u && u.bindStatus === 'pending' && u.bindArea === a).length;
    const approvals = pendMem + pendBind;
    const needVoteProps = props.filter((p) => {
      const related = p.area === a || (Array.isArray(p.targetAreas) && p.targetAreas.includes(a));
      if (!related) return false;
      const v = (p.votes || {})[a];
      return !v || !v.st || v.st.includes('待');
    }).length;
    const myTodo = S.groups.filter((g) => isMineItem(a, kindOfGroup(g.gm.id)) && !g.done).length
      + S.dated.filter((x) => isMineItem(a, 'jz') && !x.done).length;
    return {
      submitted, openProps, clashes, openCoord, orphanBinds, afterAreas, a6Total,
      pre: S.pre, approvals, needVoteProps, leadClashes: S.clash, myTodo,
      allPendMem, allPendBind, sysTotal
    };
  }
  function renderGuestHits() {
    if (!M) return '';
    const q = String(UI.guestQ || '').trim();
    if (!q) return '<div class="muted small">請輸入名字（例：許明德、陳明），不用登入就能立即查看全年服務場次。</div>';
    const hits = M.people.filter((p) => (p.n || '').includes(q)).slice(0, 10);
    if (!hits.length) return '<div class="muted small">找不到符合「' + esc(q) + '」的人員，請試試單字或確認區別。</div>';
    return hits.map((p) => {
      const slots = (M.personSlots[p.id] || []).slice().sort((a, b) => a.ds - b.ds);
      const occ = E.occasions(slots).length;
      const next = slots[0];
      const gs = (M.personGroups[p.id] || []).map((g) => gmOf(g).name).join('、');
      return `<div class="bind-hit">
        <div><b>${esc(p.n)}</b> <span class="c-${esc(p.a)}" style="font-weight:700">${esc(p.a)}</span>${roleOf(p) ? ` <span class="muted small">· ${esc(roleOf(p))}</span>` : ''}
          <div class="muted small">116 年共 ${occ} 次服務（${slots.length} 場）${gs ? ' · ' + esc(gs) : ''}${next ? ' · 首場 ' + esc(dLabel(next)) : ''}</div></div>
        <button type="button" class="btn sm pri" data-act="person" data-pid="${+p.id}">看全年班表 →</button>
      </div>`;
    }).join('');
  }

  /* ---------------- 小工具 ---------------- */
  const WD = E.WD;
  const dLabel = (s) => `${E.fmtD(s.d)}${s.e && s.e !== s.d ? '–' + E.fmtD(s.e) : ''}（${WD[s.wd]}）`;
  const slotName = (s) => `${dLabel(s)}${s.label || s.cat}${s.label && !s.label.includes(s.cat) ? ' ' + s.cat : ''}`;
  function ago(t) {
    if (!t) return '';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return '剛剛'; if (m < 60) return m + ' 分鐘前';
    const h = Math.round(m / 60); if (h < 24) return h + ' 小時前';
    const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate();
  }
  const tag = (cls, t) => `<span class="tag ${cls}">${esc(t)}</span>`;
  function toast(t) { UI.toast = t; const el = $('#toast'); if (el) { el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, 3200); } }
  const need = (ok, msg) => { if (!ok) toast(msg || '沒有權限'); return ok; };
  function cnt(list) { let v = 0, n = 0; for (const c of list || []) { if (c.accepted) continue; if (c.lvl === '違規') v++; else n++; } return { v, n }; }
  const uniq = (a) => [...new Set(a)];
  const isClash = (c) => !c.accepted && c.lvl === '違規' && (c.rule === 'P1' || c.rule === 'P2');
  const isAreaClash = (c) => !c.accepted && c.lvl === '違規' && (c.rule === 'A1' || c.rule === 'A2');

  function groupIssues(gk) {
    const ids = new Set(groupSlots(gk).map((s) => s.id));
    const mem = new Set(M ? (E.getState().groups[gk] || []) : []);
    return uniq(ISS.filter((c) => c.slots.some((id) => ids.has(id)) && (c.pid == null || mem.has(c.pid))));
  }
  const slotIssuesOf = (sid) => bySlot[sid] || [];
  function personIssuesIn(pid, slotIds) {
    const S = new Set(slotIds);
    return (byPid[pid] || []).filter((c) => c.slots.some((id) => S.has(id)) || ['P5', 'P5b', 'P6'].includes(c.rule));
  }

  function groupLead(gk) {
    const meta = (D().groupMeta || {})[gk] || {};
    const memIds = E.getState().groups[gk] || [];
    // #16：組長必須仍是本組組員
    if (meta.leadPid && M.pById[+meta.leadPid] && memIds.includes(+meta.leadPid)) return M.pById[+meta.leadPid];
    const mem = memIds.map((id) => M.pById[id]).filter(Boolean);
    const gm = gmOf(gk);
    if (!gm || !mem.length) return null;
    if (gm.cat === '廚務') return mem.find((p) => /主廚/.test(p.cr || '')) || mem.find((p) => /大廚/.test(p.cr || '')) || null;
    if (gm.cat === '服務') return mem.find((p) => /服務組長/.test(p.lead || '')) || null;
    if (gm.cat === '禮節') return mem.find((p) => /禮節小組長/.test(p.lead || '')) || null;
    return mem.find((p) => /小組長|組長/.test((p.lead || '') + (p.zr || ''))) || null;
  }
  function ownerOfGroup(gm) {
    const k = kindOfGroup(gm.id);
    if (k === 'k') return '主廚';
    if (k === 'srv') return '人事組';
    if (k === 'lj') return '禮節小組長';
    return '區長';
  }
  function ownerOfSlot(s) { return s.cat === '大典前晚' ? '區長' : '輪值組'; }
  function isMineItem(area, kind) {
    if (isAdmin() || isLead(area)) return true;
    const m = memberOf(area);
    if (m && m.status === 'ok') return !m.scope || !!m.scope[kind];
    const bp = myBoundPerson();
    if (bp && bp.p && bp.status === 'ok') return bp.p.a === area;
    return false;
  }

  function evalInGroup(p, gk) {
    const G = groupSlots(gk), ids = new Set(G.map((s) => s.id));
    const list = (M.personSlots[p.id] || []).filter((x) => !ids.has(x.id)).concat(G).sort((a, b) => a.ds - b.ds);
    const iss = E.personIssues(M, p, list).filter((c) => c.slots.some((id) => ids.has(id)) || ['P5', 'P5b', 'P6'].includes(c.rule));
    const hard = iss.filter((c) => c.lvl === '違規'), soft = iss.filter((c) => c.lvl === '注意');
    const occN = E.occasions(list).length;
    return { p, hard, soft, occN, score: -hard.length * 1000 - soft.length * 10 - occN };
  }
  function evalInSlot(p, s) { const ev = E.evalCandidate(M, p, s); ev.occN = ev.occN + 1; return ev; }
  function evalSlotCand(p, s, curSet) {
    const ev = evalInSlot(p, s);
    if (!s.cat.startsWith('忠恕')) return ev;
    const isWd = s.cat === '忠恕平日';
    const prevJz = BASE.prevJz || [];
    const sameType = (j) => j.cat === s.cat;
    const sameBucket = (j) => (isWd ? j.cat === '忠恕平日' : j.cat !== '忠恕平日');
    let coopExact = 0, coopBucket = 0;
    if (curSet && curSet.size) {
      for (const j of prevJz) {
        if (!j.pids.includes(p.id)) continue;
        const shared = j.pids.filter((id) => curSet.has(id)).length;
        if (!shared) continue;
        if (sameType(j)) coopExact += shared;
        else if (sameBucket(j)) coopBucket += shared;
      }
    }
    const exactCnt = prevJz.filter((j) => sameType(j) && j.pids.includes(p.id)).length;
    const holCnt = !isWd ? prevJz.filter((j) => j.cat !== '忠恕平日' && j.pids.includes(p.id)).length : 0;
    const wd115 = p.wd115 || 0, hol115 = Math.max(0, (p.n115 || 0) - wd115);
    const hasRightExp = isWd ? (exactCnt > 0 || wd115 > 0) : (holCnt > 0 || hol115 > 0 || !!p.zr);
    const hasWrongOnly = isWd ? (!hasRightExp && hol115 > 0) : (!hasRightExp && wd115 > 0);
    let boost = coopExact * 80 + coopBucket * 40;
    if (exactCnt > 0) boost += 30 + Math.min(exactCnt, 5) * 3;
    else if (!isWd && holCnt > 0) boost += 15;
    else if (hasRightExp) boost += 12;
    else if (hasWrongOnly) boost -= 20;
    ev.score += boost;
    if (coopExact > 0) ev.lyNote = `去年${s.cat}同日搭檔`;
    else if (coopBucket > 0) ev.lyNote = '去年忠恕同日搭檔';
    else if (exactCnt > 0) ev.lyNote = `去年${s.cat} ${exactCnt} 次`;
    else if (isWd && wd115 > 0) ev.lyNote = `去年平日 ${wd115} 次`;
    else if (!isWd && hol115 > 0) ev.lyNote = `去年假日 ${hol115} 次`;
    return ev;
  }

  /* ---------------- 各區指標計算（供 B1 使用） ---------------- */
  function areaMetrics(area) {
    const activePeople = M.people.filter((p) => p.a === area && !p.off);
    const aSlots = M.slots.filter((s) => !s.cancel && s.area === area);
    let totalDemand = 0;
    // 聯合勤務（基新隊等）每一格的 need 已是本區分到的人數，不再乘 share（與 E.areaLoad 一致）
    for (const s of aSlots) totalDemand += E.slotNeed(M, s);
    const avgLoad = activePeople.length ? totalDemand / activePeople.length : 0;

    const envSrvSlots = aSlots.filter((s) => s.cat === '環境整理' || s.cat === '服務');
    const ljSlots = aSlots.filter((s) => s.cat === '禮節');
    const washSlots = aSlots.filter((s) => s.cat === '洗碗');
    const jzHol = aSlots.filter((s) => s.cat === '忠恕週六' || s.cat === '忠恕週日');
    const jzWd = aSlots.filter((s) => s.cat === '忠恕平日');
    const srvGrps = areaGroups(area).filter((g) => g.cat === '服務').map((g) => g.short);
    const ljGrps = areaGroups(area).filter((g) => g.cat === '禮節').map((g) => g.short);
    const heads = activePeople.filter((p) => /主廚/.test(p.cr || '')).length;
    const leaders = activePeople.filter((p) => /小組長|組長/.test((p.lead || '') + (p.zr || ''))).length;
    const avg115 = activePeople.length ? activePeople.reduce((a, p) => a + (p.n115 || 0), 0) / activePeople.length : 0;
    return {
      peopleCnt: activePeople.length, totalDemand, avgLoad,
      envSrvCnt: envSrvSlots.length, srvGrps,
      ljCnt: ljSlots.length, ljGrps,
      washCnt: washSlots.length,
      jzHol, jzWd, heads, leaders, avg115, aSlots
    };
  }
  function allAreaLoadRank() {
    return AREAS.map((a) => ({ area: a, avg: areaMetrics(a).avgLoad }))
      .sort((x, y) => y.avg - x.avg);
  }

  /* ---------------- 初始提案種子（B2 對應 data.js disc） ---------------- */
  function buildInitialProposals() {
    const now = Date.now();
    return {
      D10: {
        id: 'D10',
        type: '換區',
        area: '瑞芳',
        targetAreas: ['瑞芳', '新莊'],
        slotIds: ['S187'],
        title: '12/11 冬季大典前晚：瑞芳改由新莊負責',
        reason: '當天是明德班結班，明德班日只排新莊。結班當天本區有學員與輔導幹部要到，前晚再排人手會不夠。',
        byName: '瑞芳區長',
        byUid: 'seed',
        at: now - 86400000 * 3,
        status: 'waiting',
        step: 3,
        options: [
          {
            id: 'A', label: '甲 改由新莊',
            changes: { S187: { area: '新莊', lock: false } },
            affectedPeopleNote: '尚未排到個人',
            lockNote: '行事曆寫冬季瑞芳，需回報更正',
            needReply: ['新莊']
          },
          {
            id: 'B', label: '乙 瑞芳照排，避開明德班的人',
            changes: {},
            affectedPeopleNote: '瑞芳需避開明德班學員',
            lockNote: '不需更動行事曆',
            needReply: ['明德班班務']
          },
          {
            id: 'C', label: '丙 瑞芳與基隆＋新莊互換秋冬',
            changes: { S187: { area: '新莊', lock: false }, S185: { area: '瑞芳', lock: false, need: 12 }, S186: { cancel: true } },
            affectedPeopleNote: '兩場都要避開或重排',
            lockNote: '行事曆兩處需回報更正',
            needReply: ['基隆', '新莊']
          }
        ],
        votes: {
          瑞芳: { st: '同意甲', by: '瑞芳區長', at: now - 86400000 * 2 },
          新莊: { st: '待回覆', at: now - 86400000 * 2 }
        },
        talk: {
          t1: { who: '瑞芳區長', area: '瑞芳', at: now - 86400000 * 3, text: '結班當天本區有學員與輔導幹部要到，前晚再排人手會不夠。' },
          t2: { who: '排班總召', area: '總召', at: now - 86400000 * 2, text: '新莊全年人均次數較低，多一場仍低於各區平均。已請新莊確認當晚能出的人數。' },
          t3: { who: '系統', area: '系統', at: now - 86400000, text: '行事曆 11/10 版把冬季大典前晚列為瑞芳並已鎖定。採用甲或丙時會解除鎖定，並提醒回報行事曆更正。' }
        }
      },
      D16: {
        id: 'D16',
        type: '調整人數',
        area: '總召',
        targetAreas: ['內湖', '瑞芳', '三重', '機動'],
        slotIds: ['S036', 'S097', 'S101', 'S105', 'S109'],
        title: '心靈成長班 2.0（玉和）四個週六，廚務怎麼排',
        reason: '行事曆 11/10 版新增 8/14、9/18、10/16、11/20，廚務尚未安排，四天都和環境整理同日。',
        byName: '排班總召',
        byUid: 'seed',
        at: now - 86400000 * 4,
        status: 'discussing',
        step: 2,
        options: [
          {
            id: 'A', label: '甲 機動組承接四場',
            changes: {},
            extraSlots: {
              EX_D16_1: { id: 'EX_D16_1', d: '2027-08-14', e: '2027-08-14', cat: '廚務', area: '機動', grp: '機動', need: 8, share: 1, loc: '天達堂', label: '心靈成長班 2.0', src: '提案D16' },
              EX_D16_2: { id: 'EX_D16_2', d: '2027-09-18', e: '2027-09-18', cat: '廚務', area: '機動', grp: '機動', need: 8, share: 1, loc: '天達堂', label: '心靈成長班 2.0', src: '提案D16' },
              EX_D16_3: { id: 'EX_D16_3', d: '2027-10-16', e: '2027-10-16', cat: '廚務', area: '機動', grp: '機動', need: 8, share: 1, loc: '天達堂', label: '心靈成長班 2.0', src: '提案D16' },
              EX_D16_4: { id: 'EX_D16_4', d: '2027-11-20', e: '2027-11-20', cat: '廚務', area: '機動', grp: '機動', need: 8, share: 1, loc: '天達堂', label: '心靈成長班 2.0', src: '提案D16' }
            },
            affectedPeopleNote: '機動組全年多 4 場',
            lockNote: '新增 4 格機動組廚務',
            needReply: ['機動']
          },
          {
            id: 'B', label: '乙 採分菜制（每場 1 位指導）',
            changes: {},
            extraSlots: {
              EX_D16_1: { id: 'EX_D16_1', d: '2027-08-14', e: '2027-08-14', cat: '協辦', area: '機動', grp: '', need: 1, share: 1, loc: '天達堂', label: '心靈成長班 2.0 分菜指導', src: '提案D16' },
              EX_D16_2: { id: 'EX_D16_2', d: '2027-09-18', e: '2027-09-18', cat: '協辦', area: '機動', grp: '', need: 1, share: 1, loc: '天達堂', label: '心靈成長班 2.0 分菜指導', src: '提案D16' },
              EX_D16_3: { id: 'EX_D16_3', d: '2027-10-16', e: '2027-10-16', cat: '協辦', area: '機動', grp: '', need: 1, share: 1, loc: '天達堂', label: '心靈成長班 2.0 分菜指導', src: '提案D16' },
              EX_D16_4: { id: 'EX_D16_4', d: '2027-11-20', e: '2027-11-20', cat: '協辦', area: '機動', grp: '', need: 1, share: 1, loc: '天達堂', label: '心靈成長班 2.0 分菜指導', src: '提案D16' }
            },
            affectedPeopleNote: '不占廚務組場次，每場僅 1 位儲備廚師',
            lockNote: '需班務提供自理名單',
            needReply: ['機動', '班務']
          }
        ],
        votes: { 總召: { st: '同意乙', by: '排班總召', at: now - 86400000 * 3 } },
        talk: {
          t1: { who: '排班總召', area: '總召', at: now - 86400000 * 3, text: '先以分菜制 vs 機動組整組支援進行試算，請各區評估儲備廚師人選。' }
        }
      },
      D1: {
        id: 'D1',
        type: '換區',
        area: '內湖',
        targetAreas: ['內湖', '機動'],
        slotIds: ['S007', 'S180'],
        title: '2/27 內湖廚務 1 組與忠恕週六大區同一天',
        reason: '115 手冊已排 2/27 內湖廚務 1 組於道院，與改期後的 2/27 忠恕週六大區（內湖）同一天，觸發同區同日兩項違規。',
        byName: '內湖區長',
        byUid: 'seed',
        at: now - 86400000 * 2,
        status: 'discussing',
        step: 3,
        options: [
          {
            id: 'A', label: '甲 廚務 1 組改由機動組支援',
            changes: { S007: { area: '機動', grp: '機動', lock: false } },
            affectedPeopleNote: '內湖 1 組釋出 8 人次回到週六大區',
            lockNote: '解除 115 手冊鎖定',
            needReply: ['內湖', '機動']
          },
          {
            id: 'B', label: '乙 維持現狀（內湖兼顧兩項，標為例外）',
            changes: {},
            affectedPeopleNote: '內湖當天需同時出廚務 1 組與週六大區',
            lockNote: '維持 115 手冊原案',
            needReply: ['內湖']
          }
        ],
        votes: { 內湖: { st: '待回覆', at: now - 86400000 } },
        talk: {
          t1: { who: '系統', area: '系統', at: now - 86400000, text: '依規則 A1，同區同日同時有廚務 1 組與忠恕週六大區會列為違規。' }
        }
      },
      D2: {
        id: 'D2',
        type: '合併支援',
        area: '交通隊',
        targetAreas: ['瑞芳', '內湖', '三重'],
        slotIds: ['S200', 'S201'],
        title: '3/21 天達交通隊與道院交通（聯合二中隊）名單重疊',
        reason: '名冊僅 10 位具交通角色，3/21 同日兩處皆需交通人力，無法由同一批人兼兩地。',
        byName: '排班總召',
        byUid: 'seed',
        at: now - 86400000 * 2,
        status: 'discussing',
        step: 2,
        options: [
          {
            id: 'A', label: '甲 道院交通由各區支援另補 8 人',
            changes: { S201: { need: 8 } },
            affectedPeopleNote: '不拆天達交通隊，道院交通由問卷「可指揮/接駁」者補齊',
            lockNote: '不影響行事曆日期',
            needReply: ['瑞芳', '內湖']
          },
          {
            id: 'B', label: '乙 降為基本需求 6 人',
            changes: { S201: { need: 6 } },
            affectedPeopleNote: '減少 2 位支援需求',
            lockNote: '需與道院交通組確認',
            needReply: ['道院交通組']
          }
        ],
        votes: {},
        talk: {}
      },
      P_1170204: {
        id: 'P_1170204',
        type: '換區',
        area: '內湖',
        targetAreas: ['內湖', '基隆'],
        slotIds: ['S076'],
        title: '117/2/4 忠恕廚務：內湖 1 組改基隆 6 組',
        reason: '11/3 籌備會決議調整，避免內湖連日出勤。',
        byName: '排班總召',
        byUid: 'seed',
        at: now - 86400000 * 10,
        status: 'resolved',
        step: 6,
        chosen: 'A',
        resolvedBy: '籌備會決議',
        resolvedAt: now - 86400000 * 9,
        options: [
          { id: 'A', label: '甲 改由基隆 6 組承接', changes: {}, affectedPeopleNote: '已由基隆 6 組接手', lockNote: '已更新總表', needReply: ['基隆'] }
        ],
        votes: { 內湖: { st: '同意甲', by: '內湖區長' }, 基隆: { st: '同意甲', by: '基隆區長' } },
        talk: { t1: { who: '排班總召', area: '總召', at: now - 86400000 * 9, text: '已依決議套用至 116 草案總表。' } }
      }
    };
  }

  /* ---------------- B2 多方案影響試算引擎 ---------------- */
  function simulateProposalOption(prop, opt) {
    const d = D();
    const baseSt = E.getState();
    const baseConflicts = ISS.filter((c) => !c.accepted && c.lvl === '違規' && ['A1', 'A2', 'P1', 'P2'].includes(c.rule)).length;
    const baseViols = new Set(ISS.filter((c) => !c.accepted && c.lvl === '違規').map((c) => c.key));
    const baseNotices = new Set(ISS.filter((c) => !c.accepted && c.lvl === '注意').map((c) => c.key));

    const nextEdits = Object.assign({}, d.edits || {});
    for (const sid in opt.changes || {}) {
      nextEdits[sid] = Object.assign({}, nextEdits[sid] || {}, opt.changes[sid]);
    }
    const nextExtra = Object.assign({}, d.extra || {}, opt.extraSlots || {});

    const simSt = Object.assign({}, baseSt, { edits: nextEdits, extra: nextExtra });
    let m2, iss2;
    try {
      E.setState(simSt);
      m2 = E.buildModel();
      iss2 = E.allIssues(m2).filter((c) => !((d.acks || {})[c.key] && d.acks[c.key].st === '接受例外'));
    } finally { E.setState(baseSt); } // #17：不論成敗都還原基準狀態

    const nextConflicts = iss2.filter((c) => c.lvl === '違規' && ['A1', 'A2', 'P1', 'P2'].includes(c.rule)).length;
    const addedViols = iss2.filter((c) => c.lvl === '違規' && !baseViols.has(c.key));
    const addedNotices = iss2.filter((c) => c.lvl === '注意' && !baseNotices.has(c.key));

    // 各區場次增減
    const cnt0 = {}, cnt2 = {};
    for (const a of WORK_AREAS) { cnt0[a] = 0; cnt2[a] = 0; }
    for (const s of M.slots) if (!s.cancel && cnt0[s.area] !== undefined) cnt0[s.area]++;
    for (const s of m2.slots) if (!s.cancel && cnt2[s.area] !== undefined) cnt2[s.area]++;
    const areaDiffs = [];
    for (const a of WORK_AREAS) {
      const df = cnt2[a] - cnt0[a];
      if (df !== 0) areaDiffs.push({ area: a, diff: df });
    }

    // 各區負擔變化（人均需求、假日／平日次），協調時說明負擔怎麼移動
    const loadDiffs = [];
    try {
      const L0 = E.areaLoad(M), L2 = E.areaLoad(m2);
      for (const a of WORK_AREAS) {
        const o0 = L0.rows[a], o2 = L2.rows[a];
        if (!o0 || !o2 || (o0.need === o2.need && o0.hol === o2.hol && o0.wk === o2.wk)) continue;
        loadDiffs.push({ area: a, perCap0: o0.perCap, perCap2: o2.perCap, ratio0: o0.ratio, ratio2: o2.ratio, hol0: o0.hol, hol2: o2.hol, wk0: o0.wk, wk2: o2.wk });
      }
    } catch (e) { /* 只影響說明列 */ }

    // 受影響的已排人數與鎖定狀況
    let assignedHit = 0, lockedSrcs = [];
    const checkIds = uniq((prop.slotIds || []).concat(Object.keys(opt.changes || {})));
    for (const sid of checkIds) {
      const s = M.byId[sid];
      if (!s) continue;
      assignedHit += (M.asg[sid] ? M.asg[sid].p.length : 0);
      if (s.lock && opt.changes && opt.changes[sid]) lockedSrcs.push(`${s.src || '已鎖定'}（${slotName(s)}）`);
    }

    return {
      baseConflicts, nextConflicts,
      addedViols, addedNotices,
      areaDiffs, loadDiffs,
      lockedText: opt.lockNote || (lockedSrcs.length ? `原為「${lockedSrcs[0]}」，採用時將解除鎖定` : '不需更動已鎖定行事曆'),
      assignedHit,
      peopleText: (assignedHit ? `影響已排 ${assignedHit} 人次，需確認或通知` : '尚未排到個人') + (opt.affectedPeopleNote && !(assignedHit && /尚未排到個人/.test(opt.affectedPeopleNote)) ? `（${opt.affectedPeopleNote}）` : ''),
      needReplyText: (opt.needReply && opt.needReply.length) ? opt.needReply.join('、') : (areaDiffs.map((x) => x.area).join('、') || prop.area)
    };
  }

  /* ---------------- 寫入操作 ---------------- */
  const stamp = (extra) => Object.assign({ by: me().uid, n: String(me().name || '').slice(0, 40), at: Date.now() }, extra || {});
  // logOp(area, msg, undoList)：undoList 為 mkUndo() 產生的陣列 [{p, v, a}]；舊版「路徑為鍵」的物件不再接受
  function logOp(area, msg, undo) {
    const id = store.pushId();
    const rec = { uid: me().uid, name: String(me().name || '').slice(0, 40), at: Date.now(), area: String(area || '').slice(0, 12), msg: String(msg || '').slice(0, 300) };
    if (Array.isArray(undo) && undo.length) rec.undo = undo;
    else if (undo && !Array.isArray(undo)) console.error('logOp：undo 必須是 mkUndo() 產生的陣列', undo);
    return { ['log/' + id]: rec };
  }
  // #11：送出後的每一筆變更各寫一個鍵 areas/{area}/changes/{id}（一人一筆，不再 read-modify-write）；
  // 舊資料的數字 after 仍會計入。送出／確認／退回會整個覆寫 areas/{area}，changes 一併清空。
  function touchArea(area) {
    const a = (D().areas || {})[area];
    return a && (a.status === 'submitted' || a.status === 'confirmed') && me()
      ? { ['areas/' + area + '/changes/' + store.pushId()]: { at: Date.now(), by: String(me().name || '').slice(0, 40) } } : {};
  }
  function afterCount(area) {
    const a = (D().areas || {})[area] || {};
    return (+a.after || 0) + Object.keys(a.changes && typeof a.changes === 'object' ? a.changes : {}).length;
  }
  function addPerson(kind, key, pid, area, label) {
    const p = M.pById[pid];
    if (!p) return;
    if (kind === 'assign' && M.byId[key] && M.byId[key].cancel) return toast('這一格已取消，不能再排人');
    const pre = isPreFor(area);
    const path = `${kind}/${key}/${pid}`;
    const up = { [path]: stamp(pre ? { pre: true } : null) };
    store.update(Object.assign(up, logOp(area, `${label} ${pre ? '預排' : '加入'} ${p.n}`, mkUndo(up)), touchArea(area)));
    toast(pre ? `已預排 ${p.n}，等 ${area} 區長確認` : `已加入 ${p.n}`);
  }
  // 組員離開某組時，同時清掉指向他的組長／禮節崗位（同一次原子寫入，#16）
  function metaCleanup(gk, pid) {
    const up = {}, meta = (D().groupMeta || {})[gk] || {};
    if (meta.leadPid != null && +meta.leadPid === +pid) up[`groupMeta/${gk}/leadPid`] = null;
    for (const post of RITUAL_POSTS) if (meta.posts && meta.posts[post] != null && +meta.posts[post] === +pid) up[`groupMeta/${gk}/posts/${post}`] = null;
    if (meta.roles && typeof meta.roles === 'object' && meta.roles[pid] != null) up[`groupMeta/${gk}/roles/${+pid}`] = null; // v23 負責角色
    return up;
  }
  function removePerson(kind, key, pid, area, label) {
    const p = M.pById[pid], path = `${kind}/${key}/${pid}`;
    const up = Object.assign({ [path]: null }, kind === 'groups' ? metaCleanup(key, pid) : {}, kind === 'assign' ? slotMetaNulls(D(), key, pid) : {});
    store.update(Object.assign(up, logOp(area, `${label} 移出 ${p ? p.n : pid}`, mkUndo(up)), touchArea(area)));
    toast(`已移出 ${p ? p.n : ''}`);
  }
  // confirmPre 內含權限檢查（#6、C-05）：只有該區區長；六區以外單位總召可確認
  function confirmPre(kind, key, pid, area, label) {
    if (!need(canConfirmPre(area), '預排必須由該區區長確認')) return false;
    const r = rec(kind, key, pid); if (!r) return false;
    const next = Object.assign({}, r); delete next.pre; next.okBy = String(me().name || '').slice(0, 40); next.okAt = Date.now();
    const p = M.pById[pid];
    store.update(Object.assign({ [`${kind}/${key}/${pid}`]: next }, logOp(area, `${label} 確認預排 ${p ? p.n : pid}`)));
    toast('已確認');
    return true;
  }
  function seedDefaults() {
    const up = {
      'meta/seeded': { at: Date.now(), by: me() ? me().name : '本機試用', from: BASE.version },
      'meta/version': draftVer()
    };
    for (const gm of BASE.groupsMeta) for (const pid of BASE.defaultGroups[gm.id] || []) up[`groups/${gm.id}/${pid}`] = { by: 'seed', n: '115 年名單', at: Date.now() };
    if (!Object.keys(D().proposals || {}).length) {
      const initP = buildInitialProposals();
      for (const id in initP) up['proposals/' + id] = initP[id];
    }
    return store.update(up);
  }
  /* 總召開 App 時自動檢查並補寫新規則依賴的節點（acl、leads、config）。
   * acl/g/{gk}={a,k}、acl/s/{sid}={a, j?}、acl/p/{pid}=區、leads/{uid}=true（目前任一區的區長）、config/autoApproveBind */
  const adminSyncTried = new Set();
  function expectedAdminNodes() {
    const want = {};
    for (const gm of BASE.groupsMeta) want['acl/g/' + gm.id] = { a: gm.area, k: kindOfGroup(gm.id) };
    // v22 合作格：acl/s/{sid}={a, j}，j＝同組其他分擔單位的區（不含自己的區；非合作不寫 j）
    for (const s of M.slots) {
      if (!RE_SID.test(s.id)) continue;
      const w = { a: s.area };
      if (s.joint) {
        const j = {};
        for (const a of E.jointAreas(M, s)) if (a && a !== s.area) j[a] = true;
        if (Object.keys(j).length) w.j = j;
      }
      want['acl/s/' + s.id] = w;
    }
    for (const p of M.people) if (E.PERSON_AREAS.includes(p.a)) want['acl/p/' + p.id] = p.a;
    const leads = {};
    for (const a in D().members || {}) for (const uid in D().members[a] || {}) { const m = D().members[a][uid]; if (m && m.role === 'lead' && m.status === 'ok') leads[uid] = true; }
    return { want, leads };
  }
  function adminSyncMap() {
    if (!isAdmin() || !M || !(D().meta || {}).seeded) return null;
    const up = {};
    const { want, leads } = expectedAdminNodes();
    const have = D().acl || {};
    for (const p in want) if (!sameVal(getPath({ acl: have }, p), want[p])) up[p] = want[p];
    for (const sec of ['g', 's', 'p']) for (const k in have[sec] || {}) if (!(('acl/' + sec + '/' + k) in want)) up['acl/' + sec + '/' + k] = null;
    for (const uid in leads) if ((D().leads || {})[uid] !== true) up['leads/' + uid] = true;
    for (const uid in D().leads || {}) if (!leads[uid]) up['leads/' + uid] = null;
    if (typeof (D().config || {}).autoApproveBind !== 'boolean') up['config/autoApproveBind'] = CFG.autoApproveBind !== false;
    return Object.keys(up).length ? up : null;
  }
  function ensureAdminNodes() {
    if (store.mode === 'firebase' && (!store.authReady || !store.online)) return;
    const up = adminSyncMap(); if (!up) return;
    const sig = JSON.stringify(up);
    if (adminSyncTried.has(sig)) return; // 同一份差異只送一次，避免權限錯誤時無限重送
    adminSyncTried.add(sig);
    setTimeout(() => store.update(up), 0);
  }

  /* M8 姓名綁定、加入名冊、代管家人 */
  // 同一名冊人員已被其他帳號綁定生效（#13）
  const boundByOther = (pid) => Object.entries(D().users || {}).some(([uid, u]) => u && +u.pid === +pid && u.bindStatus === 'ok' && (!me() || uid !== me().uid));
  function bindPersonToMe(pid) {
    if (!me()) return toast('請先登入');
    const p = M.pById[+pid]; if (!p) return;
    const dup = boundByOther(p.id);
    const auto = autoApproveBind(), boss = isAdmin() || isLead(p.a);
    const okNow = !dup && (auto || boss);
    const uid = me().uid;
    store.update({
      [`users/${uid}/pid`]: +pid,
      [`users/${uid}/bindStatus`]: okNow ? 'ok' : 'pending',
      [`users/${uid}/bindArea`]: p.a,
      [`users/${uid}/bindAt`]: Date.now(),
      [`users/${uid}/bindOkBy`]: okNow ? (boss ? String(me().name || '').slice(0, 40) : '測試期自動生效') : null
    });
    toast(dup ? `「${p.n}」已被其他帳號綁定，已送出申請，待 ${p.a} 區長確認` : okNow ? `已綁定為 ${p.n}（${p.a}）` : `已送出「${p.n}」綁定申請，待 ${p.a} 區長確認`);
  }
  // 新名冊編號：8 位數亂數（不與 data.js 1–377 衝突，兩人同時申請也不會撞號；寫入前再檢查一次）
  function newPersonId(extraUsed) {
    const used = (id) => !!(M.pById[id] || (D().addedPeople || {})[id] || (extraUsed && extraUsed.has(id)));
    for (let i = 0; i < 40; i++) {
      const r = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto.getRandomValues(new Uint32Array(1))[0] : Math.floor(Math.random() * 4294967296);
      const id = 10000000 + (r % 89999999);
      if (!used(id)) { if (extraUsed) extraUsed.add(id); return id; }
    }
    return 0;
  }
  function createRosterPersonFromFinder(d) {
    const owner = d.kind === 'groups' ? gmOf(d.key) : d.kind === 'assign' ? M.byId[d.key] : null;
    if (!owner) return;
    const permKind = d.kind === 'groups' ? kindOfGroup(d.key) : 'jz';
    if (!need(can(owner.area, permKind))) return;
    if (d.join === '1' && d.kind === 'assign' && owner.cancel) return toast('這一格已取消，不能再排人');
    const rawNames = ($('#fNewPerName') && $('#fNewPerName').value) || '';
    const names = splitQueryTerms(rawNames).map((s) => s.slice(0, 20)).filter(Boolean);
    if (!names.length) return toast('請輸入姓名');
    const targetAreaRaw = ($('#fNewPerArea') && $('#fNewPerArea').value) || owner.area;
    const targetArea = E.PERSON_AREAS.includes(targetAreaRaw) ? targetAreaRaw : '瑞芳';
    const sxRaw = ($('#fNewPerSx') && $('#fNewPerSx').value) || '';
    const sx = sxRaw === '乾' || sxRaw === '坤' ? sxRaw : '';
    const note = String((($('#fNewPerNote') && $('#fNewPerNote').value) || '排班人員新增名冊')).trim().slice(0, 60) || '排班人員新增名冊';
    const uid = me().uid, pre = isPreFor(owner.area), join = d.join === '1';
    const up = {}, joinPaths = [], usedIds = new Set();
    let created = 0, joined = 0, skipped = 0;
    const curIds = finderCtx ? finderCtx.inIds : new Set();
    for (const nm of names) {
      const existing = M.people.find((p) => p.n === nm && p.a === targetArea && !p.off);
      if (existing) {
        if (join && !curIds.has(existing.id)) {
          const pth = `${d.kind}/${d.key}/${existing.id}`;
          up[pth] = stamp(pre ? { pre: true } : null);
          joinPaths.push(pth);
          joined++;
        } else {
          skipped++;
        }
        continue;
      }
      const newId = newPersonId(usedIds);
      if (!newId) return toast('無法產生名冊編號，請稍後再試');
      up[`addedPeople/${newId}`] = {
        id: newId, n: nm, a: targetArea, sx,
        src: 'N', note, status: 'ok', by: uid, at: Date.now()
      };
      created++;
      if (join) {
        const pth = `${d.kind}/${d.key}/${newId}`;
        up[pth] = stamp(pre ? { pre: true } : null);
        joinPaths.push(pth);
        joined++;
      }
    }
    if (!created && !joined) return toast(skipped ? '名冊已有同名人員且已在此名單內' : '沒有可新增的人員');
    const lbl = d.label || (d.kind === 'groups' ? owner.name : slotName(owner));
    const logMsg = created
      ? `${lbl} 新增名冊 ${created} 人${joined ? `並${pre ? '預排' : '加入'} ${joined} 人` : ''}`
      : `${lbl} ${pre ? '預排' : '加入'} ${joined} 人`;
    const undo = joinPaths.length ? mkUndo(up, joinPaths) : undefined;
    if ($('#fNewPerName')) $('#fNewPerName').value = '';
    if ($('#fNewPerNote')) $('#fNewPerNote').value = '';
    if (join) { if (UI.out) UI.outQ = ''; else UI.q = ''; }
    UI.newPerOpen = false;
    store.update(Object.assign(up, logOp(owner.area, logMsg, undo), join ? touchArea(owner.area) : null));
    const parts = [];
    if (created) parts.push(`已新增名冊 ${created} 人`);
    if (joined) parts.push(`${pre ? '預排' : '加入'} ${joined} 人`);
    if (skipped) parts.push(`${skipped} 人已在名單`);
    toast(parts.join('，'));
  }
  function applyNewPerson(name, area, sx, note) {
    if (!me()) return toast('請先登入');
    name = String(name || '').trim().slice(0, 20);
    if (!name) return toast('請輸入姓名');
    if (!E.PERSON_AREAS.includes(area)) area = '瑞芳';
    const newId = newPersonId();
    if (!newId) return toast('無法產生名冊編號，請稍後再試');
    const okNow = autoApproveBind() || isAdmin() || isLead(area);
    const uid = me().uid;
    const person = {
      id: newId, n: name, a: area, sx: sx === '乾' || sx === '坤' ? sx : '',
      src: 'N', note: String(note || 'M8 申請加入名冊').slice(0, 60),
      status: okNow ? 'ok' : 'pending', by: uid, at: Date.now()
    };
    store.update(Object.assign({
      [`addedPeople/${newId}`]: person,
      [`users/${uid}/pid`]: newId,
      [`users/${uid}/bindStatus`]: okNow ? 'ok' : 'pending',
      [`users/${uid}/bindArea`]: person.a,
      [`users/${uid}/bindAt`]: Date.now(),
      [`users/${uid}/bindOkBy`]: okNow ? (isAdmin() || isLead(area) ? String(me().name || '').slice(0, 40) : '測試期自動生效') : null
    }, logOp(person.a, `申請新增名冊與綁定：${name}`)));
    toast(okNow ? `已將 ${name} 加入名冊並綁定` : `已送出「${name}」加入名冊申請`);
  }
  function toggleFamily(pid, add) {
    if (!me()) return;
    const uid = me().uid, p = M.pById[+pid];
    if (!p) return;
    // #26：代管家人只是自己的快捷清單（班表本來就公開、不含任何權限）；仍限制對象：不能是自己、不重複、最多 10 位
    const bp = myBoundPerson(), fam = (myUserRec() || {}).family || {};
    if (add) {
      if (bp && bp.p && bp.p.id === p.id) return toast('這是您自己的姓名，不用加入代管');
      if (fam[p.id]) return toast(`${p.n} 已經在代管清單`);
      if (Object.keys(fam).length >= 10) return toast('代管家人最多 10 位');
    }
    store.set(`users/${uid}/family/${pid}`, add ? { pid: +pid, n: p.n, a: p.a, at: Date.now() } : null);
    toast(add ? `已加入代管家人：${p.n}` : `已移除代管：${p.n}`);
  }
  function approveBind(uid, allow) {
    const u = (D().users || {})[uid]; if (!u) return;
    const area = u.bindArea || '瑞芳';
    if (!need(isLead(area) || isAdmin())) return;
    // 新名冊申請（addedPeople）一併核准或退回（#14）
    const ap = u.pid && (D().addedPeople || {})[u.pid];
    const apUp = ap && ap.status && ap.status !== (allow ? 'ok' : 'rejected') ? { [`addedPeople/${u.pid}/status`]: allow ? 'ok' : 'rejected' } : {};
    const nm = String(me().name || '').slice(0, 40);
    if (allow) {
      store.update(Object.assign({
        [`users/${uid}/bindStatus`]: 'ok',
        [`users/${uid}/bindOkBy`]: nm,
        [`users/${uid}/bindOkAt`]: Date.now()
      }, apUp, logOp(area, `確認 ${u.name} 綁定名冊姓名`)));
      toast('已確認姓名綁定');
    } else {
      store.update(Object.assign({
        [`users/${uid}/bindStatus`]: 'rejected',
        [`users/${uid}/bindOkBy`]: nm
      }, apUp, logOp(area, `退回 ${u.name} 姓名綁定申請`)));
      toast('已退回綁定申請');
    }
  }

  /* B6 禮節崗位、組長、移組、帶入去年 */
  function bringLastYearGroup(gk) {
    const gm = gmOf(gk); if (!gm || !need(can(gm.area, kindOfGroup(gk)))) return;
    const cur = new Set(E.getState().groups[gk] || []);
    let ids = (BASE.defaultGroups[gk] || []).filter((id) => !cur.has(id) && M.pById[id] && !M.pById[id].off);
    let fromNote = '115 年名單';
    if (!ids.length && gm.cat === '禮節') {
      // 禮節隊在 BASE.defaultGroups 為空時，依 115 年禮節經驗與交錯均分規則建議帶入
      const cands = M.people.filter((p) => p.a === gm.area && !p.off && p.li && !E.isHeadCook(p));
      cands.sort((a, b) => (/禮節小組長/.test(b.lead || '') - /禮節小組長/.test(a.lead || '')) || (b.n115 || 0) - (a.n115 || 0));
      const is1 = gk.endsWith('1'), is2 = gk.endsWith('2');
      const picked = (is1 || is2) ? cands.filter((_, i) => (is1 ? i % 2 === 0 : i % 2 === 1)) : cands;
      ids = picked.slice(0, gm.need || 12).map((p) => p.id).filter((id) => !cur.has(id));
      fromNote = '115 年禮節經驗名單';
    }
    if (!ids.length) return toast('沒有可再帶入的人員');
    const up = {}, pre = isPreFor(gm.area); for (const id of ids) up[`groups/${gk}/${id}`] = stamp(pre ? { pre: true } : null);
    store.update(Object.assign(up, logOp(gm.area, `${gm.name} 帶入${fromNote} ${ids.length} 人`), touchArea(gm.area)));
    toast(`已補上 ${ids.length} 人（${fromNote}）`);
  }
  /* ---------------- v23 職務設定（負責角色／負責職掌） ----------------
   * 依服務手冊「負責角色」「負責職掌」欄：groupMeta/{gk}/leadPid＝負責職掌「組長」；
   * groupMeta/{gk}/roles/{pid}＝負責角色（多個以「、」串接，≤80 字）。舊版 posts（6 大崗位）只讀相容。 */
  const GROUP_ROLES = {
    '廚務': { multi: false, list: [['主廚'], ['大廚'], ['二廚']] },
    '禮節': { multi: true, list: [['操持'], ['參駕'], ['燒香禮', ['乾', '坤']], ['請壇禮', ['上', '下']], ['辦道禮', ['上', '下']], ['獻供人員', ['上執', '下執', '立接', '跪接', '助端', '端果']], ['三寶講述'], ['道義開釋'], ['填表/掛號']] },
    '服務': { multi: true, list: [] },
    '交通': { multi: true, list: [['司機'], ['指揮']] },
    '忠恕': { multi: true, list: [['導覽'], ['接駁']] } // 忠恕輪值依日期勤務（slotMeta）
  };
  const ROLE_MAX = 80, ROLE_OTHER_MAX = 20;
  const roleCatOf = (cat) => GROUP_ROLES[cat] || { multi: true, list: [] };
  const splitRoles = (str) => String(str == null ? '' : str).split(/[、,，;；\n]+/).map((x) => x.trim()).filter(Boolean);
  // 「請壇禮上)」「請壇禮（上）」→「請壇禮(上)」；「填表／掛號」→「填表/掛號」
  function normRole(r) {
    let t = String(r == null ? '' : r).replace(/[（]/g, '(').replace(/[）]/g, ')').replace(/／/g, '/').replace(/\s+/g, '').replace(/×\d*$/, '');
    for (const cat in GROUP_ROLES) for (const [base, subs] of GROUP_ROLES[cat].list) {
      if (!subs || !t.startsWith(base) || t === base) continue;
      const sub = t.slice(base.length).replace(/[()]/g, '');
      if (subs.includes(sub)) return `${base}(${sub})`;
    }
    if (/\)$/.test(t) && !t.includes('(')) t = t.replace(/\)+$/, '');
    return t.slice(0, ROLE_OTHER_MAX * 2);
  }
  const roleBase = (r) => String(r || '').replace(/\(.*\)$/, '');
  function joinRoles(list) {
    const out = [];
    for (const r of list || []) { const t = normRole(r); if (t && !out.includes(t)) out.push(t); }
    while (out.length && out.join('、').length > ROLE_MAX) out.pop();
    return out.join('、');
  }
  // 讀取某組負責角色：roles 優先；沒有 roles 的人才看舊版 posts（只讀相容）
  function rolesFromMeta(meta, memIds) {
    const out = {}, ids = new Set((memIds || []).map(Number));
    const roles = meta && meta.roles && typeof meta.roles === 'object' ? meta.roles : {};
    for (const k of Object.keys(roles)) if (RE_PID.test(k) && ids.has(+k) && typeof roles[k] === 'string' && roles[k].trim()) out[+k] = joinRoles(splitRoles(roles[k]));
    const posts = meta && meta.posts && typeof meta.posts === 'object' ? meta.posts : {}, legacy = {};
    for (const post of Object.keys(posts)) {
      const pid = +posts[post];
      if (!Number.isFinite(pid) || !ids.has(pid) || roles[pid] != null) continue;
      (legacy[pid] = legacy[pid] || []).push(post);
    }
    for (const pid in legacy) out[pid] = joinRoles(legacy[pid]);
    return out;
  }
  // 依名冊經歷建議角色：廚務取 cr 最高一項；禮節取 li 中 ×N≥2 者（都不到 2 次時取次數最多的 2 項）；交通取 tr
  function suggestRoles(p, cat) {
    if (!p) return '';
    if (cat === '廚務') { const c = splitRoles(p.cr); return ['主廚', '大廚', '二廚'].find((r) => c.includes(r)) || ''; }
    if (cat === '交通') return joinRoles(splitRoles(p.tr).filter((r) => r === '司機' || r === '指揮'));
    if (cat === '禮節') {
      const items = splitRoles(p.li).map((x) => { const m = x.match(/^(.*?)×(\d+)$/); return { r: normRole(m ? m[1] : x), n: m ? +m[2] : 1 }; }).filter((x) => x.r);
      let keep = items.filter((x) => x.n >= 2);
      if (!keep.length) keep = items.slice().sort((a, b) => b.n - a.n).slice(0, 2);
      return joinRoles(keep.map((x) => x.r));
    }
    return '';
  }
  // 名單後綴：王雲(主廚・組長)
  function roleNote(roleStr, isLeadP, leadWord) { const t = [roleStr || '', isLeadP ? (leadWord || '組長') : ''].filter(Boolean).join('・'); return t ? `(${t})` : ''; }
  window.TDRoles = { GROUP_ROLES, ROLE_MAX, splitRoles, normRole, roleBase, joinRoles, rolesFromMeta, suggestRoles, roleNote };

  function groupRolesMap(gk) { return rolesFromMeta((D().groupMeta || {})[gk] || {}, E.getState().groups[gk] || []); }
  function groupRoleCnt(gk) { return Object.keys(groupRolesMap(gk)).length; }
  // 寫入某人的負責角色（同一次更新順便清掉指向他的舊版 posts）
  function legacyPostNulls(gk, pid) {
    const up = {}, posts = ((D().groupMeta || {})[gk] || {}).posts;
    if (posts && typeof posts === 'object') for (const post of Object.keys(posts)) if (+posts[post] === +pid && RITUAL_POST_SET.has(post)) up[`groupMeta/${gk}/posts/${post}`] = null;
    return up;
  }
  function saveRoles(gk, pid, str) {
    const gm = gmOf(gk), p = M.pById[+pid];
    if (!gm || !p || !need(can(gm.area, kindOfGroup(gk)))) return false;
    if (!(E.getState().groups[gk] || []).includes(+pid)) { toast('這個人已不在本組'); return false; }
    const val = joinRoles(splitRoles(str));
    const cur = ((D().groupMeta || {})[gk] || {}).roles, curV = cur && typeof cur[pid] === 'string' ? cur[pid] : null;
    const up = Object.assign({ [`groupMeta/${gk}/roles/${+pid}`]: val || null }, legacyPostNulls(gk, pid));
    if ((curV || null) === (val || null) && Object.keys(up).length === 1) { toast('沒有變更'); return true; }
    store.update(Object.assign(up, logOp(gm.area, `${gm.name} 設定 ${p.n} 負責角色「${val || '（清除）'}」`, mkUndo(up)), touchArea(gm.area)));
    toast(val ? `已設定 ${p.n}：${val}` : `已清除 ${p.n} 的負責角色`);
    return true;
  }
  function suggestGroupRoles(gk) {
    const gm = gmOf(gk); if (!gm || !need(can(gm.area, kindOfGroup(gk)))) return;
    const mem = (E.getState().groups[gk] || []).map((id) => M.pById[id]).filter(Boolean);
    if (!mem.length) return toast('請先加入組員（或按「帶入去年」）');
    const have = groupRolesMap(gk), up = {}, lines = [];
    for (const p of mem) {
      if (have[p.id]) continue;
      const r = suggestRoles(p, gm.cat);
      if (r) { up[`groupMeta/${gk}/roles/${p.id}`] = r; lines.push(`${p.n}：${r}`); }
    }
    if (!lines.length) return toast('沒有可建議的組員（已設定角色，或名冊沒有相關經歷）');
    if (!confirm(`依名冊經歷，為 ${lines.length} 位尚未設定角色的組員填入負責角色？（已設定的人不變）\n${lines.slice(0, 20).join('\n')}${lines.length > 20 ? '\n…共 ' + lines.length + ' 人' : ''}`)) return;
    store.update(Object.assign(up, logOp(gm.area, `${gm.name} 依名冊經歷建議負責角色 ${lines.length} 人`, mkUndo(up)), touchArea(gm.area)));
    toast(`已填入 ${lines.length} 人的負責角色`);
  }
  /* ---------------- v23 忠恕輪值職務：slotMeta/{sid} = { leadPid（負責職掌「小組長」）, roles/{pid}（負責角色） } ---------------- */
  const isJzSlot = (s) => !!(s && !s.groupKey && String(s.cat || '').startsWith('忠恕'));
  function cleanSlotMeta(src) {
    const out = {}, S = src && typeof src === 'object' ? src : {};
    for (const sid of Object.keys(S)) {
      const r = S[sid]; if (!RE_SID.test(sid) || !r || typeof r !== 'object') continue;
      const o = {};
      if (typeof r.leadPid === 'number' && RE_PID.test(String(r.leadPid))) o.leadPid = r.leadPid;
      // v31 多位小組長：leadMode、teams（2–6）、leads/{pid}=true、team/{pid}=1–6
      if (LEAD_MODES.includes(r.leadMode)) o.leadMode = r.leadMode;
      if (Number.isInteger(r.teams) && r.teams >= 2 && r.teams <= 6) o.teams = r.teams;
      if (r.leads && typeof r.leads === 'object') { const ll = {}; for (const k of Object.keys(r.leads)) if (RE_PID.test(k) && r.leads[k] === true) ll[k] = true; if (Object.keys(ll).length) o.leads = ll; }
      if (r.team && typeof r.team === 'object') { const tt = {}; for (const k of Object.keys(r.team)) if (RE_PID.test(k) && Number.isInteger(r.team[k]) && r.team[k] >= 1 && r.team[k] <= 6) tt[k] = r.team[k]; if (Object.keys(tt).length) o.team = tt; }
      if (r.roles && typeof r.roles === 'object') { const rr = {}; for (const k of Object.keys(r.roles)) if (RE_PID.test(k) && typeof r.roles[k] === 'string') rr[k] = r.roles[k].slice(0, ROLE_MAX); if (Object.keys(rr).length) o.roles = rr; }
      if (Object.keys(o).length) out[sid] = o;
    }
    return out;
  }
  // 人員移出某格時，同次清掉指向他的 slotMeta（純函式，console.js 也用）
  function slotMetaNulls(data, sid, pid) {
    const sm = ((data || {}).slotMeta || {})[sid], up = {};
    if (!sm || typeof sm !== 'object') return up;
    if (sm.leadPid != null && +sm.leadPid === +pid) up[`slotMeta/${sid}/leadPid`] = null;
    if (sm.roles && typeof sm.roles === 'object' && sm.roles[pid] != null) up[`slotMeta/${sid}/roles/${+pid}`] = null;
    if (sm.leads && typeof sm.leads === 'object' && sm.leads[pid] != null) up[`slotMeta/${sid}/leads/${+pid}`] = null; // v31
    if (sm.team && typeof sm.team === 'object' && sm.team[pid] != null) up[`slotMeta/${sid}/team/${+pid}`] = null; // v31
    return up;
  }
  /* v31 多位小組長（純函式，console.js／runtime.js 共用；engine.js 有同規則的 smLeadMode 等）
     leadInfo(s, sm, pids) → { mode, def, adjusted, n, leads（目前排在格內的小組長）, teams:[{no, leads, members}], unassigned, teamOf } */
  function defaultLeadMode(s) { return s && s.cat === '忠恕週六' ? 'split' : 'single'; }
  function leadInfo(s, sm, pids) {
    sm = sm && typeof sm === 'object' ? sm : {};
    const P = (pids || []).map(Number);
    const def = defaultLeadMode(s), mode = LEAD_MODES.includes(sm.leadMode) ? sm.leadMode : def;
    const n = Number.isInteger(sm.teams) && sm.teams >= 2 && sm.teams <= 6 ? sm.teams : 2;
    let L = sm.leads && typeof sm.leads === 'object' ? Object.keys(sm.leads).filter((k) => sm.leads[k] === true && RE_PID.test(k)).map(Number) : [];
    if (!L.length && sm.leadPid != null && RE_PID.test(String(sm.leadPid))) L = [+sm.leadPid];
    const leads = P.filter((id) => L.includes(id));
    const teamOf = (id) => { const t = sm.team && typeof sm.team === 'object' ? sm.team[id] : null; return mode === 'split' && Number.isInteger(t) && t >= 1 && t <= n ? t : 0; };
    const teams = [], unassigned = [];
    if (mode === 'split') {
      for (let i = 1; i <= n; i++) teams.push({ no: i, leads: [], members: [] });
      for (const id of P) { const t = teamOf(id); if (!t) unassigned.push(id); else (leads.includes(id) ? teams[t - 1].leads : teams[t - 1].members).push(id); }
    }
    const teamed = teams.some((t) => t.leads.length + t.members.length > 0); // 至少一隊有人
    return { mode, def, adjusted: mode !== def || (mode === 'split' && n !== 2), n, leads, teams, unassigned, teamOf, teamed };
  }
  // 小組長文字：分隊「①林國棟 ②陳秀蘭 林小明（未分隊）」；共同／單一或分隊但還沒有人分隊「林國棟、陳秀蘭」
  function leadText(info, nameOf) {
    if (!info || !info.leads.length) return '';
    if (info.mode !== 'split' || !info.teamed) return info.leads.map(nameOf).join('、');
    const out = [];
    for (const t of info.teams) for (const id of t.leads) out.push(TEAM_NO[t.no - 1] + nameOf(id));
    for (const id of info.leads) if (!info.teamOf(id)) out.push(nameOf(id) + '（未分隊）');
    return out.join(' ');
  }
  Object.assign(window.TDRoles, { isJzSlot, slotMetaNulls, LEAD_MODES, LEAD_MODE_TXT, TEAM_NO, defaultLeadMode, leadInfo, leadText });
  const slotMetaOf = (sid) => (((E.getState() || {}).slotMeta) || {})[sid] || {};
  const slotPids = (sid) => (M.asg[sid] ? M.asg[sid].p : []);
  function slotRolesMap(sid) { return rolesFromMeta(slotMetaOf(sid), slotPids(sid)); }
  // v31：目前的帶隊資訊（只算仍排在格內的人）
  const slotLeadInfo = (sid) => leadInfo(M.byId[sid], slotMetaOf(sid), slotPids(sid));
  const leadModeOf = (s) => (s ? slotLeadInfo(s.id).mode : 'single');
  const slotLeadPids = (sid) => slotLeadInfo(sid).leads;
  const slotTeamOf = (sid, pid) => slotLeadInfo(sid).teamOf(+pid);
  function slotTeams(sid) { const i = slotLeadInfo(sid); return Object.assign(i.teams.map((t) => ({ no: t.no, leads: t.leads.slice(), members: t.members.slice() })), { unassigned: i.unassigned.slice() }); }
  const slotLeadLabel = (sid) => leadText(slotLeadInfo(sid), (id) => (M.pById[id] || {}).n || String(id));
  Object.assign(window.TDRoles, { leadModeOf, slotLeadPids, slotTeamOf, slotTeams, slotLeadLabel });
  function slotLeadPid(sid) { return slotLeadPids(sid)[0] || 0; }
  function slotMetaCan(sid, pid) {
    const s = M.byId[sid], p = M.pById[+pid];
    if (!s || !isJzSlot(s) || !p || !need(can(s.area, 'jz'))) return null;
    if (!slotPids(sid).includes(+pid)) { toast('這個人已不在這一格'); return null; }
    return { s, p };
  }
  function saveSlotRoles(sid, pid, str) {
    const ok = slotMetaCan(sid, pid); if (!ok) return false;
    const val = joinRoles(splitRoles(str)), cur = ((D().slotMeta || {})[sid] || {}).roles, curV = cur && typeof cur[pid] === 'string' ? cur[pid] : null;
    if ((curV || null) === (val || null)) { toast('沒有變更'); return true; }
    const up = { [`slotMeta/${sid}/roles/${+pid}`]: val || null };
    store.update(Object.assign(up, logOp(ok.s.area, `${slotName(ok.s)} 設定 ${ok.p.n} 負責角色「${val || '（清除）'}」`, mkUndo(up)), touchArea(ok.s.area)));
    toast(val ? `已設定 ${ok.p.n}：${val}` : `已清除 ${ok.p.n} 的負責角色`);
    return true;
  }
  function setSlotLead(sid, pid) {
    const s = M.byId[sid]; if (!s || !isJzSlot(s)) return;
    if (pid) { if (!slotMetaCan(sid, pid)) return render(); } else if (!need(can(s.area, 'jz'))) return render();
    // v31：改寫為 leads（同次清掉舊版 leadPid）
    const up = leadsUpdate(sid, pid ? [+pid] : []);
    if (!Object.keys(up).length) return;
    const p = pid ? M.pById[+pid] : null;
    store.update(Object.assign(up, logOp(s.area, p ? `${slotName(s)} 指定 ${p.n} 為小組長` : `${slotName(s)} 取消指定小組長`, mkUndo(up)), touchArea(s.area)));
    toast(p ? `已指定 ${p.n} 為小組長` : '已取消指定小組長');
  }
  /* ---------------- v31 多位小組長：帶隊方式、分隊 ---------------- */
  const rawSlotMeta = (sid) => { const r = (D().slotMeta || {})[sid]; return r && typeof r === 'object' ? r : {}; };
  // 把小組長設成 want（陣列），回傳要寫入的 map：leads/{pid} 增減，舊版 leadPid 一律清掉
  function leadsUpdate(sid, want) {
    const raw = rawSlotMeta(sid), up = {}, W = new Set(want.map(Number));
    const cur = raw.leads && typeof raw.leads === 'object' ? raw.leads : {};
    for (const k of Object.keys(cur)) if (RE_PID.test(k) && !W.has(+k)) up[`slotMeta/${sid}/leads/${k}`] = null;
    for (const id of W) if (cur[id] !== true) up[`slotMeta/${sid}/leads/${id}`] = true;
    if (raw.leadPid != null) up[`slotMeta/${sid}/leadPid`] = null;
    return up;
  }
  function slotMetaEditable(sid) {
    const s = M.byId[sid];
    if (!s || !isJzSlot(s)) return null;
    if (s.cancel) { toast('這一格已取消'); return null; }
    if (!need(can(s.area, 'jz'))) return null;
    return s;
  }
  function writeSlotMeta(s, up, msg, tmsg) {
    if (!Object.keys(up).length) { toast('沒有變更'); return false; }
    store.update(Object.assign(up, logOp(s.area, `${slotName(s)} ${msg}`, mkUndo(up)), touchArea(s.area)));
    if (tmsg) toast(tmsg);
    return true;
  }
  const pn = (id) => (M.pById[id] || {}).n || String(id);
  // 負責職掌「小組長」切換：單一小組長時換人；共同／分隊可多位
  function toggleSlotLead(sid, pid) {
    const s = slotMetaEditable(sid); if (!s) return render();
    if (!slotPids(sid).includes(+pid)) { toast('這個人已不在這一格'); return render(); }
    const info = slotLeadInfo(sid), on = info.leads.includes(+pid);
    let want;
    if (info.mode === 'single') want = on ? [] : [+pid];
    else want = on ? info.leads.filter((x) => x !== +pid) : info.leads.concat([+pid]);
    const up = leadsUpdate(sid, want);
    // 分隊負責：新的小組長還沒分隊時，放進還沒有小組長的隊（沒有就放人數最少的隊）
    if (!on && info.mode === 'split' && !info.teamOf(+pid)) {
      const t = info.teams.slice().sort((a, b) => (a.leads.length - b.leads.length) || ((a.leads.length + a.members.length) - (b.leads.length + b.members.length)) || (a.no - b.no))[0];
      if (t) up[`slotMeta/${sid}/team/${+pid}`] = t.no;
    }
    const swapped = info.mode === 'single' && !on && info.leads.length;
    writeSlotMeta(s, up, on ? `取消 ${pn(pid)} 的小組長` : swapped ? `小組長改為 ${pn(pid)}（原 ${info.leads.map(pn).join('、')}）` : `指定 ${pn(pid)} 為小組長`, on ? `已取消 ${pn(pid)} 的小組長` : `已指定 ${pn(pid)} 為小組長${up[`slotMeta/${sid}/team/${+pid}`] ? `（第 ${up[`slotMeta/${sid}/team/${+pid}`]} 隊）` : ''}`);
  }
  // 帶隊方式：與預設相同時存 null（＝依預設）；改成單一小組長時只保留第一位
  function setSlotLeadMode(sid, mode, reset) {
    const s = slotMetaEditable(sid); if (!s) return render();
    const info = slotLeadInfo(sid), raw = rawSlotMeta(sid);
    const m = reset ? info.def : mode;
    if (!LEAD_MODES.includes(m)) return render();
    const up = {};
    let movedR = 0;
    const val = m === info.def ? null : m;
    if ((raw.leadMode || null) !== val) up[`slotMeta/${sid}/leadMode`] = val;
    if (reset && raw.teams != null) {
      // 還原為 2 隊：第 3 隊以後的人同次改為未分隊（列入復原）
      up[`slotMeta/${sid}/teams`] = null;
      const tm = raw.team && typeof raw.team === 'object' ? raw.team : {};
      for (const k of Object.keys(tm)) if (RE_PID.test(k) && +tm[k] > 2) { up[`slotMeta/${sid}/team/${k}`] = null; if (slotPids(sid).includes(+k)) movedR++; }
    }
    let drop = [];
    if (m === 'single' && info.leads.length > 1) { drop = info.leads.slice(1); Object.assign(up, leadsUpdate(sid, info.leads.slice(0, 1))); }
    if (!Object.keys(up).length) return render();
    if (movedR && !confirm(`還原為 2 隊後，第 3 隊以後的 ${movedR} 人會變成「尚未分隊」。確定？`)) return render();
    if (drop.length && !confirm(`改為「單一小組長」只保留 ${pn(info.leads[0])}，${drop.map(pn).join('、')} 會取消小組長。確定？`)) return render();
    writeSlotMeta(s, up, reset ? `帶隊方式還原為預設（${LEAD_MODE_TXT[m]}）` : `帶隊方式改為「${LEAD_MODE_TXT[m]}」`, reset ? `已還原為預設：${LEAD_MODE_TXT[m]}` : `帶隊方式：${LEAD_MODE_TXT[m]}`);
  }
  // 隊數 2–6；減少時被拿掉的隊的人改為未分隊
  function setSlotTeams(sid, n) {
    const s = slotMetaEditable(sid); if (!s) return render();
    const info = slotLeadInfo(sid), raw = rawSlotMeta(sid);
    if (info.mode !== 'split' || !Number.isInteger(n) || n < 2 || n > 6 || n === info.n) return render();
    const up = { [`slotMeta/${sid}/teams`]: n === 2 ? null : n };
    let moved = 0;
    const tm = raw.team && typeof raw.team === 'object' ? raw.team : {};
    for (const k of Object.keys(tm)) if (RE_PID.test(k) && +tm[k] > n) { up[`slotMeta/${sid}/team/${k}`] = null; if (slotPids(sid).includes(+k)) moved++; }
    if (moved && !confirm(`減為 ${n} 隊後，第 ${n + 1} 隊以後的 ${moved} 人會變成「尚未分隊」。確定？`)) return render();
    writeSlotMeta(s, up, `分為 ${n} 隊`, `已分為 ${n} 隊${moved ? `，${moved} 人尚未分隊` : ''}`);
  }
  function setSlotTeam(sid, pid, t) {
    const s = slotMetaEditable(sid); if (!s) return render();
    if (!slotPids(sid).includes(+pid)) { toast('這個人已不在這一格'); return render(); }
    const info = slotLeadInfo(sid); if (info.mode !== 'split') return render();
    if (!Number.isInteger(t) || t < 0 || t > info.n) return render();
    const cur = info.teamOf(+pid), nt = cur === t ? 0 : t; // 再點一次同一隊＝改回未分隊
    const raw = rawSlotMeta(sid), rawT = raw.team && typeof raw.team === 'object' ? raw.team[pid] : null;
    if ((rawT == null ? 0 : rawT) === nt) return render();
    const up = { [`slotMeta/${sid}/team/${+pid}`]: nt || null };
    writeSlotMeta(s, up, nt ? `${pn(pid)} 分到第 ${nt} 隊` : `${pn(pid)} 改為未分隊`, nt ? `${pn(pid)} → 第 ${nt} 隊` : `${pn(pid)} 改為未分隊`);
  }
  // 自動平分：保留已分隊的人；未分隊的小組長先各放到不同隊，其他人補到人數最少的隊
  function autoSplitSlot(sid) {
    const s = slotMetaEditable(sid); if (!s) return render();
    const info = slotLeadInfo(sid); if (info.mode !== 'split') return render();
    if (!info.unassigned.length) return toast('所有人都已分隊');
    const T = info.teams.map((t) => ({ no: t.no, L: t.leads.length, N: t.leads.length + t.members.length }));
    const up = {};
    const put = (id, t) => { up[`slotMeta/${sid}/team/${id}`] = t.no; t.N++; };
    for (const id of info.unassigned.filter((x) => info.leads.includes(x))) { const t = T.slice().sort((a, b) => a.L - b.L || a.N - b.N || a.no - b.no)[0]; t.L++; put(id, t); }
    for (const id of info.unassigned.filter((x) => !info.leads.includes(x))) { const t = T.slice().sort((a, b) => a.N - b.N || a.no - b.no)[0]; put(id, t); }
    writeSlotMeta(s, up, `自動平分 ${info.unassigned.length} 人到 ${info.n} 隊`, `已自動平分：${T.map((t) => `第 ${t.no} 隊 ${t.N} 人`).join('・')}`);
  }
  // 沿用上次分隊：同區、較早的最近一場忠恕週六（有這次也在的人的分隊資料），兩場都在的人照抄隊別
  function prevSplitSlot(s) {
    const cur = slotPids(s.id);
    const st = (E.getState() || {}).slotMeta || {};
    const list = M.slots.filter((x) => x.id !== s.id && isJzSlot(x) && x.cat === '忠恕週六' && x.area === s.area && !x.cancel && x.d < s.d).sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
    for (const x of list) {
      const xi = leadInfo(x, st[x.id], slotPids(x.id));
      if (xi.mode === 'split' && cur.some((id) => xi.teamOf(id))) return { x, xi };
    }
    return null;
  }
  function copyPrevSplit(sid) {
    const s = slotMetaEditable(sid); if (!s) return render();
    const info = slotLeadInfo(sid); if (info.mode !== 'split') return render();
    const pv = prevSplitSlot(s);
    if (!pv) return toast('找不到同區較早的忠恕週六分隊資料（需有這次也在的人）');
    const up = {};
    let n = info.n;
    if (pv.xi.n > n) { n = pv.xi.n; up[`slotMeta/${sid}/teams`] = n; }
    let k = 0;
    for (const id of slotPids(sid)) { const t = pv.xi.teamOf(id); if (t && t <= n && info.teamOf(id) !== t) { up[`slotMeta/${sid}/team/${id}`] = t; k++; } }
    if (!k) return toast(`與 ${slotName(pv.x)} 的分隊相同，沒有變更`);
    if (!confirm(`沿用 ${slotName(pv.x)} 的分隊，為 ${k} 人設定隊別？（只改兩場都在的人）`)) return;
    writeSlotMeta(s, up, `沿用 ${slotName(pv.x)} 的分隊（${k} 人）`, `已沿用上次分隊：${k} 人`);
  }
  // B4 忠恕輪值「職務設定」卡：帶隊方式（v31）＋ 姓名｜負責角色（導覽／接駁／其他）｜負責職掌（小組長）｜隊別（分隊時）
  function slotRoleCardHtml(s, A, canEdit) {
    if (!isJzSlot(s)) return '';
    const sid = s.id, cat = roleCatOf('忠恕'), rm = slotRolesMap(sid), info = slotLeadInfo(sid), leads = info.leads;
    const ed = UI.sroleEd && UI.sroleEd.sid === sid && A.some((p) => p.id === UI.sroleEd.pid) ? UI.sroleEd : null;
    const rosterLead = (p) => /忠恕小組長/.test(p.lead || '') || /小組長/.test(p.zr || '');
    const inferred = !leads.length ? A.filter(rosterLead) : [];
    const counts = {};
    for (const p of A) for (const r of splitRoles(rm[p.id])) counts[r] = (counts[r] || 0) + 1;
    const none = A.filter((p) => !rm[p.id]).length;
    const sum = cat.list.map(([b]) => b).filter((b) => counts[b]).concat(Object.keys(counts).filter((r) => !cat.list.some(([b]) => b === r))).map((r) => `${r} ${counts[r]}`).join('・');
    const edit = canEdit && !s.cancel, split = info.mode === 'split';
    const sidA = esc(sid);
    // 帶隊方式
    const modeSel = edit
      ? `<label class="small">帶隊方式 <select aria-label="帶隊方式" data-act-change="smode-set" data-sid="${sidA}">${LEAD_MODES.map((m) => `<option value="${m}" ${m === info.mode ? 'selected' : ''}>${LEAD_MODE_TXT[m]}</option>`).join('')}</select></label>`
      : `<span class="small">帶隊方式 <b>${LEAD_MODE_TXT[info.mode]}</b></span>`;
    const defNote = info.adjusted
      ? `${tag('wn', '已調整')}<span class="muted small">${esc(s.cat)}預設為「${LEAD_MODE_TXT[info.def]}」${info.def === 'split' ? '2 隊' : ''}</span>${edit ? `<button type="button" class="btn sm" data-act="smode-reset" data-sid="${sidA}">還原為預設</button>` : ''}`
      : `<span class="muted small">（${esc(s.cat)}預設）</span>`;
    // 分隊：隊數、各隊人數、尚未分隊、自動平分／沿用上次分隊
    let splitBox = '';
    if (split) {
      const sz = info.teams.map((t) => t.leads.length + t.members.length), gap = A.length ? Math.max(...sz) - Math.min(...sz) : 0;
      const gapLim = E.teamGapOf(M.R);
      const stepBtn = (n, txt, lbl) => `<button type="button" class="btn sm" data-act="steams-set" data-sid="${sidA}" data-n="${n}" aria-label="${lbl}" ${n < 2 || n > 6 ? 'disabled' : ''}>${txt}</button>`;
      const pv = edit && info.unassigned.length + A.length ? prevSplitSlot(s) : null;
      splitBox = `<div class="team-box">
        <div class="row-t">${edit ? `<span class="small">隊數</span>${stepBtn(info.n - 1, '−', '減少一隊')}<b class="num">${info.n}</b>${stepBtn(info.n + 1, '＋', '增加一隊')}` : `<span class="small">共 <b>${info.n}</b> 隊</span>`}
          <span class="small">${info.teams.map((t, i) => `${TEAM_NO[t.no - 1]} ${sz[i]} 人`).join('・')}${A.length ? `<span class="${gap >= gapLim ? 't-warn' : 'muted'}">（相差 ${gap} 人）</span>` : ''}</span></div>
        ${info.unassigned.length ? `<div class="small">${tag('wn', `尚未分隊 ${info.unassigned.length} 人`)} <span class="muted">${esc(info.unassigned.map(pn).join('、'))}</span></div>` : ''}
        ${edit && A.length ? `<div class="acts"><button type="button" class="btn sm pri-out" data-act="steam-auto" data-sid="${sidA}" ${info.unassigned.length ? '' : 'disabled'}>自動平分</button><button type="button" class="btn sm" data-act="steam-copy" data-sid="${sidA}" ${pv ? '' : 'disabled'} title="${pv ? '沿用 ' + esc(slotName(pv.x)) : '同區較早的忠恕週六沒有可沿用的分隊'}">沿用上次分隊</button>${pv ? `<span class="muted small">上次：${esc(slotName(pv.x))}</span>` : ''}</div>` : ''}
        <div class="muted small">每位小組長只帶領、聯絡自己這一隊；小組長請各在不同隊。自動平分會保留已分好的人。</div>
      </div>`;
    }
    const leadSum = leads.length
      ? `小組長 ${esc(slotLeadLabel(sid))}${split ? '' : info.mode === 'co' && leads.length > 1 ? '（共同負責）' : ''}`
      : inferred.length ? `<span class="muted">尚未指定小組長；依名冊推定：${esc(inferred.map((p) => p.n).join('、'))}</span>` : '<span class="t-warn">尚未指定小組長</span>';
    const editor = (p) => {
      const draft = ed.draft || [];
      const chips = cat.list.map(([b]) => { const on = draft.includes(b); return `<button type="button" class="chip sm ${on ? 'on' : ''}" aria-pressed="${on}" data-act="srole-tog" data-sid="${sidA}" data-role="${esc(b)}">${esc(b)}</button>`; }).join('');
      const other = splitRoles(rm[p.id]).filter((r) => !cat.list.some(([b]) => b === r)).join('、');
      return `<div class="role-ed"><div class="muted small">可複選</div><div class="chips">${chips}</div>
        <label>其他角色（多個用「、」分開）<input id="srlOther-${sidA}-${p.id}" type="text" maxlength="40" value="${esc(other)}"></label>
        <div class="acts"><button type="button" class="btn sm pri" data-act="srole-save" data-sid="${sidA}" data-pid="${p.id}">儲存</button><button type="button" class="btn sm" data-act="srole-cancel">取消</button></div></div>`;
    };
    const teamPick = (p) => {
      if (!split) return '';
      const t = info.teamOf(p.id);
      if (!edit) return t ? `<span class="team-no" title="第 ${t} 隊">${TEAM_NO[t - 1]}</span>` : '<span class="muted small">未分隊</span>';
      return `<span class="team-pick" role="group" aria-label="${esc(p.n)} 的隊別">${info.teams.map((x) => `<button type="button" class="chip sm team-chip ${x.no === t ? 'on' : ''}" aria-pressed="${x.no === t}" aria-label="第 ${x.no} 隊" title="第 ${x.no} 隊" data-act="steam-set" data-sid="${sidA}" data-pid="${p.id}" data-t="${x.no}">${TEAM_NO[x.no - 1]}</button>`).join('')}</span>`;
    };
    // 分隊時依隊別排序（①②…、未分隊最後），隊內小組長在前
    const order = A.slice();
    if (split) order.sort((a, b) => ((info.teamOf(a.id) || 99) - (info.teamOf(b.id) || 99)) || (leads.includes(b.id) - leads.includes(a.id)));
    else order.sort((a, b) => leads.includes(b.id) - leads.includes(a.id));
    const rows = order.map((p) => {
      const isEd = ed && ed.pid === p.id, isL = leads.includes(p.id);
      const leadCtl = edit
        ? `<button type="button" class="chip sm ${isL ? 'on' : ''}" aria-pressed="${isL}" data-act="slead-tog" data-sid="${sidA}" data-pid="${p.id}" title="${info.mode === 'single' ? '單一小組長：選另一位會取代目前的小組長' : '可指定多位小組長'}">小組長</button>${!isL && rosterLead(p) ? '<span class="muted small">名冊小組長</span>' : ''}`
        : isL ? tag('ok', '小組長') : inferred.some((x) => x.id === p.id) ? '<span class="muted small">（推定小組長）</span>' : '';
      return `<div class="role-row${isEd ? ' on' : ''}"><div class="role-n"><b>${esc(p.n)}</b></div>
        <div class="role-r">${rm[p.id] ? esc(rm[p.id]) : '<span class="muted">未設</span>'}</div>
        <div class="role-d"><span class="lead-cell">${leadCtl}${teamPick(p)}</span></div>
        ${edit ? `<div class="role-b"><button type="button" class="btn sm" data-act="srole-edit" data-sid="${sidA}" data-pid="${p.id}" aria-expanded="${!!isEd}">${isEd ? '收起' : '設定'}</button></div>` : ''}
        ${isEd ? editor(p) : ''}</div>`;
    }).join('');
    return `<section class="card role-card"><div class="row-h"><h2>職務設定</h2></div>
      <div class="muted small">忠恕輪值的負責角色（導覽、接駁等）與負責職掌「小組長」會印在服務手冊；這一格的設定只屬於這一天${s.joint ? '、本單位' : ''}。</div>
      <div class="lead-mode"><div class="row-t">${modeSel}${defNote}</div><div class="muted small">${LEAD_MODE_DESC[info.mode]}${info.mode === 'single' ? '' : '，可指定多位小組長'}。</div></div>
      ${A.length ? `${splitBox}<div class="small">${leadSum}${sum ? '・' + esc(sum) : ''}${none ? `・<span class="muted">未設角色 ${none} 人</span>` : ''}</div>
      <div class="role-list"><div class="role-row role-head muted small"><div class="role-n">姓名</div><div class="role-r">負責角色</div><div class="role-d">負責職掌${split ? '／隊別' : ''}</div>${edit ? '<div class="role-b"></div>' : ''}</div>${rows}</div>` : '<div class="muted small">請先排入人員</div>'}
    </section>`;
  }
  function moveGroupMember(fromGk, toGk, pid) {
    const gmFrom = gmOf(fromGk), gmTo = gmOf(toGk), p = M.pById[+pid];
    if (!gmFrom || !gmTo || !p) return;
    if (!need(can(gmFrom.area, kindOfGroup(fromGk)) && can(gmTo.area, kindOfGroup(toGk)), '您沒有同時異動兩組的權限')) return;
    const prev = rec('groups', fromGk, pid) || null;
    if (!prev) return toast(`${p.n} 不在 ${gmFrom.name}`);
    if (rec('groups', toGk, pid)) return toast(`${p.n} 已經在 ${gmTo.name}，沒有移動`);
    const fromPath = `groups/${fromGk}/${pid}`, toPath = `groups/${toGk}/${pid}`;
    // #5：保留原紀錄；原本是預排、或總召移入六區的組，都維持預排（不可繞過區長確認）
    const keepPre = (prev && prev.pre) || isPreFor(gmTo.area);
    const moved = Object.assign({}, prev, stamp());
    if (keepPre) { moved.pre = true; delete moved.okBy; delete moved.okAt; } else delete moved.pre;
    const up = Object.assign({ [fromPath]: null, [toPath]: moved }, metaCleanup(fromGk, pid));
    store.update(Object.assign(
      up,
      logOp(gmFrom.area, `${p.n} 從 ${gmFrom.name} 移到 ${gmTo.name}`, mkUndo(up)),
      touchArea(gmFrom.area), touchArea(gmTo.area)
    ));
    UI.b6Mode = '';
    toast(`已將 ${p.n} 移到 ${gmTo.name}`);
  }

  /* B4 帶入去年 & 系統建議補滿 */
  function jzOtherUsedMap(s) {
    const used = {};
    for (const o of M.slots) {
      if (o.cancel || o.id === s.id || o.area !== s.area || o.cat !== s.cat) continue;
      for (const id of M.asg[o.id].p) {
        if (!used[id]) used[id] = [];
        used[id].push(E.fmtD(o.d));
      }
    }
    return used;
  }
  function jzPrevGroups(s) {
    const isWd = s.cat === '忠恕平日';
    const prevJz = BASE.prevJz || [];
    const exact = prevJz.filter((j) => j.area === s.area && j.cat === s.cat);
    const bucket = prevJz.filter((j) => j.area === s.area && (isWd ? j.cat === '忠恕平日' : j.cat !== '忠恕平日'));
    const raw = exact.length ? exact : bucket;
    const seen = new Map();
    for (let i = raw.length - 1; i >= 0; i--) {
      const j = raw[i];
      const key = [...j.pids].sort((a, b) => a - b).join(',');
      if (!seen.has(key)) seen.set(key, j);
    }
    const used = jzOtherUsedMap(s);
    const groups = [...seen.values()].map((j) => {
      let overlap = 0;
      const dates = new Set();
      for (const id of j.pids) {
        if (used[id]) { overlap++; used[id].forEach((d) => dates.add(d)); }
      }
      return Object.assign({}, j, { overlap, usedDates: [...dates] });
    });
    groups.sort((a, b) => (a.overlap - b.overlap) || (a.d < b.d ? 1 : -1));
    return groups;
  }
  function jzLastYearRank(pool, s, cur, preferredGroup) {
    const isWd = s.cat === '忠恕平日';
    const prevJz = BASE.prevJz || [];
    const sameType = (j) => j.cat === s.cat;
    const sameBucket = (j) => (isWd ? j.cat === '忠恕平日' : j.cat !== '忠恕平日');
    const used = jzOtherUsedMap(s);
    let anchor = preferredGroup || null;
    if (!anchor && !cur.size) {
      const groups = jzPrevGroups(s);
      if (groups.length) anchor = groups[0];
    }
    const anchorSet = new Set(anchor ? anchor.pids : []);
    return pool.filter((p) => {
      if (anchorSet.has(p.id)) return true;
      const exactCnt = prevJz.filter((j) => sameType(j) && j.pids.includes(p.id)).length;
      const holCnt = !isWd ? prevJz.filter((j) => j.cat !== '忠恕平日' && j.pids.includes(p.id)).length : 0;
      const wd115 = p.wd115 || 0;
      const hol115 = Math.max(0, (p.n115 || 0) - wd115);
      return isWd ? (exactCnt > 0 || wd115 > 0) : (holCnt > 0 || hol115 > 0 || !!p.zr);
    }).map((p) => {
      const ev = evalInSlot(p, s);
      if (ev.hard.length) return null;
      const exactCnt = prevJz.filter((j) => sameType(j) && j.pids.includes(p.id)).length;
      const holCnt = !isWd ? prevJz.filter((j) => j.cat !== '忠恕平日' && j.pids.includes(p.id)).length : 0;
      let coop = 0;
      if (preferredGroup) {
        coop = anchorSet.has(p.id) ? 20000 : 0;
      } else if (cur.size) {
        for (const j of prevJz) {
          if (!j.pids.includes(p.id)) continue;
          const shared = j.pids.filter((id) => cur.has(id)).length;
          if (shared) coop += shared * (sameType(j) ? 10000 : sameBucket(j) ? 4000 : 1000);
        }
      } else if (anchorSet.has(p.id)) {
        coop = 10000;
      }
      const dupPenalty = !preferredGroup && used[p.id] ? used[p.id].length * 5000 : 0;
      const typeScore = (exactCnt ? 2000 + exactCnt * 100 : (!isWd && holCnt ? 500 + holCnt * 50 : 0))
        + (isWd ? (p.wd115 || 0) * 20 : Math.max(0, (p.n115 || 0) - (p.wd115 || 0)) * 20)
        + (p.zr ? 300 : 0);
      ev.lyScore = coop - dupPenalty + typeScore + ev.score;
      return ev;
    }).filter(Boolean).sort((a, b) => b.lyScore - a.lyScore);
  }
  function applyLastYearSlot(sid, groupIdx) {
    const s = M.byId[sid]; if (!s || !need(can(s.area, 'jz'))) return;
    if (s.cancel) return toast('這一格已取消，不能再排人');
    const cur = new Set(M.asg[sid].p), needN = E.slotNeed(M, s), left = Math.max(0, needN - cur.size);
    if (!left) return toast('這一格人數已達需求');
    let pick = [];
    if (s.cat.startsWith('忠恕') && groupIdx >= 0) {
      const g = jzPrevGroups(s)[groupIdx];
      if (!g) return toast('找不到該去年組合');
      pick = g.pids.map((id) => M.pById[id]).filter((p) => p && !p.off && !cur.has(p.id)).slice(0, left).map((p) => ({ p }));
    } else {
      const pool = E.poolFor(M, s, false).filter((p) => !cur.has(p.id));
      const ranked = s.cat.startsWith('忠恕')
        ? jzLastYearRank(pool, s, cur, null)
        : pool.filter((p) => p.n115 > 0).map((p) => evalInSlot(p, s)).filter((ev) => !ev.hard.length)
            .sort((a, b) => (b.p.n115 || 0) - (a.p.n115 || 0) || b.score - a.score);
      pick = ranked.slice(0, left);
    }
    if (!pick.length) return toast(groupIdx >= 0 ? '這一組沒有可帶入的人員' : '去年有經驗且無衝突的人都在裡面了，請改用「系統建議補滿」');
    const up = {}, label = slotName(s), pre = isPreFor(s.area);
    for (const ev of pick) up[`assign/${sid}/${ev.p.id}`] = stamp(pre ? { pre: true } : null);
    UI.lyPick = null;
    store.update(Object.assign(up, logOp(s.area, `${label} 帶入去年名單 ${pick.length} 人`, mkUndo(up)), touchArea(s.area)));
    toast(`已帶入 ${pick.length} 人`);
  }
  function bringLastYearSlot(sid) {
    const s = M.byId[sid]; if (!s || !need(can(s.area, 'jz'))) return;
    if (s.cancel) return toast('這一格已取消，不能再排人');
    const cur = new Set(M.asg[sid].p);
    if (!cur.size && s.cat.startsWith('忠恕')) {
      const groups = jzPrevGroups(s);
      if (groups.length > 1) { UI.lyPick = sid; render(); return; }
    }
    applyLastYearSlot(sid, -1);
  }
  function autoFillSlot(sid) {
    const s = M.byId[sid]; if (!s || !need(can(s.area, 'jz'))) return;
    if (s.cancel) return toast('這一格已取消，不能再排人');
    const cur = new Set(M.asg[sid].p), needN = E.slotNeed(M, s);
    let left = Math.max(0, needN - cur.size);
    if (!left) return toast('這一格人數已滿');
    let pool = E.poolFor(M, s, false).filter((p) => !cur.has(p.id));
    let hasLead = M.asg[sid].p.some((id) => E.canLead(M.pById[id], s));
    const chosen = [];
    while (left > 0 && pool.length) {
      let best = null;
      for (const p of pool) {
        const ev = evalInSlot(p, s);
        if (ev.hard.length) continue;
        let sc = ev.score;
        if (E.needsLead(s) && !hasLead && E.canLead(p, s)) sc += 1000;
        if (!best || sc > best.sc) best = { p, sc };
      }
      if (!best) break;
      chosen.push(best.p);
      if (E.canLead(best.p, s)) hasLead = true;
      pool = pool.filter((p) => p !== best.p);
      left--;
    }
    if (!chosen.length) return toast('目前本區沒有可無違規補入的候選人，請改用「找非本區人員」或手動排入');
    const up = {}, label = slotName(s), pre = isPreFor(s.area);
    for (const p of chosen) up[`assign/${sid}/${p.id}`] = stamp(pre ? { pre: true } : null);
    store.update(Object.assign(up, logOp(s.area, `${label} 系統建議補滿 ${chosen.length} 人`, mkUndo(up)), touchArea(s.area)));
    toast(`已依合適程度補入 ${chosen.length} 人`);
  }

  /* B2 提案寫入與決議套用 */
  function createProposalFromForm(areaDefault) {
    if (!me()) return toast('請先登入');
    const type = $('#npType').value;
    const sid = $('#npSlot').value;
    const title = ($('#npTitle').value || '').trim().slice(0, 120);
    const reason = ($('#npReason').value || '').trim().slice(0, 1000);
    const targetArea = $('#npTargetArea') ? $('#npTargetArea').value : '';
    const newDate = $('#npNewDate') ? $('#npNewDate').value : '';
    const newNeed = $('#npNewNeed') ? $('#npNewNeed').value : '';
    if (!title) return toast('請輸入提案標題');
    const s = sid ? M.byId[sid] : null;
    const area = s ? s.area : (areaDefault || defaultArea());
    const id = 'P_' + store.pushId().slice(-6).toUpperCase();
    const chA = {};
    if (s) {
      if (type === '換區' && targetArea) chA[s.id] = { area: targetArea, lock: false };
      else if (type === '換日' && newDate) chA[s.id] = { d: newDate, lock: false };
      else if (type === '調整人數' && newNeed) chA[s.id] = { need: +newNeed };
      else if (type === '新單位認領' && targetArea) chA[s.id] = { area: targetArea, lock: false };
    }
    const labelA = type === '換區' && targetArea ? `甲 改由${targetArea}負責`
      : type === '換日' && newDate ? `甲 改期至 ${E.fmtD(newDate)}`
      : type === '調整人數' && newNeed ? `甲 需求人數調整為 ${newNeed} 人`
      : '甲 依提案調整';
    const prop = {
      id, type, area,
      targetAreas: uniq([area, targetArea].filter(Boolean)),
      slotIds: s ? [s.id] : [],
      title, reason: reason || '區內討論提出調整',
      byName: String(me().name || '').slice(0, 40), byUid: me().uid, at: Date.now(),
      status: 'waiting', step: 3,
      options: [
        { id: 'A', label: labelA, changes: chA, needReply: targetArea ? [targetArea] : [area] },
        { id: 'B', label: '乙 維持原案，區內協調例外', changes: {}, needReply: [area] }
      ],
      votes: isLead(area) ? { [area]: { st: '同意甲', by: String(me().name || '').slice(0, 40), at: Date.now() } } : {},
      talk: {}
    };
    store.update(Object.assign({ ['proposals/' + id]: prop }, logOp(area, `提出調整提案 ${id}：${title}`)))
      .then(() => { location.hash = '#/p/' + id; });
    toast('已送出提案並完成影響試算');
  }
  function addOptionToProposal(propId) {
    if (!me()) return toast('請先登入');
    const pr = propById(propId); if (!pr) return;
    // 與規則一致：總召、提案人或排班人員可新增做法
    if (!need(isAdmin() || pr.byUid === me().uid || isLead(pr.area), '只有提案人、提案所屬區的區長或總召可新增做法')) return;
    const label = ($('#optLabel').value || '').trim().slice(0, 60);
    const sid = $('#optSlot') ? $('#optSlot').value : (pr.slotIds && pr.slotIds[0]) || '';
    const area = $('#optArea') ? $('#optArea').value : '';
    const date = $('#optDate') ? $('#optDate').value : '';
    const needVal = $('#optNeed') ? $('#optNeed').value : '';
    if (!label) return toast('請輸入做法名稱');
    const idx = (pr.options || []).length;
    const letter = String.fromCharCode(65 + idx);
    const prefix = ['甲', '乙', '丙', '丁', '戊'][idx] || letter;
    const changes = {};
    if (sid) {
      const ch = {};
      if (area) { ch.area = area; ch.lock = false; }
      if (date) { ch.d = date; ch.lock = false; }
      if (needVal) ch.need = +needVal;
      if (Object.keys(ch).length) changes[sid] = ch;
    }
    const nextOpts = (Array.isArray(pr.options) ? pr.options : Object.values(pr.options || {})).concat([{
      id: letter, label: `${prefix} ${label}`, changes,
      needReply: uniq([area || pr.area].filter(Boolean))
    }]);
    UI.pAddOptOpen = false;
    store.update({ [`proposals/${propId}/options`]: nextOpts });
    toast(`已新增做法「${prefix}」並納入試算`);
  }
  function adoptProposalOption(propId, optId) { return draftScope(() => adoptProposalOptionIn(propId, optId)); } // v25：有草稿時以草稿為準、寫入草稿
  function adoptProposalOptionIn(propId, optId) {
    if (!need(isAdmin(), '決議套用到總表需由總召或調度台執行（區長請先在右側表態）')) return;
    if (isPublished()) return toast('總表已定版，不能再採用提案；請先由總召取消定版');
    const pr = propById(propId); if (!pr) return;
    if (pr.status === 'resolved') return toast('這個提案已經決議過了');
    const opt = (Array.isArray(pr.options) ? pr.options : Object.values(pr.options || {})).find((o) => o && o.id === optId); if (!opt) return;
    // 高風險動作：先列出實際會改的內容（R-04、X-01）
    const chLines = Object.keys(opt.changes || {}).map((sid) => { const s0 = M.byId[sid]; return `・${s0 ? slotName(s0) : sid}：${Object.entries(opt.changes[sid] || {}).map(([k, v]) => k + '=' + JSON.stringify(v)).join('、')}`; });
    const exLines = Object.keys(opt.extraSlots || {}).map((eid) => { const x = opt.extraSlots[eid] || {}; return `・新增勤務 ${eid}：${x.d || ''} ${x.area || ''} ${x.cat || ''}`; });
    const okVal = (v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
    const badKey = Object.keys(opt.changes || {}).some((sid) => !RE_SID.test(sid) || !opt.changes[sid] || typeof opt.changes[sid] !== 'object' || Object.keys(opt.changes[sid]).some((f) => !EDIT_FIELDS.includes(f) || !okVal(opt.changes[sid][f])))
      || Object.keys(opt.extraSlots || {}).some((eid) => !RE_EXID.test(eid));
    if (badKey) return toast('這個做法含有格式不正確的勤務格，無法套用');
    if (!confirm(`採用「${opt.label}」並套用到總表？\n${chLines.concat(exLines).slice(0, 30).join('\n') || '（不改動任何勤務格）'}${chLines.length + exLines.length > 30 ? '\n…共 ' + (chLines.length + exLines.length) + ' 項' : ''}`)) return;
    // #1／#9：逐欄寫入，並記下「動了哪些欄位（appliedEdits）」與「這些欄位原本的值（prevEdits，原本沒有的就不存）」；
    // 還原時只處理 appliedEdits 內的欄位，且現值仍等於決議值才還原。RTDB 不存 null，所以不用 null 當記號。
    const up = {}, prevEdits = {}, prevExtra = {}, appliedEdits = {}, appliedExtra = {};
    for (const sid in opt.changes || {}) {
      const cur = (D().edits || {})[sid] || {};
      for (const f in opt.changes[sid]) {
        up[`edits/${sid}/${f}`] = opt.changes[sid][f];
        if (cur[f] !== undefined && cur[f] !== null) (prevEdits[sid] = prevEdits[sid] || {})[f] = cur[f];
      }
      appliedEdits[sid] = Object.assign({}, opt.changes[sid]);
    }
    for (const eid in opt.extraSlots || {}) {
      const cur = (D().extra || {})[eid];
      if (cur) prevExtra[eid] = cur;
      appliedExtra[eid] = Object.assign({}, opt.extraSlots[eid], { id: eid });
      up['extra/' + eid] = appliedExtra[eid];
    }
    const oldVer = draftVer(), newVer = nextDraftVer(oldVer);
    up['meta/version'] = newVer;
    up[`proposals/${propId}/status`] = 'resolved';
    up[`proposals/${propId}/step`] = 6;
    up[`proposals/${propId}/chosen`] = optId;
    up[`proposals/${propId}/resolvedBy`] = me().name;
    up[`proposals/${propId}/resolvedAt`] = Date.now();
    up[`proposals/${propId}/prevVer`] = oldVer;
    up[`proposals/${propId}/resolvedVer`] = newVer;
    up[`proposals/${propId}/prevEdits`] = Object.keys(prevEdits).length ? prevEdits : null;
    up[`proposals/${propId}/prevExtra`] = Object.keys(prevExtra).length ? prevExtra : null;
    up[`proposals/${propId}/appliedEdits`] = Object.keys(appliedEdits).length ? appliedEdits : null;
    up[`proposals/${propId}/appliedExtra`] = Object.keys(appliedExtra).length ? appliedExtra : null;
    const tid = store.pushId();
    up[`proposals/${propId}/talk/${tid}`] = {
      who: '系統', area: '系統', at: Date.now(),
      text: `${me().name} 決議採用「${opt.label}」，已套用至總表並將草案升版為 ${newVer}。`
    };
    store.update(Object.assign(up, logOp(pr.area || '總召', `決議套用提案 ${propId}（${opt.label}），升版為 ${newVer}`)));
    toast(`已套用到總表（${newVer}）`);
  }
  // 還原計畫：只回復該提案動過的欄位；現值仍等於決議值才還原，否則列為衝突（#9）
  function revertPlan(pr) {
    const opts = Array.isArray(pr.options) ? pr.options : Object.values(pr.options || {});
    const opt = opts.find((o) => o && o.id === pr.chosen) || {};
    const appE = pr.appliedEdits || opt.changes || {};   // 舊資料沒有 appliedEdits：由採用的做法推得
    const appX = pr.appliedExtra || Object.fromEntries(Object.entries(opt.extraSlots || {}).map(([k, v]) => [k, Object.assign({}, v, { id: k })]));
    const up = {}, lines = [], conflicts = [];
    for (const sid in appE) {
      if (!RE_SID.test(sid) || !appE[sid] || typeof appE[sid] !== 'object') continue;
      const cur = (D().edits || {})[sid] || {}, prevCell = (pr.prevEdits || {})[sid] || {};
      for (const f in appE[sid]) {
        if (!EDIT_FIELDS.includes(f)) continue;
        if (sameVal(cur[f], appE[sid][f])) { const pv = prevCell[f]; up[`edits/${sid}/${f}`] = pv === undefined ? null : pv; lines.push(`・${sid}.${f}：${pv === undefined ? '移除' : '恢復為 ' + JSON.stringify(pv)}`); }
        else conflicts.push(`${sid}.${f}（現為 ${JSON.stringify(cur[f] === undefined ? null : cur[f])}）`);
      }
    }
    for (const eid in appX) {
      if (!RE_EXID.test(eid)) continue;
      const cur = (D().extra || {})[eid];
      if (sameVal(cur, appX[eid])) { const pv = (pr.prevExtra || {})[eid]; up['extra/' + eid] = pv || null; lines.push(`・新增勤務 ${eid}：${pv ? '恢復' : '移除'}`); }
      else conflicts.push(`新增勤務 ${eid}（已被改過）`);
    }
    return { up, lines, conflicts };
  }
  function revertProposal(propId) { return draftScope(() => revertProposalIn(propId)); }
  function revertProposalIn(propId) {
    if (!need(isAdmin(), '只有總召可還原決議')) return;
    if (isPublished()) return toast('總表已定版，不能還原決議；請先由總召取消定版');
    const pr = propById(propId); if (!pr || pr.status !== 'resolved') return;
    const plan = revertPlan(pr), up = plan.up;
    if (!confirm(`還原提案 ${pr.id} 的決議？\n${plan.lines.slice(0, 20).join('\n') || '（沒有可還原的欄位）'}${plan.conflicts.length ? '\n\n以下欄位在決議後已被改過，會保留不動：\n' + plan.conflicts.slice(0, 10).join('\n') : ''}`)) return;
    // 版號只往前走：若決議之後沒有別的升版，才回到決議前的版號；否則再升一版
    const curVer = draftVer();
    up['meta/version'] = (pr.resolvedVer && pr.prevVer && curVer === pr.resolvedVer) ? pr.prevVer : nextDraftVer(curVer);
    up[`proposals/${propId}/status`] = 'waiting';
    up[`proposals/${propId}/step`] = 3;
    up[`proposals/${propId}/chosen`] = null;
    const tid = store.pushId();
    up[`proposals/${propId}/talk/${tid}`] = { who: '系統', area: '系統', at: Date.now(), text: `${me().name} 還原了決議${plan.conflicts.length ? `（${plan.conflicts.length} 個欄位決議後已被改過，保留不動）` : ''}，版號 ${up['meta/version']}。` };
    store.update(Object.assign(up, logOp(pr.area || '總召', `還原提案 ${propId} 決議前狀態`)));
    toast(plan.conflicts.length ? `已還原，但有 ${plan.conflicts.length} 個欄位已被改過而保留` : '已還原決議前版本');
  }

  /* 在線名單 */
  let presTimer = null, presArea = '';
  function beat(area, where) {
    if (!me()) return;
    if (presArea && presArea !== area) store.set(`presence/${presArea}/${me().uid}`, null);
    presArea = area;
    if (area) store.set(`presence/${area}/${me().uid}`, { name: me().name, at: Date.now(), where: where || '' });
    clearInterval(presTimer);
    if (area) presTimer = setInterval(() => { if (me() && document.visibilityState === 'visible') store.set(`presence/${area}/${me().uid}`, { name: me().name, at: Date.now(), where: where || '' }); }, 45000);
  }
  function present(area, where) {
    const now = Date.now(), P = (D().presence || {})[area] || {};
    return Object.keys(P).filter((u) => now - P[u].at < 120000 && (!where || P[u].where === where)).map((u) => Object.assign({ uid: u }, P[u]));
  }
  const avatars = (list) => list.map((u) => `<span class="av" title="${esc(u.name)}">${esc((u.name || '?').slice(0, 1))}</span>`).join('');

  /* ---------------- 各區統計 ---------------- */
  function areaStats(area) {
    const allIss = [];
    const groups = areaGroups(area).map((gm) => {
      // #12：組別不計每場的 P11（人數不足已有標籤），與依日期列口徑一致
      const n = (E.getState().groups[gm.id] || []).length, gi = groupIssues(gm.id).filter((c) => c.rule !== 'P11'), iss = cnt(gi), clash = gi.filter(isClash).length;
      allIss.push(...gi);
      const pre = pidRecs((D().groups || {})[gm.id]).filter(([, r]) => r.pre).length;
      const lead = groupLead(gm.id);
      const posts = ((D().groupMeta || {})[gm.id] || {}).posts || {};
      const memIds = E.getState().groups[gm.id] || [];
      const postCnt = RITUAL_POSTS.filter((k) => posts[k] && memIds.includes(+posts[k])).length;
      return { gm, n, iss, pre, clash, lead, postCnt, done: n >= (gm.need || 1) && !clash && !pre };
    });
    for (const x of groups) { x.hold = holdRaw('g', x.gm.id); x.gap = E.holdGap(x.hold, x.n, x.gm.need || 1); if (x.hold && !x.gap && !x.clash && !x.pre) x.done = true; } // v23
    for (const g of groups) g.roleCnt = groupRoleCnt(g.gm.id); // v23：有負責角色的組員數（取代 postCnt 顯示）
    const dated = areaDated(area).map((s) => {
      const si = slotIssuesOf(s.id).filter((c) => c.rule !== 'P11'), n = M.asg[s.id].p.length, need = E.slotNeed(M, s), iss = cnt(si), clash = si.filter(isClash).length;
      allIss.push(...si);
      const pre = pidRecs((D().assign || {})[s.id]).filter(([, r]) => r.pre).length;
      const props = slotProps[s.id] || [];
      return { s, n, need, iss, pre, clash, props, done: n >= need && !clash && !pre };
    });
    for (const x of dated) { x.hold = E.holdOf(x.s); x.gap = E.holdGap(x.hold, x.n, x.need); if (x.hold && !x.gap && !x.clash && !x.pre) x.done = true; } // v23
    const all = groups.concat(dated);
    const hasEdited = all.some((x) => x.n > 0) || Object.keys((D().members || {})[area] || {}).length > 0;
    const rawStatus = ((D().areas || {})[area] || {}).status;
    // #8：區層級的違規／撞到以 issue key 去重（同一筆碰撞在組別與依日期各出現一次，只算一筆）
    const uk = new Map(); for (const c of allIss) if (!uk.has(c.key)) uk.set(c.key, c);
    const ul = [...uk.values()], uc = cnt(ul);
    return {
      groups, dated,
      gDone: groups.filter((x) => x.done).length, dDone: dated.filter((x) => x.done).length,
      short: dated.filter((x) => x.gap > 0).length + groups.filter((x) => x.gap > 0).length,
      v: uc.v, n: uc.n,
      pre: all.reduce((a, x) => a + x.pre, 0), clash: ul.filter(isClash).length,
      status: rawStatus || (hasEdited ? 'editing' : 'not_started'),
      after: afterCount(area)
    };
  }
  const ST_LABEL = { not_started: ['no', '還沒開始'], editing: ['wn', '區內排人中'], submitted: ['pl', '已送出'], confirmed: ['ok', '已確認'] };

  /* ---------------- 畫面：共用頂部與導覽 ---------------- */
  function largeModeBtn() {
    const on = typeof document !== 'undefined' && document.documentElement && document.documentElement.classList.contains('large-mode');
    return `<button type="button" class="btn sm large-btn${on ? ' on' : ''}" data-act="toggle-large" aria-pressed="${on ? 'true' : 'false'}" title="切換大字版">${on ? '大字版 ✓' : '大字版'}</button>`;
  }
  function accountBtn() {
    const u = me(), bp = myBoundPerson(), dr = detectRole();
    const label = u ? (boundOk(bp) ? `${u.name}（${bp.p.n}）` : u.name || '我') : '';
    const sync = (store.mode === 'local' ? '本機試用' : !store.online ? `離線${store.pending ? ' · ' + store.pending + ' 筆待同步' : ''}` : store.pending ? `同步中 ${store.pending}` : '已同步')
      + (store.foreignPending ? ` · 另有 ${store.foreignPending} 筆其他帳號未送出` : '');
    const viewToggle = u && ['sysadmin', 'admin', 'lead', 'sched'].includes(dr.role)
      ? (UI.viewAs === 'my'
        ? `<button type="button" class="btn sm pri-out" data-act="switch-view" data-v="">${dr.role === 'sysadmin' ? '回系統台 ⇄' : '回工作台 ⇄'}</button>`
        : `<button type="button" class="btn sm" data-act="switch-view" data-v="my" title="切換為一般道親個人班表視角">我的班表 ⇄</button>`)
      : '';
    return `<div class="top-r"><span class="sync ${store.online ? '' : 'off'}">${esc(sync)}</span>
      <a class="btn sm ghost" href="#/overview" title="系統總覽與 19 情境對照">? 指南</a>
      ${largeModeBtn()}
      ${viewToggle}
      ${u ? `<button class="btn sm" data-act="open-acct">${esc(label)}</button>` : `<a class="btn sm pri" href="#/login">登入 / 綁定</a>`}</div>`;
  }
  function topbar(title, sub, back, backLabel) {
    return `<header class="top">
      ${back ? `<a class="back" href="${esc(back)}">${esc(backLabel || '← 返回')}</a>` : `<a class="back" href="#/">天達排班協作</a>`}
      ${accountBtn()}
      <div class="ttl"><h1>${esc(title)}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
    </header>`;
  }
  function badgeHtml(n, cls) {
    return n > 0 ? `<span class="nav-badge ${cls || ''}">${n > 99 ? '99+' : n}</span>` : '';
  }
  function wsHeader(wsKey, subKey, area) {
    const a = area || defaultArea();
    const role = activeRole();
    const bd = roleBadges(a);
    const navItem = (active, href, txt, badge) => `<a href="${href}" class="${active ? 'on' : ''}"><span>${txt}</span>${badge || ''}</a>`;

    const isA = wsKey === 'A';
    const isBOrArea = wsKey === 'B' || wsKey === 'area';
    const isP = wsKey === 'P' || subKey === 'b2' || subKey === 'p';
    const isOv = wsKey === 'overview' || wsKey === '00';
    const isMy = wsKey === 'my' || ['m1', 'm2', 'm9'].includes(subKey);
    const isLookup = wsKey === 'lookup' || subKey === 'm6';
    const isLogin = wsKey === 'login';
    const isSys = wsKey === 'sys';
    const isAdminHome = wsKey === 'admin-home';
    const isRun = wsKey === 'R' && !['m1', 'm2', 'm6', 'm9'].includes(subKey);
    const isM4 = subKey === 'm4';
    const isM7 = subKey === 'm7';
    const RT = window.TDRuntime;
    const rtSum = RT && RT.getRuntimeSummary && M ? RT.getRuntimeSummary(consoleCtx()) : { alertCount: 0, changeCount: 0 };

    let navs = '';
    let subs = '';

    if (role === 'sysadmin') {
      const inA23 = isA && (subKey === 'a2' || subKey === 'a3');
      const inA145 = isA && ['a1', 'a4', 'a5'].includes(subKey);
      const inRev = isA && subKey === 'review';
      navs = [
        navItem(wsKey === 'home' || isSys, '#/', '系統與權限', badgeHtml(bd.sysTotal, 'pre')),
        navItem(isAdminHome, '#/admin', '總召指揮'),
        navItem(inRev, '#/review', '進度協調', badgeHtml(bd.a6Total)),
        navItem(inA23, '#/a2', '總表與人員'),
        navItem(inA145, '#/a1', '規則定版'),
        navItem(isBOrArea || isP, `#/a/${a}`, '各區作業'),
        navItem(isRun, '#/c1', '運行調度', badgeHtml(rtSum.alertCount))
      ].join('');

      if (inA23) {
        subs = [
          navItem(subKey === 'a2', '#/a2', '年度總表 (A2)'),
          navItem(subKey === 'a3', '#/a3', '人員狀態 (A3)')
        ].join('');
      } else if (inA145) {
        subs = [
          navItem(subKey === 'a1', '#/a1', '建置與初版 (A1)'),
          navItem(subKey === 'a4', '#/a4', '規則與試算 (A4)'),
          navItem(subKey === 'a5', '#/a5', '定版與匯出 (A5)')
        ].join('');
      } else if (isBOrArea || isP) {
        subs = [
          navItem(subKey === 'b1', `#/b1/${a}`, '區長首頁 (B1)'),
          navItem(subKey === 'b3' || subKey === 'a', `#/a/${a}`, '本區排人 (B3)'),
          navItem(subKey === 't' || subKey === 'b5', `#/t/${a}`, '分工與送出 (B5)'),
          navItem(isP, '#/p', '提案與試算 (B2)')
        ].join('');
      } else if (isRun) {
        subs = [
          navItem(subKey === 'c1', '#/c1', '調度台 (C1)'),
          navItem(subKey === 'c2', '#/c2', '需求變更 (C2)'),
          navItem(subKey === 'c3', '#/c3', '回饋檢討 (C3)'),
          navItem(isM4, '#/m4', '本週服務 (M4)'),
          navItem(isM7, '#/m7', '公告指南 (M7)')
        ].join('');
      } else if (isOv) {
        subs = [
          navItem(true, '#/overview', '系統指南 (00)'),
          navItem(false, '#/sys', '帳號權限 (R0)'),
          navItem(false, '#/a1', '建置初版 (A1)'),
          navItem(false, '#/a2', '年度總表 (A2)'),
          navItem(false, '#/review', '跨區協調 (A6)'),
          navItem(false, '#/a5', '定版匯出 (A5)')
        ].join('');
      }
    } else if (role === 'admin') {
      const inA23 = isA && (subKey === 'a2' || subKey === 'a3');
      const inA145 = isA && ['a1', 'a4', 'a5'].includes(subKey);
      const inRev = isA && subKey === 'review';
      navs = [
        navItem(wsKey === 'home' || isAdminHome, '#/', '指揮中心'),
        navItem(inA23, '#/a2', '總表與人員'),
        navItem(inRev, '#/review', '進度協調', badgeHtml(bd.a6Total)),
        navItem(isP, '#/p', '提案決議', badgeHtml(bd.openProps, 'pre')),
        navItem(inA145, '#/a1', '規則定版'),
        navItem(isBOrArea, `#/a/${a}`, '各區作業'),
        navItem(isRun, '#/c1', '運行調度', badgeHtml(rtSum.alertCount)),
        navItem(isSys, '#/sys', '帳號權限', badgeHtml(bd.sysTotal, 'pre'))
      ].join('');

      if (inA23) {
        subs = [
          navItem(subKey === 'a2', '#/a2', '年度總表 (A2)'),
          navItem(subKey === 'a3', '#/a3', '人員狀態 (A3)')
        ].join('');
      } else if (inA145) {
        subs = [
          navItem(subKey === 'a1', '#/a1', '建置與初版 (A1)'),
          navItem(subKey === 'a4', '#/a4', '規則與試算 (A4)'),
          navItem(subKey === 'a5', '#/a5', '定版與匯出 (A5)')
        ].join('');
      } else if (isBOrArea || isP) {
        subs = [
          navItem(subKey === 'b1', `#/b1/${a}`, '區長首頁 (B1)'),
          navItem(subKey === 'b3' || subKey === 'a', `#/a/${a}`, '本區排人 (B3)'),
          navItem(subKey === 't' || subKey === 'b5', `#/t/${a}`, '分工與送出 (B5)'),
          navItem(isP, '#/p', '提案與試算 (B2)')
        ].join('');
      } else if (isRun) {
        subs = [
          navItem(subKey === 'c1', '#/c1', '調度台 (C1)'),
          navItem(subKey === 'c2', '#/c2', '需求變更 (C2)'),
          navItem(subKey === 'c3', '#/c3', '回饋檢討 (C3)'),
          navItem(isM4, '#/m4', '本週服務 (M4)'),
          navItem(isM7, '#/m7', '公告指南 (M7)')
        ].join('');
      } else if (isOv) {
        subs = [
          navItem(true, '#/overview', '系統指南 (00)'),
          navItem(false, '#/a1', '建置初版 (A1)'),
          navItem(false, '#/a2', '年度總表 (A2)'),
          navItem(false, '#/review', '跨區協調 (A6)'),
          navItem(false, '#/a5', '定版匯出 (A5)')
        ].join('');
      }
    } else if (role === 'lead') {
      const inB3 = wsKey === 'area' && (subKey === 'b3' || subKey === 'a');
      const inB5 = wsKey === 'area' && (subKey === 't' || subKey === 'b5');
      navs = [
        navItem(wsKey === 'home' || (wsKey === 'B' && subKey === 'b1'), '#/', '本區工作台'),
        navItem(inB3, `#/a/${a}`, '本區排人'),
        navItem(isP, '#/p', '提案試算', badgeHtml(bd.needVoteProps, 'pre')),
        navItem(inB5, `#/t/${a}`, '分工與送出', badgeHtml(bd.approvals)),
        navItem(isRun, '#/m3', '運行帶隊'),
        navItem(isMy, '#/my', '我的班表')
      ].join('');

      if (isBOrArea || isP) {
        subs = [
          navItem(subKey === 'b1', `#/b1/${a}`, '區長任務表 (B1)'),
          navItem(subKey === 'b3' || subKey === 'a', `#/a/${a}`, '本區排人 (B3)'),
          navItem(subKey === 't' || subKey === 'b5', `#/t/${a}`, '分工與送出 (B5)'),
          navItem(isP, '#/p', '提案與試算 (B2)')
        ].join('');
      } else if (isRun) {
        subs = [
          navItem(subKey === 'm3', '#/m3', '當日點名 (M3)'),
          navItem(subKey === 'm10', '#/m10', '車輛安排 (M10)'),
          navItem(isM4, '#/m4', '本週服務 (M4)'),
          navItem(isLookup, '#/m6', '查詢 (M6)'),
          navItem(isM7, '#/m7', '公告指南 (M7)')
        ].join('');
      }
    } else if (role === 'sched') {
      navs = [
        navItem(wsKey === 'home', '#/', '負責任務', badgeHtml(bd.myTodo)),
        navItem(isBOrArea, `#/a/${a}`, '本區排人'),
        navItem(isP, '#/p', '提案討論'),
        navItem(isRun, '#/m3', '運行帶隊'),
        navItem(isMy, '#/my', '我的班表')
      ].join('');
      if (isRun) {
        subs = [
          navItem(subKey === 'm3', '#/m3', '當日點名 (M3)'),
          navItem(subKey === 'm10', '#/m10', '車輛安排 (M10)'),
          navItem(isM4, '#/m4', '本週服務 (M4)'),
          navItem(isLookup, '#/m6', '查詢 (M6)'),
          navItem(isM7, '#/m7', '公告指南 (M7)')
        ].join('');
      }
    } else if (role === 'member' || role === 'unbound') {
      navs = [
        navItem(wsKey === 'home' || isMy, '#/', '我的班表'),
        navItem(isM4, '#/m4', '本週服務'),
        navItem(isLookup || isBOrArea || isP, '#/m6', '全堂查詢'),
        navItem(isM7, '#/m7', '公告指南'),
        navItem(isLogin, '#/login', '帳號與綁定')
      ].join('');
    } else {
      navs = [
        navItem(wsKey === 'home', '#/', '查班首頁'),
        navItem(isM4, '#/m4', '本週服務'),
        navItem(isLookup || isBOrArea || isP, '#/m6', '全堂查詢'),
        navItem(isM7, '#/m7', '公告指南'),
        navItem(isLogin, '#/login', '登入 / 綁定')
      ].join('');
    }

    const pub = !!(D().meta && D().meta.published);
    const verTxt = pub || String(draftVer()).includes('定版') ? esc(draftVer()) : `草案 ${esc(draftVer())}`;
    return `<header class="ws-header no-print">
      <div class="ws-top">
        <a class="ws-brand" href="#/">
          <div class="ws-logo" aria-hidden="true">達</div>
          <div><div class="ws-title">天達堂排班系統</div><div class="ws-sub">116 年度 · ${verTxt}</div></div>
        </a>
        <nav class="ws-nav" aria-label="工作台">${navs}</nav>
        ${accountBtn()}
      </div>
      ${subs ? `<div class="sub-nav">${subs}</div>` : ''}
    </header>`;
  }
  function currentAreaForNav(r) {
    if (r && (r.v === 'a' || r.v === 't' || r.v === 'b1') && WORK_AREAS.includes(r.pathArg)) return r.pathArg;
    if (r && r.v === 'g' && gmOf(r.pathArg)) return gmOf(r.pathArg).area;
    if (r && r.v === 's' && M && M.byId[r.pathArg]) return M.byId[r.pathArg].area;
    return defaultArea();
  }
  function globalBottomNav(r) {
    const a = currentAreaForNav(r);
    const role = activeRole();
    const bd = roleBadges(a);
    const it = (href, active, t, badge) => `<a href="${href}" class="${active ? 'on' : ''}"><span>${t}</span>${badge || ''}</a>`;
    const isHome = !r || !r.v;
    const isPubBrowse = r && ['lookup', 'm6', 'a', 'g', 's', 'b1', 'p', 'overview'].includes(r.v);
    const RT = window.TDRuntime;
    const rtSum = RT && RT.getRuntimeSummary && M ? RT.getRuntimeSummary(consoleCtx()) : { alertCount: 0 };

    if (role === 'sysadmin') {
      return `<nav class="bnav cols-5 no-print" aria-label="行動版快捷導覽">
        ${it('#/', isHome || (r && r.v === 'sys'), '權限', badgeHtml(bd.sysTotal))}
        ${it('#/admin', r && r.v === 'admin', '指揮')}
        ${it('#/c1', r && ['c1', 'c2', 'c3'].includes(r.v), '調度', badgeHtml(rtSum.alertCount))}
        ${it('#/review', r && r.v === 'review', '進度', badgeHtml(bd.a6Total))}
        ${it('#/a2', r && (r.v === 'a2' || r.v === 'a3'), '總表')}
      </nav>`;
    }
    if (role === 'admin') {
      return `<nav class="bnav cols-5 no-print" aria-label="行動版快捷導覽">
        ${it('#/', isHome, '指揮')}
        ${it('#/review', r && r.v === 'review', '進度', badgeHtml(bd.a6Total))}
        ${it('#/p', r && r.v === 'p', '提案', badgeHtml(bd.openProps, 'pre'))}
        ${it('#/c1', r && ['c1', 'c2', 'c3'].includes(r.v), '調度', badgeHtml(rtSum.alertCount))}
        ${it('#/a5', r && ['a1', 'a4', 'a5'].includes(r.v), '定版')}
      </nav>`;
    }
    if (role === 'lead') {
      return `<nav class="bnav cols-5 no-print" aria-label="行動版快捷導覽">
        ${it('#/', isHome || (r && r.v === 'b1'), '本區')}
        ${it('#/a/' + a, r && ['a', 'g', 's'].includes(r.v), '排人')}
        ${it('#/p', r && r.v === 'p', '提案', badgeHtml(bd.needVoteProps, 'pre'))}
        ${it('#/m3', r && ['m3', 'm10'].includes(r.v), '帶隊')}
        ${it('#/my', r && ['my', 'm1', 'm2', 'm9', 'm11'].includes(r.v), '我的')}
      </nav>`;
    }
    if (role === 'sched') {
      return `<nav class="bnav cols-4 no-print" aria-label="行動版快捷導覽">
        ${it('#/', isHome, '任務', badgeHtml(bd.myTodo))}
        ${it('#/m3', r && ['m3', 'm10'].includes(r.v), '帶隊')}
        ${it('#/p', r && r.v === 'p', '提案')}
        ${it('#/my', r && ['my', 'm1', 'm2', 'm9', 'm11'].includes(r.v), '我的')}
      </nav>`;
    }
    if (role === 'member' || role === 'unbound') {
      return `<nav class="bnav cols-4 no-print" aria-label="行動版快捷導覽">
        ${it('#/', isHome || (r && ['my', 'm1', 'm2', 'm9', 'm11'].includes(r.v)), '我的班表')}
        ${it('#/m4', r && (r.v === 'm4' || r.v === 'm5'), '本週')}
        ${it('#/m6', isPubBrowse, '查詢')}
        ${it('#/m7', r && r.v === 'm7', '指南')}
      </nav>`;
    }
    return `<nav class="bnav cols-4 no-print" aria-label="行動版快捷導覽">
      ${it('#/m4', r && (r.v === 'm4' || r.v === 'm5'), '本週')}
      ${it('#/m6', isPubBrowse, '查詢')}
      ${it('#/m7', r && r.v === 'm7', '指南')}
      ${it('#/login', r && (r.v === 'login' || r.v === 'bind'), '登入')}
    </nav>`;
  }
  function issueLines(list, max) {
    const active = list.filter((c) => !c.accepted), acc = list.filter((c) => c.accepted);
    const L = active.slice(0, max || 3);
    let h = L.map((c) => `<div class="iss ${c.lvl === '違規' ? 'bad' : 'warn'}">${esc(c.msg)}</div>`).join('');
    if (active.length > L.length) h += `<div class="muted small">還有 ${active.length - L.length} 則</div>`;
    if (acc.length) h += `<div class="muted small">另有 ${acc.length} 則已標為「接受例外」</div>`;
    return h;
  }

  /* ---------------- 畫面：V2 全角色自動分流首頁與專屬視圖 ---------------- */
  function seedNoticeHtml() {
    if ((D().meta || {}).seeded) return '';
    return `<section class="card warnbox"><b>這個年度還沒有初始資料。</b><div class="muted">初始化會把 115 年的組別名單與初始調整提案帶進來當起點，各區再調整。</div>
      ${store.mode === 'local' || isAdmin() ? `<button class="btn pri" data-act="seed">初始化 116 年資料</button>` : `<div class="muted">請總召或調度台登入後初始化。</div>`}</section>`;
  }

  function vHomeAdmin() {
    const seeded = !!(D().meta || {}).seeded;
    const pub = !!(D().meta || {}).published;
    const curArea = defaultArea();
    const bd = roleBadges(curArea);
    const activeAreas = WORK_AREAS.filter((a) => areaGroups(a).length + areaDated(a).length > 0);
    const submittedN = bd.submitted;
    const confirmedN = activeAreas.filter((a) => ((D().areas || {})[a] || {}).status === 'confirmed').length;
    const unsubmitted = activeAreas.filter((a) => {
      const st = ((D().areas || {})[a] || {}).status || 'editing';
      return st === 'editing' || st === 'not_started';
    });
    const orphanBinds = Object.entries(D().users || {}).filter(([, u]) => u && u.bindStatus === 'pending' && !AREAS.includes(u.bindArea));
    const ranks = seeded ? allAreaLoadRank() : [];
    const maxAvg = Math.max(1, ...ranks.map((x) => x.avg));

    const stageIdx = pub ? 3 : (submittedN + confirmedN >= activeAreas.length && activeAreas.length ? 2 : 1);
    const stages = [
      { n: '1', t: '建置與規則', d: 'A1 初版 · A4 規則', href: '#/a1' },
      { n: '2', t: '各區排人中', d: `${submittedN + confirmedN}／${activeAreas.length} 單位送出`, href: '#/review' },
      { n: '3', t: '跨區協調確認', d: `碰撞 ${bd.clashes} · 提案 ${bd.openProps}`, href: '#/review' },
      { n: '4', t: '鎖定與印刷', d: pub ? '已定版鎖定' : 'A5 服務手冊', href: '#/a5' }
    ];
    const flowHtml = `<ol class="flow-steps" aria-label="年度排班四階段">${stages.map((st, i) => {
      const cls = i < stageIdx ? 'done' : i === stageIdx ? 'cur' : '';
      return `<li class="flow-step ${cls}"><a href="${st.href}" style="color:inherit;text-decoration:none;display:block"><div class="fs-d">階段 ${st.n}</div><div class="fs-t">${esc(st.t)}</div><div class="fs-d">${esc(st.d)}</div></a></li>`;
    }).join('')}</ol>`;

    const areaCards = activeAreas.map((a) => {
      const s = seeded ? areaStats(a) : null;
      const tot = s ? s.groups.length + s.dated.length : 0;
      const done = s ? s.gDone + s.dDone : 0;
      const pct = tot ? Math.round(done / tot * 100) : 0;
      const [cls, lab] = ST_LABEL[s ? s.status : 'editing'];
      return `<div class="row ${s && s.clash ? 'row-st-bad' : s && s.pre ? 'row-st-pre' : s && s.status === 'confirmed' ? 'row-st-ok' : ''}">
        <div class="row-h">
          <div class="row-t"><a href="#/a/${a}" style="text-decoration:none"><b class="c-${a}">${a}</b></a>${s ? tag(cls, lab) : ''}${s && s.after ? tag('pl', `異動 ${s.after}`) : ''}</div>
          <span class="num small">${pct}%（${done}／${tot}）</span>
        </div>
        <div class="bar"><div style="width:${pct}%"></div></div>
        ${s ? `<div class="muted small">組別 ${s.gDone}／${s.groups.length} · 依日期 ${s.dDone}／${s.dated.length}${s.short ? ` · <span class="t-warn">缺 ${s.short}</span>` : ''}${s.clash ? ` · <span class="t-bad">撞期 ${s.clash}</span>` : ''}${s.pre ? ` · 預排 ${s.pre}` : ''}</div>` : ''}
        <div class="acts"><a class="btn sm" href="#/b1/${a}">區長首頁</a><a class="btn sm pri-out" href="#/a/${a}">排人</a><a class="btn sm" href="#/t/${a}">分工</a></div>
      </div>`;
    }).join('');

    const remindBox = UI.r1RemindOpen ? `<section class="card warnbox">
      <div class="row-h"><b>一鍵催繳尚未送出的單位</b><button type="button" class="btn sm" data-act="toggle-r1-remind">關閉</button></div>
      <div class="muted small">尚未送出：<b>${unsubmitted.length ? esc(unsubmitted.join('、')) : '全部單位皆已送出'}</b></div>
      ${unsubmitted.length ? `<button type="button" class="btn sm pri" data-act="copy-remind" data-text="${esc(`【天達堂 116 排班提醒】請 ${unsubmitted.join('、')} 區長完成本區排人後，於「分工與送出」點擊送出給總召確認。`)}">複製 LINE 群組催繳訊息</button>` : ''}
    </section>` : '';

    return `${wsHeader(route().v === 'admin' ? 'admin-home' : 'home', '', curArea)}<main class="wide-main">
      ${seedNoticeHtml()}
      <div class="page-head">
        <div>
          <div class="muted small">R1 排班總召／人資處 · ${esc(draftVer())}</div>
          <h1>年度排班指揮中心</h1>
          <p class="muted" style="margin:4px 0 0">優先處理各區送出、提案決議與跨區碰撞；其餘設定可由上方分頁快速切換。</p>
        </div>
        <div class="acts">
          <button type="button" class="btn" data-act="toggle-r1-remind">提醒未送出 (${unsubmitted.length})</button>
          <a class="btn pri" href="#/review">跨區協調 (A6)</a>
          <a class="btn blue-out" href="#/a5">定版匯出 (A5)</a>
        </div>
      </div>
      ${remindBox}
      ${flowHtml}
      <section class="cmd-grid" aria-label="今日優先待辦">
        <a class="cmd-card ${bd.submitted ? 'cmd-ok' : ''}" href="#/review">
          <div class="cmd-k">待確認送出區</div>
          <div class="cmd-v">${bd.submitted} <span class="small muted">區</span></div>
          <div class="cmd-s">已確認 ${confirmedN} 區 · 未送出 ${unsubmitted.length} 區 →</div>
        </a>
        <a class="cmd-card ${bd.openProps ? 'cmd-info' : ''}" href="#/p">
          <div class="cmd-k">待總召決議提案</div>
          <div class="cmd-v">${bd.openProps} <span class="small muted">件</span></div>
          <div class="cmd-s">進入甲乙丙試算與套用 →</div>
        </a>
        <a class="cmd-card ${bd.clashes ? 'cmd-bad' : ''}" href="#/review">
          <div class="cmd-k">跨區同日撞期碰撞</div>
          <div class="cmd-v">${bd.clashes} <span class="small muted">筆</span></div>
          <div class="cmd-s">區請求協調 ${bd.openCoord} · 異動 ${bd.afterAreas} 區 →</div>
        </a>
        <div class="cmd-card ${orphanBinds.length ? 'cmd-warn' : ''}">
          <div class="cmd-k">無區長單位待審綁定</div>
          <div class="cmd-v">${orphanBinds.length} <span class="small muted">筆</span></div>
          <div class="cmd-s">${orphanBinds.length ? `${esc(orphanBinds[0][1].name || '')}（${esc(orphanBinds[0][1].bindArea || '')}）` : '目前沒有待審申請'}</div>
          ${orphanBinds.length ? `<div class="acts" style="margin-top:4px"><button type="button" class="btn sm pri" data-act="approve-bind" data-uid="${esc(orphanBinds[0][0])}" data-ok="1">同意首筆</button><a class="btn sm" href="#/review">全部處理</a></div>` : `<a class="small" href="#/a3" style="margin-top:auto">查看 377 人名冊 →</a>`}
        </div>
      </section>
      <div class="split-grid">
        <div class="split-main">
          <div class="sec-h"><h2>各單位排人進度（${activeAreas.length} 單位）</h2><a class="link small" href="#/a2">進入年度總表 (A2) →</a></div>
          <section class="area-cards-grid">${areaCards}</section>
        </div>
        <aside class="split-side">
          <section class="card">
            <div class="row-h"><h2>各區人均次數平衡</h2><a class="small" href="#/a2">調區試算 →</a></div>
            ${ranks.map((r) => `<div class="load-row"><b class="c-${r.area}">${r.area}</b>
              <div class="load-bar"><div style="width:${Math.round(r.avg / maxAvg * 100)}%;background:currentColor" class="c-${r.area}"></div></div>
              <span class="num small" style="text-align:right">${r.avg.toFixed(1)}</span></div>`).join('') || '<div class="muted small">尚未初始化</div>'}
          </section>
          <section class="card">
            <h2>控制台快捷工具</h2>
            <div class="acts">
              <a class="btn sm pri-out" href="#/a1">A1 建置初版</a>
              <a class="btn sm" href="#/a2">A2 年度總表</a>
              <a class="btn sm" href="#/a3">A3 人員狀態</a>
              <a class="btn sm" href="#/a4">A4 規則試算</a>
              <a class="btn sm" href="#/a5">A5 印刷定版</a>
              <a class="btn sm blue-out" href="#/sys">帳號與權限管理</a>
              <a class="btn sm" href="#/overview">00 系統指南</a>
            </div>
          </section>
          <section class="card" style="border-left:4px solid var(--accent)">
            <div class="row-h"><b>運行調度台 (C1–C3)</b>${tag('ok', '已啟用')}</div>
            ${(() => {
              const RT = window.TDRuntime;
              const sum = RT && RT.getRuntimeSummary && M ? RT.getRuntimeSummary(consoleCtx()) : { alertCount: 0, changeCount: 0, fbCount: 0 };
              return `<div class="muted small">14 天內待處理調度 <b>${sum.alertCount}</b> 件 · 變更清單 <b>${sum.changeCount}</b> 筆 · 回饋 <b>${sum.fbCount}</b> 筆</div>`;
            })()}
            <div class="acts">
              <a class="btn sm pri" href="#/c1">C1 調度台</a>
              <a class="btn sm" href="#/c2">C2 需求變更</a>
              <a class="btn sm" href="#/c3">C3 回饋檢討</a>
            </div>
          </section>
        </aside>
      </div>
    </main>`;
  }

  function vHomeLead(area) {
    const a = WORK_AREAS.includes(area) ? area : defaultArea();
    const seeded = !!(D().meta || {}).seeded;
    if (!seeded) {
      return `${wsHeader('home', '', a)}<main class="wide-main">${seedNoticeHtml()}</main>`;
    }
    const S = areaStats(a), am = areaMetrics(a);
    const ranks = allAreaLoadRank();
    const myRank = ranks.findIndex((x) => x.area === a) + 1;
    const maxAvg = Math.max(1, ...ranks.map((x) => x.avg));
    const [stCls, stLab] = ST_LABEL[S.status];
    const bd = roleBadges(a);
    const tot = S.groups.length + S.dated.length, done = S.gDone + S.dDone;
    const pct = tot ? Math.round(done / tot * 100) : 0;

    // 1. 預排待確認清單（組別 + 依日期）
    const preItems = [];
    for (const g of S.groups) for (const [pid, r] of pidRecs((D().groups || {})[g.gm.id])) if (r.pre) {
      preItems.push({ kind: 'groups', key: g.gm.id, pid: +pid, title: g.gm.name, pname: (M.pById[+pid] || {}).n || pid, href: '#/g/' + g.gm.id });
    }
    for (const x of S.dated) for (const [pid, r] of pidRecs((D().assign || {})[x.s.id])) if (r.pre) {
      preItems.push({ kind: 'assign', key: x.s.id, pid: +pid, title: slotName(x.s), pname: (M.pById[+pid] || {}).n || pid, href: '#/s/' + x.s.id });
    }

    // 2. 待審核姓名綁定與排班申請
    const bindPends = Object.entries(D().users || {}).filter(([, u]) => u && u.bindStatus === 'pending' && u.bindArea === a);
    const memPends = Object.entries((D().members || {})[a] || {}).filter(([, m]) => m && m.status === 'pending');

    // 3. 待本區表態之提案
    const openProps = propList().filter((p) => p.status !== 'resolved' && (p.area === a || (p.targetAreas || []).includes(a)));
    const areaViols = ISS.filter((c) => !c.accepted && c.scope === '區' && c.lvl === '違規' && c.area === a);
    const nom = (D().nominations || {})[a] || {};

    let todoHtml = '';
    if (preItems.length) {
      todoHtml += `<section class="pre-banner">
        <div class="row-h"><b>總召預排待您確認（${preItems.length} 筆）</b><span class="small">只有區長能確認或重排</span></div>
        ${preItems.slice(0, 4).map((it) => `<div class="row-h" style="background:var(--surface);color:var(--ink);padding:8px 10px;border-radius:8px">
          <div><a href="${it.href}" style="font-weight:700">${esc(it.pname)}</a> <span class="muted small">· ${esc(it.title)}</span></div>
          <div class="acts"><button type="button" class="btn sm pri" data-act="pre-ok" data-kind="${it.kind}" data-key="${esc(it.key)}" data-pid="${it.pid}" data-area="${a}" data-label="${esc(it.title)}">確認</button>
            <button type="button" class="btn sm" data-act="rm" data-kind="${it.kind}" data-key="${esc(it.key)}" data-pid="${it.pid}" data-area="${a}" data-label="${esc(it.title)}">重排</button></div>
        </div>`).join('')}
        ${preItems.length > 4 ? `<a class="btn sm pre-out" href="#/b1/${a}">查看全部 ${preItems.length} 筆預排 →</a>` : ''}
      </section>`;
    }
    if (bindPends.length || memPends.length) {
      todoHtml += `<section class="card warnbox">
        <div class="row-h"><b>待審核申請（姓名綁定 ${bindPends.length} · 排班人員 ${memPends.length}）</b><a class="btn sm" href="#/t/${a}">前往分工處理 →</a></div>
        ${bindPends.slice(0, 3).map(([uid, u]) => {
          const p0 = M.pById[+u.pid], ap = (D().addedPeople || {})[u.pid];
          return `<div class="row-h"><span><b>${esc(u.name)}</b> 申請綁定「${esc(p0 ? p0.n : (ap ? ap.n : u.pid))}」</span>
            <div class="acts"><button type="button" class="btn sm pri" data-act="approve-bind" data-uid="${esc(uid)}" data-ok="1">同意</button><button type="button" class="btn sm" data-act="approve-bind" data-uid="${esc(uid)}" data-ok="0">不同意</button></div></div>`;
        }).join('')}
        ${memPends.slice(0, 3).map(([uid, m]) => `<div class="row-h"><span><b>${esc(m.name)}</b> 申請加入本區排班人員</span>
          <div class="acts"><button type="button" class="btn sm pri" data-act="approve" data-area="${a}" data-uid="${esc(uid)}">同意</button><button type="button" class="btn sm" data-act="unmember" data-area="${a}" data-uid="${esc(uid)}">不同意</button></div></div>`).join('')}
      </section>`;
    }
    if (openProps.length) {
      todoHtml += `<section class="card" style="border-left:4px solid var(--info)">
        <div class="row-h"><b>與本區有關的調整提案（${openProps.length} 件）</b><a class="btn sm blue-out" href="#/p">提案總覽 →</a></div>
        ${openProps.slice(0, 3).map((p) => {
          const v = (p.votes || {})[a];
          return `<div class="row-h"><div><a href="#/p/${encodeURIComponent(p.id)}" style="font-weight:700">${esc(p.id)} ${esc(p.title)}</a>
            <div class="muted small">${esc(p.type)} · 本區表態：${v ? esc(v.st) : '尚未表態'}</div></div>
            <a class="btn sm blue" href="#/p/${encodeURIComponent(p.id)}">看試算與表態</a></div>`;
        }).join('')}
      </section>`;
    }
    if (S.clash || areaViols.length) {
      todoHtml += `<section class="clash-box">
        <div class="row-h"><b>本區需排除衝突（撞期 ${S.clash} 筆 · 區級違規 ${areaViols.length} 筆）</b>
          <a class="btn sm bad" href="#/a/${a}">立即進排人檢視</a></div>
        <div class="small">${areaViols[0] ? esc(areaViols[0].msg) : '同日撞到兩份名單的人員請進入排人頁面協調或移出。'}</div>
      </section>`;
    }

    return `${wsHeader('home', 'b1', a)}<main class="wide-main">
      <div class="page-head">
        <div>
          <div class="c-${a}" style="font-size:13px;font-weight:700">R2 ${esc(a)}區 · 區長工作台（${esc(draftVer())}） ${anncVerLabel()}</div>
          <div class="row-t"><h1>${esc(a)}區　年度任務與排班首頁</h1>${tag(stCls, stLab)}${S.after ? tag('pl', `送出後變更 ${S.after}`) : ''}</div>
        </div>
        <div class="acts">
          <label style="font-size:12px">看其他區<select data-act-change="b1-area">${AREAS.map((x) => `<option ${x === a ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
          <a class="btn blue-out" href="#/b1/${a}">完整任務表 (B1)</a>
        </div>
      </div>

      ${anncCardHtml(a)}
      ${jtRemindHtml(a)}
      ${todoHtml || `<section class="card" style="border-left:4px solid var(--ok)"><b>目前沒有急迫待確認事項</b><div class="muted small">可直接檢視本區排人進度，確認無誤後送出給總召。</div></section>`}

      <div class="split-grid">
        <div class="split-main">
          <section class="card row-st-ok" style="gap:12px">
            <div class="row-h"><h2>本區排人總進度</h2><span class="num" style="font-size:20px;font-weight:700">${pct}%</span></div>
            <div class="bar"><div style="width:${pct}%"></div></div>
            <div class="kpi-grid">
              <div class="kpi-card"><div class="kpi-l">有組別勤務</div><div class="kpi-v">${S.gDone}／${S.groups.length}</div><div class="kpi-s">改組員全年一起變</div></div>
              <div class="kpi-card"><div class="kpi-l">依日期勤務</div><div class="kpi-v">${S.dDone}／${S.dated.length}</div><div class="kpi-s">${S.short ? `尚缺 ${S.short} 格` : '全部額滿'}</div></div>
              <div class="kpi-card"><div class="kpi-l">人均次數</div><div class="kpi-v">${am.avgLoad.toFixed(1)}</div><div class="kpi-s">六區第 ${myRank} 高</div></div>
            </div>
            <div class="act-bar2">
              <a class="btn pri big" href="#/a/${a}">進入本區排人 (B3)</a>
              <a class="btn pri-out big" href="#/t/${a}">檢查並送出給總召 (B5)${bd.approvals ? ` (${bd.approvals})` : ''}</a>
            </div>
          </section>
          <section class="card">
            <div class="row-h"><h2>需要換日、換區或請求支援？</h2><a class="btn sm blue" href="#/p/new?area=${a}">＋ 提出新調整 (B2)</a></div>
            <div class="muted small">提出後系統會先用同一套規則引擎試算甲、乙、丙方案對各區人數與衝突的影響，再請相關區區長表態。</div>
          </section>
        </div>
        <aside class="split-side">
          <section class="card">
            <div class="row-h"><h2>帶隊人與儲備廚師提名</h2><a class="small" href="#/b1/${a}">前往填寫 →</a></div>
            <div class="kv"><span>小組長提名</span><b class="${nom.leads ? 't-ok' : 't-warn'}">${nom.leads ? esc(nom.leads) : '尚未填寫'}</b></div>
            <div class="kv"><span>儲備廚師</span><b class="${nom.cooks ? 't-ok' : 't-warn'}">${nom.cooks ? esc(nom.cooks) : '尚未填寫'}</b></div>
          </section>
          <details class="card">
            <summary>查看六區人均次數與各區進度（唯讀參考）</summary>
            <div style="display:flex;flex-direction:column;gap:8px;padding-top:8px">
              ${ranks.map((r) => `<div class="load-row"><b class="c-${r.area}">${r.area}</b>
                <div class="load-bar"><div style="width:${Math.round(r.avg / maxAvg * 100)}%;background:currentColor" class="c-${r.area}"></div></div>
                <span class="num small" style="text-align:right">${r.avg.toFixed(1)}</span></div>`).join('')}
            </div>
          </details>
          <section class="phase-preview">
            <div class="row-h"><b>階段五藍圖預留</b>${tag('pl', '定版後啟用')}</div>
            <div class="muted small">定版後可於此直接追蹤本區現場點名（<b>M3</b>）與派車接駁進度（<b>M10</b>）。</div>
          </section>
        </aside>
      </div>
    </main>`;
  }

  function vHomeSched(area) {
    const a = WORK_AREAS.includes(area) ? area : defaultArea();
    const seeded = !!(D().meta || {}).seeded;
    if (!seeded) {
      return `${wsHeader('home', '', a)}<main class="wide-main">${seedNoticeHtml()}</main>`;
    }
    const S = areaStats(a);
    const m = memberOf(a);
    const scopeNames = m && m.scope ? KINDS.filter(([k]) => m.scope[k]).map(([, t]) => t).join('、') : '本區全部項目';
    const myGroups = S.groups.filter((g) => isMineItem(a, kindOfGroup(g.gm.id)));
    const myDated = S.dated.filter((x) => isMineItem(a, 'jz'));
    const otherGroups = S.groups.filter((g) => !myGroups.includes(g));
    const otherDated = S.dated.filter((x) => !myDated.includes(x));
    const stClsOf = (x) => (x.clash ? 'row-st-bad' : x.pre ? 'row-st-pre' : !x.done ? 'row-st-wn' : 'row-st-ok');

    const grpCards = myGroups.map((g) => {
      const slots = groupSlots(g.gm.id);
      return `<a class="row ${stClsOf(g)}" href="#/g/${esc(g.gm.id)}">
        <div class="row-h"><b>${esc(g.gm.name)}</b><span class="num">${g.n ? `職務 ${g.roleCnt}／${g.n} 人` : '0 人'}</span></div>
        <div class="muted small">全年 ${slots.length} 場同步套用${g.lead ? ` · 帶隊 ${esc(g.lead.n)}` : ''}</div>
        <div class="row-t">${g.pre ? tag('pre', `預排 ${g.pre}`) : ''}${g.clash ? tag('bad', `撞期 ${g.clash}`) : ''}${holdTag(g.hold)}${g.gap > 0 ? tag('wn', '人數不足') : ''}${g.done ? tag('ok', '已排好 ✓') : ''}</div>
      </a>`;
    }).join('');

    const datedCards = myDated.slice().sort((x, y) => (x.done - y.done) || x.s.d.localeCompare(y.s.d)).map((x) => `<a class="row ${stClsOf(x)}" href="#/s/${esc(x.s.id)}">
      <div class="row-h"><b>${esc(slotName(x.s))}</b><span class="num ${x.gap > 0 ? 't-bad' : ''}">${x.n}／${x.need} 人</span></div>
      <div class="row-t">${tag('no', x.s.cat)}${jtTag(x.s)}${x.pre ? tag('pre', `預排 ${x.pre}`) : ''}${x.clash ? tag('bad', `撞期 ${x.clash}`) : ''}${holdTag(x.hold)}${x.gap > 0 ? tag('wn', `缺 ${x.gap} 人`) : ''}${x.done ? tag('ok', '已排滿 ✓') : ''}</div>
    </a>`).join('');

    return `${wsHeader('home', '', a)}<main class="wide-main">
      <div class="page-head">
        <div>
          <div class="c-${a}" style="font-size:13px;font-weight:700">R3 ${esc(a)}區 · 分項排班幹部工作台</div>
          <h1>我負責的排班任務</h1>
        </div>
        <div class="acts">
          <a class="btn pri-out" href="#/a/${a}">看全區月曆與排人 (B3)</a>
        </div>
      </div>
      ${jtRemindHtml(a)}
      <div class="scope-banner">
        <div><b>您的授權範圍：${esc(a)}區・${esc(scopeNames)}</b><div class="small muted">首頁僅顯示您負責的組別與場次，其餘項目已收合不干擾操作。</div></div>
        ${tag('ok', `負責 ${myGroups.length} 組・${myDated.length} 場`)}
      </div>
      <div class="split-grid">
        <div class="split-main">
          ${myGroups.length ? `<section class="card"><h2>有組別的勤務（改組員全年同步）</h2><div class="list">${grpCards}</div></section>` : ''}
          ${myDated.length ? `<section class="card"><h2>依日期排人的勤務（${myDated.length} 場）</h2><div class="list">${datedCards}</div></section>` : ''}
          ${!myGroups.length && !myDated.length ? `<section class="card"><div class="empty">目前授權範圍內沒有待排勤務，請點右上方「看全區月曆」或洽區長調整分工。</div></section>` : ''}
          ${(otherGroups.length || otherDated.length) ? `<details class="card"><summary>查看 ${esc(a)} 區其他組別與勤務進度（唯讀 · ${otherGroups.length + otherDated.length} 項）</summary>
            <div class="list" style="padding-top:8px">
              ${otherGroups.map((g) => `<a class="row" href="#/g/${esc(g.gm.id)}"><div class="row-h"><b>${esc(g.gm.name)}</b><span class="num small">${g.n} 人 · ${g.done ? '已排好' : '調整中'}</span></div></a>`).join('')}
              ${otherDated.slice(0, 12).map((x) => `<a class="row" href="#/s/${esc(x.s.id)}"><div class="row-h"><span>${esc(slotName(x.s))}</span><span class="num small">${x.n}／${x.need}</span></div></a>`).join('')}
            </div>
          </details>` : ''}
        </div>
        <aside class="split-side">
          <section class="card">
            <h2>協作與分工提醒</h2>
            <div class="muted small">排人時支援直接從 LINE 貼上多人姓名批次加入，若有撞期紅框可一鍵通知總召協調。</div>
            <a class="btn sm" href="#/t/${a}">查看分工與送出狀態 (B5)</a>
          </section>
          <section class="card" style="border-left:4px solid var(--accent)">
            <div class="row-h"><b>當日帶隊與交通工具 (M3／M10)</b>${tag('ok', '已啟用')}</div>
            <div class="muted small">現場一鍵點名、一分鐘服務後回饋，與管理組員共乘車次安排。</div>
            <div class="acts">
              <a class="btn sm pri-out" href="#/m3">M3 當日點名與回饋</a>
              <a class="btn sm blue-out" href="#/m10">M10 車輛安排</a>
            </div>
          </section>
        </aside>
      </div>
    </main>`;
  }

  function vMyService(arg) {
    if (!me()) {
      return `${wsHeader('my', 'my', defaultArea())}<main class="wide-main">
        <section class="card" style="max-width:640px">
          <h1>我的 116 年服務班表</h1>
          <p class="muted">請先登入並綁定您的姓名，就能一鍵查看本人與代管家人的專屬全年服務日程。</p>
          <div class="acts"><a class="btn pri big" href="#/login">前往登入 / 綁定 (M8)</a><a class="btn" href="#/lookup">免登入依姓名查班</a></div>
        </section>
      </main>`;
    }
    const bp = myBoundPerson();
    const u = myUserRec() || {};
    const fam = Object.values(u.family || {});
    const peopleOpts = [];
    if (bp && bp.p) peopleOpts.push({ p: bp.p, rel: '本人', pending: bp.status === 'pending' });
    for (const f of fam) {
      const fp = M && M.pById[+f.pid];
      if (fp) peopleOpts.push({ p: fp, rel: '代管家人', pending: false });
    }
    const curOpt = peopleOpts.find((x) => x.p.id === UI.myFamPid) || peopleOpts[0] || null;
    const onFamTab = String(arg || '').includes('tab=fam');
    const curArea = (curOpt && curOpt.p && AREAS.includes(curOpt.p.a)) ? curOpt.p.a : defaultArea();

    if (!curOpt) {
      return `${wsHeader('my', 'my', curArea)}<main class="wide-main">
        <div class="page-head">
          <div><div class="muted small">R4 個人與代管家人服務</div><h1>尚未綁定名冊姓名</h1></div>
          <a class="btn pri" href="#/login">前往 M8 綁定姓名</a>
        </div>
        <section class="card" style="max-width:680px">
          <p class="muted">綁定您在名冊中的姓名（或加入代管家人）後，這裡會顯示下一場服務倒數與全年時間軸。</p>
          <div class="acts"><button type="button" class="btn pri" data-act="open-acct">立即搜尋姓名並綁定</button><a class="btn" href="#/lookup">先用全堂查詢找班表</a></div>
        </section>
      </main>`;
    }

    const p = curOpt.p;
    const RT = window.TDRuntime;
    const slots = (M ? (M.personSlots[p.id] || []) : []).slice();
    const seenSid = new Set(slots.map((s) => s.id));
    for (const [sid, m] of Object.entries(D().rsvp || {})) {
      if (!seenSid.has(sid) && m && m[p.id] && m[p.id].st === 'sub' && M && M.byId[sid] && !M.byId[sid].cancel) {
        slots.push(M.byId[sid]);
        seenSid.add(sid);
      }
    }
    slots.sort((a, b) => a.ds - b.ds);
    const occ = E.occasions(slots).length;
    const nowDt = new Date();
    const todayStr = `${nowDt.getFullYear()}-${String(nowDt.getMonth() + 1).padStart(2, '0')}-${String(nowDt.getDate()).padStart(2, '0')}`;
    const nextSlot = slots.find((s) => s.d >= todayStr) || slots[0] || null;
    let countdownTxt = '';
    if (nextSlot) {
      const d1 = Date.UTC(+todayStr.slice(0, 4), +todayStr.slice(5, 7) - 1, +todayStr.slice(8, 10));
      const d2 = Date.UTC(+nextSlot.d.slice(0, 4), +nextSlot.d.slice(5, 7) - 1, +nextSlot.d.slice(8, 10));
      const diff = Math.round((d2 - d1) / 86400000);
      countdownTxt = diff === 0 ? '就是今天' : diff > 0 ? `剩 ${diff} 天` : '已排定場次';
    }
    const groupsTxt = (M && M.personGroups[p.id] || []).map((g) => gmOf(g).name).join('、');

    const famPills = `<div class="fam-pills" role="group" aria-label="切換本人或代管家人">
      ${peopleOpts.map((o) => `<button type="button" class="chip ${o.p.id === p.id ? 'on' : ''}" data-act="pick-my-pid" data-pid="${o.p.id}">${esc(o.rel)}：${esc(o.p.n)}${o.pending ? '（待確認）' : ''}</button>`).join('')}
      <button type="button" class="chip" data-act="open-acct">＋ 管理代管家人</button>
    </div>`;

    const heroCard = nextSlot ? `<section class="hero-duty">
      <div class="row-h">
        <span class="tag ok">${esc(countdownTxt)}</span>
        <span class="muted small">${esc(nextSlot.area)}${groupsTxt ? ' · ' + esc(groupsTxt) : ''}</span>
      </div>
      <div class="hero-date num">${(+nextSlot.d.slice(0, 4) - 1911)}／${E.fmtD(nextSlot.d)}（${WD[nextSlot.wd]}）</div>
      <div class="hero-title">${esc(nextSlot.label || nextSlot.cat)}${nextSlot.loc ? ` · ${esc(nextSlot.loc)}` : ''}</div>
      <div class="muted small">同場夥伴 ${(M.asg[nextSlot.id] && M.asg[nextSlot.id].p.length) || 0} 人 · ${esc(p.n)} 116 年共 ${occ} 次（${slots.length} 場）</div>
      ${RT && RT.renderM1Hero ? RT.renderM1Hero(p, nextSlot, consoleCtx()) : ''}
    </section>` : `<section class="hero-duty">
      <h2>${esc(p.n)}（${esc(p.a)}）目前尚未排入 116 年場次</h2>
      <div class="muted small">各區仍在排班中，排定或有需要您支援時將自動顯示於此。</div>
    </section>`;

    const m1ExtraHtml = RT && RT.renderM1Footer ? RT.renderM1Footer(p, consoleCtx()) : '';

    const byYm = new Map();
    for (const s of slots) {
      const ym = s.d.slice(0, 7);
      if (!byYm.has(ym)) byYm.set(ym, []);
      byYm.get(ym).push(s);
    }
    const timelineHtml = [...byYm.entries()].map(([ym, list]) => `<div class="mem">
      <div class="small muted" style="font-weight:700">${esc(rocYmLabel(ym))}</div>
      ${list.map((s) => `<a class="row" href="#/m5/${esc(s.id)}">
        <div class="row-h"><b>${esc(dLabel(s))}${esc(s.label || s.cat)}</b><div class="row-t">${tag('no', s.area)}${jtTag(s)}${RT && RT.renderM1SlotBadge ? RT.renderM1SlotBadge(p, s, consoleCtx()) : ''}</div></div>
        <div class="muted small">${esc(s.cat)}${s.groupKey && gmOf(s.groupKey) ? ' · ' + esc(gmOf(s.groupKey).name) : ''}${s.loc ? ' · ' + esc(s.loc) : ''}</div>
      </a>`).join('')}
    </div>`).join('') || '<div class="empty">尚無已排定場次</div>';

    const myMemberRec = memberOf(p.a);
    const joinCard = AREAS.includes(p.a) && !isAdmin() && !myMemberRec
      ? `<section class="card"><div class="row-h"><div><b>協助 ${esc(p.a)} 區排班？</b><div class="muted small">若您是本區小組長或協助幹部，可送出排班申請由區長核准。</div></div>
          <button type="button" class="btn sm pri-out" data-act="join" data-area="${esc(p.a)}">申請成為排班人員</button></div></section>`
      : (myMemberRec && myMemberRec.status === 'pending' ? `<section class="card warnbox"><div class="small">已送出成為 <b>${esc(p.a)}</b> 區排班人員之申請，正待區長同意。</div></section>` : '');

    return `${wsHeader('my', 'm1', curArea)}<main class="wide-main">
      <div class="page-head">
        <div>
          <div class="muted small">R4 / M1 我的服務與家人視角 · ${esc(draftVer())}</div>
          <h1>平安，${esc(p.n)}</h1>
        </div>
        <div class="acts">
          <a class="btn sm" href="#/m4">本週服務 (M4)</a>
          <a class="btn sm" href="#/m6">全堂查詢 (M6)</a>
          <button type="button" class="btn sm" data-act="open-acct">綁定與家人 (M8)</button>
        </div>
      </div>
      ${famPills}
      <div class="split-grid">
        <div class="split-main">
          ${onFamTab ? `<section class="card" style="border-left:4px solid var(--ok)">
            <div class="row-h"><h2>代管家人清單（${fam.length} 位）</h2><button type="button" class="btn sm pri" data-act="open-acct">新增或管理家人</button></div>
            <div class="muted small">點上方姓名膠囊即可切換查看長輩或家人的全年班表，代為回覆出席與安排交通。</div>
          </section>` : ''}
          ${heroCard}
          ${m1ExtraHtml}
          <section class="card">
            <div class="row-h"><h2>${esc(p.n)} 的 116 年全年服務時間軸</h2><span class="num small muted">共 ${occ} 次 / ${slots.length} 場</span></div>
            ${timelineHtml}
          </section>
          ${joinCard}
        </div>
        <aside class="split-side">
          <section class="card">
            <h2>個人服務摘要</h2>
            <div class="kv"><span>所屬區域</span><b class="c-${esc(p.a)}">${esc(p.a)}</b></div>
            <div class="kv"><span>固定組別</span><b>${esc(groupsTxt || '依日期彈性輪值')}</b></div>
            <div class="kv"><span>綁定狀態</span>${curOpt.pending ? tag('wn', '待區長確認') : tag('ok', '已生效')}</div>
            <button type="button" class="btn wide" data-act="person" data-pid="${+p.id}">開啟個人班表詳情抽屜</button>
          </section>
          <section class="card">
            <h2>志工常用工具與指南</h2>
            <div class="acts">
              <a class="btn sm" href="#/m4">M4 本週服務</a>
              <a class="btn sm" href="#/m6">M6 四合一查詢</a>
              <a class="btn sm" href="#/m7">M7 公告與指南</a>
              ${WORK_AREAS.includes(p.a) ? `<button type="button" class="btn sm" data-act="coord" data-area="${esc(p.a)}" data-pid="${+p.id}" data-label="不方便月份回報" data-msg="${esc(p.n)} 回報有不方便排班之月份，請協助於 A3 設定">告知不方便的月份</button>` : ''}
            </div>
          </section>
        </aside>
      </div>
    </main>`;
  }

  function vHomeUnbound() {
    const u = me();
    return `${wsHeader('home', '', defaultArea())}<main class="wide-main">
      ${seedNoticeHtml()}
      <div class="page-head">
        <div>
          <div class="muted small">M8 第一次登入導引</div>
          <h1>平安，${esc((u && u.name) || '道親')}！請先綁定您的名字</h1>
          <p class="muted" style="margin:4px 0 0">30 秒找到名冊中的名字，系統就能立即為您整理全年服務日程與代管家人班表。</p>
        </div>
        <div class="acts"><a class="btn" href="#/lookup">先使用免綁定全堂查詢</a></div>
      </div>
      <div class="split-grid">
        <div class="split-main">
          ${UI.acctOpen ? '<section class="card"><div class="muted">帳號與綁定面板已在右側開啟。</div></section>' : bindSectionHtml()}
        </div>
        <aside class="split-side">
          <section class="card login-cmp">
            <div><div class="small muted"><b>不綁定也能看</b></div><ul><li>全堂公開行事曆</li><li>各區組別與進度</li><li>依姓名查全年場次</li></ul></div>
            <div><div class="small t-ok"><b>綁定姓名後</b></div><ul><li>一鍵看個人服務倒數</li><li>幫沒有手機的家人看班表</li><li>受指定後參與本區排班</li></ul></div>
          </section>
        </aside>
      </div>
    </main>`;
  }

  function vHomeGuest() {
    const seeded = !!(D().meta || {}).seeded;
    const curArea = defaultArea();
    const loginCard = store.mode === 'local'
      ? (() => {
        const sampleP = (M && (M.people.find((p) => p.a === '瑞芳' && p.n) || M.people[0])) || null;
        const opt = (who, t, d) => `<button type="button" class="row" data-act="local-in" data-who='${esc(JSON.stringify(who))}'><b>${esc(t)}</b><div class="muted small">${esc(d)}</div></button>`;
        return `<section class="card">
          <h2>本機試用模式：快速切換各角色入口</h2>
          <div class="muted small">選一個身分立即體驗 V2 分角色首頁（資料只存在這台裝置）。</div>
          <div class="list">
            ${opt({ uid: 'local-sysadmin', name: '系統管理員（試用）', sysadmin: true }, 'R0 系統管理員（推薦）', '帳號與權限管理中心 (#/sys)、指定總召／區長／排班人員、綁定與系統設定')}
            ${opt({ uid: 'local-admin', name: '總召（試用）', admin: true }, 'R1 排班總召／調度台', '年度指揮中心、A1–A6 控制台、跨區協調、預排與定版')}
            ${AREAS.map((a) => opt({ uid: 'local-lead-' + a, name: a + '區長（試用）', leadOf: a }, `R2 ${a} 區長`, '合併首頁與 B1、預排確認、本區排人 B3、提案表態 B2、送出 B5')).join('')}
            ${sampleP ? opt({ uid: 'local-bound-' + sampleP.id, name: sampleP.n, pid: sampleP.id, area: sampleP.a }, `R4 已綁定道親：${sampleP.n}（${sampleP.a}）`, '我的服務首頁、下一場倒數與代管家人') : ''}
            ${opt({ uid: 'local-u1', name: '道親甲（試用）' }, 'M8 剛登入尚未綁定', '體驗首次登入搜尋名冊綁定與申請入冊')}
          </div>
        </section>`;
      })()
      : `<section class="card">
        <h2>登入並綁定姓名</h2>
        <div class="login-cmp" style="margin-bottom:8px">
          <div><div class="small muted"><b>不用登入</b></div><ul><li>依姓名查全年服務</li><li>各區組別與公開進度</li><li>系統指南與說明</li></ul></div>
          <div><div class="small t-ok"><b>登入之後</b></div><ul><li>個人與代管家人班表</li><li>參與本區排班與提案</li><li>日後請假與搭車通知</li></ul></div>
        </div>
        ${CFG.lineChannelId && CFG.lineWorkerUrl ? `<button type="button" class="btn big btn-line" data-act="in" data-kind="line">使用 LINE 帳號登入</button>` : ''}
        <button type="button" class="btn pri big" data-act="in" data-kind="google">使用 Google 帳號登入</button>
      </section>`;

    return `${wsHeader('home', '', curArea)}<main class="wide-main">
      ${seedNoticeHtml()}
      <div class="page-head">
        <div>
          <div class="muted small">R5 訪客公開入口 · ${esc(draftVer())}</div>
          <h1>天達堂 116 年服務排班查詢</h1>
          <p class="muted" style="margin:4px 0 0">不用密碼就能立即查詢姓名與全年服務場次；登入後可建立本人與家人的專屬班表。</p>
        </div>
        <div class="acts"><a class="btn" href="#/lookup">各區組別一覽</a><a class="btn pri" href="#/login">登入 / 綁定</a></div>
      </div>
      <div class="split-grid">
        <div class="split-main">
          <section class="card" style="border-top:4px solid var(--accent)">
            <h2>免登入即時查班</h2>
            <label>輸入姓名立即看 116 年全年服務場次
              <input id="guestQ" type="search" value="${esc(UI.guestQ)}" data-input="guestQ" placeholder="請輸入姓名（例如：許明德）">
            </label>
            <div id="guestHits" class="list">${renderGuestHits()}</div>
          </section>
          <section class="card">
            <h2>公開瀏覽捷徑</h2>
            <div class="acts">
              <a class="btn sm pri" href="#/m4">M4 本週服務快覽</a>
              <a class="btn sm pri-out" href="#/m6">M6 四合一全堂查詢 (${WORK_AREAS.length} 單位)</a>
              <a class="btn sm" href="#/m7">M7 公告與服務指南</a>
              <a class="btn sm" href="#/overview">116 年度系統指南 (00)</a>
              ${seeded ? `<a class="btn sm" href="#/a/${curArea}">看 ${esc(curArea)} 排班明細</a>` : ''}
            </div>
          </section>
        </div>
        <aside class="split-side">${loginCard}</aside>
      </div>
    </main>`;
  }

  function vPublicLookup() {
    const seeded = !!(D().meta || {}).seeded;
    const areaCards = WORK_AREAS.map((a) => {
      const s = seeded ? areaStats(a) : null;
      const tot = s ? s.groups.length + s.dated.length : 0;
      if (s && !tot) return '';
      const [cls, lab] = ST_LABEL[s ? s.status : 'editing'];
      return `<div class="row"><div class="row-h"><div class="row-t"><a href="#/a/${a}" style="text-decoration:none"><b class="c-${a}">${a}</b></a>${s ? tag(cls, lab) : ''}</div>
        <div class="acts"><a class="btn sm" href="#/b1/${a}">任務總覽</a><a class="btn sm pri-out" href="#/a/${a}">查看名單</a></div></div>
        ${s ? `<div class="muted small">組別 ${s.gDone}／${s.groups.length} · 依日期 ${s.dDone}／${s.dated.length}</div>` : ''}</div>`;
    }).join('');
    return `${wsHeader('lookup', 'lookup', defaultArea())}<main class="wide-main">
      ${seedNoticeHtml()}
      <div class="page-head">
        <div>
          <div class="muted small">全堂公開查詢 (M4 / M6 先行版)</div>
          <h1>依姓名查班與各區公開進度</h1>
        </div>
        <a class="btn" href="#/">← 回首頁</a>
      </div>
      <div class="split-grid">
        <div class="split-main">
          <section class="card">
            <h2>依姓名搜尋全年服務場次</h2>
            <label>輸入道親姓名<input id="guestQ" type="search" value="${esc(UI.guestQ)}" data-input="guestQ" placeholder="請輸入姓名（例如：許明德）"></label>
            <div id="guestHits" class="list">${renderGuestHits()}</div>
          </section>
          <div class="sec-h"><h2>各區與單位公開名單</h2><span class="muted small">點「查看名單」可瀏覽各組別與日期場次</span></div>
          <section class="area-cards-grid">${areaCards}</section>
        </div>
        <aside class="split-side">
          <section class="card">
            <h2>如何查看個人專屬倒數？</h2>
            <div class="muted small">若想免輸入姓名一打開就看到「下一場服務倒數」並代管家中長輩班表，請登入並綁定姓名。</div>
            <a class="btn pri" href="#/login">前往登入與綁定 (M8)</a>
          </section>
        </aside>
      </div>
    </main>`;
  }

  function vHome() {
    const role = activeRole();
    const dr = detectRole();
    if (role === 'sysadmin') return vSysAdmin();
    if (role === 'admin') return vHomeAdmin();
    if (role === 'lead') return vHomeLead(dr.primaryArea);
    if (role === 'sched') return vHomeSched(dr.primaryArea);
    if (role === 'member') return vMyService('');
    if (role === 'unbound') return vHomeUnbound();
    return vHomeGuest();
  }

  let isComposing = false, pendingRender = false, finderCtx = null, apptArea = '';

  function renderBindHits() {
    const q = UI.bindQ;
    const hits = q.length >= 1 ? M.people.filter((p) => p.n.includes(q)).slice(0, 8) : [];
    return hits.map((p) => {
      const gs = (M.personGroups[p.id] || []).map((g) => gmOf(g).name).join('、');
      return `<div class="bind-hit"><div><b>${esc(p.n)}　${esc(p.a)}</b><div class="muted small">${esc(roleOf(p) || '道親')}${gs ? ' · ' + esc(gs) : ''}</div></div>
        <button class="btn sm pri" data-act="bind-me" data-pid="${+p.id}">這是我</button></div>`;
    }).join('') || (q ? '<div class="muted small">名冊找不到這個名字？可於下方申請加入名冊。</div>' : '');
  }
  function renderFamHits() {
    const bp = myBoundPerson(), u = myUserRec() || {};
    const famHits = UI.famQ.length >= 1 ? M.people.filter((p) => p.n.includes(UI.famQ) && (!bp || !bp.p || p.id !== bp.p.id) && !(u.family || {})[p.id]).slice(0, 5) : [];
    return famHits.map((p) => `<div class="bind-hit"><div><b>${esc(p.n)}</b> <span class="muted small">${esc(p.a)}</span></div><button class="btn sm" data-act="add-fam" data-pid="${p.id}">代管</button></div>`).join('');
  }

  function bindSectionHtml() {
    const bp = myBoundPerson();
    const u = myUserRec() || {};
    const fam = Object.values(u.family || {});
    const isAuto = autoApproveBind();
    return `<section class="card">
      <div class="row-h"><h2>第一次登入：找到自己的名字 (M8)</h2>${tag(isAuto ? 'ok' : 'wn', isAuto ? '測試期：立即生效' : '正式期：需區長確認')}</div>
      ${bp && bp.p ? `<div class="bind-hit on"><div><b>${esc(bp.p.n)}　${esc(bp.p.a)}</b><div class="muted small">${esc(roleOf(bp.p) || '道親')} · ${esc((M.personGroups[bp.p.id] || []).map((g) => gmOf(g).name).join('、') || '尚未入組')}</div></div>
        ${bp.status === 'ok' ? tag('ok', '已綁定') : bp.status === 'rejected' ? tag('bad', '已被退回，請重新綁定') : tag('wn', '待區長確認')}</div>` : ''}
      <label>搜尋姓名<input id="bindQ" type="search" value="${esc(UI.bindQ)}" data-input="bindQ" placeholder="輸入名字（例如：許明德）"></label>
      <div id="bindHits" class="list">${renderBindHits()}</div>
      <div class="muted small">送出後${isAuto ? '（測試期間立即生效，完工後恢復由小組長或區長確認）' : '由您的小組長或區長確認，確認前可先瀏覽班表'}。
        ${isAdmin() ? `<button class="link" data-act="toggle-auto-bind">${isAuto ? '總召：改為正式審核' : '總召：改為測試期立即生效'}</button>` : ''}</div>
      <details><summary>名冊上找不到名字？申請加入名冊</summary>
        <div style="display:flex;flex-direction:column;gap:8px;padding-top:8px">
          <div class="grid2">
            <label>姓名<input id="newPerName" type="text" placeholder="請輸入姓名"></label>
            <label>所屬區<select id="newPerArea">${E.PERSON_AREAS.map((a) => `<option>${esc(a)}</option>`).join('')}</select></label>
          </div>
          <div class="grid2">
            <label>乾／坤<select id="newPerSx"><option value="">未指定</option><option>乾</option><option>坤</option></select></label>
            <label>備註<input id="newPerNote" type="text" placeholder="例：新加入服務"></label>
          </div>
          <button class="btn pri" data-act="apply-new-person">送出加入名冊並綁定</button>
        </div>
      </details>
    </section>
    <section class="card">
      <h2>代管家人（沒有手機的家人）</h2>
      <div class="muted small">加入後可替家人看全年班表、回覆出席或請假。</div>
      ${fam.map((f) => `<div class="bind-hit"><div><b>${esc(f.n)}</b> <span class="muted small">${esc(f.a)}</span></div>
        <div class="acts"><button class="btn sm" data-act="person" data-pid="${+f.pid || ''}">看班表</button><button class="btn sm" data-act="rm-fam" data-pid="${+f.pid || ''}">移除</button></div></div>`).join('') || '<div class="muted small">尚未加入代管家人</div>'}
      <label>搜尋家人姓名<input id="famQ" type="search" value="${esc(UI.famQ)}" data-input="famQ" placeholder="輸入家人名字"></label>
      <div id="famHits">${renderFamHits()}</div>
    </section>`;
  }

  function vLogin() {
    let mainHtml = '';
    if (me()) {
      mainHtml += bindSectionHtml();
      mainHtml += `<button class="btn wide" data-act="signout">登出目前帳號（${esc(me().name)}）</button>`;
    } else if (store.mode === 'local') {
      const sampleP = M.people.find((p) => p.a === '瑞芳' && p.n) || M.people[0];
      const opt = (who, t, d) => `<button class="row" data-act="local-in" data-who='${esc(JSON.stringify(who))}'><b>${esc(t)}</b><div class="muted small">${esc(d)}</div></button>`;
      mainHtml += `<section class="card"><b>本機試用模式</b><div class="muted">選一個身分試用，資料只存在這台裝置；開兩個分頁選不同身分，可模擬多人同時排。</div></section>
        <section class="list">${opt({ uid: 'local-sysadmin', name: '系統管理員（試用）', sysadmin: true }, 'R0 系統管理員', '帳號與權限管理中心 (#/sys)、指定總召／區長／排班人員與系統設定')}
        ${opt({ uid: 'local-admin', name: '總召（試用）', admin: true }, '總召、調度台', '看各區進度、協調、預排、決議套用提案、指定排班人員')}
        ${AREAS.map((a) => opt({ uid: 'local-lead-' + a, name: a + '區長（試用）', leadOf: a }, a + ' 區長', '區長首頁、排本區的人、提案表態、指定排班人員、確認預排、送出')).join('')}
        ${sampleP ? opt({ uid: 'local-bound-' + sampleP.id, name: sampleP.n, pid: sampleP.id, area: sampleP.a }, `已綁定道親：${sampleP.n}（${sampleP.a}）`, '直接體驗 M8 已綁定名冊姓名狀態') : ''}
        ${opt({ uid: 'local-u1', name: '道親甲（試用）' }, '一般道親（未綁定）', '登入後搜尋名冊姓名綁定「這是我」或申請成為排班人員')}</section>`;
    } else {
      mainHtml += `<section class="card"><button class="btn pri big" data-act="in" data-kind="google">使用 Google 帳號登入</button>
        ${CFG.lineChannelId && CFG.lineWorkerUrl ? `<button class="btn big" data-act="in" data-kind="line">使用 LINE 登入</button>` : `<div class="muted small">LINE 登入尚未設定。</div>`}</section>`;
    }
    const sideHtml = `<aside class="split-side">
      <section class="card login-cmp">
        <div><div class="small muted"><b>不用登入</b></div><ul><li>本週與全年場次</li><li>各場名單、車次</li><li>組別、依姓名查詢</li><li>公告、服務指南</li></ul></div>
        <div><div class="small t-ok"><b>登入之後</b></div><ul><li>排本區名單、提案</li><li>回覆會到、請假</li><li>代管家人</li><li>帶隊點名與回饋</li></ul></div>
      </section>
      <section class="card"><h2>姓名綁定與代管說明</h2>
        <div class="kv-row"><b>找自己</b><span class="muted">搜尋名冊姓名點「這是我」，確認身分後即可檢視全年班表。</span></div>
        <div class="kv-row"><b>申請入冊</b><span class="muted">名冊尚未建立者可填寫姓名與所屬區申請加入。</span></div>
        <div class="kv-row"><b>代管家人</b><span class="muted">替沒有智慧型手機的長輩或家人加入代管，一同查詢與代回。</span></div>
      </section>
    </aside>`;
    return `${wsHeader('login', 'login', defaultArea())}<main class="wide-main">
      <div class="page-head">
        <div>
          <div class="muted small"><a href="#/">工作區首頁</a> ／ 帳號與姓名綁定 (M8)</div>
          <h1>${me() ? '帳號與姓名綁定' : '登入系統'}</h1>
        </div>
        <div class="acts"><a class="btn" href="#/">← 回工作區首頁</a></div>
      </div>
      <div class="split-grid">
        <div class="split-main">${mainHtml}${store.error ? `<div class="iss bad">${esc(store.error)}</div>` : ''}</div>
        ${sideHtml}
      </div>
    </main>`;
  }

  function accountSheet() {
    if (!me()) return '';
    const isLg = typeof document !== 'undefined' && document.documentElement && document.documentElement.classList.contains('large-mode');
    const roleTags = [];
    if (isSysAdmin()) roleTags.push('系統管理員');
    if (isCoordAdmin()) roleTags.push('排班總召');
    for (const a of WORK_AREAS) {
      const m = memberOf(a);
      if (m && m.status === 'ok') roleTags.push(a + (m.role === 'lead' ? '區長' : '排班'));
    }
    if (!roleTags.length) roleTags.push('一般道親');
    return `<div class="sheet-bg" data-act="close-acct"></div><aside class="sheet" role="dialog" aria-modal="true" tabindex="-1" aria-label="帳號與姓名綁定">
      <div class="mem-h"><h2>${esc(me().name || '我')}</h2><span class="muted small">${esc(me().provider || '')} · ${esc(roleTags.join('／'))}</span>
        <button class="btn sm" data-act="close-acct">關閉</button></div>
      <div class="sys-uid"><code>UID: ${esc(me().uid)}</code><button type="button" class="link" data-act="copy-text" data-text="${esc(me().uid)}">複製 UID</button></div>
      ${isAdmin() ? `<div class="bind-hit"><div><b>帳號與權限管理</b><div class="muted small">集中指派總召、區長、排班人員與審核綁定</div></div><a class="btn sm pri-out" href="#/sys" data-act="close-acct">前往帳號與權限管理 →</a></div>` : ''}
      <div class="bind-hit">
        <div><b>字級與閱讀模式</b><div class="muted small">${isLg ? '目前已開啟大字版，介面文字與按鈕已放大' : '目前為標準字級，可切換大字版方便閱讀'}</div></div>
        <button type="button" class="btn sm ${isLg ? 'pri' : 'pri-out'}" data-act="toggle-large">${isLg ? '切回標準字' : '開啟大字版'}</button>
      </div>
      ${bindSectionHtml()}
      <button class="btn wide bad-out" data-act="signout">登出</button>
    </aside>`;
  }

  /* ---------------- 畫面：R0 系統管理與帳號權限中心 ---------------- */
  function collectAllAccounts() {
    const d = D();
    const uids = new Set();
    for (const src of [d.users, d.sysadmins, d.admins, d.leads, d.sched]) {
      for (const uid in src || {}) if (RE_UID.test(uid)) uids.add(uid);
    }
    for (const a of WORK_AREAS) {
      for (const uid in (d.members || {})[a] || {}) if (RE_UID.test(uid)) uids.add(uid);
    }
    const list = [];
    for (const uid of uids) {
      const uRec = (d.users || {})[uid] || null;
      const isSys = !!(d.sysadmins || {})[uid];
      const isCoord = !!(d.admins || {})[uid];
      const memberships = [];
      for (const a of WORK_AREAS) {
        const m = ((d.members || {})[a] || {})[uid];
        if (m && typeof m === 'object') {
          memberships.push({
            area: a,
            role: m.role === 'lead' ? 'lead' : 'sched',
            status: m.status === 'pending' ? 'pending' : 'ok',
            scope: m.scope || null,
            by: m.by || '',
            at: m.at || 0,
            name: m.name || ''
          });
        }
      }
      const pid = uRec && uRec.pid ? +uRec.pid : 0;
      const bp = pid && M ? (M.pById[pid] || null) : null;
      const ap = pid ? ((d.addedPeople || {})[pid] || null) : null;
      const bindStatus = uRec && uRec.bindStatus ? uRec.bindStatus : (pid ? 'ok' : '');
      const bindArea = (uRec && uRec.bindArea) || (bp && bp.a) || (ap && ap.a) || '';
      const memName = (memberships.find((m) => m.name) || {}).name || '';
      const name = (uRec && uRec.name) || memName || (bp && bp.n) || (ap && ap.n) || '（未登入／預授權）';
      const provider = (uRec && uRec.provider)
        || (uid.startsWith('local-') ? 'local' : uid.startsWith('line:') ? 'line' : uid.startsWith('google') ? 'google' : (uRec ? '已登入' : '預先授權'));
      const isLeadAny = memberships.some((m) => m.status === 'ok' && m.role === 'lead');
      const isSchedAny = memberships.some((m) => m.status === 'ok' && m.role === 'sched');
      const hasPending = memberships.some((m) => m.status === 'pending') || bindStatus === 'pending';
      const rank = hasPending ? 0 : isSys ? 1 : isCoord ? 2 : isLeadAny ? 3 : isSchedAny ? 4 : bindStatus === 'ok' ? 5 : 6;
      list.push({
        uid, name, provider, uRec, pid, bp, ap, bindStatus, bindArea,
        isSys, isCoord, memberships, isLeadAny, isSchedAny, hasPending, rank
      });
    }
    list.sort((a, b) => (a.rank - b.rank) || a.name.localeCompare(b.name, 'zh-TW') || a.uid.localeCompare(b.uid));
    return list;
  }

  function renderSysUserList() {
    if (!isAdmin()) return '';
    const all = collectAllAccounts();
    const f = UI.sysRoleFilter || 'all';
    const q = String(UI.sysQ || '').trim().toLowerCase();
    const filtered = all.filter((a) => {
      if (f === 'sysadmin' && !a.isSys) return false;
      if (f === 'admin' && !a.isCoord) return false;
      if (f === 'lead' && !a.isLeadAny) return false;
      if (f === 'sched' && !a.isSchedAny) return false;
      if (f === 'pending' && !a.hasPending) return false;
      if (f === 'unbound' && (a.isSys || a.isCoord || a.isLeadAny || a.isSchedAny || a.bindStatus === 'ok')) return false;
      if (!q) return true;
      const hay = [
        a.name, a.uid, a.bp ? a.bp.n : '', a.ap ? a.ap.n : '', a.bindArea,
        a.isSys ? '系統管理員 sysadmin' : '',
        a.isCoord ? '總召 調度台 admin' : '',
        a.memberships.map((m) => `${m.area}${m.role === 'lead' ? '區長' : '排班'}${m.status === 'pending' ? '申請中' : ''}`).join(' ')
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
    if (!filtered.length) return '<div class="empty">沒有符合條件的帳號。</div>';

    const provLabel = { google: 'Google', line: 'LINE', local: '本機試用' };
    const sysOk = isSysAdmin();

    return filtered.map((a) => {
      const du = safeDomUid(a.uid);
      const isMe = me() && a.uid === me().uid;
      const pName = a.bp ? `${a.bp.n}（${a.bp.a}）` : (a.ap ? `${a.ap.n}（${a.ap.a}·新名冊）` : (a.pid ? `#${a.pid}` : ''));

      const roleBadgesHtml = [
        a.isSys ? `<span class="tag sys">R0 系統管理員</span>` : '',
        a.isCoord ? tag('pre', 'R1 排班總召') : '',
        ...a.memberships.map((m) => tag(
          m.status === 'pending' ? 'wn' : (m.role === 'lead' ? 'ok' : 'pl'),
          `${m.area}·${m.status === 'pending' ? '申請排班' : (m.role === 'lead' ? '區長' : '排班')}`
        )),
        (!a.isSys && !a.isCoord && !a.memberships.length)
          ? tag(a.bindStatus === 'ok' ? 'no' : 'wn', a.bindStatus === 'ok' ? '一般道親' : (a.bindStatus === 'pending' ? '綁定待審' : '未綁定'))
          : ''
      ].filter(Boolean).join('');

      let bindHtml = '<div class="muted small">尚未綁定名冊姓名（可由本人至 M8 綁定，不影響預先指派排班權限）</div>';
      if (a.bindStatus === 'pending') {
        bindHtml = `<div class="acts">${tag('wn', '申請綁定')} <b>${esc(pName)}</b>
          <button type="button" class="btn sm pri" data-act="approve-bind" data-uid="${esc(a.uid)}" data-ok="1">同意綁定</button>
          <button type="button" class="btn sm" data-act="approve-bind" data-uid="${esc(a.uid)}" data-ok="0">退回</button></div>`;
      } else if (a.bindStatus === 'ok' && a.pid) {
        bindHtml = `<div class="acts">${tag('ok', '已綁定名冊')} <b>${esc(pName)}</b>
          ${a.bp ? `<button type="button" class="link" data-act="person" data-pid="${a.pid}">看班表</button>` : ''}
          <button type="button" class="link" data-act="sys-unbind" data-uid="${esc(a.uid)}">解除綁定</button></div>`;
      } else if (a.bindStatus === 'rejected' || a.pid) {
        bindHtml = `<div class="acts">${tag('bad', '綁定已退回')} <span>${esc(pName)}</span>
          <button type="button" class="link" data-act="sys-unbind" data-uid="${esc(a.uid)}">清除綁定紀錄</button></div>`;
      }

      const globalHtml = sysOk
        ? `<div class="sys-global-bar">
            <span class="small muted" style="font-weight:700">系統最高角色：</span>
            <button type="button" class="btn sm ${a.isSys ? 'pri' : ''}" data-act="sys-toggle-sysadmin" data-uid="${esc(a.uid)}" data-on="${a.isSys ? '0' : '1'}" ${isMe && a.isSys ? 'disabled title="無法取消自己的系統管理員身分"' : ''}>
              ${a.isSys ? (isMe ? 'R0 系統管理員 ✓（本人鎖定）' : 'R0 系統管理員 ✓（撤銷）') : '＋ 設為系統管理員'}
            </button>
            <button type="button" class="btn sm ${a.isCoord ? 'blue' : ''}" data-act="sys-toggle-admin" data-uid="${esc(a.uid)}" data-on="${a.isCoord ? '0' : '1'}">
              ${a.isCoord ? 'R1 排班總召 ✓（撤銷）' : '＋ 設為排班總召／調度台'}
            </button>
          </div>`
        : `<div class="sys-global-bar"><span class="small muted">全域階層：<b>${a.isSys ? 'R0 系統管理員' : a.isCoord ? 'R1 排班總召／調度台' : '無全域總召權限'}</b>（僅 R0 系統管理員可異動）</span></div>`;

      const areaRowsHtml = a.memberships.map((m) => {
        const scText = m.role === 'lead'
          ? '本區全部可排 · 可指定排班人員與送出'
          : (m.scope ? (KINDS.filter(([k]) => m.scope[k]).map(([, t]) => t).join('、') || '尚未勾選任何項目') : '本區全部項目皆可排');
        const scopeDetails = m.status === 'ok' && m.role === 'sched'
          ? `<details style="margin-top:4px"><summary>調整排班分工範圍（${esc(scText)}）</summary>
              <div class="grid2" style="padding-top:6px">${KINDS.map(([k, t]) => `<label class="ck"><input type="checkbox" data-act-change="scope" data-area="${esc(m.area)}" data-uid="${esc(a.uid)}" data-k="${k}" ${!m.scope || m.scope[k] ? 'checked' : ''}> ${esc(t)}</label>`).join('')}</div>
              <div class="muted small">全部勾選＝全部可排。</div></details>`
          : `<div class="muted small">${esc(scText)}${m.by ? ` · ${esc(m.by)} 指定` : ''}</div>`;
        const btns = m.status === 'pending'
          ? `<button type="button" class="btn sm pri" data-act="approve" data-area="${esc(m.area)}" data-uid="${esc(a.uid)}">同意</button>
             <button type="button" class="btn sm" data-act="unmember" data-area="${esc(m.area)}" data-uid="${esc(a.uid)}">拒絕</button>`
          : m.role === 'sched'
            ? `<button type="button" class="btn sm" data-act="sys-set-area-role" data-area="${esc(m.area)}" data-uid="${esc(a.uid)}" data-role="lead">升為區長</button>
               <button type="button" class="btn sm" data-act="unmember" data-area="${esc(m.area)}" data-uid="${esc(a.uid)}">移除</button>`
            : `<button type="button" class="btn sm" data-act="sys-set-area-role" data-area="${esc(m.area)}" data-uid="${esc(a.uid)}" data-role="sched">降為排班</button>
               <button type="button" class="btn sm" data-act="unmember" data-area="${esc(m.area)}" data-uid="${esc(a.uid)}">取消區長</button>`;
        return `<div class="sys-area-row">
          <div class="row-h">
            <div class="row-t"><b class="c-${esc(m.area)}">${esc(m.area)}</b>${tag(m.status === 'pending' ? 'wn' : (m.role === 'lead' ? 'ok' : 'pl'), m.status === 'pending' ? '申請排班中' : (m.role === 'lead' ? '區長' : '排班人員'))}</div>
            <div class="acts">${btns}</div>
          </div>
          ${scopeDetails}
        </div>`;
      }).join('');

      const availAreas = WORK_AREAS.filter((wa) => !a.memberships.some((m) => m.area === wa));
      const addAreaBox = `<details class="sys-add-area"><summary>＋ 指派新區域／單位角色</summary>
        ${availAreas.length
          ? `<div class="sys-add-row">
              <select id="sysArea-${du}" aria-label="選擇區域">${availAreas.map((wa) => `<option value="${esc(wa)}">${esc(wa)}</option>`).join('')}</select>
              <select id="sysRole-${du}" aria-label="選擇角色"><option value="sched">排班人員（可細設分工）</option><option value="lead">區長（全權限＋送出）</option></select>
              <button type="button" class="btn sm pri" data-act="sys-add-area-role" data-uid="${esc(a.uid)}">指派</button>
            </div>`
          : '<div class="muted small" style="padding-top:6px">此帳號已具備全部 10 個區域／單位權限。</div>'}
      </details>`;

      return `<article class="card sys-user-card ${a.hasPending ? 'row-st-wn' : a.isSys ? 'row-st-ok' : a.isCoord ? 'row-st-pre' : ''}">
        <div class="sys-user-top">
          <div class="row-t"><b>${esc(a.name)}</b>${isMe ? tag('ok', '本人') : ''}${tag('no', provLabel[a.provider] || a.provider)}</div>
          <div class="row-t">${roleBadgesHtml}</div>
        </div>
        <div class="sys-uid"><code>UID: ${esc(a.uid)}</code><button type="button" class="link" data-act="copy-text" data-text="${esc(a.uid)}">複製 UID</button></div>
        ${bindHtml}
        ${globalHtml}
        <div class="sys-area-list">
          ${areaRowsHtml || '<div class="muted small">目前沒有區域排班角色（可於下方為他指派負責區域）。</div>'}
          ${addAreaBox}
        </div>
      </article>`;
    }).join('');
  }

  function vSysAdmin() {
    const curArea = defaultArea();
    const isHomeRoute = !route().v;
    const hdrKey = (isSysAdmin() && isHomeRoute) ? 'home' : 'sys';

    if (!isAdmin()) {
      const dr = detectRole();
      const myU = me();
      return `${wsHeader('sys', 'sys', curArea)}<main class="wide-main">
        <div class="page-head">
          <div>
            <div class="muted small">R0 系統管理員與帳號權限說明</div>
            <h1>帳號與權限管理</h1>
          </div>
          <div class="acts"><a class="btn" href="#/">← 回我的首頁</a>${myU ? `<a class="btn pri-out" href="#/login">姓名綁定 (M8)</a>` : `<a class="btn pri" href="#/login">登入系統</a>`}</div>
        </div>
        <div class="split-grid">
          <div class="split-main">
            <section class="card warnbox">
              <h2>需要「系統管理員」或「排班總召」權限才能設定全堂帳號</h2>
              <p class="muted" style="margin:0">若您剛被任命為系統管理員或排班總召，請將下方您的帳號 UID 提供給現任系統管理員（或於 Firebase 主控台加入 <code>td116/sysadmins</code> / <code>td116/admins</code>）。</p>
              ${myU ? `<div class="sys-uid" style="margin-top:6px"><code>您的 UID: ${esc(myU.uid)}</code><button type="button" class="btn sm pri" data-act="copy-text" data-text="${esc(myU.uid)}">複製我的 UID</button></div>`
                : `<div><a class="btn pri" href="#/login">先登入 Google 或 LINE 帳號</a></div>`}
              ${dr.leadAreas.length ? `<div style="margin-top:6px"><a class="btn sm blue-out" href="#/t/${esc(dr.leadAreas[0])}">您是 ${esc(dr.leadAreas[0])} 區長：前往本區分工與送出 (B5) →</a></div>` : ''}
            </section>
          </div>
          <aside class="split-side">
            <section class="card">
              <h2>6 層角色權限階層</h2>
              <div class="kv-row"><b>R0 系統管理員</b><span class="muted">全站最高權限：指定／撤銷總召、管理所有帳號與綁定、系統安全設定。</span></div>
              <div class="kv-row"><b>R1 排班總召</b><span class="muted">A1–A6 年度控制台、管理各區區長與排班人員、跨區協調與定版。</span></div>
              <div class="kv-row"><b>R2 各區區長</b><span class="muted">管理本區排班人員 (B5)、確認預排、表態提案與送出名單。</span></div>
              <div class="kv-row"><b>R3 排班人員</b><span class="muted">依區長指定分工範圍於 B3–B6 協助排班。</span></div>
              <div class="kv-row"><b>R4 / R5 道親訪客</b><span class="muted">免登入查班；登入並綁定姓名 (M8) 後檢視個人與代管家人班表。</span></div>
            </section>
          </aside>
        </div>
      </main>`;
    }

    const all = collectAllAccounts();
    const bd = roleBadges(curArea);
    const sysCnt = all.filter((a) => a.isSys).length;
    const coordCnt = all.filter((a) => a.isCoord).length;
    const leadAreaCnt = AREAS.filter((ar) => Object.values((D().members || {})[ar] || {}).some((m) => m && m.status === 'ok' && m.role === 'lead')).length;
    const schedUids = new Set(all.filter((a) => a.isLeadAny || a.isSchedAny).map((a) => a.uid));
    const sysOk = isSysAdmin();
    const syncUp = adminSyncMap();

    const pendMemItems = [];
    for (const wa of WORK_AREAS) {
      for (const [uid, m] of Object.entries((D().members || {})[wa] || {})) {
        if (m && m.status === 'pending') pendMemItems.push({ area: wa, uid, m });
      }
    }
    const pendBindItems = Object.entries(D().users || {}).filter(([, u]) => u && u.bindStatus === 'pending');

    const logs = Object.entries(D().log || {})
      .filter(([, l]) => l && (l.area === '系統權限' || /管理員|總召|區長|排班人員|綁定|授權|預授權|同步安全/.test(l.msg || '')))
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
      .slice(0, UI.sysLogAll ? 60 : 8);

    const bootstrapNotice = store.mode === 'firebase' && Object.keys(D().sysadmins || {}).length === 0
      ? `<section class="card warnbox">
          <b>雲端模式尚未建立「系統管理員 (sysadmins)」節點</b>
          <div class="muted small">若要啟用 R0 系統管理員線上指派總召功能，請至 Firebase Realtime Database 新增 <code>td116/sysadmins/${esc(me().uid)}</code> 值為 <code>true</code>，並確認已發布新版 <code>database.rules.json</code>。</div>
          <div class="acts"><button type="button" class="btn sm pri" data-act="copy-text" data-text="${esc(me().uid)}">複製我的 UID (${esc(me().uid.slice(0, 12))}…)</button></div>
        </section>`
      : '';

    const localSeedBanner = store.mode === 'local' && all.length < 3
      ? `<section class="scope-banner">
          <div><b>本機試用尚未建立多個示範帳號</b><div class="small muted">可一鍵帶入總召、區長、排班幹部與待審道親範例帳號，立即測試權限設定流程。</div></div>
          <button type="button" class="btn sm pri" data-act="sys-seed-demo-users">帶入試用帳號範例</button>
        </section>`
      : '';

    const grantBox = sysOk && UI.sysAddUidOpen
      ? `<section class="card" style="border-left:4px solid var(--accent)">
          <div class="row-h"><h2>以 UID 預先授權帳號</h2><button type="button" class="btn sm" data-act="sys-toggle-grant">收合</button></div>
          <div class="muted small">若幹部還沒登入過，可請他先開啟系統登入一次，或直接輸入對方提供的 Firebase / LINE UID 預先指派角色。</div>
          <div class="grid2">
            <label>帳號 UID（必填）<input id="sysGrantUid" type="text" placeholder="例：line:U123... 或 Firebase UID"></label>
            <label>顯示名稱（選填）<input id="sysGrantName" type="text" placeholder="例：陳師兄"></label>
          </div>
          <div class="grid2">
            <label>預設角色<select id="sysGrantRole">
              <option value="lead">各區區長（需選單位）</option>
              <option value="sched">排班人員（需選單位）</option>
              <option value="admin">R1 排班總召／調度台</option>
              <option value="sysadmin">R0 系統管理員</option>
            </select></label>
            <label>所屬區域／單位（指派區長／排班時使用）<select id="sysGrantArea">${WORK_AREAS.map((wa) => `<option value="${esc(wa)}">${esc(wa)}</option>`).join('')}</select></label>
          </div>
          <div class="acts"><button type="button" class="btn pri" data-act="sys-grant-uid">確認寫入授權</button></div>
        </section>`
      : '';

    const pendingQueue = (pendMemItems.length || pendBindItems.length)
      ? `<section class="card warnbox">
          <div class="row-h"><h2>全堂待審核申請（${pendMemItems.length + pendBindItems.length}）</h2><span class="muted small">排班人員 ${pendMemItems.length} · 姓名綁定 ${pendBindItems.length}</span></div>
          <div class="list">
            ${pendMemItems.map(({ area: pa, uid, m }) => `<div class="bind-hit">
              <div><b class="c-${esc(pa)}">${esc(pa)}</b> <b>${esc(m.name)}</b> <span class="muted small">申請成為排班人員</span></div>
              <div class="acts"><button type="button" class="btn sm pri" data-act="approve" data-area="${esc(pa)}" data-uid="${esc(uid)}">同意</button>
                <button type="button" class="btn sm" data-act="unmember" data-area="${esc(pa)}" data-uid="${esc(uid)}">拒絕</button></div>
            </div>`).join('')}
            ${pendBindItems.map(([uid, u]) => {
              const p0 = M && M.pById[+u.pid];
              const ap0 = (D().addedPeople || {})[u.pid];
              return `<div class="bind-hit">
                <div><b>${esc(u.name || uid)}</b> <span class="muted small">申請綁定「${esc(p0 ? p0.n : (ap0 ? ap0.n : u.pid))}」（${esc(u.bindArea || '未分類')}）</span></div>
                <div class="acts"><button type="button" class="btn sm pri" data-act="approve-bind" data-uid="${esc(uid)}" data-ok="1">同意</button>
                  <button type="button" class="btn sm" data-act="approve-bind" data-uid="${esc(uid)}" data-ok="0">不同意</button></div>
              </div>`;
            }).join('')}
          </div>
        </section>`
      : '';

    const filters = [
      ['all', `全部帳號 (${all.length})`],
      ['sysadmin', `系統管理員 (${sysCnt})`],
      ['admin', `排班總召 (${coordCnt})`],
      ['lead', `區長 (${all.filter((a) => a.isLeadAny).length})`],
      ['sched', `排班人員 (${all.filter((a) => a.isSchedAny).length})`],
      ['pending', `待審申請 (${all.filter((a) => a.hasPending).length})`],
      ['unbound', `一般／未指派 (${all.filter((a) => !a.isSys && !a.isCoord && !a.isLeadAny && !a.isSchedAny && a.bindStatus !== 'ok').length})`]
    ];
    const filterChips = `<div class="chips" role="group" aria-label="依角色篩選帳號">${filters.map(([k, lab]) =>
      `<button type="button" class="chip sm ${(UI.sysRoleFilter || 'all') === k ? 'on' : ''}" data-act="sys-filter" data-v="${k}">${esc(lab)}</button>`).join('')}</div>`;

    const isAuto = autoApproveBind();
    const myU = me();

    return `${wsHeader(hdrKey, 'sys', curArea)}<main class="wide-main">
      ${seedNoticeHtml()}
      ${bootstrapNotice}
      <div class="page-head">
        <div>
          <div class="muted small">${sysOk ? 'R0 系統管理員' : 'R1 排班總召（僅區域權限可異動）'} · 帳號與權限治理中心</div>
          <h1>帳號與權限管理</h1>
          <p class="muted" style="margin:4px 0 0">${sysOk ? '集中指派或撤銷排班總召、各區區長、排班人員分工範圍，並管理姓名綁定審核與系統安全開關。' : '目前以排班總召身分進入，可集中管理各區區長、排班人員與姓名綁定；「系統管理員」與「總召」階層僅限 R0 系統管理員異動。'}</p>
        </div>
        <div class="acts">
          ${sysOk ? `<button type="button" class="btn pri" data-act="sys-toggle-grant">＋ 以 UID 預先授權</button>` : ''}
          <a class="btn blue-out" href="#/admin">前往總召指揮中心 →</a>
          <a class="btn" href="#/review">各區進度 (A6)</a>
        </div>
      </div>

      ${localSeedBanner}

      <section class="cmd-grid" aria-label="帳號與權限統計">
        <div class="cmd-card"><div class="cmd-k">已登錄／授權帳號</div><div class="cmd-v">${all.length} <span class="small muted">人</span></div><div class="cmd-s">已綁定名冊 ${all.filter((a) => a.bindStatus === 'ok').length} 人</div></div>
        <div class="cmd-card cmd-info"><div class="cmd-k">系統管理員 ／ 總召</div><div class="cmd-v">${sysCnt} <span class="small muted">/ ${coordCnt}</span></div><div class="cmd-s">管理權限階層</div></div>
        <div class="cmd-card cmd-ok"><div class="cmd-k">六區區長涵蓋 ／ 排班幹部</div><div class="cmd-v">${leadAreaCnt}<span class="small muted">／6 區</span></div><div class="cmd-s">有效排班權限共 ${schedUids.size} 人</div></div>
        <div class="cmd-card ${bd.sysTotal ? 'cmd-warn' : ''}"><div class="cmd-k">全堂待審申請</div><div class="cmd-v">${bd.sysTotal} <span class="small muted">筆</span></div><div class="cmd-s">排班申請 ${bd.allPendMem} · 綁定 ${bd.allPendBind}</div></div>
      </section>

      ${grantBox}
      ${pendingQueue}

      <div class="split-grid">
        <div class="split-main">
          <section class="card">
            <div class="row-h"><h2>所有帳號與權限設定</h2><span class="muted small">對方至少需登入系統一次才會出現在下方列表</span></div>
            <label>搜尋帳號姓名、綁定姓名、UID 或區域<input id="sysUserQ" type="search" value="${esc(UI.sysQ)}" data-input="sysQ" placeholder="輸入姓名、UID、瑞芳、區長…"></label>
            ${filterChips}
            <div id="sysUserList" class="list">${renderSysUserList()}</div>
          </section>
        </div>

        <aside class="split-side">
          <section class="card">
            <h2>系統安全與全域開關</h2>
            <div class="kv"><span>目前連線模式</span><b>${store.mode === 'firebase' ? 'Firebase 雲端協作' : '本機試用 (localStorage)'}</b></div>
            <div class="kv"><span>我的帳號身分</span><b>${sysOk ? 'R0 系統管理員' : 'R1 排班總召'}</b></div>
            ${myU ? `<div class="sys-uid"><code>${esc(myU.uid)}</code><button type="button" class="link" data-act="copy-text" data-text="${esc(myU.uid)}">複製 UID</button></div>` : ''}
            <hr style="border:0;border-top:1px solid var(--line);margin:4px 0">
            <div class="muted small">M8 姓名綁定審核：<b>${isAuto ? '測試期（立即生效）' : '正式審核（需區長確認）'}</b></div>
            <button type="button" class="btn sm ${isAuto ? 'warn-out' : 'pri-out'}" data-act="toggle-auto-bind">${isAuto ? '改為正式審核' : '改為測試期立即生效'}</button>
            <div class="muted small" style="margin-top:4px">安全規則對照索引（acl / leads / config）：<b>${syncUp ? `有 ${Object.keys(syncUp).length} 項待同步` : '已為最新 ✓'}</b></div>
            <button type="button" class="btn sm" data-act="sys-sync-acl">${syncUp ? `立即同步安全索引 (${Object.keys(syncUp).length})` : '檢查並重新同步安全索引'}</button>
          </section>

          <section class="card">
            <h2>6 層角色權限對照</h2>
            <div class="kv-row"><b>R0 系統管理員</b><span class="muted">唯一可新增／撤銷 R1 排班總召、以 UID 預授權與維護系統開關。</span></div>
            <div class="kv-row"><b>R1 排班總召</b><span class="muted">可操作 A1–A6、跨區協調、指定各區區長與排班人員、鎖版定版。</span></div>
            <div class="kv-row"><b>R2 區長</b><span class="muted">指定與審查本區排班人員 (B5)、確認總召預排、提案表態與送出。</span></div>
            <div class="kv-row"><b>R3 排班人員</b><span class="muted">依所勾選 6 項分工（忠恕／廚務／服務／禮節／交通／狀態）協助排人。</span></div>
            <div class="kv-row"><b>R4／R5 道親</b><span class="muted">檢視個人班表、代管家人與公開查詢；無法更動排班或權限。</span></div>
          </section>

          <section class="card">
            <div class="row-h"><h2>近期權限異動紀錄</h2><span class="muted small">${logs.length} 筆</span></div>
            ${logs.map(([, l]) => `<div class="logrow"><span class="num small">${ago(l.at)}</span> <b>${esc(l.name)}</b> <span class="muted small">[${esc(l.area || '系統')}]</span> ${esc(l.msg)}</div>`).join('') || '<div class="empty">尚無權限異動紀錄</div>'}
            ${logs.length >= 8 && !UI.sysLogAll ? `<button type="button" class="btn wide" data-act="sys-log-more">顯示更多異動紀錄</button>` : ''}
          </section>
        </aside>
      </div>
    </main>`;
  }

  /* ---------------- 畫面：B3 本區要排的人 ---------------- */
  function reminders(area, S) {
    const out = [];
    const preRows = [];
    for (const g of S.groups) for (const [pid, rec] of pidRecs((D().groups || {})[g.gm.id])) if (rec.pre) preRows.push({ href: '#/g/' + g.gm.id, t: `${g.gm.name}：${(M.pById[+pid] || {}).n || pid}`, r: rec });
    for (const x of S.dated) for (const [pid, rec] of pidRecs((D().assign || {})[x.s.id])) if (rec.pre) preRows.push({ href: '#/s/' + x.s.id, t: `${slotName(x.s)}：${(M.pById[+pid] || {}).n || pid}`, r: rec });
    if (preRows.length) out.push(`<div class="rem"><b>預排待區長確認 ${preRows.length} 筆</b>${preRows.slice(0, 4).map((r) => `<a href="${r.href}">${esc(r.t)}<span class="muted small">（${esc(r.r.n || '')} 預排）</span></a>`).join('')}</div>`);
    const pend = Object.entries((D().members || {})[area] || {}).filter(([, m]) => m.status === 'pending');
    const bindPend = Object.entries(D().users || {}).filter(([, u]) => u.bindStatus === 'pending' && u.bindArea === area);
    if ((pend.length || bindPend.length) && (isLead(area) || isAdmin())) {
      out.push(`<div class="rem"><b>待同意申請（排班 ${pend.length}、綁定 ${bindPend.length}）</b><a href="#/t/${area}">前往分工與送出處理 →</a></div>`);
    }
    const bad = [];
    for (const g of S.groups) for (const c of groupIssues(g.gm.id)) if (isClash(c)) bad.push({ href: '#/g/' + g.gm.id, c });
    for (const x of S.dated) for (const c of slotIssuesOf(x.s.id)) if (isClash(c)) bad.push({ href: '#/s/' + x.s.id, c });
    const seen = new Set(), ub = bad.filter((b) => !seen.has(b.c.key) && seen.add(b.c.key));
    if (ub.length) out.push(`<div class="rem"><b>和別的排班撞到 ${ub.length} 筆</b>${ub.slice(0, 4).map((b) => `<a href="${b.href}">${esc(b.c.msg)}</a>`).join('')}${ub.length > 4 ? `<span class="muted small">還有 ${ub.length - 4} 筆，請看各組</span>` : ''}</div>`);
    return out.length ? `<section class="card rembox"><h2>提醒事項</h2>${out.join('')}</section>` : '';
  }

  const B3_DOT_LEGEND = [
    ['b3-dot-k', '廚務'],
    ['b3-dot-srv', '服務／環境'],
    ['b3-dot-lj', '禮節'],
    ['b3-dot-jzwd', '忠恕平日'],
    ['b3-dot-jzhol', '忠恕假日'],
    ['b3-dot-wash', '洗碗'],
    ['b3-dot-other', '其它勤務']
  ];
  const B3_JZ_ORDER = { '忠恕平日': 1, '忠恕週六': 2, '忠恕週日': 3 };

  function b3DotCls(s) {
    if (s.cat === '廚務' || s.cat === '會館輪廚') return 'b3-dot-k';
    if (s.cat === '環境整理' || s.cat === '服務') return 'b3-dot-srv';
    if (s.cat === '禮節') return 'b3-dot-lj';
    if (s.cat === '忠恕平日') return 'b3-dot-jzwd';
    if (s.cat === '忠恕週六' || s.cat === '忠恕週日') return 'b3-dot-jzhol';
    if (s.cat === '洗碗') return 'b3-dot-wash';
    return 'b3-dot-other';
  }
  function rocYmLabel(ym) {
    return (+ym.slice(0, 4) - 1911) + ' 年 ' + (+ym.slice(5, 7)) + ' 月';
  }
  function sundayOfDateStr(dStr) {
    const y = +dStr.slice(0, 4), m = +dStr.slice(5, 7), d = +dStr.slice(8, 10);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const sun = new Date(dt.getTime() - dt.getUTCDay() * 86400000);
    return `${sun.getUTCFullYear()}-${String(sun.getUTCMonth() + 1).padStart(2, '0')}-${String(sun.getUTCDate()).padStart(2, '0')}`;
  }

  function b3Calendar(area, S, keep) {
    const calSlots = [];
    for (const g of S.groups) if (keep(g, kindOfGroup(g.gm.id))) calSlots.push(...groupSlots(g.gm.id));
    for (const x of S.dated) if (keep(x, 'jz')) calSlots.push(x.s);

    const presentCls = new Set(calSlots.map(b3DotCls));
    const legendHtml = B3_DOT_LEGEND.filter(([cls]) => presentCls.has(cls))
      .map(([cls, lab]) => `<span class="b3-legend-item"><span class="b3-dot ${cls}"></span>${esc(lab)}</span>`).join('');

    const yms = [...new Set(calSlots.map((s) => s.d.slice(0, 7)))].sort();
    const curYm = (UI.b3CalYm === 'all' || yms.includes(UI.b3CalYm)) ? UI.b3CalYm : (yms[0] || '');
    const monthBtns = yms.map((ym) => `<button type="button" class="chip sm ${curYm === ym ? 'on' : ''}" data-act="b3-cal-ym" data-v="${ym}">${(+ym.slice(0, 4) - 1911)}/${+ym.slice(5, 7)}</button>`).join('')
      + (yms.length ? `<button type="button" class="chip sm ${curYm === 'all' ? 'on' : ''}" data-act="b3-cal-ym" data-v="all">全部月份</button>` : '');

    const prioSlot = (s) => s.groupKey ? 0 : (s.cat.startsWith('忠恕') ? 1 : 2);
    const calCellHtml = (num, slots, withWd) => {
      const dots = slots.map((s) => {
        const dtLab = `${E.fmtD(s.d)}${withWd ? `（${E.WD[s.wd]}）` : ''}`;
        const tip = `${dtLab} ${s.cat}${s.groupKey && gmOf(s.groupKey) ? ' · ' + gmOf(s.groupKey).name : ''}${s.joint ? '（合作：與 ' + jtOtherLabel(s) + '）' : ''}`;
        return `<button type="button" class="b3-dot ${b3DotCls(s)}" data-act="b3-cal-dot" data-sid="${esc(s.id)}" data-gk="${esc(s.groupKey || '')}" title="${esc(tip)}" aria-label="${esc(dtLab + ' ' + s.cat)}"></button>`;
      }).join('');
      const dayAttr = slots.length ? ` data-act="b3-cal-dot" data-sid="${esc(slots[0].id)}" data-gk="${esc(slots[0].groupKey || '')}"` : '';
      return `<div class="b3-cal-day${slots.length ? ' has-work' : ''}"${dayAttr}><span class="b3-day-num">${num}</span><div class="b3-dots">${dots}</div></div>`;
    };

    let gridsHtml = '';
    if (curYm === 'all') {
      const bySun = {};
      for (const s of calSlots) {
        const sunStr = sundayOfDateStr(s.d);
        (bySun[sunStr] = bySun[sunStr] || []).push(s);
      }
      for (const d in bySun) bySun[d].sort((a, b) => prioSlot(a) - prioSlot(b) || a.d.localeCompare(b.d) || a.id.localeCompare(b.id));
      const allYms = [...new Set([...yms, ...Object.keys(bySun).map((d) => d.slice(0, 7))])].sort();
      if (allYms.length) {
        const hdAll = ['月份', '1', '2', '3', '4', '5'].map((w) => `<div class="b3-cal-hd">${w}</div>`).join('');
        const rows = allYms.map((ym) => {
          const y = +ym.slice(0, 4), m = +ym.slice(5, 7);
          const firstWd = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
          const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
          const firstSun = 1 + ((7 - firstWd) % 7);
          const cells = [`<div class="b3-cal-mcell">${y - 1911}/${m}</div>`];
          for (let w = 0; w < 5; w++) {
            const sunDay = firstSun + w * 7;
            if (sunDay > daysInMonth) cells.push('<div class="b3-cal-day empty"></div>');
            else {
              const sunStr = `${ym}-${String(sunDay).padStart(2, '0')}`;
              cells.push(calCellHtml(sunDay, bySun[sunStr] || [], true));
            }
          }
          return cells.join('');
        }).join('');
        gridsHtml = `<div class="b3-cal-all-grid">${hdAll}${rows}</div>`;
      }
    } else if (curYm) {
      const byDate = {};
      for (const s of calSlots) (byDate[s.d] = byDate[s.d] || []).push(s);
      for (const d in byDate) byDate[d].sort((a, b) => prioSlot(a) - prioSlot(b) || a.id.localeCompare(b.id));
      const hdHtml = ['日', '一', '二', '三', '四', '五', '六'].map((w) => `<div class="b3-cal-hd">${w}</div>`).join('');
      const y = +curYm.slice(0, 4), m = +curYm.slice(5, 7);
      const firstWd = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
      const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const cells = [];
      for (let i = 0; i < firstWd; i++) cells.push('<div class="b3-cal-day empty"></div>');
      for (let day = 1; day <= daysInMonth; day++) {
        const dStr = `${curYm}-${String(day).padStart(2, '0')}`;
        cells.push(calCellHtml(day, byDate[dStr] || [], false));
      }
      gridsHtml = `<div class="b3-cal-month-title">${esc(rocYmLabel(curYm))}</div><div class="b3-cal-grid">${hdHtml}${cells.join('')}</div>`;
    }

    return `<section class="card b3-cal-card">
      <div class="sec-h"><h2>排班月曆</h2><span class="muted small">共 ${calSlots.length} 場 · 點圓點定位</span></div>
      ${legendHtml ? `<div class="b3-legend">${legendHtml}</div>` : ''}
      ${monthBtns ? `<div class="b3-cal-months">${monthBtns}</div>` : ''}
      ${gridsHtml || '<div class="empty">沒有符合的排班場次</div>'}
    </section>`;
  }

  function vArea(area) {
    if (!(D().meta || {}).seeded) return vHome();
    const S = areaStats(area), [cls, lab] = ST_LABEL[S.status];
    const here = present(area);
    const keepWith = (f, x, kind) => f === '全部'
      || (f === '還沒排好' && !x.done)
      || (f === '我負責的' && isMineItem(area, kind))
      || (f === '有問題' && (x.iss.v || x.pre || (x.props && x.props.length)));
    const keep = (x, kind) => keepWith(UI.filter, x, kind);
    const chipCnt = (f) => S.groups.filter((g) => keepWith(f, g, kindOfGroup(g.gm.id))).length + S.dated.filter((x) => keepWith(f, x, 'jz')).length;
    const chips = ['全部', '還沒排好', '我負責的', '有問題'].map((t) => `<button class="chip ${UI.filter === t ? 'on' : ''}" data-act="filter" data-v="${t}">${t} (${chipCnt(t)})</button>`).join('');
    const st = (x, short) => holdTag(x.hold) + (x.pre ? tag('pre', `預排 ${x.pre}`) : '') + (x.clash ? tag('bad', `撞到 ${x.clash}`) : '') + (short ? tag('bad', short) : '') + (x.done ? tag('ok', '排好') : '') + (x.iss.v - x.clash > 0 ? tag('wn', `違規 ${x.iss.v - x.clash}`) : '') + (x.iss.n ? tag('no', `注意 ${x.iss.n}`) : '');
    const rowStCls = (x, short) => (x.clash || x.iss.v ? 'row-st-bad' : x.pre ? 'row-st-pre' : short ? 'row-st-wn' : x.done ? 'row-st-ok' : '');

    const datedRowHtml = (x) => {
      const ed = present(area, 's/' + x.s.id).filter((u) => !me() || u.uid !== me().uid);
      const own = ownerOfSlot(x.s), hasProp = x.props && x.props.length;
      const pTag = hasProp ? tag('bad', '提案中') : '';
      const pNote = hasProp ? `<span class="muted small">${esc(x.props[0].id)} ${esc(x.props[0].title)}</span>` : '';
      const id = 'b3-slot-' + x.s.id;
      const sc = rowStCls(x, x.gap > 0);
      return `<a id="${esc(id)}" class="row ${sc} ${UI.b3FocusId === id ? 'b3-focus-pulse' : ''}" href="#/s/${esc(x.s.id)}"><div class="row-h"><b>${esc(slotName(x.s))}</b><span class="num ${x.gap > 0 ? 't-bad' : ''}">${x.n}／${x.need}</span></div>
        <div class="row-t">${tag('no', x.s.cat)}${jtTag(x.s)}${st(x, x.gap > 0 ? (x.n ? `缺 ${x.gap}` : '還沒排') : '')}${pTag}${tag('no', own)}${pNote}${isJzSlot(x.s) && slotLeadPid(x.s.id) ? `<span class="muted small">小組長 ${esc(slotLeadLabel(x.s.id))}</span>` : ''}
        ${x.s.joint && !x.s.cancel ? `<span class="muted small">本區 ${x.n}/${x.need}・合計 ${jtProg(x.s).tn}/${jtProg(x.s).tneed}</span>` : ''}${ed.length ? `<span class="muted small">${esc(ed.map((u) => u.name).join('、'))} 正在編輯</span>` : ''}</div></a>`;
    };

    let mainHtml = '';
    if (UI.b3Mode === 'cal') {
      mainHtml = b3Calendar(area, S, keep);
    } else if (UI.b3Mode === 'date') {
      const entries = [];
      for (const g of S.groups) {
        if (!keep(g, kindOfGroup(g.gm.id))) continue;
        for (const s of groupSlots(g.gm.id)) entries.push({ d: s.d, s, g, isGroup: true, href: '#/g/' + g.gm.id });
      }
      for (const x of S.dated) {
        if (!keep(x, 'jz')) continue;
        entries.push({ d: x.s.d, s: x.s, x, isGroup: false, href: '#/s/' + x.s.id });
      }
      const prio = (it) => it.isGroup ? 0 : (it.s.cat.startsWith('忠恕') ? 1 : 2);
      entries.sort((a, b) => a.d.localeCompare(b.d) || prio(a) - prio(b) || a.s.id.localeCompare(b.s.id));

      const byYm = new Map();
      for (const it of entries) {
        const ym = it.d.slice(0, 7);
        if (!byYm.has(ym)) byYm.set(ym, []);
        byYm.get(ym).push(it);
      }
      mainHtml = [...byYm.entries()].map(([ym, list]) => {
        const rows = list.map((it) => {
          const s = it.s, id = 'b3-date-' + s.id;
          const got = (M.asg[s.id] && M.asg[s.id].p ? M.asg[s.id].p.length : 0);
          const need = E.slotNeed(M, s);
          const gap = slotGap(s, got, need); // v23
          const ed = present(area, it.isGroup ? ('g/' + it.g.gm.id) : ('s/' + s.id)).filter((u) => !me() || u.uid !== me().uid);
          const own = it.isGroup ? ownerOfGroup(it.g.gm) : ownerOfSlot(s);
          const props = it.isGroup ? (slotProps[s.id] || []) : (it.x.props || []);
          const hasProp = props.length > 0;
          const pTag = hasProp ? tag('bad', '提案中') : '';
          const pNote = hasProp ? `<span class="muted small">${esc(props[0].id)} ${esc(props[0].title)}</span>` : '';
          const statusTags = st(it.isGroup ? it.g : it.x, gap > 0 ? (got ? `缺 ${gap}` : '還沒排') : '');
          const sc = rowStCls(it.isGroup ? it.g : it.x, gap > 0);
          const dateStr = `${E.fmtD(s.d)}（${E.WD[s.wd]}）${s.e && s.e !== s.d ? '–' + E.fmtD(s.e) : ''}`;
          const actLabel = s.label && s.label !== s.cat ? s.label : s.cat;
          const sub = it.isGroup ? `組別：${it.g.gm.name}` : `依日期排 · ${s.cat}`;
          return `<a id="${esc(id)}" class="row ${sc} ${UI.b3FocusId === id ? 'b3-focus-pulse' : ''}" href="${esc(it.href)}"><div class="row-h"><b>${esc(dateStr)} · ${esc(actLabel)}</b><span class="num ${gap > 0 ? 't-bad' : ''}">${got}／${need}</span></div>
            <div class="muted small">${esc(sub)}${s.loc ? ` · ${esc(s.loc)}` : ''}</div>
            <div class="row-t">${tag('no', s.cat)}${jtTag(s)}${statusTags}${pTag}${tag('no', own)}${pNote}${ed.length ? `<span class="muted small">${esc(ed.map((u) => u.name).join('、'))} 正在編輯</span>` : ''}</div></a>`;
        }).join('');
        return `<details class="b3-sec" data-sec="${esc('ym-' + ym)}" open><summary class="b3-sec-sum"><span class="b3-sec-title">${esc(rocYmLabel(ym))}</span><span class="num muted">${list.length} 場</span></summary><div class="b3-sec-body"><section class="list">${rows}</section></div></details>`;
      }).join('') || '<div class="empty">沒有符合的勤務</div>';
    } else {
      const gRows = S.groups.filter((g) => keep(g, kindOfGroup(g.gm.id))).map((g) => {
        const slots = groupSlots(g.gm.id), ed = present(area, 'g/' + g.gm.id).filter((u) => !me() || u.uid !== me().uid);
        const own = ownerOfGroup(g.gm);
        const mem = (E.getState().groups[g.gm.id] || []).map((id) => M.pById[id]).filter(Boolean);
        let subDesc = `全年 ${slots.length} 場`;
        if (g.gm.cat === '廚務') {
          const mc = mem.filter((p) => /主廚/.test(p.cr || '')).length, dc = mem.filter((p) => !/主廚/.test(p.cr || '') && /大廚/.test(p.cr || '')).length;
          subDesc = `主廚 ${mc}、大廚 ${dc}、二廚 ${Math.max(0, mem.length - mc - dc)} · 全年 ${slots.length} 場`;
        } else if (g.gm.cat === '禮節') {
          subDesc = `${g.lead ? '組長 ' + g.lead.n + ' · ' : ''}已設負責角色 ${g.roleCnt}／${g.n} 人 · 全年 ${slots.length} 場`;
        } else {
          subDesc = `${g.lead ? '小組長 ' + g.lead.n + ' · ' : ''}全年 ${slots.length} 場${g.gm.need ? ` · 每場需要 ${g.gm.need} 人` : ''}`;
        }
        const id = 'b3-grp-' + g.gm.id;
        const jtN = slots.filter((x) => x.joint).length;
        if (jtN) subDesc += ` · 其中 ${jtN} 場與別單位合作`;
        const sc = rowStCls(g, g.gap > 0);
        return `<a id="${esc(id)}" class="row ${sc} ${UI.b3FocusId === id ? 'b3-focus-pulse' : ''}" href="#/g/${esc(g.gm.id)}"><div class="row-h"><b>${esc(g.gm.name)}</b><span class="num">${g.n ? `職務 ${g.roleCnt}／${g.n} 人` : '0 人'}</span></div>
          <div class="muted small">${esc(subDesc)}</div>
          <div class="row-t">${jtN ? tag('jt', `合作 ${jtN} 場`) : ''}${st(g, g.gap > 0 ? '人數不足' : '')}${tag('no', own)}${ed.length ? `<span class="muted small">${esc(ed.map((u) => u.name).join('、'))} 正在編輯</span>` : ''}</div></a>`;
      }).join('');

      const jzAll = S.dated.filter((x) => x.s.cat.startsWith('忠恕'));
      const jzDone = jzAll.filter((x) => x.done).length;
      const jzRows = jzAll.filter((x) => keep(x, 'jz'))
        .sort((a, b) => (B3_JZ_ORDER[a.s.cat] || 9) - (B3_JZ_ORDER[b.s.cat] || 9) || a.s.d.localeCompare(b.s.d) || a.s.id.localeCompare(b.s.id))
        .map(datedRowHtml).join('');

      const othAll = S.dated.filter((x) => !x.s.cat.startsWith('忠恕'));
      const othDone = othAll.filter((x) => x.done).length;
      const othRows = othAll.filter((x) => keep(x, 'jz'))
        .sort((a, b) => a.s.d.localeCompare(b.s.d) || a.s.id.localeCompare(b.s.id))
        .map(datedRowHtml).join('');

      mainHtml = `<details class="b3-sec" data-sec="groups" open><summary class="b3-sec-sum"><span class="b3-sec-title">1. 有組別（固定組員）</span><span class="num muted">排好 ${S.gDone}／${S.groups.length} 組</span></summary><div class="b3-sec-body"><div class="muted small">改組員，全年每一場自動帶入。不能只改某一天。</div><section class="list">${gRows || '<div class="empty">沒有符合的組別</div>'}</section><div class="muted small">哪一區、哪一天、哪一組由總召排定並鎖住，要換日或換區請用提案。標「預排」的人是總召或調度台先排的，必須由區長確認或重排。</div></div></details>`
        + `<details class="b3-sec" data-sec="jz" open><summary class="b3-sec-sum"><span class="b3-sec-title">2. 忠恕輪值（平日／週六／週日）</span><span class="num muted">排滿 ${jzDone}／${jzAll.length} 格</span></summary><div class="b3-sec-body"><section class="list">${jzRows || '<div class="empty">沒有符合的忠恕輪值</div>'}</section></div></details>`
        + `<details class="b3-sec" data-sec="oth" open><summary class="b3-sec-sum"><span class="b3-sec-title">3. 其它無組別（依日期排）</span><span class="num muted">排滿 ${othDone}／${othAll.length} 格</span></summary><div class="b3-sec-body"><section class="list">${othRows || '<div class="empty">沒有符合的其它勤務</div>'}</section></div></details>`;
    }

    const m = memberOf(area);
    const join = me() && !isAdmin() && AREAS.includes(area) && !m ? `<button class="btn wide" data-act="join" data-area="${area}">申請成為 ${area} 的排班人員</button>` : m && m.status === 'pending' ? `<div class="card muted">已申請成為排班人員，等區長或調度台同意。</div>` : '';
    return `${wsHeader('area', 'b3', area)}<main class="wide-main">
      <div class="page-head">
        <div>
          <div class="muted small"><a href="#/">工作區首頁</a> ／ <span class="c-${area}">${esc(area)}</span> · 區內排人 (B3)</div>
          <div class="row-t"><h1>${esc(area)}　本區要排的人</h1>${tag(cls, lab)}${S.after ? tag('pl', `送出後變更 ${S.after}`) : ''}</div>
          ${AREAS.includes(area) ? anncLineHtml(area) : ''}
        </div>
        <div class="acts" style="align-items:flex-end">
          <label style="font-size:12px">切換區<select data-act-change="a-area">${WORK_AREAS.map((a) => `<option ${a === area ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
          <a class="btn blue-out" href="#/b1/${area}">區長首頁 (B1)</a>
          <a class="btn" href="#/t/${area}">分工與送出 (B5)</a>
        </div>
      </div>
      ${here.length ? `<div class="pres">${avatars(here)}<span class="muted small">${here.length} 人正在作業 · 改動即時同步</span></div>` : ''}
      ${join}
      ${jtRemindHtml(area)}
      <div class="b3-toolbar"><div class="chips">${chips}</div><div class="seg" role="group" aria-label="檢視模式"><button type="button" class="${UI.b3Mode !== 'date' && UI.b3Mode !== 'cal' ? 'on' : ''}" data-act="b3-mode" data-v="group">依組別</button><button type="button" class="${UI.b3Mode === 'date' ? 'on' : ''}" data-act="b3-mode" data-v="date">依日期</button><button type="button" class="${UI.b3Mode === 'cal' ? 'on' : ''}" data-act="b3-mode" data-v="cal">互動月曆</button></div></div>
      <div class="split-grid">
        <div class="split-main">
          ${mainHtml}
        </div>
        <aside class="split-side b3-side">
          ${reminders(area, S)}
          ${UI.b3Mode === 'cal' ? '' : b3Calendar(area, S, keep)}
        </aside>
      </div>
    </main>`;
  }

  /* ---------------- 畫面：B6 組別成員、B4 依日期勤務 ---------------- */
  function otherWork(pid, exceptIds, focusIds) {
    const ex = new Set(exceptIds), L = (M.personSlots[pid] || []).filter((s) => !ex.has(s.id) && (!focusIds || focusIds.includes(s.id)));
    return L.map((s) => {
      const r = s.groupKey ? rec('groups', s.groupKey, pid) : rec('assign', s.id, pid);
      const gm = s.groupKey ? gmOf(s.groupKey) : null;
      return `<div class="other"><b>${esc(dLabel(s))}${esc(s.label || s.cat)}</b><div class="muted small">${esc(s.cat)} · ${esc(gm ? gm.name + '（組員，全年）' : s.area)}${s.joint ? ' · 合作：與 ' + esc(jtOtherLabel(s)) : ''} · ${esc(s.loc || '')}${r && r.n ? ` · ${esc(r.n)} 排入` : ''}</div></div>`;
    }).join('');
  }
  function roleOf(p) { return [p.cr, p.lead].filter(Boolean).join('、'); }
  function memberRow(p, r, iss, kind, key, area, label, canEdit, ctxIds) {
    const c = cnt(iss);
    const t = r && r.pre ? tag('pre', '預排') : c.v ? tag('bad', '違規') : c.n ? tag('wn', '注意') : '';
    const lead = isLead(area) || (isAdmin() && !AREAS.includes(area));
    const clash = iss.filter(isClash);
    const otherIds = uniq(clash.flatMap((x) => x.slots)).filter((id) => !ctxIds.includes(id));
    return `<div class="mem">
      <div class="mem-h"><button class="link" data-act="person" data-pid="${p.id}">${esc(p.n)}</button><span class="muted small">${esc(p.a)}${p.a !== area && AREAS.includes(area) && !(r && r.help) ? '（非本區）' : ''}${roleOf(p) ? ' · ' + esc(roleOf(p)) : ''}</span>${t}${r && r.help ? tag('jt', '由' + r.help + '補') : ''}
        ${canEdit ? `<button class="btn sm" data-act="rm" data-kind="${kind}" data-key="${key}" data-pid="${p.id}" data-area="${area}" data-label="${esc(label)}">移出</button>` : ''}</div>
      ${r && r.n ? `<div class="muted small">${esc(r.n)} ${r.pre ? '預排' : '排入'} · ${ago(r.at)}${r.okBy ? ` · ${esc(r.okBy)} 確認` : ''}</div>` : ''}
      ${issueLines(iss, 2)}
      ${otherIds.length ? `<div class="clash-box"><div><b>和別的名單撞到：</b>${esc(p.n)} 同一天也排在</div>
        ${otherIds.map((oid) => {
          const os = M.byId[oid]; if (!os) return '';
          const ogm = os.groupKey ? gmOf(os.groupKey) : null;
          const or = os.groupKey ? rec('groups', os.groupKey, p.id) : rec('assign', os.id, p.id);
          return `<div class="clash-card"><b>${esc(ogm ? ogm.name : os.area + ' ' + os.cat)}</b><div class="muted small">${esc(dLabel(os))}${esc(os.loc || '')} · ${esc(os.label || os.cat)}${or && or.n ? ` · ${esc(or.n)} 排入` : ''}</div></div>`;
        }).join('')}
        <div class="acts">${canEdit ? `<button class="btn sm bad" data-act="rm" data-kind="${kind}" data-key="${key}" data-pid="${p.id}" data-area="${area}" data-label="${esc(label)}">從這裡移出</button>` : ''}
        ${me() ? `<button class="btn sm bad-out" data-act="coord" data-pid="${p.id}" data-area="${area}" data-label="${esc(label)}" data-msg="${esc(clash[0].msg)}">和幹部商量／請總召協調</button>` : ''}</div></div>` : ''}
      ${r && r.pre ? `<div class="prebox"><span class="small">必須由區長確認或重排</span>${lead ? `<div class="acts"><button class="btn sm pri" data-act="pre-ok" data-kind="${kind}" data-key="${key}" data-pid="${p.id}" data-area="${area}" data-label="${esc(label)}">確認</button><button class="btn sm" data-act="rm" data-kind="${kind}" data-key="${key}" data-pid="${p.id}" data-area="${area}" data-label="${esc(label)}">重排（移出）</button></div>` : ''}</div>` : ''}
    </div>`;
  }
  function splitQueryTerms(raw) {
    const seen = new Set(), out = [];
    for (const s of String(raw || '').split(/[\s,，、;；/／|｜・·\n\r\t]+/)) {
      const t = s.trim();
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    }
    return out;
  }
  const matchNameTerms = (name, terms) => !terms.length || terms.some((t) => String(name || '').includes(t));
  function candList(kind, key, area, label, pool, evalFn, canEdit, plan) {
    const terms = splitQueryTerms(UI.out ? UI.outQ : UI.q);
    const evs = pool.map(evalFn).sort((a, b) => (a.hard.length - b.hard.length) || b.score - a.score);
    const L = (UI.showAll || terms.length > 1) ? evs : evs.slice(0, 12);
    // 多人批次：只加入「與名冊姓名完全相符」的人（部分相符、同名多人、找不到者不加入，列在提示下方）
    const helpA = finderCtx && finderCtx.helpArea ? finderCtx.helpArea : ''; // v22：補充模式只能一個一個補，不做批次
    const activePlan = (terms.length > 1 && canEdit && !helpA) ? (plan || (finderCtx ? batchPlan(finderCtx) : null)) : null;
    const evById = activePlan ? new Map(evs.map((ev) => [ev.p.id, ev])) : null;
    const planHard = activePlan ? activePlan.add.filter((p) => { const ev = evById.get(p.id); return ev ? ev.hard.length > 0 : false; }).length : 0;
    const batchBtn = (activePlan && activePlan.add.length)
      ? `<button type="button" class="btn wide pri" style="margin-bottom:8px" data-act="add-batch" data-kind="${kind}" data-key="${key}" data-area="${area}" data-label="${esc(label)}">一次${isPreFor(area) ? '預排' : '加入'}完全相符的 ${activePlan.add.length} 人${planHard ? `（其中 ${planHard} 人有違規）` : ''}</button>`
      : '';
    return batchBtn + (L.map((ev) => {
      const p = ev.p, why = ev.hard[0] || ev.soft[0];
      return `<div class="cand"><div><button class="link" data-act="person" data-pid="${p.id}">${esc(p.n)}</button> <span class="muted small">${esc(p.a)}${roleOf(p) ? ' · ' + esc(roleOf(p)) : ''}${p.src === 'N' ? ' · 還沒服務過' : ''}</span>
        <div class="small ${ev.hard.length ? 't-bad' : ev.soft.length ? 't-warn' : 'muted'}">${why ? esc(why.msg) + (ev.hard.length ? '（排入會標成違規）' : '') : `加入後全年 ${ev.occN} 次`}${ev.lyNote ? ` · <span class="t-ok">${esc(ev.lyNote)}</span>` : ''}${ev.mates && ev.mates.length ? ` · 常和 ${esc(ev.mates.slice(0, 2).join('、'))} 同組` : ''}</div></div>
        ${canEdit && helpA ? `<button class="btn sm ${ev.hard.length ? '' : 'pri'}" data-act="jt-add" data-sid="${esc(key)}" data-pid="${p.id}" data-help="${esc(helpA)}">補進</button>` : canEdit ? `<button class="btn sm ${ev.hard.length ? '' : 'pri'}" data-act="add" data-kind="${kind}" data-key="${key}" data-pid="${p.id}" data-area="${area}" data-label="${esc(label)}">${isAdmin() && !(memberOf(area) && memberOf(area).status === 'ok') && AREAS.includes(area) ? '預排' : '加入'}</button>` : ''}</div>`;
    }).join('') + (evs.length > L.length ? `<button class="btn wide" data-act="more">顯示全部 ${evs.length} 人</button>` : '') || '<div class="empty">沒有符合的人</div>');
  }
  // 批次計畫：每個輸入詞必須與名冊姓名完全相符且唯一才加入
  function batchPlan(ctx) {
    const terms = splitQueryTerms(UI.out ? UI.outQ : UI.q);
    const uni = UI.out ? M.people.filter((p) => p.a === UI.outArea && !p.off) : ctx.localPool;
    const add = [], already = [], rejects = [], seen = new Set();
    const nameList = (L) => L.slice(0, 6).map((p) => p.n).join('、') + (L.length > 6 ? `…等 ${L.length} 人` : '');
    for (const t of terms) {
      const inUni = uni.filter((p) => !p.off && p.n === t);
      if (inUni.length > 1) {
        rejects.push({ term: t, reason: `同名 ${inUni.length} 人（${inUni.map((p) => p.a).join('、')}），無法確定` });
        continue;
      }
      if (inUni.length === 1) {
        const p = inUni[0];
        if (ctx.inIds.has(p.id)) { already.push(t); continue; }
        if (!seen.has(p.id)) { seen.add(p.id); add.push(p); }
        continue;
      }
      const all = M.people.filter((p) => !p.off && p.n === t);
      if (all.length >= 1) {
        if (all.some((p) => ctx.inIds.has(p.id))) { already.push(t); continue; }
        rejects.push({ term: t, reason: `不在${UI.out ? UI.outArea : '本區'}（名冊上是 ${all.map((p) => p.a).join('、')}）` });
        continue;
      }
      const part = uni.filter((p) => p.n.includes(t));
      rejects.push({ term: t, reason: part.length ? `部分相符：${nameList(part)}` : '找不到' });
    }
    return { terms, add, already, rejects };
  }
  function rejectsHtml(plan) {
    if (!plan || !plan.rejects.length) return '';
    return `<div class="muted small"><strong>未加入（需與名冊姓名完全相符）：</strong></div>` + plan.rejects.map((r) => `<div class="small t-warn">「${esc(r.term)}」${esc(r.reason)}</div>`).join('');
  }
  function computeFinderState(ctx) {
    const q = UI.out ? UI.outQ : UI.q;
    const terms = splitQueryTerms(q);
    let pool, hint = '';
    if (UI.out) {
      pool = terms.length >= 1 ? M.people.filter((p) => p.a === UI.outArea && !p.off && !ctx.inIds.has(p.id) && matchNameTerms(p.n, terms)) : [];
      hint = terms.length < 1 ? '請選區域並輸入至少一個字。' : pool.length ? `找到 ${pool.length} 位。排入後對方的區也會看到這一筆。` : '這一區找不到符合的人。';
    } else {
      pool = ctx.localPool.filter((p) => !ctx.inIds.has(p.id) && matchNameTerms(p.n, terms));
    }
    let plan = null;
    if (terms.length > 1 && !ctx.helpArea) {
      plan = batchPlan(ctx);
      hint = `輸入 ${terms.length} 筆，完全相符可批次加入 ${plan.add.length} 位`
        + (plan.already.length ? `；已在名單：${plan.already.join('、')}` : '')
        + (plan.rejects.length ? `；${plan.rejects.length} 筆未加入（需與名冊姓名完全相符，見下）` : '')
        + (UI.out && plan.add.length ? '。排入後對方的區也會看到這一筆。' : '。');
    }
    return { pool, hint, plan };
  }
  function updateFinderDom() {
    if (!finderCtx) return;
    const candsEl = document.getElementById('cands'), hintEl = document.getElementById('finderHint');
    if (!candsEl) return;
    const { pool, hint, plan } = computeFinderState(finderCtx);
    if (hintEl) hintEl.textContent = hint;
    const rjEl = document.getElementById('finderRejects');
    if (rjEl) rjEl.innerHTML = rejectsHtml(plan);
    candsEl.innerHTML = candList(finderCtx.kind, finderCtx.key, finderCtx.area, finderCtx.label, pool, finderCtx.evalFn, finderCtx.canEdit, plan);
  }
  function finder(area, inIds, kind, key, label, evalFn, canEdit, localPool) {
    const others = AREAS.filter((a) => a !== area);
    if (UI.out && !UI.outArea) UI.outArea = others[0];
    finderCtx = { area, inIds, kind, key, label, evalFn, canEdit, localPool };
    const { pool, hint, plan } = computeFinderState(finderCtx);
    const defArea = UI.out ? UI.outArea : (E.PERSON_AREAS.includes(area) ? area : '瑞芳');
    const qTerms = splitQueryTerms(UI.out ? UI.outQ : UI.q);
    const poolNames = pool.map((p) => p.n);
    const inNames = [...inIds].map((id) => (M.pById[id] || {}).n || '').filter(Boolean);
    const missTerms = qTerms.filter((t) => !poolNames.some((n) => n.includes(t)) && !inNames.some((n) => n.includes(t)));
    const prefillNames = missTerms.join('、');
    const newPerForm = canEdit && UI.newPerOpen ? `<div class="outbox" style="margin-top:8px">
      <div class="row-h"><b>新增名冊人員</b><button type="button" class="btn sm" data-act="toggle-new-per">取消</button></div>
      <label>姓名（可分隔貼上多人）<input id="fNewPerName" type="text" value="${esc(prefillNames)}" placeholder="例如：王小明、李小華"></label>
      <div class="grid2">
        <label>區域<select id="fNewPerArea">${E.PERSON_AREAS.map((a) => `<option value="${esc(a)}" ${a === defArea ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
        <label>性別<select id="fNewPerSx"><option value="">未填</option><option value="乾">乾</option><option value="坤">坤</option></select></label>
      </div>
      <label>備註（選填）<input id="fNewPerNote" type="text" maxlength="60" placeholder="例如：新進志工"></label>
      <div class="act-bar2">
        <button type="button" class="btn pri sm" data-act="create-roster-person" data-join="1" data-kind="${kind}" data-key="${key}" data-area="${area}" data-label="${esc(label)}">新增並${isPreFor(area) ? '預排' : '加入'}</button>
        <button type="button" class="btn sm" data-act="create-roster-person" data-join="0" data-kind="${kind}" data-key="${key}" data-area="${area}" data-label="${esc(label)}">僅新增至名冊</button>
      </div>
    </div>` : '';
    const actBtns = canEdit
      ? `<div class="act-bar2" style="margin-top:6px">
          ${AREAS.includes(area) ? `<button type="button" class="btn" data-act="out" data-v="${UI.out ? '0' : '1'}">${UI.out ? '回本區人員' : '找非本區人員'}</button>` : ''}
          <button type="button" class="btn ${UI.newPerOpen ? 'pri-out' : ''}" data-act="toggle-new-per">${UI.newPerOpen ? '收合新增人員' : '＋ 新增人員'}</button>
        </div>`
      : (AREAS.includes(area) ? `<button class="btn wide" data-act="out" data-v="${UI.out ? '0' : '1'}">${UI.out ? '回本區人員' : '找非本區人員'}</button>` : '');
    const ctl = UI.out
      ? `<div class="outbox"><div class="grid2"><label>區域<select id="outArea" data-act-change="outArea">${others.map((a) => `<option ${a === UI.outArea ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
          <label>姓名（支援從 LINE 貼上多人）<input id="outQ" type="search" value="${esc(UI.outQ)}" data-input="outQ" placeholder="可用頓號、逗號或空白分隔多人"></label></div>
          ${actBtns}</div>`
      : `<label>找人（${AREAS.includes(area) ? '本區' : '全部'}）<input id="q" type="search" value="${esc(UI.q)}" data-input="q" placeholder="支援貼上多人姓名（用頓號、逗號或空白分隔）"></label>
         ${actBtns}`;
    return `<section class="finder"><div class="sec-h"><h2>${UI.out ? '非本區人員 · ' + esc(UI.outArea) : '快速排人工具箱'}</h2><span class="muted small">${UI.out ? '輸入後才列出' : '可單筆點擊或貼上多人批次加入'}</span></div>
      ${ctl}${newPerForm}<div id="finderHint" class="muted small">${esc(hint)}</div><div id="finderRejects" aria-live="polite">${rejectsHtml(plan)}</div><div id="cands">${candList(kind, key, area, label, pool, evalFn, canEdit, plan)}</div>
      <div class="muted small">規則不允許的人仍可排入，但會標成違規，交給總召確認。</div></section>`;
  }

  // v22 B6：這一組有哪些場次與別的單位合作 → 唯讀列出合作單位的名單與各自小組長（廚務為主廚），不提供補充請求
  function jtGroupBlock(gk, slots) {
    const js = slots.filter((s) => s.joint);
    if (!js.length) return '';
    const map = new Map();
    for (const s of js) for (const x of jtOthers(s)) {
      const key = x.groupKey || ('s:' + x.id);
      if (!map.has(key)) map.set(key, { x, dates: [] });
      map.get(key).dates.push(E.fmtD(s.d));
    }
    const rows = [...map.values()].map(({ x, dates }) => {
      const gm = x.groupKey ? gmOf(x.groupKey) : null;
      const cook = E.isCookSlot(x);
      let names, lead;
      if (gm) {
        const mem = (E.getState().groups[gm.id] || []).map((id) => M.pById[id]).filter(Boolean), ld = groupLead(gm.id);
        names = mem.map((p) => p.n); lead = ld ? ld.n : '';
      } else {
        const ps = (M.asg[x.id] ? M.asg[x.id].p : []).map((id) => M.pById[id]).filter(Boolean);
        names = ps.map((p) => p.n); lead = ps.filter((p) => E.canLead(p, x)).map((p) => p.n).join('、');
      }
      return `<div class="jt-part"><div class="row-h"><b class="c-${esc(x.area)}">${esc(jtUnit(x))}${gm ? ` · ${esc(gm.name)}` : ''}</b><span class="muted small">${esc(dates.slice(0, 8).join('、'))}${dates.length > 8 ? `…共 ${dates.length} 場` : ''}</span></div>
        <div class="small"><span class="muted">${cook ? '主廚' : '小組長'}：</span>${lead ? esc(lead) : '<span class="t-warn">尚未指定</span>'}</div>
        <div class="small jt-names">${names.length ? names.map((n) => `<span class="jt-name">${esc(n)}</span>`).join('') : '<span class="muted">還沒有人</span>'}</div></div>`;
    }).join('');
    return `<section class="card jt-box"><div class="row-h"><h2>合作單位名單（唯讀）</h2>${tag('jt', `合作 ${js.length} 場`)}</div>
      <div class="muted small">這一組有 ${js.length} 場和別的單位同場。各單位各設自己的${E.isCookSlot(js[0]) ? '主廚（兩組並列，掌廚分工由兩組自行協調）' : '小組長'}；對方名單只能看，不能改，也不在這裡請對方補人。</div>${rows}</section>`;
  }

  // v22 補充模式：被請求的合作區在請求方的 B4 找「本區」人員補進（只能單筆加入，寫 help、不帶 pre）
  function jtHelpFinder(s, helpA, inIds) {
    UI.out = false;
    const label = slotName(s), pool0 = M.people.filter((p) => p.a === helpA && !p.off);
    const evalFn = (p) => evalSlotCand(p, s, inIds);
    finderCtx = { area: helpA, inIds, kind: 'assign', key: s.id, label, evalFn, canEdit: true, localPool: pool0, helpArea: helpA };
    const { pool, hint } = computeFinderState(finderCtx);
    return `<section class="finder jt-finder"><div class="sec-h"><h2>補充模式 · ${esc(helpA)} 人員</h2><span class="muted small">補進 ${esc(s.area)} 這一格</span></div>
      <label>找人（${esc(helpA)}）<input id="q" type="search" value="${esc(UI.q)}" data-input="q" placeholder="輸入姓名"></label>
      <div id="finderHint" class="muted small">${esc(hint)}</div><div id="finderRejects" aria-live="polite"></div><div id="cands">${candList('assign', s.id, helpA, label, pool, evalFn, true, null)}</div>
      <div class="muted small">補進的人不需區長確認，名單上會標「由${esc(helpA)}補」。規則不允許的人仍可補進，但會標成違規。</div></section>`;
  }

  function undoStripHtml(area) {
    const logs = Object.entries(D().log || {}).filter(([, l]) => l && l.area === area && canUndo(l)).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
    if (!logs.length) return '';
    const [id, l] = logs[0];
    return `<div class="undo-strip no-print">
      <div class="small"><span class="muted">剛才改動（${esc(ago(l.at))}）：</span><b>${esc(l.msg)}</b></div>
      <button type="button" class="btn sm pri-out" data-act="undo" data-id="${esc(id)}">↺ 復原這筆</button>
    </div>`;
  }

  // v23 B6「職務設定」卡：姓名｜負責角色｜負責職掌（組長）
  function roleCardHtml(gk, gm, mem, lead, canEdit) {
    const cat = roleCatOf(gm.cat), rm = groupRolesMap(gk);
    const legacy = ((D().groupMeta || {})[gk] || {}).roles || {};
    const ed = UI.roleEd && UI.roleEd.gk === gk && mem.some((p) => p.id === UI.roleEd.pid) ? UI.roleEd : null;
    // 摘要：各角色人數（禮節依主角色合計）、未設角色人數、尚無人擔任的角色
    const counts = {};
    for (const p of mem) for (const r of splitRoles(rm[p.id])) { const b = gm.cat === '禮節' ? roleBase(r) : r; counts[b] = (counts[b] || 0) + 1; }
    const order = cat.list.map(([b]) => b).filter((b) => counts[b]).concat(Object.keys(counts).filter((b) => !cat.list.some(([x]) => x === b)));
    const none = mem.filter((p) => !rm[p.id]).length;
    const sum = order.map((b) => `${b} ${counts[b]}`).join('・');
    const miss = gm.cat === '禮節' && mem.length ? cat.list.map(([b]) => b).filter((b) => !counts[b]) : [];
    const warns = [];
    if (gm.cat === '廚務' && mem.length) {
      if (!counts['主廚']) warns.push('尚未設定主廚');
      else if (lead && rm[lead.id] !== '主廚') warns.push(`組長 ${lead.n} 的負責角色不是主廚`);
    }
    const editor = (p) => {
      const draft = ed.draft || [];
      const known = new Set(cat.list.map(([b]) => b));
      const chips = cat.list.map(([b, subs], i) => {
        const cur = draft.find((r) => roleBase(r) === b), on = !!cur, sub = cur && cur !== b ? cur.slice(b.length + 1, -1) : '';
        return `<span class="role-pick"><button type="button" class="chip sm ${on ? 'on' : ''}" aria-pressed="${on}" data-act="role-tog" data-gk="${esc(gk)}" data-role="${esc(b)}">${esc(b)}</button>${on && subs ? `<select aria-label="${esc(b)} 細分" data-act-change="role-sub" data-gk="${esc(gk)}" data-role="${esc(b)}"><option value="">不細分</option>${subs.map((x) => `<option value="${esc(x)}" ${x === sub ? 'selected' : ''}>(${esc(x)})</option>`).join('')}</select>` : ''}</span>`;
      }).join('');
      const other = splitRoles(rm[p.id]).filter((r) => !known.has(roleBase(r))).join('、');
      return `<div class="role-ed">
        ${cat.list.length ? `<div class="muted small">${cat.multi ? '可複選' : '單選'}${gm.cat === '禮節' ? '；燒香禮、請壇禮、辦道禮、獻供人員可再選細分' : ''}</div><div class="chips">${chips}</div>` : ''}
        <label>其他角色（例：插花、電梯；多個用「、」分開）<input id="rlOther-${esc(gk)}-${p.id}" type="text" maxlength="40" value="${esc(other)}"></label>
        <div class="acts"><button type="button" class="btn sm pri" data-act="role-save" data-gk="${esc(gk)}" data-pid="${p.id}">儲存</button><button type="button" class="btn sm" data-act="role-cancel">取消</button></div></div>`;
    };
    const rows = mem.map((p) => {
      const isEd = ed && ed.pid === p.id, isLegacy = rm[p.id] && legacy[p.id] == null;
      const one = !cat.multi && cat.list.length && canEdit ? `<select aria-label="${esc(p.n)} 負責角色" data-act-change="role-one" data-gk="${esc(gk)}" data-pid="${p.id}"><option value="">未設</option>${cat.list.map(([b]) => `<option ${rm[p.id] === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}${rm[p.id] && !cat.list.some(([b]) => b === rm[p.id]) ? `<option selected>${esc(rm[p.id])}</option>` : ''}</select>` : '';
      return `<div class="role-row${isEd ? ' on' : ''}"><div class="role-n"><b>${esc(p.n)}</b></div>
        <div class="role-r">${one || (rm[p.id] ? esc(rm[p.id]) : '<span class="muted">未設</span>')}${isLegacy ? ' <span class="muted small">（舊版崗位）</span>' : ''}</div>
        <div class="role-d">${lead && lead.id === p.id ? tag('ok', '組長') : ''}</div>
        ${canEdit ? `<div class="role-b"><button type="button" class="btn sm" data-act="role-edit" data-gk="${esc(gk)}" data-pid="${p.id}" aria-expanded="${!!isEd}">${isEd ? '收起' : '設定'}</button></div>` : ''}
        ${isEd ? editor(p) : ''}</div>`;
    }).join('');
    return `<section class="card role-card"><div class="row-h"><h2>職務設定</h2>
        ${canEdit && cat.list.length ? `<button class="btn sm" data-act="role-suggest" data-gk="${esc(gk)}">依名冊經歷建議</button>` : ''}</div>
      <div class="muted small">負責角色與負責職掌會印在服務手冊。負責職掌「組長」用下方「換${gm.cat === '廚務' ? '主廚' : '小組長'}」設定。</div>
      ${mem.length ? `<div class="small">${sum ? esc(sum) : ''}${sum && none ? '・' : ''}${none ? `<span class="t-warn">未設角色 ${none} 人</span>` : ''}${miss.length ? `<div class="muted small">尚無：${esc(miss.join('、'))}</div>` : ''}${warns.map((w) => `<div class="t-warn small">${esc(w)}</div>`).join('')}</div>
      <div class="role-list"><div class="role-row role-head muted small"><div class="role-n">姓名</div><div class="role-r">負責角色</div><div class="role-d">負責職掌</div>${canEdit ? '<div class="role-b"></div>' : ''}</div>${rows}</div>` : '<div class="muted small">請先加入組員</div>'}
    </section>`;
  }

  function vGroup(gk) {
    const gm = gmOf(gk); if (!gm) return vHome();
    const area = gm.area, kind = kindOfGroup(gk), canEdit = can(area, kind);
    const slots = groupSlots(gk), ids = slots.map((s) => s.id);
    const mem = (E.getState().groups[gk] || []).map((id) => M.pById[id]).filter(Boolean);
    const inIds = new Set(mem.map((p) => p.id));
    const lead = groupLead(gk), leadLabel = gm.cat === '廚務' ? '主廚' : '小組長';
    const rows = mem.map((p) => ({ p, r: rec('groups', gk, p.id), iss: personIssuesIn(p.id, ids) }))
      .sort((a, b) => (b.r && b.r.pre ? 1 : 0) - (a.r && a.r.pre ? 1 : 0) || cnt(b.iss).v - cnt(a.iss).v || cnt(b.iss).n - cnt(a.iss).n);
    const quiet = rows.filter((x) => !cnt(x.iss).v && !cnt(x.iss).n && !(x.r && x.r.pre)), loud = rows.filter((x) => !quiet.includes(x));
    const showQuiet = UI.showAll || quiet.length <= 6;
    const ed = present(area, 'g/' + gk).filter((u) => !me() || u.uid !== me().uid);
    const local = AREAS.includes(area) ? M.people.filter((p) => p.a === area && !p.off) : M.people.filter((p) => AREAS.includes(p.a) && !p.off);
    const need = gm.need || 0;

    // v23 職務設定（負責角色／負責職掌）：廚務、禮節、服務、交通各組
    const postsHtml = roleCardHtml(gk, gm, mem, lead, canEdit);

    // 換小組長／移到別組子面板
    let subPanel = '';
    if (canEdit && UI.b6Mode === 'lead') {
      const cands = mem.slice().sort((a, b) => (/組長|主廚/.test((b.lead || '') + (b.cr || '')) - /組長|主廚/.test((a.lead || '') + (a.cr || ''))));
      subPanel = `<section class="card warnbox"><div class="row-h"><h2>選擇${leadLabel}</h2><button class="btn sm" data-act="b6-mode" data-v="">取消</button></div>
        ${cands.length ? `<div class="list">${cands.map((p) => `<button class="row" data-act="set-lead" data-gk="${gk}" data-pid="${p.id}">
          <div class="row-h"><b>${esc(p.n)}</b>${lead && lead.id === p.id ? tag('ok', '目前' + leadLabel) : ''}</div>
          <div class="muted small">${esc(roleOf(p) || '組員')}</div></button>`).join('')}</div>` : '<div class="muted small">請先加入組員</div>'}</section>`;
    } else if (canEdit && UI.b6Mode === 'move') {
      // #25(c)：只列同類別（廚務／服務／禮節）且自己有權限的組
      const targets = BASE.groupsMeta.filter((g) => g.id !== gk && (g.area === area || g.cat === gm.cat) && kindOfGroup(g.id) === kind && can(g.area, kindOfGroup(g.id)));
      subPanel = `<section class="card warnbox"><div class="row-h"><h2>將組員移到別組</h2><button class="btn sm" data-act="b6-mode" data-v="">取消</button></div>
        ${mem.length && targets.length ? `<div class="grid2">
          <label>選擇組員<select id="mvPid">${mem.map((p) => `<option value="${p.id}">${esc(p.n)}</option>`).join('')}</select></label>
          <label>目標組別<select id="mvToGk">${targets.map((g) => `<option value="${g.id}">${esc(g.name)}（${esc(g.cat)}）</option>`).join('')}</select></label>
        </div><button class="btn pri" data-act="move-mem" data-gk="${gk}">確認移轉</button>` : '<div class="muted small">沒有可移轉的組員或目標組別</div>'}</section>`;
    }

    return `${wsHeader('area', 'b3', area)}<main class="wide-main">
      <div class="page-head">
        <div>
          <div class="muted small"><a href="#/">工作區首頁</a> ／ <a href="#/a/${area}">${esc(area)} 排人</a> ／ 組別成員 (B6)</div>
          <h1>${esc(gm.name)}</h1>
          <div class="muted small" style="margin-top:4px">${lead ? `${leadLabel} ${esc(lead.n)} · ` : ''}${need ? `每場需要 ${need} 人 · ` : ''}目前 ${mem.length} 人</div>
        </div>
        <div class="acts">
          <a class="btn" href="#/a/${area}">← 回 ${esc(area)} 排人</a>
          <a class="btn blue-out" href="#/b1/${area}">本區首頁 (B1)</a>
        </div>
      </div>
      <div class="split-grid">
        <div class="split-main">
          <section class="card"><div class="small muted"><b>這一組今年負責 ${slots.length} 場</b>（總召排定）</div>
            <div class="dates">${slots.map((s) => `<span>${esc(dLabel(s))}${esc(s.label || s.cat)}${s.joint ? ` <span class="jt-inline">合作：與 ${esc(jtOtherLabel(s))}</span>` : ''}</span>`).join('') || '<span>尚未排定場次</span>'}</div>
            <div class="muted small">改組員會套用到這 ${slots.length} 場。某一天有人不能來，是定版後在調度台找代班，不在這裡改。</div></section>
          ${jtGroupBlock(gk, slots)}
          ${holdBlock('g', gk, need || 1, mem.length)}
          ${ed.length ? `<div class="edbox">${avatars(ed)}<span>${esc(ed.map((u) => u.name).join('、'))} 也在改這一組，改動會立刻出現。</span></div>` : ''}
          ${!canEdit ? `<div class="card muted">${me() ? '您不是這一區的排班人員，只能瀏覽。' : '登入並成為排班人員後才能調整。'}</div>` : ''}
          ${postsHtml}
          <section class="card members"><h2>組員</h2>
            ${loud.map((x) => memberRow(x.p, x.r, x.iss, 'groups', gk, area, gm.name, canEdit, ids)).join('')}
            ${showQuiet ? quiet.map((x) => memberRow(x.p, x.r, x.iss, 'groups', gk, area, gm.name, canEdit, ids)).join('') : `<button class="btn wide" data-act="more">其餘 ${quiet.length} 人沒有問題，點開看全部</button>`}
            ${!mem.length ? '<div class="empty">還沒有組員</div>' : ''}</section>
          ${subPanel}
          ${canEdit ? `<div class="act-bar3">
            <button class="btn" data-act="last-year" data-gk="${gk}">帶入去年</button>
            <button class="btn" data-act="b6-mode" data-v="lead">換${leadLabel}</button>
            <button class="btn" data-act="b6-mode" data-v="move">移到別組</button>
          </div>` : ''}
          ${undoStripHtml(area)}
          <div class="muted small">檢查是把組員放進這一組全年每一場去算：全年次數、七天內重複、不方便的月份、和其他組或忠恕輪值有沒有同一天。</div>
        </div>
        <aside class="split-side inspector" aria-label="候選人搜尋">
          ${canEdit ? finder(area, inIds, 'groups', gk, gm.name, (p) => evalInGroup(p, gk), canEdit, local) : '<div class="empty">登入並取得本區排班權限後可從此處搜尋加入組員。</div>'}
        </aside>
      </div>
    </main>`;
  }

  function vSlot(sid) {
    const s = M.byId[sid]; if (!s) return vHome();
    if (s.groupKey) { location.replace('#/g/' + s.groupKey); return ''; }
    const area = s.area, canEdit = can(area, 'jz'), label = slotName(s);
    const helpAreas = jtHelpAreas(s), helpA = !canEdit && helpAreas.length ? helpAreas[0] : ''; // v22：補充模式（被請求的合作區）
    const jp = s.joint && !s.cancel ? jtProg(s) : null;
    const A = M.asg[sid].p.map((id) => M.pById[id]).filter(Boolean), inIds = new Set(A.map((p) => p.id));
    const need = E.slotNeed(M, s);
    const rows = A.map((p) => ({ p, r: rec('assign', sid, p.id), iss: personIssuesIn(p.id, [sid]) }))
      .sort((a, b) => (b.r && b.r.pre ? 1 : 0) - (a.r && a.r.pre ? 1 : 0) || cnt(b.iss).v - cnt(a.iss).v || cnt(b.iss).n - cnt(a.iss).n);
    const quiet = rows.filter((x) => !cnt(x.iss).v && !cnt(x.iss).n && !(x.r && x.r.pre)), loud = rows.filter((x) => !quiet.includes(x));
    const showQuiet = UI.showAll || quiet.length <= 6;
    const ed = present(area, 's/' + sid).filter((u) => !me() || u.uid !== me().uid);
    const slotOnly = slotIssuesOf(sid).filter((c) => c.pid == null && !c.accepted);
    const local = E.poolFor(M, s, false);
    const preList = rows.filter((x) => x.r && x.r.pre);
    const leadEdit = isLead(area) || (isAdmin() && !AREAS.includes(area));
    const cancelBox = s.cancel ? `<div class="card warnbox"><b>此日不需要（已取消）</b><div class="muted small">這一格已被取消，不列入任何檢查，也不能再排人。${A.length ? `目前還有 ${A.length} 位殘留人員，請移出。` : ''}</div>
      ${A.length && canEdit ? `<button class="btn sm bad-out" data-act="slot-clear-all" data-sid="${esc(sid)}">全部移出</button>` : ''}</div>` : '';

    return `${wsHeader('area', 'b3', area)}<main class="wide-main">
      <div class="page-head">
        <div>
          <div class="muted small"><a href="#/">工作區首頁</a> ／ <a href="#/a/${area}">${esc(area)} 排人</a> ／ 依日期勤務 (B4)</div>
          <div class="row-t"><h1>${esc(label)}</h1>${jtTag(s)}</div>
          <div class="muted small" style="margin-top:4px">${esc(s.loc || '')} · 需要 ${need} 人 · <b class="${slotGap(s, A.length, need) > 0 ? 't-bad' : 't-ok'}">已排 ${A.length}</b>${jp ? ` · 本區 ${jp.n}/${jp.need}・合計 <b class="${jp.tn < jp.tneed ? 't-bad' : 't-ok'}">${jp.tn}/${jp.tneed}</b>` : ''}</div>
        </div>
        <div class="acts">
          <a class="btn" href="#/a/${area}">← 回 ${esc(area)} 排人</a>
          <a class="btn blue-out" href="#/p/new?area=${area}&slot=${sid}">提出調整</a>
        </div>
      </div>
      <div class="split-grid">
        <div class="split-main">
          ${cancelBox}
          ${ed.length ? `<div class="edbox">${avatars(ed)}<span>${esc(ed.map((u) => u.name).join('、'))} 也在排這一格。加的人會立刻出現，不會互相蓋掉。</span></div>` : ''}
          ${preList.length ? `<div class="pre-banner"><div><b>預排 ${preList.length} 人：</b>${esc(preList.map((x) => x.p.n).join('、'))}（總召或調度台先排的）。必須由區長確認或重排。</div>
            ${leadEdit ? `<div class="act-bar2"><button class="btn pri" data-act="pre-all-ok" data-sid="${sid}" data-area="${area}" data-label="${esc(label)}">全部確認</button>
              <button class="btn pre-out" data-act="pre-all-rm" data-sid="${sid}" data-area="${area}" data-label="${esc(label)}">全部重排（移出）</button></div>` : ''}</div>` : ''}
          ${jtSlotBlock(s, canEdit, helpAreas)}
          ${holdBlock('s', sid, need, A.length)}
          ${slotRoleCardHtml(s, A, canEdit)}
          ${!canEdit ? `<div class="card muted">${me() ? (helpA ? `這一格由 ${esc(area)} 負責，您目前是以 ${esc(helpA)} 的身分補充，只能加入或移出自己補的人。` : s.joint ? `這是合作格，名單由各單位自己排；您不是 ${esc(area)} 的排班人員，只能瀏覽。` : '您不是這一區的排班人員，只能瀏覽。') : '登入並成為排班人員後才能調整。'}</div>` : ''}
          ${slotOnly.length ? `<div class="card">${issueLines(slotOnly, 4)}</div>` : ''}
          <section class="card members"><h2>已排人員</h2>
            ${loud.map((x) => memberRow(x.p, x.r, x.iss, 'assign', sid, area, label, canEdit || jtCanRemoveHelp(s, x.r), [sid])).join('')}
            ${showQuiet ? quiet.map((x) => memberRow(x.p, x.r, x.iss, 'assign', sid, area, label, canEdit || jtCanRemoveHelp(s, x.r), [sid])).join('') : `<button class="btn wide" data-act="more">其餘 ${quiet.length} 人沒有問題，點開看全部</button>`}
            ${!A.length ? '<div class="empty">還沒有排人</div>' : ''}</section>
          ${canEdit && !s.cancel ? `<div class="act-bar2">
            <button class="btn" data-act="slot-last-year" data-sid="${sid}">帶入去年名單</button>
            <button class="btn pri" data-act="slot-autofill" data-sid="${sid}">系統建議補滿</button>
          </div>
          ${undoStripHtml(area)}
          <div class="muted small">沒有網路時照常可以排，連上後自動同步；同一個人被兩邊同時改到時，兩邊都看得到提示。</div>` : ''}
        </div>
        <aside class="split-side inspector" aria-label="候選人搜尋">
          ${s.cancel ? '<div class="empty">這一格已取消，不能再排入人員。</div>' : helpA ? jtHelpFinder(s, helpA, inIds) : canEdit ? finder(area, inIds, 'assign', sid, label, (p) => evalSlotCand(p, s, inIds), canEdit, local) : '<div class="empty">登入並取得本區排班權限後可從此處搜尋排入人員。</div>'}
        </aside>
      </div>
    </main>`;
  }

  function renderApptHits(area) {
    const users = Object.entries(D().users || {}).filter(([uid, u]) => !((D().members || {})[area] || {})[uid] && UI.apptQ && (u.name || '').includes(UI.apptQ)).slice(0, 8);
    return users.map(([uid, u]) => `<div class="cand"><div><b>${esc(u.name)}</b> <span class="muted small">${esc(u.provider || '')}</span></div><div class="acts"><button class="btn sm pri" data-act="appoint" data-area="${area}" data-uid="${esc(uid)}" data-role="sched">指定</button>${isAdmin() ? `<button class="btn sm" data-act="appoint" data-area="${area}" data-uid="${esc(uid)}" data-role="lead">設為區長</button>` : ''}</div></div>`).join('') || (UI.apptQ ? '<div class="empty">找不到，請對方先登入一次</div>' : '');
  }

  /* ---------------- 畫面：B5 分工與送出 ---------------- */
  function vTeam(area) {
    apptArea = area;
    const S = areaStats(area), mems = Object.entries((D().members || {})[area] || {});
    const boss = isLead(area) || isAdmin();
    const [cls, lab] = ST_LABEL[S.status];
    const stepIdx = S.status === 'confirmed' ? 3 : S.status === 'submitted' ? 2 : 1;
    const flowHtml = `<ol class="flow-steps cols4" aria-label="本區進度">${['總召排區', '區內排人', '總召確認', '定版'].map((t, i) =>
      `<li class="flow-step ${i < stepIdx ? 'done' : i === stepIdx ? 'cur' : ''}"><div class="fs-t">${t}</div></li>`).join('')}</ol>`;

    const bindPends = Object.entries(D().users || {}).filter(([, u]) => u.bindStatus === 'pending' && u.bindArea === area);
    const bindPendHtml = boss && bindPends.length ? `<section class="card warnbox"><h2>待確認的姓名綁定（${bindPends.length}）</h2>
      ${bindPends.map(([uid, u]) => {
        const p = M.pById[+u.pid];
        const ap = (D().addedPeople || {})[u.pid];
        const note = (ap && ap.status === 'pending' ? '（新名冊申請）' : '') + (Object.entries(D().users || {}).some(([x, v]) => x !== uid && v && +v.pid === +u.pid && v.bindStatus === 'ok') ? '（此姓名已被其他帳號綁定）' : '');
        return `<div class="mem"><div class="mem-h"><b>${esc(u.name)}</b> <span class="muted small">申請綁定為「${esc(p ? p.n : (ap ? ap.n : u.pid))}」${esc(note)}</span>
          <div class="acts" style="margin-left:auto"><button class="btn sm pri" data-act="approve-bind" data-uid="${esc(uid)}" data-ok="1">同意</button><button class="btn sm" data-act="approve-bind" data-uid="${esc(uid)}" data-ok="0">不同意</button></div></div></div>`;
      }).join('')}</section>` : '';

    const row = ([uid, m]) => {
      const sc = m.scope ? KINDS.filter(([k]) => m.scope[k]).map(([, t]) => t).join('、') || '尚未勾選' : '全部可排';
      const on = present(area).some((u) => u.uid === uid);
      const scopeBox = boss && m.role !== 'lead' && m.status === 'ok' ? `<details><summary>指定只排哪些</summary><div class="grid2">${KINDS.map(([k, t]) => `<label class="ck"><input type="checkbox" data-act-change="scope" data-area="${area}" data-uid="${esc(uid)}" data-k="${k}" ${!m.scope || m.scope[k] ? 'checked' : ''}> ${t}</label>`).join('')}</div><div class="muted small">全部勾選＝全部可排。</div></details>` : '';
      return `<div class="mem"><div class="mem-h"><b>${esc(m.name)}</b>${tag('no', m.role === 'lead' ? '區長' : '排班人員')}${m.status === 'pending' ? tag('wn', '申請中') : ''}${on ? tag('ok', '作業中') : ''}
        ${boss && m.status === 'pending' ? `<button class="btn sm pri" data-act="approve" data-area="${area}" data-uid="${esc(uid)}">同意</button>` : ''}
        ${boss && m.role !== 'lead' ? `<button class="btn sm" data-act="unmember" data-area="${area}" data-uid="${esc(uid)}">${m.status === 'pending' ? '不同意' : '取消'}</button>` : ''}
        ${isAdmin() && m.role === 'lead' ? `<button class="btn sm" data-act="unmember" data-area="${area}" data-uid="${esc(uid)}">取消區長</button>` : ''}</div>
        <div class="muted small">${m.role === 'lead' ? '排班人員（預設）· 全部可排；可送出' : esc(sc)}${m.by ? ` · ${esc(m.by)} 指定` : ''}</div>${scopeBox}</div>`;
    };
    const appoint = boss ? `<section class="card"><h2>指定排班人員</h2><div class="muted small">對方要先登入過一次，才找得到。也可以請他在本區頁面按「申請成為排班人員」。</div>
      <label>找已登入的人<input id="apptQ" type="search" value="${esc(UI.apptQ)}" data-input="apptQ" placeholder="輸入姓名（至少一個字）"></label>
      <div id="appt">${renderApptHits(area)}</div></section>` : '';
    const logs = Object.entries(D().log || {}).filter(([, l]) => l.area === area).sort((a, b) => b[1].at - a[1].at).slice(0, UI.showAll ? 60 : 8);
    const submit = isLead(area)
      ? S.status === 'editing' || S.status === 'not_started' ? `<button class="btn pri big" data-act="submit" data-area="${area}">送出給總召確認</button>` : (S.status === 'confirmed' ? `<div class="muted small">總召已確認。要修改請聯絡總召退回。</div>` : `<button class="btn" data-act="unsubmit" data-area="${area}">收回，繼續排</button>`)
      : `<div class="muted small">只有區長能送出。</div>`;
    return `${wsHeader('area', 't', area)}<main class="wide-main">
      <div class="page-head">
        <div>
          <div class="muted small"><a href="#/">工作區首頁</a> ／ <a href="#/a/${area}">${esc(area)} 排人</a> ／ 分工與送出 (B5)</div>
          <div class="row-t"><h1>${esc(area)}　分工與送出</h1>${tag(cls, lab)}</div>
        </div>
        <div class="acts">
          <a class="btn" href="#/a/${area}">← 回 ${esc(area)} 排人</a>
          <a class="btn blue-out" href="#/b1/${area}">區長首頁 (B1)</a>
        </div>
      </div>
      ${flowHtml}
      <div class="split-grid">
        <div class="split-main">
          <div class="muted">一開始只有區長是排班人員。其他人要由區長或調度台指定後才能排。</div>
          ${bindPendHtml}
          <section class="card members"><div class="row-h"><h2>本區排班人員</h2>${isAdmin() ? `<a class="btn sm" href="#/sys">全堂帳號權限 →</a>` : ''}</div>${mems.map(row).join('') || '<div class="empty">還沒有排班人員。請調度台指定區長。</div>'}</section>
          ${appoint}
          <section class="card"><h2>最近的改動</h2>${logs.map(([id, l]) => `<div class="logrow"><span class="num small">${ago(l.at)}</span> <b>${esc(l.name)}</b> ${esc(l.msg)}${canUndo(l) ? ` <button class="link" data-act="undo" data-id="${esc(id)}">復原</button>` : l.undone ? ' <span class="muted small">已復原</span>' : ''}</div>`).join('') || '<div class="empty">還沒有改動</div>'}
            ${logs.length >= 8 && !UI.showAll ? `<button class="btn wide" data-act="more">看更多</button>` : ''}</section>
        </div>
        <aside class="split-side inspector" aria-label="送出確認">
          <section class="card sendbox"><h2>送出給總召前</h2>
            <div class="kv"><span>組別排好</span><b>${S.gDone}／${S.groups.length} 組</b></div>
            <div class="kv"><span>依日期排滿</span><b>${S.dDone}／${S.dated.length} 格</b></div>
            <div class="kv"><span>人數不足</span><b class="${S.short ? 't-bad' : ''}">${S.short}</b></div>
            <div class="kv"><span>同一天撞到別的排班</span><b class="${S.clash ? 't-bad' : ''}">${S.clash}</b></div>
            <div class="kv"><span>其他違規（間隔、次數上限等）</span><b class="${S.v - S.clash ? 't-warn' : ''}">${S.v - S.clash}</b></div>
            <div class="kv"><span>注意</span><b class="${S.n ? 't-warn' : ''}">${S.n}</b></div>
            <div class="kv"><span>預排待確認</span><b>${S.pre}</b></div>
            ${submit}<div class="muted small">沒排好也可以送，缺的人會列給總召協調。送出後還能改，改動會標記給總召看。</div></section>
          <section class="card"><h2>分工權限說明</h2>
            <div class="kv-row"><b>區長</b><span class="muted">可排全區全部項目、指定／撤銷排班人員、確認預排及送出給總召。</span></div>
            <div class="kv-row"><b>排班人員</b><span class="muted">依區長勾選範圍（廚務、服務、禮節、交通、輪值或人員狀態）協助排人。</span></div>
          </section>
        </aside>
      </div>
    </main>`;
  }

  /* ---------------- 畫面：A6 各區進度與跨區協調 ---------------- */
  function vReview() {
    if (!(D().meta || {}).seeded) return vHome();
    const rows = WORK_AREAS.map((a) => ({ a, S: areaStats(a) })).filter((x) => x.S.groups.length + x.S.dated.length);
    const unsubmitted = rows.filter((x) => x.S.status === 'editing' || x.S.status === 'not_started').map((x) => x.a);

    const tbl = `<div class="table-wrap"><div class="arow-table">
      <div class="arow-grid hd"><div>區</div><div>狀態</div><div>排好（組別＋依日期）</div><div>缺人</div><div>違規</div><div>注意</div><div>排班人員</div><div></div></div>
      ${rows.map(({ a, S }) => {
        const [cls, lab] = ST_LABEL[S.status], tot = S.groups.length + S.dated.length, done = S.gDone + S.dDone;
        const mem = Object.values((D().members || {})[a] || {}).filter((m) => m.status === 'ok');
        const on = present(a).length;
        const pct = tot ? Math.round(done / tot * 100) : 0;
        const actBtn = isAdmin() && S.status === 'submitted'
          ? `<button class="btn sm pri" data-act="confirm-area" data-area="${a}">確認</button><button class="btn sm" data-act="return-area" data-area="${a}">退回</button>`
          : (S.status === 'not_started' ? `<a class="btn sm" href="#/t/${a}">指定排班人員</a>` : `<a class="btn sm" href="#/a/${a}">查看</a>`);
        return `<div class="arow-grid">
          <div><a href="#/a/${a}" class="c-${a}" style="text-decoration:none"><b>${a}</b></a></div>
          <div>${tag(cls, lab)}${S.after ? `<div>${tag('pl', `送出後變更 ${S.after}`)}</div>` : ''}</div>
          <div style="display:grid;grid-template-columns:1fr 56px;gap:8px;align-items:center"><div class="bar"><div style="width:${pct}%"></div></div><span class="num small">${done}／${tot}</span></div>
          <div class="num ${S.short ? 't-bad' : ''}">${S.short}</div>
          <div class="num ${S.v ? 't-bad' : ''}">${S.v}</div>
          <div class="num ${S.n ? 't-warn' : ''}">${S.n}</div>
          <div class="muted small">${mem.length ? mem.length + ' 人' : '尚未指定'}${on ? ` · ${on} 人作業中` : ''}${S.pre ? ` · 預排 ${S.pre}` : ''}</div>
          <div class="acts">${actBtn}<a class="btn sm" href="#/b1/${a}">首頁</a></div>
        </div>`;
      }).join('')}
    </div></div>`;

    // 各區負擔：協調換區、支援請求時的說明依據（與 A2 年度總表同一套算法）
    const TC = window.TDConsole;
    let loadHtml = '';
    if (TC && TC.renderAreaLoad) {
      const cctx = consoleCtx();
      const L = E.areaLoad(M);
      loadHtml = `<section class="card load-card">
        <div class="row-h"><h2 style="margin:0">各區負擔（協調參考）</h2><a class="btn sm" href="#/a2">到年度總表看分類次數</a></div>
        ${TC.renderAreaLoad(cctx, { L, compact: true })}
        <div class="small muted">${TC.loadNoteHtml(L)}</div>
      </section>`;
    }
    const coord = Object.entries(D().coord || {}).sort((a, b) => b[1].at - a[1].at).filter(([, c]) => c.st !== 'done');
    const crossList = ISS.filter(isClash);
    const shortSubmitted = rows.filter((x) => x.S.status === 'submitted' && x.S.short > 0);
    const afterChanges = rows.filter((x) => x.S.after > 0);
    const crossP3 = ISS.filter((c) => !c.accepted && c.rule === 'P3' && c.lvl === '違規' && c.slots.length >= 2 && (M.byId[c.slots[0]] && M.byId[c.slots[1]] && M.byId[c.slots[0]].area !== M.byId[c.slots[1]].area));
    const acceptedAcks = Object.entries(normAcks()).filter(([, a]) => a.st === '接受例外');
    const issByKey = new Map(ISS.map((c) => [c.key, c]));

    // #15：所屬區不在六區的綁定申請（天達、金門、青年班…）沒有區長，由總召在這裡確認
    const orphanBinds = isAdmin() ? Object.entries(D().users || {}).filter(([, u]) => u && u.bindStatus === 'pending' && !AREAS.includes(u.bindArea)) : [];
    const orphanHtml = orphanBinds.length ? `<section class="card warnbox"><h2>待確認的姓名綁定（無區長的單位，${orphanBinds.length}）</h2>
      ${orphanBinds.map(([uid, u]) => { const p0 = M.pById[+u.pid], ap = (D().addedPeople || {})[u.pid];
        return `<div class="mem"><div class="mem-h"><b>${esc(u.name)}</b> <span class="muted small">申請綁定為「${esc(p0 ? p0.n : (ap ? ap.n : u.pid))}」· ${esc(u.bindArea || '')}</span>
        <div class="acts" style="margin-left:auto"><button class="btn sm pri" data-act="approve-bind" data-uid="${esc(uid)}" data-ok="1">同意</button><button class="btn sm" data-act="approve-bind" data-uid="${esc(uid)}" data-ok="0">不同意</button></div></div></div>`; }).join('')}</section>` : '';
    const flowHtml = `<ol class="flow-steps" aria-label="年度排班分工">
      <li class="flow-step"><div class="fs-d">總召、人資</div><div class="fs-t">1. 排到區並鎖定</div><div class="fs-d">哪一區、哪一天、哪一組</div></li>
      <li class="flow-step done"><div class="fs-d">各區</div><div class="fs-t">2. 區內排人</div><div class="fs-d">一開始只有區長能排；區長或調度台可再指定</div></li>
      <li class="flow-step done"><div class="fs-d">總召、人資</div><div class="fs-t">3. 檢查衝突與協調</div><div class="fs-d">跨區衝突、人數不足、需要借調</div></li>
      <li class="flow-step"><div class="fs-d">總召</div><div class="fs-t">4. 定版</div><div class="fs-d">全部的區確認後鎖版、匯出手冊</div></li>
    </ol>`;

    const remindBox = UI.a6RemindOpen ? `<section class="card warnbox">
      <div class="row-h"><h2>提醒還沒送出的區</h2><button class="btn sm" data-act="toggle-a6-remind">關閉</button></div>
      <div class="muted small">目前尚未送出：<b>${unsubmitted.length ? unsubmitted.join('、') : '全部皆已送出'}</b></div>
      ${unsubmitted.length ? `<button class="btn sm pri" data-act="copy-remind" data-text="${esc(`【天達堂 116 排班提醒】請 ${unsubmitted.join('、')} 區長完成本區排人後，於「分工與送出」點擊送出給總召確認。`)}">複製提醒訊息（可貼 LINE 群組）</button>` : ''}
    </section>` : '';

    const pickAreaBox = UI.a6PickAreaOpen ? `<section class="card">
      <div class="row-h"><h2>前往指定各區排班人員</h2><button class="btn sm" data-act="toggle-a6-pick">關閉</button></div>
      <div class="chips">${WORK_AREAS.map((a) => `<a class="btn sm" href="#/t/${a}">${a}</a>`).join('')}</div>
    </section>` : '';

    return `${wsHeader('A', 'review')}<main class="wide-main">
      <div class="page-head">
        <div><h1>各區排人進度，以及需要協調的事</h1><p class="muted" style="margin:4px 0 0">人由各區自己排。這裡看各區排到哪裡，並處理只有跨區才看得出來的衝突。</p></div>
        <div class="acts">
          <a class="btn" href="#/sys">帳號與權限管理</a>
          <button class="btn" data-act="toggle-a6-pick">指定各區排班人員</button>
          <button class="btn" data-act="toggle-a6-remind">提醒還沒送出的區</button>
          <a class="btn pri" href="#/p">前往提案試算</a>
        </div>
      </div>
      ${pickAreaBox}${remindBox}${orphanHtml}${flowHtml}${tbl}
      ${loadHtml}
      <div class="split-grid">
        <div class="split-main">
          <section class="card">
            <div class="row-h"><h2>需要總召協調</h2><span class="muted small">各區排的當下就看得到對方排的內容；這裡列的是還沒談定的</span></div>
            ${coord.map(([id, c]) => `<div class="coord-item">
              <div>${tag('bad', '區請協調')} <b class="c-${esc(c.area)}">${esc(c.area)}</b> <span class="muted small">${esc(c.name)} · ${ago(c.at)}</span>
                <div><b>${esc(c.label)}</b>：${esc(c.msg)}</div></div>
              <div class="muted small">${+c.pid ? `<button class="link" data-act="person" data-pid="${+c.pid}">看 ${esc((M.pById[+c.pid] || {}).n || '')} 全年排班</button>` : ''}</div>
              <div class="acts">${isAdmin() ? `<button class="btn sm pri" data-act="coord-done" data-id="${esc(id)}">標為已處理</button>` : ''}</div>
            </div>`).join('')}
            ${crossList.slice(0, UI.showAll ? 200 : 8).map((c) => `<div class="coord-item">
              <div>${tag('bad', '同一人在兩份名單')}<div style="font-weight:700;margin-top:4px">${esc(c.msg)}</div>
                <div>${c.slots.map((sid) => { const s = M.byId[sid]; return s ? `<a class="small" href="${s.groupKey ? '#/g/' + s.groupKey : '#/s/' + sid}">${esc(s.area)} ${esc(s.groupKey ? gmOf(s.groupKey).name : s.cat)}</a>` : ''; }).join(' · ')}</div></div>
              <div class="muted small">${c.pid ? `<button class="link" data-act="person" data-pid="${+c.pid}">看全年排班</button>` : ''}</div>
              <div class="acts">${isAdmin() ? `<button class="btn sm" data-act="ack-issue" data-key="${esc(c.key)}">接受為例外</button>` : ''}</div>
            </div>`).join('')}
            ${shortSubmitted.map(({ a, S }) => `<div class="coord-item">
              <div>${tag('bad', '人數不足')}<div style="font-weight:700;margin-top:4px">${a} 送出時尚有 ${S.short} 格缺人</div><div class="muted small">已送出但缺額，建議向人均較低區域發支援請求</div></div>
              <div class="muted small">相關：${a}</div>
              <div class="acts">${isAdmin() ? `<a class="btn sm pri" href="#/p/new?area=${a}&type=合併支援">發支援請求</a>` : ''}</div>
            </div>`).join('')}
            ${crossP3.slice(0, 6).map((c) => `<div class="coord-item">
              <div>${tag('wn', '跨名單七天內重複')}<div style="font-weight:700;margin-top:4px">${esc(c.msg)}</div></div>
              <div class="muted small">${esc(c.slots.map((sid) => M.byId[sid] ? M.byId[sid].area : '').join('、'))}</div>
              <div class="acts">${c.pid ? `<button class="btn sm" data-act="person" data-pid="${+c.pid}">逐筆檢視</button>` : ''}${isAdmin() ? `<button class="btn sm" data-act="ack-issue" data-key="${esc(c.key)}">接受為例外</button>` : ''}</div>
            </div>`).join('')}
            ${afterChanges.map(({ a, S }) => `<div class="coord-item">
              <div>${tag('pl', '送出後變更')}<div style="font-weight:700;margin-top:4px">${a} 送出後又更動 ${S.after} 筆</div><div class="muted small">違規 ${S.v} · 注意 ${S.n}</div></div>
              <div class="muted small">相關：${a}</div>
              <div class="acts">${isAdmin() ? `<button class="btn sm pri" data-act="clear-after" data-area="${a}">標為已看</button>` : ''}</div>
            </div>`).join('')}
            ${!coord.length && !crossList.length && !shortSubmitted.length && !afterChanges.length && !crossP3.length ? '<div class="empty">目前沒有需要協調的事項</div>' : ''}
            ${crossList.length > 8 && !UI.showAll ? `<button class="btn wide" data-act="more">顯示全部碰撞（${crossList.length}）</button>` : ''}
            ${acceptedAcks.length ? `<details><summary>已接受為例外（${acceptedAcks.length}）</summary>
              ${acceptedAcks.map(([k, v]) => `<div class="logrow">${esc(issByKey.has(k) ? issByKey.get(k).msg : '（此問題目前已不存在）')} · ${esc(v.by || '')} ${isAdmin() ? `<button class="link" data-act="unack-issue" data-key="${esc(k)}">撤銷例外</button>` : ''}</div>`).join('')}</details>` : ''}
          </section>
        </div>
        <aside class="split-side">
          ${isAdmin() ? `<section class="card"><h2>姓名綁定審核方式 (M8)</h2>
            <div class="muted small">目前：<b>${autoApproveBind() ? '測試期，綁定立即生效' : '正式審核，需區長或小組長確認'}</b>${typeof (D().config || {}).autoApproveBind === 'boolean' ? '' : '（資料庫尚未設定，暫用 config.js 預設）'}</div>
            <button class="btn sm" data-act="toggle-auto-bind">${autoApproveBind() ? '改為正式審核' : '改為測試期立即生效'}</button></section>` : ''}
          <section class="card"><h2>檢查在哪裡出現</h2>
            <div class="kv-row"><b>區內規則</b><span class="muted">人數、個人上限、平日天數、暫停與不方便的月份：各區排的當下就看得到</span></div>
            <div class="kv-row"><b>跨區、跨名單</b><span class="muted">同一人在兩份名單、不同地點兼職、跨名單間隔：兩邊直接看得到對方內容，談不攏再請總召協調</span></div>
            <div class="kv-row"><b>預排</b><span class="muted">總召或調度台可以先預排人；必須由區長確認或重排</span></div>
            <div class="kv-row"><b>區層級</b><span class="muted">同日同區多項、相鄰場次同區、各區次數：由總召以提案處理</span></div>
            <div class="kv-row"><b>搭檔加分</b><span class="muted">只影響候選人排序，不顯示分數</span></div>
          </section>
          <section class="card"><h2>多人同時作業的規則</h2>
            <ul style="margin:0;padding-left:18px;font-size:14px;display:flex;flex-direction:column;gap:6px">
              <li>以「一個人加入一組」或「一個人排進一天」為單位存檔，不會互相蓋掉</li>
              <li>有組別的勤務只能改組員，全年每一場一起變</li>
              <li>同一個人被兩邊同時排到衝突的格，會立即顯示對方內容並可請總召協調</li>
              <li>每筆改動記下誰、何時，可以單筆復原</li>
              <li>離線先存本機，連線後自動補送；送出後仍可改並標記給總召</li>
            </ul>
          </section>
        </aside>
      </div>
    </main>`;
  }

  /* ---------------- 畫面：B1 區長首頁 ---------------- */
  function vAreaLead(area) {
    if (!AREAS.includes(area)) area = defaultArea();
    if (!(D().meta || {}).seeded) return vHome();
    const am = areaMetrics(area);
    const ranks = allAreaLoadRank();
    const myRank = ranks.findIndex((x) => x.area === area) + 1;
    const maxAvg = Math.max(1, ...ranks.map((x) => x.avg));

    // KPI 6 張
    const kpis = [
      { l: '人均次數', v: am.avgLoad.toFixed(1), s: `六區第 ${myRank} 高（共 ${am.peopleCnt} 人）` },
      { l: '環境＋服務', v: am.envSrvCnt, s: am.srvGrps.length ? am.srvGrps.join('、') + ' 輪替' : '—' },
      { l: '禮節', v: am.ljCnt, s: am.ljGrps.length ? am.ljGrps.join('、') : '—' },
      { l: '洗碗', v: am.washCnt, s: '依日期排人' },
      { l: '忠恕假日', v: am.jzHol.length, s: am.jzHol.slice(0, 3).map((s) => E.fmtD(s.d)).join('、') || '無' },
      { l: '忠恕平日', v: am.jzWd.length, s: am.jzWd.length ? '需要請假' : '無' }
    ];

    // 提醒事項（需要區長處理）
    const asks = [];
    // 1) 本區區級違規（如 12/11 明德班、2/27 內湖）
    const areaViols = ISS.filter((c) => !c.accepted && c.scope === '區' && c.lvl === '違規' && c.area === area);
    for (const c of areaViols) {
      const relProp = propList().find((p) => p.status !== 'resolved' && Array.isArray(p.slotIds) && c.slots.some((sid) => p.slotIds.includes(sid)));
      asks.push({
        cls: 'bad', tag: '同日衝突', t: c.msg, d: relProp ? `已有提案 ${relProp.id}：${relProp.title}` : '建議透過「提出調整」試算換區或換日方案。',
        acts: relProp ? `<a class="btn sm blue-out" href="#/p/${encodeURIComponent(relProp.id)}">處理提案 ${esc(relProp.id)}</a>` : `<a class="btn sm blue-out" href="#/p/new?area=${area}&slot=${c.slots[0] || ''}&type=換區">提出調整</a>`
      });
    }
    // 2) 本區依日期勤務缺額且人力緊繃
    const S = areaStats(area);
    for (const x of S.dated.filter((d) => d.gap > 0)) {
      const freeCnt = E.poolFor(M, x.s, false).filter((p) => !M.asg[x.s.id].p.includes(p.id) && !evalInSlot(p, x.s).hard.length).length;
      if (freeCnt < x.gap || x.need >= 15) {
        asks.push({
          cls: 'wn', tag: '人數', t: `${slotName(x.s)} 需 ${x.need} 人，目前 ${x.n} 人`,
          d: `本區無違規可補約 ${freeCnt} 人。`,
          acts: `<a class="btn sm blue-out" href="#/p/new?area=${area}&slot=${x.s.id}&type=合併支援">請求支援</a><a class="btn sm" href="#/s/${x.s.id}">我來補名單</a>`
        });
      }
    }
    // 3) 預排待確認（組別與依日期都要列，#10）
    for (const g of S.groups) for (const [pid, rec] of pidRecs((D().groups || {})[g.gm.id])) {
      if (rec.pre) {
        const p = M.pById[+pid];
        asks.push({
          cls: 'pre', tag: '預排', t: `調度台預排 ${p ? p.n : +pid}，等區長確認`, d: `${g.gm.name}。只有區長能確認或重排。`,
          acts: isLead(area) ? `<button class="btn sm pri" data-act="pre-ok" data-kind="groups" data-key="${esc(g.gm.id)}" data-pid="${+pid}" data-area="${area}" data-label="${esc(g.gm.name)}">確認</button>
            <button class="btn sm" data-act="rm" data-kind="groups" data-key="${esc(g.gm.id)}" data-pid="${+pid}" data-area="${area}" data-label="${esc(g.gm.name)}">重排</button>` : `<a class="btn sm" href="#/g/${esc(g.gm.id)}">查看</a>`
        });
      }
    }
    for (const x of S.dated) for (const [pid, rec] of pidRecs((D().assign || {})[x.s.id])) {
      if (rec.pre) {
        const p = M.pById[+pid];
        asks.push({
          cls: 'pre', tag: '預排', t: `調度台預排 ${p ? p.n : +pid}，等區長確認`, d: `${slotName(x.s)}。只有區長能確認或重排。`,
          acts: isLead(area) ? `<button class="btn sm pri" data-act="pre-ok" data-kind="assign" data-key="${esc(x.s.id)}" data-pid="${+pid}" data-area="${esc(area)}" data-label="${esc(slotName(x.s))}">確認</button>
            <button class="btn sm" data-act="rm" data-kind="assign" data-key="${esc(x.s.id)}" data-pid="${+pid}" data-area="${esc(area)}" data-label="${esc(slotName(x.s))}">重排</button>` : `<a class="btn sm" href="#/s/${x.s.id}">查看</a>`
        });
      }
    }
    // v22 合作區請本區補充（放最前面）
    asks.unshift(...jtPending(area).map(({ r, s: s0 }) => {
      const got = jtHelpedCount(s0.id, area);
      return { cls: 'pl', tag: '合作補充', t: `${r.from} 請你們補 ${r.n} 人：${slotName(s0)}${got ? `（已補 ${got} 人）` : ''}`, d: r.msg ? `備註：${r.msg}` : '進入對方這一格，以補充模式加入本區人員。', acts: `<a class="btn sm blue-out" href="#/s/${esc(s0.id)}">去補人</a>` };
    }));
    // 4) 帶隊與儲備廚師提名提醒
    const nom = (D().nominations || {})[area] || {};
    if (!nom.updatedAt) {
      asks.push({
        cls: 'pl', tag: '提名', t: '小組長與儲備廚師提名', d: '每區儲備廚師建議 4 位；帶隊小組長請填一年可帶場次。',
        acts: `<button class="btn sm blue-out" data-act="open-nom">開始填寫</button>`
      });
    }

    // 本區全年任務表
    const taskSlots = am.aSlots.filter((s) => UI.b1ShowCook || !E.isCookSlot(s));
    const taskRows = taskSlots.map((s) => {
      const a = M.asg[s.id].p.length, need = E.slotNeed(M, s);
      const hd = E.holdOf(s), gap = E.holdGap(hd, a, need); // v23
      const si = slotIssuesOf(s.id).filter((c) => !c.accepted && c.rule !== 'P11');
      const hasViol = si.some((c) => c.lvl === '違規') || areaViols.some((c) => c.slots.includes(s.id));
      const hasWarn = si.some((c) => c.lvl === '注意');
      const props = slotProps[s.id] || [];
      let tCls = 'no', tLab = '待排', tNote = s.src || '';
      if (props.length) { tCls = 'bad'; tLab = '提案中'; tNote = props[0].id; }
      else if (hasViol) { tCls = 'bad'; tLab = '同日衝突'; tNote = (si[0] || areaViols[0]).msg; }
      else if (s.lock && a >= need) { tCls = 'pre'; tLab = '已鎖定'; }
      else if (a >= need && !hasWarn) { tCls = 'ok'; tLab = '通過'; }
      else if (hd && !gap) { tCls = 'hold'; tLab = E.holdLabel(hd); }
      else if (gap > 0 && a > 0) { tCls = 'wn'; tLab = `缺 ${gap}`; if (hd) tNote = E.holdLabel(hd); }
      else if (hasWarn) { tCls = 'wn'; tLab = '注意'; tNote = si[0].msg; }
      else if (s.lock) { tCls = 'pre'; tLab = '已鎖定'; }
      return `<div class="task-grid">
        <div class="num small">${esc(dLabel(s))}</div>
        <div><a href="${s.groupKey ? '#/g/' + s.groupKey : '#/s/' + s.id}" style="text-decoration:none;font-weight:700">${esc(s.label || s.cat)}</a> <span class="muted small">${esc(s.cat)}</span>${jtTag(s)}</div>
        <div class="num small ${gap > 0 ? 't-bad' : ''}">${a}／${need}</div>
        <div>${tag(tCls, tLab)} <span class="muted small">${esc(tNote)}</span></div>
        <div><a class="link" href="#/p/new?area=${area}&slot=${s.id}">調整</a></div>
      </div>`;
    }).join('');

    // 相關提案
    const relProps = propList().filter((p) => p.area === area || (p.targetAreas || []).includes(area) || p.area === '總召')
      .sort((a, b) => (a.status === 'resolved' ? 1 : 0) - (b.status === 'resolved' ? 1 : 0) || b.at - a.at);

    // 提名互動面板
    const areaCands = M.people.filter((p) => p.a === area && !p.off);
    const leadCands = areaCands.filter((p) => /小組長|組長/.test((p.lead || '') + (p.zr || '')) || p.n115 >= 5);
    const nomBox = UI.b1NomOpen ? `<section class="card warnbox" style="margin-top:8px">
      <div class="row-h"><h3>提名帶隊人與儲備廚師（${area}）</h3><button class="btn sm" data-act="close-nom">收合</button></div>
      <label>推薦小組長／帶隊人（可用逗號分隔姓名及可帶場次）<textarea id="nomLeads" rows="2" placeholder="例：王特蓮(6次)、林萬鶴(4次)">${esc(nom.leads || '')}</textarea></label>
      <div class="muted small">本區資深可帶隊參考：${esc(leadCands.slice(0, 6).map((p) => p.n).join('、'))}</div>
      <label>推薦儲備廚師（建議 4 位）<input id="nomCooks" type="text" value="${esc(nom.cooks || '')}" placeholder="輸入姓名，以頓號或空白分隔"></label>
      <button class="btn pri" data-act="save-nom" data-area="${area}">儲存提名</button>
    </section>` : '';

    return `${wsHeader('B', 'b1', area)}<main class="wide-main">
      <div class="page-head">
        <div>
          <div class="c-${area}" style="font-size:13px;font-weight:700">${area}區 · 區長首頁 ${anncVerLabel()}</div>
          <h1>本區 116 年的任務與待回覆事項</h1>
          <p class="muted" style="margin:4px 0 0">這裡只列 ${area} 的資料。要調整請用「提出調整」，系統會先算出對其他區的影響。</p>
        </div>
        <div class="acts" style="align-items:flex-end">
          <label style="font-size:12px">切換區<select data-act-change="b1-area">${AREAS.map((a) => `<option ${a === area ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
          <a class="btn blue-out" href="#/a/${area}">排本區的人</a>
          <a class="btn blue" href="#/p/new?area=${area}">提出調整</a>
        </div>
      </div>

      <div class="kpi-grid">${kpis.map((k) => `<div class="kpi-card"><div class="kpi-l">${k.l}</div><div class="kpi-v">${k.v}</div><div class="kpi-s">${esc(k.s)}</div></div>`).join('')}</div>

      <div class="split-grid">
        <div class="split-main">
          ${anncCardHtml(area)}
          <section class="card">
            <div class="row-h"><h2>提醒事項：需要區長處理</h2><span class="muted small">共 ${asks.length} 項</span></div>
            ${asks.map((a) => `<div class="coord-item"><div>${tag(a.cls, a.tag)}<div style="font-weight:700;margin-top:4px">${esc(a.t)}</div><div class="muted small">${esc(a.d)}</div></div>
              <div class="acts">${a.acts}</div></div>`).join('') || '<div class="empty">目前沒有待處理提醒</div>'}
          </section>

          <div class="table-wrap"><div class="task-table">
            <div class="table-head-pad"><h2>本區全年任務（${taskSlots.length} 場）</h2>
              <label class="ck"><input type="checkbox" data-act-change="b1-cook" ${UI.b1ShowCook ? 'checked' : ''}> 含廚務組場次</label></div>
            <div class="task-grid hd"><div>日期</div><div>任務</div><div>人數</div><div>狀況</div><div></div></div>
            ${taskRows || '<div class="empty">本區沒有任務</div>'}
          </div></div>
        </div>

        <aside class="split-side">
          <section class="card"><h2>各區人均次數（估計）</h2>
            ${ranks.map((r) => `<div class="load-row"><b class="c-${r.area}">${r.area}</b>
              <div class="load-bar"><div style="width:${Math.round(r.avg / maxAvg * 100)}%;background:currentColor" class="c-${r.area}"></div></div>
              <span class="num small" style="text-align:right">${r.avg.toFixed(1)}</span></div>`).join('')}
            <div class="muted small">基隆人數少、只排平日，人均最高。松山沒有廚務組，多分擔非廚務項目。</div>
          </section>

          <section class="card"><h2>和本區有關的提案</h2>
            ${relProps.map((p) => {
              const stTag = p.status === 'resolved' ? tag('ok', '已決議') : p.status === 'waiting' ? tag('wn', '等待回覆') : tag('pl', '討論中');
              return `<a class="mem" style="text-decoration:none;color:inherit" href="#/p/${encodeURIComponent(p.id)}">
                <div class="row-h"><b>${esc(p.id)} ${esc(p.title)}</b>${stTag}</div>
                <div class="muted small">${esc(p.byName)}提出 · ${esc(p.type)}</div></a>`;
            }).join('') || '<div class="empty">目前沒有相關提案</div>'}
          </section>

          <section class="card"><h2>帶隊人力</h2>
            <div class="muted small">115 年 ${area} 平均每人服務 ${am.avg115.toFixed(1)} 次 · 目前可帶隊共 ${am.leaders} 位。</div>
            <div class="kv"><span>主廚／大廚</span><b class="num">${am.heads} 位主廚</b></div>
            <div class="kv"><span>小組長提名</span><b class="${nom.leads ? 't-ok' : 't-warn'}">${nom.leads ? esc(nom.leads) : '尚未填寫'}</b></div>
            <div class="kv"><span>儲備廚師提名</span><b class="${nom.cooks ? 't-ok' : 't-warn'}">${nom.cooks ? esc(nom.cooks) : '尚未填寫'}</b></div>
            <button class="btn blue-out" data-act="open-nom">提名帶隊人與儲備廚師</button>
            ${nomBox}
          </section>
        </aside>
      </div>
    </main>`;
  }

  /* ---------------- 畫面：B2 調整提案與影響試算 ---------------- */
  function vProposal(arg) {
    if (!(D().meta || {}).seeded) return vHome();
    const allProps = propList().sort((a, b) => (a.status === 'resolved' ? 1 : 0) - (b.status === 'resolved' ? 1 : 0) || b.at - a.at);
    const [rawId, qs] = (arg || '').split('?');
    const qParams = new URLSearchParams(qs || '');

    // 新增提案表單
    if (rawId === 'new') {
      // 網址參數不可信：只接受已知的區、格、類型（X-02 反射式注入）
      const defArea = WORK_AREAS.includes(qParams.get('area')) ? qParams.get('area') : defaultArea();
      const defSlot = RE_SID.test(qParams.get('slot') || '') ? qParams.get('slot') : '';
      const defType = PROPOSAL_TYPES.some(([t]) => t === qParams.get('type')) ? qParams.get('type') : '換區';
      const sObj = defSlot ? M.byId[defSlot] : null;
      const slotOpts = defArea
        ? M.slots.filter((s) => !s.cancel && s.area === defArea).concat(M.slots.filter((s) => !s.cancel && s.area !== defArea))
        : M.slots.filter((s) => !s.cancel);
      const defTitle = sObj ? `${slotName(sObj)}：${defArea} 調整` : '';
      return `${wsHeader('P', 'b2', defArea)}<main class="wide-main">
        <div class="page-head"><div><div class="muted small"><a href="#/b1/${defArea}">本區首頁</a> ／ 新增提案</div><h1>提出調整提案</h1></div>
          <a class="btn" href="#/p">← 回提案列表</a></div>
        <section class="card" style="max-width:720px">
          <div class="grid2">
            <label>提案類型<select id="npType">${PROPOSAL_TYPES.map(([t]) => `<option ${t === defType ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
            <label>目標勤務格<select id="npSlot"><option value="">（不指定單一格／通案）</option>${slotOpts.map((s) => `<option value="${s.id}" ${s.id === defSlot ? 'selected' : ''}>${esc(dLabel(s))}${esc(s.area)} · ${esc(s.cat)}</option>`).join('')}</select></label>
          </div>
          <label>提案標題<input id="npTitle" type="text" value="${esc(defTitle)}" placeholder="例：12/11 冬季大典前晚改由新莊負責"></label>
          <label>原因說明<textarea id="npReason" placeholder="說明為何需要調整，系統會自動產生甲乙方案並試算影響"></textarea></label>
          <div class="grid2">
            <label>方案甲承接區（換區／認領用）<select id="npTargetArea"><option value="">未指定</option>${WORK_AREAS.map((a) => `<option>${a}</option>`).join('')}</select></label>
            <label>方案甲新日期（換日用）<input id="npNewDate" type="date"></label>
          </div>
          <label>方案甲新需求人數（調整人數用）<input id="npNewNeed" type="number" min="1" max="50" placeholder="例：22"></label>
          <button class="btn blue big" data-act="create-prop" data-area="${defArea}">建立提案並執行影響試算</button>
        </section>
      </main>`;
    }

    if (rawId && !propById(rawId)) {
      return `${wsHeader('P', 'b2', defaultArea())}<main class="wide-main"><div class="page-head"><div><h1>找不到提案</h1><p class="muted">沒有編號為「${esc(rawId)}」的提案，可能已被刪除或網址有誤。</p></div></div>
        <div class="acts"><a class="btn pri" href="#/p">回提案列表</a><a class="btn" href="#/p/new">＋ 提出新調整</a></div></main>`;
    }
    const pr = propById(rawId) || propById('D10') || allProps[0];
    if (!pr) return `${wsHeader('P', 'b2')}<main class="wide-main"><div class="empty">目前沒有提案，請按「提出新調整」。</div><a class="btn pri" href="#/p/new">＋ 提出新調整</a></main>`;

    const curStep = pr.step || (pr.status === 'resolved' ? 6 : 3);
    const steps = ['提出', '影響試算', '相關區回覆', '籌備會決議', '套用到總表', '通知與紀錄'];
    const flowHtml = `<ol class="flow-steps" aria-label="提案進度">${steps.map((t, i) => {
      const idx = i + 1;
      const cls = idx < curStep ? 'blue-done' : idx === curStep ? 'blue-cur' : '';
      return `<li class="flow-step ${cls}"><div class="fs-d">${idx}</div><div class="fs-t">${t}</div></li>`;
    }).join('')}</ol>`;

    const opts = pr.options || [];
    const sims = opts.map((o) => ({ o, sim: simulateProposalOption(pr, o) }));
    const colStyle = `grid-template-columns: 1.1fr ${opts.map(() => '1fr').join(' ')}`;

    const cmpRows = [
      { k: '同日衝突', vals: sims.map((x) => ({ t: `${x.sim.baseConflicts} 處 → ${x.sim.nextConflicts} 處`, c: x.sim.nextConflicts < x.sim.baseConflicts ? 't-ok' : 't-bad' })) },
      { k: '新增違規', vals: sims.map((x) => ({ t: x.sim.addedViols.length ? x.sim.addedViols.map((v) => v.msg).slice(0, 2).join('；') : '無', c: x.sim.addedViols.length ? 't-bad' : '' })) },
      { k: '新增注意', vals: sims.map((x) => ({ t: x.sim.addedNotices.length ? `＋${x.sim.addedNotices.length} 則` : '無', c: x.sim.addedNotices.length ? 't-warn' : '' })) },
      { k: '各區場次變化', vals: sims.map((x) => ({ t: x.sim.areaDiffs.length ? x.sim.areaDiffs.map((d) => `${d.area} ${d.diff > 0 ? '＋' + d.diff : d.diff}`).join('、') : '不變', c: '' })) },
      { k: '各區負擔（人均需求）', vals: sims.map((x) => {
        const L = x.sim.loadDiffs || [];
        const f = (n) => (n == null ? '—' : n.toFixed(2));
        const n1 = (n) => (Number.isInteger(n) ? n : n.toFixed(1));
        const hw = (d) => [d.hol0 !== d.hol2 ? `假日 ${n1(d.hol0)}→${n1(d.hol2)}` : '', d.wk0 !== d.wk2 ? `平日 ${n1(d.wk0)}→${n1(d.wk2)}` : ''].filter(Boolean).join('、');
        const t = L.length ? L.map((d) => (d.perCap0 != null && d.perCap0 !== d.perCap2
          ? `${d.area} ${f(d.perCap0)}→${f(d.perCap2)}（比 ${f(d.ratio0)}→${f(d.ratio2)}）`
          : `${d.area} ${hw(d) || '不變'}`)).join('；') : '不變';
        return { t, c: L.some((d) => d.ratio2 != null && d.ratio2 >= 1.25 && d.ratio2 > d.ratio0) ? 't-warn' : '' };
      }) },
      { k: '受影響的人', vals: sims.map((x) => ({ t: x.sim.peopleText, c: '' })) },
      { k: '外部已定案', vals: sims.map((x) => ({ t: x.sim.lockedText, c: x.sim.lockedText.includes('解除') ? 't-warn' : '' })) },
      { k: '需要誰同意', vals: sims.map((x) => ({ t: x.sim.needReplyText, c: '' })) }
    ];

    const bestIdx = sims.reduce((best, cur, idx) => (cur.sim.nextConflicts - cur.sim.baseConflicts + cur.sim.addedViols.length < sims[best].sim.nextConflicts - sims[best].sim.baseConflicts + sims[best].sim.addedViols.length ? idx : best), 0);
    const stBadge = pr.status === 'resolved' ? tag('ok', `已決議（${pr.chosen || ''}）`) : tag('wn', pr.status === 'waiting' ? '等待回覆' : '討論中');

    // 新增做法表單
    const addOptForm = UI.pAddOptOpen ? `<section class="card warnbox" style="margin-top:10px">
      <div class="row-h"><h3>新增比較做法</h3><button class="btn sm" data-act="toggle-add-opt">收合</button></div>
      <label>做法名稱<input id="optLabel" type="text" placeholder="例：改由三重承接"></label>
      <div class="grid2">
        <label>目標勤務格<select id="optSlot">${(pr.slotIds || []).map((id) => M.byId[id]).filter(Boolean).concat(M.slots.filter((s) => !s.cancel).slice(0, 40)).map((s) => `<option value="${s.id}">${esc(dLabel(s))}${esc(s.area)} ${esc(s.cat)}</option>`).join('')}</select></label>
        <label>改派負責區<select id="optArea"><option value="">不改區</option>${WORK_AREAS.map((a) => `<option>${a}</option>`).join('')}</select></label>
      </div>
      <div class="grid2">
        <label>改日期<input id="optDate" type="date"></label>
        <label>改需求人數<input id="optNeed" type="number" min="1" max="50"></label>
      </div>
      <button class="btn blue" data-act="add-prop-opt" data-pid="${esc(pr.id)}">加入並重新試算</button>
    </section>` : '';

    // 相關區表態
    const replyAreas = uniq([pr.area].concat(pr.targetAreas || [], ['排班總召']).filter((a) => AREAS.includes(a) || a === '排班總召'));
    const votes = pr.votes || {};
    // #25(b)：表態代表全區，只有該區區長（總召代表「排班總召」）
    const myVoteArea = isAdmin() ? '排班總召' : replyAreas.find((a) => AREAS.includes(a) && isLead(a));
    const talks = Object.entries(pr.talk || {}).sort((a, b) => (a[1].at || 0) - (b[1].at || 0));

    return `${wsHeader('P', 'b2', AREAS.includes(pr.area) ? pr.area : defaultArea())}<main class="wide-main">
      <div class="tabs-pill">
        ${allProps.map((p) => `<a href="#/p/${encodeURIComponent(p.id)}" class="${p.id === pr.id ? 'on' : ''}">${esc(p.id)} ${esc(p.title.slice(0, 14))}${p.title.length > 14 ? '…' : ''}</a>`).join('')}
        <a href="#/p/new" style="border-color:var(--info);color:var(--info)">＋ 提出新調整</a>
      </div>

      <div class="page-head">
        <div>
          <div class="muted small">${AREAS.includes(pr.area) ? `<a href="#/b1/${pr.area}">本區首頁</a>` : `<a href="#/">總覽</a>`} ／ 提案 ${esc(pr.id)}</div>
          <h1>${esc(pr.title)}</h1>
          <p class="muted" style="margin:4px 0 0">${esc(pr.byName)}提出 · 類型「${esc(pr.type)}」· 原因：${esc(pr.reason)}</p>
        </div>
        <div class="acts">${stBadge}${pr.status === 'resolved' && isAdmin() && !isPublished() ? `<button class="btn sm" data-act="revert-prop" data-pid="${esc(pr.id)}">還原決議前版本</button>` : ''}</div>
      </div>

      ${flowHtml}

      <div class="split-grid">
        <div class="split-main">
          <div class="table-wrap"><div class="cmp-table">
            <div class="table-head-pad">
              <div><h2>影響試算：${opts.length} 個做法並排</h2><div class="muted small">數字是套用後和目前草案的即時試算差異。</div></div>
              <button class="btn sm" data-act="toggle-add-opt">＋ 新增做法進來比較</button>
            </div>
            <div class="cmp-grid hd" style="${colStyle}"><div>指標</div>${opts.map((o) => `<div>${esc(o.label)}</div>`).join('')}</div>
            ${cmpRows.map((r) => `<div class="cmp-grid" style="${colStyle}"><b>${esc(r.k)}</b>${r.vals.map((v) => `<div class="${v.c}">${esc(v.t)}</div>`).join('')}</div>`).join('')}
            <div class="cmp-grid" style="${colStyle}">
              <div class="muted small">系統建議：${opts[bestIdx] ? esc(opts[bestIdx].label) : '—'}（衝突最少／無新增違規）</div>
              ${opts.map((o, idx) => `<div>${pr.status === 'resolved'
                ? (pr.chosen === o.id ? tag('ok', '已採用') : tag('no', '未採用'))
                : isAdmin() ? (isPublished() ? '<span class="muted small">已定版</span>' : `<button class="btn sm ${idx === bestIdx ? 'blue' : ''}" data-act="adopt-prop" data-pid="${esc(pr.id)}" data-oid="${esc(o.id)}">採用${esc(o.label.slice(0, 1))}</button>`) : ''}</div>`).join('')}
            </div>
          </div></div>
          ${addOptForm}

          <section class="card"><h2>討論</h2>
            ${talks.map(([, m]) => `<div class="talk-row"><div><b class="c-${esc(m.area)}">${esc(m.who)}</b><div class="muted small">${ago(m.at)}</div></div><div>${esc(m.text)}</div></div>`).join('') || '<div class="muted small">尚無留言</div>'}
            ${me() ? `<label>留言<textarea id="propTalkTxt" rows="2" placeholder="寫下本區的情況或條件"></textarea></label>
              <button class="btn blue-out" style="align-self:flex-start" data-act="send-talk" data-pid="${esc(pr.id)}">送出留言</button>` : '<div class="muted small">登入後可留言</div>'}
          </section>
        </div>

        <aside class="split-side">
          <section class="card"><h2>相關區的回覆</h2>
            ${replyAreas.map((a) => {
              const v = votes[a];
              const cls = !v || v.st.includes('待') ? 'wn' : 'ok';
              return `<div class="row-h" style="padding-top:8px;border-top:1px solid var(--sunk)">
                <div><b class="c-${a}">${esc(a)}</b> <span class="muted small">${a === pr.area ? '提案區' : ''}</span></div>
                ${tag(cls, v ? v.st : '待回覆')}</div>`;
            }).join('')}
            ${myVoteArea ? `<div style="padding-top:10px;border-top:1px solid var(--sunk);display:flex;flex-direction:column;gap:6px">
              <div class="small muted">代表「<b>${esc(myVoteArea)}</b>」表態：</div>
              <div class="acts">${opts.map((o) => {
                const stTxt = `同意${o.label.slice(0, 1)}`;
                const on = votes[myVoteArea] && votes[myVoteArea].st === stTxt;
                return `<button class="btn sm ${on ? 'blue' : ''}" data-act="vote-prop" data-pid="${esc(pr.id)}" data-area="${esc(myVoteArea)}" data-st="${esc(stTxt)}">${esc(stTxt)}</button>`;
              }).join('')}
                <button class="btn sm ${votes[myVoteArea] && votes[myVoteArea].st === '待討論' ? 'warn' : ''}" data-act="vote-prop" data-pid="${esc(pr.id)}" data-area="${esc(myVoteArea)}" data-st="待討論">待討論</button></div>
            </div>` : ''}
            <div class="muted small">只有受影響的區需要回覆。</div>
          </section>

          <section class="card"><h2>決議後系統會做的事</h2>
            <ol style="margin:0;padding-left:20px;font-size:14px;display:flex;flex-direction:column;gap:6px">
              <li>更新總表與組別輪替，重新檢查全部規則</li>
              <li>草案版號加一，保留決議前的版本可比較、可還原</li>
              <li>通知相關區區長；定版後才通知到個人</li>
              <li>在議題清單與改動紀錄記下結論與日期</li>
            </ol>
          </section>

          <section class="card"><h2>可以提出的調整</h2>
            ${PROPOSAL_TYPES.map(([t, d]) => `<div class="kv-row"><b>${t}</b><span class="muted">${d}</span></div>`).join('')}
          </section>
        </aside>
      </div>
    </main>`;
  }

  /* ---------------- 人員抽屜：全年排班與狀態 ---------------- */
  function personSheet(pid) {
    const p = M.pById[pid]; if (!p) return '';
    const L = M.personSlots[pid] || [], iss = byPid[pid] || [], occ = E.occasions(L).length, cap = E.capOf(M, p);
    const o = (D().pov || {})[pid] || {};
    const editable = can(p.a, 'pov');
    return `<div class="sheet-bg" data-act="close-person"></div><aside class="sheet" role="dialog" aria-modal="true" tabindex="-1" aria-label="${esc(p.n)} 的全年排班">
      <div class="mem-h"><h2>${esc(p.n)}</h2><span class="muted">${esc(p.a)}${roleOf(p) ? ' · ' + esc(roleOf(p)) : ''}</span><button class="btn sm" data-act="close-person">關閉</button></div>
      <div class="muted small">全年 ${occ} 次（上限 ${cap.max}）· 已排 ${L.length} 筆${p.off && (can(p.a, 'pov') || isAdmin()) ? ' · 暫停排班' : ''}</div>
      ${issueLines(iss, 6)}
      <h3>全年排班</h3>${otherWork(pid, [], null) || '<div class="empty">還沒有排班</div>'}
      ${editable ? `<h3>人員狀態（只有排班人員看得到）</h3>
        <label class="ck"><input id="povOff" type="checkbox" data-act-change="pov-off" data-pid="${+pid}" ${o.off ? 'checked' : ''}> 暫停排班</label>
        <label>個人全年上限（次）<input id="povCap" type="number" min="0" max="30" value="${esc(o.cap || '')}" data-act-change="pov" data-pid="${+pid}" data-k="cap"></label>
        <label>不方便的月份（用空白分開，例：6 7 8）<input id="povMonths" type="text" value="${esc((o.months || []).join(' '))}" data-act-change="pov-months" data-pid="${+pid}"></label>
        <label>備註<input id="povNote" type="text" value="${esc(o.note || '')}" data-act-change="pov" data-pid="${+pid}" data-k="note"></label>` : ''}
    </aside>`;
  }

  function lastYearPickSheet(sid) {
    const s = M && M.byId[sid]; if (!s) return '';
    const groups = jzPrevGroups(s);
    const items = groups.map((g, i) => {
      let hardCnt = 0;
      const names = g.pids.map((id) => {
        const p = M.pById[id]; if (!p) return '';
        const ev = evalInSlot(p, s);
        if (ev.hard.length) hardCnt++;
        return esc(p.n) + (p.zr ? `（${esc(p.zr)}）` : '') + (ev.hard.length ? '⚠' : '');
      }).filter(Boolean).join('、');
      const statusTag = g.overlap === 0
        ? tag('ok', '推薦・本年未排')
        : tag('warn', `與 ${g.usedDates.join('、')} 重疊 ${g.overlap} 人`);
      const hardTag = hardCnt ? ' ' + tag('bad', `${hardCnt} 人有規則衝突`) : '';
      return `<div class="cand-row">
        <div>
          <div class="cand-name">${esc(g.d)}（${esc(g.cat)}） ${statusTag}${hardTag}</div>
          <div class="muted small">${names}</div>
        </div>
        <button class="btn pri sm" data-act="pick-ly-group" data-sid="${sid}" data-idx="${i}">帶入這組</button>
      </div>`;
    }).join('');
    return `<div class="sheet-bg" data-act="close-ly"></div><aside class="sheet" role="dialog" aria-modal="true" tabindex="-1" aria-label="選擇去年合作組合">
      <div class="mem-h"><h2>選擇去年合作組合</h2><span class="muted">${esc(s.area)} · ${esc(s.cat)}（${E.fmtD(s.d)}）</span><button class="btn sm" data-act="close-ly">關閉</button></div>
      <div class="muted small">共找到 ${groups.length} 組去年組合；已優先將本年度尚未排過的組合排在前面。</div>
      <div class="cand-list" style="margin-top:10px">${items}</div>
      <div class="row" style="margin-top:12px"><button class="btn" data-act="pick-ly-group" data-sid="${sid}" data-idx="-1">自動挑選（避開本年已排）</button></div>
    </aside>`;
  }

  /* ---------------- 控制台整合上下文 & 路由與繪製 ---------------- */
  function consoleCtx() {
    return {
      store, E, BASE,
      get M() { return M; },
      get ISS() { return ISS; },
      D, me, isSysAdmin, isCoordAdmin, isAdmin, isLead, can, memberOf, myAreas, defaultArea,
      myUserRec, myBoundPerson, boundOk, gmOf, groupLead, groupSlots, slotIssuesOf, propList,
      AREAS, WORK_AREAS, WD, RE_PID, RE_SID, RE_UID, route, ST_LABEL,
      draftVer, nextDraftVer,
      wsHeader, topbar, accountBtn, tag, esc, ago, dLabel, slotName, roleOf, cnt, isClash,
      toast, need, logOp, touchArea, stamp, addPerson, removePerson, confirmPre,
      evalInSlot, evalSlotCand, evalInGroup, areaStats, areaMetrics, allAreaLoadRank, render,
      // 階段 1 共用工具
      isPreFor, canConfirmPre, isPublished, mkUndo, canPath, kindOfGroup, normAcks, autoApproveBind, afterCount,
      // v22 合作格
      jtTag, jtUnit, jtOtherLabel, jtProg,
      // v25 排區公告與微調草稿
      adj: ADJ
    };
  }
  // 給 console.js 與後續階段使用的共用介面（同一組函式，與 consoleCtx() 相同來源）
  window.TDApp = {
    esc, isPreFor, canConfirmPre, confirmPre, logOp, mkUndo, isPublished, canPath, canUndo, normUndo, normAcks,
    kindOfGroup, isSysAdmin, isCoordAdmin, isAdmin, isLead, can, memberOf, autoApproveBind, adminSyncMap, sameVal, afterCount,
    ctx: () => consoleCtx()
  };

  let lastRoute = '';
  function route() {
    const raw = location.hash.replace(/^#\/?/, '');
    const qIdx = raw.indexOf('?');
    let pathPart = '';
    try { pathPart = decodeURIComponent(qIdx >= 0 ? raw.slice(0, qIdx) : raw); } catch (e) { pathPart = ''; } // #23：錯誤的編碼退回首頁
    const qs = qIdx >= 0 ? raw.slice(qIdx + 1) : '';
    const [v, ...rest] = (pathPart || '').split('/');
    return { v: v || '', arg: rest.join('/') + (qs ? '?' + qs : ''), pathArg: rest.join('/') };
  }
  /* UI-01：重繪時保留焦點、select／輸入框的值、details 開合；他人 presence 心跳不重繪也不重算 */
  function ctlKey(el) {
    if (!el || !el.tagName) return '';
    if (el.id) return '#' + el.id;
    if (el.tagName === 'SUMMARY') {
      const pd = el.parentElement, sec = pd && pd.dataset && pd.dataset.sec;
      return sec ? 'sec:' + sec : 'sum:' + (el.textContent || '').trim().slice(0, 40);
    }
    const ds = el.dataset || {}, ks = Object.keys(ds).sort();
    if (!ks.length) return el.tagName === 'A' && el.getAttribute('href') ? 'a:' + el.getAttribute('href') : '';
    return el.tagName + ':' + ks.map((k) => k + '=' + ds[k]).join('&');
  }
  function findByKey(root, key) {
    if (!key) return null;
    if (key[0] === '#') return document.getElementById(key.slice(1));
    for (const el of root.querySelectorAll('button,select,input,textarea,a,summary,[role="button"][tabindex]')) if (ctlKey(el) === key) return el;
    return null;
  }
  function presSig(r) {
    let areas;
    if (['a', 't', 'b1'].includes(r.v)) areas = [r.pathArg];
    else if (r.v === 'g' && gmOf(r.pathArg)) areas = [gmOf(r.pathArg).area];
    else if (r.v === 's' && M && M.byId[r.pathArg]) areas = [M.byId[r.pathArg].area];
    else if (r.v === 'review') areas = WORK_AREAS;
    else return '';
    const now = Date.now(), out = [];
    for (const a of areas) { const P = (D().presence || {})[a] || {}; for (const u in P) if (P[u] && now - P[u].at < 120000) out.push([a, u, P[u].where || '', P[u].name || ''].join('/')); }
    return out.sort().join(',');
  }
  let lastViewSig = '', lastSheet = '', sheetTrigger = '';
  const selectFocused = () => { const a = document.activeElement; return !!(a && a.tagName === 'SELECT' && a.closest && a.closest('#app')); };
  // 資料庫／連線狀態有變時才重繪；只有 presence 心跳（在線名單沒變）就什麼都不做
  function onStoreChange() {
    if (draftDepth) { renderAfterDraft = true; return; } // v25：草稿作用域內的寫入，結束後再重繪
    if (!store.ready || !lastViewSig) return render();
    if (dataSigs().view + '|' + presSig(route()) === lastViewSig) return;
    if (isComposing || selectFocused()) { pendingRender = true; return; } // 正在輸入或操作下拉選單：等操作完再補繪
    render();
  }
  function flushDeferred() { if (pendingRender && !isComposing) render(); }
  function render() {
    if (draftDepth) { renderAfterDraft = true; return; }
    if (isComposing) { pendingRender = true; return; }
    pendingRender = false;
    const appEl = $('#app');
    if (!store.ready) { appEl.innerHTML = '<div class="empty">載入中…</div>'; return; }
    const sg = dataSigs();
    recompute(false, sg);
    ensureAdminNodes();
    const r = route(), key = r.v + '/' + r.pathArg;
    const routeChanged = key !== lastRoute;
    if (routeChanged) {
      UI.q = ''; UI.out = false; UI.outQ = ''; UI.showAll = false; UI.filter = '全部';
      UI.apptQ = ''; UI.b6Mode = ''; UI.b1NomOpen = false; UI.pAddOptOpen = false; UI.newPerOpen = false;
      UI.b3CalYm = ''; UI.b3FocusId = ''; UI.lyPick = null; UI.r1RemindOpen = false; UI.acctOpen = false;
      if (r.v !== '' && r.v !== 'lookup') UI.guestQ = '';
      if (r.v !== '' && r.v !== 'sys') { UI.sysQ = ''; UI.sysAddUidOpen = false; UI.sysLogAll = false; }
      finderCtx = null; apptArea = '';
      lastRoute = key; window.scrollTo(0, 0); onEnter(r);
    }
    const C = window.TDConsole;
    const RT = window.TDRuntime;
    appEl.className = '';
    const ae = document.activeElement, focusKey = ae && appEl.contains(ae) ? ctlKey(ae) : '';
    const draftVals = {}, detailsState = [], scrollState = [];
    const SCROLL_SEL = '.table-scroll-y, .table-wrap, .inspector, .sheet, .ws-nav, .sub-nav';
    if (!routeChanged && appEl.querySelectorAll) {
      for (const el of appEl.querySelectorAll('input[id], textarea[id], select[id]')) {
        if (el.type === 'checkbox' || el.type === 'radio' || (el.dataset && el.dataset.input)) continue;
        if (el.dataset && el.dataset.actChange && el !== ae) continue;
        draftVals[el.id] = el.value;
      }
      for (const dt of appEl.querySelectorAll('details')) { const sm = dt.querySelector('summary'); detailsState.push([sm ? (sm.textContent || '').trim().slice(0, 40) : '', dt.open, (dt.dataset && dt.dataset.sec) || '']); }
      const seenScroll = {};
      for (const el of appEl.querySelectorAll(SCROLL_SEL)) {
        const k = (el.getAttribute('aria-label') || '') + '|' + el.className;
        const idx = seenScroll[k] || 0;
        seenScroll[k] = idx + 1;
        if (el.scrollTop || el.scrollLeft) scrollState.push([k, idx, el.scrollTop, el.scrollLeft]);
      }
    }
    let pos = null, posEnd = null;
    try { if (ae && typeof ae.selectionStart === 'number') { pos = ae.selectionStart; posEnd = ae.selectionEnd; } } catch (e) { }
    const sc = window.scrollY;
    let html;
    if (C && Array.isArray(C.ROUTES) && C.ROUTES.includes(r.v)) html = C.renderRoute(r.v, r.arg, consoleCtx());
    else if (r.v === 'login' || r.v === 'bind') html = vLogin();
    else if (r.v === 'sys') html = vSysAdmin();
    else if (r.v === 'admin') html = isAdmin() ? vHomeAdmin() : vSysAdmin();
    else if (r.v === 'my' || r.v === 'm1') html = vMyService(r.arg);
    else if (RT && Array.isArray(RT.ROUTES) && RT.ROUTES.includes(r.v)) html = RT.renderRoute(r.v, r.arg, consoleCtx());
    else if (r.v === 'lookup') html = RT ? RT.renderRoute('m6', r.arg, consoleCtx()) : vPublicLookup();
    else if (r.v === 'a' && WORK_AREAS.includes(r.pathArg)) html = vArea(r.pathArg);
    else if (r.v === 'b1') html = vAreaLead(r.pathArg);
    else if (r.v === 'p') html = vProposal(r.arg);
    else if (r.v === 'g') html = vGroup(r.pathArg);
    else if (r.v === 's') html = vSlot(r.pathArg);
    else if (r.v === 't' && WORK_AREAS.includes(r.pathArg)) html = vTeam(r.pathArg);
    else if (r.v === 'review') html = vReview();
    else html = vHome();
    const sheetNow = UI.person ? 'p' + UI.person : (UI.lyPick ? 'ly' + UI.lyPick : (UI.acctOpen && !['login', 'bind'].includes(r.v) && me() ? 'acct' : (C && C.sheetKey ? C.sheetKey(r.v) : '')));
    appEl.innerHTML = html + globalBottomNav(r) + (UI.person ? personSheet(UI.person) : '') + (UI.lyPick ? lastYearPickSheet(UI.lyPick) : '') + (UI.acctOpen && !['login', 'bind'].includes(r.v) ? accountSheet() : '') + `<div id="toast" role="status" hidden></div>` + (store.error || store.notice ? `<div class="errbar">${esc([store.error, store.notice].filter(Boolean).join('　'))}</div>` : '');
    for (const id in draftVals) {
      const el = document.getElementById(id);
      if (!el || el.value === draftVals[id]) continue;
      if (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === draftVals[id])) continue; // 選項已不存在就不硬套
      el.value = draftVals[id];
    }
    if (detailsState.length) {
      const dts = appEl.querySelectorAll('details');
      // 有 data-sec 的區段（B3）以穩定的區段代號還原；其餘仍以順序＋摘要文字比對
      const bySec = {};
      for (const dt of dts) if (dt.dataset && dt.dataset.sec) bySec[dt.dataset.sec] = dt;
      detailsState.forEach(([t, open, sec], i) => {
        if (sec) { if (bySec[sec]) bySec[sec].open = open; return; }
        const dt = dts[i]; const sm = dt && dt.querySelector('summary');
        if (dt && !(dt.dataset && dt.dataset.sec) && sm && (sm.textContent || '').trim().slice(0, 40) === t) dt.open = open;
      });
    }
    if (scrollState.length && appEl.querySelectorAll) {
      const buckets = {};
      for (const el of appEl.querySelectorAll(SCROLL_SEL)) {
        const k = (el.getAttribute('aria-label') || '') + '|' + el.className;
        (buckets[k] = buckets[k] || []).push(el);
      }
      for (const [k, idx, st, sl] of scrollState) {
        const el = buckets[k] && buckets[k][idx];
        if (el) { el.scrollTop = st; el.scrollLeft = sl; }
      }
    }
    // UI-03：抽屜是模態對話框 — 背景 inert、開啟時焦點進抽屜、關閉後焦點回到觸發鈕
    const sheetEl = appEl.querySelector('.sheet');
    for (const ch of appEl.children) {
      if (sheetEl && ch !== sheetEl && !ch.classList.contains('sheet-bg') && ch.id !== 'toast' && !ch.classList.contains('errbar')) ch.setAttribute('inert', '');
    }
    document.body.classList.toggle('sheet-open', !!sheetEl);
    const sheetOpened = !!sheetEl && sheetNow !== lastSheet, sheetClosed = !sheetEl && !!lastSheet;
    lastSheet = sheetEl ? sheetNow : '';
    if (sheetOpened) { try { sheetEl.focus({ preventScroll: true }); } catch (e) { } }
    else if (sheetClosed) { const tr = findByKey(appEl, sheetTrigger); if (tr) { try { tr.focus({ preventScroll: true }); } catch (e) { } } sheetTrigger = ''; }
    else if (focusKey) {
      const el = findByKey(appEl, focusKey);
      if (el && !el.disabled) {
        try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
        try { if (pos != null && el.setSelectionRange) el.setSelectionRange(pos, posEnd != null ? posEnd : pos); } catch (e) { }
      }
    }
    window.scrollTo(0, sc);
    lastViewSig = sg.view + '|' + presSig(r);
  }
  function onEnter(r) {
    let area = '', where = '';
    if (r.v === 'a' || r.v === 't' || r.v === 'b1') area = r.pathArg;
    else if (r.v === 'g' && gmOf(r.pathArg)) { area = gmOf(r.pathArg).area; where = 'g/' + r.pathArg; }
    else if (r.v === 's' && M && M.byId[r.pathArg]) { area = M.byId[r.pathArg].area; where = 's/' + r.pathArg; }
    beat(memberOf(area) || isAdmin() ? area : '', where);
  }

  function assignAreaMember(area, uid, role, confirmMsg) {
    if (!WORK_AREAS.includes(area) || (role !== 'lead' && role !== 'sched') || !RE_UID.test(uid || '')) return false;
    const oldM = memberOf(area, uid);
    const needBoss = role === 'lead' || (oldM && oldM.role === 'lead');
    if (!need(needBoss ? isAdmin() : (isLead(area) || isAdmin()))) return false;
    const u = (D().users || {})[uid];
    const nm = String((u && u.name) || (oldM && oldM.name) || '預授權帳號').slice(0, 40);
    if (confirmMsg && !confirm(confirmMsg.replace('{name}', nm))) return false;
    const nextM = { name: nm, role, status: 'ok', by: String(me().name || '').slice(0, 40), at: Date.now() };
    if (role === 'sched' && oldM && oldM.scope && typeof oldM.scope === 'object') {
      const sc = Object.fromEntries(KINDS.filter(([k]) => oldM.scope[k] === true).map(([k]) => [k, true]));
      if (Object.keys(sc).length && !KINDS.every(([k]) => sc[k])) nextM.scope = sc;
    }
    const up = { [`members/${area}/${uid}`]: nextM, ['sched/' + uid]: true };
    if (role === 'lead') up['leads/' + uid] = true;
    else if (oldM && oldM.role === 'lead') {
      const stillLead = WORK_AREAS.some((x) => x !== area && memberOf(x, uid) && memberOf(x, uid).status === 'ok' && memberOf(x, uid).role === 'lead');
      if (!stillLead) up['leads/' + uid] = null;
    }
    store.update(Object.assign(up, logOp(area, `指定 ${nm} 為${role === 'lead' ? '區長' : '排班人員'}`)));
    return true;
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-act]'); if (!t) return;
    const a = t.dataset.act, d = t.dataset;
    if (a === 'a2-dlg' && !lastSheet) sheetTrigger = ctlKey(t); // v25 雙表互換的細項對話框
    if (window.TDConsole && typeof window.TDConsole.handleClick === 'function' && window.TDConsole.handleClick(a, d, ev, consoleCtx())) return;
    if (window.TDRuntime && typeof window.TDRuntime.handleClick === 'function' && window.TDRuntime.handleClick(a, d, ev, consoleCtx())) return;
    if (a === 'annc-ok') { anncAnswer(d.area, 'ok'); return; }
    if (a === 'annc-ask') { UI.anncAsk = d.v ? d.area : ''; render(); return; }
    if (a === 'annc-redo') { UI.anncRedo = d.area; UI.anncAsk = ''; render(); return; }
    if (a === 'annc-send-q') {
      const sl = $('#anncQSlot'), tx = $('#anncQMsg');
      const body = String(tx ? tx.value : '').trim();
      if (!body) { toast('請寫下要向總召反映的內容'); return; }
      anncAnswer(d.area, 'q', (sl && sl.value ? '〔' + sl.value + '〕' : '') + body);
      return;
    }
    if (a === 'toggle-large') { toggleLargeMode(); return; }
    if (a === 'switch-view') {
      UI.viewAs = d.v === 'my' ? 'my' : '';
      if (!UI.viewAs && route().v === 'my') location.hash = '#/';
      else render();
      return;
    }
    if (a === 'copy-text') {
      const txt = String(d.text || '');
      if (txt && navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
      toast('已複製到剪貼簿');
      return;
    }
    if (a === 'sys-filter') { UI.sysRoleFilter = d.v || 'all'; render(); return; }
    if (a === 'sys-toggle-grant') { if (need(isSysAdmin(), '僅系統管理員可使用以 UID 預授權')) { UI.sysAddUidOpen = !UI.sysAddUidOpen; render(); } return; }
    if (a === 'sys-log-more') { UI.sysLogAll = true; render(); return; }
    if (a === 'sys-sync-acl') {
      if (!need(isAdmin(), '只有總召或系統管理員可同步索引')) return;
      const up = adminSyncMap();
      if (!up) { toast('安全對照索引（acl / leads / config）已為最新'); return; }
      store.update(Object.assign(up, logOp('系統權限', `手動同步安全規則索引（${Object.keys(up).length} 項）`)));
      toast(`已同步 ${Object.keys(up).length} 項安全規則索引`);
      return;
    }
    if (a === 'sys-toggle-sysadmin') {
      if (!need(isSysAdmin(), '只有系統管理員可指派或撤銷系統管理員')) return;
      if (!RE_UID.test(d.uid || '')) return toast('帳號 UID 格式不合法');
      const enable = d.on === '1';
      if (!enable && d.uid === me().uid) return toast('為了避免權限鎖死，不能取消自己的系統管理員身分');
      const uRec = (D().users || {})[d.uid];
      const nm = String((uRec && uRec.name) || d.uid).slice(0, 40);
      if (!confirm(enable ? `指定「${nm}」為系統管理員？對方將可管理所有總召、帳號與系統設定。` : `確定撤銷「${nm}」的系統管理員身分？`)) return;
      store.update(Object.assign({ ['sysadmins/' + d.uid]: enable ? true : null }, logOp('系統權限', `${enable ? '指定' : '撤銷'} ${nm} 系統管理員權限`)));
      toast(enable ? `已指定 ${nm} 為系統管理員` : `已撤銷 ${nm} 的系統管理員權限`);
      return;
    }
    if (a === 'sys-toggle-admin') {
      if (!need(isSysAdmin(), '只有系統管理員可指派或撤銷排班總召')) return;
      if (!RE_UID.test(d.uid || '')) return toast('帳號 UID 格式不合法');
      const enable = d.on === '1';
      const uRec = (D().users || {})[d.uid];
      const nm = String((uRec && uRec.name) || d.uid).slice(0, 40);
      if (!confirm(enable ? `指定「${nm}」為排班總召／調度台？` : `確定撤銷「${nm}」的排班總召身分？`)) return;
      store.update(Object.assign({ ['admins/' + d.uid]: enable ? true : null }, logOp('系統權限', `${enable ? '指定' : '撤銷'} ${nm} 排班總召權限`)));
      toast(enable ? `已指定 ${nm} 為排班總召` : `已撤銷 ${nm} 的排班總召權限`);
      return;
    }
    if (a === 'sys-set-area-role') {
      if (assignAreaMember(d.area, d.uid, d.role, `確定將「{name}」在 ${d.area} 設為${d.role === 'lead' ? '區長' : '排班人員'}？`)) {
        toast(`已將 ${d.area} 角色設為${d.role === 'lead' ? '區長' : '排班人員'}`);
      }
      return;
    }
    if (a === 'sys-add-area-role') {
      const du = safeDomUid(d.uid);
      const areaEl = document.getElementById('sysArea-' + du);
      const roleEl = document.getElementById('sysRole-' + du);
      const areaVal = areaEl && areaEl.value;
      const roleVal = roleEl && roleEl.value;
      if (assignAreaMember(areaVal, d.uid, roleVal)) toast(`已指派 ${areaVal} ${roleVal === 'lead' ? '區長' : '排班人員'}`);
      return;
    }
    if (a === 'sys-grant-uid') {
      if (!need(isSysAdmin(), '只有系統管理員可使用 UID 預先授權')) return;
      const uid = String(($('#sysGrantUid') && $('#sysGrantUid').value) || '').trim();
      if (!RE_UID.test(uid)) return toast('UID 格式不正確（僅限英數、:、_、-，1–128 字元）');
      const nm = String(($('#sysGrantName') && $('#sysGrantName').value) || '').trim().slice(0, 40);
      const role = ($('#sysGrantRole') && $('#sysGrantRole').value) || 'sched';
      const area = ($('#sysGrantArea') && $('#sysGrantArea').value) || WORK_AREAS[0];
      const up = {};
      if (nm && !((D().users || {})[uid] && (D().users || {})[uid].name)) up[`users/${uid}/name`] = nm;
      const disp = nm || ((D().users || {})[uid] && (D().users || {})[uid].name) || '預授權帳號';
      let msg = '';
      if (role === 'sysadmin') {
        up['sysadmins/' + uid] = true;
        msg = `以 UID 預授權 ${disp} 為系統管理員`;
      } else if (role === 'admin') {
        up['admins/' + uid] = true;
        msg = `以 UID 預授權 ${disp} 為排班總召`;
      } else if ((role === 'lead' || role === 'sched') && WORK_AREAS.includes(area)) {
        up[`members/${area}/${uid}`] = { name: String(disp).slice(0, 40), role, status: 'ok', by: String(me().name || '').slice(0, 40), at: Date.now() };
        up['sched/' + uid] = true;
        if (role === 'lead') up['leads/' + uid] = true;
        msg = `以 UID 預授權 ${disp} 為 ${area}${role === 'lead' ? '區長' : '排班人員'}`;
      } else {
        return toast('角色或區域參數不正確');
      }
      store.update(Object.assign(up, logOp('系統權限', msg)));
      if ($('#sysGrantUid')) $('#sysGrantUid').value = '';
      if ($('#sysGrantName')) $('#sysGrantName').value = '';
      UI.sysAddUidOpen = false;
      toast('已完成預授權：' + disp);
      return;
    }
    if (a === 'sys-unbind') {
      if (!need(isAdmin(), '只有總召或系統管理員可解除綁定') || !RE_UID.test(d.uid || '')) return;
      const uRec = (D().users || {})[d.uid];
      if (!uRec) return;
      if (!confirm(`確定解除「${uRec.name || d.uid}」的名冊姓名綁定紀錄？解除後對方可重新綁定正確姓名。`)) return;
      const up = {
        [`users/${d.uid}/pid`]: null,
        [`users/${d.uid}/bindArea`]: null,
        [`users/${d.uid}/bindStatus`]: null,
        [`users/${d.uid}/bindAt`]: null,
        [`users/${d.uid}/bindOkBy`]: null,
        [`users/${d.uid}/bindOkAt`]: null
      };
      store.update(Object.assign(up, logOp('系統權限', `解除 ${uRec.name || d.uid} 的名冊姓名綁定`)));
      toast('已解除綁定');
      return;
    }
    if (a === 'sys-seed-demo-users') {
      if (store.mode !== 'local' || !need(isAdmin())) return;
      const now = Date.now();
      const sp = M && (M.people.find((p) => p.a === '瑞芳' && p.n) || M.people[0]);
      const up = {
        'users/local-admin': { name: '陳總召（試用）', provider: 'local' },
        'admins/local-admin': true,
        'users/local-lead-瑞芳': { name: '林區長（試用）', provider: 'local' },
        'members/瑞芳/local-lead-瑞芳': { name: '林區長（試用）', role: 'lead', status: 'ok', by: '試用範例', at: now },
        'sched/local-lead-瑞芳': true,
        'leads/local-lead-瑞芳': true,
        'users/local-sched-demo': { name: '張禮節（試用）', provider: 'local' },
        'members/瑞芳/local-sched-demo': { name: '張禮節（試用）', role: 'sched', status: 'ok', scope: { lj: true }, by: '試用範例', at: now },
        'sched/local-sched-demo': true,
        'users/local-u1': Object.assign({ name: '道親甲（試用）', provider: 'local' }, sp ? { pid: +sp.id, bindStatus: 'pending', bindArea: sp.a, bindAt: now } : {}),
        'members/松山/local-u1': { name: '道親甲（試用）', role: 'sched', status: 'pending', at: now }
      };
      store.update(Object.assign(up, logOp('系統權限', '載入本機試用帳號與權限範例')));
      toast('已帶入 4 組試用示範帳號');
      return;
    }
    if (a === 'pick-my-pid') { UI.myFamPid = +d.pid || 0; render(); return; }
    if (a === 'toggle-r1-remind') { UI.r1RemindOpen = !UI.r1RemindOpen; render(); return; }
    if (a === 'seed') seedDefaults().then(() => toast('已帶入 115 年組別名單與初始提案'));
    else if (a === 'local-in') { UI.viewAs = ''; UI.myFamPid = 0; UI.guestQ = ''; store.signIn(JSON.parse(d.who)).then(() => { location.hash = '#/'; }); }
    else if (a === 'in') { UI.viewAs = ''; UI.myFamPid = 0; store.signIn(d.kind).catch((e) => toast('登入沒有完成：' + (e.code || e.message))); }
    else if (a === 'signout') {
      if (store.pending && !confirm(`還有 ${store.pending} 筆改動尚未送到雲端，登出後要等這個帳號再登入才會送出。確定登出？`)) return;
      UI.acctOpen = false; UI.viewAs = ''; UI.myFamPid = 0; UI.guestQ = ''; beat('', ''); store.signOut();
    }
    else if (a === 'open-acct') { if (!lastSheet) sheetTrigger = ctlKey(t); UI.acctOpen = true; render(); }
    else if (a === 'close-acct') { UI.acctOpen = false; render(); }
    else if (a === 'toggle-auto-bind') setAutoApproveBind(!autoApproveBind());
    else if (a === 'bind-me') bindPersonToMe(+d.pid);
    else if (a === 'apply-new-person') {
      const nm = $('#newPerName').value, ar = $('#newPerArea').value, sx = $('#newPerSx').value, nt = $('#newPerNote').value;
      if (String(nm || '').trim()) { $('#newPerName').value = ''; $('#newPerNote').value = ''; }
      applyNewPerson(nm, ar, sx, nt);
    }
    else if (a === 'add-fam') toggleFamily(+d.pid, true);
    else if (a === 'rm-fam') toggleFamily(+d.pid, false);
    else if (a === 'approve-bind') approveBind(d.uid, d.ok === '1');
    else if (a === 'filter') { UI.filter = d.v; UI.b3FocusId = ''; render(); }
    else if (a === 'b3-mode') { UI.b3Mode = ['date', 'cal'].includes(d.v) ? d.v : 'group'; UI.b3FocusId = ''; render(); }
    else if (a === 'b3-cal-ym') { UI.b3CalYm = d.v || ''; UI.b3FocusId = ''; render(); }
    else if (a === 'b3-cal-dot') {
      const wasCal = UI.b3Mode === 'cal';
      if (wasCal) UI.b3Mode = 'date';
      const targetId = UI.b3Mode === 'date' ? ('b3-date-' + d.sid) : (d.gk ? ('b3-grp-' + d.gk) : ('b3-slot-' + d.sid));
      UI.b3FocusId = targetId;
      if (wasCal) render();
      for (const prev of document.querySelectorAll('.b3-focus-pulse')) if (prev.id !== targetId) prev.classList.remove('b3-focus-pulse');
      const el = document.getElementById(targetId);
      if (el) {
        const dt = el.closest('details');
        if (dt && !dt.open) dt.open = true;
        el.classList.remove('b3-focus-pulse');
        void el.offsetWidth;
        el.classList.add('b3-focus-pulse');
        if (el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        try { el.focus({ preventScroll: true }); } catch (e) { }
      }
    }
    else if (a === 'more') { UI.showAll = true; render(); }
    else if (a === 'out') { UI.out = d.v === '1'; UI.showAll = false; render(); const el = document.getElementById(UI.out ? 'outQ' : 'q'); if (el) el.focus(); }
    else if (a === 'toggle-new-per') { UI.newPerOpen = !UI.newPerOpen; render(); if (UI.newPerOpen) { const el = $('#fNewPerName'); if (el) el.focus(); } }
    else if (a === 'create-roster-person') createRosterPersonFromFinder(d);
    else if (a === 'person') { if (!lastSheet) sheetTrigger = ctlKey(t); UI.person = +d.pid; render(); }
    else if (a === 'close-person') { UI.person = null; render(); }
    else if (a === 'add' || a === 'rm') {
      // 區以資料為準（不信任按鈕上的 data-area）
      const owner = d.kind === 'groups' ? gmOf(d.key) : d.kind === 'assign' ? M.byId[d.key] : null;
      if (!owner || !(+d.pid > 0) || !M.pById[+d.pid] && a === 'add') return;
      // v22：合作區可移出「自己補進」的人（資料庫規則允許，且不寫 areas/changes、不留復原）
      const helpRm = a === 'rm' && d.kind === 'assign' && jtCanRemoveHelp(owner, rec('assign', d.key, +d.pid)) && !can(owner.area, 'jz');
      if (helpRm) {
        const r0 = rec('assign', d.key, +d.pid), p0 = M.pById[+d.pid];
        store.update(Object.assign({ [`assign/${d.key}/${+d.pid}`]: null }, logOp(r0.help, `${slotName(owner)}（${owner.area}）移出自己補的 ${p0 ? p0.n : d.pid}`)));
        toast(`已移出 ${p0 ? p0.n : ''}`);
        return;
      }
      if (!need(can(owner.area, d.kind === 'groups' ? kindOfGroup(d.key) : 'jz'))) return;
      if (a === 'add') addPerson(d.kind, d.key, +d.pid, owner.area, d.label); else removePerson(d.kind, d.key, +d.pid, owner.area, d.label);
    }
    else if (a === 'jt-add') {
      // v22 補充：assign/{sid}/{pid} 只帶 by、n、at、help（規則：不得帶 pre）
      const s0 = M.byId[d.sid], p = M.pById[+d.pid], h = d.help;
      if (!s0 || !p || !AREAS.includes(h)) return;
      if (s0.cancel) return toast('這一格已取消，不能再排人');
      if (!need(jtHelpAreas(s0).includes(h), '這一格目前沒有請你們區補充，或您不是該區的排班人員')) return;
      if (!need(p.a === h, '補充只能補進本區人員')) return;
      if (rec('assign', s0.id, p.id)) return toast(`${p.n} 已在名單上`);
      const r = jtReqOf(s0.id, h), got = jtHelpedCount(s0.id, h) + 1, full = !!(r && got >= r.n);
      const up = { [`assign/${s0.id}/${p.id}`]: stamp({ help: h }) };
      if (full) up[`jtReq/${s0.id}/${h}/st`] = 'done';
      store.update(Object.assign(up, logOp(h, `${slotName(s0)}（${s0.area} 請 ${h} 補充）補進 ${p.n}${full ? '，補充完成' : ''}`)));
      toast(full ? `已補進 ${p.n}，${s0.area} 要的人數補滿了` : `已補進 ${p.n}（${got}／${r ? r.n : '?'}）`);
    }
    else if (a === 'jt-done') {
      const s0 = M.byId[d.sid], h = d.area;
      if (!s0 || !AREAS.includes(h) || !jtReqOf(s0.id, h)) return;
      if (!need(jtHelpAreas(s0).includes(h) || isAdmin(), '只有被請求區的排班人員可以標示補充完成')) return;
      store.update(Object.assign({ [`jtReq/${s0.id}/${h}/st`]: 'done' }, logOp(h, `${slotName(s0)}（${s0.area} 請 ${h} 補充）標示補充完成，共補 ${jtHelpedCount(s0.id, h)} 人`)));
      toast('已標示補充完成');
    }
    else if (a === 'jt-req-send') {
      const s0 = M.byId[d.sid];
      if (!s0 || s0.groupKey || !s0.joint || s0.cancel) return toast('這一格不能請合作區補充');
      if (!need(can(s0.area, 'jz'), '只有本區排班人員可以請合作區補充')) return;
      const area = String((($('#jtArea') || {}).value) || '').trim(), n = Math.round(+(($('#jtN') || {}).value));
      const msg = String((($('#jtMsg') || {}).value) || '').trim().slice(0, 200);
      if (!AREAS.includes(area) || area === s0.area || !E.jointAreas(M, s0).includes(area)) return toast('請選擇這一格的合作區');
      if (!(n >= 1 && n <= 50)) return toast('補充人數請填 1–50');
      const old = jtReqOf(s0.id, area);
      if (old && old.st === 'open') return toast(`已經請 ${area} 補充了`);
      const rc = { n, from: s0.area, uid: me().uid, name: String(me().name || '').slice(0, 40), at: Date.now(), st: 'open' };
      if (msg) rc.msg = msg;
      store.update(Object.assign({ [`jtReq/${s0.id}/${area}`]: rc }, logOp(s0.area, `${slotName(s0)} 請 ${area} 補 ${n} 人${msg ? '：' + msg : ''}`)));
      toast(`已請 ${area} 補 ${n} 人`);
    }
    else if (a === 'jt-req-cancel') {
      const s0 = M.byId[d.sid], area = d.area;
      if (!s0 || !AREAS.includes(area) || !jtReqOf(s0.id, area)) return;
      if (!need(can(s0.area, 'jz'), '只有本區排班人員可以取消請求')) return;
      store.update(Object.assign({ [`jtReq/${s0.id}/${area}`]: null }, logOp(s0.area, `${slotName(s0)} 取消對 ${area} 的補充請求`)));
      toast('已取消請求');
    }
    else if (a === 'add-batch') {
      const owner = d.kind === 'groups' ? gmOf(d.key) : d.kind === 'assign' ? M.byId[d.key] : null;
      if (!owner || !finderCtx) return;
      if (d.kind === 'assign' && owner.cancel) return toast('這一格已取消，不能再排人');
      if (!need(can(owner.area, d.kind === 'groups' ? kindOfGroup(d.key) : 'jz'))) return;
      const plan = batchPlan(finderCtx);
      const list = plan.add.filter((p) => p && M.pById[p.id] && !finderCtx.inIds.has(p.id));
      if (!list.length) return toast(plan.rejects.length ? '沒有完全相符的人可加入（請看下方說明）' : '沒有可加入的人員');
      if (list.length > 100) return toast('一次最多批次加入 100 人，請分批');
      const pre = isPreFor(owner.area);
      const hardN = list.filter((p) => { try { return finderCtx.evalFn(p).hard.length > 0; } catch (e) { return false; } }).length;
      const up = {};
      for (const p of list) up[`${d.kind}/${d.key}/${p.id}`] = stamp(pre ? { pre: true } : null);
      const lbl = d.label || (d.kind === 'groups' ? owner.name : slotName(owner));
      const rejN = plan.rejects.length;
      if (UI.out) UI.outQ = plan.rejects.map((r) => r.term).join('、'); else UI.q = plan.rejects.map((r) => r.term).join('、'); // 沒加入的詞留在搜尋框
      store.update(Object.assign(up, logOp(owner.area, `${lbl} 批次${pre ? '預排' : '加入'} ${list.length} 人（完全相符${hardN ? `，含違規 ${hardN} 人` : ''}${rejN ? `；未加入 ${rejN} 筆` : ''}）`, mkUndo(up)), touchArea(owner.area)));
      toast((pre ? `已批次預排 ${list.length} 人，等 ${owner.area} 區長確認` : `已批次加入 ${list.length} 人`) + (hardN ? `（${hardN} 人有違規，已標示）` : '') + (rejN ? `；${rejN} 筆未加入，留在搜尋框` : ''));
    }
    else if (a === 'pre-ok') { const s0 = d.kind === 'groups' ? gmOf(d.key) : M.byId[d.key]; if (s0 && (d.kind === 'groups' || d.kind === 'assign')) confirmPre(d.kind, d.key, +d.pid, s0.area, d.label); }
    else if (a === 'pre-all-ok') {
      const s0 = M.byId[d.sid]; if (!s0) return;
      if (!need(canConfirmPre(s0.area), '預排必須由該區區長確認')) return;
      const up = {};
      for (const pid in (D().assign || {})[d.sid] || {}) {
        const r = D().assign[d.sid][pid];
        if (RE_PID.test(pid) && r && r.pre) { const nx = Object.assign({}, r); delete nx.pre; nx.okBy = String(me().name || '').slice(0, 40); nx.okAt = Date.now(); up[`assign/${d.sid}/${pid}`] = nx; }
      }
      if (!Object.keys(up).length) return;
      store.update(Object.assign(up, logOp(s0.area, `${slotName(s0)} 確認全部預排`))); toast('已確認全部預排');
    }
    else if (a === 'pre-all-rm') {
      const s0 = M.byId[d.sid]; if (!s0) return;
      if (!need(isLead(s0.area) || isAdmin())) return;
      const up = {};
      for (const pid in (D().assign || {})[d.sid] || {}) {
        const r = D().assign[d.sid][pid];
        if (RE_PID.test(pid) && r && r.pre) Object.assign(up, { [`assign/${d.sid}/${pid}`]: null }, slotMetaNulls(D(), d.sid, pid));
      }
      if (!Object.keys(up).length) return;
      store.update(Object.assign(up, logOp(s0.area, `${slotName(s0)} 移出全部預排`, mkUndo(up)), touchArea(s0.area))); toast('已移出預排人員');
    }
    else if (a === 'last-year') bringLastYearGroup(d.gk);
    else if (a === 'role-suggest') suggestGroupRoles(d.gk);
    else if (a === 'role-edit') {
      const gm = gmOf(d.gk); if (!gm || !RE_PID.test(d.pid || '')) return;
      if (UI.roleEd && UI.roleEd.gk === d.gk && UI.roleEd.pid === +d.pid) { UI.roleEd = null; render(); return; }
      const known = new Set(roleCatOf(gm.cat).list.map(([b]) => b));
      UI.roleEd = { gk: d.gk, pid: +d.pid, draft: splitRoles(groupRolesMap(d.gk)[+d.pid]).filter((r) => known.has(roleBase(r))) };
      render();
    }
    else if (a === 'role-cancel') { UI.roleEd = null; render(); }
    else if (a === 'srole-edit') {
      if (!M.byId[d.sid] || !RE_PID.test(d.pid || '')) return;
      if (UI.sroleEd && UI.sroleEd.sid === d.sid && UI.sroleEd.pid === +d.pid) { UI.sroleEd = null; render(); return; }
      const known = new Set(roleCatOf('忠恕').list.map(([b]) => b));
      UI.sroleEd = { sid: d.sid, pid: +d.pid, draft: splitRoles(slotRolesMap(d.sid)[+d.pid]).filter((r) => known.has(r)) };
      render();
    }
    else if (a === 'srole-cancel') { UI.sroleEd = null; render(); }
    else if (a === 'slead-tog') { if (RE_SID.test(d.sid || '') && RE_PID.test(d.pid || '')) toggleSlotLead(d.sid, +d.pid); } // v31 多位小組長
    else if (a === 'smode-reset') { if (RE_SID.test(d.sid || '')) setSlotLeadMode(d.sid, '', true); }
    else if (a === 'steams-set') { if (RE_SID.test(d.sid || '') && /^[2-6]$/.test(d.n || '')) setSlotTeams(d.sid, +d.n); }
    else if (a === 'steam-set') { if (RE_SID.test(d.sid || '') && RE_PID.test(d.pid || '') && /^[0-6]$/.test(d.t || '')) setSlotTeam(d.sid, +d.pid, +d.t); }
    else if (a === 'steam-auto') { if (RE_SID.test(d.sid || '')) autoSplitSlot(d.sid); }
    else if (a === 'steam-copy') { if (RE_SID.test(d.sid || '')) copyPrevSplit(d.sid); }
    else if (a === 'srole-tog') {
      const ed = UI.sroleEd; if (!ed || ed.sid !== d.sid || !roleCatOf('忠恕').list.some(([b]) => b === d.role)) return;
      ed.draft = ed.draft.includes(d.role) ? ed.draft.filter((r) => r !== d.role) : ed.draft.concat([d.role]);
      render();
    }
    else if (a === 'srole-save') {
      const ed = UI.sroleEd; if (!ed || ed.sid !== d.sid || ed.pid !== +d.pid) return;
      const el = document.getElementById(`srlOther-${d.sid}-${ed.pid}`);
      const str = joinRoles(ed.draft.concat(splitRoles(el ? el.value : '').map((r) => r.slice(0, ROLE_OTHER_MAX))));
      if (saveSlotRoles(d.sid, ed.pid, str)) { UI.sroleEd = null; render(); }
    }
    else if (a === 'role-tog') {
      const gm = gmOf(d.gk), ed = UI.roleEd; if (!gm || !ed || ed.gk !== d.gk) return;
      const cat = roleCatOf(gm.cat), has = ed.draft.some((r) => roleBase(r) === d.role);
      if (!cat.list.some(([b]) => b === d.role)) return;
      ed.draft = has ? ed.draft.filter((r) => roleBase(r) !== d.role) : (cat.multi ? ed.draft.concat([d.role]) : [d.role]);
      render();
    }
    else if (a === 'role-save') {
      const ed = UI.roleEd; if (!ed || ed.gk !== d.gk || ed.pid !== +d.pid) return;
      const el = document.getElementById(`rlOther-${d.gk}-${ed.pid}`);
      const other = splitRoles(el ? el.value : '').map((r) => r.slice(0, ROLE_OTHER_MAX));
      const all = ed.draft.concat(other), str = joinRoles(all);
      if (str.split('、').filter(Boolean).length < new Set(all.map(normRole).filter(Boolean)).size) toast(`負責角色最多 ${ROLE_MAX} 字，超過的部分未儲存`);
      if (saveRoles(d.gk, ed.pid, str)) { UI.roleEd = null; render(); }
    }
    else if (a === 'b6-mode') { UI.b6Mode = UI.b6Mode === d.v ? '' : d.v; render(); }
    else if (a === 'set-lead') {
      const gm = gmOf(d.gk), p = M.pById[+d.pid];
      if (!gm || !p || !need(can(gm.area, kindOfGroup(d.gk)))) return;
      const up = { [`groupMeta/${d.gk}/leadPid`]: +d.pid };
      store.update(Object.assign(up, logOp(gm.area, `${gm.name} 改由 ${p.n} 帶隊`, mkUndo(up)), touchArea(gm.area)));
      UI.b6Mode = ''; toast(`已設定 ${p.n} 帶隊`);
    }
    else if (a === 'move-mem') moveGroupMember(d.gk, $('#mvToGk').value, $('#mvPid').value);
    else if (a === 'slot-clear-all') {
      const s0 = M.byId[d.sid]; if (!s0 || !need(can(s0.area, 'jz'))) return;
      const up = {}; for (const pid in (D().assign || {})[d.sid] || {}) if (RE_PID.test(pid)) Object.assign(up, { [`assign/${d.sid}/${pid}`]: null }, slotMetaNulls(D(), d.sid, pid));
      if (!Object.keys(up).length) return;
      store.update(Object.assign(up, logOp(s0.area, `${slotName(s0)}（已取消）移出全部殘留人員`, mkUndo(up)), touchArea(s0.area))); toast('已移出殘留人員');
    }
    else if (a === 'slot-last-year') { if (!lastSheet) sheetTrigger = ctlKey(t); bringLastYearSlot(d.sid); }
    else if (a === 'pick-ly-group') applyLastYearSlot(d.sid, +d.idx);
    else if (a === 'hold-set') holdSave(d.hk, d.key, d.m === 'later' ? 'later' : 'np'); // v23
    else if (a === 'hold-clear') holdSave(d.hk, d.key, null);
    else if (a === 'close-ly') { UI.lyPick = null; render(); }
    else if (a === 'slot-autofill') autoFillSlot(d.sid);
    else if (a === 'coord') {
      if (!me()) return toast('請先登入');
      if (!WORK_AREAS.includes(d.area) || !(+d.pid > 0)) return;
      const id = store.pushId();
      const label = String(d.label || '').slice(0, 120), msg = String(d.msg || '').slice(0, 300);
      store.update(Object.assign({ ['coord/' + id]: { area: d.area, pid: +d.pid, label, msg, uid: me().uid, name: String(me().name || '').slice(0, 40), at: Date.now(), st: 'open' } }, logOp(d.area, `${label} 請總召協調：${msg}`)));
      toast('已送給總召');
    }
    else if (a === 'coord-done') { if (need(isAdmin()) && RE_SID.test(d.id || '')) store.update({ [`coord/${d.id}/st`]: 'done', [`coord/${d.id}/doneBy`]: String(me().name || '').slice(0, 40) }); }
    // acks 只存 {st, by, at}，訊息由 engine 即時產生（P-02）
    else if (a === 'ack-issue') { if (need(isAdmin()) && RE_ACK.test(d.key || '')) { store.set(`acks/${d.key}`, { st: '接受例外', by: String(me().name || '').slice(0, 40), at: Date.now() }); toast('已標記為接受例外'); } }
    else if (a === 'unack-issue') {
      if (!need(isAdmin()) || !RE_ACK.test(d.key || '')) return;
      // 舊資料的鍵含「.」：一併刪除
      const up = { [`acks/${d.key}`]: null };
      for (const k in D().acks || {}) if (k !== d.key && E.normAckKey(k) === d.key && !/[.#$\[\]\/]/.test(k)) up['acks/' + k] = null;
      store.update(up); toast('已撤銷例外');
    }
    else if (a === 'clear-after') { if (need(isAdmin())) { store.update({ [`areas/${d.area}/after`]: 0, [`areas/${d.area}/changes`]: null }); toast(`已標記 ${d.area} 送出後變更為已看`); } }
    else if (a === 'toggle-a6-remind') { UI.a6RemindOpen = !UI.a6RemindOpen; render(); }
    else if (a === 'toggle-a6-pick') { UI.a6PickAreaOpen = !UI.a6PickAreaOpen; render(); }
    else if (a === 'copy-remind') { if (navigator.clipboard) navigator.clipboard.writeText(d.text).catch(() => {}); toast('已複製提醒訊息'); }
    else if (a === 'open-nom') { UI.b1NomOpen = true; render(); }
    else if (a === 'close-nom') { UI.b1NomOpen = false; render(); }
    else if (a === 'save-nom') {
      if (!need(isLead(d.area) || isAdmin())) return;
      if (!AREAS.includes(d.area)) return;
      store.update(Object.assign({ [`nominations/${d.area}`]: { leads: $('#nomLeads').value.trim().slice(0, 500), cooks: $('#nomCooks').value.trim().slice(0, 500), updatedBy: String(me().name || '').slice(0, 40), updatedAt: Date.now() } },
        logOp(d.area, `更新帶隊人與儲備廚師提名`)));
      UI.b1NomOpen = false; toast('已儲存提名');
    }
    else if (a === 'create-prop') createProposalFromForm(d.area);
    else if (a === 'toggle-add-opt') { UI.pAddOptOpen = !UI.pAddOptOpen; render(); }
    else if (a === 'add-prop-opt') addOptionToProposal(d.pid);
    else if (a === 'adopt-prop') adoptProposalOption(d.pid, d.oid);
    else if (a === 'revert-prop') revertProposal(d.pid);
    else if (a === 'send-talk') {
      if (!me()) return toast('請先登入');
      if (!propById(d.pid)) return;
      const el = $('#propTalkTxt');
      const txt = (el && el.value || '').trim().slice(0, 1000); if (!txt) return toast('請輸入留言內容');
      if (el) el.value = '';
      const tid = store.pushId(), area = isAdmin() ? '總召' : (myAreas()[0] || (myBoundPerson() && myBoundPerson().p ? myBoundPerson().p.a : ''));
      store.set(`proposals/${d.pid}/talk/${tid}`, { who: String(me().name || '').slice(0, 40), area: String(area || '').slice(0, 12), at: Date.now(), text: txt });
      toast('已送出留言');
    }
    else if (a === 'vote-prop') {
      if (!me()) return toast('請先登入');
      // #25(b)：只能由該區區長代表全區表態（總召代表「排班總召」）
      const okArea = d.area === '排班總召' ? isAdmin() : (AREAS.includes(d.area) && isLead(d.area));
      if (!need(okArea && propById(d.pid), '您不能代表這一區表態')) return;
      store.set(`proposals/${d.pid}/votes/${d.area}`, { st: String(d.st || '').slice(0, 20), by: String(me().name || '').slice(0, 40), at: Date.now() });
      toast(`已表態：${d.st}`);
    }
    else if (a === 'join') {
      if (!me() || !AREAS.includes(d.area) || memberOf(d.area)) return;
      store.set(`members/${d.area}/${me().uid}`, { name: String(me().name || '').slice(0, 40), role: 'sched', status: 'pending', at: Date.now() }); toast('已送出申請');
    }
    else if (a === 'approve') {
      if (!WORK_AREAS.includes(d.area) || !need(isLead(d.area) || isAdmin())) return;
      const m = memberOf(d.area, d.uid);
      if (!m || m.status !== 'pending') return toast('這筆申請已不存在或已處理');
      if (!confirm(`同意 ${m.name} 成為 ${d.area} 的排班人員？`)) return;
      // 只帶入允許的欄位（R-06：自行申請時塞入的其他欄位不會被帶進正式紀錄）
      const nm = { name: String(m.name || '').slice(0, 40), role: 'sched', status: 'ok', by: String(me().name || '').slice(0, 40), at: Date.now() };
      if (m.scope && typeof m.scope === 'object') nm.scope = Object.fromEntries(KINDS.filter(([k]) => m.scope[k] === true).map(([k]) => [k, true]));
      store.update(Object.assign({ [`members/${d.area}/${d.uid}`]: nm, ['sched/' + d.uid]: true }, logOp(d.area, `同意 ${nm.name} 成為排班人員`)));
    }
    else if (a === 'appoint') {
      if (assignAreaMember(d.area, d.uid, d.role, `指定 {name} 為 ${d.area} 的${d.role === 'lead' ? '區長' : '排班人員'}？`)) {
        UI.apptQ = ''; toast('已指定');
      }
    }
    else if (a === 'unmember') {
      const m = memberOf(d.area, d.uid); if (!m || !need(m.role === 'lead' ? isAdmin() : isLead(d.area) || isAdmin())) return;
      if (!confirm(`取消 ${m.name} 在 ${d.area} 的排班權限？`)) return;
      const still = WORK_AREAS.some((x) => x !== d.area && memberOf(x, d.uid) && memberOf(x, d.uid).status === 'ok');
      const stillLead = WORK_AREAS.some((x) => x !== d.area && memberOf(x, d.uid) && memberOf(x, d.uid).status === 'ok' && memberOf(x, d.uid).role === 'lead');
      const up = { [`members/${d.area}/${d.uid}`]: null };
      if (!still) up['sched/' + d.uid] = null;
      if (m.role === 'lead' && !stillLead) up['leads/' + d.uid] = null;
      store.update(Object.assign(up, logOp(d.area, `取消 ${m.name} 的排班權限`)));
    }
    else if (a === 'submit') { if (WORK_AREAS.includes(d.area) && need(isLead(d.area), '只有區長能送出')) { store.update(Object.assign({ ['areas/' + d.area]: { status: 'submitted', by: String(me().name || '').slice(0, 40), at: Date.now(), after: 0 } }, logOp(d.area, '送出給總召確認'))); toast('已送出'); } }
    else if (a === 'unsubmit') { if (WORK_AREAS.includes(d.area) && need(isLead(d.area)) && need(((D().areas || {})[d.area] || {}).status !== 'confirmed', '總召已確認，要修改請聯絡總召退回')) store.update(Object.assign({ ['areas/' + d.area]: { status: 'editing', by: String(me().name || '').slice(0, 40), at: Date.now() } }, logOp(d.area, '收回，繼續排'))); }
    else if (a === 'confirm-area') {
      if (!WORK_AREAS.includes(d.area) || !need(isAdmin())) return;
      if (!confirm(`確認 ${d.area} 的排班？`)) return;
      store.update(Object.assign({ ['areas/' + d.area]: { status: 'confirmed', by: String(me().name || '').slice(0, 40), at: Date.now(), after: 0 } }, logOp(d.area, '總召確認')));
    }
    else if (a === 'return-area') { if (WORK_AREAS.includes(d.area) && need(isAdmin())) { const why = String(prompt('退回的原因（會記在改動紀錄）') || '').slice(0, 200); store.update(Object.assign({ ['areas/' + d.area]: { status: 'editing', by: String(me().name || '').slice(0, 40), at: Date.now() } }, logOp(d.area, '總召退回' + (why ? '：' + why : '')))); } }
    else if (a === 'undo') {
      // #7、#22、R-01：白名單路徑、比對現值、不可重複、依每個路徑檢查權限、先確認
      const l = (D().log || {})[d.id]; if (!l) return;
      if (l.undone) return toast('這一筆已經復原過了');
      if (!need(canUndo(l), '您不能復原這一筆')) return;
      const list = normUndo(l.undo);
      const conflict = list.filter((u) => !sameVal(getPath(D(), u.p), u.a));
      if (conflict.length) return toast(`有 ${conflict.length} 處在這之後已被改過，無法自動復原，請手動調整`);
      const desc = list.map((u) => { const k = u.p.split('/'); const who = RE_PID.test(k[2] || '') && M.pById[+k[2]] ? M.pById[+k[2]].n : ''; const where = k[0] === 'assign' && M.byId[k[1]] ? slotName(M.byId[k[1]]) : gmOf(k[1]) ? gmOf(k[1]).name : k[1]; return `・${where} ${who}：${u.v == null ? '移除' : '恢復'}`; });
      list.forEach((u, i) => { const k = u.p.split('/'); if (k[0] === 'hold') desc[i] = `・${k[1] === 's' && M.byId[k[2]] ? slotName(M.byId[k[2]]) : gmOf(k[2]) ? gmOf(k[2]).name : k[2]} 排人狀態：${u.v == null ? '恢復正常排人' : '恢復「' + E.holdLabel(u.v) + '」'}`; }); // v23
      list.forEach((u, i) => { const k = u.p.split('/'); if (k[0] === 'slotMeta' && M.byId[k[1]]) { const nm = (M.pById[+k[3]] || {}).n || ''; const what = k[2] === 'leadPid' ? '小組長' : k[2] === 'roles' ? nm + ' 負責角色' : k[2] === 'leads' ? nm + ' 小組長' : k[2] === 'team' ? nm + ' 隊別' : k[2] === 'teams' ? '隊數' : '帶隊方式'; const val = k[2] === 'leadMode' ? (u.v == null ? '恢復預設' : '恢復「' + (LEAD_MODE_TXT[u.v] || u.v) + '」') : k[2] === 'teams' ? (u.v == null ? '恢復 2 隊' : '恢復 ' + u.v + ' 隊') : k[2] === 'team' ? (u.v == null ? '恢復未分隊' : '恢復第 ' + u.v + ' 隊') : (u.v == null ? '移除' : '恢復'); desc[i] = `・${slotName(M.byId[k[1]])} ${what}：${val}`; } }); // v23 忠恕輪值職務／v31 多位小組長
      if (!confirm(`復原「${l.msg}」？會改動：\n${desc.slice(0, 20).join('\n')}${desc.length > 20 ? '\n…共 ' + desc.length + ' 處' : ''}`)) return;
      const up = {};
      for (const u of list) up[u.p] = u.v;
      const areas = uniq(list.map((u) => u.info.area));
      store.update(Object.assign(up, { [`log/${d.id}/undone`]: String(me().name || '').slice(0, 40) }, logOp(l.area, `復原「${l.msg}」`), ...areas.map((x) => touchArea(x)))); toast('已復原');
    }
  });

  function updateSearchDom(k, val) {
    if (window.TDConsole && typeof window.TDConsole.handleSearchInput === 'function' && window.TDConsole.handleSearchInput(k, val, consoleCtx())) return;
    if (window.TDRuntime && typeof window.TDRuntime.handleSearchInput === 'function' && window.TDRuntime.handleSearchInput(k, val, consoleCtx())) return;
    if (k === 'q' || k === 'outQ') updateFinderDom();
    else if (k === 'apptQ') { const el = document.getElementById('appt'); if (el && apptArea) el.innerHTML = renderApptHits(apptArea); }
    else if (k === 'bindQ') { const el = document.getElementById('bindHits'); if (el) el.innerHTML = renderBindHits(); }
    else if (k === 'famQ') { const el = document.getElementById('famHits'); if (el) el.innerHTML = renderFamHits(); }
    else if (k === 'guestQ') { const el = document.getElementById('guestHits'); if (el) el.innerHTML = renderGuestHits(); }
    else if (k === 'sysQ') { const el = document.getElementById('sysUserList'); if (el) el.innerHTML = renderSysUserList(); }
  }

  document.addEventListener('compositionstart', () => {
    isComposing = true;
  });
  document.addEventListener('compositionend', (ev) => {
    isComposing = false;
    const k = ev.target && ev.target.dataset && ev.target.dataset.input;
    if (k) {
      const val = ev.target.value.trim();
      if (k in UI) UI[k] = val;
      UI.showAll = false;
      updateSearchDom(k, val);
    }
    if (pendingRender) {
      pendingRender = false;
      render();
    }
  });
  document.addEventListener('input', (ev) => {
    if (ev.isComposing || isComposing) return;
    const k = ev.target && ev.target.dataset && ev.target.dataset.input;
    if (!k) return;
    const val = ev.target.value.trim();
    if (k in UI) UI[k] = val;
    UI.showAll = false;
    updateSearchDom(k, val);
  });

  document.addEventListener('change', (ev) => { try { onChange(ev); } finally { flushDeferred(); } });
  // 下拉選單失去焦點後，補做操作期間延後的重繪
  document.addEventListener('focusout', (ev) => {
    if (pendingRender && ev.target && ev.target.tagName === 'SELECT') setTimeout(() => { if (pendingRender && !selectFocused()) flushDeferred(); }, 0);
  });
  function onChange(ev) {
    const t = ev.target, a = t.dataset && t.dataset.actChange; if (!a) return;
    const d = t.dataset;
    if (window.TDConsole && typeof window.TDConsole.handleChange === 'function' && window.TDConsole.handleChange(a, t, d, ev, consoleCtx())) return;
    if (window.TDRuntime && typeof window.TDRuntime.handleChange === 'function' && window.TDRuntime.handleChange(a, t, d, ev, consoleCtx())) return;
    if (a === 'outArea') { UI.outArea = t.value; render(); }
    else if (a === 'a-area') { location.hash = '#/a/' + t.value; }
    else if (a === 'b1-area') { location.hash = '#/b1/' + t.value; }
    else if (a === 'b1-cook') { UI.b1ShowCook = t.checked; render(); }
    else if (a === 'slead-set') setSlotLead(d.sid, t.value && RE_PID.test(t.value) ? +t.value : 0); // v23 忠恕小組長
    else if (a === 'smode-set') { if (RE_SID.test(d.sid || '') && LEAD_MODES.includes(t.value)) setSlotLeadMode(d.sid, t.value); else render(); } // v31 帶隊方式
    else if (a === 'role-one') {
      // v23 廚務單選角色（主廚／大廚／二廚）
      if (!RE_PID.test(d.pid || '') || !saveRoles(d.gk, +d.pid, t.value)) render();
    }
    else if (a === 'role-sub') {
      const ed = UI.roleEd, gm = gmOf(d.gk); if (!gm || !ed || ed.gk !== d.gk) return;
      const it = roleCatOf(gm.cat).list.find(([b]) => b === d.role); if (!it) return;
      const v = it[1] && it[1].includes(t.value) ? `${d.role}(${t.value})` : d.role;
      ed.draft = ed.draft.map((r) => (roleBase(r) === d.role ? v : r));
      render();
    }
    else if (a === 'scope') {
      if (!need(isLead(d.area) || isAdmin())) return render();
      const m = memberOf(d.area, d.uid); if (!m || !KINDS.some(([k]) => k === d.k)) return render();
      const sc = Object.fromEntries(KINDS.map(([k]) => [k, m.scope ? m.scope[k] === true : true]));
      sc[d.k] = t.checked;
      const all = KINDS.every(([k]) => sc[k]);
      store.set(`members/${d.area}/${d.uid}/scope`, all ? null : sc);
    }
    else if (a === 'pov-off' || a === 'pov' || a === 'pov-months') {
      const p = M.pById[+d.pid]; if (!p || !need(can(p.a, 'pov'))) return render();
      const o = Object.assign({}, (D().pov || {})[p.id] || {});
      if (a === 'pov-off') o.off = t.checked; else if (a === 'pov-months') o.months = t.value.split(/[\s,，、]+/).map(Number).filter((n) => n >= 1 && n <= 12);
      else if (d.k === 'cap') o.cap = t.value === '' ? '' : Math.max(0, Math.min(99, Math.round(+t.value) || 0));
      else if (d.k === 'note') o.note = String(t.value || '').slice(0, 200);
      else return render();
      for (const k of Object.keys(o)) if (o[k] === '' || o[k] === false || (Array.isArray(o[k]) && !o[k].length)) delete o[k];
      store.update(Object.assign({ ['pov/' + p.id]: Object.keys(o).length ? o : null }, logOp(p.a, `更新 ${p.n} 的人員狀態`)));
    }
  }

  window.addEventListener('hashchange', render);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      const sh = document.querySelector('#app .sheet'); if (!sh) return;
      const f = [...sh.querySelectorAll('button,a[href],input,select,textarea,summary,[tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled);
      const list = f.length ? f : [sh];
      const first = list[0], last = list[list.length - 1], act = document.activeElement;
      if (!sh.contains(act)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && (act === first || act === sh)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && act === last) { e.preventDefault(); first.focus(); }
      return;
    }
    if (e.key === 'Escape') {
      if (UI.person) { UI.person = null; render(); }
      else if (UI.lyPick) { UI.lyPick = null; render(); }
      else if (UI.acctOpen) { UI.acctOpen = false; render(); }
      else if (window.TDConsole && window.TDConsole.closeSheet && window.TDConsole.closeSheet()) render();
    }
  });

  store.onChange(onStoreChange);
  store.init().then(() => {
    if (store.mode === 'local' && !(store.data.meta || {}).seeded) seedDefaults();
    else if (store.mode === 'local' && !Object.keys(store.data.proposals || {}).length) {
      const initP = buildInitialProposals(), up = {};
      for (const id in initP) up['proposals/' + id] = initP[id];
      store.update(up);
    }
    render();
  }).catch((e) => { $('#app').innerHTML = `<div class="iss bad">無法啟動：${esc(e.message)}</div>`; });
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    // N-2：有新版 Service Worker 接手時提示重新整理（第一次安裝沒有舊 controller，不提示）
    const hadController = !!navigator.serviceWorker.controller;
    let updShown = false;
    const showUpdateBar = () => {
      if (updShown || !hadController || document.getElementById('upd-bar')) return;
      updShown = true;
      const bar = document.createElement('div');
      bar.id = 'upd-bar'; bar.className = 'updbar'; bar.setAttribute('role', 'alert');
      bar.innerHTML = '<span>有新版，請重新整理</span><button type="button" class="btn sm" id="upd-reload">重新整理</button>';
      document.body.appendChild(bar);
      document.getElementById('upd-reload').addEventListener('click', () => location.reload());
    };
    navigator.serviceWorker.addEventListener('controllerchange', showUpdateBar);
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (nw) nw.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBar(); });
      });
    }).catch(() => { });
  }
  window.__td = {
    store, E,
    get M() { return M; }, get ISS() { return ISS; },
    recompute: () => recompute(true), seedDefaults, areaStats, areaMetrics,
    simulateProposalOption, buildInitialProposals,
    autoApproveBind, setAutoApproveBind, adminSyncMap, ensureAdminNodes, canUndo, normUndo, mkUndo, isPreFor, canConfirmPre, confirmPre,
    bindPersonToMe, applyNewPerson, toggleFamily, approveBind,
    bringLastYearGroup, suggestGroupRoles, saveRoles, groupRolesMap, moveGroupMember,
    bringLastYearSlot, autoFillSlot, adoptProposalOption, revertProposal,
    consoleCtx, isLargeMode, toggleLargeMode,
    detectRole, activeRole, roleBadges,
    isSysAdmin, isCoordAdmin, isAdmin, collectAllAccounts,
    jtAllReqs, jtPending, jtHelpAreas, jtCanRemoveHelp, jtProg, jtOtherLabel, jtRemindHtml, jtSlotBlock
  };
})();
