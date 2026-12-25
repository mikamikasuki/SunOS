import { describe, expect, it } from 'vitest';
import type { AiService, ModelRef } from '../../apps/server/src/ai/index.js';
import { computeDecision, type CalcResult, type OptionInput } from '../../apps/server/src/thinking/decision-calc.js';
import { majorDecision, opposingCase, opposingRepair, respondsTo, type OpposingCase } from '../../apps/server/src/thinking/opposing-case.js';

// Hand-computed inputs (all priors 0.5, middleShare 0.5, cost 0, unit 万元):
// 留在原公司 (X): success 100, failure -20 → N = -10, EV = 0.5·100 + 0.5·(-10) = 45, ifFails -20, maxLoss 20.
// 换到新公司 (Y): success 50, failure -5  → N = -2.5, EV = 0.5·50 + 0.5·(-2.5) = 23.75, ifFails -5, maxLoss 10.
// Flip for X: threshold = (EV_Y + cost - N_X) / (S_X - N_X) = (23.75 + 10) / 110 ≈ 0.307, current 0.5 → not close.
// With Y success 82.5: EV_Y = 40, threshold = 50 / 110 ≈ 0.455, distance 0.045 < 0.1 → close.

const opt = (name: string, over: Partial<OptionInput> = {}): OptionInput => ({
  name,
  prior: { referenceClass: '同类项目', rate: 0.5, source: '参照库' },
  evidence: [],
  success: 0,
  middle: 0,
  failure: 0,
  middleShare: 0.5,
  cost: 0,
  maxLoss: 0,
  reversible: true,
  signalMonths: 3,
  ...over,
});

const X = '留在原公司';
const Y = '换到新公司';

const xOpt = (over: Partial<OptionInput> = {}) => opt(X, { success: 100, failure: -20, maxLoss: 20, ...over });
const yOpt = (over: Partial<OptionInput> = {}) => opt(Y, { success: 50, failure: -5, maxLoss: 10, ...over });

const calcOf = (options: OptionInput[], tolerance: number | null = 100): CalcResult =>
  computeDecision({ unit: '万元', tolerance, options, pick: '' });

const ordinary = () => calcOf([xOpt(), yOpt()]);
const closeCalc = () => calcOf([xOpt(), yOpt({ success: 82.5 })]);

const model = { provider: 'claude-cli', model: 'claude-haiku-5-5' } as unknown as ModelRef;

interface Call { feature: string; model?: unknown; lens?: string; writing?: boolean; schema?: unknown; system: string; prompt: string; maxTokens?: number }

function stubAi(json: unknown) {
  const calls: Call[] = [];
  const ai = {
    generate: async (req: Call) => {
      calls.push(req);
      return { text: '', json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 } };
    },
  } as unknown as AiService;
  return { ai, calls };
}

const baseInput = (calc: CalcResult) => ({
  feature: 'thinking.decision',
  model,
  question: '要不要换工作？',
  said: '我最担心的是现金流，但我的存款够撑十二个月。',
  evidence: ['同类转岗者在一年内的成功率约一半', '用户的存款记录'],
  calc,
});

describe('majorDecision', () => {
  it('returns null without a best or a runner-up', () => {
    expect(majorDecision('要不要换工作？', calcOf([xOpt()]))).toBeNull();
    expect(majorDecision('要不要换工作？', calcOf([]))).toBeNull();
    expect(majorDecision('要不要换工作？', null)).toBeNull();
    expect(majorDecision('要不要换工作？', undefined)).toBeNull();
  });

  it('returns null for an ordinary, reversible, bearable, not-close decision', () => {
    const calc = ordinary();
    expect(calc.best).toBe(X);
    expect(calc.runnerUp).toBe(Y);
    expect(calc.flip?.close).toBe(false);
    expect(majorDecision('周末去哪里玩比较好？', calc)).toBeNull();
  });

  it('gives the closeness reason when the flip point is close', () => {
    const calc = closeCalc();
    expect(calc.flip?.close).toBe(true);
    expect(majorDecision('周末去哪里玩比较好？', calc)).toBe('结论离翻转点很近');
  });

  it('gives the bearable reason when the best option maxLoss exceeds tolerance', () => {
    // Both options exceed a tolerance of 15, so both stay candidates and X is still best.
    const calc = calcOf([xOpt(), yOpt({ maxLoss: 18 })], 15);
    expect(calc.best).toBe(X);
    expect(calc.options.find((o) => o.name === X)?.bearable).toBe(false);
    expect(majorDecision('周末去哪里玩比较好？', calc)).toBe('推荐方案的最大损失超过承受线');
  });

  it('gives the reversibility reason when the best option is not reversible', () => {
    const calc = calcOf([xOpt({ reversible: false }), yOpt()]);
    expect(calc.best).toBe(X);
    expect(majorDecision('周末去哪里玩比较好？', calc)).toBe('推荐方案不能反悔');
  });

  it('checks closeness before bearable and reversibility', () => {
    const calc = calcOf([xOpt({ reversible: false, maxLoss: 20 }), yOpt({ success: 82.5, maxLoss: 18 })], 15);
    expect(calc.flip?.close).toBe(true);
    expect(calc.options.find((o) => o.name === X)?.bearable).toBe(false);
    expect(majorDecision('要不要换工作？', calc)).toBe('结论离翻转点很近');
  });

  it('checks bearable before reversibility', () => {
    // Both options exceed the tolerance of 15 so both stay candidates; X is still best and not reversible.
    const calc = calcOf([xOpt({ reversible: false }), yOpt({ maxLoss: 18 })], 15);
    expect(calc.best).toBe(X);
    expect(calc.runnerUp).toBe(Y);
    expect(calc.flip?.close).toBe(false);
    expect(majorDecision('要不要换工作？', calc)).toBe('推荐方案的最大损失超过承受线');
  });

  it.each(['辞职', '买房', '贷款', '创业', '离婚', '全部积蓄', '梭哈'])('names the wording %s when it appears in the question', (word) => {
    const reason = majorDecision(`我想${word}，怎么办？`, ordinary());
    expect(reason).not.toBeNull();
    expect(reason).toContain(word);
  });
});

describe('opposingCase', () => {
  it('makes one generate call with lens none, writing false, the given feature and model, and a schema', async () => {
    const { ai, calls } = stubAi({ points: [] });
    await opposingCase(ai, baseInput(ordinary()));
    expect(calls).toHaveLength(1);
    expect(calls[0].lens).toBe('none');
    expect(calls[0].writing).toBe(false);
    expect(calls[0].feature).toBe('thinking.decision');
    expect(calls[0].model).toBe(model);
    expect(calls[0].schema).toBeTruthy();
    expect(calls[0].schema).toMatchObject({ type: 'object', required: ['points'] });
  });

  it('names both the current best and the runner-up in the system prompt', async () => {
    const { ai, calls } = stubAi({ points: [] });
    await opposingCase(ai, baseInput(ordinary()));
    expect(calls[0].system).toContain(`「${X}」`);
    expect(calls[0].system).toContain(`「${Y}」`);
  });

  it('puts the question, the words, every evidence entry as [n], and each option numbers in the prompt', async () => {
    const calc = ordinary();
    const input = baseInput(calc);
    const { ai, calls } = stubAi({ points: [] });
    await opposingCase(ai, input);
    const prompt = calls[0].prompt;
    expect(prompt).toContain(input.question);
    expect(prompt).toContain(input.said);
    input.evidence.forEach((e, i) => expect(prompt).toContain(`[${i + 1}] ${e}`));
    for (const o of calc.options) {
      expect(prompt).toContain(`${o.name}：成功率 ${Math.round(o.probability * 100)}%`);
      expect(prompt).toContain(`期望值 ${o.ev}万元`);
      expect(prompt).toContain(`失败时 ${o.ifFails}万元`);
    }
  });

  it('keeps only points with a basis citing [n] or 用户自述, trimmed and at most 3', async () => {
    const { ai } = stubAi({
      points: [
        { point: '  换到新公司的成长空间更大  ', basis: '[2] 同类转岗者的晋升记录' },
        { point: '没有依据的论点', basis: '' },
        { point: '凭感觉', basis: '我觉得' },
        { point: '用户的存款能撑过过渡期', basis: '用户自述：存款够撑十二个月' },
        { point: '第三条有效论点', basis: '[1]' },
        { point: '第四条应被截掉', basis: '[1]' },
      ],
    });
    const result = await opposingCase(ai, baseInput(ordinary()));
    expect(result.case?.points).toEqual([
      { point: '换到新公司的成长空间更大', basis: '[2] 同类转岗者的晋升记录' },
      { point: '用户的存款能撑过过渡期', basis: '用户自述：存款够撑十二个月' },
      { point: '第三条有效论点', basis: '[1]' },
    ]);
  });

  it('accepts a basis that says 自述 without 用户', async () => {
    const { ai } = stubAi({ points: [{ point: '他自述过很在意稳定', basis: '自述：很在意稳定' }] });
    const result = await opposingCase(ai, baseInput(ordinary()));
    expect(result.case?.points).toHaveLength(1);
  });

  it('clips point and basis to 200 characters', async () => {
    const long = 'x'.repeat(300);
    const { ai } = stubAi({ points: [{ point: `  ${long}`, basis: `[1]${long}` }] });
    const result = await opposingCase(ai, baseInput(ordinary()));
    expect(result.case?.points[0].point).toHaveLength(200);
    expect(result.case?.points[0].basis).toHaveLength(200);
  });

  it('returns a null case when no point survives', async () => {
    const { ai } = stubAi({ points: [{ point: '没有依据', basis: '' }, { point: '凭感觉', basis: '我觉得' }] });
    const result = await opposingCase(ai, baseInput(ordinary()));
    expect(result.case).toBeNull();
    expect(result.usage).toEqual({ inputTokens: 1, outputTokens: 1, costUsd: 0 });
  });

  it('returns a null case when the json has no points array', async () => {
    const { ai } = stubAi(undefined);
    const result = await opposingCase(ai, baseInput(ordinary()));
    expect(result.case).toBeNull();
  });

  it('returns the case with option = runner-up and responded false', async () => {
    const { ai } = stubAi({ points: [{ point: '换到新公司的成长空间更大', basis: '[2] 晋升记录' }] });
    const result = await opposingCase(ai, baseInput(ordinary()));
    expect(result.case).toEqual({
      option: Y,
      points: [{ point: '换到新公司的成长空间更大', basis: '[2] 晋升记录' }],
      responded: false,
    });
  });
});

describe('opposingRepair', () => {
  const c: OpposingCase = {
    option: Y,
    points: [
      { point: '换到新公司的成长空间更大', basis: '[2] 晋升记录' },
      { point: '存款能撑过过渡期', basis: '用户自述：存款够撑十二个月' },
    ],
    responded: false,
  };

  it('starts with the system check marker', () => {
    expect(opposingRepair(c).startsWith('【系统校验】')).toBe(true);
  });

  it('lists every point with its basis', () => {
    const text = opposingRepair(c);
    expect(text).toContain('1. 换到新公司的成长空间更大（[2] 晋升记录）');
    expect(text).toContain('2. 存款能撑过过渡期（用户自述：存款够撑十二个月）');
  });

  it('names the option and says the user did not see earlier versions', () => {
    const text = opposingRepair(c);
    expect(text).toContain(`「${Y}」`);
    expect(text).toContain('用户没有看到你之前的版本');
  });
});

describe('respondsTo', () => {
  const c: OpposingCase = { option: Y, points: [], responded: false };

  it('is true when the reply contains the option name', () => {
    expect(respondsTo(`如果选「${Y}」，主要风险是过渡期。`, c)).toBe(true);
  });

  it('is false when the reply does not contain the option name', () => {
    expect(respondsTo(`建议继续留在${X}，风险可控。`, c)).toBe(false);
  });
});

// Real run (2026-11-14): 「用全部积蓄付首付买房」 exceeded the loss tolerance, so the computation had no runner-up and
// no opposing case ran, although the answer advised against the person's own plan.
describe('challenger when the person\'s plan was filtered out', () => {
  it('argues for the best-valued filtered option and still counts the decision as major', async () => {
    const { computeDecision } = await import('../../apps/server/src/thinking/decision-calc.js');
    const { challenger, majorDecision } = await import('../../apps/server/src/thinking/opposing-case.js');
    const calc = computeDecision({ unit: '万元', tolerance: 10, pick: '', options: [
      { name: '维持现状', prior: null, guess: 0.9, evidence: [], success: 2, middle: 1, failure: 0, middleShare: 0.5, cost: 0, maxLoss: 0, reversible: true, signalMonths: 1 },
      { name: '全部积蓄买房', prior: null, guess: 0.6, evidence: [], success: 30, middle: 5, failure: -20, middleShare: 0.5, cost: 0, maxLoss: 40, reversible: false, signalMonths: 24 },
    ] });
    expect(calc.best).toBe('维持现状');
    expect(calc.runnerUp).toBeNull();
    expect(challenger(calc)).toBe('全部积蓄买房');
    expect(majorDecision('想用全部积蓄付首付买房，要不要买？', calc)).toMatch(/全部积蓄|买房/);
  });
});
