// 字幕工具純邏輯（public/assets/subtitle-core.js），不需要 wrangler
import { ok, eq, runStandalone } from './helpers.mjs';
import * as S from '../public/assets/subtitle-core.js';

const L = (text, start = null, end = null, hold = false) => ({ text, start, end, hold });

export async function subtitleTests() {
  console.log('[字幕工具：解析]');
  eq(S.parseLyrics('\uFEFF[主歌]\r\n 第一句 \r\n\r\n（間奏）\n(solo)\n第二句（重複）').map((l) => l.text), ['第一句', '第二句（重複）'], '歌詞略過標記與空行，保留句中的括號');
  const srt = S.parseSrt('1\n00:00:01,500 --> 00:00:03,000\n<i>你好</i>\n世界\n\n2\n00:01:00.250 --> 00:01:02.000\n第二句\n');
  eq(srt.map((l) => [l.text, l.start, l.end]), [['你好 世界', 1.5, 3], ['第二句', 60.25, 62]], 'SRT：去標籤、合併兩行、接受小數點');
  const lrc = S.parseLrc('[ti:歌名]\n[00:10.50]甲\n[00:20.00][00:40.00]副歌\n[00:25.00]\n[00:30.5]乙');
  eq(lrc.map((l) => [l.text, l.start, l.end]), [['甲', 10.5, null], ['副歌', 20, 25], ['乙', 30.5, null], ['副歌', 40, null]], 'LRC：重複時間標籤、空白行視為上一句結束');
  eq([S.parseAny('一\n二').kind, S.parseAny('[00:01.00]一').kind, S.parseAny('1\n00:00:01,000 --> 00:00:02,000\n一').kind], ['text', 'lrc', 'srt'], '自動判斷格式');

  console.log('[字幕工具：時間]');
  const a = [L('一二三四', 10), L('五六七八', 14), L('九十', 40), L('尾句', 50)];
  eq(S.endTimes(a, 52), [14, 17, 43, 52], '接續顯示到下一句；間奏先消失；最後一句不超過歌曲長度');
  eq(S.endTimes([{ ...a[1], hold: true }, a[2]], 60)[0], 40, 'hold：留到下一句');
  eq(S.endTimes([L('一', 1, 3), L('二', 2)], 60)[0], 2, '明確結束時間也不會蓋到下一句');
  eq(S.gapAfter(a, 1, 52), 23, '間奏長度');
  eq(S.setStart(a, 1, 3)[1].start, 10.1, '調整時間不會越過前一句');
  eq(S.setStart(a, 1, 99)[1].start, 39.9, '調整時間不會越過後一句');
  eq(S.shiftAll([L('一', 0.05), L('二', 5, 7)], -0.1).map((l) => [l.start, l.end]), [[0, null], [4.95, 6.95]], '整體提早不會小於 0，且保持間距');
  const ends = S.endTimes(a, 52);
  eq([S.activeIndex(a, ends, 5), S.activeIndex(a, ends, 12), S.activeIndex(a, ends, 14), S.activeIndex(a, ends, 30)], [-1, 0, 1, -1], '目前播到哪一句');

  console.log('[字幕工具：匯出]');
  eq(S.srtStamp(3661.9996), '01:01:02,000', '毫秒進位');
  eq(S.toSrt([L('甲', 1.5), L('未對時'), L('乙', 4)], 6), '1\n00:00:01,500 --> 00:00:04,000\n甲\n\n2\n00:00:04,000 --> 00:00:06,000\n乙\n', 'SRT 內容正確，略過未對時的句子');
  eq(S.parseSrt(S.toSrt(a, 52)).map((l) => l.start), [10, 14, 40, 50], 'SRT 匯出再匯入時間不變');
  ok(S.toLrc(a, 52, '歌').startsWith('[ti:歌]\n[00:10.00]一二三四\n[00:14.00]五六七八\n[00:17.00]\n[00:40.00]'), 'LRC：間奏有空白行');
  eq(S.tokens('唱吧，Hello world 好').map((t) => t.text), ['唱', '吧，', 'Hello ', 'world ', '好'], '逐字：中文一字、英文一詞、標點併入前一字');
  const ass = S.toAss([L('我{愛}你們', 0.33), L('下', 3.34)], 10, '歌');
  const d = ass.split('\n').find((x) => x.startsWith('Dialogue'));
  const ks = [...d.matchAll(/\\kf(\d+)/g)].map((m) => +m[1]);
  eq([ks.length, ks.reduce((x, y) => x + y, 0)], [4, 301], 'ASS：逐字時間加總等於整句');
  ok(d.includes('0:00:00.33,0:00:03.34') && d.includes('｛') && !/\{愛/.test(d), 'ASS：時間格式正確，歌詞裡的大括號不會變成指令');
  eq([S.baseName('願/眾生.平安.mp3'), S.baseName('')], ['願 眾生.平安', '字幕'], '檔名清理');
  eq([S.clock(83.44), S.clock(59.96), S.clock(83.9, false), S.clock(null)], ['1:23.4', '1:00.0', '1:23', '--:--'], '畫面時間格式');
}

runStandalone(import.meta.url, subtitleTests);
