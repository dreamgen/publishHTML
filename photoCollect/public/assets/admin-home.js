// 管理頁首頁「總覽」：依活動階段列出現在要做的事、分享上傳頁、數字、拍攝缺口與急徵、最新上傳
// 其他功能收在工具列，由 ctx.switchTab(name) 打開側邊面板
import { h, mount, fmtBytes, fmtDateTime, relTime, copyText, flashLabel, toast } from './admin-common.js';
import { qrSvgNode, lineMessage, printPoster } from './admin-setup.js';
import { makePrompt } from './prompts.js';

const FREE_BYTES = 10 * 1024 ** 3;

export function renderHome(ctx, root) {
  const thumbs = new Map();     // hash -> blob URL（null = 載入失敗）
  let pending = false;
  let busy = false;
  let shareCard = null;

  const nav = (label, tool, cls = 'btn') => h('button', { type: 'button', class: cls, 'data-nav': '', onclick: () => ctx.switchTab(tool) }, label);
  const setup = (key) => () => { ctx.switchTab('setup'); ctx.openSetupItem?.(key); };

  async function copyBtnClick(btn, text, ok = '已複製') {
    if (await copyText(text)) flashLabel(btn, ok); else toast('無法複製，請手動選取', 'err');
  }
  const copyBtn = (label, getText, cls = 'btn') => {
    const b = h('button', { type: 'button', class: cls, text: label });
    b.addEventListener('click', () => copyBtnClick(b, getText()));
    return b;
  };

  function promptText() {
    const c = ctx.cfg;
    return makePrompt({ name: c.basic?.name || '', syncUrl: `${location.origin}/api/sync/${ctx.id}`, key: c.sync?.key || '', downloadUrl: `${location.origin}/download/` });
  }

  // ---------- 現在要做的（依階段） ----------
  function todos() {
    const d = ctx.data, c = d.config, s = d.stats || {};
    const miss = d.must_missing || [];
    const gaps = d.guest ? [] : (s.balance?.gaps || []);
    const urgentOn = (c.urgent || []).length;
    const gapItem = gaps.length ? {
      tone: 'warn', title: '補齊拍攝缺口',
      desc: `${gaps.length} 個項目低於目標，最缺：${gaps.slice(0, 2).map((g) => g.label).join('、')}${urgentOn ? `（急徵中 ${urgentOn} 項）` : ''}`,
      action: h('button', { type: 'button', class: 'btn btn-warn-o', 'data-nav': '', onclick: () => root.querySelector('#hm-gaps')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, '去設急徵'),
    } : null;
    const handoff = c.sync?.key
      ? { tone: 'main', title: '交給 MV 製作者', desc: '同步金鑰已產生，把製作提示詞貼給製作者電腦上的 AI', action: copyBtn('複製製作提示詞', promptText, 'btn btn-primary') }
      : { tone: 'main', title: '交給 MV 製作者', desc: '產生同步金鑰後，製作者的 AI 才能下載照片', action: nav('產生同步金鑰', 'handoff', 'btn btn-primary') };
    const g = d.guest;
    const album = { tone: 'opt', title: g ? '開放參與者相簿' : '開放參與者相簿與票選', desc: g ? '選填 · 讓參加的人看到大家拍的照片' : '選填 · 讓大家挑最佳照片，票數高的 MV 優先用', done: !!c.album?.enabled, action: nav(c.album?.enabled ? '相簿設定' : '設定相簿', 'album') };
    switch (d.stage) {
      case 'planning': {
        const items = [];
        if (miss.includes('upload')) items.push({ tone: 'warn', title: '設定收照片時間與告知文字', desc: '開放前必填：何時開放上傳、何時自動刪除', action: h('button', { type: 'button', class: 'btn btn-warn-o', 'data-nav': '', onclick: setup('upload') }, '去設定') });
        if (!(c.segments || []).length) items.push({ tone: 'main', title: '貼上活動流程表', desc: '上傳頁的環節選項、照片依拍攝時間分類', action: h('button', { type: 'button', class: 'btn btn-primary', 'data-nav': '', onclick: setup('schedule') }, '貼上流程') });
        items.push({ tone: 'opt', title: '分享上傳連結、印出 QR Code', desc: '連結已固定，可以先印進手冊或名牌背面', action: h('button', { type: 'button', class: 'btn', 'data-nav': '', onclick: () => ctx.focusShare() }, '去分享') });
        const head = miss.length ? `開放上傳前還有 ${miss.length} 項必填` : c.upload?.opens_at ? `準備好了，${fmtDateTime(c.upload.opens_at)} 自動開放上傳` : '準備好了，等待開放上傳';
        return { head, items };
      }
      case 'open':
        return { head: d.guest ? '活動進行中：請大家上傳照片' : '活動進行中：盯進度、補缺口', items: [
          gapItem,
          { tone: 'main', title: '轉傳 LINE 公告', desc: '提醒還沒上傳的攝影師', action: copyBtn('複製 LINE 公告', () => lineMessage(ctx), 'btn btn-primary') },
          { tone: 'opt', title: '排除不適合的照片', desc: '在照片頁排除後，同步給 MV 時會略過', action: nav('查看照片', 'progress') },
        ].filter(Boolean) };
      case 'grace':
        return { head: `補傳期：${c.upload?.closes_at ? `補傳到 ${fmtDateTime(c.upload.closes_at)}，` : ''}把缺的補齊`, items: [gapItem, handoff, album].filter(Boolean) };
      case 'closed':
        return { head: '補傳已截止，交給製作者', items: [handoff, g
          ? { tone: 'warn', title: '先存一份照片', desc: `${d.delete_at ? `${fmtDateTime(d.delete_at).slice(0, 10)} ` : '到期'}自動刪除，請先存到自己的雲端硬碟或下載`, action: nav('存一份', 'gphotos', 'btn btn-warn-o') }
          : { tone: 'opt', title: '同步到 Google 相簿', desc: '選填 · 雲端照片到期刪除後，Google 相簿裡的會保留', action: nav('Google 相簿', 'gphotos') }, album] };
      default:
        return { head: `照片已於 ${fmtDateTime(c.deleted_at || d.delete_at).slice(0, 10) || '到期'} 刪除`, items: c.plan === 'guest' ? [] : [
          { tone: 'opt', title: '影片需另行清理', desc: '影片存放在主辦單位的共用雲端硬碟，不會隨活動刪除', action: null },
        ] };
    }
  }

  function todoCard() {
    const t = todos();
    return h('section', { class: 'card hm-todo', 'aria-labelledby': 'hm-todo-h' },
      h('div', { class: 'hm-eyebrow', text: '現在要做的' }),
      h('h2', { id: 'hm-todo-h', class: 'hm-h', text: t.head }),
      h('ol', { class: 'hm-steps' }, t.items.map((it, i) => h('li', { class: `hm-step ${it.tone}${it.done ? ' done' : ''}` },
        h('span', { class: 'hm-num', 'aria-hidden': 'true', text: it.done ? '✓' : String(i + 1) }),
        h('div', { class: 'grow' }, h('b', { text: it.title }), h('div', { class: 'small muted', text: it.desc })),
        it.action))));
  }

  function shareSection() {
    const url = ctx.uploadUrl();
    const qr = h('div', { class: 'hm-qr', role: 'img', 'aria-label': '上傳頁 QR Code' });
    try { qr.append(qrSvgNode(url, '上傳頁 QR Code')); } catch { qr.textContent = 'QR Code 產生失敗'; }
    shareCard = h('section', { class: 'card hm-share', id: 'hm-share', tabindex: '-1', 'aria-labelledby': 'hm-share-h' },
      h('div', { class: 'hm-eyebrow', id: 'hm-share-h', text: '分享上傳頁' }),
      h('div', { class: 'hm-share-top' }, qr, h('p', { class: 'small muted', style: 'margin:0', text: '連結與 QR Code 建立活動時就固定了，可以提早印進手冊或名牌背面。' })),
      copyBtn('複製 LINE 公告', () => lineMessage(ctx), 'btn btn-primary btn-block'),
      h('div', { class: 'hm-row2' }, copyBtn('複製連結', () => url), h('button', { type: 'button', class: 'btn', onclick: () => printPoster(ctx) }, '列印海報')),
      h('button', { type: 'button', class: 'linklike', 'data-nav': '', onclick: setup('invite') }, '預覽圖與邀請文字 →'));
    return shareCard;
  }
  ctx.focusShare = () => { if (shareCard) { shareCard.scrollIntoView({ behavior: 'smooth', block: 'center' }); shareCard.focus({ preventScroll: true }); } };

  function kpis() {
    const s = ctx.data.stats || {};
    const pct = Math.min(100, ((s.bytes || 0) / FREE_BYTES) * 100);
    const k = (l, v, hint, extra = null) => h('div', { class: 'card kpi' }, h('div', { class: 'l', text: l }), h('div', { class: 'v', text: v }), hint ? h('div', { class: 'hint', text: hint }) : null, extra);
    return h('section', { class: 'kpis hm-kpis', 'aria-label': '數字總覽' },
      k('已收照片', String((s.total ?? 0) - (s.video_count || 0)), s.excluded_count ? `不含已排除 ${s.excluded_count} 張` : '不含已排除'),
      ctx.data.guest ? null : k('影片', String(s.video_count || 0), s.video_count ? '存於共用雲端硬碟' : '—'),
      k('上傳人數', String(s.uploaders ?? 0), s.last_upload_at ? `最近一筆 ${relTime(s.last_upload_at)}` : '還沒有人上傳'),
      ctx.data.guest ? k('自動刪除', ctx.data.delete_at ? fmtDateTime(ctx.data.delete_at).slice(5, 10) : '—', '截止後 14 天') : k('雲端用量', fmtBytes(s.bytes || 0), '免費額度 10 GB', h('div', { class: 'meter', role: 'img', 'aria-label': `已用 ${pct.toFixed(1)}%` }, h('span', { style: `width:${pct.toFixed(1)}%` }))));
  }

  async function setUrgent(key, on) {
    if (busy) return;
    busy = true;
    const cur = ctx.cfg.urgent || [];
    const next = on ? [...new Set([...cur, key])] : cur.filter((x) => x !== key);
    try {
      await ctx.patch({ urgent: next }, { quiet: true });
      toast(on ? '已設為急徵，上傳頁會直接顯示' : '已取消急徵');
    } catch { /* 已 toast */ }
    busy = false;
  }
  function urgentLine() {
    const b = ctx.data.stats?.balance;
    const items = (b?.urgent || []).filter((u) => u.gap);
    if (!items.length) return '';
    return [`【${ctx.cfg.basic?.name || '活動'}】照片急徵`, ...items.map((u) => `・${u.label}${u.gap.need ? `（${u.gap.need}）` : ''}`), `上傳：${ctx.uploadUrl()}`].join('\n');
  }

  function gapsCard() {
    const b = ctx.data.stats?.balance;
    const head = h('div', { class: 'sec-head' }, h('h2', { id: 'hm-gaps-h', class: 'h2', text: '拍攝缺口' }), h('span', { class: 'small muted', text: '依缺口大小排序' }),
      h('button', { type: 'button', class: 'linklike hm-more', 'data-nav': '', onclick: () => ctx.switchTab('balance') }, '完整平衡表 →'));
    if (!b || (!b.dims.length && !b.crosses.length)) {
      return h('section', { class: 'card stack hm-gaps', id: 'hm-gaps', 'aria-labelledby': 'hm-gaps-h' }, head,
        h('p', { class: 'small muted', style: 'margin:0', text: '還沒有設定拍攝平衡規則。設定後，這裡會列出缺最多的項目，可一鍵急徵。' }),
        h('div', { class: 'row' }, nav('前往標籤設定', 'tags')));
    }
    if (!b.total) {
      return h('section', { class: 'card stack hm-gaps', id: 'hm-gaps', 'aria-labelledby': 'hm-gaps-h' }, head,
        h('p', { class: 'small muted', style: 'margin:0', text: '開始收到照片後，這裡會依平衡規則列出缺最多的項目，可一鍵設為急徵。' }));
    }
    const on = new Set(ctx.cfg.urgent || []);
    const rows = b.gaps.slice(0, 4).map((g) => {
      const u = on.has(g.key);
      const have = Math.max(0, Math.round((1 - g.size) * 100));
      return h('div', { class: 'hm-gap' },
        h('div', { class: 'hm-gap-t' }, h('b', { text: g.label }), h('span', { class: 'small muted', text: g.why })),
        h('div', { class: 'grow' }, h('div', { class: `meter${g.size >= 0.5 ? ' low' : ''}`, role: 'img', 'aria-label': `達成 ${have}%` }, h('span', { style: `width:${have}%` })),
          h('div', { class: 'small muted', text: g.need })),
        h('button', { type: 'button', class: `btn btn-sm hm-urg${u ? ' on' : ''}`, 'aria-pressed': String(u), disabled: ctx.canWrite ? null : true, onclick: () => setUrgent(g.key, !u) }, u ? '急徵中' : '設為急徵'));
    });
    const msg = urgentLine();
    const cp = h('button', { type: 'button', class: 'btn btn-block', disabled: msg ? null : true }, '複製急徵 LINE 訊息');
    cp.addEventListener('click', () => copyBtnClick(cp, urgentLine()));
    return h('section', { class: 'card stack hm-gaps', id: 'hm-gaps', 'aria-labelledby': 'hm-gaps-h' }, head,
      h('p', { class: 'small muted', style: 'margin:0', text: '打開「急徵」的項目才會出現在上傳頁頂端，並加橘框。' }),
      rows.length ? rows : h('div', { class: 'ok-note', text: '目前沒有缺口，所有規則都達標。' }),
      b.gaps.length > 4 ? h('span', { class: 'small muted', text: `另有 ${b.gaps.length - 4} 項，在完整平衡表` }) : null,
      cp);
  }

  // ---------- 最新上傳 ----------
  function loadThumb(hash, slot) {
    const show = (url) => {
      if (!slot.isConnected) return;
      if (url) { const img = h('img', { alt: '照片縮圖', width: '320', height: '320' }); img.src = url; slot.replaceChildren(img); }
      else slot.replaceChildren(h('span', { class: 'nopv', text: '無預覽' }));
    };
    if (thumbs.has(hash)) { show(thumbs.get(hash)); return; }
    ctx.api(`/thumb/${hash}`, { raw: true })
      .then(async (res) => { const u = URL.createObjectURL(await res.blob()); thumbs.set(hash, u); show(u); })
      .catch(() => { thumbs.set(hash, null); show(null); });
  }
  async function toggleExclude(p, btn) {
    btn.disabled = true;
    try {
      await ctx.api('/exclude', { method: 'POST', body: { hash: p.hash, excluded: !p.excluded } });
      toast(p.excluded ? '已取消排除' : '已排除，同步時會略過');
      await ctx.refresh();
    } catch (e) { toast(`操作失敗：${e.message}`, 'err'); btn.disabled = false; }
  }
  function recentCard() {
    const s = ctx.data.stats || {};
    const list = (s.recent || []).slice(0, 8);
    const head = h('div', { class: 'sec-head' }, h('h2', { class: 'h2', text: '最新上傳' }), h('span', { class: 'small muted', text: list.length ? '點「排除」可略過不適合的照片' : '' }),
      h('button', { type: 'button', class: 'linklike hm-more', 'data-nav': '', onclick: () => ctx.switchTab('progress') }, `查看全部 ${s.total ?? 0} 張 →`));
    if (!list.length) return h('section', { class: 'card stack hm-recent' }, head, h('p', { class: 'small muted', style: 'margin:0', text: '還沒有人上傳。開放上傳後，最新的照片會出現在這裡。' }));
    const tiles = list.map((p) => {
      const slot = h('div', { class: 'hm-thumb' }, h('span', { class: 'nopv', text: '載入中…' }));
      loadThumb(p.hash, slot);
      const ex = h('button', { type: 'button', class: 'hm-ex', disabled: ctx.canWrite ? null : true }, p.excluded ? '取消排除' : '排除');
      ex.addEventListener('click', () => toggleExclude(p, ex));
      return h('div', { class: `hm-tile${p.excluded ? ' ex' : ''}` }, slot,
        h('span', { class: 'hm-cap', text: p.excluded ? '已排除' : (p.segment || '未分類') }), ex);
    });
    const chips = [];
    if (s.unclassified) chips.push(h('span', { class: 'tag', text: `未分類 ${s.unclassified} 張` }));
    if (s.excluded_count) chips.push(h('span', { class: 'tag', text: `已排除 ${s.excluded_count} 張` }));
    return h('section', { class: 'card stack hm-recent' }, head, h('div', { class: 'hm-grid' }, tiles),
      chips.length ? h('div', { class: 'row' }, chips, h('button', { type: 'button', class: 'linklike', 'data-nav': '', onclick: () => ctx.switchTab('progress') }, '批次補標 →')) : null);
  }

  function draw() {
    pending = false;
    mount(root,
      h('div', { class: 'hm-top' }, todoCard(), shareSection()),
      kpis(),
      h('div', { class: 'hm-bottom' }, ctx.data.guest || ctx.cfg.plan === 'guest' ? null : gapsCard(), recentCard()));
  }

  root.addEventListener('focusout', () => { setTimeout(() => { if (pending && !root.contains(document.activeElement)) draw(); }, 0); });
  ctx.on((d, src) => {
    if (src === 'refresh' && root.contains(document.activeElement) && root.hasChildNodes()) { pending = true; return; }
    draw();
  });
}
