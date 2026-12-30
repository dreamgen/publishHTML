/* 講師愿力表系統 — 母堂呈表列印模組（單聯 A4 橫式／雙聯 A4 直式，資料版／空白手寫版）
 * 講師端 (pwa.js) 與管理端 (app.js) 共用。
 */
(function (global) {
  'use strict';

  const { computeKrProgress, computeGoalStats, computeLecturerStats } = global.VowEngine;
  const YEAR = (global.VOW_CONFIG && global.VOW_CONFIG.year) || new Date().getFullYear();

  const TYPE_SHORT = {
    PERCENT: '百分比',
    COUNT: '次數',
    PERIODIC: '週期',
    MILESTONE: '里程碑',
    QUALITATIVE: '自評'
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** 純文字星等：★ 實心、½ 半顆、☆ 空心（取代舊版半星與空星同字的問題） */
  function starStr(stars) {
    const s = Number(stars) || 0;
    const full = Math.floor(s);
    const half = s - full >= 0.5 ? 1 : 0;
    return '★'.repeat(full) + (half ? '½' : '') + '☆'.repeat(Math.max(0, 5 - full - half));
  }

  function typeLine(kr) {
    const short = TYPE_SHORT[kr.type] || '百分比';
    if (kr.type === 'COUNT') return `${short} · 目標 ${kr.targetValue || 10} ${kr.unitLabel || '次'}`;
    if (kr.type === 'PERIODIC') return `${short} · 期限 ${kr.durationMonths || kr.targetValue || 12} 個月`;
    if (kr.type === 'MILESTONE') return `${short} · ${(kr.milestones && kr.milestones.length) || kr.targetValue || 4} 階段`;
    if (kr.type === 'QUALITATIVE') return `${short} · 1～5 分`;
    return `${short} · 0～100%`;
  }

  function monthValue(kr, m) {
    const raw = kr.monthlyValues ? kr.monthlyValues[m] : undefined;
    if (raw === undefined || raw === null || raw === '') return '';
    const n = Number(raw);
    if (kr.type === 'PERCENT') return String(n);
    if (kr.type === 'COUNT') return String(n);
    if (kr.type === 'PERIODIC') return n >= 100 ? '✓' : (n >= 50 ? '△' : '✗');
    if (kr.type === 'MILESTONE') return n > 0 ? `S${n}` : '';
    if (kr.type === 'QUALITATIVE') return n > 0 ? String(n) : '';
    return String(n);
  }

  function blankGoals() {
    return [1, 2, 3].map(() => ({ title: '', krs: [{ blank: true }, { blank: true }] }));
  }

  function line(width) {
    return `<span class="vp-line" style="width:${width}"></span>`;
  }

  // 目前這次列印的選項（標題、勉勵等），由 render() 設定
  let cur = { title: '講師精進愿力表', subtitle: `${YEAR} 年度 · 法會呈表`, notes: {} };
  function subtitleText() {
    return String(cur.subtitle || '').replace(/\{年度\}/g, String(cur.year || YEAR));
  }
  function noteHtml(lec, blank) {
    const t = !blank && cur.notes && lec && cur.notes[lec.id];
    return t ? `<div class="vp-note">${esc(t)}</div>` : '';
  }

  function headerHtml(lec, blank, tag) {
    const overall = blank ? null : computeLecturerStats(lec);
    return `
      <div class="vp-head">
        <div class="vp-head-l">${esc(subtitleText())}</div>
        <h1 class="vp-title">${esc(cur.title || '講師精進愿力表')}</h1>
        <div class="vp-head-r"><span class="vp-tag">${esc(tag)}</span></div>
      </div>
      <div class="vp-info">
        ${global.VowTeam.noUnit ? '' : `<div><span>單位</span><strong>${blank ? line('22mm') : esc(lec.unit)}</strong></div>`}
        <div><span>講師</span><strong>${blank ? line('22mm') : esc(lec.name)}</strong></div>
        <div class="vp-info-wide"><span>核心精進愿景</span><strong class="vp-serif">${blank ? line('60mm') : esc(lec.coreVision)}</strong></div>
        ${overall ? `<div><span>年度總評</span><strong>${starStr(overall.stars)} ${overall.stars.toFixed(1)} 星 · ${overall.rate}%</strong></div>` : ''}
      </div>
    `;
  }

  function monthsHead() {
    return Array.from({ length: 12 }, (_, i) => `<th class="vp-m">${i + 1}</th>`).join('');
  }

  function monthCells(kr) {
    return Array.from({ length: 12 }, (_, i) => `<td class="vp-m">${kr.blank ? '' : esc(monthValue(kr, i + 1))}</td>`).join('');
  }

  function goalCell(goal, blank, rowspan, compact) {
    if (blank) {
      return `<td rowspan="${rowspan}" class="vp-goal"><div class="vp-goal-t"></div><div class="vp-sub">☆☆☆☆☆　　%</div></td>`;
    }
    const st = computeGoalStats(goal);
    return `
      <td rowspan="${rowspan}" class="vp-goal">
        <div class="vp-goal-t">${esc(goal.title)}</div>
        <div class="vp-goal-s">${starStr(st.stars)} ${st.stars.toFixed(1)}</div>
        <div class="vp-sub">${st.rate}%${compact ? '' : ` · ${esc(st.badge)}`}</div>
      </td>`;
  }

  function countRows(goals) {
    return goals.reduce((a, g) => a + Math.max(1, (g.krs || []).length), 0);
  }

  function singleSheet(lec, blank) {
    const goals = blank ? blankGoals() : (lec.goals || []);
    const rows = countRows(goals);
    let body = '';
    goals.forEach((goal, gi) => {
      const krs = (goal.krs && goal.krs.length) ? goal.krs : [{ blank: true }];
      krs.forEach((kr, ki) => {
        const first = ki === 0;
        body += `
          <tr class="${first && gi > 0 ? 'vp-goal-start' : ''}">
            ${first ? `<td rowspan="${krs.length}" class="vp-n">${gi + 1}</td>` : ''}
            ${first ? goalCell(goal, blank, krs.length, false) : ''}
            <td class="vp-kr">${kr.blank
              ? `<div class="vp-kr-t"></div><div class="vp-sub">型態代號＿　目標＿＿＿</div>`
              : `<div class="vp-kr-t">${esc(kr.title)}</div><div class="vp-sub">${esc(typeLine(kr))}</div>`}</td>
            <td class="vp-p">${kr.blank ? '%' : `${computeKrProgress(kr, 12)}%`}</td>
            <td class="vp-txt">${kr.blank ? '' : esc(kr.action)}</td>
            <td class="vp-txt vp-muted">${kr.blank ? '' : esc(kr.reason)}</td>
            ${monthCells(kr)}
          </tr>`;
      });
    });

    const code = blank ? 'VOW-＿＿＿＿' : esc(lec.bindCode || lec.id);
    return `
      <section class="vp-sheet vp-single ${rows > 9 ? 'vp-dense' : ''} ${blank ? 'vp-blank' : ''}">
        ${headerHtml(lec, blank, '單聯')}
        <table class="vp-table">
          <colgroup>
            <col style="width:6mm"><col style="width:32mm"><col style="width:42mm"><col style="width:11mm">
            <col style="width:44mm"><col style="width:40mm">
            ${'<col>'.repeat(12)}
          </colgroup>
          <thead>
            <tr>
              <th rowspan="2">項</th><th rowspan="2">目標 · 五星評比</th><th rowspan="2">關鍵成果（小目標）</th>
              <th rowspan="2">進度</th><th rowspan="2">實際做法</th><th rowspan="2">原因與考量</th>
              <th colspan="12">每月回報紀錄</th>
            </tr>
            <tr>${monthsHead()}</tr>
          </thead>
          <tbody>${body}</tbody>
        </table>
        <div class="vp-legend">${blank
          ? '型態代號：A 百分比　B 累積次數　C 週期達成（填期限月數）　D 階段里程碑　E 心得自評（1～5 分）'
          : '每月紀錄：百分比型填當月 %　次數型填當月數量　週期型 ✓ 達成　△ 進行中　✗ 未執行　里程碑 S1～S4 為完成階段　自評型填 1～5 分'}</div>
        <div class="vp-foot vp-foot-3">
          <div class="vp-box">
            <strong>平時回報</strong>
            <div>加入 LINE 官方帳號「${esc(global.VowTeam.current.oaName)}」，輸入綁定碼 <b>${code}</b>，每月即可自行更新進度與心得。</div>
          </div>
          <div class="vp-box"><strong>點傳師／${global.VowTeam.noUnit ? '' : '單位'}負責人勉勵</strong>${noteHtml(lec, blank)}</div>
          <div class="vp-box vp-sign">
            <strong>立愿講師親筆簽名（呈上母堂）</strong>
            <div class="vp-sign-row"><span class="vp-sign-line"></span><span>${YEAR} 年 ＿＿ 月 ＿＿ 日</span></div>
          </div>
        </div>
      </section>`;
  }

  /** 個人 QR Code：未綁定時帶綁定碼，已綁定時直接打開愿力表；沒有 LIFF 或空白表就不印 */
  function qrHtml(lec, blank) {
    const id = (global.VOW_CONFIG || {}).liffId;
    if (blank || !id || !global.qrcode) return '';
    const qr = global.qrcode(0, 'M');
    const q = { ...(!lec.lineUid && lec.bindCode ? { bind: lec.bindCode } : {}), team: global.VowTeam.current.id };
    qr.addData(`https://liff.line.me/${id}?${new URLSearchParams(q)}`);
    qr.make();
    return `<div class="vp-qr">${qr.createSvgTag({ cellSize: 2, margin: 4, scalable: true })}</div>`;
  }

  function dualHalf(lec, blank, which) {
    const goals = blank ? blankGoals() : (lec.goals || []);
    let body = '';
    goals.forEach((goal, gi) => {
      const krs = (goal.krs && goal.krs.length) ? goal.krs : [{ blank: true }];
      krs.forEach((kr, ki) => {
        const first = ki === 0;
        const sub = kr.blank ? '型態代號＿　目標＿＿＿' : `${typeLine(kr)}${kr.action ? `｜${kr.action}` : ''}`;
        body += `
          <tr class="${first && gi > 0 ? 'vp-goal-start' : ''}">
            ${first ? `<td rowspan="${krs.length}" class="vp-n">${gi + 1}</td>` : ''}
            ${first ? goalCell(goal, blank, krs.length, true) : ''}
            <td class="vp-kr"><div class="vp-kr-t">${kr.blank ? '' : esc(kr.title)}</div><div class="vp-sub">${esc(sub)}</div></td>
            <td class="vp-p">${kr.blank ? '%' : `${computeKrProgress(kr, 12)}%`}</td>
            ${monthCells(kr)}
          </tr>`;
      });
    });
    const code = blank ? 'VOW-＿＿＿' : esc(lec.bindCode || lec.id);
    const qr = which === 1 ? '' : qrHtml(lec, blank);
    const foot = which === 1
      ? `<div class="vp-foot vp-foot-2">
           <div class="vp-box"><strong>點傳師／${global.VowTeam.noUnit ? '' : '單位'}負責人勉勵</strong>${noteHtml(lec, blank)}</div>
           <div class="vp-box vp-sign"><strong>立愿講師親筆簽名</strong><div class="vp-sign-row"><span class="vp-sign-line"></span><span>${YEAR} 年 ＿ 月 ＿ 日</span></div></div>
         </div>`
      : `<div class="vp-foot vp-box vp-keep">
           <div><strong>講師留存聯</strong>　貼在書桌或經書夾，隨時對照進度。<br>平時回報：${qr ? `手機掃右上角 QR Code，${lec.lineUid ? '打開愿力表' : '確認姓名後送出綁定'}。` : '加入 LINE 官方帳號「${esc(global.VowTeam.current.oaName)}」，輸入綁定碼即可。'}</div>
           <div class="vp-code"><small>綁定碼</small><b>${code}</b></div>
         </div>`;
    return `
      <div class="vp-half ${qr ? 'vp-has-qr' : ''}">
        ${qr}
        ${headerHtml(lec, blank, which === 1 ? '第一聯　呈母堂' : '第二聯　講師留存')}
        <table class="vp-table">
          <colgroup><col style="width:5mm"><col style="width:28mm"><col style="width:56mm"><col style="width:10mm">${'<col>'.repeat(12)}</colgroup>
          <thead><tr><th>項</th><th>目標 · 評比</th><th>關鍵成果 · 做法</th><th>進度</th>${monthsHead()}</tr></thead>
          <tbody>${body}</tbody>
        </table>
        <div class="vp-legend">${blank
          ? '型態代號：A 百分比　B 累積次數　C 週期達成（填期限月數）　D 階段里程碑　E 心得自評（1～5 分）'
          : '每月紀錄：百分比填當月 %　次數填當月數量　週期 ✓ 達成 △ 進行中 ✗ 未執行　里程碑 S1～S4　自評 1～5 分'}</div>
        ${foot}
      </div>`;
  }

  function dualSheet(lec, blank) {
    const rows = countRows(blank ? blankGoals() : (lec.goals || []));
    return `
      <section class="vp-sheet vp-dual ${rows > 7 ? 'vp-dense' : ''} ${blank ? 'vp-blank' : ''}">
        ${dualHalf(lec, blank, 1)}
        <div class="vp-cut" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path stroke-linecap="round" d="M8.5 7.5L20 18M8.5 16.5L20 6"/></svg>
          <span class="vp-cut-line"></span><span>沿虛線裁開</span><span class="vp-cut-line vp-cut-short"></span>
        </div>
        ${dualHalf(lec, blank, 2)}
      </section>`;
  }

  /** 單位彙總頁：人數、回報率、星級分布與名單 */
  function summarySheet(unit, list, layout) {
    const rows = list.map((l) => ({ l, st: computeLecturerStats(l) }));
    const avg = rows.length ? Math.round(rows.reduce((a, r) => a + r.st.rate, 0) / rows.length) : 0;
    const dist = [5, 4, 3, 2, 1, 0].map((n) => ({ n, c: rows.filter((r) => Math.floor(r.st.stars) === n).length }));
    const now = new Date();
    const lastM = global.VowEngine.previousMonth(YEAR, now);
    const reported = list.filter((l) => {
      const st = global.VowEngine.reportStatus ? global.VowEngine.reportStatus(l, lastM) : 'todo';
      return st === 'done' || st === 'part';
    }).length;
    return `
      <section class="vp-sheet vp-${layout === 'dual' ? 'dual' : 'single'} vp-summary">
        <div class="vp-head">
          <div class="vp-head-l">${esc(subtitleText())}</div>
          <h1 class="vp-title">${global.VowTeam.noUnit ? esc(global.VowTeam.current.name) : `${esc(unit)} · 單位彙總`}</h1>
          <div class="vp-head-r"><span class="vp-tag">彙總頁</span></div>
        </div>
        <div class="vp-sum-kpis">
          <div><span>立愿講師</span><b>${list.length}</b><small>位</small></div>
          <div><span>平均達成率</span><b>${avg}</b><small>%</small></div>
          <div><span>${lastM} 月有回報</span><b>${reported}</b><small>/ ${list.length} 位</small></div>
          <div class="vp-sum-dist"><span>星級分布</span>${dist.map((d) => `<em>${d.n ? '★'.repeat(d.n) : '未滿 1 星'}　${d.c} 位</em>`).join('')}</div>
        </div>
        <table class="vp-table vp-sum-table">
          <thead><tr><th>#</th><th>講師</th><th>立愿方式</th><th>目標數</th><th>小目標數</th><th>年度達成率</th><th>星級</th><th>稱號</th></tr></thead>
          <tbody>${rows.map((r, i) => `<tr><td class="vp-n">${i + 1}</td><td>${esc(r.l.name)}</td><td>${r.l.inputMode === 'paper' ? '紙本組' : '電子'}</td><td class="vp-p">${(r.l.goals || []).length}</td><td class="vp-p">${(r.l.goals || []).reduce((a, g) => a + (g.krs || []).length, 0)}</td><td class="vp-p">${r.st.rate}%</td><td>${starStr(r.st.stars)}</td><td>${esc(r.st.badge)}</td></tr>`).join('')}</tbody>
        </table>
        <div class="vp-legend">列印日期 ${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()}　共 ${list.length} 份個人呈表附後</div>
      </section>`;
  }

  function sortList(list, sort) {
    const out = list.slice();
    if (sort === 'name') out.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hant-TW-u-co-stroke'));
    else if (sort === 'rate') out.sort((a, b) => computeLecturerStats(b).rate - computeLecturerStats(a).rate);
    else out.sort((a, b) => String(a.unit).localeCompare(String(b.unit), 'zh-Hant') || String(a.name).localeCompare(String(b.name), 'zh-Hant'));
    return out;
  }

  /**
   * @param {Array} lecturers 講師陣列（空白版可傳 [{}]）
   * @param {{layout:'single'|'dual', blank:boolean, copies?:number, sort?:string, summary?:boolean,
   *          notes?:Object, title?:string, subtitle?:string, year?:number}} opts
   */
  function render(lecturers, opts) {
    const o = opts || {};
    const layout = o.layout === 'dual' ? 'dual' : 'single';
    const blank = Boolean(o.blank);
    const s = global.VowEngine && global.VowEngine.getSettings ? global.VowEngine.getSettings() : null;
    cur = {
      title: o.title || (s && s.print && s.print.title) || '講師精進愿力表',
      subtitle: o.subtitle || (s && s.print && s.print.subtitle) || '{年度} 年度 · 法會呈表',
      year: o.year || YEAR,
      notes: o.notes || {}
    };
    const sheet = (lec) => (layout === 'dual' ? dualSheet(lec, blank) : singleSheet(lec, blank));
    if (blank) {
      const n = Math.min(200, Math.max(1, Number(o.copies) || 1));
      return Array.from({ length: n }, () => sheet({})).join('');
    }
    const list = sortList(lecturers.filter((l) => l && l.name), o.sort);
    if (!o.summary) return list.map(sheet).join('');
    const units = [];
    list.forEach((l) => { if (!units.includes(l.unit)) units.push(l.unit); });
    return units.map((u) => {
      const inU = list.filter((l) => l.unit === u);
      return summarySheet(u, inU, layout) + inU.map(sheet).join('');
    }).join('');
  }

  /** 依版型設定 @page 方向（單聯橫式、雙聯直式） */
  function setPageSize(layout) {
    let tag = document.getElementById('vpPageStyle');
    if (!tag) {
      tag = document.createElement('style');
      tag.id = 'vpPageStyle';
      document.head.appendChild(tag);
    }
    tag.textContent = `@page { size: A4 ${layout === 'dual' ? 'portrait' : 'landscape'}; margin: 0; }`;
  }

  /** 把呈表放進獨立列印容器後列印，避免受到畫面版型（大字版、側邊欄）影響 */
  function print(html, layout) {
    setPageSize(layout);
    let root = document.getElementById('vpPrintRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'vpPrintRoot';
      document.body.appendChild(root);
    }
    root.innerHTML = html;
    document.body.classList.add('vp-printing');
    const done = () => {
      document.body.classList.remove('vp-printing');
      root.innerHTML = '';
      global.removeEventListener('afterprint', done);
    };
    global.addEventListener('afterprint', done);
    global.print();
  }

  global.VowPrint = { render, setPageSize, print, starStr, typeLine };
})(window);
