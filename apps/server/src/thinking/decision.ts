/**
 * Decision questions (career, money, housing, business, health choices) go through extra, checkable steps instead of a
 * single answer from the model's memory. Each step was measured in isolated experiments (documented outside the repo):
 * - routing with one cheap call: 29/30 correct, stable across runs;
 * - when the person's situation is unknown, branch on the two conditions that decide it instead of one default answer;
 * - for questions decided by current market conditions, name the numbers that decide this person's outcome first,
 *   then look them up in sources that are not selling anything, before answering;
 * - statistics in the answer must come from that evidence; unsourced ones are removed in one repair pass.
 * Ordinary questions (writing, explaining, logging) skip all of this.
 */
import { addUsage, type AiService, type ModelRef, type Usage } from '../ai/index.js';
import { AiError } from '../ai/types.js';
import { today } from '../http.js';
import { feasibilityWithoutOutcome, gradeSource } from '../research/source-tiers.js';
import { checkedBaseRate, type Adjudication } from '../research/adjudicate.js';
import { publicQuery } from '../research/reality.js';
import { sunkCostArgued } from './six-laws.js';
import { premortemItems, settlePremortem } from './premortem.js';
import { calcContext, computeDecision, settlePick, type CalcInput, type CalcResult } from './decision-calc.js';

export type DecisionKind = 'market' | 'personal';
export interface DecisionEvidence { claim: string; reality: string; source: string; date: string; dataType: '官方统计' | '大样本数据' | '研究' | '亲历者' | '观点' | '转述'; stake: boolean; tilt?: 'optimistic' | 'pessimistic' | 'neutral'; counter?: string }

/**
 * Optimistic evidence is admissible as a basis only when it is close to the outcome, has no stake behind it, and was
 * checked against counter-evidence; this is decided from the evidence's own fields, not from its wording.
 */
export function admissibleOptimism(e: DecisionEvidence, now = today()) {
  if (e.tilt !== 'optimistic') return true;
  // Same time rule as the map adjudication: good news measured two or more years ago, or undated, is not current.
  const year = Number(String(e.date ?? '').match(/(?:19|20)\d{2}/)?.[0] ?? NaN);
  if (!(Number(now.slice(0, 4)) - year < 2)) return false;
  return !e.stake && ['官方统计', '大样本数据', '研究'].includes(e.dataType) && Boolean(e.counter?.trim());
}
export interface DecisionPrep {
  kind: DecisionKind;
  situationKnown: boolean;
  decisive: string[];
  evidence: DecisionEvidence[];
  /** Overall success or failure rate of the closest reference class, with a checkable source; null when none was found. */
  baseRate?: Adjudication['baseRate'];
  /** Why there is no evidence, shown to the model so it says so instead of answering from memory. */
  evidenceNote: string;
  analysis: string;
  /** The decision computed by code from sourced inputs (decision-calc.ts); null when the options could not be put in numbers. */
  calc?: CalcResult | null;
  /** Tokens and cost of the routing, reality check and analysis calls, so the reply reports the whole cost. */
  usage: Usage;
}

/** Cheap pre-filter so ordinary messages never pay for the classifier call. */
export function looksLikeDecision(text: string) {
  // Going on or quitting is a decision too (「考了三年……打算再考一年」 was answered without the decision steps, 2026-11-14).
  if (sunkCostArgued(text) || /再(?:考|试|干|做|坚持|读|拼)(?:一|两|1|2)?年|继续(?:考|做|干|读|坚持|投入)|要不要放弃|该不该放弃|上岸|公务员|考编/.test(text)) return true;
  return /要不要|该不该|应不应该|值不值得|值得.{0,6}吗|前景|好找工作|还能(做|干|赚)|能不能(做|干|赚|找)|划算|还有机会|怎么选|选.{1,12}还是|转行|辞职|跳槽|考研|考公|买房|卖房|创业|入行|投资.{0,6}吗|加盟|回本|开(一家|个|家)?[^，。？?]{0,6}店/.test(text);
}

const routeSchema = {
  type: 'object', required: ['kind', 'situationKnown'],
  properties: {
    kind: { type: 'string', enum: ['market', 'personal', 'none'] },
    situationKnown: { type: 'boolean', description: '对话里是否已经给出了决定这个问题的处境：个人去留（工作、升学、转行）看年龄、收入或存款能撑多久、负债、家庭责任、相关经验中至少两项；开店、加盟、投资这类生意看投入金额、地点、主要成本（租金、人工）、相关经验中至少两项' },
  },
};

const routeSystem = `把用户最新的问题分成三类之一：
- market：用户在做一个决定，而结论主要取决于外部现实的当前状况（就业市场、行业竞争、价格走势、某个生意现在还能不能做）。
- personal：用户在做一个决定，而结论主要取决于他自己的处境（钱、家庭、目标、风险承受），外部数据不是关键。
如果决定是进入某个行业、职业或生意（转行做 X、出来做 X、去做 X），而 X 现在的竞争和需求会明显影响结论，即使问法是「要不要」，也算 market。
- none：不是在做决定（写东西、解释概念、记录、提醒、闲聊），或者是常识明确的安全问题（例如身体急症）。`;

const pulseSchema = {
  type: 'object', required: ['decisive', 'baseRate', 'evidence'],
  properties: {
    baseRate: {
      type: 'object', required: ['referenceClass', 'rate', 'source'],
      description: '和提问者处境最接近的一类人或事，整体的成功率或失败率；找不到可靠数字时 rate 写「未找到」，不要编',
      properties: { referenceClass: { type: 'string' }, rate: { type: 'string' }, source: { type: 'string', description: '来源和测量时间' } },
    },
    decisive: { type: 'array', items: { type: 'string' }, description: '对提问的人最能决定结果的 2-3 个数字（他会直接面对的竞争和代价），不是行业规模或长期预测' },
    evidence: {
      type: 'array',
      items: {
        type: 'object', required: ['claim', 'reality', 'source', 'date', 'dataType', 'stake'],
        properties: {
          claim: { type: 'string', description: '常见说法或要查的数字' },
          reality: { type: 'string', description: '查到的真实情况，带数字和口径' },
          source: { type: 'string', description: '来源名称和链接；找不到原文写「转引，未见原文」' },
          date: { type: 'string', description: '数据的统计时间（不是文章发布的时间；2026 年的文章常引用 2023 年的数据），写年份或年月' },
          dataType: { type: 'string', enum: ['官方统计', '大样本数据', '研究', '亲历者', '观点', '转述'] },
          stake: { type: 'boolean', description: '发布方是否因为读者相信这个说法而获益（卖课、招生、招聘或平台流量）' },
          tilt: { type: 'string', enum: ['optimistic', 'pessimistic', 'neutral'], description: 'optimistic：让这条路看起来更容易、更快、更赚钱；pessimistic：更难或风险更大' },
          counter: { type: 'string', description: '对乐观说法专门搜到的反面证据（亲历者的失败、对数据的批评、更新的数字），带来源；没搜到写「未找到」' },
        },
      },
    },
  },
};

const pulseSystem = () => `你在回答前做一次快速现实核查，今天是 ${today()}。必须联网，只看最近 12 个月的数据。
先写出对提问的人最能决定结果的 2-3 个数字，并找出和他处境最接近的一类人整体的成功率或失败率（基础比率），再去查它们，然后核对这个问题上最常见的 2-3 条说法。
来源按顺序优先：官方统计（统计局、劳工统计局、纽约联储、人社部和招考机构的公告）；招聘平台和咨询机构自己发布的研究报告原文；同行评审研究；亲历者社区（一亩三分地、牛客、脉脉、知乎的求职复盘、Reddit、Blind）。不要用培训机构、留学中介、营销博客和内容农场。
对每条让这条路看起来更容易、更快、更赚钱的说法，专门再搜一次反面证据（「失败」「后悔」「找不到」「劝退」「真实情况」，英文 regret、reality、struggling），把结果写进 counter；成功者更爱发帖、卖方更爱宣传，所以乐观说法要更严格，亲历者的坏结果即使是少数也要记下。
口径或时间不同的数字不要放在一起比较。搜索词只用行业、岗位、城市级别、年份这类公共信息，不要放入提问者的年龄、收入、家庭、健康等个人信息。`;

const analysisSchema = { type: 'object', required: ['notes'], properties: { notes: { type: 'string' } } };

const analysisPrompt = (question: string, kind: DecisionKind) => `问题：${question}
逐项写内部分析，总共不超过 400 字，每项要具体，能用数字就用数字，估算写出算式，不知道就写「不确定」：
1. 大多数人和普通 AI 会怎么答（一句）。
2. 谁在推动这个选择、谁收钱，他们的利益和提问者哪里不一致。
3. ${kind === 'market' ? '先写走完这条路以后要赢的终点（哪类岗位、客户、收入），再写在终点和多少同类的人竞争（同期走完同一条路、拿同样学历证书技能的人对比终点的需求），这个人在终点凭什么胜出；入口门槛和录取率另写，只算进入成本和通过概率。' : '他输得起什么、输不起什么：现金能撑几个月、负债、家庭责任。'}
4. 账：投入（钱、时间、放弃的收入）、可能的回报、回报周期，写出算式。
5. 在什么条件下第 1 条的答案是错的。
6. 结论会因哪两个处境条件而相反，以及出现什么数字时应该改判（指标、阈值、期限）。`;

const num = { type: 'number' };
const calcSchema = {
  // premortem is required: optional, Haiku left it out in a real run (2026-11-14) and no stop line reached the answer.
  type: 'object', required: ['applicable', 'unit', 'tolerance', 'options', 'premortem'],
  properties: {
    applicable: { type: 'boolean', description: '这个决定能否比较 2-4 个具体方案的代价和结果；纯信息问题、无法量化的价值选择填 false' },
    unit: { type: 'string', description: '所有数值的统一单位：能用钱衡量就用「万元」，否则用「分」（0-100 的主观满意度，会被标为主观）' },
    tolerance: { type: ['number', 'null'], description: '这个人最多能承受的损失（单位同上，正数）；只能来自他自己说的现金、存款、负债，不知道填 null' },
    premortem: { type: 'array', description: '事前验证：对每个方案（「不做 / 维持现状」除外）各写 1-2 条，假设一年后它已经失败', items: { ...premortemItems, required: ['option', ...premortemItems.required], properties: { option: { type: 'string', description: '方案名，和 options 里一致' }, ...premortemItems.properties } } },
    options: {
      type: 'array', description: '2-4 个方案，必须包括「不做 / 维持现状」，以及一条不是社会默认答案、但有依据的路径',
      items: {
        type: 'object', required: ['name', 'prior', 'guess', 'evidence', 'success', 'middle', 'failure', 'middleShare', 'cost', 'maxLoss', 'reversible', 'signalMonths'],
        properties: {
          name: { type: 'string', description: '方案名，2-12 字，回答里会用同一个名字' },
          prior: { type: ['object', 'null'], description: '同类整体的成功率（参照类）；只能来自现实核查里的数字，写明编号；没有就填 null', required: ['referenceClass', 'rate', 'source'], properties: { referenceClass: { type: 'string' }, rate: { type: 'number', description: '0-1' }, source: { type: 'string', description: '例如「核查[2]」' } } },
          guess: { type: 'number', description: '没有参照类时你对成功率的估计（0-1）；有参照类时照抄参照类的值' },
          evidence: { type: 'array', description: '让这个人比同类平均更容易或更难成功的具体事实，每条一个似然比：1=没有区别，2=这个事实在成功者里比在失败者里常见一倍，0.5=相反；通常在 0.5-2 之间，超过 3 需要非常硬的证据', items: { type: 'object', required: ['fact', 'ratio', 'source'], properties: { fact: { type: 'string' }, ratio: num, source: { type: 'string', description: '「用户自述」「核查[n]」或「估计」' } } } },
          success: { ...num, description: '成功时从今天起的总收益（单位同上）' },
          middle: { ...num, description: '一般情况的总收益' },
          failure: { ...num, description: '失败时的总收益（可以为负）' },
          middleShare: { ...num, description: '没成功的情况里，落在「一般」而不是「失败」的比例（0-1）' },
          cost: { ...num, description: '从今天起还要付出的成本（钱，或按他的收入折算的时间）；已经花掉的钱和时间不能算进来' },
          maxLoss: { ...num, description: '最坏情况下会损失多少（正数）' },
          reversible: { type: 'boolean', description: '一年内能否以较小代价退回' },
          signalMonths: { ...num, description: '多少个月后能看到是否行得通的第一个信号' },
        },
      },
    },
  },
};

const calcSystem = `你在为一个决定准备计算输入，不直接回答用户。数字只填有依据的：现实核查里的数字写编号，用户说过的写「用户自述」，其余写「估计」。
所有收益和成本都只从今天起算：已经投入的时间和钱是沉没成本，不能出现在任何字段里，也不能作为方案更好的理由。
成功率先从同类整体的比例出发，再用似然比按这个人的具体条件调整，不要直接给一个拍脑袋的概率。
事前验证：假设一年后某个方案已经失败，写出最可能的原因、最早能看到的信号和带数字的止损线。使用简体中文。`;

/** Sourced inputs for the decision calculation; code does the arithmetic. Null when the decision is not comparable. */
async function prepareCalc(ai: AiService, model: ModelRef | null | undefined, signal: AbortSignal | undefined, question: string, recent: string, evidence: DecisionEvidence[], baseRate: Adjudication['baseRate']) {
  const facts = evidence.map((e, i) => `[${i + 1}] ${e.claim} → ${e.reality}（${e.source}，${e.date}）`).join('\n');
  const r = await ai.generate({ feature: 'chat', model, signal, lens: 'none', writing: false, schema: calcSchema, maxTokens: 2500, system: calcSystem,
    prompt: `问题：${question}\n\n最近的对话：\n${recent.slice(-1500)}\n\n现实核查：\n${facts || '（没有）'}${baseRate ? `\n同类整体：${baseRate.referenceClass}：${baseRate.rate}（${baseRate.source}）` : ''}` });
  const out = r.json as (Omit<CalcInput, 'pick'> & { applicable?: boolean }) | null;
  if (!out?.applicable || !Array.isArray(out.options) || out.options.length < 2) return { calc: null, usage: r.usage };
  const calc = computeDecision({ unit: String(out.unit || '分'), tolerance: typeof out.tolerance === 'number' ? out.tolerance : null, options: out.options, pick: '' });
  // The pre-mortem is asked for every option because the best one is known only after the computation; keep the best's.
  const rawList = (out as unknown as { premortem?: unknown }).premortem;
  const raw = Array.isArray(rawList) ? (rawList as { option?: string }[]) : [];
  const premortem = calc.best ? settlePremortem(raw.filter((p) => typeof p?.option === 'string' && (p.option.includes(calc.best!) || calc.best!.includes(p.option)))) : [];
  return { calc: premortem.length ? { ...calc, premortem } : calc, usage: r.usage };
}

/**
 * The option a reply recommends: the first option name in its opening (the judgment comes first). A reply that branches
 * on the person's situation recommends nothing single, so it returns null and no consistency check is made.
 */
export function pickedOption(reply: string, calc: CalcResult) {
  const opening = reply.slice(0, 160);
  let at = Infinity, name: string | null = null;
  for (const o of calc.options) {
    const i = opening.indexOf(o.name);
    if (i >= 0 && i < at) { at = i; name = o.name; }
  }
  return name;
}
const overrideCue = /数字(?:之外|以外|没有体现|没算进)|计算(?:之外|没有考虑|没算)|算账之外|不只看(?:钱|数字)/;

/** The calculation as shown under the reply: its pick and consistency settled from what the reply recommends. */
export function finalCalc(reply: string, calc: CalcResult): CalcResult {
  const agreement = calcAgreement(reply, calc);
  return agreement ? settlePick(calc, agreement.pick, agreement.override ? '回答写了数字之外的理由' : undefined) : calc;
}

/** Whether the reply's recommendation agrees with the computation; null when there is nothing single to compare. */
export function calcAgreement(reply: string, calc: CalcResult): { pick: string; best: string; agrees: boolean; override: boolean } | null {
  const pick = pickedOption(reply, calc);
  if (!pick || !calc.best) return null;
  const override = overrideCue.test(reply);
  return { pick, best: calc.best, agrees: pick === calc.best, override };
}

// The same question asked again within a day reuses its reality check: about 30 seconds and a few cents saved each time.
const PULSE_TTL_MS = 24 * 3600_000;
const pulseCache = new Map<string, { at: number; decisive: string[]; evidence: DecisionEvidence[]; baseRate: Adjudication['baseRate'] }>();

/**
 * Kinds of personal situation a message states outright: age, income, savings or money to invest, debt, a rent or
 * running cost, a place, years of experience. Two or more mean the situation is known even when the router says
 * otherwise (it judged the same 40 万 / 三线城市 / 月租 8000 question both ways in the chat eval).
 */
const situationKinds: RegExp[] = [
  /\d{2}\s*岁/,
  /(月薪|年薪|收入|工资|年包|税后)[^，。,；;]{0,6}\d/,
  /(存款|积蓄|本金|预算|投入|手里有|存了)[^，。,；;]{0,6}\d|\d[\d.]*\s*万\s*(存款|积蓄|本金|预算)/,
  /房贷|车贷|负债|欠款|没有贷款|无贷款|没有房贷/,
  /(月租|租金|房租|成本|加盟费)[^，。,；;]{0,6}\d/,
  /[一二三四五]线城市|县城|老家|北京|上海|广州|深圳|杭州|成都|南京|武汉|西安|重庆|苏州|天津|长沙|郑州|学校门口|商场|社区/,
  /(做了|工作了?|干了|已经)\s*\d+\s*年|\d+\s*年(的)?(工作|经验|运营|开发|销售|教龄)/,
];
export function situationSlots(text: string) {
  return situationKinds.filter((re) => re.test(text)).length;
}

/** Questions about a market (jobs, pay, a trade, a business, an exam's odds) that a web check will be needed for. */
const marketCue = /前景|好找工作|找工作|就业|岗位|行业|薪资|工资|收入|市场|开店|加盟|回本|赚钱|考研|考公|上岸|转行|入行|创业|房价|买房|卖房|留学|移民|值不值得/;

export async function prepareDecision(ai: AiService, model: ModelRef | null | undefined, question: string, recent: string, signal?: AbortSignal, onStage?: (label: string) => void): Promise<DecisionPrep | null> {
  // The web check needs only the question, so for a clearly market-type question it starts while the question is being
  // classified, and is cancelled when the classification says no check is needed (6.2). Personal questions are never
  // searched: a question with private terms, or without a market cue, waits for the classification as before.
  const cacheKey = `${JSON.stringify(model ?? null)}|${question.replace(/\s+/g, '')}`;
  const cached = pulseCache.get(cacheKey);
  const fresh = Boolean(cached && Date.now() - cached.at < PULSE_TTL_MS);
  const pulseAbort = new AbortController();
  const stopPulse = () => pulseAbort.abort();
  signal?.addEventListener('abort', stopPulse, { once: true });
  const startPulse = () => ai.generate({ feature: 'chat', model, signal: pulseAbort.signal, lens: 'none', writing: false, schema: pulseSchema, maxTokens: 4000, web: { maxTurns: 6 }, system: pulseSystem(), prompt: `问题：${question}` })
    .then((r) => ({ ok: true as const, r }), (error: unknown) => ({ ok: false as const, error }));
  const speculate = !fresh && publicQuery(question) && marketCue.test(question);
  let pulse = speculate ? startPulse() : null;
  let routed: Awaited<ReturnType<AiService['generate']>>;
  try {
    routed = await ai.generate({ feature: 'chat', model, signal, lens: 'none', writing: false, schema: routeSchema, maxTokens: 300, system: routeSystem, prompt: `最近的对话：\n${recent.slice(-1500)}\n\n最新的问题：${question}` });
  } catch (error) { stopPulse(); throw error; }
  let usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const add = (u?: Usage) => { usage = addUsage(usage, u); };
  add(routed.usage);
  const route = (routed.json ?? {}) as { kind?: string; situationKnown?: boolean };
  if (route.kind !== 'market') stopPulse();
  if (route.kind !== 'market' && route.kind !== 'personal') return null;
  const kind = route.kind;
  const tasks: Promise<unknown>[] = [];
  let decisive: string[] = [], evidence: DecisionEvidence[] = [], evidenceNote = '', baseRate: Adjudication['baseRate'] = null;
  if (kind === 'market' && fresh && cached) {
    onStage?.('使用最近核对过的数据，分析利弊和代价');
    ({ decisive, evidence, baseRate } = cached);
  } else if (kind === 'market') {
    onStage?.('联网核对最新数据和反面证据（通常要 1 分钟左右）');
    pulse ??= startPulse();
    tasks.push(pulse.then((settled) => { if (!settled.ok) throw settled.error; return settled.r; })
      .then((r) => {
        add(r.usage);
        const out = (r.json ?? {}) as { decisive?: string[]; evidence?: DecisionEvidence[]; baseRate?: unknown };
        decisive = (out.decisive ?? []).slice(0, 3);
        baseRate = checkedBaseRate(out.baseRate);
        evidence = (out.evidence ?? []).slice(0, 10).map((e) => ({ ...e, ...gradeSource(`${e.source} ${e.claim}`, e.dataType, e.stake) }));
        onStage?.('核对完成，正在汇总证据');
        if (!evidence.length) evidenceNote = '这次现实核查没有找到可靠的近期证据。';
        else { pulseCache.set(cacheKey, { at: Date.now(), decisive, evidence, baseRate }); if (pulseCache.size > 100) pulseCache.delete(pulseCache.keys().next().value!); }
      })
      .catch((error) => {
        if (signal?.aborted) throw error;
        evidenceNote = error instanceof AiError && error.code === 'WEB_UNSUPPORTED'
          ? '当前模型不能联网，这次没有做现实核查。'
          : `这次现实核查没有完成（${(error as Error).message.slice(0, 80)}）。`;
      }));
  }
  let analysis = '';
  if (kind === 'personal') onStage?.('分析利弊和代价');
  tasks.push(ai.generate({ feature: 'chat', model, signal, lens: 'coach', schema: analysisSchema, maxTokens: 1500, system: '你在为一个回答做准备，不直接回答用户。使用简体中文。不要使用任何方法论的名称或术语。', prompt: analysisPrompt(question, kind) })
    .then((r) => { add(r.usage); analysis = String(((r.json ?? {}) as { notes?: unknown }).notes ?? '').slice(0, 1500); })
    .catch((error) => { if (signal?.aborted) throw error; }));
  await Promise.all(tasks);
  signal?.removeEventListener('abort', stopPulse);
  // The calculation needs the checked evidence, so it runs after it. A failed calculation leaves the answer as before.
  let calc: CalcResult | null = null;
  onStage?.('把方案放进同一张账里计算');
  try {
    const c = await prepareCalc(ai, model, signal, question, recent, evidence, baseRate);
    add(c.usage);
    calc = c.calc;
  } catch (error) { if (signal?.aborted) throw error; }
  return { kind, situationKnown: Boolean(route.situationKnown) || situationSlots(`${recent}\n${question}`) >= 2, decisive, evidence, baseRate, evidenceNote, analysis, calc, usage };
}

/** Context added to the chat system prompt for a decision question. */
export function decisionContext(prep: DecisionPrep) {
  const parts = ['## 这是一个需要下判断的决定'];
  parts.push('第一句给出明确判断。判断要建立在对这个人有决定性的条件或数字上；行业总量、长期预测和平均薪资只能作背景，不能用来得出「有前景」这类结论。说某条路「容易进」「门槛低」，必须有结果侧证据（每岗投递数、回复率或面试率、录取率、应届生失业率、亲历者从投递到 offer 的记录）；入门级岗位占比只是供给侧数字，不能单独说明好进。');
  if (!prep.situationKnown) parts.push('提问者没有说明自己的处境：不要给对所有人都一样的默认答案。先用一句话说明结论取决于哪 2 个条件，再分别写「如果你……（具体条件）：建议……」「如果你……：建议……」，每个分支给明确判断和第一步，同时用 ask 把这 2 个条件问出来（优先选择题，最多 3 个），reply 里不要再把问题列一遍。');
  if (prep.kind === 'market') {
    if (prep.evidence.length) {
      parts.push(`决定性数字：${prep.decisive.join('；') || '（未列出）'}`);
      parts.push(prep.baseRate
        ? `同类整体结果（先验）：${prep.baseRate.referenceClass}：${prep.baseRate.rate}（${prep.baseRate.source}）。说他的胜算时先从这个比例出发，再按他的条件说明为什么更高或更低。`
        : '没有找到同类整体的成功率或失败率：说胜算时直说缺少这个数字，不要用个例估计比例；同时告诉他怎么自己算出来：用哪两个公开数字相除、去哪里找（例如当地招聘公告里的招录人数 ÷ 报名或过审人数），这一步本身就是他的第一步。');
      parts.push(`近期现实核查（${today()}）：\n${prep.evidence.map((e, i) => `${i + 1}. ${e.claim} → ${e.reality}（${e.source}，${e.date}，${e.dataType}${e.stake ? '，发布方有利益' : ''}）${e.tilt === 'pessimistic' ? '【坏结果，作为风险必须写出】' : ''}${admissibleOptimism(e) ? '' : '【乐观说法，未通过检验：不能作为依据，只能作为「有人这样说」并指出缺少什么证据】'}${e.counter && e.counter !== '未找到' ? `；反面证据：${e.counter}` : ''}`).join('\n')}`);
      parts.push('自己根据用户给的数字或核查数字算出来的数，写出算式，例如「月租 8000×12＝9.6 万」「40 万 ÷ 1.7 万 ≈ 24 个月」；不写算式的统计数字只能来自核查。');
      parts.push('用到上面某条核查时，在那句话末尾写它的编号，例如「……失业率 18.9%[2]」，系统会在回答下面列出来源；不要编造编号，没用到核查的句子不写编号。');
      parts.push('规划按较坏情况做：先说如果他的结果落在比一般人更差的四分之一会怎样、他是否承受得起，再说一般情况；不要用成功者的结果代表他会得到的结果。');
      parts.push('使用规则：核查和常见说法冲突时以核查为准，并直说常见说法错在哪里；只由「观点」或「转述」支持、或只由有利益的发布方支持的说法，不能单独作为结论依据，引用时写明是谁说的；统计数字只能来自上面的核查，并写出来源和时间；核查里没有的统计数字不要写。用到的关键证据，都要接着说明它意味着什么：为什么会这样（背景和机制）、对这个人的处境意味着什么、他因此该怎么调整。不要只报一个数字或只提一句「据调研」。');
    } else {
      parts.push(`${prep.evidenceNote || '这次没有现实核查结果。'}在回答里明确告诉用户这一点，市场现状相关的判断写成条件式，并告诉他怎么自己查（例如在招聘网站上筛 0-2 年经验的岗位并计数）。不要凭记忆写具体的市场统计数字。`);
    }
  }
  parts.push('写出改判条件：什么指标在什么期限内达到什么阈值，就应该改变做法（例如「投 60 份、面试率低于 5%，就改投分析岗」）。条件有明确期限时，同时提出一个 add_tasks 提议，标题把条件写全：「复查：（指标）是否（达到阈值），是则（改成什么）」，不要写「是否达到改判条件」这种空标题，dueInDays 等于期限的天数，让用户到时回看；用户确认后才会生效。');
  // In the comparison with a single plain model call (evals/chat/pipeline-vs-plain.ts, 2026-11-16) the pipeline's answers
  // had a numeric stop condition 5 times out of 6 against 0, but a step for this week only once against twice: the
  // analysis crowded out the action.
  parts.push('回答的最后单独写一段「这周先做」：一件这周就能做完、花费最小、做完能让这个判断更有把握的事，写清具体做什么、找谁或查什么、做到什么程度算完成。不要写「多了解」「再想想」这类没有动作的话。');
  if (prep.calc) parts.push(`${calcContext(prep.calc)}\n第一句的判断里，用上面的方案名称写出你推荐哪一个。`);
  if (prep.analysis) parts.push(`内部分析（只用来思考，不要提到它，不要照搬里面的条目编号）：\n${prep.analysis}`);
  return parts.join('\n\n');
}

/** Method names that must not appear in replies; ordinary words like 增量 or 赢面 are fine. */
const methodTerms = /先探图|价值断点|先自由[，,、]?后财富|Small Ego|时代\s*[×x]\s*处境|孙学|非对称竞争|长期复利主义|实践检验论|动态发展观|结构性思维/;

const statistic = /(?<![\d.])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(%|万|亿|美元|元|倍|个岗位|人)/g;

/**
 * Statistics in the reply that are not in the evidence. Advice counts (「看 30 个岗位」) carry no matched unit and pass.
 * Numbers the user stated (`said`: their own messages, e.g. 「月薪 1.4 万，存款 15 万」) are their facts, not invented
 * statistics: without this the check asked the model to delete the user's own figures (chat eval timing, 2026-11-13).
 */
export function unsourcedStatistics(reply: string, evidence: DecisionEvidence[], said = '') {
  const pool = (JSON.stringify(evidence) + said).replace(/,/g, '');
  const out = new Set<string>();
  for (const m of reply.matchAll(statistic)) {
    const value = m[1].replace(/,/g, '');
    const before = reply.slice(Math.max(0, (m.index ?? 0) - 6), m.index ?? 0);
    if (/看|投|收集|读|做|找|问|记录|准备|至少/.test(before)) continue;
    // Arithmetic with its formula written out (「8000 元×12＝9.6 万」「40 万 ÷ 1.7 万 ≈ 24 个月」) is a calculation, not a
    // claim: an operand is followed by an operator, a later operand follows one, a result follows an operator and then =/≈.
    const at = m.index ?? 0;
    const after = reply.slice(at + m[0].length, at + m[0].length + 3);
    const lead = reply.slice(Math.max(0, at - 16), at);
    if (/^\s*[×÷*]/.test(after) || /[×÷*]\s*$/.test(lead) || /[×÷*][^。；，,\n]*[=＝≈]\s*$/.test(lead)) continue;
    if (!pool.includes(value)) out.add(`${m[1]}${m[2]}`);
  }
  return [...out];
}

/** Branches start a sentence or line with 如果 (「如果你……」「如果父母……」「如果家里……」). */
export function branchCount(reply: string) {
  return (reply.match(/(?:^|[。！？\n])\s*(?:\*\*)?如果/g) ?? []).length;
}

/** Problems a decision reply must not have; each becomes one instruction for a single rewrite. */
export interface CitedSource { n: number; source: string; date: string; dataType: DecisionEvidence['dataType']; stake: boolean; weak: boolean }

/**
 * The reality-check entries a reply cites as [n]: the list shown under the reply, with markers that point to no entry
 * removed. 「weak」 marks optimistic evidence that did not pass the checks (admissibleOptimism).
 */
export function citedSources(reply: string, evidence: DecisionEvidence[]): { reply: string; sources: CitedSource[] } {
  const used = new Set<number>();
  const cleaned = reply.replace(/\[(\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)\]/g, (_, list: string) => {
    const valid = list.split(/[,，、]/).map((x) => Number(x.trim())).filter((n) => n >= 1 && n <= evidence.length);
    valid.forEach((n) => used.add(n));
    return valid.map((n) => `[${n}]`).join('');
  });
  const sources = [...used].sort((x, y) => x - y).map((n) => {
    const e = evidence[n - 1];
    return { n, source: String(e.source ?? '').slice(0, 120), date: String(e.date ?? '').slice(0, 40), dataType: e.dataType, stake: Boolean(e.stake), weak: !admissibleOptimism(e) };
  });
  return { reply: cleaned, sources };
}

/** Start of the unverified-statistics problem; the chat agent lists those figures as estimates instead of rewriting. */
export const UNSOURCED_PREFIX = '这些统计数字不在现实核查里';

/** 「这周先做」 (or 「本周先做」) followed by at least a short concrete sentence. */
export function hasWeekStep(reply: string) {
  const m = /(?:这周|本周)先做[*：:\s]*([^\n]*(?:\n(?!\s*\n)[^\n]*)*)/.exec(reply);
  return Boolean(m && m[1].replace(/[\s*#>\-：:]/g, '').length >= 8);
}

export function decisionProblems(reply: string, prep: DecisionPrep, asked = true, said = '') {
  const problems: string[] = [];
  if (!prep.situationKnown && !asked) problems.push('提问者没有说明处境：用 ask 把决定结论的 2 个条件问出来（优先选择题，最多 3 个），reply 里的分支保留');
  if (!prep.situationKnown && branchCount(reply) < 2) problems.push('提问者没有说明处境，回答需要两个「如果你……（具体条件）：建议……」分支，每个分支给判断和第一步');
  const easy = feasibilityWithoutOutcome(reply);
  if (easy) problems.push(`这句话只用岗位占比、市场规模这类供给侧数字就说「容易进入」：「${easy}」。改成有结果侧证据（投递数、面试率、录取率、失业率、亲历者记录）的判断，没有就写明缺少这类证据`);
  const term = reply.match(methodTerms)?.[0];
  if (term) problems.push(`回答里出现了方法论的名称「${term}」，改成具体做法`);
  // The recommendation must agree with the code's computation, or say what the numbers leave out (only for a single
  // recommendation: a reply that branches on an unknown situation is not compared).
  const agreement = prep.calc && prep.situationKnown ? calcAgreement(reply, prep.calc) : null;
  if (agreement && !agreement.agrees && !agreement.override) problems.push(`回答推荐「${agreement.pick}」，但决策计算里「${agreement.best}」更好（期望值和坏情况见计算）。要么改为推荐「${agreement.best}」，要么写出数字之外的理由`);
  // A full recommendation ends with one step for this week. The pipeline-vs-plain comparison (2026-11-16) found the
  // pipeline's answers weaker on the next step than a plain call; the prompt alone left it out in 1 of 9 answers.
  // Answers to an unknown situation branch instead and are not held to it.
  if (prep.situationKnown && reply.trim().length > 200 && !hasWeekStep(reply)) problems.push('回答最后缺少「这周先做」：单独写一段，一件这周就能做完、花费最小、做完能让判断更有把握的事，写清做什么、找谁或查什么、做到什么程度算完成');
  if (prep.kind === 'market' && prep.evidence.length) {
    const unsourced = unsourcedStatistics(reply, prep.evidence, said);
    if (unsourced.length) problems.push(`${UNSOURCED_PREFIX}：${unsourced.slice(0, 8).join('、')}。删掉，或者改成不带数字的说法并注明「未核实」；由核查数字推算出来的保留并写出算式`);
  }
  return problems;
}
