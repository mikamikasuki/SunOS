import { describe, expect, it, vi } from 'vitest';
import { settlePremortem, premortemConditions, type Premortem } from '../../apps/server/src/thinking/premortem.js';
import { calcContext, computeDecision, type CalcInput, type OptionInput } from '../../apps/server/src/thinking/decision-calc.js';
import { prepareDecision } from '../../apps/server/src/thinking/decision.js';
import { analyzeFirstPrinciples } from '../../apps/server/src/thinking/first-principles.js';

// Pre-mortem (事前验证): settling, the stop-line condition text, its place in the calculation context, and its
// pass-through in prepareDecision and analyzeFirstPrinciples. The AI service is a plain stub that answers by the
// request's schema. No real model calls and no database.

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

/** A stub AiService: `generate` answers by the request, and `handler` decides the answer. */
function fakeAi(handler: (opts: any) => any) {
  return { generate: vi.fn(async (opts: any) => handler(opts)) } as any;
}

const item = (cause: string, signal = '看日均客流', stopLine = '连续 3 个月低于 80 人则停止') => ({ cause, signal, stopLine });

describe('settlePremortem', () => {
  it('returns an empty list for a non-array input', () => {
    expect(settlePremortem(undefined)).toEqual([]);
    expect(settlePremortem(null)).toEqual([]);
    expect(settlePremortem({ cause: 'x', signal: 'y', stopLine: '1 个月' })).toEqual([]);
    expect(settlePremortem('text')).toEqual([]);
  });

  it('drops items without a cause or without a signal, and tolerates null entries', () => {
    const out = settlePremortem([
      null,
      { signal: '看销量', stopLine: '1 个月' },
      { cause: '没有信号的原因', stopLine: '1 个月' },
      { cause: '   ', signal: '看销量', stopLine: '1 个月' },
      item('有效的原因'),
    ]);
    expect(out.map((p) => p.cause)).toEqual(['有效的原因']);
  });

  it('dedupes identical causes, keeping the first', () => {
    const out = settlePremortem([item('房租压垮现金流', '看银行流水'), item('房租压垮现金流', '看别的信号', '6 个月内亏损超过 5 万元')]);
    expect(out).toHaveLength(1);
    expect(out[0].signal).toBe('看银行流水');
  });

  it('keeps at most three causes', () => {
    const out = settlePremortem([item('原因一'), item('原因二'), item('原因三'), item('原因四'), item('原因五')]);
    expect(out.map((p) => p.cause)).toEqual(['原因一', '原因二', '原因三']);
  });

  it('trims text and clips cause, signal and stopLine to 200 characters', () => {
    const long = '长'.repeat(250);
    const out = settlePremortem([{ cause: `  ${long}  `, signal: `  ${long}`, stopLine: `${long} 3 个月` }]);
    expect(out).toHaveLength(1);
    expect(out[0].cause).toHaveLength(200);
    expect(out[0].signal).toHaveLength(200);
    expect(out[0].stopLine).toHaveLength(200);
    expect(out[0].cause.startsWith('长')).toBe(true);
    expect(out[0].cause).not.toMatch(/\s/);
  });

  it('marks a stop line measurable when it has an Arabic, full-width or Chinese numeral', () => {
    const lines = ['3 个月', '三个月', '６０份', '收入低于 8000 元', '一百份'];
    // One call per line: settlePremortem keeps at most three causes.
    const flags = lines.map((s) => settlePremortem([item('原因', '信号', s)])[0].measurable);
    expect(flags).toEqual([true, true, true, true, true]);
  });

  it('marks a stop line not measurable when it has no numeral or is empty', () => {
    const out = settlePremortem([
      item('原因甲', '信号', '如果明显变差就停止'),
      item('原因乙', '信号', ''),
      item('原因丙', '信号', '看情况再说'),
    ]);
    expect(out.map((p) => p.measurable)).toEqual([false, false, false]);
    expect(out[1].stopLine).toBe('');
  });
});

describe('premortemConditions', () => {
  const list: Premortem[] = [
    { cause: 'A', signal: 's', stopLine: '3 个月内日均低于 50 人', measurable: true },
    { cause: 'B', signal: 's', stopLine: '如果变差就停', measurable: false },
    { cause: 'C', signal: 's', stopLine: '现金低于 5 万元', measurable: true },
  ];

  it('joins only the measurable stop lines with a full-width semicolon', () => {
    expect(premortemConditions(list)).toBe('3 个月内日均低于 50 人；现金低于 5 万元');
  });

  it('returns an empty string when there are no measurable stop lines', () => {
    expect(premortemConditions([])).toBe('');
    expect(premortemConditions([list[1]])).toBe('');
  });
});

describe('calcContext with pre-mortem', () => {
  const options: OptionInput[] = [
    { name: '稳妥开店', prior: null, guess: 0.5, evidence: [], success: 30, middle: 10, failure: -2, middleShare: 0.5, cost: 5, maxLoss: 3, reversible: false, signalMonths: 6 },
    { name: '先试点开店', prior: null, guess: 0.5, evidence: [], success: 60, middle: 10, failure: -5, middleShare: 0.5, cost: 2, maxLoss: 5, reversible: true, signalMonths: 2 },
  ];
  const input: CalcInput = { unit: '万元', tolerance: 10, options, pick: '' };

  it('includes the pre-mortem heading, each cause and the rule that stop lines come from it', () => {
    const calc = computeDecision(input);
    const premortem: Premortem[] = [
      { cause: '客流长期不足', signal: '每周客流计数', stopLine: '连续 2 个月日均低于 60 人', measurable: true },
      { cause: '租金涨幅超预期', signal: '续约报价', stopLine: '租金超过 1.2 万元', measurable: true },
    ];
    const text = calcContext({ ...calc, premortem });
    expect(text).toContain('事前验证');
    expect(text).toContain('客流长期不足');
    expect(text).toContain('租金涨幅超预期');
    expect(text).toContain('每周客流计数');
    expect(text).toContain('连续 2 个月日均低于 60 人');
    expect(text).toContain('改判条件和止损线从这里的止损线中选');
  });

  it('contains no pre-mortem text when the calculation has none', () => {
    const text = calcContext(computeDecision(input));
    expect(text).not.toContain('事前验证');
    expect(text).toContain('决策计算');
  });
});

describe('prepareDecision with a stubbed AI service', () => {
  // Personal question without any market cue, so no web check is started.
  const question = '我三十五岁，存款四十万，想辞职去开一家咖啡店，还是先留在公司';

  const calcResponse = (premortem: unknown[]) => ({
    applicable: true,
    unit: '万元',
    tolerance: 10,
    premortem,
    options: [
      { name: '稳妥开店', prior: null, guess: 0.5, evidence: [], success: 30, middle: 10, failure: -2, middleShare: 0.5, cost: 5, maxLoss: 3, reversible: false, signalMonths: 6 },
      { name: '先试点开店', prior: null, guess: 0.5, evidence: [], success: 60, middle: 10, failure: -5, middleShare: 0.5, cost: 2, maxLoss: 5, reversible: true, signalMonths: 2 },
    ],
  });

  function stub(premortem: unknown[]) {
    return fakeAi((opts: any) => {
      const s = opts.schema;
      if (s.required?.includes('applicable')) return wrap(calcResponse(premortem));
      if (s.properties?.kind) return wrap({ kind: 'personal', situationKnown: true });
      if (s.required?.includes('notes')) return wrap({ notes: '内部分析：现金能撑 12 个月。' });
      throw new Error('unexpected schema');
    });
  }

  it('routes personal, marks the situation known, and keeps only the best option pre-mortem', async () => {
    const ai = stub([
      { option: '稳妥开店', cause: '客流不稳', signal: '看日均人数', stopLine: '3 个月内低于 40 人' },
      { option: '先试点开店', cause: '试点客流不够', signal: '每周计数', stopLine: '连续 2 个月日均低于 60 人' },
      { option: '先试点开店', cause: '摊位收入不稳定', signal: '月度流水', stopLine: '如果变差就停' },
    ]);
    const prep = await prepareDecision(ai, null, question, '');
    expect(prep).not.toBeNull();
    expect(prep!.kind).toBe('personal');
    expect(prep!.situationKnown).toBe(true);
    expect(prep!.analysis).toContain('现金能撑 12 个月');
    expect(prep!.calc).not.toBeNull();
    expect(prep!.calc!.best).toBe('先试点开店');
    const causes = prep!.calc!.premortem!.map((p) => p.cause);
    expect(causes).toEqual(['试点客流不够', '摊位收入不稳定']);
    expect(causes).not.toContain('客流不稳');
    expect(prep!.calc!.premortem!.map((p) => p.measurable)).toEqual([true, false]);
  });

  it('matches a pre-mortem option that is a substring of the option name', async () => {
    const ai = stub([
      { option: '先试点', cause: '试点客流不够', signal: '每周计数', stopLine: '连续 2 个月日均低于 60 人' },
      { option: '稳妥', cause: '客流不稳', signal: '看日均人数', stopLine: '3 个月内低于 40 人' },
    ]);
    const prep = await prepareDecision(ai, null, question, '');
    expect(prep!.calc!.best).toBe('先试点开店');
    expect(prep!.calc!.premortem!.map((p) => p.cause)).toEqual(['试点客流不够']);
  });
});

describe('analyzeFirstPrinciples with a stubbed AI service', () => {
  const decompose = {
    goal: { win: '开店一年内经营利润为正', horizon: '一年', constraints: [] },
    fundamentals: [
      { id: 'F1', truth: '咖啡店收入等于客流乘以客单价', kind: '经济与供需', whyBedrock: '收入的定义', evidence: '常识', confidence: '较确定' },
      { id: 'F2', truth: '房租按月固定支付', kind: '制度与规则', whyBedrock: '合同条款', evidence: '推理', confidence: '确定' },
    ],
    quantities: [{ name: '月租金', value: '15000 元', source: '用户提供', status: '有出处' }],
    assumptions: [{ belief: '开店就能赚钱', origin: '类比', verdict: '取决于条件', reason: 'F1', condition: '客流能覆盖固定成本' }],
  };
  const rebuildBase = {
    rebuild: [{ step: '固定成本每月约 1.5 万元', uses: ['F2', '月租金'], reasoning: '租金固定' }],
    conclusion: '在没有确定客流之前不应直接开店',
    nonConsensus: [],
    leverage: [],
    firstStep: '用两周做客流计数',
  };
  const review = { issues: [], downgrade: [], unknowns: [], confidence: '中', confidenceWhy: '数据未核实', verdict: '在没有确定客流之前不应直接开店' };

  function stub(rebuildExtra: Record<string, unknown>) {
    return fakeAi((opts: any) => {
      const s = opts.schema;
      if ('fundamentals' in (s.properties ?? {})) return wrap(structuredClone(decompose));
      if ('rebuild' in (s.properties ?? {})) return wrap({ ...structuredClone(rebuildBase), ...rebuildExtra });
      if ('downgrade' in (s.properties ?? {})) return wrap(structuredClone(review));
      if ('checks' in (s.properties ?? {})) return wrap({ checks: [] });
      throw new Error('unexpected schema');
    });
  }

  const input = { topic: '要不要开一家咖啡店', feature: 'maps.firstPrinciples', model: null };

  it('returns both pre-mortem items with the right measurable flags', async () => {
    const ai = stub({
      premortem: [
        { cause: '客流长期不足', signal: '每周客流计数', stopLine: '连续 2 个月日均低于 60 人' },
        { cause: '合伙人意见分歧', signal: '月度决策会议记录', stopLine: '如果有人明显不满就停下来谈' },
      ],
    });
    const result = await analyzeFirstPrinciples(ai, input);
    expect(result.premortem).toHaveLength(2);
    expect(result.premortem!.map((p) => p.cause)).toEqual(['客流长期不足', '合伙人意见分歧']);
    expect(result.premortem!.map((p) => p.measurable)).toEqual([true, false]);
    expect(result.premortem![0].signal).toBe('每周客流计数');
  });

  it('returns an empty pre-mortem when the rebuild gives none', async () => {
    const result = await analyzeFirstPrinciples(stub({}), input);
    expect(result.premortem).toEqual([]);
    expect(result.conclusion).toBe('在没有确定客流之前不应直接开店');
  });
});
