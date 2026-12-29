/**
 * 用真的模型跑測試語句，看判斷準不準（在自己的電腦執行，不會動到 LINE 與資料庫）
 *   read -rs GEMINI_API_KEY && export GEMINI_API_KEY   ← 貼上金鑰按 Enter，畫面不會顯示
 *   node worker/intent-eval.mjs
 */
import samples from './intent-samples.mjs';
import { classify, levelOf } from './intent.js';
import { fillContext } from './chat-flow.js';

const env = { ...process.env, INTENT_TIMEOUT: process.env.INTENT_TIMEOUT || 8000 };
if (!env.GEMINI_API_KEY) { console.error('請先設定 GEMINI_API_KEY（見檔案開頭說明）'); process.exit(1); }
const base = { goals: [], goal: '對道義問題能夠思考', krTitle: '讀疑問解答 24 篇', type: 'COUNT', action: '每週讀一篇' };
const rows = [];
for (const [scene, want, t] of samples) {
  const ctx = scene === 'idle' ? { kind: 'idle' } : fillContext({ ...base, step: scene.replace('+', ''), sup: scene.endsWith('+') });
  try {
    const r = await classify(env, ctx, t);
    rows.push({ scene, want, t, got: r.intent, p: r.p, level: levelOf(env, r), ms: r.ms });
  } catch (e) {
    console.error(`呼叫失敗：${e.message}`);
    if (!rows.length) process.exit(1);
    rows.push({ scene, want, t, got: '(失敗)', p: 0, level: 'unsure', ms: 0 });
  }
}
const pct = (a) => `${a.filter((r) => r.got === r.want).length}/${a.length}`;
const ans = rows.filter((r) => r.want === 'answer');
const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
console.log(`平時 ${pct(rows.filter((r) => r.scene === 'idle'))}　填寫中 ${pct(rows.filter((r) => r.scene !== 'idle'))}`);
console.log(`直接照辦卻判錯：${rows.filter((r) => r.level === 'do' && r.got !== r.want).length} 句（最重要，應該是 0）`);
console.log(`真正的答案被當成別的事：${ans.filter((r) => r.got !== 'answer' && r.level === 'do').length} 句；多問一次：${ans.filter((r) => (r.got !== 'answer' && r.level !== 'do')).length} 句`);
console.log(`反應時間：中位數 ${ms[ms.length >> 1]} 毫秒，最慢 ${ms.at(-1)} 毫秒`);
rows.filter((r) => r.got !== r.want).forEach((r) => console.log(`  ✗ [${r.scene}] ${r.t}　應為 ${r.want}，判成 ${r.got}（${r.p.toFixed(2)}）`));
