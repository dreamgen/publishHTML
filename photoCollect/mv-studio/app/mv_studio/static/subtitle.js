// 只做字幕：選影片或歌曲 → 自動對時 → 校對 → 輸出字幕檔或燒進影片
// 沿用 app.js 的 api／toast／esc／openFsBrowser／clearPoll／themePickerHtml
"use strict";

const sb = { id: "", d: null, sel: -1, undo: [], onlyLow: false, timer: null, saving: null, dirty: false, media: null, raf: 0, seen: {} };
const SB_POST = (path, body = {}) => api(`/api/subtitles${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const SB_WORD = /[A-Za-z0-9\u00c0-\u024f'’-]+|[\s\S]/gu;
const SB_MODELS = [["small", "快速", "約 0.5 GB，較容易聽錯"], ["medium", "標準", "約 1.5 GB，多數歌曲適用"], ["large", "仔細", "約 3 GB，很慢，需要較多記憶體"]];

// 與 lib/subtitle.py 的 tokens() 相同：中文一字、英數一詞，標點併入前一個
function sbTokens(text) {
  const out = [];
  let lead = "";
  for (const s of String(text).match(SB_WORD) || []) {
    if (/^[\p{L}\p{N}]/u.test(s)) { out.push(lead + s); lead = ""; } else if (out.length) out[out.length - 1] += s; else lead += s;
  }
  if (lead && !out.length) out.push(lead);
  return out;
}
function sbClock(t) {
  const d = Math.max(0, Math.round(t * 100));
  return `${Math.floor(d / 6000)}:${String(Math.floor(d / 100) % 60).padStart(2, "0")}.${String(d % 100).padStart(2, "0")}`;
}
function sbParse(s) {
  const m = /^(?:(\d+):)?(\d{1,4}(?:\.\d{1,3})?)$/.exec(String(s).trim().replace("：", ":"));
  return m ? (Number(m[1] || 0) * 60) + Number(m[2]) : null;
}
function sbTop(title, back = "#/subtitle") {
  return `<header class="topbar"><div class="brand" id="sbHome" role="link" tabindex="0">MV Studio</div><a href="${back}" class="song-title">${title}</a>${themePickerHtml()}</header>`;
}
function sbBindTop(app) {
  const h = app.querySelector("#sbHome");
  h.addEventListener("click", () => navigate("#/"));
  h.addEventListener("keydown", (e) => { if (e.key === "Enter") navigate("#/"); });
  bindThemeSelects(app);
}
function sbStop() {
  cancelAnimationFrame(sb.raf);
  if (sb.media) { sb.media.pause(); sb.media = null; }
}
window.addEventListener("hashchange", () => { sbStop(); if (sb.dirty) sbSave(); });
window.addEventListener("beforeunload", (e) => { if (sb.dirty) { sbSave(); e.preventDefault(); } });

async function renderSubtitle(id) {
  sbStop();
  if (!id) return sbHome();
  Object.assign(sb, { id, d: null, sel: -1, undo: [], onlyLow: false, seen: {} });
  const app = document.getElementById("app");
  try {
    sb.d = await api(`/api/subtitles/${encodeURIComponent(id)}`);
  } catch (e) {
    app.innerHTML = `${sbTop("只做字幕")}<main class="sb-main"><div class="sb-err">${esc(e.message)}</div><p style="margin-top:14px"><a href="#/subtitle">回到只做字幕</a></p></main>`;
    return sbBindTop(app);
  }
  if (sb.d.jobs.align.status === "running" || !sb.d.lines.length) return sbAlignView();
  return sbEditor();
}

// ═════════════ 開始頁 ═════════════
async function sbHome() {
  const app = document.getElementById("app");
  let kind = "lyrics", model = "medium";
  app.innerHTML = `${sbTop("所有 MV 專案", "#/")}
    <main class="sb-main">
      <h1>只做字幕</h1>
      <p class="sb-lead">選一首歌或一支影片，再給歌詞。電腦會自動對時，你檢查過後就能輸出字幕檔，或把字幕加進影片。</p>
      <form class="sb-card sb-new" id="sbForm">
        <div class="sb-field"><label for="sbMedia">影片或歌曲</label>
          <div class="sb-pick"><input type="text" id="sbMedia" placeholder="選擇檔案，或貼上檔案路徑" autocomplete="off"><button type="button" class="btn" data-pick="sbMedia" data-mode="media">選擇檔案</button></div>
          <span class="sb-dim">要把字幕加進影片，請選影片；只要字幕檔，選歌曲就可以。</span></div>
        <div class="sb-field"><span class="sb-lb" id="sbKindL">字幕怎麼來</span>
          <div class="sb-seg" role="group" aria-labelledby="sbKindL" id="sbKind"><button type="button" data-v="lyrics" aria-pressed="true">貼上歌詞，自動對時</button><button type="button" data-v="file" aria-pressed="false">已經有字幕檔</button></div></div>
        <div id="sbLyr" class="sb-field"><label for="sbText">歌詞</label>
          <textarea id="sbText" rows="9" placeholder="一行一句。[副歌] 這類標記會自動略過。"></textarea>
          <div class="sb-field" style="margin-top:8px"><span class="sb-lb" id="sbModelL">辨識品質</span>
            <div class="sb-seg" role="group" aria-labelledby="sbModelL" id="sbModel">${SB_MODELS.map(([k, l]) => `<button type="button" data-v="${k}" aria-pressed="${k === model}">${l}</button>`).join("")}</div>
            <span class="sb-dim" id="sbModelD"></span></div></div>
        <div id="sbFile" class="sb-field" hidden><label for="sbSub">字幕檔</label>
          <div class="sb-pick"><input type="text" id="sbSub" placeholder="SRT、LRC 或 ASS" autocomplete="off"><button type="button" class="btn" data-pick="sbSub" data-mode="srt">選擇檔案</button></div>
          <span class="sb-dim">網頁字幕工具下載的 SRT、LRC、KTV（ASS）都能用。</span></div>
        <div class="sb-err" id="sbErr" role="alert" hidden></div>
        <div><button type="submit" class="btn primary" id="sbGo">開始自動對時</button></div>
      </form>
      <h2 id="sbRecentH" hidden>做過的字幕</h2><ul class="sb-list" id="sbRecent"></ul>
    </main>`;
  sbBindTop(app);
  const $ = (i) => document.getElementById(i);
  const desc = () => { $("sbModelD").textContent = `第一次使用要下載語音模型，${SB_MODELS.find((m) => m[0] === model)[2]}。`; };
  desc();
  const seg = (root, fn) => root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    root.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    fn(b.dataset.v);
  });
  seg($("sbKind"), (v) => { kind = v; $("sbLyr").hidden = v !== "lyrics"; $("sbFile").hidden = v !== "file"; $("sbGo").textContent = v === "lyrics" ? "開始自動對時" : "讀取字幕"; });
  seg($("sbModel"), (v) => { model = v; desc(); });
  app.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => {
    const inp = $(b.dataset.pick);
    openFsBrowser({ mode: b.dataset.mode, title: b.dataset.mode === "media" ? "選擇影片或歌曲" : "選擇字幕檔", initialPath: inp.value || $("sbMedia").value, onSelectCallback: (p) => { inp.value = p; } });
  }));
  $("sbForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("sbErr"); err.hidden = true; $("sbGo").disabled = true;
    try {
      const r = await SB_POST("", { media: $("sbMedia").value, lyrics_text: kind === "lyrics" ? $("sbText").value : "", sub_file: kind === "file" ? ($("sbSub").value || " ") : "" });
      if (kind === "lyrics") await SB_POST(`/${r.id}/align`, { model });
      navigate(`#/subtitle/${r.id}`);
    } catch (x) { err.textContent = x.message; err.hidden = false; $("sbGo").disabled = false; }
  });
  try {
    const { items } = await api("/api/subtitles");
    $("sbRecentH").hidden = !items.length;
    $("sbRecent").innerHTML = items.map((x) => `<li><a href="#/subtitle/${x.id}">${esc(x.name)}</a><span class="sb-dim">${x.count ? `${x.count} 句` : "還沒對時"}${x.burned ? "・已輸出影片" : ""}</span><button type="button" class="btn small" data-del="${x.id}" aria-label="從清單移除 ${esc(x.name)}">移除</button></li>`).join("");
    $("sbRecent").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-del]"); if (!b) return;
      if (!confirm("從清單移除這份字幕？影片、歌曲和已輸出的檔案都會留著。")) return;
      try { await SB_POST(`/${b.dataset.del}/archive`); b.closest("li").remove(); } catch (x) { toast(x.message, true); }
    });
  } catch (x) { toast(x.message, true); }
}

// ═════════════ 對時進行中 ═════════════
function sbAlignView() {
  const app = document.getElementById("app"), d = sb.d;
  app.innerHTML = `${sbTop("只做字幕")}<main class="sb-main"><h1>${esc(d.name)}</h1><div class="sb-card sb-new" id="sbJob" aria-live="polite"></div></main>`;
  sbBindTop(app);
  const box = document.getElementById("sbJob");
  const id = sb.id;
  function idle(msg) {
    let model = d.model || "medium";
    box.innerHTML = `${msg ? `<div class="sb-err">${esc(msg)}</div>` : "<p>還沒有對時。</p>"}
      <div class="sb-field"><label for="sbText2">歌詞</label><textarea id="sbText2" rows="9">${esc(d.lyrics.join("\n"))}</textarea></div>
      <div class="sb-seg" role="group" aria-label="辨識品質">${SB_MODELS.map(([k, l]) => `<button type="button" data-v="${k}" aria-pressed="${k === model}">${l}</button>`).join("")}</div>
      <div><button type="button" class="btn primary" id="sbRetry">開始自動對時</button></div>`;
    box.querySelector(".sb-seg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; model = b.dataset.v; box.querySelectorAll(".sb-seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); });
    box.querySelector("#sbRetry").addEventListener("click", async () => {
      try { await SB_POST(`/${id}/save`, { lyrics_text: box.querySelector("#sbText2").value }); await SB_POST(`/${id}/align`, { model }); renderSubtitle(id); } catch (x) { toast(x.message, true); }
    });
  }
  async function tick() {
    let j;
    try { j = (await api(`/api/subtitles/${id}/jobs`)).align; } catch (e) { return; }
    if (sb.id !== id || !box.isConnected) return;
    if (j.status === "done") { clearPoll(); if (j.result.low) sb.onlyLow = false; return renderSubtitle(id); }
    if (j.status !== "running") { clearPoll(); return idle(j.error === "已取消" ? "" : j.error); }
    const pct = Math.min(100, Math.round((j.progress.done / (j.progress.total || 100)) * 100));
    if (!box.querySelector(".sb-bar")) {
      box.innerHTML = `<h2 id="sbPh"></h2><div class="sb-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div></div></div><p class="sb-dim">一首四分鐘的歌，一般筆電大約要幾分鐘到十幾分鐘。可以先去做別的事，但不要關掉 MV Studio。</p><div><button type="button" class="btn" id="sbCancel">取消</button></div>`;
      box.querySelector("#sbCancel").addEventListener("click", () => SB_POST(`/${id}/cancel`).catch((x) => toast(x.message, true)));
    }
    box.querySelector("#sbPh").textContent = `${j.progress.phase || "準備中"}${pct ? ` ${pct}%` : "…"}`;
    box.querySelector(".sb-bar").setAttribute("aria-valuenow", pct);
    box.querySelector(".sb-bar > div").style.width = `${pct}%`;
  }
  if (sb.d.jobs.align.status === "running") { tick(); state.pollTimer = setInterval(tick, 1000); } else idle(d.jobs.align.error === "已取消" ? "" : d.jobs.align.error);
}

// ═════════════ 儲存、復原 ═════════════
function sbTouch() {
  sb.dirty = true;
  clearTimeout(sb.timer);
  sb.timer = setTimeout(sbSave, 800);
  const s = document.getElementById("sbSaved"); if (s) s.textContent = "儲存中…";
}
async function sbSave() {
  clearTimeout(sb.timer);
  if (sb.saving) await sb.saving;
  if (!sb.dirty || !sb.d) return true;
  sb.dirty = false;
  const id = sb.id;
  sb.saving = SB_POST(`/${id}/save`, { lines: sb.d.lines, style: sb.d.style }).then(() => true, (e) => { sb.dirty = true; toast(`儲存失敗：${e.message}`, true); return false; });
  const ok = await sb.saving;
  sb.saving = null;
  const s = document.getElementById("sbSaved"); if (s) s.textContent = ok ? "已儲存" : "還沒儲存";
  return ok;
}
function sbSnap() { sb.undo.push(JSON.stringify(sb.d.lines)); if (sb.undo.length > 60) sb.undo.shift(); }
function sbChange(fn) { sbSnap(); fn(sb.d.lines); sbTouch(); sbRows(); }

// 改時間時，逐字時間跟著等比例移動；相連的前後句一起接好
function sbRetime(L, i, s, e) {
  const l = L[i], prev = L[i - 1], next = L[i + 1];
  const max = next ? next.start - 0.1 : (sb.d.duration || 1e6);
  s = Math.min(Math.max(s, prev ? prev.start + 0.1 : 0), Math.max(0, max));
  const joinedPrev = prev && Math.abs(prev.end - l.start) < 0.02;
  const joinedNext = next && Math.abs(l.end - next.start) < 0.02;
  if (e === undefined) e = joinedNext ? next.start : Math.max(s + 0.3, l.end);
  e = Math.min(Math.max(e, s + 0.1), next ? next.start : Infinity);
  if (l.chars) { const k = (e - s) / Math.max(0.05, l.end - l.start); l.chars = l.chars.map(([a, b]) => [s + (a - l.start) * k, s + (b - l.start) * k]); }
  l.start = s; l.end = e; l.low = false;
  if (prev && (joinedPrev || prev.end > s)) { const pe = prev.end; prev.end = s; if (prev.chars) prev.chars = prev.chars.map(([a, b]) => [Math.min(a, s), b === pe ? s : Math.min(b, s)]); }
}

// ═════════════ 校對 ═════════════
function sbEditor() {
  const app = document.getElementById("app"), d = sb.d;
  app.innerHTML = `${sbTop("只做字幕")}
    <main class="sb-main">
      <h1>${esc(d.name)}</h1>
      <p class="sb-lead" id="sbHead"></p>
      ${d.media_exists ? "" : `<div class="sb-err" style="margin-bottom:14px">找不到原本的檔案：${esc(d.media)}。可能被移動或改名了，放回原位後重新整理。</div>`}
      <div class="sb-two">
        <div class="sb-left">
          <div class="sb-stage ${d.has_video ? "" : "audio"}" id="sbStage"></div>
          <div class="sb-tools"><button type="button" class="btn" id="sbBack">倒退 2 秒</button><button type="button" class="btn" id="sbSetNow">這句從現在開始</button></div>
          <span class="sb-dim">空白鍵：播放或暫停。先點一句，播放時聽到它開始唱，就按「這句從現在開始」。</span>
        </div>
        <div>
          <div class="sb-tools" style="margin-bottom:10px">
            <button type="button" class="btn small" id="sbLow" aria-pressed="false"></button>
            <button type="button" class="btn small" id="sbEarly">全部提早 0.1 秒</button><button type="button" class="btn small" id="sbLate">全部延後 0.1 秒</button>
            <button type="button" class="btn small" id="sbUndo">復原</button>
            <span class="sb-dim" id="sbSaved" role="status" style="margin-left:auto">已儲存</span></div>
          <div class="sb-rows" id="sbRows"></div>
          ${d.source === "lyrics" ? `<details style="margin-top:14px"><summary>改歌詞，重新對時</summary><div class="sb-field"><textarea id="sbText3" rows="8" aria-label="歌詞">${esc(d.lyrics.join("\n"))}</textarea><span class="sb-dim">聽過一次的歌不用重新辨識，很快就好。你手動調整的時間會被蓋掉。</span><div><button type="button" class="btn" id="sbRe">重新對時</button></div></div></details>` : ""}
        </div>
      </div>
      <section class="sb-card sb-out" aria-labelledby="sbOutH" id="sbOut"></section>
    </main>`;
  sbBindTop(app);
  const $ = (i) => document.getElementById(i);
  sbPlayer();
  sbRows();
  sbOutput();
  $("sbBack").addEventListener("click", () => { if (sb.media) sb.media.currentTime = Math.max(0, sb.media.currentTime - 2); });
  $("sbSetNow").addEventListener("click", () => { if (sb.sel < 0) return toast("請先點一句"); if (sb.media) sbChange((L) => sbRetime(L, sb.sel, sb.media.currentTime)); });
  const shift = (x) => sbChange((L) => { const k = Math.max(x, -(L[0]?.start || 0)); L.forEach((l) => { l.start += k; l.end += k; if (l.chars) l.chars = l.chars.map(([a, b]) => [a + k, b + k]); }); });
  $("sbEarly").addEventListener("click", () => shift(-0.1));
  $("sbLate").addEventListener("click", () => shift(0.1));
  $("sbUndo").addEventListener("click", () => { const s = sb.undo.pop(); if (!s) return; sb.d.lines = JSON.parse(s); sbTouch(); sbRows(); });
  $("sbLow").addEventListener("click", () => { sb.onlyLow = !sb.onlyLow; sbRows(); });
  $("sbRe")?.addEventListener("click", async () => {
    if (!confirm("重新對時會蓋掉目前的時間，要繼續嗎？")) return;
    try { sb.dirty = false; clearTimeout(sb.timer); await SB_POST(`/${sb.id}/save`, { lyrics_text: $("sbText3").value }); await SB_POST(`/${sb.id}/align`, { model: d.model || "medium" }); renderSubtitle(sb.id); } catch (x) { toast(x.message, true); }
  });
  const rows = $("sbRows");
  rows.addEventListener("click", (e) => {
    const r = e.target.closest(".sb-row"); if (!r) return;
    const i = Number(r.dataset.i), act = e.target.closest("[data-a]")?.dataset.a, L = sb.d.lines;
    if (act === "play") { sbSelect(i); if (sb.media) { sb.media.currentTime = Math.max(0, L[i].start - 0.3); sb.media.play().catch(() => {}); } return; }
    if (act === "minus" || act === "plus") { sb.sel = i; return sbChange((l) => sbRetime(l, i, l[i].start + (act === "plus" ? 0.1 : -0.1))); }
    if (act === "ok") return sbChange((l) => { l[i].low = false; });
    if (act === "del") return sbChange((l) => { l.splice(i, 1); sb.sel = -1; });
    if (act === "add") {
      const a = L[i], room = (L[i + 1] ? L[i + 1].start : (sb.d.duration || a.end + 3)) - a.end;
      return sbChange((l) => {
        const s = room >= 0.5 ? a.end : (a.start + a.end) / 2, e = room >= 0.5 ? Math.min(a.end + room, a.end + 3) : a.end;
        if (room < 0.5) { a.end = s; a.chars = null; }
        l.splice(i + 1, 0, { text: "新的一句", start: s, end: e, chars: null, low: true }); sb.sel = i + 1;
      });
    }
    if (sb.sel !== i) sbSelect(i, e.target.matches("input") ? e.target.dataset.f : null);
  });
  rows.addEventListener("change", (e) => {
    const f = e.target.dataset.f; if (!f) return;
    const i = Number(e.target.closest(".sb-row").dataset.i), L = sb.d.lines;
    if (f === "text") {
      const v = e.target.value.replace(/\s+/g, " ").trim();
      if (!v) { e.target.value = L[i].text; return toast("這句不能空白；不要的話請按「刪除」", true); }
      return sbChange((l) => { if (l[i].chars && sbTokens(v).length !== l[i].chars.length) l[i].chars = null; l[i].text = v; });
    }
    const t = sbParse(e.target.value);
    if (t === null) { toast("時間請寫成 1:23.45", true); return sbRows(); }
    sbChange((l) => (f === "start" ? sbRetime(l, i, t) : sbRetime(l, i, l[i].start, t)));
  });
}

document.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || !sb.media || !sb.media.isConnected || e.target.closest("input,textarea,button,select,summary,a,video,audio")) return;
  e.preventDefault();
  if (sb.media.paused) sb.media.play().catch(() => {}); else sb.media.pause();
});

function sbSelect(i, focus) {
  sb.sel = i;
  sbRows();
  if (focus) document.querySelector(`.sb-row[data-i="${i}"] [data-f="${focus}"]`)?.focus();
}

function sbRows() {
  const box = document.getElementById("sbRows"); if (!box) return;
  const L = sb.d.lines, low = L.filter((l) => l.low).length;
  if (!low) sb.onlyLow = false;
  document.getElementById("sbHead").textContent = `${L.length} 句。${low ? `有 ${low} 句電腦沒把握，請先檢查有橘色記號的句子。` : "請播放一次，確認字幕和歌聲對得上。"}`;
  const lb = document.getElementById("sbLow");
  lb.hidden = !low; lb.setAttribute("aria-pressed", String(sb.onlyLow)); lb.textContent = sb.onlyLow ? "看全部" : `只看要檢查的 ${low} 句`;
  document.getElementById("sbUndo").disabled = !sb.undo.length;
  const act = document.activeElement, keep = act && box.contains(act) ? [act.closest(".sb-row")?.dataset.i, act.dataset.f || act.dataset.a] : null;
  const top = box.scrollTop;
  box.innerHTML = L.map((l, i) => (sb.onlyLow && !l.low ? "" : `
    <div class="sb-row${l.low ? " low" : ""}" data-i="${i}">
      <button type="button" class="sb-ib" data-a="play" aria-label="從第 ${i + 1} 句播放">▶</button>
      <input type="text" class="sb-t" data-f="start" value="${sbClock(l.start)}" aria-label="第 ${i + 1} 句開始時間">
      <input type="text" class="sb-text" data-f="text" value="${esc(l.text)}" maxlength="200" aria-label="第 ${i + 1} 句文字">
      <span class="sb-acts"><button type="button" class="sb-ib" data-a="minus" title="提早 0.1 秒" aria-label="第 ${i + 1} 句提早 0.1 秒">−</button><button type="button" class="sb-ib" data-a="plus" title="延後 0.1 秒" aria-label="第 ${i + 1} 句延後 0.1 秒">＋</button></span>
      ${i === sb.sel ? `<div class="sb-more"><label for="sbEnd">結束</label><input type="text" id="sbEnd" class="sb-t" data-f="end" value="${sbClock(l.end)}">${l.low ? `<button type="button" class="sb-ib" data-a="ok">這句沒問題</button>` : ""}<button type="button" class="sb-ib" data-a="add">在後面加一句</button><button type="button" class="sb-ib" data-a="del">刪除</button></div>` : ""}
    </div>`)).join("");
  box.scrollTop = top;
  if (keep && keep[0] !== undefined) box.querySelector(`.sb-row[data-i="${keep[0]}"] [data-${["start", "end", "text"].includes(keep[1]) ? "f" : "a"}="${keep[1]}"]`)?.focus();
  sb.now = null;
}

function sbPlayer() {
  const stage = document.getElementById("sbStage"), d = sb.d;
  stage.style.setProperty("--sb-sung", d.colors[d.style.color]);
  stage.classList.toggle("top", d.style.position === "top");
  const mount = (tag, src) => {
    stage.innerHTML = tag === "video" ? `<video controls playsinline preload="metadata" src="${src}"></video><div class="sb-cap" id="sbCap"></div>` : `<div class="sb-cap" id="sbCap"></div><audio controls preload="metadata" src="${src}"></audio>`;
    stage.classList.toggle("audio", tag === "audio");
    sb.media = stage.querySelector(tag);
    return sb.media;
  };
  const base = `/api/subtitles/${sb.id}`;
  const m = mount(d.has_video ? "video" : "audio", `${base}/media`);
  const fallback = () => {
    if (!d.has_audio || !stage.isConnected) return;
    mount("audio", `${base}/audio`);
    stage.insertAdjacentHTML("beforeend", `<p class="sb-dim" style="margin-top:12px">瀏覽器播不了這種${d.has_video ? "影片，改用聲音校對。輸出影片不受影響。" : "聲音檔，已自動轉換。"}</p>`);
  };
  m.addEventListener("error", fallback, { once: true });
  if (d.has_video) m.addEventListener("loadedmetadata", () => { if (!m.videoWidth) fallback(); }, { once: true });
  let shown = "";
  const loop = () => {
    if (!stage.isConnected) return;
    const t = sb.media.currentTime, L = sb.d.lines, i = L.findIndex((l) => t >= l.start && t < l.end), cap = document.getElementById("sbCap");
    let html = "";
    if (i >= 0) {
      const l = L[i];
      if (sb.d.style.mode === "ktv") {
        const tk = sbTokens(l.text), n = l.chars && l.chars.length === tk.length ? l.chars.filter(([a]) => t >= a).length : Math.ceil(tk.length * (t - l.start) / Math.max(0.05, l.end - l.start));
        html = `<span class="on">${esc(tk.slice(0, n).join(""))}</span>${esc(tk.slice(n).join(""))}`;
      } else html = esc(l.text);
    }
    if (html !== shown || (html && !cap.innerHTML)) { cap.innerHTML = html; shown = html; }
    if (i !== sb.now) {
      sb.now = i;
      document.querySelectorAll(".sb-row.now").forEach((r) => r.classList.remove("now"));
      const r = i >= 0 && document.querySelector(`.sb-row[data-i="${i}"]`);
      if (r) { r.classList.add("now"); const b = r.parentElement; if (!sb.media.paused && !b.contains(document.activeElement) && b.scrollHeight > b.clientHeight) b.scrollTop = r.offsetTop - b.offsetTop - b.clientHeight / 3; }
    }
    sb.raf = requestAnimationFrame(loop);
  };
  loop();
}

// ═════════════ 輸出 ═════════════
function sbOutput() {
  const box = document.getElementById("sbOut"), d = sb.d, st = d.style, id = sb.id;
  const seg = (key, label, opts) => `<div class="sb-field"><span class="sb-lb" id="sbs-${key}">${label}</span><div class="sb-seg" role="group" aria-labelledby="sbs-${key}" data-k="${key}">${opts.map(([v, l, c]) => `<button type="button" data-v="${v}" aria-pressed="${st[key] === v}">${c ? `<span class="sb-dot" style="background:${c}"></span>` : ""}${l}</button>`).join("")}</div></div>`;
  const files = `<div class="sb-field"><span class="sb-lb">字幕檔</span><div class="sb-tools"><button type="button" class="btn" data-x="srt">SRT，一般字幕</button><button type="button" class="btn" data-x="ass">ASS，KTV 逐字變色</button><button type="button" class="btn" data-x="lrc">LRC，音樂播放器</button></div><span class="sb-dim">存在${d.has_video ? "影片" : "歌曲"}旁邊，不會蓋掉既有的檔案。</span></div>`;
  box.innerHTML = d.has_video ? `<h2 id="sbOutH">輸出</h2>
    <div class="sb-outgrid"><div>
      ${seg("mode", "字幕樣式", [["plain", "一般字幕"], ["ktv", "KTV 逐字變色"]])}
      <div id="sbColor">${seg("color", "唱過的顏色", [["teal", "青綠"], ["yellow", "黃"], ["pink", "粉紅"], ["blue", "天藍"]].map(([v, l]) => [v, l, d.colors[v]]))}</div>
      ${seg("size", "字的大小", [["s", "小"], ["m", "中"], ["l", "大"]])}
      ${seg("position", "位置", [["bottom", "下方"], ["top", "上方"]])}
      <div class="sb-tools"><button type="button" class="btn" data-b="preview">先做 15 秒試看</button><button type="button" class="btn primary" data-b="full">把字幕加進整支影片</button></div>
      <span class="sb-dim">會另外存成新的影片，原本的影片不會改動。</span>
      <div id="sbBurn" aria-live="polite"></div>
      ${files}
    </div><div><img class="sb-still" id="sbStill" alt="加上字幕的畫面預覽"><span class="sb-dim" id="sbStillT"></span><button type="button" class="btn small" id="sbStillNow" style="align-self:flex-start">改看播放器現在的畫面</button><div id="sbDone"></div></div></div>`
    : `<h2 id="sbOutH">輸出</h2>${files}<div id="sbDone"></div>`;
  let at = d.lines.length ? (() => { const l = d.lines.find((x) => !x.low && x.end - x.start > 1) || d.lines[0]; return (l.start + l.end) / 2; })() : 0;
  let stillTimer = 0;
  const still = async () => {
    clearTimeout(stillTimer);
    stillTimer = setTimeout(async () => {
      const img = document.getElementById("sbStill"); if (!img) return;
      document.getElementById("sbColor").hidden = st.mode !== "ktv";
      if (!await sbSave()) return;
      img.onerror = () => { document.getElementById("sbStillT").textContent = "這個畫面讀不出來"; };
      img.onload = () => { document.getElementById("sbStillT").textContent = `輸出後的樣子（${sbClock(at)}）`; };
      img.src = `/api/subtitles/${id}/still?${new URLSearchParams({ ...st, t: at.toFixed(2), _: Date.now() })}`;
    }, 200);
  };
  const done = () => {
    const el = document.getElementById("sbDone"); if (!el) return;
    const outs = (sb.d.outputs || []).filter((o) => o.exists);
    const N = { video: "影片", srt: "SRT", ass: "KTV（ASS）", lrc: "LRC" };
    el.innerHTML = outs.length ? `<div class="sb-field"><span class="sb-lb">已輸出</span>${outs.slice(0, 6).map((o, i) => `<div class="sb-tools"><b>${N[o.kind] || o.kind}</b><span class="sb-path" style="flex:1 1 200px">${esc(o.path)}</span><button type="button" class="btn small" data-r="${i}">在資料夾中顯示</button></div>`).join("")}</div>` : "";
    el.onclick = (e) => { const b = e.target.closest("[data-r]"); if (b) SB_POST(`/${id}/reveal`, { path: outs[Number(b.dataset.r)].path }).catch((x) => toast(x.message, true)); };
  };
  const refresh = async () => { sb.d.outputs = (await api(`/api/subtitles/${id}`)).outputs; done(); };
  box.addEventListener("click", async (e) => {
    const s = e.target.closest(".sb-seg button"), x = e.target.closest("[data-x]"), b = e.target.closest("[data-b]");
    if (s) {
      const k = s.parentElement.dataset.k; st[k] = s.dataset.v;
      s.parentElement.querySelectorAll("button").forEach((y) => y.setAttribute("aria-pressed", String(y === s)));
      document.getElementById("sbStage").style.setProperty("--sb-sung", d.colors[st.color]);
      document.getElementById("sbStage").classList.toggle("top", st.position === "top");
      sbTouch(); still();
    } else if (x) {
      x.disabled = true;
      try { if (await sbSave()) { const r = await SB_POST(`/${id}/export`, { formats: [x.dataset.x] }); toast(`已存成 ${r.files[0].split(/[\\/]/).pop()}`); await refresh(); } } catch (er) { toast(er.message, true); }
      x.disabled = false;
    } else if (b) {
      try { if (!await sbSave()) return; await SB_POST(`/${id}/burn`, { preview: b.dataset.b === "preview" }); watch(); } catch (er) { toast(er.message, true); }
    }
  });
  document.getElementById("sbStillNow")?.addEventListener("click", () => { if (sb.media?.tagName === "VIDEO") { at = sb.media.currentTime; still(); } else toast("這支影片在瀏覽器裡播不了，無法選畫面"); });
  function watch() {
    const el = document.getElementById("sbBurn");
    box.querySelectorAll("[data-b]").forEach((x) => { x.disabled = true; });
    el.innerHTML = `<div class="sb-field"><b id="sbBt">輸出影片…</b><div class="sb-bar" role="progressbar" aria-label="輸出進度" aria-valuemin="0" aria-valuemax="100"><div style="width:0"></div></div><div><button type="button" class="btn small" id="sbBc">取消</button></div></div>`;
    el.querySelector("#sbBc").addEventListener("click", () => SB_POST(`/${id}/cancel`).catch((x) => toast(x.message, true)));
    clearPoll();
    const tick = async () => {
      let j;
      try { j = (await api(`/api/subtitles/${id}/jobs`)).burn; } catch (e) { return; }
      if (!el.isConnected) return clearPoll();
      if (j.status === "running") {
        const p = Math.round((j.progress.done / (j.progress.total || 1)) * 100);
        el.querySelector("#sbBt").textContent = `輸出影片 ${p}%`; el.querySelector(".sb-bar").setAttribute("aria-valuenow", p); el.querySelector(".sb-bar > div").style.width = `${p}%`;
        return;
      }
      clearPoll();
      box.querySelectorAll("[data-b]").forEach((x) => { x.disabled = false; });
      if (j.status === "done") {
        const warn = j.log.filter((x) => x.startsWith("⚠️")).map((x) => `<span>${esc(x.slice(2).trim())}</span>`).join("");
        el.innerHTML = j.result.preview ? `<div class="sb-ok"><b>15 秒試看</b>${warn}<video controls playsinline style="width:100%;max-height:46vh;border-radius:8px;background:#000" src="/api/subtitles/${id}/preview?_=${Date.now()}"></video></div>`
          : `<div class="sb-ok"><b>影片做好了</b>${warn}<span class="sb-path">${esc(j.result.output)}</span></div>`;
        refresh().catch(() => {});
      } else el.innerHTML = j.error === "已取消" ? "" : `<div class="sb-err">${esc(j.error || "輸出失敗")}</div>`;
    };
    tick(); state.pollTimer = setInterval(tick, 700);
  }
  done();
  if (d.has_video && d.media_exists) still();
  if (d.jobs.burn.status === "running") watch();
}
