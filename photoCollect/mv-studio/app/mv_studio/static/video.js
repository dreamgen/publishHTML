// MV Studio — 影片素材與片段（v1.5）
// 依賴 app.js 的全域：state, api, toast, esc, loadManifest, closePickerModal, openPickerModal,
//   loadCatalog, renderPhotosTab, refreshProj, shortenFilename
// 內容：
//   1. 整理素材：照片／影片切換、影片卡片（hover 快速預覽）
//   2. 影片挑選器：標記精華片段（I / O / M），片段清單
//   3. Slot 選材（片段模式）：固定長度取景窗、速度、原音、轉場
//   4. 時間軸片段卡、轉場選單、片段佔比
//   5. 匯出頁：轉場預設

const V = {
  data: null,            // /videos 回傳
  filter: "all",         // all | unmarked | marked
  theme: "",
  marker: null,          // 影片挑選器狀態
  cp: null,              // 片段選材狀態
  manifest: null,        // 最近一次 /manifest
};

const TRANSITIONS = [["auto", "跟隨專案"], ["fade", "淡入"], ["cut", "硬切"]];
const AUDIO_LEVELS = [[0, "靜音"], [0.4, "40%"], [1, "100%"]];

function vthumbUrl(filename, t = 1, w = 320) {
  return `/vthumb/${state.projectId}/${encodeURIComponent(filename)}?t=${Math.max(0, t).toFixed(1)}&w=${w}`;
}
function videoUrl(filename) {
  return `/video/${state.projectId}/${encodeURIComponent(filename)}`;
}
function fmtT(t, withMs = true) {
  t = Math.max(0, Number(t) || 0);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return withMs ? `${m}:${s.toFixed(1).padStart(4, "0")}` : `${m}:${String(Math.floor(s)).padStart(2, "0")}`;
}
function postJSON(path, body) {
  return api(`/api/projects/${state.projectId}/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}),
  });
}
function chipsHtml(list, cur, attr) {
  return list.map(([k, l]) => `<button type="button" class="pk-chip ${String(k) === String(cur) ? "on" : ""}" data-${attr}="${k}">${l}</button>`).join("");
}

// ═══════════════════════════════════════════════════════════════
// 1. 整理素材：照片／影片切換
// ═══════════════════════════════════════════════════════════════

function mediaSwitchHtml(active) {
  const nv = V.data ? V.data.stats.videos : "";
  return `
    <div class="media-switch" role="tablist" aria-label="素材類型">
      <button type="button" role="tab" class="media-tab ${active === "photo" ? "active" : ""}" data-media="photo" aria-selected="${active === "photo"}">照片</button>
      <button type="button" role="tab" class="media-tab ${active === "video" ? "active" : ""}" data-media="video" aria-selected="${active === "video"}">影片 <span class="media-n" id="mediaVideoCount">${nv}</span></button>
    </div>`;
}

function bindMediaSwitch(root, proj) {
  root.querySelectorAll(".media-tab").forEach((b) => b.addEventListener("click", () => {
    const m = b.dataset.media;
    if (m === (state.mediaMode || "photo")) return;
    state.mediaMode = m;
    clearPoll();
    if (m === "video") renderVideosPane(proj);
    else renderPhotosTab(proj);
  }));
  if (!V.data) {
    api(`/api/projects/${state.projectId}/videos`).then((d) => {
      V.data = d;
      const n = document.getElementById("mediaVideoCount");
      if (n) n.textContent = d.stats.videos || "";
    }).catch(() => {});
  }
}

async function renderVideosPane(proj) {
  const el = document.getElementById("tabContent");
  el.innerHTML = `
    ${mediaSwitchHtml("video")}
    <div class="toolbar" style="margin-top:12px;">
      <button id="btnScanVideos" class="btn">重新掃描素材</button>
      <div class="stats" id="videoStats"></div>
      <div class="spacer"></div>
      <div class="pk-chips" id="videoFilterChips"></div>
      <select id="videoThemeFilter"><option value="">全部主題</option></select>
    </div>
    <div class="hint" style="margin:-4px 0 12px;">影片放在素材資料夾就會被掃描進來。滑鼠在縮圖上左右移動可以快速預覽，點一下開啟影片挑選器標記精華片段。</div>
    <div id="videoGrid" class="video-grid"></div>
  `;
  bindMediaSwitch(el, proj);
  document.getElementById("btnScanVideos").addEventListener("click", async () => {
    try {
      const r = await postJSON("videos/scan");
      toast(r.added.length ? `新增 ${r.added.length} 支影片` : "沒有新的影片");
      if (r.failed && r.failed.length) toast(`有 ${r.failed.length} 支影片無法讀取：${r.failed.map((f) => f.filename).join("、")}`, true);
      await loadVideos();
    } catch (e) { toast(e.message, true); }
  });
  document.getElementById("videoThemeFilter").addEventListener("change", (e) => { V.theme = e.target.value; renderVideoGrid(); });
  await loadVideos();
}

async function loadVideos() {
  try {
    V.data = await api(`/api/projects/${state.projectId}/videos`);
  } catch (e) { toast(e.message, true); return; }
  if (V.data.tag_schema) state._tagSchema = V.data.tag_schema;   // 片段的集合式標籤（tags.js）
  const st = V.data.stats;
  const statsEl = document.getElementById("videoStats");
  if (statsEl) statsEl.innerHTML = `影片 <b>${st.videos}</b> 支（${fmtT(st.total_seconds, false)}）・ 片段 <b>${st.clips}</b> 段 ・ 尚未標記 <b>${st.unmarked}</b>`;
  const n = document.getElementById("mediaVideoCount");
  if (n) n.textContent = st.videos || "";
  const sel = document.getElementById("videoThemeFilter");
  if (sel && !sel.dataset.filled) {
    (V.data.themes || []).forEach((t) => sel.insertAdjacentHTML("beforeend", `<option value="${esc(t.name)}">${esc(t.name)}</option>`));
    sel.dataset.filled = "1";
  }
  renderVideoGrid();
}

function renderVideoGrid() {
  const grid = document.getElementById("videoGrid");
  if (!grid || !V.data) return;
  const fc = document.getElementById("videoFilterChips");
  if (fc) {
    fc.innerHTML = chipsHtml([["all", "全部"], ["unmarked", `尚未標記 ${V.data.stats.unmarked}`], ["marked", "已有片段"]], V.filter, "vf");
    fc.querySelectorAll("[data-vf]").forEach((b) => b.addEventListener("click", () => { V.filter = b.dataset.vf; renderVideoGrid(); }));
  }
  let vids = V.data.videos.slice();
  if (V.filter === "unmarked") vids = vids.filter((v) => !v.clip_count && !v.suggested_count);
  if (V.filter === "marked") vids = vids.filter((v) => v.clip_count);
  if (V.theme) vids = vids.filter((v) => v.theme === V.theme || V.data.clips.some((c) => c.source === v.filename && c.theme === V.theme));
  if (!V.data.videos.length) {
    grid.innerHTML = `<div class="empty-state">素材資料夾裡還沒有影片（支援 .mp4 .mov .m4v）。放進去之後按「重新掃描素材」。</div>`;
    return;
  }
  grid.innerHTML = "";
  vids.forEach((v) => {
    const clips = V.data.clips.filter((c) => c.source === v.filename);
    const dur = v.duration || 1;
    const segs = clips.map((c) => `<span class="vc-seg ${c.status === "suggested" ? "ai" : ""}" style="left:${(c.in / dur * 100).toFixed(2)}%;width:${Math.max(0.8, (c.out - c.in) / dur * 100).toFixed(2)}%"></span>`).join("");
    const state_ = v.missing ? '<span class="badge pending">檔案不見了</span>'
      : v.clip_count ? `<span class="badge done">已標記 ${v.clip_count} 段</span>`
      : '<span class="badge pending">尚未標記</span>';
    const card = document.createElement("article");
    card.className = "video-card";
    card.innerHTML = `
      <button type="button" class="vc-thumb" aria-label="開啟影片挑選器：${esc(v.filename)}">
        <img loading="lazy" src="${vthumbUrl(v.filename, Math.min(1, dur / 2))}" alt="" />
        <span class="vc-play" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="#fff"/></svg></span>
        <span class="vc-tag">${v.orient === "portrait" ? "直式" : "橫式"}</span>
        ${v.has_audio ? "" : '<span class="vc-tag vc-tag-r">無聲</span>'}
        <span class="vc-dur">${fmtT(dur, false)}</span>
        <span class="vc-scrub" aria-hidden="true"></span>
      </button>
      <div class="vc-segs" title="色塊 = 已標記的片段位置">${segs}</div>
      <div class="vc-body">
        <div class="vc-name" title="${esc(v.filename)}">${esc(v.filename)}</div>
        <div class="vc-row">${state_}<span class="vc-meta">${esc((v.exif_time || "").slice(5, 16).replace("T", " "))}</span></div>
        <div class="vc-row">
          <select data-role="vtheme" aria-label="影片主題（新片段預設套用）">
            <option value="">（主題未選）</option>
            ${(V.data.themes || []).map((t) => `<option value="${esc(t.name)}" ${t.name === v.theme ? "selected" : ""}>${esc(t.name)}</option>`).join("")}
          </select>
        </div>
      </div>`;
    const thumb = card.querySelector(".vc-thumb");
    const img = thumb.querySelector("img");
    const bar = thumb.querySelector(".vc-scrub");
    let lastStep = -1;
    thumb.addEventListener("mousemove", (ev) => {
      const r = thumb.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      const step = Math.round(f * 10);
      bar.style.left = `${(f * 100).toFixed(1)}%`;
      if (step !== lastStep) { lastStep = step; img.src = vthumbUrl(v.filename, (step / 10) * Math.max(0, dur - 0.2)); }
    });
    thumb.addEventListener("mouseleave", () => { lastStep = -1; img.src = vthumbUrl(v.filename, Math.min(1, dur / 2)); });
    thumb.addEventListener("click", () => openClipMarker(v.filename));
    card.querySelector('[data-role="vtheme"]').addEventListener("change", async (e) => {
      try { await postJSON("videos/update", { filename: v.filename, theme: e.target.value || null }); v.theme = e.target.value || null; toast("已更新影片主題（之後新增的片段會預設套用）"); }
      catch (err) { toast(err.message, true); }
    });
    grid.appendChild(card);
  });
}

// ═══════════════════════════════════════════════════════════════
// 2. 影片挑選器
// ═══════════════════════════════════════════════════════════════

function ensureMarkerModal() {
  let m = document.getElementById("clipMarkerModal");
  if (m) return m;
  document.body.insertAdjacentHTML("beforeend", `
  <div id="clipMarkerModal" class="modal-overlay hidden">
    <div class="cm-modal" role="dialog" aria-modal="true" aria-labelledby="cmTitle">
      <header class="cm-head">
        <div>
          <div class="picker-slot-title" id="cmTitle">影片挑選器</div>
          <div class="picker-slot-sub" id="cmMeta"></div>
        </div>
        <div class="pk-spacer"></div>
        <button type="button" class="btn small" id="cmPrev" aria-label="上一支影片">‹</button>
        <span class="cm-pos" id="cmPos"></span>
        <button type="button" class="btn small" id="cmNext" aria-label="下一支影片">›</button>
        <button type="button" class="btn primary" id="cmDone">完成</button>
        <button type="button" class="btn-close" id="cmClose" title="關閉 (Esc)" aria-label="關閉">✕</button>
      </header>
      <div class="cm-body">
        <section class="cm-main">
          <div class="cm-player">
            <video id="cmVideo" preload="auto" playsinline></video>
            <div class="cm-badge" id="cmPlayingBadge" hidden></div>
          </div>
          <div class="cm-controls">
            <button type="button" class="btn small" id="cmPlay" aria-label="播放／暫停">▶</button>
            <span class="cm-time" id="cmTime">0:00.0 / 0:00.0</span>
            <div class="pk-spacer"></div>
            <button type="button" class="pk-chip" id="cmLoop">只播放選取的片段</button>
            <button type="button" class="pk-chip" id="cmRate">1×</button>
            <button type="button" class="pk-chip" id="cmMute">原音 開</button>
          </div>
          <div class="cm-track" id="cmTrack" title="點擊或拖曳跳到該時間">
            <div class="cm-strip" id="cmStrip"></div>
            <div class="cm-ranges" id="cmRanges"></div>
            <div class="cm-pending" id="cmPending" hidden></div>
            <div class="cm-head-line" id="cmHead"></div>
          </div>
          <div class="cm-ticks" id="cmTicks"></div>
          <div class="cm-actions">
            <button type="button" class="btn" id="cmSetIn">設起點 <kbd class="kbd">I</kbd></button>
            <button type="button" class="btn" id="cmSetOut">設終點 <kbd class="kbd">O</kbd></button>
            <button type="button" class="btn primary" id="cmAdd">＋ 加入片段 <kbd class="kbd">M</kbd></button>
            <span class="cm-pending-label" id="cmPendingLabel"></span>
            <div class="pk-spacer"></div>
            <span class="kbd-hint" style="margin:0"><span><kbd class="kbd">Space</kbd> 播放</span><span><kbd class="kbd">←</kbd><kbd class="kbd">→</kbd> 0.1 秒（Shift 1 秒）</span><span><kbd class="kbd">,</kbd><kbd class="kbd">.</kbd> 逐格</span></span>
          </div>
        </section>
        <aside class="cm-side">
          <div class="cm-side-head"><b>片段清單</b><span id="cmClipCount"></span></div>
          <div id="cmClipList" class="cm-clip-list"></div>
          <div class="hint">片段建議 2–8 秒。拖曳時間軸上片段框的左右邊緣可以微調。主題預設沿用整支影片。</div>
        </aside>
      </div>
    </div>
  </div>`);
  m = document.getElementById("clipMarkerModal");
  const vid = m.querySelector("#cmVideo");
  m.querySelector("#cmClose").addEventListener("click", closeClipMarker);
  m.querySelector("#cmDone").addEventListener("click", closeClipMarker);
  m.addEventListener("click", (e) => { if (e.target === m) closeClipMarker(); });
  m.querySelector("#cmPrev").addEventListener("click", () => stepMarkerVideo(-1));
  m.querySelector("#cmNext").addEventListener("click", () => stepMarkerVideo(1));
  m.querySelector("#cmPlay").addEventListener("click", () => (vid.paused ? vid.play() : vid.pause()));
  m.querySelector("#cmSetIn").addEventListener("click", () => markerSet("in"));
  m.querySelector("#cmSetOut").addEventListener("click", () => markerSet("out"));
  m.querySelector("#cmAdd").addEventListener("click", markerAddClip);
  m.querySelector("#cmLoop").addEventListener("click", () => { V.marker.loop = !V.marker.loop; renderMarkerControls(); });
  m.querySelector("#cmRate").addEventListener("click", () => {
    const rates = [1, 0.5, 2];
    vid.playbackRate = rates[(rates.indexOf(vid.playbackRate) + 1) % rates.length];
    renderMarkerControls();
  });
  m.querySelector("#cmMute").addEventListener("click", () => { vid.muted = !vid.muted; renderMarkerControls(); });
  vid.addEventListener("play", renderMarkerControls);
  vid.addEventListener("pause", renderMarkerControls);
  vid.addEventListener("timeupdate", markerTick);
  vid.addEventListener("loadedmetadata", () => { if (V.marker) { V.marker.duration = vid.duration || V.marker.duration; renderMarkerTrack(); } });
  vid.addEventListener("error", () => toast("這支影片無法在瀏覽器播放（可能是編碼格式不支援），但仍可標記片段與渲染", true));

  // 時間軸：點擊跳轉、拖曳片段邊緣
  const track = m.querySelector("#cmTrack");
  track.addEventListener("pointerdown", (ev) => {
    const mk = V.marker;
    if (!mk) return;
    const r = track.getBoundingClientRect();
    const tAt = (x) => Math.max(0, Math.min(mk.duration, (x - r.left) / r.width * mk.duration));
    const handle = ev.target.closest("[data-edge]");
    if (handle) {
      const clip = mk.clips.find((c) => c.clip_id === handle.dataset.clip);
      const edge = handle.dataset.edge;
      const box = handle.parentElement;
      track.setPointerCapture(ev.pointerId);
      const move = (e2) => {
        const t = tAt(e2.clientX);
        if (edge === "in") clip.in = Math.min(t, clip.out - 0.5);
        else clip.out = Math.max(t, clip.in + 0.5);
        box.style.left = `${clip.in / mk.duration * 100}%`;
        box.style.width = `${(clip.out - clip.in) / mk.duration * 100}%`;
        vid.currentTime = edge === "in" ? clip.in : clip.out;
      };
      const up = async () => {
        track.removeEventListener("pointermove", move);
        track.removeEventListener("pointerup", up);
        try {
          const r2 = await postJSON("clips/update", { clip_id: clip.clip_id, in: clip.in, out: clip.out });
          Object.assign(clip, r2.clip);
        } catch (e) { toast(e.message, true); }
        renderMarkerTrack(); renderMarkerClips();
      };
      track.addEventListener("pointermove", move);
      track.addEventListener("pointerup", up);
      ev.preventDefault();
      return;
    }
    const box = ev.target.closest("[data-clipbox]");
    if (box) { selectMarkerClip(box.dataset.clipbox, true); return; }
    vid.currentTime = tAt(ev.clientX);
    track.setPointerCapture(ev.pointerId);
    const move = (e2) => { vid.currentTime = tAt(e2.clientX); };
    const up = () => { track.removeEventListener("pointermove", move); track.removeEventListener("pointerup", up); };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
  });

  document.addEventListener("keydown", (e) => {
    if (m.classList.contains("hidden")) return;
    const tag = (e.target && e.target.tagName) || "";
    if (/INPUT|SELECT|TEXTAREA/.test(tag) && e.key !== "Escape") return;
    if (tag === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const step = e.shiftKey ? 1 : 0.1;
    let handled = true;
    if (k === "Escape") closeClipMarker();
    else if (k === " ") vid.paused ? vid.play() : vid.pause();
    else if (k === "i") markerSet("in");
    else if (k === "o") markerSet("out");
    else if (k === "m") markerAddClip();
    else if (k === "ArrowLeft") vid.currentTime = Math.max(0, vid.currentTime - step);
    else if (k === "ArrowRight") vid.currentTime = Math.min(V.marker.duration, vid.currentTime + step);
    else if (k === ",") { vid.pause(); vid.currentTime = Math.max(0, vid.currentTime - 1 / 30); }
    else if (k === ".") { vid.pause(); vid.currentTime = vid.currentTime + 1 / 30; }
    else handled = false;
    if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
  });
  return m;
}

async function openClipMarker(filename) {
  const m = ensureMarkerModal();
  if (!V.data) await loadVideos();
  const v = V.data.videos.find((x) => x.filename === filename);
  if (!v) return toast("找不到這支影片", true);
  V.marker = {
    filename, video: v, duration: v.duration || 1,
    clips: V.data.clips.filter((c) => c.source === filename).map((c) => ({ ...c })),
    pendingIn: null, pendingOut: null, selected: null, loop: false,
  };
  const vid = m.querySelector("#cmVideo");
  vid.src = videoUrl(filename);
  vid.playbackRate = 1;
  m.querySelector("#cmTitle").textContent = `影片挑選器 ・ ${filename}`;
  m.querySelector("#cmMeta").textContent = [
    fmtT(v.duration, false), `${v.width}×${v.height}`, `${Math.round(v.fps || 30)}fps`,
    v.orient === "portrait" ? "直式" : "橫式", v.has_audio ? "有聲音" : "無聲",
    (v.exif_time || "").slice(0, 16).replace("T", " "),
  ].filter(Boolean).join(" ・ ");
  const list = V.data.videos;
  const i = list.findIndex((x) => x.filename === filename);
  m.querySelector("#cmPos").textContent = `${i + 1} / ${list.length}`;
  m.querySelector("#cmPrev").disabled = i <= 0;
  m.querySelector("#cmNext").disabled = i >= list.length - 1;
  // 縮圖帶：16 格
  const n = 16;
  m.querySelector("#cmStrip").innerHTML = Array.from({ length: n }, (_, k) =>
    `<img loading="lazy" alt="" src="${vthumbUrl(filename, (k + 0.5) / n * v.duration, 160)}" />`).join("");
  const ticks = 5;
  m.querySelector("#cmTicks").innerHTML = Array.from({ length: ticks + 1 }, (_, k) => `<span>${fmtT(k / ticks * v.duration, false)}</span>`).join("");
  renderMarkerTrack(); renderMarkerClips(); renderMarkerControls(); renderPending();
  m.classList.remove("hidden");
  m.querySelector("#cmPlay").focus();
}

function stepMarkerVideo(d) {
  const list = V.data.videos;
  const i = list.findIndex((x) => x.filename === V.marker.filename);
  const nx = list[i + d];
  if (nx) { m_pause(); openClipMarker(nx.filename); }
}
function m_pause() { const vid = document.getElementById("cmVideo"); if (vid) vid.pause(); }

async function closeClipMarker() {
  const m = document.getElementById("clipMarkerModal");
  if (!m) return;
  m_pause();
  m.classList.add("hidden");
  const vid = m.querySelector("#cmVideo");
  vid.removeAttribute("src"); vid.load();
  V.marker = null;
  if (document.getElementById("videoGrid")) await loadVideos();
  else V.data = null;
}

function markerTick() {
  const mk = V.marker;
  if (!mk) return;
  const vid = document.getElementById("cmVideo");
  const t = vid.currentTime;
  if (mk.loop && mk.selected) {
    const c = mk.clips.find((x) => x.clip_id === mk.selected);
    if (c && (t >= c.out || t < c.in - 0.3)) vid.currentTime = c.in;
  }
  document.getElementById("cmHead").style.left = `${t / mk.duration * 100}%`;
  document.getElementById("cmTime").textContent = `${fmtT(t)} / ${fmtT(mk.duration)}`;
  const inside = mk.clips.find((c) => t >= c.in && t <= c.out);
  const badge = document.getElementById("cmPlayingBadge");
  badge.hidden = !inside;
  if (inside) badge.textContent = `片段 ${inside.clip_id.split("#c")[1]}（${fmtT(inside.in)} – ${fmtT(inside.out)}）`;
}

function renderMarkerControls() {
  const vid = document.getElementById("cmVideo");
  const mk = V.marker;
  document.getElementById("cmPlay").textContent = vid.paused ? "▶" : "❚❚";
  document.getElementById("cmLoop").classList.toggle("on", !!(mk && mk.loop));
  document.getElementById("cmRate").textContent = `${vid.playbackRate}×`;
  document.getElementById("cmMute").textContent = vid.muted ? "原音 關" : "原音 開";
  document.getElementById("cmMute").disabled = mk && !mk.video.has_audio;
}

function renderMarkerTrack() {
  const mk = V.marker;
  if (!mk) return;
  const el = document.getElementById("cmRanges");
  el.innerHTML = mk.clips.map((c) => `
    <div class="cm-range ${c.status === "suggested" ? "ai" : ""} ${mk.selected === c.clip_id ? "sel" : ""}" data-clipbox="${esc(c.clip_id)}"
         style="left:${c.in / mk.duration * 100}%;width:${(c.out - c.in) / mk.duration * 100}%">
      <span class="cm-range-label">${c.status === "suggested" ? "AI " : ""}${esc(c.clip_id.split("#c")[1] || "")}</span>
      <span class="cm-edge l" data-edge="in" data-clip="${esc(c.clip_id)}" title="拖曳調整起點"></span>
      <span class="cm-edge r" data-edge="out" data-clip="${esc(c.clip_id)}" title="拖曳調整終點"></span>
    </div>`).join("");
}

function renderPending() {
  const mk = V.marker;
  const el = document.getElementById("cmPending");
  const lab = document.getElementById("cmPendingLabel");
  const a = mk.pendingIn, b = mk.pendingOut;
  if (a == null && b == null) { el.hidden = true; lab.textContent = ""; return; }
  const s = a ?? b, e = b ?? a;
  el.hidden = false;
  el.style.left = `${Math.min(s, e) / mk.duration * 100}%`;
  el.style.width = `${Math.max(0.3, Math.abs(e - s) / mk.duration * 100)}%`;
  lab.textContent = a != null && b != null ? `待加入：${fmtT(Math.min(a, b))} – ${fmtT(Math.max(a, b))}（${Math.abs(b - a).toFixed(1)} 秒）`
    : a != null ? `起點 ${fmtT(a)}，再按 O 設終點` : `終點 ${fmtT(b)}，再按 I 設起點`;
}

function markerSet(which) {
  const vid = document.getElementById("cmVideo");
  if (which === "in") V.marker.pendingIn = vid.currentTime;
  else V.marker.pendingOut = vid.currentTime;
  renderPending();
}

async function markerAddClip() {
  const mk = V.marker;
  const vid = document.getElementById("cmVideo");
  let a = mk.pendingIn, b = mk.pendingOut;
  if (a == null && b == null) { a = vid.currentTime; b = Math.min(mk.duration, a + 4); }
  else if (a == null) a = Math.max(0, b - 4);
  else if (b == null) b = Math.max(a + 0.5, vid.currentTime > a ? vid.currentTime : Math.min(mk.duration, a + 4));
  const tin = Math.min(a, b), tout = Math.max(a, b);
  if (tout - tin < 0.5) return toast("片段至少要 0.5 秒", true);
  try {
    const r = await postJSON("clips/add", { source: mk.filename, in: tin, out: tout });
    mk.clips.push(r.clip);
    mk.pendingIn = mk.pendingOut = null;
    mk.selected = r.clip.clip_id;
    renderPending(); renderMarkerTrack(); renderMarkerClips();
    toast(`已加入片段（${(tout - tin).toFixed(1)} 秒）`);
  } catch (e) { toast(e.message, true); }
}

function selectMarkerClip(id, seek) {
  const mk = V.marker;
  mk.selected = id;
  const c = mk.clips.find((x) => x.clip_id === id);
  if (c && seek) { const vid = document.getElementById("cmVideo"); vid.currentTime = c.in; vid.play(); }
  renderMarkerTrack(); renderMarkerClips();
}

function renderMarkerClips() {
  const mk = V.marker;
  const list = document.getElementById("cmClipList");
  document.getElementById("cmClipCount").textContent = `${mk.clips.length} 段`;
  if (!mk.clips.length) {
    list.innerHTML = `<div class="empty-state small">還沒有片段。播放到精彩處按 <kbd class="kbd">I</kbd> 設起點、<kbd class="kbd">O</kbd> 設終點，再按 <kbd class="kbd">M</kbd> 加入；或直接按 <kbd class="kbd">M</kbd> 從目前位置取 4 秒。</div>`;
    return;
  }
  const themes = (V.data && V.data.themes) || [];
  list.innerHTML = mk.clips.slice().sort((a, b) => a.in - b.in).map((c) => `
    <div class="cm-clip ${mk.selected === c.clip_id ? "sel" : ""}" data-id="${esc(c.clip_id)}">
      <button type="button" class="cm-clip-thumb" data-act="play" aria-label="播放片段">
        <img loading="lazy" alt="" src="${vthumbUrl(c.source, c.in + Math.min(0.5, (c.out - c.in) / 2), 200)}" />
        <span>${(c.out - c.in).toFixed(1)}s</span>
      </button>
      <div class="cm-clip-body">
        <div class="cm-clip-top"><b>片段 ${esc(c.clip_id.split("#c")[1] || "")}</b><span class="mono">${fmtT(c.in)} – ${fmtT(c.out)}</span></div>
        <div class="cm-clip-row">
          <select data-act="theme" aria-label="片段主題">
            <option value="">（主題未選）</option>
            ${themes.map((t) => `<option value="${esc(t.name)}" ${t.name === c.theme ? "selected" : ""}>${esc(t.name)}</option>`).join("")}
          </select>
          <button type="button" class="pk-chip pk-like ${c.flag === "like" ? "on" : ""}" data-act="like" aria-pressed="${c.flag === "like"}">★</button>
          <button type="button" class="pk-chip" data-act="del" aria-label="刪除片段">刪除</button>
        </div>
        ${(c.used_in && c.used_in.length) ? `<div class="cm-clip-used">用在時間軸 #${c.used_in.join("、#")}</div>` : ""}
        ${typeof clipTagHtml === "function" ? `<div class="cm-clip-tags">${clipTagHtml(c)}</div>` : ""}
      </div>
    </div>`).join("");
  list.querySelectorAll(".cm-clip").forEach((row) => {
    const id = row.dataset.id;
    const c = mk.clips.find((x) => x.clip_id === id);
    row.querySelector('[data-act="play"]').addEventListener("click", () => selectMarkerClip(id, true));
    if (typeof bindClipTag === "function") bindClipTag(row, c, renderMarkerClips);
    row.querySelector('[data-act="theme"]').addEventListener("change", async (e) => {
      try { Object.assign(c, (await postJSON("clips/update", { clip_id: id, theme: e.target.value || null })).clip); }
      catch (err) { toast(err.message, true); }
    });
    row.querySelector('[data-act="like"]').addEventListener("click", async () => {
      try { Object.assign(c, (await postJSON("clips/update", { clip_id: id, flag: c.flag === "like" ? null : "like" })).clip); renderMarkerClips(); }
      catch (err) { toast(err.message, true); }
    });
    row.querySelector('[data-act="del"]').addEventListener("click", async () => {
      try {
        await postJSON("clips/delete", { clip_id: id });
        mk.clips = mk.clips.filter((x) => x.clip_id !== id);
        if (mk.selected === id) mk.selected = null;
        renderMarkerTrack(); renderMarkerClips();
      } catch (err) { toast(err.message, true); }
    });
  });
}

// ═══════════════════════════════════════════════════════════════
// 3. Slot 選材（片段模式）
// ═══════════════════════════════════════════════════════════════

function ensureClipPicker() {
  let m = document.getElementById("clipPickerModal");
  if (m) return m;
  document.body.insertAdjacentHTML("beforeend", `
  <div id="clipPickerModal" class="modal-overlay hidden">
    <div class="picker-modal cp-modal" role="dialog" aria-modal="true" aria-labelledby="cpTitle">
      <div class="picker-header">
        <div class="picker-slot-info">
          <div class="picker-slot-title" id="cpTitle">選擇片段</div>
          <div class="picker-slot-sub" id="cpSub"></div>
        </div>
        <div class="media-switch cp-switch" role="tablist">
          <button type="button" role="tab" class="media-tab" id="cpToPhoto">照片</button>
          <button type="button" role="tab" class="media-tab" data-cpmode="clips">片段 <span class="media-n" id="cpNClips"></span></button>
          <button type="button" role="tab" class="media-tab" data-cpmode="videos">整支影片 <span class="media-n" id="cpNVideos"></span></button>
        </div>
        <div class="picker-controls">
          <button id="cpClose" class="btn-close" title="關閉 (Esc)" aria-label="關閉">✕</button>
        </div>
      </div>
      <div class="pk-filterbar"><div class="pk-row pk-row-main">
        <span class="pk-label">篩選</span>
        <div class="pk-chips" id="cpFilters"></div>
      </div></div>
      <div class="picker-body cp-body">
        <div class="picker-list"><div id="cpGrid" class="cp-grid"></div></div>
        <div class="picker-preview cp-preview">
          <div class="cp-stage" id="cpStage">
            <img id="cpBg" class="cp-bg" alt="" aria-hidden="true" />
            <video id="cpVideo" muted playsinline preload="auto"></video>
            <div class="cp-placeholder" id="cpPlaceholder">← 先在左邊選一個片段</div>
            <div class="cp-cap" id="cpCap"></div>
          </div>
          <div class="cp-window" id="cpWindowBox" hidden>
            <div class="cp-window-head"><b id="cpWinTitle"></b><span class="mono" id="cpWinRange"></span></div>
            <div class="cp-track" id="cpTrack">
              <div class="cm-strip" id="cpStrip"></div>
              <div class="cp-shade l" id="cpShadeL"></div>
              <div class="cp-shade r" id="cpShadeR"></div>
              <div class="cp-win" id="cpWin" tabindex="0" role="slider" aria-label="取景窗位置（左右鍵移動）"><span id="cpWinLen"></span></div>
            </div>
            <div class="cp-window-hint"><span>取景窗長度 = 這一段的長度，只能左右拖</span><span><kbd class="kbd">←</kbd><kbd class="kbd">→</kbd> 0.1 秒，Shift 1 秒</span><span id="cpShortWarn" class="cp-warn"></span></div>
          </div>
          <div class="cp-opts" id="cpOpts" hidden>
            <div><span class="pk-label">速度</span><div class="pk-chips" id="cpSpeed"></div></div>
            <div><span class="pk-label">原音</span><div class="pk-chips" id="cpAudio"></div>
              <label class="cp-duck"><input type="checkbox" id="cpDuck" /> 開原音時壓低音樂</label></div>
            <div><span class="pk-label">進場轉場</span><div class="pk-chips" id="cpTrans"></div></div>
          </div>
          <div class="picker-preview-actions cp-actions">
            <div class="pk-spacer"></div>
            <button class="picker-confirm-btn" id="cpConfirm" disabled>✓ 選用此片段</button>
          </div>
        </div>
      </div>
    </div>
  </div>`);
  m = document.getElementById("clipPickerModal");
  m.querySelector("#cpClose").addEventListener("click", closeClipPicker);
  m.addEventListener("click", (e) => { if (e.target === m) closeClipPicker(); });
  m.querySelector("#cpToPhoto").addEventListener("click", () => {
    const s = V.cp.slot;
    closeClipPicker();
    openPickerModal(s.slot_id, s.theme, s.media === "photo" ? s.filename : null, s.subtitle);
  });
  m.querySelectorAll("[data-cpmode]").forEach((b) => b.addEventListener("click", () => {
    V.cp.mode = b.dataset.cpmode; V.cp.sel = null; renderClipPicker();
  }));
  m.querySelector("#cpConfirm").addEventListener("click", confirmClipPick);
  m.querySelector("#cpDuck").addEventListener("change", (e) => { V.cp.duck = e.target.checked; });
  const vid = m.querySelector("#cpVideo");
  vid.addEventListener("timeupdate", () => {
    const w = cpWindow();
    if (!w) return;
    if (vid.currentTime >= w.start + w.need - 0.02 || vid.currentTime < w.start - 0.3) vid.currentTime = w.start;
    const cap = document.getElementById("cpCap");
    cap.textContent = `${Math.max(0, (vid.currentTime - w.start) / V.cp.speed).toFixed(1)} / ${V.cp.slot.duration.toFixed(1)} 秒`;
  });

  // 取景窗拖曳
  const track = m.querySelector("#cpTrack");
  track.addEventListener("pointerdown", (ev) => {
    const w = cpWindow();
    if (!w) return;
    const r = track.getBoundingClientRect();
    const onWin = ev.target.closest("#cpWin");
    const span = w.rangeEnd - w.rangeStart;
    const grab = onWin ? (ev.clientX - r.left) / r.width * span - (w.start - w.rangeStart) : w.need / 2;
    const apply = (x) => {
      const t = (x - r.left) / r.width * span - grab;
      setCpOffset(t);
    };
    apply(ev.clientX);
    track.setPointerCapture(ev.pointerId);
    const move = (e2) => apply(e2.clientX);
    const up = () => { track.removeEventListener("pointermove", move); track.removeEventListener("pointerup", up); };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
  });

  document.addEventListener("keydown", (e) => {
    if (m.classList.contains("hidden")) return;
    const tag = (e.target && e.target.tagName) || "";
    if (/INPUT|SELECT|TEXTAREA/.test(tag) && e.key !== "Escape") return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") { closeClipPicker(); e.preventDefault(); return; }
    if (tag === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (!cpWindow()) return;
      const d = (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : 0.1);
      setCpOffset(V.cp.offset + d);
      e.preventDefault();
    } else if (e.key === "Enter") { confirmClipPick(); e.preventDefault(); }
  });
  return m;
}

async function openClipPicker(slot) {
  const m = ensureClipPicker();
  V.cp = {
    slot, mode: "clips", items: [], videos: [], sel: null,
    filters: { long: false, unused: false, theme: true },
    offset: slot.media === "clip" ? (slot.offset || 0) : 0,
    speed: slot.media === "clip" ? (slot.speed || 1) : 1,
    audio: slot.media === "clip" ? (slot.audio || 0) : 0,
    duck: slot.media === "clip" ? slot.duck !== false : true,
    transition: slot.transition || "auto",
  };
  m.querySelector("#cpTitle").textContent = `第 ${slot.slot_id} 段・${slot.theme}`;
  m.querySelector("#cpSub").textContent = `${slot.subtitle ? `「${slot.subtitle}」・` : ""}長度 ${slot.duration.toFixed(1)} 秒（已對齊節拍，固定）`;
  m.querySelector("#cpGrid").innerHTML = '<div style="padding:20px;color:var(--text-dim)">載入中...</div>';
  m.classList.remove("hidden");
  try {
    const [cp, vd] = await Promise.all([
      api(`/api/projects/${state.projectId}/clips/picker?theme=${encodeURIComponent(slot.theme || "")}`),
      api(`/api/projects/${state.projectId}/videos`),
    ]);
    V.cp.items = cp.items || [];
    V.cp.videos = (vd.videos || []).filter((v) => !v.missing);
    V.data = vd;
    if (!V.cp.items.length && V.cp.videos.length) V.cp.mode = "videos";
    if (slot.media === "clip" && slot.clip_id) {
      V.cp.mode = "clips";
      V.cp.filters.theme = false;
      V.cp.sel = slot.clip_id;
    }
    renderClipPicker(true);
  } catch (e) {
    m.querySelector("#cpGrid").innerHTML = `<p style="color:var(--red);padding:12px;">${esc(e.message)}</p>`;
  }
}

function closeClipPicker() {
  const m = document.getElementById("clipPickerModal");
  if (!m) return;
  m.classList.add("hidden");
  const vid = m.querySelector("#cpVideo");
  vid.pause(); vid.removeAttribute("src"); vid.load();
  V.cp = null;
}

function cpSelected() {
  const cp = V.cp;
  if (!cp || !cp.sel) return null;
  if (cp.mode === "clips") {
    const c = cp.items.find((x) => x.clip_id === cp.sel);
    return c ? { kind: "clip", source: c.source, rangeStart: c.in, rangeEnd: c.out, item: c } : null;
  }
  const v = cp.videos.find((x) => x.filename === cp.sel);
  return v ? { kind: "video", source: v.filename, rangeStart: 0, rangeEnd: v.duration, item: v } : null;
}

function cpWindow() {
  const s = cpSelected();
  if (!s) return null;
  const need = V.cp.slot.duration * V.cp.speed;
  const span = s.rangeEnd - s.rangeStart;
  const off = Math.max(0, Math.min(V.cp.offset, Math.max(0, span - need)));
  return { ...s, need, span, offset: off, start: s.rangeStart + off, short: span + 0.05 < need };
}

function setCpOffset(t) {
  const w = cpWindow();
  if (!w) return;
  V.cp.offset = Math.max(0, Math.min(t, Math.max(0, w.span - w.need)));
  renderCpWindow();
  const vid = document.getElementById("cpVideo");
  const nw = cpWindow();
  if (vid && nw) vid.currentTime = nw.start;
}

function renderClipPicker(first) {
  const cp = V.cp;
  const m = document.getElementById("clipPickerModal");
  m.querySelector("#cpNClips").textContent = cp.items.length;
  m.querySelector("#cpNVideos").textContent = cp.videos.length;
  m.querySelectorAll("[data-cpmode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.cpmode === cp.mode);
    b.setAttribute("aria-selected", b.dataset.cpmode === cp.mode);
  });
  const f = cp.filters;
  const fEl = m.querySelector("#cpFilters");
  if (cp.mode === "clips") {
    fEl.innerHTML = [
      `<button type="button" class="pk-chip ${f.theme ? "on" : ""}" data-f="theme">本段主題「${esc(cp.slot.theme)}」</button>`,
      `<button type="button" class="pk-chip ${f.long ? "on" : ""}" data-f="long">長度 ≥ ${cp.slot.duration.toFixed(1)} 秒</button>`,
      `<button type="button" class="pk-chip ${f.unused ? "on" : ""}" data-f="unused">只看未使用</button>`,
    ].join("");
    fEl.querySelectorAll("[data-f]").forEach((b) => b.addEventListener("click", () => { f[b.dataset.f] = !f[b.dataset.f]; renderClipPicker(); }));
  } else {
    fEl.innerHTML = `<span class="hint" style="margin:0">從整支影片直接取一段，選用時會同時存成新片段。</span>`;
  }
  const grid = m.querySelector("#cpGrid");
  const need = cp.slot.duration;
  let html = "";
  if (cp.mode === "clips") {
    let items = cp.items;
    if (f.theme) items = items.filter((c) => c.theme === cp.slot.theme);
    if (f.long) items = items.filter((c) => c.length + 0.05 >= need);
    if (f.unused) items = items.filter((c) => !c.used_count || c.clip_id === cp.slot.clip_id);
    if (!items.length) {
      html = `<div class="empty-state small">${cp.items.length ? "沒有符合篩選的片段，試試取消上方篩選。" : "還沒有片段。到「整理素材 › 影片」用影片挑選器標記，或切到「整支影片」直接取段。"}</div>`;
    }
    html += items.map((c) => {
      const short = c.length + 0.05 < need;
      const fit = Math.max(0.25, c.length / need);
      const note = short ? `需慢動作 ${fit.toFixed(2)}×` : c.used_count ? `已用 ${c.used_count} 次` : c.theme === cp.slot.theme ? "主題相符" : (c.theme || "未分類");
      return `<button type="button" class="cp-card ${cp.sel === c.clip_id ? "sel" : ""} ${short ? "short" : ""}" data-sel="${esc(c.clip_id)}">
        <span class="cp-card-thumb"><img loading="lazy" alt="" src="${vthumbUrl(c.source, c.in + Math.min(0.5, c.length / 2), 240)}" />
          <span class="vc-dur">${c.length.toFixed(1)}s</span>${c.flag === "like" ? '<span class="vc-tag">★</span>' : ""}</span>
        <span class="cp-card-name">${esc(c.source)} ・ ${esc(c.clip_id.split("#c")[1] || "")}</span>
        <span class="cp-card-note ${short ? "warn" : ""}">${esc(note)}</span>
        ${typeof clipTagPills === "function" ? clipTagPills(c) : ""}
      </button>`;
    }).join("");
  } else {
    if (!cp.videos.length) html = `<div class="empty-state small">素材資料夾裡還沒有影片。</div>`;
    html += cp.videos.map((v) => `<button type="button" class="cp-card ${cp.sel === v.filename ? "sel" : ""}" data-sel="${esc(v.filename)}">
        <span class="cp-card-thumb"><img loading="lazy" alt="" src="${vthumbUrl(v.filename, Math.min(1, v.duration / 2), 240)}" />
          <span class="vc-dur">${fmtT(v.duration, false)}</span></span>
        <span class="cp-card-name">${esc(v.filename)}</span>
        <span class="cp-card-note">${v.clip_count ? `已有 ${v.clip_count} 段` : "尚未標記"}${v.theme ? ` ・ ${esc(v.theme)}` : ""}</span>
      </button>`).join("");
  }
  grid.innerHTML = html;
  grid.querySelectorAll("[data-sel]").forEach((b) => b.addEventListener("click", () => {
    if (cp.sel !== b.dataset.sel) { cp.sel = b.dataset.sel; cp.offset = 0; }
    renderClipPicker();
  }));
  renderCpOptions();
  renderCpPreview(first);
}

function renderCpOptions() {
  const cp = V.cp;
  const m = document.getElementById("clipPickerModal");
  const s = cpSelected();
  m.querySelector("#cpOpts").hidden = !s;
  m.querySelector("#cpConfirm").disabled = !s;
  if (!s) return;
  const span = s.rangeEnd - s.rangeStart;
  const fit = Math.max(0.25, Math.min(1, span / cp.slot.duration));
  const speeds = [[1, "1×"], [0.75, "0.75×"], [0.5, "0.5×"]];
  if (fit < 1 && !speeds.some(([k]) => Math.abs(k - fit) < 0.01)) speeds.push([Number(fit.toFixed(3)), `剛好填滿 ${fit.toFixed(2)}×`]);
  const spEl = m.querySelector("#cpSpeed");
  spEl.innerHTML = speeds.map(([k, l]) => `<button type="button" class="pk-chip ${Math.abs(k - cp.speed) < 0.001 ? "on" : ""}" data-sp="${k}">${l}</button>`).join("");
  spEl.querySelectorAll("[data-sp]").forEach((b) => b.addEventListener("click", () => {
    cp.speed = Number(b.dataset.sp); renderCpOptions(); setCpOffset(cp.offset);
    const vid = document.getElementById("cpVideo"); vid.playbackRate = cp.speed;
  }));
  const hasAudio = s.kind === "clip" ? s.item.has_audio : s.item.has_audio;
  const auEl = m.querySelector("#cpAudio");
  auEl.innerHTML = AUDIO_LEVELS.map(([k, l]) => `<button type="button" class="pk-chip ${Math.abs(k - cp.audio) < 0.01 ? "on" : ""}" data-au="${k}" ${!hasAudio && k > 0 ? "disabled" : ""}>${l}${k === 0 ? "（預設）" : ""}</button>`).join("");
  auEl.querySelectorAll("[data-au]").forEach((b) => b.addEventListener("click", () => {
    cp.audio = Number(b.dataset.au); renderCpOptions();
    const vid = document.getElementById("cpVideo"); vid.muted = cp.audio === 0; vid.volume = Math.max(0, Math.min(1, cp.audio || 0));
  }));
  if (!hasAudio) cp.audio = 0;
  const duck = m.querySelector("#cpDuck");
  duck.checked = cp.duck;
  duck.disabled = cp.audio === 0;
  const trEl = m.querySelector("#cpTrans");
  const def = (state.proj && state.proj.transition_default) === "cut" ? "硬切" : "淡入淡出";
  trEl.innerHTML = TRANSITIONS.map(([k, l]) => `<button type="button" class="pk-chip ${cp.transition === k ? "on" : ""}" data-tr="${k}">${k === "auto" ? `${l}（${def}）` : l}</button>`).join("");
  trEl.querySelectorAll("[data-tr]").forEach((b) => b.addEventListener("click", () => { cp.transition = b.dataset.tr; renderCpOptions(); }));
}

function renderCpPreview(first) {
  const m = document.getElementById("clipPickerModal");
  const s = cpSelected();
  const vid = m.querySelector("#cpVideo");
  const box = m.querySelector("#cpWindowBox");
  m.querySelector("#cpPlaceholder").hidden = !!s;
  box.hidden = !s;
  if (!s) { vid.removeAttribute("src"); vid.load(); m.querySelector("#cpBg").removeAttribute("src"); m.querySelector("#cpCap").textContent = ""; return; }
  const src = videoUrl(s.source);
  if (vid.dataset.src !== src || first) {
    vid.dataset.src = src;
    vid.src = src;
  }
  m.querySelector("#cpBg").src = vthumbUrl(s.source, s.rangeStart + 0.3, 480);
  vid.playbackRate = V.cp.speed;
  vid.muted = V.cp.audio === 0;
  const n = 12;
  const span = s.rangeEnd - s.rangeStart;
  m.querySelector("#cpStrip").innerHTML = Array.from({ length: n }, (_, k) =>
    `<img loading="lazy" alt="" src="${vthumbUrl(s.source, s.rangeStart + (k + 0.5) / n * span, 160)}" />`).join("");
  m.querySelector("#cpWinTitle").textContent = s.kind === "clip" ? `取景窗 ・ ${s.source} 片段 ${s.item.clip_id.split("#c")[1]}（${span.toFixed(1)} 秒）` : `取景窗 ・ ${s.source}（整支 ${fmtT(span, false)}）`;
  renderCpWindow();
  const w = cpWindow();
  const go = () => { vid.currentTime = w.start; vid.play().catch(() => {}); };
  if (vid.readyState >= 1) go(); else vid.addEventListener("loadedmetadata", go, { once: true });
}

function renderCpWindow() {
  const w = cpWindow();
  if (!w) return;
  const m = document.getElementById("clipPickerModal");
  const frac = (x) => `${(x / w.span * 100).toFixed(2)}%`;
  const winLen = Math.min(w.need, w.span);
  m.querySelector("#cpWin").style.left = frac(w.offset);
  m.querySelector("#cpWin").style.width = frac(winLen);
  m.querySelector("#cpShadeL").style.width = frac(w.offset);
  m.querySelector("#cpShadeR").style.left = frac(w.offset + winLen);
  m.querySelector("#cpWinLen").textContent = `⟷ ${V.cp.slot.duration.toFixed(1)}s${V.cp.speed !== 1 ? ` ・ ${V.cp.speed}×` : ""}`;
  m.querySelector("#cpWinRange").textContent = `使用 ${fmtT(w.start)} – ${fmtT(w.start + winLen)}${w.offset > 0 ? ` ・ 起點 +${w.offset.toFixed(1)}s` : ""}`;
  m.querySelector("#cpShortWarn").textContent = w.short ? `片段只有 ${w.span.toFixed(1)} 秒，不夠 ${w.need.toFixed(1)} 秒：最後會停在最後一格。可選「剛好填滿」慢動作。` : "";
}

async function confirmClipPick() {
  const cp = V.cp;
  const w = cpWindow();
  if (!w) return;
  const body = { slot_id: cp.slot.slot_id, speed: cp.speed, audio: cp.audio, duck: cp.duck, transition: cp.transition };
  if (w.kind === "clip") Object.assign(body, { clip_id: w.item.clip_id, offset: w.offset });
  else Object.assign(body, { source: w.source, in: w.start, out: Math.min(w.rangeEnd, w.start + w.need), offset: 0 });
  try {
    const r = await postJSON("manifest/assign_clip", body);
    toast(`✓ 第 ${cp.slot.slot_id} 段改用影片片段${w.kind === "video" ? `（已存成片段 ${r.clip.clip_id}）` : ""}`);
    closeClipPicker();
    await loadManifest();
  } catch (e) { toast(e.message, true); }
}

// ═══════════════════════════════════════════════════════════════
// 4. 時間軸：片段卡、轉場、片段佔比
// ═══════════════════════════════════════════════════════════════

function onManifestLoaded(data) {
  V.manifest = data;
  const beatEl = document.getElementById("manifestBeatBadge");
  if (!beatEl) return;
  const nClip = (data.slots || []).filter((s) => s.media === "clip").length;
  const nShort = (data.slots || []).filter((s) => s.media === "clip" && s.short).length;
  if (!nClip) return;
  beatEl.insertAdjacentHTML("beforeend", ` <span class="beat-summary-pill">影片片段 ${nClip} 段 ・ 佔 ${Math.round((data.clip_ratio || 0) * 100)}%${nShort ? ` ・ <b style="color:var(--orange)">${nShort} 段太短</b>` : ""}</span>`);
}

function slotById(id) {
  return ((V.manifest && V.manifest.slots) || []).find((s) => s.slot_id === id);
}

function transitionSelectHtml(cur) {
  return `<select class="slot-trans" aria-label="進場轉場" title="這一段開始時的轉場">
    ${TRANSITIONS.map(([k, l]) => `<option value="${k}" ${k === (cur || "auto") ? "selected" : ""}>${k === "auto" ? "轉場：跟隨專案" : `轉場：${l}`}</option>`).join("")}
  </select>`;
}

function bindTransitionSelect(card, s) {
  const sel = card.querySelector(".slot-trans");
  if (!sel) return;
  sel.addEventListener("click", (e) => e.stopPropagation());
  sel.addEventListener("change", async () => {
    try { await postJSON("manifest/slot_options", { slot_id: s.slot_id, transition: sel.value }); s.transition = sel.value; toast(`第 ${s.slot_id} 段轉場已更新`); }
    catch (e) { toast(e.message, true); }
  });
}

// app.js 的 buildSlotCard 會在回傳前呼叫這裡
function decorateSlotCard(card, s) {
  if (s.is_fixed) return card;
  if (s.media === "clip") return buildClipSlotCard(s);
  const meta = card.querySelector(".meta");
  if (meta) { meta.insertAdjacentHTML("beforeend", transitionSelectHtml(s.transition)); bindTransitionSelect(card, s); }
  return card;
}

function buildClipSlotCard(s) {
  const card = document.createElement("div");
  const bad = s.clip_lost || s.short;
  card.className = `slot-card clip-slot ${bad ? "warn" : ""}`;
  const len = s.clip_len || 1;
  const winL = Math.min(100, (s.offset || 0) / len * 100);
  const winW = Math.min(100 - winL, (s.need || s.duration) / len * 100);
  const chips = [];
  if (s.short) chips.push(`<span class="clip-chip warn">太短 ${len.toFixed(1)}s</span>`);
  if ((s.speed || 1) !== 1) chips.push(`<span class="clip-chip">${s.speed}× 慢動作</span>`);
  chips.push(s.audio > 0 ? `<span class="clip-chip">原音 ${Math.round(s.audio * 100)}%</span>` : `<span class="clip-chip mute">靜音</span>`);
  card.innerHTML = `
    <div class="slot-thumb-box" style="position:relative;">
      <img loading="lazy" src="${s.clip_source ? vthumbUrl(s.clip_source, (s.clip_in || 0) + (s.offset || 0) + 0.3) : ""}" onerror="this.style.opacity=0.1" alt="" />
      <span class="clip-badge"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14"/></svg>片段</span>
      ${s.clip_lost ? '<span class="missing-label">片段已刪除</span>' : `<span class="clip-win"><span style="left:${winL.toFixed(1)}%;width:${Math.max(4, winW).toFixed(1)}%"></span></span>`}
    </div>
    <div class="choose-btn" aria-hidden="true">▶</div>
    <div class="meta">
      <div class="slot-sub" title="${esc(s.subtitle || "")}">${esc(s.subtitle || (s.is_gap ? "（間奏）" : ""))}</div>
      <div class="slot-info"><span>#${s.slot_id}</span><span>${esc(s.clip_source ? `${shortenFilename(s.clip_source)} ・ ${(s.clip_id || "").split("#c")[1] || ""}` : "")}</span></div>
      <div class="clip-chips">${chips.join("")}</div>
      <div class="clip-dur">${s.duration.toFixed(2)}s</div>
      ${transitionSelectHtml(s.transition)}
    </div>`;
  card.addEventListener("click", () => openClipPicker(s));
  bindTransitionSelect(card, s);
  if (s.short) card.title = "片段比這一段短：點開後可以選「剛好填滿」慢動作，或改選別的片段";
  return card;
}

// Picker（照片）標頭加上「改選影片片段」
function initClipEntryInPhotoPicker() {
  const ctrl = document.querySelector("#pickerModal .picker-controls");
  if (!ctrl || document.getElementById("pickerToClip")) return;
  ctrl.insertAdjacentHTML("afterbegin", `<button type="button" class="btn small" id="pickerToClip" title="這一段改用影片片段">改選影片片段 →</button>`);
  document.getElementById("pickerToClip").addEventListener("click", () => {
    const s = slotById(state.pickerSlotId);
    if (!s) return toast("請重新整理時間軸後再試", true);
    closePickerModal();
    openClipPicker(s);
  });
}

// ═══════════════════════════════════════════════════════════════
// 5. 匯出頁：轉場預設
// ═══════════════════════════════════════════════════════════════

function renderTransitionDefault(proj) {
  const box = document.getElementById("renderTransitionBox");
  if (!box) return;
  const cur = proj.transition_default === "cut" ? "cut" : "fade";
  box.innerHTML = `
    <div class="trans-default">
      <span class="pk-label">轉場預設</span>
      <div class="pk-chips">${chipsHtml([["fade", "淡入淡出"], ["cut", "硬切"]], cur, "td")}</div>
      <span class="hint" style="margin:0">套用在所有「跟隨專案」的段落；個別段落可在「編排時間軸」改。淡入淡出時，很短的段落仍會在拍點硬切。</span>
    </div>`;
  box.querySelectorAll("[data-td]").forEach((b) => b.addEventListener("click", async () => {
    try {
      state.proj = await api(`/api/projects/${state.projectId}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transition_default: b.dataset.td }),
      });
      renderTransitionDefault(state.proj);
      toast(`轉場預設改為「${b.dataset.td === "cut" ? "硬切" : "淡入淡出"}」`);
    } catch (e) { toast(e.message, true); }
  }));
}

document.addEventListener("DOMContentLoaded", initClipEntryInPhotoPicker);
