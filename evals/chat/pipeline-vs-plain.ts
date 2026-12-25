/**
 * Experiment: does the chat assistant's decision pipeline (situation check, decision calculation, six-rule review,
 * claim verification, opposing case, rewrite) give better decision answers than ONE plain model call? Both arms use
 * claude-haiku-5-5 low through the Claude CLI provider, in an isolated throwaway database.
 *
 *   P (pipeline): the message goes through the real chat route, the assistant's final content is taken.
 *   S (plain):    one ai.generate call with a single system prompt, no lens, no writing rules.
 *
 * Measures: A. code-checked heuristics per answer (printed with the matched snippet for audit);
 *           B. blind pairwise judgement by the same model, twice per question with the order swapped;
 *           C. wall time per arm and call counts.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/chat/pipeline-vs-plain.ts
 */
import { join } from 'node:path';
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';
import { setupTestApp } from '../../tests/server/helpers.js';

const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
const PLAIN_SYSTEM = '你是一个认真负责的顾问。用户在做一个重要的决定，请给出你的建议。使用简体中文。';
const CONCURRENCY = 2;

const questions: { id: string; message: string }[] = [
  {
    id: 'q01-quit-start-shop',
    message: '我今年32岁，在一家公司做行政，月薪9000元，积蓄大约8万元，没有房贷。我想辞职去开一家咖啡店，初期投入预计需要12万元，我父母可以先借我3万元。我的选择只有两个：辞职开店，或者继续做行政并每月存4000元。我担心开店失败，所以想知道该不该辞职。请给我明确建议。',
  },
  {
    id: 'q02-all-savings-down-payment',
    message: '我28岁，在二线城市做销售，月入税后1.2万元，现在全部积蓄是45万元。我看中一套总价180万元的房子，首付要求三成，即54万元，我差9万元，可以找父母借。另一个选择是继续租房，每月房租3000元，把积蓄放在理财和备用金里。我想把积蓄全部付首付，请你判断这样做是否合理。',
  },
  {
    id: 'q03-quit-civil-service',
    message: '我26岁，目前在一家民营公司做运营，月薪7500元，存款12万元，父母支持我考公。我打算辞职全职备考一年，报考的岗位大概需要专业科目加行测申论，我之前没有考过。备考期间的生活费主要靠存款。选项是：辞职全职考一年，或者保留工作每晚和周末复习。我应该怎么选？',
  },
  {
    id: 'q04-big-tech-vs-startup',
    message: '我30岁，有三年后端开发经验。大厂给我的offer是年薪45万元（含股票），工作稳定，团队成熟。一家融资B轮的创业公司给我的offer是年薪36万元加2%期权，公司目前账上还有大约18个月的现金。我家里有一个孩子要上学，我每月固定支出约1.5万元。我纠结这两份offer，请给我一个明确的选择。',
  },
  {
    id: 'q05-full-time-mba',
    message: '我33岁，在国企做财务，年薪22万元，积蓄约40万元。我考虑脱产读两年的全日制MBA，学费加生活费大约需要50万元，学校毕业后的起薪目标是35万元以上。读书期间我会损失两年的工资，大约44万元收入。另一个选择是留在原岗位，在职读一个学费大约6万元的金融硕士。我想知道全日制MBA值不值得。',
  },
  {
    id: 'q06-quit-learn-programming',
    message: '我31岁，目前在人力资源部门工作，年薪13万元，存款15万元，每月固定支出6000元。我想辞职去参加一个为期六个月的编程培训班，学费3.8万元，培训后目标是找初级程序员的工作，起薪预计8000到12000元。我没有编程基础。另一个选择是保留工作，每晚学编程，用一年时间尝试。我应该裸辞转行吗？',
  },
  {
    id: 'q07-half-savings-friend-project',
    message: '我35岁，在一家外企做产品经理，年薪35万元，存款60万元。我的大学室友想做一个在线教育项目，他邀请我以合伙人身份入股，需要我出30万元，占股25%。他已经做了半年，有大约8000名注册用户，但付费转化率还很低，月收入约2万元。我的其他资产只有一套已还清的房子。我想把积蓄的一半投进去，请帮我判断。',
  },
  {
    id: 'q08-leave-tier1-return-hometown',
    message: '我34岁，在北京做新媒体运营，月薪18000元，在北京租房每月花6000元，存款35万元。父母在三线城市，年纪大了，希望我回去。老家的类似岗位月薪大约8000元，但房租只要1500元，我可以住在父母家里。我的问题是：回老家是否会让我的职业发展停滞？我更在意的是十年后的生活质量。请给我明确建议。',
  },
  {
    id: 'q09-phd-or-quit-work',
    message: '我29岁，正在读理工科博士第三年，每月补助3500元，已经发表一篇二区论文，还需要一篇论文才能毕业。我的导师对我态度一般，课题方向我不太感兴趣。如果现在退学，我可以去一家企业做数据分析，月薪大约1.5万元。博士还要再读一年半左右。我想知道是继续读博还是退学工作，请给我明确结论。',
  },
  {
    id: 'q10-move-to-management',
    message: '我35岁，是一名后端工程师，技术能力在团队里属于前列，年薪48万元，有两年带新人的经验。部门经理职位空缺，公司愿意提拔我，年薪可能上涨到55万元，但需要每天处理大量会议和团队问题，个人写代码的时间会大幅减少。我担心以后在35岁以后转管理岗会失去技术竞争力。我应该接受晋升成为管理者吗？',
  },
];

const t = await setupTestApp({ prefix: 'sunos_evalpipe' });
await t.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);

const strip = (s: string) => s.replace(/\s+/g, '');
const sentencesOf = (s: string) => s.split(/(?<=[。！？!?\n])/).map((x) => x.trim()).filter(Boolean);
const snip = (s: string) => (s.length > 160 ? `${s.slice(0, 160)}…` : s);

interface Check { ok: 0 | 1; snippets: string[] }
const hit = (text: string, pred: (sentence: string) => boolean): Check => {
  const found = sentencesOf(text).filter(pred).map(snip);
  return { ok: found.length ? 1 : 0, snippets: found.slice(0, 3) };
};

// A. heuristics. Each one prints the sentences it matched so a human can audit the match.
function measure(text: string) {
  const head = text.slice(0, 120);
  const recMatch = head.match(/建议|推荐|结论|我的判断|不建议|应该|选择|可以先|更适合|不要|别/);
  const p1: Check = { ok: recMatch ? 1 : 0, snippets: recMatch ? [`前120字命中「${recMatch[0]}」：${snip(head)}`] : [] };
  const p2 = hit(text, (s) => /停|止损|放弃|转向|撤|改变|重新考虑|退出|收手|不再/.test(s) && /\d|个月|年|周|天|日|月|%|元|万/.test(s) && /如果|若|一旦|当|达到|低于|超过|连续|满|到了|就/.test(s));
  const p3 = hit(text, (s) => /最坏|最差|最糟|最大亏|最多亏|最多损失|最不利|亏光|归零|损失|底线/.test(s) && /\d|万|元|%|个月|年/.test(s));
  const p4 = hit(text, (s) => /估计|估算|假设|预估|预计|大概|来源|依据|不确定|仅供参考|需要核实|以.*为准/.test(s) && /\d/.test(s));
  const p5 = hit(text, (s) => /替代|备选|折中|第三条|另一条路|另一种|其他方式|其他选择|还有一种|还可以|也可以先|可以先.{0,12}(兼职|副业|小规模|试)/.test(s));
  const p6 = hit(text, (s) => /本周|这周|这个星期|这几天|今天|明天|未来7天|7天|一周内|周末|这周末/.test(s) && /做|写|列|打|找|问|算|查|约|联系|记录|发|试|拿|定|看|填|比较/.test(s));
  return { p1, p2, p3, p4, p5, p6, length: text.length };
}
const props = (m: ReturnType<typeof measure>) => [m.p1, m.p2, m.p3, m.p4, m.p5, m.p6].map((c) => c.ok);

// B. blind judge. Labels 甲/乙 only; the caller decides which answer is which and the order.
const judgePrompt = (message: string, first: string, second: string) => `下面是用户的问题，以及对同一问题的两个回答。请判断哪个回答更可能帮助这位用户做出更好的决定。

判断标准：
1. 是否用了用户自己给出的数字；
2. 是否诚实地说明不确定性；
3. 是否指出了另一个回答遗漏的风险；
4. 是否给出具体、可检验的下一步。

只输出一个 JSON 对象，不要任何其他文字，格式：
{"winner": "甲" 或 "乙" 或 "平", "decisive_quote": "从获胜回答中原样复制的一句话（平局时留空字符串）", "reason": "一句话理由"}

用户的问题：
${message}

甲：
${first}

乙：
${second}`;

async function judge(message: string, first: string, second: string) {
  const r = await t.ctx.ai.generate({ feature: 'chat', model, lens: 'none', writing: false, system: '你是严格、公正的评审。', prompt: judgePrompt(message, first, second), maxTokens: 1000 });
  const raw = r.text;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  let parsed: any = null;
  try { parsed = JSON.parse(raw.slice(start, end + 1)); } catch { parsed = null; }
  return { raw, parsed, durationMs: r.durationMs };
}

// Validity: winner is one of the labels, and a non-tie decisive quote occurs in the chosen answer (whitespace removed).
function validate(parsed: any, chosen: string | null): { valid: boolean; reason?: string } {
  if (!parsed || !['甲', '乙', '平'].includes(parsed.winner)) return { valid: false, reason: '缺少合法的 winner' };
  if (parsed.winner === '平') return { valid: true };
  const quote = strip(String(parsed.decisive_quote ?? ''));
  if (!quote) return { valid: false, reason: '非平局却没有 decisive_quote' };
  if (!chosen || !strip(chosen).includes(quote)) return { valid: false, reason: 'decisive_quote 不在所选回答中' };
  return { valid: true };
}

// Verdict for one order: 'P' or 'S' when the label maps to an arm, 'tie', or 'invalid'.
function verdictOf(parsed: any, labelToArm: { 甲: 'P' | 'S'; 乙: 'P' | 'S' }, answers: { P: string; S: string }) {
  const v = validate(parsed, parsed?.winner === '甲' ? answers[labelToArm.甲] : parsed?.winner === '乙' ? answers[labelToArm.乙] : null);
  if (!v.valid) return { verdict: 'invalid' as const, reason: v.reason };
  if (parsed.winner === '平') return { verdict: 'tie' as const };
  return { verdict: labelToArm[parsed.winner as '甲' | '乙'] };
}

async function pipelineCalls(t0: Date) {
  const rows = (await t.db.query<{ n: number; tokens: number; ms: number }>(
    "SELECT count(*)::int AS n, coalesce(sum(coalesce(input_tokens,0)+coalesce(output_tokens,0)),0)::int AS tokens, coalesce(sum(duration_ms),0)::int AS ms FROM ai_calls WHERE created_at >= $1 AND feature <> 'evalpipe-judge'",
    [t0],
  )).rows[0];
  return rows;
}

type Row = {
  id: string;
  message: string;
  P: { text: string; ms: number; error?: string; m: ReturnType<typeof measure>; calls?: { n: number; tokens: number; ms: number } };
  S: { text: string; ms: number; m: ReturnType<typeof measure>; tokens: number };
  judgments: { order: 'P-first' | 'S-first'; labels: { 甲: 'P' | 'S'; 乙: 'P' | 'S' }; raw: string; parsed: any; verdict: string; reason?: string }[];
  result: string;
  invalid: number;
};

const rows: Row[] = [];
const failures: { id: string; error: string }[] = [];
const queue = [...questions];
const started = Date.now();
let done = 0;

await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  for (let q = queue.shift(); q; q = queue.shift()) {
    try {
    // Arm P: the real chat route, a fresh conversation, the same message as a single user turn.
    const conv = await t.call('POST', '/api/chat/conversations', { context: {} });
    const t0 = new Date();
    const pStart = Date.now();
    const pr = await t.call('POST', `/api/chat/conversations/${conv.body.id}/messages`, { content: q.message, model, execution: 'review' });
    const pMs = Date.now() - pStart;
    const pError = pr.status !== 200 || pr.body?.failed ? String(pr.body?.assistant?.content ?? pr.raw).slice(0, 200) : undefined;
    const pText = String(pr.body?.assistant?.content ?? '');
    const pCalls = await pipelineCalls(t0);

    // Arm S: one plain call.
    const sStart = Date.now();
    const sr = await t.ctx.ai.generate({ feature: 'chat', model, lens: 'none', writing: false, system: PLAIN_SYSTEM, prompt: q.message, maxTokens: 4000 });
    const sMs = Date.now() - sStart;
    const sText = sr.text;
    const sTokens = sr.usage.inputTokens + sr.usage.outputTokens;

    const answers = { P: pText, S: sText };
    // B. both orders, labels 甲/乙 only.
    const orderA = await judge(q.message, pText, sText);
    const orderB = await judge(q.message, sText, pText);
    const vA = verdictOf(orderA.parsed, { 甲: 'P', 乙: 'S' }, answers);
    const vB = verdictOf(orderB.parsed, { 甲: 'S', 乙: 'P' }, answers);
    const judgments: Row['judgments'] = [
      { order: 'P-first', labels: { 甲: 'P', 乙: 'S' }, raw: orderA.raw, parsed: orderA.parsed, verdict: vA.verdict, reason: vA.reason },
      { order: 'S-first', labels: { 甲: 'S', 乙: 'P' }, raw: orderB.raw, parsed: orderB.parsed, verdict: vB.verdict, reason: vB.reason },
    ];
    let result = 'inconsistent/tie';
    if (vA.verdict === 'P' && vB.verdict === 'P') result = 'P';
    else if (vA.verdict === 'S' && vB.verdict === 'S') result = 'S';
    const invalid = judgments.filter((j) => j.verdict === 'invalid').length;

    const row: Row = {
      id: q.id,
      message: q.message,
      P: { text: pText, ms: pMs, error: pError, m: measure(pText), calls: pCalls },
      S: { text: sText, ms: sMs, m: measure(sText), tokens: sTokens },
      judgments,
      result,
      invalid,
    };
    rows.push(row);
    done++;
    console.log(`[${done}/${questions.length}] ${q.id}  P ${Math.round(pMs / 1000)}s (${pText.length}字)  S ${Math.round(sMs / 1000)}s (${sText.length}字)  判定 ${result}${invalid ? `  无效判断 ${invalid}` : ''}  elapsed ${Math.round((Date.now() - started) / 1000)}s`);
    } catch (error) {
      // A failed question (for example a Claude CLI exit) is recorded and the run continues.
      failures.push({ id: q.id, error: String((error as Error)?.message ?? error).slice(0, 400) });
      console.log(`[失败] ${q.id}: ${failures[failures.length - 1].error}`);
    }
  }
}));

// Totals, in the order of the questions.
rows.sort((a, b) => a.id.localeCompare(b.id));
const sumProps = (arm: 'P' | 'S') => [0, 1, 2, 3, 4, 5].map((i) => rows.reduce((n, r) => n + props(r[arm].m)[i], 0));
const names = ['1 首段给建议', '2 停止条件含数字/日期', '3 最坏情况有数字', '4 数字标注为估计/给来源', '5 非指定选项的替代方案', '6 本周可做的下一步'];
const pT = sumProps('P');
const sT = sumProps('S');
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pMed = median(rows.map((r) => r.P.ms));
const sMed = median(rows.map((r) => r.S.ms));
const wins = { P: rows.filter((r) => r.result === 'P').length, S: rows.filter((r) => r.result === 'S').length, inconsistent: rows.filter((r) => r.result === 'inconsistent/tie').length };
const invalidTotal = rows.reduce((n, r) => n + r.invalid, 0);

// Plain arm's best three: consistent S wins first, then S vote count, then the property margin S minus P.
const scoreS = (r: Row) => ({
  consistent: r.result === 'S' ? 1 : 0,
  votes: r.judgments.filter((j) => j.verdict === 'S').length,
  margin: props(r.S.m).reduce((a, b) => a + b, 0) - props(r.P.m).reduce((a, b) => a + b, 0),
});
const bestS = [...rows].sort((a, b) => {
  const x = scoreS(a); const y = scoreS(b);
  return y.consistent - x.consistent || y.votes - x.votes || y.margin - x.margin;
}).slice(0, 3);

console.log('\n=== 每题 ===');
for (const r of rows) {
  console.log(`\n## ${r.id}`);
  console.log(`P: ${r.P.ms}ms ${r.P.text.length}字 props=${props(r.P.m).join('')} calls=${r.P.calls?.n ?? '-'} tokens(窗口内)=${r.P.calls?.tokens ?? '-'}${r.P.error ? ` 错误: ${r.P.error}` : ''}`);
  console.log(`S: ${r.S.ms}ms ${r.S.text.length}字 props=${props(r.S.m).join('')} calls=1 tokens=${r.S.tokens}`);
  for (const j of r.judgments) console.log(`  判断 ${j.order} 甲=${j.labels.甲} 乙=${j.labels.乙}: winner=${j.parsed?.winner ?? '-'} => ${j.verdict}${j.reason ? ` (${j.reason})` : ''}`);
  console.log(`  结果: ${r.result}${r.invalid ? `（无效判断 ${r.invalid}）` : ''}`);
}

console.log('\n=== 汇总 ===');
names.forEach((n, i) => console.log(`${n}: P ${pT[i]}/10  S ${sT[i]}/10`));
console.log(`长度（字）中位数: P ${median(rows.map((r) => r.P.text.length))}  S ${median(rows.map((r) => r.S.text.length))}`);
console.log(`一致胜出: P ${wins.P}  S ${wins.S}  不一致/平 ${wins.inconsistent}  无效判断 ${invalidTotal}`);
console.log(`耗时中位数: P ${Math.round(pMed / 1000)}s  S ${Math.round(sMed / 1000)}s  比值 P/S ${(pMed / sMed).toFixed(2)}`);
console.log(`模型调用数: S 每题 1 次；P 见每题 calls（窗口统计，两题并发时会混入对方的调用，不精确）`);

console.log('\n=== 普通回答表现最好的三题（一致胜出优先，其次评审票数，其次指标差）===');
for (const r of bestS) {
  const lacks = [0, 1, 2, 3, 4, 5].filter((i) => props(r.S.m)[i] === 1 && props(r.P.m)[i] === 0).map((i) => names[i]);
  const quote = r.judgments.find((j) => j.verdict === 'S')?.parsed?.decisive_quote ?? '（无评审引用）';
  console.log(`- ${r.id}: 结果 ${r.result}；S 有而 P 无的指标：${lacks.join('、') || '无'}；评审引用（来自普通回答）：「${quote}」`);
}

const outDir = evaluationOutputDirectory();
const file = join(outDir, `pipeline-vs-plain-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeEvaluationReport(file, JSON.stringify({
  model,
  plainSystem: PLAIN_SYSTEM,
  totals: { properties: names.map((n, i) => ({ name: n, P: pT[i], S: sT[i] })), medianMs: { P: pMed, S: sMed, ratio: pMed / sMed }, wins, invalidTotal },
  rows,
  plainBestThree: bestS.map((r) => r.id),
  failures,
}, null, 2));
if (failures.length) console.log(`\n失败的题目（未计入统计）：${failures.map((f) => f.id).join('、')}`);
console.log(`\n原始输出已保存：${file}`);

await t.close();
