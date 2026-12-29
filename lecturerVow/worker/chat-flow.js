/**
 * LINE 1 對 1「問答填寫」：一問一答完成愿力目標與關鍵成果
 *
 * 題目順序與網頁版「新增關鍵成果」相同：
 *   1 目標 → 2 關鍵成果 → 3 衡量方式（含數量／期限／階段）→ 4 實際做法（選填）→ 5 原因（選填）→ 確認
 * 文字題答完後，依「還缺什麼」提示可以再補充的方向，補充一次或按「這樣就好」就往下一題。
 *
 * 本檔只有流程與判斷，不碰網路；草稿存取與寫入由 worker.js 傳入的 io 處理：
 *   io.getDraft() / io.putDraft(d|null) / io.getLecturer() / io.getTypes() / io.save(d)
 *   io.judge(ctx, text)（選填）：意圖判斷，回傳 { intent, level } 或 null；沒有或失敗時照原本規則
 */
const IDLE_MS = 12 * 3600 * 1000; // 超過就先問要不要接著填，避免把閒聊當成答案
const EXPIRE_MS = 7 * 24 * 3600 * 1000;
const MAX_TITLE = 60;
const MAX_NOTE = 300;
const DEFAULT_STEPS = ['資料準備', '初稿撰寫', '演練修正', '正式圓滿'];

export const TYPES = [
  ['COUNT', '累積次數', '累計做了幾次，例：讀 40 篇'],
  ['PERIODIC', '週期達成', '每月看有沒有做到，期限 3～12 個月'],
  ['MILESTONE', '階段里程碑', '分成幾個階段，一步步完成'],
  ['PERCENT', '百分比進度', '自己估計完成多少，0～100%'],
  ['QUALITATIVE', '心得自評', '每月給自己 1～5 分，搭配心得'],
];
const typeName = (t) => (TYPES.find((x) => x[0] === t) || ['', ''])[1];
const HAS_DETAIL = ['COUNT', 'PERIODIC', 'MILESTONE'];
const TEXT_STEPS = ['goal', 'krTitle', 'action', 'reason'];
const OPTIONAL = ['action', 'reason'];

/* ---------------- 文字解析 ---------------- */
export const compact = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '');
const UNITS = '小時|分鐘|次|篇|堂|本|位|場|章|則|集|部|課|回|遍|天|人|頁|卷|品|題|個|戶|首|班';
const CN = '零一二兩三四五六七八九';
function cnToNum(s) {
  if (/^\d+$/.test(s)) return Number(s);
  let total = 0;
  let cur = 0;
  for (const ch of s) {
    const mul = { 十: 10, 百: 100, 千: 1000 }[ch];
    if (mul) { total += (cur || 1) * mul; cur = 0; } else cur = '零一二三四五六七八九'.indexOf(ch === '兩' ? '二' : ch);
  }
  return total + cur;
}
/** 從文字找「數量＋單位」，例如「讀 40 篇」「十二堂」；「第一堂」「2026 年」不算 */
export function parseCount(text) {
  const s = compact(text).replace(/(\d),(?=\d{3})/g, '$1');
  const hit = new RegExp(`(^|[^第\\d${CN}十百千])(\\d+|[${CN}十百千]+)(${UNITS})`).exec(s);
  if (hit) {
    const n = cnToNum(hit[2]);
    return n >= 1 && n <= 9999 ? { n, unit: hit[3] } : null;
  }
  const plain = new RegExp(`^(\\d+|[${CN}十百千]+)([^\\d]{0,4})$`).exec(s);
  if (!plain || /^[年月日號%]/.test(plain[2])) return null;
  const n = cnToNum(plain[1]);
  return n >= 1 && n <= 9999 ? { n, unit: plain[2] || '次' } : null;
}
export function parseMonths(text) {
  const s = compact(text);
  if (/半年/.test(s)) return 6;
  if (/一季|1季/.test(s)) return 3;
  if (/一年|1年|全年|整年/.test(s)) return 12;
  const hit = new RegExp(`(\\d+|[${CN}十]+)(個?月)?`).exec(s);
  const n = hit ? cnToNum(hit[1]) : 0;
  return n >= 3 && n <= 12 ? n : null;
}
export function parseSteps(text) {
  return String(text || '')
    .split(/[\n、，,；;→]+|->/)
    .map((s) => s.replace(/^\s*(?:第?[\d一二三四五六七八九十]+\s*[.．):：]|第[\d一二三四五六七八九十]+階段\s*[:：]?)\s*/, '').trim())
    .filter(Boolean);
}
/** 依關鍵成果的文字建議衡量方式 */
export function suggestType(text, enabled) {
  const s = compact(text);
  const want = /每個?月/.test(s) ? 'PERIODIC'
    : /階段|步驟|新講題|準備.*講/.test(s) ? 'MILESTONE'
      : parseCount(s) ? 'COUNT'
        : /心態|心性|脾氣|耐心|包容|反省|自評/.test(s) ? 'QUALITATIVE'
          : /完成|讀完|整理|複習/.test(s) ? 'PERCENT' : 'COUNT';
  return enabled.includes(want) ? want : enabled[0];
}

/* ---------------- 可以再補充什麼 ---------------- */
export function hintsFor(step, text) {
  const s = compact(text);
  const out = [];
  if (step === 'goal') {
    if (s.length < 6) out.push('範圍再具體一點，例如哪一方面的學習、講課或成全');
    if (!/能|讓|成為|達到|提升|加強|更|落實|養成|深入|熟悉/.test(s)) out.push('希望做到什麼樣子，例如「能夠自己思考並回答」');
  } else if (step === 'krTitle') {
    if (s.length < 6) out.push('具體內容，例如哪一本書、哪個講題、哪些對象');
    if (!parseCount(s) && !/每(天|日|週|周|個?月|年|季)|完成|讀完|圓滿|上台/.test(s)) out.push('怎樣才算做到，例如「讀完 24 篇」「每月 1 次」');
  } else if (step === 'action') {
    if (!/每|天天|週[一二三四五六日]|周[一二三四五六日]|早上|晚上|固定|次/.test(s)) out.push('多久做一次、什麼時候做，例如「每週日晚上」');
    if (!/寫|記|筆記|心得|錄|整理/.test(s)) out.push('怎麼留下紀錄，例如寫心得或做筆記');
    if (!/一起|請|和|與|跟|陪|前賢|講師|同修|班員/.test(s)) out.push('可以請誰陪伴或指導');
  } else if (step === 'reason') {
    if (s.length < 10) out.push('完成後，希望自己或班員有什麼不同');
  }
  return out.slice(0, 2);
}

/* ---------------- 訊息 ---------------- */
export const C = { deep: '#2F3A2B', ink: '#2B2B2B', ink2: '#3D3B37', mute: '#6B6862', soft: '#F5F2EC' };
export const T = (text, o = {}) => ({ type: 'text', text: String(text), wrap: true, ...o });
export const cut = (s, n) => (Array.from(s).length > n ? `${Array.from(s).slice(0, n - 1).join('')}…` : s);
const pb = (d, value, label) => ({ type: 'postback', label: cut(label, 20), data: `vow|${d.id}|${d.step}${d.sup ? '+' : ''}|${value}`, displayText: cut(label, 100) });
export const btn = (action, primary) => ({ type: 'button', height: 'sm', style: primary ? 'primary' : 'secondary', ...(primary ? { color: C.deep } : {}), action });
const START = { type: 'postback', label: '新增目標', data: 'vow|start', displayText: '新增目標' };

export function card({ tag, title, lines = [], buttons = [], quick = [], alt }) {
  const msg = {
    type: 'flex',
    altText: cut(alt || title, 300),
    contents: {
      type: 'bubble',
      body: {
        type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm',
        contents: [...(tag ? [T(tag, { size: 'xs', color: C.mute })] : []), T(title, { size: 'lg', weight: 'bold', color: C.ink }), ...lines],
      },
      ...(buttons.length ? { footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: buttons } } : {}),
    },
  };
  if (quick.length) msg.quickReply = { items: quick.map((action) => ({ type: 'action', action })) };
  return msg;
}
export const text = (t) => ({ type: 'text', text: t });
export const note = (t) => T(t, { size: 'sm', color: C.ink2, margin: 'md' });
export const eg = (t) => T(t, { size: 'sm', color: C.mute, margin: 'sm' });

function nav(d) {
  const q = [];
  if (prevStep(d)) q.push(pb(d, 'back', '上一題'));
  q.push(pb(d, 'cancel', '取消填寫'));
  return q;
}

/** 目前這一題的卡片 */
export function question(d) {
  const quick = nav(d);
  if (d.sup) {
    const NAMES = { goal: '目標', krTitle: '關鍵成果', action: '實際做法', reason: '原因' };
    return card({
      tag: `${NAMES[d.step]} · 已記下`,
      title: `「${cut(d[d.step], 80)}」`,
      lines: [note('可以再補充：'), ...hintsFor(d.step, d[d.step]).map((h) => T(`・${h}`, { size: 'sm', color: C.ink2 })), eg('直接傳文字就會接在後面；不補充也沒關係。')],
      buttons: [btn(pb(d, 'ok', '這樣就好，下一題'), true), btn(pb(d, 'rewrite', '重寫這題'))],
      quick,
      alt: '已記下，可以再補充，或按「這樣就好」',
    });
  }
  switch (d.step) {
    case 'pick':
      return card({
        tag: '第 1 題／共 5 題 · 目標', title: '要放在哪個愿力目標底下？',
        lines: [...d.goals.map((g, i) => T(`${i + 1}. ${g.title}`, { size: 'sm', color: C.ink2 })), eg('點按鈕、回覆數字，或直接輸入新的目標名稱。')],
        buttons: [...d.goals.slice(0, 8).map((g, i) => btn(pb(d, `g${i}`, `${i + 1}. ${g.title}`))), btn(pb(d, 'new', '建立新的目標'), true)],
        quick,
      });
    case 'goal':
      return card({ tag: '第 1 題／共 5 題 · 目標', title: '今年想在哪方面精進？', lines: [note('用一句話寫下您的愿力目標。'), eg('例：對道義問題能夠思考'), eg('例：落實講台實務與班務成全')], quick });
    case 'krTitle':
      return card({ tag: '第 2 題／共 5 題 · 關鍵成果', title: '要做到什麼，才算往目標前進？', lines: [note(`目標：${cut(d.goal, 60)}`), eg('先說一項就好，之後可以再加。'), eg('例：讀一貫道疑問解答 24 篇')], quick });
    case 'type': {
      const best = suggestType(d.krTitle, d.types);
      const list = TYPES.filter(([k]) => d.types.includes(k)).sort((a, b) => (b[0] === best) - (a[0] === best));
      return card({
        tag: '第 3 題／共 5 題 · 衡量方式', title: '每個月要怎麼看進度？',
        lines: list.map(([k, n, desc], i) => T(`${i + 1}. ${n}${k === best ? '（建議）' : ''}：${desc}`, { size: 'sm', color: C.ink2 })),
        buttons: list.map(([k, n], i) => btn(pb(d, k, `${i + 1}. ${n}`), k === best)),
        quick,
      });
    }
    case 'detail': {
      const tag = `第 3 題／共 5 題 · ${typeName(d.type)}`;
      if (d.type === 'COUNT') {
        const g = parseCount(d.krTitle);
        const perPeriod = /每/.test(d.krTitle);
        return card({
          tag, title: '全年總共要做到多少？', lines: [note('請回覆數量和單位。'), eg('例：24 篇、12 堂、40 次')],
          buttons: g && !perPeriod ? [btn(pb(d, `${g.n}${g.unit}`, `${g.n} ${g.unit}`), true)] : [], quick,
        });
      }
      if (d.type === 'PERIODIC') return card({ tag, title: '要持續幾個月？', lines: [note('可選 3～12 個月，也可以直接回覆數字。')], buttons: [3, 6, 9, 12].map((n) => btn(pb(d, String(n), `${n} 個月`), n === 6)), quick });
      return card({ tag, title: '會分成哪幾個階段？', lines: [note('請依順序列出 2～6 個階段，用「、」隔開。'), eg(`例：${DEFAULT_STEPS.join('、')}`)], buttons: [btn(pb(d, 'default', '就用例子這四個階段'), true)], quick });
    }
    case 'action':
      return card({ tag: '第 4 題／共 5 題 · 實際做法（選填）', title: '平常會怎麼做？', lines: [eg('例：每週日晚上讀一篇，寫下看法與心得')], buttons: [btn(pb(d, 'skip', '跳過這題'))], quick });
    case 'reason':
      return card({ tag: '第 5 題／共 5 題 · 原因（選填）', title: '為什麼想做這件事？', lines: [eg('例：從已有的文本開始練習，嘗試自己回答問題')], buttons: [btn(pb(d, 'skip', '跳過這題'))], quick });
    case 'edit':
      return card({
        tag: '修改', title: '要改哪一題？',
        buttons: [['goal', '目標'], ['krTitle', '關鍵成果'], ['type', '衡量方式'], ['action', '實際做法'], ['reason', '原因']].map(([k, n]) => btn(pb(d, k, n))),
        quick,
      });
    default: {
      const row = (k, v) => ({ type: 'box', layout: 'vertical', margin: 'md', contents: [T(k, { size: 'xs', color: C.mute }), T(v, { size: 'sm', color: C.ink })] });
      return card({
        tag: '最後確認', title: '這樣存進愿力表可以嗎？',
        lines: [row('目標', d.goal), row('關鍵成果', d.krTitle), row('衡量方式', measureText(d)), row('實際做法', d.action || '未填'), row('原因', d.reason || '未填')],
        buttons: [btn(pb(d, 'save', '確認儲存'), true), btn(pb(d, 'edit', '我要修改'))],
        quick,
      });
    }
  }
}
export function measureText(d) {
  if (d.type === 'COUNT') return `累積次數，全年 ${d.target} ${d.unit}`;
  if (d.type === 'PERIODIC') return `週期達成，${d.months} 個月`;
  if (d.type === 'MILESTONE') return `階段里程碑：${d.steps.join(' → ')}`;
  return typeName(d.type);
}

/** 草稿 → 關鍵成果（欄位與網頁版 submitNewKr 相同） */
export function buildKr(d) {
  const kr = { id: `KR_${d.id}`, title: d.krTitle, action: d.action || '', reason: d.reason || '', type: d.type, targetValue: 100, unitLabel: '%', monthlyValues: {}, reflections: {} };
  if (d.type === 'COUNT') { kr.targetValue = d.target; kr.unitLabel = d.unit; }
  if (d.type === 'PERIODIC') { kr.targetValue = d.months; kr.durationMonths = d.months; kr.unitLabel = '月'; }
  if (d.type === 'MILESTONE') { kr.milestones = d.steps; kr.targetValue = d.steps.length; kr.unitLabel = '階段'; }
  if (d.type === 'QUALITATIVE') { kr.targetValue = 5; kr.unitLabel = '分'; }
  return kr;
}
/** 把草稿併進最新的 goals；重複送出同一份不會變兩筆 */
export function mergeGoals(rawGoals, d) {
  const arr = (v) => (Array.isArray(v) ? v : Object.values(v || {})).filter(Boolean);
  const goals = arr(rawGoals).map((g) => ({ ...g, krs: arr(g.krs) }));
  const kr = buildKr(d);
  if (goals.some((g) => g.krs.some((k) => k.id === kr.id))) return goals;
  const hit = goals.find((g) => (d.goalId ? g.id === d.goalId : g.title === d.goal));
  if (hit) hit.krs.push(kr);
  else goals.push({ id: `G_${d.id}`, title: d.goal, krs: [kr] });
  return goals;
}

/* ---------------- 流程 ---------------- */
function prevStep(d) {
  if (d.sup) return d.step;
  if (d.ret) return d.step === 'detail' ? 'type' : d.ret;
  if (d.edit) return d.step === 'detail' ? 'type' : 'confirm';
  switch (d.step) {
    case 'goal': return d.goals.length ? 'pick' : null;
    case 'krTitle': return d.goals.length ? 'pick' : 'goal';
    case 'type': return 'krTitle';
    case 'detail': return 'type';
    case 'action': return HAS_DETAIL.includes(d.type) ? 'detail' : 'type';
    case 'reason': return 'action';
    case 'confirm': return 'reason';
    case 'edit': return 'confirm';
    default: return null;
  }
}
function advance(d) {
  const from = d.step;
  d.sup = false;
  if (from === 'type' && HAS_DETAIL.includes(d.type)) { d.step = 'detail'; return; }
  if (d.edit) { d.edit = false; d.step = 'confirm'; return; }
  if (d.ret) { leaveRet(d); return; }
  d.step = { pick: 'krTitle', goal: 'krTitle', krTitle: 'type', type: 'action', detail: 'action', action: 'reason', reason: 'confirm' }[from];
}

/** 從「改前面的」回到原本那一題 */
function leaveRet(d) {
  d.step = d.ret;
  d.sup = Boolean(d.retSup);
  d.ret = '';
  d.retSup = false;
}
function goBack(d) {
  const to = prevStep(d);
  if (!to) return '這是第一題了。';
  if ((d.edit && to === 'confirm') || (d.ret && to === d.ret && !d.sup)) d.type = d.oldType || d.type; // 改到一半放棄：退回原本填好的衡量方式
  if (d.ret && to === d.ret && !d.sup) { leaveRet(d); return ''; }
  if (d.edit && to === 'confirm') d.edit = false;
  d.step = to;
  d.sup = false;
  return '';
}

/* ---------------- 聽懂「不是在回答題目」的話 ---------------- */
const ORDER = ['goal', 'krTitle', 'type', 'action'];
const ITEM = { goal: '目標', krTitle: '關鍵成果', type: '衡量方式', action: '實際做法' };
const ASK = { goal: '今年想在哪方面精進？（愿力目標）', pick: '要放在哪個愿力目標底下？可選現有目標或輸入新的目標名稱', krTitle: '要做到什麼，才算往目標前進？（關鍵成果）', type: '每個月要怎麼看進度？（選一種衡量方式）', detail: '全年數量、持續幾個月，或分成哪幾個階段', action: '平常會怎麼做？（選填）', reason: '為什麼想做這件事？（選填）', edit: '要改哪一題？', confirm: '最後確認：這樣存進愿力表可以嗎？' };
const HELP = {
  goal: '這題是問：今年想在哪方面更進步？\n用平常說話的方式寫一句就好，例如：\n・對道義問題能夠思考\n・落實講台實務與班務成全\n・改善自己的脾氣，更有耐心',
  pick: '這題是問：這次要做的事，屬於哪一個目標？\n點上面已經有的目標，或按「建立新的目標」。',
  krTitle: '這題是問：要做到哪一件事，才算有往目標前進？\n先寫一件就好，最好說得出數量或怎樣算完成，例如：\n・讀一貫道疑問解答 24 篇\n・每月陪伴一位班員\n・準備一個新講題並上台',
  type: '這題是問：以後每個月要怎麼記錄？\n會算次數的選「累積次數」；每月固定做的選「週期達成」。不確定的話，選標示「建議」的就可以。',
  detail: '這題只要一個簡單的答案，照卡片上的例子回覆，或直接點按鈕就可以。',
  action: '這題是問：平常什麼時候做、怎麼做？例如「每週日晚上讀一篇，寫下心得」。\n不想填可以按「跳過這題」。',
  reason: '這題是問：為什麼想做這件事？例如「希望能幫班員回答問題」。\n不想填可以按「跳過這題」。',
  edit: '點一下想改的那一題就可以，其他題目不會動。',
  confirm: '看一下內容對不對。對的話按「確認儲存」，才會存進愿力表；要改就按「我要修改」。',
};
const DO_LABEL = { help: '我想看說明', later: '我要晚點再填', back: '回上一題', edit: '改前面填的', cancel: '不想填了', done: '這樣就好，下一題', menu: '先做別的事', chat: '繼續填這題' };

/** 前面已經填好、可以回去改的題目 */
function earlier(d) {
  if (d.edit || d.ret || ['edit', 'confirm'].includes(d.step)) return [];
  const at = { pick: 0, goal: 0, krTitle: 1, type: 2, detail: 3, action: 3, reason: 4 }[d.step];
  return ORDER.slice(0, at).filter((k) => d[k]);
}
function intentOptions(d) {
  return ['answer', 'help', 'later', ...(prevStep(d) ? ['back'] : []), ...(earlier(d).length || d.step === 'confirm' ? ['edit'] : []), 'cancel',
    ...(d.sup || OPTIONAL.includes(d.step) ? ['done'] : []), 'menu', 'chat'];
}
export const fillContext = (d) => ({ kind: 'fill', step: d.step, title: ASK[d.step], filled: Boolean(d.sup), options: intentOptions(d) });
/** 原本的規則就能處理的不送判斷；文字題以外，只有看不懂時才送 */
function needJudge(d, raw) {
  const s = compact(raw);
  if (!s || Array.from(s).length > 120 || RE_BACK.test(s)) return false;
  if (d.step === 'pick') return !/^\d+$/.test(s) && !d.goals.some((x) => compact(x.title) === s) && !/^(建立)?新的?目標$/.test(s);
  if (TEXT_STEPS.includes(d.step)) {
    if (d.sup) return !RE_OK.test(s) && !/^重寫(這題)?$/.test(s);
    return !(OPTIONAL.includes(d.step) && RE_SKIP.test(s));
  }
  if (d.step === 'confirm' && RE_SAVE.test(s)) return false;
  return Boolean(answer(structuredClone(d), raw, false));
}
const msgAction = (label, t) => ({ type: 'message', label, text: t });
const RESUME = { type: 'postback', label: '接著填', data: 'vow|resume', displayText: '接著填' };

/** 照意圖處理，回傳 messages；不會直接儲存或取消 */
function act(d, intent) {
  switch (intent) {
    case 'help': return [text(HELP[d.step]), question(d)];
    case 'later':
      d.paused = true;
      return [{ ...text('好的，填好的部分已經幫您留著（保留 7 天）。\n想接著填時，傳「繼續」就可以。'), quickReply: { items: [{ type: 'action', action: { ...RESUME, label: '繼續填' } }] } }];
    case 'back': { const say = goBack(d); return say ? [text(say), question(d)] : [question(d)]; }
    case 'edit': {
      if (d.step === 'confirm') { d.step = 'edit'; return [question(d)]; }
      const list = earlier(d);
      if (!list.length) return [question(d)];
      return [card({
        tag: '改前面填的', title: '要改哪一項？', lines: [eg('改好後會回到現在這一題。')],
        buttons: [...list.map((k) => btn(pb(d, `go:${k}`, ITEM[k]))), btn(RESUME, true)],
        quick: nav(d),
      })];
    }
    case 'cancel': return [card({
      tag: '還沒取消', title: '要放棄這次填寫嗎？', lines: [note('放棄後，這次填的內容不會留下。')],
      buttons: [btn(RESUME, true), btn(pb(d, 'do:later', '先留著，晚點再填')), btn(pb(d, 'cancel', '放棄，不填了'))],
      quick: [RESUME],
    })];
    case 'done':
      if (!d.sup && OPTIONAL.includes(d.step)) d[d.step] = '';
      if (d.sup || OPTIONAL.includes(d.step)) advance(d);
      return [question(d)];
    case 'menu': return [card({
      tag: '填到一半的內容會留著', title: '想先做哪一件事？',
      buttons: [btn(msgAction('本月回報', '回報')), btn(msgAction('我的星級', '星級')), btn(msgAction('呈表列印', '呈表')), btn(msgAction('修改姓名或單位', '修改資料')), btn(RESUME, true)],
    })];
    default: return [text('收到，我們接著填這一題。'), question(d)];
  }
}
/** 沒把握時先問：這句是答案，還是想做別的事？ */
function askWhich(d, raw, intent) {
  d.pending = String(raw).trim();
  return [card({
    tag: '跟您確認一下', title: `「${cut(d.pending, 60)}」`, lines: [note('這句是這一題的答案嗎？')],
    buttons: [btn(pb(d, 'use', '是，這是答案'), true), btn(pb(d, `do:${intent}`, `不是，${DO_LABEL[intent]}`)), ...(intent === 'help' ? [] : [btn(pb(d, 'do:help', '不是，我想看說明'))])],
    quick: nav(d),
  })];
}

const RE_SAVE = /^(確認|確認儲存|儲存|存|好|好的|可以|ok|是)$/i;
const RE_CANCEL = /^(取消|取消填寫|不填了|結束)$/;
const RE_BACK = /^(上一題|回上一題|返回)$/;
const RE_OK = /^(這樣就好|這樣就好,下一題|就這樣|下一題|不用|不用了|沒有|沒有了|沒了|無|好|好的|可以|ok|跳過|跳過這題)$/i;
const RE_SKIP = /^(跳過|跳過這題|略過|不用|不用填|沒有|無|下一題)$/;
const RE_RESUME = /^(繼續|繼續填寫|接著填)$/;
export const RE_MENU = /^(回報|本月回報|星級|我的星級|呈表|呈表列印|怎麼用|怎麼使用\??)$/;
const RE_START = /^(我要|我想|請幫我)?(新增|(新增|設定|建立|填寫|輸入|加|寫)(我的|一個|新的)*(愿力|願力)?(小?目標|關鍵成果|成果|愿力|願力))$/;
export const isStart = (t) => RE_START.test(compact(t));

/** 套用一個答案；回傳要先說的話（沒有就回空字串） */
function answer(d, raw, viaButton) {
  const s = compact(raw);
  if (d.step === 'pick') {
    const byNum = /^g?\d+$/.test(s) ? d.goals[viaButton ? Number(s.slice(1)) : Number(s) - 1] : null;
    const g = byNum || (viaButton ? null : d.goals.find((x) => compact(x.title) === s));
    if (g) { d.goal = g.title; d.goalId = g.id; advance(d); return ''; }
    if (/^\d+$/.test(s)) return `請回覆 1～${d.goals.length}，或輸入新的目標名稱。`;
    d.step = 'goal'; // 沿用 edit，填完仍會回到確認
    if ((viaButton && s === 'new') || /^(建立)?新的?目標$/.test(s)) return '';
  }
  if (TEXT_STEPS.includes(d.step)) {
    const f = d.step;
    const isTitle = f === 'goal' || f === 'krTitle';
    if (d.sup) {
      if ((viaButton && s === 'ok') || (!viaButton && RE_OK.test(s))) { advance(d); return ''; }
      if (s === 'rewrite' || s === '重寫' || s === '重寫這題') { d.sup = false; return ''; }
    } else if (OPTIONAL.includes(f) && ((viaButton && s === 'skip') || RE_SKIP.test(s))) {
      d[f] = '';
      advance(d);
      return '';
    }
    let v = String(raw).trim().replace(/\s*\n+\s*/g, '，');
    if (!v) return '這題還沒有收到文字，請再傳一次。';
    if (d.sup) v = `${d[f].replace(/[，。、,.\s]+$/, '')}，${v}`;
    const max = isTitle ? MAX_TITLE : MAX_NOTE;
    if (Array.from(v).length > max) return `${d.sup ? '加上補充後' : '這段'}有 ${Array.from(v).length} 個字，請縮短到 ${max} 字以內再傳一次。`;
    d[f] = v;
    if (f === 'goal') d.goalId = '';
    if (d.sup || !hintsFor(f, v).length) advance(d);
    else d.sup = true;
    return '';
  }
  if (d.step === 'type') {
    const best = suggestType(d.krTitle, d.types);
    const list = TYPES.filter(([k]) => d.types.includes(k)).sort((a, b) => (b[0] === best) - (a[0] === best));
    const hit = list.find(([k, n], i) => s === k || s === String(i + 1) || s.replace(/^\d\./, '') === n || (s.length >= 2 && n.includes(s)));
    if (!hit) return '請點選其中一種，或回覆前面的數字。';
    d.type = hit[0];
    advance(d);
    return '';
  }
  if (d.step === 'detail') {
    if (d.type === 'COUNT') {
      if (!viaButton && /每/.test(s)) return '這題要填全年的總數。例如每月 2 篇、做 12 個月，請回覆「24 篇」。';
      const c = parseCount(raw);
      if (!c) return '看不出數量，請回覆數字和單位，例如「24 篇」。';
      d.target = c.n; d.unit = c.unit;
    } else if (d.type === 'PERIODIC') {
      const n = parseMonths(raw);
      if (!n) return '請回覆 3～12 之間的月數，例如「6」。';
      d.months = n;
    } else {
      const steps = viaButton && s === 'default' ? DEFAULT_STEPS : parseSteps(raw);
      if (steps.length < 2 || steps.length > 6) return `目前看到 ${steps.length} 個階段，請列出 2～6 個，用「、」隔開。`;
      if (steps.some((x) => Array.from(x).length > 30)) return '每個階段請在 30 字以內。';
      d.steps = steps;
    }
    advance(d);
    return '';
  }
  if (d.step === 'edit') {
    const k = viaButton ? s : { 目標: 'goal', 關鍵成果: 'krTitle', 衡量方式: 'type', 實際做法: 'action', 做法: 'action', 原因: 'reason' }[s];
    if (!['goal', 'krTitle', 'type', 'action', 'reason'].includes(k)) return '請點選要修改的題目。';
    d.edit = true;
    d.oldType = d.type;
    d.step = k === 'goal' && d.goals.length ? 'pick' : k;
    return '';
  }
  if (s === 'edit' || /^(我要)?修改$/.test(s)) { d.step = 'edit'; return ''; }
  return '請按「確認儲存」，或按「我要修改」。';
}

async function begin(io, goalId, now) {
  const lec = await io.getLecturer();
  if (!lec) return null; // 尚未綁定
  if (lec.status === 'disabled') return [text('您的愿力表目前是停用狀態，請洽所屬單位負責人。')];
  const list = (Array.isArray(lec.goals) ? lec.goals : Object.values(lec.goals || {})).filter((g) => g && g.id && g.title);
  const goals = list.slice(0, 20).map((g) => ({ id: g.id, title: g.title }));
  const types = await io.getTypes();
  const d = { id: `${now}${Math.random().toString(36).slice(2, 6)}`, lecId: lec.id, goals, types: types.length ? types : TYPES.map((t) => t[0]), step: goals.length ? 'pick' : 'goal', updatedAt: now };
  const g = goalId && goals.find((x) => x.id === goalId);
  if (g) { d.goal = g.title; d.goalId = g.id; d.step = 'krTitle'; }
  await io.putDraft(d);
  return [...(g ? [] : [text(`${lec.name || ''} 講師吉祥，我們一題一題來，共 5 題。答錯了可以回上一題，中途離開也會幫您保留。${io.smart ? '\n看不懂可以直接問我，例如「這題要寫什麼」；想休息就說「晚點再填」。' : ''}`)]), question(d)];
}

/**
 * 處理一則 1 對 1 訊息。
 * 回傳 messages；{ unbound: true } 表示尚未綁定；null 表示與問答填寫無關，交回原本的關鍵字回覆。
 */
export async function handleChat(io, { text: raw, data, eventId }, now = Date.now()) {
  const p = data ? String(data).split('|') : null;
  const btnHit = p && p[0] === 'vow' ? p : null;
  if (data && !btnHit) return null;
  const s = compact(raw);
  let d = await io.getDraft();
  if (d && now - d.updatedAt > EXPIRE_MS) d = null;
  if (d) {
    // Firebase 不會存空陣列與空字串以外的空值，讀回時補齊
    d.goals = d.goals || [];
    d.types = d.types || TYPES.map((t) => t[0]);
    if (eventId && d.lastEvent === eventId) return []; // LINE 重送同一則
  }
  const start = async (goalId) => (await begin(io, goalId, now)) || { unbound: true };

  if (btnHit && btnHit[1] === 'start') {
    if (d && !btnHit[3]) return [askResume(d)];
    return start(btnHit[2]);
  }
  if (btnHit && btnHit[1] === 'restart') return start();
  if (!d) {
    if (btnHit) return [{ ...text('這份填寫已經存好或取消了。要再新增一項，請按「新增目標」。'), quickReply: { items: [{ type: 'action', action: START }] } }];
    return isStart(raw) || RE_RESUME.test(s) ? start() : null;
  }
  if (btnHit && btnHit[1] === 'resume') { d.updatedAt = now; d.paused = false; await io.putDraft(d); return [question(d)]; }

  if (!btnHit) {
    if (RE_RESUME.test(s)) { d.updatedAt = now; d.paused = false; await io.putDraft(d); return [question(d)]; }
    if (RE_MENU.test(s)) return null;
    if (RE_CANCEL.test(s)) { await io.putDraft(null); return [text('已取消，這次填的內容沒有存進愿力表。想再填時，傳「新增目標」就可以。')]; }
    if (d.paused && !isStart(raw)) return null; // 講師說晚點再填：一般訊息不當成答案
    if (isStart(raw) || now - d.updatedAt > IDLE_MS) return [askResume(d)];
  } else if (btnHit[1] !== d.id || btnHit[2] !== `${d.step}${d.sup ? '+' : ''}`) {
    return [text('這是前面題目的按鈕，請接著回答這一題：'), question(d)];
  }

  let value = btnHit ? btnHit.slice(3).join('|') : raw;
  let viaButton = Boolean(btnHit);
  const pending = d.pending || '';
  d.pending = '';
  d.paused = false;
  const done = async (msgs) => {
    d.updatedAt = now;
    if (eventId) d.lastEvent = eventId;
    await io.putDraft(d);
    return msgs;
  };
  if (viaButton && value === 'use') {
    if (!pending) return [question(d)];
    value = pending;
    viaButton = false;
  } else if (viaButton && value.startsWith('do:')) {
    const k = value.slice(3);
    return done(act(d, intentOptions(d).includes(k) ? k : 'chat'));
  } else if (viaButton && value.startsWith('go:')) {
    const k = value.slice(3);
    if (!earlier(d).includes(k)) return [question(d)];
    d.oldType = d.type || '';
    if (!(k === 'type' && d.step === 'detail')) { d.ret = d.step; d.retSup = Boolean(d.sup); }
    d.sup = false;
    d.step = k === 'goal' && d.goals.length ? 'pick' : k;
    return done([question(d)]);
  } else if (!viaButton && io.judge && needJudge(d, raw)) {
    const r = await io.judge(fillContext(d), raw);
    if (r && r.intent !== 'answer' && r.level !== 'unsure') {
      // 不是文字題時，這句本來就不能當答案，直接照意圖處理
      const isText = d.step === 'pick' || TEXT_STEPS.includes(d.step);
      return done(r.level === 'do' || !isText ? act(d, r.intent) : askWhich(d, raw, r.intent));
    }
    if (r && r.intent !== 'answer' && (d.step === 'pick' || TEXT_STEPS.includes(d.step))) return done(askWhich(d, raw, 'help'));
  }
  if (btnHit && value === 'cancel') { await io.putDraft(null); return [text('已取消，這次填的內容沒有存進愿力表。想再填時，傳「新增目標」就可以。')]; }

  if (d.step === 'confirm' && ((btnHit && value === 'save') || (!btnHit && RE_SAVE.test(s)))) {
    const r = await io.save(d);
    if (r.unbound) return { unbound: true };
    if (!r.ok) return [text('剛才沒有存成功，您填的內容還在。請稍後再按一次「確認儲存」。'), question(d)];
    await io.putDraft(null).catch(() => {}); // 清不掉也無妨：同一份再存不會重複
    return [card({
      tag: '已存進愿力表', title: `「${cut(d.krTitle, 60)}」`,
      lines: [note(`目標：${cut(d.goal, 60)}`), eg('還可以再補充：同一個目標通常會有 2～3 項關鍵成果。')],
      buttons: [btn({ type: 'postback', label: '同目標再加一項', data: `vow|start|${r.goalId}|1`, displayText: '同目標再加一項' }, true), btn({ type: 'postback', label: '新增其他目標', data: 'vow|start||1', displayText: '新增其他目標' }), ...(r.url ? [{ type: 'button', height: 'sm', style: 'link', action: { type: 'uri', label: '打開我的愿力表', uri: r.url } }] : [])],
      alt: `已存進愿力表：${cut(d.krTitle, 60)}`,
    })];
  }

  let say = '';
  if ((viaButton && value === 'back') || (!viaButton && !btnHit && RE_BACK.test(s))) {
    say = goBack(d);
  } else say = answer(d, value, viaButton);
  d.updatedAt = now;
  if (eventId) d.lastEvent = eventId;
  await io.putDraft(d);
  return say ? [text(say), question(d)] : [question(d)];
}

function askResume(d) {
  const filled = [d.goal && `目標：${cut(d.goal, 60)}`, d.krTitle && `關鍵成果：${cut(d.krTitle, 60)}`].filter(Boolean);
  return card({
    tag: '還沒填完', title: '您有一份填到一半，要接著填嗎？',
    lines: filled.map((x) => note(x)),
    buttons: [btn({ type: 'postback', label: '接著填', data: 'vow|resume', displayText: '接著填' }, true), btn({ type: 'postback', label: '重新開始', data: 'vow|restart', displayText: '重新開始' })],
  });
}
