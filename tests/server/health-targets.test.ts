import { describe, expect, it } from 'vitest';
import { proteinGap, sleepDebt, type SignalDay } from '../../apps/server/src/health/signals.js';

// 睡眠欠账 and 蛋白质 against the person's own targets (apps/server/src/health/signals.ts). Pure functions.

const nights = (hours: (number | null)[]): SignalDay[] => hours.map((h, i) => ({ day: `2026-11-${String(i + 1).padStart(2, '0')}`, sleep: h }));

describe('sleepDebt', () => {
  it('needs a target and at least 5 recorded nights of the last 7', () => {
    expect(sleepDebt(nights([6, 6, 6, 6, null, null, null]), 7.5).state).toBe('insufficient');
    expect(sleepDebt(nights([6, 6, 6, 6, 6, 6, 6]), null).state).toBe('insufficient');
    expect(sleepDebt(nights([6, 6, 6, 6, 6, 6, 6]), 0).state).toBe('insufficient');
    expect(sleepDebt(nights([6, 6, 6, 6, 6]), 7.5).nights).toBe(5);
  });

  it('adds up the shortfall against the target over the recorded nights', () => {
    const d = sleepDebt(nights([6, 6.5, 7, 6, 5.5, 6, 6.5]), 7.5);
    expect(d.state).toBe('debt');
    expect(d.debtHours).toBe(9);
    expect(d.average).toBe(6.2);
    expect(d.shortest).toBe(5.5);
    // One extra hour a night for 9 hours owed: 9 nights. It was capped at 7 before the review of 2026-11-17.
    expect(d.repayNights).toBe(9);
  });

  it('lets long nights pay back short ones and never goes negative', () => {
    const paid = sleepDebt(nights([6, 9, 6, 9, 7.5, 7.5, 7.5]), 7.5);
    expect(paid.debtHours).toBe(0);
    expect(paid.state).toBe('none');
    expect(sleepDebt(nights([9, 9, 9, 9, 9, 9, 9]), 7.5).debtHours).toBe(0);
  });

  it('reports under one hour as no debt, and one hour as debt repaid in one night', () => {
    expect(sleepDebt(nights([7.4, 7.4, 7.4, 7.4, 7.4, 7.4, 7.4]), 7.5).state).toBe('none');
    const one = sleepDebt(nights([7.5, 7.5, 7.5, 7.5, 7.5, 7.5, 6.5]), 7.5);
    expect(one.state).toBe('debt');
    expect(one.repayNights).toBe(1);
  });

  it('treats a missing night as unknown, not as zero sleep, and looks only at the last 7 days', () => {
    expect(sleepDebt(nights([7.5, null, 7.5, 7.5, 7.5, null, 7.5]), 7.5).debtHours).toBe(0);
    // Two awful nights more than a week ago do not count.
    expect(sleepDebt(nights([2, 2, 7.5, 7.5, 7.5, 7.5, 7.5, 7.5, 7.5]), 7.5).debtHours).toBe(0);
    expect(sleepDebt(nights([0, NaN as unknown as number, -3, 7.5, 7.5, 7.5, 7.5]), 7.5).state).toBe('insufficient');
  });
});

describe('proteinGap', () => {
  it('needs a target and at least 4 recorded days', () => {
    expect(proteinGap([80, 90, 70], 100).state).toBe('insufficient');
    expect(proteinGap([80, 90, 70, 60], null).state).toBe('insufficient');
    expect(proteinGap([null, null, 80, 90, 70, null, null], 100).days).toBe(3);
  });

  it('is low when most recorded days miss the target and the average is below it', () => {
    const g = proteinGap([60, 70, 65, 110, 55], 100);
    expect(g.state).toBe('low');
    expect(g.daysMet).toBe(1);
    expect(g.average).toBe(72);
    expect(g.shortPerDay).toBe(28);
  });

  it('is ok when at least half of the recorded days reach the target', () => {
    expect(proteinGap([100, 120, 60, 70], 100).state).toBe('ok');
    expect(proteinGap([110, 120, 130, 100], 100).shortPerDay).toBe(0);
  });

  it('does not count days without a record as zero and uses only the last 7', () => {
    const g = proteinGap([10, 10, 10, null, 100, 105, null, 110, 120, null], 100);
    expect(g.days).toBe(4);
    expect(g.state).toBe('ok');
  });
});

describe('sleepDebt repay count is not capped at a week (review, 2026-11-17)', () => {
  it('28 hours owed take 28 nights of one extra hour', () => {
    expect(sleepDebt(nights([4, 4, 4, 4, 4, 4, 4]), 8).repayNights).toBe(28);
  });
});
