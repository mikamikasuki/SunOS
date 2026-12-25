/**
 * 真实反馈 agent: what people in the situation actually report, from Chinese and US communities, checked against the
 * advice everyone repeats. Three steps:
 *   1. one small call turns the question into search queries (Chinese and English, no personal details);
 *   2. Hacker News comments from the last 18 months via the public Algolia API (dated, real text, no usernames kept);
 *   3. a web-research call that reads 知乎、小红书、脉脉、牛客、一亩三分地、V2EX、Reddit、Blind 等 and hard data
 *      (job counts, applicant ratios, salaries, official statistics), then tests each common belief;
 *   4. evidence adjudication (adjudicate.ts): every key claim is treated as a hypothesis and tested for provenance,
 *      consequences and counter-evidence, with stricter scrutiny for optimistic claims; only confirmed claims are facts.
 * Findings are paraphrased with platform, link and date; nothing is quoted at length and no usernames are stored.
 */
import { endpointRule } from '../thinking/six-laws.js';
import { adjudicate, adjudicationText, skepticismRules, type Adjudication } from './adjudicate.js';
import type { AiService, ModelRef } from '../ai/index.js';
import { Ajv } from 'ajv';
import { today } from '../http.js';

export interface RealityVoice { platform: string; url?: string; date?: string; gist: string; stance: '支持' | '反对' | '复杂' }
export interface RealityBelief { belief: string; verdict: '成立' | '不成立' | '部分成立' | '证据不足'; reality: string; evidence: { platform: string; url?: string; date?: string; point: string }[] }
export interface RealitySignal { metric: string; value: string; source: string; url?: string; date?: string }
export interface RealityMarket { option: string; demand: string; competition: string; trend: string; verdict: '更容易' | '差不多' | '更难' | '数据不足'; source: string; url?: string; date?: string }
export interface RealityReport {
  comparisonRequested?: boolean;
  missingOptions?: string[];
  asOf: string;
  question: string;
  firstPrinciples: string;
  beliefs: RealityBelief[];
  signals: RealitySignal[];
  markets: RealityMarket[];
  voices: RealityVoice[];
  implications: string[];
  caveats: string[];
  searched: { platforms: string[]; queries: string[]; hnComments: number };
  /** Every key claim tested for provenance, consequences and counter-evidence; only confirmed claims are used as facts. */
  adjudication?: Adjudication;
}

const queriesSchema = {
  type: 'object', required: ['zh', 'en', 'beliefs', 'compareMarkets'],
  properties: {
    zh: { type: 'array', items: { type: 'string' }, description: '4-6 个中文搜索词，适合在知乎、小红书、脉脉、牛客、一亩三分地上搜到亲历者的帖子；至少一半要专门找坏结果（失败、后悔、劝退、找不到、亏损、真实情况），因为成功者更爱发帖；不含用户的个人信息' },
    en: { type: 'array', items: { type: 'string' }, description: '3-5 个英文搜索词（2-5 个单词），适合 Reddit、Hacker News、Blind；问题涉及其他国家时，其中至少两个用当地语言写（例如德语、日语）；至少两个找坏结果（regret、can\'t find、struggling、reality、quit）；不含个人信息' },
    beliefs: { type: 'array', items: { type: 'string' }, description: '关于这个问题，大众和 AI 最常给出的 3-6 条建议或说法（刻板印象），后面要逐条用真实反馈检验。必须包含具体的方向推荐，例如「CS 转数据分析或数据科学更容易找工作」「转产品经理门槛低」' },
    options: { type: 'array', items: { type: 'string' }, description: '用户可能选择的 3-6 个具体方向或方案' },
    compareMarkets: { type: 'boolean', description: '仅当问题明确要求比较多个方向/方案的市场供需时为 true；学习或领域探索时为 false' },
  },
};

const reportSchema = {
  type: 'object', required: ['firstPrinciples', 'beliefs', 'markets', 'signals', 'voices', 'implications', 'caveats', 'platforms'],
  properties: {
    firstPrinciples: { type: 'string', description: 'Markdown，200-400 字：从供需、进入门槛、竞争人数、回报周期等基本面推理这个问题，不引用流行说法' },
    beliefs: {
      type: 'array', description: '逐条检验常见说法',
      items: { type: 'object', required: ['belief', 'verdict', 'reality', 'evidence'], properties: {
        belief: { type: 'string' }, verdict: { type: 'string', enum: ['成立', '不成立', '部分成立', '证据不足'] },
        reality: { type: 'string', description: '真实情况，写出具体的人群、时间和条件' },
        evidence: { type: 'array', items: { type: 'object', required: ['platform', 'point'], properties: { platform: { type: 'string' }, url: { type: 'string' }, date: { type: 'string' }, point: { type: 'string', description: '用自己的话概括，不长段引用' } } } },
      } },
    },
    markets: {
      type: 'array', description: '逐个方向比较同一时期的真实供需：岗位或名额有多少、多少人在竞争（投递比、录取率、失业率）、近一两年的趋势；与用户的基准选项（如继续做开发）对比',
      items: { type: 'object', required: ['option', 'demand', 'competition', 'trend', 'verdict', 'source'], properties: {
        option: { type: 'string' }, demand: { type: 'string', description: '岗位数、招聘指数或名额，带数字' }, competition: { type: 'string', description: '投递比、录取率、失业率、面试轮次，带数字' }, trend: { type: 'string', description: '近一两年变化' },
        verdict: { type: 'string', enum: ['更容易', '差不多', '更难', '数据不足'], description: '和基准选项比，进入这个方向更容易还是更难；没有可比数据时只能选数据不足' },
        source: { type: 'string' }, url: { type: 'string' }, date: { type: 'string' },
      } },
    },
    signals: { type: 'array', description: '硬数据：岗位数、投递比、录取率、薪资分位、失业率、价格等，每项注明来源和日期', items: { type: 'object', required: ['metric', 'value', 'source'], properties: { metric: { type: 'string' }, value: { type: 'string' }, source: { type: 'string' }, url: { type: 'string' }, date: { type: 'string' } } } },
    voices: { type: 'array', description: '6-12 条亲历者反馈的概括，覆盖中国和美国平台，不写用户名', items: { type: 'object', required: ['platform', 'gist', 'stance'], properties: { platform: { type: 'string' }, url: { type: 'string' }, date: { type: 'string' }, gist: { type: 'string' }, stance: { type: 'string', enum: ['支持', '反对', '复杂'] } } } },
    implications: { type: 'array', items: { type: 'string' }, description: '3-6 条对这位用户的具体含义，按重要性排序' },
    caveats: { type: 'array', items: { type: 'string' }, description: '样本偏差：发帖的人更可能是失败者或成功者、地区和时间差异、哪些说法只有个例' },
    platforms: { type: 'array', items: { type: 'string' }, description: '实际查到内容的平台' },
  },
};

const savedReportValidator = new Ajv({ strict: false }).compile({ ...reportSchema,
  required: [...reportSchema.required.filter((key) => key !== 'platforms'), 'asOf', 'question', 'searched'],
  properties: { ...reportSchema.properties, asOf: { type: 'string' }, question: { type: 'string' }, searched: {
    type: 'object', required: ['platforms', 'queries', 'hnComments'], properties: {
      platforms: { type: 'array', items: { type: 'string' } }, queries: { type: 'array', items: { type: 'string' } }, hnComments: { type: 'number' },
    },
  } },
});

export function usableRealityReport(value: unknown): value is RealityReport { return Boolean(savedReportValidator(value)) && !(value as RealityReport).missingOptions?.length; }

const strip = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/** Recent Hacker News comments for each query; text only, usernames dropped. */
export async function hnComments(queries: string[], opts: { months?: number; perQuery?: number; fetcher?: typeof fetch; signal?: AbortSignal } = {}) {
  const since = Math.floor(Date.now() / 1000) - (opts.months ?? 18) * 30 * 86400;
  const f = opts.fetcher ?? fetch;
  const out: { query: string; date: string; url: string; text: string }[] = [];
  for (const q of queries.slice(0, 5)) {
    try {
      const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=comment&numericFilters=created_at_i>${since}&hitsPerPage=${opts.perQuery ?? 12}`;
      const res = await f(url, { signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(opts.signal ? [opts.signal] : [])]) });
      if (!res.ok) continue;
      const data = (await res.json()) as { hits?: { comment_text?: string; created_at?: string; objectID?: string; story_title?: string }[] };
      for (const h of data.hits ?? []) {
        const text = strip(h.comment_text ?? '');
        if (text.length < 80) continue;
        out.push({ query: q, date: (h.created_at ?? '').slice(0, 10), url: `https://news.ycombinator.com/item?id=${h.objectID}`, text: text.slice(0, 500) });
      }
    } catch { /* one failed query does not stop the others */ }
  }
  return out;
}

/**
 * Search queries leave the machine (search services, the Hacker News API). The query prompt already asks for no personal
 * information; in a test with questions full of personal details, a few queries still carried health or relationship
 * details (「焦虑」「男朋友 收入高」). Queries with health or relationship details are dropped here; job, industry, city
 * tier, age band and topics such as children's schooling stay.
 */
const privateTerms = /焦虑症?|抑郁|确诊|怀孕|备孕|离婚|分手|男朋友|女朋友|老婆|老公|丈夫|妻子|伴侣|情侣|anxiety|depress|pregnan|divorc|boyfriend|girlfriend|my wife|my husband/i;
export const publicQuery = (query: unknown): query is string => typeof query === 'string' && query.trim().length > 0 && !privateTerms.test(query);

export async function researchReality(ai: AiService, input: { question: string; context?: string; model?: ModelRef | null; signal?: AbortSignal; fetcher?: typeof fetch; adjudicate?: boolean }): Promise<RealityReport> {
  const q = await ai.generate({ feature: 'maps.reality', model: input.model, schema: queriesSchema, maxTokens: 1500, signal: input.signal,
    system: '你在为一次实地调研准备搜索词。搜索词要能找到亲历者的真实帖子（求职记录、offer 汇报、复盘、吐槽），而不是营销文章。',
    prompt: `问题：${input.question}` });
  const plan = (q.json ?? {}) as { zh?: string[]; en?: string[]; beliefs?: string[]; options?: string[]; compareMarkets?: boolean };
  const zh = (plan.zh ?? []).filter(publicQuery).slice(0, 6), en = (plan.en ?? []).filter(publicQuery).slice(0, 5), beliefs = (plan.beliefs ?? []).slice(0, 6), options = (plan.options ?? []).slice(0, 6);
  const hn = await hnComments(en, { fetcher: input.fetcher, signal: input.signal });
  const hnText = hn.slice(0, 40).map((c, i) => `[HN${i + 1}] ${c.date} ${c.url}\n${c.text}`).join('\n\n');
  const r = await ai.generate({ feature: 'maps.reality', model: input.model, schema: reportSchema, maxTokens: 12000, web: { maxTurns: 24 }, timeoutMs: 10 * 60_000, signal: input.signal,
    system: `你是一名做实地调研的记者，今天是 ${today()}。你的工作是查清真实世界的情况，而不是复述常识。规则：
- 必须联网搜索，优先最近 18 个月的亲历者帖子和硬数据。中国平台：知乎、小红书、脉脉、牛客网、一亩三分地、V2EX、豆瓣、B 站评论；美国平台：Reddit（相关子版块）、Blind、Hacker News、X、Levels.fyi、Glassdoor；硬数据：官方统计、招聘网站岗位数、投递比、录取率、薪资分位。可以用 site: 限定平台。问题涉及其他国家或地区（例如德国、日本、新加坡）时，用当地语言搜当地的官方统计、劳动和移民部门的数据，以及当地的求职和移民社区（例如 r/germany、Make it in Germany、ハローワーク、厚生労働省、TokyoDev），中美平台只作补充。
- 社交平台的内容用自己的话概括，标平台、链接和日期，不写用户名，不长段引用。
- 常见说法与真实反馈冲突时，以有来源的真实反馈为准，直接说「这条说法不成立」并给出依据。
- 分清个例和普遍情况：只有一两个帖子的说法标「证据不足」。注意发帖人群的偏差。
- 先从基本面推理：供给多少人、需求多少岗位或名额、门槛和回报周期。
- 「技能能迁移」不等于「好找工作」。判断一个方向是否更容易，只看同一时期的供需数据：岗位数、投递比、录取率、失业率、面试轮次，并和用户的基准选项比。没有这类可比数据时，相关说法只能判「证据不足」，不能判「成立」或「部分成立」。
- 被普遍推荐的方向往往因为被推荐而更拥挤，要专门查它现在的竞争程度。
- ${endpointRule}
- 方向是一条要先走完的路（读研、留学、考证、培训、转行学习）时，markets 里的 competition 写走完以后在终点的竞争：同期毕业或持证的人数和对口岗位或客户的需求、每岗投递数、同背景人的去向；入口的报录比、录取率只能写成进入成本，并标明「入口」。
- 判断一个方向「容易不容易进」，只能用结果侧证据：每个岗位的投递数、回复率或面试率、录取率或报录比、应届生失业率、亲历者从投递到 offer 的真实记录。「岗位里入门级占比」「市场规模」「增长预测」只是供给侧数字，不能单独得出「更容易」：入门级占比高的同时，每个岗位也可能有几百人投递；招聘网站标「entry level」的岗位常常要求 2-3 年经验。
- 供给侧数字和结果侧证据冲突时（例如报告说入门岗占比不低，亲历者却普遍投几百份没有面试），以结果侧为准，并在 reality 里写明这个冲突和原因。
- 培训机构、训练营、留学中介、卖课平台发布的就业数据，不能作为「容易进入」「前景好」的依据；只能作为「宣传口径」列出，并写明发布方。
${skepticismRules}`,
    prompt: `问题：${input.question}${input.context ? `\n用户情况：${input.context}` : ''}

要逐条检验的常见说法：
${beliefs.map((b, i) => `${i + 1}. ${b}`).join('\n') || '（自行列出这个问题上最常见的建议）'}

${plan.compareMarkets ? 'markets的option字段逐字使用下列方向名；每个方向均须列出，没有可比数据则标明数据不足，不能省略。' : ''}
要逐个比较供需的方向：${options.join('、') || '（自行列出用户可选的方向，包括常被推荐的）'}

建议的搜索词：中文 ${zh.join('；')}；英文 ${en.join('；')}

已经取到的 Hacker News 近期评论（作为证据之一，可以引用编号对应的链接）：
${hnText || '（没有取到）'}` });
  const out = (r.json ?? {}) as Partial<RealityReport> & { platforms?: string[] };
  const normalizeOption = (value: string) => value.trim().toLowerCase().replace(/[\s，,、。.:：（）()「」"']/g, '');
  const missingOptions = plan.compareMarkets ? options.filter((option) => !(out.markets ?? []).some((market) => normalizeOption(market.option) === normalizeOption(option))) : [];
  const report: RealityReport = {
    comparisonRequested: Boolean(plan.compareMarkets), missingOptions, asOf: today(), question: input.question,
    firstPrinciples: out.firstPrinciples ?? '', beliefs: out.beliefs ?? [], markets: out.markets ?? [], signals: out.signals ?? [], voices: out.voices ?? [],
    implications: out.implications ?? [], caveats: out.caveats ?? [],
    searched: { platforms: [...new Set([...(out.platforms ?? []), ...(hn.length ? ['Hacker News'] : [])])], queries: [...zh, ...en], hnComments: hn.length },
  };
  // The report is a collection of claims, not a verdict: each one is tested before anything is written from it.
  if (input.adjudicate !== false && (report.beliefs.length || report.signals.length || report.markets.length)) {
    try { report.adjudication = await adjudicate(ai, report, input.model, input.signal); }
    catch (error) { if (input.signal?.aborted) throw error; report.caveats.push(`证据裁决没有完成（${(error as Error).message.slice(0, 80)}），以下说法未经反驳检验`); }
  }
  return report;
}

/** A compact digest for generation prompts: verdicts and hard data first. */
export function realityDigest(r: RealityReport | null | undefined, opts: { compact?: boolean } = {}) {
  if (!r || !savedReportValidator(r)) return '';
  const beliefs = r.beliefs.map((b) => `- 「${b.belief}」→ ${b.verdict}：${b.reality}`).join('\n');
  const markets = (r.markets ?? []).map((m) => `- ${m.option}：${m.verdict}；需求 ${m.demand}；竞争 ${m.competition}；趋势 ${m.trend}（${m.source}${m.date ? `，${m.date}` : ''}）`).join('\n');
  const signals = r.signals.slice(0, 10).map((s) => `- ${s.metric}：${s.value}（${s.source}${s.date ? `，${s.date}` : ''}）`).join('\n');
  return `\n\n真实世界调研（${r.asOf}，来自 ${r.searched.platforms.join('、') || '联网搜索'}；里面的说法都要经过下面的证据裁决才能用；与常识冲突时以经过裁决的证据为准，并在内容里点明）：
基本面：${r.firstPrinciples.replace(/\s+/g, ' ').slice(0, 800)}
常见说法检验：
${beliefs || '（无）'}
各方向真实供需对比：
${markets || '（无）'}
硬数据：
${signals || '（无）'}
对用户的含义：${r.implications.join('；')}${adjudicationText(r.adjudication, opts)}`;
}

/** Rules added to every planning prompt: reason from fundamentals and real reports, not from received wisdom. */
export const groundingRules = `判断标准：
- 不复述常见建议。每条建议都要能回答「真实世界里，这样做的人结果怎样」。有真实世界调研时以调研为准；调研和常识冲突时，明确指出常识错在哪里。
- 用第一性原理：拆到供给与需求、竞争人数、门槛、成本和回报周期，再下结论。
- ${endpointRule}
- 区分普遍情况和个例，说明结论成立的条件（地区、年份、背景）。
- 推荐方向时按真实的供需和成功率排序，不按技能是否相近排序；供需对比显示某个常被推荐的方向更难进入时，要直接说出来。
- 行业规模、长期就业预测和平均薪资只能作背景，不能据此得出某个方向「有前景」；对一个人的判断要建立在他会直接面对的数字上：面向他这个经验段的岗位数和占比、每个岗位的投递数、录取率或报录比、同背景人的结果。查不到这些数字时，直说缺少关键数据，不要用总量数字代替。
- 说法主要来自有利益的一方（培训和留学机构、招生方、招聘平台的宣传）时，写明是谁在这样说。
- 分清证据和推断：有数据或来源直接支持的写成判断；从机制推出来、没有直接数据的，写成推断并说明依据（「招聘方更可能……，因为……；没有找到直接数据」），或写成条件句。不要把推断写成和数据一样肯定的结论，悲观的推断也一样。口径不同的估计不能合并成一个区间；单个个例不能称为「下四分位」「中位数」这类分位，分位需要分布数据，个例只能写成「一个较差的例子」。
- 有证据裁决时严格按裁决用证据：不把「经不起检验」或「证据不足」的说法写成事实；乐观的说法比悲观的说法需要更强的证据；每条路线都要写出结果落在较坏四分之一时会怎样、怎么留余地。
- 孙学是分析的方法，不是出处：不要写「孙学认为」「按孙学的说法」，直接写判断和理由。
- 不要用「第 6 项」「上一条」「分支 5」这类位置指代别的条目，直接写出它的名称。
- 直接写内容，不要提到对话本身：不写「用户给的清单」「题目要求」「你提到的」这类话。
${skepticismRules}`;
