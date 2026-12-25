/**
 * 两条路: for one decision, what the conventional path chooses and where it probably leads, next to what the user's
 * 孙学 framework chooses and where that probably leads, each with its advantages and its costs.
 *
 * The comparison is only useful if it is fair, so code enforces what a prompt alone would not:
 * - the conventional path is the one most people in this situation actually take, with the reason they take it
 *   (default bias and path dependence: Samuelson & Zeckhauser 1988; Arthur 1989), not a weak version built to lose;
 * - each side must have at least one advantage and one cost. A conventional path with no advantage, or a 孙学 path
 *   with no cost, is a straw man and the whole comparison is rejected (`settleTwoPaths` returns the reason);
 * - the 孙学 path must name which of the user's eight principles drive it, from the fixed list, at least one, each
 *   with the judgment it gives on this decision (`applied`); a name without a judgment does not count there;
 * - a 「绝不」 rule (six-laws.ts) the conventional path is said to run into needs a reason and a known id, and an
 *   empty list is a valid answer;
 * - `test` says what observable result, by when, would show each path to be the right one, so the comparison can be
 *   checked against reality and recorded in 判断簿; it is dropped when any of its four parts is missing;
 * - when the framework would choose the same as convention, that is a valid finding and is returned as
 *   `same: true` with the reason, instead of inventing a contrarian option; identical wording on both sides is
 *   treated as the same choice even if the model did not say so;
 * - every outcome is a projection, so it carries a horizon and what it rests on (a numbered piece of evidence the
 *   caller supplied, or the word 推断); citations to evidence that does not exist are removed;
 * - `conventionalWins` states the conditions under which the conventional path is the better one for this person,
 *   and is required: 孙学 is a way to reason, not a rule that the less common path wins.
 */
import { addUsage, type AiService, type ModelRef, type Usage } from '../ai/index.js';
import { userFramework } from './sunxue.js';
import { sixLaws, type LawId } from './six-laws.js';

export const principleNames = userFramework.principles.map((p) => p.name);

export interface PathSide {
  choice: string;
  /** conventional: why most people choose it. sunxue: the reasoning from the principles. */
  why: string;
  outcome: string;
  horizon: string;
  pros: string[];
  cons: string[];
  /** Numbers of the evidence items the projection rests on; empty means it is an inference. */
  evidence: number[];
  /** What follows from the first result one step later (second-order effect); may be empty. */
  secondOrder: string;
}
/** One of the user's eight principles and the concrete judgment it gives on this decision. */
export interface AppliedPrinciple { principle: string; judgment: string }
/** One of the six 「绝不」 rules a path runs into, with the reason; ids are those of six-laws.ts. */
export interface LawRisk { law: LawId; name: string; why: string }
/** How reality will show which path was right: what to look at, by when, and what each result means. */
export interface PathTest { signal: string; by: string; ifConventional: string; ifSunxue: string; /** Days from now until the check, so 判断簿 can bring it up on time; null when not given. */ days: number | null }
export interface TwoPaths {
  question: string; at: string;
  /** `laws`: the 「绝不」 rules the conventional path runs into here; empty when it runs into none. */
  conventional: PathSide & { laws: LawRisk[] };
  sunxue: PathSide & { principles: string[]; applied: AppliedPrinciple[] };
  /** True when the framework's choice is the conventional one. */
  same: boolean;
  difference: string;
  conventionalWins: string;
  firstStep: string;
  /** Null when the model gave no usable test. */
  test: PathTest | null;
  usage?: Usage;
}

const side = (extra: Record<string, unknown> = {}) => ({
  type: 'object', required: ['choice', 'why', 'outcome', 'horizon', 'pros', 'cons', 'evidence', ...Object.keys(extra)],
  properties: {
    choice: { type: 'string', description: '具体做什么，一句话' },
    why: { type: 'string' },
    outcome: { type: 'string', description: '按这条路走下去，最可能出现的结果；写具体的状态，有依据的数字就写数字' },
    horizon: { type: 'string', description: '多久之后看到这个结果，例如「1 年内」「3-5 年」' },
    pros: { type: 'array', items: { type: 'string' }, description: '1-4 条真实的好处' },
    cons: { type: 'array', items: { type: 'string' }, description: '1-4 条真实的代价或风险' },
    evidence: { type: 'array', items: { type: 'integer' }, description: '推演依据的已知信息编号；没有就留空数组，表示这是推断' },
    secondOrder: { type: 'string', description: '这个结果出现之后，接下来连带会发生什么：它让之后的哪些选择变多或变少、哪些能力或资源在积累或流失。一两句，写具体，这是推断' },
    ...extra,
  },
});

export const twoPathsSchema = {
  type: 'object', required: ['conventional', 'sunxue', 'same', 'difference', 'conventionalWins', 'firstStep', 'test'],
  properties: {
    conventional: side({ laws: { type: 'array', description: '这条路在这件事上会踩到下面哪几条底线；确实一条都不踩就留空数组，不要为了显得有问题硬找', items: { type: 'object', required: ['law', 'why'], properties: { law: { type: 'string', enum: sixLaws.map((l) => l.id), description: sixLaws.map((l) => `${l.id}=${l.name}`).join('；') }, why: { type: 'string', description: '一句话：在这件事上具体怎么踩到的' } } } } }),
    sunxue: side({ applied: { type: 'array', description: '这个选择主要依据哪几条原则，1-3 条；每条写出它在这件事上给出的具体判断，不要复述原则的定义', items: { type: 'object', required: ['principle', 'judgment'], properties: { principle: { type: 'string', enum: principleNames }, judgment: { type: 'string', description: '这条原则落到这件事上，具体说明了什么、因此该怎么做' } } } } }),
    same: { type: 'boolean', description: '按这个人的处境，孙学的选择和传统选择其实是同一个时为 true' },
    difference: { type: 'string', description: '两条路最关键的分歧在哪一个判断上，一句话；same 为 true 时写为什么这次常规选择就是对的' },
    conventionalWins: { type: 'string', description: '在什么条件下，传统的那条路对这个人反而更好；必须具体到条件' },
    firstStep: { type: 'string', description: '按孙学的选择，本周能做的、花费最小的一步，用来验证它而不是直接押上全部' },
    test: { type: 'object', description: '现实会怎样告诉这个人哪条路是对的', required: ['signal', 'by', 'ifConventional', 'ifSunxue'], properties: { signal: { type: 'string', description: '要看的一个可以观察到的指标或事实，尽量带数字' }, by: { type: 'string', description: '到什么时候看，例如「6 个月后」「2027 年 6 月」' }, days: { type: 'integer', description: '从今天算起大约多少天后看，和 by 一致，例如 6 个月后填 180' }, ifConventional: { type: 'string', description: '看到什么结果，说明传统那条路是对的' }, ifSunxue: { type: 'string', description: '看到什么结果，说明孙学那条路是对的' } } },
  },
};

const str = (x: unknown, n: number) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
const list = (x: unknown, n = 4) => (Array.isArray(x) ? x.map((v) => str(v, 200)).filter(Boolean).slice(0, n) : []);
const norm = (s: string) => s.replace(/[\s，,。.、；;：:「」“”"'（）()！!？?]/g, '');

function settleSide(raw: any, evidenceCount: number): PathSide {
  const cited = Array.isArray(raw?.evidence) ? raw.evidence.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= evidenceCount) : [];
  return { choice: str(raw?.choice, 200), why: str(raw?.why, 400), outcome: str(raw?.outcome, 500), horizon: str(raw?.horizon, 40), pros: list(raw?.pros), cons: list(raw?.cons), evidence: [...new Set<number>(cited)], secondOrder: str(raw?.secondOrder, 300) };
}

/** The model's comparison checked against the rules above; `problem` says why it was rejected. */
export function settleTwoPaths(raw: unknown, question: string, evidenceCount = 0): { ok: true; value: TwoPaths } | { ok: false; problem: string } {
  const r = (raw ?? {}) as Record<string, any>;
  const lawById = new Map(sixLaws.map((l) => [l.id as string, l]));
  const seenLaws = new Set<string>();
  // A rule the path is said to break counts only with a reason; unknown rules and repeats are dropped.
  const laws: LawRisk[] = (Array.isArray(r.conventional?.laws) ? r.conventional.laws : []).flatMap((x: any) => {
    const law = lawById.get(String(x?.law ?? ''));
    const why = str(x?.why, 200);
    if (!law || !why || seenLaws.has(law.id)) return [];
    seenLaws.add(law.id);
    return [{ law: law.id, name: law.name, why }];
  }).slice(0, 3);
  const conventional = { ...settleSide(r.conventional, evidenceCount), laws };
  // Each principle must come with what it says about this decision; a bare name (the older form, `principles`) is
  // still accepted so stored comparisons keep working, but restating the definition is not an application.
  const seenPrinciples = new Set<string>();
  const applied: AppliedPrinciple[] = (Array.isArray(r.sunxue?.applied) ? r.sunxue.applied : []).flatMap((x: any) => {
    const principle = String(x?.principle ?? '');
    const judgment = str(x?.judgment, 300);
    if (!principleNames.includes(principle) || !judgment || seenPrinciples.has(principle)) return [];
    seenPrinciples.add(principle);
    return [{ principle, judgment }];
  }).slice(0, 3);
  const named = [...new Set<string>((Array.isArray(r.sunxue?.principles) ? r.sunxue.principles : []).filter((p: unknown) => principleNames.includes(p as string)))].slice(0, 3);
  const sunxue = { ...settleSide(r.sunxue, evidenceCount), principles: applied.length ? applied.map((a) => a.principle) : named, applied };
  const t = (r.test ?? {}) as Record<string, unknown>;
  const test: PathTest | null = str(t.signal, 300) && str(t.by, 60) && str(t.ifConventional, 300) && str(t.ifSunxue, 300) ? { signal: str(t.signal, 300), by: str(t.by, 60), ifConventional: str(t.ifConventional, 300), ifSunxue: str(t.ifSunxue, 300), days: Number.isInteger(t.days) && (t.days as number) >= 7 && (t.days as number) <= 1095 ? t.days as number : null } : null;
  for (const [name, s] of [['传统路径', conventional], ['孙学路径', sunxue]] as const) {
    if (!s.choice || !s.outcome) return { ok: false, problem: `${name}缺少选择或推演结果` };
    if (!s.pros.length) return { ok: false, problem: `${name}没有写出任何好处：${name === '传统路径' ? '多数人这样选是有原因的，把真实的好处写出来' : '写出真实的好处'}` };
    if (!s.cons.length) return { ok: false, problem: `${name}没有写出任何代价：每条路都有代价，写出真实的` };
    if (!s.horizon) return { ok: false, problem: `${name}的推演没有写多久之后` };
  }
  if (!sunxue.principles.length) return { ok: false, problem: '孙学路径没有说明依据哪几条原则' };
  const sameChoice = norm(conventional.choice) === norm(sunxue.choice);
  const same = Boolean(r.same) || sameChoice;
  // 「same」 from the model is accepted even when the two sides word the choice differently: rejecting it threw away a
  // correct 「this time the usual choice is right」 twice in a row in the evaluation of 2026-11-16 (paying full social
  // insurance, phrased two ways).
  const conventionalWins = str(r.conventionalWins, 400);
  if (!conventionalWins) return { ok: false, problem: '没有写在什么条件下传统路径反而更好' };
  const difference = str(r.difference, 300);
  if (!difference) return { ok: false, problem: '没有写两条路的关键分歧' };
  return { ok: true, value: { question, at: new Date().toISOString(), conventional, sunxue, same, difference, conventionalWins, firstStep: str(r.firstStep, 300), test } };
}

const system = `你在为一个具体的人比较两条路，要求公平。
传统路径：处在这个情况下的大多数人实际会选的那条路，以及他们为什么这样选（家人和社会的期待、已经走了很久不想换、怕损失、别人都这样）。写它真实的好处，不要写成一个注定失败的稻草人。
孙学路径：按下面八条原则推理出来的选择，写明主要依据哪几条。它不等于「反着来」：如果按这个人的处境，原则推出来的就是常规选择，把 same 设为 true 并说明原因，不要硬造一个不同的选项。
八条原则：${userFramework.principles.map((p) => `${p.name}（${p.apply}）`).join('；')}
两边都要推演：按这条路走下去，多久之后、最可能是什么结果，各有哪些好处和代价。推演是预测，不是事实；有已知信息支持就在 evidence 里写编号，没有就留空。不要编造数字。
孙学路径的每条依据都要落到这件事上：这条原则在这里具体说明了什么、因此该怎么做。只复述原则的定义不算。
传统路径如果在这件事上踩到了下面的底线，指出是哪一条、怎么踩到的；一条都没踩到就留空，不要硬找：${sixLaws.map((l) => `${l.id}（${l.name}）`).join('、')}。
两边都再往后想一步：这个结果出现之后，连带会发生什么。
最后写清在什么条件下传统路径对这个人反而更好、按孙学路径本周能做的最小一步，以及一个检验：到什么时候、看哪个可以观察到的指标，出现什么结果说明哪条路是对的。使用简体中文。`;

/** One attempt, and one more with the reason when the first is rejected. Throws when both are rejected. */
export async function compareTwoPaths(ai: AiService, input: { question: string; context?: string; evidence?: string[]; feature: string; model?: ModelRef | null; signal?: AbortSignal }): Promise<TwoPaths> {
  const evidence = input.evidence ?? [];
  const prompt = `要决定的事：${input.question}${input.context?.trim() ? `\n\n这个人的情况和已知信息：\n${input.context.trim().slice(0, 5000)}` : ''}${evidence.length ? `\n\n已知信息（带编号）：\n${evidence.map((e, i) => `${i + 1}. ${e.slice(0, 400)}`).join('\n')}` : ''}`;
  let usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const add = (u?: Usage) => { usage = addUsage(usage, u); };
  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    let r: Awaited<ReturnType<AiService['generate']>>;
    try {
      r = await ai.generate({ feature: input.feature, model: input.model ?? null, signal: input.signal, schema: twoPathsSchema, maxTokens: 3500, lens: 'none', system,
        prompt: attempt && problem ? `${prompt}\n\n上一次的对比不合格：${problem}。请改正后重新给出完整的对比。` : prompt });
    } catch (error) {
      // A failed model call (seen with the CLI provider: the run ended in a tool call, 1 of 12 and 2 of 6 in the
      // evaluations of 2026-11-16) gets the second attempt like a rejected comparison does; the last error is thrown.
      if (input.signal?.aborted || attempt === 1) throw error;
      continue;
    }
    add(r.usage);
    const settled = settleTwoPaths(r.json, input.question, evidence.length);
    if (settled.ok) return { ...settled.value, usage };
    problem = settled.problem;
  }
  throw Object.assign(new Error(`没有得到公平的两条路对比（${problem}），请换一个模型或补充情况后重试`), { code: 'TWO_PATHS_UNFAIR' });
}

/** Markdown for places that only show text. */
export function twoPathsMarkdown(t: TwoPaths) {
  const block = (title: string, s: PathSide, extra = '') => `**${title}：${s.choice}**${extra}\n${s.why}\n- 推演（${s.horizon}）：${s.outcome}${s.evidence.length ? `（依据 ${s.evidence.join('、')}）` : '（推断）'}\n- 好处：${s.pros.join('；')}\n- 代价：${s.cons.join('；')}`;
  const more = (s: PathSide) => (s.secondOrder ? `\n- 再往后一步：${s.secondOrder}` : '');
  const conventional = `${block('传统路径', t.conventional)}${more(t.conventional)}${t.conventional.laws?.length ? `\n- 会踩到的底线：${t.conventional.laws.map((l) => `${l.name}（${l.why}）`).join('；')}` : ''}`;
  const sunxue = `${block('孙学路径', t.sunxue, `（${t.sunxue.principles.join('、')}）`)}${more(t.sunxue)}${t.sunxue.applied?.length ? `\n- 原则怎么用在这件事上：${t.sunxue.applied.map((a) => `${a.principle}：${a.judgment}`).join('；')}` : ''}`;
  return [conventional, sunxue, `**关键分歧**：${t.difference}`, `**什么时候传统路径更好**：${t.conventionalWins}`, t.firstStep ? `**本周的最小一步**：${t.firstStep}` : '', t.test ? `**怎么知道哪条路对**：${t.test.by}看「${t.test.signal}」。\n- 说明传统路径是对的：${t.test.ifConventional}\n- 说明孙学路径是对的：${t.test.ifSunxue}` : ''].filter(Boolean).join('\n\n');
}
