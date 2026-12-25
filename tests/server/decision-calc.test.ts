import { describe, expect, it } from 'vitest';
import {
  calcContext,
  computeDecision,
  dominates,
  expectedValue,
  pct,
  updateProbability,
  type OptionInput,
  type OptionResult,
} from '../../apps/server/src/thinking/decision-calc.js';

// Pure arithmetic: every expected number below is computed by hand in the comments, not copied from the module.

const base = (over: Partial<OptionInput>): OptionInput => ({
  name: 'x',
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

// 租房 (A): p = 0.5, S = 100, N = 0.5·0 + 0.5·(−20) = −10, cost 10
//   EV = 0.5·100 + 0.5·(−10) − 10 = 50 − 5 − 10 = 35;  ifFails = −20 − 10 = −30;  maxLoss 20
const A = base({ name: '租房', success: 100, middle: 0, failure: -20, cost: 10, maxLoss: 20, reversible: true });
// 买房 (B): p = 0.5, S = 60, N = 0.5·(−5) = −2.5, cost 5
//   EV = 0.5·60 + 0.5·(−2.5) − 5 = 30 − 1.25 − 5 = 23.75;  ifFails = −5 − 5 = −10;  maxLoss 5
const B = base({ name: '买房', success: 60, middle: 0, failure: -5, cost: 5, maxLoss: 5, reversible: true });
// 长租 (D): p = 0.5, S = 50, N = 0.5·(−30) = −15, cost 10
//   EV = 0.5·50 + 0.5·(−15) − 10 = 25 − 7.5 − 10 = 7.5;  ifFails = −30 − 10 = −40;  maxLoss 30; irreversible
const D = base({ name: '长租', success: 50, middle: 0, failure: -30, cost: 10, maxLoss: 30, reversible: false });

const result = (over: Partial<OptionResult>): OptionResult => ({
  name: 'r', probability: 0.5, anchored: true, steps: [], ev: 0, ifFails: 0, maxLoss: 0,
  bearable: null, reversible: true, signalMonths: 0, dominatedBy: null, ...over,
});

describe('updateProbability', () => {
  it('turns a prior of 0.2 with ratios 2 and 1.5 into 0.4286 through odds', () => {
    // odds(0.2) = 0.2 / 0.8 = 0.25; ×2 = 0.5; ×1.5 = 0.75; p = 0.75 / 1.75 = 0.428571…
    const u = updateProbability({
      prior: { referenceClass: '同类项目', rate: 0.2, source: '参照库' },
      evidence: [
        { fact: '事实一', ratio: 2, source: '来源甲' },
        { fact: '事实二', ratio: 1.5, source: '来源乙' },
      ],
    });
    expect(u.probability).toBeCloseTo(0.4286, 4);
    expect(u.anchored).toBe(true);
    expect(u.clamped).toEqual([]);
    expect(u.steps).toHaveLength(3);
    expect(u.steps[0].label).toContain('同类项目');
    expect(u.steps[0].source).toBe('参照库');
    expect(u.steps[1].source).toBe('来源甲');
    expect(u.steps[2].source).toBe('来源乙');
  });

  it('without a prior uses the guess, is not anchored, and labels the first step 估计', () => {
    const u = updateProbability({ prior: null, guess: 0.3, evidence: [] });
    // odds = 0.3 / 0.7; no evidence, so p stays 0.3
    expect(u.probability).toBeCloseTo(0.3, 10);
    expect(u.anchored).toBe(false);
    expect(u.steps[0].source).toBe('估计');
    expect(u.steps[0].label).toContain('没有参照类');
  });

  it('clamps the guess to 0.01..0.99', () => {
    expect(updateProbability({ prior: null, guess: 2, evidence: [] }).probability).toBeCloseTo(0.99, 10);
    expect(updateProbability({ prior: null, guess: -1, evidence: [] }).probability).toBeCloseTo(0.01, 10);
  });

  it('clamps ratios above 5 and below 0.2 and reports them', () => {
    // prior 0.5 → odds 1; ×10 becomes ×5 → odds 5; ×0.05 becomes ×0.2 → odds 1; p = 0.5
    const u = updateProbability({
      prior: { referenceClass: '同类', rate: 0.5, source: '参照库' },
      evidence: [
        { fact: '过强的正证据', ratio: 10, source: '来源' },
        { fact: '过强的负证据', ratio: 0.05, source: '来源' },
      ],
    });
    expect(u.probability).toBeCloseTo(0.5, 10);
    expect(u.clamped).toEqual(['过强的正证据', '过强的负证据']);
  });

  // Spec change (code review, 2026-11-14): a ratio of 0 or below means the fact (nearly) rules success out, the strongest
  // evidence; it used to be dropped silently. Now it is clamped to LR_MIN and reported like any out-of-range ratio.
  it('clamps ratios <= 0 to LR_MIN, adds a step for each and reports them as clamped', () => {
    const u = updateProbability({
      prior: { referenceClass: '同类', rate: 0.5, source: '参照库' },
      evidence: [
        { fact: '零', ratio: 0, source: '来源' },
        { fact: '负', ratio: -1, source: '来源' },
      ],
    });
    expect(u.steps).toHaveLength(3);
    expect(u.clamped).toEqual(['零', '负']);
    // odds 1 × 0.2 × 0.2 = 0.04 → p = 0.04 / 1.04
    expect(u.probability).toBeCloseTo(0.04 / 1.04, 10);
  });

  it('treats a non-array evidence field as no evidence instead of throwing', () => {
    const u = updateProbability({ prior: { referenceClass: '同类', rate: 0.5, source: '参照库' }, evidence: { bad: true } as any });
    expect(u.steps).toHaveLength(1);
    expect(u.probability).toBeCloseTo(0.5, 10);
  });
});

describe('expectedValue', () => {
  it('computes p·success + (1−p)·(m·middle + (1−m)·failure) − cost', () => {
    const o = base({ success: 100, middle: 20, failure: -10, middleShare: 0.5, cost: 5 });
    // N = 0.5·20 + 0.5·(−10) = 5
    // EV = 0.6·100 + 0.4·5 − 5 = 60 + 2 − 5 = 57
    expect(expectedValue(o, 0.6)).toBeCloseTo(57, 10);
  });
});

describe('dominates', () => {
  const r = (over: Partial<OptionResult>) => result({ ev: 35, ifFails: -30, maxLoss: 20, reversible: true, ...over });

  it('is true when no worse on every axis and better on one', () => {
    expect(dominates(r({ ev: 40 }), r({ ev: 35 }))).toBe(true);
  });

  it('is false when equal on all axes', () => {
    expect(dominates(r({}), r({}))).toBe(false);
  });

  it('is false when better on value but irreversible against reversible', () => {
    expect(dominates(r({ ev: 40, reversible: false }), r({ ev: 35, reversible: true }))).toBe(false);
  });
});

describe('computeDecision', () => {
  it('picks the highest-EV bearable, non-dominated option', () => {
    // A: EV 35 but maxLoss 20; B: EV 23.75 and maxLoss 5. Tolerance 10 filters A out.
    const r = computeDecision({ unit: '万元', tolerance: 10, options: [A, B], pick: '买房' });
    expect(r.options.find((o) => o.name === '租房')!.bearable).toBe(false);
    expect(r.options.find((o) => o.name === '买房')!.bearable).toBe(true);
    expect(r.best).toBe('买房');
  });

  it('does not choose an option whose maxLoss exceeds tolerance even with higher EV', () => {
    const r = computeDecision({ unit: '万元', tolerance: 10, options: [A, B], pick: '租房' });
    expect(r.best).not.toBe('租房');
    expect(r.best).toBe('买房');
  });

  it('with tolerance null adds the 承受 warning and filters nothing', () => {
    const r = computeDecision({ unit: '万元', tolerance: null, options: [A, B], pick: '租房' });
    expect(r.warnings.some((w) => w.includes('不知道最多能承受多少损失'))).toBe(true);
    expect(r.options.every((o) => o.bearable === null)).toBe(true);
    // highest EV among live options: A (35) over B (23.75)
    expect(r.best).toBe('租房');
  });

  it('when every option exceeds tolerance warns and falls back to the highest-EV live option', () => {
    // tolerance 1: A (20) and B (5) both exceed it; neither dominates the other.
    const r = computeDecision({ unit: '万元', tolerance: 1, options: [A, B], pick: '租房' });
    expect(r.warnings.some((w) => w.includes('每个方案的最大损失都超过了能承受的范围'))).toBe(true);
    expect(r.best).toBe('租房');
  });

  it('sets dominatedBy for an option beaten on every axis', () => {
    // D: EV 7.5 < A 35, ifFails −40 < −30, maxLoss 30 > 20, irreversible vs reversible A.
    // Results follow input order, so the first dominating option is 租房.
    const r = computeDecision({ unit: '万元', tolerance: null, options: [A, B, D], pick: '租房' });
    expect(r.options.find((o) => o.name === '长租')!.dominatedBy).toBe('租房');
    expect(r.options.find((o) => o.name === '租房')!.dominatedBy).toBeNull();
    expect(r.best).toBe('租房');
  });

  it('computes the flip threshold p = (EV_runnerUp + cost − N) / (S − N)', () => {
    // best 租房: S 100, N −10, cost 10; runnerUp 买房 EV 23.75
    // p = (23.75 + 10 − (−10)) / (100 − (−10)) = 43.75 / 110 = 0.397727…
    const r = computeDecision({ unit: '万元', tolerance: null, options: [A, B], pick: '租房' });
    expect(r.best).toBe('租房');
    expect(r.runnerUp).toBe('买房');
    expect(r.flip).not.toBeNull();
    expect(r.flip!.threshold).toBeCloseTo(43.75 / 110, 3);
    // Check: at that p, 租房's EV equals the runner-up's EV of 23.75.
    expect(expectedValue(A, 43.75 / 110)).toBeCloseTo(23.75, 6);
    // current 0.5 is 0.102 above 0.3977, so not close
    expect(r.flip!.current).toBe(0.5);
    expect(r.flip!.close).toBe(false);
  });

  it('marks flip close and warns naming both options when current is within 0.1 of the threshold', () => {
    // same threshold 0.3977; 租房 prior 0.42 gives EV 110·0.42 − 20 = 26.2 (still best), current 0.42
    // |0.42 − 0.3977| = 0.0223 < 0.1
    const A42 = { ...A, prior: { referenceClass: '同类项目', rate: 0.42, source: '参照库' } };
    const r = computeDecision({ unit: '万元', tolerance: null, options: [A42, B], pick: '租房' });
    expect(r.best).toBe('租房');
    expect(r.flip!.close).toBe(true);
    const w = r.warnings.find((x) => x.includes('离翻转很近'));
    expect(w).toBeDefined();
    expect(w).toContain('租房');
    expect(w).toContain('买房');
  });

  it('sets flip to null when the solved threshold is outside (0,1)', () => {
    // best A: S 10, N −5, cost 0 → EV 2.5 (prior 0.5, failure −10, middleShare 0.5).
    // B reversible, cost 10: EV −11.25, so p = (−11.25 + 0 + 5) / (10 + 5) = −6.25 / 15 = −0.4167 < 0.
    // A is irreversible, so it does not dominate B; B cannot dominate A on value.
    const A2 = base({ name: '甲', success: 10, middle: 0, failure: -10, cost: 0, maxLoss: 10, reversible: false });
    const B2 = base({ name: '乙', success: 0, middle: 0, failure: -5, cost: 10, maxLoss: 10, reversible: true });
    const r = computeDecision({ unit: '万元', tolerance: null, options: [A2, B2], pick: '甲' });
    expect(r.best).toBe('甲');
    expect(r.runnerUp).toBe('乙');
    expect(r.flip).toBeNull();
  });

  it('is inconsistent with a warning naming the pick and the best when pick differs and no override', () => {
    const r = computeDecision({ unit: '万元', tolerance: null, options: [A, B], pick: '买房' });
    expect(r.best).toBe('租房');
    expect(r.consistent).toBe(false);
    const w = r.warnings.find((x) => x.includes('回答推荐'));
    expect(w).toContain('买房');
    expect(w).toContain('租房');
  });

  it('is consistent when an override reason is given', () => {
    const r = computeDecision({ unit: '万元', tolerance: null, options: [A, B], pick: '买房', override: '买房有学区' });
    expect(r.consistent).toBe(true);
  });

  it('matches the pick tolerating whitespace and substring', () => {
    const spaced = computeDecision({ unit: '万元', tolerance: null, options: [A, B], pick: ' 租 房 ' });
    expect(spaced.consistent).toBe(true);
    expect(spaced.pick).toBe('租房');
    const sub = computeDecision({ unit: '万元', tolerance: null, options: [A, B], pick: '选择租房更灵活' });
    expect(sub.consistent).toBe(true);
    expect(sub.pick).toBe('租房');
  });

  it('warns for an option without a prior', () => {
    const noPrior = base({ name: '无参照', prior: null, guess: 0.4, success: 50, failure: -5, cost: 1, maxLoss: 2 });
    const r = computeDecision({ unit: '万元', tolerance: null, options: [noPrior, B], pick: '无参照' });
    expect(r.options.find((o) => o.name === '无参照')!.anchored).toBe(false);
    expect(r.warnings.some((w) => w.includes('「无参照」没有找到同类整体的成功率'))).toBe(true);
  });

  it('uses at most 6 options', () => {
    const many = Array.from({ length: 8 }, (_, i) => base({ name: `方案${'一二三四五六七八'[i]}`, success: 10 + i, failure: -1, cost: 0, maxLoss: 1 }));
    const r = computeDecision({ unit: '万元', tolerance: null, options: many, pick: '方案一' });
    expect(r.options).toHaveLength(6);
    expect(r.options.map((o) => o.name)).toEqual(many.slice(0, 6).map((o) => o.name));
  });
});

describe('calcContext', () => {
  it('contains each option name, the 计算推荐 line with the best option, and the flip sentence', () => {
    const A42 = { ...A, prior: { referenceClass: '同类项目', rate: 0.42, source: '参照库' } };
    const r = computeDecision({ unit: '万元', tolerance: null, options: [A42, B], pick: '租房' });
    const text = calcContext(r);
    expect(text).toContain('- 租房：');
    expect(text).toContain('- 买房：');
    expect(text).toContain('计算推荐：租房');
    // flip threshold 0.398 → pct 39.8%
    expect(pct(0.398)).toBe('39.8%');
    expect(text).toContain('翻转点：「租房」成功率低于 39.8% 时改选「买房」');
  });
});

// Real run (2026-11-14): maxLoss 25 while failure − cost was −36; the answer had to point out the mismatch itself.
describe('maximum loss is at least the fail-case loss', () => {
  it('raises maxLoss to the fail-case loss and warns', async () => {
    const { computeDecision } = await import('../../apps/server/src/thinking/decision-calc.js');
    const r = computeDecision({ unit: '万元', tolerance: 40, pick: '', options: [
      { name: '小首付', prior: null, guess: 0.6, evidence: [], success: 30, middle: 5, failure: -30, middleShare: 0.5, cost: 6, maxLoss: 25, reversible: false, signalMonths: 12 },
      { name: '维持现状', prior: null, guess: 0.9, evidence: [], success: 1, middle: 0, failure: 0, middleShare: 0.5, cost: 0, maxLoss: 0, reversible: true, signalMonths: 1 },
    ] });
    const row = r.options.find((o) => o.name === '小首付')!;
    expect(row.ifFails).toBe(-36);
    expect(row.maxLoss).toBe(36); // −(−30 − 6)
    expect(r.warnings.some((w) => w.includes('小首付') && w.includes('36'))).toBe(true);
    expect(r.options.find((o) => o.name === '维持现状')!.maxLoss).toBe(0);
  });
});
