// 只做字幕：① 放入檔案與歌詞 → ② 自動對時 → ③ 檢查 → ④ 輸出
// 沿用 app.js 的 api／toast／esc／openFsBrowser／clearPoll／themePickerHtml
"use strict";

const sb = { id: "", d: null, sel: -1, undo: [], timer: null, saving: null, dirty: false, media: null, raf: 0, same: null };
const SB_POST = (path, body = {}) => api(`/api/subtitles${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const SB_WORD = /[A-Za-z0-9\u00c0-\u024f'’-]+|[\s\S]/gu;
const SB_MODELS = [["small", "快速", "約 0.5 GB，較容易聽錯"], ["medium", "標準", "約 1.5 GB，多數歌曲適用"], ["large", "仔細", "約 3 GB，很慢，需要較多記憶體"]];
const SB_WEB = "https://mv-photo-collect.ikt-checkin.workers.dev/subtitle/";   // 網頁字幕工具：自己邊聽邊按時間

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

// 與 lib/song_order.py 的 split_parts() 相同：空行或 [副歌] 分段，內容相同的段落合併
function sbParts(text) {
  const parts = [], order = [], used = {};
  let name = "", buf = [], fresh = false;
  const flush = () => {
    if (!buf.length) return;
    const key = buf.join("\n");
    let k = parts.findIndex((p) => p.key === key);
    if (k < 0) k = parts.push({ name, key, n: buf.length }) - 1;
    order.push(k); buf = [];
  };
  for (const raw of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
    const s = raw.replace(/[\u200b\u2060\ufeff]/g, "").trim(), m = /^\[([^\]]*)\]$/.exec(s);
    if (m) { flush(); name = m[1].trim().slice(0, 20); fresh = true; }
    else if (!s) { if (buf.length) { flush(); if (fresh) { name = ""; fresh = false; } } }
    else if (!/^[（(][^）)]*[）)]$/.test(s)) buf.push(s.replace(/\s+/g, " ").slice(0, 200));
  }
  flush();
  parts.forEach((p, i) => { const b = p.name || `第 ${i + 1} 段`; used[b] = (used[b] || 0) + 1; p.name = used[b] === 1 ? b : `${b} ${used[b]}`; });
  return { parts, order };
}

const SB_STEPS = [["edit", "放入檔案與歌詞"], ["wait", "自動對時"], ["check", "檢查"], ["output", "輸出"]];
function sbTop(step) {
  const at = SB_STEPS.findIndex((x) => x[0] === step), has = sb.d && sb.d.lines.length;
  const li = SB_STEPS.map(([k, l], i) => {
    const t = `${i + 1} ${l}`;
    if (i === at) return `<li aria-current="step">${t}</li>`;
    const go = sb.d && ((k === "edit" && sb.d.source === "lyrics" && step !== "wait") || ((k === "check" || k === "output") && has && step !== "wait"));
    return `<li>${go ? `<a href="#/subtitle/${sb.id}/${k}">${t}</a>` : t}</li>`;
  }).join("");
  return `<header class="topbar"><a class="brand" href="#/" style="text-decoration:none">MV Studio</a><ol class="sb-steps" aria-label="只做字幕的步驟">${li}</ol>${themePickerHtml()}</header>`;
}
function sbStop() {
  cancelAnimationFrame(sb.raf);
  if (sb.media) { sb.media.pause(); sb.media = null; }
}
window.addEventListener("hashchange", () => { sbStop(); if (sb.dirty) sbSave(); });
window.addEventListener("beforeunload", (e) => { if (sb.dirty) { sbSave(); e.preventDefault(); } });

async function renderSubtitle(id, step) {
  sbStop();
  if (sb.dirty || sb.saving) { await sbSave(); sb.dirty = false; }
  const app = document.getElementById("app");
  if (sb.id !== id) Object.assign(sb, { undo: [], sel: -1 });
  Object.assign(sb, { id, d: null, same: null });
  if (!id) return sbStart(app);
  try {
    sb.d = await api(`/api/subtitles/${encodeURIComponent(id)}`);
  } catch (e) {
    app.innerHTML = `${sbTop("")}<main class="sb-main sb-narrow"><div class="sb-err">${esc(e.message)}</div><p style="margin-top:14px"><a href="#/">回首頁</a></p></main>`;
    return bindThemeSelects(app);
  }
  if (sb.d.jobs.align.status === "running") return sbWait(app);
  if (step === "edit" || !sb.d.lines.length) return sbStart(app);
  if (step === "output") return sbOutput(app);
  return sbCheck(app);
}

// ═════════════ ① 放入檔案與歌詞 ═════════════
function sbStart(app) {
  const d = sb.d;                       // 有值＝回來改歌詞
  const st = { out: d && !d.has_video ? "file" : "video", from: "lyrics", model: (d && d.model) || "medium", manual: !!(d && d.order), order: (d && d.order) || [] };
  const opt = (k, v, t, s) => `<button type="button" class="sb-opt" data-k="${k}" data-v="${v}" aria-pressed="${st[k] === v}"><b>${t}</b><span>${s}</span></button>`;
  const lastErr = d && d.jobs.align.error && d.jobs.align.error !== "已取消" ? d.jobs.align.error : "";
  app.innerHTML = `${sbTop("edit")}<main class="sb-main sb-narrow"><form id="sbForm" class="sb-col">
    <h1>${d ? esc(d.name) : "放入檔案與歌詞"}</h1>
    ${d ? "" : `<section><h2 id="sbOl">要做成什麼？</h2><div class="sb-opts" role="group" aria-labelledby="sbOl">${opt("out", "video", "有字幕的影片", "把字幕加進現成的影片，另存一支")}${opt("out", "file", "只要字幕檔", "給剪映、YouTube 或播放器使用")}</div></section>
    <section><h2><label for="sbMedia" id="sbMl"></label></h2><div class="sb-pick"><input type="text" id="sbMedia" placeholder="選擇檔案，或貼上檔案路徑" autocomplete="off"><button type="button" class="btn" data-pick="sbMedia" data-mode="media">選擇檔案</button></div></section>`}
    <section><h2 id="sbLl">${d ? "修改歌詞" : "歌詞從哪裡來？"}</h2>
      ${d ? "" : `<div class="sb-opts" role="group" aria-labelledby="sbLl">${opt("from", "lyrics", "貼上歌詞", "電腦聽歌，自動對時")}${opt("from", "file", "已經有字幕檔", "SRT、LRC、ASS，直接去檢查")}</div>`}
      <div id="sbLyr" class="sb-lyr">
        <div class="sb-gap"><label for="sbText"><b>歌詞，重複的段落貼一次就好</b></label><textarea id="sbText" rows="14" placeholder="一行一句，段落之間空一行"></textarea><span class="sb-dim">寫了 [副歌] 就用它當段落名稱，沒寫就叫「第 1 段」。</span></div>
        <div class="sb-gap"><b id="sbRl">重複的段落</b><div class="sb-tools" role="group" aria-labelledby="sbRl"><button type="button" class="btn small" id="sbAuto">讓電腦判斷</button><button type="button" class="btn small" id="sbMan">我自己排順序</button></div><div id="sbOrd" class="sb-gap"></div>
          <details><summary>辨識品質</summary><div class="sb-gap"><div class="sb-seg" role="group" aria-label="辨識品質" id="sbModel">${SB_MODELS.map(([k, l]) => `<button type="button" data-v="${k}" aria-pressed="${k === st.model}">${l}</button>`).join("")}</div><span class="sb-dim" id="sbModelD"></span></div></details></div>
      </div>
      <div id="sbFile" class="sb-gap" hidden><div class="sb-pick"><input type="text" id="sbSub" aria-label="字幕檔" placeholder="SRT、LRC 或 ASS" autocomplete="off"><button type="button" class="btn" data-pick="sbSub" data-mode="srt">選擇字幕檔</button></div><span class="sb-dim">網頁字幕工具下載的檔案可以直接用。</span></div>
    </section>
    <div class="sb-err" id="sbErr" role="alert" ${lastErr ? "" : "hidden"}>${esc(lastErr)}</div>
    <div class="sb-next"><button type="submit" class="btn primary big" id="sbGo"></button><p id="sbTip"></p></div>
  </form></main>`;
  bindThemeSelects(app);
  const $ = (i) => document.getElementById(i);
  $("sbText").value = d ? (d.lyrics_text || d.lyrics.join("\n")) : "";
  const drawOrder = () => {
    const { parts, order } = sbParts($("sbText").value), box = $("sbOrd");
    $("sbAuto").classList.toggle("primary", !st.manual); $("sbMan").classList.toggle("primary", st.manual);
    $("sbAuto").setAttribute("aria-pressed", String(!st.manual)); $("sbMan").setAttribute("aria-pressed", String(st.manual));
    if (!st.manual) {
      box.innerHTML = order.length > parts.length ? `<p class="sb-dim">歌詞裡已經有重複的段落，會照你貼的順序對時。</p>` : `<p class="sb-dim">電腦聽完歌，會自己找出哪一段唱了幾次。檢查時會標出電腦加上的段落，不對就移除。</p>`;
      return;
    }
    if (st.order.some((k) => k >= parts.length)) st.order = [];
    if (!st.order.length) st.order = [...order];
    box.innerHTML = !parts.length ? `<p class="sb-dim">先貼上歌詞，這裡會列出每一段。</p>` : `<p class="sb-dim">照歌曲實際唱的順序排。副歌唱兩次，就加兩次。</p>
      <ol class="sb-order">${st.order.map((k, i) => `<li><span class="sb-dim">${i + 1}</span><b>${esc(parts[k].name)}</b><button type="button" class="sb-ib" data-up="${i}" ${i ? "" : "disabled"} aria-label="第 ${i + 1} 段往前移">↑</button><button type="button" class="btn small" data-rm="${i}" aria-label="移除第 ${i + 1} 段">移除</button></li>`).join("")}</ol>
      <div class="sb-tools"><span class="sb-dim">再唱一次：</span>${parts.map((p, k) => `<button type="button" class="btn small" data-add="${k}">＋ ${esc(p.name)}</button>`).join("")}</div>`;
  };
  const draw = () => {
    app.querySelectorAll(".sb-opt").forEach((b) => b.setAttribute("aria-pressed", String(st[b.dataset.k] === b.dataset.v)));
    const ly = st.from === "lyrics";
    if (!d) $("sbMl").textContent = st.out === "video" ? "影片" : "歌曲或影片";
    $("sbLyr").hidden = !ly; $("sbFile").hidden = ly;
    $("sbGo").textContent = ly ? (d && d.lines.length ? "重新對時" : "開始對時") : "讀取字幕，去檢查";
    $("sbTip").textContent = !ly ? "" : d && d.lines.length ? "聽過的歌不用重新辨識，很快就好。手動調整過的時間會被蓋掉。" : "台語歌和合唱，電腦有時聽不準。可以先試一次，不滿意再換別的方法。";
    $("sbModelD").textContent = `第一次使用要下載語音模型，${SB_MODELS.find((m) => m[0] === st.model)[2]}。`;
    drawOrder();
  };
  draw();
  $("sbText").addEventListener("input", drawOrder);
  $("sbAuto").addEventListener("click", () => { st.manual = false; drawOrder(); });
  $("sbMan").addEventListener("click", () => { st.manual = true; st.order = []; drawOrder(); });
  $("sbOrd").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const { add, rm, up } = b.dataset;
    if (add !== undefined) st.order.push(Number(add));
    else if (rm !== undefined) { if (st.order.length < 2) return toast("至少要留一段", true); st.order.splice(Number(rm), 1); }
    else if (up !== undefined) { const i = Number(up); [st.order[i - 1], st.order[i]] = [st.order[i], st.order[i - 1]]; }
    drawOrder();
  });
  $("sbModel").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; st.model = b.dataset.v; $("sbModel").querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); draw(); });
  app.querySelectorAll(".sb-opt").forEach((b) => b.addEventListener("click", () => { st[b.dataset.k] = b.dataset.v; draw(); }));
  app.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => {
    const inp = $(b.dataset.pick);
    openFsBrowser({ mode: b.dataset.mode, title: b.dataset.mode === "media" ? "選擇影片或歌曲" : "選擇字幕檔", initialPath: inp.value || $("sbMedia").value, onSelectCallback: (p) => { inp.value = p; } });
  }));
  $("sbForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("sbErr"), ly = st.from === "lyrics", order = ly && st.manual ? st.order : null;
    err.hidden = true; $("sbGo").disabled = true;
    try {
      let id = sb.id;
      if (d) await SB_POST(`/${id}/save`, { lyrics_text: $("sbText").value, order });
      else {
        const f = $("sbMedia").value.trim();
        if (st.out === "video" && f && /\.(mp3|m4a|wav|flac|aac|ogg|aiff?)$/i.test(f)) throw new Error("這是歌曲檔。要做有字幕的影片，請選影片；或改選「只要字幕檔」。");
        id = (await SB_POST("", { media: f, lyrics_text: ly ? $("sbText").value : "", sub_file: ly ? "" : ($("sbSub").value || " "), order })).id;
      }
      if (ly) await SB_POST(`/${id}/align`, { model: st.model });
      sb.undo = []; sb.sel = -1;
      const to = `#/subtitle/${id}`;
      if (location.hash === to) renderSubtitle(id); else navigate(to);
    } catch (x) { err.textContent = x.message; err.hidden = false; $("sbGo").disabled = false; }
  });
}

// ═════════════ ② 自動對時 ═════════════
function sbWait(app) {
  const id = sb.id, d = sb.d;
  app.innerHTML = `${sbTop("wait")}<main class="sb-main sb-narrow" style="max-width:760px"><div class="sb-col">
    <div><h1>電腦正在聽歌對時</h1><p>${esc(d.name)}，${sbLen(d.duration)}。通常要幾分鐘到十幾分鐘。</p></div>
    <div class="sb-gap"><b id="sbPh" aria-live="polite">準備中…</b><div class="sb-bar" role="progressbar" aria-label="對時進度" aria-valuemin="0" aria-valuemax="100" style="height:12px"><div style="width:0"></div></div></div>
    <ol class="sb-stages" id="sbSt"></ol>
    <p>可以先回首頁做別的事，首頁會顯示進度。不要關掉 MV Studio，也不要讓電腦睡眠。</p>
    <div class="sb-tools"><a class="btn primary" href="#/">回首頁</a><button type="button" class="btn" id="sbCancel">取消，改歌詞</button></div></div></main>`;
  bindThemeSelects(app);
  app.querySelector("#sbCancel").addEventListener("click", (e) => { e.target.disabled = true; SB_POST(`/${id}/cancel`).catch((x) => toast(x.message, true)); });
  const S = ["準備語音模型", "聽歌曲", "對上每一句歌詞"];
  const tick = async () => {
    let j;
    try { j = (await api(`/api/subtitles/${id}/jobs`)).align; } catch (e) { return; }
    if (sb.id !== id || !app.querySelector("#sbSt")) return;
    if (j.status !== "running") {
      clearPoll();
      const to = `#/subtitle/${id}/${j.status === "done" ? "check" : "edit"}`;
      return location.hash === to ? renderSubtitle(id, j.status === "done" ? "check" : "edit") : navigate(to);
    }
    const ph = j.progress.phase || "", pct = Math.min(100, Math.round((j.progress.done / (j.progress.total || 100)) * 100)), at = /對上/.test(ph) ? 2 : /聽歌/.test(ph) ? 1 : 0;
    app.querySelector("#sbPh").textContent = `${ph || "準備中"}${pct ? ` ${pct}%` : "…"}`;
    app.querySelector(".sb-bar").setAttribute("aria-valuenow", pct); app.querySelector(".sb-bar > div").style.width = `${pct}%`;
    app.querySelector("#sbSt").innerHTML = S.map((x, i) => `<li class="${i < at ? "ok" : i === at ? "on" : ""}">${i < at ? "✓ " : ""}${x}${i === at ? "…" : ""}</li>`).join("");
  };
  tick(); state.pollTimer = setInterval(tick, 1000);
}
function sbLen(s) { const n = Math.round(s || 0); return n >= 60 ? `${Math.floor(n / 60)} 分 ${n % 60} 秒` : `${n} 秒`; }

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
function sbChange(fn) { sbSnap(); fn(sb.d.lines); sbTouch(); sbLines(); }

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

// ═════════════ ③ 檢查 ═════════════
function sbCheck(app) {
  const d = sb.d;
  if (sb.sel < 0) sb.sel = d.lines.findIndex((l) => l.low);
  app.innerHTML = `${sbTop("check")}<main class="sb-main">
    <div class="sb-title"><div><h1 id="sbHead"></h1><p id="sbLead"></p></div>${d.internal ? `<button type="button" class="btn" id="sbGoOut">檢查好了，放回 MV</button>` : `<a class="btn" id="sbGoOut" href="#/subtitle/${sb.id}/output">去輸出</a>`}</div>
    ${d.media_exists ? "" : `<div class="sb-err" style="margin-bottom:14px">找不到原本的檔案：${esc(d.media)}。可能被移動或改名了，放回原位後重新整理。</div>`}
    ${d.source === "lyrics" ? `<details class="sb-note" id="sbHelp"><summary>對時結果不滿意？可以換一種方法</summary><div class="sb-gap" style="padding-bottom:8px"><p>台語歌、合唱，或伴奏太大聲時，電腦常聽不準。</p><div class="sb-tools">${d.model === "large" ? "" : `<button type="button" class="btn" id="sbLarge">用「仔細」再聽一次</button>`}<a class="btn" href="${SB_WEB}" target="_blank" rel="noopener">到網頁字幕工具自己按時間</a><a class="btn" href="#/subtitle/${sb.id}/edit">改歌詞或唱的順序</a></div><p class="sb-dim">網頁做好後下載 SRT，回首頁按「開始做字幕」，選「已經有字幕檔」就能接著輸出影片。</p></div></details>` : ""}
    <div class="sb-two">
      <div class="sb-left">
        <div class="sb-stage ${d.has_video ? "" : "audio"}" id="sbStage"></div>
        <div class="sb-tools"><button type="button" class="btn" id="sbBack">倒退 2 秒</button><button type="button" class="btn" id="sbUndo">復原</button><span class="sb-dim" id="sbSaved" role="status">已儲存</span></div>
        <span class="sb-dim">空白鍵播放或暫停。聽到選取的句子開始唱，按 S 就把開始時間設在這裡。</span>
        <div class="sb-tools"><span>整首都早一點或晚一點：</span><button type="button" class="btn small" id="sbEarly">全部提早 0.1 秒</button><button type="button" class="btn small" id="sbLate">全部延後 0.1 秒</button></div>
      </div>
      <section class="sb-lines" id="sbLines" aria-label="字幕清單"></section>
    </div></main>`;
  bindThemeSelects(app);
  const $ = (i) => document.getElementById(i);
  sbPlayer();
  sbLines();
  const low = d.lines.filter((l) => l.low).length;
  if ($("sbHelp") && low >= 3 && low / d.lines.length >= 0.25) $("sbHelp").open = true;
  if (sb.sel >= 0) sbSeek(d.lines[sb.sel].start);
  if (d.internal) $("sbGoOut").addEventListener("click", () => sbToProject(sb.id));
  $("sbBack").addEventListener("click", () => { if (sb.media) sb.media.currentTime = Math.max(0, sb.media.currentTime - 2); });
  const shift = (x) => sbChange((L) => { const k = Math.max(x, -(L[0]?.start || 0)); L.forEach((l) => { l.start += k; l.end += k; if (l.chars) l.chars = l.chars.map(([a, b]) => [a + k, b + k]); }); });
  $("sbEarly").addEventListener("click", () => shift(-0.1));
  $("sbLate").addEventListener("click", () => shift(0.1));
  $("sbUndo").addEventListener("click", () => { const s = sb.undo.pop(); if (!s) return; sb.d.lines = JSON.parse(s); sb.same = null; sbTouch(); sbLines(); });
  $("sbLarge")?.addEventListener("click", async () => {
    if (!confirm("「仔細」要下載約 3 GB 的語音模型，辨識也會慢很多。手動調整過的時間會被蓋掉。要開始嗎？")) return;
    try { if (!await sbSave()) return; await SB_POST(`/${sb.id}/align`, { model: "large" }); sb.undo = []; sb.sel = -1; navigate(`#/subtitle/${sb.id}`); } catch (x) { toast(x.message, true); }
  });
  $("sbLines").addEventListener("click", sbLineClick);
  $("sbLines").addEventListener("change", sbLineChange);
}
async function sbToProject(id) {
  try { if (!await sbSave()) return; const r = await SB_POST(`/${id}/to_project`); toast("字幕已放回 MV"); navigate(`#/p/${r.project_id}/lyrics`); } catch (x) { toast(x.message, true); }
}
function sbSeek(t) { if (sb.media) { try { sb.media.currentTime = Math.max(0, t - 0.3); } catch (e) { /* 還沒載入 */ } } }
function sbSetNow() { if (sb.sel < 0) return toast("請先點一句"); if (sb.media) sbChange((L) => sbRetime(L, sb.sel, sb.media.currentTime)); }

function sbLineClick(e) {
  const L = sb.d.lines, b = e.target.closest("button"); if (!b) return;
  const act = b.dataset.a, i = sb.sel;
  if (b.classList.contains("sb-l")) { sb.sel = Number(b.dataset.i); sb.same = null; sbLines(); sbSeek(L[sb.sel].start); return document.querySelector(".sb-ed")?.focus({ preventScroll: true }); }
  if (act === "rmsec") return sbChange((l) => { const g = Number(b.dataset.g); for (let k = l.length - 1; k >= 0; k--) if (l[k].grp === g && l[k].auto) l.splice(k, 1); sb.sel = -1; });
  if (act === "keepsec") return sbChange((l) => l.forEach((x) => { if (x.grp === Number(b.dataset.g)) x.auto = false; }));
  if (act === "play") { sbSeek(L[i].start); return void sb.media?.play().catch(() => {}); }
  if (act === "minus" || act === "plus") return sbChange((l) => sbRetime(l, i, l[i].start + (act === "plus" ? 0.1 : -0.1)));
  if (act === "now") return sbSetNow();
  if (act === "ok") {
    sbChange((l) => { l[i].low = false; const n = l.findIndex((x, k) => k > i && x.low), m = n < 0 ? l.findIndex((x) => x.low) : n; if (m >= 0) sb.sel = m; });
    if (sb.sel !== i) { sbSeek(L[sb.sel].start); document.querySelector(".sb-ed")?.scrollIntoView({ block: "nearest" }); }
    return document.querySelector(".sb-ed")?.focus({ preventScroll: true });
  }
  const next = L[i + 1], lim = next ? next.start : (sb.d.duration || L[i].end + 5);
  if (act === "gap") return sbChange((l) => sbRetime(l, i, l[i].start, Math.max(l[i].start + 0.3, lim - Math.min(1, (lim - l[i].start) / 2))));
  if (act === "nogap") return sbChange((l) => sbRetime(l, i, l[i].start, lim));
  if (act === "eminus" || act === "eplus") return sbChange((l) => sbRetime(l, i, l[i].start, Math.max(l[i].start + 0.3, l[i].end + (act === "eplus" ? 0.1 : -0.1))));
  if (act === "del") return sbChange((l) => { l.splice(i, 1); sb.sel = -1; });
  if (act === "only") { const s = sb.same; sb.same = null; return sbChange((l) => s.idx.forEach((k) => { l[k].text = s.old; l[k].chars = s.chars[k]; })); }
  if (act === "add") {
    const a = L[i], room = lim - a.end;
    return sbChange((l) => {
      const s = room >= 0.5 ? a.end : (a.start + a.end) / 2, end = room >= 0.5 ? Math.min(a.end + room, a.end + 3) : a.end;
      if (room < 0.5) { a.end = s; a.chars = null; }
      l.splice(i + 1, 0, { text: "新的一句", start: s, end, chars: null, low: true, ...(a.sec ? { sec: a.sec, grp: a.grp, auto: a.auto } : {}) });
      sb.sel = i + 1;
    });
  }
}
function sbLineChange(e) {
  const f = e.target.dataset.f, i = sb.sel, L = sb.d.lines; if (!f || i < 0) return;
  if (f === "text") {
    const v = e.target.value.replace(/\s+/g, " ").trim(), old = L[i].text;
    if (!v) { e.target.value = old; return toast("這句不能空白；不要的話請按「刪除」", true); }
    if (v === old) return;
    const idx = L.map((l, k) => k).filter((k) => k !== i && L[k].text === old);
    sb.same = idx.length ? { i, old, idx, chars: Object.fromEntries(idx.map((k) => [k, L[k].chars])) } : null;
    const set = (l) => { if (l.chars && sbTokens(v).length !== l.chars.length) l.chars = null; l.text = v; };
    return sbChange((l) => { set(l[i]); idx.forEach((k) => set(l[k])); });
  }
  const t = sbParse(e.target.value);
  if (t === null) { toast("時間請寫成 1:23.45", true); return sbLines(); }
  sbChange((l) => (f === "start" ? sbRetime(l, i, t) : sbRetime(l, i, l[i].start, t)));
}

document.addEventListener("keydown", (e) => {
  if (!sb.media || !sb.media.isConnected || e.ctrlKey || e.metaKey || e.altKey || e.target.closest("input,textarea,select,video,audio") || document.querySelector(".modal-overlay:not(.hidden)")) return;
  if (e.code === "Space" && !e.target.closest("button,summary,a")) { e.preventDefault(); if (sb.media.paused) sb.media.play().catch(() => {}); else sb.media.pause(); }
  if (e.code === "KeyS" && document.getElementById("sbLines")) { e.preventDefault(); sbSetNow(); }
});

function sbLines() {
  const box = document.getElementById("sbLines"); if (!box) return;
  const L = sb.d.lines, low = L.filter((l) => l.low).length, added = new Set(L.filter((l) => l.auto).map((l) => l.grp)).size;
  if (sb.sel >= L.length) sb.sel = -1;
  document.getElementById("sbHead").textContent = low ? `先檢查這 ${low} 句` : added ? "確認電腦加上的段落" : "從頭播一次，確認時間";
  document.getElementById("sbLead").textContent = `${low ? "其他句電腦有把握。這幾句確認好，再從頭播一次。" : "播放時看字幕和歌聲對不對得上，沒問題就往下一步。"}${added ? `電腦聽到重複的段落，自動加了 ${added} 段，不對就移除。` : ""}`;
  document.getElementById("sbGoOut").classList.toggle("primary", !low);
  document.getElementById("sbUndo").disabled = !sb.undo.length;
  const multi = new Set(L.map((l) => l.grp)).size > 1, count = {}, total = {};
  L.forEach((l, i) => { if (l.sec && l.grp !== L[i - 1]?.grp) total[l.sec] = (total[l.sec] || 0) + 1; });
  const act = document.activeElement, keep = act && box.contains(act) && act.closest(".sb-ed") ? act.dataset.f || act.dataset.a : null, top = box.scrollTop;
  box.innerHTML = L.map((l, i) => {
    const next = L[i + 1], gap = (next ? next.start : 0) - l.end;
    let h = "";
    if (multi && l.sec && l.grp !== L[i - 1]?.grp) {
      count[l.sec] = (count[l.sec] || 0) + 1;
      h = `<div class="sb-sec"><b>${esc(l.sec)}${total[l.sec] > 1 ? `　第 ${count[l.sec]} 次` : ""}</b>${l.auto ? `<span>電腦加上的<button type="button" class="btn small" data-a="keepsec" data-g="${l.grp}">沒錯</button><button type="button" class="btn small" data-a="rmsec" data-g="${l.grp}">移除這段</button></span>` : ""}</div>`;
    }
    if (i !== sb.sel) return `${h}<button type="button" class="sb-l" data-i="${i}"><time>${sbClock(l.start)}</time><span>${esc(l.text)}</span>${l.low ? `<span class="sb-tagw">要檢查</span>` : gap >= 1 ? `<span class="sb-hole">後面留空 ${gap.toFixed(1)} 秒</span>` : ""}</button>`;
    const s = sb.same && sb.same.i === i ? sb.same : null, holds = next ? gap > 0.05 : false;
    return `${h}<div class="sb-ed" data-i="${i}" tabindex="-1">
      ${l.low ? `<b style="color:var(--orange)">電腦沒聽清楚這句，請播放確認</b>` : ""}
      <input type="text" data-f="text" value="${esc(l.text)}" maxlength="200" aria-label="這句的文字">
      ${s ? `<div class="sb-same"><span>另外 ${s.idx.length} 句一樣的歌詞也一起改了</span><button type="button" class="btn small" data-a="only">只改這一句</button></div>` : ""}
      <div class="sb-tools"><button type="button" class="btn" data-a="play">播放這句</button>
        <span class="sb-tm">開始<button type="button" class="sb-ib" data-a="minus" aria-label="提早 0.1 秒">−</button><input type="text" data-f="start" value="${sbClock(l.start)}" aria-label="開始時間"><button type="button" class="sb-ib" data-a="plus" aria-label="延後 0.1 秒">＋</button></span>
        <button type="button" class="btn small" data-a="now">從現在的位置開始</button></div>
      ${holds ? `<div class="sb-tools"><b>這句後要留空</b><span class="sb-tm">結束<button type="button" class="sb-ib" data-a="eminus" aria-label="字幕提早 0.1 秒消失">−</button><input type="text" data-f="end" value="${sbClock(l.end)}" aria-label="結束時間"><button type="button" class="sb-ib" data-a="eplus" aria-label="字幕延後 0.1 秒消失">＋</button></span><span>留空 ${gap.toFixed(1)} 秒</span><button type="button" class="btn small" data-a="nogap">取消留空</button></div>` : ""}
      <div class="sb-tools">${l.low ? `<button type="button" class="btn primary" data-a="ok">這句沒問題</button>` : ""}${holds || !next ? "" : `<button type="button" class="btn small" data-a="gap">這句後要留空</button>`}<button type="button" class="btn small" data-a="add">在後面加一句</button><button type="button" class="btn small" data-a="del">刪除</button></div>
    </div>`;
  }).join("");
  box.scrollTop = top;
  if (keep) box.querySelector(`.sb-ed [data-f="${keep}"], .sb-ed [data-a="${keep}"]`)?.focus({ preventScroll: true });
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
  sb.now = null;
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
      document.querySelectorAll(".sb-l.now").forEach((r) => r.classList.remove("now"));
      const r = i >= 0 && document.querySelector(`.sb-l[data-i="${i}"]`);
      if (r) { r.classList.add("now"); const b = r.parentElement; if (!sb.media.paused && !b.contains(document.activeElement) && b.scrollHeight > b.clientHeight) b.scrollTop = r.offsetTop - b.offsetTop - b.clientHeight / 3; }
    }
    sb.raf = requestAnimationFrame(loop);
  };
  loop();
}

// ═════════════ ④ 輸出 ═════════════
function sbOutput(app) {
  const d = sb.d, st = d.style, id = sb.id, low = d.lines.filter((l) => l.low).length;
  const seg = (key, label, opts) => `<div class="sb-field"><span class="sb-lb" id="sbs-${key}">${label}</span><div class="sb-seg" role="group" aria-labelledby="sbs-${key}" data-k="${key}">${opts.map(([v, l, c]) => `<button type="button" data-v="${v}" aria-pressed="${st[key] === v}">${c ? `<span class="sb-dot" style="background:${c}"></span>` : ""}${l}</button>`).join("")}</div></div>`;
  const files = `<div class="sb-tools"><button type="button" class="btn" data-x="srt">SRT，一般字幕</button><button type="button" class="btn" data-x="lrc">LRC，音樂播放器</button><button type="button" class="btn" data-x="ass">ASS，KTV 逐字變色</button></div>`;
  app.innerHTML = `${sbTop("output")}<main class="sb-main" style="max-width:1200px" id="sbOut">
    <div class="sb-title"><div><h1>${d.has_video ? "選好樣子，輸出影片" : "下載字幕檔"}</h1>${low ? `<p>還有 ${low} 句沒檢查。<a href="#/subtitle/${id}/check">先去檢查</a></p>` : ""}</div></div>
    ${d.has_video ? `<div class="sb-outgrid"><div><img class="sb-still" id="sbStill" alt="加上字幕的畫面預覽"><div class="sb-tools"><button type="button" class="btn small" id="sbOther">換一個畫面</button><span class="sb-dim" id="sbStillT"></span></div></div>
      <div>${seg("mode", "字幕樣式", [["plain", "一般字幕"], ["ktv", "KTV 模式"]])}
        <div id="sbColor">${seg("color", "唱過的顏色", [["teal", "青綠"], ["yellow", "黃"], ["pink", "粉紅"], ["blue", "天藍"]].map(([v, l]) => [v, l, d.colors[v]]))}</div>
        ${seg("size", "字的大小", [["s", "小"], ["m", "中"], ["l", "大"]])}${seg("position", "位置", [["bottom", "下方"], ["top", "上方"]])}
        <div class="sb-tools" style="border-top:1px solid var(--border);padding-top:18px"><button type="button" class="btn primary big" data-b="full">輸出整支影片</button><button type="button" class="btn big" data-b="preview" style="font-size:16px">先看 15 秒</button></div>
        <span class="sb-dim">另存成新影片，放在原影片旁邊。原影片不會改動。</span><div id="sbBurn" aria-live="polite"></div></div></div>`
      : `<div class="sb-card sb-narrow">${files}<span class="sb-dim">存在歌曲旁邊，不會蓋掉既有的檔案。</span></div>`}
    <div id="sbDone" style="margin-top:22px"></div>
    <div class="sb-after">${d.has_video ? `<div><h3>也要字幕檔</h3><span class="sb-dim">給剪映、YouTube 或音樂播放器使用，存在影片旁邊。</span>${files}</div>` : ""}
      ${d.project_id ? `<div><h3>這份字幕屬於一個 MV</h3><span class="sb-dim">有修改的話，放回去 MV 才會用到新的字幕。</span><button type="button" class="btn primary" id="sbBackMv">放回 MV</button></div>` : `<div><h3>用同一首歌做回顧 MV</h3><span class="sb-dim">歌曲和字幕直接帶過去，只要再放照片。</span><button type="button" class="btn" id="sbToMv">接著做 MV</button></div>`}
      <div><h3>換一首</h3><span class="sb-dim">這份字幕會留在首頁，隨時能回來改。</span><a class="btn" href="#/subtitle">再做一支字幕</a></div></div>
  </main>`;
  bindThemeSelects(app);
  const box = document.getElementById("sbOut"), good = d.lines.filter((l) => !l.low && l.end - l.start > 1), pick = good.length ? good : d.lines;
  let k = 0, stillTimer = 0;
  const still = () => {
    clearTimeout(stillTimer);
    document.getElementById("sbColor").hidden = st.mode !== "ktv";
    stillTimer = setTimeout(async () => {
      const img = document.getElementById("sbStill"); if (!img || !pick.length || !await sbSave()) return;
      const l = pick[k % pick.length], at = (l.start + l.end) / 2, cap = document.getElementById("sbStillT");
      img.onerror = () => { cap.textContent = "這個畫面讀不出來"; };
      img.onload = () => { cap.textContent = `輸出後的樣子（${sbClock(at)}）`; };
      img.src = `/api/subtitles/${id}/still?${new URLSearchParams({ ...st, t: at.toFixed(2), _: Date.now() })}`;
    }, 200);
  };
  const done = () => {
    const el = document.getElementById("sbDone"), outs = (sb.d.outputs || []).filter((o) => o.exists), N = { video: "影片", srt: "SRT", ass: "KTV（ASS）", lrc: "LRC" };
    el.innerHTML = outs.length ? `<div class="sb-card"><h2>已輸出</h2>${outs.slice(0, 6).map((o, i) => `<div class="sb-tools"><b>${N[o.kind] || o.kind}</b><span class="sb-path" style="flex:1 1 200px">${esc(o.path)}</span><button type="button" class="btn small" data-r="${i}">在資料夾中顯示</button></div>`).join("")}</div>` : "";
    el.onclick = (e) => { const b = e.target.closest("[data-r]"); if (b) SB_POST(`/${id}/reveal`, { path: outs[Number(b.dataset.r)].path }).catch((x) => toast(x.message, true)); };
  };
  const refresh = async () => { const o = (await api(`/api/subtitles/${id}`)).outputs; if (sb.id === id && sb.d) { sb.d.outputs = o; done(); } };
  document.getElementById("sbOther")?.addEventListener("click", () => { k += Math.max(1, Math.floor(pick.length / 4)); still(); });
  document.getElementById("sbBackMv")?.addEventListener("click", () => sbToProject(id));
  document.getElementById("sbToMv")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { const r = await SB_POST(`/${id}/to_mv`); toast("歌曲和字幕已帶進新專案"); navigate(`#/p/${r.project_id}/collect`); } catch (x) { toast(x.message, true); e.target.disabled = false; }
  });
  box.addEventListener("click", async (e) => {
    const s = e.target.closest(".sb-seg button"), x = e.target.closest("[data-x]"), b = e.target.closest("[data-b]");
    if (s) {
      st[s.parentElement.dataset.k] = s.dataset.v;
      s.parentElement.querySelectorAll("button").forEach((y) => y.setAttribute("aria-pressed", String(y === s)));
      sbTouch(); still();
    } else if (x) {
      x.disabled = true;
      try { if (await sbSave()) { const r = await SB_POST(`/${id}/export`, { formats: [x.dataset.x] }); toast(`已存成 ${r.files[0].split(/[\\/]/).pop()}`); await refresh(); } } catch (er) { toast(er.message, true); }
      x.disabled = false;
    } else if (b) {
      try { if (!await sbSave()) return; await SB_POST(`/${id}/burn`, { preview: b.dataset.b === "preview" }); watch(); } catch (er) { toast(er.message, true); }
    }
  });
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
