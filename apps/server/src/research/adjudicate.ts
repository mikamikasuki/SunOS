/**
 * Evidence adjudication: every claim the research collected is treated as a hypothesis, not as truth, however
 * authoritative its source looks. Reports are often written by people far from the ground (a journalist summarising a
 * press release, a course seller's survey, a forecast extrapolated from old data), so a claim is only used as fact after
 * it survives four tests that work in any field:
 *
 * 1. Provenance: who actually observed or measured this, how, on what sample, and how close they are to the outcome
 *    (did it themselves / counted transactions / summarised someone else / are selling something).
 * 2. Consequence test: if the claim were true, what else would have to be true? Check those consequences against the
 *    other evidence. A claim whose consequences contradict what practitioners report is contested.
 * 3. Targeted refutation: search specifically for evidence against the most decision-relevant claims (practitioners'
 *    results, criticism of the original study, newer data).
 * 4. Status: confirmed (independent sources of different kinds agree and the consequences hold), contested (credible
 *    evidence on both sides, both are shown), unreliable (no one close to the outcome supports it, or its consequences
 *    are contradicted), unverified (too little either way).
 *
 * Only confirmed claims may be written as facts; contested ones are written as a conflict with both sides; unreliable
 * ones are named as a common but wrong belief, never used as a basis.
 */
import type { AiService, ModelRef } from '../ai/index.js';
import { today } from '../http.js';
import type { RealityReport } from './reality.js';

export type ClaimStatus = 'confirmed' | 'contested' | 'unreliable' | 'unverified';
export interface AdjudicatedClaim {
  claim: string;
  producer: string;
  /** When the underlying data was measured (not when it was reported), e.g. 2024 or 2025-06; 不明 when unknown. */
  measuredAt?: string;
  proximity: '亲历或一手交易数据' | '官方或大样本统计' | '二手转述' | '观点或预测' | '营销或有利益';
  consequences: string;
  consequenceCheck: string;
  counterEvidence: string;
  /** What is actually true after the tests, in a form that can be written into content. */
  finding: string;
  /** Whether whoever says it gains when readers believe it, including marketing disguised as a personal story. */
  stake?: boolean;
  /** Whether the claim makes the path look better (easier, faster, better paid) or worse than people assume. */
  tilt: 'optimistic' | 'pessimistic' | 'neutral';
  status: ClaimStatus;
  /** How the claim may be used in content: as fact, as a conflict, as a corrected misconception, or not at all. */
  use: string;
}
export interface Adjudication {
  asOf: string;
  claims: AdjudicatedClaim[];
  /** What happens to someone in this situation when things go badly (the lower quarter, not the median), and how to plan for it. */
  worstCase: string;
  /**
   * The outside view: the success or failure rate of the closest reference class (new tea shops closing within a year,
   * new accounts that ever earn anything). Judgments start from it and adjust for the person; without it, single
   * stories stretch both optimism and pessimism. Null when no rate with a checkable source was found.
   */
  baseRate: { referenceClass: string; rate: string; source: string } | null;
  /**
   * Favourable conditions that are real but under-noticed. Scrutiny is asymmetric, not one-sided: without this slot the
   * only good news that survives is incidental, and maps turn into lists of reasons to give up. Each one must cite
   * checkable evidence close to the outcome, the same bar an optimistic claim needs to be confirmed.
   */
  opportunities: { point: string; evidence: string; condition: string; inference?: string; support?: '直接证明' | '间接推测' }[];
  summary: string;
  /** Cost and model of the adjudication call, for callers that report usage (workflow runs). */
  usage?: unknown;
  model?: unknown;
}

/**
 * Asymmetric scrutiny, shared by every prompt that collects or uses evidence. Optimistic results are over-reported
 * (people post offers, not silence; sellers publish placement rates; media repeat growth forecasts), so a claim that a
 * path is easier, faster or better paid needs stronger evidence than a claim that it is hard, and plans are built on the
 * bad case rather than the median.
 */
export const skepticismRules = `不对称审查（适用于任何领域）：
- 乐观结果天然被高估：成功的人才发帖晒结果，失败的人沉默；卖课、招生、平台和媒体因为读者相信「容易、赚钱、有前景」而获益；预测和行业报告常用旧数据外推。所以「更容易、更快、更赚钱、前景好、成功率高」这类说法要更严格：必须有离结果近、没有利益的证据（亲历者的完整记录、官方或大样本的结果统计），还要说明样本是否只包含成功者；只有一个来源、来源有利益、或只是供给侧数字和预测时，一律不能当事实。
- 悲观结果权重更高：亲历者报告的失败、长期找不到、亏损、后悔，即使是少量个例，也要作为真实存在的风险写出，并估计它有多常见；不要因为「只是个例」就忽略。
- 规划按坏情况做：给出结论时，先问「如果结果落在下四分位（比一般人更差），会怎样，他承受得起吗」，再看中位数；不要用成功者或平均值代表他会得到的结果。
- 权威不等于正确：媒体、机构、名人和报告的说法，和其他说法一样要经过出处、后果和反面证据的检验；记者转述的数字要追到最初是谁测的。`;

const schema = {
  type: 'object', required: ['claims', 'baseRate', 'worstCase', 'opportunities', 'summary'],
  properties: {
    claims: {
      type: 'array', maxItems: 14,
      items: {
        type: 'object', required: ['claim', 'producer', 'measuredAt', 'proximity', 'consequences', 'consequenceCheck', 'counterEvidence', 'finding', 'stake', 'tilt', 'status', 'use'],
        properties: {
          claim: { type: 'string', description: '要裁决的说法，尽量保留原数字和口径' },
          producer: { type: 'string', description: '这个说法最初是谁观察或测量的（不是谁转载的）、用什么方法、样本多大；查不到就写「出处不明」' },
          measuredAt: { type: 'string', description: '底层数据是什么时候测的（不是报道或转载的时间），写年份或年月，例如 2024、2025-06；查不到写「不明」' },
          proximity: { type: 'string', enum: ['亲历或一手交易数据', '官方或大样本统计', '二手转述', '观点或预测', '营销或有利益'], description: '按最初测量的人分级，不按转载的人：官方统计经多个互相独立的网站转载、数字一致时，仍是「官方或大样本统计」；只有一个转载来源、或各处数字对不上时才是「二手转述」' },
          consequences: { type: 'string', description: '如果这个说法是真的，还必须同时成立的 2-3 件事（可以被别的证据检验）' },
          consequenceCheck: { type: 'string', description: '这些推论和调研里其他证据（尤其是亲历者的结果）是否一致；不一致的地方具体写出来' },
          counterEvidence: { type: 'string', description: '专门搜索到的反面证据（亲历者结果、对原研究的批评、更新的数据），带来源和时间；没找到写「未找到」' },
          finding: { type: 'string', description: '检验后的真实情况，一句话，可以直接写进内容；原说法不成立时写出更接近真实的版本' },
          stake: { type: 'boolean', description: '最初测量或说出这个说法的人（不是转载它的人）是否因为读者相信而获益。官方或大样本数据被卖课网站转载，stake 仍是 false，只需在 producer 里写明转载方。获益包括：卖课、带货、引流到私域或社群、招商、招生、软广。包括伪装成亲历者分享的软文（结尾引流、留联系方式、推荐某个课程或品牌）' },
          tilt: { type: 'string', enum: ['optimistic', 'pessimistic', 'neutral'], description: '针对原说法（claim 原文），不是检验后的结论：原说法让这条路看起来更容易、更快、更赚钱就是 optimistic，即使检验后发现它不成立；让它看起来更难或风险更大是 pessimistic' },
          status: { type: 'string', enum: ['confirmed', 'contested', 'unreliable', 'unverified'], description: '原说法本身（claim 字段原文）的状态，不是修正后的版本：原说法的方向或结论被推翻就是 unreliable，即使修正后的说法有证据。方向和数量级成立、只是数字有小偏差或口径要补充时判 confirmed，在 finding 里写出准确的数字和口径；不要因为细节不精确就降级' },
          use: { type: 'string', description: '写进内容时该怎么用：作为事实 / 作为冲突并列两方 / 作为「常见但不成立的说法」纠正 / 不使用' },
        },
      },
    },
    baseRate: {
      type: 'object', required: ['referenceClass', 'rate', 'source'],
      description: '基础比率：和提问者处境最接近的一类人或事，整体的成功率或失败率（例如「三线城市新开的加盟茶饮店，一年内关店的比例」「新注册的小红书账号，一年内有任何收入的比例」）。找不到可靠数字时 rate 写「未找到」，不要编',
      properties: {
        referenceClass: { type: 'string', description: '参照的人群或事物，尽量具体' },
        rate: { type: 'string', description: '比例和口径，例如「约 30%（一年内关店）」；没有写「未找到」' },
        source: { type: 'string', description: '来源和测量时间' },
      },
    },
    worstCase: { type: 'string', description: '3-4 句：处在这个问题里的人如果结果落在较坏的四分之一，会是什么样（多久、损失多少、最常见的失败方式，带证据），以及规划时该怎样为它留余地' },
    opportunities: {
      type: 'array', maxItems: 4,
      items: {
        type: 'object', required: ['point', 'evidence', 'inference', 'support', 'condition'],
        properties: {
          point: { type: 'string', description: '真实存在但被大多数人忽略的有利条件或机会（例如某个细分方向、某个时间窗口、某类人更有优势）' },
          evidence: { type: 'string', description: '离结果近、没有利益的证据：官方或大样本的结果统计、多个亲历者的完整记录；带来源和时间' },
          inference: { type: 'string', description: '一句话说明这条证据怎样推出这个有利条件；如果证据只说明了相关的事、推不出它，直说' },
          support: { type: 'string', enum: ['直接证明', '间接推测'], description: '证据本身直接证明了这个有利条件，还是只能间接推测出来' },
          condition: { type: 'string', description: '它对谁、在什么条件下成立' },
        },
      },
      description: '经得起同样检验的好消息；没有就返回空数组，不要为了平衡硬凑',
    },
    summary: { type: 'string', description: '3-5 句：哪些流行说法经不起检验、为什么会流传（谁在说、离结果多远），真实情况更可能是什么' },
  },
};

const system = () => `你是一名不迷信权威的调查员，今天是 ${today()}。调研收集到的每一条说法都只是待检验的假设，不管它来自媒体、机构、报告还是名人。很多报告是离现场很远的人写的：转述新闻稿的记者、卖课机构的调查、用旧数据外推的预测。你的工作是用四步检验它们，并且必须联网做第 3 步：
1. 出处：最初是谁观察或测量的、方法和样本、什么时候测的，他离真实结果有多近；转载不是出处，报道时间也不是测量时间（2026 年的文章常引用 2023 年的数据）。
2. 后果检验：如果说法为真，还必须同时成立什么？用调研里的其他证据，尤其是亲历者的真实结果去对照。说法的推论和亲历者结果矛盾时，它就有争议，即使来源看起来权威。
3. 针对性反驳：对最影响决定的说法，专门搜索反面证据：亲历者的结果、对原始研究的批评、更新的数据。
亲历者的帖子也要看利益：结尾引流、留联系方式、推荐课程或品牌、晒收益截图带邀请码的，按营销处理，stake 记为 true。
4. 定级（针对原说法本身，不是你修正后的版本；修正后的真实情况写进 finding；方向和数量级成立、只是细节不准时判 confirmed 并在 finding 里纠正细节，「基本属实」就是 confirmed）：confirmed（不同类型的独立来源一致、推论成立）；contested（双方都有可信证据，必须并列）；unreliable（没有离结果近的人支持，或推论被结果否定）；unverified（两边都太少）。
离结果越近的证据权重越高：亲历者的真实结果和一手交易数据 > 官方或大样本的结果统计 > 对供给的描述 > 媒体转述 > 预测和营销。不要因为来源有名就降低检验标准，也不要因为说法反常识就直接接受。
先找基础比率：和提问者处境最接近的一类人或事，整体的成功率或失败率，这是判断个人胜算的起点；个例和帖子数量不能代替比例。
审查是不对称的，不是一边倒的：真实存在、证据离结果近但被多数人忽略的有利条件，要单独找出来写进 opportunities，它们和乐观说法一样要过检验；没有就留空，不要硬凑。
对乐观的说法，第 3 步的反驳搜索必须做：搜「（这件事） 失败 / 后悔 / 劝退 / 找不到 / 亏损 / 真实情况」以及英文的 regret、can't find、reality、scam 等，看沉默的大多数是什么结果。
${skepticismRules}`;

export async function adjudicate(ai: AiService, report: RealityReport, model?: ModelRef | null, signal?: AbortSignal): Promise<Adjudication> {
  const claims = [
    ...report.beliefs.map((b) => `说法检验：「${b.belief}」→ ${b.verdict}：${b.reality}（依据：${(b.evidence ?? []).map((e) => `${e.point}，${e.platform}${e.date ? `，${e.date}` : ''}`).join('；') || '无'}）`),
    ...(report.markets ?? []).map((m) => `方向供需：${m.option}：${m.verdict}；需求 ${m.demand}；竞争 ${m.competition}；趋势 ${m.trend}（${m.source}${m.date ? `，${m.date}` : ''}）`),
    ...report.signals.map((s) => `硬数据：${s.metric}：${s.value}（${s.source}${s.date ? `，${s.date}` : ''}）`),
  ];
  const voices = report.voices.map((v) => `[${v.stance}] ${v.gist}（${v.platform}${v.date ? `，${v.date}` : ''}）`).join('\n');
  const { usage: _usage, model: _model, ...adjudication } = await runAdjudication(ai, { feature: 'maps.reality', model, signal, prompt: `问题：${report.question}\n\n要裁决的说法（选最影响决定的最多 14 条）：\n${claims.join('\n')}\n\n亲历者反馈（用来做后果检验）：\n${voices || '（无）'}` });
  return adjudication;
}

/**
 * The same adjudication for any text, for example a research report in a workflow: the claims are picked out of the
 * text first, so a report written by someone far from the ground is checked before later steps write from it.
 */
export async function adjudicateText(ai: AiService, input: { question?: string; text: string; model?: ModelRef | null; signal?: AbortSignal; feature?: string }): Promise<Adjudication> {
  const question = input.question?.trim() || '（从文本判断它想回答什么问题）';
  return runAdjudication(ai, { feature: input.feature ?? 'workflows.research', model: input.model, signal: input.signal,
    prompt: `问题：${question}\n\n先从下面的文本里挑出最影响结论的说法（数字、趋势、「容易 / 难 / 赚钱 / 有前景」这类判断，最多 14 条），原样保留数字和口径，再逐条裁决：\n${input.text.slice(0, 30_000)}` });
}

async function runAdjudication(ai: AiService, call: { feature: string; model?: ModelRef | null; signal?: AbortSignal; prompt: string }): Promise<Adjudication> {
  const r = await ai.generate({ feature: call.feature, model: call.model, signal: call.signal, schema, maxTokens: 9000, web: { maxTurns: 10 }, timeoutMs: 6 * 60_000, system: system(), prompt: call.prompt });
  const out = (r.json ?? {}) as Partial<Adjudication>;
  return { asOf: today(), claims: (out.claims ?? []).slice(0, 14).map((c) => enforceScrutiny(c)), baseRate: checkedBaseRate(out.baseRate), worstCase: String(out.worstCase ?? ''), opportunities: checkedOpportunities(out.opportunities), summary: String(out.summary ?? ''), usage: r.usage, model: r.model };
}

/** A base rate counts only with a number and a checkable source (a year or a link); otherwise there is none. */
export function checkedBaseRate(v: unknown): Adjudication['baseRate'] {
  const b = v as { referenceClass?: unknown; rate?: unknown; source?: unknown } | null | undefined;
  if (!b || typeof b.rate !== 'string' || /未找到|不明/.test(b.rate) || !/\d/.test(b.rate)) return null;
  if (!/\d{4}|https?:\/\//.test(String(b.source ?? ''))) return null;
  return { referenceClass: String(b.referenceClass ?? ''), rate: b.rate, source: String(b.source) };
}

/** Opportunities without checkable evidence (a year or a link) are dropped: good news gets no lower bar than any other claim. */
export function checkedOpportunities(list: unknown): Adjudication['opportunities'] {
  if (!Array.isArray(list)) return [];
  // The model states how the evidence leads to the point and whether it proves it (S34b: lower GMV at new stores was
  // offered as proof that big brands are safer). Inferred upsides are kept but only as leads to verify, like any
  // unverified claim; dropping them left half the questions with no upside at all (S34c).
  return list.filter((o) => o && typeof o.point === 'string' && o.point.trim() && /\d{4}|https?:\/\//.test(String(o.evidence ?? ''))).slice(0, 4)
    .map((o) => ({ point: String(o.point), evidence: String(o.evidence), condition: String(o.condition ?? ''), inference: String(o.inference ?? ''), support: o.support === '直接证明' ? '直接证明' as const : '间接推测' as const }));
}

const closeToOutcome = new Set(['亲历或一手交易数据', '官方或大样本统计']);
/**
 * The model's grading is checked against its own provenance fields, so the rule does not depend on recognising any
 * phrase or field: an optimistic claim is never confirmed unless it rests on evidence close to the outcome and a
 * refutation search was actually made; any claim resting only on marketing is unreliable.
 */
export function enforceScrutiny(raw: AdjudicatedClaim, now = today()): AdjudicatedClaim {
  // Models sometimes leave the tilt out; an unlabeled claim gets the stricter treatment rather than the looser one.
  const c = { ...raw, tilt: raw.tilt ?? 'optimistic', finding: raw.finding ?? '' };
  // A refutation search counts only if it reports nothing found or cites something checkable (a year, a link, a named
  // source in brackets); a bare sentence like 「也有人不同意」 is not a search.
  const counter = c.counterEvidence?.trim() ?? '';
  const searched = /未找到|没有找到|not found/i.test(counter) || /\d{4}|https?:\/\/|[（(][^）)]{2,}[）)]/.test(counter);
  if (c.proximity === '营销或有利益' && c.status === 'confirmed') return { ...c, status: 'unreliable', use: '不使用：只有有利益的一方这样说' };
  // A 「personal story」 that ends in a course, a referral or a franchise pitch is marketing, whatever proximity it claims.
  if (c.stake && c.tilt === 'optimistic' && c.status === 'confirmed') return { ...c, status: 'unreliable', use: '不使用：说这话的人因为读者相信而获益（可能是伪装成亲历的软文）' };
  // Old data is the commonest way a report drifts from reality: markets that were open two years ago are often crowded
  // now, precisely because they were recommended. Optimistic claims need data measured in the last two years.
  const measured = Number(String(c.measuredAt ?? '').match(/(?:19|20)\d{2}/)?.[0] ?? NaN);
  if (c.tilt === 'optimistic' && c.status === 'confirmed' && !(Number(now.slice(0, 4)) - measured < 2)) {
    return { ...c, status: 'unverified', use: `只能写成待验证：乐观说法依据的数据${Number.isNaN(measured) ? '测量时间不明' : `测于 ${measured} 年，已过时`}` };
  }
  if (c.tilt === 'optimistic' && c.status === 'confirmed' && (!closeToOutcome.has(c.proximity) || !searched)) {
    return { ...c, status: 'unverified', use: '只能写成待验证：乐观说法缺少离结果近的证据或没有做反驳检验' };
  }
  return c;
}

const statusLabel: Record<ClaimStatus, string> = { confirmed: '可作事实', contested: '有争议，必须并列两方', unreliable: '经不起检验，不得作为依据', unverified: '证据不足，只能写成待验证' };

const shortLabel: Record<ClaimStatus, string> = { confirmed: '可作事实', contested: '有争议', unreliable: '经不起检验', unverified: '证据不足' };

/** The adjudication as instructions for anything written from the research. */
export function adjudicationText(a: Adjudication | null | undefined, opts: { compact?: boolean } = {}) {
  if (!a?.claims?.length) return '';
  // Chat carries this on every turn that mentions the map; it needs each claim's status and tested finding, not the
  // provenance and consequence analysis behind them (about a fifth of the length).
  if (opts.compact) {
    return `\n\n证据裁决（${a.asOf}；状态针对原说法，写内容时用检验后的情况）：\n${a.claims.map((c) => `- 【${shortLabel[c.status] ?? c.status}${c.stake ? '，说话人有利益' : ''}】${c.claim}${c.finding ? ` → ${c.finding}` : ''}`).join('\n')}${a.baseRate ? `\n同类整体结果：${a.baseRate.referenceClass}：${a.baseRate.rate}（${a.baseRate.source}）` : ''}\n较坏情况：${a.worstCase}\n只有【可作事实】的能当事实用；【经不起检验】的只能作为被纠正的说法提到。`;
  }
  return `\n\n证据裁决（${a.asOf}；写内容时必须遵守，不得把「不得作为依据」的说法当成事实）：
${a.claims.map((c) => `- 【${statusLabel[c.status] ?? c.status}${c.tilt === 'optimistic' ? '，乐观说法' : c.tilt === 'pessimistic' ? '，悲观结果' : ''}${c.stake ? '，说话人有利益' : ''}】${c.status === 'confirmed' && c.finding ? `${c.finding}（原说法：${c.claim}）` : c.claim}\n  出处：${c.producer}${c.measuredAt ? `，测于 ${c.measuredAt}` : ''}（${c.proximity}）；后果检验：${c.consequenceCheck}；反面证据：${c.counterEvidence}${c.finding ? `；检验后的真实情况：${c.finding}` : ''}；用法：${c.use}`).join('\n')}
${a.baseRate ? `基础比率（先验）：${a.baseRate.referenceClass}：${a.baseRate.rate}（${a.baseRate.source}）。判断这个人的胜算时先从这个比例出发，再按他的具体条件说明为什么上调或下调，不要用个例代替比例。` : '基础比率：没有找到可靠的同类整体成功率或失败率。写胜算时要说明缺少这个数字，不要用个例或帖子数量估计比例。'}
较坏情况：${a.worstCase}
${a.opportunities?.length ? `有利条件（同样要写出，不要只写风险；【证据直接支持】的可以当事实写，【推测】的只能写成「可能的机会，需要自己核实」并给出核实办法）：\n${a.opportunities.map((o) => `- 【${o.support === '直接证明' ? '证据直接支持' : '推测'}】${o.point}（${o.evidence}；${o.inference ? `推理：${o.inference}；` : ''}成立条件：${o.condition}）`).join('\n')}\n` : ''}裁决结论：${a.summary}
使用规则：方括号里的状态针对原说法；写内容时用「检验后的真实情况」，不要照抄原说法。只有【可作事实】的原说法能当事实写；【有争议】的写成冲突，两方的来源都写出，规划按较坏的一方准备；【经不起检验】的只能作为「常见但不成立的说法」点名纠正，写明是谁在说、为什么不成立；【证据不足】的写成待验证，并给出用户自己核实的办法。悲观结果即使证据少也要作为风险写出。`;
}
