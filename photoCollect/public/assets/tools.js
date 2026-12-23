// 影音工具箱：複製提示詞、分享文字與 QR Code
import { alignPrompt, burnPrompt } from './tools-prompts.js';

const $ = (id) => document.getElementById(id);
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
}
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('無法自動複製，請換一個瀏覽器再試'); }
}

const url = `${location.origin}/tools/`;
const text = `影音工具箱
・收活動照片：掃 QR Code 就能上傳
・歌曲上字幕：網頁直接做，不用安裝
・照片回顧 MV：安裝在電腦上使用
${url}`;
$('share-text').textContent = text;
$('copy-share').addEventListener('click', () => copy(text, '已複製，可以貼到 LINE'));
$('copy-align').addEventListener('click', () => copy(alignPrompt(), '已複製，請貼給你的 AI'));
$('copy-burn').addEventListener('click', () => copy(burnPrompt(), '已複製，請貼給你的 AI'));

const qr = window.qrcode(0, 'M');
qr.addData(url);
qr.make();
$('qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true, title: '影音工具箱 QR Code', alt: url });
