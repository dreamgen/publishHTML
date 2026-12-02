// 「拍攝平衡」分頁：各集合比例、交叉保底矩陣、缺口與急徵（由負責人手動勾選，不自動推送）
import { h, mount, toast, copyText, flashLabel } from './admin-common.js';

const RULE_TEXT = {
  none: () => '不計比例',
  even: (r) => `均衡 ±${r.tol}％${r.min ? `・至少 ${r.min} 張` : ''}`,
  ratio: (r) => `指定比例 ±${r.tol}％`,
  min: (r) => `保底每個 ${r.min} 張`,
  cap: (r, d) => `${(d.values.find((v) => v.id === r.value) || {}).label || ''}${r.op === 'max' ? '最多' : '至少'} ${r.pct}％`,
};

export function renderBalance(ctx, panel) {
  let pending = false;
  let busy = false;

  async function setUrgent(key, on) {
    if (busy) return;
    busy = true;
    const curList = ctx.cfg.urgent || [];
    const next = on ? [...new Set([...curList, key])] : curList.filter((k) => k !== key);
    try {
      await ctx.patch({ urgent: next }, { quiet: true });
      toast(on ? '已設為急徵，上傳頁會直接顯示' : '已取消急徵');
    } catch { /* 已 toast */ }
    busy = false;
  }

  function lineMessage(b) {
    const items = (b.urgent || []).filter((u) => u.gap);
    if (!items.length) return '';
    const name = ctx.cfg.basic?.name || '活動';
    return [`【${name}】照片急徵`, ...items.map((u) => `・${u.label}${u.gap.need ? `（${u.gap.need}）` : ''}`), `上傳：${ctx.uploadUrl()}`].join('\n');
  }

  function dimCard(d) {
    const r = d.rule || { mode: 'none' };
    const top = Math.max(1, ...d.values.map((v) => v.count));
    const rows = d.values.map((v) => {
      const pctMode = r.mode === 'ratio' || r.mode === 'cap' || d.id === 'dev';
      const width = pctMode ? v.pct : (v.count / top) * 100;
      let tick = null;
      if (v.target != null) tick = pctMode ? v.target : (v.target / top) * 100;
      const bad = v.state !== 'ok';
      const note = pctMode ? `${v.pct}％${v.target != null ? ` / ${v.target}％` : ''}` : `${v.count} 張${v.target ? ` / ${v.target}` : ''}`;
      return h('div', { class: 'brow' },
        h('span', { class: 'lab', text: v.label }),
        h('div', { class: `meter${bad ? ' low' : ''}`, role: 'img', 'aria-label': `${v.label}：${note}${bad ? (v.state === 'over' ? '，超出' : '，不足') : ''}` },
          h('span', { style: `width:${Math.max(width > 0 ? 2 : 0, Math.min(100, width))}%` }),
          tick != null ? h('i', { class: 'tick', style: `left:calc(${Math.min(100, tick)}% - 1px)` }) : null),
        h('span', { class: `note-r ${bad ? 'low' : ''}`, text: note }));
    });
    return h('section', { class: 'card stack bl-dim' },
      h('div', { class: 'sec-head' }, h('h3', { class: 'h3', text: d.name }), h('span', { class: 'small muted', text: (RULE_TEXT[r.mode] || RULE_TEXT.none)(r, d) })),
      rows,
      d.untagged ? h('span', { class: 'small muted', text: `另有 ${d.untagged} 張還沒標${d.name}` }) : null);
  }

  function crossCard(x) {
    const max = Math.max(1, ...x.counts.flat());
    return h('section', { class: 'card stack' },
      h('div', { class: 'sec-head' }, h('h3', { class: 'h3', text: `${x.row.name} × ${x.col.name} 交叉保底` }), h('span', { class: 'small muted', text: `每格至少 ${x.min} 張` })),
      h('div', { class: 'scroll-x' }, h('table', { class: 'rot-heat' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: `${x.row.name} ＼ ${x.col.name}` }), x.cols.map((c) => h('th', { scope: 'col', text: c.label })))),
        h('tbody', {}, x.rows.map((rv, i) => h('tr', {}, h('th', { scope: 'row', text: rv.label }), x.cols.map((cv, j) => {
          const n = x.counts[i][j];
          if (n < x.min) return h('td', { class: 'low', text: `${n}（缺 ${x.min - n}）` });
          const a = n / max;
          return h('td', { text: String(n), style: `background:rgba(14,111,106,${(0.08 + a * 0.62).toFixed(2)});color:${a > 0.55 ? '#fff' : '#0A5551'}` });
        })))))));
  }

  function gapsCard(b) {
    const urgentSet = new Set(ctx.cfg.urgent || []);
    const met = (b.urgent || []).filter((u) => !u.gap);
    const rows = b.gaps.slice(0, 40).map((g) => {
      const on = urgentSet.has(g.key);
      const pct = Math.round(g.size * 100);
      return h('div', { class: `bl-gap${on ? ' on' : ''}` },
        h('div', { class: 'bl-size', 'aria-label': `缺口 ${pct}％` }, h('b', { text: `${pct}%`, class: pct >= 60 ? 'hot' : pct >= 30 ? 'warm' : '' }), h('span', { text: '缺口' })),
        h('div', { class: 'grow' }, h('b', { text: g.label }), h('div', { class: 'small muted', text: `${g.why} · ${g.need}` })),
        h('button', {
          type: 'button', class: `btn btn-sm ${on ? 'bl-on' : ''}`, 'aria-pressed': String(on), disabled: ctx.canWrite ? null : true,
          onclick: () => setUrgent(g.key, !on),
        }, on ? '急徵中 ✓' : '設為急徵'));
    });
    const msg = lineMessage(b);
    const copyBtn = h('button', { type: 'button', class: 'btn', disabled: msg ? null : true }, '複製急徵 LINE 訊息');
    copyBtn.addEventListener('click', async () => { if (await copyText(msg)) flashLabel(copyBtn, '已複製'); });
    return h('section', { class: 'card stack bl-gaps', 'aria-labelledby': 'bl-gap-h' },
      h('div', { class: 'sec-head' }, h('h2', { id: 'bl-gap-h', class: 'h2', text: '缺口與急徵' }), h('span', { class: 'small muted', text: `急徵中 ${(b.urgent || []).filter((u) => u.gap).length} 項` })),
      h('p', { class: 'small muted', style: 'margin:0', text: '依缺口大小排序，系統不會自動推送。勾選「急徵」的項目才會直接顯示在上傳頁（頂端提示＋橘框），不論原本是必填或選填。' }),
      rows.length ? rows : h('div', { class: 'ok-note', text: '目前沒有缺口，所有規則都達標。' }),
      b.gaps.length > 40 ? h('span', { class: 'small muted', text: `另有 ${b.gaps.length - 40} 項較小的缺口` }) : null,
      met.length ? h('div', { class: 'stack', style: 'gap:6px' }, h('b', { class: 'small', text: '已補齊的急徵（不會再顯示在上傳頁，可取消）' }),
        met.map((u) => h('div', { class: 'bl-gap met' }, h('span', { class: 'tag tag-ok', text: '已補齊' }), h('span', { class: 'grow', text: u.label }),
          h('button', { type: 'button', class: 'btn btn-sm', disabled: ctx.canWrite ? null : true, onclick: () => setUrgent(u.key, false) }, '取消急徵')))) : null,
      h('div', { class: 'row' }, copyBtn));
  }

  function draw() {
    pending = false;
    const b = ctx.data.stats?.balance;
    const head = h('section', { class: 'stack', style: 'gap:6px' },
      h('h2', { class: 'h1', text: '拍攝平衡' }),
      h('p', { class: 'lead', text: `依「標籤設定」的平衡規則計算（不含已排除的照片與影片）。共 ${b ? b.total : 0} 張。` }));
    if (!b || (!b.dims.length && !b.crosses.length)) {
      mount(panel, head, h('section', { class: 'card stack' }, h('p', { class: 'lead', text: '還沒有可以計算的集合。先到「標籤設定」建立集合並設定平衡規則。' }),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: () => ctx.switchTab('tags') }, '前往標籤設定'))));
      return;
    }
    const evenDims = b.dims.filter((d) => d.rule && d.rule.mode === 'even' && d.evenness != null);
    const evenness = evenDims.length ? Math.min(...evenDims.map((d) => d.evenness)) : null;
    const holes = b.crosses.reduce((a, x) => a + x.counts.flat().filter((n) => n < x.min).length, 0);
    const land = b.dims.find((d) => d.id === 'land');
    const kpi = (l, v, hint, cls = '') => h('div', { class: 'card kpi' }, h('div', { class: 'l', text: l }), h('div', { class: `v ${cls}`, text: v }), h('div', { class: 'hint', text: hint }));
    const kpis = h('section', { class: 'kpis', 'aria-label': '總覽' },
      kpi('整體達標', `${b.rules.ok} / ${b.rules.total}`, '條規則中達標'),
      kpi('最低均衡度', evenness == null ? '—' : evenness.toFixed(2), '最少 ÷ 最多，0.8 以上為佳', evenness != null && evenness < 0.6 ? 'warn-v' : ''),
      kpi('交叉空格', String(holes), '未達每格保底的格子', holes ? 'warn-v' : ''),
      kpi('橫幅比例', land ? `${land.values[0].pct}％` : '—', land ? `目標 ≥ ${land.rule.pct}％` : '在標籤設定開啟'));
    mount(panel, head, kpis,
      h('div', { class: 'bl-top' }, h('div', { class: 'stack bl-left' }, b.crosses.map(crossCard)), gapsCard(b)),
      h('h2', { class: 'h2', text: '各集合比例' }),
      h('div', { class: 'bl-dims' }, b.dims.map(dimCard)),
      h('p', { class: 'small muted', text: '黑色刻度＝目標；橘色＝超出容許範圍或不足。' }));
  }

  panel.addEventListener('focusout', () => { setTimeout(() => { if (pending && !panel.contains(document.activeElement)) draw(); }, 0); });
  ctx.on((d, src) => {
    if (src === 'refresh' && panel.contains(document.activeElement) && panel.hasChildNodes()) { pending = true; return; }
    draw();
  });
}
