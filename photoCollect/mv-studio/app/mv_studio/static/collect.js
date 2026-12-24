// 收集素材（歌曲、歌詞、照片）與活動照片收集進度
// 沿用 app.js 的 api／toast／esc／openFsBrowser／state／clearPoll、subtitle.js 的 SB_MODELS
"use strict";

const cl = { src: "", lyr: "" };
const CL_POST = (path, body = {}) => api(`/api/projects/${state.projectId}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const CL_SRC = [["cloud", "活動照片募集", "大家用手機掃碼上傳，不限地點"], ["folder", "電腦裡的資料夾", "照片已經在這台電腦"], ["album", "Google 相簿", "有相簿的分享連結"], ["wifi", "現場同一個 Wi-Fi", "沒有外部網路時使用"]];
const CL_SITE = "https://mv-photo-collect.ikt-checkin.workers.dev/";     // 建立活動的網站
const clMark = (ok) => ok ? `<span class="cl-ok" aria-hidden="true">✓</span>` : `<span class="cl-no" aria-hidden="true"></span>`;
const clName = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || "";
function clAgo(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!iso || isNaN(s)) return "還沒下載過";
  return s < 90 ? "剛剛更新" : s < 3600 ? `${Math.round(s / 60)} 分鐘前更新` : s < 86400 ? `${Math.round(s / 3600)} 小時前更新` : `${Math.round(s / 86400)} 天前更新`;
}
function clPick(mode, title, initial, cb) { openFsBrowser({ mode, title, initialPath: initial || "", onSelectCallback: cb }); }

// ═════════════ 收集素材 ═════════════
async function renderCollectTab() {
  const el = document.getElementById("tabContent"), pid = state.projectId;
  let o;
  try { o = await api(`/api/projects/${pid}/materials`); } catch (e) { el.innerHTML = `<div class="sb-err">${esc(e.message)}</div>`; return; }
  if (state.projectId !== pid || state.tab !== "collect") return;
  const c = o.photos.counts, ph = o.photos;
  if (!cl.src || cl.pid !== pid) { cl.src = ["cloud", "folder", "album", "wifi"].sort((a, b) => c[b] - c[a])[0]; cl.pid = pid; cl.lyr = ""; }
  const have = ph.total + ph.videos > 0, lyOk = o.lyrics.state !== "none";
  const miss = [!o.music.ok && "歌曲", !lyOk && "歌詞", !have && "照片"].filter(Boolean);
  const got = [c.cloud && `活動照片 ${c.cloud} 張`, c.folder && `資料夾 ${c.folder} 張`, c.album && `Google 相簿 ${c.album} 張`, c.wifi && `現場 ${c.wifi} 張`, ph.videos && `影片 ${ph.videos} 支`].filter(Boolean).join("、");
  const lyText = { timed: `${o.lyrics.lines} 句，已經對好時間`, text: `${o.lyrics.lines} 句，下一步會對時`, none: "貼上歌詞，或選已經有的字幕檔" }[o.lyrics.state];
  const lyOpen = !lyOk || cl.lyr;
  el.innerHTML = `<div class="cl">
    <p class="cl-lead">${miss.length ? `三樣東西備齊就能往下做，現在還缺${miss.join("、")}。` : "三樣都備齊了，可以往下做。之後還是能再加照片。"}</p>
    <section class="cl-card${o.music.ok ? "" : " open"}">
      <div class="cl-row">${clMark(o.music.ok)}<div><h2>歌曲</h2><p>${o.music.ok ? `${esc(o.music.name)}${o.music.duration ? `，${sbLen(o.music.duration)}` : ""}` : o.music.path ? `找不到檔案：${esc(o.music.path)}` : "MP3、M4A、WAV 都可以"}</p></div><button type="button" class="btn${o.music.ok ? "" : " primary"}" id="clMusic">${o.music.ok ? "換一首" : "選擇歌曲"}</button></div>
    </section>
    <section class="cl-card${lyOk ? "" : " open"}">
      <div class="cl-row">${clMark(lyOk)}<div><h2>歌詞</h2><p>${lyText}</p></div>${lyOk ? `<button type="button" class="btn" id="clLyrGo">${o.lyrics.state === "timed" ? "檢查字幕" : "現在對時"}</button><button type="button" class="btn" id="clLyrEdit" aria-expanded="${!!lyOpen}">換歌詞</button>` : ""}</div>
      ${lyOpen ? `<div class="cl-body"><div class="sb-gap"><label for="clText"><b>貼上歌詞，重複的段落貼一次就好</b></label><textarea id="clText" rows="8" placeholder="一行一句，段落之間空一行"></textarea><div class="sb-tools"><button type="button" class="btn primary" id="clTextSave">儲存歌詞</button><button type="button" class="btn" id="clSrt">我有字幕檔（SRT、LRC、ASS）</button></div></div></div>` : ""}
    </section>
    <section class="cl-card${have ? "" : " open"}">
      <div class="cl-row">${clMark(have)}<div><h2>照片</h2><p>${have ? `${got}` : "照片在哪裡？可以選一種以上，都會放進同一個專案。"}</p></div>${have ? `<a class="btn" href="#/p/${pid}/photos">看照片</a>` : ""}</div>
      <div class="cl-body"><div class="sb-opts" role="group" aria-label="照片來源">${CL_SRC.map(([k, t, d]) => `<button type="button" class="sb-opt" data-src="${k}" aria-pressed="${k === cl.src}"><b>${t}</b><span>${d}</span></button>`).join("")}</div>
        <div id="clPanel"></div></div>
    </section>
    <p class="cl-dim">片頭片尾、每張照片停留幾秒、AI 分析等都有預設值，要改時到左邊的「專案設定」。</p></div>`;
  const $ = (i) => document.getElementById(i);
  const redo = async () => { await refreshProj(); if (state.tab === "collect") await renderCollectTab(); };
  const save = async (patch, msg) => { try { await CL_POST("", patch); toast(msg); await redo(); } catch (e) { toast(e.message, true); } };
  $("clMusic").addEventListener("click", () => clPick("audio", "選擇歌曲", o.music.path, (p) => save({ music_file: p }, "已選好歌曲")));
  $("clLyrEdit")?.addEventListener("click", () => { cl.lyr = cl.lyr ? "" : "edit"; renderCollectTab(); });
  $("clLyrGo")?.addEventListener("click", (e) => clCheckLyrics(e.target));
  if ($("clText")) {
    api(`/api/projects/${pid}/lyrics/text`).then((r) => { if ($("clText") && !$("clText").value) $("clText").value = r.text || ""; }).catch(() => {});
    $("clTextSave").addEventListener("click", async () => {
      const text = $("clText").value;
      if (!text.trim()) return toast("還沒貼上歌詞", true);
      if (o.lyrics.state === "timed" && !confirm("換歌詞後要重新對時，目前對好的字幕不會再使用。要繼續嗎？")) return;
      try {
        await CL_POST("/lyrics/text", { text });
        if (o.lyrics.state === "timed") await CL_POST("/lyrics/reset");
        cl.lyr = ""; toast("歌詞已儲存"); await redo();
      } catch (e) { toast(e.message, true); }
    });
    $("clSrt").addEventListener("click", () => clPick("srt", "選擇字幕檔", o.lyrics.srt || o.music.path, async (p) => {
      try { const r = await CL_POST("/lyrics/import", { path: p }); cl.lyr = ""; toast(`已帶入 ${r.count} 句字幕`); await redo(); } catch (e) { toast(e.message, true); }
    }));
  }
  el.querySelectorAll("[data-src]").forEach((b) => b.addEventListener("click", () => {
    cl.src = b.dataset.src;
    el.querySelectorAll("[data-src]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    clPanel(o, redo);
  }));
  clPanel(o, redo);
}

/** 對時與檢查：和「只做字幕」共用同一套畫面 */
async function clCheckLyrics(btn) {
  btn.disabled = true;
  try { const r = await CL_POST("/lyrics/subtitle"); navigate(`#/subtitle/${r.id}`); } catch (e) { toast(e.message, true); btn.disabled = false; }
}

function clPanel(o, redo) {
  const box = document.getElementById("clPanel"), pid = state.projectId, g = o.cloud;
  const run = async (btn, fn) => { btn.disabled = true; try { await fn(); } catch (e) { const er = box.querySelector(".sb-err"); if (er) { er.textContent = e.message; er.hidden = false; } else toast(e.message, true); btn.disabled = false; } };
  const err = `<div class="sb-err" role="alert" hidden></div>`;
  if (cl.src === "cloud") {
    if (g.linked) {
      box.innerHTML = `<div class="cl-row"><div><b>已連結「${esc(g.event_name)}」</b><p>已下載 ${g.total} 張，${clAgo(g.last_sync_at)}${g.auto_error ? "。連結碼已失效，請重新連結" : ""}</p></div><a class="btn primary" href="#/p/${pid}/cloud">看收集進度</a></div>`;
      return;
    }
    box.innerHTML = `<form class="sb-gap" id="clLink"><label for="clCode"><b>貼上活動的連結碼</b></label><div class="sb-pick"><input type="text" id="clCode" autocomplete="off" spellcheck="false" placeholder="在活動管理頁的「MV 交件」複製"><button type="submit" class="btn primary">連結活動</button></div>${err}
      <p class="cl-dim">連結後會自動下載照片，活動流程和小隊也會一起帶進來。連結碼可以下載全部照片，請不要轉傳給別人。</p>
      <p>還沒有活動？<a href="${CL_SITE}" target="_blank" rel="noopener">到網站建立一場</a>，活動前先把 QR Code 給大家。</p></form>`;
    box.querySelector("#clLink").addEventListener("submit", (e) => { e.preventDefault(); run(box.querySelector("[type=submit]"), async () => { await CL_POST("/cloud/link", { code: box.querySelector("#clCode").value }); await refreshProj(); navigate(`#/p/${pid}/cloud`); }); });
  } else if (cl.src === "folder") {
    const f = o.photos.folders;
    box.innerHTML = `<div class="sb-gap">${f.length ? `<ul class="cl-dirs">${f.map((x) => `<li><span>${esc(x.path)}</span>${x.ok ? "" : `<b class="cl-bad">找不到</b>`}</li>`).join("")}</ul>` : ""}
      <p>${f.length ? "可以再加別的資料夾。資料夾有新照片時，按「檢查新照片」。" : "選放照片的資料夾，會讀裡面的照片和影片，不包含子資料夾。"}原本的檔案不會被移動或修改。</p>
      <div class="sb-tools"><button type="button" class="btn primary" id="clDir">${f.length ? "再加一個資料夾" : "選擇資料夾"}</button>${f.length ? `<button type="button" class="btn" id="clScan">檢查新照片</button>` : ""}</div>${err}</div>`;
    box.querySelector("#clDir").addEventListener("click", (e) => clPick("dir", "選擇照片資料夾", f.length ? f[f.length - 1].path : "", (p) => run(e.target, async () => {
      const r = await CL_POST("/materials/folder", { path: p });
      toast(`加入 ${r.added} 張照片${r.videos ? `、${r.videos} 支影片` : ""}`);
      await redo();
      if (r.same_count) { const er = document.querySelector("#clPanel .sb-err"); if (er) { er.textContent = `有 ${r.same_count} 張和已加入的照片檔名相同，沒有加入：${r.same_name.slice(0, 5).join("、")}${r.same_count > 5 ? "…" : ""}。請把檔名改掉再加一次。`; er.hidden = false; } }
    })));
    box.querySelector("#clScan")?.addEventListener("click", (e) => run(e.target, async () => { const r = await CL_POST("/photos/scan"); toast(r.added_pending ? `加入 ${r.added_pending} 張新照片` : "沒有新照片"); await redo(); }));
  } else if (cl.src === "album") {
    box.innerHTML = `<form class="sb-gap" id="clAlb"><label for="clUrl"><b>貼上 Google 相簿的分享連結</b></label><div class="sb-pick"><input type="text" id="clUrl" value="${esc(o.photos.album_url)}" autocomplete="off" placeholder="https://photos.app.goo.gl/…"><button type="submit" class="btn primary">讀取相簿</button></div>${err}
      <p class="cl-dim">先看小圖挑選，選進影片的照片才下載原圖。</p></form>`;
    box.querySelector("#clAlb").addEventListener("submit", (e) => { e.preventDefault(); const u = box.querySelector("#clUrl").value.trim(); run(box.querySelector("[type=submit]"), async () => { if (!u) throw new Error("還沒貼上分享連結"); toast("正在讀取相簿…"); const r = await CL_POST("/photos/gphotos/import", { url: u }); toast(`「${r.album_title}」加入 ${r.added_count} 張`); await redo(); }); });
  } else {
    box.innerHTML = `<div class="sb-gap"><p>手機和這台電腦連同一個 Wi-Fi，掃 QR Code 就能傳進來。這台電腦要一直開著，離開現場就不能再傳。</p><div><a class="btn primary" href="#/p/${pid}/event_prep">準備現場收照片</a></div></div>`;
  }
}

// ═════════════ 活動照片收集進度 ═════════════
async function renderCloudTab() {
  const el = document.getElementById("tabContent"), pid = state.projectId;
  const here = () => state.projectId === pid && state.tab === "cloud" && el.isConnected;
  let g, poll = 0;
  const draw = () => {
    const lack = g.rows.filter((r) => r.need && r.got < r.need), run = g.job.status === "running", p = g.job.progress || {}, planned = g.rows.some((r) => r.need);
    const head = `已收到 ${g.total} 張${!g.total || !planned ? "" : lack.length ? `，還有 ${lack.length} 個環節要補拍` : "，每個環節都夠了"}`;
    el.innerHTML = `<div class="cl">
      <div><h2 class="cl-h">${head}</h2><p class="cl-lead">${esc(g.event_name)}，活動照片募集${g.is_open === false ? "（已停止收照片）" : ""}</p></div>
      ${g.auto_error ? `<div class="sb-err">連結碼已失效，可能是主辦者重發了。請拿新的連結碼，<button type="button" class="btn small" id="cgRelink">重新連結</button></div>` : ""}
      <section class="cl-card"><div class="cl-row"><div aria-live="polite"><h2>${run ? (p.total ? `正在下載，第 ${Math.min(p.done + 1, p.total)} 張，共 ${p.total} 張` : "正在查詢新照片…") : g.job.status === "error" ? "這次沒有下載成功" : g.failed ? `有 ${g.failed} 張下載失敗` : "照片都已下載到這台電腦"}</h2>
        ${run ? `<div class="sb-bar" role="progressbar" aria-label="下載進度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p.total ? Math.round(100 * p.done / p.total) : 0}"><div style="width:${p.total ? 100 * p.done / p.total : 0}%"></div></div>` : `<p>${g.job.status === "error" ? esc(g.job.error || "") : g.failed ? "按「現在就檢查」會再試一次。" : `${clAgo(g.last_sync_at)}${g.auto ? "，MV Studio 開著時每 5 分鐘自動檢查" : ""}`}</p>`}</div>
        ${run ? `<button type="button" class="btn" id="cgStop">停止</button>` : `<button type="button" class="btn primary" id="cgSync">現在就檢查</button>`}<button type="button" class="btn" id="cgAuto" aria-pressed="${g.auto}">自動檢查：${g.auto ? "開" : "關"}</button></div></section>
      ${g.rows.length ? `<section class="sb-gap"><h2 class="cl-h3">每個環節夠不夠</h2><div class="cl-tw"><table class="cl-t"><thead><tr><th scope="col">環節</th><th scope="col">已收到</th><th scope="col">${g.need_from === "plan" ? "MV 需要" : "目標"}</th><th scope="col">狀態</th></tr></thead><tbody>
        ${g.rows.map((r) => `<tr><th scope="row">${esc(r.name)}</th><td>${r.got}</td><td>${r.need || "—"}</td><td>${!r.need ? "" : r.got < r.need ? `<b class="cl-lack">還缺 ${r.need - r.got} 張</b>` : `<b class="cl-enough">夠了</b>`}</td></tr>`).join("")}
        ${g.unsorted ? `<tr><th scope="row">還沒分類</th><td>${g.unsorted}</td><td>—</td><td></td></tr>` : ""}</tbody></table></div>
        <p class="cl-dim">${g.need_from === "plan" ? "「MV 需要」依歌詞段落估算。" : "目標是活動裡設定的張數。歌詞對好、排好段落後，會改成這支 MV 需要的張數。"}</p></section>` : ""}
      <div class="cl-two"><section class="cl-card"><h2>提醒大家補照片</h2><p>${lack.length ? `複製一段 LINE 文字，裡面已寫好缺${lack.slice(0, 3).map((r) => `「${esc(r.name)}」`).join("、")}${lack.length > 3 ? "等" : ""}。` : "複製一段邀請大家上傳照片的 LINE 文字。"}${g.upload_url ? "" : "這個網站版本沒有提供上傳連結，貼出去前請自己加上。"}</p><div><button type="button" class="btn" id="cgMsg">複製提醒文字</button></div></section>
        <section class="cl-card"><h2>照片夠了就往下做</h2><p>之後再收到的照片仍會下載進來，可以隨時換進影片。</p><div><a class="btn primary" href="#/p/${pid}/lyrics">下一步：歌詞與段落</a></div></section></div>
      <details><summary>活動與連結</summary><div class="sb-tools"><a class="btn small" href="${esc(g.site)}" target="_blank" rel="noopener">打開活動網站</a><button type="button" class="btn small" id="cgOff">中斷連結</button></div></details></div>`;
    const $ = (i) => document.getElementById(i);
    const act = (id, fn) => $(id)?.addEventListener("click", async (e) => { e.target.disabled = true; try { await fn(); } catch (x) { toast(x.message, true); if (e.target.isConnected) e.target.disabled = false; } });
    const post = async (what, body) => { g = await CL_POST(`/cloud/${what}`, body); draw(); tick(); };
    act("cgSync", () => post("sync")); act("cgStop", () => post("cancel")); act("cgAuto", () => post("auto", { on: !g.auto }));
    const off = async () => { await CL_POST("/cloud/unlink"); cl.src = "cloud"; await refreshProj(); navigate(`#/p/${pid}/collect`); };
    act("cgRelink", off);
    $("cgOff").addEventListener("click", () => { if (confirm("中斷連結後不再下載新照片。已下載的照片會留著，要再收就重新貼連結碼。要中斷嗎？")) off().catch((x) => toast(x.message, true)); });
    $("cgMsg").addEventListener("click", async () => {
      const need = lack.map((r) => `・${r.name}（還缺 ${r.need - r.got} 張）`);
      const until = g.closes_at ? new Date(g.closes_at).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
      const t = [`【${g.event_name}】照片募集`, need.length ? "謝謝大家分享照片！回顧 MV 還缺這些畫面，手機裡有的話請幫忙上傳：" : "歡迎把活動照片傳上來，會做成回顧 MV：", ...need, g.upload_url ? `上傳連結：${g.upload_url}` : "", until && g.is_open !== false ? `收到 ${until} 為止` : ""].filter(Boolean).join("\n");
      try { await navigator.clipboard.writeText(t); toast("已複製，可以貼到 LINE"); } catch (e) { prompt("請複製這段文字", t); }
    });
  };
  const tick = () => {
    clearTimeout(poll);
    poll = setTimeout(async () => {
      if (!here()) return;
      try {
        const was = JSON.stringify(g); const n = await api(`/api/projects/${pid}/cloud`);
        if (!here()) return;
        if (!n.linked) return navigate(`#/p/${pid}/collect`);
        g = n;
        const f = document.activeElement?.id, open = el.querySelector("details")?.open;
        if (JSON.stringify(n) !== was) { draw(); if (open) el.querySelector("details").open = true; if (f && f !== document.activeElement?.id) document.getElementById(f)?.focus(); }
      } catch (e) { /* 下次再試 */ }
      tick();
    }, g.job.status === "running" ? 1000 : 15000);
  };
  try { g = await api(`/api/projects/${pid}/cloud`); } catch (e) { el.innerHTML = `<div class="sb-err">${esc(e.message)}</div>`; return; }
  if (!g.linked) return navigate(`#/p/${pid}/collect`);
  draw(); tick();
}

// ═════════════ 現場同一個 Wi-Fi：開放手機連線 ═════════════
function lanBoxHtml(data) {
  const on = data.lan?.on;
  if (data.lan?.fixed) return "";
  return `<div class="cl-lan">${on ? `<p>同一個 Wi-Fi 的手機只能打開上傳頁，看不到其他內容。</p><button type="button" class="btn" id="lanBtn" data-on="0">停止手機連線</button>` : `<p>平常只有這台電腦能使用。要讓手機上傳，請先開放連線。Windows 或 Mac 跳出防火牆詢問時，請按「允許」。</p><button type="button" class="btn primary" id="lanBtn" data-on="1">開放手機連線</button>`}</div>`;
}
function bindLanBox(card) {
  card.querySelector("#lanBtn")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { await api("/api/lan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: e.target.dataset.on === "1" }) }); await loadEventPortalStats(); } catch (x) { toast(x.message, true); e.target.disabled = false; }
  });
}
