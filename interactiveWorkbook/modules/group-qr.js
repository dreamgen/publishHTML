// ──────────────────────────────────────────────────────────────────────────────
// 各桌小組 QR Code（列印用）
// ──────────────────────────────────────────────────────────────────────────────
// 每一組一張 QR，網址帶 ?c=代碼&g=組別ID。學員掃了直接進這門課的這一組，只要填姓名（見 entry.js）。
// 這一頁只讀課程資料、不寫資料庫；畫面掛在 body 上，列印時只印這一層。
import { E, notify } from './util.js';

const LAYOUTS = [
  { per: 1, label: '一頁 1 組（大張，立在桌上）' },
  { per: 2, label: '一頁 2 組（上下對半）' },
  { per: 4, label: '一頁 4 組' },
  { per: 6, label: '一頁 6 組（省紙）' },
];

let layoutPer = 1;
let overlay = null;

/** 這一組的加入網址：課程加入網址後面加上 &g=組別ID */
export function groupJoinURL(baseURL, gid) {
  return `${baseURL}&g=${encodeURIComponent(gid)}`;
}

function qrDataURL(value) {
  try {
    // eslint-disable-next-line no-undef
    return new QRious({ value, size: 600, level: 'M', background: 'white', foreground: 'black' }).toDataURL('image/png');
  } catch {
    return '';
  }
}

function cardHTML(course, code, baseURL, gid, g, qr) {
  const home = baseURL.replace(/\?c=.*$/, '');
  return `<article class="gq-card">
      <div class="gq-course">${E(course.name)}</div>
      <div class="gq-group">${E(g.name)}</div>
      <div class="gq-qr">${qr ? `<img src="${qr}" alt="${E(g.name)}的加入 QR Code">` : '<span>QR Code 產生失敗</span>'}</div>
      <div class="gq-how">手機相機掃描，填姓名就加入<b>${E(g.name)}</b></div>
      <div class="gq-fallback">沒辦法掃？打開 ${E(home)}<br>輸入代碼 <b>${E(code)}</b>，再選「${E(g.name)}」</div>
    </article>`;
}

function pagesHTML(course, code, baseURL, entries) {
  const cards = entries.map(([gid, g]) => cardHTML(course, code, baseURL, gid, g, qrDataURL(groupJoinURL(baseURL, gid))));
  const pages = [];
  for (let i = 0; i < cards.length; i += layoutPer) {
    pages.push(`<section class="gq-page gq-per-${layoutPer}">${cards.slice(i, i + layoutPer).join('')}</section>`);
  }
  return pages.join('');
}

export function closeGroupQRSheet() {
  if (!overlay) return;
  overlay.remove();
  overlay = null;
  document.body.classList.remove('gq-open');
}

/**
 * 打開列印頁。options：
 *   course   normalizeCourse() 之後的課程
 *   code     加入代碼
 *   baseURL  課程加入網址（joinURL(code)，含 ?c=）
 *   entries  [[gid, group], …]，照控制台的順序
 */
export function openGroupQRSheet({ course, code, baseURL, entries }) {
  if (!entries.length) { notify('還沒有任何小組，請先建立小組再列印。'); return; }
  closeGroupQRSheet();
  overlay = document.createElement('div');
  overlay.className = 'gq-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', '列印各組 QR Code');
  overlay.innerHTML = `<div class="gq-bar">
      <b>各組 QR Code・${entries.length} 組</b>
      <label for="gq-layout">版面</label>
      <select id="gq-layout">${LAYOUTS.map((l) => `<option value="${l.per}" ${l.per === layoutPer ? 'selected' : ''}>${E(l.label)}</option>`).join('')}</select>
      <span class="gq-spacer"></span>
      <button type="button" class="primary" id="gq-print">列印</button>
      <button type="button" id="gq-close">關閉</button>
    </div>
    <p class="gq-tip">學員掃自己那一桌的 QR，就直接進這門課的這一組，只要填姓名。改組名不影響 QR；刪除或合併掉的小組，舊 QR 會帶學員回到選小組畫面。</p>
    <div class="gq-sheet" id="gq-sheet">${pagesHTML(course, code, baseURL, entries)}</div>`;
  document.body.appendChild(overlay);
  document.body.classList.add('gq-open');
  overlay.querySelector('#gq-layout').onchange = (e) => {
    layoutPer = Number(e.target.value) || 1;
    overlay.querySelector('#gq-sheet').innerHTML = pagesHTML(course, code, baseURL, entries);
  };
  overlay.querySelector('#gq-print').onclick = () => window.print();
  overlay.querySelector('#gq-close').onclick = closeGroupQRSheet;
  overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeGroupQRSheet(); });
  overlay.querySelector('#gq-print').focus();
}
