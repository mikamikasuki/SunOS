import { describe, expect, it } from 'vitest';
import { calcAgreement, decisionProblems, pickedOption, type DecisionPrep } from '../../apps/server/src/thinking/decision.js';
import { computeDecision, type CalcInput, type CalcResult, type OptionInput } from '../../apps/server/src/thinking/decision-calc.js';

// Pure code: the calc is built with computeDecision from hand-checked inputs. Numbers (same as decision-calc.test.ts):
// 租房: p = 0.5, S = 100, N = -10, cost 10 → EV 35, maxLoss 20.  买房: S = 60, N = -2.5, cost 5 → EV 23.75, maxLoss 5.
const rent: OptionInput = { name: '租房', prior: { referenceClass: '同类项目', rate: 0.5, source: '参照库' }, evidence: [], success: 100, middle: 0, failure: -20, middleShare: 0.5, cost: 10, maxLoss: 20, reversible: true, signalMonths: 3 };
const buy: OptionInput = { name: '买房', prior: { referenceClass: '同类项目', rate: 0.5, source: '参照库' }, evidence: [], success: 60, middle: 0, failure: -5, middleShare: 0.5, cost: 5, maxLoss: 5, reversible: true, signalMonths: 3 };

const input = (over: Partial<CalcInput> = {}): CalcInput => ({ unit: '万元', tolerance: null, options: [rent, buy], pick: '租房', ...over });
const calc = (over: Partial<CalcInput> = {}): CalcResult => computeDecision(input(over));

describe('pickedOption', () => {
  it('picks the first option name that appears in the first 160 characters', () => {
    const c = calc();
    expect(pickedOption('建议买房，理由是长期划算。之后还提到租房。', c)).toBe('买房');
    // the earlier name in the text wins even when the other is listed first in the options
    expect(pickedOption('先说租房的风险，然后才是买房', c)).toBe('租房');
  });

  it('returns null when no option name appears in the opening', () => {
    const c = calc();
    expect(pickedOption('这个问题要看你的情况。', c)).toBeNull();
    // a name that only appears after 160 characters does not count
    expect(pickedOption('字'.repeat(170) + '租房', c)).toBeNull();
  });
});

describe('calcAgreement', () => {
  it('agrees when the picked option equals the computed best', () => {
    const c = calc();
    expect(c.best).toBe('租房');
    expect(calcAgreement('建议租房，灵活。', c)).toEqual({ pick: '租房', best: '租房', agrees: true, override: false });
  });

  it('disagrees when the pick is not the best', () => {
    const c = calc();
    expect(calcAgreement('建议买房，长期更稳。', c)).toEqual({ pick: '买房', best: '租房', agrees: false, override: false });
  });

  it('detects an override phrase such as 「数字之外」', () => {
    const c = calc();
    const a = calcAgreement('建议买房。数字之外，你更看重稳定的居住感受。', c);
    expect(a).toMatchObject({ pick: '买房', agrees: false, override: true });
    expect(calcAgreement('建议买房，这是算账之外的理由。', c)?.override).toBe(true);
  });

  it('returns null when there is nothing single to compare', () => {
    expect(calcAgreement('要看你的情况，分两种。', calc())).toBeNull();
  });
});

describe('decisionProblems (calc part)', () => {
  const prep = (over: Partial<DecisionPrep> = {}): DecisionPrep => ({
    kind: 'personal', situationKnown: true, decisive: [], evidence: [], evidenceNote: '', analysis: '',
    calc: calc(), usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, ...over,
  });

  it('adds a problem naming both options when the reply recommends the non-best option without an override', () => {
    const problems = decisionProblems('建议买房，长期更划算。', prep());
    const hit = problems.find((p) => p.includes('买房') && p.includes('租房'));
    expect(hit).toBeDefined();
    expect(hit).toContain('推荐「买房」');
    expect(hit).toContain('「租房」更好');
  });

  it('adds no calc problem when the situation is unknown', () => {
    const problems = decisionProblems('建议买房，长期更划算。', prep({ situationKnown: false, kind: 'personal' }), true);
    expect(problems.some((p) => p.includes('决策计算'))).toBe(false);
  });

  it('adds no calc problem when the reply agrees with the computation', () => {
    expect(decisionProblems('建议租房，灵活。', prep()).some((p) => p.includes('决策计算'))).toBe(false);
  });

  it('adds no calc problem when the reply gives an override reason', () => {
    expect(decisionProblems('建议买房。数字之外，你要的是稳定。', prep()).some((p) => p.includes('决策计算'))).toBe(false);
  });
});
