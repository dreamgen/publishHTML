/**
 * 對話意圖判斷（Gemini Decision 2）
 *
 * 只負責「聽懂講師想做什麼」：把一句話歸到固定選項，回傳各選項的機率；不產生文字、不寫資料。
 * 明確的指令、按鈕、數字不會送來這裡。關閉、逾時、出錯時一律回傳 null，由原本的規則接手。
 *
 * 環境變數：
 *   GEMINI_API_KEY   用 `wrangler secret put GEMINI_API_KEY` 設定
 *   INTENT_MODE      off（預設）｜shadow（只判斷並記錄，回覆不變）｜on
 *   INTENT_HIGH      直接照辦的門檻，預設 0.8
 *   INTENT_TIMEOUT   毫秒，預設 1500
 */
export const MODEL = 'gemini-decision-2';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/decisions';
export const MAX_LEN = 120; // 更長的多半是在寫內容，不送出判斷

/* ---------------- 選項 ---------------- */
/** 平時（沒有在填寫） */
export const IDLE = {
  add_goal: '想新增、設定、再立一個愿力目標或關鍵成果，或要開始填寫愿力表',
  edit_goal: '想修改、更正或刪除「已經立好的」目標、關鍵成果、篇數或做法',
  report: '想回報、補記這個月或之前月份的進度或心得，或直接說出自己這個月做了什麼、做了幾次',
  stars: '想看自己目前的成績、星級、達成率，或看自己立了哪些目標',
  print: '想列印或取得呈給母堂的呈表、紙本',
  profile: '想更正自己的姓名、單位、電話等個人資料，或說自己換了單位',
  bind: '想把 LINE 帳號與愿力表綁定，或詢問綁定碼',
  help: '不知道怎麼操作、找不到按鈕，或詢問這個服務可以做什麼',
  thanks: '只是道謝、問候、說好或祝福，沒有要辦的事',
  other: '以上都不是，或看不出想做什麼',
};
/** 填寫目標途中；edit／back／done 依當時狀況才列入 */
export const FILL = {
  answer: '這句話就是這一題的內容：在描述目標、要做的事、做法、數量、期限或原因',
  help: '看不懂題目、不知道怎麼寫，或想要例子、說明',
  later: '想先停下來，晚點、改天或有空再繼續填',
  back: '想回到剛才那一題，或說上一題寫錯了',
  edit: '想改前面已經填過的某一項，例如目標或衡量方式',
  cancel: '不想填了，要放棄這次填寫',
  done: '沒有要補充或這題不想填，可以往下一題',
  menu: '想先做別的事，例如回報進度、看星級、列印呈表、修改個人資料',
  chat: '只是問候、道謝或閒聊，不是這一題的內容',
};

/** 送出前遮掉號碼與信箱 */
export const redact = (s) => String(s || '').normalize('NFKC')
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '［信箱］')
  .replace(/\+?\d(?:[\s()-]?\d){7,}/g, '［號碼］');

/** ctx：{ kind:'idle' } 或 { kind:'fill', title, filled, options } */
export function buildRequest(ctx, text) {
  const fill = ctx.kind === 'fill';
  const criteria = fill ? Object.fromEntries(ctx.options.map((k) => [k, FILL[k]])) : IDLE;
  const scene = fill
    ? `情境：講師正在 LINE 裡一題一題填寫自己的愿力目標（修行、講課、讀書、帶班等學習計畫）。\n現在這一題：${ctx.title}${ctx.filled ? '\n這一題已經寫了內容，機器人正在問要不要補充。' : ''}`
    : '情境：一貫道講師在 LINE 傳訊息給「講師愿力表」服務。講師多為不熟悉科技的長輩，用語口語，可能有錯字。';
  return {
    model: MODEL,
    input: `${scene}\n講師傳來的訊息：「${redact(text)}」`,
    questions: {
      intent: {
        type: 'choice',
        instructions: fill
          ? '這則訊息是在回答這一題，還是在對機器人說別的事？只有明顯不是題目內容時，才選 answer 以外的選項。'
          : '講師傳這則訊息，最想做的是哪一件事？',
        criteria,
      },
    },
  };
}

export const modeOf = (env) => (env.GEMINI_API_KEY && ['on', 'shadow'].includes(env.INTENT_MODE) ? env.INTENT_MODE : 'off');

/** 呼叫模型；成功回傳 { intent, p, probs, ms }，失敗丟出錯誤（訊息不含講師的文字） */
export async function classify(env, ctx, text) {
  const t0 = Date.now();
  const body = buildRequest(ctx, text);
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(env.INTENT_TIMEOUT) || 1500),
  });
  if (!res.ok) {
    const why = await res.json().then((j) => (j.error && j.error.message) || '', () => '');
    throw new Error(`HTTP ${res.status} ${String(why).slice(0, 120)}`);
  }
  const a = ((await res.json()).answers || {}).intent;
  const probs = (a && a.probabilities) || {};
  const p = a ? Number(probs[a.choice] ?? a.confidence) : NaN;
  if (!a || !Object.hasOwn(body.questions.intent.criteria, a.choice) || !(p >= 0 && p <= 1)) throw new Error('unexpected response');
  return { intent: a.choice, p, probs, ms: Date.now() - t0 };
}

/** Worker 用：關閉、試跑或失敗時回傳 null。記錄只有選項與機率，不含講師的文字與身分 */
export async function judge(env, ctx, text) {
  const mode = modeOf(env);
  if (mode === 'off') return null;
  const tag = { tag: 'intent', mode, kind: ctx.kind, ...(ctx.step ? { step: ctx.step } : {}) };
  try {
    const r = await classify(env, ctx, text);
    console.log(JSON.stringify({ ...tag, intent: r.intent, p: Math.round(r.p * 100) / 100, ms: r.ms }));
    return mode === 'on' ? r : null;
  } catch (e) {
    console.warn(JSON.stringify({ ...tag, error: e.name === 'TimeoutError' ? 'timeout' : String(e.message).slice(0, 160) }));
    return null;
  }
}

/** 機率 → 'do' 直接照辦｜'ask' 先問一句｜'unsure' 看不出來 */
export function levelOf(env, r) {
  const high = Number(env.INTENT_HIGH) || 0.8;
  return r.p >= high ? 'do' : r.p >= 0.5 ? 'ask' : 'unsure';
}
