/**
 * LINE 1 對 1「修改資料」申請：講師提出要改的姓名、單位、電話或其他事項，由管理員在後台審核後修改
 *
 * 申請存在 lecturers/{id}/profileReq = { at, name?, unit?, phone?, note? }；送出不會直接改名冊。
 * 本檔只有流程與判斷，存取由 worker.js 傳入的 io 處理：
 *   io.getDraft() / io.putDraft(d|null) / io.getLecturer() / io.getUnits() / io.submit(d) / io.withdraw(lecId)
 */
import { btn, card, compact, cut, eg, note, text, T, C, RE_MENU, isStart } from './chat-flow.js';

const LIVE_MS = 30 * 60 * 1000; // 只有兩三題，擱太久就不再把訊息當成答案
export const FIELDS = [['name', '姓名'], ['unit', '單位'], ['phone', '電話'], ['note', '其他']];
/** 不分單位的團隊沒有「單位」這一項 */
const fieldsOf = (d) => FIELDS.filter(([f]) => f !== 'unit' || !d.noUnit);
const label = (f) => FIELDS.find((x) => x[0] === f)[1];

const VERB = '修改|更改|更正|變更|改|換|轉';
const NOUN = '姓名|名字|單位|電話|手機號碼|手機|個人資料|基本資料|資料';
const RE_STRICT = new RegExp(`^(我要|我想|想要|請幫我|幫我)?(${VERB})(我的)?(${NOUN})$`);
const RE_LOOSE = new RegExp(`(${NOUN}).{0,8}(${VERB}|錯)|(${VERB}).{0,4}(${NOUN})`);
const fieldOf = (s) => (/姓名|名字/.test(s) ? 'name' : /單位/.test(s) ? 'unit' : /電話|手機/.test(s) ? 'phone' : '');

/** 是不是要修改資料？strict：正在填目標時只認簡短的指令，避免把答案誤判 */
export function parseIntent(raw, strict) {
  const s = compact(raw);
  if (strict ? !RE_STRICT.test(s) : !(s.length <= 40 && RE_LOOSE.test(s))) return null;
  const hit = /(?:改成|改為|換成|換到|轉到|轉成|更正為|更正成|變更為|應該是|要改|才對是)[:]?(.+)$/.exec(s);
  const value = hit ? hit[1].replace(/[。.!,]*(謝謝.*|感恩.*|才對)?[。.!,]*$/, '') : '';
  const field = fieldOf(hit ? s.slice(0, hit.index) : s);
  return { field, value: field && !new RegExp(`^(${NOUN})$`).test(value) ? value : '' };
}

/** 檢查並整理輸入；回傳 { value } 或 { error } */
export function cleanValue(field, raw, lec, units) {
  const t = String(raw || '').trim();
  if (field === 'name') {
    const v = t.normalize('NFKC').replace(/\s+/g, ' ').replace(/(講師|老師)$/, '').trim();
    const n = Array.from(v).length;
    if (n < 2 || n > 20 || /[\d<>|{}]/.test(v)) return { error: '請只傳姓名，例如「王小明」。' };
    return v === lec.name ? { error: `名冊上已經是「${v}」了。` } : { value: v };
  }
  if (field === 'unit') {
    const s = compact(t);
    const byNum = /^\d+$/.test(s) ? units[Number(s) - 1] : '';
    const like = units.filter((u) => u === s || (s.length >= 2 && (u.includes(s) || s.includes(u))));
    const v = byNum || units.find((u) => u === s) || (like.length === 1 ? like[0] : '');
    if (!v) return { error: like.length > 1 ? `有 ${like.length} 個相近的單位：${like.join('、')}。請傳完整名稱。` : '找不到這個單位，請點選或回覆前面的數字。' };
    return v === lec.unit ? { error: `名冊上已經是「${v}」了。` } : { value: v };
  }
  if (field === 'phone') {
    const v = t.normalize('NFKC').replace(/[\s()-]/g, '');
    if (!/^\+?\d{8,15}$/.test(v)) return { error: '請傳完整的電話號碼，例如「0912345678」。' };
    return v === String(lec.phone || '') ? { error: '名冊上已經是這個號碼了。' } : { value: v };
  }
  if (!t) return { error: '請用文字說明要修改什麼。' };
  if (Array.from(t).length > 200) return { error: `這段有 ${Array.from(t).length} 個字，請縮短到 200 字以內。` };
  return { value: t };
}

const pb = (d, value, lab) => ({ type: 'postback', label: cut(lab, 20), data: `pro|${d.id}|${d.step}|${value}`, displayText: cut(lab, 100) });
const cancel = (d) => [pb(d, 'cancel', '取消')];
const row = (k, v) => ({ type: 'box', layout: 'vertical', margin: 'md', contents: [T(k, { size: 'xs', color: C.mute }), T(v, { size: 'md', color: C.ink })] });
const changeRows = (d) => FIELDS.filter(([f]) => d.req[f]).map(([f, n]) => row(n, f === 'note' ? d.req[f] : `${d.cur[f] || '未填'} → ${d.req[f]}`));

export function question(d) {
  if (d.step === 'menu') {
    return card({
      tag: '修改資料', title: '要修改哪一項？',
      lines: [row('姓名', d.cur.name), ...(d.noUnit ? [] : [row('單位', d.cur.unit)]), eg(d.noUnit ? '也可以直接傳，例如「電話改成 0912345678」。' : '也可以直接傳，例如「單位改成天仁」。')],
      buttons: fieldsOf(d).map(([f, n]) => btn(pb(d, f, f === 'note' ? '其他要更正的事' : n))), quick: cancel(d),
    });
  }
  if (d.step === 'name') return card({ tag: '修改姓名', title: '正確的姓名是？', lines: [note(`現在是：${d.cur.name}`)], quick: cancel(d) });
  if (d.step === 'phone') return card({ tag: '修改電話', title: '新的電話號碼是？', lines: [note('只有管理端看得到。')], quick: cancel(d) });
  if (d.step === 'note') return card({ tag: '其他要更正的事', title: '請用一句話說明', lines: [eg('例：目標寫錯地方，想請管理員協助')], quick: cancel(d) });
  if (d.step === 'unit') {
    const cells = d.units.map((u, i) => btn(pb(d, String(i + 1), `${i + 1}. ${u}`)));
    const rows = [];
    for (let i = 0; i < cells.length; i += 2) rows.push({ type: 'box', layout: 'horizontal', spacing: 'sm', contents: cells.slice(i, i + 2) });
    return card({ tag: '修改單位', title: '正確的單位是哪一個？', lines: [note(`現在是：${d.cur.unit}`), eg('點選，或回覆前面的數字。')], buttons: rows, quick: cancel(d) });
  }
  return card({
    tag: '確認申請', title: '這樣送給管理員可以嗎？', lines: changeRows(d),
    buttons: [btn(pb(d, 'send', '送出申請'), true), btn(pb(d, 'more', '還要改別的'))], quick: cancel(d),
  });
}

function pendingCard(lec) {
  const d = { cur: lec, req: lec.profileReq };
  return card({
    tag: '等待管理員處理', title: '您已經送出修改申請', lines: [...changeRows(d), eg('處理好後，您下次傳訊息來就會告訴您結果。')],
    buttons: [btn({ type: 'postback', label: '還要改別的', data: 'pro|again', displayText: '還要改別的' }), btn({ type: 'postback', label: '撤回申請', data: 'pro|withdraw', displayText: '撤回申請' })],
  });
}

function setValue(d, field, raw) {
  const r = cleanValue(field, raw, d.cur, d.units);
  if (r.error) return r.error;
  d.req[field] = r.value;
  d.step = 'confirm';
  return '';
}

/**
 * 回傳 messages；{ unbound: true } 表示尚未綁定；null 表示與修改資料無關。
 * goalActive：正在填目標（判斷要更嚴格）
 */
export async function handleProfile(io, { text: raw, data, eventId }, goalActive, now = Date.now()) {
  const p = String(data || '').startsWith('pro|') ? String(data).split('|') : null;
  let d = await io.getDraft();
  if (d && now - d.updatedAt > LIVE_MS) d = null;
  if (d) { d.req = d.req || {}; d.units = d.units || []; }
  if (d && eventId && d.lastEvent === eventId) return [];
  const s = compact(raw);
  if (d && !p && (data || isStart(raw) || RE_MENU.test(s))) { await io.putDraft(null); return null; } // 改做別的事

  const want = !p && !data ? parseIntent(raw, goalActive || Boolean(d)) : null;
  if (want || (p && ['start', 'again', 'withdraw'].includes(p[1]))) {
    const lec = await io.getLecturer();
    if (!lec) return { unbound: true };
    if (lec.status === 'disabled') return [text('您的愿力表目前是停用狀態，請洽負責人。')];
    if (p && p[1] === 'withdraw') {
      await io.withdraw(lec.id);
      return [text('已撤回修改申請，名冊維持原本的資料。')];
    }
    if (lec.profileReq && !(want && want.field) && !(p && p[1] === 'again')) return [pendingCard(lec)];
    const field = want && !(io.noUnit && want.field === 'unit') ? want.field : ''; // 不分單位時，提到單位就給選單
    const units = field === 'unit' || !field ? (await io.getUnits()).filter((u) => u !== lec.unit) : [];
    d = { id: `${now}${Math.random().toString(36).slice(2, 6)}`, lecId: lec.id, cur: { name: lec.name || '', unit: lec.unit || '', phone: lec.phone || '' }, units, req: {}, step: field || 'menu', updatedAt: now, ...(io.noUnit ? { noUnit: true } : {}) };
    if (eventId) d.lastEvent = eventId;
    const say = field && want.value ? setValue(d, field, want.value) : '';
    await io.putDraft(d);
    return say ? [text(say), question(d)] : [question(d)];
  }
  if (!d) return p ? [text('這份申請已經送出或取消了。要再修改，請傳「修改資料」。')] : null;
  if (p && (p[1] !== d.id || p[2] !== d.step)) return [text('這是前面題目的按鈕，請接著回答這一題：'), question(d)];

  const value = p ? p[3] : raw;
  if (p ? value === 'cancel' : /^(取消|不改了|不用了|結束)$/.test(s)) {
    await io.putDraft(null);
    return [text('已取消，沒有送出申請。')];
  }
  let say = '';
  if (d.step === 'menu') {
    const f = p ? value : (fieldsOf(d)[Number(s) - 1] || [fieldOf(s) || (s === '其他' ? 'note' : '')])[0];
    if (fieldsOf(d).some((x) => x[0] === f)) d.step = f; else say = '請點選要修改的項目。';
    if (d.step === 'unit' && !d.units.length) d.units = (await io.getUnits()).filter((u) => u !== d.cur.unit);
  } else if (d.step === 'confirm') {
    if (p ? value === 'send' : /^(確認|送出|送出申請|好|好的|可以|是|ok)$/i.test(s)) {
      const r = await io.submit(d);
      if (r.unbound) return { unbound: true };
      if (!r.ok) return [text('剛才沒有送成功，內容還在。請稍後再按一次「送出申請」。'), question(d)];
      await io.putDraft(null).catch(() => {});
      return [card({ tag: '已送出', title: '已送給管理員', lines: [...changeRows(d), note('處理好後，您下次傳訊息來就會告訴您結果。在那之前仍顯示原本的資料。')] })];
    }
    if (value === 'more' || s === '還要改別的') d.step = 'menu'; else say = '請按「送出申請」，或按「還要改別的」。';
  } else {
    say = setValue(d, d.step, d.step === 'unit' || !p ? value : '');
  }
  d.updatedAt = now;
  if (eventId) d.lastEvent = eventId;
  await io.putDraft(d);
  return say ? [text(say), question(d)] : [question(d)];
}
