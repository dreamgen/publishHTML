// 字幕工具純邏輯（public/assets/subtitle-core.js），不需要 wrangler
import { ok, eq, runStandalone } from './helpers.mjs';
import * as S from '../public/assets/subtitle-core.js';

const L = (text, start = null, end = null) => ({ text, start, end });

export async function subtitleTests() {
  console.log('[字幕工具：解析]');
  eq(S.parseLyrics('\uFEFF[主歌]\r\n 第一句 \r\n\r\n（間奏）\n(solo)\n第二句（重複）').map((l) => l.text), ['第一句', '第二句（重複）'], '歌詞略過標記與空行，保留句中的括號');
  const sc = S.parseScript('[主歌]\n甲\n乙\n\n[副歌]\n丙\n(間奏)\n丁\n\n[副歌]\n戊');
  eq([sc.sections.map((x) => x.name), sc.script.map((x) => x.sec)], [['主歌', '副歌', '第 3 段', '副歌 2'], [0, 0, 1, 2, 3]], '段落：空行分段、標記當名稱、間奏只分段');
  eq(S.parseScript('甲\n\n乙\n\n丙\n\n丁\n\n\n戊').script.map((x) => x.sec), [0, 0, 0, 0, 1], '每句都空一行時，兩個空行才分段');
  const again = S.parseScript(S.scriptText(S.parseScript('[主歌]\n甲\n乙\n\n丙\n丁')));
  eq([again.sections.map((x) => x.name), again.script.map((x) => x.text + x.sec)], [['主歌', '第 2 段'], ['甲0', '乙0', '丙1', '丁1']], '歌詞稿還原成文字再解析，結果不變');
  const sung = [0, 1, 2, 0, 1, 2, 2].map((src) => ({ ...L('x', 1), src }));
  eq(S.headings(sung, S.parseScript('[主歌]\n甲\n乙\n[副歌]\n丙')), { 0: '主歌　第 1 次', 2: '副歌　第 1 次', 3: '主歌　第 2 次', 5: '副歌　第 2 次', 6: '副歌　第 3 次' }, '重複段落標示第幾次');
  eq(S.headings([0, 1].map((src) => ({ ...L('x', 1), src })), S.parseScript('甲\n乙')), {}, '只有一段又沒重複：不標示');
  const srt = S.parseSrt('1\n00:00:01,500 --> 00:00:03,000\n<i>你好</i>\n世界\n\n2\n00:01:00.250 --> 00:01:02.000\n第二句\n');
  eq(srt.map((l) => [l.text, l.start, l.end]), [['你好 世界', 1.5, 3], ['第二句', 60.25, 62]], 'SRT：去標籤、合併兩行、接受小數點');
  const lrc = S.parseLrc('[ti:歌名]\n[00:10.50]甲\n[00:20.00][00:40.00]副歌\n[00:25.00]\n[00:30.5]乙');
  eq(lrc.map((l) => [l.text, l.start, l.end]), [['甲', 10.5, null], ['副歌', 20, 25], ['乙', 30.5, null], ['副歌', 40, null]], 'LRC：重複時間標籤、空白行視為上一句結束');
  eq([S.parseAny('一\n二').kind, S.parseAny('[00:01.00]一').kind, S.parseAny('1\n00:00:01,000 --> 00:00:02,000\n一').kind], ['text', 'lrc', 'srt'], '自動判斷格式');

  console.log('[字幕工具：時間]');
  const a = [L('一二三四', 10), L('五六七八', 14), L('九十', 40), L('尾句', 50)];
  eq(S.endTimes(a, 52), [14, 40, 50, 52], '一句接一句；間隔再長也不會自動消失；最後一句留到播完');
  eq(S.endTimes([L('一', 1, 3), L('二', 2)], 60)[0], 2, '明確結束時間也不會蓋到下一句');
  const b = S.setEnd(a, 1, 17, 52);
  eq([S.endTimes(b, 52)[1], S.gapAfter(b, 1, 52), S.gapAfter(a, 1, 52)], [17, 23, 0], '這句後要留空');
  eq([S.setEnd(b, 1, 40, 52)[1].end, S.setEnd(a, 3, 51, 52)[3].end, S.setEnd(a, 3, 60, 52)[3].end, S.setEnd(a, 3, 60)[3].end], [null, 51, null, 60], '結束時間碰到下一句或歌曲結尾就接回去；最後一句可提早');
  eq([S.defaultEnd(a, 1, 20, 52), S.defaultEnd(a, 1, 5, 52), S.defaultEnd(a, 0, 0, 52)], [20, 27, 13], '留空的預設結束時間');
  eq(S.setStart(b, 2, 16.5)[1].end, null, '下一句提早蓋過留空時，前一句改為接續');
  eq(S.parseSrt('1\n00:00:01,000 --> 00:00:02,900\n甲\n\n2\n00:00:03,000 --> 00:00:04,000\n乙\n\n3\n00:00:06,000 --> 00:00:07,000\n丙\n').map((l) => l.end), [null, 4, 7], 'SRT：小於 0.5 秒的空隙直接接上');
  eq(S.setStart(a, 1, 3)[1].start, 10.1, '調整時間不會越過前一句');
  eq(S.setStart(a, 1, 99)[1].start, 39.9, '調整時間不會越過後一句');
  eq(S.shiftAll([L('一', 0.05), L('二', 5, 7)], -0.1).map((l) => [l.start, l.end]), [[0, null], [4.95, 6.95]], '整體提早不會小於 0，且保持間距');
  const ends = S.endTimes(b, 52);
  eq([S.activeIndex(a, ends, 5), S.activeIndex(a, ends, 12), S.activeIndex(a, ends, 14), S.activeIndex(a, ends, 30)], [-1, 0, 1, -1], '目前播到哪一句');

  console.log('[字幕工具：KTV 逐字]');
  const w = L('一二三四', 10);
  eq(S.wordTimes(w, 14), [10, 11, 12, 13, 14], '預設平均分配');
  const w2 = S.moveWord(w, 14, 2, 1);
  eq(S.wordTimes(w2, 14), [10, 11.5, 13, 13.5, 14], '調一個字，其他沒調過的重新平均');
  eq(S.wordTimes(S.moveWord(S.moveWord(w, 14, 3, 0.5, true), 14, 1, 0.4, true), 14).map((x) => +x.toFixed(2)), [10, 11.4, 12, 13.5, 14], '調過長度的字，之後調別的字不會跟著變');
  eq(S.wordTimes(S.moveWord(w2, 14, 4, -0.4), 14), [10, 11.5, 13, 13.3, 13.6], '最後一個字縮短：句尾先唱完');
  eq([S.moveWord(w, 14, 1, -9).words[1], S.moveWord(w, 14, 3, 9).words[3], S.moveWord(w, 14, 0, 1).words], [10.05, 13.95, undefined], '每個字至少 0.05 秒，第一個字的開始就是句首');
  eq(S.wordTimes(S.pinWord(w, 14, 2, 13), 14), [10, 11.5, 13, 13.5, 14], '校準：指定某個字的開始，其餘重新平均');
  eq(S.pinWord({ ...w, words: { 1: 12, 3: 12.5 } }, 14, 2, 13).words, { 1: 12, 2: 13 }, '校準：以這次為準，順序衝突的舊設定清掉');
  eq([S.pinWord(w, 14, 2, 9).words, S.pinWord(w, 14, 2, 14).words, S.pinWord(w, 14, 0, 11).words], [undefined, undefined, undefined], '校準：播放位置不在這一句就不改');
  eq(S.wordTimes(w2, 12.5), [10, 10.625, 11.25, 11.875, 12.5], '句子變短、設定超出範圍時改回平均');
  eq(S.shiftAll([w2], 1)[0].words, { 2: 14 }, '整體延後時逐字一起移動');
  eq([S.setText(w2, '一二三五').words, S.setText(w2, '一二三').words], [{ 2: 13 }, undefined], '改錯字保留逐字，字數變了才清掉');

  console.log('[字幕工具：匯出]');
  eq(S.srtStamp(3661.9996), '01:01:02,000', '毫秒進位');
  eq(S.toSrt([L('甲', 1.5), L('未對時'), L('乙', 4)], 6), '1\n00:00:01,500 --> 00:00:04,000\n甲\n\n2\n00:00:04,000 --> 00:00:06,000\n乙\n', 'SRT 內容正確，略過未對時的句子');
  eq(S.parseSrt(S.toSrt(a, 52)).map((l) => l.start), [10, 14, 40, 50], 'SRT 匯出再匯入時間不變');
  ok(S.toLrc(b, 52, '歌').startsWith('[ti:歌]\n[00:10.00]一二三四\n[00:14.00]五六七八\n[00:17.00]\n[00:40.00]'), 'LRC：間奏有空白行');
  eq(S.tokens('唱吧，Hello world 好').map((t) => t.text), ['唱', '吧，', 'Hello ', 'world ', '好'], '逐字：中文一字、英文一詞、標點併入前一字');
  const ass = S.toAss([L('我{愛}你們', 0.33), L('下', 3.34)], 10, '歌');
  const d = ass.split('\n').find((x) => x.startsWith('Dialogue'));
  const ks = [...d.matchAll(/\\kf(\d+)/g)].map((m) => +m[1]);
  eq([ks.length, ks.reduce((x, y) => x + y, 0)], [4, 301], 'ASS：逐字時間加總等於整句');
  const kf = (x, e) => [...S.toAss([x], e).matchAll(/\\kf(\d+)/g)].map((m) => +m[1]);
  eq([kf(w, 14), kf(w2, 14)], [[100, 100, 100, 100], [150, 150, 50, 50]], 'ASS：平均分配與微調後的逐字時間');
  ok(d.includes('0:00:00.33,0:00:03.34') && d.includes('｛') && !/\{愛/.test(d), 'ASS：時間格式正確，歌詞裡的大括號不會變成指令');
  eq([S.baseName('願/眾生.平安.mp3'), S.baseName('')], ['願 眾生.平安', '字幕'], '檔名清理');
  eq([S.clock(83.44), S.clock(59.96), S.clock(83.9, false), S.clock(null)], ['1:23.4', '1:00.0', '1:23', '--:--'], '畫面時間格式');
}

runStandalone(import.meta.url, subtitleTests);
