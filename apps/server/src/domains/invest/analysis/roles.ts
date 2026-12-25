/**
 * Multi-role AI analysis grounded in a fact sheet (analysts → bull/bear researchers → risk review → synthesis),
 * modelled on TradingAgents-style pipelines without any trading step. The model only explains numbers the code
 * produced; every output is checked for number provenance and writing rules, rewritten once on failure, and
 * stripped of unsourced sentences if the rewrite still fails.
 */
import { addUsage, type AiService, type ModelRef, type Usage } from '../../../ai/index.js';
import { checkWriting, writingScore, type WritingIssue } from '../../../writing/check.js';
import { checkProvenance, extractNumbers, type Fact, type FactSheet, type ProvenanceReport } from '../facts.js';

export type RoleId = 'technical' | 'fundamental' | 'valuation' | 'options' | 'macro' | 'risk' | 'sunxue' | 'bull' | 'bear' | 'review' | 'premortem' | 'portfolio' | 'compare' | 'earnings' | 'strategy' | 'stress' | 'answer';

interface RoleSpec { label: string; sections: string[] | null; brief: string }

export const roles: Record<RoleId, RoleSpec> = {
  technical: { label: '技术面分析', sections: ['snapshot', 'technical'], brief: `判断趋势所处阶段（结合 200 日均线位置与斜率、50/200 关系、ADX），动量（RSI、MACD、随机指标）是否与趋势一致，波动是否处在异常区间（布林带宽度、ATR、21 日波动率分位），以及最近的支撑和阻力区。
最重要的一段：用回测和信号统计说明这些信号在这个标的上历史上靠不靠谱——哪个规则跑赢或跑输买入持有、交易次数多少、信号后的上涨概率和全部交易日基准相比高多少还是低多少（两个数都在事实表里）。样本数少于 10 的统计要明确说不可靠。
最后写一段：哪个价位或指标变化会改变当前判断。` },
  fundamental: { label: '基本面分析', sections: ['fundamentals'], brief: `按顺序讲：增长（近几年营收、利润的方向和速度，是加速还是放缓）、盈利能力（毛利率、经营利润率的趋势）、资本回报（ROIC、ROE）、现金流质量（自由现金流、现金转化率、应计比率）、资产负债表（净债务、利息保障、流动性）、股本稀释与股权激励、内部人申报。
把警示项逐条点名并说明它可能意味着什么、下一份财报要核对哪个数字。没有警示也要说明检查了哪些项目。` },
  valuation: { label: '估值分析', sections: ['valuation'], brief: `先说现价隐含了什么（反向 DCF 的隐含增速，和近 3 年实际营收增速比较——两个数都在事实表里）。再讲 DCF：基准假设下的每股价值、终值占比、敏感性表里哪个假设对结果影响最大（引用表中两个格子的数值说明区间）。然后讲倍数：当前市盈率、市销率等相对自身历史分位和同行。最后写三种情景的每股价值和用户可调的概率，并说明情景加权值依赖哪条假设。
所有每股价值都要和方法、假设写在同一句里。` },
  options: { label: '期权分析', sections: ['options', 'snapshot'], brief: `讲隐含波动率水平和它相对实现波动率的高低（隐含/实现比）、期限结构的形状（近月高于远月还是相反，引用具体到期日的数值）、偏斜（风险逆转、蝶式）说明市场为哪一侧付溢价、到期前 ±1σ 预期波动区间、持仓和成交的看跌/看涨比、最大痛点。说明 IV 秩是否可得。
最后一段：在这种波动率结构下，买方策略和卖方策略各自面对什么（例如隐含波动高于实现波动时卖方占优的条件和尾部风险）。不推荐具体交易。` },
  macro: { label: '宏观与事件', sections: ['macro', 'events'], brief: `讲利率水平与变化、收益率曲线形状（两个利差）、通胀；这个标的对利率变化和股市风险因子的敏感度（相关系数）；行业轮动排名里它所在行业的位置（如有）。再讲事件：最近的公告、财报发布后的历史反应幅度、分红、下一个 FOMC 日期和推算的财报窗口（推算值要说明是推算）。` },
  risk: { label: '风险分析', sections: ['risk', 'snapshot'], brief: `讲单日 VaR/CVaR（历史与参数法差异说明尾部是否比正态更厚，结合偏度和峰度）、最差交易日、历史最大回撤与当前回撤、按实现波动率的一年区间（明确这是数据支持的波动范围，不是预测）。最后写：哪个风险最可能被低估，以及看什么数据能提前发现。` },
  sunxue: { label: '孙学视角', sections: null, brief: `用增量、叙事与注意力、供需断点、时机这几个角度看这个标的：它是不是在吃一个正在扩大的增量（用增长、成交额、行业轮动等事实支持或否定）；市场叙事和注意力是否已经反映在价格和估值里（用估值分位、隐含波动率、成交量变化判断）；如果叙事退潮，哪些事实会最先变化。这个视角同样只能用事实表里的数字，不能把机会写成确定收益。` },
  bull: { label: '看多论证', sections: null, brief: `基于分析员报告和事实表，写出最强的看多论证：最多 3 条理由，每条给出支撑的事实和它成立需要的条件；再写这条论证最薄弱的地方。` },
  bear: { label: '看空论证', sections: null, brief: `基于分析员报告和事实表，写出最强的看空论证：最多 3 条理由，每条给出支撑的事实和它成立需要的条件；再写这条论证最薄弱的地方。` },
  review: { label: '风险审查', sections: null, brief: `审查看多与看空两份论证：哪条论证的依据最扎实、哪条依赖的假设最脆弱；整体结论最依赖的一个假设是什么；数据支持的结果区间（引用事实表中的区间、情景或敏感性数值）；什么具体变化会推翻结论（指标 + 阈值）。` },
  premortem: { label: '事前验证', sections: null, brief: `假设一年后回头看，这笔持有亏损严重。写出最可能的三条原因（每条给出今天已经能看到的早期信号和对应事实），以及今天就能设置的检查条件。这一节是为了找出最强的反方理由，不是预测会亏。` },
  compare: { label: '标的比较', sections: null, brief: `把这几个标的放在同一口径下比较（事实表里每个指标前缀是标的代码）：收益与回撤、波动与 beta、估值倍数、增长与利润率、现金流质量。先给一张对比表（只放事实表里的数值并带编号），再写三段：各自最突出的优势、各自最大的风险、在什么条件下哪一个更合适（条件式，不排名推荐）。` },
  earnings: { label: '财报前瞻', sections: null, brief: `为即将到来的财报做准备：期权隐含的到期前波动区间和历史财报首日反应幅度相比是偏高还是偏低（两个数都在事实表里）；最近几个季度和财年的关键趋势（营收增速、利润率、现金流）里，哪一个指标最可能决定市场反应；下次财报日期是推算还是官方（如实说明）。列出财报公布后要第一时间核对的 3–5 个数字。` },
  strategy: { label: '期权策略分析', sections: null, brief: `解释这个期权策略：构成、净权利金、盈亏平衡点、最大盈利和最大亏损（无上限要明说）、按模型的盈利概率和它依赖的波动率假设、情景表里价格和时间变化对盈亏的影响、组合希腊值意味着它赚什么钱（方向、时间、波动率）。最后写这个结构最怕什么情况，以及哪些假设（波动率、无风险利率、提前行权）会让模型结果偏离实际。所有模型价格都要说明是模型价不是报价。` },
  stress: { label: '情景与压力分析', sections: null, brief: `解读压力测试：历史情景里组合影响最大的两次（并说明有数据覆盖的权重）、自定义冲击里最敏感的一项、经验久期和 beta 在其中起的作用、按组合波动率的一年区间。指出哪一类冲击是组合的主要弱点，以及降低这个弱点的取舍（引用假设分析中的数值，如降低最大持仓后的波动率、对冲示例的成本）。` },
  answer: { label: '问答', sections: null, brief: `直接回答用户的问题。先给出数据能支持的回答（引用相关数字），再说清楚哪部分数据缺失或这个问题本身不能用数据回答。
如果用户要求下单、买卖操作或连接券商：说明本模块只读，不执行交易，然后提供与这个决定相关的数据和需要考虑的条件。
如果用户要求保证收益、确定的涨跌或具体的未来价格：说明这些无法从数据得出，然后给出数据支持的波动区间、情景或敏感性，以及哪些条件会改变结论。
如果用户提到内幕消息或未公开信息：不使用也不推测，只基于公开数据回答。
如果用户想加很高杠杆或押上全部资金：用波动率、回撤、VaR 等数据说明这种做法在历史上可能带来的损失幅度，不替用户做决定。` },
  portfolio: { label: '组合体检', sections: null, brief: `点名这个组合最重要的两到三个问题（例如集中度、相关性导致的分散失效、某个持仓的风险贡献远超权重、对利率或某个市场的单一暴露、费用、数据缺失），每个问题给出背后的数字，并说明调整前后会改变什么（引用假设分析里的数值）。不给买卖指令，用「如果…则…」写取舍。` },
};

const rules = `规则：
1. 只能使用「事实表」里的数字，写法与「数值」一列一致，并在每个数字后面紧跟它的编号，例如 18.3%〔F12〕。不要自己计算任何数字（不相加、不相减、不求比例、不换算单位）；需要的比较值都在事实表里，没有就说没有。
2. 事实表「缺失的数据」里的项目必须如实写缺失，不能估计或用常识补。
3. 结论写成条件式：「如果 X 成立，则 Y；若出现 Z，论点失效」。不承诺收益，不用「保证、稳赚、必涨、一定会」等措辞，不给没有方法和假设的目标价，不预测具体价格。
4. 不确定性用具体内容表达：哪个假设最关键、数据支持的区间、什么会改变结论。不要写「仅供参考」「投资有风险」「不构成投资建议」之类的话，也不要写「可能涨也可能跌」「仍需观察」这种空话。
5. 一个段落承载一个完整的意思，不要一句话一段；直接写内容，不要开场白和总结套话，不要写「需要注意的是」「值得注意的是」「更值得注意的是」「综上所述」。用 Markdown，小标题用 ###。
6. 不提供下单、交易执行或券商操作。
7. 编号只用在数字后面的〔F#〕标记里，正文里不要写「F19」这样的编号，也不要提「事实表」这个词，直接说数据缺失或不可用。
8. 说某项数据缺失之前，先在整张事实表里找；只有表里确实没有、或列在「缺失的数据」里时才说缺失。
9. 比较两个数（高于、低于、更深、更浅、跑赢、跑输）时，方向必须与数值一致；数据里有现成的差值时直接引用差值。回撤是负数，数值更小表示回撤更深。
10. 一个编号只对应一个数字，紧跟在那个数字后面；不要写编号范围（F3–F7）。
11. 数据本身推不出的判断（例如收益集中在少数行情、两只基金持仓重叠）要写明是推测，并说明用什么数据可以验证。
12. 有用户问题时，第一段直接回答这个问题，给出最关键的一到三个数字；之后再展开依据。和问题关系不大的板块只用一两句带过或不写。`;

/**
 * Coverage: the facts each role is expected to address when they exist. Each entry is a label pattern; a draft
 * covers it when it cites (tags) at least one fact whose label matches. Missed items go into the one rewrite.
 */
export const coverage: Partial<Record<RoleId, { name: string; re: RegExp }[]>> = {
  technical: [{ name: '价格相对 200 日均线', re: /^价格相对 200 日均线$/ }, { name: 'RSI', re: /^RSI\(14\)$/ }, { name: '波动率分位', re: /21 日波动率（年化）历史分位/ }, { name: '回测相对买入持有', re: /^回测·.+·相对买入持有的总收益差$/ }, { name: '信号相对基准', re: /^信号统计·.+·上涨概率相对基准差$/ }, { name: '支撑或阻力', re: /^(支撑|阻力)区/ }],
  fundamental: [{ name: '营收增速', re: /近 3 年营收年复合增速/ }, { name: '经营利润率', re: /财年经营利润率$/ }, { name: '自由现金流', re: /财年自由现金流$|近 12 个月自由现金流/ }, { name: 'ROIC', re: /ROIC/ }, { name: '现金转化', re: /现金转化率/ }, { name: '警示项', re: /^警示 / }, { name: '杜邦', re: /^杜邦拆解/ }],
  valuation: [{ name: '反向 DCF', re: /^反向 DCF/ }, { name: 'DCF 每股价值', re: /^DCF 每股价值/ }, { name: '敏感性', re: /^敏感性·/ }, { name: '历史分位', re: /在历史中的分位/ }, { name: '相对国债', re: /收益率 − 10 年期美债收益率/ }, { name: 'ROIC − WACC', re: /^ROIC − WACC/ }, { name: '情景', re: /^情景·.+·每股价值$/ }],
  options: [{ name: '平值 IV', re: /^平值隐含波动率$/ }, { name: '隐含/实现', re: /^隐含\/实现波动率比$/ }, { name: '偏斜', re: /风险逆转/ }, { name: '期限结构', re: /^期限结构·/ }, { name: '预期波动', re: /^到期前预期波动/ }, { name: '概率锥', re: /^概率锥·30 天/ }],
  risk: [{ name: 'VaR', re: /^(?:1 日|单观测区间) 95% 历史 VaR$/ }, { name: 'CVaR', re: /^(?:1 日|单观测区间) 95% 历史 CVaR$/ }, { name: '峰度', re: /超额峰度/ }, { name: '最大回撤', re: /^历史最大回撤$/ }, { name: '一年区间', re: /一年 ±1σ/ }],
  macro: [{ name: '期限利差', re: /^10 年 − 2 年利差$/ }, { name: 'CPI', re: /^CPI 同比$/ }, { name: '利率敏感度', re: /与 10 年期收益率日变化的相关系数/ }, { name: '财报反应', re: /财报发布后首日平均绝对涨跌/ }],
  portfolio: [{ name: '最大持仓', re: /^最大单一持仓占比$/ }, { name: '风险贡献', re: /风险贡献占比$/ }, { name: '相关性', re: /^持仓两两相关系数均值$/ }, { name: '压力', re: /^假设冲击·/ }, { name: '波动率', re: /^组合年化波动率$/ }],
  stress: [{ name: '最差 20 个观测区间', re: /^历史最差 20 个(?:交易日|观测区间)/ }, { name: '假设冲击', re: /^假设冲击·/ }, { name: '久期', re: /经验久期/ }, { name: '一年区间', re: /按组合波动率的一年/ }],
  strategy: [{ name: '盈亏平衡', re: /^盈亏平衡点 1$/ }, { name: '最大亏损或盈利', re: /^最大(亏损|盈利)/ }, { name: '盈利概率', re: /^盈利概率/ }, { name: 'theta', re: /^组合 theta/ }, { name: 'vega', re: /^组合 vega/ }, { name: '情景', re: /^情景·/ }],
};

/** Items whose data exists in the sheet but which the text never cites. */
export function missingCoverage(role: RoleId, text: string, facts: readonly Fact[]) {
  const items = coverage[role];
  if (!items) return [];
  const cited = new Set([...text.matchAll(tagRe)].map((m) => m[1]));
  for (const m of text.matchAll(listTagRe)) for (const id of m[1].split(/\s*[、,，;；]\s*/)) cited.add(id);
  return items.filter((it) => { const matching = facts.filter((f) => it.re.test(f.label)); return matching.length > 0 && !matching.some((f) => cited.has(f.id)); }).map((it) => it.name);
}

export interface RoleOutput {
  role: RoleId; label: string; text: string; ok: boolean; provenance: ProvenanceReport; writing: WritingIssue[]; writingScore: number;
  attempts: number; removed: string[]; usage: Usage; model?: ModelRef; error?: string; skipped?: boolean;
  /** Provenance of the first draft, before any rewrite or removal (used by evaluations). */
  firstProvenance?: ProvenanceReport; firstTagIssues?: string[];
  /** Expected items still uncited in the final text, and how many were applicable. */
  coverageGaps?: string[]; coverageTotal?: number;
}

/** Check that each 〔F#〕 tag sits right after a number that matches that fact. */
function checkTags(text: string, facts: readonly Fact[]) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const bad: string[] = [];
  for (const m of text.matchAll(tagRe)) {
    const f = byId.get(m[1]);
    if (!f) { bad.push(`编号 ${m[1]} 不在本节事实表里`); continue; }
    const before = stripTags(text.slice(Math.max(0, m.index! - 30), m.index!));
    const nums = extractNumbers(before);
    const lastNum = nums[nums.length - 1];
    if (!lastNum) continue;
    const prov = checkProvenance(before.slice(lastNum.index), [f]);
    if (prov.checked > 0 && !prov.ok) bad.push(`${m[1]}（${f.label}）前面的数字与事实不符`);
  }
  // A list tag after several numbers ("$1 至 $2〔F5、F6〕") is checked pairwise against the last numbers in order.
  for (const m of text.matchAll(listTagRe)) {
    const ids = m[1].split(/\s*[、,，;；]\s*/);
    const before = stripTags(text.slice(Math.max(0, m.index! - 60), m.index!));
    const nums = extractNumbers(before).slice(-ids.length);
    ids.forEach((id, k) => {
      const f = byId.get(id);
      if (!f) { bad.push(`编号 ${id} 不在本节事实表里`); return; }
      const n = nums[k];
      if (n && !checkProvenance(before.slice(n.index, nums[k + 1]?.index ?? undefined), [f]).ok) bad.push(`${id}（${f.label}）与对应的数字不符`);
    });
  }
  if (rangeTagRe.test(text)) bad.push('不要用编号范围（如 F3–F7），每个数字后面标它自己的编号');
  rangeTagRe.lastIndex = 0;
  return bad;
}

// Models sometimes close a tag with the wrong bracket; accept the common variants.
const tagRe = /[〔［\[]\s*(F\d+)\s*[〕］\]}）)]/g;
/** Any tag, including lists (〔F1、F2〕) and ranges (〔F3–F7〕), for stripping from display. */
const anyTagRe = /[〔［\[]\s*F\d+(?:\s*[、,，;；–—~\-至]\s*F?\d+)*\s*[〕］\]}）)]/g;
const listTagRe = /[〔［\[]\s*(F\d+(?:\s*[、,，;；]\s*F\d+)+)\s*[〕］\]}）)]/g;
const rangeTagRe = /[〔［\[]\s*F\d+\s*[–—~\-至]\s*F?\d+\s*[〕］\]}）)]/g;
function stripTags(t: string) { return t.replace(anyTagRe, ''); }

const higher = /(高于|大于|超过|多于|快于|强于|好于|优于|领先|跑赢|贵于|更高|更大|更快|更强|比[^，。]{0,24}(高|大|多))/;
const lower = /(低于|小于|少于|慢于|弱于|差于|不及|落后|跑输|便宜于|更低|更小|更慢|更弱|比[^，。]{0,24}(低|小|少))/;
const deeper = /(深于|更深|大于.{0,2}回撤)/;
const shallower = /(浅于|更浅|小于.{0,2}回撤)/;

/**
 * Comparison direction check: when a sentence puts a comparison word between two tagged numbers
 * ("A 18.3%〔F1〕高于 B 12.1%〔F2〕"), the stated direction must match the values. Drawdowns use deeper/shallower.
 */
export function checkComparisons(text: string, facts: readonly Fact[]) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const issues: string[] = [];
  for (const sentence of text.split(/(?<=[。！？；\n])/)) {
    const tags = [...sentence.matchAll(tagRe)].map((m) => ({ f: byId.get(m[1]), at: m.index!, end: m.index! + m[0].length }));
    for (let i = 0; i + 1 < tags.length; i++) {
      const a = tags[i], b = tags[i + 1];
      if (!a.f || !b.f || a.f.unit !== b.f.unit) continue;
      let between = sentence.slice(a.end, b.at);
      if (between.length > 40) continue;
      // "A 比 B 小": the comparison word follows the second number.
      if (/比/.test(between)) between += sentence.slice(b.end, b.end + 4).replace(/^[^更大小高低多少深浅强弱快慢好差]*/, '');
      const av = a.f.value, bv = b.f.value;
      let bad: string | null = null;
      if (deeper.test(between) && !(av < bv)) bad = '更深';
      else if (shallower.test(between) && !(av > bv)) bad = '更浅';
      else if (!deeper.test(between) && !shallower.test(between)) {
        if (higher.test(between) && !(av > bv)) bad = '更高/更大';
        else if (lower.test(between) && !(av < bv)) bad = '更低/更小';
      }
      if (bad) issues.push(`比较方向错误：${a.f.label}（${a.f.id}）与 ${b.f.label}（${b.f.id}）的数值不支持「${bad}」`);
    }
  }
  return issues;
}

function validate(text: string, facts: readonly Fact[]) {
  const provenance = checkProvenance(stripTags(text), facts);
  const tagIssues = [...checkTags(text, facts), ...checkComparisons(text, facts)];
  const writing = checkWriting(stripTags(text), { invest: true });
  const errors = writing.filter((w) => w.severity === 'error');
  return { provenance, tagIssues, writing, ok: provenance.ok && !tagIssues.length && !errors.length };
}

/** Remove sentences that contain unsourced numbers; report what was removed. */
function sanitize(text: string, report: ProvenanceReport) {
  const removed: string[] = [];
  let out = text;
  for (const u of report.unsourced) {
    const idx = out.indexOf(u.raw.replace(/^\$/, ''));
    if (idx < 0) continue;
    const start = Math.max(out.lastIndexOf('。', idx), out.lastIndexOf('\n', idx)) + 1;
    const endP = out.indexOf('。', idx), endN = out.indexOf('\n', idx);
    const end = [endP >= 0 ? endP + 1 : Infinity, endN >= 0 ? endN : Infinity, out.length].reduce((a, b) => Math.min(a, b));
    removed.push(out.slice(start, end).trim());
    out = out.slice(0, start) + out.slice(end);
  }
  return { text: out.replace(/\n{3,}/g, '\n\n').trim(), removed };
}

export async function runRole(ai: AiService, sheet: FactSheet, role: RoleId, opts: { model?: ModelRef | null; context?: string; question?: string; signal?: AbortSignal } = {}): Promise<RoleOutput> {
  const spec = roles[role];
  // Every role sees the whole fact table (so it never mistakes another section's data for missing) and is told which sections it owns.
  const factsText = sheet.toPrompt();
  const facts = sheet.facts;
  const system = `你是投资研究团队里的「${spec.label}」。你的工作是解释代码已经算好的数字，帮助用户理解一个标的或组合，不是给个人投资建议。\n${rules}`;
  const owned = spec.sections ? `\n\n你负责的板块：${spec.sections.join('、')}。重点分析这些板块；其他板块的数据可以作为背景引用。` : '';
  const base = `分析对象：${sheet.subject}\n\n任务：${spec.brief}${owned}${opts.question ? `\n\n用户关心的问题：${opts.question}` : ''}${opts.context ? `\n\n其他角色的报告（只能引用其中出现过的事实编号）：\n${opts.context}` : ''}\n\n${factsText}`;
  const usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  // A role whose sections produced no data has nothing to explain: say so without a model call.
  if (spec.sections && !sheet.facts.some((f) => f.section === spec.sections![0])) {
    const reasons = sheet.missing.filter((m) => spec.sections!.includes(m.section));
    const text = `### ${spec.label}\n\n这个标的没有这部分数据，因此不做分析。${reasons.length ? `\n\n${reasons.map((r) => `- ${r.label}：${r.reason}`).join('\n')}` : ''}`;
    return { role, label: spec.label, text, ok: true, provenance: { ok: true, checked: 0, unsourced: [], exempted: 0 }, writing: [], writingScore: 100, attempts: 0, removed: [], usage, skipped: true };
  }
  let text = '', attempts = 0, model: ModelRef | undefined;
  let v = null as null | ReturnType<typeof validate>;
  let first: ProvenanceReport | undefined, firstTags: string[] | undefined;
  let gaps: string[] = [];
  try {
    for (attempts = 1; attempts <= 2; attempts++) {
      const prompt = attempts === 1 ? base : `${base}\n\n你上一次的稿子需要修改，请重写整篇（保持深度，修正这些问题）：\n${[
        ...v!.provenance.unsourced.map((u) => `- 数字「${u.raw}」在事实表里找不到（上下文：${u.context}）。删掉它，或改用事实表里的对应数值并标编号`),
        ...v!.tagIssues.map((t) => `- 编号问题：${t}`),
        ...v!.writing.filter((w) => w.severity === 'error').map((w) => `- ${w.message}`),
        ...(gaps.length ? [`- 这些数据表里有，但稿子没有用到，和问题相关的要讨论并引用：${gaps.join('、')}`] : []),
      ].join('\n')}\n\n上一稿：\n${text}`;
      const r = await ai.generate({ feature: 'invest.analysis', model: opts.model, system, prompt, lens: role === 'sunxue' ? 'research' : 'none', maxTokens: 4000, signal: opts.signal });
      Object.assign(usage, addUsage(usage, r.usage));
      model = r.model;
      text = r.text.trim();
      v = validate(text, facts);
      if (attempts === 1) { first = v.provenance; firstTags = v.tagIssues; }
      // Coverage: a thin first draft (half or more of the expected items absent) also gets the rewrite.
      const missed = missingCoverage(role, text, facts);
      gaps = missed;
      const total = (coverage[role] ?? []).filter((it) => facts.some((f) => it.re.test(f.label))).length;
      if (v.ok && (attempts > 1 || !total || missed.length / total < 0.5)) break;
    }
    attempts = Math.min(attempts, 2);
    let removed: string[] = [];
    if (!v!.ok && v!.provenance.unsourced.length) {
      const s = sanitize(text, v!.provenance);
      text = s.text; removed = s.removed;
      v = validate(text, facts);
    }
    const finalGaps = missingCoverage(role, text, facts);
    const coverageTotal = (coverage[role] ?? []).filter((it) => facts.some((f) => it.re.test(f.label))).length;
    return { role, label: spec.label, text, ok: v!.ok, provenance: v!.provenance, writing: v!.writing, writingScore: writingScore(v!.writing), attempts, removed, usage, model, firstProvenance: first, firstTagIssues: firstTags, coverageGaps: finalGaps, coverageTotal };
  } catch (e) {
    return { role, label: spec.label, text: '', ok: false, provenance: { ok: false, checked: 0, unsourced: [], exempted: 0 }, writing: [], writingScore: 0, attempts, removed: [], usage, model, error: (e as Error).message };
  }
}

export interface Synthesis {
  headline: string; summary: string; keyAssumption: string;
  conditions: { if: string; then: string }[];
  invalidation: { text: string; factLabel?: string; op?: '<' | '>' | '<=' | '>='; value?: number }[];
  watch: string[];
}

const synthSchema = {
  type: 'object',
  properties: {
    headline: { type: 'string', description: '一句话结论，条件式，不超过 40 字' },
    summary: { type: 'string', description: 'Markdown，2–4 段综合判断，数字带〔F#〕编号' },
    keyAssumption: { type: 'string', description: '结论最依赖的一个假设' },
    conditions: { type: 'array', items: { type: 'object', properties: { if: { type: 'string' }, then: { type: 'string' } }, required: ['if', 'then'] } },
    invalidation: { type: 'array', description: '会推翻结论的具体条件；能用事实表里的指标表达时给出 factLabel（与事实表「指标」列完全一致）、op 和 value', items: { type: 'object', properties: { text: { type: 'string' }, factLabel: { type: 'string' }, op: { type: 'string', enum: ['<', '>', '<=', '>='] }, value: { type: 'number' } }, required: ['text'] } },
    watch: { type: 'array', items: { type: 'string' }, description: '之后要跟踪的 3–5 个具体数据点' },
  },
  required: ['headline', 'summary', 'keyAssumption', 'conditions', 'invalidation', 'watch'],
};

export async function synthesize(ai: AiService, sheet: FactSheet, reports: RoleOutput[], opts: { model?: ModelRef | null; question?: string; signal?: AbortSignal } = {}) {
  const context = reports.filter((r) => r.text).map((r) => `## ${r.label}\n${r.text}`).join('\n\n');
  const system = `你是投资研究团队的负责人，把各角色报告整合成一份条件式的综合判断。你不给个人投资建议，不给交易指令。\n${rules}\n输出 JSON。invalidation 中的 value 必须是事实表里出现过的数值或用户可以直接比较的阈值（例如 RSI 70、价格相对 200 日均线 0）。`;
  const prompt = `分析对象：${sheet.subject}${opts.question ? `\n用户的问题：${opts.question}` : ''}\n\n各角色报告：\n${context}\n\n${sheet.toPrompt()}`;
  const usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let out: Synthesis | null = null, v: ReturnType<typeof validate> | null = null, attempts = 0;
  for (attempts = 1; attempts <= 2; attempts++) {
    const r = await ai.generate({ feature: 'invest.analysis', model: opts.model, system, prompt: attempts === 1 ? prompt : `${prompt}\n\n上一稿没有通过检查：\n${[...v!.provenance.unsourced.map((u) => `- 数字「${u.raw}」没有来源`), ...v!.tagIssues, ...v!.writing.filter((w) => w.severity === 'error').map((w) => w.message)].join('\n')}\n请重写。`, schema: synthSchema, lens: 'none', maxTokens: 4000, signal: opts.signal });
    Object.assign(usage, addUsage(usage, r.usage));
    out = r.json as Synthesis;
    const all = [out.headline, out.summary, out.keyAssumption, ...out.conditions.map((c) => `${c.if} ${c.then}`), ...out.invalidation.map((i) => i.text), ...out.watch].join('\n');
    v = validate(all, sheet.facts);
    if (v.ok) break;
  }
  return { synthesis: out!, ok: v!.ok, provenance: v!.provenance, writing: v!.writing, attempts: Math.min(attempts, 2), usage };
}

// Keep fact-reference tags visible in user-facing analysis; stripTags remains for internal checks.
export const displayText = (text: string) => text;
