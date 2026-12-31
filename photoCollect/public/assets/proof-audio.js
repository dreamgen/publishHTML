// 請人校對：從歌曲或影片取出要上傳的聲音（只在瀏覽器裡處理，影片畫面不會送出去）
//  1. 本來就是 MP3／M4A／WAV，而且不超過上限 → 原檔
//  2. MP4／MOV 影片 → 直接抽出聲音軌，重新包成 M4A（不重新壓縮，很快）
//  3. 其他，或抽出來還是太大 → 解碼後壓成 MP3
export const MAX_AUDIO = 20 * 1024 * 1024;
const MAX_DECODE = 600 * 1024 * 1024; // 解碼要把整個檔案放進記憶體
const RATE = 32000;
const KBPS = 64;
const LAME_DELAY = 1105; // MP3 編解碼固定的延遲（取樣數）；先從開頭扣掉，時間才對得準

const fourcc = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
function* boxes(v, from, to) {
  let o = from;
  while (o + 8 <= to) {
    let size = v.getUint32(o);
    let head = 8;
    if (size === 1) { size = Number(v.getBigUint64(o + 8)); head = 16; } else if (size === 0) size = to - o;
    if (size < head || o + size > to) return;
    yield { type: fourcc(v, o + 4), start: o, body: o + head, end: o + size };
    o += size;
  }
}
const box = (type, ...parts) => {
  const n = parts.reduce((s, p) => s + p.byteLength, 8);
  const out = new Uint8Array(n);
  new DataView(out.buffer).setUint32(0, n);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let o = 8;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
};

/** 抽出 MP4／MOV 的聲音軌，回 M4A 的 Blob；不是這種檔案、沒有聲音或格式特別時回 null */
export async function extractAudioTrack(file) {
  // 找最外層的 moov（可能在檔案最後面），只讀每個 box 的開頭
  let o = 0;
  let moov = null;
  let ftyp = null;
  for (let i = 0; o + 8 <= file.size && i < 10000; i++) {
    const h = new DataView(await file.slice(o, o + 16).arrayBuffer());
    let size = h.getUint32(0);
    const type = fourcc(h, 4);
    if (i === 0 && !['ftyp', 'wide', 'moov', 'mdat', 'free', 'skip'].includes(type)) return null;
    if (size === 1 && h.byteLength >= 16) size = Number(h.getBigUint64(8)); else if (size === 0) size = file.size - o;
    if (size < 8 || type === 'moof') return null;
    if (type === 'ftyp' && size < 4096) ftyp = new Uint8Array(await file.slice(o, o + size).arrayBuffer());
    if (type === 'moov') { if (size > 64 * 1024 * 1024) return null; moov = await file.slice(o, o + size).arrayBuffer(); }
    o += size;
  }
  if (!moov) return null;
  const v = new DataView(moov);
  const u8 = new Uint8Array(moov);
  const root = [...boxes(v, 0, moov.byteLength)][0];
  const kids = (b) => [...boxes(v, b.body, b.end)];
  const kid = (b, type) => b && kids(b).find((x) => x.type === type);
  const top = kids(root);
  if (top.some((b) => b.type === 'mvex')) return null; // 分段式 MP4
  const trak = top.find((b) => {
    if (b.type !== 'trak') return false;
    const hdlr = kid(kid(b, 'mdia'), 'hdlr');
    return hdlr && fourcc(v, hdlr.body + 8) === 'soun';
  });
  const stbl = kid(kid(kid(trak, 'mdia'), 'minf'), 'stbl');
  const stsd = kid(stbl, 'stsd');
  const stsc = kid(stbl, 'stsc');
  const stsz = kid(stbl, 'stsz');
  const stco = kid(stbl, 'stco') || kid(stbl, 'co64');
  const mvhd = top.find((b) => b.type === 'mvhd');
  if (!mvhd || !stsd || !stsc || !stsz || !stco || fourcc(v, stsd.body + 12) !== 'mp4a') return null;

  const fixed = v.getUint32(stsz.body + 4);
  const samples = v.getUint32(stsz.body + 8);
  const sizeOf = (i) => fixed || v.getUint32(stsz.body + 12 + i * 4);
  const chunks = v.getUint32(stco.body + 4);
  const offsetOf = (i) => (stco.type === 'co64' ? Number(v.getBigUint64(stco.body + 8 + i * 8)) : v.getUint32(stco.body + 8 + i * 4));
  const runs = v.getUint32(stsc.body + 4);
  const run = (i) => ({ first: v.getUint32(stsc.body + 8 + i * 12) - 1, per: v.getUint32(stsc.body + 12 + i * 12) });
  const parts = [];
  const at = new Uint32Array(chunks);
  let sample = 0;
  let total = 0;
  let last = null;
  for (let r = 0, c = 0; r < runs; r++) {
    const { per } = run(r);
    const stop = r + 1 < runs ? run(r + 1).first : chunks;
    for (; c < stop; c++) {
      let n = 0;
      for (let k = 0; k < per && sample < samples; k++) n += sizeOf(sample++);
      const from = offsetOf(c);
      if (from + n > file.size) return null; // 檔案不完整
      at[c] = total;
      total += n;
      if (last && last.to === from) last.to += n; else { last = { from, to: from + n }; parts.push(last); }
    }
  }
  if (!total) return null;

  // 重組 moov：只留這一軌，位置改成新的；其他內容（含剪輯起點 edts）原樣保留，時間不會跑掉
  const HOLDERS = new Set(['trak', 'mdia', 'minf', 'stbl']);
  const build = (base) => {
    const table = new Uint8Array(8 + chunks * 4);
    const t = new DataView(table.buffer);
    t.setUint32(4, chunks);
    for (let i = 0; i < chunks; i++) t.setUint32(8 + i * 4, base + at[i]);
    const copy = (b) => {
      if (b === stco || (b.start === stco.start)) return box('stco', table);
      if (HOLDERS.has(b.type)) return box(b.type, ...kids(b).filter((x) => x.type !== 'tref' && x.type !== 'udta').map(copy));
      return u8.slice(b.start, b.end);
    };
    return box('moov', u8.slice(mvhd.start, mvhd.end), copy(trak));
  };
  const enc = new TextEncoder();
  const qt = !ftyp || String.fromCharCode(...ftyp.subarray(8, 12)) === 'qt  ';
  const head = qt && ftyp ? ftyp : box('ftyp', enc.encode('M4A \0\0\0\0M4A mp42isom'));
  const size = build(0).byteLength;
  const mdat = new Uint8Array(8);
  new DataView(mdat.buffer).setUint32(0, total + 8);
  mdat.set(enc.encode('mdat'), 4);
  return new Blob([head, build(head.byteLength + size + 8), mdat, ...parts.map((p) => file.slice(p.from, p.to))], { type: 'audio/mp4' });
}

// 這個瀏覽器真的能播，長度也對，才採用
function plays(blob, dur) {
  return new Promise((ok) => {
    const a = document.createElement('audio');
    const url = URL.createObjectURL(blob);
    const done = (r) => { clearTimeout(timer); a.removeAttribute('src'); URL.revokeObjectURL(url); ok(r); };
    const timer = setTimeout(() => done(false), 8000);
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) && (!dur || Math.abs(a.duration - dur) < 2));
    a.onerror = () => done(false);
    a.src = url;
  });
}

let lameP = null;
function loadLame() {
  lameP ||= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = '/vendor/lame.js';
    s.onload = () => ok(window.lamejs);
    s.onerror = () => { lameP = null; no(new Error('lame')); };
    document.head.append(s);
  });
  return lameP;
}
async function toMp3(file, onProgress) {
  const [lame, buf] = await Promise.all([
    loadLame(),
    file.arrayBuffer().then((b) => new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, RATE).decodeAudioData(b)),
  ]);
  const chans = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i));
  const enc = new lame.Mp3Encoder(1, RATE, KBPS);
  const out = [];
  const N = 1152;
  let pause = performance.now();
  for (let i = LAME_DELAY; i < buf.length; i += N) {
    const pcm = new Int16Array(Math.min(N, buf.length - i));
    for (let k = 0; k < pcm.length; k++) {
      let x = 0;
      for (const c of chans) x += c[i + k];
      x /= chans.length;
      pcm[k] = Math.max(-1, Math.min(1, x)) * 32767;
    }
    const d = enc.encodeBuffer(pcm);
    if (d.length) out.push(new Uint8Array(d));
    if (performance.now() - pause > 50) { // 讓畫面有機會更新
      onProgress(i / buf.length);
      await new Promise((r) => setTimeout(r));
      pause = performance.now();
    }
  }
  const tail = enc.flush();
  if (tail.length) out.push(new Uint8Array(tail));
  return new Blob(out, { type: 'audio/mpeg' });
}

/** 回要上傳的 Blob；做不到時丟出可以直接顯示的說明 */
export async function prepareAudio(file, { video = false, duration = 0, onProgress = () => {} } = {}) {
  const name = file.name || '';
  const plain = /\.(mp3|m4a|aac|wav)$/i.test(name) || /^audio\/(mpeg|mp4|x-m4a|aac|wav|x-wav)$/.test(file.type);
  if (plain && !video && !/^video\//.test(file.type) && file.size <= MAX_AUDIO) return file;
  const track = await extractAudioTrack(file).catch(() => null);
  if (track && track.size <= MAX_AUDIO && await plays(track, duration)) return track;
  if (duration * KBPS * 125 > MAX_AUDIO) throw new Error('聲音太長，請先剪成 40 分鐘以內再試。');
  const src = track && track.size < file.size ? track : file;
  if (src.size > MAX_DECODE) throw new Error('檔案太大，這個瀏覽器處理不了。請先轉成 MP3 或 M4A，再放進來一次。');
  let mp3;
  try { mp3 = await toMp3(src, onProgress); } catch {
    throw new Error('取不出這個檔案的聲音。請先轉成 MP3 或 M4A，再放進來一次。');
  }
  if (mp3.size > MAX_AUDIO) throw new Error('聲音太長，請先剪成 40 分鐘以內再試。');
  return mp3;
}
