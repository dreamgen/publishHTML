/* 天達排班協作 — 階段三（00 系統總覽、A1–A5 年度排班控制台）
 * 透過 window.TDConsole 與 app.js（@ux 主框架）對接，僅讀寫標準 store 路徑（含 rules/、meta/published 等）。
 */
(function () {
  'use strict';

  const ROUTES = ['overview', 'a1', 'a2', 'a3', 'a4', 'a5'];
  const LOC_OPTS = ['天達堂', '玉和講堂', '道院', '會館', '德光', '各區'];
  // 模組層級的跳脫（C-18：資料庫來的值插入 HTML 前一律跳脫）
  const h = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const CUI = {
    a1: {
      plan: 'C',
      scope: 'all',
      scopeMonth: '2027-03',
      scopeArea: '瑞芳',
      layer: 'individual',
      shortage: 'gap',
      keepLocked: true,
      includeSubmitted: false,
      simBusy: false,
      prefAff: true,
      noViol: true,
      newTrainee: false,
      openDiag: ''
    },
    a2: {
      month: '',
      area: '',
      cat: '',
      only: '',
      q: '',
      mode: 'list',
      selId: '',
      addOpen: false,
      showAllStaff: false,
      showAllCands: false,
      crossCands: false,
      loadOpen: true,
      loadScope: 'year',
      note: null,
      // v25 排區公告與微調：雙表互換（各表獨立篩選）、細項對話框、操作紀錄、公告面板、看公告版
      dual: { L: { area: '', cat: '', only: '', q: '' }, R: { area: '', cat: '', only: '', q: '' } },
      selL: '', selR: '', dlg: '', logOpen: false, pubOpen: false, notifyOff: {}, viewLive: false
    },
    a3: {
      q: '',
      chip: '全部',
      area: '',
      selPid: 0,
      showAllPeople: false
    },
    a4: {
      simRule: 'wdMax',
      simVal: '2',
      simResult: null,
      verOpen: false,
      prevSev: {}
    },
    a5: {
      chapters: { toc: true, ch1: true, ch2: true, ch3: true, ch4: true, ch5: true, ch6: true, ch7: true, ch8: true }, // v28：依 115 年手冊章節
      cover: true,      // v27：優化版加印封面
      startPage: '48',
      fontSize: 'std',
      printDate: '中華民國 116 年 1 月',
      lunar: true,
      catColor: true,
      chNote: true,
      qr: true,
      twoCharSpace: false,
      previewMode: '', // '' | 'preview' | 'draft' | 'final' | 'single' | 'areas'
      singleCh: 'ch1',
      preNotes: {}
    }
  };

  /* ---------------- 共用索引與小工具 ---------------- */

  function buildIndexes(ctx) {
    const bySlot = {};
    const byPid = {};
    for (const c of ctx.ISS || []) {
      for (const sid of c.slots || []) (bySlot[sid] = bySlot[sid] || []).push(c);
      if (c.pid != null) (byPid[c.pid] = byPid[c.pid] || []).push(c);
    }
    return { bySlot, byPid };
  }

  const rec = (ctx, kind, key, pid) => ((ctx.D()[kind] || {})[key] || {})[pid];

  function gmOf(ctx, gk) {
    return (ctx.E.GROUP_META_BY_ID || {})[gk] || null;
  }

  function kindOfGroup(gk) {
    return String(gk || '').split('_')[0];
  }

  function monthLabel(ym) {
    if (ym === '117') return '117 年 1–2 月';
    const [y, m] = String(ym).split('-').map(Number);
    return (y - 1911) + ' 年 ' + m + ' 月';
  }

  function allMonths(ctx) {
    const s = new Set();
    for (const sl of (ctx.M ? ctx.M.slots : ctx.BASE.slots)) {
      if (sl.d) s.add(sl.d.slice(0, 7));
    }
    return [...s].sort();
  }

  function slotMonthMatch(s, mFilter) {
    if (!mFilter) return true;
    if (mFilter === '117') return s.d.startsWith('2028-');
    if (/^\d+$/.test(mFilter)) return s.d.startsWith('2027-' + String(mFilter).padStart(2, '0'));
    return s.d.slice(0, 7) === mFilter;
  }

  /* C-16：農曆改用內建查表（116 年 2027-01-01～2028-02-29 範圍），不依賴瀏覽器 Intl（春節前後 Intl 會差一天）。
   * 來源：lunardate 套件，並以 lunarcalendar 套件逐日比對 2027-01-01～2028-02-29 共 425 天，皆一致。
   * 每一項＝[農曆月初一的西曆日期, 月份]（此範圍內沒有閏月）；超出範圍回傳空字串，不顯示農曆。 */
  const LUNAR_MONTH_STARTS = [
    ['2026-12-09', 11], ['2027-01-08', 12], ['2027-02-06', 1], ['2027-03-08', 2], ['2027-04-07', 3], ['2027-05-06', 4],
    ['2027-06-05', 5], ['2027-07-04', 6], ['2027-08-02', 7], ['2027-09-01', 8], ['2027-09-30', 9], ['2027-10-29', 10],
    ['2027-11-28', 11], ['2027-12-28', 12], ['2028-01-26', 1], ['2028-02-25', 2]
  ];
  const LUNAR_MONTH_NAMES = ['', '正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '臘月'];
  const LUNAR_DAY_NAMES = ['', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十', '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];
  const LUNAR_LAST = '2028-03-23'; // 最後一個月份起點 + 28 天（任一月長都有效）
  function fmtLunar(d) {
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d) || d < LUNAR_MONTH_STARTS[0][0] || d > LUNAR_LAST) return '';
    let i = LUNAR_MONTH_STARTS.length - 1;
    while (i > 0 && LUNAR_MONTH_STARTS[i][0] > d) i--;
    const days = Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(LUNAR_MONTH_STARTS[i][0] + 'T00:00:00Z')) / 86400000) + 1;
    if (days < 1 || days > 30) return '';
    return LUNAR_MONTH_NAMES[LUNAR_MONTH_STARTS[i][1]] + LUNAR_DAY_NAMES[days];
  }

  /** 兩個字的姓名中間加全形空格對齊 */
  // v23 負責角色／負責職掌：組別勤務的名單在姓名後加「(主廚・組長)」；依日期勤務不加
  function roleSuffix(ctx, s, pid) {
    const TR = window.TDRoles;
    if (TR && s && !s.groupKey && TR.isJzSlot && TR.isJzSlot(s)) {
      // v23 忠恕輪值：slotMeta/{sid}（負責角色、指定小組長），例「林小明(導覽)」「王大華(小組長)」
      const sm = ((ctx.D().slotMeta || {})[s.id]) || {}, pids = (ctx.M.asg[s.id] || { p: [] }).p;
      const rm = TR.rolesFromMeta(sm, pids);
      const leads = TR.leadInfo ? TR.leadInfo(s, sm, pids).leads : (sm.leadPid != null ? [+sm.leadPid] : []); // v31 多位小組長
      return TR.roleNote(rm[+pid], leads.includes(+pid) && pids.includes(+pid), '小組長');
    }
    if (!TR || !s || !s.groupKey) return '';
    const memIds = (ctx.E.getState().groups || {})[s.groupKey] || [];
    const rm = TR.rolesFromMeta((ctx.D().groupMeta || {})[s.groupKey] || {}, memIds);
    const lead = ctx.groupLead ? ctx.groupLead(s.groupKey) : null;
    return TR.roleNote(rm[+pid], !!(lead && lead.id === +pid));
  }
  function fmtPrintName(name, twoCharSpace) {
    const s = String(name == null ? '' : name).trim();
    if (twoCharSpace && s.length === 2) return s[0] + '　' + s[1];
    return s;
  }

  /* ================================================================
   * QR 碼產生器（C-07）：ISO/IEC 18004、位元組模式、糾錯等級 M、版本 1–10，純 JS、無外部相依。
   * 已用 pyzbar 解碼驗證（findings/phase2b-test.js）。
   * ================================================================ */
  const QRGen = (function () {
    const ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
    const NUM_BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
    const gfMul = (x, y) => {
      let z = 0;
      for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; }
      return z & 0xFF;
    };
    const rawModules = (v) => {
      let r = (16 * v + 128) * v + 64;
      if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; }
      return r;
    };
    const alignPos = (v) => {
      if (v === 1) return [];
      const n = Math.floor(v / 7) + 2, size = v * 4 + 17;
      const step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;
      const res = [6];
      for (let pos = size - 7; res.length < n; pos -= step) res.splice(1, 0, pos);
      return res;
    };
    const rsDivisor = (deg) => {
      const r = new Array(deg).fill(0); r[deg - 1] = 1;
      let root = 1;
      for (let i = 0; i < deg; i++) {
        for (let j = 0; j < deg; j++) { r[j] = gfMul(r[j], root); if (j + 1 < deg) r[j] ^= r[j + 1]; }
        root = gfMul(root, 2);
      }
      return r;
    };
    const rsRemainder = (data, div) => {
      const r = div.map(() => 0);
      for (const b of data) {
        const f = b ^ r.shift(); r.push(0);
        div.forEach((c, i) => { r[i] ^= gfMul(c, f); });
      }
      return r;
    };
    // 文字轉 UTF-8 位元組（N-9）：優先用 TextEncoder，沒有時退回 encodeURIComponent
    const utf8 = (s) => {
      s = String(s);
      if (typeof TextEncoder === 'function') return Array.from(new TextEncoder().encode(s));
      const a = []; const u = encodeURIComponent(s);
      for (let i = 0; i < u.length; i++) { if (u[i] === '%') { a.push(parseInt(u.substr(i + 1, 2), 16)); i += 2; } else a.push(u.charCodeAt(i)); }
      return a;
    };
    // 含非 ASCII 位元組時加 ECI（編碼 26＝UTF-8），讀碼器不會再猜成 Shift-JIS 等編碼
    const eciBits = (bytes) => (bytes.some((b) => b > 127) ? 12 : 0);
    const MAX_VER = 10;
    /** 這段文字最多可編碼的位元組數（版本 10、糾錯 M、位元組模式）；含 ECI 時少 2 個 */
    const capacity = (nonAscii) => Math.floor((Math.floor(rawModules(MAX_VER) / 8) - ECC_PER_BLOCK[MAX_VER] * NUM_BLOCKS[MAX_VER]) * 8 - 4 - 16 - (nonAscii ? 12 : 0)) / 8 | 0;
    /** 檢查文字能不能放進 QR：回傳 { ok, bytes, max } */
    function check(text) {
      const b = utf8(text), e = eciBits(b);
      return { ok: b.length <= capacity(!!e), bytes: b.length, max: capacity(!!e) };
    }

    /** 回傳 { size, modules: boolean[][], version } 或 null（內容太長） */
    function encode(text) {
      const bytes = utf8(text);
      let ver = 1, dataCw = 0;
      for (; ver <= 10; ver++) {
        dataCw = Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[ver] * NUM_BLOCKS[ver];
        if (eciBits(bytes) + 4 + (ver < 10 ? 8 : 16) + bytes.length * 8 <= dataCw * 8) break;
      }
      if (ver > 10) return null;
      const bits = [];
      const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
      if (eciBits(bytes)) { push(7, 4); push(26, 8); }
      push(4, 4); push(bytes.length, ver < 10 ? 8 : 16);
      bytes.forEach((b) => push(b, 8));
      push(0, Math.min(4, dataCw * 8 - bits.length));
      while (bits.length % 8) bits.push(0);
      for (let pad = 0xEC; bits.length < dataCw * 8; pad ^= 0xEC ^ 0x11) push(pad, 8);
      const data = [];
      for (let i = 0; i < bits.length; i += 8) { let b = 0; for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]; data.push(b); }

      // 分塊、加糾錯碼、交錯
      const nb = NUM_BLOCKS[ver], eccLen = ECC_PER_BLOCK[ver], raw = Math.floor(rawModules(ver) / 8);
      const nShort = nb - (raw % nb), shortLen = Math.floor(raw / nb);
      const div = rsDivisor(eccLen), blocks = [];
      for (let i = 0, k = 0; i < nb; i++) {
        const dat = data.slice(k, k + shortLen - eccLen + (i < nShort ? 0 : 1)); k += dat.length;
        const ecc = rsRemainder(dat, div);
        if (i < nShort) dat.push(0);
        blocks.push(dat.concat(ecc));
      }
      const all = [];
      for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - eccLen || j >= nShort) all.push(b[i]); });

      // 繪製
      const size = ver * 4 + 17;
      const mod = Array.from({ length: size }, () => new Array(size).fill(false));
      const fn = Array.from({ length: size }, () => new Array(size).fill(false));
      const setFn = (x, y, dark) => { mod[y][x] = !!dark; fn[y][x] = true; };
      for (let i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
      const finder = (cx, cy) => {
        for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy;
          if (x >= 0 && x < size && y >= 0 && y < size) setFn(x, y, dist !== 2 && dist !== 4);
        }
      };
      finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
      const ap = alignPos(ver);
      for (let i = 0; i < ap.length; i++) for (let j = 0; j < ap.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === ap.length - 1) || (i === ap.length - 1 && j === 0)) continue;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFn(ap[i] + dx, ap[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
      const drawFormat = (mask) => {
        const d = (0 << 3) | mask; // 糾錯等級 M 的格式位元為 00
        let rem = d;
        for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
        const f = ((d << 10) | rem) ^ 0x5412;
        const bit = (i) => ((f >>> i) & 1) !== 0;
        for (let i = 0; i <= 5; i++) setFn(8, i, bit(i));
        setFn(8, 7, bit(6)); setFn(8, 8, bit(7)); setFn(7, 8, bit(8));
        for (let i = 9; i < 15; i++) setFn(14 - i, 8, bit(i));
        for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, bit(i));
        for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, bit(i));
        setFn(8, size - 8, true);
      };
      drawFormat(0);
      if (ver >= 7) {
        let rem = ver;
        for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
        const v = (ver << 12) | rem;
        for (let i = 0; i < 18; i++) {
          const dark = ((v >>> i) & 1) !== 0, a = size - 11 + (i % 3), b = Math.floor(i / 3);
          setFn(a, b, dark); setFn(b, a, dark);
        }
      }
      // 放入資料（之字形）
      let bi = 0;
      for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
          const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vert : vert;
          if (!fn[y][x] && bi < all.length * 8) { mod[y][x] = ((all[bi >>> 3] >>> (7 - (bi & 7))) & 1) !== 0; bi++; }
        }
      }
      const applyMask = (m) => {
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
          let inv;
          switch (m) {
            case 0: inv = (x + y) % 2 === 0; break;
            case 1: inv = y % 2 === 0; break;
            case 2: inv = x % 3 === 0; break;
            case 3: inv = (x + y) % 3 === 0; break;
            case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
            case 5: inv = (x * y) % 2 + (x * y) % 3 === 0; break;
            case 6: inv = ((x * y) % 2 + (x * y) % 3) % 2 === 0; break;
            default: inv = ((x + y) % 2 + (x * y) % 3) % 2 === 0;
          }
          if (inv && !fn[y][x]) mod[y][x] = !mod[y][x];
        }
      };
      const penalty = () => {
        let p = 0, dark = 0;
        const lines = [];
        for (let y = 0; y < size; y++) { lines.push(mod[y].map((v) => (v ? '1' : '0')).join('')); }
        for (let x = 0; x < size; x++) { let c = ''; for (let y = 0; y < size; y++) c += mod[y][x] ? '1' : '0'; lines.push(c); }
        for (const ln of lines) {
          for (const m of ln.match(/0{5,}|1{5,}/g) || []) p += 3 + (m.length - 5);
          for (const pat of ['10111010000', '00001011101']) { let at = ln.indexOf(pat); while (at >= 0) { p += 40; at = ln.indexOf(pat, at + 1); } }
        }
        for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
          const c = mod[y][x];
          if (c === mod[y][x + 1] && c === mod[y + 1][x] && c === mod[y + 1][x + 1]) p += 3;
        }
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (mod[y][x]) dark++;
        const total = size * size;
        p += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
        return p;
      };
      let best = 0, bestP = Infinity;
      for (let m = 0; m < 8; m++) {
        applyMask(m); drawFormat(m);
        const p = penalty();
        if (p < bestP) { best = m; bestP = p; }
        applyMask(m);
      }
      applyMask(best); drawFormat(best);
      return { size, version: ver, modules: mod };
    }

    /** 轉成 SVG（含 4 模組空白邊）；內容太長回傳空字串 */
    function toSvg(text, px, label) {
      const q = encode(text);
      if (!q) return '';
      const n = q.size + 8;
      let d = '';
      for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.modules[y][x]) d += `M${x + 4} ${y + 4}h1v1h-1z`;
      return `<svg class="qr-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${px}" height="${px}" role="img" aria-label="${h(label || 'QR 碼')}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
    }
    return { encode, toSvg, check, capacity };
  })();

  function fmtDelta(n, label) {
    if (!n) return `${label} 0`;
    return `${label} ${n > 0 ? '＋' + n : '−' + Math.abs(n)}`;
  }

  function personWeekdayDays(ctx, pid) {
    const M = ctx.M;
    const list = M.personSlots[pid] || [];
    const seen = new Set();
    let w = 0;
    for (const s of list) {
      for (let x = s.ds; x <= s.de; x++) {
        const k = ctx.E.ds(x);
        const wd = ctx.E.wdOf(k);
        if (wd >= 1 && wd <= 5 && !M.holidays.has(k) && !seen.has(x)) {
          seen.add(x);
          w++;
        }
      }
    }
    return w;
  }

  function personStatusText(ctx, p) {
    const o = (ctx.D().pov || {})[p.id] || {};
    if (o.status && o.status !== '正常') return o.status;
    if (p.off) return '不再排班';
    if (p.months && p.months.length) return `暫停 ${p.months.join('、')} 月`;
    if (p.wdCap === 0) return '只排假日';
    if (p.cap && p.cap <= 4) return `限量 ${p.cap} 次`;
    if (p.src === 'N' || p.trainee) return '新人見習';
    if (p.age && p.age >= ctx.M.R.p.oldAge) return `${h(+p.age || '')} 歲`;
    return '正常';
  }

  function cloneEngineState(ctx) {
    const E = ctx.E;
    const baseSt = E.getState();
    const d = ctx.D();
    const simSt = {
      rules: E.mergeRules(d.rules),
      slotMeta: baseSt.slotMeta || {}, // v31 指定小組長／分隊影響 P12–P14
      // 以 app.js recompute() 清理過的 edits／extra 為準（X-03）
      edits: Object.assign({}, baseSt.edits || {}),
      extra: Object.assign({}, baseSt.extra || {}),
      groups: {},
      slotMod: {},
      assign: {},
      addedPeople: (baseSt.addedPeople || []).slice(),
      hold: baseSt.hold || { s: {}, g: {} }, // v23 排人狀態
      peopleEdits: Object.assign({}, baseSt.peopleEdits || {}),
      pov: Object.assign({}, baseSt.pov || {}),
      acks: Object.assign({}, baseSt.acks || {})
    };
    for (const gk in baseSt.groups || {}) simSt.groups[gk] = (baseSt.groups[gk] || []).slice();
    for (const sid in baseSt.assign || {}) {
      simSt.assign[sid] = {
        p: (baseSt.assign[sid].p || []).slice(),
        lk: (baseSt.assign[sid].lk || []).slice()
      };
    }
    return { baseSt, simSt };
  }

  function unseededBanner(ctx) {
    if ((ctx.D().meta || {}).seeded) return '';
    return `<section class="card warnbox">
      <div class="row-h">
        <div><b>尚未初始化 116 年度基準資料</b><div class="muted small">建議先至工作區首頁初始化 115 組別名單與初始提案，或直接於此頁產生初版。</div></div>
        <a class="btn sm pri" href="#/">前往首頁初始化</a>
      </div>
    </section>`;
  }

  /* ---- 共用：定版鎖定、唯讀提示、可捲動區、版面用的小段樣式 ---- */
  const isPub = (ctx) => !!(ctx.isPublished && ctx.isPublished());
  /** C-02：定版後 A1–A4 的寫入端一律擋下（回傳 true＝已擋，呼叫端直接 return） */
  function writeBlocked(ctx, what) {
    if (!isPub(ctx)) {
      // v25：A2「看公告版」是唯讀檢視，調整請切回草稿
      if (a2LiveRO(ctx) && ctx.route && (ctx.route() || {}).v === 'a2') { ctx.toast(`目前在看已公告版本（唯讀），請先按「回到草稿」再${what || '修改'}`); return true; }
      return false;
    }
    ctx.toast(`已定版鎖定，無法${what || '修改'}：定版後的異動請走調度台並留紀錄，或由總召先到 A5 解除定版`);
    return true;
  }
  const pubVersionOf = (ctx) => { const p = (ctx.D().meta || {}).published; return p && p.version ? p.version : ''; };
  /** 頁首橫幅：定版鎖定／唯讀說明（C-02、C-21） */
  function modeBanner(ctx, adminOnlyText) {
    let out = '';
    if (isPub(ctx)) {
      out += `<section class="card warnbox no-print" role="status"><b>已定版鎖定（${h(pubVersionOf(ctx))}）</b>
        <div class="small muted">本頁的寫入功能已停用。定版後的異動請走調度台並留紀錄；若要重新排班，請總召先到 <a href="#/a5">A5</a> 解除定版。</div></section>`;
    }
    if (adminOnlyText && !ctx.isAdmin()) {
      out += `<section class="card no-print" role="note"><div class="small muted">唯讀：${h(adminOnlyText)}</div></section>`;
    }
    return out;
  }
  /** 可捲動表格區（UI-07：鍵盤可聚焦、有名稱） */
  const tw = (label, inner, cls) => `<div class="table-wrap ${cls || ''}" tabindex="0" role="region" aria-label="${h(label)}">${inner}</div>`;
  /** 版面用樣式（手機：回到列表按鈕、橫捲提示；與 styles.css 無衝突，另見 NOTES-2B） */
  const CONSOLE_CSS = `<style>
    .insp-back{display:none}
    .scroll-hint{display:none;font-size:12px;color:var(--muted)}
    .out-row{display:flex;flex-wrap:wrap;gap:10px;padding:10px 0;border-top:1px solid var(--sunk);align-items:center;justify-content:space-between}
    .out-row .btn{white-space:normal;max-width:100%}
    .out-row > div{min-width:0;flex:1 1 200px}
    @media (max-width:768px){.insp-back{display:inline-flex}.scroll-hint{display:block}}
  </style>`;
  /** 手機：點選勤務格／人員後捲到右側（下方）檢視器 */
  function scrollToInspector() {
    try {
      if (typeof window === 'undefined' || !window.matchMedia || !window.matchMedia('(max-width: 768px)').matches) return;
      const el = document.querySelector('.inspector');
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { }
  }
  function scrollToList(id) {
    try { const el = document.getElementById(id); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { }
  }
  /** 活動類別底色（C-26；115 手冊以類別區分顏色，列印時強制印出底色） */
  const CAT_COLORS = { 廚務: '#fde3cf', 會館輪廚: '#fbd9b5', 環境整理: '#dcefd5', 服務: '#d6e8f7', 禮節: '#eadcf4', 洗碗: '#d9ecee', 忠恕: '#fff1bf', 大典前晚: '#f6d6d6', 協辦: '#e6eaed', 交通: '#d8e3f0' };
  const catBg = (cat) => CAT_COLORS[String(cat || '').startsWith('忠恕') ? '忠恕' : cat] || '#eef1ef';

  /* ================================================================
   * 00 系統總覽與情境對照 (#/overview)
   * ================================================================ */

  function renderOverview(ctx) {
    const { M, ISS, esc, draftVer, defaultArea, wsHeader, cnt, tag } = ctx;
    const curArea = defaultArea();
    const liveSlots = M ? M.slots.filter((s) => !s.cancel) : ctx.BASE.slots;
    const c = cnt(ISS);
    const openProps = Object.values(ctx.D().proposals || {}).filter((p) => p && p.status !== 'resolved').length;
    const pub = (ctx.D().meta || {}).published;

    const steps = [
      { n: '01', when: '10 月前', t: '資料彙整', d: '匯入行事曆、名冊、固定組別與問卷限制。', where: 'A1 年度控制台', href: '#/a1', cls: 'done' },
      { n: '02', when: '10 月初', t: '規則與試算', d: '設定 A/P 規則、同日兼職矩陣與平日上限試算。', where: 'A4 規則與試算', href: '#/a4', cls: 'done' },
      { n: '03', when: '10 月中', t: '產生初版', d: '比較 A/B/C 三方案，產生排到區組與人員的初版。', where: 'A1 初版產生', href: '#/a1', cls: 'cur' },
      { n: '04', when: '10 月底', t: '各區調整提案', d: '各區檢視負擔，換日、換區或請求支援先試算影響。', where: 'B1–B2 討論平台', href: '#/b1/' + curArea, cls: '' },
      { n: '05', when: '11 月上旬', t: '區內排人', d: '各區手機排組員與依日期勤務、確認預排、分工送出。', where: 'B3–B6 手機排人', href: '#/a/' + curArea, cls: '' },
      { n: '06', when: '11 月中旬', t: '協調與定版', d: '總召處理跨區碰撞與接受例外，鎖版匯出服務手冊。', where: 'A6 協調 · A5 定版', href: '#/a5', cls: '' },
      { n: '07', when: '116 年全年', t: '運行與調度', d: '當日出勤確認、請假代班、共乘點名與檢討回饋。', where: 'C1 調度 · M1–M11', href: '#/c1', cls: '' }
    ];

    const cases = [
      ['資料建置', '115 手冊已排、廚務初稿與行事曆匯入並鎖定', '鎖定外部已定案格並標註來源，重排時保留不被蓋掉', 'A1', '#/a1', 'no'],
      ['方案比較', '理想規則人力不夠，想知道實際差多少人', '即時比較 A 理想／B 最小人力／C 現有人力試排與缺口', 'A1', '#/a1', 'ok'],
      ['整組輪替', '廚務／服務／禮節／交通隊全年用同一組人', '改組員自動套用全年每一場，不需逐日重複輸入', 'B6', '#/g/k_1', 'pl'],
      ['依日期排人', '忠恕輪值、洗碗、大典前晚沒有固定組別', '依日期逐格排人，支援帶入去年名單與系統建議補滿', 'B4', '#/a/' + curArea, 'pl'],
      ['明德班衝堂', '12/11 冬季大典前晚（瑞芳）撞明德班結班', '偵測 A2 違規，透過提案試算換區（新莊）或對調影響', 'B2', '#/p/D10', 'bad'],
      ['同日兩項', '2/27 內湖廚務 1 組與忠恕週六大區同一天', '偵測 A1 違規，試算改由機動組支援釋出 8 人次', 'B2', '#/p/D1', 'bad'],
      ['交通重疊', '3/21 天達交通隊與道院交通名單重疊', '偵測 P2 同日跨地點，提案另補 8 人或降為基本需求', 'B2', '#/p/D2', 'wn'],
      ['改派負責區', '某一格要改派給別區，先看哪一區最不會違規', '總表右側下拉即時算出各區違規±X、注意±Y 變化', 'A2', '#/a2', 'ok'],
      ['臨時加場', '行事曆新增心靈成長班 2.0 等臨時勤務', '在總表直接新增勤務格寫入 extra，即時納入規則檢查', 'A2', '#/a2', 'ok'],
      ['人員暫停', '志工 6–8 月不方便或暫停排班，已排班怎麼辦', '點擊 1–12 月時間軸切換暫停，偵測影響並預排同班底替補', 'A3', '#/a3', 'wn'],
      ['總召預排', '總召或調度台先幫某區排人或替補', '標記為「預排」紫標籤，必須由該區區長確認或重排', 'A2 / B4', '#/a2', 'pre'],
      ['同日兼職', '服務＋禮節、二廚＋服務等同一天兼兩項工作', '依 8×8 兼職矩陣切換允許、注意或違規，即時統計觸發數', 'A4', '#/a4', 'ok'],
      ['規則調整', '想試平日上限改 2 次或 3 次需要多少人', '先在自訂情境試算器用記憶體試算影響，滿意再套用至規則集', 'A4', '#/a4', 'ok'],
      ['多人同時排', '區長、人事組、輪值組同時間開手機或電腦排同一區', '最小路徑原子寫入不互蓋，即時顯示在線頭像與撞期紅框', 'B3 / A6', '#/review', 'pl'],
      ['送出後修改', '區長送出名單給總召後又臨時調整人員', '照常可改，自動累計「送出後變更 N 筆」提醒總召複核', 'B5 / A6', '#/review', 'wn'],
      ['接受例外', '討論後決議某筆違規照排，定版時不再阻擋', '標記為「接受例外」並記錄原因，定版前檢查自動通過', 'A5 / A6', '#/a5', 'ok'],
      ['定版與手冊', '全區確認後要印 116 年服務手冊（A4/A5/QR碼）', '7 項檢查通過後鎖為 116 定版 v1.0，自動編頁碼並列印', 'A5', '#/a5', 'ok'],
      ['帳號與綁定', '志工首次登入找不到權限，或替沒手機家人看班表', 'M8 搜尋名冊點「這是我」綁定、申請新名冊、設定代管家人', 'M8', '#/login', 'pl'],
      ['帳號權限設定', '新增總召、換屆交接區長、調整區內排班分工範圍或解除錯誤綁定', '由 R0 系統管理員在帳號權限中心一頁集中指派，總召亦可統一管理各區區長與排班人員', 'R0 / SYS', '#/sys', 'pl']
    ];

    const roles = [
      ['系統管理員（R0）', '帳號與權限管理中心 (#/sys)，可線上指派／撤銷排班總召、各區區長、排班人員、綁定審核與系統安全設定。'],
      ['排班總召、人資處', '全年度控制台 A1–A6、規則設定、各區進度審核、跨區預排與定版印刷匯出。'],
      ['各區區長', '本區首頁 B1、各區討論提案與表態 B2、指定區內排班人員、確認預排並送出。'],
      ['主廚／小組長／幹部', '依區長指派之分工範圍（廚務、服務、禮節、交通、忠恕）在手機或電腦排入成員。'],
      ['一般道親與代管家人', '不用登入即可檢視總表；登入並綁定 M8 姓名後可查看個人與代管家人全年班表。'],
      ['未登入訪客', '可瀏覽系統總覽、行事曆場次、組別與公開進度，無法修改任何雲端資料。']
    ];

    const dataNodes = [
      ['勤務格主檔', 'BASE.slots（221 格）＋ edits（改區/改日/鎖定/取消）＋ extra（臨時新增勤務）。'],
      ['人員與狀態', 'BASE.people（377 人）＋ addedPeople（M8 新增）＋ pov（暫停月份/上限/體力/交通）。'],
      ['固定組別與職務', 'groups（30 組固定名單）＋ groupMeta（負責職掌「組長」leadPid 與每人負責角色 roles，如主廚／大廚／二廚、參駕、燒香禮(乾)、司機）。'],
      ['規則參數庫', 'rules（A1–A11 區規則、P1–P14 人格規則、8×8 同日兼職矩陣與自動排人權重）。'],
      ['協作與例外', 'proposals（多方案試算與表態）＋ coord（區請總召協調）＋ acks（接受例外）。'],
      ['帳號與權限主檔', 'sysadmins（系統管理員）＋ admins（總召／調度台）＋ members／leads／sched（各區排班與分工授權）。'],
      ['運行與現場回饋', 'rsvp / rsvpNote（會到與請假原因）＋ checkin（點名）＋ feedback（回饋）＋ carpool（共乘）＋ changes / review / bulletins。'],
      ['版本與紀錄', 'meta（草案版號、定版鎖定 116 定版 v1.0）＋ log（可單筆復原的操作紀錄）。']
    ];

    return `${wsHeader('overview', '', curArea)}<main class="wide-main">
      ${unseededBanner(ctx)}
      <section class="page-head">
        <div>
          <div class="muted small">00 系統指南與 19 情境對照 · 116 年度 · 版本 ${esc(draftVer())}</div>
          <h1>一份資料，三個工作台，一整年的排班</h1>
          <p class="muted" style="margin:6px 0 0;max-width:820px">年度控制台產生初版，各區討論平台把調整談定，運行調度讓排好的班每一次都有人到。三者共用同一份勤務格、人員主檔與規則，任何變更只改一次。</p>
        </div>
        <div class="acts">
          <a class="btn" href="#/">← 回我的專屬首頁</a>
          <a class="btn pri" href="#/a1">進入年度控制台 (A1)</a>
          <a class="btn blue-out" href="#/b1/${esc(curArea)}">前往${esc(curArea)}討論 (B1)</a>
        </div>
      </section>

      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-l">目前版本</div><div class="kpi-v">${esc(pub ? pub.version : draftVer())}</div><div class="kpi-s">${pub ? '已定版鎖定' : '協作草案中'}</div></div>
        <div class="kpi-card"><div class="kpi-l">年度勤務格</div><div class="kpi-v">${liveSlots.length}</div><div class="kpi-s">名冊 ${M ? M.people.length : ctx.BASE.people.length} 人</div></div>
        <div class="kpi-card"><div class="kpi-l">未解違規</div><div class="kpi-v ${c.v ? 't-bad' : 't-ok'}">${c.v}</div><div class="kpi-s">注意 ${c.n} 則</div></div>
        <div class="kpi-card"><div class="kpi-l">進行中提案</div><div class="kpi-v">${openProps}</div><div class="kpi-s"><a href="#/p">查看提案試算 →</a></div></div>
      </div>

      <section aria-label="年度流程" style="display:flex;flex-direction:column;gap:10px">
        <div class="row-h"><h2>年度流程（7 階段，點擊卡片直接前往）</h2><span class="muted small">依時序從建置、提案、排人到定版</span></div>
        <div class="step-list" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(175px,100%),1fr));gap:12px">
          ${steps.map((s) => `<a class="card" href="${esc(s.href)}" style="text-decoration:none;color:inherit;${s.cls === 'cur' ? 'border:2px solid var(--accent);background:var(--accent-soft);' : s.cls === 'done' ? 'background:var(--surface);border-top:3px solid var(--ok);' : ''}">
            <div style="display:flex;align-items:center;gap:8px">
              <span class="step-num" style="${s.cls === 'cur' ? 'background:var(--accent);color:#fff;' : s.cls === 'done' ? 'background:var(--ok);color:#fff;' : ''}">${s.n}</span>
              <span class="small muted">${esc(s.when)}</span>
            </div>
            <div style="font-weight:700;font-size:15px">${esc(s.t)}</div>
            <div class="small muted">${esc(s.d)}</div>
            <div class="small" style="margin-top:auto;font-weight:700;color:var(--accent-ink)">${esc(s.where)} →</div>
          </a>`).join('')}
        </div>
      </section>

      <section aria-label="三個工作台" class="wb-grid">
        <div class="wb-card a card">
          <div class="small" style="font-weight:700;color:var(--accent-ink)">A · 排班總召、人資處</div>
          <h2>年度排班控制台</h2>
          <p class="muted" style="margin:0">匯入行事曆與名冊，比較三方案產生初版並鎖定。人由各區排，總召與人資在這裡檢查衝突、調整規則、定版匯出手冊。</p>
          <ul style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px">
            <li><a href="#/a1">A1 初版產生與方案比較</a></li>
            <li><a href="#/a2">A2 年度總表、勤務格與改派試算</a></li>
            <li><a href="#/a3">A3 人員狀態、月份時間軸與替補建議</a></li>
            <li><a href="#/a4">A4 規則開關、參數與情境試算</a></li>
            <li><a href="#/review">A6 各區排人進度與跨區協調</a></li>
            <li><a href="#/a5">A5 定版與 116 服務手冊印刷版匯出</a></li>
          </ul>
          <a class="btn pri" style="margin-top:auto;align-self:flex-start" href="#/a1">進入 A1–A6</a>
        </div>

        <div class="wb-card b card">
          <div class="small" style="font-weight:700;color:var(--info)">B · 區長、主廚、小組長</div>
          <h2>各區調整討論平台</h2>
          <p class="muted" style="margin:0">各區在這裡排自己的人，區長、人事組、輪值組可同時作業，手機也能用。要換日或換區用「提案」，系統先算出對各區的影響。</p>
          <ul style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px">
            <li><a href="#/b1/${esc(curArea)}">B1 本區首頁、負荷比較與幹部提名</a></li>
            <li><a href="#/p">B2 換日、換區、減人、合併支援影響試算</a></li>
            <li><a href="#/a/${esc(curArea)}">B3 / B4 / B6 本區手機排人與職務設定（負責角色／負責職掌）</a></li>
            <li><a href="#/t/${esc(curArea)}">B5 分工授權、復原紀錄與送出確認</a></li>
          </ul>
          <a class="btn blue" style="margin-top:auto;align-self:flex-start" href="#/b1/${esc(curArea)}">進入 B1–B5</a>
        </div>

        <div class="wb-card c card">
          <div class="small" style="font-weight:700;color:var(--warn)">C · 調度窗口、各區幹部、志工</div>
          <h2>排班運行調度台與個人查詢</h2>
          <p class="muted" style="margin:0">定版後每天使用的即時調度與志工現場端：14 天出勤確認、請假找代班、共乘接送、當日點名與年度檢討閉環。</p>
          <ul style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px">
            <li><a href="#/c1">C1 運行調度台 · C2 需求變更 · C3 回饋檢討</a></li>
            <li><a href="#/m4">M4 本週服務</a> · <a href="#/m6">M6 四合一查詢</a> · <a href="#/m7">M7 公告指南</a></li>
            <li><a href="#/my">M1 我的服務 · M2 無法出席 · M9 我的交通</a></li>
            <li><a href="#/m3">M3 當日點名與回饋 · M10 車輛安排 · M11 我開的車</a></li>
          </ul>
          <div class="acts" style="margin-top:auto">
            <a class="btn warn" href="#/c1">運行調度台 (C1)</a>
            <a class="btn warn-out" href="#/m4">本週服務 (M4)</a>
          </div>
        </div>
      </section>

      <section aria-label="情境對照" style="display:flex;flex-direction:column;gap:10px">
        <div class="row-h">
          <div><h2>情境對照：遇到這種狀況，系統怎麼處理</h2><div class="small muted">涵蓋 19 種排班情境；點擊右欄畫板連結直接前往對應畫面操作。</div></div>
        </div>
        <div class="table-wrap" tabindex="0" role="region" aria-label="情境對照表">
          <div class="case-table">
            <div class="case-grid hd"><div>類別</div><div>情境</div><div>系統處理</div><div>畫板</div></div>
            ${cases.map(([g, s, h, w, href, cls]) => `<div class="case-grid">
              <div>${tag(cls, g)}</div>
              <div style="font-weight:600">${esc(s)}</div>
              <div class="muted">${esc(h)}</div>
              <div class="num"><a class="btn sm" href="${esc(href)}">${esc(w)} →</a></div>
            </div>`).join('')}
          </div>
        </div>
      </section>

      <section aria-label="角色與資料" class="grid2" style="gap:16px">
        <div class="card">
          <h2>誰看到什麼</h2>
          ${roles.map(([r, d]) => `<div class="kv-row"><b>${esc(r)}</b><span class="muted">${esc(d)}</span></div>`).join('')}
        </div>
        <div class="card">
          <h2>共用的資料骨幹（td116/*）</h2>
          ${dataNodes.map(([r, d]) => `<div class="kv-row"><b>${esc(r)}</b><span class="muted">${esc(d)}</span></div>`).join('')}
        </div>
      </section>
    </main>`;
  }

  /* ================================================================
   * A1 年度建置與初版產生 (#/a1)
   * ================================================================ */

  let simCCache = { sig: '', res: null };

  function getPlanSummary(ctx, opts) {
    const { E, M } = ctx;
    const computeSim = !!(opts && opts.compute);
    const live = M.slots.filter((s) => !s.cancel);
    const activeAll = M.people.filter((p) => !p.off && p.a !== '金門');
    const cooks = activeAll.filter((p) => E.isCookPerson(M, p));
    const trs = activeAll.filter((p) => p.tr);
    const nonCooks = activeAll.length - cooks.length;

    let totalNeed = 0;
    let cookNeed = 0;
    let trNeed = 0;
    let otherNeed = 0;
    let totalGot = 0;
    for (const s of live) {
      const n = E.slotNeed(M, s);
      totalNeed += n;
      totalGot += M.asg[s.id].p.length;
      if (E.isCookSlot(s)) cookNeed += n;
      else if (s.cat === '交通') trNeed += n;
      else otherNeed += n;
    }

    const P = M.R.p;
    // 方案 A（理想）：依理想上限與 30 天不重複試算需求人力
    const cookIdealNeed = Math.ceil(cookNeed / Math.max(1, +P.cookIdeal || 6));
    const otherIdealNeed = Math.ceil(otherNeed / Math.max(1, +P.otherIdeal || 4));
    const trIdealNeed = Math.ceil(trNeed / Math.max(1, +P.otherIdeal || 4));
    const needA = cookIdealNeed + otherIdealNeed + trIdealNeed;
    const gapA = Math.max(0, needA - activeAll.length);
    const gapCookA = Math.max(0, cookIdealNeed - cooks.length);
    const gapOtherA = Math.max(0, otherIdealNeed - Math.max(0, nonCooks - trs.length));
    const gapTrA = Math.max(0, trIdealNeed - trs.length);

    // 方案 B（最小人力）：依最大上限＋平日天數限制分區計算
    const cookMinNeed = Math.ceil(cookNeed / Math.max(1, +P.cookMax || 10));
    const otherMinNeed = Math.ceil(otherNeed / Math.max(1, +P.otherMax || 6));
    const trMinNeed = Math.ceil(trNeed / Math.max(1, +P.otherMax || 6));
    const needB = cookMinNeed + otherMinNeed + trMinNeed;
    const gapBShared = Math.max(0, needB - activeAll.length);

    const areaShortB = [];
    let areaGapSumB = 0;
    for (const a of E.AREAS) {
      const aSlots = live.filter((s) => s.area === a);
      let ac = 0, ao = 0, wdPD = 0;
      for (const s of aSlots) {
        const n = E.slotNeed(M, s);
        if (E.isCookSlot(s)) ac += n;
        else ao += n;
        if (s.wdays) wdPD += n * s.wdays;
      }
      const reqByCap = Math.ceil(ac / Math.max(1, +P.cookMax || 10)) + Math.ceil(ao / Math.max(1, +P.otherMax || 6));
      const reqByWd = Math.ceil(wdPD / Math.max(1, +P.wdMax || 3)) * 0.6; // 部分人員退休免請假
      const req = Math.max(reqByCap, Math.round(reqByWd));
      const have = activeAll.filter((p) => p.a === a).length;
      const g = Math.max(0, req - have);
      areaGapSumB += g;
      areaShortB.push({ area: a, gap: g, req, have });
    }
    areaShortB.sort((x, y) => y.gap - x.gap);

    // 方案 C（現有人力試排）：若尚未寫入 assign，只在使用者按「計算試排預測」時才於記憶體試算（C-19：不在 render 內同步重跑 autoSchedule）；
    // 已寫入則顯示即時結果
    const d0 = ctx.D();
    const hasAssign = Object.keys(d0.assign || {}).length > 0;
    const sig = [
      ctx.draftVer(),
      live.length,
      activeAll.length,
      JSON.stringify(M.R.p),
      JSON.stringify(M.R.sev),
      JSON.stringify(d0.edits || {}),
      JSON.stringify(d0.extra || {}),
      JSON.stringify(Object.keys(d0.groups || {}).sort().map((g) => g + ':' + Object.keys(d0.groups[g] || {}).sort().join('.'))),
      JSON.stringify(d0.pov || {})
    ].join('|');

    let cRes;
    if (hasAssign) {
      let shortSlots = 0, shortPeople = 0;
      for (const s of live) {
        const n = E.slotNeed(M, s), g = M.asg[s.id].p.length;
        const gp = E.holdGap(E.holdOf(s), g, n); // v23：不預排／後補 N 人不算缺
        if (gp > 0) { shortSlots++; shortPeople += gp; }
      }
      const issC = ctx.cnt(ctx.ISS);
      cRes = {
        live: true,
        got: totalGot,
        need: totalNeed,
        slotCnt: live.length,
        shortSlots,
        shortPeople,
        v: issC.v,
        n: issC.n,
        model: M,
        issues: ctx.ISS
      };
    } else if (simCCache.sig === sig && simCCache.res) {
      cRes = simCCache.res;
    } else if (!computeSim) {
      cRes = {
        live: false, pending: true, got: 0, need: totalNeed, slotCnt: live.length, shortSlots: 0, shortPeople: 0, v: 0, n: 0,
        model: M, issues: ctx.ISS
      };
    } else {
      const { baseSt, simSt } = cloneEngineState(ctx);
      let mC, issC = [];
      try {
        E.setState(simSt);
        mC = E.buildModel();
        E.autoSchedule(mC, (s) => !s.groupKey, 'fill');
        issC = E.allIssues(mC);
      } finally {
        E.setState(baseSt);
      }
      let cGot = 0, shortSlots = 0, shortPeople = 0;
      for (const s of mC.slots) {
        if (s.cancel) continue;
        const n = E.slotNeed(mC, s), g = mC.asg[s.id].p.length;
        cGot += g;
        const gp = E.holdGap(E.holdOf(s), g, n); // v23：不預排／後補 N 人不算缺
        if (gp > 0) { shortSlots++; shortPeople += gp; }
      }
      cRes = {
        live: false,
        got: cGot,
        need: totalNeed,
        slotCnt: live.length,
        shortSlots,
        shortPeople,
        v: issC.filter((x) => x.lvl === '違規').length,
        n: issC.filter((x) => x.lvl === '注意').length,
        model: mC,
        issues: issC
      };
      simCCache = { sig, res: cRes };
    }

    return {
      live, activeAll, totalNeed, totalGot,
      A: { need: needA, gap: gapA, gapCook: gapCookA, gapOther: gapOtherA, gapTr: gapTrA },
      B: { need: needB, gapShared: gapBShared, areaGapSum: areaGapSumB, areaShort: areaShortB },
      C: cRes
    };
  }

  function buildA1Diagnostics(ctx, simRes) {
    const { E } = ctx;
    const M = simRes.model || ctx.M;
    const iss = simRes.issues || ctx.ISS;
    const live = M.slots.filter((s) => !s.cancel);

    const shortOf = (pred) => {
      const list = [];
      let miss = 0;
      for (const s of live) {
        if (!pred(s)) continue;
        const n = E.slotNeed(M, s), g = M.asg[s.id].p.length;
        const gp = E.holdGap(E.holdOf(s), g, n); // v23
        if (gp > 0) {
          list.push({ s, miss: gp, got: g, need: n });
          miss += gp;
        }
      }
      return { list, miss };
    };

    const diags = [];

    // 1. 交通缺口 / 重疊
    const trShort = shortOf((s) => s.cat === '交通');
    const trP2 = iss.filter((c) => c.rule === 'P2' && c.slots.some((id) => M.byId[id] && M.byId[id].cat === '交通'));
    diags.push({
      id: 'diag-tr',
      kind: '交通',
      cls: trShort.miss || trP2.length ? 'bad' : 'ok',
      t: `交通排班缺額 ${trShort.miss} 人次${trP2.length ? ` · 同日重疊 ${trP2.length} 筆` : ''}`,
      why: `全名冊具交通角色僅 ${M.people.filter((p) => !p.off && p.tr).length} 人，道院交通與天達交通隊同日衝突時無法兼顧。`,
      s1: '道院交通（聯合二中隊）另由各區支援 8 人',
      s2: '或於大典／春秋祭改為接駁調度並降為基本需求',
      actLabel: '檢視明細',
      details: trShort.list.slice(0, 6).map((x) => `${ctx.slotName(x.s)}（已排 ${x.got}/${x.need}）`),
      propType: '合併支援',
      area: '交通隊',
      targetAreas: ['瑞芳', '內湖', '三重'],
      slotIds: trShort.list.slice(0, 4).map((x) => x.s.id),
      propTitle: `交通隊年度人力缺口 ${trShort.miss} 人次協調支援`,
      propOptions: [
        { id: 'A', label: '甲 道院交通由大區支援另補 8 人', changes: trShort.list[0] ? { [trShort.list[0].s.id]: { need: 8 } } : {}, needReply: ['瑞芳', '內湖'] },
        { id: 'B', label: '乙 降為基本需求 6 人', changes: trShort.list[0] ? { [trShort.list[0].s.id]: { need: 6 } } : {}, needReply: ['道院交通組'] }
      ]
    });

    // 2. 廚務（含青年班/組別衝突）
    const ckShort = shortOf((s) => E.isCookSlot(s));
    const ckA1 = iss.filter((c) => (c.rule === 'A1' || c.rule === 'A10') && c.slots.some((id) => M.byId[id] && E.isCookSlot(M.byId[id])));
    diags.push({
      id: 'diag-cook',
      kind: '廚務',
      cls: ckShort.miss || ckA1.length ? 'bad' : 'ok',
      t: `廚務缺額 ${ckShort.miss} 人次${ckA1.length ? ` · 區衝突 ${ckA1.length} 處` : ''}`,
      why: ckA1.length ? ckA1[0].msg : '青年班法會廚務與部分場次人力不足，或與忠恕週六大區撞期。',
      s1: '改派機動組支援，釋出該區廚務組人力',
      s2: '或由各區儲備廚師補齊缺額',
      actLabel: '檢視明細',
      details: ckA1.map((c) => c.msg).concat(ckShort.list.slice(0, 5).map((x) => `${ctx.slotName(x.s)}（${x.got}/${x.need}）`)),
      propType: '換區',
      area: (ckA1[0] && ckA1[0].area) || (ckShort.list[0] && ckShort.list[0].s.area) || '機動',
      targetAreas: ['內湖', '機動'],
      slotIds: (ckA1[0] ? ckA1[0].slots : ckShort.list.slice(0, 2).map((x) => x.s.id)),
      propTitle: (ckA1[0] && ckA1[0].msg) || '廚務場次人力缺口與機動支援',
      propOptions: [
        { id: 'A', label: '甲 改由機動組支援', changes: (ckA1[0] && ckA1[0].slots[0]) ? { [ckA1[0].slots[0]]: { area: '機動', grp: '機動', lock: false } } : {}, needReply: ['機動'] },
        { id: 'B', label: '乙 維持原組並標為例外', changes: {}, needReply: ['內湖'] }
      ]
    });

    // 3. 基隆 / 洗碗協辦缺口
    const klShort = shortOf((s) => s.area === '基隆' || s.cat === '洗碗' || s.cat === '協辦');
    const klAreaOnly = klShort.list.filter((x) => x.s.area === '基隆');
    diags.push({
      id: 'diag-keelung',
      kind: '基隆／協辦',
      cls: klShort.miss ? 'wn' : 'ok',
      t: `基隆與洗碗／協辦缺額 ${klShort.miss} 人次（基隆佔 ${klAreaOnly.reduce((a, x) => a + x.miss, 0)}）`,
      why: `基隆全區僅 ${M.people.filter((p) => !p.off && p.a === '基隆').length} 人且以忠恕平日及會館輪廚為主，假日環境整理／服務／洗碗易缺人。`,
      s1: '由鄰近區（瑞芳、內湖）合併支援基隆場次',
      s2: '新民班洗碗缺額由各區服務組餘額輪流協辦',
      actLabel: '檢視明細',
      details: klShort.list.slice(0, 6).map((x) => `${ctx.slotName(x.s)}（${x.s.area} · ${x.got}/${x.need}）`),
      propType: '合併支援',
      area: '基隆',
      targetAreas: ['基隆', '瑞芳', '新民班'],
      slotIds: klShort.list.slice(0, 3).map((x) => x.s.id),
      propTitle: `基隆與協辦／洗碗人力支援（共缺 ${klShort.miss} 人次）`,
      propOptions: [
        { id: 'A', label: '甲 瑞芳／內湖跨區支援缺額', changes: {}, needReply: ['基隆', '瑞芳'] },
        { id: 'B', label: '乙 調整該場需求人數下限', changes: klAreaOnly[0] ? { [klAreaOnly[0].s.id]: { need: Math.max(4, klAreaOnly[0].got || 6) } } : {}, needReply: ['基隆'] }
      ]
    });

    // 4. 廚務年度超限 (P5 / P5b)
    const cookP5 = iss.filter((c) => (c.rule === 'P5' || c.rule === 'P5b') && c.pid && E.isCookPerson(M, M.pById[c.pid]));
    const cookP5Unique = [...new Map(cookP5.map((c) => [c.pid, c])).values()];
    diags.push({
      id: 'diag-cook-cap',
      kind: '廚務超限',
      cls: cookP5Unique.length ? 'wn' : 'ok',
      t: `廚務人員超過年度次數上限／理想值：${cookP5Unique.length} 位`,
      why: `廚務組全年輪替場次集中（主廚／大廚多於 ${h(M.R.p.cookMax)} 次），部分組員跨兼機動組導致超限。`,
      s1: '各區增補儲備廚師分擔週日明理班與忠恕輪廚',
      s2: '檢視機動組名單，避免單一主廚連兩週出勤',
      actLabel: '檢視明細',
      details: cookP5Unique.slice(0, 8).map((c) => c.msg),
      propType: '調整人數',
      area: (cookP5Unique[0] && cookP5Unique[0].area) || '內湖',
      targetAreas: ['內湖', '瑞芳', '三重', '基隆'],
      slotIds: cookP5Unique.slice(0, 3).flatMap((c) => c.slots).slice(0, 4),
      propTitle: `廚務人員年度超限（${cookP5Unique.length} 位）儲備廚師輪替提案`,
      propOptions: [
        { id: 'A', label: '甲 啟用各區儲備廚師輪替減壓', changes: {}, needReply: ['內湖', '瑞芳', '三重'] },
        { id: 'B', label: '乙 維持組別並接受廚務年度上限例外', changes: {}, needReply: ['總召'] }
      ]
    });

    // 5. 7 天內重複 (P3 / A7)
    const p3List = iss.filter((c) => c.rule === 'P3' || c.rule === 'A7');
    diags.push({
      id: 'diag-gap7',
      kind: '7 天內重複',
      cls: p3List.length ? 'bad' : 'ok',
      t: `間隔 ${h(M.R.p.hard)} 天內重複出勤：${p3List.length} 筆（含廚務組 ${p3List.filter((x) => x.rule === 'A7').length} 筆）`,
      why: '多場法會與忠恕輪值相鄰（如 11 月讀經會考、8 月中元接忠恕），使同一組或同一人一週內連排兩次。',
      s1: '改由另一廚務組對調或拆組輪替',
      s2: '個人間隔過密者於總表改排候選人或標為例外',
      actLabel: '檢視明細',
      details: p3List.slice(0, 8).map((c) => c.msg),
      propType: '換區',
      area: (p3List[0] && p3List[0].area) || '瑞芳',
      targetAreas: ['瑞芳', '內湖', '基隆'],
      slotIds: p3List.slice(0, 2).flatMap((c) => c.slots).slice(0, 4),
      propTitle: `7 天內連續出勤調整（共 ${p3List.length} 筆）`,
      propOptions: [
        { id: 'A', label: '甲 調換相鄰場次組別／負責區', changes: {}, needReply: ['內湖', '基隆'] },
        { id: 'B', label: '乙 該梯次維持原組並通知備援', changes: {}, needReply: ['瑞芳'] }
      ]
    });

    return diags;
  }

  /** 方案 A/B 的實際規則差異（C-04）。只用於「這一次試排」的記憶體規則，不改寫雲端規則集；產生後仍以目前規則集檢查違規。 */
  function applyPlanRules(simSt, plan) {
    const R = simSt.rules;
    if (plan === 'A') {
      // 理想：兩次服務間隔 30 天以上、不兼職、廚務人員只做廚務、年度上限用理想值
      R.p.hard = 30;
      R.p.soft = Math.max(30, +R.p.soft || 30);
      if (+R.p.cookIdeal) R.p.cookMax = +R.p.cookIdeal;
      if (+R.p.otherIdeal) R.p.otherMax = +R.p.otherIdeal;
      R.sev.P4b = '違規';
      for (const k in R.mx) R.mx[k] = '違規';
    } else if (plan === 'B') {
      // 最小人力：間隔至少 8 天、允許同日兼職、廚務人員不限定只做廚務、不平均分攤、年度上限用最大值
      R.p.hard = 7;
      R.p.wLoad = 0; R.p.wSoft = 0; // 不特別平均分攤，盡量用少數人排到上限
      R.sev.P4b = '關閉';
      for (const k in R.mx) R.mx[k] = '允許';
    }
  }
  const isHumanRec = (r) => !!r && (!r.byAuto || !!r.okBy || !!r.okAt);

  function runA1AutoSchedule(ctx, scopeOnly) {
    if (!ctx.need(ctx.isAdmin(), '只有總召或調度台可產生初版／重排')) return;
    if (writeBlocked(ctx, '產生初版／重排')) return;
    const { E, store, D } = ctx;
    if (CUI.a1.layer === 'area_group') {
      // C-24：沒有任何個人名單要寫；負責區與組別由基準與 A2 改派決定
      ctx.toast('「只排到區與組」不會寫入任何名單：負責區與組別由基準資料與 A2 改派決定，人由各區自行排。要讓系統先排人，請改選「區、組、個人」。');
      return;
    }
    const plan = CUI.a1.plan;
    const { baseSt, simSt } = cloneEngineState(ctx);
    simSt.rules = JSON.parse(JSON.stringify(simSt.rules));
    applyPlanRules(simSt, plan);
    if (!CUI.a1.prefAff) simSt.rules.p.wAff = 0;
    if (CUI.a1.newTrainee) simSt.rules.p.wNew = -12;
    if (CUI.a1.shortage === 'cross') simSt.rules.p.allowCross = true;
    if (CUI.a1.shortage === 'min') {
      // 降到需求下限：本次試排每格目標人數降為需求的 85%（進位）；實際需求不變，缺的人會列入缺額
      simSt.rules.p.shortRatio = 0.85;
      simSt.edits = Object.assign({}, simSt.edits);
      for (const s of ctx.M.slots) {
        if (s.cancel || s.groupKey || !(+s.need > 1)) continue;
        simSt.edits[s.id] = Object.assign({}, simSt.edits[s.id] || {}, { need: Math.ceil(+s.need * 0.85) });
      }
    }

    // 已送出／已確認的區預設不覆蓋（C-01）
    const areaMap = D().areas || {};
    const lockedAreas = CUI.a1.includeSubmitted ? [] : E.AREAS.filter((a) => ['submitted', 'confirmed'].includes((areaMap[a] || {}).status));
    const flt = (s) => {
      if (s.cancel || !s.area || s.groupKey) return false; // 組別名單由組別設定控制（C-09：不排進組別格）
      if (lockedAreas.includes(s.area)) return false;
      if (CUI.a1.scope === 'month') return slotMonthMatch(s, CUI.a1.scopeMonth);
      if (CUI.a1.scope === 'area') return s.area === CUI.a1.scopeArea;
      if (CUI.a1.scope === 'empty') return (ctx.M.asg[s.id] ? ctx.M.asg[s.id].p.length : 0) < E.slotNeed(ctx.M, s);
      return true;
    };

    // 保護人工成果：沒有 byAuto（區長／總召手動排）或已有 okBy／okAt（區長確認過）的人一律保留
    const d0 = D();
    let keptHuman = 0;
    if (CUI.a1.keepLocked) {
      for (const s of ctx.M.slots) {
        if (s.cancel || s.groupKey) continue;
        const asgRec = (d0.assign || {})[s.id] || {};
        const lockedPids = Object.keys(asgRec).filter((k) => /^\d+$/.test(k) && isHumanRec(asgRec[k])).map(Number);
        if (lockedPids.length) {
          simSt.assign[s.id] = simSt.assign[s.id] || { p: lockedPids.slice(), lk: [] };
          simSt.assign[s.id].lk = lockedPids;
          keptHuman += lockedPids.length;
        }
      }
    }

    const mode = (CUI.a1.scope === 'empty') ? 'fill' : 'redo';
    let m2;
    try {
      E.setState(simSt);
      m2 = E.buildModel();
      E.autoSchedule(m2, flt, mode);
      if (!CUI.a1.noViol) {
        for (const s of m2.slots) {
          if (!flt(s)) continue;
          const hdA = E.holdOf(s), need = hdA && hdA.m === 'np' ? 0 : Math.max(0, E.slotNeed(m2, s) - (hdA ? +hdA.n : 0)); // v23
          if (m2.asg[s.id].p.length >= need) continue;
          const cands = E.rankCandidates(m2, s, { all: CUI.a1.shortage === 'cross' });
          for (const c of cands) {
            if (m2.asg[s.id].p.length >= need) break;
            E.assignToModel(m2, s, c.p.id);
          }
        }
      }
    } finally {
      E.setState(baseSt);
    }

    // 差異（先算，不寫入）
    const d = D();
    const up = {};
    let nAdd = 0, nRem = 0, nRemHuman = 0;
    const touched = new Set();
    for (const s of m2.slots) {
      if (!flt(s)) continue;
      const prevRec = (d.assign || {})[s.id] || {};
      const prevPids = Object.keys(prevRec).filter((k) => /^\d+$/.test(k)).map(Number);
      const nextPids = m2.asg[s.id].p;
      for (const oldId of prevPids) {
        if (!nextPids.includes(oldId)) {
          up[`assign/${s.id}/${oldId}`] = null;
          if (window.TDRoles && window.TDRoles.slotMetaNulls) Object.assign(up, window.TDRoles.slotMetaNulls(d, s.id, oldId)); // v23
          nRem++;
          if (isHumanRec(prevRec[oldId])) nRemHuman++;
          touched.add(s.area);
        }
      }
      for (const pid of nextPids) {
        if (!prevRec[pid]) {
          // 總召自動排入的人，對六區一律標預排，只有該區區長能確認（C-01/C-03）
          up[`assign/${s.id}/${pid}`] = ctx.stamp(E.AREAS.includes(s.area) ? { pre: true, byAuto: plan } : { byAuto: plan });
          nAdd++;
          touched.add(s.area);
        }
      }
    }
    const scopeDesc = CUI.a1.scope === 'month' ? monthLabel(CUI.a1.scopeMonth)
      : CUI.a1.scope === 'area' ? CUI.a1.scopeArea
      : CUI.a1.scope === 'empty' ? '只補空格' : '全年';
    const meta = { 'meta/plan': plan, 'meta/autoAt': Date.now(), 'meta/autoBy': String(ctx.me().name || '').slice(0, 40) };
    const skipNote = lockedAreas.length ? `；已送出／確認而略過：${lockedAreas.join('、')}` : '';

    if (nAdd + nRem === 0) {
      // 冪等：輸入沒變就不改名單、不遞增版號
      const msg0 = `A1 方案 ${plan}（${scopeDesc}）重新試排：名單沒有變動${skipNote}`;
      store.update(Object.assign(meta, ctx.logOp('總召', msg0)));
      simCCache = { sig: '', res: null };
      ctx.toast(`名單沒有變動，已是最新（共排入 0 人次）${skipNote}`);
      return;
    }
    if (nRem > 0 && typeof confirm === 'function') {
      const warn = nRemHuman > 0 ? `\n\n注意：其中 ${nRemHuman} 人次是區長／總召手動排入或區長已確認的名單${CUI.a1.keepLocked ? '' : '（你已取消「保留已鎖定與手動調整」）'}，將被移除。` : '';
      if (!confirm(`方案 ${plan}（${scopeDesc}）將新增 ${nAdd} 人次、移除 ${nRem} 人次；保留人工名單 ${keptHuman} 人次${skipNote}。${warn}\n\n完成後可在操作紀錄復原。確定要執行嗎？`)) return;
    }

    if (!scopeOnly) up['meta/version'] = ctx.nextDraftVer(ctx.draftVer());
    Object.assign(up, meta);
    // 復原：assign 路徑分段（rules 限制 undo 索引最多 3 碼）
    const assignPaths = Object.keys(up).filter((k) => k.startsWith('assign/') || k.startsWith('slotMeta/'));
    const CH = 500, logs = {};
    const nChunks = Math.max(1, Math.ceil(assignPaths.length / CH));
    const msg = `以方案 ${plan} 產生初版（${scopeDesc}），共排入 ${nAdd} 人次` + (nRem ? `、移除 ${nRem} 人次` : '') + (keptHuman ? `；保留人工名單 ${keptHuman} 人次` : '') + skipNote;
    for (let i = 0; i < nChunks; i++) {
      const part = assignPaths.slice(i * CH, (i + 1) * CH);
      Object.assign(logs, ctx.logOp('總召', nChunks > 1 ? `${msg}（${i + 1}/${nChunks}）` : msg, ctx.mkUndo(up, part)));
    }
    for (const a of touched) Object.assign(up, ctx.touchArea(a)); // 已送出／已確認的區：累計「送出後變更」
    simCCache = { sig: '', res: null };
    store.update(Object.assign(up, logs));
    ctx.toast(msg);
  }

  function renderA1(ctx) {
    const { E, BASE, M, esc, wsHeader, tag } = ctx;
    const sum = getPlanSummary(ctx);
    const live = sum.live;
    const canRun = ctx.isAdmin() && !isPub(ctx);
    const dis = canRun ? '' : 'disabled';
    const emptyGrpSlots = live.filter((s) => s.groupKey && !(E.getState().groups[s.groupKey] || []).length).length;
    const extraCnt = Object.keys(ctx.D().extra || {}).length;
    const addedCnt = Object.keys(ctx.D().addedPeople || {}).length;
    const offCnt = M.people.filter((p) => p.off).length;
    const grpReady = BASE.groupsMeta.filter((g) => (E.getState().groups[g.id] || []).length > 0).length;
    const lockedSlots = live.filter((s) => s.lock);
    const lockBySrc = {};
    for (const s of lockedSlots) {
      const k = s.src || '手動鎖定';
      lockBySrc[k] = (lockBySrc[k] || 0) + 1;
    }

    const steps = [
      { n: '1', t: '匯入行事曆與勤務格', d: `${live.length} 格（基準 ${BASE.slots.length} ＋ 新增 ${extraCnt}）`, st: '已完成', cls: 'done' },
      { n: '2', t: '匯入人員名冊與問卷', d: `${M.people.length} 人（可排 ${sum.activeAll.length}、暫停 ${offCnt}）`, st: '已完成', cls: 'done' },
      { n: '3', t: '確認固定組別名單', d: `已設定 ${grpReady}／${BASE.groupsMeta.length} 組（廚務／服務／禮節／交通）`, st: '已帶入', cls: 'done' },
      { n: '4', t: '規則與參數設定', d: `廚務上限 ${h(M.R.p.cookMax)} · 其他 ${h(M.R.p.otherMax)} · 間隔 ${h(M.R.p.hard)} 天`, st: '可於 A4 調整', cls: 'done' },
      { n: '5', t: '產生初版與方案比較', d: `目前總表 ${sum.totalGot}／${sum.totalNeed} 人次`, st: '目前步驟', cls: 'cur' }
    ];

    const diags = buildA1Diagnostics(ctx, sum.C);
    const months = allMonths(ctx);
    const selPlan = CUI.a1.plan;

    return `${wsHeader('A', 'a1', ctx.defaultArea())}<main class="wide-main">
      ${CONSOLE_CSS}${unseededBanner(ctx)}${modeBanner(ctx, '只有總召可產生初版與重排；你可以查看方案比較與診斷。')}
      <div class="split-grid">
        <aside class="split-side card">
          <h2>116 年度建置</h2>
          <div class="step-list">
            ${steps.map((s) => `<div class="step-item ${s.cls}">
              <div class="step-num">${s.n}</div>
              <div>
                <div style="font-weight:700">${esc(s.t)}</div>
                <div class="small muted">${esc(s.d)}</div>
                <div class="small" style="font-weight:700;color:${s.cls === 'cur' ? 'var(--accent-ink)' : 'var(--ok)'}">${esc(s.st)}</div>
              </div>
            </div>`).join('')}
          </div>
          <div style="margin-top:8px;padding-top:12px;border-top:1px solid var(--sunk);display:flex;flex-direction:column;gap:6px">
            <h3 style="margin:0">已鎖定，不參與重排（共 ${lockedSlots.length} 格）</h3>
            ${Object.entries(lockBySrc).map(([src, count]) => `<div class="kv small"><span><span style="color:var(--pre);font-weight:700">鎖</span> ${esc(src)}</span><span class="num muted">${count} 格</span></div>`).join('') || '<div class="muted small">尚無鎖定勤務格</div>'}
          </div>
        </aside>

        <div class="split-main">
          <div class="page-head">
            <div>
              <div class="small" style="font-weight:700;color:var(--accent-ink)">步驟 5</div>
              <h1>選一個規則方案，產生初版</h1>
              <p class="muted" style="margin:4px 0 0">三個方案用同一份行事曆與名冊試排，只差規則寬嚴（見各卡片）。重跑不會動到區長手動排的人、區長已確認的預排，也不會動已送出／已確認的區；產生後可在操作紀錄復原。</p>
            </div>
            <div class="acts">
              ${ctx.isAdmin() ? `<button type="button" class="btn" data-act="a1-run-scope" ${dis}>只重排選定範圍</button>
              <button type="button" class="btn pri" data-act="a1-run-c" ${dis}>以方案 ${esc(selPlan)} 產生初版</button>` : ''}
            </div>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:14px">
            <div class="plan-card ${selPlan === 'A' ? 'on' : ''}" data-act="a1-pick-plan" data-plan="A" style="cursor:pointer">
              <div class="row-h"><h3>A 理想</h3>${tag(sum.A.gap > 0 ? 'bad' : 'ok', sum.A.gap > 0 ? '人力不足' : '可達成')}</div>
              <div class="small muted">產生時採：兩次服務間隔超過 30 天，不兼職；年度上限廚務 ${h(M.R.p.cookIdeal)} 次、其他 ${h(M.R.p.otherIdeal)} 次；廚務人員只做廚務。（以此規則實際試排，結果仍以目前規則集檢查違規。）</div>
              <div style="display:flex;align-items:baseline;gap:8px"><span class="num t-bad" style="font-size:32px;font-weight:700">${sum.A.gap}</span><span class="muted">人缺口（估算；現有 ${sum.activeAll.length} 人共用）</span></div>
              <div class="small muted">需要 ${sum.A.need} 人。缺口分布：一般服務 ${sum.A.gapOther}、廚務 ${sum.A.gapCook}、交通 ${sum.A.gapTr}。</div>
              <div class="small">用途：長期招募目標，每年對照距離。</div>
            </div>

            <div class="plan-card ${selPlan === 'B' ? 'on' : ''}" data-act="a1-pick-plan" data-plan="B" style="cursor:pointer">
              <div class="row-h"><h3>B 最小人力</h3>${tag('wn', '接近可行')}</div>
              <div class="small muted">產生時採：間隔至少 8 天，允許同日兼職、不限定廚務人員只做廚務、不刻意平均分攤（盡量用少數人排到上限）；上限廚務 ${h(M.R.p.cookMax)} 次、其他 ${h(M.R.p.otherMax)} 次。（以此規則實際試排，結果仍以目前規則集檢查違規。）</div>
              <div style="display:flex;align-items:baseline;gap:8px"><span class="num t-warn" style="font-size:32px;font-weight:700">${sum.B.gapShared}</span><span class="muted">人缺口（估算；共用）· 分區合計 ${sum.B.areaGapSum}</span></div>
              <div class="small muted">需要 ${sum.B.need} 人。分區缺口：${sum.B.areaShort.map((x) => `${x.area} ${x.gap}`).join('、')}。</div>
              <div class="small">用途：招募新人與跨區支援的底線。</div>
            </div>

            <div class="plan-card ${selPlan === 'C' ? 'on' : ''}" data-act="a1-pick-plan" data-plan="C" style="cursor:pointer">
              <div class="row-h"><h3>C 現有人力試排</h3>${tag(selPlan === 'C' ? 'ok' : 'no', selPlan === 'C' ? '已選' : '點選')}</div>
              <div class="small muted">用目前規則與現有 ${sum.activeAll.length} 人名冊實際試排。排不進去的留空，違反的標出來。</div>
              ${sum.C.pending ? `<div class="small muted">尚未試排。試排約需 1 秒，按下按鈕才計算（不會寫入任何資料）。</div>
              <div class="acts"><button type="button" class="btn sm pri-out" data-act="a1-sim-c" ${CUI.a1.simBusy ? 'disabled' : ''}>${CUI.a1.simBusy ? '計算中…' : '計算試排預測'}</button></div>` : `<div style="display:flex;align-items:baseline;gap:8px"><span class="num t-ok" style="font-size:32px;font-weight:700">${sum.C.got.toLocaleString()}</span><span class="muted">／ ${sum.C.need.toLocaleString()} 人次${sum.C.live ? '已排' : '（試排預測）'}</span></div>
              <div class="small muted">${sum.C.slotCnt} 格勤務；違規 ${sum.C.v}、注意 ${sum.C.n}；尚缺 ${sum.C.shortPeople} 人次（${sum.C.shortSlots} 格）。</div>`}
              ${emptyGrpSlots ? `<div class="small muted">另有 ${emptyGrpSlots} 格屬固定組別但組別名單是空的，系統不會排進這些格；請先到各組別頁設定名單。</div>` : ''}
              <div class="small">用途：帶進各區討論與協調的初版。</div>
            </div>
          </div>

          <section class="card">
            <div class="row-h"><h2>產生選項</h2><span class="muted small">設定範圍與原則後點擊上方「只重排選定範圍」或「產生初版」</span></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:12px">
              <label>範圍
                <select id="a1Scope" ${dis} data-act-change="a1-opt" data-k="scope">
                  <option value="all" ${CUI.a1.scope === 'all' ? 'selected' : ''}>全年</option>
                  <option value="month" ${CUI.a1.scope === 'month' ? 'selected' : ''}>指定月份</option>
                  <option value="area" ${CUI.a1.scope === 'area' ? 'selected' : ''}>指定區</option>
                  <option value="empty" ${CUI.a1.scope === 'empty' ? 'selected' : ''}>只補空格</option>
                </select>
              </label>
              ${CUI.a1.scope === 'month' ? `<label>選擇月份
                <select id="a1ScopeMonth" ${dis} data-act-change="a1-opt" data-k="scopeMonth">
                  ${months.map((m) => `<option value="${m}" ${CUI.a1.scopeMonth === m ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}
                </select>
              </label>` : ''}
              ${CUI.a1.scope === 'area' ? `<label>選擇區
                <select id="a1ScopeArea" ${dis} data-act-change="a1-opt" data-k="scopeArea">
                  ${E.ALL_WORK_AREAS.map((a) => `<option ${CUI.a1.scopeArea === a ? 'selected' : ''}>${a}</option>`).join('')}
                </select>
              </label>` : ''}
              <label>排到哪一層
                <select id="a1Layer" ${dis} data-act-change="a1-opt" data-k="layer">
                  <option value="individual" ${CUI.a1.layer === 'individual' ? 'selected' : ''}>區、組、個人（系統先排，各區再改）</option>
                  <option value="area_group" ${CUI.a1.layer === 'area_group' ? 'selected' : ''}>只排到區與組（不寫入名單，人由各區排）</option>
                </select>
              </label>
              <label>人數不足時
                <select id="a1Shortage" ${dis} data-act-change="a1-opt" data-k="shortage">
                  <option value="gap" ${CUI.a1.shortage === 'gap' ? 'selected' : ''}>留空並列入缺口</option>
                  <option value="cross" ${CUI.a1.shortage === 'cross' ? 'selected' : ''}>允許跨區補人</option>
                  <option value="min" ${CUI.a1.shortage === 'min' ? 'selected' : ''}>降到需求下限（每格目標人數 85%）</option>
                </select>
              </label>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px 20px">
              <label class="ck"><input type="checkbox" ${dis} data-act-change="a1-chk" data-k="keepLocked" ${CUI.a1.keepLocked ? 'checked' : ''}> 保留已鎖定與手動調整（含區長已確認）</label>
              <label class="ck"><input type="checkbox" ${dis} data-act-change="a1-chk" data-k="prefAff" ${CUI.a1.prefAff ? 'checked' : ''}> 優先帶入固定搭檔</label>
              <label class="ck"><input type="checkbox" ${dis} data-act-change="a1-chk" data-k="noViol" ${CUI.a1.noViol ? 'checked' : ''}> 不選會造成違規的人</label>
              <label class="ck"><input type="checkbox" ${dis} data-act-change="a1-chk" data-k="newTrainee" ${CUI.a1.newTrainee ? 'checked' : ''}> 新人先排見習</label>
              <label class="ck"><input type="checkbox" ${dis} data-act-change="a1-chk" data-k="includeSubmitted" ${CUI.a1.includeSubmitted ? 'checked' : ''}> 連已送出／已確認的區一併重排（預設不動）</label>
            </div>
          </section>

          <section class="card">
            <div class="row-h"><h2>初版留下的問題，以及建議做法</h2><span class="muted small">每一項都可以檢視明細或直接轉成提案交給各區討論</span></div>
            ${diags.map((g) => `<div class="coord-item">
              <div>
                ${tag(g.cls, g.kind)}
                <div style="font-weight:700;margin-top:6px">${esc(g.t)}</div>
                <div class="small muted">${esc(g.why)}</div>
                ${CUI.a1.openDiag === g.id ? `<div class="card" style="margin-top:8px;padding:10px;background:var(--sunk)">
                  <div class="small" style="font-weight:700">明細摘要</div>
                  ${g.details.length ? g.details.map((d) => `<div class="small">• ${esc(d)}</div>`).join('') : '<div class="small muted">目前無符合缺口項目</div>'}
                </div>` : ''}
              </div>
              <div class="small">
                <div style="font-weight:700;color:var(--muted)">建議做法</div>
                <div>${esc(g.s1)}</div>
                <div>${esc(g.s2)}</div>
              </div>
              <div class="acts">
                <button type="button" class="btn sm pri-out" data-act="a1-diag-detail" data-id="${g.id}">${CUI.a1.openDiag === g.id ? '收合明細' : g.actLabel}</button>
                <button type="button" class="btn sm" data-act="a1-to-prop" data-id="${g.id}">轉成提案</button>
              </div>
            </div>`).join('')}
          </section>
        </div>
      </div>
    </main>`;
  }

  /* ================================================================
   * A2 年度總表與勤務格 (#/a2)
   * ================================================================ */

  function computeAreaDelta(ctx, slotId) {
    const { E } = ctx;
    const s0 = ctx.M.byId[slotId];
    if (!s0) return {};
    const { baseSt, simSt } = cloneEngineState(ctx);
    const acks = ctx.normAcks();
    const isAcc = (c) => acks[E.issueKey(c)] && acks[E.issueKey(c)].st === '接受例外';
    const opts = E.isCookSlot(s0)
      ? E.AREAS.concat(['機動', '青年班'])
      : s0.cat === '交通'
        ? ['交通隊']
        : E.AREAS.concat(s0.cat === '洗碗' ? ['新民班'] : []);
    if (s0.area && !opts.includes(s0.area)) opts.unshift(s0.area);

    const res = {};
    try {
      E.setState(simSt);
      const b0 = E.areaIssues(ctx.M).filter((c) => !isAcc(c));
      const v0 = b0.filter((c) => c.lvl === '違規').length;
      const n0 = b0.filter((c) => c.lvl === '注意').length;
      const origEd = simSt.edits[slotId];
      for (const a of opts) {
        const grp = E.defaultGroupForAreaCat(a, s0.cat);
        simSt.edits[slotId] = Object.assign({}, origEd || {}, { area: a, grp: grp || '' });
        const m2 = E.buildModel();
        const b2 = E.areaIssues(m2).filter((c) => !isAcc(c));
        res[a] = {
          dv: b2.filter((c) => c.lvl === '違規').length - v0,
          dn: b2.filter((c) => c.lvl === '注意').length - n0
        };
      }
    } finally {
      E.setState(baseSt);
    }
    return res;
  }


  /* ================================================================
   * 各區負擔統計（年度總表、改派試算、協調說明共用）
   * ================================================================ */

  const LOAD_COLS = [
    ['cook', '廚務'], ['srv', '服/整'], ['lj', '禮節'], ['wash', '洗碗'],
    ['jzW', '忠恕平'], ['jzS', '忠恕六'], ['jzU', '忠恕日'], ['ex', '前晚協辦'], ['traffic', '交通']
  ];
  const LOAD_LABEL = { cook: '廚務', srv: '服務／環境整理', lj: '禮節', wash: '洗碗', jzW: '忠恕平日', jzS: '忠恕週六', jzU: '忠恕週日', ex: '前晚／協辦', traffic: '交通' };

  function loadKeyOf(E, s) {
    if (E.isCookSlot(s)) return 'cook';
    if (s.cat === '環境整理' || s.cat === '服務') return 'srv';
    if (s.cat === '禮節') return 'lj';
    if (s.cat === '洗碗') return 'wash';
    if (s.cat === '忠恕平日') return 'jzW';
    if (s.cat === '忠恕週六') return 'jzS';
    if (s.cat === '忠恕週日') return 'jzU';
    if (s.cat === '大典前晚' || s.cat === '協辦') return 'ex';
    if (s.cat === '交通') return 'traffic';
    return '';
  }
  const fmtN = (n) => (n == null ? '—' : Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toFixed(1));
  const fmt2 = (n) => (n == null ? '—' : n.toFixed(2));
  function ratioCls(r) {
    if (r == null) return 'muted';
    if (r >= 1.25) return 't-bad';
    if (r >= 1.1) return 't-warn';
    if (r <= 0.85) return 'load-lo';
    return '';
  }

  /** 各區未處理問題數：區層級違規／注意，以及其他（個人、勤務格） */
  function areaIssueCounts(ctx) {
    const out = {};
    for (const c of ctx.ISS || []) {
      if (c.accepted || !c.area) continue;
      for (const a of String(c.area).split('、')) {
        const o = out[a] = out[a] || { av: 0, an: 0, pv: 0, pn: 0 };
        if (c.scope === '區') { if (c.lvl === '違規') o.av++; else o.an++; } else if (c.lvl === '違規') o.pv++; else o.pn++;
      }
    }
    return out;
  }

  function a2LoadData(ctx) {
    const { E, M } = ctx;
    const useMonth = CUI.a2.loadScope === 'month' && CUI.a2.month;
    return E.areaLoad(M, useMonth ? { filter: (s) => slotMonthMatch(s, CUI.a2.month) } : null);
  }

  /**
   * 各區負擔表
   * opts.compact：協調頁用的精簡欄位；opts.hiKey：強調某一類欄位；opts.hiAreas：強調的區
   */
  function renderAreaLoad(ctx, opts) {
    opts = opts || {};
    const { E, esc, tag } = ctx;
    const L = opts.L || a2LoadData(ctx);
    const iss = areaIssueCounts(ctx);
    const hiAreas = opts.hiAreas || [];
    const list = E.ALL_WORK_AREAS.filter((a) => L.rows[a].slots || L.rows[a].people);
    const cols = opts.compact ? [] : LOAD_COLS.filter(([k]) => list.some((a) => L.rows[a][k]));
    const sum = { need: 0, got: 0, hol: 0, wk: 0, leave: 0, people: 0 };
    cols.forEach(([k]) => { sum[k] = 0; });
    for (const a of E.AREAS) for (const k in sum) sum[k] += L.rows[a][k] || 0;

    const issCell = (a) => {
      const o = iss[a];
      if (!o) return '';
      const t = `區層級 違規 ${o.av}、注意 ${o.an}；個人與勤務格 違規 ${o.pv}、注意 ${o.pn}`;
      return `<span title="${esc(t)}">${o.av ? tag('bad', '違規 ' + o.av) : ''}${o.an ? ' ' + tag('wn', '注意 ' + o.an) : ''}${!o.av && !o.an && (o.pv || o.pn) ? `<span class="small muted">個人 ${o.pv + o.pn}</span>` : ''}</span>`;
    };
    const head = `<tr><th>區</th>${cols.map(([k, n]) => `<th class="r ${k === opts.hiKey ? 'hi' : ''}">${n}</th>`).join('')}
      <th class="r">假日次</th><th class="r">平日次</th><th class="r">請假天</th><th class="r">已排／需要</th><th class="r">可排人數</th><th class="r">人均需求</th><th class="r">負擔比</th><th>問題</th></tr>`;
    const body = list.map((a) => {
      const o = L.rows[a];
      const six = E.AREAS.includes(a);
      const pct = o.need ? Math.round(o.got / o.need * 100) : 0;
      const cls = [hiAreas.includes(a) ? 'hi' : '', CUI.a2.area === a && !opts.compact ? 'on' : ''].join(' ');
      return `<tr class="${cls}" data-act="a2-load-area" data-area="${esc(a)}" tabindex="0" role="button" aria-label="篩選 ${esc(a)} 的勤務">
        <td><b class="${six ? 'c-' + esc(a) : ''}">${esc(a)}</b></td>
        ${cols.map(([k]) => `<td class="r num ${k === opts.hiKey ? 'hi' : ''}">${fmtN(o[k])}</td>`).join('')}
        <td class="r num"><b>${fmtN(o.hol)}</b></td>
        <td class="r num ${o.wk ? 't-warn' : 'muted'}">${fmtN(o.wk)}</td>
        <td class="r num">${fmtN(o.leave)}</td>
        <td class="r num"><span class="${o.got < o.need ? '' : 't-ok'}">${o.got}／${o.need}</span> <span class="small muted">${pct}%</span></td>
        <td class="r num">${six ? o.people : '—'}</td>
        <td class="r num"><b>${fmt2(o.perCap)}</b></td>
        <td class="r num ${ratioCls(o.ratio)}"><b>${fmt2(o.ratio)}</b></td>
        <td>${issCell(a)}</td>
      </tr>`;
    }).join('');
    const foot = `<tr class="tot"><td>六區合計</td>${cols.map(([k]) => `<td class="r num">${fmtN(sum[k])}</td>`).join('')}
      <td class="r num">${fmtN(sum.hol)}</td><td class="r num">${fmtN(sum.wk)}</td><td class="r num">${fmtN(sum.leave)}</td>
      <td class="r num">${sum.got}／${sum.need}</td><td class="r num">${sum.people}</td><td class="r num">${fmt2(L.avg)}</td><td class="r num">1.00</td><td></td></tr>`;
    return tw('各區負擔統計', `<table class="load-table${opts.compact ? ' compact' : ''}"><thead>${head}</thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>`);
  }

  function loadNoteHtml(L) {
    return `次數依場次計，聯合勤務（基新隊、新莊＋基隆洗碗、基隆＋新莊前晚）各算 0.5；請假天＝落在平日（不含國定假日）的天數。
      人均需求＝需求人次 ÷ 該區可排人數（不含不再排班）；負擔比＝人均需求 ÷ 六區平均 ${fmt2(L.avg)}，1.00 為平均，
      <span class="t-warn">1.10 以上</span>、<span class="t-bad">1.25 以上</span>偏重，<span class="load-lo">0.85 以下</span>偏輕。點選任一列可篩選該區勤務。`;
  }

  function renderA2LoadSection(ctx, selSlot) {
    const { E } = ctx;
    if (!CUI.a2.loadOpen) return '';
    const L = a2LoadData(ctx);
    const hiKey = selSlot ? loadKeyOf(E, selSlot) : '';
    const scopeTxt = CUI.a2.loadScope === 'month' && CUI.a2.month ? `${CUI.a2.month === '117' ? '117 年 1–2 月' : CUI.a2.month + ' 月'}` : '全年';
    return `<section class="card load-card">
      <div class="row-h">
        <h2 style="margin:0">各區負擔統計（${scopeTxt}）</h2>
        <div class="acts">
          ${CUI.a2.month ? `<div class="acts" role="group" aria-label="統計範圍">
            <button type="button" class="btn sm ${CUI.a2.loadScope !== 'month' ? 'pri' : ''}" data-act="a2-load-scope" data-v="year">全年</button>
            <button type="button" class="btn sm ${CUI.a2.loadScope === 'month' ? 'pri' : ''}" data-act="a2-load-scope" data-v="month">只算 ${CUI.a2.month === '117' ? '117' : CUI.a2.month + ' 月'}</button>
          </div>` : ''}
          ${CUI.a2.area ? `<button type="button" class="btn sm" data-act="a2-load-area" data-area="">清除區篩選</button>` : ''}
          <button type="button" class="btn sm" data-act="a2-load-toggle">收合</button>
        </div>
      </div>
      ${renderAreaLoad(ctx, { L, hiKey, hiAreas: selSlot ? [selSlot.area] : [] })}
      <div class="small muted">${loadNoteHtml(L)}${selSlot && hiKey ? ` 目前選取的勤務屬「${LOAD_LABEL[hiKey]}」，已標示該欄。` : ''}</div>
    </section>`;
  }

  /**
   * 某一格在 from、to 兩區之間移動前後的負擔（L 為目前狀態：這一格目前在 s.area）
   * 回傳 { A: 移出區, B: 承接區 }，各含 0（移動前）與 1（移動後）的值
   */
  function shiftPair(ctx, L, s, from, to) {
    const { E, M } = ctx;
    const key = loadKeyOf(E, s), sh = Number.isFinite(+s.share) ? +s.share : 1;
    const side = (a, o0, o1, dc) => ({
      area: a,
      perCap0: o0.perCap, perCap1: o1.perCap, ratio0: o0.ratio, ratio1: o1.ratio,
      hol0: o0.hol, hol1: o1.hol, wk0: o0.wk, wk1: o1.wk, leave0: o0.leave, leave1: o1.leave, dc
    });
    let A, B;
    if (s.area === from) {
      const r = E.areaLoadShift(L, s, M, to);
      const f = r.from, t = r.to;
      A = side(from, f, { perCap: f.perCap2, ratio: f.ratio2, hol: f.hol2, wk: f.wk2, leave: f.leave2 }, -sh);
      B = side(to, t, { perCap: t.perCap2, ratio: t.ratio2, hol: t.hol2, wk: t.wk2, leave: t.leave2 }, sh);
      A.cnt0 = (L.rows[from] || {})[key] || 0; A.cnt1 = A.cnt0 - sh;
      B.cnt0 = (L.rows[to] || {})[key] || 0; B.cnt1 = B.cnt0 + sh;
    } else {
      // 已改派：目前在 to；往回推算移動前（在 from）的值
      const r = E.areaLoadShift(L, s, M, from);
      const cur = r.from, back = r.to; // cur＝to 區（扣掉這格＝移動前），back＝from 區（加回這格＝移動前）
      A = side(from, { perCap: back.perCap2, ratio: back.ratio2, hol: back.hol2, wk: back.wk2, leave: back.leave2 }, back, -sh);
      B = side(to, { perCap: cur.perCap2, ratio: cur.ratio2, hol: cur.hol2, wk: cur.wk2, leave: cur.leave2 }, cur, sh);
      A.cnt1 = (L.rows[from] || {})[key] || 0; A.cnt0 = A.cnt1 + sh;
      B.cnt1 = (L.rows[to] || {})[key] || 0; B.cnt0 = B.cnt1 - sh;
    }
    return { A, B, key };
  }

  /** 協調用的改派說明文字（可貼 LINE 或提案原因） */
  function buildShiftNote(ctx, s, from, to, dv, dn) {
    const { E, M, BASE } = ctx;
    const L = E.areaLoad(M);
    const { A, B, key } = shiftPair(ctx, L, s, from, to);
    const act = ((BASE.days || {})[s.d] || {}).act || s.label || '';
    const done = s.area === to;
    const arrow = (x, y, f) => `${f(x)}→${f(y)}`;
    const lines = [];
    lines.push(`【改派說明】${ctx.dLabel(s)} ${act ? act + ' ' : ''}${s.cat}${s.grp ? '（' + s.grp + '）' : ''}`);
    lines.push(done ? `已由 ${from} 改派為 ${to}` : `擬由 ${from} 改派 ${to}`);
    lines.push(`・${LOAD_LABEL[key] || s.cat}次數：${from} ${arrow(A.cnt0, A.cnt1, fmtN)}、${to} ${arrow(B.cnt0, B.cnt1, fmtN)}`);
    const per = [A, B].filter((x) => x.perCap0 != null);
    if (per.length) {
      lines.push(`・人均需求（六區平均 ${fmt2(L.avg)}）：${per.map((x) => `${x.area} ${arrow(x.perCap0, x.perCap1, fmt2)}`).join('、')}`);
      lines.push(`・負擔比：${per.map((x) => `${x.area} ${arrow(x.ratio0, x.ratio1, fmt2)}`).join('、')}`);
    }
    lines.push(s.weekday
      ? `・${to} 平日次 ${arrow(B.wk0, B.wk1, fmtN)}，這一格需請假 ${s.wdays} 天`
      : `・${to} 假日次 ${arrow(B.hol0, B.hol1, fmtN)}（這一格不需請假）`);
    if (dv != null) lines.push(`・規則試算：區層級${fmtDelta(dv, '違規')}、${fmtDelta(dn, '注意')}`);
    return lines.join('\n');
  }

  /** 檢視器：改派參考（各候選區目前負擔、改派後變化、規則試算） */
  function renderAreaShiftTable(ctx, s, areaDelta) {
    const { E, M, esc } = ctx;
    const opts = jtFilterAreaOpts(ctx, s, Object.keys(areaDelta));
    if (opts.length < 2) return '';
    const L = E.areaLoad(M);
    const key = loadKeyOf(E, s);
    const base = baseSlotOf(ctx, s.id);
    const baseArea = base ? base.area : s.area;
    const cands = opts.filter((a) => a !== s.area).map((a) => {
      const p = shiftPair(ctx, L, s, s.area, a);
      const d = areaDelta[a] || { dv: 0, dn: 0 };
      return { a, p, d, sortKey: [d.dv, d.dn, p.B.ratio1 == null ? 9 : p.B.ratio1] };
    }).sort((x, y) => x.sortKey[0] - y.sortKey[0] || x.sortKey[1] - y.sortKey[1] || x.sortKey[2] - y.sortKey[2]);
    const best = cands[0];
    const curO = L.rows[s.area] || {};
    const fromAfter = best ? best.p.A : null;
    const dTxt = (d) => `<span class="${d.dv > 0 ? 't-bad' : d.dv < 0 ? 't-ok' : 'muted'}">${fmtDelta(d.dv, '違規')}</span> · <span class="${d.dn > 0 ? 't-warn' : d.dn < 0 ? 't-ok' : 'muted'}">${fmtDelta(d.dn, '注意')}</span>`;
    const canCopy = !isPub(ctx);
    const kLabel = esc(LOAD_LABEL[key] || s.cat);
    const areaB = (a) => `<b class="${E.AREAS.includes(a) ? 'c-' + esc(a) : ''}">${esc(a)}</b>`;
    const noteBtn = (from, to, label) => (canCopy ? `<button type="button" class="btn sm" data-act="a2-copy-note" data-sid="${esc(s.id)}" data-from="${esc(from)}" data-to="${esc(to)}">${label || '說明'}</button>` : '');
    const curRow = `<div class="shift-row cur">
      <div class="shift-h">${areaB(s.area)} <span class="small muted">目前負責${s.area !== baseArea ? `（原 ${esc(baseArea)}）` : ''}</span><span class="sp"></span>${s.area !== baseArea ? noteBtn(baseArea, s.area) : ''}</div>
      <div class="shift-d small num">${kLabel} ${fmtN(curO[key])} · 假日 ${fmtN(curO.hol)} · 平日 ${fmtN(curO.wk)} · 人均 ${fmt2(curO.perCap)}${fromAfter && fromAfter.perCap1 != null ? `（移出後 ${fmt2(fromAfter.perCap1)}）` : ''} · 比 <b class="${ratioCls(curO.ratio)}">${fmt2(curO.ratio)}</b></div>
    </div>`;
    const jtLoad = s.joint ? `<div class="shift-row"><div class="shift-d small num"><b>合作各區目前負擔</b>（${kLabel}，依名額比例計）：${E.jointParts(M, s).map((x) => { const o = L.rows[x.area] || {}; return `${areaB(x.area)} ${fmtN(o[key])} 次 · 比 <span class="${ratioCls(o.ratio)}">${fmt2(o.ratio)}</span>`; }).join('　')}</div></div>` : '';
    const rows = cands.map((c) => {
      const B = c.p.B;
      return `<div class="shift-row${c === best ? ' best' : ''}">
        <div class="shift-h">${areaB(c.a)}${c === best ? ' ' + ctx.tag('ok', '建議') : ''}<span class="sp"></span><span class="small">${dTxt(c.d)}</span>${noteBtn(s.area, c.a)}</div>
        <div class="shift-d small num">${kLabel} ${fmtN(B.cnt0)}→<b>${fmtN(B.cnt1)}</b> · ${s.weekday ? `平日 ${fmtN(B.wk0)}→<b>${fmtN(B.wk1)}</b>（請假 ${s.wdays} 天）` : `假日 ${fmtN(B.hol0)}→<b>${fmtN(B.hol1)}</b>`}${B.perCap0 == null ? '' : ` · 人均 ${fmt2(B.perCap0)}→<b>${fmt2(B.perCap1)}</b> · 比 <span class="${ratioCls(B.ratio0)}">${fmt2(B.ratio0)}</span>→<b class="${ratioCls(B.ratio1)}">${fmt2(B.ratio1)}</b>`}</div>
      </div>`;
    }).join('');
    const note = CUI.a2.note && CUI.a2.note.sid === s.id ? CUI.a2.note : null;
    return `<div class="shift-ref">
      <div class="row-h"><b>改派參考：各區負擔</b><span class="small muted">六區平均人均 ${fmt2(L.avg)}</span></div>
      <div class="shift-list">${curRow}${jtLoad}${rows}</div>
      <div class="small muted">「建議」依序比較：區層級違規最少、注意最少、改派後負擔比最低。按「說明」產生可貼到 LINE 或提案的協調說明。</div>
      ${note ? `<label class="small">協調說明（已複製，可再修改）<textarea id="a2NoteTxt" rows="7" readonly style="font-size:13px">${esc(note.text)}</textarea></label>
        <div class="acts"><button type="button" class="btn sm" data-act="a2-copy-note-again">再複製一次</button>
        ${ctx.me() ? `<a class="btn sm blue-out" href="#/p/new?area=${encodeURIComponent(E.AREAS.includes(note.from) ? note.from : '')}&slot=${encodeURIComponent(s.id)}&type=換區">用這段開提案</a>` : ''}
        <button type="button" class="btn sm" data-act="a2-note-close">關閉</button></div>` : ''}
    </div>`;
  }

  function baseSlotOf(ctx, id) {
    return (ctx.BASE.slots || []).find((x) => x.id === id) || ((ctx.E.getState().extra || {})[id]) || null;
  }

  function filteredA2Slots(ctx, bySlot, fl) {
    const { E, M } = ctx;
    const F = fl || CUI.a2; // v25：雙表互換各表有自己的區／類別／檢查狀態／搜尋（月份共用）
    let L = M.slots.slice();
    if (CUI.a2.month) L = L.filter((s) => slotMonthMatch(s, CUI.a2.month));
    if (F.area) L = L.filter((s) => s.area === F.area);
    if (F.cat) {
      L = L.filter((s) => (F.cat === '忠恕' ? s.cat.startsWith('忠恕') : s.cat === F.cat));
    }
    const only = F.only === true ? 'any' : F.only;
    if (only) {
      L = L.filter((s) => {
        if (only === 'cancel') return !!s.cancel;
        if (s.cancel) return false;
        const c = ctx.cnt(bySlot[s.id]);
        const need = E.slotNeed(M, s);
        const hd = E.holdOf(s);
        const gap = E.holdGap(hd, M.asg[s.id].p.length, need);
        if (only === 'any') return c.v > 0 || c.n > 0 || gap > 0;
        if (only === 'v') return c.v > 0;
        if (only === 'n') return c.n > 0;
        if (only === 'short') return gap > 0;
        if (only === 'hold') return !!hd;
        if (only === 'lock') return !!s.lock;
        if (only === 'ok') return c.v === 0 && c.n === 0 && gap === 0;
        return true;
      });
    }
    if (F.q) {
      const q = F.q.trim();
      L = L.filter((s) => {
        const act = ((ctx.BASE.days[s.d] || {}).act || '');
        if (act.includes(q) || (s.label || '').includes(q) || (s.cat || '').includes(q) || (s.area || '').includes(q) || (s.loc || '').includes(q)) return true;
        return (M.asg[s.id].p || []).some((pid) => (M.pById[pid] && M.pById[pid].n.includes(q)));
      });
    }
    return L;
  }

  function renderA2Matrix(ctx, slots, bySlot, selId) {
    const { E, M, BASE, esc, cnt, tag } = ctx;
    const slotDates = new Set(slots.map((s) => s.d));
    const hasFilter = !!(CUI.a2.area || CUI.a2.cat || CUI.a2.only || CUI.a2.q);
    const dateSet = new Set(Object.keys(BASE.days));
    for (const s of slots) if (s.d) dateSet.add(s.d);
    const allDates = [...dateSet].sort().filter((d) => {
      if (CUI.a2.month && !slotMonthMatch({ d }, CUI.a2.month)) return false;
      if (hasFilter) return slotDates.has(d);
      return true;
    });
    const byDay = {};
    for (const s of slots) (byDay[s.d] = byDay[s.d] || []).push(s);

    const cols = [
      ['廚務', (s) => E.isCookSlot(s)],
      ['環境整理', (s) => s.cat === '環境整理'],
      ['服務', (s) => s.cat === '服務'],
      ['禮節', (s) => s.cat === '禮節'],
      ['洗碗', (s) => s.cat === '洗碗'],
      ['忠恕輪值', (s) => s.cat.startsWith('忠恕')],
      ['前晚／協辦', (s) => s.cat === '大典前晚' || s.cat === '協辦'],
      ['交通', (s) => s.cat === '交通']
    ];

    let rowsHtml = '';
    let lastM = '';
    for (const d of allDates) {
      const ym = d.slice(0, 7);
      if (ym !== lastM) {
        rowsHtml += `<tr style="background:var(--sunk);font-weight:700;color:var(--accent-ink)"><td colspan="10">${esc(monthLabel(ym))}</td></tr>`;
        lastM = ym;
      }
      const info = BASE.days[d] || {};
      const ss = byDay[d] || []; // C-25：「此日不需要」的格也保留，才能點選恢復
      const w = E.wdOf(d);
      rowsHtml += `<tr>
        <td class="num" style="white-space:nowrap">${esc(E.fmtD(d))} <span class="muted">${E.WD[w]}</span></td>
        <td><div style="font-weight:600">${esc(info.act || '')}</div>${info.loc ? `<div class="small muted">${esc(info.loc)}</div>` : ''}</td>
        ${cols.map(([, pred]) => `<td>${ss.filter(pred).map((s) => {
          const c = cnt(bySlot[s.id]);
          const got = M.asg[s.id].p.length;
          const need = E.slotNeed(M, s);
          const hd = E.holdOf(s), cls = s.cancel ? '' : c.v ? 'bad' : (c.n || E.holdGap(hd, got, need) > 0) ? 'warn' : '';
          const selCls = s.id === selId ? 'row-sel' : '';
          return `<button type="button" class="matrix-slot chip-slot ${cls} ${selCls}" data-act="a2-sel" data-sid="${s.id}"${s.cancel ? ' title="此日不需要（點選可恢復）" style="opacity:.55;text-decoration:line-through"' : ''}>
            <span class="${E.AREAS.includes(s.area) ? 'c-' + esc(s.area) : ''}">${esc(s.area)}</span>
            ${s.grp ? `<span class="small muted">${esc(s.grp)}</span>` : ''}
            <span class="num small muted">${s.cancel ? '不需要' : `${got}/${need}`}</span>
            ${hd && !s.cancel ? `<span class="small muted">${esc(E.holdLabel(hd))}</span>` : ''}
          </button>`;
        }).join(' ')}</td>`).join('')}
      </tr>`;
    }

    return tw('年度勤務表（矩陣）', `<table class="matrix-table">
      <thead><tr><th>日期</th><th>活動</th>${cols.map(([n]) => `<th>${n}</th>`).join('')}</tr></thead>
      <tbody>${rowsHtml || '<tr><td colspan="10" class="empty">沒有符合條件的日期</td></tr>'}</tbody>
    </table>`, 'table-scroll-y');
  }

  function renderA2List(ctx, passedSlots, passedBySlot, passedSelId) {
    const { E, M, BASE, esc, cnt, tag } = ctx;
    const idx = passedBySlot ? { bySlot: passedBySlot } : buildIndexes(ctx);
    const bySlot = idx.bySlot;
    const slots = passedSlots || filteredA2Slots(ctx, bySlot);
    const selId = passedSelId || CUI.a2.selId || (slots[0] && slots[0].id) || '';

    if (CUI.a2.mode === 'matrix') {
      return renderA2Matrix(ctx, slots, bySlot, selId);
    }

    const rows = slots.map((s) => {
      const got = M.asg[s.id].p.length;
      const need = E.slotNeed(M, s);
      const c = cnt(bySlot[s.id]);
      const hd = E.holdOf(s), gap = E.holdGap(hd, got, need); // v23
      const info = BASE.days[s.d] || {};
      const selCls = s.id === selId ? 'row-sel' : '';
      let stTag = tag('ok', '通過');
      let noteTxt = s.src || '';
      if (s.cancel) {
        stTag = tag('no', '不需要');
        noteTxt = '此日已標為不需要';
      } else if (c.v) {
        stTag = tag('bad', `違規 ${c.v}`);
        noteTxt = (bySlot[s.id].find((x) => !x.accepted && x.lvl === '違規') || {}).msg || '';
      } else if (c.n) {
        stTag = tag('wn', `注意 ${c.n}`);
        noteTxt = (bySlot[s.id].find((x) => !x.accepted && x.lvl === '注意') || {}).msg || '';
      } else if (hd && !gap) {
        stTag = tag('hold', E.holdLabel(hd));
      } else if (gap > 0) {
        stTag = tag('wn', got ? `缺 ${gap}` : '待排');
        if (hd) noteTxt = E.holdLabel(hd);
      } else if (s.lock) {
        stTag = tag('pre', '已鎖定');
      }

      return `<div class="a2-grid ${selCls}" data-act="a2-sel" data-sid="${s.id}" role="button" tabindex="0" style="cursor:pointer${s.cancel ? ';opacity:0.55' : ''}">
        <div class="num small">${esc(E.fmtD(s.d))}（${E.WD[s.wd]}）</div>
        <div><div style="font-weight:500">${esc(s.label || info.act || s.cat)}</div><div class="small muted">${esc(s.loc)}${s.edited ? ' · 已改派' : ''}${a2ChgNote(ctx, s) ? ` · <span class="t-warn">${esc(a2ChgNote(ctx, s))}</span>` : ''}</div></div>
        <div><b>${esc(s.cat)}</b>${s.grp ? ` <span class="small muted">${esc(s.grp)}</span>` : ''}</div>
        ${s.joint && !s.cancel ? `<div><span class="small muted">合作</span> ${E.jointParts(M, s).map((x) => x.id === s.id ? `<b class="${E.AREAS.includes(x.area) ? 'c-' + esc(x.area) : ''}">${esc(jtUnitText(E, x))}</b>` : `<span class="${E.AREAS.includes(x.area) ? 'c-' + esc(x.area) : ''}" style="opacity:.55">${esc(jtUnitText(E, x))}</span>`).join('＋')}</div>`
        : `<div class="${E.AREAS.includes(s.area) ? 'c-' + esc(s.area) : ''}" style="font-weight:700">${esc(s.area || '未定')}</div>`}
        <div class="num small ${!s.cancel && gap > 0 ? 't-bad' : ''}">${s.cancel ? '—' : `${got}／${need}`}</div>
        <div>${stTag} <span class="small muted">${esc(noteTxt.slice(0, 22))}${noteTxt.length > 22 ? '…' : ''}</span></div>
      </div>`;
    }).join('');

    return tw('年度勤務表', `<div class="a2-table">
      <div class="a2-grid hd"><div>日期</div><div>活動</div><div>勤務</div><div>負責</div><div>人數</div><div>檢查</div></div>
      ${rows || '<div class="empty">沒有符合條件的勤務格</div>'}
    </div>`, 'table-scroll-y');
  }

  /* ---- v22 合作格：負責單位（A2 檢視器） ---- */
  const JT_COOK_GRP_AREA = { '1': '內湖', '2': '內湖', '3': '瑞芳', '7': '瑞芳', '4': '三重', '5': '三重', '6': '基隆', '機動': '機動' };
  const JT_EXTRA_AREAS = ['青年班', '新民班'];
  const isExtraSlot = (ctx, s) => !!((ctx.E.getState().extra || {})[s.id]);
  /** 單位標示：廚務「3組（瑞芳）」，其餘為區名 */
  function jtUnitText(E, x) {
    if (E.isCookSlot(x)) return (x.grp === '機動' || x.area === '機動' ? '機動組' : (x.grp ? x.grp + '組' : '')) + '（' + (x.area || '') + '）';
    return x.area || '';
  }
  /** 可加入的合作區（非廚務）或組（廚務）；回傳 [{v, t}] */
  function jtAddOptions(ctx, s) {
    const { E, M } = ctx;
    const parts = E.jointParts(M, s);
    if (E.isCookSlot(s)) {
      const have = parts.map((x) => String(x.grp));
      return Object.keys(JT_COOK_GRP_AREA).filter((g) => !have.includes(g))
        .map((g) => ({ v: g, t: `${g === '機動' ? '機動組' : g + '組'}（${JT_COOK_GRP_AREA[g]}）` }));
    }
    const areas = E.jointAreas(M, s);
    return E.AREAS.concat(JT_EXTRA_AREAS).filter((a) => !areas.includes(a)).map((a) => ({ v: a, t: a }));
  }
  /** 改派選項：合作格（非廚務）排除同組其他分擔單位已有的區 */
  function jtFilterAreaOpts(ctx, s, opts) {
    const { E, M } = ctx;
    if (!s.joint || E.isCookSlot(s)) return opts;
    const others = E.jointParts(M, s).filter((x) => x.id !== s.id).map((x) => x.area);
    return opts.filter((a) => a === s.area || !others.includes(a));
  }
  const jtEven = (arr) => !arr.length || (Math.max.apply(null, arr) - Math.min.apply(null, arr) <= 1);
  /** 合作格（含非合作原格）的原需求合計：同 jt 的基準格（含已取消）的基準名額 */
  function jtOrigTotal(ctx, s) {
    const { M } = ctx;
    if (!s.jt) return null;
    let tot = 0, any = false;
    for (const x of M.slots) {
      if (x.jt !== s.jt) continue;
      const b = (ctx.BASE.slots || []).find((y) => y.id === x.id);
      if (b) { tot += +b.need || 0; any = true; }
    }
    return any ? tot : null;
  }

  function renderJointBlock(ctx, s, adminEd) {
    const { E, M, esc, tag } = ctx;
    if (s.cat === '交通') return '';
    const dAdm = adminEd ? '' : 'disabled';
    const parts = E.jointParts(M, s);
    const cook = E.isCookSlot(s);
    const addOpts = jtAddOptions(ctx, s);
    const noun = cook ? '合作組' : '合作區';
    const addUi = !addOpts.length || s.cancel ? '' : (s.joint || CUI.a2.jtOpen === s.id)
      ? `<div class="acts" style="align-items:center">
          <select id="a2JtAdd_${esc(s.id)}" aria-label="選擇要加入的${noun}" ${dAdm}>
            ${addOpts.map((o) => `<option value="${esc(o.v)}">${esc(o.t)}</option>`).join('')}
          </select>
          <button type="button" class="btn sm pri-out" data-act="a2-jt-add" data-sid="${esc(s.id)}" ${dAdm}>＋加入${noun}</button>
          ${!s.joint ? `<button type="button" class="btn sm" data-act="a2-jt-open" data-sid="">取消</button>` : ''}
        </div>`
      : `<div class="acts"><button type="button" class="btn sm pri-out" data-act="a2-jt-open" data-sid="${esc(s.id)}" ${dAdm}>＋加入${noun}</button></div>`;
    if (!s.joint) {
      return `<div style="display:flex;flex-direction:column;gap:6px">
        <div class="row-h"><b>負責單位</b><span class="small muted">${s.cancel ? '此日不需要' : '單一單位負責'}</span></div>
        ${addUi}
      </div>`;
    }
    const rows = parts.map((x) => {
      const got = M.asg[x.id].p.length, nd = E.slotNeed(M, x);
      const cur = x.id === s.id;
      return `<div style="display:grid;grid-template-columns:1fr auto;gap:6px 8px;align-items:center;padding:6px 8px;border-radius:8px;background:${cur ? 'var(--sunk)' : 'transparent'};border:1px solid var(--line)">
        <div style="min-width:0"><b class="${E.AREAS.includes(x.area) ? 'c-' + esc(x.area) : ''}">${esc(jtUnitText(E, x))}</b>
          ${!cook && x.grp ? `<span class="small muted">${esc(x.grp)}</span>` : ''}
          <span class="small num ${got < nd ? 't-warn' : 'muted'}">已排 ${got}／${nd}</span></div>
        <div class="acts" style="flex:none;align-items:center">
          ${cook ? '<span class="small muted">名額：整組</span>'
            : `<label class="small" style="display:flex;align-items:center;gap:4px;min-height:0">名額<input id="a2JtNeed_${esc(x.id)}" type="number" min="0" max="200" value="${+x.need || 0}" style="width:64px" ${dAdm} data-act-change="a2-jt-need" data-sid="${esc(x.id)}" aria-label="${esc(x.area)} 名額"></label>`}
          ${cur ? tag('ok', '目前') : `<button type="button" class="btn sm" data-act="a2-jt-view" data-sid="${esc(x.id)}">檢視</button>`}
          <button type="button" class="btn sm warn-out" data-act="a2-jt-rm" data-sid="${esc(x.id)}" ${dAdm} title="移除這個分擔單位">移除</button>
        </div>
      </div>`;
    }).join('');
    let totalLine = '';
    if (!cook) {
      const tot = parts.reduce((t, x) => t + (+x.need || 0), 0);
      const orig = jtOrigTotal(ctx, s);
      const diff = orig != null && orig !== tot;
      totalLine = `<div class="small ${diff ? 't-warn' : 'muted'}">名額合計 ${tot}${orig != null ? `（原需求 ${orig}）` : ''}${diff ? '：合計與原需求不同，請確認是否需要' : ''}。各區名額分開計算，負擔依名額比例；不足可由各區端「請合作區補充」。</div>`;
    } else {
      totalLine = '<div class="small muted">廚務各組分工由兩組自行協調，系統只並列各組主廚；每組負擔各算 1 次。</div>';
    }
    return `<div style="display:flex;flex-direction:column;gap:6px">
      <div class="row-h"><b>負責單位</b><span class="small muted">合作：${esc(E.jointLabel(M, s))}</span></div>
      ${rows}
      ${totalLine}
      ${addUi}
    </div>`;
  }

  function renderA2Inspector(ctx, s, bySlot, byPid) {
    if (!s) return `<div class="card"><div class="empty">點選左側任一勤務格以檢視與操作。</div></div>`;
    const { E, M, esc, dLabel, roleOf, cnt, tag } = ctx;
    const A = M.asg[s.id];
    const need = E.slotNeed(M, s);
    const gm = s.groupKey ? gmOf(ctx, s.groupKey) : null;
    const areaDelta = computeAreaDelta(ctx, s.id);
    const areaOpts = jtFilterAreaOpts(ctx, s, Object.keys(areaDelta));
    const adminEd = ctx.isAdmin() && !isPub(ctx) && !a2LiveRO(ctx);
    const canPeople = !isPub(ctx) && ctx.can(s.area, s.groupKey ? kindOfGroup(s.groupKey) : 'jz');
    const chgNote = a2ChgNote(ctx, s); // v25 草稿與公告版不同
    const dAdm = adminEd ? '' : 'disabled';
    const dPpl = canPeople ? '' : 'disabled';
    const grpOpts = E.groupOptionsForSlot(s);

    // 已排人員與問題置頂
    const staffRows = A.p.map((pid) => {
      const p = M.pById[pid];
      const r = s.groupKey ? rec(ctx, 'groups', s.groupKey, pid) : rec(ctx, 'assign', s.id, pid);
      const iss = (byPid[pid] || []).filter((c) => !c.accepted && (c.slots.includes(s.id) || ['P5', 'P5b', 'P6'].includes(c.rule)));
      const c = cnt(iss);
      return { p, r, iss, c, sortKey: (r && r.pre ? 100 : 0) + c.v * 20 + c.n * 5 + (E.canLead(p, s) ? 1 : 0) };
    }).sort((a, b) => b.sortKey - a.sortKey);

    const loudStaff = staffRows.filter((x) => (x.r && x.r.pre) || x.c.v > 0 || x.c.n > 0);
    const quietStaff = staffRows.filter((x) => !loudStaff.includes(x));
    const showQuiet = CUI.a2.showAllStaff || quietStaff.length <= 4;
    const visibleStaff = loudStaff.concat(showQuiet ? quietStaff : []);

    // 格層級／區層級問題
    const slotIss = (bySlot[s.id] || []).filter((c) => !c.accepted && (c.pid == null || c.scope !== '人'));
    const allOpenOnSlot = (bySlot[s.id] || []).filter((c) => !c.accepted);

    // 候選人排序
    const rawPool = CUI.a2.crossCands
      ? M.people.filter((p) => !p.off && !A.p.includes(p.id) && p.a !== '金門')
      : E.poolFor(M, s, false);
    const ranked = rawPool.map((p) => ctx.evalInSlot(p, s))
      .sort((a, b) => (a.hard.length - b.hard.length) || b.score - a.score);
    const visibleCands = CUI.a2.showAllCands ? ranked : ranked.slice(0, 5);
    const preBtnLabel = (ctx.isAdmin() && !(ctx.memberOf(s.area) && ctx.memberOf(s.area).status === 'ok') && E.AREAS.includes(s.area)) ? '預排' : '加入';

    // 建議框：挑選最重要的一筆提示
    const topHintIss = allOpenOnSlot.find((c) => c.lvl === '違規') || allOpenOnSlot[0];

    const renderStaffItem = (x) => {
      const { p, r, iss, c } = x;
      const stTag = r && r.pre ? tag('pre', '預排') : c.v ? tag('bad', iss[0].rule + ' 違規') : c.n ? tag('wn', iss[0].rule + ' 注意') : E.canLead(p, s) ? tag('ok', '可帶隊') : '';
      return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:8px;background:var(--sunk)">
        <div style="min-width:0">
          <div><button type="button" class="link" data-act="person" data-pid="${p.id}">${esc(p.n)}</button> <span class="small muted">${esc(roleOf(p) || p.a)}</span></div>
          ${iss.length ? `<div class="small ${c.v ? 't-bad' : 't-warn'}">${esc(iss[0].msg)}</div>` : ''}
        </div>
        <div class="acts" style="flex:none">
          ${stTag}
          ${r && r.pre && ctx.canConfirmPre(s.area) ? `<button type="button" class="btn sm pri" data-act="a2-pre-ok" data-sid="${esc(s.id)}" data-pid="${+p.id}">確認</button>` : ''}
          <button type="button" class="btn sm" data-act="a2-rm-person" ${dPpl} data-sid="${s.id}" data-pid="${p.id}" title="${gm ? '從組別移出' : '從本場移出'}">移出</button>
        </div>
      </div>`;
    };

    return `<div class="card">
      <div><button type="button" class="btn sm insp-back" data-act="a2-back-list">↑ 回到列表</button></div>
      <div>
        <div class="num small muted">${esc(dLabel(s))} · ${esc(s.loc)}${s.lock ? ' · 已鎖定' : ''}${s.cancel ? ' · 此日不需要' : ''}</div>
        <h2 style="font-family:var(--f-disp);font-size:21px;margin:2px 0 4px">${esc(s.label || s.cat)}</h2>
        <div class="small muted">需求 ${need} 人 · ${gm ? `連動組別 ${esc(gm.name)}（<a href="#/g/${gm.id}">進組別頁</a>）` : '依日期排人'} · 來源：${esc(s.src || '基準')}</div>
        ${chgNote ? `<div class="small t-warn">${esc(chgNote)}</div>` : ''}
      </div>

      ${renderJointBlock(ctx, s, adminEd)}

      <div style="display:flex;flex-direction:column;gap:6px">
        <label>負責區（改派即時試算）
          <select id="a2Area_${s.id}" ${dAdm} data-act-change="a2-set-area" data-sid="${s.id}">
            ${areaOpts.map((a) => {
              const d = areaDelta[a] || { dv: 0, dn: 0 };
              const txt = a === s.area ? `${a}（目前）` : `${a}　${fmtDelta(d.dv, '違規')}　${fmtDelta(d.dn, '注意')}`;
              return `<option value="${esc(a)}" ${a === s.area ? 'selected' : ''}>${esc(txt)}</option>`;
            }).join('')}
          </select>
        </label>
        ${grpOpts.length ? `<label>組別／隊別
          <select id="a2Grp_${s.id}" ${dAdm} data-act-change="a2-set-grp" data-sid="${s.id}">
            <option value="">不指定組別</option>
            ${grpOpts.map((g) => `<option value="${esc(g)}" ${g === s.grp ? 'selected' : ''}>${esc(g)}</option>`).join('')}
          </select>
        </label>` : ''}
        ${!s.joint && !s.cancel ? `<label>需要人數
          <input id="a2Need_${esc(s.id)}" type="number" min="0" max="200" value="${+s.need || 0}" ${dAdm} data-act-change="a2-jt-need" data-sid="${esc(s.id)}" style="max-width:120px">
        </label>` : ''}
        ${!s.cancel ? `<label>地點
          <select id="a2Loc_${esc(s.id)}" ${dAdm} data-act-change="a2-set-loc" data-sid="${esc(s.id)}">
            ${(s.loc && !LOC_OPTS.includes(s.loc) ? [s.loc].concat(LOC_OPTS) : LOC_OPTS).map((x) => `<option value="${esc(x)}" ${x === s.loc ? 'selected' : ''}>${esc(x)}</option>`).join('')}
          </select>
        </label>` : ''}
        <div class="small muted">每個選項顯示改派後增減的區層級違規與注意。${M.R.p.weekdayOnlyAreas ? `${esc(M.R.p.weekdayOnlyAreas)}只排平日。` : ''}</div>
        ${renderAreaShiftTable(ctx, s, areaDelta)}
      </div>

      ${slotIss.length ? `<div style="display:flex;flex-direction:column;gap:4px">
        ${slotIss.map((c) => `<div class="iss ${c.lvl === '違規' ? 'bad' : 'warn'}">${esc(c.rule)}：${esc(c.msg)}</div>`).join('')}
      </div>` : ''}

      <div style="display:flex;flex-direction:column;gap:6px">
        <div class="row-h">
          <h3 style="margin:0">已排 ${A.p.length} 人</h3>
          <span class="small ${A.p.length < need ? 't-warn' : 't-ok'}" style="font-weight:700">${A.p.length < need ? `還差 ${need - A.p.length} 人` : '已達需求'}</span>
          ${E.holdOf(s) ? `<span>${tag('hold', E.holdLabel(E.holdOf(s)))}${E.holdGap(E.holdOf(s), A.p.length, need) ? ` <span class="small t-warn">仍缺 ${E.holdGap(E.holdOf(s), A.p.length, need)} 人</span>` : ''}</span>` : ''}
        </div>
        ${visibleStaff.map(renderStaffItem).join('') || '<div class="muted small">尚未排人</div>'}
        ${!showQuiet ? `<button type="button" class="btn sm" data-act="a2-show-staff">展開其餘 ${quietStaff.length} 位無問題人員</button>` : ''}
      </div>

      <div style="display:flex;flex-direction:column;gap:6px">
        <div class="row-h">
          <h3 style="margin:0">候選人（依合適程度）</h3>
          <label class="ck small" style="min-height:0"><input type="checkbox" data-act-change="a2-cross" ${CUI.a2.crossCands ? 'checked' : ''}> 含其他區</label>
        </div>
        <div class="small muted">人由各區排；按「預排」會標示預排標籤，待區長確認或重排。</div>
        ${visibleCands.map((ev) => {
          const p = ev.p;
          const why = ev.hard[0] ? ev.hard[0].msg : ev.soft[0] ? ev.soft[0].msg : `加入後全年 ${ev.occN} 次${ev.mates.length ? ' · 搭檔 ' + ev.mates.slice(0, 2).join('、') : ''}`;
          return `<div style="display:grid;grid-template-columns:1fr auto;gap:8px;align-items:center;padding:8px 10px;border:1px solid var(--line);border-radius:8px">
            <div style="min-width:0">
              <div><button type="button" class="link" data-act="person" data-pid="${p.id}">${esc(p.n)}</button> <span class="small muted">${esc(p.a)}${roleOf(p) ? ' · ' + esc(roleOf(p)) : ''}</span></div>
              <div class="small ${ev.hard.length ? 't-bad' : ev.soft.length ? 't-warn' : 'muted'}">${esc(why)}</div>
            </div>
            <button type="button" class="btn sm pri-out" data-act="a2-add-person" ${dPpl} data-sid="${s.id}" data-pid="${p.id}">${preBtnLabel}</button>
          </div>`;
        }).join('') || '<div class="muted small">目前沒有其他可排候選人</div>'}
        ${ranked.length > visibleCands.length ? `<button type="button" class="btn sm" data-act="a2-show-cands">顯示全部 ${ranked.length} 位候選人</button>` : ''}
      </div>

      ${topHintIss ? `<div class="card warnbox" style="background:var(--warn-soft);padding:12px">
        <div style="font-weight:700;color:var(--warn)">這一格的建議</div>
        <div class="small">${esc(topHintIss.msg)}。可改由同區可帶隊人員接替，或標記為接受例外。</div>
        <div class="acts">
          <button type="button" class="btn sm warn" data-act="a2-swap-lead" ${dPpl} data-sid="${s.id}">換帶隊人</button>
          <button type="button" class="btn sm warn-out" data-act="a2-ack-slot" ${dAdm} data-sid="${s.id}">接受例外</button>
        </div>
      </div>` : ''}

      <div class="acts">
        <button type="button" class="btn pri" data-act="a2-autofill" ${dPpl} data-sid="${s.id}">預排補滿</button>
        <button type="button" class="btn" data-act="a2-toggle-lock" ${dAdm} data-sid="${s.id}">${s.lock ? '解除鎖定' : '鎖定這一格'}</button>
        <button type="button" class="btn" data-act="a2-toggle-cancel" ${dAdm} data-sid="${s.id}">${s.cancel ? '恢復此格' : '此日不需要'}</button>
      </div>
    </div>`;
  }

  /** A2 篩選列（區／類別／檢查狀態／搜尋）；v25 雙表互換的左右表以 sfx 'L'／'R' 共用同一組選項 */
  function renderA2Filters(ctx, F, sfx) {
    const { E, esc } = ctx;
    const pane = sfx ? ` data-pane="${sfx}"` : '';
    const side = sfx === 'L' ? '左表' : sfx === 'R' ? '右表' : '';
    return `<select id="a2AreaSel${sfx}" aria-label="${side}篩選負責區" data-act-change="a2-area"${pane} style="min-height:44px;border-radius:8px;border:1px solid var(--line);padding:0 10px;background:var(--surface)">
            <option value="">全部的區</option>
            ${E.ALL_WORK_AREAS.map((a) => `<option value="${a}" ${F.area === a ? 'selected' : ''}>${a}</option>`).join('')}
          </select>
          <select id="a2CatSel${sfx}" aria-label="${side}篩選類別" data-act-change="a2-cat"${pane} style="min-height:44px;border-radius:8px;border:1px solid var(--line);padding:0 10px;background:var(--surface)">
            <option value="">全部類別</option>
            ${['廚務', '會館輪廚', '環境整理', '服務', '禮節', '洗碗', '忠恕', '忠恕平日', '忠恕週六', '忠恕週日', '大典前晚', '協辦', '交通'].map((c) => `<option value="${c}" ${F.cat === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
          <select id="a2OnlySel${sfx}" aria-label="${side}篩選檢查狀態" data-act-change="a2-only"${pane} style="min-height:44px;border-radius:8px;border:1px solid var(--line);padding:0 10px;background:var(--surface)">
            ${[
              ['', '全部狀態'],
              ['any', '只看有問題'],
              ['v', '只看違規'],
              ['n', '只看注意'],
              ['short', '只看人數不足'],
              ['hold', '不預排／後補'],
              ['lock', '已鎖定'],
              ['ok', '無問題'],
              ['cancel', '不需要（取消）']
            ].map(([v, label]) => `<option value="${v}" ${F.only === v ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
          <input id="a2Q${sfx}" type="search" data-input="a2Q${sfx}" value="${esc(F.q)}" placeholder="搜尋活動、勤務或姓名" aria-label="${side}搜尋總表" style="min-height:44px;border-radius:8px;border:1px solid var(--line);padding:0 12px;background:var(--surface)">`;
  }

  /* ================================================================
   * v25 排區公告、微調草稿、復原與雙表互換（A2）
   * 資料與寫入攔截在 app.js（ctx.adj）：公告 v1 後 edits／extra 的寫入一律進 adj/draft 並記一步
   * ================================================================ */
  const useDraft = (ctx) => !!(ctx.adj && ctx.adj.hasDraft() && !CUI.a2.viewLive);
  const a2Scope = (ctx, fn) => (useDraft(ctx) ? ctx.adj.scope(fn) : fn());
  /** 看公告版（有草稿時）＝唯讀 */
  const a2LiveRO = (ctx) => !!(ctx.adj && ctx.adj.hasDraft() && CUI.a2.viewLive);
  const fmtAt = (t) => {
    if (!t) return '';
    const d = new Date(+t), p2 = (n) => String(n).padStart(2, '0');
    return `${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  };
  function cellSig(E, Mx, id) {
    const s = Mx && Mx.byId[id];
    if (!s) return '-';
    const parts = s.joint ? E.jointParts(Mx, s) : [s];
    return JSON.stringify([!!s.cancel, !!s.lock, parts.map((x) => [x.area || '', x.grp || '', +x.need || 0])]);
  }
  function cellText(E, Mx, id) {
    const s = Mx && Mx.byId[id];
    if (!s) return '無此格';
    if (s.cancel) return '此日不需要';
    if (s.joint) return E.jointParts(Mx, s).map((x) => `${jtUnitText(E, x)} ${+x.need || 0}`).join('＋') + ' 人';
    return `${E.isCookSlot(s) ? jtUnitText(E, s) : (s.area || '未定') + (s.grp ? ' ' + s.grp : '')} ${+s.need || 0} 人`;
  }
  /** 草稿與公告版不同的格：「已改（vN 為 ○○）」 */
  function a2ChgNote(ctx, s) {
    if (!useDraft(ctx)) return '';
    const LM = ctx.adj.liveM(), cur = ctx.adj.cur();
    if (!LM || !cur || cellSig(ctx.E, ctx.M, s.id) === cellSig(ctx.E, LM, s.id)) return '';
    return `已改（v${+cur.ver} 為 ${cellText(ctx.E, LM, s.id)}）`;
  }
  function swapReason(ctx, A, B) {
    if (!A || !B) return '';
    if (A.id === B.id) return '左右選到同一格。';
    if (A.cancel || B.cancel) return '已取消（此日不需要）的格不能互換，請先恢復。';
    if (A.cat !== B.cat) return `兩格勤務類別不同（${A.cat}／${B.cat}），不能互換。`;
    if (A.joint || B.joint) return '合作格不能直接互換，請先在細項移除合作區。';
    if (A.area === B.area) return `兩格都是 ${A.area} 負責，同一區不能互換。`;
    return '';
  }
  /** 互換＝兩格交換負責區（組別依改派的預設組別；換回原負責區則還原基準） */
  function swapUp(ctx, A, B) {
    const { E } = ctx;
    const ed = ctx.D().edits || {};
    const mk = (x, to) => {
      const next = Object.assign({}, ed[x.id] || {});
      const base = baseSlotOf(ctx, x.id);
      if (base && to === base.area) { delete next.area; delete next.grp; }
      else { next.area = to; next.grp = E.defaultGroupForAreaCat(to, x.cat) || ''; }
      return Object.keys(next).length ? next : null;
    };
    return { ['edits/' + A.id]: mk(A, B.area), ['edits/' + B.id]: mk(B, A.area) };
  }
  function swapImpact(ctx, A, B) {
    const nodes = JSON.parse(JSON.stringify(ctx.adj.nodes()));
    const up = swapUp(ctx, A, B);
    for (const p in up) { const sid = p.split('/')[1]; if (up[p]) nodes.edits[sid] = up[p]; else delete nodes.edits[sid]; }
    const s0 = ctx.adj.statOf(ctx.M), s1 = ctx.adj.statOf(ctx.adj.modelWith(nodes));
    return [A.area, B.area].filter((a) => s0[a]).map((a) => ({ area: a, b: s0[a], a: s1[a] }));
  }

  /** 版本列：已公告版本、目前草稿、各區確認、可見規則、區長提問 */
  function renderAnncBar(ctx) {
    const { esc, tag } = ctx;
    if (!ctx.adj) return '';
    const cur = ctx.adj.cur(), admin = ctx.isAdmin(), pub = isPub(ctx);
    if (!cur) {
      return `<section class="card annc-bar no-print" aria-label="排區公告">
        <div class="annc-bar-row">
          <div><div class="small muted">已公告版本（各區看到的）</div><b>尚未公告（草案）</b></div>
          <div class="annc-sep" aria-hidden="true"></div>
          <div><div class="small muted">目前排區</div><b>調整直接生效，各區看到時標「草案（尚未公告）」</b></div>
          <div class="acts"><button type="button" class="btn pri" data-act="a2-pub-open" ${admin && !pub ? '' : 'disabled'}>公告 v1（初稿）</button></div>
        </div>
        <div class="small muted">可見規則：v1 初稿各區都看得到，並標註「草案」；v2 起各區只看得到已公告版本，微調中的草稿與操作紀錄只有總召看得到。公告 v1 後，A2 的排區調整會先存成草稿，可上一步／重做，公告後才生效。</div>
      </section>`;
    }
    const ver = +cur.ver;
    const raw = admin ? ctx.adj.raw() : null;
    const steps = raw ? ctx.adj.steps(raw) : [], ptr = raw ? ctx.adj.ptr(raw, steps) : 0;
    const diff = admin ? ctx.adj.diff() : [];
    const draftTxt = !admin ? '只有總召看得到' : !raw ? `與 v${ver} 相同` : diff.length ? `微調中 · 與 v${ver} 相比 ${diff.length} 格不同 · 第 ${ptr}／${steps.length} 步` : `與 v${ver} 相同 · 第 ${ptr}／${steps.length} 步`;
    const conf = cur.conf || {};
    const chips = ctx.E.AREAS.map((a) => {
      const c = conf[a] || {}, st = ctx.adj.ST[c.st] ? c.st : 'na', lab = ctx.adj.ST[st];
      const tip = `${a}：${lab[1]}${c.name ? '（' + c.name + (c.at ? ' ' + fmtAt(c.at) : '') + '）' : ''}`;
      return `<span class="tag ${lab[0]}" title="${esc(tip)}"><b class="c-${esc(a)}">${esc(a)}</b>${esc(lab[1])}</span>`;
    }).join('');
    const qs = ctx.E.AREAS.filter((a) => (conf[a] || {}).st === 'q' && (conf[a] || {}).msg);
    const ro = a2LiveRO(ctx), canEd = admin && !pub && !ro;
    return `<section class="card annc-bar no-print" aria-label="排區公告與微調">
      <div class="annc-bar-row">
        <div><div class="small muted">已公告版本（各區看到的）</div><b>排區 v${ver}${ver === 1 ? ' 初稿' : ''}</b> <span class="small muted">${esc(fmtAt(cur.at).slice(0, 5))} 公告</span></div>
        ${admin ? `<div class="annc-sep" aria-hidden="true"></div>
        <div><div class="small muted">目前草稿（只有總召看得到）</div><b class="${diff.length ? 't-warn' : 't-ok'}">${esc(draftTxt)}</b></div>` : ''}
        ${admin ? `<div class="acts">
          <button type="button" class="btn" data-act="adj-undo" ${canEd && ptr > 0 ? '' : 'disabled'}>↶ 上一步</button>
          <button type="button" class="btn" data-act="adj-redo" ${canEd && ptr < steps.length ? '' : 'disabled'}>↷ 重做</button>
          ${CUI.a2.mode !== 'dual' ? `<button type="button" class="btn ${CUI.a2.logOpen ? 'pri-out' : ''}" data-act="a2-log-toggle" aria-pressed="${CUI.a2.logOpen ? 'true' : 'false'}" ${admin ? '' : 'disabled'}>操作紀錄（${steps.length}）</button>` : ''}
          <button type="button" class="btn pri" data-act="a2-pub-open" ${canEd && diff.length ? '' : 'disabled'}>公告變更（${diff.length} 格）</button>
        </div>` : ''}
      </div>
      <div class="row-t" style="flex-wrap:wrap;gap:6px"><span class="small muted">v${ver} 各區確認</span>${chips}</div>
      <div class="small muted">可見規則：v1 初稿各區都看得到，並標註「草案」；v2 起各區只看得到已公告版本，微調中的草稿與操作紀錄只有總召看得到。</div>
      ${raw ? `<div class="row-h" role="status"><span class="small ${ro ? 't-warn' : ''}"><b>${ro ? `目前顯示 v${ver} 公告版（唯讀）` : '目前顯示：草稿'}</b>${ro ? '。要調整請切回草稿。' : `。下方總表、檢查與試算都以草稿計算；各區仍看到 v${ver}。`}</span>
        <button type="button" class="btn sm" data-act="a2-view-live" aria-pressed="${ro ? 'true' : 'false'}">${ro ? '回到草稿' : `看 v${ver} 公告版`}</button></div>` : ''}
      ${qs.map((a) => `<div class="iss warn"><b>${esc(a)}區長提出問題：</b>「${esc(conf[a].msg)}」 — ${esc(fmtAt(conf[a].at))}</div>`).join('')}
    </section>`;
  }

  /** 操作紀錄（自上次公告後）：新的在上；可回到任一步或退回公告版本 */
  function renderAdjLog(ctx) {
    const { esc, tag } = ctx;
    const cur = ctx.adj && ctx.adj.cur();
    if (!cur || !ctx.isAdmin()) return '';
    const ver = +cur.ver;
    const raw = ctx.adj.raw(), steps = raw ? ctx.adj.steps(raw) : [], ptr = raw ? ctx.adj.ptr(raw, steps) : 0;
    const canEd = !isPub(ctx) && !a2LiveRO(ctx);
    const items = steps.map((sp, i) => {
      const isCur = i === ptr - 1, done = i < ptr;
      return `<div class="adj-step ${isCur ? 'cur' : ''} ${done ? '' : 'undone'}">
        <div class="row-h small"><span>第 ${i + 1} 步 · ${esc(fmtAt(sp.at))} · ${esc(sp.name || '總召')}</span>${isCur ? tag('ok', '目前') : done ? tag('no', '已套用') : tag('wn', '已復原')}</div>
        <div>${esc(sp.t.replace(/^〔排區草稿〕/, ''))}</div>
        ${sp.fx ? `<div class="small muted">${esc(sp.fx)}</div>` : ''}
        <div><button type="button" class="btn sm" data-act="adj-go" data-n="${i + 1}" ${isCur || !canEd ? 'disabled' : ''}>回到這一步</button></div>
      </div>`;
    }).reverse().join('');
    return `<section class="card adj-log" aria-label="操作紀錄">
      <div class="row-h"><h2 style="margin:0">操作紀錄</h2><span class="small muted">自 v${ver} 公告後 · ${steps.length} 步</span></div>
      ${items || '<div class="small muted">還沒有微調。A2 的改派、互換、人數、合作單位等調整會一步一步記在這裡。</div>'}
      <button type="button" class="btn wide ${ptr === 0 ? 'pri-out' : ''}" data-act="adj-go" data-n="0" ${ptr === 0 || !canEd ? 'disabled' : ''}><b>v${ver} 已公告版本</b><span class="small muted"> · 最多退回到這裡（全部復原）</span></button>
      <div class="small muted">只能退回到上次公告。公告後紀錄封存為 v${ver} 的歷史，不能再復原。復原後再做新的調整，已復原的步驟會被取代。</div>
    </section>`;
  }

  /** 公告變更面板：淨差異依區分組、通知區長確認、公告說明 */
  function renderAnncPanel(ctx) {
    const { esc, tag, E } = ctx;
    if (!CUI.a2.pubOpen || !ctx.adj || !ctx.isAdmin()) return '';
    const cur = ctx.adj.cur();
    const close = '<button type="button" class="btn sm" data-act="a2-pub-close">收起</button>';
    if (!cur) {
      return `<section class="card warnbox annc-panel" aria-label="公告 v1">
        <div class="row-h"><h2 style="margin:0">公告排區 v1（初稿）</h2>${close}</div>
        <div class="small">把目前的排區（負責區與組別）公告為 v1 初稿，六區區長都會在區長首頁看到「排區公告 v1」並請他們確認。之後的調整先存成草稿，公告 v2 時才更新給各區。</div>
        <label>公告說明（給各區區長）<textarea id="a2PubNote" rows="3" maxlength="500" placeholder="例：116 年排區初稿，請確認本區負責的場次"></textarea></label>
        <button type="button" class="btn pri" data-act="annc-pub" ${isPub(ctx) ? 'disabled' : ''}>發布 v1，通知 6 區</button>
      </section>`;
    }
    const ver = +cur.ver, next = ver + 1;
    const diff = ctx.adj.diff(), LM = ctx.adj.liveM(), DM = ctx.adj.draftM();
    const kCls = { 承接: 'ok', 新增: 'ok', 恢復: 'ok', 移出: 'bad', 取消: 'bad', 人數: 'pl', 組別: 'pl', 合作: 'pre', 鎖定: 'no', 改派: 'pl' };
    const areas = E.AREAS.filter((a) => diff.some((e) => ctx.adj.areasOf(e).includes(a)));
    const others = diff.filter((e) => !ctx.adj.areasOf(e).length);
    const line = (e, a) => { const ln = ctx.adj.line(e, a); return ln ? `<div class="annc-line">${tag(kCls[ln.k] || 'pl', ln.k)}<span>${esc(ctx.adj.title(e))}<span class="small muted">　${esc(ln.t)}</span></span></div>` : ''; };
    const notifyN = areas.filter((a) => !CUI.a2.notifyOff[a]).length;
    return `<section class="card warnbox annc-panel" aria-label="公告變更">
      <div class="row-h"><h2 style="margin:0">公告變更 v${ver} → v${next}</h2>${close}</div>
      <div class="small muted">只列出與 v${ver} 相比的淨變更（${diff.length} 格）。微調中試過又改回的不列入。</div>
      ${areas.map((a) => `<div class="annc-area">
        <label class="ck"><input type="checkbox" data-act-change="a2-pub-notify" data-area="${esc(a)}" ${CUI.a2.notifyOff[a] ? '' : 'checked'}><b class="c-${esc(a)}">${esc(a)}</b><span class="small muted">通知區長確認 · 場次 ${ctx.adj.count(LM, a)} → ${ctx.adj.count(DM, a)}</span></label>
        ${diff.filter((e) => ctx.adj.areasOf(e).includes(a)).map((e) => line(e, a)).join('')}
      </div>`).join('')}
      ${others.length ? `<div class="annc-area"><b>其他單位</b>${others.map((e) => line(e, '')).join('')}</div>` : ''}
      <label>公告說明（給各區區長）<textarea id="a2PubNote" rows="3" maxlength="500" placeholder="例：12/11 冬季大典前晚改由瑞芳承接，請區長確認本區變更"></textarea></label>
      <button type="button" class="btn pri" data-act="annc-pub" ${diff.length && !isPub(ctx) ? '' : 'disabled'}>發布 v${next}，通知 ${notifyN} 區</button>
    </section>`;
  }

  /** 雙表互換：一張表（含選取鈕） */
  function renderA2PaneList(ctx, side, bySlot) {
    const { E, M, BASE, esc, cnt, tag } = ctx;
    const F = CUI.a2.dual[side];
    const slots = filteredA2Slots(ctx, bySlot, F);
    const sel = side === 'L' ? CUI.a2.selL : CUI.a2.selR;
    let v = 0, n = 0;
    const rows = slots.map((s) => {
      const c = cnt(bySlot[s.id]);
      if (c.v) v++; else if (c.n) n++;
      const got = M.asg[s.id].p.length, need = E.slotNeed(M, s);
      const hd = E.holdOf(s), gap = E.holdGap(hd, got, need);
      const on = sel === s.id;
      const chg = a2ChgNote(ctx, s);
      const info = BASE.days[s.d] || {};
      const st = s.cancel ? tag('no', '不需要') : c.v ? tag('bad', `違規 ${c.v}`) : c.n ? tag('wn', `注意 ${c.n}`) : gap > 0 ? tag('wn', got ? `缺 ${gap}` : '待排') : tag('ok', '通過');
      const units = (s.joint && !s.cancel ? E.jointParts(M, s) : [s]).map((x, i) => `<b class="${E.AREAS.includes(x.area) ? 'c-' + esc(x.area) : ''}">${i ? '＋' : ''}${esc(E.isCookSlot(x) ? jtUnitText(E, x) : x.area || '未定')}</b>`).join('');
      const nm = `${E.fmtD(s.d)} ${info.act || s.label || s.cat}（${s.cat}）`;
      return `<div class="a2-dual-row ${on ? 'row-sel' : ''} ${chg ? 'a2-chg' : ''}"${s.cancel ? ' style="opacity:.6"' : ''}>
        <button type="button" class="pick-btn" data-act="a2-pick" data-pane="${side}" data-sid="${esc(s.id)}" aria-pressed="${on ? 'true' : 'false'}" aria-label="選為${side === 'L' ? '左' : '右'}表互調格：${esc(nm)}"><span class="pick-dot" aria-hidden="true"></span></button>
        <button type="button" class="a2-row-btn" data-act="a2-dlg" data-sid="${esc(s.id)}" aria-label="開啟細項：${esc(nm)}">
          <span class="num small">${esc(E.fmtD(s.d))}（${E.WD[s.wd]}）</span>
          <span class="a2-row-act"><span>${esc(info.act || s.label || s.cat)}</span><span class="small ${chg ? 't-warn' : 'muted'}">${esc(chg || (s.joint && !s.cancel ? '合作 · ' + cellText(E, M, s.id) : `${s.loc || ''} · ${got}／${need} 人`))}</span></span>
          <span><b>${esc(s.cat)}</b>${s.grp && !E.isCookSlot(s) ? ` <span class="small muted">${esc(s.grp)}</span>` : ''}</span>
          <span>${units}</span>
          <span>${st}</span>
        </button>
      </div>`;
    }).join('');
    return { html: `<div class="a2-dual-table">
        <div class="a2-dual-row hd"><span>互調</span><span class="a2-row-btn hd"><span>日期</span><span>活動</span><span>勤務</span><span>負責</span><span>檢查</span></span></div>
        ${rows || '<div class="empty">沒有符合條件的勤務格</div>'}
      </div>`, count: slots.length, v, n };
  }
  function renderA2Dual(ctx, bySlot) {
    const panes = ['L', 'R'].map((side) => {
      const r = renderA2PaneList(ctx, side, bySlot);
      return `<section class="card a2-pane" aria-label="${side === 'L' ? '左表' : '右表'}">
        <div class="row-h"><b>${side === 'L' ? '左表' : '右表'}</b><span class="small muted" id="a2PaneCnt${side}">${r.count} 格 · 違規 ${r.v} · 注意 ${r.n}</span></div>
        <div class="acts a2-pane-filters">${renderA2Filters(ctx, CUI.a2.dual[side], side)}</div>
        ${tw((side === 'L' ? '左表' : '右表') + '勤務格', `<div id="a2Pane${side}">${r.html}</div>`, 'table-scroll-y a2-pane-scroll')}
      </section>`;
    }).join('');
    return `<div class="a2-dual">${panes}</div>${renderSwapBar(ctx)}`;
  }
  function renderSwapBar(ctx) {
    const { E, M, BASE, esc } = ctx;
    const A = CUI.a2.selL ? M.byId[CUI.a2.selL] : null, B = CUI.a2.selR ? M.byId[CUI.a2.selR] : null;
    const lab = (s) => `${E.fmtD(s.d)} ${(BASE.days[s.d] || {}).act || s.label || s.cat}（${s.cat}）`;
    const who = (s) => (s.joint && !s.cancel ? E.jointLabel(M, s) : s.area || '未定');
    let title = '左右兩表各選一格（同類勤務、不同區，不限同一天）即可互換';
    let hint = '點列左側的圓點選取；點列的其他位置開啟細項，可改派、改人數或設定合作單位。', bad = false, impact = '', can = false;
    if (A && B) {
      title = `${lab(A)}（${who(A)}）⇄ ${lab(B)}（${who(B)}）`;
      const why = swapReason(ctx, A, B);
      if (why) { hint = why; bad = true; }
      else {
        can = true;
        hint = ctx.adj && ctx.adj.cur() ? '互換後可隨時按「上一步」還原。' : '尚未公告 v1：互換會直接生效（沒有上一步）。';
        try {
          impact = swapImpact(ctx, A, B).map((x) => {
            const dv = x.a.v - x.b.v;
            return `<span class="tag ${dv < 0 ? 'ok' : dv > 0 ? 'bad' : 'no'}"><b class="c-${esc(x.area)}">${esc(x.area)}</b> 違規 ${x.b.v} → ${x.a.v} · 注意 ${x.b.n} → ${x.a.n} · 場次 ${x.b.cnt} → ${x.a.cnt}</span>`;
          }).join(' ');
        } catch (e) { impact = ''; }
      }
    } else if (A || B) {
      const X = A || B;
      title = `已選 ${lab(X)}（${who(X)}）`;
      hint = `再從${A ? '右' : '左'}表選一格同為「${X.cat}」、不同區的勤務（不限同一天）。`;
    }
    const canEd = ctx.isAdmin() && !isPub(ctx) && !a2LiveRO(ctx);
    return `<section class="card swap-bar ${can ? 'on' : ''}" aria-label="互換">
      <div class="row-h" style="align-items:flex-start">
        <div style="min-width:0;flex:1 1 320px;display:flex;flex-direction:column;gap:4px" aria-live="polite">
          <b>${esc(title)}</b>
          <span class="small ${bad ? 't-bad' : 'muted'}">${esc(hint)}</span>
          ${impact ? `<div class="row-t" style="flex-wrap:wrap;gap:6px">${impact}</div>` : ''}
        </div>
        <div class="acts" style="flex:none">
          <button type="button" class="btn" data-act="a2-sel-clear" ${A || B ? '' : 'disabled'}>清除選取</button>
          <button type="button" class="btn pri" data-act="a2-swap" ${can && canEd ? '' : 'disabled'}>互換</button>
        </div>
      </div>
    </section>`;
  }
  /** 雙表互換：點列開啟的細項對話框（沿用右側檢視器，含負責單位） */
  function renderA2Dlg(ctx, bySlot, byPid) {
    const { E, M, BASE, esc } = ctx;
    const s = CUI.a2.dlg ? M.byId[CUI.a2.dlg] : null;
    if (!s) return '';
    const chg = a2ChgNote(ctx, s);
    const info = BASE.days[s.d] || {};
    const pickOk = !s.joint && !s.cancel;
    return `<div class="sheet-bg" data-act="a2-dlg-close"></div><aside class="sheet a2-dlg" role="dialog" aria-modal="true" tabindex="-1" aria-labelledby="a2DlgTitle">
      <div class="row-h">
        <div style="min-width:0"><div class="num small muted">${esc(ctx.dLabel(s))} · ${esc(s.id)}</div><b id="a2DlgTitle" style="font-size:18px">${esc(info.act || s.label || s.cat)}</b></div>
        <button type="button" class="btn sm ghost" data-act="a2-dlg-close" aria-label="關閉">✕ 關閉</button>
      </div>
      ${chg ? `<div class="iss warn">${esc(chg)}</div>` : ''}
      ${renderA2Inspector(ctx, s, bySlot, byPid)}
      <div class="acts">
        <button type="button" class="btn pri-out" data-act="a2-pick" data-pane="L" data-sid="${esc(s.id)}" data-close="1" ${pickOk ? '' : 'disabled'}>選為左表互調格</button>
        <button type="button" class="btn pri-out" data-act="a2-pick" data-pane="R" data-sid="${esc(s.id)}" data-close="1" ${pickOk ? '' : 'disabled'}>選為右表互調格</button>
      </div>
      ${pickOk ? '' : `<div class="small muted">${s.cancel ? '已取消的格' : '合作格'}不能互換${s.joint ? '，要換區請先移除合作區' : ''}。</div>`}
    </aside>`;
  }

  /** v25：有草稿時 A2 以草稿模型繪製（引擎狀態在 draftScope 結束時還原） */
  function renderA2(ctx) { return a2Scope(ctx, () => renderA2In(ctx)); }
  function renderA2In(ctx) {
    const { E, M, ISS, esc, wsHeader, cnt } = ctx;
    const { bySlot, byPid } = buildIndexes(ctx);
    const live = M.slots.filter((s) => !s.cancel);
    let totalNeed = 0, totalGot = 0, shortSlots = 0, lockedCnt = 0;
    for (const s of live) {
      const n = E.slotNeed(M, s), g = M.asg[s.id].p.length;
      totalNeed += n;
      totalGot += g;
      if (E.holdGap(E.holdOf(s), g, n) > 0) shortSlots++; // v23
      if (s.lock) lockedCnt++;
    }
    const issCnt = cnt(ISS);
    const areaViol = ISS.filter((c) => !c.accepted && c.lvl === '違規' && c.scope === '區').length;
    const accCnt = ISS.filter((c) => c.accepted).length;

    const filtered = filteredA2Slots(ctx, bySlot);
    let selId = CUI.a2.selId;
    if (!selId || !M.byId[selId]) {
      selId = (filtered[0] && filtered[0].id) || (live[0] && live[0].id) || '';
      CUI.a2.selId = selId;
    }
    const selSlot = selId ? M.byId[selId] : null;

    const monthBtns = [['', '全部'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5'], ['6', '6'], ['7', '7'], ['8', '8'], ['9', '9'], ['10', '10'], ['11', '11'], ['12', '12'], ['117', '117']];

    const ns = CUI.a2.ns = CUI.a2.ns || { cat: E.CATS[0], area: E.ALL_WORK_AREAS[0], loc: '天達堂' };
    const addForm = CUI.a2.addOpen ? `<section class="card warnbox">
      <div class="row-h"><h2>新增勤務格（寫入雲端 extra）</h2><button type="button" class="btn sm" data-act="a2-add-toggle">關閉</button></div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(170px,100%),1fr));gap:10px">
        <label>開始日期<input id="a2NsD" type="date" value="2027-07-18" min="2027-01-01" max="2028-02-29"></label>
        <label>結束日期（同日可留空）<input id="a2NsE" type="date" min="2027-01-01" max="2028-02-29"></label>
        <label>類別<select id="a2NsCat" data-act-change="a2-ns-opt" data-k="cat">${E.CATS.map((c) => `<option ${ns.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        <label>負責區<select id="a2NsArea" data-act-change="a2-ns-opt" data-k="area">${E.ALL_WORK_AREAS.map((a) => `<option ${ns.area === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
        <label>組別（可留空）<input id="a2NsGrp" type="text" placeholder="如 1、A、機動"></label>
        <label>需要人數<input id="a2NsNeed" type="number" min="1" max="80" value="10"></label>
        <label>地點<select id="a2NsLoc" data-act-change="a2-ns-opt" data-k="loc">${LOC_OPTS.map((x) => `<option ${ns.loc === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
        <label>活動說明<input id="a2NsLabel" type="text" placeholder="例：臨時活動支援"></label>
      </div>
      <div class="acts"><button type="button" class="btn pri" data-act="a2-create-slot">建立勤務格</button></div>
    </section>` : '';

    return `${wsHeader('A', 'a2', ctx.defaultArea())}<main class="wide-main">
      ${CONSOLE_CSS}${unseededBanner(ctx)}${modeBanner(ctx)}
      ${renderAnncBar(ctx)}
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-l">年度勤務格</div><div class="kpi-v">${live.length}</div><div class="kpi-s">已鎖定 ${lockedCnt} · 取消 ${M.slots.length - live.length}</div></div>
        <div class="kpi-card"><div class="kpi-l">已排人次／需要</div><div class="kpi-v">${totalGot.toLocaleString()}</div><div class="kpi-s">需要 ${totalNeed.toLocaleString()}（${totalNeed ? Math.round(totalGot / totalNeed * 100) : 0}%）</div></div>
        <div class="kpi-card"><div class="kpi-l">違規</div><div class="kpi-v ${issCnt.v ? 't-bad' : 't-ok'}">${issCnt.v}</div><div class="kpi-s">區層級 ${areaViol} · 個人 ${issCnt.v - areaViol}</div></div>
        <div class="kpi-card"><div class="kpi-l">注意</div><div class="kpi-v ${issCnt.n ? 't-warn' : ''}">${issCnt.n}</div><div class="kpi-s">已接受例外 ${accCnt}</div></div>
        <div class="kpi-card"><div class="kpi-l">人數不足格</div><div class="kpi-v ${shortSlots ? 't-bad' : 't-ok'}">${shortSlots}</div><div class="kpi-s">點選右側可立即補滿</div></div>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">
        <div class="month-bar" role="group" aria-label="月份篩選">
          ${monthBtns.map(([v, label]) => `<button type="button" class="month-btn ${CUI.a2.month === v ? 'on' : ''}" data-act="a2-month" data-v="${v}">${label}</button>`).join('')}
        </div>
        <div class="acts">
          ${CUI.a2.mode === 'dual' ? '' : renderA2Filters(ctx, CUI.a2, '')}
          <button type="button" class="btn ${CUI.a2.loadOpen ? 'pri-out' : ''}" data-act="a2-load-toggle" aria-pressed="${CUI.a2.loadOpen ? 'true' : 'false'}">各區統計</button>
          <button type="button" class="btn" data-act="a2-mode">${CUI.a2.mode === 'list' ? '切換為矩陣' : '切換為列表'}</button>
          <button type="button" class="btn ${CUI.a2.mode === 'dual' ? 'pri-out' : ''}" data-act="a2-dual" aria-pressed="${CUI.a2.mode === 'dual' ? 'true' : 'false'}">雙表互換</button>
          <button type="button" class="btn pri" data-act="a2-add-toggle" ${ctx.isAdmin() && !isPub(ctx) && !a2LiveRO(ctx) ? '' : 'disabled'}>＋ 新增勤務</button>
        </div>
      </div>

      ${addForm}
      ${renderA2LoadSection(ctx, selSlot)}

      ${CUI.a2.mode === 'dual' ? `<div class="split-grid">
        <div class="split-main">${renderA2Dual(ctx, bySlot)}</div>
        ${(() => { const side = renderAnncPanel(ctx) + renderAdjLog(ctx); return side ? `<aside class="split-side" aria-label="公告與操作紀錄">${side}</aside>` : ''; })()}
      </div>` : `${CUI.a2.pubOpen ? renderAnncPanel(ctx) : ''}${CUI.a2.logOpen ? renderAdjLog(ctx) : ''}
      <div class="split-grid">
        <div class="split-main" id="a2List">${renderA2List(ctx, filtered, bySlot, selId)}</div>
        <aside class="split-side inspector" aria-label="勤務格細節">${renderA2Inspector(ctx, selSlot, bySlot, byPid)}</aside>
      </div>`}
    </main>${CUI.a2.mode === 'dual' ? renderA2Dlg(ctx, bySlot, byPid) : ''}`;
  }

  /* ================================================================
   * A3 人員狀態 (#/a3)
   * ================================================================ */

  function a3ChipMatch(ctx, p, chip) {
    const o = (ctx.D().pov || {})[p.id] || {};
    const occ = ctx.E.occasions(ctx.M.personSlots[p.id] || []).length;
    const cap = ctx.E.capOf(ctx.M, p);
    const wd = personWeekdayDays(ctx, p.id);
    const wdLimit = p.wdCap != null ? p.wdCap : +ctx.M.R.p.wdMax;

    if (chip === '全部') return true;
    if (chip === '暫停／不方便') return (p.months && p.months.length > 0) || o.status === '暫停一段時間';
    if (chip === '限量／只排假日') return o.status === '限量' || o.status === '只排假日' || !!p.cap || p.wdCap === 0;
    if (chip === '超過上限') return occ > cap.max || ((p.wdCap != null || p.work === '上班中' || !p.work) && wd > wdLimit);
    if (chip === '新人見習') return p.src === 'N' || !!p.trainee;
    if (chip === '高齡／健康') return !!(p.age && p.age >= ctx.M.R.p.oldAge) || o.stamina === '輕工作' || o.stamina === '以坐著為主';
    if (chip === '不再排班') return !!p.off || o.status === '不再排班';
    return true;
  }

  function filteredA3People(ctx) {
    let L = ctx.M.people.slice();
    if (CUI.a3.area) L = L.filter((p) => p.a === CUI.a3.area);
    if (CUI.a3.chip && CUI.a3.chip !== '全部') L = L.filter((p) => a3ChipMatch(ctx, p, CUI.a3.chip));
    if (CUI.a3.q) {
      const q = CUI.a3.q.trim();
      L = L.filter((p) => p.n.includes(q) || (p.a || '').includes(q) || ctx.roleOf(p).includes(q));
    }
    return L;
  }

  function renderA3List(ctx, passedPeople, passedSelPid) {
    const { E, M, esc, roleOf, tag } = ctx;
    const list = passedPeople || filteredA3People(ctx);
    const selPid = passedSelPid || CUI.a3.selPid || (list[0] && list[0].id) || 0;
    const capLimit = CUI.a3.showAllPeople ? list.length : 80;
    const shown = list.slice(0, capLimit);

    const rows = shown.map((p) => {
      const o = (ctx.D().pov || {})[p.id] || {};
      const occ = E.occasions(M.personSlots[p.id] || []).length;
      const cap = E.capOf(M, p);
      const wd = personWeekdayDays(ctx, p.id);
      const wdLim = p.wdCap != null ? p.wdCap : +M.R.p.wdMax;
      const wdOver = (p.wdCap != null || p.work === '上班中' || !p.work) && wd > wdLim;
      const stTxt = personStatusText(ctx, p);
      const stCls = stTxt === '不再排班' ? 'bad' : (stTxt.includes('暫停') || stTxt.includes('限量')) ? 'wn' : stTxt === '新人見習' ? 'pl' : 'ok';
      const trTxt = (o.trans ? o.trans + (o.seats ? `（載 ${esc(o.seats)} 人）` : '') : p.tr) || '—';
      const selCls = p.id === selPid ? 'row-sel' : '';

      return `<div class="a3-grid ${selCls}" data-act="a3-sel" data-pid="${p.id}" role="button" tabindex="0" style="cursor:pointer">
        <div><b>${esc(p.n)}</b>${p.age ? ` <span class="small muted">${h(p.age)}歲</span>` : ''}</div>
        <div class="${E.AREAS.includes(p.a) ? 'c-' + esc(p.a) : ''}" style="font-weight:700">${esc(p.a)}</div>
        <div class="small muted">${esc(roleOf(p) || (p.src === 'N' ? '新人' : '一般'))}</div>
        <div class="num small ${occ > cap.max ? 't-bad' : ''}">${occ}／${cap.max}</div>
        <div class="num small ${wdOver ? 't-bad' : ''}">${wd}／${wdLim === 0 ? '禁' : wdLim}</div>
        <div>${tag(stCls, stTxt)}</div>
        <div class="small muted">${esc(trTxt)}</div>
      </div>`;
    }).join('');

    return `${tw('人員狀態表', `<div class="a3-table">
      <div class="a3-grid hd"><div>姓名</div><div>區</div><div>角色</div><div>全年</div><div>平日</div><div>狀態</div><div>交通</div></div>
      ${rows || '<div class="empty">沒有符合條件的人員</div>'}
    </div>`, 'table-scroll-y')}
    ${list.length > shown.length ? `<button type="button" class="btn wide" style="margin-top:8px" data-act="a3-show-all">顯示全部 ${list.length} 人（目前顯示 ${shown.length} 人）</button>` : ''}
    <div class="small muted" style="margin-top:6px">全年與平日欄：已排次數／上限。紅字表示超過上限。點擊任一列可於右側編輯狀態與時間軸。</div>`;
  }

  function findAffectedSlotsForPerson(ctx, p) {
    const M = ctx.M;
    const o = (ctx.D().pov || {})[p.id] || {};
    const list = M.personSlots[p.id] || [];
    const out = [];
    for (const s of list) {
      if (p.off || o.status === '不再排班') {
        out.push({ s, why: '不再排班' });
        continue;
      }
      let hitWhy = '';
      if (p.wdCap === 0 && s.weekday) hitWhy = '只排假日';
      for (let x = s.ds; x <= s.de; x++) {
        const k = ctx.E.ds(x);
        const m = +k.slice(5, 7);
        if (hitWhy) break;
        if (p.unav.includes(k)) { hitWhy = ctx.E.fmtD(k) + ' 不可排'; break; }
        if (p.months.includes(m)) { hitWhy = m + ' 月暫停'; break; }
      }
      if (hitWhy) out.push({ s, why: hitWhy });
    }
    return out;
  }

  function findSubstituteForSlot(ctx, p, s) {
    const { E, M } = ctx;
    const pool = E.poolFor(M, s, false).filter((c) => c.id !== p.id);
    const ranked = pool.map((c) => {
      const ev = ctx.evalInSlot(c, s);
      const affWithP = (M.aff[p.id] || {})[c.id] || 0;
      const sameGrp = (M.personGroups[p.id] || []).some((gk) => (M.personGroups[c.id] || []).includes(gk));
      const bonus = affWithP * 30 + (sameGrp ? 12 : 0) + (E.canLead(p, s) && E.canLead(c, s) ? 50 : 0);
      return { c, ev, affWithP, sameGrp, rankScore: ev.score + bonus };
    }).filter((x) => x.ev.hard.length === 0)
      .sort((a, b) => b.rankScore - a.rankScore);
    return ranked[0] || null;
  }

  function renderA3Inspector(ctx, p) {
    if (!p) return `<div class="card"><div class="empty">點選左側人員以檢視時間軸與個人限制。</div></div>`;
    const { E, M, esc, dLabel, roleOf, tag } = ctx;
    const o = (ctx.D().pov || {})[p.id] || {};
    const stText = personStatusText(ctx, p);
    const stCls = stText === '不再排班' ? 'bad' : stText === '正常' ? 'ok' : 'wn';

    // 1–12 月已排次數
    const monthCnt = {};
    for (let m = 1; m <= 12; m++) monthCnt[m] = 0;
    for (const s of (M.personSlots[p.id] || [])) {
      const m = +s.d.slice(5, 7);
      if (monthCnt[m] !== undefined) monthCnt[m]++;
    }
    const cap = E.capOf(M, p);
    const curStatus = p.off ? '不再排班' : o.status || (p.months.length ? '暫停一段時間' : p.wdCap === 0 ? '只排假日' : p.cap ? '限量' : p.trainee || p.src === 'N' ? '新人見習' : '正常');
    const aboutStatus = o.status === '限量' && !p.cap ? '「限量」要搭配「全年上限」才會生效，請填全年上限。' : o.status === '暫停一段時間' && !p.months.length ? '「暫停一段時間」要搭配「暫停月份」才會生效，請填月份（或點上方時間軸）。' : '';
    const canEditP = !isPub(ctx) && (ctx.can(p.a, 'pov') || ctx.isAdmin());
    const dP = canEditP ? '' : 'disabled';

    // 固定搭檔
    const mates = Object.entries(M.aff[p.id] || {}).sort((a, b) => b[1] - a[1]).slice(0, 4);

    // 暫停影響偵測＋替補建議
    const hits = findAffectedSlotsForPerson(ctx, p).map((h) => ({
      s: h.s,
      why: h.why,
      sub: findSubstituteForSlot(ctx, p, h.s)
    }));

    // 狀態紀錄（來自 log 與基礎資料）
    const pLogs = Object.values(ctx.D().log || {})
      .filter((l) => l && l.msg && l.msg.includes(p.n))
      .sort((a, b) => b.at - a.at)
      .slice(0, 4);

    return `<div class="card">
      <div><button type="button" class="btn sm insp-back" data-act="a3-back-list">↑ 回到列表</button></div>
      <div class="row-h">
        <div>
          <h2 style="font-family:var(--f-disp);font-size:21px">${esc(p.n)}</h2>
          <div class="small muted">${esc(p.a)}${p.sx ? ' · ' + esc(p.sx) : ''}${p.age ? ' · ' + h(p.age) + ' 歲' : ''}${roleOf(p) ? ' · ' + esc(roleOf(p)) : ''}</div>
        </div>
        <div class="acts">
          ${tag(stCls, stText)}
          <button type="button" class="btn sm" data-act="person" data-pid="${p.id}">班表</button>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:6px">
        <div class="row-h"><h3 style="margin:0">全年時間軸（點月份可切換暫停）</h3><span class="small muted">點選 1–12 月即時存檔</span></div>
        <div class="tl-grid">
          ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => {
            const off = p.months.includes(m);
            const c = monthCnt[m];
            return `<div class="tl-item">
              <button type="button" class="tl-cell ${off ? 'tl-off' : c > 0 ? 'tl-has' : ''}" data-act="a3-toggle-month" ${dP} data-pid="${p.id}" data-m="${m}" title="點擊切換 ${m} 月是否暫停">${off ? '／' : c}</button>
              <div class="tl-m">${m}月</div>
            </div>`;
          }).join('')}
        </div>
        <div class="small muted">數字為當月已排場次；斜線格「／」為暫停／不方便月份。</div>
      </div>

      <div class="grid2" style="gap:10px">
        <label>狀態
          <select id="a3Status_${p.id}" ${dP} data-act-change="a3-pov" data-pid="${p.id}" data-k="status">
            ${['正常', '限量', '暫停一段時間', '只排假日', '新人見習', '不再排班'].map((opt) => `<option value="${opt}" ${curStatus === opt ? 'selected' : ''}>${opt}</option>`).join('')}
          </select>
        </label>
        <label>暫停月份（空白分隔）
          <input id="a3Months_${p.id}" type="text" ${dP} value="${esc((o.months || []).join(' '))}" data-act-change="a3-pov" data-pid="${p.id}" data-k="months" placeholder="例：6 7 8">
        </label>
        <label>全年上限（次，1–30）
          <input id="a3Cap_${p.id}" type="number" ${dP} min="1" max="30" value="${esc(o.cap != null ? o.cap : '')}" data-act-change="a3-pov" data-pid="${p.id}" data-k="cap" placeholder="依規則 (${cap.max})">
        </label>
        <label>平日上限
          <select id="a3WdCap_${p.id}" ${dP} data-act-change="a3-pov" data-pid="${p.id}" data-k="wdCap">
            <option value="" ${(p.wdCap == null) ? 'selected' : ''}>依規則 (${h(M.R.p.wdMax)} 天)</option>
            <option value="0" ${p.wdCap === 0 ? 'selected' : ''}>不排平日 (0 天)</option>
            ${[1, 2, 3, 5].map((n) => `<option value="${n}" ${p.wdCap === n ? 'selected' : ''}>最多 ${n} 天</option>`).join('')}
          </select>
        </label>
        <label>體力
          <select id="a3Stamina_${p.id}" ${dP} data-act-change="a3-pov" data-pid="${p.id}" data-k="stamina">
            ${['一般', '輕工作', '以坐著為主'].map((opt) => `<option value="${opt}" ${(o.stamina || '一般') === opt ? 'selected' : ''}>${opt}</option>`).join('')}
          </select>
        </label>
        <label>交通
          <select id="a3Trans_${p.id}" ${dP} data-act-change="a3-pov" data-pid="${p.id}" data-k="trans">
            <option value="" ${!o.trans ? 'selected' : ''}>未指定${p.tr ? '（名冊：' + esc(p.tr) + '）' : ''}</option>
            ${['需要接送', '自行前往', '會開車、可載人'].map((opt) => `<option value="${opt}" ${o.trans === opt ? 'selected' : ''}>${opt}</option>`).join('')}
          </select>
        </label>
        <label>載客數（可載幾人，0–8）
          <input id="a3Seats_${p.id}" type="number" ${dP} min="0" max="8" value="${esc(o.seats != null ? o.seats : '')}" data-act-change="a3-pov" data-pid="${p.id}" data-k="seats" placeholder="未填">
        </label>
        <label>工作狀態（影響平日上限是否適用）
          <select id="a3Work_${p.id}" ${dP} data-act-change="a3-pov" data-pid="${p.id}" data-k="work">
            ${[['', '未填'], ['上班中', '上班中'], ['退休／自由', '退休／自由'], ['學生', '學生']].map(([v, t]) => `<option value="${v}" ${(o.work || '') === v ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </label>
        <label>不可排日期
          <input id="a3Unav_${p.id}" type="text" ${dP} value="${esc(o.unav || '')}" data-act-change="a3-pov" data-pid="${p.id}" data-k="unav" placeholder="2027-05-29">
        </label>
      </div>
      ${aboutStatus ? `<div class="small muted">${esc(aboutStatus)}</div>` : ''}
      <div class="small muted">會影響排班的欄位：狀態（不再排班、只排假日）、暫停月份、全年上限、平日上限、工作狀態、不可排日期；體力、交通、載客數只是資訊，不進規則。這些資料只有排班人員與總召看得到。</div>
      <label>備註
        <input id="a3Note_${p.id}" type="text" ${dP} value="${esc(o.note || '')}" data-act-change="a3-pov" data-pid="${p.id}" data-k="note" placeholder="個人排班備註">
      </label>

      <div class="small muted">
        <b>固定搭檔：</b>${mates.length ? mates.map(([mid, val]) => {
          const mp = M.pById[+mid];
          const lv = val >= 0.8 ? '強' : val >= 0.5 ? '中' : '弱';
          return mp ? `<button type="button" class="link" data-act="a3-sel" data-pid="${mp.id}">${esc(mp.n)}</button>（${lv}）` : '';
        }).filter(Boolean).join('、') : '尚無固定搭檔紀錄'}
      </div>

      ${hits.length ? `<div class="card warnbox" style="background:var(--warn-soft);padding:12px">
        <div style="font-weight:700;color:var(--warn)">暫停／限制會影響 ${hits.length} 格已排勤務</div>
        ${hits.slice(0, 6).map((h) => `<div style="display:grid;grid-template-columns:86px 1fr;gap:8px;font-size:13px">
          <span class="num">${esc(E.fmtD(h.s.d))}</span>
          <span>${esc(h.s.label || h.s.cat)}（${esc(h.why)}） <span class="muted">→ 建議 ${h.sub ? esc(h.sub.c.n) + (h.sub.affWithP ? '（同班底）' : '') : '無無違規人選'}</span></span>
        </div>`).join('')}
        <div class="acts">
          <button type="button" class="btn sm warn" data-act="a3-pre-subs" ${dP} data-pid="${p.id}">預排 ${hits.filter((h) => !h.s.groupKey && h.sub).length || hits.length} 位替補</button>
          <button type="button" class="btn sm warn-out" data-act="a3-inspect-hits" data-pid="${p.id}">逐格處理</button>
        </div>
        <div class="small muted">「預排替補」將為依日期勤務替補同班底並標為預排標籤，待區長確認；連動組別可按「逐格處理」前往調整。</div>
      </div>` : `<div class="small muted" style="padding:8px 10px;background:var(--sunk);border-radius:8px">目前狀態未與已排的 ${(M.personSlots[p.id] || []).length} 格勤務衝突。</div>`}

      <div style="display:flex;flex-direction:column;gap:4px">
        <h3 style="margin:0">狀態紀錄</h3>
        ${pLogs.map((l) => `<div class="small muted">${ctx.ago(l.at)} · ${esc(l.name)}：${esc(l.msg)}</div>`).join('')}
        ${p.cls ? `<div class="small muted">名冊班別：${esc(p.cls)}</div>` : ''}
        ${p.note ? `<div class="small muted">名冊備註：${esc(p.note)}</div>` : ''}
        ${!pLogs.length && !p.cls && !p.note ? '<div class="small muted">尚無異動紀錄</div>' : ''}
      </div>
    </div>`;
  }

  function renderA3(ctx) {
    const { E, M, esc, wsHeader } = ctx;
    const allP = M.people;
    const chips = ['全部', '暫停／不方便', '限量／只排假日', '超過上限', '新人見習', '高齡／健康', '不再排班'];

    let offCnt = 0, restrictedCnt = 0, overCnt = 0, seniorCnt = 0, newbieCnt = 0;
    for (const p of allP) {
      if (p.off) offCnt++;
      if (a3ChipMatch(ctx, p, '暫停／不方便') || a3ChipMatch(ctx, p, '限量／只排假日')) restrictedCnt++;
      if (a3ChipMatch(ctx, p, '超過上限')) overCnt++;
      if (a3ChipMatch(ctx, p, '高齡／健康')) seniorCnt++;
      if (a3ChipMatch(ctx, p, '新人見習')) newbieCnt++;
    }

    const filtered = filteredA3People(ctx);
    let selPid = CUI.a3.selPid;
    if (!selPid || !M.pById[selPid]) {
      selPid = (filtered[0] && filtered[0].id) || (allP[0] && allP[0].id) || 0;
      CUI.a3.selPid = selPid;
    }
    const selPerson = selPid ? M.pById[selPid] : null;

    return `${wsHeader('A', 'a3', ctx.defaultArea())}<main class="wide-main">
      ${CONSOLE_CSS}${unseededBanner(ctx)}${modeBanner(ctx)}
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-l">名冊總人數</div><div class="kpi-v">${allP.length}</div><div class="kpi-s">可排 ${allP.length - offCnt} · 不再排班 ${offCnt}</div></div>
        <div class="kpi-card"><div class="kpi-l">有個人限制</div><div class="kpi-v">${restrictedCnt}</div><div class="kpi-s">暫停月份／限量／只排假日</div></div>
        <div class="kpi-card"><div class="kpi-l">超過上限</div><div class="kpi-v ${overCnt ? 't-bad' : 't-ok'}">${overCnt}</div><div class="kpi-s">全年或平日超過上限</div></div>
        <div class="kpi-card"><div class="kpi-l">高齡／健康關注</div><div class="kpi-v">${seniorCnt}</div><div class="kpi-s">${h(M.R.p.oldAge)} 歲以上或輕工作／坐姿</div></div>
        <div class="kpi-card"><div class="kpi-l">新人見習</div><div class="kpi-v">${newbieCnt}</div><div class="kpi-s">尚未有 115 年服務紀錄</div></div>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end">
        <label style="flex:1 1 200px;max-width:280px">搜尋姓名
          <input id="a3Q" type="search" data-input="a3Q" value="${esc(CUI.a3.q)}" placeholder="輸入姓名">
        </label>
        <label style="flex:0 1 150px">區篩選
          <select id="a3AreaSel" data-act-change="a3-area">
            <option value="">全部的區</option>
            ${E.PERSON_AREAS.map((a) => `<option value="${a}" ${CUI.a3.area === a ? 'selected' : ''}>${a}</option>`).join('')}
          </select>
        </label>
        <div class="chips" role="group" aria-label="狀態篩選">
          ${chips.map((c) => {
            const cntChip = c === '全部' ? allP.length : allP.filter((p) => a3ChipMatch(ctx, p, c)).length;
            return `<button type="button" class="chip ${CUI.a3.chip === c ? 'on' : ''}" data-act="a3-chip" data-v="${esc(c)}">${esc(c)} (${cntChip})</button>`;
          }).join('')}
        </div>
      </div>

      <div class="split-grid">
        <div class="split-main" id="a3List">${renderA3List(ctx, filtered, selPid)}</div>
        <aside class="split-side inspector" id="a3Inspector" aria-label="個人狀態與時間軸">${renderA3Inspector(ctx, selPerson)}</aside>
      </div>
    </main>`;
  }

  /* ================================================================
   * A4 規則與情境試算 (#/a4)
   * ================================================================ */

  function simulateRulesDelta(ctx, patchP, patchSev) {
    const { E } = ctx;
    const { baseSt, simSt } = cloneEngineState(ctx);
    const acks = ctx.normAcks();
    const isAcc = (c) => acks[E.issueKey(c)] && acks[E.issueKey(c)].st === '接受例外';

    const baseIss = ctx.ISS.filter((c) => !c.accepted);
    const v0 = baseIss.filter((c) => c.lvl === '違規').length;
    const n0 = baseIss.filter((c) => c.lvl === '注意').length;

    Object.assign(simSt.rules.p, patchP || {});
    Object.assign(simSt.rules.sev, patchSev || {});

    let iss2 = [];
    try {
      E.setState(simSt);
      const m2 = E.buildModel();
      iss2 = E.allIssues(m2).filter((c) => !isAcc(c));
    } finally {
      E.setState(baseSt);
    }
    const v1 = iss2.filter((c) => c.lvl === '違規').length;
    const n1 = iss2.filter((c) => c.lvl === '注意').length;
    const byRule = {};
    for (const c of iss2) byRule[c.rule] = (byRule[c.rule] || 0) + 1;
    return { v0, n0, v1, n1, dv: v1 - v0, dn: n1 - n0, byRule };
  }

  /** C-22：規則參數的合理範圍（超出或空白不寫入；空白改回預設值） */
  const PARAM_LIMITS = {
    hard: [1, 60], soft: [1, 120], cookGap: [1, 60], densDays: [1, 60], densMax: [1, 30], jzMax: [1, 7], jzDiff: [0, 7], jzDiffMax: [0, 7],
    cookIdeal: [1, 30], cookMax: [1, 30], otherIdeal: [1, 30], otherMax: [1, 30], jzMaxN: [1, 30], wdMax: [1, 10], hotelDays: [1, 30],
    oldAge: [40, 120], minorAge: [10, 30], shortRatio: [0.1, 1], wLoad: [0, 100], wSoft: [0, 100], wAff: [0, 100], wCross: [0, 100], wNew: [-50, 100], wMismatch: [0, 100],
    leadTeamGap: [1, 20] // v31 P14
  };
  const paramLimit = (k) => PARAM_LIMITS[k] || [0, 100];

  function renderA4(ctx) {
    const { E, M, ISS, esc, wsHeader, tag } = ctx;
    const R = M.R;
    const counts = {};
    for (const c of ISS) {
      if (c.accepted) continue;
      counts[c.rule] = counts[c.rule] || { v: 0, n: 0 };
      if (c.lvl === '違規') counts[c.rule].v++;
      else counts[c.rule].n++;
    }

    const aOK = ctx.isAdmin() && !isPub(ctx);
    const dA = aOK ? '' : 'disabled';
    const renderParamCtrl = (p) => {
      const [k, label, type, opts] = p;
      const v = R.p[k];
      if (type === 'bool') {
        return `<label class="ck small" style="min-height:36px"><input type="checkbox" id="a4P_${k}" ${dA} data-act-change="a4-param" data-param="${k}" data-ptype="bool" ${v ? 'checked' : ''}> ${esc(label)}</label>`;
      }
      if (type === 'sel') {
        return `<label class="small" style="gap:2px">${esc(label)}<select id="a4P_${k}" ${dA} data-act-change="a4-param" data-param="${k}" data-ptype="sel" style="min-height:36px;font-size:13px">${opts.map((o) => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
      }
      if (type === 'text') {
        return `<label class="small" style="gap:2px">${esc(label)}<input id="a4P_${k}" type="text" ${dA} value="${esc(v)}" data-act-change="a4-param" data-param="${k}" data-ptype="text" style="min-height:36px;font-size:13px"></label>`;
      }
      return `<label class="small" style="gap:2px">${esc(label)}<input id="a4P_${k}" type="number" ${dA} min="${paramLimit(k)[0]}" max="${paramLimit(k)[1]}" ${k === 'shortRatio' ? 'step="0.05"' : ''} value="${esc(v)}" data-act-change="a4-param" data-param="${k}" data-ptype="num" style="min-height:36px;font-size:13px;width:90px"></label>`;
    };

    // 平日上限 2 vs 3 即時比較
    const wdSlots = M.slots.filter((s) => !s.cancel && s.wdays > 0);
    let totalWdPD = 0, klWdPD = 0;
    for (const s of wdSlots) {
      const n = E.slotNeed(M, s);
      totalWdPD += n * s.wdays;
      if (s.area === '基隆') klWdPD += n * s.wdays;
    }
    const simWd2 = simulateRulesDelta(ctx, { wdMax: 2 }, null);
    const simWd3 = simulateRulesDelta(ctx, { wdMax: 3 }, null);
    const klPeople = M.people.filter((p) => !p.off && p.a === '基隆').length;

    const ruleLogs = Object.values(ctx.D().log || {})
      .filter((l) => l && l.msg && /規則|參數|兼職/.test(l.msg))
      .sort((a, b) => b.at - a.at)
      .slice(0, 8);

    const pendingParams = [
      ['平日天數上限（2 次 vs 3 次）', `目前 ${R.p.wdMax} 天（適用：${R.p.wdScope}）；115 年實務共 112 人平日出勤。`],
      ['二廚是否開放兼支援服務與禮節（P4b）', `目前「${R.sev.P4b}」；開啟後將統計二廚跨支援場次。`],
      ['只排平日之區域（A4）', `目前「${R.p.weekdayOnlyAreas}」只排忠恕平日。`],
      ['兩次服務間隔天數（P3 / P3b）', `嚴重 ${R.p.hard} 天內、提醒 ${R.p.soft} 天內（六整理接日服務${R.p.satSunExempt ? '豁免' : '計入'}）。`]
    ];

    const keyCombos = [
      ['服務', '禮節'],
      ['服務', '二廚'],
      ['禮節', '二廚'],
      ['交通', '服務'],
      ['交通', '禮節'],
      ['忠恕', '二廚'],
      ['主廚', '服務'],
      ['大廚', '忠恕']
    ];

    const sr = CUI.a4.simResult;
    const simRule = CUI.a4.simRule;

    return `${wsHeader('A', 'a4', ctx.defaultArea())}<main class="wide-main">
      ${CONSOLE_CSS}${unseededBanner(ctx)}${modeBanner(ctx, '只有總召可修改規則；你可以查看規則與情境試算。')}
      <div class="page-head">
        <div>
          <h1>規則集 116-v${R.v || 1}</h1>
          <p class="muted" style="margin:4px 0 0">每條規則可開關、調參數、設嚴重度（即時寫入雲端 rules/ 並重算總表觸發數）；下方可先在記憶體情境試算再決定是否套用。</p>
        </div>
        <div class="acts">
          <button type="button" class="btn" data-act="a4-toggle-ver">版本紀錄</button>
          <button type="button" class="btn" data-act="a4-export-json">匯出 117 草案 JSON</button>
          <button type="button" class="btn bad-out" data-act="a4-reset-rules" ${dA}>還原預設規則</button>
        </div>
      </div>

      ${CUI.a4.verOpen ? `<section class="card">
        <div class="row-h"><h2>規則變更與版本紀錄</h2><button type="button" class="btn sm" data-act="a4-toggle-ver">收合</button></div>
        ${ruleLogs.map((l) => `<div class="logrow"><span class="num small muted">${ctx.ago(l.at)}</span> <b>${esc(l.name)}</b> ${esc(l.msg)}</div>`).join('') || '<div class="muted small">目前沿用 116-v1 基準規則，尚無自訂修改紀錄。</div>'}
      </section>` : ''}

      <div class="split-grid">
        <div class="split-main">
          <div class="table-wrap table-scroll-y" tabindex="0" role="region" aria-label="規則表"><div class="a4-table">
            <div class="a4-grid hd"><div>啟用</div><div>層級</div><div>規則</div><div>參數</div><div>嚴重度</div><div>目前總表結果</div></div>
            ${E.RULE_META.map((r) => {
              const sev = r.matrix ? '依矩陣' : (R.sev[r.id] || '關閉');
              const on = r.matrix ? true : sev !== '關閉';
              const rc = counts[r.id] || { v: 0, n: 0 };
              const tot = rc.v + rc.n;
              return `<div class="a4-grid" style="${on ? '' : 'opacity:0.6'}">
                <div><label class="ck"><input id="a4En_${r.id}" type="checkbox" ${on ? 'checked' : ''} ${r.matrix || !aOK ? 'disabled' : ''} data-act-change="a4-toggle" data-rule="${r.id}" aria-label="啟用 ${esc(r.id)}"> 啟用</label></div>
                <div>${tag(r.lv === '區' ? 'pl' : r.lv === '人' ? 'wn' : 'no', r.lv)}</div>
                <div><div style="font-weight:700">${esc(r.id)} · ${esc(r.name)}</div>${r.desc ? `<div class="small muted">${esc(r.desc)}</div>` : ''}</div>
                <div style="display:flex;flex-direction:column;gap:6px">${r.params ? r.params.map(renderParamCtrl).join('') : '<span class="small muted">—</span>'}</div>
                <div>${r.matrix
                  ? tag('pl', '對照矩陣')
                  : `<select id="a4Sev_${r.id}" ${dA} aria-label="${esc(r.id)} 嚴重度" data-act-change="a4-sev" data-rule="${r.id}" style="min-height:38px;border-radius:8px;border:1px solid var(--line);padding:0 8px;background:var(--surface)">
                      ${['違規', '注意', '關閉'].map((sOpt) => `<option ${sev === sOpt ? 'selected' : ''}>${sOpt}</option>`).join('')}
                    </select>`}</div>
                <div class="small">
                  ${!on ? '<span class="muted">已關閉</span>' : tot === 0 ? tag('ok', '0 筆') : `${rc.v ? tag('bad', `違規 ${rc.v}`) : ''}${rc.n ? ' ' + tag('wn', `注意 ${rc.n}`) : ''}`}
                </div>
              </div>`;
            }).join('')}
          </div></div>

          <section class="card">
            <div class="row-h"><h2>同日兼職 8×8 互動矩陣 (P1)</h2><span class="muted small">點擊切換同一人同日同地點兩項職務的判定</span></div>
            <div class="table-wrap" tabindex="0" role="region" aria-label="同日兼職 8×8 矩陣">
              <table class="mx-table">
                <thead><tr><th></th>${E.JOB_CLASSES.map((c) => `<th>${c}</th>`).join('')}</tr></thead>
                <tbody>
                  ${E.JOB_CLASSES.map((a, i) => `<tr><th>${a}</th>${E.JOB_CLASSES.map((b, j) => {
                    if (j < i) return `<td class="muted">·</td>`;
                    const v = R.mx[a + '|' + b] || '違規';
                    return `<td><select ${dA} aria-label="${esc(a)}與${esc(b)}同日兼職" data-act-change="a4-mx" data-pair="${a}|${b}" style="min-height:34px;border-radius:6px;border:1px solid var(--line);padding:0 4px;background:var(--surface)">
                      ${['違規', '注意', '允許'].map((o) => `<option ${v === o ? 'selected' : ''}>${o}</option>`).join('')}
                    </select></td>`;
                  }).join('')}</tr>`).join('')}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <aside class="split-side">
          <section class="card">
            <h2>同日兼職常用組合</h2>
            <div class="small muted">同地點、時間不衝突才比對。點右側下拉即時同步至 8×8 矩陣。</div>
            ${keyCombos.map(([a, b]) => {
              const v = R.mx[a + '|' + b] || '違規';
              return `<div class="row-h" style="padding-top:8px;border-top:1px solid var(--sunk)">
                <span><b>${a} ＋ ${b}</b></span>
                <select ${dA} aria-label="${esc(a)}與${esc(b)}同日兼職" data-act-change="a4-mx" data-pair="${a}|${b}" style="min-height:38px;border-radius:8px;border:1px solid var(--line);padding:0 8px;background:var(--surface)">
                  ${['違規', '注意', '允許'].map((o) => `<option ${v === o ? 'selected' : ''}>${o}</option>`).join('')}
                </select>
              </div>`;
            }).join('')}
          </section>

          <section class="card">
            <h2>待確認的參數清單</h2>
            ${pendingParams.map(([t, d]) => `<div style="padding-top:8px;border-top:1px solid var(--sunk)">
              <div style="font-weight:700">${esc(t)}</div>
              <div class="small muted">${esc(d)}</div>
            </div>`).join('')}
            <div class="small muted">年度檢討產生的規則建議亦會彙整於此。</div>
          </section>
        </aside>
      </div>

      <section class="card">
        <div class="row-h">
          <h2>情境試算：平日上限要設幾次（與自訂試算器）</h2>
          <span class="small muted">116 年全表平日需求共 ${totalWdPD} 人天（基隆佔 ${klWdPD} 人天）</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:14px">
          <div class="plan-card ${+R.p.wdMax === 2 ? 'on' : ''}">
            <div class="row-h"><b>每人平日最多 2 次</b>${+R.p.wdMax === 2 ? tag('ok', '目前設定') : ''}</div>
            <div style="display:flex;align-items:baseline;gap:8px"><span class="num t-bad" style="font-size:30px;font-weight:700">${Math.ceil(totalWdPD / 2)}</span><span class="muted">人次基數才排得完</span></div>
            <div class="small muted">基隆需要 ${Math.ceil(klWdPD / 2)} 人（現有 ${klPeople} 人）。目前總表套用後 P6 觸發 ${simWd2.byRule.P6 || 0} 筆（總違規 ${simWd2.v1} / 注意 ${simWd2.n1}）。</div>
          </div>

          <div class="plan-card ${+R.p.wdMax === 3 ? 'on' : ''}">
            <div class="row-h"><b>每人平日最多 3 次</b>${+R.p.wdMax === 3 ? tag('ok', '目前設定') : ''}</div>
            <div style="display:flex;align-items:baseline;gap:8px"><span class="num t-ok" style="font-size:30px;font-weight:700">${Math.ceil(totalWdPD / 3)}</span><span class="muted">人次基數可排完</span></div>
            <div class="small muted">基隆需要 ${Math.ceil(klWdPD / 3)} 人（現有 ${klPeople} 人）。目前總表套用後 P6 觸發 ${simWd3.byRule.P6 || 0} 筆（總違規 ${simWd3.v1} / 注意 ${simWd3.n1}）。</div>
          </div>

          <div class="plan-card dashed">
            <div style="font-weight:700">自訂情境試算器（記憶體試算，不改總表）</div>
            <label>要試的規則參數
              <select id="a4SimRule" data-act-change="a4-sim-rule">
                <option value="wdMax" ${simRule === 'wdMax' ? 'selected' : ''}>平日上限（次）</option>
                <option value="otherMax" ${simRule === 'otherMax' ? 'selected' : ''}>其他人員年度上限（次）</option>
                <option value="cookMax" ${simRule === 'cookMax' ? 'selected' : ''}>廚務人員年度上限（次）</option>
                <option value="hard" ${simRule === 'hard' ? 'selected' : ''}>兩次服務嚴重間隔（天）</option>
                <option value="soft" ${simRule === 'soft' ? 'selected' : ''}>兩次服務提醒間隔（天）</option>
                <option value="P4b" ${simRule === 'P4b' ? 'selected' : ''}>所有廚務人員只做廚務 (P4b)</option>
                <option value="allowCross" ${simRule === 'allowCross' ? 'selected' : ''}>是否允許跨區支援</option>
              </select>
            </label>
            <label>試算值
              ${simRule === 'P4b'
                ? `<select id="a4SimVal" data-act-change="a4-sim-val">${['關閉', '注意', '違規'].map((x) => `<option value="${x}" ${CUI.a4.simVal === x ? 'selected' : ''}>${x}</option>`).join('')}</select>`
                : simRule === 'allowCross'
                  ? `<select id="a4SimVal" data-act-change="a4-sim-val">${[['true', '允許'], ['false', '不允許']].map(([v, t]) => `<option value="${v}" ${String(CUI.a4.simVal) === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`
                  : `<input id="a4SimVal" type="number" min="0" max="60" value="${esc(CUI.a4.simVal)}" data-act-change="a4-sim-val">`
              }
            </label>
            <button type="button" class="btn pri-out" data-act="a4-run-sim">用目前總表試算</button>
            ${sr ? `<div class="card" style="padding:10px;background:var(--sunk)">
              <div class="small"><b>試算結果：</b>違規 ${sr.v0} → <b class="${sr.dv > 0 ? 't-bad' : sr.dv < 0 ? 't-ok' : ''}">${sr.v1}</b>（${fmtDelta(sr.dv, '差')}） · 注意 ${sr.n0} → <b>${sr.n1}</b>（${fmtDelta(sr.dn, '差')}）</div>
              <button type="button" class="btn sm pri" data-act="a4-apply-sim" ${dA}>套用至規則集</button>
            </div>` : ''}
          </div>
        </div>
        <div class="small muted">試算完全在記憶體進行，不會更動總表或雲端資料；確認後按「套用至規則集」才會生效。</div>
      </section>
    </main>`;
  }

  /* ================================================================
   * A5 定版與印刷版匯出 (#/a5)
   * ================================================================ */

  function buildSlotDigest(M) {
    const dig = {};
    for (const s of M.slots) {
      dig[s.id] = {
        d: s.d,
        e: s.e || s.d,
        loc: s.loc || '',
        cat: s.cat,
        area: s.area || '',
        grp: s.grp || '',
        need: s.need || 0,
        cancel: !!s.cancel,
        pids: (M.asg[s.id] ? M.asg[s.id].p : []).slice().sort((a, b) => a - b)
      };
    }
    return dig;
  }

  function computePostPublishDiffs(ctx, pub) {
    if (!pub || !pub.slotDigest) return [];
    const M = ctx.M;
    const oldD = pub.slotDigest;
    const diffs = [];
    for (const s of M.slots) {
      const prev = oldD[s.id];
      const curPids = (M.asg[s.id] ? M.asg[s.id].p : []).slice().sort((a, b) => a - b);
      if (!prev) {
        diffs.push({ d: s.d, slot: ctx.slotName(s), desc: `定版後新增勤務（${s.area}，${curPids.length} 人）` });
        continue;
      }
      const ch = [];
      if (prev.area !== (s.area || '')) ch.push(`負責區 ${prev.area} → ${s.area}`);
      if (prev.grp !== (s.grp || '')) ch.push(`組別 ${prev.grp || '無'} → ${s.grp || '無'}`);
      if (prev.d !== undefined && prev.d !== s.d) ch.push(`日期 ${ctx.E.fmtD(prev.d)} → ${ctx.E.fmtD(s.d)}`);
      else if (prev.e !== undefined && prev.e !== (s.e || s.d)) ch.push(`結束日 ${ctx.E.fmtD(prev.e)} → ${ctx.E.fmtD(s.e || s.d)}`);
      if (prev.loc !== undefined && prev.loc !== (s.loc || '')) ch.push(`地點 ${prev.loc || '無'} → ${s.loc || '無'}`);
      if (!!prev.cancel !== !!s.cancel) ch.push(s.cancel ? '改為此日不需要' : '恢復此格');
      if (prev.need !== (s.need || 0)) ch.push(`需求 ${prev.need} → ${s.need}`);
      const prevPids = Array.isArray(prev.pids) ? prev.pids : [];
      const added = curPids.filter((id) => !prevPids.includes(id)).map((id) => (M.pById[id] || {}).n || id);
      const removed = prevPids.filter((id) => !curPids.includes(id)).map((id) => (M.pById[id] || {}).n || id);
      if (added.length) ch.push(`加入：${added.join('、')}`);
      if (removed.length) ch.push(`移出：${removed.join('、')}`);
      if (ch.length) diffs.push({ d: s.d, slot: ctx.slotName(s), desc: ch.join('；') });
    }
    return diffs;
  }

  /** 尚未由區長確認的預排：依負責區統計（C-13） */
  function preSummary(ctx) {
    const byArea = {};
    let total = 0;
    const add = (area) => { byArea[area || '未知'] = (byArea[area || '未知'] || 0) + 1; total++; };
    const d = ctx.D();
    for (const sid in d.assign || {}) {
      const sl = ctx.M.byId[sid];
      for (const pid in d.assign[sid] || {}) if (d.assign[sid][pid] && d.assign[sid][pid].pre) add(sl && sl.area);
    }
    for (const gk in d.groups || {}) {
      const gm = gmOf(ctx, gk);
      for (const pid in d.groups[gk] || {}) if (d.groups[gk][pid] && d.groups[gk][pid].pre) add(gm && gm.area);
    }
    return { total, byArea };
  }

  function buildA5Checks(ctx) {
    const { E, M, ISS } = ctx;
    const live = M.slots.filter((s) => !s.cancel);
    const areaMap = ctx.D().areas || {};
    const confA = E.AREAS.filter((a) => (areaMap[a] || {}).status === 'confirmed').length;
    const subA = E.AREAS.filter((a) => (areaMap[a] || {}).status === 'submitted').length;
    const shortSlots = live.filter((s) => E.holdGap(E.holdOf(s), M.asg[s.id].p.length, E.slotNeed(M, s)) > 0); // v23
    const openViols = ISS.filter((c) => !c.accepted && c.lvl === '違規');
    const accViols = ISS.filter((c) => c.accepted && c.lvl === '違規');
    const openWarns = ISS.filter((c) => !c.accepted && c.lvl === '注意');
    const preCnt = preSummary(ctx).total;
    const openProps = Object.values(ctx.D().proposals || {}).filter((p) => p && p.status !== 'resolved');
    const openCoords = Object.values(ctx.D().coord || {}).filter((c) => c && c.st !== 'done');

    return {
      openViols,
      checks: [
        { t: '行事曆與勤務格完整', d: `共 ${live.length} 格有效勤務（取消 ${M.slots.length - live.length} 格）`, cls: 'ok', st: '通過' },
        { t: '六大區確認進度', d: `${confA}/6 區已確認 · ${subA} 區待確認 · ${6 - confA - subA} 區排人中`, cls: confA === 6 ? 'ok' : 'wn', st: confA === 6 ? '全區確認' : `${confA}/6 確認` },
        { t: '各格人數充足（P11）', d: shortSlots.length ? `尚有 ${shortSlots.length} 格未達需求人數` : '所有有效勤務格均已達需求人數', cls: shortSlots.length ? 'wn' : 'ok', st: shortSlots.length ? `缺 ${shortSlots.length} 格` : '已滿額' },
        { t: '未決違規處理', d: `未處理違規 ${openViols.length} 筆 · 已標為接受例外 ${accViols.length} 筆`, cls: openViols.length ? 'bad' : 'ok', st: openViols.length ? `未決 ${openViols.length}` : '已清零' },
        { t: '未決注意提醒', d: `尚有 ${openWarns.length} 筆注意提醒`, cls: openWarns.length ? 'wn' : 'ok', st: openWarns.length ? `注意 ${openWarns.length}` : '已確認' },
        { t: '總召預排待區長確認', d: preCnt ? `尚有 ${preCnt} 筆預排待各區區長確認` : '無待確認之預排項目', cls: preCnt ? 'bad' : 'ok', st: preCnt ? `待確認 ${preCnt}（預設擋定版）` : '已完成' },
        { t: '調整提案與跨區協調單', d: `未結提案 ${openProps.length} 件 · 未結協調 ${openCoords.length} 件`, cls: (openProps.length || openCoords.length) ? 'wn' : 'ok', st: (openProps.length || openCoords.length) ? `待結 ${openProps.length + openCoords.length}` : '全數結案' }
      ]
    };
  }

  /* ================================================================
   * 列印分頁（C-08）：每一頁是一個固定高度的頁面框（.pg），頁數＝實際列印頁數；
   * 目錄頁碼、各章頁碼、每頁頁尾頁碼都來自同一份分頁結果，不再用公式估算。
   * 每列高度以「行數 × 行高 ＋ 內距」由字數估算（偏保守），頁面框內容不會超出（有測試以 Chrome 列印驗證）。
   * ================================================================ */
  const visLen = (str) => { let n = 0; for (const ch of String(str == null ? '' : str)) n += ch.charCodeAt(0) > 255 ? 1 : 0.6; return n; };

  function printGeo() {
    const large = CUI.a5.fontSize === 'large';
    // A4 固定（v28 起不再提供 A5 與傳統表格）：頁內邊界 12/18/10mm，扣頁首 9.5mm、頁尾 7mm 後內容高約 258mm、寬 174mm
    return { modern: true, large, W: 174, H: 258, fs: large ? 12 : 10, cw: large ? 4.3 : 3.6, lh: large ? 6.2 : 5.0, pad: 2.3, foot: 4, titleFirst: 23, titleFirstNoNote: 18, titleNext: 7, f: large ? 1.3 : 1 };
  }
  const estLines = (str, widthMm, g) => Math.max(1, Math.ceil(visLen(str) / Math.max(1, Math.floor((widthMm - 3) / g.cw))));

  /** 一章（或一個區摘要）的內容：{ id, t, u, note, cols:[mm], head:[], items:[{kind:'tr'|'p', h, html}] } → 分頁 */
  function paginate(g, def, tailH) {
    const cap = g.H - g.foot;
    const theadH = g.lh + g.pad;
    const pages = [{ items: [], tail: false }];
    let used = def.note ? g.titleFirst : g.titleFirstNoNote, run = false;
    const items = def.items.length ? def.items : [{ kind: 'p', h: g.lh + g.pad, html: '<div class="small muted">本章無符合場次</div>' }];
    for (let ii = 0; ii < items.length; ii++) {
      const it = items[ii];
      let needH = it.h + (it.kind === 'tr' && !run ? theadH : 0);
      // v27：分段標題（keepNext）不留在頁尾，至少和下一列同頁
      if (it.keepNext && items[ii + 1]) needH += items[ii + 1].h + (items[ii + 1].kind === 'tr' ? theadH : 0);
      const cur = pages[pages.length - 1];
      if (used + needH > cap && cur.items.length) {
        pages.push({ items: [], tail: false });
        used = g.titleNext; run = false;
      }
      if (it.kind === 'tr' && !run) { used += theadH; run = true; }
      if (it.kind !== 'tr') run = false;
      used += it.h;
      pages[pages.length - 1].items.push(it);
    }
    if (tailH) {
      if (used + tailH > cap) pages.push({ items: [], tail: true });
      else pages[pages.length - 1].tail = true;
    }
    return pages;
  }

  function slotItems(ctx, slots, g) {
    const { E, M, esc } = ctx;
    const twoSp = CUI.a5.twoCharSpace, lunar = CUI.a5.lunar;
    const f = g.f;
    const wDate = (g.modern ? 20 : 22) * f, wLun = lunar ? (g.modern ? 21 : 19) * f : 0, wArea = (g.modern ? 28 : 16) * f; // v27b 優化版：名單只剩組別時加寬區／組欄
    const rest = Math.max(30, g.W - wDate - wLun - wArea);
    const wCat = Math.round(rest * 0.38), wNames = rest - wCat;
    const cols = [wDate].concat(lunar ? [wLun] : [], [wCat, wArea, wNames]);
    const head = ['日期'].concat(lunar ? ['農曆'] : [], ['類別／活動', '區／組', '名單']);
    // v22 合作格：同一 jt 的分擔單位合併成一列，各單位並列自己的帶隊者與名單
    const seenJt = new Set();
    const rowsSrc = [];
    for (const s of slots) {
      if (s.joint && s.jt) {
        if (seenJt.has(s.jt)) continue;
        seenJt.add(s.jt);
        const ids = new Set(slots.map((x) => x.id));
        rowsSrc.push({ s, parts: E.jointParts(M, s).filter((x) => ids.has(x.id)) });
      } else rowsSrc.push({ s, parts: [s] });
    }
    const unitTxt = (x) => E.isCookSlot(x) && x.grp ? `${x.grp}組（${x.area}）` : (x.area || '');
    // v27b：有組別的勤務只列「組長／主廚 · 全組 N 人」，組員名單印在第 8 章（不再每場重印）
    const grpTxt = (x) => {
      const n = ((E.getState().groups || {})[x.groupKey] || []).filter((id) => M.pById[id]).length;
      const ld = ctx.groupLead ? ctx.groupLead(x.groupKey) : null;
      return `${ld ? `${E.isCookSlot(x) ? '主廚' : '組長'} ${fmtPrintName(ld.n, twoSp)} · ` : ''}全組 ${n} 人`;
    };
    const namesOf = (x) => { if (x.groupKey) { const h = E.holdOf(x), t = grpTxt(x); return h ? `${t}（${E.holdLabel(h)}）` : t; } const t = (M.asg[x.id] ? M.asg[x.id].p : []).map((pid) => fmtPrintName((M.pById[pid] || {}).n || pid, twoSp) + roleSuffix(ctx, x, pid)).join('、'), h = E.holdOf(x); return h ? `${t}（${E.holdLabel(h)}）` : (t || '（待補）'); }; // v23 排人狀態標記＋負責角色
    const leadOf = (x) => {
      if (!E.needsLead(x)) return '';
      const TRl = window.TDRoles; // v31 忠恕輪值指定的小組長（分隊顯示 ①②）
      if (TRl && TRl.leadInfo && TRl.isJzSlot(x)) { const li = TRl.leadInfo(x, (ctx.D().slotMeta || {})[x.id], (M.asg[x.id] || { p: [] }).p); if (li.leads.length) return `小組長 ${TRl.leadText(li, (id) => (M.pById[id] || {}).n || String(id))}`; }
      const ls = (M.asg[x.id] ? M.asg[x.id].p : []).map((pid) => M.pById[pid]).filter((p) => p && E.canLead(p, x));
      return ls.length ? `${E.isCookSlot(x) ? '主廚' : '小組長'} ${ls.map((p) => p.n).join('、')}` : '';
    };
    let prevM = '';
    const items = rowsSrc.map(({ s, parts }) => {
      const multi = parts.length > 1;
      const curM = String(s.d || '').slice(0, 7), mfirst = !!(g.modern && prevM && curM !== prevM); // v27 月份分隔
      prevM = curM;
      const names = multi
        ? parts.map((x) => { const l = x.groupKey ? '' : leadOf(x); return `【${unitTxt(x)}${l ? '・' + l : ''}】${namesOf(x)}`; }).join(' ')
        : namesOf(s);
      const catTxt = `${s.cat} ${s.label || ''}`;
      const grpOnly = !!(s.grp && s.area && String(s.grp).startsWith(s.area)); // v27b：「內湖 內湖2」只印「內湖2」
      const areaTxt = multi ? `合作 ${parts.map(unitTxt).join('＋')}` : grpOnly ? s.grp : `${s.area || ''} ${s.grp || ''}`;
      const dateTxt = `${E.fmtD(s.d)}（${E.WD[s.wd]}）`;
      const lines = Math.max(estLines(names, wNames, g), estLines(catTxt, wCat, g), estLines(areaTxt, wArea, g), estLines(dateTxt, wDate, g), lunar ? estLines(fmtLunar(s.d), wLun, g) : 1);
        const dot = g.modern && CUI.a5.catColor ? `<span class="dot" style="background:${modDot(s.cat)}"></span>` : '';
      return {
        kind: 'tr', h: lines * g.lh + g.pad,
        html: `<tr${mfirst ? ' class="mfirst"' : ''}><td class="num">${esc(dateTxt)}</td>${lunar ? `<td>${esc(fmtLunar(s.d))}</td>` : ''}<td>${dot}<b>${esc(s.cat)}</b> ${esc(s.label || '')}</td><td class="col-area">${multi ? '合作 ' + parts.map((x) => E.AREAS.includes(x.area) ? `<span class="c-${esc(x.area)}">${esc(unitTxt(x))}</span>` : esc(unitTxt(x))).join('＋') : (grpOnly ? (E.AREAS.includes(s.area) ? `<span class="c-${esc(s.area)}">${esc(s.grp)}</span>` : esc(s.grp)) : `${E.AREAS.includes(s.area) ? `<span class="c-${esc(s.area)}">${esc(s.area || '')}</span>` : esc(s.area || '')} ${esc(s.grp || '')}`)}</td><td>${esc(names)}</td></tr>`
      };
    });
    return { cols, head, items };
  }

  /* v28：章節依 115 年服務手冊重排（目錄＋8 章＋封底），原第 9 章個人統計、第 10 章異動夾頁改線上查詢 */
  function chapterDefs(ctx, g) {
    const { M } = ctx;
    const live = M.slots.filter((s) => !s.cancel);
    const of = (pred) => live.filter(pred).sort(byDate);
    const jz = (s) => s.cat.startsWith('忠恕') || (s.cat === '廚務' && s.loc === '道院');
    const inSum = (s) => s.loc === '天達堂' && SUM_CATS.includes(s.cat);
    const misc = (s) => ['會館輪廚', '大典前晚', '協辦'].includes(s.cat)
      || (!inSum(s) && !jz(s) && !['服務', '環境整理', '禮節', '交通'].includes(s.cat) && !s.cat.startsWith('忠恕')); // 其他沒歸到任何章的勤務也印在第 6 章，不會漏
    const sum = summaryItems(ctx, live, g);
    const srvGms = groupsOfCat(ctx, '服務'), kGms = groupsOfCat(ctx, '廚務');
    const rit = of((s) => s.cat === '禮節');
    return [
      { id: 'toc', u: '人力資源處', t: '目錄', src: '', isToc: true, note: false, cols: [], items: [] },
      Object.assign({ id: 'ch1', u: '人力資源處', t: '天達堂服務工作彙總表', src: `${sum.n} 個開班與活動日` }, sum),
      Object.assign({ id: 'ch2', u: '服務組', t: '天達堂服務組工作安排', src: `${of((s) => s.cat === '服務').length} 場服務 · ${of((s) => s.cat === '環境整理').length} 場環境整理` }, serviceItems(ctx, of((s) => s.cat === '服務' || s.cat === '環境整理'), g)),
      Object.assign({ id: 'ch3', u: '壇務處', t: '天達堂禮節辦道工作安排', src: `${new Set(rit.map((s) => s.d)).size} 場`, hint: '一場一卡，依各隊負責角色列名' }, ritualItems(ctx, rit, g)),
      Object.assign({ id: 'ch4', u: '輪值組', t: '忠恕道院輪值表', src: `${of((s) => s.cat.startsWith('忠恕')).length} 場` }, zhongshuItems(ctx, of(jz), g)),
      Object.assign({ id: 'ch5', u: '交通處', t: '天達交通隊與道院交通輪值', src: `${of((s) => s.cat === '交通').length} 場` }, trafficItems(ctx, of((s) => s.cat === '交通'), g)),
      Object.assign({ id: 'ch6', u: '廚務組／各區', t: '會館輪廚、大典前晚與協辦', src: `${of(misc).length} 場` }, miscItems(ctx, of(misc), g)),
      Object.assign({ id: 'ch7', u: '服務組', t: '天達堂服務組分組名單', src: `${srvGms.length} 組` }, groupChapterItems(ctx, g, srvGms, 'srv')),
      Object.assign({ id: 'ch8', u: '廚務組', t: '天達堂廚務組分組名單', src: `${kGms.length} 組` }, groupChapterItems(ctx, g, kGms, 'cook'))
    ];
  }

  function qrUrl() {
    return typeof location !== 'undefined' && location.origin && location.origin !== 'null' ? location.origin + location.pathname : '';
  }

  function buildA5Chapters(ctx) {
    const g = printGeo();
    const defs = chapterDefs(ctx, g);
    const basePage = Math.max(1, parseInt(CUI.a5.startPage, 10) || 48);
    const checked = defs.filter((d) => !!CUI.a5.chapters[d.id]);
    // 第一輪：先分頁（目錄的列數固定，頁碼文字不影響高度）；QR 碼改印在封底（modBackHtml），不再接在最後一章
    let cur = basePage;
    const out = defs.map((d) => {
      const isChecked = !!CUI.a5.chapters[d.id];
      if (!isChecked) return Object.assign(d, { checked: false, pgCount: 0, pRange: '不印', startP: 0, pages: [] });
      let def = d;
      if (d.isToc) def = Object.assign({}, d, { cols: [], head: null, items: modTocItems(g, checked), note: false });
      const pages = paginate(g, Object.assign({ note: CUI.a5.chNote }, def), 0);
      const startP = cur;
      cur += pages.length;
      return Object.assign(d, { checked: true, pgCount: pages.length, startP, pages, pRange: pages.length === 1 ? `${startP}` : `${startP}–${startP + pages.length - 1}` });
    });
    // 第二輪：目錄內容（實際頁碼）
    const toc = out.find((c) => c.isToc && c.checked);
    if (toc) toc.pages = toc.pages.map((pg) => ({ tail: false, items: pg.items.map((it) => Object.assign({}, it, { html: modTocHtml(ctx, it, out) })) }));
    return out;
  }

  const PRINT_CSS = `<style>
    .pg-wrap{display:block}
    .pg{position:relative;background:#fff;color:#1c2420;border:1px solid #d6ddd9;border-radius:6px;padding:12px 14px 38px;margin:0 0 14px}
    .pg-ft{position:absolute;bottom:8px;left:0;right:0;text-align:center;font-size:12px;color:#55635c}
    .pg-title{display:flex;justify-content:space-between;align-items:baseline;gap:8px;border-bottom:.5mm solid #2c6a5d;margin:0 0 2mm;padding:0 0 1mm}
    .pg-title h2,.pg-cont{margin:0;padding:0;border:0;font-size:14pt;line-height:1.25}
    .pg-cont{font-size:10pt;margin:0 0 2mm;font-weight:700}
    .pg-note{font-size:8pt;line-height:1.3;color:#55635c;margin:0 0 2mm}
    .pg table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:var(--fs);line-height:var(--lh)}
    .pg th,.pg td{border:.2mm solid #999;padding:.9mm 1.4mm;text-align:left;vertical-align:top;word-break:break-all;overflow-wrap:anywhere}
    .pg th{background:#ecefed;color:#1c2420}
    .pg tr{-webkit-print-color-adjust:exact;print-color-adjust:exact;break-inside:avoid}
    .pg .qr-box{margin-top:3mm;display:flex;gap:4mm;align-items:center;break-inside:avoid}
    .pg .qr-svg{width:24mm;height:24mm;flex:none;border:.2mm solid #999}
    @media print{
      .print-book{display:block !important;padding:0 !important;gap:0 !important}
      .pg{height:var(--h);overflow:hidden;border:0;border-radius:0;padding:0;margin:0;break-after:page;page-break-after:always}
      .pg-wrap > .pg:last-child{break-after:auto;page-break-after:auto}
      .pg-ft{bottom:0}
    }
  </style>`;


  /* ================================================================
   * v27 優化版 A4 手冊版型（CUI.a5.layout === 'modern'，預設）
   * 依 Claude Design 版型比較稿「版型 B」：頁首（手冊名＋章名）、頁緣章節色標（奇數頁在右、偶數頁在左）、
   * 外側頁碼、封面、分群目錄＋「三步驟查到自己的班」、禮節一場一卡（依負責角色）、忠恕依輪次分段、
   * 固定組別雙欄卡片、表格只留橫線並以月份分隔。紙張固定 A4，@page tdBook 邊界 0，頁內自留邊界。
   * 分頁仍用同一套 paginate（高度估算偏保守），頁碼與目錄來自同一份分頁結果。
   * ================================================================ */
  const MOD_DOT = { '廚務': '#C9822B', '服務': '#1F5C4A', '環境整理': '#3E7D62', '禮節': '#7A4E2D', '忠恕': '#2D5577', '會館輪廚': '#2D5577', '交通': '#4B6A8A' };
  const modDot = (cat) => MOD_DOT[String(cat || '').startsWith('忠恕') ? '忠恕' : cat] || '#8A8578';
  const chNo = (id) => { const m = /^ch(\d+)$/.exec(String(id || '')); return m ? +m[1] : 0; };
  const TOC_GROUPS = [
    ['班程與服務', ['ch1', 'ch2']], ['辦道與禮節', ['ch3']],
    ['道院與外部輪值', ['ch4', 'ch5', 'ch6']], ['分組名單', ['ch7', 'ch8']]
  ];
  const byDate = (a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0);
  const uniq = (arr) => [...new Set(arr.filter((x) => x != null && x !== ''))];
  const SUM_CATS = ['廚務', '服務', '洗碗', '禮節', '交通'];
  const LOC_TXT = { '道院': '忠恕道院', '會館': '忠恕會館', '德光': '萬里德光', '玉和': '玉和講堂' };
  const groupsOfCat = (ctx, cat) => ctx.BASE.groupsMeta.filter((gm) => gm.cat === cat);
  const plusTxt = (t) => String(t || '').replace(/\+/g, '＋');
  const pName = (ctx, p) => (p ? fmtPrintName(p.n, CUI.a5.twoCharSpace) : '');

  /** 該日的班程名稱：行事曆活動名 ＞ 天達堂廚務的活動名 ＞ 其他勤務的活動名 */
  function actOfDate(ctx, d) {
    const a = ((ctx.BASE.days || {})[d] || {}).act;
    if (a) return a;
    const xs = ctx.M.slots.filter((s) => !s.cancel && s.d === d);
    const k = xs.find((s) => s.cat === '廚務' && s.label && s.label !== s.cat);
    const o = xs.find((s) => s.label && !SUM_CATS.includes(s.label) && !/^(禮節辦道|天達交通隊)$/.test(s.label));
    return (k && k.label) || (o && o.label) || '';
  }
  /** 彙總表色點：明理＋心靈成長／明理班／法會·活動 */
  function actKind(act) { return /明理/.test(act) && /心靈/.test(act) ? 'h' : /明理/.test(act) ? 'm' : 'e'; }
  const ACT_DOT = { m: ['#1F5C4A', '50%'], h: ['#C9822B', '50%'], e: ['#4B6A8A', '.4mm'] };
  const dotHtml = (k) => (CUI.a5.catColor ? `<span class="dot" style="background:${ACT_DOT[k][0]};border-radius:${ACT_DOT[k][1]}"></span>` : '');

  /** 依日期勤務的名單（含負責角色、小組長排最前、排人狀態） */
  function slotNames(ctx, s) {
    const { E, M } = ctx;
    if (!s) return '';
    const twoSp = CUI.a5.twoCharSpace;
    const pids = (M.asg[s.id] ? M.asg[s.id].p : []).slice();
    const one = (pid) => fmtPrintName((M.pById[pid] || {}).n || pid, twoSp) + roleSuffix(ctx, s, pid);
    const TR = window.TDRoles, info = TR && TR.leadInfo && TR.isJzSlot && TR.isJzSlot(s) ? TR.leadInfo(s, (ctx.D().slotMeta || {})[s.id], pids) : null;
    let t;
    if (info && info.mode === 'split' && info.teamed) {
      // v31 分隊負責：依隊分段「①林國棟(小組長)、王小明　②陳秀蘭(小組長)、…」，小組長排在各隊最前
      const seg = info.teams.filter((x) => x.leads.length + x.members.length).map((x) => TR.TEAM_NO[x.no - 1] + x.leads.concat(x.members).map(one).join('、'));
      if (info.unassigned.length) seg.push('未分隊：' + info.unassigned.slice().sort((a, b) => info.leads.includes(b) - info.leads.includes(a)).map(one).join('、'));
      t = seg.join('　');
    } else {
      const parts = pids.map((pid) => ({ t: one(pid), l: info ? info.leads.includes(+pid) : false }));
      parts.sort((a, b) => ((b.l || /小組長/.test(b.t)) ? 1 : 0) - ((a.l || /小組長/.test(a.t)) ? 1 : 0));
      t = parts.map((x) => x.t).join('、');
    }
    const h = E.holdOf(s);
    return h ? `${t || ''}（${E.holdLabel(h)}）` : (t || '（待補）');
  }
  /** 固定組別的成員（組長排最前、含負責角色） */
  function groupNames(ctx, gk, opt) {
    const { E, M } = ctx;
    const pids = ((E.getState().groups || {})[gk] || []).filter((id) => M.pById[id]);
    const lead = ctx.groupLead ? ctx.groupLead(gk) : null;
    const rest = pids.filter((id) => !(lead && lead.id === +id));
    const names = rest.map((id) => pName(ctx, M.pById[id]) + (opt && opt.noRole ? '' : roleSuffix(ctx, { groupKey: gk }, id)));
    return { pids, lead, names: names.join('、') };
  }

  /** 目錄：分群標題＋每章一列＋封底＋三步驟說明；頁碼在第二輪填入 */
  function modTocItems(g, checked) {
    const items = [];
    const rowH = (t) => estLines(t, g.W - 62, g) * g.lh + 3.6;
    for (const [name, chs] of TOC_GROUPS) {
      const ds = checked.filter((d) => chs.includes(d.id));
      if (!ds.length) continue;
      items.push({ kind: 'p', h: 8.5, keepNext: true, html: `<div class="m-tocg">${name}</div>` });
      for (const d of ds) items.push({ kind: 'p', h: rowH(d.t), d });
    }
    const rest = checked.filter((d) => !d.isToc && !TOC_GROUPS.some(([, c]) => c.includes(d.id)));
    for (const d of rest) items.push({ kind: 'p', h: rowH(d.t), d });
    if (CUI.a5.qr) {
      items.push({ kind: 'p', h: 8.5, keepNext: true, html: '<div class="m-tocg">線上查詢</div>' });
      items.push({ kind: 'p', h: rowH('天達輪值表 App（個人查詢、定版後異動）'), back: true });
    }
    items.push({ kind: 'p', h: g.large ? 44 : 34, steps: true });
    return items;
  }
  function modTocHtml(ctx, it, chapters) {
    const { esc } = ctx;
    const pr = (id) => { const c = chapters.find((x) => x.id === id); return c && c.checked ? c.pRange : ''; };
    const row = (n, t, u, p) => `<div class="m-tocr"><span class="m-tocn">${esc(n)}</span><span class="m-toct">${esc(t)}</span><span class="m-tocu">${esc(u)}</span><span class="m-tocp">${esc(p)}</span></div>`;
    if (it.d) return row(String(chNo(it.d.id) || ''), it.d.t, it.d.u || '', pr(it.d.id) || '—');
    if (it.back) return row('—', '天達輪值表 App（個人查詢、定版後異動）', '人力資源處', '封底');
    if (it.steps) {
      const p = (id) => (pr(id) ? `（p.${esc(pr(id))}）` : '');
      return `<div class="m-box m-steps"><div class="m-steps-t">三步驟查到自己的班</div><div class="m-steps-g">
        <div><b>1　找組別</b><br>在第 7、8 章分組名單${p('ch7')}找到自己的服務組或廚務組。</div>
        <div><b>2　對日期</b><br>到第 1 章彙總表${p('ch1')}，看「廚務／服務」欄出現自己組別的日子。</div>
        <div><b>3　看細節</b><br>禮節角色、道院輪值、交通與協辦另有名單，見第 3–6 章。</div>
      </div></div>`;
    }
    return it.html || '';
  }

  /** 章末說明框（文字以 8.8pt 估行數） */
  function boxItem(ctx, g, html, plain) {
    const small = Object.assign({}, g, { cw: g.cw * 0.9 });
    return { kind: 'p', h: estLines(plain, g.W - 8, small) * g.lh * 0.92 + 8, html: `<div class="m-box m-small">${html}</div>` };
  }
  function tipsItem(g) {
    return {
      kind: 'p', h: g.large ? 26 : 21, html: `<div class="m-tips">
      <div class="m-box m-small"><b class="m-green">事前</b><br>向服務組長了解服務範圍及內容。</div>
      <div class="m-box m-small"><b class="m-green">服務日 7 天前</b><br>確認組員出席，回覆人資處服務組長。</div>
      <div class="m-box m-small"><b class="m-green">無法前往</b><br>於同區內自行調班，並回報受影響的小組長。</div></div>`
    };
  }

  /** 第 1 章 服務工作彙總表：天達堂一個開班／活動日一列 */
  function summaryItems(ctx, live, g) {
    const { E, esc } = ctx;
    const lunar = CUI.a5.lunar, f = g.f;
    const byD = new Map();
    for (const s of live.filter((x) => x.loc === '天達堂' && SUM_CATS.includes(x.cat)).sort(byDate)) {
      if (!byD.has(s.d)) byD.set(s.d, []);
      byD.get(s.d).push(s);
    }
    const wD = 22 * f, wL = lunar ? 21 * f : 0, wK = 14 * f, wS = 10 * f, wX = 18 * f, wJ = 14 * f, wT = 9 * f;
    const wC = Math.max(28, g.W - wD - wL - wK - wS - wX - wJ - wT);
    const cols = [wD].concat(lunar ? [wL] : [], [wC, wK, wS, wX, wJ, wT]);
    const head = ['國曆'].concat(lunar ? ['農曆'] : [], ['班程', '廚務', '服務', '洗碗', '禮節', '交通']);
    const items = [];
    if (CUI.a5.catColor) items.push({ kind: 'p', h: 6.5, html: `<div class="m-legend"><span>${dotHtml('m')}明理班</span><span>${dotHtml('h')}明理班＋心靈成長班</span><span>${dotHtml('e')}法會・活動</span></div>` });
    let prevM = '';
    for (const [d, xs] of byD) {
      const grp = (cat) => uniq(xs.filter((s) => s.cat === cat).map((s) => s.grp || s.area));
      const k = grp('廚務').join('、'), sv = grp('服務').join('、'), x = grp('洗碗').map(plusTxt).join('、'), j = grp('禮節').join('、');
      const t = xs.some((s) => s.cat === '交通' && s.groupKey === 'tr_天達交通隊') ? '●' : '';
      const act = actOfDate(ctx, d);
      const curM = d.slice(0, 7), mfirst = !!(prevM && curM !== prevM);
      prevM = curM;
      const dateTxt = `${E.fmtD(d)} ${E.WD[xs[0].wd]}`;
      const lines = Math.max(estLines(act, wC, g), estLines(k, wK, g), estLines(x, wX, g), estLines(j, wJ, g), estLines(dateTxt, wD, g));
      items.push({
        kind: 'tr', h: lines * g.lh + g.pad,
        html: `<tr${mfirst ? ' class="mfirst"' : ''}><td class="num"><b>${esc(E.fmtD(d))}</b> <span class="m-mute">${esc(E.WD[xs[0].wd])}</span></td>${lunar ? `<td class="m-mute">${esc(fmtLunar(d))}</td>` : ''}<td>${dotHtml(actKind(act))}${esc(act)}</td><td><b>${esc(k)}</b></td><td><b class="m-green">${esc(sv)}</b></td><td>${esc(x)}</td><td>${esc(j)}</td><td>${t}</td></tr>`
      });
    }
    const note1 = '廚務欄為廚務組號、服務欄為服務組字母（名單見第 7、8 章）；禮節欄為禮節隊（角色見第 3 章）；交通「●」表示天達交通隊出勤（第 5 章）。';
    const note2 = '本表只列天達堂例行開班與堂內活動；週六環境整理見第 2 章，道院輪值與協辦見第 4、6 章。';
    items.push(boxItem(ctx, g, `<b class="m-green">怎麼看</b>　${esc(note1)}<br>${esc(note2)}`, '怎麼看　' + note1 + note2));
    return { cols, head, items, n: byD.size };
  }

  /** 第 2 章 服務組工作安排：開班前一日環境整理＋當日服務同列 */
  function serviceItems(ctx, slots, g) {
    const { E, esc } = ctx;
    const f = g.f;
    const dn = (d) => Date.parse(d + 'T00:00:00Z') / 86400000;
    const srv = slots.filter((s) => s.cat === '服務'), env = slots.filter((s) => s.cat === '環境整理');
    const used = new Set();
    const rows = srv.map((s) => {
      const e = env.find((x) => !used.has(x.id) && dn(s.d) - dn(x.d) >= 1 && dn(s.d) - dn(x.d) <= 2);
      if (e) used.add(e.id);
      return { d: s.d, s, e };
    });
    for (const e of env) if (!used.has(e.id)) rows.push({ d: e.d, s: null, e });
    rows.sort(byDate);
    let cols = [23 * f, 15 * f, 20 * f, 22 * f, 20 * f, 22 * f];
    const fixedW = cols.reduce((a, b) => a + b, 0), minLast = 30;
    if (fixedW > g.W - minLast) cols = cols.map((w) => w * (g.W - minLast) / fixedW); // 大字版：等比縮窄，班程欄至少 30mm、總寬不超過版心
    cols.push(g.W - cols.reduce((a, b) => a + b, 0));
    const head = ['開班日', '週六', '環境整理', '組長', '週日服務', '組長', '班程'];
    const grpTxt = (x) => (x ? `${x.grp || ''} ${x.area || ''}`.trim() : '—');
    const leadTxt = (x) => {
      if (!x) return '';
      const ld = x.groupKey && ctx.groupLead ? ctx.groupLead(x.groupKey) : null, h = E.holdOf(x);
      return (ld ? pName(ctx, ld) : '—') + (h ? `（${E.holdLabel(h)}）` : '');
    };
    let prevM = '';
    const items = rows.map((r) => {
      const d = r.s ? r.s.d : r.e.d;
      const curM = d.slice(0, 7), mfirst = !!(prevM && curM !== prevM);
      prevM = curM;
      const act = r.s ? actOfDate(ctx, r.s.d) : '';
      const lines = Math.max(estLines(act, cols[6], g), estLines(leadTxt(r.e), cols[3], g), estLines(leadTxt(r.s), cols[5], g), 1);
      const wd = (x) => (x ? E.WD[x.wd] : '');
      return {
        kind: 'tr', h: lines * g.lh + g.pad,
        html: `<tr${mfirst ? ' class="mfirst"' : ''}><td class="num"><b>${esc(E.fmtD(d))}</b> <span class="m-mute">${esc(r.s ? wd(r.s) : wd(r.e))}</span></td><td class="m-sat m-mute">${r.e ? esc(E.fmtD(r.e.d)) : '—'}</td><td class="m-sat"><b class="m-green">${esc(r.e ? r.e.grp || '' : '')}</b> ${esc(r.e ? r.e.area || '' : '')}</td><td class="m-sat">${esc(leadTxt(r.e))}</td><td>${r.s ? `<b class="m-green">${esc(r.s.grp || '')}</b> ${esc(r.s.area || '')}` : '—'}</td><td>${esc(leadTxt(r.s))}</td><td class="m-mute">${esc(act)}</td></tr>`
      };
    });
    void grpTxt;
    items.push(tipsItem(g));
    return { cols, head, items };
  }

  /** 第 3 章 禮節辦道：一場一卡（同日多隊合併），右欄依負責角色分格 */
  function ritualItems(ctx, slots, g) {
    const { E, M, esc } = ctx;
    const TR = window.TDRoles;
    const rlist = TR && TR.GROUP_ROLES && TR.GROUP_ROLES['禮節'] ? TR.GROUP_ROLES['禮節'].list : [];
    const order0 = rlist.map((x) => x[0]);
    const subIdx = (base, sub) => { const r = rlist.find((x) => x[0] === base); const i = r && r[1] ? r[1].indexOf(sub) : -1; return i < 0 ? 99 : i; };
    const SPAN2 = new Set(['請壇禮', '辦道禮', '燒香禮']);
    const lunar = CUI.a5.lunar;
    const rightW = g.W - 26 - 5, colW = (rightW - 9) / 4, LBL = 3.6;
    const small = Object.assign({}, g, { cw: 2.9 });
    const byD = new Map();
    for (const s of slots) { if (!byD.has(s.d)) byD.set(s.d, []); byD.get(s.d).push(s); }
    const items = [];
    for (const [d, ss] of byD) {
      const gks = uniq(ss.map((s) => s.groupKey));
      const gms = gks.map((gk) => gmOf(ctx, gk)).filter(Boolean);
      const team = ss.every((s) => /^基新/.test(s.grp || '')) ? `基新隊（${uniq(ss.map((s) => s.area)).join('＋')}）`
        : gms.length ? gms.map((x) => x.name).join('＋') : uniq(ss.map((s) => `${s.area || ''} ${s.grp || ''}`.trim())).join('＋');
      const leads = uniq(gks.map((gk) => (ctx.groupLead ? ctx.groupLead(gk) : null)).filter(Boolean).map((p) => pName(ctx, p)));
      const leadIds = new Set(gks.map((gk) => (ctx.groupLead ? ctx.groupLead(gk) : null)).filter(Boolean).map((p) => p.id));
      const buckets = {}, others = [], seen = new Set();
      for (const gk of gks) {
        const pids = ((E.getState().groups || {})[gk] || []).filter((id) => M.pById[id]);
        const roles = TR ? TR.rolesFromMeta((ctx.D().groupMeta || {})[gk] || {}, pids) : {};
        for (const pid of pids) {
          if (seen.has(+pid)) continue;
          seen.add(+pid);
          const nm = pName(ctx, M.pById[pid]);
          const rs = TR ? TR.splitRoles(roles[+pid] || '') : [];
          if (!rs.length) { if (!leadIds.has(+pid)) others.push(nm); continue; }
          for (const r of rs) {
            const base = TR.roleBase(r), sub = (/\((.*)\)$/.exec(r) || [])[1] || '';
            (buckets[base] = buckets[base] || []).push({ n: nm, sub });
          }
        }
      }
      for (const s of ss.filter((x) => !x.groupKey)) for (const pid of (M.asg[s.id] ? M.asg[s.id].p : [])) if (!seen.has(+pid)) { seen.add(+pid); others.push(pName(ctx, M.pById[pid]) || String(pid)); }
      const cells = [];
      for (const b of order0.concat(Object.keys(buckets).filter((x) => !order0.includes(x)))) {
        if (!buckets[b]) continue;
        const wide = b === '獻供人員';
        buckets[b].sort((x, y) => subIdx(b, x.sub) - subIdx(b, y.sub));
        const txt = buckets[b].map((x) => (x.sub ? (wide ? `${x.sub} ${x.n}` : `${x.n}(${x.sub})`) : x.n)).join(wide ? ' · ' : '、');
        cells.push({ b: b === '填表/掛號' ? '填表／掛號' : b === '獻供人員' ? '獻供' : b, txt, span: wide ? 4 : SPAN2.has(b) && buckets[b].length > 1 ? 2 : 1 });
      }
      if (others.length) cells.push({ b: Object.keys(buckets).length ? '組員' : '組員（尚未設定負責角色）', txt: others.join('、'), span: 4 });
      const holds = uniq(ss.map((s) => E.holdOf(s)).filter(Boolean).map((h) => E.holdLabel(h)));
      if (holds.length) cells.push({ b: '排人狀態', txt: holds.join('、'), span: 4 });
      if (!cells.length) cells.push({ b: '名單', txt: '（尚未設定組員）', span: 4 });
      let rowsH = 0, used = 0, rowMax = 0;
      for (const c of cells) {
        if (used + c.span > 4) { rowsH += rowMax + 1.5; used = 0; rowMax = 0; }
        rowMax = Math.max(rowMax, LBL + estLines(c.txt, colW * c.span + 3 * (c.span - 1), g) * g.lh);
        used += c.span;
      }
      rowsH += rowMax;
      const act = actOfDate(ctx, d);
      const sub = `${E.WD[ss[0].wd]}${lunar ? ' · ' + fmtLunar(d) : ''}`;
      const leftH = 8 + 4 + estLines(team, 21, small) * 4.6 + (leads.length ? 8.5 : 0) + (act ? estLines(act, 21, small) * 3.5 + 1.5 : 0) + 4;
      items.push({
        kind: 'p', h: Math.max(leftH, rowsH * (g.large ? 1.12 : 1.06) + 5) + 3.5,
        html: `<div class="m-card"><div class="m-card-l"><div class="m-card-d">${esc(E.fmtD(d))}</div><div class="m-card-w">${esc(sub)}</div><div class="m-card-a">${esc(team)}</div>${leads.length ? `<div class="m-card-k">組長</div><div class="m-card-n">${esc(leads.join('、'))}</div>` : ''}${act ? `<div class="m-card-e">${esc(act)}</div>` : ''}</div><div class="m-card-r">${cells.map((c) => `<div style="grid-column:span ${c.span}"><div class="m-lb">${esc(c.b)}</div><div>${esc(c.txt)}</div></div>`).join('')}</div></div>`
      });
    }
    return { cols: [], head: null, items };
  }

  /** 第 4 章 忠恕道院：依日期分輪（相隔超過 3 天換一輪）；週末一張卡、平日一列；章末每日最少人數 */
  function zhongshuItems(ctx, slots, g) {
    const { E, esc } = ctx;
    const lunar = CUI.a5.lunar, f = g.f;
    const rounds = [];
    let cur = null, last = 0;
    for (const s of slots) {
      const t = Date.parse(s.d + 'T00:00:00Z');
      if (!cur || t - last > 3 * 86400000) { cur = []; rounds.push(cur); }
      cur.push(s); last = t;
    }
    const wDate = 19 * f, wLun = lunar ? 19 * f : 0, wArea = 14 * f, wK = 16 * f;
    const wNames = g.W - wDate - wLun - wArea - wK - 6;
    const items = [];
    rounds.forEach((rs, i) => {
      const a = rs[0], b = rs[rs.length - 1];
      const rng = a.d === b.d ? `${E.fmtD(a.d)}（${E.WD[a.wd]}）` : `${E.fmtD(a.d)}（${E.WD[a.wd]}）– ${E.fmtD(b.d)}（${E.WD[b.wd]}）`;
      const lun = lunar ? (a.d === b.d ? `農曆 ${fmtLunar(a.d)}` : `農曆 ${fmtLunar(a.d)}–${fmtLunar(b.d)}`) : '';
      items.push({ kind: 'p', h: 10, keepNext: true, html: `<div class="m-round m-round-u"><b>第 ${i + 1} 輪</b><span>${esc(rng)}</span><span class="m-mute">${esc(lun)}</span></div>` });
      const byD = new Map();
      for (const s of rs) { if (!byD.has(s.d)) byD.set(s.d, []); byD.get(s.d).push(s); }
      for (const [d, ss] of byD) {
        const zs = ss.filter((s) => s.cat.startsWith('忠恕'));
        const k = uniq(ss.filter((s) => s.cat === '廚務').map((s) => s.grp || s.area)).join('、');
        const list = zs.length ? zs : [null];
        list.forEach((z, zi) => {
          const kk = zi === 0 ? k : '';
          const names = z ? slotNames(ctx, z) : '';
          const area = z ? (z.area || '') : '';
          const wd = E.WD[(z || ss[0]).wd];
          const weekend = z && (z.cat !== '忠恕平日');
          // v31 小組長：分隊「①林國棟 ②陳秀蘭」、共同「林國棟、陳秀蘭」
          const TRz = window.TDRoles, zInfo = z && TRz && TRz.leadInfo ? TRz.leadInfo(z, (ctx.D().slotMeta || {})[z.id], (ctx.M.asg[z.id] || { p: [] }).p) : null;
          const zLead = zInfo ? TRz.leadText(zInfo, (id) => pName(ctx, ctx.M.pById[id]) || String(id)) : '';
          if (weekend) {
            items.push({
              kind: 'p', h: 7 + estLines(names, g.W - 6, g) * g.lh + 5,
              html: `<div class="m-zcard"><div class="m-zh"><b>${esc(E.fmtD(d))} ${esc(wd)}</b><b>${esc(area)}</b><span class="m-mute">${esc(z.label || z.cat)}</span>${zLead ? `<span class="m-mute">小組長 <b class="m-ink">${esc(zLead)}</b></span>` : ''}<span style="flex:1"></span>${kk ? `<span class="m-mute">廚 <b class="m-ink">${esc(kk)}</b></span>` : ''}</div><div class="m-zb">${esc(names)}</div></div>`
            });
          } else {
            items.push({
              kind: 'p', h: estLines(names || '—', wNames, g) * g.lh + 2.8,
              html: `<div class="m-zrow"><span style="width:${wDate}mm"><b>${esc(E.fmtD(d))}</b> <span class="m-mute">${esc(wd)}</span></span>${lunar ? `<span class="m-mute" style="width:${wLun}mm">${esc(fmtLunar(d))}</span>` : ''}<span style="width:${wArea}mm"><b>${esc(area)}</b></span><span class="m-zn">${esc(names || (z ? '' : '（僅廚務）'))}</span><span class="m-mute" style="width:${wK}mm;text-align:right">${kk ? `廚 <b class="m-ink">${esc(kk)}</b>` : ''}</span></div>`
            });
          }
        });
      }
    });
    items.push({
      kind: 'p', h: g.large ? 50 : 40, html: `<div class="m-mintbl"><div class="m-mint-t">每日最少人數（請小組長事先分配每人工作）</div>
      <table><thead><tr><th></th><th>服務台*</th><th>導覽*</th><th>佛堂</th><th>寶塔</th><th>廁所</th><th>外圍</th><th>接駁</th><th>廚房</th><th>合計</th></tr></thead>
      <tbody><tr><td>週一～五</td><td>1</td><td>–</td><td>1</td><td>–</td><td>3</td><td>–</td><td>–</td><td>3</td><td><b>8</b></td></tr>
      <tr><td>週六</td><td>1</td><td>1</td><td>4</td><td>4</td><td>3</td><td>8</td><td>1</td><td>5</td><td><b>30</b></td></tr>
      <tr><td>週日</td><td>2</td><td>1</td><td>4</td><td>4</td><td>–</td><td>–</td><td>1</td><td>5</td><td><b>16</b></td></tr></tbody></table>
      <div class="m-small m-mute">* 穿制服；其餘為清潔工作，可穿方便工作的服裝。臨時無法服務請與同區道親調班，並回報小組長。輪值日 7 天前確認組員出席。</div></div>`
    });
    return { cols: [], head: null, items };
  }

  /** 第 5 章 交通：天達交通隊（班底一次＋出勤日）；道院交通與其他交通（每場名單） */
  function trafficItems(ctx, slots, g) {
    const { E, esc } = ctx;
    const td = slots.filter((s) => s.groupKey === 'tr_天達交通隊'), other = slots.filter((s) => s.groupKey !== 'tr_天達交通隊');
    const items = [];
    if (td.length) {
      items.push({ kind: 'p', h: 10, keepNext: true, html: `<div class="m-round m-round-u"><b>天達交通隊</b><span class="m-mute">天達堂開班日 · 全年 ${td.length} 次</span></div>` });
      const gn = groupNames(ctx, 'tr_天達交通隊');
      const roster = `${gn.lead ? `組長 ${pName(ctx, gn.lead)}、` : ''}${gn.names}`;
      items.push({ kind: 'p', h: estLines('固定班底 ' + roster, g.W - 6, g) * g.lh + 6, keepNext: true, html: `<div class="m-zcard"><b class="m-green">固定班底 ${gn.pids.length} 人</b>　${esc(roster || '（尚未設定組員）')}</div>` });
      for (let i = 0; i < td.length; i += 5) {
        const row = td.slice(i, i + 5);
        items.push({ kind: 'p', h: g.large ? 14 : 12, html: `<div class="m-chips">${row.map((s) => { const h = E.holdOf(s); return `<div class="m-chip"><b>${esc(E.fmtD(s.d))}</b> <span class="m-mute">${esc(E.WD[s.wd])}</span><div class="m-chip-a">${esc(h ? E.holdLabel(h) : actOfDate(ctx, s.d))}</div></div>`; }).join('')}</div>` });
      }
      items.push({ kind: 'p', h: 7, html: '<div class="m-small m-mute">當日缺額由同隊互相調班；定版後的請假與代班請走輪值表 App。</div>' });
    }
    if (other.length) {
      const wNames = g.W - 22 - 50 - 4;
      items.push({ kind: 'p', h: 12, keepNext: true, html: `<div class="m-round m-round-u" style="padding-top:5mm"><b>道院與其他交通</b><span class="m-mute">全年 ${other.length} 次</span></div>` });
      for (const s of other) {
        let names;
        if (s.groupKey) { const gn = groupNames(ctx, s.groupKey); names = gn.pids.length ? `${gn.lead ? pName(ctx, gn.lead) + '(組長)、' : ''}${gn.names}` : '（名單待補）'; const h = E.holdOf(s); if (h) names += `（${E.holdLabel(h)}）`; }
        else names = slotNames(ctx, s);
        items.push({
          kind: 'p', h: estLines(names, wNames, g) * g.lh + 2.8,
          html: `<div class="m-zrow"><span style="width:22mm"><b>${esc(E.fmtD(s.d))}</b> <span class="m-mute">${esc(E.WD[s.wd])}</span></span><span style="width:50mm">${esc(s.label || s.grp || '')}</span><span class="m-zn">${esc(names)}</span></div>`
        });
      }
    }
    return { cols: [], head: null, items };
  }

  /** 第 6 章 會館輪廚、大典前晚、協辦（與其他未歸章的勤務）：同日同項目的多區合併一列 */
  function miscItems(ctx, slots, g) {
    const { E, esc } = ctx;
    const f = g.f;
    const cols = [24 * f, 0, 22 * f, 46 * f];
    cols[1] = Math.max(30, g.W - cols[0] - cols[2] - cols[3]);
    const head = ['日期', '項目', '地點', '負責'];
    const SECS = [['會館輪廚', '忠恕會館輪廚'], ['大典前晚', '大典前晚'], ['協辦', '跨單位協辦']];
    const items = [];
    const secOf = (s) => (SECS.some(([c]) => c === s.cat) ? s.cat : '其他');
    for (const [cat, name] of SECS.concat([['其他', '其他勤務']])) {
      const ss = slots.filter((s) => secOf(s) === cat);
      if (!ss.length) continue;
      const rows = new Map();
      for (const s of ss) { const key = `${s.d}|${s.label || s.cat}`; if (!rows.has(key)) rows.set(key, []); rows.get(key).push(s); }
      items.push({ kind: 'p', h: items.length ? 12 : 9, keepNext: true, html: `<div class="m-round"${items.length ? ' style="padding-top:5mm"' : ''}><b>${esc(name)}</b><span class="m-mute">${rows.size} 場</span></div>` });
      for (const xs of rows.values()) {
        const s = xs[0];
        const resp = xs.map((x) => {
          if (x.groupKey) { const ld = ctx.groupLead ? ctx.groupLead(x.groupKey) : null; const gm = gmOf(ctx, x.groupKey); return `${gm ? gm.name : (x.grp || x.area)}${ld ? `（${E.isCookSlot(x) ? '主廚' : '組長'} ${pName(ctx, ld)}）` : ''}`; }
          return x.area || '';
        });
        const respTxt = uniq(resp).map(plusTxt).join('＋') + (xs.some((x) => E.holdOf(x)) ? `（${uniq(xs.map((x) => E.holdOf(x)).filter(Boolean).map((h) => E.holdLabel(h))).join('、')}）` : '');
        const item = s.label || s.cat, loc = LOC_TXT[s.loc] || s.loc || '';
        const lines = Math.max(estLines(item, cols[1], g), estLines(respTxt, cols[3], g), 1);
        items.push({ kind: 'tr', h: lines * g.lh + g.pad, html: `<tr><td class="num"><b>${esc(E.fmtD(s.d))}</b> <span class="m-mute">${esc(E.WD[s.wd])}</span></td><td>${esc(item)}</td><td>${esc(loc)}</td><td><b>${esc(respTxt)}</b></td></tr>` });
      }
    }
    if (items.length) items.push({ kind: 'p', h: 8, html: '<div class="m-small m-mute" style="padding-top:2mm">負責區請於 7 天前確認人力；名單由各區自行安排。</div>' });
    return { cols, head, items };
  }

  /** 第 7、8 章 分組名單：兩張卡一列（組別徽章、組長／主廚、人數、全年次數） */
  function groupChapterItems(ctx, g, gms, kind) {
    const { M, esc } = ctx;
    const live = M.slots.filter((s) => !s.cancel);
    const cardW = (g.W - 4) / 2, textW = cardW - 5 - 14;
    const cook = kind === 'cook';
    const cards = gms.map((gm) => {
      const gn = groupNames(ctx, gm.id);
      const mine = live.filter((s) => s.groupKey === gm.id);
      const badge = String(gm.id).split('_').slice(1).join('_') || gm.short || gm.name;
      const yhCnt = mine.filter((s) => s.loc === '玉和講堂').length;
      const cnt = cook
        ? `天達堂 ${mine.filter((s) => s.loc === '天達堂').length}${yhCnt ? ` · 玉和講堂 ${yhCnt}` : ''} · 道院 ${mine.filter((s) => s.loc === '道院').length} · 會館 ${mine.filter((s) => s.loc === '會館').length}`
        : `全年 ${mine.length} 次`;
      const names = gn.names || '—';
      return {
        h: 6 + estLines(names, textW, g) * g.lh + 4 + (cook ? 4 : 0),
        html: `<div class="m-gcard m-gc2"><div class="m-badge${cook ? ' cook' : ''}${badge.length > 1 ? ' sm' : ''}">${esc(badge)}</div><div class="m-gcb"><div class="m-gh"><b>${esc(gm.name)}</b>${gn.lead ? `<span class="m-mute">${cook ? '主廚' : '組長'}</span><b class="${cook ? 'm-brown' : 'm-green'}">${esc(pName(ctx, gn.lead))}</b>` : ''}<span style="flex:1"></span><span class="m-mute">${gn.pids.length} 人${cook ? '' : ' · ' + esc(cnt)}</span></div><div class="m-gb">${esc(names)}</div>${cook ? `<div class="m-small m-mute">全年　${esc(cnt)}</div>` : ''}</div></div>`
      };
    });
    const items = [];
    for (let i = 0; i < cards.length; i += 2) {
      const pair = cards.slice(i, i + 2);
      items.push({ kind: 'p', h: Math.max(...pair.map((c) => c.h)) + 3, html: `<div class="m-gpair">${pair.map((c) => c.html).join('')}</div>` });
    }
    if (cook) {
      const t = '主廚請於服務日 7 天前確認組員出席；無法前往請於同區內調班，並回報主廚。機動組支援法會與聯合活動，成員可與各組重疊。';
      items.push(boxItem(ctx, g, `<b class="m-brown">備註</b>　${esc(t)}`, '備註　' + t));
    } else items.push(tipsItem(g));
    return { cols: [], head: null, items };
  }

  function modCoverHtml(ctx, chapters) {
    const { esc } = ctx;
    const pub = (ctx.D().meta || {}).published;
    const c1 = chapters.find((c) => c.id === 'ch1');
    const stats = [
      [chapters.filter((c) => c.checked && chNo(c.id)).length, '章節'],
      [c1 ? c1.n : 0, '開班與活動日'],
      [groupsOfCat(ctx, '服務').length, '服務組'],
      [groupsOfCat(ctx, '廚務').length, '廚務組']
    ];
    return `<div class="pg m m-cover" data-page="cover"><div class="m-cv-in">
      <div class="m-cv-k">基礎忠恕 · 瑞周天達堂</div><div class="m-cv-bar"></div>
      <div class="m-cv-y">中華民國一一六年度</div><div class="m-cv-t">服務手冊</div><div class="m-cv-s">歲次丁未</div>
      <img class="m-cv-img" src="./icons/emblem.png" alt="道場徽記">
      <div style="flex:1"></div>
      <div class="m-cv-stats">${stats.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('')}</div>
      <div class="m-cv-d">${esc(CUI.a5.printDate)} 印行 · ${esc(pub ? pub.version : ctx.draftVer())}</div>
    </div></div>`;
  }

  /** v28 封底：線上查詢（個人班表、定版後異動、請假代班）＋ QR 碼；不編頁碼 */
  function modBackHtml(ctx) {
    const { esc } = ctx;
    const url = qrUrl();
    const pub = (ctx.D().meta || {}).published;
    const chk = url ? QRGen.check(url) : { ok: false, bytes: 0, max: 0 };
    const qr = !url ? '<div class="m-bk-qr m-bk-none">QR 碼<br>（線上版才會產生）</div>'
      : chk.ok ? `<div class="m-bk-qr">${QRGen.toSvg(url, 132, '天達輪值表線上查詢 QR 碼')}</div>`
        : `<div class="m-bk-qr m-bk-none" role="alert">網址過長（${chk.bytes} 位元組，上限 ${chk.max}），無法產生 QR 碼</div>`;
    return `<div class="pg m m-cover m-back" data-page="back"><div class="m-cv-in m-bk-in">
      <div class="m-cv-k" style="letter-spacing:1.4mm">人力資源處 · 線上查詢</div>
      <div class="m-bk-t">手冊印的是定版，<br>最新異動請線上查</div>
      <div class="m-bk-p">定版後的請假、代班與調班，只更新在天達輪值表 App，不再另印夾頁。掃描右下 QR 碼即可查詢。</div>
      <div class="m-bk-g">
        <div><b>我的班表</b><span>輸入姓名，列出自己全年每一場服務與全年次數。</span></div>
        <div><b>定版後異動</b><span>哪一場換了人、改了日期，一覽異動紀錄。</span></div>
        <div><b>請假與代班</b><span>14 天出勤確認、請假找代班，由小組長與調度台處理。</span></div>
      </div>
      <div style="flex:1"></div>
      <div class="m-bk-f"><div><div class="m-bk-app">天達輪值表 App</div><div class="m-bk-url">${esc(url || '')}</div><div class="m-bk-d">基礎忠恕 · 瑞周天達堂 · ${esc(CUI.a5.printDate)} 印行 · ${esc(pub ? pub.version : ctx.draftVer())}</div></div>${qr}</div>
    </div></div>`;
  }

  function renderModernPages(ctx, g, def, pages, startNo) {
    const { esc } = ctx;
    const n = chNo(def.id);
    const pub = (ctx.D().meta || {}).published;
    const ver = pub ? pub.version : ctx.draftVer();
    const runR = n ? `第 ${n} 章 · ${def.t}` : def.t;
    return pages.map((pg, i) => {
      const no = startNo + i;
      let body = '', run = [];
      const flush = () => {
        if (!run.length) return;
        const th = def.head ? `<thead><tr>${def.head.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead>` : '';
        body += `<table><colgroup>${def.cols.map((w) => `<col style="width:${w}mm">`).join('')}</colgroup>${th}<tbody>${run.join('')}</tbody></table>`;
        run = [];
      };
      for (const it of pg.items) { if (it.kind === 'tr') run.push(it.html); else { flush(); body += it.html; } }
      flush();
      if (!def.items.length && i === 0 && def.emptyMsg) body = `<div class="m-mute">${esc(def.emptyMsg)}</div>`;
      const head = i === 0
        ? `<div class="m-title"><div class="m-eyebrow">${n ? `第 ${n} 章 · ` : ''}${esc(def.u || '')}</div><h2>${esc(def.t)}</h2>${CUI.a5.chNote && def.note !== false ? `<div class="m-note">資料來源：${esc(def.src || '')}　·　印行：${esc(CUI.a5.printDate)}${def.hint ? `　·　${esc(def.hint)}` : ''}</div>` : ''}</div>`
        : `<div class="m-cont">${esc(def.t)}（續）</div>`;
      const odd = no % 2 === 1;
      const tab = n ? `<div class="m-tab" style="top:${26 + (n - 1) * 24}mm;${odd ? 'right:0' : 'left:0'}">${n}</div>` : '';
      return `<div class="pg m" data-page="${no}" data-ch="${esc(def.id)}"><div class="m-run"><span>瑞周天達堂 · 116 年服務手冊</span><span>${esc(runR)}</span></div><div class="pg-body">${head}${body}</div><div class="m-ft ${odd ? 'odd' : 'even'}"><span class="m-no">${no}</span><span>${esc(CUI.a5.printDate)} · ${esc(ver)}</span></div>${tab}</div>`;
    }).join('');
  }

  const MOD_CSS = `<style>
    .print-modern .pg-wrap{overflow-x:auto;padding:4px 0}
    .print-modern .pg.m{position:relative;box-sizing:border-box;width:210mm;height:296.7mm;padding:12mm 18mm 10mm;margin:0 auto 14px;border:1px solid #d6ddd9;border-radius:4px;background:#fff;color:#1c1c1c;font-family:"Noto Sans TC","PingFang TC","Heiti TC","Microsoft JhengHei",sans-serif;overflow:hidden;display:flex;flex-direction:column;font-size:10pt;line-height:1.45}
    .pg.m .m-run{display:flex;justify-content:space-between;gap:6mm;font-size:8.5pt;line-height:4mm;color:#5A5A5A;border-bottom:.25mm solid #CFC8B8;padding-bottom:1.5mm;margin-bottom:3.5mm;flex:none;white-space:nowrap;overflow:hidden}
    .pg.m .pg-body{flex:1 1 auto;min-height:0;overflow:hidden}
    .pg.m .m-ft{display:flex;justify-content:space-between;align-items:center;font-size:8pt;color:#5A5A5A;height:5mm;margin-top:2mm;flex:none}
    .pg.m .m-ft.odd{flex-direction:row-reverse}
    .pg.m .m-no{font-weight:700;font-size:10pt;color:#1c1c1c}
    .pg.m .m-tab{position:absolute;width:6mm;height:20mm;background:#1F5C4A;color:#fff;font-weight:700;font-size:9pt;display:flex;align-items:center;justify-content:center}
    .pg.m,.pg.m *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .pg.m .m-title{margin:0 0 3mm}
    .pg.m .m-eyebrow{font-size:8.5pt;font-weight:700;color:#1F5C4A;letter-spacing:.3mm}
    .pg.m .m-title h2{font-family:"Noto Serif TC","Songti TC","PMingLiU",serif;font-size:19pt;font-weight:900;margin:.5mm 0 0;line-height:1.25;border:0;padding:0}
    .pg.m .m-note{font-size:8.5pt;color:#5A5A5A;margin-top:1mm}
    .pg.m .m-cont{font-size:10pt;font-weight:700;color:#1F5C4A;margin:0 0 2mm}
    .pg.m .m-mute{color:#5A5A5A}
    .pg.m .m-green{color:#1F5C4A}
    .pg.m table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:var(--fs);line-height:var(--lh)}
    .pg.m th{font-size:.92em;color:#1F5C4A;text-align:left;font-weight:700;padding:.8mm 1.2mm;border:0;border-bottom:.4mm solid #1F5C4A;background:none}
    .pg.m td{padding:.9mm 1.2mm;border:0;border-bottom:.2mm solid #DDD6C6;vertical-align:top;word-break:break-all;overflow-wrap:anywhere;background:none}
    .pg.m tr{break-inside:avoid}
    .pg.m td.col-area{white-space:normal !important}
    .pg.m tr.mfirst td{border-top:.45mm solid #9DB8AC}
    .pg.m .dot{display:inline-block;width:2.2mm;height:2.2mm;border-radius:50%;margin-right:1.2mm;vertical-align:.1mm}
    .pg.m .m-box{background:#EAF2EE;padding:3mm 4mm}
    .pg.m .m-tocg{font-size:8.5pt;font-weight:700;color:#1F5C4A;letter-spacing:.6mm;border-bottom:.4mm solid #1F5C4A;padding:2.6mm 0 .8mm}
    .pg.m .m-tocr{display:flex;align-items:baseline;gap:3mm;padding:1.4mm 0;border-bottom:.2mm solid #E4DED1;font-size:var(--fs);line-height:var(--lh)}
    .pg.m .m-tocn{width:7mm;flex:none;font-family:"Noto Serif TC","Songti TC",serif;font-size:13pt;font-weight:700;color:#1F5C4A}
    .pg.m .m-toct{flex:1;min-width:0;font-weight:700}
    .pg.m .m-tocu{font-size:8.5pt;color:#5A5A5A;white-space:nowrap}
    .pg.m .m-tocp{width:16mm;flex:none;text-align:right;font-weight:700}
    .pg.m .m-steps{margin-top:4mm}
    .pg.m .m-steps-t{font-size:10pt;font-weight:700;color:#1F5C4A;margin-bottom:1.5mm}
    .pg.m .m-steps-g{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4mm;font-size:8.8pt;line-height:1.5}
    .pg.m .m-card{display:flex;border:.25mm solid #E0D9CA;margin-bottom:3mm}
    .pg.m .m-card-l{width:26mm;flex:none;background:#EAF2EE;padding:2mm 2.5mm;box-sizing:border-box;line-height:1.35}
    .pg.m .m-card-d{font-family:"Noto Serif TC","Songti TC",serif;font-size:17pt;font-weight:900;color:#1F5C4A;line-height:1.1}
    .pg.m .m-card-w{font-size:7.8pt;color:#3A3A3A;line-height:1.35}
    .pg.m .m-card-a{font-size:10.5pt;font-weight:700;margin-top:1.5mm}
    .pg.m .m-card-k{font-size:7.5pt;color:#5A5A5A;margin-top:1.2mm}
    .pg.m .m-card-n{font-size:9.5pt;font-weight:700}
    .pg.m .m-card-r{flex:1;min-width:0;padding:2mm 2.5mm;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1.5mm 3mm;font-size:var(--fs);line-height:var(--lh);align-content:start;word-break:break-all}
    .pg.m .m-lb{font-size:7.5pt;font-weight:700;color:#1F5C4A;line-height:3.6mm}
    .pg.m .m-round{display:flex;gap:3mm;align-items:baseline;font-size:10.5pt;color:#1F5C4A;padding:3mm 0 1mm}
    .pg.m .m-gpair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 4mm;margin-bottom:3mm}
    .pg.m .m-gcard{border:.25mm solid #E0D9CA;padding:2mm 2.5mm}
    .pg.m .m-gh{display:flex;gap:2mm;align-items:baseline;font-size:9.5pt;line-height:5.5mm}
    .pg.m .m-gb{font-size:var(--fs);line-height:var(--lh);word-break:break-all}
    .pg.m .qr-box{margin-top:4mm;display:flex;gap:4mm;align-items:center}
    .pg.m .qr-svg{width:24mm;height:24mm;flex:none;background:#fff}
    .pg.m-cover{padding:14mm !important}
    .pg.m-cover .m-cv-in{height:100%;box-sizing:border-box;border:.4mm solid #1F5C4A;display:flex;flex-direction:column;align-items:center;padding:24mm 14mm 12mm;text-align:center}
    .pg.m-cover .m-cv-k{font-size:11pt;letter-spacing:2mm;color:#1F5C4A;font-weight:700}
    .pg.m-cover .m-cv-bar{width:13mm;height:.6mm;background:#1F5C4A;margin:6mm 0 10mm}
    .pg.m-cover .m-cv-y{font-family:"Noto Serif TC","Songti TC",serif;font-size:20pt;font-weight:700;letter-spacing:1.5mm;color:#3A3A3A}
    .pg.m-cover .m-cv-t{font-family:"Noto Serif TC","Songti TC",serif;font-size:58pt;font-weight:900;letter-spacing:4mm;line-height:1.25;margin-top:2mm}
    .pg.m-cover .m-cv-s{font-family:"Noto Serif TC","Songti TC",serif;font-size:16pt;letter-spacing:3mm;color:#555;margin-top:2mm}
    .pg.m-cover .m-cv-img{width:50mm;height:auto;margin-top:16mm}
    .pg.m-cover .m-cv-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));width:100%;border-top:.25mm solid #CFC8B8;border-bottom:.25mm solid #CFC8B8;padding:4mm 0}
    .pg.m-cover .m-cv-stats div{display:flex;flex-direction:column;gap:.5mm}
    .pg.m-cover .m-cv-stats div+div{border-left:.25mm solid #CFC8B8}
    .pg.m-cover .m-cv-stats b{font-size:18pt;color:#1F5C4A}
    .pg.m-cover .m-cv-stats span{font-size:9pt;color:#555}
    .pg.m-cover .m-cv-d{font-size:10pt;letter-spacing:.6mm;color:#555;margin-top:6mm}
    .pg.m .m-small{font-size:8.8pt;line-height:1.55}
    .pg.m .m-ink{color:#1c1c1c}
    .pg.m .m-brown{color:#8A4B12}
    .pg.m .m-legend{display:flex;justify-content:flex-end;gap:4mm;font-size:8.5pt;color:#3A3A3A;margin:0 0 1.5mm}
    .pg.m td.m-sat{background:#F1F5F2}
    .pg.m .m-tips{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3mm;margin-top:4mm}
    .pg.m .m-card-e{font-size:7.8pt;color:#3A3A3A;margin-top:1.5mm;line-height:1.35}
    .pg.m .m-round-u{border-bottom:.4mm solid #1F5C4A;padding-bottom:.8mm;margin-bottom:1mm}
    .pg.m .m-zcard{border:.25mm solid #E0D9CA;padding:2mm 2.5mm;margin:1.5mm 0;font-size:var(--fs);line-height:var(--lh)}
    .pg.m .m-zh{display:flex;gap:3mm;align-items:baseline}
    .pg.m .m-zb{margin-top:1mm;word-break:break-all}
    .pg.m .m-zrow{display:flex;gap:1.5mm;align-items:baseline;padding:.9mm 0;border-bottom:.2mm solid #E4DED1;font-size:var(--fs);line-height:var(--lh)}
    .pg.m .m-zrow > span{flex:none}
    .pg.m .m-zrow > .m-zn{flex:1 1 auto;min-width:0;word-break:break-all}
    .pg.m .m-mintbl{margin-top:4mm}
    .pg.m .m-mint-t{font-size:9pt;font-weight:700;color:#1F5C4A;margin-bottom:1mm}
    .pg.m .m-mintbl table{font-size:8.8pt;line-height:4.4mm}
    .pg.m .m-mintbl th,.pg.m .m-mintbl td{border:.2mm solid #D6CFBF;text-align:center;padding:.6mm .8mm}
    .pg.m .m-mintbl th{background:#EAF2EE}
    .pg.m .m-chips{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:1.5mm;margin-top:1.5mm}
    .pg.m .m-chip{border:.25mm solid #E0D9CA;padding:1mm 1.6mm;font-size:var(--fs);line-height:1.3;overflow:hidden}
    .pg.m .m-chip-a{font-size:7.8pt;color:#5A5A5A;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .pg.m .m-gc2{display:flex;gap:2.5mm}
    .pg.m .m-gcb{flex:1;min-width:0}
    .pg.m .m-badge{width:11mm;height:11mm;flex:none;background:#1F5C4A;color:#fff;display:flex;align-items:center;justify-content:center;font-family:"Noto Serif TC","Songti TC",serif;font-weight:900;font-size:15pt}
    .pg.m .m-badge.cook{background:#C9822B}
    .pg.m .m-badge.sm{font-size:9pt}
    .pg.m-back .m-bk-in{align-items:stretch;text-align:left;padding:20mm 16mm 14mm}
    .pg.m-back .m-bk-t{font-family:"Noto Serif TC","Songti TC",serif;font-size:28pt;font-weight:900;line-height:1.3;margin-top:4mm}
    .pg.m-back .m-bk-p{font-size:11pt;color:#3A3A3A;line-height:1.8;margin-top:5mm}
    .pg.m-back .m-bk-g{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3mm;margin-top:10mm}
    .pg.m-back .m-bk-g div{border:.25mm solid #E0D9CA;padding:4mm;display:flex;flex-direction:column;gap:1.5mm}
    .pg.m-back .m-bk-g b{font-size:11pt;color:#1F5C4A}
    .pg.m-back .m-bk-g span{font-size:9.5pt;line-height:1.6;color:#2A2A2A}
    .pg.m-back .m-bk-f{display:flex;align-items:flex-end;justify-content:space-between;gap:6mm;border-top:.25mm solid #CFC8B8;padding-top:6mm}
    .pg.m-back .m-bk-app{font-family:"Noto Serif TC","Songti TC",serif;font-size:15pt;font-weight:900}
    .pg.m-back .m-bk-url{font-size:9pt;color:#3A3A3A;margin-top:1.5mm;word-break:break-all}
    .pg.m-back .m-bk-d{font-size:9pt;color:#5A5A5A;margin-top:3mm}
    .pg.m-back .m-bk-qr{width:35mm;height:35mm;flex:none}
    .pg.m-back .m-bk-qr .qr-svg{width:35mm;height:35mm}
    .pg.m-back .m-bk-none{border:.4mm dashed #1F5C4A;display:flex;align-items:center;justify-content:center;text-align:center;font-size:9pt;color:#1F5C4A;line-height:1.5;box-sizing:border-box;padding:2mm}
    @media print{
      .print-modern .pg-wrap{overflow:visible;padding:0}
      .print-modern .pg.m{page:tdBook;width:210mm;height:296.7mm !important;padding:12mm 18mm 10mm !important;margin:0 !important;border:0 !important;border-radius:0 !important;break-after:page;page-break-after:always}
      .print-modern .pg.m-cover{padding:14mm !important}
      .print-modern .pg-wrap > .pg.m:last-child{break-after:auto;page-break-after:auto}
    }
  </style>`;

  function renderPagesHtml(ctx, g, def, pages, startNo) {
    return renderModernPages(ctx, g, def, pages, startNo);
  }

  function renderPrintBook(ctx, chapters) {
    const { E, M, BASE, esc } = ctx;
    const mode = CUI.a5.previewMode;
    if (!mode) return '';

    const pub = (ctx.D().meta || {}).published;
    const isDraft = mode === 'draft' || (!pub && mode !== 'final');
    const clsList = ['print-book'];
    const g = printGeo();
    clsList.push('print-modern'); // v27 起 A4 手冊版型（v28 固定）
    if (CUI.a5.fontSize === 'large') clsList.push('print-large');
    const css = PRINT_CSS + MOD_CSS;
    const wrapStyle = `--fs:${g.fs}pt;--lh:${g.lh}mm`;
    const watermark = isDraft ? `<div class="print-watermark">草案 ${esc(ctx.draftVer())} · 僅供校對</div>` : '';

    if (mode === 'areas') {
      // 各區摘要：每區固定組別 + 依日期勤務，自行分頁並編頁碼（1 起算）
      let no = 1;
      const parts = [];
      for (const a of E.AREAS) {
        const grps = BASE.groupsMeta.filter((gm) => gm.area === a);
        const slots = M.slots.filter((s) => !s.cancel && s.area === a && !s.groupKey);
        const grpLine = grps.map((gm) => {
          const pids = (E.getState().groups[gm.id] || []).filter((id) => M.pById[id]);
          return `<b>${esc(gm.name)}（${pids.length} 人）：</b>${esc(pids.map((id) => fmtPrintName(M.pById[id].n, CUI.a5.twoCharSpace)).join('、') || '尚未設定')}`;
        });
        const intro = grpLine.map((html, i) => {
          const gm = grps[i];
          const pids = (E.getState().groups[gm.id] || []).filter((id) => M.pById[id]);
          const txt = `${gm.name}（${pids.length} 人）：` + (pids.map((id) => fmtPrintName(M.pById[id].n, CUI.a5.twoCharSpace)).join('、') || '尚未設定');
          return { kind: 'p', h: estLines(txt, g.W, g) * g.lh + 1.5, html: `<div style="font-size:${g.fs}pt;line-height:${g.lh}mm;margin-bottom:1.5mm">${html}</div>` };
        });
        const si = slotItems(ctx, slots, g);
        const def = { id: 'area-' + a, t: `天達堂 116 年服務手冊 — ${a}區摘要`, u: `固定組別 ${grps.length} 組 · 依日期勤務 ${slots.length} 場`, src: `${slots.length} 場`, cols: si.cols, head: si.head, items: intro.concat(si.items) };
        const pages = paginate(g, Object.assign({ note: true }, def), 0);
        parts.push({ def, pages, no });
        no += pages.length;
      }
      return `<section class="${clsList.join(' ')} card" aria-label="各區摘要列印預覽">${css}
        ${watermark}
        <div class="row-h no-print">
          <h2>各區摘要預覽（${no - 1} 頁）</h2>
          <div class="acts"><button type="button" class="btn sm pri" data-act="a5-exec-print">列印此摘要</button><button type="button" class="btn sm" data-act="a5-close-preview">關閉預覽</button></div>
        </div>
        <div class="pg-wrap" style="${wrapStyle}">${parts.map((x) => renderPagesHtml(ctx, g, x.def, x.pages, x.no)).join('')}</div>
      </section>`;
    }

    const target = mode === 'single'
      ? chapters.filter((c) => c.id === CUI.a5.singleCh)
      : chapters.filter((c) => c.checked);
    // 單章列印沿用整本的頁碼；單章不印封底 QR
    const single = mode === 'single';
    let html = '';
    for (const ch of target) {
      let pages = ch.pages;
      if (!ch.checked) {
        // 單章列印一個「整本未勾選」的章節：獨立分頁，頁碼從起始頁碼起算
        pages = paginate(g, Object.assign({ note: CUI.a5.chNote }, ch.isToc ? Object.assign({}, ch, { cols: [], head: null, items: modTocItems(g, chapters.filter((x) => x.checked)).map((it) => Object.assign({}, it, { html: modTocHtml(ctx, it, chapters) })) }) : ch), 0);
      }
      const startNo = ch.checked ? ch.startP : Math.max(1, parseInt(CUI.a5.startPage, 10) || 48);
      const defForRender = ch.isToc ? Object.assign({}, ch, { cols: [], head: null, items: pages.reduce((a, p) => a.concat(p.items), []) }) : ch;
      html += renderPagesHtml(ctx, g, defForRender, pages, startNo);
    }
    if (CUI.a5.cover && !single) html = modCoverHtml(ctx, chapters) + html; // v27 封面（不編頁碼）
    if (CUI.a5.qr && !single) html += modBackHtml(ctx); // v28 封底：線上查詢＋QR 碼（不編頁碼）
    const total = target.reduce((a, c) => a + (c.checked ? c.pgCount : 0), 0);
    return `<section class="${clsList.join(' ')} card" aria-label="116 服務手冊預覽">${css}
      ${watermark}
      <div class="row-h no-print">
        <div>
           <h2>116 年服務手冊預覽（A4 · ${CUI.a5.fontSize === 'large' ? '大字版' : '標準字級'}${CUI.a5.twoCharSpace ? ' · 兩字姓名加空格對齊' : ''}）</h2>
          <div class="small muted">${esc(CUI.a5.printDate)} · 共 ${target.length} 章${single ? '' : `、${total} 頁`}（頁碼與目錄由同一份分頁結果產生）</div>
        </div>
        <div class="acts">
          <button type="button" class="btn sm pri" data-act="a5-exec-print">立即列印／存為 PDF</button>
          <button type="button" class="btn sm" data-act="a5-close-preview">關閉預覽</button>
        </div>
      </div>
      <div class="pg-wrap" style="${wrapStyle}">${html}</div>
    </section>`;
  }

  function exportA5Csv(ctx) {
    const { E, M, BASE } = ctx;
    const twoSp = CUI.a5.twoCharSpace;
    const rows = [['日期', '結束日', '星期', '平日', '活動', '類別', '負責區', '組別', '地點', '需要人數', '已排人數', '人員名單', '狀態', '備註', '合作單位', '排人狀態']];
    for (const s of M.slots) {
      const A = M.asg[s.id];
      const hd = s.cancel ? null : E.holdOf(s); // v23
      const names = A.p.map((pid) => fmtPrintName((M.pById[pid] || {}).n || pid, twoSp) + roleSuffix(ctx, s, pid)).join('、') + (hd ? `（${E.holdLabel(hd)}）` : '');
      rows.push([
        s.d, // ISO 日期（含年份，Excel 不會丟年）
        s.e && s.e !== s.d ? s.e : '',
        E.WD[s.wd],
        s.weekday ? '平日' : '',
        (BASE.days[s.d] || {}).act || s.label || '',
        s.cat,
        s.area || '',
        s.grp || '',
        s.loc || '',
        s.cancel ? 0 : E.slotNeed(M, s),
        A.p.length,
        names,
        s.cancel ? '不需要' : (s.lock ? '已鎖定' : '正常'),
        s.note || '',
        s.joint && !s.cancel ? E.jointLabel(M, s) : '',
        hd ? E.holdLabel(hd) : ''
      ]);
    }
    const content = '\ufeff' + rows.map((r) => r.map((v) => {
      let str = String(v == null ? '' : v);
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(str)) str = "'" + str; // C-15：防公式注入
      return /[",\n\r]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
    }).join(',')).join('\r\n');
    triggerDownload(`116天達堂排班總表_${new Date().toISOString().slice(0, 10)}.csv`, content, 'text/csv;charset=utf-8');
    ctx.toast('已匯出 Excel 相容 CSV 總表');
  }

  /* ================================================================
   * v28 服務總表 CSV（一人一場一列，格式同人資處服務總表）
   * 欄位：編碼、姓名、服務日期、活動名稱、服務類型、服務項目、服務分組、負責角色、負責職掌
   * - 跨日勤務（例 1/1–1/2）每天各一列；不需要（取消）的勤務不列
   * - 編碼取自 peopleCodes.js（window.TD_PEOPLE_CODES，依 tdAssign 人員 id）；沒有對照時留空
   * - 洗碗沒有排到個人時，以負責區一列代表（編碼空白、姓名＝區名）
   * ================================================================ */
  const ROSTER_TYPE_ORDER = ['廚務', '禮節', '輪值', '服務', '交通'];
  const ROSTER_GENERIC = new Set(['服務', '洗碗', '禮節', '禮節辦道', '天達交通隊', '交通', '廚務']);
  function rosterType(s) {
    if (s.cat === '廚務' || s.cat === '會館輪廚') return '廚務';
    if (s.cat.startsWith('忠恕')) return '輪值';
    if (s.cat === '環境整理' || s.cat === '服務' || s.cat === '洗碗') return '服務';
    return s.cat; // 禮節、交通、大典前晚、協辦…
  }
  function rosterAct(ctx, s) {
    if (s.cat.startsWith('忠恕') || (s.cat === '廚務' && s.loc === '道院')) return '基礎忠恕道院輪值';
    if (s.cat === '會館輪廚') return '忠恕會館輪值';
    if (s.cat === '環境整理') return '環境整理';
    const lb = String(s.label || '').trim();
    if (lb && !ROSTER_GENERIC.has(lb)) return lb;
    return ((ctx.BASE.days || {})[s.d] || {}).act || lb || s.cat;
  }
  function rosterGroup(s) {
    const gk = String(s.groupKey || '');
    if (/^k_/.test(gk)) return '廚務-' + gk.slice(2);
    if (/^srv_/.test(gk)) return '服務-' + gk.slice(4);
    return '';
  }
  function rosterDays(s) {
    const out = [];
    const t0 = Date.parse(s.d + 'T00:00:00Z'), t1 = Date.parse((s.e || s.d) + 'T00:00:00Z');
    for (let t = t0; t <= Math.max(t0, t1) && out.length < 31; t += 86400000) {
      const dt = new Date(t);
      out.push(`${dt.getUTCFullYear()}/${dt.getUTCMonth() + 1}/${dt.getUTCDate()}`);
    }
    return out;
  }
  /** 一場勤務的人員列：[{ pid, name, role, duty }]，依組長→角色順序排 */
  function rosterPeople(ctx, s) {
    const { M } = ctx;
    const TR = window.TDRoles;
    const pids = (M.asg[s.id] ? M.asg[s.id].p : []).slice();
    let roles = {}, leadId = null, leadIds = null, leadWord = '組長';
    if (s.groupKey) {
      const mem = ((ctx.E.getState().groups || {})[s.groupKey] || []);
      roles = TR ? TR.rolesFromMeta((ctx.D().groupMeta || {})[s.groupKey] || {}, mem) : {};
      const gm = gmOf(ctx, s.groupKey);
      if (gm && ['廚務', '服務', '禮節'].includes(gm.cat)) { const ld = ctx.groupLead ? ctx.groupLead(s.groupKey) : null; leadId = ld ? ld.id : null; }
    } else if (TR && TR.isJzSlot ? TR.isJzSlot(s) : s.cat.startsWith('忠恕')) {
      const sm = (ctx.D().slotMeta || {})[s.id] || {};
      roles = TR ? TR.rolesFromMeta(sm, pids) : {};
      leadIds = TR && TR.leadInfo ? TR.leadInfo(s, sm, pids).leads : (sm.leadPid != null ? [+sm.leadPid] : []); // v31 每位小組長都標「小組長」
      leadWord = '小組長';
    }
    const order = TR && TR.GROUP_ROLES ? [].concat(...Object.values(TR.GROUP_ROLES).map((c) => c.list.map((x) => x[0]))) : [];
    const rank = (r) => { if (!r) return 999; const b = TR ? TR.roleBase(TR.splitRoles(r)[0] || '') : r; const i = order.indexOf(b); return i < 0 ? 500 : i; };
    const rows = pids.map((pid, i) => {
      const p = M.pById[pid] || {};
      const role = s.cat === '洗碗' ? '洗碗' : (roles[+pid] || '');
      const isLead = leadIds ? leadIds.includes(+pid) : (leadId != null && +pid === +leadId);
      return { pid: +pid, name: p.n || String(pid), role, duty: isLead ? leadWord : '', k: [s.cat === '禮節' ? (isLead && !role ? 2 : 1) : (isLead ? 0 : 1), rank(role), i] };
    });
    rows.sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2]);
    if (!rows.length && s.cat === '洗碗') rows.push({ pid: null, name: plusTxt(s.grp || s.area || ''), role: '洗碗', duty: '' });
    return rows;
  }
  function buildRosterRows(ctx) {
    const { M } = ctx;
    const codes = (typeof window !== 'undefined' && window.TD_PEOPLE_CODES) || {};
    const typeIdx = (t) => { const i = ROSTER_TYPE_ORDER.indexOf(t); return i < 0 ? 99 : i; };
    const slots = M.slots.filter((s) => !s.cancel).slice().sort((a, b) => typeIdx(rosterType(a)) - typeIdx(rosterType(b)) || (a.d < b.d ? -1 : a.d > b.d ? 1 : 0) || String(a.groupKey || a.grp || a.area || '').localeCompare(String(b.groupKey || b.grp || b.area || ''), 'zh-Hant'));
    const out = [['編碼', '姓名', '服務日期', '活動名稱', '服務類型', '服務項目', '服務分組', '負責角色', '負責職掌']];
    for (const s of slots) {
      const type = rosterType(s), act = rosterAct(ctx, s), item = `${type}-${act}`, grp = rosterGroup(s);
      const people = rosterPeople(ctx, s);
      for (const day of rosterDays(s)) {
        for (const r of people) out.push([r.pid != null && codes[r.pid] != null ? String(codes[r.pid]) : '', r.name, day, act, type, item, grp, r.role, r.duty]);
      }
    }
    return out;
  }
  function exportRosterCsv(ctx) {
    const rows = buildRosterRows(ctx);
    const content = '﻿' + rows.map((r) => r.map((v) => {
      let str = String(v == null ? '' : v);
      if (/^[=+\-@\t\r]/.test(str)) str = "'" + str; // C-15：防公式注入
      return /[",\n\r]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
    }).join(',')).join('\r\n');
    triggerDownload(`116天達堂服務總表_${new Date().toISOString().slice(0, 10)}.csv`, content, 'text/csv;charset=utf-8');
    const noCode = rows.slice(1).filter((r) => !r[0] && r[7] !== '洗碗').length;
    ctx.toast(`已匯出服務總表 CSV（${rows.length - 1} 列${noCode ? `，其中 ${noCode} 列沒有編碼` : ''}）`);
  }

  function triggerDownload(filename, content, mime) {
    TDConsole._lastExport = { filename, content, mime };
    try {
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof document !== 'undefined') {
        const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (e) { }
  }

  function renderA5(ctx) {
    const { esc, wsHeader, tag } = ctx;
    const { openViols, checks } = buildA5Checks(ctx);
    const chapters = buildA5Chapters(ctx);
    const pub = (ctx.D().meta || {}).published;
    const diffs = pub ? computePostPublishDiffs(ctx, pub) : [];
    const postLogs = pub ? Object.values(ctx.D().log || {}).filter((l) => l && l.at >= pub.at).sort((a, b) => b.at - a.at).slice(0, 15) : [];

    const isAd = ctx.isAdmin();
    const preS = preSummary(ctx);
    const preAreas = Object.keys(preS.byArea);
    const pubHist = Object.keys((ctx.D().meta || {}).publishedHistory || {}).length;
    return `${wsHeader('A', 'a5', ctx.defaultArea())}<main class="wide-main">
      ${CONSOLE_CSS}${unseededBanner(ctx)}
      <div class="page-head no-print">
        <div>
          <div class="row-h" style="justify-content:flex-start;gap:8px">
            <h1>定版，並匯出 116 年服務手冊</h1>
            ${pub ? tag('ok', pub.version) : tag('wn', ctx.draftVer())}
          </div>
          <p class="muted" style="margin:4px 0 0">章節依 115 年服務手冊（彙總表、服務組、禮節、道院、交通、協辦、分組名單），A4 版面。名單、日期、頁碼都由總表自動產生，不需要另外排版對稿；個人次數與定版後異動改由封底 QR 碼線上查詢。</p>
        </div>
        <div class="acts">
          <button type="button" class="btn" data-act="a5-preview">預覽整本</button>
          <button type="button" class="btn pri-out" data-act="a5-draft-pdf">匯出草稿 PDF（有浮水印）</button>
          ${pub
            ? `<button type="button" class="btn bad-out" data-act="a5-unpublish" ${isAd ? '' : 'disabled'}>解除定版鎖定</button>`
            : `<button type="button" class="btn pri" data-act="a5-publish" ${isAd ? '' : 'disabled'}>定版（鎖為 116 定版 v1.${pubHist}）</button>`}
        </div>
      </div>

      ${pub ? `<section class="card no-print" style="border:2px solid var(--ok)">
        <div class="row-h">
          <div><b>已鎖定為「${esc(pub.version)}」</b> <span class="small muted">由 ${esc(pub.by)} 於 ${new Date(pub.at).toLocaleString('zh-TW')} 定版 · 印行日期：${esc(pub.printDate || CUI.a5.printDate)}</span></div>
          <span class="small muted">異動不再另印夾頁，道親掃手冊封底 QR 碼即可線上查詢</span>
        </div>
        <div style="font-weight:700;margin-top:6px">定版後異動追蹤夾頁表（${diffs.length} 格變更 · ${postLogs.length} 筆紀錄）</div>
        ${diffs.length ? `<div class="table-wrap" tabindex="0" role="region" aria-label="定版後異動追蹤表"><table style="width:100%;border-collapse:collapse;font-size:13px">
          <thead><tr><th>勤務格</th><th>異動內容</th></tr></thead>
          <tbody>${diffs.map((df) => `<tr><td><b>${esc(df.slot)}</b></td><td>${esc(df.desc)}</td></tr>`).join('')}</tbody>
        </table></div>` : '<div class="small muted">自定版以來尚無勤務格異動。</div>'}
      </section>` : ''}

      <div class="split-grid no-print">
        <aside class="split-side card">
          <div class="row-h"><h2>定版前檢查（7 項）</h2></div>
          ${checks.map((c) => `<div style="display:grid;grid-template-columns:1fr auto;gap:8px;padding:10px 0;border-top:1px solid var(--sunk);align-items:start">
            <div><div style="font-weight:700">${esc(c.t)}</div><div class="small muted">${esc(c.d)}</div></div>
            ${tag(c.cls, c.st)}
          </div>`).join('')}
          ${preS.total && !pub ? `<div class="card warnbox" role="group" aria-label="未確認預排備案" style="padding:10px">
            <div style="font-weight:700;color:var(--bad)">有 ${preS.total} 筆預排尚未由區長確認，預設不能定版</div>
            <div class="small muted">請先請各區區長確認（到各區頁面按「確認」）。若確定要放行，請逐區寫下備案（為何這幾筆可以先印），全部填完才能定版；備案會記在定版紀錄。</div>
            ${preAreas.map((a) => `<label class="small" style="gap:2px">${esc(a)}：${preS.byArea[a]} 筆
              <input type="text" maxlength="100" ${isAd ? '' : 'disabled'} value="${esc((CUI.a5.preNotes || {})[a] || '')}" data-act-change="a5-pre-note" data-area="${esc(a)}" placeholder="備案說明（例：已電話確認，區長稍後補按）" aria-label="${esc(a)} 預排備案"></label>`).join('')}
          </div>` : ''}
          ${openViols.length ? `<button type="button" class="btn sm warn" data-act="a5-ack-all-viol" ${isAd ? '' : 'disabled'}>全部未決違規標為接受例外 (${openViols.length})</button>` : ''}
          <div class="small" style="padding:10px;border-radius:8px;background:var(--warn-soft);color:var(--warn)">有未處理項目時仍可定版，建議先標為「接受例外」並註記備案，手冊上不會印出警語。</div>
        </aside>

        <div class="split-main">
          <div class="scroll-hint">← 左右滑動可看全部欄位 →</div><div class="table-wrap" tabindex="0" role="region" aria-label="服務手冊章節表"><div class="a5-table">
            <div class="table-head-pad"><h2>服務手冊章節（目錄＋${chapters.filter((c) => chNo(c.id)).length} 章）</h2><span class="small muted">勾選要印的章節；目錄與頁碼依字級自動計算（A4）</span></div>
            <div class="a5-grid hd"><div>印</div><div>負責單位</div><div>內容</div><div>頁碼</div><div>資料來源</div><div>狀態</div></div>
            ${chapters.map((ch) => `<div class="a5-grid">
              <div><label class="ck"><input type="checkbox" ${ch.checked ? 'checked' : ''} data-act-change="a5-ch" data-ch="${ch.id}" aria-label="列印 ${esc(ch.t)}"> 印</label></div>
              <div class="small">${esc(ch.u)}</div>
              <div style="font-weight:700">${esc(ch.t)}</div>
              <div class="num small">${esc(ch.pRange)}</div>
              <div class="small muted">${esc(ch.src)}</div>
              <div>${tag(ch.checked ? 'ok' : 'no', ch.checked ? '納入列印' : '略過')}</div>
            </div>`).join('')}
            <div class="small muted" style="padding:10px 16px;border-top:1px solid var(--sunk)">每章從新的一頁開始；頁碼是依實際分頁結果編的（每頁底部也印有頁碼），目錄與內頁一致。</div>
          </div></div>
        </div>
      </div>

      <div class="grid2 no-print" style="gap:20px">
        <section class="card">
          <h2>版面設定</h2>
          <div class="grid2" style="gap:10px">
            <label>起始頁碼
              <input id="a5StartPage" type="number" min="1" value="${esc(CUI.a5.startPage)}" data-act-change="a5-opt" data-k="startPage">
            </label>
            <label>字級
              <select id="a5FontSize" data-act-change="a5-opt" data-k="fontSize">
                <option value="std" ${CUI.a5.fontSize === 'std' ? 'selected' : ''}>標準</option>
                <option value="large" ${CUI.a5.fontSize === 'large' ? 'selected' : ''}>大字版（頁數增加）</option>
              </select>
            </label>
            <label>印行日期
              <input id="a5PrintDate" type="text" value="${esc(CUI.a5.printDate)}" data-act-change="a5-opt" data-k="printDate">
            </label>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:4px 18px">
            <label class="ck"><input type="checkbox" data-act-change="a5-chk" data-k="lunar" ${CUI.a5.lunar ? 'checked' : ''}> 顯示農曆</label>
            <label class="ck"><input type="checkbox" data-act-change="a5-chk" data-k="catColor" ${CUI.a5.catColor ? 'checked' : ''}> 彙總表班程色點</label>
            <label class="ck"><input type="checkbox" data-act-change="a5-chk" data-k="cover" ${CUI.a5.cover ? 'checked' : ''}> 加印封面</label>
            <label class="ck"><input type="checkbox" data-act-change="a5-chk" data-k="chNote" ${CUI.a5.chNote ? 'checked' : ''}> 每章的備註文字</label>
            <label class="ck"><input type="checkbox" data-act-change="a5-chk" data-k="qr" ${CUI.a5.qr ? 'checked' : ''}> 封底印查詢 QR 碼</label>
            <label class="ck"><input type="checkbox" data-act-change="a5-chk" data-k="twoCharSpace" ${CUI.a5.twoCharSpace ? 'checked' : ''}> 兩個字的姓名中間加空格對齊</label>
          </div>
        </section>

        <section class="card">
          <h2>輸出（5 種匯出格式）</h2>
          <div class="out-row">
            <div><div style="font-weight:700">整本印刷列印</div><div class="small muted">含目錄、已勾選章節、每頁頁碼${CUI.a5.qr ? '與封底 QR 碼' : ''}</div></div>
            <button type="button" class="btn sm pri-out" data-act="a5-print-book">匯出／列印</button>
          </div>
          <div class="out-row">
            <div>
              <div style="font-weight:700">單章列印</div>
              <select id="a5SingleCh" aria-label="選擇要匯出的章節" data-act-change="a5-opt" data-k="singleCh" style="margin-top:4px;min-height:36px;border-radius:6px;border:1px solid var(--line);padding:0 8px;background:var(--surface)">
                ${chapters.map((ch) => `<option value="${ch.id}" ${CUI.a5.singleCh === ch.id ? 'selected' : ''}>${esc(ch.t)}</option>`).join('')}
              </select>
            </div>
            <button type="button" class="btn sm pri-out" data-act="a5-print-single">匯出此章</button>
          </div>
          <div class="out-row">
            <div><div style="font-weight:700">服務總表 CSV（一人一列）</div><div class="small muted">格式同人資處服務總表：編碼、姓名、服務日期、活動名稱、服務類型、服務項目、服務分組、負責角色、負責職掌</div></div>
            <button type="button" class="btn sm pri-out" data-act="a5-export-roster">匯出總表</button>
          </div>
          <div class="out-row">
            <div><div style="font-weight:700">Excel 相容 CSV</div><div class="small muted">UTF-8 BOM 編碼，含日期、類別、負責區與人員名單</div></div>
            <button type="button" class="btn sm pri-out" data-act="a5-export-csv">匯出 CSV</button>
          </div>
          <div class="out-row">
            <div><div style="font-weight:700">各區摘要</div><div class="small muted">六區各自一份（固定組別＋依日期場次，內容多時自動分頁）方便交給區長核對</div></div>
            <button type="button" class="btn sm pri-out" data-act="a5-print-areas">匯出摘要</button>
          </div>
        </section>
      </div>

      ${renderPrintBook(ctx, chapters)}
    </main>`;
  }

  /* ================================================================
   * 事件委派（Click / Change / SearchInput）
   * ================================================================ */

  /** v25：A2 的動作在草稿作用域內執行（讀草稿、寫入由 app.js 轉進 adj/draft） */
  function handleClick(act, d, ev, ctx) {
    if (act && /^a2-/.test(act) && useDraft(ctx)) return ctx.adj.scope(() => handleClickIn(act, d, ev, ctx));
    return handleClickIn(act, d, ev, ctx);
  }
  function handleClickIn(act, d, ev, ctx) {
    if (!act) return false;
    const { E, M, store } = ctx;

    // A1
    if (act === 'a1-pick-plan') { CUI.a1.plan = d.plan; ctx.render(); return true; }
    if (act === 'a1-run-c') { runA1AutoSchedule(ctx, false); return true; }
    if (act === 'a1-run-scope') { runA1AutoSchedule(ctx, true); return true; }
    if (act === 'a1-sim-c') {
      CUI.a1.simBusy = true; ctx.render();
      setTimeout(() => { try { getPlanSummary(ctx, { compute: true }); } finally { CUI.a1.simBusy = false; ctx.render(); } }, 20);
      return true;
    }
    if (act === 'a1-diag-detail') { CUI.a1.openDiag = CUI.a1.openDiag === d.id ? '' : d.id; ctx.render(); return true; }
    if (act === 'a1-to-prop') {
      if (!ctx.need(ctx.me(), '請先登入')) return true;
      const sum = getPlanSummary(ctx, { compute: true });
      const diags = buildA1Diagnostics(ctx, sum.C);
      const diag = diags.find((x) => x.id === d.id);
      if (!diag) return true;
      const propId = 'P_' + store.pushId().slice(-6).toUpperCase();
      const prop = {
        id: propId,
        type: diag.propType,
        area: diag.area,
        targetAreas: diag.targetAreas,
        slotIds: diag.slotIds,
        title: diag.propTitle,
        reason: diag.why,
        byName: ctx.me().name,
        byUid: ctx.me().uid,
        at: Date.now(),
        status: 'waiting',
        step: 3,
        options: diag.propOptions,
        votes: { [diag.area]: { st: '待討論', by: ctx.me().name, at: Date.now() } },
        talk: {
          t1: { who: ctx.me().name, area: '總召', at: Date.now(), text: `由 A1 初版診斷「${diag.t}」自動建立提案，請相關區討論表態。` }
        }
      };
      store.update(Object.assign({ ['proposals/' + propId]: prop }, ctx.logOp(diag.area, `A1 診斷轉提案 ${propId}：${diag.propTitle}`)))
        .then(() => { if (typeof location !== 'undefined') location.hash = '#/p/' + propId; });
      ctx.toast(`已轉成提案 ${propId}`);
      return true;
    }

    // A2
    if (act === 'a2-month') { CUI.a2.month = d.v; ctx.render(); return true; }
    if (act === 'a2-mode') { CUI.a2.mode = CUI.a2.mode === 'list' ? 'matrix' : 'list'; CUI.a2.dlg = ''; ctx.render(); return true; }
    // v25 排區公告與微調
    if (act === 'a2-dual') { CUI.a2.mode = CUI.a2.mode === 'dual' ? 'list' : 'dual'; CUI.a2.dlg = ''; ctx.render(); return true; }
    if (act === 'a2-pick') {
      const k = d.pane === 'R' ? 'selR' : 'selL';
      if (d.close) { CUI.a2[k] = d.sid; CUI.a2.dlg = ''; } else CUI.a2[k] = CUI.a2[k] === d.sid ? '' : d.sid;
      ctx.render(); return true;
    }
    if (act === 'a2-sel-clear') { CUI.a2.selL = ''; CUI.a2.selR = ''; ctx.render(); return true; }
    if (act === 'a2-dlg') { if (M.byId[d.sid]) { CUI.a2.dlg = d.sid; CUI.a2.selId = d.sid; CUI.a2.showAllStaff = false; CUI.a2.showAllCands = false; } ctx.render(); return true; }
    if (act === 'a2-dlg-close') { CUI.a2.dlg = ''; ctx.render(); return true; }
    if (act === 'a2-log-toggle') { CUI.a2.logOpen = !CUI.a2.logOpen; ctx.render(); return true; }
    if (act === 'a2-pub-open') { CUI.a2.pubOpen = true; ctx.render(); return true; }
    if (act === 'a2-pub-close') { CUI.a2.pubOpen = false; ctx.render(); return true; }
    if (act === 'a2-view-live') { CUI.a2.viewLive = !CUI.a2.viewLive; CUI.a2.dlg = ''; ctx.render(); return true; }
    if (act === 'a2-swap') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可互換負責區')) return true;
      if (writeBlocked(ctx, '互換負責區')) return true;
      const A = M.byId[CUI.a2.selL], B = M.byId[CUI.a2.selR];
      if (!A || !B) { ctx.toast('請左右兩表各選一格'); return true; }
      const why = swapReason(ctx, A, B);
      if (why) { ctx.toast(why); return true; }
      const up = swapUp(ctx, A, B);
      const lab = (s) => `${E.fmtD(s.d)} ${(ctx.BASE.days[s.d] || {}).act || s.label || s.cat}（${s.cat}）`;
      ctx.adj.hint('swap');
      store.update(Object.assign(up, ctx.logOp(A.area, `互換 ${lab(A)}（${A.area}）⇄ ${lab(B)}（${B.area}）`)));
      CUI.a2.selL = ''; CUI.a2.selR = '';
      ctx.toast(`已互換：${A.area} ⇄ ${B.area}`);
      return true;
    }
    if (act === 'adj-undo' || act === 'adj-redo' || act === 'adj-go') {
      if (!ctx.adj) return true;
      if (writeBlocked(ctx, '復原排區草稿')) return true;
      const raw = ctx.adj.raw();
      if (!raw) return true;
      const ptr = ctx.adj.ptr(raw);
      const n = act === 'adj-undo' ? ptr - 1 : act === 'adj-redo' ? ptr + 1 : +d.n;
      ctx.adj.go(n);
      return true;
    }
    if (act === 'annc-pub') {
      if (!ctx.adj) return true;
      if (!ctx.need(ctx.isAdmin(), '只有總召可以公告排區')) return true;
      if (writeBlocked(ctx, '公告排區')) return true;
      const cur = ctx.adj.cur();
      const el = typeof document !== 'undefined' ? document.getElementById('a2PubNote') : null;
      const note = el ? el.value : '';
      if (!cur) {
        if (typeof confirm === 'function' && !confirm('把目前的排區公告為 v1（初稿），並請六區區長確認？\n公告後，A2 的排區調整會先存成草稿，公告 v2 時才更新給各區。')) return true;
        if (ctx.adj.publish({ note })) { CUI.a2.pubOpen = false; ctx.render(); }
        return true;
      }
      const diff = ctx.adj.diff();
      const areas = E.AREAS.filter((a) => diff.some((e) => ctx.adj.areasOf(e).includes(a)));
      const notify = {};
      for (const a of areas) notify[a] = !CUI.a2.notifyOff[a];
      const k = areas.filter((a) => notify[a]).length;
      if (typeof confirm === 'function' && !confirm(`發布排區 v${+cur.ver + 1}？\n變更 ${diff.length} 格，通知 ${k} 區區長確認${areas.length > k ? `（${areas.filter((a) => !notify[a]).join('、')} 不通知）` : ''}。\n發布後操作紀錄封存，不能再退回 v${cur.ver}。`)) return true;
      if (ctx.adj.publish({ note, notify })) { CUI.a2.pubOpen = false; CUI.a2.notifyOff = {}; CUI.a2.selL = ''; CUI.a2.selR = ''; CUI.a2.viewLive = false; ctx.render(); }
      return true;
    }
    if (act === 'a2-add-toggle') { CUI.a2.addOpen = !CUI.a2.addOpen; ctx.render(); return true; }
    if (act === 'a2-load-toggle') { CUI.a2.loadOpen = !CUI.a2.loadOpen; ctx.render(); return true; }
    if (act === 'a2-load-scope') { CUI.a2.loadScope = d.v === 'month' ? 'month' : 'year'; ctx.render(); return true; }
    if (act === 'a2-load-area') {
      CUI.a2.area = CUI.a2.area === d.area ? '' : (d.area || '');
      CUI.a2.selId = '';
      if (typeof location !== 'undefined' && !/^#\/a2/.test(location.hash)) { location.hash = '#/a2'; return true; }
      ctx.render();
      return true;
    }
    if (act === 'a2-copy-note') {
      const s = M.byId[d.sid];
      if (!s) return true;
      let dv = null, dn = null;
      try {
        const delta = computeAreaDelta(ctx, s.id);
        if (s.area === d.from && delta[d.to]) { dv = delta[d.to].dv; dn = delta[d.to].dn; }
        else if (s.area === d.to && delta[d.from]) { dv = -delta[d.from].dv; dn = -delta[d.from].dn; }
      } catch (e) { /* 試算失敗時只省略規則行 */ }
      const text = buildShiftNote(ctx, s, d.from, d.to, dv, dn);
      CUI.a2.note = { sid: s.id, from: d.from, to: d.to, text };
      if (typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(text).then(() => ctx.toast('已複製協調說明'), () => ctx.toast('無法自動複製，請從文字框複製'));
      ctx.render();
      return true;
    }
    if (act === 'a2-copy-note-again') {
      const t = CUI.a2.note && CUI.a2.note.text;
      if (t && typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(t).then(() => ctx.toast('已複製協調說明'), () => {});
      return true;
    }
    if (act === 'a2-note-close') { CUI.a2.note = null; ctx.render(); return true; }
    if (act === 'a2-sel') { CUI.a2.selId = d.sid; CUI.a2.showAllStaff = false; CUI.a2.showAllCands = false; ctx.render(); scrollToInspector(); return true; }
    if (act === 'a2-back-list') { scrollToList('a2List'); return true; }
    if (act === 'a3-back-list') { scrollToList('a3List'); return true; }
    if (act === 'a2-show-staff') { CUI.a2.showAllStaff = true; ctx.render(); return true; }
    if (act === 'a2-show-cands') { CUI.a2.showAllCands = true; ctx.render(); return true; }
    if (act === 'a2-jt-open') { CUI.a2.jtOpen = d.sid || ''; ctx.render(); return true; }
    if (act === 'a2-jt-view') {
      if (d.sid && M.byId[d.sid]) { CUI.a2.selId = d.sid; CUI.a2.showAllStaff = false; CUI.a2.showAllCands = false; if (CUI.a2.dlg) CUI.a2.dlg = d.sid; }
      ctx.render();
      return true;
    }
    if (act === 'a2-jt-add') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可調整合作區')) return true;
      if (writeBlocked(ctx, '調整合作區')) return true;
      const s = M.byId[d.sid];
      if (!s) return true;
      const cook = E.isCookSlot(s);
      const el = typeof document !== 'undefined' ? document.getElementById('a2JtAdd_' + s.id) : null;
      const val = String(d.v || (el ? el.value : '') || '');
      const parts = E.jointParts(M, s);
      let area, grp;
      if (cook) {
        if (!Object.prototype.hasOwnProperty.call(JT_COOK_GRP_AREA, val)) { ctx.toast('請選擇要加入的組'); return true; }
        if (parts.some((x) => String(x.grp) === val)) { ctx.toast('這一組已在合作單位內'); return true; }
        area = JT_COOK_GRP_AREA[val]; grp = val;
      } else {
        if (!E.AREAS.concat(JT_EXTRA_AREAS).includes(val)) { ctx.toast('請選擇要加入的區'); return true; }
        if (E.jointAreas(M, s).includes(val)) { ctx.toast(`${val} 已在合作單位內`); return true; }
        area = val; grp = E.defaultGroupForAreaCat(val, s.cat) || '';
      }
      const jt = s.jt || E.newJointId(s.id);
      let nid = 'EX_J' + store.pushId().slice(-6).toUpperCase();
      while (M.byId[nid]) nid += 'x';
      nid = nid.slice(0, 23);
      if (!/^EX_[A-Za-z0-9_]+$/.test(nid)) { ctx.toast('無法產生勤務格代號'); return true; }
      const up = {};
      if (!s.jt) up['edits/' + s.id + '/jt'] = jt;
      let newNeed = cook ? (+s.need || 0) : 0, total = 0, resplit = false;
      if (!cook) {
        const cur = parts.map((x) => +x.need || 0);
        total = cur.reduce((a, b) => a + b, 0);
        resplit = jtEven(cur);
        if (!resplit && typeof confirm === 'function') {
          resplit = confirm(`目前各區名額不是平分（${parts.map((x) => x.area + ' ' + (+x.need || 0)).join('、')}）。\n要重新平分名額（合計 ${total}，加入 ${area} 後共 ${parts.length + 1} 個單位）嗎？\n按「取消」＝保留各區名額，${area} 先給 0，請自行調整。`);
        }
        if (resplit) {
          const sp = E.splitNeed(total, parts.length + 1);
          parts.forEach((x, i) => {
            if (sp[i] !== (+x.need || 0)) up[(isExtraSlot(ctx, x) ? 'extra/' : 'edits/') + x.id + '/need'] = sp[i];
          });
          newNeed = sp[parts.length];
        } else if (typeof confirm !== 'function') {
          newNeed = 0;
        }
      }
      up['extra/' + nid] = { id: nid, d: s.d, e: s.e || s.d, cat: s.cat, area, grp, share: 1, need: newNeed, loc: s.loc, label: s.label || s.cat, src: '合作', jt, extra: true };
      CUI.a2.jtOpen = '';
      const msg = cook
        ? `${ctx.slotName(s)} 加入合作組：${jtUnitText(E, { cat: s.cat, grp, area })}`
        : `${ctx.slotName(s)} 加入合作區：${area}（名額 ${newNeed}／${total}）${resplit ? '，各區名額重新平分' : '，其餘名額未調整'}`;
      store.update(Object.assign(up, ctx.logOp(area, msg)));
      ctx.toast(cook ? `已加入合作組 ${grp === '機動' ? '機動' : grp + '組'}` : `已加入合作區 ${area}${resplit ? '，名額已重新平分' : '，請自行調整名額'}`);
      return true;
    }
    if (act === 'a2-jt-rm') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可調整合作區')) return true;
      if (writeBlocked(ctx, '調整合作區')) return true;
      const x = M.byId[d.sid];
      if (!x) return true;
      const parts = E.jointParts(M, x);
      if (!x.joint || parts.length < 2) { ctx.toast('這一格不是合作格'); return true; }
      const cook = E.isCookSlot(x);
      const extra = isExtraSlot(ctx, x);
      const pids = x.groupKey ? [] : Object.keys((ctx.D().assign || {})[x.id] || {});
      if (pids.length && typeof confirm === 'function') {
        const names = pids.map((pid) => (M.pById[pid] || {}).n || pid).slice(0, 8).join('、');
        if (!confirm(`${ctx.slotName(x)} 的「${jtUnitText(E, x)}」已排 ${pids.length} 人（${names}${pids.length > 8 ? '…' : ''}），${extra ? '移除後這些人會從排班移出' : '移除後這一格標為不需要，名單保留（恢復此格時會回來）'}。確定移除嗎？`)) return true;
      }
      const up = {};
      if (extra) {
        pids.forEach((pid) => { up['assign/' + x.id + '/' + pid] = null; });
        if ((ctx.D().slotMeta || {})[x.id]) up['slotMeta/' + x.id] = null; // v23
        up['extra/' + x.id] = null;
        if (((ctx.D().edits || {})[x.id])) up['edits/' + x.id] = null;
      } else {
        up['edits/' + x.id + '/cancel'] = true;
      }
      const rest = parts.filter((y) => y.id !== x.id);
      let resplit = false;
      if (!cook) {
        const cur = parts.map((y) => +y.need || 0);
        const total = cur.reduce((a, b) => a + b, 0);
        resplit = jtEven(cur);
        if (!resplit && typeof confirm === 'function') {
          resplit = confirm(`目前各區名額不是平分。要把合計 ${total} 重新平分給剩下的 ${rest.length} 個單位嗎？\n按「取消」＝其餘單位名額不動。`);
        }
        if (resplit) {
          const sp = E.splitNeed(total, rest.length);
          rest.forEach((y, i) => {
            if (sp[i] !== (+y.need || 0)) up[(isExtraSlot(ctx, y) ? 'extra/' : 'edits/') + y.id + '/need'] = sp[i];
          });
        }
      }
      if (CUI.a2.selId === x.id) CUI.a2.selId = rest[0].id;
      if (CUI.a2.dlg === x.id) CUI.a2.dlg = rest[0].id; // v25 對話框跟著換到剩下的單位
      store.update(Object.assign(up, ctx.logOp(x.area, `${ctx.slotName(x)} 移除合作單位：${jtUnitText(E, x)}${pids.length ? `（${pids.length} 人移出排班）` : ''}${resplit ? '，名額重新平分' : ''}`)));
      ctx.toast(`已移除合作單位 ${jtUnitText(E, x)}`);
      return true;
    }
    if (act === 'a2-create-slot') {
      if (!ctx.need(ctx.isAdmin(), '只有總召或調度台可新增勤務格')) return true;
      if (writeBlocked(ctx, '新增勤務格')) return true;
      const g = (id) => (typeof document !== 'undefined' && document.getElementById(id) ? document.getElementById(id).value : '');
      const dStr = g('a2NsD'), eStr = g('a2NsE') || dStr;
      if (!dStr) { ctx.toast('請選擇日期'); return true; }
      const nsv = CUI.a2.ns || {};
      const cat = nsv.cat || '服務';
      const area = nsv.area || '瑞芳';
      const grp = g('a2NsGrp').trim();
      const needN = Math.max(1, parseInt(g('a2NsNeed'), 10) || 10);
      const loc = nsv.loc || '天達堂';
      const label = g('a2NsLabel').trim() || cat;
      const nid = 'EX_' + store.pushId().slice(-6).toUpperCase();
      const slot = { id: nid, d: dStr, e: eStr < dStr ? dStr : eStr, cat, area, grp, share: 1, need: needN, loc, label, src: '總召新增', extra: true };
      CUI.a2.addOpen = false;
      CUI.a2.selId = nid;
      store.update(Object.assign({ ['extra/' + nid]: slot }, ctx.logOp(area, `A2 新增勤務：${E.fmtD(dStr)} ${cat}（${area}）`)));
      ctx.toast(`已新增勤務格 ${E.fmtD(dStr)} ${cat}`);
      return true;
    }
    if (act === 'a2-add-person' || act === 'a2-rm-person') {
      const s = M.byId[d.sid], pid = +d.pid;
      if (!s || !pid) return true;
      const kind = s.groupKey ? 'groups' : 'assign';
      const key = s.groupKey || s.id;
      const permKind = s.groupKey ? kindOfGroup(s.groupKey) : 'jz';
      if (!ctx.need(ctx.can(s.area, permKind), '沒有權限異動此格人員')) return true;
      if (writeBlocked(ctx, '異動人員')) return true;
      const label = s.groupKey ? ((gmOf(ctx, s.groupKey) || {}).name || ctx.slotName(s)) : ctx.slotName(s);
      if (act === 'a2-add-person') ctx.addPerson(kind, key, pid, s.area, label);
      else ctx.removePerson(kind, key, pid, s.area, label);
      return true;
    }
    if (act === 'a2-pre-ok') {
      const s = M.byId[d.sid], pid = +d.pid;
      if (!s || !pid) return true;
      // C-05：與 app.js 相同規則（confirmPre 內含權限檢查：只限該區區長；六區以外單位總召可確認）
      const kind = s.groupKey ? 'groups' : 'assign';
      const key = s.groupKey || s.id;
      ctx.confirmPre(kind, key, pid, s.area, ctx.slotName(s));
      return true;
    }
    if (act === 'a2-autofill') {
      const s = M.byId[d.sid];
      if (!s) return true;
      if (!ctx.need(ctx.isAdmin() || ctx.can(s.area, s.groupKey ? kindOfGroup(s.groupKey) : 'jz'), '沒有權限補滿此格')) return true;
      if (writeBlocked(ctx, '補滿')) return true;
      const cur = new Set(M.asg[s.id].p);
      const needN = E.slotNeed(M, s);
      let left = Math.max(0, needN - cur.size);
      if (!left) { ctx.toast('這一格人數已達需求'); return true; }
      let pool = E.poolFor(M, s, CUI.a2.crossCands).filter((p) => !cur.has(p.id));
      let hasLead = M.asg[s.id].p.some((id) => E.canLead(M.pById[id], s));
      const chosen = [];
      while (left > 0 && pool.length) {
        let best = null;
        for (const p of pool) {
          const ev = ctx.evalInSlot(p, s);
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
      if (!chosen.length) { ctx.toast('沒有可無違規補入的候選人，可勾選「含其他區」再試'); return true; }
      const kind = s.groupKey ? 'groups' : 'assign';
      const key = s.groupKey || s.id;
      const pre = ctx.isPreFor(s.area);
      const up = {};
      for (const p of chosen) up[`${kind}/${key}/${p.id}`] = ctx.stamp(pre ? { pre: true } : null);
      store.update(Object.assign(up, ctx.logOp(s.area, `${ctx.slotName(s)} ${pre ? '預排補滿' : '補滿'} ${chosen.length} 人`, ctx.mkUndo(up)), ctx.touchArea(s.area)));
      ctx.toast(`已${pre ? '預排' : ''}補入 ${chosen.length} 人`);
      return true;
    }
    if (act === 'a2-swap-lead') {
      const s = M.byId[d.sid];
      if (!s) return true;
      if (!ctx.need(ctx.isAdmin() || ctx.can(s.area, 'jz'), '沒有權限更換帶隊人')) return true;
      if (writeBlocked(ctx, '更換帶隊人')) return true;
      const kind = s.groupKey ? 'groups' : 'assign';
      const key = s.groupKey || s.id;
      const curPids = M.asg[s.id].p;
      const curLeadPid = curPids.find((pid) => E.canLead(M.pById[pid], s));
      const cands = E.poolFor(M, s, false)
        .filter((p) => !curPids.includes(p.id) && E.canLead(p, s))
        .map((p) => ctx.evalInSlot(p, s))
        .filter((ev) => ev.hard.length === 0)
        .sort((a, b) => b.score - a.score);
      if (!cands.length) { ctx.toast('目前本區沒有其他無違規的可帶隊人選'); return true; }
      const pick = cands[0].p;
      const pre = ctx.isAdmin() && !(ctx.memberOf(s.area) && ctx.memberOf(s.area).status === 'ok') && E.AREAS.includes(s.area);
      const up = { [`${kind}/${key}/${pick.id}`]: ctx.stamp(pre ? { pre: true } : null) };
      if (curLeadPid) up[`${kind}/${key}/${curLeadPid}`] = null;
      store.update(Object.assign(up, ctx.logOp(s.area, `${ctx.slotName(s)} 改由 ${pick.n} 帶隊`), ctx.touchArea(s.area)));
      ctx.toast(`已改由 ${pick.n} 帶隊`);
      return true;
    }
    if (act === 'a2-ack-slot') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可標記接受例外')) return true;
      if (writeBlocked(ctx, '標記接受例外')) return true;
      const s = M.byId[d.sid];
      if (!s) return true;
      const { bySlot } = buildIndexes(ctx);
      const open = (bySlot[s.id] || []).filter((c) => !c.accepted);
      if (!open.length) { ctx.toast('此格目前沒有未解決的問題'); return true; }
      const up = {};
      for (const c of open) {
        up['acks/' + c.key] = { st: '接受例外', by: String(ctx.me().name || '').slice(0, 40), at: Date.now() }; // P-02：不存訊息
      }
      store.update(Object.assign(up, ctx.logOp(s.area, `${ctx.slotName(s)} 標記 ${open.length} 項為接受例外`)));
      ctx.toast(`已將 ${open.length} 項標記為接受例外`);
      return true;
    }
    if (act === 'a2-toggle-lock') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可鎖定或解鎖勤務格')) return true;
      if (writeBlocked(ctx, '鎖定或解鎖勤務格')) return true;
      const s = M.byId[d.sid];
      if (!s) return true;
      const nextLock = !s.lock;
      const ed = Object.assign({}, (ctx.D().edits || {})[s.id] || {}, { lock: nextLock });
      store.update(Object.assign({ ['edits/' + s.id]: ed }, ctx.logOp(s.area, `${ctx.slotName(s)} ${nextLock ? '鎖定' : '解除鎖定'}`)));
      ctx.toast(nextLock ? '已鎖定這一格' : '已解除鎖定');
      return true;
    }
    if (act === 'a2-toggle-cancel') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可調整勤務格是否需要')) return true;
      if (writeBlocked(ctx, '調整勤務格')) return true;
      const s = M.byId[d.sid];
      if (!s) return true;
      const nextCancel = !s.cancel;
      const ed = Object.assign({}, (ctx.D().edits || {})[s.id] || {}, { cancel: nextCancel });
      store.update(Object.assign({ ['edits/' + s.id]: ed }, ctx.logOp(s.area, `${ctx.slotName(s)} ${nextCancel ? '標為此日不需要' : '恢復排班'}`)));
      ctx.toast(nextCancel ? '已標為此日不需要' : '已恢復此格');
      return true;
    }

    // A3
    if (act === 'a3-chip') { CUI.a3.chip = d.v; ctx.render(); return true; }
    if (act === 'a3-sel') { CUI.a3.selPid = +d.pid; ctx.render(); scrollToInspector(); return true; }
    if (act === 'a3-show-all') { CUI.a3.showAllPeople = true; ctx.render(); return true; }
    if (act === 'a3-toggle-month') {
      const p = M.pById[+d.pid];
      if (!p) return true;
      if (!ctx.need(ctx.can(p.a, 'pov') || ctx.isAdmin(), '沒有權限修改此人月份狀態')) return true;
      if (writeBlocked(ctx, '修改人員狀態')) return true;
      const m = +d.m;
      const o = Object.assign({}, (ctx.D().pov || {})[p.id] || {});
      const cur = new Set((o.months || []).map(Number));
      if (cur.has(m)) cur.delete(m); else cur.add(m);
      const nextMonths = [...cur].sort((a, b) => a - b);
      if (nextMonths.length) {
        o.months = nextMonths;
        if (!o.status || o.status === '正常') o.status = '暫停一段時間';
      } else {
        delete o.months;
        if (o.status === '暫停一段時間') delete o.status;
      }
      // P-02：log 公開可讀，不寫月份或原因
      store.update(Object.assign({ ['pov/' + p.id]: Object.keys(o).length ? o : null }, ctx.logOp(p.a, `更新 ${p.n} 的人員狀態`)));
      return true;
    }
    if (act === 'a3-pre-subs') {
      const p = M.pById[+d.pid];
      if (!p) return true;
      if (!ctx.need(ctx.isAdmin() || ctx.can(p.a, 'jz'), '沒有權限預排替補人員')) return true;
      if (writeBlocked(ctx, '預排替補')) return true;
      const hits = findAffectedSlotsForPerson(ctx, p);
      const up = {};
      let cntDone = 0, grpSkipped = 0, noPerm = 0;
      const touched = new Set();
      for (const h of hits) {
        const s = h.s;
        // C-12：以每一格的負責區逐格檢查權限，沒有權限的格只計數、不寫入
        if (!ctx.isAdmin() && !ctx.can(s.area, s.groupKey ? kindOfGroup(s.groupKey) : 'jz')) { noPerm++; continue; }
        touched.add(s.area);
        if (s.groupKey) {
          if (p.off) {
            const sub = findSubstituteForSlot(ctx, p, s);
            up[`groups/${s.groupKey}/${p.id}`] = null;
            if (sub) {
              const pre = ctx.isPreFor(s.area);
              up[`groups/${s.groupKey}/${sub.c.id}`] = ctx.stamp(pre ? { pre: true } : null);
              cntDone++;
            }
          } else {
            grpSkipped++;
          }
          continue;
        }
        const sub = findSubstituteForSlot(ctx, p, s);
        up[`assign/${s.id}/${p.id}`] = null;
        if (window.TDRoles && window.TDRoles.slotMetaNulls) Object.assign(up, window.TDRoles.slotMetaNulls(ctx.D(), s.id, p.id)); // v23
        if (sub) {
          const pre = ctx.isPreFor(s.area);
          up[`assign/${s.id}/${sub.c.id}`] = ctx.stamp(pre ? { pre: true } : null);
          cntDone++;
        }
      }
      if (!Object.keys(up).length) {
        ctx.toast(noPerm ? `受影響的 ${noPerm} 格不屬於您可排的範圍，請總召處理` : grpSkipped ? '受影響勤務屬固定組別，請按「逐格處理」或進組別頁面調整' : '沒有可執行的替補異動');
        return true;
      }
      const undo = ctx.mkUndo(up);
      store.update(Object.assign(up, ctx.logOp(p.a, `為 ${p.n} 的勤務預排 ${cntDone} 位替補`, undo), ...[...touched].map((a) => ctx.touchArea(a))));
      ctx.toast(`已預排 ${cntDone} 位替補${grpSkipped ? `（另有 ${grpSkipped} 格屬固定組別）` : ''}${noPerm ? `（另有 ${noPerm} 格非您可排的範圍，未處理）` : ''}`);
      return true;
    }
    if (act === 'a3-inspect-hits') {
      const p = M.pById[+d.pid];
      if (!p) return true;
      const hits = findAffectedSlotsForPerson(ctx, p);
      if (hits.length) CUI.a2.selId = hits[0].s.id;
      CUI.a2.q = '';
      if (typeof location !== 'undefined') location.hash = '#/a2';
      else ctx.render();
      return true;
    }

    // A4
    if (act === 'a4-toggle-ver') { CUI.a4.verOpen = !CUI.a4.verOpen; ctx.render(); return true; }
    if (act === 'a4-reset-rules') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可還原預設規則')) return true;
      if (writeBlocked(ctx, '還原規則')) return true;
      const ok = typeof confirm === 'function' ? confirm('確定要將所有規則與兼職矩陣還原為預設值嗎？') : true;
      if (!ok) return true;
      store.update(Object.assign({ rules: null }, ctx.logOp('總召', '還原規則集為預設值')));
      ctx.toast('已還原預設規則');
      return true;
    }
    if (act === 'a4-export-json') {
      const payload = {
        version: '117-draft',
        exportedAt: new Date().toISOString(),
        baseVersion: ctx.BASE.version,
        rules: M.R
      };
      triggerDownload(`117規則草案_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload, null, 2), 'application/json');
      ctx.toast('已匯出 117 規則草案 JSON');
      return true;
    }
    if (act === 'a4-run-sim') {
      const rule = CUI.a4.simRule;
      const rawVal = CUI.a4.simVal;
      let patchP = null, patchSev = null;
      if (rule === 'P4b') patchSev = { P4b: rawVal || '注意' };
      else if (rule === 'allowCross') patchP = { allowCross: rawVal === 'true' || rawVal === true };
      else { const [lo, hi] = paramLimit(rule); patchP = { [rule]: Math.min(hi, Math.max(lo, Number(rawVal) || 0)) }; }
      CUI.a4.simResult = Object.assign({ rule, val: rawVal, patchP, patchSev }, simulateRulesDelta(ctx, patchP, patchSev));
      ctx.render();
      ctx.toast('已完成記憶體情境試算（未修改總表）');
      return true;
    }
    if (act === 'a4-apply-sim') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可套用規則變更')) return true;
      if (writeBlocked(ctx, '套用規則')) return true;
      const sr = CUI.a4.simResult;
      if (!sr) return true;
      const up = {};
      if (sr.patchP) for (const k in sr.patchP) up['rules/p/' + k] = sr.patchP[k];
      if (sr.patchSev) for (const k in sr.patchSev) up['rules/sev/' + k] = sr.patchSev[k];
      store.update(Object.assign(up, ctx.logOp('總召', `試算確認套用規則：${sr.rule} = ${sr.val}`)));
      CUI.a4.simResult = null;
      ctx.toast('已套用試算結果至規則集');
      return true;
    }

    // A5
    if (act === 'a5-ack-all-viol') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可批量標為接受例外')) return true;
      if (writeBlocked(ctx, '標記接受例外')) return true;
      const { openViols } = buildA5Checks(ctx);
      if (!openViols.length) { ctx.toast('目前沒有未決違規'); return true; }
      const up = {};
      for (const c of openViols) {
        up['acks/' + c.key] = { st: '接受例外', by: String(ctx.me().name || '').slice(0, 40), at: Date.now(), note: '定版前統一標為接受例外' };
      }
      store.update(Object.assign(up, ctx.logOp('總召', `定版前將 ${openViols.length} 筆未決違規標為接受例外`)));
      ctx.toast(`已將 ${openViols.length} 筆違規標為接受例外`);
      return true;
    }
    if (act === 'a5-preview') { CUI.a5.previewMode = CUI.a5.previewMode === 'preview' ? '' : 'preview'; ctx.render(); return true; }
    if (act === 'a5-close-preview') { CUI.a5.previewMode = ''; ctx.render(); return true; }
    if (act === 'a5-exec-print') {
      if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
      ctx.toast('已開啟列印預覽');
      return true;
    }
    if (act === 'a5-draft-pdf') {
      CUI.a5.previewMode = 'draft';
      ctx.render();
      if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
      ctx.toast('已開啟草稿浮水印 PDF 列印');
      return true;
    }
    if (act === 'a5-print-book') {
      CUI.a5.previewMode = (ctx.D().meta || {}).published ? 'final' : 'preview';
      ctx.render();
      if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
      return true;
    }
    if (act === 'a5-print-single') {
      CUI.a5.previewMode = 'single';
      ctx.render();
      if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
      return true;
    }
    if (act === 'a5-print-areas') {
      CUI.a5.previewMode = 'areas';
      ctx.render();
      if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
      return true;
    }
    if (act === 'a5-export-csv') {
      exportA5Csv(ctx);
      return true;
    }
    if (act === 'a5-export-roster') {
      exportRosterCsv(ctx);
      return true;
    }
    if (act === 'a5-publish') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可執行定版')) return true;
      if (isPub(ctx)) { ctx.toast('目前已是定版狀態'); return true; }
      // C-13：仍有未確認預排時預設阻擋；逐區寫下備案才放行
      const pre = preSummary(ctx);
      const notes = CUI.a5.preNotes || {};
      const missing = Object.keys(pre.byArea).filter((a) => !String(notes[a] || '').trim());
      if (missing.length) {
        ctx.toast(`尚有 ${pre.total} 筆預排未由區長確認（${missing.map((a) => `${a} ${pre.byArea[a]} 筆`).join('、')}），不能定版。請區長先確認，或在「定版前檢查」下方逐區填寫備案後再定版。`);
        ctx.render();
        return true;
      }
      const { openViols } = buildA5Checks(ctx);
      const hist = Object.keys((ctx.D().meta || {}).publishedHistory || {}).length;
      const ver = `116 定版 v1.${hist}`;
      if (typeof confirm === 'function') {
        const warn = openViols.length ? `目前尚有 ${openViols.length} 筆未處理違規，建議先標為「接受例外」。\n` : '';
        if (!confirm(`${warn}確定要鎖定為「${ver}」嗎？鎖定後 A1–A4 與提案採用都會停用，之後的異動走調度台並留紀錄。`)) return true;
      }
      const live = M.slots.filter((s) => !s.cancel);
      const totalGot = live.reduce((acc, s) => acc + M.asg[s.id].p.length, 0);
      const preNotes = {};
      for (const a of Object.keys(pre.byArea)) preNotes[a] = { n: pre.byArea[a], note: String(notes[a] || '').trim().slice(0, 100) };
      const pubObj = {
        version: ver,
        draftVersionAtPublish: ctx.draftVer(), // C-20：解除定版時還原
        at: Date.now(),
        by: ctx.me().name,
        uid: ctx.me().uid,
        printDate: CUI.a5.printDate,
        snapshotCounts: { slots: live.length, assigned: totalGot, people: M.people.length },
        slotDigest: buildSlotDigest(M)
      };
      if (Object.keys(preNotes).length) pubObj.preNotes = preNotes;
      const msg = `定版鎖定為 ${ver}` + (pre.total ? `（含 ${pre.total} 筆未確認預排，已逐區備案）` : '');
      store.update(Object.assign({ 'meta/published': pubObj, 'meta/version': ver }, ctx.logOp('總召', msg)));
      CUI.a5.preNotes = {};
      ctx.toast(`已定版鎖定為 ${ver}`);
      return true;
    }
    if (act === 'a5-unpublish') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可解除定版')) return true;
      const pub = (ctx.D().meta || {}).published;
      if (!pub) { ctx.toast('目前沒有定版'); return true; }
      if (typeof confirm === 'function' && !confirm('解除定版鎖定？定版基準會被移除（只留一筆歷史紀錄），總表恢復為可修訂的草案，草案版號還原為定版前的版本。')) return true;
      const restore = pub.draftVersionAtPublish || 'v9.3';
      const up = {
        'meta/published': null,
        'meta/version': restore,
        ['meta/publishedHistory/' + (+pub.at || Date.now())]: { version: String(pub.version || ''), at: +pub.at || 0, by: String(pub.by || '').slice(0, 40), unAt: Date.now(), unBy: String(ctx.me().name || '').slice(0, 40), draftVersionAtPublish: restore }
      };
      store.update(Object.assign(up, ctx.logOp('總召', `解除定版鎖定（${pub.version || ''}），草案版號還原為 ${restore}`)));
      ctx.toast('已解除定版鎖定');
      return true;
    }

    return false;
  }

  function handleChange(actChange, target, d, ev, ctx) {
    if (actChange && /^a2-/.test(actChange) && useDraft(ctx)) return ctx.adj.scope(() => handleChangeIn(actChange, target, d, ev, ctx));
    return handleChangeIn(actChange, target, d, ev, ctx);
  }
  function handleChangeIn(actChange, target, d, ev, ctx) {
    if (!actChange) return false;
    const { E, M, store } = ctx;

    // A1
    if (actChange === 'a1-opt') { CUI.a1[d.k] = target.value; ctx.render(); return true; }
    if (actChange === 'a1-chk') { CUI.a1[d.k] = !!target.checked; ctx.render(); return true; }

    // A2
    if (actChange === 'a2-ns-opt') { CUI.a2.ns = Object.assign({}, CUI.a2.ns || {}, { [d.k]: target.value }); ctx.render(); return true; }
    if (actChange === 'a2-area' || actChange === 'a2-cat' || actChange === 'a2-only') {
      const k = actChange.slice(3);
      const F = d.pane === 'L' || d.pane === 'R' ? CUI.a2.dual[d.pane] : CUI.a2; // v25 雙表各自篩選
      F[k] = target.value; ctx.render(); return true;
    }
    if (actChange === 'a2-pub-notify') { CUI.a2.notifyOff = Object.assign({}, CUI.a2.notifyOff, { [d.area]: !target.checked }); ctx.render(); return true; }
    if (actChange === 'a2-cross') { CUI.a2.crossCands = !!target.checked; ctx.render(); return true; }
    if (actChange === 'a2-jt-need') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可調整人數與名額')) { ctx.render(); return true; }
      if (writeBlocked(ctx, '調整名額')) { ctx.render(); return true; }
      const s = M.byId[d.sid];
      if (!s) return true;
      const n = Math.round(+target.value);
      if (!(target.value !== '' && n >= 0 && n <= 200)) { ctx.toast('名額請輸入 0–200 的整數'); ctx.render(); return true; }
      const old = +s.need || 0;
      if (n === old) return true;
      const nWord = s.joint ? '名額' : '需要人數'; // v25 非合作格也可在檢視器調整需要人數
      store.update(Object.assign({ [(isExtraSlot(ctx, s) ? 'extra/' : 'edits/') + s.id + '/need']: n }, ctx.logOp(s.area, `${ctx.slotName(s)} ${nWord} ${s.area} ${old}→${n}`)));
      ctx.toast(`${s.area} ${nWord} ${old}→${n}`);
      return true;
    }
    if (actChange === 'a2-set-area') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可改派勤務格負責區')) { ctx.render(); return true; }
      if (writeBlocked(ctx, '改派負責區')) { ctx.render(); return true; }
      const s = M.byId[d.sid];
      if (!s) return true;
      const newArea = target.value;
      if (!jtFilterAreaOpts(ctx, s, [newArea]).length) { ctx.toast(`${newArea} 已是同一合作格的分擔單位，請改選其他區`); ctx.render(); return true; }
      const prevEd = Object.assign({}, (ctx.D().edits || {})[s.id] || {});
      const nextEd = Object.assign({}, prevEd);
      const base = baseSlotOf(ctx, s.id);
      if (base && newArea === base.area) {
        // C-10：改回原負責區＝還原基準（不留 area/grp 覆寫），原本的組別跟著回來
        delete nextEd.area; delete nextEd.grp;
      } else {
        nextEd.area = newArea;
        nextEd.grp = E.defaultGroupForAreaCat(newArea, s.cat) || '';
      }
      // 改派紀錄附上兩區的人均需求變化，協調時可直接看出負擔怎麼移動
      let loadTxt = '';
      try {
        const sh = E.areaLoadShift(E.areaLoad(M), s, M, newArea);
        const seg = [sh.from, sh.to].filter((x) => x && x.perCap != null).map((x) => `${x.area} ${x.perCap.toFixed(2)}→${x.perCap2.toFixed(2)}`);
        if (seg.length) loadTxt = `（人均需求 ${seg.join('、')}）`;
      } catch (e) { /* 只影響紀錄文字 */ }
      store.update(Object.assign({ ['edits/' + s.id]: Object.keys(nextEd).length ? nextEd : null }, ctx.logOp(newArea, `${ctx.slotName(s)} 改派負責區：${s.area} → ${newArea}${loadTxt}`)));
      ctx.toast(`已改派為 ${newArea}`);
      return true;
    }
    if (actChange === 'a2-set-grp') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可調整組別')) { ctx.render(); return true; }
      if (writeBlocked(ctx, '調整組別')) { ctx.render(); return true; }
      const s = M.byId[d.sid];
      if (!s) return true;
      const prevEd = (ctx.D().edits || {})[s.id] || {};
      const nextEd = Object.assign({}, prevEd, { grp: target.value });
      store.update(Object.assign({ ['edits/' + s.id]: nextEd }, ctx.logOp(s.area, `${ctx.slotName(s)} 調整組別為 ${target.value || '無'}`)));
      ctx.toast('已更新組別');
      return true;
    }
    if (actChange === 'a2-set-loc') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可調整地點')) { ctx.render(); return true; }
      if (writeBlocked(ctx, '調整地點')) { ctx.render(); return true; }
      const s = M.byId[d.sid];
      if (!s) return true;
      const prevEd = (ctx.D().edits || {})[s.id] || {};
      const nextEd = Object.assign({}, prevEd, { loc: target.value });
      store.update(Object.assign({ ['edits/' + s.id]: nextEd }, ctx.logOp(s.area, `${ctx.slotName(s)} 調整地點為 ${target.value}`)));
      ctx.toast(`已更新地點為 ${target.value}`);
      return true;
    }

    // A3
    if (actChange === 'a3-area') { CUI.a3.area = target.value; ctx.render(); return true; }
    if (actChange === 'a3-pov') {
      const p = M.pById[+d.pid];
      if (!p) return true;
      if (!ctx.need(ctx.can(p.a, 'pov') || ctx.isAdmin(), '沒有權限修改此人狀態')) { ctx.render(); return true; }
      if (writeBlocked(ctx, '修改人員狀態')) { ctx.render(); return true; }
      const o = Object.assign({}, (ctx.D().pov || {})[p.id] || {});
      const k = d.k;
      const val = target.value;
      // status 與 months／cap／wdCap／off 保持一致；engine 讀 months／cap／wdCap／off（以及 status 的只排假日／不再排班／新人見習）
      if (k === 'months') {
        const ms = val.split(/[\s,，、]+/).map(Number).filter((n) => n >= 1 && n <= 12);
        o.months = [...new Set(ms)].sort((a, b) => a - b);
        if (o.months.length) { if (!o.status || o.status === '正常') o.status = '暫停一段時間'; }
        else if (o.status === '暫停一段時間') delete o.status;
      } else if (k === 'cap') {
        if (val === '') { delete o.cap; if (o.status === '限量') delete o.status; }
        else {
          const n = Math.round(+val);
          if (!(n >= 1 && n <= 30)) {
            ctx.toast('全年上限請輸入 1–30 次；不要再排這個人請改選「不再排班」');
            ctx.render();
            return true;
          }
          o.cap = n;
          if (!o.status || o.status === '正常') o.status = '限量';
        }
      } else if (k === 'wdCap') {
        if (val === '') { delete o.wdCap; if (o.status === '只排假日') delete o.status; }
        else {
          const n = Math.round(+val);
          if (!(n >= 0 && n <= 10)) { ctx.render(); return true; }
          o.wdCap = n;
          if (n === 0 && (!o.status || o.status === '正常')) o.status = '只排假日';
          else if (n > 0 && o.status === '只排假日') delete o.status;
        }
      } else if (k === 'status') {
        if (!['正常', '限量', '暫停一段時間', '只排假日', '新人見習', '不再排班'].includes(val)) { ctx.render(); return true; }
        if (o.status === '只排假日' && val !== '只排假日' && o.wdCap === 0) delete o.wdCap;
        o.off = val === '不再排班';
        if (val === '正常') delete o.status; else o.status = val;
        if (val === '只排假日') o.wdCap = 0;
      } else if (k === 'seats') {
        if (val === '') delete o.seats;
        else {
          const n = Math.round(+val);
          if (!(n >= 0 && n <= 8)) { ctx.toast('載客數請輸入 0–8'); ctx.render(); return true; }
          o.seats = n;
        }
      } else if (k === 'stamina') {
        if (!['一般', '輕工作', '以坐著為主'].includes(val)) { ctx.render(); return true; }
        if (val === '一般') delete o.stamina; else o.stamina = val;
      } else if (k === 'trans') {
        if (val !== '' && !['需要接送', '自行前往', '會開車、可載人'].includes(val)) { ctx.render(); return true; }
        o.trans = val;
      } else if (k === 'work') {
        if (!['', '上班中', '退休／自由', '學生'].includes(val)) { ctx.render(); return true; }
        o.work = val;
      } else if (k === 'unav' || k === 'note') {
        o[k] = String(val).slice(0, 300);
      } else {
        ctx.render();
        return true;
      }
      for (const key of Object.keys(o)) {
        if (o[key] === '' || o[key] === false || (Array.isArray(o[key]) && !o[key].length)) delete o[key];
      }
      store.update(Object.assign({ ['pov/' + p.id]: Object.keys(o).length ? o : null }, ctx.logOp(p.a, `更新 ${p.n} 的人員狀態`)));
      ctx.toast(`已更新 ${p.n} 的狀態`);
      return true;
    }

    // A4
    if (actChange === 'a4-toggle') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可修改規則')) { ctx.render(); return true; }
      if (writeBlocked(ctx, '修改規則')) { ctx.render(); return true; }
      const rid = d.rule;
      if (target.checked) {
        const defSev = E.defaultRules().sev[rid] || '注意';
        const nextSev = CUI.a4.prevSev[rid] || (defSev === '關閉' ? '注意' : defSev);
        store.update(Object.assign({ ['rules/sev/' + rid]: nextSev }, ctx.logOp('總召', `啟用規則 ${rid}（${nextSev}）`)));
      } else {
        CUI.a4.prevSev[rid] = M.R.sev[rid] || '注意';
        store.update(Object.assign({ ['rules/sev/' + rid]: '關閉' }, ctx.logOp('總召', `關閉規則 ${rid}`)));
      }
      return true;
    }
    if (actChange === 'a4-sev') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可修改規則嚴重度')) { ctx.render(); return true; }
      if (writeBlocked(ctx, '修改規則')) { ctx.render(); return true; }
      const rid = d.rule;
      if (!['違規', '注意', '關閉'].includes(target.value)) { ctx.render(); return true; }
      store.update(Object.assign({ ['rules/sev/' + rid]: target.value }, ctx.logOp('總召', `規則 ${rid} 嚴重度設為 ${target.value}`)));
      return true;
    }
    if (actChange === 'a4-param') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可修改規則參數')) { ctx.render(); return true; }
      if (writeBlocked(ctx, '修改規則')) { ctx.render(); return true; }
      const pk = d.param;
      const ptype = d.ptype;
      let val;
      if (ptype === 'bool') val = !!target.checked;
      else if (ptype === 'num') {
        const [lo, hi] = paramLimit(pk);
        if (target.value === '') {
          val = E.defaultRules().p[pk];
          ctx.toast(`空白不可存：已改回預設值 ${val}`);
        } else {
          val = Number(target.value);
          if (!Number.isFinite(val) || val < lo || val > hi) { ctx.toast(`此參數請輸入 ${lo}–${hi} 之間的數字`); ctx.render(); return true; }
          if (pk !== 'shortRatio') val = Math.round(val);
        }
      } else if (ptype === 'sel') val = String(target.value);
      else val = String(target.value).slice(0, 80);
      store.update(Object.assign({ ['rules/p/' + pk]: val }, ctx.logOp('總召', `調整規則參數 ${pk} = ${val}`)));
      return true;
    }
    if (actChange === 'a4-mx') {
      if (!ctx.need(ctx.isAdmin(), '只有總召可修改同日兼職矩陣')) { ctx.render(); return true; }
      if (writeBlocked(ctx, '修改兼職矩陣')) { ctx.render(); return true; }
      if (!['違規', '注意', '允許'].includes(target.value)) { ctx.render(); return true; }
      const [a, b] = String(d.pair || '').split('|');
      if (!a || !b) return true;
      const up = {
        [`rules/mx/${a}|${b}`]: target.value,
        [`rules/mx/${b}|${a}`]: target.value
      };
      store.update(Object.assign(up, ctx.logOp('總召', `同日兼職 ${a}＋${b} 設為 ${target.value}`)));
      return true;
    }
    if (actChange === 'a4-sim-rule') {
      CUI.a4.simRule = target.value;
      CUI.a4.simVal = target.value === 'P4b' ? '注意' : target.value === 'allowCross' ? 'true' : String(M.R.p[target.value] ?? '2');
      CUI.a4.simResult = null;
      ctx.render();
      return true;
    }
    if (actChange === 'a4-sim-val') {
      CUI.a4.simVal = target.value;
      return true;
    }

    // A5
    if (actChange === 'a5-pre-note') { CUI.a5.preNotes = Object.assign({}, CUI.a5.preNotes || {}, { [d.area]: String(target.value || '').slice(0, 100) }); ctx.render(); return true; }
    if (actChange === 'a5-ch') { CUI.a5.chapters[d.ch] = !!target.checked; ctx.render(); return true; }
    if (actChange === 'a5-opt') { CUI.a5[d.k] = target.value; ctx.render(); return true; }
    if (actChange === 'a5-chk') { CUI.a5[d.k] = !!target.checked; ctx.render(); return true; }

    return false;
  }

  function handleSearchInput(k, val, ctx) {
    if (k === 'a2Q') {
      CUI.a2.q = String(val || '').trim();
      if (typeof document !== 'undefined') {
        const el = document.getElementById('a2List');
        if (el) el.innerHTML = a2Scope(ctx, () => renderA2List(ctx));
      }
      return true;
    }
    if (k === 'a2QL' || k === 'a2QR') { // v25 雙表各自搜尋
      const side = k.slice(3);
      CUI.a2.dual[side].q = String(val || '').trim();
      if (typeof document !== 'undefined') {
        const el = document.getElementById('a2Pane' + side), cn = document.getElementById('a2PaneCnt' + side);
        if (el) a2Scope(ctx, () => {
          const r = renderA2PaneList(ctx, side, buildIndexes(ctx).bySlot);
          el.innerHTML = r.html;
          if (cn) cn.textContent = `${r.count} 格 · 違規 ${r.v} · 注意 ${r.n}`;
        });
      }
      return true;
    }
    if (k === 'a3Q') {
      CUI.a3.q = String(val || '').trim();
      if (typeof document !== 'undefined') {
        const el = document.getElementById('a3List');
        if (el) el.innerHTML = renderA3List(ctx);
      }
      return true;
    }
    return false;
  }

  function renderRoute(routeName, arg, ctx) {
    if (!ctx || !ctx.M) return '<div class="empty">資料載入中…</div>';
    if (routeName === 'overview') return renderOverview(ctx);
    if (routeName === 'a1') return renderA1(ctx);
    if (routeName === 'a2') return renderA2(ctx);
    if (routeName === 'a3') return renderA3(ctx);
    if (routeName === 'a4') return renderA4(ctx);
    if (routeName === 'a5') return renderA5(ctx);
    return '';
  }

  const TDConsole = {
    ROUTES,
    renderRoute,
    handleClick,
    handleChange,
    handleSearchInput,
    fmtPrintName,
    computeAreaDelta,
    renderAreaLoad,
    loadNoteHtml,
    simulateRulesDelta,
    QRGen,
    // v25：雙表互換細項對話框（app.js 的抽屜焦點管理與 Esc 關閉）
    sheetKey: (v) => (v === 'a2' && CUI.a2.mode === 'dual' && CUI.a2.dlg ? 'a2d' + CUI.a2.dlg : ''),
    closeSheet: () => { if (CUI.a2.dlg) { CUI.a2.dlg = ''; return true; } return false; },
    fmtLunar,
    _ui: CUI
  };

  (typeof window !== 'undefined' ? window : globalThis).TDConsole = TDConsole;
  if (typeof module !== 'undefined') module.exports = TDConsole;
})();
