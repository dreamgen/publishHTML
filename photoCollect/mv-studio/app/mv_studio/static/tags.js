// MV Studio — 照片與影片片段的集合式標籤與一般標籤：人工標註、批次標記、篩選、本機集合設定（v1.6）
// 依賴 app.js 的全域：state, api, toast, esc, loadCatalog, renderCatalogGrid
// 實際採用：人工 > 雲端（photoCollect 同步帶回）。人工清除＝空陣列；「還原雲端」＝移除人工值。

const TAG = { batch: false, sel: new Set(), fSet: "", fVal: "", editing: null, setup: false, bSet: "", bVal: "", draft: null };

function tagSchema() { return state._tagSchema || { sets: [], free_tags: [], has_cloud: false }; }

function effTags(p) {
  const out = {};
  for (const [k, v] of Object.entries(p.cloud_tags || {})) if (v && v.length) out[k] = [...v];
  for (const [k, v] of Object.entries(p.tags || {})) { if (v && v.length) out[k] = [...v]; else delete out[k]; }
  return out;
}
function effFree(p) { return Array.isArray(p.free_tags) ? p.free_tags : (p.cloud_free_tags || []); }
function isManual(p, set) { return !!(p.tags && Object.prototype.hasOwnProperty.call(p.tags, set)); }

// renderCatalogGrid 用的篩選
function tagFilter(p) {
  if (!TAG.fSet) return true;
  if (TAG.fSet === "__free") {
    const f = effFree(p);
    return TAG.fVal === "__none" ? !f.length : !TAG.fVal || f.includes(TAG.fVal);
  }
  const v = effTags(p)[TAG.fSet] || [];
  if (TAG.fVal === "__none") return !v.length;
  return !TAG.fVal || v.includes(TAG.fVal);
}

// 把修改套到本機物件（照片或片段），避免整頁重載時編輯框跳掉
function applyTagFields(o, fields) {
  if ("tags" in fields) {
    const cur = { ...(o.tags || {}) };
    for (const [k, v] of Object.entries(fields.tags || {})) { if (v === null) delete cur[k]; else cur[k] = v; }
    if (Object.keys(cur).length) o.tags = cur; else delete o.tags;
  }
  if ("free_tags" in fields) { if (fields.free_tags === null) delete o.free_tags; else o.free_tags = fields.free_tags; }
}

async function saveTags(filename, fields) {
  try {
    await api(`/api/projects/${state.projectId}/photos/update`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename, ...fields }),
    });
    const p = (state._photos || []).find((x) => x.filename === filename);
    if (p) applyTagFields(p, fields);
    renderCatalogGrid();
  } catch (e) { toast(e.message, true); }
}

// ── 照片卡片上的標籤列與編輯框 ──────────────────────────
function tagCardHtml(p) { return tagBlockHtml(p, p.filename); }

// 照片或片段共用的標籤列＋編輯框；key：照片檔名或 'clip:<id>'
function tagBlockHtml(p, key) {
  const sch = tagSchema();
  const eff = effTags(p);
  const free = effFree(p);
  const parts = Object.entries(eff).map(([k, v]) => `<span class="tg-pill ${isManual(p, k) ? "man" : ""}" title="${isManual(p, k) ? "人工標註" : "雲端"}">${esc(k)}：${esc(v.join("/"))}</span>`)
    .concat(free.map((f) => `<span class="tg-pill free">#${esc(f)}</span>`));
  const canEdit = sch.sets.length || sch.free_tags.length || true;
  const head = `<div class="tg-line">${parts.join("") || '<span class="tg-empty">未標記</span>'}
    ${canEdit ? `<button type="button" class="tg-edit-btn" data-role="tag-edit" title="編輯標籤">✎ 標籤</button>` : ""}</div>`;
  if (TAG.editing !== key) return head;
  const sets = sch.sets.map((s) => {
    const cur = eff[s.name] || [];
    return `<div class="tg-ed-set" data-set="${esc(s.name)}">
      <div class="tg-ed-h"><b>${esc(s.name)}</b><span>${s.multi ? "可複選" : "單選"}${s.source === "cloud" ? "・雲端集合" : ""}</span>
        ${isManual(p, s.name) && (p.cloud_tags || {})[s.name] ? `<button type="button" class="tg-mini" data-role="tag-revert" data-set="${esc(s.name)}">還原雲端</button>` : ""}</div>
      <div class="tg-chips">${s.values.map((v) => `<button type="button" class="tg-chip ${cur.includes(v) ? "on" : ""}" data-role="tag-val" data-set="${esc(s.name)}" data-val="${esc(v)}">${esc(v)}</button>`).join("")}</div>
    </div>`;
  }).join("");
  const freeAll = [...new Set([...(sch.free_tags || []), ...free])];
  return head + `<div class="tg-editor">
    ${sets || '<div class="tg-empty">還沒有集合：按上方「⚙️ 集合設定」新增，或連結 photoCollect 雲端後同步。</div>'}
    <div class="tg-ed-set"><div class="tg-ed-h"><b>一般標籤</b><span>可複選</span>
      ${Array.isArray(p.free_tags) && (p.cloud_free_tags || []).length ? `<button type="button" class="tg-mini" data-role="free-revert">還原雲端</button>` : ""}</div>
      <div class="tg-chips">${freeAll.map((t) => `<button type="button" class="tg-chip ${free.includes(t) ? "on" : ""}" data-role="free-val" data-val="${esc(t)}">#${esc(t)}</button>`).join("")}
        <input type="text" class="tg-input" data-role="free-add" maxlength="12" placeholder="＋ 自訂後按 Enter" /></div>
    </div>
    <div style="text-align:right;"><button type="button" class="btn small" data-role="tag-done">完成</button></div>
  </div>`;
}

function bindTagCard(card, p) {
  // 批次模式：點縮圖改成選取（攔在捕獲階段，避免開啟全螢幕或設定焦點）
  const thumb = card.querySelector(".thumb-wrap");
  if (TAG.batch) {
    card.classList.toggle("tg-selected", TAG.sel.has(p.filename));
    const mark = document.createElement("span");
    mark.className = "tg-check";
    mark.textContent = TAG.sel.has(p.filename) ? "✓" : "";
    thumb && thumb.appendChild(mark);
    thumb && thumb.addEventListener("click", (ev) => {
      ev.stopImmediatePropagation(); ev.preventDefault();
      if (TAG.sel.has(p.filename)) TAG.sel.delete(p.filename); else TAG.sel.add(p.filename);
      card.classList.toggle("tg-selected", TAG.sel.has(p.filename));
      mark.textContent = TAG.sel.has(p.filename) ? "✓" : "";
      paintBatchCount();
    }, true);
  }
  bindTagBlock(card, p, p.filename, (fields) => saveTags(p.filename, fields), renderCatalogGrid);
}

// 綁定標籤列與編輯框：save(fields) 回傳 Promise；rerender() 重畫所在清單
function bindTagBlock(card, p, key, save, rerender) {
  card.querySelector('[data-role="tag-edit"]')?.addEventListener("click", () => {
    TAG.editing = TAG.editing === key ? null : key;
    rerender();
  });
  card.querySelector('[data-role="tag-done"]')?.addEventListener("click", () => { TAG.editing = null; rerender(); });
  card.querySelectorAll('[data-role="tag-val"]').forEach((b) => b.addEventListener("click", () => {
    const set = b.dataset.set, val = b.dataset.val;
    const s = tagSchema().sets.find((x) => x.name === set);
    const cur = new Set(effTags(p)[set] || []);
    if (cur.has(val)) cur.delete(val); else { if (!s || !s.multi) cur.clear(); cur.add(val); }
    save({ tags: { [set]: [...cur] } });
  }));
  card.querySelectorAll('[data-role="tag-revert"]').forEach((b) => b.addEventListener("click", () => save({ tags: { [b.dataset.set]: null } })));
  card.querySelector('[data-role="free-revert"]')?.addEventListener("click", () => save({ free_tags: null }));
  card.querySelectorAll('[data-role="free-val"]').forEach((b) => b.addEventListener("click", () => {
    const cur = new Set(effFree(p));
    if (cur.has(b.dataset.val)) cur.delete(b.dataset.val); else cur.add(b.dataset.val);
    save({ free_tags: [...cur] });
  }));
  const inp = card.querySelector('[data-role="free-add"]');
  inp?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    const t = inp.value.trim().replace(/^#\s*/, "");
    if (!t) return;
    save({ free_tags: [...new Set([...effFree(p), t])] }).then(() => {
      card.isConnected || document.querySelector(`[data-role="free-add"]`)?.focus();
    });
  });
}

// ── 工具列：篩選、批次標記、集合設定 ──────────────────────
function renderTagPanel() {
  const el = document.getElementById("tagPanel");
  if (!el) return;
  const sch = tagSchema();
  const fSetOpts = [`<option value="">全部標籤</option>`]
    .concat(sch.sets.map((s) => `<option value="${esc(s.name)}" ${TAG.fSet === s.name ? "selected" : ""}>${esc(s.name)}</option>`))
    .concat(`<option value="__free" ${TAG.fSet === "__free" ? "selected" : ""}>一般標籤</option>`);
  let fValHtml = "";
  if (TAG.fSet) {
    const vals = TAG.fSet === "__free" ? [...new Set([...(sch.free_tags || []), ...(state._photos || []).flatMap(effFree)])] : ((sch.sets.find((s) => s.name === TAG.fSet) || {}).values || []);
    fValHtml = `<select id="tgFilterVal"><option value="">任一</option><option value="__none" ${TAG.fVal === "__none" ? "selected" : ""}>未標記</option>
      ${vals.map((v) => `<option value="${esc(v)}" ${TAG.fVal === v ? "selected" : ""}>${esc(v)}</option>`).join("")}</select>`;
  }
  el.innerHTML = `
    <div class="toolbar tg-toolbar">
      <span class="tg-title">🏷️ 標籤</span>
      <select id="tgFilterSet">${fSetOpts.join("")}</select>${fValHtml}
      <div class="spacer"></div>
      <button type="button" class="btn small ${TAG.batch ? "primary" : ""}" id="tgBatchToggle">${TAG.batch ? "結束批次標記" : "批次標記"}</button>
      <button type="button" class="btn small" id="tgSetupToggle">⚙️ 集合設定</button>
    </div>
    ${TAG.batch ? batchBarHtml() : ""}
    ${TAG.setup ? setupHtml() : ""}`;
  el.querySelector("#tgFilterSet").addEventListener("change", (e) => { TAG.fSet = e.target.value; TAG.fVal = ""; renderTagPanel(); renderCatalogGrid(); });
  el.querySelector("#tgFilterVal")?.addEventListener("change", (e) => { TAG.fVal = e.target.value; renderCatalogGrid(); });
  el.querySelector("#tgBatchToggle").addEventListener("click", () => { TAG.batch = !TAG.batch; TAG.sel.clear(); renderTagPanel(); renderCatalogGrid(); });
  el.querySelector("#tgSetupToggle").addEventListener("click", () => { TAG.setup = !TAG.setup; TAG.draft = null; renderTagPanel(); });
  if (TAG.batch) bindBatchBar(el);
  if (TAG.setup) bindSetup(el);
}

function batchBarHtml() {
  const sch = tagSchema();
  if (!TAG.bSet || (TAG.bSet !== "__free" && !sch.sets.some((s) => s.name === TAG.bSet))) TAG.bSet = sch.sets[0] ? sch.sets[0].name : "__free";
  const s = sch.sets.find((x) => x.name === TAG.bSet);
  const valCtl = TAG.bSet === "__free"
    ? `<input type="text" id="tgBVal" maxlength="12" placeholder="例如：感動" value="${esc(TAG.bVal)}" />`
    : `<select id="tgBVal"><option value="">選擇值…</option>${(s ? s.values : []).map((v) => `<option value="${esc(v)}" ${TAG.bVal === v ? "selected" : ""}>${esc(v)}</option>`).join("")}
        <option value="__clear" ${TAG.bVal === "__clear" ? "selected" : ""}>人工清除（標為沒有）</option>
        <option value="__revert" ${TAG.bVal === "__revert" ? "selected" : ""}>還原雲端（移除人工值）</option></select>`;
  return `<div class="tg-batch">
    <b id="tgBCount">已選 ${TAG.sel.size} 張</b><span>點縮圖選取 →</span>
    <select id="tgBSet">${sch.sets.map((x) => `<option value="${esc(x.name)}" ${TAG.bSet === x.name ? "selected" : ""}>${esc(x.name)}</option>`).join("")}
      <option value="__free" ${TAG.bSet === "__free" ? "selected" : ""}>一般標籤（加上）</option></select>
    ${valCtl}
    <button type="button" class="btn small primary" id="tgBApply">套用</button>
    <button type="button" class="btn small" id="tgBAll">全選目前顯示</button>
    <button type="button" class="btn small" id="tgBNone">清除選取</button>
  </div>`;
}
function paintBatchCount() { const c = document.getElementById("tgBCount"); if (c) c.textContent = `已選 ${TAG.sel.size} 張`; }

function bindBatchBar(el) {
  el.querySelector("#tgBSet").addEventListener("change", (e) => { TAG.bSet = e.target.value; TAG.bVal = ""; renderTagPanel(); });
  const v = el.querySelector("#tgBVal");
  v.addEventListener(v.tagName === "INPUT" ? "input" : "change", (e) => { TAG.bVal = e.target.value; });
  el.querySelector("#tgBAll").addEventListener("click", () => {
    let photos = state._photos || [];
    if (state.photosFilterPending) photos = photos.filter((p) => !p.analyzed);
    if (state.photosFilterTheme) photos = photos.filter((p) => p.theme === state.photosFilterTheme);
    photos.filter(tagFilter).forEach((p) => TAG.sel.add(p.filename));
    renderCatalogGrid(); paintBatchCount();
  });
  el.querySelector("#tgBNone").addEventListener("click", () => { TAG.sel.clear(); renderCatalogGrid(); paintBatchCount(); });
  el.querySelector("#tgBApply").addEventListener("click", async () => {
    if (!TAG.sel.size) { toast("請先點縮圖選取照片", true); return; }
    const body = { filenames: [...TAG.sel] };
    if (TAG.bSet === "__free") {
      const t = (TAG.bVal || "").trim().replace(/^#\s*/, "");
      if (!t) { toast("請輸入一般標籤", true); return; }
      body.free_add = [t];
    } else {
      if (!TAG.bVal) { toast("請選擇要套用的值", true); return; }
      body.set = TAG.bSet;
      if (TAG.bVal === "__revert") body.revert = true;
      else body.values = TAG.bVal === "__clear" ? [] : [TAG.bVal];
    }
    try {
      const r = await api(`/api/projects/${state.projectId}/photos/tags_batch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      toast(`已標記 ${r.updated} 張`);
      TAG.sel.clear();
      await loadCatalog();
    } catch (e) { toast(e.message, true); }
  });
}

// ── 本機自訂集合設定（雲端集合唯讀） ──────────────────────
function setupHtml() {
  const sch = tagSchema();
  if (!TAG.draft) TAG.draft = {
    sets: sch.sets.filter((s) => s.source === "local").map((s) => ({ ...s, values: [...s.values], balance: { ...(s.balance || { mode: "none" }) } })),
    free: (sch.local_free_tags || []).join("、"),
  };
  const cloud = sch.sets.filter((s) => s.source === "cloud");
  const modeOpts = (m) => [["none", "不計比例"], ["even", "均衡"], ["min", "保底"], ["ratio", "指定比例"]]
    .map(([k, l]) => `<option value="${k}" ${m === k ? "selected" : ""}>${l}</option>`).join("");
  const rows = TAG.draft.sets.map((s, i) => {
    const b = s.balance || { mode: "none" };
    let extra = "";
    if (b.mode === "min") extra = `<label>每個至少 <input type="number" min="1" data-i="${i}" data-k="min" value="${b.min || 10}" style="width:64px" /> 張</label>`;
    if (b.mode === "ratio") extra = `<label>比例 <input type="text" data-i="${i}" data-k="ratio" style="width:220px" placeholder="全景=30、中景=40、特寫=30"
        value="${esc(s.values.map((v) => `${v}=${(b.targets || {})[v] ?? 0}`).join("、"))}" /></label>`;
    return `<div class="tg-setrow">
      <input type="text" data-i="${i}" data-k="name" value="${esc(s.name)}" maxlength="12" placeholder="集合名稱" style="width:110px" />
      <input type="text" data-i="${i}" data-k="values" value="${esc(s.values.join("、"))}" placeholder="選項，用、或逗號分隔" style="flex:1;min-width:200px" />
      <label><input type="checkbox" data-i="${i}" data-k="multi" ${s.multi ? "checked" : ""} /> 複選</label>
      <select data-i="${i}" data-k="mode">${modeOpts(b.mode)}</select>${extra}
      <button type="button" class="btn small" data-del="${i}">刪除</button></div>`;
  }).join("");
  return `<div class="tg-setup">
    ${cloud.length ? `<div class="tg-setup-h">雲端集合（photoCollect 設定，隨同步更新，這裡唯讀）</div>
      <div class="tg-chips">${cloud.map((s) => `<span class="tg-pill">${esc(s.name)}：${esc(s.values.join("/"))}</span>`).join("")}</div>` : ""}
    <div class="tg-setup-h">本機自訂集合（沒有連結雲端，或想多記錄雲端沒有的維度時使用；照片分配會依平衡規則選片）</div>
    ${rows || '<div class="tg-empty">還沒有本機集合。</div>'}
    <div><button type="button" class="btn small" id="tgSetAdd">＋ 新增集合</button></div>
    <div class="tg-setup-h">一般標籤建議（用、或逗號分隔）</div>
    <input type="text" id="tgFreeList" value="${esc(TAG.draft.free)}" placeholder="笑容、感動、精彩瞬間" style="width:100%" />
    <div style="text-align:right;margin-top:8px;"><button type="button" class="btn small" id="tgSetCancel">取消</button>
      <button type="button" class="btn small primary" id="tgSetSave">儲存集合設定</button></div>
  </div>`;
}

function bindSetup(el) {
  const d = TAG.draft;
  el.querySelectorAll(".tg-setrow [data-k]").forEach((inp) => {
    const ev = inp.type === "checkbox" || inp.tagName === "SELECT" ? "change" : "input";
    inp.addEventListener(ev, () => {
      const s = d.sets[+inp.dataset.i];
      const k = inp.dataset.k;
      if (k === "name") s.name = inp.value;
      if (k === "values") s.values = inp.value.split(/[,，、\n]/).map((x) => x.trim()).filter(Boolean);
      if (k === "multi") s.multi = inp.checked;
      if (k === "min") s.balance = { mode: "min", min: +inp.value || 10 };
      if (k === "ratio") {
        const t = {};
        inp.value.split(/[,，、]/).forEach((pair) => { const m = pair.split("="); if (m.length === 2) t[m[0].trim()] = +m[1] || 0; });
        s.balance = { mode: "ratio", targets: t };
      }
      if (k === "mode") {
        const m = inp.value;
        if (m === "ratio") { const each = Math.floor(100 / Math.max(1, s.values.length)); s.balance = { mode: m, targets: Object.fromEntries(s.values.map((v, j) => [v, j === 0 ? 100 - each * (s.values.length - 1) : each])) }; }
        else s.balance = m === "min" ? { mode: m, min: 10 } : { mode: m };
        renderTagPanel();
      }
    });
  });
  el.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { d.sets.splice(+b.dataset.del, 1); renderTagPanel(); }));
  el.querySelector("#tgSetAdd").addEventListener("click", () => { d.sets.push({ name: "", values: [], multi: false, balance: { mode: "none" } }); renderTagPanel(); });
  el.querySelector("#tgFreeList").addEventListener("input", (e) => { d.free = e.target.value; });
  el.querySelector("#tgSetCancel").addEventListener("click", () => { TAG.setup = false; TAG.draft = null; renderTagPanel(); });
  el.querySelector("#tgSetSave").addEventListener("click", async () => {
    try {
      const free = d.free.split(/[,，、]/).map((x) => x.trim()).filter(Boolean);
      const r = await api(`/api/projects/${state.projectId}/tags/schema`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tag_sets: d.sets.filter((s) => s.name.trim() || s.values.length), free_tags: free }),
      });
      state._tagSchema = r.tag_schema;
      TAG.setup = false; TAG.draft = null;
      toast("已儲存集合設定");
      renderTagPanel(); renderCatalogGrid();
    } catch (e) { toast(e.message, true); }
  });
}

// ── 影片片段（video.js 的影片挑選器與選片視窗呼叫）────────────
function clipTagHtml(c) { return tagBlockHtml(c, `clip:${c.clip_id}`); }

function bindClipTag(row, c, rerender) {
  bindTagBlock(row, c, `clip:${c.clip_id}`, async (fields) => {
    try {
      const r = await api(`/api/projects/${state.projectId}/clips/update`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clip_id: c.clip_id, ...fields }),
      });
      applyTagFields(c, fields);
      if (r && r.clip) { c.tags = r.clip.tags; c.free_tags = r.clip.free_tags; if (!r.clip.tags) delete c.tags; if (!("free_tags" in r.clip)) delete c.free_tags; }
      // 片段清單也同步到影片總表（V.data.clips）
      const all = (typeof V !== "undefined" && V.data && V.data.clips) || [];
      const twin = all.find((x) => x.clip_id === c.clip_id);
      if (twin && twin !== c) applyTagFields(twin, fields);
      rerender();
    } catch (e) { toast(e.message, true); }
  }, rerender);
}

// 選片視窗卡片上的精簡標籤（不可編輯）
function clipTagPills(c) {
  const eff = effTags(c);
  const free = effFree(c);
  const parts = Object.entries(eff).map(([k, v]) => `${k}:${v.join("/")}`).concat(free.map((f) => `#${f}`));
  return parts.length ? `<span class="cp-card-tags" title="${esc(parts.join(" · "))}">🏷️ ${esc(parts.join(" · "))}</span>` : "";
}
