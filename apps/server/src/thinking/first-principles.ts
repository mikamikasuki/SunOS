/**
 * First-principles analysis as a small agent pipeline, shared by maps, chat, briefs and workflows.
 *
 *   1. 拆解与挑战  what counts as winning; the facts that cannot be broken down further (each with why, and its
 *                 evidence); the basic quantities with values and sources; the conventional beliefs, each tested
 *                 against those facts.
 *   1b. 理论检索  14-24 candidate theories for this case from every discipline, in or beyond the catalogue (beyond it
 *                 only with an origin; with a web search when the caller allows one, so origins can carry a url).
 *   2. 多学科透视  10-16 lenses from at least 6 disciplines, each applying one established theory (thinking/theories.ts:
 *                 255 theories in 22 disciplines, from mathematics, physics and biology through economics, psychology,
 *                 sociology, history and institutions to information, health, learning, law, culture and ethics) to this
 *                 case: which of its premises hold here, how it works out, which facts it rests on, and whether it
 *                 favours or works against the goal; then where lenses conflict (and which dominates under what
 *                 condition) and where they reinforce each other.
 *   3. 本质拆解    from the surface question down, 4-6 levels of 「why」, to the one contradiction or mechanism the rest
 *                 follows from (主要矛盾), with facts and lenses joined into one connected causal chain (传导链: each link starts
 *                 where an earlier one ended; code drops links that start from nowhere).
 *   4. 从零重建    a chain of steps from the facts and lenses to a conclusion, every step naming what it uses; a bottom-up
 *                 estimate when the question is quantitative; the paths the conventional view misses; the levers
 *                 that move the result most; and the first small step that tests the most important assumption.
 *                 A pros-and-cons ledger per option (each point citing lenses or facts), the second- and third-order
 *                 effects of the recommended course and 回到需求 (the original request answered directly, from the essence, with a
 *                 dated plan) come from a separate call that runs beside the critic and the 六律 review.
 *   5. 审查        a separate critic pass, which also flags theories applied wrongly or stretched: "facts" that are really assumptions, numbers without a source, jumps in
 *                 the reasoning; the unknowns the conclusion depends on and how to find them; a confidence level
 *                 and, if needed, a corrected conclusion.
 *   6. Code checks references (steps, lenses, pros and cons may only cite facts, quantities and lenses that exist; a
 *      lens citing nothing is dropped), marks theories that are not in the catalogue as 「目录外，待核实」, and demotes
 *      what the critic flagged, so the page never shows reasoning that points at nothing.
 *   7. 六律        a separate call holds the drafted conclusion against the six rules (six-laws.ts), in parallel
 *                 with the critic; it sees the conclusion and the facts only, and findings must quote the material.
 *
 * The 孙学 「principles」 lens is applied to every call (define winning, keep options open, test with reality).
 */
import { premortemItems, settlePremortem, type Premortem } from './premortem.js';
import { auditSixLaws, flaggedChecks, type LawCheck } from './six-laws.js';
import { disciplines, findTheory, theoryCatalogText, type Discipline } from './theories.js';
import type { AiService } from '../ai/index.js';
import { addUsage, AiError, type ModelRef, type Usage } from '../ai/types.js';

export type FactKind = '物理与数学' | '经济与供需' | '人与行为' | '制度与规则' | '资源与时间';
export interface Fundamental { id: string; truth: string; kind: FactKind; whyBedrock: string; evidence: string; confidence: '确定' | '较确定' | '待核实'; flagged?: string }
export interface Quantity { name: string; value: string; source: string; status: '有出处' | '估算' | '未知' }
export interface Assumption { belief: string; origin: string; verdict: '成立' | '不成立' | '取决于条件'; reason: string; condition?: string }
export interface RebuildStep { step: string; uses: string[]; reasoning: string }
/**
 * A theory the 理论检索 stage proposed for this case. Catalogue theories carry the catalogue's name and claim; one from
 * outside the catalogue is kept only with an origin (who proposed it, where), and `url` when a web search found it.
 */
export interface TheoryCandidate { theory: string; discipline: Discipline; claim: string; inCatalog: boolean; origin: string; url?: string; why: string; uses: string[] }
/**
 * One theory applied to this case. `inCatalog` false: the theory is not in theories.ts; with `origin` it came from the
 * 理论检索 stage (with `url` when a search confirmed it), without it it is shown as unverified.
 */
export interface Lens { id: string; discipline: Discipline; theory: string; inCatalog: boolean; origin?: string; url?: string; mechanism: string; /** Which of the theory's premises this case meets and which it does not. */ premise?: string; application: string; uses: string[]; implication: string; direction: '有利' | '不利' | '取决于条件'; flagged?: string }
export interface CrossLink { kind: '冲突' | '叠加'; lenses: string[]; explanation: string; resolution: string }
export interface ProCon { point: string; cites: string[] }
export interface OptionLedger { option: string; pros: ProCon[]; cons: ProCon[]; netView: string }
export interface Effect { order: 2 | 3; effect: string; via: string[]; horizon: string }
/** One level of 本质拆解: the question asked one level down from the previous answer, and its answer. */
export interface EssenceLayer { why: string; answer: string; uses: string[] }
/** One link of the 传导链: how the conclusion of one fact or lens becomes the premise of the next. */
export interface ChainLink { from: string; to: string; how: string }
export interface Essence {
  /** What the question looks like on the surface. */
  surface: string;
  layers: EssenceLayer[];
  chain: ChainLink[];
  /** The essence: the one contradiction or mechanism the rest follows from. */
  core: string;
  coreWhy: string;
  uses: string[];
  flagged?: string;
}
/** 回到需求: the original request answered in its own terms, from the essence. */
export interface BackToNeed { need: string; answer: string; why: string; plan: { when: string; action: string; check: string }[]; notFor: string }
export interface FirstPrinciples {
  topic: string;
  at: string;
  goal: { win: string; horizon: string; constraints: string[] };
  fundamentals: Fundamental[];
  quantities: Quantity[];
  assumptions: Assumption[];
  /** 理论检索: the theories considered for this case (absent before 2026-11-18). `searched`: a web search was allowed. */
  scout?: { candidates: TheoryCandidate[]; searched: boolean; dropped: number };
  /** 多学科透视 (absent in analyses made before 2026-11-17). */
  lenses?: Lens[];
  crossLinks?: CrossLink[];
  /** 本质拆解 (absent in analyses made before 2026-11-18, or when the stage failed). */
  essence?: Essence;
  rebuild: RebuildStep[];
  backToNeed?: BackToNeed;
  ledger?: OptionLedger[];
  effects?: Effect[];
  estimate: { question: string; formula: string; inputs: { name: string; value: string; source: string }[]; result: string; sensitivity: string } | null;
  conclusion: string;
  nonConsensus: { option: string; why: string; risk: string }[];
  leverage: { lever: string; effect: string }[];
  firstStep: string;
  review: { issues: { target: string; problem: string; fix: string }[]; unknowns: { question: string; howToFind: string; wouldChange: string }[]; confidence: '高' | '中' | '低'; confidenceWhy: string; verdict: string };
  /** 事前验尸 of the conclusion (premortem.ts); empty when the model gave none. */
  premortem?: Premortem[];
  /** The six rules held against the final conclusion by a separate call; only flagged ones are kept. Absent when it did not run. */
  lawChecks?: LawCheck[];
  usage: Usage;
}

const kinds: FactKind[] = ['物理与数学', '经济与供需', '人与行为', '制度与规则', '资源与时间'];

const decomposeSchema = {
  type: 'object', required: ['goal', 'fundamentals', 'quantities', 'assumptions'],
  properties: {
    goal: { type: 'object', required: ['win', 'horizon', 'constraints'], properties: {
      win: { type: 'string', description: '什么结果算「赢」，写成可衡量的结果（不是愿望）' },
      horizon: { type: 'string', description: '在多长时间内判断输赢' },
      constraints: { type: 'array', items: { type: 'string' }, description: '2-4 条硬约束：输不起的底线、不可突破的限制' },
    } },
    fundamentals: { type: 'array', description: '6-12 条拆到不能再拆的基本事实，覆盖物理与资源、经济、人的行为、制度规则等不同层面。不能是观点、流行说法或类比；每条都说明为什么它是底层事实', items: { type: 'object', required: ['id', 'truth', 'kind', 'whyBedrock', 'evidence', 'confidence'], properties: {
      id: { type: 'string', description: 'F1、F2……' },
      truth: { type: 'string', description: '一句话的基本事实' },
      kind: { type: 'string', enum: kinds },
      whyBedrock: { type: 'string', description: '为什么不能再往下拆，或者再拆也不改变结论' },
      evidence: { type: 'string', description: '依据：给出处（机构、数据、时间），没有出处就写「常识」或「推理」' },
      confidence: { type: 'string', enum: ['确定', '较确定', '待核实'] },
    } } },
    quantities: { type: 'array', description: '4-10 个决定结果的基本量（价格、成本、人数、比例、时间）。只用上下文里或你确定的出处；不知道就写「未知」，不要编', items: { type: 'object', required: ['name', 'value', 'source', 'status'], properties: {
      name: { type: 'string' }, value: { type: 'string', description: '数值或区间，带单位；未知就写「未知」' },
      source: { type: 'string', description: '出处，或「估算：怎么估的」' },
      status: { type: 'string', enum: ['有出处', '估算', '未知'] },
    } } },
    assumptions: { type: 'array', description: '4-8 条大家默认的说法（来自类比、惯例、营销、幸存者偏差），逐条用上面的基本事实检验', items: { type: 'object', required: ['belief', 'origin', 'verdict', 'reason'], properties: {
      belief: { type: 'string' }, origin: { type: 'string', description: '这个说法从哪来：类比、惯例、营销、幸存者偏差……' },
      verdict: { type: 'string', enum: ['成立', '不成立', '取决于条件'] },
      reason: { type: 'string', description: '用哪几条基本事实（写 F 编号）推出这个判断' },
      condition: { type: 'string', description: '取决于条件时：在什么条件下成立' },
    } } },
  },
};

const scoutSchema = {
  type: 'object', required: ['candidates'],
  properties: {
    candidates: { type: 'array', description: '14-24 条这件事真正需要的理论，覆盖尽量多的学科：基础学科（数学、物理、化学、生物）、经济规律、金融、博弈与策略、心理与行为、社会与人类学、历史、政治与制度、管理、系统、哲学（包括中国传统思想）、人口地理、信息、健康、教育、法律、传播、伦理、生态。目录里有的照抄名称；目录里没有但确实需要的也要列出来', items: { type: 'object', required: ['theory', 'discipline', 'claim', 'origin', 'why', 'uses'], properties: {
      theory: { type: 'string', description: '理论名称' },
      discipline: { type: 'string', enum: disciplines },
      claim: { type: 'string', description: '这条理论的核心内容，一两句，忠于原理论' },
      origin: { type: 'string', description: '提出者、年代和经典出处（著作、论文）；目录里的理论可以写「目录」' },
      url: { type: 'string', description: '搜索到的可靠出处网址（百科、论文、教材）；没有搜索就留空' },
      why: { type: 'string', description: '为什么这件事需要它：哪些事实满足它的前提' },
      uses: { type: 'array', items: { type: 'string' }, description: '让它适用的 F 编号或基本量名称，原样照抄，至少一个' },
    } } },
  },
};

const lensSchema = {
  type: 'object', required: ['lenses', 'crossLinks'],
  properties: {
    lenses: { type: 'array', description: '10-16 个透镜，至少覆盖 6 个不同学科。每个透镜用一条确立的理论来分析这件事；按顺序编号 L1、L2……', items: { type: 'object', required: ['id', 'discipline', 'theory', 'mechanism', 'premise', 'application', 'uses', 'implication', 'direction'], properties: {
      id: { type: 'string', description: 'L1、L2……按顺序编号，冲突与叠加里用它指代' },
      discipline: { type: 'string', enum: disciplines },
      theory: { type: 'string', description: '理论名称，优先从给出的理论目录里选，照抄名称' },
      mechanism: { type: 'string', description: '这条理论本身说了什么，一两句，忠于原理论' },
      premise: { type: 'string', description: '这条理论成立需要哪些前提；这件事满足哪些（写 F 编号）、不满足或不确定哪些' },
      application: { type: 'string', description: '把它用到这件事上：前提满足之后，理论的机制在这里怎么运转、推出什么。4-6 句，要具体到这个人和这件事的数字和处境，不能只是复述理论；如果它承接另一个透镜的结论，写明「承接 Lx」' },
      uses: { type: 'array', items: { type: 'string' }, description: '用到的 F 编号或基本量名称，原样照抄，至少一个' },
      implication: { type: 'string', description: '对这件事的结论：意味着什么、该怎么做' },
      direction: { type: 'string', enum: ['有利', '不利', '取决于条件'], description: '对实现「赢」是有利、不利，还是取决于条件' },
    } } },
    crossLinks: { type: 'array', description: '2-5 条透镜之间的关系：「冲突」是两个理论给出相反的结论（说明在什么条件下哪个占上风）；「叠加」是几个理论指向同一个方向并互相放大', items: { type: 'object', required: ['kind', 'lenses', 'explanation', 'resolution'], properties: {
      kind: { type: 'string', enum: ['冲突', '叠加'] },
      lenses: { type: 'array', items: { type: 'string' }, description: '涉及的透镜编号，至少两个，例如 ["L2","L5"]' },
      explanation: { type: 'string', description: '它们为什么冲突或叠加' },
      resolution: { type: 'string', description: '冲突时：在什么条件下哪个占上风，这件事更接近哪种条件；叠加时：放大后的效果' },
    } } },
  },
};

const essenceSchema = {
  type: 'object', required: ['surface', 'layers', 'chain', 'core', 'coreWhy', 'uses'],
  properties: {
    surface: { type: 'string', description: '这个问题表面上是在问什么（提问的人自己以为在决定什么），一两句' },
    layers: { type: 'array', description: '4-6 层追问，从表面一层层往下拆到本质：每层针对上一层的回答再问一次「为什么会这样 / 背后是什么在起作用」，用事实和透镜回答。越往下越接近不可再拆的机制', items: { type: 'object', required: ['why', 'answer', 'uses'], properties: {
      why: { type: 'string', description: '这一层追问的问题' },
      answer: { type: 'string', description: '回答，2-4 句，点名起作用的理论和事实' },
      uses: { type: 'array', items: { type: 'string' }, description: '用到的 F 编号、L 编号或基本量名称，原样照抄，至少一个' },
    } } },
    chain: { type: 'array', description: '5-10 环的传导链，把各个理论串成因果链：每一环写一个事实或透镜的结论怎样成为下一个透镜的前提。从基本事实（F 编号或基本量）出发；起点是透镜（L 编号）的环，这个透镜必须已经是前面某一环的终点，链条要连起来，并经过本质所依据的那几个透镜；最后一环的终点写「赢」，表示落到目标能不能实现上', items: { type: 'object', required: ['from', 'to', 'how'], properties: {
      from: { type: 'string', description: '起点：F 编号、L 编号或基本量名称' },
      to: { type: 'string', description: '终点：L 编号、F 编号、基本量名称，或「赢」' },
      how: { type: 'string', description: '传导机制：起点的结论怎样触发或改变终点，一两句' },
    } } },
    core: { type: 'string', description: '本质：这件事真正由哪一个主要矛盾或核心机制决定，一两句。不是结论，也不是建议' },
    coreWhy: { type: 'string', description: '为什么它是本质而不是表象：它变了，上面各层和其他因素都会跟着变；它不变，改别的都没用。3-5 句' },
    uses: { type: 'array', items: { type: 'string' }, description: '本质依据的 F 编号、L 编号或基本量名称' },
  },
};

const rebuildSchema = {
  type: 'object', required: ['rebuild', 'conclusion', 'nonConsensus', 'leverage', 'firstStep', 'premortem'],
  properties: {
    premortem: { type: 'array', description: '事前验尸：假设一年后按结论去做已经失败了，最可能的 2-3 个原因，每个带早期信号和带数字的止损线', items: premortemItems },
    rebuild: { type: 'array', description: '5-10 步，从基本事实、基本量和多学科透镜一步步推出结论；每步写清用了哪些 F 编号、基本量名或 L 编号', items: { type: 'object', required: ['step', 'uses', 'reasoning'], properties: {
      step: { type: 'string', description: '这一步的结论，一句话' }, uses: { type: 'array', items: { type: 'string' }, description: 'F 编号、基本量名称或 L 编号，原样照抄' }, reasoning: { type: 'string', description: '怎么从所用的事实和理论推到这一步，2-4 句' },
    } } },
    // The optional estimate is the most numeric part of the answer, and a strict shape here cost whole calls: Q1 of the
    // 2026-11-18 eval needed up to 6 structured-output attempts and failed twice in a row. Only the formula is required;
    // a value may be a number or a string, and code fills in what is missing.
    estimate: { type: 'object', description: '问题能量化时给一个自下而上的估算；不能量化就省略这个字段', required: ['formula'], properties: {
      question: { type: 'string', description: '估算回答的问题，例如「多久回本」' }, formula: { type: 'string', description: '算式，用中文变量名' },
      inputs: { type: 'array', items: { type: 'object', required: ['name', 'value'], properties: { name: { type: 'string' }, value: { type: ['string', 'number'] }, source: { type: 'string' } } } },
      result: { type: 'string', description: '代入后的结果，写出计算' }, sensitivity: { type: 'string', description: '哪个输入变化对结果影响最大，变化多少会让结论反转' },
    } },
    conclusion: { type: 'string', description: '从基本事实和多学科透镜推出的结论，5-8 句：先给判断，再说最关键的两三个原因（点名用到的理论），再说在什么条件下结论会变；和常规看法不同时直接说出不同在哪里' },
    nonConsensus: { type: 'array', description: '1-4 条常规思路漏掉、但从基本事实看成立的路径', items: { type: 'object', required: ['option', 'why', 'risk'], properties: { option: { type: 'string' }, why: { type: 'string', description: '从哪条基本事实推出' }, risk: { type: 'string' } } } },
    leverage: { type: 'array', description: '2-4 个杠杆：改变哪个基本量，对结果的改善最大，大概多少', items: { type: 'object', required: ['lever', 'effect'], properties: { lever: { type: 'string' }, effect: { type: 'string' } } } },
    firstStep: { type: 'string', description: '今天或本周就能做、成本低、能检验最关键假设的一步（做什么、看什么结果、结果怎样说明什么）' },
  },
};

/**
 * 权衡与回到需求, asked separately from the rebuild: one call holding the reasoning, ledger, effects and answer was
 * 16-18k tokens of structured output, and on the Claude CLI it failed twice in a row on one question (2026-11-18 eval).
 * It runs beside the critic and the 六律 review, from the drafted conclusion.
 */
const weighSchema = {
  type: 'object', required: ['ledger', 'effects', 'backToNeed'],
  properties: {
    ledger: { type: 'array', description: '2-4 个可选方案（包括常规做法和你推荐的做法）的利弊账本', items: { type: 'object', required: ['option', 'pros', 'cons', 'netView'], properties: {
      option: { type: 'string' },
      pros: { type: 'array', description: '2-5 条好处，每条写明依据的 L 或 F 编号', items: { type: 'object', required: ['point', 'cites'], properties: { point: { type: 'string' }, cites: { type: 'array', items: { type: 'string' } } } } },
      cons: { type: 'array', description: '2-5 条代价或风险，每条写明依据的 L 或 F 编号', items: { type: 'object', required: ['point', 'cites'], properties: { point: { type: 'string' }, cites: { type: 'array', items: { type: 'string' } } } } },
      netView: { type: 'string', description: '权衡之后对这个方案的判断，一两句' },
    } } },
    effects: { type: 'array', description: '按推荐做法走下去的 3-6 个二阶、三阶影响：直接结果之后会连带发生什么', items: { type: 'object', required: ['order', 'effect', 'via', 'horizon'], properties: {
      order: { type: 'integer', enum: [2, 3] }, effect: { type: 'string' }, via: { type: 'array', items: { type: 'string' }, description: '通过哪些透镜或事实推出（L/F 编号）' }, horizon: { type: 'string', description: '大约多久后显现' },
    } } },
    backToNeed: { type: 'object', description: '回到需求：分析拆到本质之后，回到提问的人原来的需求，正面回答', required: ['need', 'answer', 'why', 'plan', 'notFor'], properties: {
      need: { type: 'string', description: '他真正的需求是什么：表面要的和背后要的，一两句' },
      answer: { type: 'string', description: '对原问题的直接回答，先给判断（做/不做/怎么做），3-5 句' },
      why: { type: 'string', description: '本质怎样决定了这个回答：从本质推到回答的那几步，3-5 句' },
      plan: { type: 'array', description: '3-6 步具体做法，按时间顺序', items: { type: 'object', required: ['when', 'action', 'check'], properties: {
        when: { type: 'string', description: '什么时候，例如「本周」「第 1-3 个月」' }, action: { type: 'string' }, check: { type: 'string', description: '做完看什么结果，结果说明什么' },
      } } },
      notFor: { type: 'string', description: '在什么情况下这个回答不适用，该换成什么' },
    } },
  },
};

/** The rebuild without the estimate and premortem: the last attempt when the full answer failed twice (see `once`). */
const slimRebuildSchema = {
  type: 'object', required: ['rebuild', 'conclusion', 'nonConsensus', 'leverage', 'firstStep'],
  properties: Object.fromEntries(['rebuild', 'conclusion', 'nonConsensus', 'leverage', 'firstStep'].map((k) => [k, (rebuildSchema.properties as Record<string, unknown>)[k]])),
};

const reviewSchema = {
  type: 'object', required: ['issues', 'downgrade', 'unknowns', 'confidence', 'confidenceWhy', 'verdict'],
  properties: {
    issues: { type: 'array', description: '找出的问题，没有就留空', items: { type: 'object', required: ['target', 'problem', 'fix'], properties: { target: { type: 'string', description: 'F 编号、第几步、基本量名称或「结论」' }, problem: { type: 'string' }, fix: { type: 'string' } } } },
    downgrade: { type: 'array', items: { type: 'string' }, description: '其实是假设或观点、不是基本事实的 F 编号' },
    misapplied: { type: 'array', description: '理论用错或生搬硬套的透镜：前提在这件事里不满足，或者推出的结论超出了理论本身', items: { type: 'object', required: ['lens', 'why'], properties: { lens: { type: 'string', description: 'L 编号' }, why: { type: 'string' } } } },
    essence: { type: 'object', description: '「本质」是否真是本质：它是否决定了其他因素，还是只是其中一个表象或一句结论', required: ['holds', 'why'], properties: { holds: { type: 'boolean' }, why: { type: 'string' } } },
    unknowns: { type: 'array', description: '2-5 个结论最依赖的未知：怎么查、查到不同结果时结论怎么变', items: { type: 'object', required: ['question', 'howToFind', 'wouldChange'], properties: { question: { type: 'string' }, howToFind: { type: 'string' }, wouldChange: { type: 'string' } } } },
    confidence: { type: 'string', enum: ['高', '中', '低'] },
    confidenceWhy: { type: 'string' },
    verdict: { type: 'string', description: '审查后的一句话结论。推理站得住就复述原结论；站不住就写出修正后的结论' },
  },
};

export const MAX_LENSES = 16;
/**
 * The stages the analysis cannot do without (decompose, rebuild) get one more try with the same model when the call
 * ended without a usable answer. The Claude CLI sometimes ends a structured call on a tool call with no answer (exit 1,
 * stop_reason tool_use): 3 of 4 analyses in the 2026-11-18 eval failed that way and 2 of 2 succeeded on a rerun. Other
 * errors (no such model, auth, rate limits, cancellation) are not retried, and no other model is ever tried.
 */
const RETRYABLE = new Set(['CLAUDE_CLI_FAILED', 'PROVIDER_INVALID_RESPONSE', 'MODEL_INCOMPLETE']);
async function once<T>(signal: AbortSignal | undefined, call: () => Promise<T>): Promise<T> {
  try { return await call(); } catch (error) {
    if (signal?.aborted || !(error instanceof AiError) || !RETRYABLE.has(error.code)) throw error;
    return call();
  }
}
const add = (a: Usage, b?: Usage) => addUsage(a, b);
const str = (v: unknown, max = 600) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = <T>(v: unknown, max: number): T[] => (Array.isArray(v) ? v.slice(0, max) as T[] : []);

export interface FirstPrinciplesInput {
  /** The question or goal, in the user's words. */
  topic: string;
  /** What is already known: map content, research findings, the user's situation. Facts here may be cited. */
  context?: string;
  /** Model routing feature, e.g. 'maps.firstPrinciples' (inherits the 'maps' setting). */
  feature: string;
  model?: ModelRef | null;
  signal?: AbortSignal;
  onStage?: (label: string) => void;
  /** Let the 理论检索 stage search the web to find and confirm theories beyond the catalogue. */
  web?: boolean;
}

export async function analyzeFirstPrinciples(ai: AiService, input: FirstPrinciplesInput): Promise<FirstPrinciples> {
  const base = { feature: input.feature, model: input.model ?? null, signal: input.signal, lens: 'principles' };
  const known = input.context?.trim() ? `\n\n已知信息（可以引用，引用时写明出处）：\n${input.context.trim().slice(0, 6000)}` : '';
  let usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };

  input.onStage?.('拆到最底层的事实');
  const a = await once(input.signal, () => ai.generate({ ...base, schema: decomposeSchema, maxTokens: 8000,
    system: '你在做第一性原理分析的第一步：拆解与挑战。只承认拆不下去的基本事实和有出处的基本量；类比、惯例、流行说法和「大家都这么做」都只能当作待检验的假设。没有出处的数字写成「估算」或「未知」，不要编。使用简体中文。',
    prompt: `问题：${input.topic}${known}` }));
  usage = add(usage, a.usage);
  const d = (a.json ?? {}) as Record<string, any>;
  const fundamentals: Fundamental[] = arr<any>(d.fundamentals, 12).filter((f) => str(f?.truth)).map((f, i) => ({
    id: String(f.id), truth: str(f.truth, 300), kind: kinds.includes(f.kind) ? f.kind : '资源与时间',
    whyBedrock: str(f.whyBedrock, 300), evidence: str(f.evidence, 300) || '推理', confidence: ['确定', '较确定', '待核实'].includes(f.confidence) ? f.confidence : '待核实',
  }));
  // Ids must be unique F-numbers: a fallback F${i+1} could collide with a model-given one (two 「F2」s made the critic's
  // downgrade and the rebuild's citations ambiguous; code review, 2026-11-14). Keep valid first-seen ids, renumber the rest.
  {
    const taken = new Set<string>();
    const pending: Fundamental[] = [];
    for (const f of fundamentals) { if (/^F\d+$/.test(f.id) && !taken.has(f.id)) taken.add(f.id); else pending.push(f); }
    let next = 1;
    for (const f of pending) { while (taken.has(`F${next}`)) next++; f.id = `F${next}`; taken.add(f.id); }
  }
  const quantities: Quantity[] = arr<any>(d.quantities, 10).filter((q) => str(q?.name)).map((q) => ({ name: str(q.name, 60), value: str(q.value, 120) || '未知', source: str(q.source, 200) || '未注明', status: ['有出处', '估算', '未知'].includes(q.status) ? q.status : '估算' }));
  const assumptions: Assumption[] = arr<any>(d.assumptions, 8).filter((x) => str(x?.belief)).map((x) => ({ belief: str(x.belief, 200), origin: str(x.origin, 120), verdict: ['成立', '不成立', '取决于条件'].includes(x.verdict) ? x.verdict : '取决于条件', reason: str(x.reason, 400), ...(str(x.condition) ? { condition: str(x.condition, 200) } : {}) }));
  const goal = { win: str(d.goal?.win, 300), horizon: str(d.goal?.horizon, 80), constraints: arr<string>(d.goal?.constraints, 4).map((c) => str(c, 160)).filter(Boolean) };
  if (!fundamentals.length) throw new Error('第一性原理分析没有得到可用的基本事实，请换一个模型或稍后重试');

  const facts = fundamentals.map((f) => `${f.id}【${f.kind}】${f.truth}（依据：${f.evidence}；${f.confidence}）`).join('\n');
  const qty = quantities.map((q) => `- ${q.name}：${q.value}（${q.status}，${q.source}）`).join('\n');
  const groundIds = new Set([...fundamentals.map((f) => f.id), ...quantities.map((q) => q.name)]);
  const assumptionText = assumptions.map((x) => `- ${x.belief} → ${x.verdict}：${x.reason}`).join('\n') || '（无）';
  const situation = `问题：${input.topic}\n\n赢的定义：${goal.win}（${goal.horizon}）；硬约束：${goal.constraints.join('；') || '无'}\n\n基本事实：\n${facts}\n\n基本量：\n${qty || '（无）'}\n\n已检验的常见说法：\n${assumptionText}`;

  // 理论检索: before applying theories, the model looks across every discipline (and the web, when allowed) for the ones
  // this case needs, including theories the catalogue lacks. Code keeps a candidate only when it rests on a fact of this
  // case, and one from outside the catalogue only with an origin; the lens stage then works from this list.
  const searched = Boolean(input.web);
  input.onStage?.(searched ? '在各个学科里检索这件事需要的理论，并上网核对出处' : '在各个学科里检索这件事需要的理论');
  let scout: FirstPrinciples['scout'];
  try {
    const sc = await ai.generate({ ...base, schema: scoutSchema, maxTokens: 8000, ...(searched ? { web: { maxTurns: 8 } } : {}),
      system: `你在为一份第一性原理分析检索理论。先看这件事的基本事实，再在人类所有学科里找它真正需要的理论：从下面的目录里找，也要跳出目录，想一想还有哪些学科的专业理论能解释这里的机制（例如某个经济规律、某个心理学实验、某段历史的教训、某个法律制度、某条生态学或工程学原理）。
要求：
- 14-24 条，覆盖尽量多的学科，每条都写清是哪些事实（F 编号或基本量）让它适用；
- 目录里有的照抄名称；目录外的写出提出者、年代和经典出处，不确定出处的不要列；
- 不要为凑数列泛泛的道理，也不要编造理论或出处；
${searched ? '- 目录外的理论请上网搜索核对它的出处和内容，把可靠出处的网址写在 url 里；\n' : ''}使用简体中文。

理论目录：
${theoryCatalogText()}`,
      prompt: situation });
    usage = add(usage, sc.usage);
    scout = settleScout(sc.json, groundIds, searched);
  } catch (error) {
    if (input.signal?.aborted) throw error;
    // Without the scout the lens stage works from the catalogue alone.
  }
  const scoutText = scout?.candidates.length ? scout.candidates.map((c) => `- ${c.theory}【${c.discipline}】${c.claim}（${c.inCatalog ? '目录' : `出处：${c.origin}${c.url ? ` ${c.url}` : ''}`}；适用：${c.why}；依据 ${c.uses.join('、')}）`).join('\n') : '';

  // 多学科透视: each lens applies one established theory to this case and must rest on the facts above.
  input.onStage?.('用多个学科的理论分别分析：数学、经济、心理、社会、历史、系统……');
  let lenses: Lens[] = [];
  let crossLinks: CrossLink[] = [];
  try {
    const l = await ai.generate({ ...base, schema: lensSchema, maxTokens: 12000,
      system: `你在做第一性原理分析的多学科透视。拿下面目录里确立的理论，逐个用到这件事上：先看这件事是否满足理论的前提，再推出它在这里意味着什么。要求：
- 10-16 个透镜，至少覆盖 6 个不同学科（基础学科、经济规律、人的心理与行为、社会与历史、制度与系统都要有），挑和这件事真正相关的理论，不要为了凑数硬套；
- 每个透镜都要引用基本事实（F 编号）或基本量，说明是哪些事实让这条理论适用；
- 忠于理论原意，不要把理论的名字套在一个泛泛的道理上；
- 先检查前提：理论成立需要什么，这件事满足哪些、不满足哪些；前提不满足的理论不要用；
- 环环相扣：按从底层到上层的顺序排列，先用数学、物理、生物、经济这类描述硬约束的理论，再用心理、社会、制度、历史、系统这类描述人和环境的理论；后面的透镜尽量承接前面透镜推出的结论（写明「承接 Lx」），而不是各说各话；
- 写出对实现「赢」是有利、不利还是取决于条件，有利和不利都要有，不要只挑支持某个结论的理论；
- 最后找出透镜之间的冲突和叠加。
优先使用「检索到的理论」里的理论（它们已经按这件事挑过）；目录外的理论只有在确实重要时才用，并写清楚它的出处。使用简体中文。

理论目录：
${theoryCatalogText()}`,
      prompt: `${situation}${scoutText ? `\n\n检索到的理论（为这件事挑选的，优先从这里选）：\n${scoutText}` : ''}` });
    usage = add(usage, l.usage);
    const raw = (l.json ?? {}) as Record<string, any>;
    const kept: Lens[] = [];
    // Lenses keep the number the model gave them (or their position), so 「L5 与 L7」 in the cross-links still points
    // at the same lenses after some are dropped; numbers of dropped lenses simply do not resolve.
    for (const [i, x] of arr<any>(raw.lenses, 18).entries()) {
      const given = String(x?.id ?? '').trim().toUpperCase();
      // A missing or repeated id falls back to the lens's position, or the next free number when that is taken too (a lens
      // whose fallback collided with a later model-given id used to be dropped silently; eval, 2026-11-18).
      const taken = (x: string) => kept.some((k) => k.id === x);
      let id = /^L\d+$/.test(given) && !taken(given) ? given : `L${i + 1}`;
      for (let n = i + 1; taken(id); n++) id = `L${n + 1}`;
      const uses = arr<string>(x?.uses, 8).map((u) => String(u).trim()).filter((u) => groundIds.has(u));
      // A lens that rests on no fact of this case is a slogan with a theory's name on it: dropped.
      if (!str(x?.theory) || !str(x?.application) || !uses.length) continue;
      const found = findTheory(str(x.theory, 60));
      const scouted = found ? undefined : scout?.candidates.find((c) => !c.inCatalog && sameName(c.theory, str(x.theory, 60)));
      const discipline = found?.discipline ?? scouted?.discipline ?? (disciplines.includes(x.discipline) ? x.discipline as Discipline : null);
      if (!discipline) continue;
      kept.push({ id, discipline, theory: found?.name ?? scouted?.theory ?? str(x.theory, 60), inCatalog: Boolean(found), ...(scouted ? { origin: scouted.origin, ...(scouted.url ? { url: scouted.url } : {}) } : {}), mechanism: str(x.mechanism, 300) || found?.claim || scouted?.claim || '', ...(str(x.premise) ? { premise: str(x.premise, 400) } : {}), application: str(x.application, 1000), uses: [...new Set(uses)], implication: str(x.implication, 400), direction: ['有利', '不利', '取决于条件'].includes(x.direction) ? x.direction : '取决于条件' });
      if (kept.length === MAX_LENSES) break;
    }
    lenses = kept;
    const lensIds = new Set(lenses.map((x) => x.id));
    crossLinks = arr<any>(raw.crossLinks, 6).map((c) => ({ kind: c?.kind === '冲突' ? '冲突' as const : '叠加' as const, lenses: [...new Set(arr<string>(c?.lenses, 6).map((u) => String(u).trim().toUpperCase()).filter((u) => lensIds.has(u)))], explanation: str(c?.explanation, 500), resolution: str(c?.resolution, 500) }))
      .filter((c) => c.lenses.length >= 2 && c.explanation);
  } catch (error) {
    if (input.signal?.aborted) throw error;
    // The analysis stands without lenses; the page then shows none.
  }
  const lensText = lenses.map((x) => `${x.id}【${x.discipline}·${x.theory}${x.inCatalog ? '' : x.origin ? `（目录外，出处：${x.origin}）` : '（目录外）'}】${x.application} → ${x.implication}（${x.direction}；依据 ${x.uses.join('、')}）`).join('\n');
  const linkText = crossLinks.map((c) => `- ${c.kind}：${c.lenses.join(' 与 ')}：${c.explanation}；${c.resolution}`).join('\n');
  // Steps, layers, links, pros, cons and effects may only cite facts, quantities and lenses that exist.
  const known_ = new Set([...groundIds, ...lenses.map((x) => x.id)]);
  const norm = (u: unknown) => { const t = String(u ?? '').trim(); return /^[lf]\d+$/i.test(t) ? t.toUpperCase() : t; };
  const cites = (v: unknown) => [...new Set(arr<string>(v, 8).map(norm).filter((u) => known_.has(u)))];

  // 本质拆解: from the surface question down, layer by layer, to the one mechanism the rest follows from, with the facts
  // and lenses joined into one causal chain. Without lenses there is nothing to chain, so the stage is skipped.
  let essence: Essence | undefined;
  if (lenses.length) {
    input.onStage?.('把各个理论串成因果链，一层层拆到本质');
    try {
      const e = await ai.generate({ ...base, schema: essenceSchema, maxTokens: 6000,
        system: '你在做第一性原理分析的本质拆解。前面已经有基本事实和多个学科的透镜，现在要把它们串起来，拆到本质：\n- 从这个问题的表面出发，一层层追问「为什么会这样、背后是什么在起作用」，每一层都用事实和透镜回答，直到拆不下去；\n- 把各个理论连成一条环环相扣的传导链：一个透镜推出的结论，成为下一个透镜成立的前提，从底层事实一直传到「赢」能不能实现；不能串进链条的透镜说明它不是主线；\n- 最后说出本质：决定这件事的那一个主要矛盾或核心机制。本质不是结论或建议，而是让其他因素都跟着变的那个东西。\n只用给出的编号，不要引入新的事实。使用简体中文。',
        prompt: `${situation}\n\n多学科透镜：\n${lensText}\n\n透镜之间的冲突与叠加：\n${linkText || '（无）'}` });
      usage = add(usage, e.usage);
      essence = settleEssence(e.json, known_);
    } catch (error) {
      if (input.signal?.aborted) throw error;
      // The analysis stands without the essence section.
    }
  }
  const essenceText = essence ? `表面问题：${essence.surface}\n${essence.layers.map((x, i) => `第 ${i + 1} 层：${x.why} → ${x.answer}（${x.uses.join('、') || '未注明依据'}）`).join('\n')}\n传导链：${essence.chain.map((c) => `${c.from} →（${c.how}）→ ${c.to}`).join('；')}\n本质：${essence.core}。${essence.coreWhy}` : '';

  input.onStage?.('从本质重新推一遍');
  const rebuildCall = (schema: Record<string, unknown>) => ai.generate({ ...base, schema, maxTokens: 10000,
    system: '你在做第一性原理分析的从零重建。只用给出的基本事实、基本量、多学科透镜和本质拆解推理，每一步写清用了哪些；推不出来的地方直说缺什么，不要用流行说法补上。推理要从本质出发：先说本质决定了什么，再推到具体的选择。透镜之间有冲突时，按给出的条件判断这件事更接近哪种情况。使用简体中文。',
    prompt: `${situation}\n\n多学科透镜：\n${lensText || '（无）'}\n\n透镜之间的冲突与叠加：\n${linkText || '（无）'}${essenceText ? `\n\n本质拆解：\n${essenceText}` : ''}` });
  // Two tries with the full answer, then one with the smaller one, all on the same model: the analysis should not be
  // lost to the CLI giving up on a long structured answer (the estimate and premortem are then absent).
  const b = await once(input.signal, () => rebuildCall(rebuildSchema)).catch((error) => {
    if (input.signal?.aborted || !(error instanceof AiError) || !RETRYABLE.has(error.code)) throw error;
    return rebuildCall(slimRebuildSchema);
  });
  usage = add(usage, b.usage);
  const r = (b.json ?? {}) as Record<string, any>;
  // A step left citing nothing is kept but shown as unsupported; a pro or con citing nothing is dropped.
  const rebuild: RebuildStep[] = arr<any>(r.rebuild, 10).filter((s) => str(s?.step)).map((s) => ({ step: str(s.step, 300), uses: cites(s.uses), reasoning: str(s.reasoning, 800) }));
  const est = r.estimate && str(r.estimate.formula) ? { question: str(r.estimate.question, 120), formula: str(r.estimate.formula, 200), inputs: arr<any>(r.estimate.inputs, 8).map((x) => ({ name: str(x?.name, 60), value: typeof x?.value === 'number' ? String(x.value) : str(x?.value, 80), source: str(x?.source, 160) || '未注明' })).filter((x) => x.name), result: str(r.estimate.result, 300), sensitivity: str(r.estimate.sensitivity, 300) } : null;
  const draft = {
    conclusion: str(r.conclusion, 1500), nonConsensus: arr<any>(r.nonConsensus, 4).filter((x) => str(x?.option)).map((x) => ({ option: str(x.option, 200), why: str(x.why, 300), risk: str(x.risk, 200) })),
    leverage: arr<any>(r.leverage, 4).filter((x) => str(x?.lever)).map((x) => ({ lever: str(x.lever, 160), effect: str(x.effect, 240) })), firstStep: str(r.firstStep, 400), premortem: settlePremortem(r.premortem),
  };

  // The critic and the 六律 review run side by side (they were the last two of four sequential calls, 68 s + 16 s in the
  // 2026-11-14 eval). The 六律 review checks the drafted conclusion: the critic only narrows claims, and the review
  // must not depend on the critic's framing anyway (CoVe-style independence).
  // The 权衡与回到需求 call joins them: it needs the drafted conclusion and nothing the reviews produce.
  input.onStage?.('列出利弊、回到你的需求，同时审查漏洞和六条底线');
  let ledger: OptionLedger[] = [];
  let effects: Effect[] = [];
  let backToNeed: BackToNeed | undefined;
  const weigh = (async () => {
    try {
      const w = await once(input.signal, () => ai.generate({ ...base, schema: weighSchema, maxTokens: 8000,
        system: '你在做第一性原理分析的最后一步：权衡利弊，再回到提问的人原来的需求。只用给出的事实、透镜、本质和推理。利弊账本要公平：每个方案（包括常规做法和推荐做法）都写真实的好处和真实的代价，每条都写依据的 L 或 F 编号。再往后想两步：推荐的做法会连带引起什么。最后正面回答他原来的问题：先给判断，再说本质怎样决定了这个回答，给出按时间排好的做法，并说清在什么情况下这个回答不适用。使用简体中文。',
        prompt: `${situation}\n\n多学科透镜：\n${lensText || '（无）'}${essenceText ? `\n\n本质拆解：\n${essenceText}` : ''}\n\n推理：\n${rebuild.map((s, i) => `${i + 1}. ${s.step}（${s.uses.join('、') || '无'}）`).join('\n')}\n\n结论：${draft.conclusion}\n常规思路漏掉的路：${draft.nonConsensus.map((n) => n.option).join('；') || '无'}\n第一步：${draft.firstStep}` }));
      usage = add(usage, w.usage);
      const r = (w.json ?? {}) as Record<string, any>;
      // A pro or con citing nothing is dropped, and so is an effect.
      const points = (v: unknown) => arr<any>(v, 6).map((x) => ({ point: str(x?.point, 300), cites: cites(x?.cites) })).filter((x) => x.point && x.cites.length);
      ledger = arr<any>(r.ledger, 4).map((o) => ({ option: str(o?.option, 200), pros: points(o?.pros), cons: points(o?.cons), netView: str(o?.netView, 400) })).filter((o) => o.option && (o.pros.length || o.cons.length));
      effects = arr<any>(r.effects, 6).map((e) => ({ order: Number(e?.order) === 3 ? 3 as const : 2 as const, effect: str(e?.effect, 300), via: cites(e?.via), horizon: str(e?.horizon, 40) })).filter((e) => e.effect && e.via.length);
      const bn = (r.backToNeed ?? {}) as Record<string, any>;
      backToNeed = str(bn.answer) ? {
        need: str(bn.need, 400), answer: str(bn.answer, 1200), why: str(bn.why, 1200),
        plan: arr<any>(bn.plan, 20).filter((p) => str(p?.action)).slice(0, 6).map((p) => ({ when: str(p.when, 40), action: str(p.action, 300), check: str(p.check, 300) })),
        notFor: str(bn.notFor, 400),
      } : undefined;
    } catch (error) {
      if (input.signal?.aborted) throw error;
      // The analysis stands without the ledger, effects and answer.
    }
  })();
  let review: FirstPrinciples['review'] = { issues: [], unknowns: [], confidence: '中', confidenceWhy: '审查没有完成', verdict: draft.conclusion };
  let lawChecks: LawCheck[] | undefined;
  const critic = (async () => {
    try {
      const c = await ai.generate({ ...base, schema: reviewSchema, maxTokens: 5000,
        system: '你是严格的审稿人，审查一份第一性原理分析。专门找：被当成基本事实的假设或观点、没有出处却当真的数字、推理中的跳步、和基本事实矛盾的结论，用错或生搬硬套的理论（前提在这件事里不满足，或结论超出理论本身），以及被说成「本质」、其实只是一个表象或一句结论的东西。不要客气，也不要为了挑错而挑错。使用简体中文。',
        prompt: `问题：${input.topic}\n\n基本事实：\n${facts}\n\n基本量：\n${qty || '（无）'}\n\n多学科透镜：\n${lensText || '（无）'}${essenceText ? `\n\n本质拆解：\n${essenceText}` : ''}\n\n推理：\n${rebuild.map((s, i) => `${i + 1}. ${s.step}（用到：${s.uses.join('、') || '无'}）${s.reasoning}`).join('\n')}${est ? `\n\n估算：${est.formula} → ${est.result}` : ''}\n\n结论：${draft.conclusion}` });
      usage = add(usage, c.usage);
      const v = (c.json ?? {}) as Record<string, any>;
      for (const m of arr<any>(v.misapplied, 8)) {
        const lens = lenses.find((x) => x.id === String(m?.lens ?? '').trim().toUpperCase());
        if (lens && str(m?.why)) lens.flagged = `审查认为这条理论用得不准：${str(m.why, 200)}`;
      }
      if (essence && v.essence?.holds === false && str(v.essence?.why)) essence.flagged = `审查认为这还不是本质：${str(v.essence.why, 300)}`;
      for (const id of arr<string>(v.downgrade, 8)) {
        const f = fundamentals.find((x) => x.id === String(id).trim());
        if (f) { f.confidence = '待核实'; f.flagged = '审查认为这更像假设，不是底层事实'; }
      }
      review = {
        issues: arr<any>(v.issues, 8).filter((x) => str(x?.problem)).map((x) => ({ target: str(x.target, 60), problem: str(x.problem, 300), fix: str(x.fix, 300) })),
        unknowns: arr<any>(v.unknowns, 5).filter((x) => str(x?.question)).map((x) => ({ question: str(x.question, 200), howToFind: str(x.howToFind, 240), wouldChange: str(x.wouldChange, 240) })),
        confidence: ['高', '中', '低'].includes(v.confidence) ? v.confidence : '中', confidenceWhy: str(v.confidenceWhy, 300), verdict: str(v.verdict, 600) || draft.conclusion,
      };
    } catch (error) {
      if (input.signal?.aborted) throw error;
      // The analysis stands without the critic; the page says the review did not run.
    }
  })();
  const laws = (async () => {
    try {
      const audit = await auditSixLaws(ai, { feature: input.feature, model: input.model ?? null, signal: input.signal, question: input.topic, userText: input.context,
        conclusion: `结论：${draft.conclusion}\n非共识路径：${draft.nonConsensus.map((n) => `${n.option}（${n.why}；风险：${n.risk}）`).join('；') || '无'}\n杠杆：${draft.leverage.map((l) => l.lever).join('；') || '无'}\n第一步：${draft.firstStep}`,
        evidence: facts });
      usage = add(usage, audit.usage);
      lawChecks = flaggedChecks(audit.checks);
    } catch (error) {
      if (input.signal?.aborted) throw error;
    }
  })();
  await Promise.all([weigh, critic, laws]);
  return { topic: input.topic, at: new Date().toISOString(), goal, fundamentals, quantities, assumptions, ...(scout ? { scout } : {}), lenses, crossLinks, ...(essence ? { essence } : {}), rebuild, ...(backToNeed ? { backToNeed } : {}), ledger, effects, estimate: est, ...draft, review, ...(lawChecks ? { lawChecks } : {}), usage };
}

const nameKey = (s: string) => s.replace(/[\s（）()·、，,。.「」“”"'-]/g, '').toLowerCase();
const sameName = (a: string, b: string) => { const x = nameKey(a), y = nameKey(b); return Boolean(x && y) && (x === y || (Math.min(x.length, y.length) >= 3 && (x.includes(y) || y.includes(x)))); };
export const MAX_CANDIDATES = 24;

/**
 * Code checks on 理论检索. A candidate must cite a fact or quantity of this case. A catalogue theory takes the
 * catalogue's name, discipline and claim; one outside it needs an origin (「目录」 does not count) and a claim, and keeps
 * a url only when a search was allowed and the url is http(s): without a search a url can only be recalled, not found.
 * Repeats of a theory are dropped.
 */
export function settleScout(raw: unknown, ground: Set<string>, searched: boolean): NonNullable<FirstPrinciples['scout']> {
  const list = arr<any>((raw as { candidates?: unknown })?.candidates, 30);
  const candidates: TheoryCandidate[] = [];
  let dropped = 0;
  for (const c of list) {
    const name = str(c?.theory, 60);
    const uses = [...new Set(arr<string>(c?.uses, 8).map((u) => String(u).trim()).map((u) => (/^f\d+$/i.test(u) ? u.toUpperCase() : u)).filter((u) => ground.has(u)))];
    const found = name ? findTheory(name) : null;
    const origin = str(c?.origin, 200);
    const claim = found?.claim ?? str(c?.claim, 300);
    const discipline = found?.discipline ?? (disciplines.includes(c?.discipline) ? c.discipline as Discipline : null);
    const outsideOk = !found && origin && origin !== '目录' && claim;
    if (!name || !uses.length || !discipline || (!found && !outsideOk)) { dropped++; continue; }
    const theory = found?.name ?? name;
    if (candidates.some((k) => sameName(k.theory, theory))) { dropped++; continue; }
    const url = str(c?.url, 300);
    candidates.push({ theory, discipline, claim, inCatalog: Boolean(found), origin: found ? '目录' : origin, ...(!found && searched && /^https?:\/\/\S+$/.test(url) ? { url } : {}), why: str(c?.why, 300), uses });
    if (candidates.length === MAX_CANDIDATES) break;
  }
  return { candidates, searched, dropped };
}

/**
 * Code checks on 本质拆解. Layers keep their order (dropping one would break the descent) and keep only citations that
 * exist; a layer without an answer is dropped. A chain link needs two existing, different ids (or 「赢」 as the
 * end), and a link that starts from a lens counts only when that lens is reached from a fact through kept links: a lens
 * link that nothing leads to is a separate claim, not part of the chain. Without a core and at least two layers there is no essence to show.
 */
export function settleEssence(raw: unknown, known: Set<string>): Essence | undefined {
  const r = (raw ?? {}) as Record<string, any>;
  const norm = (u: unknown) => { const t = String(u ?? '').trim(); return /^[lf]\d+$/i.test(t) ? t.toUpperCase() : t; };
  const cites = (v: unknown) => [...new Set(arr<string>(v, 8).map(norm).filter((u) => known.has(u)))];
  const layers = arr<any>(r.layers, 6).filter((x) => str(x?.answer)).map((x) => ({ why: str(x.why, 300), answer: str(x.answer, 800), uses: cites(x.uses) }));
  // A strand starts at a fact or quantity; a link starting from a lens counts only once that lens is reached from a
  // fact through kept links, in any order (the model often lists strands interleaved: Q2 of the 2026-11-18 eval kept 2
  // of 10 links when order was required). 「赢」 is allowed as an end point only.
  const candidates = arr<any>(r.chain, 14).map((c) => ({ from: norm(c?.from), to: norm(c?.to), how: str(c?.how, 400) }))
    .filter((c) => c.how && known.has(c.from) && (known.has(c.to) || c.to === '赢') && c.from !== c.to);
  const isLens = (id: string) => /^L\d+$/.test(id);
  const reached = new Set<string>();
  const keep = new Set<number>();
  for (let changed = true; changed;) {
    changed = false;
    candidates.forEach((c, i) => {
      if (keep.has(i) || (isLens(c.from) && !reached.has(c.from))) return;
      keep.add(i); reached.add(c.to); changed = true;
    });
  }
  const chain: ChainLink[] = candidates.filter((_, i) => keep.has(i)).slice(0, 10);
  const core = str(r.core, 400);
  if (!core || layers.length < 2) return undefined;
  return { surface: str(r.surface, 400), layers, chain, core, coreWhy: str(r.coreWhy, 1000), uses: cites(r.uses) };
}

/** A compact Markdown rendering, for chat replies, inbox messages and workflow outputs. */
export function firstPrinciplesMarkdown(fp: FirstPrinciples): string {
  const lines = [`**结论**（可信度${fp.review.confidence}）：${fp.review.verdict || fp.conclusion}`, ''];
  if (fp.goal.win) lines.push(`**什么算赢**：${fp.goal.win}${fp.goal.horizon ? `（${fp.goal.horizon}）` : ''}`, '');
  lines.push('**拆到底的事实**', ...fp.fundamentals.map((f) => `- ${f.id} ${f.truth}（${f.kind}；${f.evidence}${f.confidence === '待核实' ? '；待核实' : ''}）`), '');
  if (fp.quantities.length) lines.push('**基本量**', ...fp.quantities.map((q) => `- ${q.name}：${q.value}（${q.status === '有出处' ? q.source : q.status}）`), '');
  if (fp.assumptions.length) lines.push('**常见说法经得起推敲吗**', ...fp.assumptions.map((a) => `- ${a.belief} → **${a.verdict}**：${a.reason}`), '');
  if (fp.scout?.candidates.length) lines.push(`**检索到的理论**（${new Set(fp.scout.candidates.map((c) => c.discipline)).size} 个学科 · ${fp.scout.candidates.length} 条${fp.scout.searched ? '，目录外的已上网核对' : ''}）：${fp.scout.candidates.map((c) => `${c.theory}${c.inCatalog ? '' : '*'}`).join('、')}${fp.scout.candidates.some((c) => !c.inCatalog) ? '（* 为目录外）' : ''}`, '');
  if (fp.lenses?.length) lines.push('**多学科透视**', ...fp.lenses.map((x) => `- ${x.id}【${x.discipline}·${x.theory}${x.inCatalog ? '' : x.origin ? `（目录外，出处：${x.origin}${x.url ? ` ${x.url}` : '，待核实'}）` : '（目录外，待核实）'}】${x.direction}：${x.application} → ${x.implication}${x.flagged ? `（${x.flagged}）` : ''}`), '');
  if (fp.crossLinks?.length) lines.push('**理论之间的冲突与叠加**', ...fp.crossLinks.map((c) => `- ${c.kind}（${c.lenses.join('、')}）：${c.explanation}${c.resolution ? `；${c.resolution}` : ''}`), '');
  if (fp.essence) {
    const e = fp.essence;
    lines.push('**本质拆解**', ...(e.surface ? [`表面问题：${e.surface}`] : []), ...e.layers.map((x, i) => `${i + 1}. ${x.why ? `${x.why} → ` : ''}${x.answer}${x.uses.length ? `（${x.uses.join('、')}）` : ''}`));
    if (e.chain.length) lines.push('', '传导链：', ...e.chain.map((c) => `- ${c.from} → ${c.to}：${c.how}`));
    lines.push('', `**本质**：${e.core}${e.coreWhy ? `。${e.coreWhy}` : ''}${e.flagged ? `（${e.flagged}）` : ''}`, '');
  }
  if (fp.rebuild.length) lines.push('**从零推一遍**', ...fp.rebuild.map((s, i) => `${i + 1}. ${s.step}${s.uses.length ? `（${s.uses.join('、')}）` : ''}`), '');
  if (fp.estimate) lines.push(`**估算**：${fp.estimate.question}：${fp.estimate.formula} → ${fp.estimate.result}。${fp.estimate.sensitivity}`, '');
  if (fp.ledger?.length) lines.push('**利弊账本**', ...fp.ledger.flatMap((o) => [`- **${o.option}**`, ...o.pros.map((p) => `  - 利：${p.point}（${p.cites.join('、')}）`), ...o.cons.map((c) => `  - 弊：${c.point}（${c.cites.join('、')}）`), ...(o.netView ? [`  - 权衡：${o.netView}`] : [])]), '');
  if (fp.effects?.length) lines.push('**往后看两步**', ...fp.effects.map((e) => `- ${e.order === 3 ? '三阶' : '二阶'}${e.horizon ? `（${e.horizon}）` : ''}：${e.effect}`), '');
  if (fp.nonConsensus.length) lines.push('**常规思路漏掉的路**', ...fp.nonConsensus.map((n) => `- ${n.option}：${n.why}（风险：${n.risk}）`), '');
  if (fp.backToNeed) {
    const n = fp.backToNeed;
    lines.push('**回到你的需求**', ...(n.need ? [`你真正要的：${n.need}`] : []), `回答：${n.answer}`, ...(n.why ? [`为什么：${n.why}`] : []),
      ...n.plan.map((p) => `- ${p.when ? `${p.when}：` : ''}${p.action}${p.check ? `（看：${p.check}）` : ''}`), ...(n.notFor ? [`不适用的情况：${n.notFor}`] : []), '');
  }
  if (fp.firstStep) lines.push(`**先做这一步**：${fp.firstStep}`, '');
  if (fp.review.unknowns.length) lines.push('**结论最依赖的未知**', ...fp.review.unknowns.map((u) => `- ${u.question}：${u.howToFind}`));
  return lines.join('\n').trim();
}
