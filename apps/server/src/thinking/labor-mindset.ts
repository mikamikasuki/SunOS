/**
 * 「力工思维」推演, a 反面教材: how someone who decides by 力工思维 would choose on the same question, why, where that
 * leads after 1, 3 and 5 years, and where it goes wrong compared with a better choice (supply and demand, compounding,
 * leverage, information). It is shown in red next to a map's analysis as a warning.
 *
 * 力工思维 is an internet term, not an occupation: 「力工不是一种职业，而是一种思维」 is how its own discussions put it.
 * The card criticises a way of deciding, never people who do manual work, and code rejects wording that mocks them.
 *
 * What code enforces, because a prompt alone would not:
 * - the reasoning must name at least two traits from the fixed list below (`laborTraits`), each with how it shows up in
 *   this decision; unknown ids are dropped;
 * - all three horizons (1 / 3 / 5 years) are required;
 * - the comparison with the better choice must cover all four lenses: 供需, 复利, 杠杆, 信息差;
 * - numbers: a horizon may cite numbered evidence the caller supplied; citations to evidence that does not exist are
 *   removed. A horizon whose text contains a figure and cites no evidence is marked `estimated`, and the card says so;
 * - wording that mocks workers (「苦力命」「活该」「低端人口」…) rejects the result and the model gets one more try.
 */
import { addUsage, type AiService, type ModelRef, type Usage } from '../ai/index.js';

export type LaborTraitId =
  | 'grind' | 'diligence-as-strategy' | 'path-dependence' | 'stale-experience' | 'oversupplied-market' | 'daily-wage'
  | 'time-for-money' | 'no-assets' | 'herd' | 'avoid-learning' | 'all-in' | 'self-as-tool' | 'passive-execution';

export interface LaborTrait { id: LaborTraitId; name: string; pattern: string; why: string; source: string }

/**
 * The traits, compiled 2026-11-18 from the term's discussions online and the economics each one runs against.
 * Sources (summarised, not quoted): 百度百科「力工思维」and 知乎专栏「力工不是一种职业，而是一种思维」(the term and the
 * all-in 力工梭哈定律), gairuo.com 与 bohaishibei.com 的词条整理 (2024 年起流行于短视频与社交平台; 省吃俭用、一次性
 * 梭哈、把人工具化), 网易号「力工思维、安卓人、性压抑」(2025-09), CSDN「突破力工思维」(泛化到高学历人群的讨论);
 * 路径依赖 W. B. Arthur (1989) 与 现状偏差 Samuelson & Zeckhauser (1988); 信息不对称 Akerlof (1970);
 * 卖时间与卖产出 Seth Godin (2021)。
 */
export const laborTraits: LaborTrait[] = [
  { id: 'grind', name: '只靠吃苦', pattern: '遇到问题的第一反应是多干、多熬，而不是换方法', why: '投入加倍、单位产出不变，苦劳不等于功劳', source: '知乎专栏、百度百科「重苦劳轻功劳」' },
  { id: 'diligence-as-strategy', name: '把勤奋当策略', pattern: '认为够努力就该有回报，不问努力用在了哪里', why: '回报由稀缺性和产出价值决定，不由付出多少决定', source: '知乎专栏、CSDN 讨论' },
  { id: 'path-dependence', name: '纯路径依赖', pattern: '以前怎么做现在就怎么做，已经走了很久就不想换', why: '早期选择会自我强化，越晚换代价越高（Arthur 1989；现状偏差）', source: 'Arthur 1989；Samuelson & Zeckhauser 1988；36氪职场评论' },
  { id: 'stale-experience', name: '刻舟求剑', pattern: '拿过去管用的经验套今天的市场，不看条件变了没有', why: '技术、政策和供需一变，旧经验就失效', source: '36氪「路径依赖：把以前管用的方法当成真理」' },
  { id: 'oversupplied-market', name: '待在供大于求的市场', pattern: '选门槛低、人人能进的赛道，因为熟悉、好进', why: '供给过剩的市场里，价格被压到成本线，多干也只是维持', source: '供需基本原理；灵活就业规模报道（36氪）' },
  { id: 'daily-wage', name: '只看眼前日薪', pattern: '比较选项只看这个月/今天能拿多少', why: '忽略复利：能力、信誉和资产的增长在几年后才拉开差距', source: '36氪日结工报道、短视角讨论' },
  { id: 'time-for-money', name: '用时间体力换钱', pattern: '收入只和工时挂钩，停工就停收入', why: '时间有上限，没有杠杆（代码、资本、品牌、团队），收入天花板固定', source: 'Seth Godin「按时间衡量 vs 按产出衡量」' },
  { id: 'no-assets', name: '不积累资产', pattern: '挣到的钱和经验都消耗掉，不沉淀成可复用的东西', why: '没有可复用的资产，每一年都从零开始', source: '百度百科、gairuo 词条' },
  { id: 'herd', name: '从众', pattern: '身边人都这么选，所以我也这么选', why: '大家都挤进去的地方，供给最多、溢价最低', source: '网易号、bohaishibei 整理' },
  { id: 'avoid-learning', name: '回避学习和信息差', pattern: '不查数据、不问走过的人，觉得学习是浪费时间', why: '信息不对称时，信息少的一方系统性吃亏（Akerlof 1970）', source: 'Akerlof 1970；CSDN 讨论' },
  { id: 'all-in', name: '一次性梭哈', pattern: '把多年积蓄一次投进一个选择，不留退路', why: '不可逆的大额押注，失败一次就清零（力工梭哈定律）', source: 'gairuo、bohaishibei「力工梭哈定律」' },
  { id: 'self-as-tool', name: '把自己当工具', pattern: '只为一个单线目标透支自己，不投资健康、能力和关系', why: '人是最重要的资产，透支它会让后面所有选项变少', source: '网易号「将人工具化」' },
  { id: 'passive-execution', name: '被动执行', pattern: '等别人安排做什么、怎么做，自己不判断方向', why: '方向由别人定，收益也主要归别人', source: '百度百科「被动执行、线性努力」' },
];

const traitIds = new Set<string>(laborTraits.map((t) => t.id));
export const laborLenses = ['供需', '复利', '杠杆', '信息差'] as const;
export type LaborLens = (typeof laborLenses)[number];

export interface LaborHorizon { outcome: string; evidence: number[]; /** Contains a figure without cited evidence. */ estimated: boolean }
export interface LaborMindset {
  question: string; at: string;
  choice: string;
  reasoning: string;
  traits: { id: LaborTraitId; name: string; how: string }[];
  horizons: { y1: LaborHorizon; y3: LaborHorizon; y5: LaborHorizon };
  betterChoice: string;
  mistakes: { lens: LaborLens; what: string }[];
  lesson: string;
  usage?: Usage;
}

const horizon = (when: string) => ({
  type: 'object', required: ['outcome', 'evidence'],
  properties: {
    outcome: { type: 'string', description: `${when}后最可能的状态，写具体；有依据的数字写数字并引用编号，没有依据的数字必须写明「估计」` },
    evidence: { type: 'array', items: { type: 'integer' }, description: '依据的已知信息编号；没有就留空数组' },
  },
});

export const laborMindsetSchema = {
  type: 'object', required: ['choice', 'reasoning', 'traits', 'horizons', 'betterChoice', 'mistakes', 'lesson'],
  properties: {
    choice: { type: 'string', description: '按力工思维的人在这件事上会怎么选，一句话，具体' },
    reasoning: { type: 'string', description: '他为什么这样选，用他自己的逻辑写，2-3 句' },
    traits: {
      type: 'array', description: '这个选择依据了哪几条力工思维特征，2-4 条',
      items: { type: 'object', required: ['id', 'how'], properties: {
        id: { type: 'string', enum: laborTraits.map((t) => t.id) },
        how: { type: 'string', description: '这条特征在这件事上具体怎么表现' },
      } },
    },
    horizons: { type: 'object', required: ['y1', 'y3', 'y5'], properties: { y1: horizon('1 年'), y3: horizon('3 年'), y5: horizon('5 年') } },
    betterChoice: { type: 'string', description: '同样的条件下，更好的选择是什么，一句话' },
    mistakes: {
      type: 'array', description: '和更好的选择相比错在哪里，供需、复利、杠杆、信息差四个角度各一条',
      items: { type: 'object', required: ['lens', 'what'], properties: {
        lens: { type: 'string', enum: [...laborLenses] }, what: { type: 'string', description: '在这件事上具体错在哪里' },
      } },
    },
    lesson: { type: 'string', description: '一句话的警示：要避开的是哪种想法' },
  },
};

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** Mockery of workers or of the person. The card criticises a way of thinking, not a job. */
const mocking = /苦力命|活该|低端人口|下等人|贱命|蠢|傻|废物|穷鬼|屌丝|韭菜命|只配/;
const hasFigure = /\d/;

export type Settled = { ok: true; value: Omit<LaborMindset, 'usage'> } | { ok: false; problem: string };

export function settleLaborMindset(raw: unknown, question: string, evidenceCount: number): Settled {
  const r = (raw ?? {}) as Record<string, any>;
  const choice = str(r.choice, 300);
  const reasoning = str(r.reasoning, 600);
  if (!choice || !reasoning) return { ok: false, problem: '缺少力工思维的选择或理由' };
  const seen = new Set<string>();
  const traits = (Array.isArray(r.traits) ? r.traits : []).flatMap((t: any) => {
    const id = str(t?.id, 40); const how = str(t?.how, 300);
    if (!traitIds.has(id) || !how || seen.has(id)) return [];
    seen.add(id);
    return [{ id: id as LaborTraitId, name: laborTraits.find((x) => x.id === id)!.name, how }];
  }).slice(0, 4);
  if (traits.length < 2) return { ok: false, problem: '至少要依据特征清单里的两条力工思维特征，并写出每条在这件事上的表现' };
  const h = (r.horizons ?? {}) as Record<string, any>;
  const horizons = {} as LaborMindset['horizons'];
  for (const [key, label] of [['y1', '1 年'], ['y3', '3 年'], ['y5', '5 年']] as const) {
    const outcome = str(h[key]?.outcome, 500);
    if (!outcome) return { ok: false, problem: `缺少 ${label}后的推演` };
    const evidence = [...new Set((Array.isArray(h[key]?.evidence) ? h[key].evidence : []).filter((n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= evidenceCount))] as number[];
    horizons[key] = { outcome, evidence, estimated: hasFigure.test(outcome) && !evidence.length };
  }
  const betterChoice = str(r.betterChoice, 300);
  if (!betterChoice) return { ok: false, problem: '缺少更好的选择' };
  const byLens = new Map<string, string>();
  for (const m of Array.isArray(r.mistakes) ? r.mistakes : []) {
    const lens = str(m?.lens, 10); const what = str(m?.what, 400);
    if ((laborLenses as readonly string[]).includes(lens) && what && !byLens.has(lens)) byLens.set(lens, what);
  }
  const missing = laborLenses.filter((l) => !byLens.has(l));
  if (missing.length) return { ok: false, problem: `错在哪里缺少这些角度：${missing.join('、')}` };
  const lesson = str(r.lesson, 200);
  if (!lesson) return { ok: false, problem: '缺少一句话的警示' };
  const value = { question, at: new Date().toISOString(), choice, reasoning, traits, horizons, betterChoice, mistakes: laborLenses.map((lens) => ({ lens, what: byLens.get(lens)! })), lesson };
  const text = JSON.stringify(value);
  const m = text.match(mocking);
  if (m) return { ok: false, problem: `出现了嘲讽人的说法「${m[0]}」：批判的是思维方式，不是职业或人，改成中性的描述` };
  return { ok: true, value };
}

const system = `你在写一份「反面教材」：一个按「力工思维」做决定的人，面对同一个问题会怎么选、为什么、1 年 / 3 年 / 5 年后会怎样，以及和更好的选择相比错在哪里。目的是提醒用户避开这种想法。
「力工思维」是网络用语，指一种思维方式，不是职业。不要嘲讽体力劳动者或任何职业，不要用贬低人的词；批判的是决策逻辑本身。
力工思维特征清单（只能从这里选，写 id）：
${laborTraits.map((t) => `- ${t.id}「${t.name}」：${t.pattern}。问题在于：${t.why}`).join('\n')}
要求：
- 这个人的选择要是真实会出现的、看起来很合理的选择，用他自己的逻辑写理由，不要写成一眼就错的稻草人。
- 依据 2-4 条特征，每条写出在这件事上的具体表现。
- 推演 1 年、3 年、5 年后的状态。推演是预测：有已知信息支持就写编号；数字只能来自已知信息，否则必须写明「估计」，不要编造统计数据。
- 和更好的选择相比，从供需、复利、杠杆、信息差四个角度各写一条错在哪里，落到这件事上。
- 使用简体中文。`;

/** One attempt, and one more with the reason when the first is rejected or the call fails. */
export async function simulateLaborMindset(ai: AiService, input: { question: string; context?: string; evidence?: string[]; feature: string; model?: ModelRef | null; signal?: AbortSignal }): Promise<LaborMindset> {
  const evidence = input.evidence ?? [];
  const prompt = `要决定的事：${input.question}${input.context?.trim() ? `\n\n这个人的情况和已知信息：\n${input.context.trim().slice(0, 5000)}` : ''}${evidence.length ? `\n\n已知信息（带编号）：\n${evidence.map((e, i) => `${i + 1}. ${e.slice(0, 400)}`).join('\n')}` : '\n\n没有带编号的已知信息：推演里的数字都要写明「估计」。'}`;
  let usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    let r: Awaited<ReturnType<AiService['generate']>>;
    try {
      r = await ai.generate({ feature: input.feature, model: input.model ?? null, signal: input.signal, schema: laborMindsetSchema, maxTokens: 3000, lens: 'none', system,
        prompt: attempt && problem ? `${prompt}\n\n上一次的推演不合格：${problem}。请改正后重新给出完整的推演。` : prompt });
    } catch (error) {
      if (input.signal?.aborted || attempt === 1) throw error;
      problem = '';
      continue;
    }
    usage = addUsage(usage, r.usage);
    const settled = settleLaborMindset(r.json, input.question, evidence.length);
    if (settled.ok) return { ...settled.value, usage };
    problem = settled.problem;
  }
  throw Object.assign(new Error(`没有得到合格的力工思维推演（${problem}），请换一个模型后重试`), { code: 'LABOR_MINDSET_INVALID' });
}
