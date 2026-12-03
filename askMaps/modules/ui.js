import { FAVORITE_CATEGORIES, QUICK_PROMPTS, TRAVEL_MODES } from './config.js';
import {
  buildMapsAttributionHtml,
  escapeHtml,
  isValidCoord,
  renderSafeMarkdown,
  sanitizeUrl,
} from './parser.js';
import { formatDistance, formatDuration, haversineKm } from './places.js';
import { buildGoogleMapsNavUrl } from './routing.js';

function openStatusBadge(status) {
  if (status === 'open') return '<span class="status-pill is-open">營業中</span>';
  if (status === 'closed') return '<span class="status-pill is-closed">休息中</span>';
  return '';
}

function groundingBadgeLabel(mode) {
  if (mode === 'maps+search') return 'Google Maps + 搜尋';
  if (mode === 'maps') return 'Google Maps';
  if (mode === 'search') return 'Google 搜尋';
  if (mode === 'places_sdk') return 'Google Places 即時搜尋';
  if (mode === 'demo') return '範例預覽';
  if (mode === 'none') return 'Gemini 知識回覆';
  return 'Gemini 回覆';
}

function renderMiniPlaceCard(place, indexNumber, { isFav, isInRoute, isSelected }) {
  const safeUrl = sanitizeUrl(place.mapsUrl) || '#';
  const cls = ['mini-place-card', isSelected ? 'is-selected' : ''].filter(Boolean).join(' ');
  return `
    <article class="${cls}" data-place-id="${escapeHtml(place.id)}">
      <div class="mini-place-head">
        <button type="button" class="mini-place-title-btn" data-action="focus-place" data-place-id="${escapeHtml(
          place.id
        )}">
          <span class="pin-badge ${isInRoute ? 'is-route' : ''}">${indexNumber}</span>
          <span class="mini-place-name">${escapeHtml(place.name)}</span>
        </button>
        <button type="button" class="icon-btn-sm ${isFav ? 'is-active' : ''}" data-action="toggle-fav" data-place-id="${escapeHtml(
    place.id
  )}" title="${isFav ? '取消收藏' : '加入收藏'}" aria-label="收藏">
          ${isFav ? '★' : '☆'}
        </button>
      </div>
      <div class="mini-place-meta">
        ${place.rating ? `<span class="rating-chip">★ ${escapeHtml(place.rating)}</span>` : ''}
        ${place.reviewCount ? `<span class="muted">(${escapeHtml(place.reviewCount)})</span>` : ''}
        ${openStatusBadge(place.openStatus)}
        ${place.priceLevel ? `<span class="muted">${escapeHtml(place.priceLevel)}</span>` : ''}
      </div>
      ${place.highlights ? `<p class="mini-place-desc">${escapeHtml(place.highlights)}</p>` : ''}
      <div class="mini-place-actions">
        <button type="button" class="chip-btn" data-action="focus-place" data-place-id="${escapeHtml(
          place.id
        )}">📍 地圖</button>
        <button type="button" class="chip-btn ${isInRoute ? 'is-active' : ''}" data-action="toggle-route" data-place-id="${escapeHtml(
    place.id
  )}">${isInRoute ? '✓ 已在路線' : '＋ 路線'}</button>
        <a class="chip-btn" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Maps ↗</a>
      </div>
    </article>
  `;
}

export function renderChatPanel({ thread, settings, favorites, isStreaming, selectedPlaceId }) {
  const favSet = new Set([
    ...(favorites || []).map((f) => f.id),
    ...(favorites || []).map((f) => f.placeId).filter(Boolean),
  ]);
  const routeSet = new Set(thread?.routeStops || []);
  const placeIndexMap = new Map((thread?.places || []).map((p, idx) => [p.id, idx + 1]));

  const messages = thread?.messages || [];

  if (!messages.length) {
    const hasKey = Boolean(String(settings?.geminiApiKey || '').trim());
    const chips = QUICK_PROMPTS.map(
      (q) =>
        `<button type="button" class="quick-chip" data-action="quick-prompt" data-prompt="${escapeHtml(
          q
        )}">${escapeHtml(q)}</button>`
    ).join('');

    return `
      <div class="welcome-card">
        <div class="welcome-badge">🇹🇼 台灣專用對話式地圖助手</div>
        <h2>用「問的」找好店、比評論、排順路</h2>
        <p class="welcome-desc">
          不用反覆切換篩選器！直接像聊天一樣連續追問，例如先找「安靜有插座咖啡廳」，再接「附近素食晚餐與停車資訊」，系統會即時在地圖標號並整理比較卡片。
        </p>
        <div class="welcome-cta-row">
          ${
            hasKey
              ? '<span class="ready-pill">✓ Gemini API Key 已就緒，直接在下方輸入或按麥克風開聊</span>'
              : `<button type="button" class="btn btn-primary" data-action="open-settings">🔑 設定 Gemini API Key</button>`
          }
          <button type="button" class="btn btn-soft" data-action="load-demo">✨ 先體驗範例對話（免金鑰預覽）</button>
        </div>
        <div class="welcome-section-label">試試這樣問：</div>
        <div class="quick-chips-wrap">${chips}</div>
        <p class="privacy-note">
          🔒 隱私說明：您的 API Key、對話紀錄與收藏僅儲存在此裝置瀏覽器本機，不會上傳至任何第三方中介伺服器。
        </p>
      </div>
    `;
  }

  return messages
    .map((msg, mIdx) => {
      if (msg.role === 'user') {
        return `
          <div class="msg-row is-user">
            <div class="msg-bubble is-user">${escapeHtml(msg.text)}</div>
          </div>
        `;
      }

      const isLastMsg = mIdx === messages.length - 1;
      const bodyHtml = msg.markdown
        ? renderSafeMarkdown(msg.markdown)
        : msg.isStreaming
        ? '<p class="muted">思考與查證中…</p>'
        : '';

      const statusHtml = msg.statusText
        ? `<div class="live-status-pill"><span class="spinner-dot"></span>${escapeHtml(msg.statusText)}</div>`
        : '';

      const structuringHtml = msg.isStructuringJson
        ? '<div class="structuring-pill">正在整理地點比較卡片與座標…</div>'
        : '';

      const miniCards =
        Array.isArray(msg.places) && msg.places.length
          ? `<div class="mini-places-strip">${msg.places
              .map((p, idx) =>
                renderMiniPlaceCard(p, placeIndexMap.get(p.id) || idx + 1, {
                  isFav: favSet.has(p.id) || (p.placeId && favSet.has(p.placeId)),
                  isInRoute: routeSet.has(p.id),
                  isSelected: p.id === selectedPlaceId,
                })
              )
              .join('')}</div>`
          : '';

      const attributionHtml = buildMapsAttributionHtml(msg.mapsSources, msg.webSources);

      const followUpsHtml =
        isLastMsg && !isStreaming && Array.isArray(msg.followUps) && msg.followUps.length
          ? `<div class="followups-wrap">
              ${msg.followUps
                .map(
                  (f) =>
                    `<button type="button" class="followup-chip" data-action="follow-up" data-prompt="${escapeHtml(
                      f
                    )}">↳ ${escapeHtml(f)}</button>`
                )
                .join('')}
            </div>`
          : '';

      return `
        <div class="msg-row is-assistant" data-msg-id="${escapeHtml(msg.id)}">
          <div class="msg-bubble is-assistant">
            ${statusHtml}
            <div class="msg-markdown">${bodyHtml}</div>
            ${structuringHtml}
            ${miniCards}
            ${attributionHtml}
            <div class="msg-footer">
              <span class="grounding-pill">${
                msg.usedModel ? `${escapeHtml(msg.usedModel)} · ` : ''
              }${escapeHtml(groundingBadgeLabel(msg.groundingMode))}</span>
              <div class="msg-footer-actions">
                ${
                  msg.isError && !msg.isStreaming
                    ? `<button type="button" class="msg-action-btn is-retry" data-action="retry-msg" data-msg-id="${escapeHtml(
                        msg.id
                      )}">🔄 重新嘗試</button>
                      <button type="button" class="msg-action-btn" data-action="open-settings">⚙️ 切換模型</button>`
                    : !msg.isStreaming
                    ? `<button type="button" class="msg-action-btn" data-action="speak-msg" data-msg-id="${escapeHtml(
                        msg.id
                      )}" title="語音朗讀此回覆">🔊 朗讀</button>`
                    : ''
                }
              </div>
            </div>
            ${followUpsHtml}
          </div>
        </div>
      `;
    })
    .join('');
}

export function renderComparePanel({
  thread,
  favorites,
  compareFilterTag,
  compareSort,
  compareIds,
  compareTableOpen,
  selectedPlaceId,
  center,
}) {
  const places = Array.isArray(thread?.places) ? thread.places : [];
  if (!places.length) {
    return `
      <div class="empty-state">
        <div class="empty-icon">📊</div>
        <h3>尚無可比較的地點</h3>
        <p>請先在「對話」分頁詢問地點，系統會自動把推薦店家的評分、營業時間、優缺點與停車資訊整理成比較卡片。</p>
        <button type="button" class="btn btn-soft" data-action="switch-tab" data-tab="chat">回到對話</button>
      </div>
    `;
  }

  // Collect top tags
  const tagCounts = new Map();
  for (const p of places) {
    for (const t of p.tags || []) {
      tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    }
  }
  const topTags = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([t]) => t);

  const filterChips = [
    { id: 'all', label: `全部 (${places.length})` },
    { id: 'open', label: '營業中' },
    { id: 'high-rated', label: '評分 ≥ 4.3' },
    ...topTags.map((t) => ({ id: `tag:${t}`, label: t })),
  ];

  // Apply filter
  let filtered = places.map((p, idx) => ({
    ...p,
    _orderIdx: idx + 1,
    _distKm: haversineKm(center, p),
  }));

  if (compareFilterTag === 'open') {
    filtered = filtered.filter((p) => p.openStatus === 'open');
  } else if (compareFilterTag === 'high-rated') {
    filtered = filtered.filter((p) => (p.rating || 0) >= 4.3);
  } else if (compareFilterTag?.startsWith('tag:')) {
    const targetTag = compareFilterTag.slice(4);
    filtered = filtered.filter((p) => (p.tags || []).includes(targetTag));
  }

  // Apply sort
  if (compareSort === 'rating') {
    filtered.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  } else if (compareSort === 'distance') {
    filtered.sort((a, b) => (a._distKm ?? 9999) - (b._distKm ?? 9999));
  }

  const favSet = new Set([
    ...(favorites || []).map((f) => f.id),
    ...(favorites || []).map((f) => f.placeId).filter(Boolean),
  ]);
  const routeSet = new Set(thread?.routeStops || []);
  const compareSet = new Set(compareIds || []);

  // Determine places to show in comparison matrix
  const matrixPlaces = compareIds?.length
    ? places.filter((p) => compareSet.has(p.id))
    : filtered.slice(0, 3);

  const tableHtml =
    compareTableOpen && matrixPlaces.length >= 2
      ? `
        <div class="compare-table-card">
          <div class="compare-table-head">
            <strong>並排比較表（${matrixPlaces.length} 間）</strong>
            <div class="compare-table-actions">
              <button type="button" class="btn btn-xs btn-primary" data-action="ai-pick-compare">✨ 請 AI 幫我挑最適合的</button>
              <button type="button" class="btn btn-xs btn-soft" data-action="toggle-compare-table">收合表格</button>
            </div>
          </div>
          <div class="compare-table-scroll">
            <table class="compare-table">
              <thead>
                <tr>
                  <th>比較項目</th>
                  ${matrixPlaces
                    .map((p) => `<th>${escapeHtml(p.name)}</th>`)
                    .join('')}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>評分／評論</td>
                  ${matrixPlaces
                    .map(
                      (p) =>
                        `<td>${p.rating ? `★ ${escapeHtml(p.rating)}` : '—'}${
                          p.reviewCount ? ` (${escapeHtml(p.reviewCount)})` : ''
                        }</td>`
                    )
                    .join('')}
                </tr>
                <tr>
                  <td>價位</td>
                  ${matrixPlaces.map((p) => `<td>${escapeHtml(p.priceLevel || '—')}</td>`).join('')}
                </tr>
                <tr>
                  <td>營業時段</td>
                  ${matrixPlaces
                    .map(
                      (p) =>
                        `<td>${openStatusBadge(p.openStatus)} ${escapeHtml(p.hoursSummary || '未提供')}</td>`
                    )
                    .join('')}
                </tr>
                <tr>
                  <td>距離</td>
                  ${matrixPlaces
                    .map((p) => {
                      const km = haversineKm(center, p);
                      return `<td>${km !== null ? formatDistance(km * 1000) : '—'}</td>`;
                    })
                    .join('')}
                </tr>
                <tr>
                  <td>亮點</td>
                  ${matrixPlaces.map((p) => `<td>${escapeHtml(p.highlights || '—')}</td>`).join('')}
                </tr>
                <tr>
                  <td>好評重點</td>
                  ${matrixPlaces
                    .map((p) => `<td>${escapeHtml((p.reviewPros || []).join('、') || '—')}</td>`)
                    .join('')}
                </tr>
                <tr>
                  <td>注意事項</td>
                  ${matrixPlaces
                    .map((p) => `<td>${escapeHtml((p.reviewCons || []).join('、') || '—')}</td>`)
                    .join('')}
                </tr>
                <tr>
                  <td>停車／交通</td>
                  ${matrixPlaces.map((p) => `<td>${escapeHtml(p.parkingTip || '—')}</td>`).join('')}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      `
      : '';

  const cardsHtml = filtered.length
    ? filtered
        .map((p) => {
          const isFav = favSet.has(p.id) || (p.placeId && favSet.has(p.placeId));
          const isInRoute = routeSet.has(p.id);
          const isCompared = compareSet.has(p.id);
          const isSelected = p.id === selectedPlaceId;
          const safeUrl = sanitizeUrl(p.mapsUrl) || '#';
          const distText = p._distKm !== null ? `距目前參考點 ${formatDistance(p._distKm * 1000)}` : '';

          return `
            <article class="place-detail-card ${isSelected ? 'is-selected' : ''}" data-place-id="${escapeHtml(
            p.id
          )}">
              ${
                p.photoUrl
                  ? `<img class="place-photo" src="${escapeHtml(p.photoUrl)}" alt="${escapeHtml(
                      p.name
                    )}" loading="lazy">`
                  : ''
              }
              <div class="place-card-top">
                <button type="button" class="place-title-btn" data-action="focus-place" data-place-id="${escapeHtml(
                  p.id
                )}">
                  <span class="pin-badge ${isInRoute ? 'is-route' : ''}">${p._orderIdx}</span>
                  <div>
                    <div class="place-name">${escapeHtml(p.name)}</div>
                    <div class="place-category">${escapeHtml(p.category)}${
            distText ? ` · ${escapeHtml(distText)}` : ''
          }</div>
                  </div>
                </button>
                <label class="compare-check-label" title="勾選納入並排比較">
                  <input type="checkbox" data-action="toggle-compare" data-place-id="${escapeHtml(p.id)}" ${
            isCompared ? 'checked' : ''
          }>
                  <span>比較</span>
                </label>
              </div>

              <div class="place-stats-row">
                ${p.rating ? `<span class="rating-chip">★ ${escapeHtml(p.rating)}</span>` : ''}
                ${p.reviewCount ? `<span class="muted">${escapeHtml(p.reviewCount)} 則評論</span>` : ''}
                ${openStatusBadge(p.openStatus)}
                ${p.priceLevel ? `<span class="price-pill">${escapeHtml(p.priceLevel)}</span>` : ''}
              </div>

              ${p.address ? `<div class="place-info-line">📍 ${escapeHtml(p.address)}</div>` : ''}
              ${p.hoursSummary ? `<div class="place-info-line">🕒 ${escapeHtml(p.hoursSummary)}</div>` : ''}
              ${p.phone ? `<div class="place-info-line">📞 ${escapeHtml(p.phone)}</div>` : ''}

              ${
                p.tags?.length
                  ? `<div class="place-tags">${p.tags
                      .map((t) => `<span class="tag-pill">${escapeHtml(t)}</span>`)
                      .join('')}</div>`
                  : ''
              }

              ${p.highlights ? `<p class="place-highlights">${escapeHtml(p.highlights)}</p>` : ''}

              ${
                p.reviewPros?.length || p.reviewCons?.length
                  ? `<div class="review-summary-box">
                      ${
                        p.reviewPros?.length
                          ? `<div class="review-pro">👍 <strong>好評重點：</strong>${escapeHtml(
                              p.reviewPros.join('・')
                            )}</div>`
                          : ''
                      }
                      ${
                        p.reviewCons?.length
                          ? `<div class="review-con">⚠️ <strong>提醒注意：</strong>${escapeHtml(
                              p.reviewCons.join('・')
                            )}</div>`
                          : ''
                      }
                    </div>`
                  : ''
              }

              ${p.parkingTip ? `<div class="parking-tip">🅿️ ${escapeHtml(p.parkingTip)}</div>` : ''}

              ${
                p.reviewSnippets?.length
                  ? `<div class="snippet-links">
                      ${p.reviewSnippets
                        .slice(0, 2)
                        .map(
                          (s) =>
                            `<a href="${escapeHtml(
                              sanitizeUrl(s.url) || safeUrl
                            )}" target="_blank" rel="noopener noreferrer">💬 ${escapeHtml(
                              s.title || '查看評論來源'
                            )} ↗</a>`
                        )
                        .join('')}
                    </div>`
                  : ''
              }

              <div class="place-card-actions">
                <button type="button" class="btn btn-xs ${isInRoute ? 'btn-primary' : 'btn-soft'}" data-action="toggle-route" data-place-id="${escapeHtml(
            p.id
          )}">${isInRoute ? '✓ 已在路線' : '＋ 加入路線'}</button>
                <button type="button" class="btn btn-xs ${isFav ? 'btn-amber' : 'btn-soft'}" data-action="toggle-fav" data-place-id="${escapeHtml(
            p.id
          )}">${isFav ? '★ 已收藏' : '☆ 收藏'}</button>
                <button type="button" class="btn btn-xs btn-soft" data-action="ask-about-place" data-place-id="${escapeHtml(
                  p.id
                )}">💬 追問這間</button>
                <a class="btn btn-xs btn-soft" href="${escapeHtml(
                  safeUrl
                )}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a>
              </div>
            </article>
          `;
        })
        .join('')
    : '<div class="empty-inline">沒有符合此條件的地點，請嘗試切換上方篩選標籤。</div>';

  return `
    <div class="compare-toolbar">
      <div class="filter-chips-row">
        ${filterChips
          .map(
            (c) =>
              `<button type="button" class="filter-chip ${
                compareFilterTag === c.id ? 'is-active' : ''
              }" data-action="set-compare-filter" data-filter="${escapeHtml(c.id)}">${escapeHtml(
                c.label
              )}</button>`
          )
          .join('')}
      </div>
      <div class="compare-controls-row">
        <select id="compareSortSelect" class="compact-select" aria-label="排序方式">
          <option value="recommended" ${compareSort === 'recommended' ? 'selected' : ''}>AI 推薦順序</option>
          <option value="rating" ${compareSort === 'rating' ? 'selected' : ''}>評分最高</option>
          <option value="distance" ${compareSort === 'distance' ? 'selected' : ''}>離目前位置最近</option>
        </select>
        <button type="button" class="btn btn-xs ${compareTableOpen ? 'btn-primary' : 'btn-soft'}" data-action="toggle-compare-table">
          ${compareTableOpen ? '隱藏並排比較表' : `📊 並排比較表${compareIds?.length ? ` (${compareIds.length})` : ''}`}
        </button>
      </div>
    </div>
    ${tableHtml}
    <div class="places-cards-list">${cardsHtml}</div>
  `;
}

export function renderRoutePanel({ thread, routeStopsResolved, routeResult, routeLoading }) {
  const travelMode = thread?.travelMode || 'driving';
  const stops = routeStopsResolved || [];

  const modeTabs = TRAVEL_MODES.map(
    (m) => `
      <button type="button" class="mode-pill ${travelMode === m.id ? 'is-active' : ''}" data-action="set-travel-mode" data-mode="${escapeHtml(
      m.id
    )}">
        <span>${m.icon}</span>
        <span>${escapeHtml(m.label)}</span>
      </button>
    `
  ).join('');

  if (!stops.length) {
    return `
      <div class="route-modes-bar">${modeTabs}</div>
      <div class="empty-state">
        <div class="empty-icon">🗺️</div>
        <h3>尚未加入路線停靠點</h3>
        <p>在對話或「地點比較」頁點擊「＋ 加入路線」，或直接請 AI 幫您規劃多站順路行程。</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-soft" data-action="add-origin-gps">📍 先加入目前位置為起點</button>
          <button type="button" class="btn btn-soft" data-action="switch-tab" data-tab="compare">去挑選地點</button>
        </div>
      </div>
    `;
  }

  const navUrl = buildGoogleMapsNavUrl(stops, travelMode);
  const engineLabel =
    routeResult?.engine === 'google'
      ? 'Google Routes 引擎'
      : routeResult?.engine === 'osrm'
      ? 'OSRM 免費路網'
      : '距離預估模式';

  const summaryHtml = routeLoading
    ? '<div class="route-summary-card"><span class="spinner-dot"></span> 正在計算實際道路與時間…</div>'
    : routeResult
    ? `
      <div class="route-summary-card">
        <div class="route-summary-main">
          <div>
            <div class="route-total-time">總計約 ${escapeHtml(formatDuration(routeResult.durationSeconds))}</div>
            <div class="route-total-dist">總距離 ${escapeHtml(formatDistance(routeResult.distanceMeters))} ・ ${
        stops.length
      } 個停靠點</div>
          </div>
          <span class="engine-badge-sm">${escapeHtml(engineLabel)}</span>
        </div>
        ${routeResult.note ? `<div class="route-note">${escapeHtml(routeResult.note)}</div>` : ''}
      </div>
    `
    : `<div class="route-summary-card muted">再加入至少 1 個具備座標的地點即可計算路線。</div>`;

  const stopsHtml = stops
    .map((stop, idx) => {
      const leg = routeResult?.legs?.[idx];
      const transitBadges = (leg?.transitSteps || [])
        .map(
          (ts) =>
            `<span class="transit-badge">🚇 ${escapeHtml(ts.lineName)}${
              ts.stopCount ? ` (${ts.stopCount}站)` : ''
            }</span>`
        )
        .join('');

      return `
        <div class="route-stop-item">
          <div class="route-stop-main">
            <span class="pin-badge is-route">${idx + 1}</span>
            <div class="route-stop-info">
              <div class="route-stop-name">${escapeHtml(stop.name)}</div>
              <div class="route-stop-addr">${escapeHtml(
                stop.address || (isValidCoord(stop.lat, stop.lng) ? '已定位座標' : '尚無座標')
              )}</div>
            </div>
          </div>
          <div class="route-stop-btns">
            <button type="button" class="icon-btn-sm" data-action="move-stop" data-idx="${idx}" data-dir="-1" ${
        idx === 0 ? 'disabled' : ''
      } title="上移">↑</button>
            <button type="button" class="icon-btn-sm" data-action="move-stop" data-idx="${idx}" data-dir="1" ${
        idx === stops.length - 1 ? 'disabled' : ''
      } title="下移">↓</button>
            <button type="button" class="icon-btn-sm" data-action="remove-stop" data-idx="${idx}" title="移除">✕</button>
          </div>
        </div>
        ${
          leg
            ? `<div class="route-leg-connector">
                <span>↓ ${escapeHtml(formatDistance(leg.distanceMeters))}・約 ${escapeHtml(
                formatDuration(leg.durationSeconds)
              )}</span>
                ${transitBadges ? `<div class="transit-badges">${transitBadges}</div>` : ''}
              </div>`
            : ''
        }
      `;
    })
    .join('');

  return `
    <div class="route-modes-bar">${modeTabs}</div>
    <div class="route-tools-row">
      <button type="button" class="btn btn-xs btn-soft" data-action="add-origin-gps">📍 目前位置設為起點</button>
      <button type="button" class="btn btn-xs btn-soft" data-action="optimize-route" ${
        stops.length < 3 ? 'disabled' : ''
      }>✨ 最佳化順路排序</button>
      <button type="button" class="btn btn-xs btn-soft" data-action="clear-route">清空</button>
    </div>
    ${summaryHtml}
    <div class="route-stops-list">${stopsHtml}</div>
    <div class="route-cta-bar">
      <a class="btn btn-primary route-nav-cta" href="${escapeHtml(
        navUrl
      )}" target="_blank" rel="noopener noreferrer">🧭 在 Google Maps 開啟導航 ↗</a>
      <button type="button" class="btn btn-soft" data-action="copy-route">📋 複製路線</button>
      <button type="button" class="btn btn-soft" data-action="share-route">📤 分享給親友</button>
    </div>
    ${
      stops.length >= 2
        ? `<button type="button" class="btn btn-outline along-route-btn" data-action="along-route-ask">🛣️ 請 AI 找「${escapeHtml(
            stops[0].name
          )} → ${escapeHtml(stops[stops.length - 1].name)}」沿途順路美食／休息點</button>`
        : ''
    }
  `;
}

export function renderFavoritesPanel({ favorites, favCategory, favSearch, showFavsOnMap }) {
  const all = Array.isArray(favorites) ? favorites : [];
  const cats = ['全部', ...FAVORITE_CATEGORIES];

  const q = String(favSearch || '').trim().toLowerCase();
  const filtered = all.filter((f) => {
    if (favCategory !== '全部' && (f.savedCategory || '其他') !== favCategory) return false;
    if (!q) return true;
    return [f.name, f.address, f.note, ...(f.tags || [])].join(' ').toLowerCase().includes(q);
  });

  const headerHtml = `
    <div class="fav-toolbar">
      <div class="fav-search-row">
        <input type="search" id="favSearchInput" class="compact-input" placeholder="搜尋收藏店名、地址或備註…" value="${escapeHtml(
          favSearch || ''
        )}">
        <button type="button" class="btn btn-xs ${showFavsOnMap ? 'btn-primary' : 'btn-soft'}" data-action="toggle-show-favs-map">
          ${showFavsOnMap ? '📍 已顯示於地圖' : '🗺️ 在地圖顯示收藏'}
        </button>
      </div>
      <div class="filter-chips-row">
        ${cats
          .map(
            (c) =>
              `<button type="button" class="filter-chip ${
                favCategory === c ? 'is-active' : ''
              }" data-action="set-fav-category" data-category="${escapeHtml(c)}">${escapeHtml(c)}</button>`
          )
          .join('')}
      </div>
    </div>
  `;

  if (!all.length) {
    return (
      headerHtml +
      `<div class="empty-state">
        <div class="empty-icon">⭐</div>
        <h3>還沒有收藏地點</h3>
        <p>找到喜歡的店家或景點時點擊「☆ 收藏」，就能集中管理分類與個人筆記，並隨時匯出備份。</p>
      </div>`
    );
  }

  if (!filtered.length) {
    return headerHtml + '<div class="empty-inline">沒有符合條件的收藏項目。</div>';
  }

  const cards = filtered
    .map((f) => {
      const safeUrl = sanitizeUrl(f.mapsUrl) || '#';
      const catOptions = FAVORITE_CATEGORIES.map(
        (c) =>
          `<option value="${escapeHtml(c)}" ${(f.savedCategory || '其他') === c ? 'selected' : ''}>${escapeHtml(
            c
          )}</option>`
      ).join('');

      return `
        <article class="fav-card" data-fav-id="${escapeHtml(f.id)}">
          <div class="fav-card-head">
            <div>
              <div class="place-name">${escapeHtml(f.name)}</div>
              <div class="place-category">${escapeHtml(f.address || f.category || '')}</div>
            </div>
            <select class="compact-select" data-action="fav-category-change" data-fav-id="${escapeHtml(
              f.id
            )}" aria-label="收藏分類">
              ${catOptions}
            </select>
          </div>
          <div class="place-stats-row">
            ${f.rating ? `<span class="rating-chip">★ ${escapeHtml(f.rating)}</span>` : ''}
            ${f.parkingTip ? `<span class="muted">🅿️ ${escapeHtml(f.parkingTip)}</span>` : ''}
          </div>
          <input type="text" class="fav-note-input" data-action="fav-note-change" data-fav-id="${escapeHtml(
            f.id
          )}" placeholder="新增個人備註（例如：二樓靠窗安靜、必點肉桂捲）…" value="${escapeHtml(f.note || '')}">
          <div class="place-card-actions">
            <button type="button" class="btn btn-xs btn-soft" data-action="focus-fav" data-fav-id="${escapeHtml(
              f.id
            )}">📍 定位</button>
            <button type="button" class="btn btn-xs btn-soft" data-action="add-fav-route" data-fav-id="${escapeHtml(
              f.id
            )}">＋ 路線</button>
            <button type="button" class="btn btn-xs btn-soft" data-action="ask-about-fav" data-fav-id="${escapeHtml(
              f.id
            )}">💬 問附近</button>
            <a class="btn btn-xs btn-soft" href="${escapeHtml(
              safeUrl
            )}" target="_blank" rel="noopener noreferrer">Maps ↗</a>
            <button type="button" class="btn btn-xs btn-danger-soft" data-action="remove-fav" data-fav-id="${escapeHtml(
              f.id
            )}">移除</button>
          </div>
        </article>
      `;
    })
    .join('');

  return `${headerHtml}<div class="places-cards-list">${cards}</div>`;
}

export function renderThreadsList({ threads, activeThreadId }) {
  const list = Array.isArray(threads) ? threads : [];
  if (!list.length) {
    return '<div class="empty-inline">尚無對話紀錄</div>';
  }
  return list
    .map((t) => {
      const isActive = t.id === activeThreadId;
      const dt = new Date(t.updatedAt || Date.now()).toLocaleString('zh-TW', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      return `
        <div class="thread-item ${isActive ? 'is-active' : ''}" data-thread-id="${escapeHtml(t.id)}">
          <button type="button" class="thread-select-btn" data-action="select-thread" data-thread-id="${escapeHtml(
            t.id
          )}">
            <div class="thread-title">${escapeHtml(t.title || '未命名對話')}</div>
            <div class="thread-meta">${dt} ・ ${(t.messages || []).length} 則訊息 ・ ${
        (t.places || []).length
      } 地點</div>
          </button>
          <button type="button" class="icon-btn-sm" data-action="delete-thread" data-thread-id="${escapeHtml(
            t.id
          )}" title="刪除對話" aria-label="刪除對話">🗑️</button>
        </div>
      `;
    })
    .join('');
}
