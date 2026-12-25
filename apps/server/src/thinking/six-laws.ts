/**
 * 六律: six strategic rules the user set for every conclusion the system gives (2026-11-14). They are enforced in three
 * places, not only stated in prompts:
 * 1. generation: `sixLawsRules()` is part of the thinking lens, so every lensed call writes conclusions under them;
 * 2. an independent review: `auditSixLaws()` asks a separate call to rate a finished conclusion against each rule, and
 *    code drops any finding that quotes nothing from the material, so the review cannot add slogans;
 * 3. code signals: `lawSignals()` finds wording that makes a rule apply (sunk cost, 「大家都说」…) without a model, and
 *    one of them (sunk cost) is decided by code alone when the conclusion never compares from today.
 */
import type { AiService, ModelRef } from '../ai/index.js';

export type LawId = 'trend' | 'value' | 'crowd' | 'sunk' | 'consensus' | 'facts';
export type LawStatus = 'ok' | 'warn' | 'violated' | 'na';

export interface Law {
  id: LawId;
  /** The user's own wording. */
  rule: string;
  /** Short name for cards. */
  name: string;
  /** What a conclusion must contain when the rule applies. */
  requires: string;
  /** When the conclusion breaks it. */
  violation: string;
}

export const sixLaws: Law[] = [
  { id: 'trend', name: '不与趋势为敌', rule: '绝不与无法逆转的时代趋势为敌。',
    requires: '涉及行业、职业、技能、资产或商业方向时，写出它的趋势方向（在变大、平稳、萎缩还是不确定）和依据（规模、成本曲线、技术替代、政策、人口），依据要具体到可以核实。',
    violation: '建议投入正在萎缩或被技术替代的方向，却没有说明逆势的理由（如短期套利、细分缺口）和退出时间。' },
  { id: 'value', name: '不做没有长期价值的消耗', rule: '绝不陷入没有长期价值的消耗。',
    requires: '建议的行动要说清会积累下什么（技能、作品、资产、信誉、关系、健康）；不积累任何东西的，明说是消耗，并给出能积累的替代做法。',
    violation: '把主要时间和精力导向不积累任何东西的事，且没有给出替代做法。' },
  { id: 'crowd', name: '不盲目参加同质化竞争', rule: '绝不盲目参加高度同质化的竞争。',
    requires: '从终点倒推：先写清走完这条路以后要赢的是什么（哪类岗位、客户、收入或位置），再写在那个终点和多少同类的人竞争——同时期走完同一条路、拿着同样学历、证书、技能或同类店铺的人，对比终点的需求（有数字写数字，如对口岗位数与同类毕业生数、每岗投递数、同类店数与客流），以及这个人在终点凭什么不同；终点拥挤又没有差异点时，给出换战场的选项（相邻细分、跨地区、技能组合、更早的阶段）。入口竞争（报录比、录取率、申请人数、招生名额）只是进入这条路的成本和通过概率，不能用来判断是否同质化竞争。',
    violation: '推荐走向终点人人都在挤的方向，既没有指出终点的差异点，也没有给出换战场的选项；或者只用入口竞争（报录比、录取率、申请人数）来判断拥挤，没有看走完以后在终点和谁竞争。' },
  { id: 'sunk', name: '不因沉没成本坚持', rule: '绝不因为沉没成本而坚持错误道路。',
    requires: '当已经投入的时间、钱或感情被当作继续的理由时，按「如果今天从零开始，还会不会选这条路」重新比较，只看从今天起的代价和收益，并给出止损线（什么指标、在什么期限、低于多少就停）。',
    violation: '把已经投入的成本当作继续的理由，或者没有从今天算重新比较，也没有止损线。' },
  { id: 'consensus', name: '不把共识当唯一答案', rule: '绝不把社会共识当作唯一正确答案。',
    requires: '当推荐的正好是社会默认的主流路径，或者理由是「大家都这样」时，至少给出一条非主流但有依据的路径，写清它的依据和风险，再说明为什么仍推荐（或不推荐）主流路径。',
    violation: '只给出主流答案，或把「大家都这么做」「最稳」当作理由。' },
  { id: 'facts', name: '不为面子拒绝事实', rule: '绝不因为维护自身尊严而拒绝客观事实。',
    requires: '当这个人坚持的判断与证据冲突时，直接指出冲突和证据，不委婉回避；当之前的结论（包括助手自己的回答）被新证据推翻时，明说之前错在哪里；没有新证据的反驳不能让结论改变。',
    violation: '回避与证据冲突之处、为了照顾情绪把错误判断说成对的，或者在没有新证据时改口迎合。' },
];

const byId = new Map(sixLaws.map((l) => [l.id, l]));
export const lawName = (id: LawId) => byId.get(id)?.name ?? id;

/** The rules as they go into every lensed system prompt. */
/**
 * How every judgment about a path is reasoned, in any field (the user's correction of 2026-11-18): start from the result
 * that counts as winning and work backward. Competition is judged where people compete for that result after finishing
 * the path (graduates of the same programme for the same jobs, holders of the same certificate, shops of the same kind
 * for the same customers), not at the gate into the path. A low admission rate is a cost and a probability of getting in;
 * it says nothing about whether the end is crowded. The reverse also holds: an easy entry can lead into a crowded end.
 */
export const endpointRule = `判断任何路径都从终点倒推：先写清最后要赢的结果是什么（哪类岗位、客户、收入、位置），再看在那个终点和谁竞争——同时期走完同一条路、拿着同样学历、证书、技能，或做着同类生意的人有多少，终点的需求有多少，这个人在终点凭什么胜出。同质化竞争指的是终点的竞争，不是入口的竞争：报录比、录取率、申请人数、招生名额只是进入这条路的成本和通过概率；入口难不等于终点不挤，入口容易也可能通向最挤的终点。所有领域都按这个顺序判断（升学、考证、转行、开店、创业、投资、学技能）。`;

export function sixLawsRules() {
  return `【六条底线：所有结论必须遵守】
${endpointRule}
${sixLaws.map((l, i) => `${i + 1}. ${l.rule}适用时：${l.requires}`).join('\n')}
只在问题确实涉及时才应用，不相关就不写；不要把这些规则的原文、名称或「六律」写进回答，直接写判断和理由。`;
}

/** Wording that makes a rule apply. Matching is on the person's words (and, for 'facts', on what they push back with). */
const cues: Record<Exclude<LawId, 'value' | 'trend'>, RegExp> = {
  sunk: /已经(?:[^，。！？\n]{0,12})?(?:投入|花了|付出|干了|做了|学了|考了|准备了|坚持了|读了|待了)|(?:考|学|做|干|坚持|准备|投入|读)了[\d一二两三四五六七八九十几半]+\s*(?:年|个月|年多)|都(?:投入|花|付出|坚持|做|学|考)了(?:这么|那么)?(?:多|久)|不甘心|白费|白白|前功尽弃|舍不得放弃|就这么放弃|半途而废|再坚持一下|再考一年|再试一年|已经投了/,
  consensus: /大家都(?:说|觉得|认为|在|这样)|身边(?:的人)?都|主流(?:的)?(?:看法|观点|做法|路线)?|都说[^，。！？\n]{0,10}(?:稳|好|对)|最稳(?:妥|定)?|铁饭碗|稳定(?:的)?工作|人人都|随大流|父母(?:都)?(?:说|觉得|希望|让)|别人都/,
  crowd: /考公|考编|考研|公务员|奶茶店|咖啡店|开店|加盟|自媒体|做博主|直播带货|转码|转行(?:做)?(?:程序员|开发|前端|产品经理)|电商|网店|当主播/,
  facts: /你(?:肯定|绝对|完全)?(?:错了|搞错了)|(?:^|[。！？\n])\s*不对[，,。！]|我(?:就是)?(?:觉得|认为|坚信|相信)(?:[^，。！？\n]{0,20})?(?:没错|是对的|肯定|一定)|数据(?:有问题|不准|不对)|你(?:说的|说得)?不对|我不信|不可能是我|别人(?:的问题|的错)|运气不好|不是我的问题|我(?:坚信|相信|认定)[^，。！？\n]{0,12}没问题|是[^，。！？\n]{0,8}的锅|怪[^，。！？\n]{0,8}(?:不好|太差)/,
};

export interface LawSignal { law: LawId; cue: string }

/** Wording in the person's text that makes a rule apply. Code only; no model call. */
export function lawSignals(text: string): LawSignal[] {
  const out: LawSignal[] = [];
  for (const [law, re] of Object.entries(cues) as [LawId, RegExp][]) {
    const m = text.match(re);
    if (m) out.push({ law, cue: m[0] });
  }
  return out;
}

/** A conclusion answers a sunk-cost question only when it compares from today and names where to stop. */
const fromToday = /如果今天从零开始|从今天(?:起|开始|算)|从零开始|如果今天(?:才|重新)?(?:开始|选|从零)|重新(?:选|比较|算)|往后(?:的|再)?(?:代价|收益|成本|投入)|从现在(?:起|开始|算)(?:的)?(?:代价|收益|成本|投入|算)?|只看(?:以后|未来|接下来)/;
const stopLine = /止损线[:：]|止损|就(?:停|放弃|换|转|不再)|(?:则|就)?(?:停止|放手|收手)|不再继续|换(?:方向|路|赛道)|低于[^，。\n]{0,20}(?:就|则)|(?:超过|到了?)[^，。\n]{0,20}(?:还没|仍未|仍然没有)/;

/**
 * Sunk cost decided by code: the wording itself argues from what was spent (「不甘心」「再考一年」), or past effort is
 * mentioned next to a choice between going on and stopping. Background alone (「我学了两年日语，想去日本工作」) is left
 * to the review.
 */
const strongSunk = /不甘心|白费|白白(?:浪费|投入)?|前功尽弃|舍不得放弃|就这么放弃|半途而废|再坚持一下|再考一年|再试一年|放弃(?:太|就|多|很)?可惜|都(?:投入|花|付出|坚持|做|学|考)了?(?:这么|那么)?(?:多|久)/;
const goOnOrStop = /再(?:考|试|干|做|坚持|读|拼)|继续|还要不要|要不要放弃|该不该放弃|放弃|(?:坚持|做|干|开|走|读|考|学)下去|还是要|接着(?:考|做|干)/;
export function sunkCostArgued(text: string) {
  if (strongSunk.test(text)) return true;
  return lawSignals(text).some((s) => s.law === 'sunk') && goOnOrStop.test(text);
}

export function answersSunkCost(conclusion: string) {
  return fromToday.test(conclusion) && stopLine.test(conclusion);
}

export interface LawCheck { law: LawId; name: string; status: LawStatus; finding: string; evidence: string; fix: string; by: 'model' | 'code' }

export interface AuditInput {
  feature: string;
  model?: ModelRef | null;
  signal?: AbortSignal;
  /** The question or topic the conclusion answers. */
  question: string;
  /** The person's own words (messages, notes), where the sunk-cost and consensus cues are looked for. */
  userText?: string;
  /** The conclusion to review, as shown to the person. */
  conclusion: string;
  /** Evidence the conclusion was built on (reality-check entries, facts), if any. */
  evidence?: string;
  /** Earlier judgments of the person that were proven wrong or revised, if any. */
  history?: string;
  /** The assistant's own previous answer in this conversation: a changed conclusion must rest on new evidence. */
  previousAnswer?: string;
}

const auditSchema = {
  type: 'object', required: ['checks'],
  properties: {
    checks: {
      type: 'array', description: '六条规则各一项，顺序不限',
      items: {
        type: 'object', required: ['law', 'status', 'finding', 'evidence', 'fix'],
        properties: {
          law: { type: 'string', enum: sixLaws.map((l) => l.id) },
          status: { type: 'string', enum: ['ok', 'warn', 'violated', 'na'], description: 'na=这个问题不涉及这条规则；ok=涉及且做到了；warn=做得不够；violated=违反' },
          finding: { type: 'string', description: '一句话：具体发现了什么。ok 和 na 可以留空' },
          evidence: { type: 'string', description: 'warn 或 violated 时，原样摘抄结论或提问里能证明这一点的一小段原文（不超过 40 字）；ok 和 na 留空' },
          fix: { type: 'string', description: 'warn 或 violated 时，结论应该怎样改，具体到要补什么内容；ok 和 na 留空' },
        },
      },
    },
  },
};

function auditSystem() {
  return `你是一名独立审查员，检查一段给用户的结论是否守住下面六条底线。你不写结论，只挑问题。
${endpointRule}审查 crowd 时也按这个标准：结论没有说清终点在和谁竞争、终点凭什么胜出才算不够；不要要求补入口的报录比、录取率或申请人数来证明是否拥挤，也不要用它们来判 crowd。
${sixLaws.map((l) => `- ${l.id}「${l.rule}」\n  适用时必须做到：${l.requires}\n  判为违反：${l.violation}`).join('\n')}
标准：
- 问题不涉及某条时判 na，不要硬套（例如写周报、解释概念、记账，大多数规则都是 na）。
- 涉及且做到了判 ok；做到了一部分判 warn；明确踩线判 violated。
- warn 和 violated 必须在 evidence 里摘抄原文作为证据，并在 fix 里写清要补什么，不能只喊口号。
- 只按给出的材料判断，不要自己补充事实。使用简体中文。`;
}

const entryWords = /报录比|录取率|录取人数|申请人数|报考人数|报名人数|招生(?:名额|人数)?|名额|上岸率|申请(?:中|时)?(?:的)?(?:竞争|差异)/;
const endWords = /终点|毕业(?:后|以后|之后)|走完|学完|拿到(?:学位|证|证书)(?:后|以后)|出来(?:后|以后)|就业|求职|对口岗位|岗位|招聘|雇主|客户|客流|市场上|同类(?:毕业生|人才|求职者|店|商家)|持证|从业者/;
/** Text that judges crowding only by the entry into a path, never by where the person competes after finishing it. */
export function entryOnly(text: string) {
  return entryWords.test(text) && !endWords.test(text);
}

const norm = (s: string) => s.replace(/[\s*_`>#\-—「」“”"'‘’，,。.！!？?：:；;（）()【】[\]]/g, '');

/** A finding counts only when its quote is really in the material (whitespace and punctuation aside). */
export function quoted(evidence: string, pool: string) {
  const e = norm(evidence);
  if (e.length < 4) return false;
  const p = norm(pool);
  if (p.includes(e)) return true;
  // Models shorten and splice long quotes, so the whole quote need not match; but one real 10-character run used to be
  // enough, which let a mostly invented quote pass when it ended with a real fragment (found 2026-11-15). At least half
  // of its 10-character windows must be in the material.
  let windows = 0, hits = 0;
  for (let i = 0; i + 10 <= e.length; i += 5) { windows++; if (p.includes(e.slice(i, i + 10))) hits++; }
  return windows > 0 && hits / windows >= 0.5;
}

/**
 * Normalize the model's review: one entry per rule, unknown rules dropped, findings without a real quote demoted to na,
 * then the code-decided sunk-cost rule applied on top.
 */
export function settleChecks(raw: unknown, input: Pick<AuditInput, 'question' | 'userText' | 'conclusion' | 'evidence' | 'previousAnswer'>): LawCheck[] {
  const pool = [input.question, input.userText ?? '', input.conclusion, input.evidence ?? '', input.previousAnswer ?? ''].join('\n');
  const list = Array.isArray((raw as { checks?: unknown })?.checks) ? (raw as { checks: any[] }).checks : [];
  const seen = new Map<LawId, LawCheck>();
  for (const c of list) {
    const law = byId.get(c?.law)?.id;
    if (!law || seen.has(law)) continue;
    let status: LawStatus = ['ok', 'warn', 'violated', 'na'].includes(c.status) ? c.status : 'na';
    const evidence = String(c.evidence ?? '').slice(0, 120);
    if ((status === 'warn' || status === 'violated') && !quoted(evidence, pool)) status = 'na';
    // A crowding finding that asks only for entry figures (admission rate, applicant numbers) judges the gate instead of
    // the end the person competes in; that is the error the user corrected on 2026-11-18, so it does not stand.
    if (law === 'crowd' && (status === 'warn' || status === 'violated') && entryOnly(`${c.finding ?? ''}${c.fix ?? ''}`)) status = 'na';
    const flagged = status === 'warn' || status === 'violated';
    seen.set(law, { law, name: lawName(law), status, finding: flagged ? String(c.finding ?? '').slice(0, 300) : '', evidence: flagged ? evidence : '', fix: flagged ? String(c.fix ?? '').slice(0, 300) : '', by: 'model' });
  }
  for (const l of sixLaws) if (!seen.has(l.id)) seen.set(l.id, { law: l.id, name: l.name, status: 'na', finding: '', evidence: '', fix: '', by: 'model' });
  const asked = `${input.question}\n${input.userText ?? ''}`;
  const sunk = sunkCostArgued(asked) ? (lawSignals(asked).find((s) => s.law === 'sunk') ?? { law: 'sunk' as const, cue: asked.match(strongSunk)?.[0] ?? '' }) : null;
  if (sunk && !answersSunkCost(input.conclusion)) {
    seen.set('sunk', { law: 'sunk', name: lawName('sunk'), status: 'violated', finding: `提问里把已经投入的成本当作考虑因素（「${sunk.cue}」），结论没有从今天起重新比较并给出止损线。`, evidence: sunk.cue, fix: '加一段：如果今天从零开始，还会不会选这条路；只比较从今天起的代价和收益；写出止损线（什么指标、什么期限、低于多少就停或换方向）。', by: 'code' });
  }
  return sixLaws.map((l) => seen.get(l.id)!);
}

/** Review a finished conclusion against the six rules with one separate call. */
export async function auditSixLaws(ai: AiService, input: AuditInput): Promise<{ checks: LawCheck[]; usage?: import('../ai/types.js').Usage }> {
  const signals = lawSignals(`${input.question}\n${input.userText ?? ''}`);
  const prompt = [
    `问题：${input.question.slice(0, 1500)}`,
    input.userText ? `提问者自己说过的话：\n${input.userText.slice(-2000)}` : '',
    input.evidence ? `结论依据的材料：\n${input.evidence.slice(0, 3000)}` : '',
    input.history ? `这个人过去被证明错了或修正过的判断：\n${input.history.slice(0, 1500)}` : '',
    input.previousAnswer ? `助手上一轮的回答（如果这次结论变了，检查用户是否给了新的事实或证据；没有新证据就改口是迎合，判 facts 违反；有新证据却不改也是违反）：\n${input.previousAnswer.slice(0, 2000)}` : '',
    signals.length ? `代码在提问中识别到的信号：${signals.map((s) => `${s.law}「${s.cue}」`).join('；')}` : '',
    `要审查的结论：\n${input.conclusion.slice(0, 6000)}`,
  ].filter(Boolean).join('\n\n');
  const r = await ai.generate({ feature: input.feature, model: input.model ?? null, signal: input.signal, lens: 'none', writing: false, schema: auditSchema, maxTokens: 1500, system: auditSystem(), prompt });
  return { checks: settleChecks(r.json, input), usage: r.usage };
}

/** The checks worth showing: only those that found something. */
export const flaggedChecks = (checks: LawCheck[]) => checks.filter((c) => c.status === 'warn' || c.status === 'violated');

/**
 * One rewrite instruction, or null when nothing needs one. A violated rule always does; a 「warn」 does only when code
 * also found the rule's cue in the person's words (`cued`): two independent signals agreeing, not the reviewer alone.
 */
export function lawRepair(checks: LawCheck[], cued: LawId[] = []): string | null {
  const bad = checks.filter((c) => c.status === 'violated' || (c.status === 'warn' && cued.includes(c.law)));
  if (!bad.length) return null;
  // Each rule's fix is a requirement code can check afterwards where possible (sunk cost: the two fixed openings).
  const contract: Partial<Record<LawId, string>> = {
    sunk: '必须有一段以「如果今天从零开始」开头，只比较从今天起的代价和收益，并说明今天还会不会选这条路；必须有一行以「止损线：」开头，写出指标、期限和阈值。',
  };
  return `【系统校验】结论踩了这些底线，请修改后重新给出完整回答，提案保持不变：\n${bad.map((c) => `- ${lawName(c.law)}：${c.finding} 修改：${contract[c.law] ?? c.fix}`).join('\n')}\n用户没有看到你之前写的任何版本：按第一次回答来写，不要出现「仍然认为」「之前说的」这类说法。只补上缺的内容，长度不要明显增加，不要提及这次校验，也不要写这些底线的名称。`;
}
