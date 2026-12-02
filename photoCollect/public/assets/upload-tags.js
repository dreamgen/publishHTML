// 快速上傳：上傳中依拍攝時間自動分組，順手補標籤（必填與急徵直接顯示，選填收在「更多標籤」）
import { $, el } from './upload-core.js';
import { buildTagPicker, stateFromItem, tagsPayload, missingRequired } from './upload-tagui.js';

const toMinute = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const TAG_OK = new Set(['wait', 'busy', 'done']);

// 依拍攝時間猜環節（與伺服器 segmentOf 同精神的簡化版，只用來分組顯示）
export function autoGroupOf(t, info) {
  if (!t || t.length < 16) return { key: '_none', label: '沒有拍攝時間', sub: '' };
  const hm = t.slice(11, 16);
  const day = t.slice(0, 10);
  const m = toMinute(hm);
  for (const r of (info && info.rotations) || []) {
    const sl = r.slots.find((x) => (!x.date || x.date === day) && m >= toMinute(x.start) && m < toMinute(x.end) + 10);
    if (sl) return { key: `rot:${r.id}`, label: r.title, sub: '選小隊後會自動對到當時的關卡', rot: true };
  }
  const hits = ((info && info.segments) || []).filter((x) => !x.kind && x.start <= hm && hm < x.end && (!x.date || x.date === day));
  if (hits.length) return { key: hits[0].name, label: hits[0].name, sub: `${hits[0].start}–${hits[0].end}` };
  return { key: '_other', label: '其他時間', sub: '不在流程表的時段內' };
}

export function createTagController({ getSession, getInfo, api, deviceId, say }) {
  let tagTimer = 0;
  const openMore = new Set(); // 「更多標籤」展開中的分組（重畫時保留）

  async function patchTags(it) {
    try {
      await fetch(`${api}/mine/${it.hash}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-device': deviceId },
        body: JSON.stringify({ groups: it.groups || [], tags: it.tags || {}, ftags: it.ftags || [] }),
      });
    } catch (_) { /* 網路斷了就算了，之後可在「我上傳的照片」改 */ }
  }

  // 把標籤套用到一組照片：還沒送出的改 meta；已傳完的呼叫「我上傳的照片」API；正在傳的等傳完再補
  function applyTags(items, p) {
    for (const it of items) {
      it.groups = p.groups;
      it.tags = p.tags;
      it.ftags = p.ftags;
      if (it.meta && (it.status === 'wait' || it.status === 'busy')) Object.assign(it.meta, { groups: p.groups, tags: p.tags, ftags: p.ftags });
      if (it.status === 'busy') it.patchAfter = true;
      if (it.status === 'done') patchTags(it);
    }
  }

  function paintTags() {
    const S = getSession();
    const info = getInfo();
    if (!S || !S.opts.quick || $('tag-panel').hidden) return;
    const box = $('tag-groups');
    const groups = new Map();
    for (const it of S.items) {
      if (!it.hash || !TAG_OK.has(it.status)) continue; // 還在檢查、略過、失敗的不列
      const g = autoGroupOf(it.exifTime, info);
      if (!groups.has(g.key)) groups.set(g.key, { ...g, items: [] });
      groups.get(g.key).items.push(it);
    }
    // 焦點在面板內時不整個重畫，避免點到一半跳掉
    const sig = [...groups.keys()].join('|') + [...groups.values()].map((g) => g.items.length).join(',');
    if (box.contains(document.activeElement) && box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.replaceChildren(...[...groups.values()].map((g) => {
      const state = stateFromItem(g.items[0]);
      const thumbs = el('div', { class: 'tag-thumbs', 'aria-hidden': 'true' },
        ...g.items.slice(0, 3).map((it) => (it.thumbUrl ? el('img', { src: it.thumbUrl, alt: '' }) : el('span', {}))));
      const times = g.items.map((it) => (it.exifTime || '').slice(11, 16)).filter(Boolean).sort();
      const sub = g.rot ? g.sub : times.length ? `${times[0]}–${times[times.length - 1]}` : g.sub;
      const need = el('div', { class: 'req-need', role: 'status' });
      const paintNeed = () => {
        const miss = missingRequired(info, state);
        need.textContent = miss.length ? `請選擇：${miss.join('、')}` : '';
        need.hidden = !miss.length;
      };
      const { main, more } = buildTagPicker(info, state, (d, v, on) => {
        applyTags(g.items, tagsPayload(state));
        paintNeed();
        if (d && v) say(`${g.label}${on ? '已標記' : '已取消'}：${d.name} ${v.label}`);
      }, { singleGroup: !!g.rot });
      if (more) {
        if (openMore.has(g.key)) more.open = true;
        more.addEventListener('toggle', () => { if (more.open) openMore.add(g.key); else openMore.delete(g.key); });
      }
      paintNeed();
      return el('section', { class: 'tag-card', 'aria-label': `${g.label}，${g.items.length} 張` },
        el('div', { class: 'tag-top' }, thumbs, el('div', { class: 'tag-name' }, el('b', {}, `${g.label} · ${g.items.length} 張`), el('span', {}, sub))),
        ...main, need, more);
    }));
  }

  function scheduleTags() {
    if (tagTimer) return;
    tagTimer = setTimeout(() => { tagTimer = 0; paintTags(); }, 400);
  }

  function reset() {
    clearTimeout(tagTimer);
    tagTimer = 0;
    openMore.clear();
  }

  // 相容舊名稱：upload-queue 傳完後會呼叫 patchGroups 補送
  return { scheduleTags, paintTags, applyTags, patchGroups: patchTags, patchTags, reset };
}
