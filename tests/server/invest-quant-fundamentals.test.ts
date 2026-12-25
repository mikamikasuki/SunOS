import { describe, expect, it } from 'vitest';
import * as F from '../../apps/server/src/domains/invest/quant/fundamentals.js';
import type { Statement } from '../../apps/server/src/domains/invest/quant/fundamentals.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);

const y2022: Statement = {
  fiscalYear: 2022, end: '2022-12-31', revenue: 1000, costOfRevenue: 600, operatingIncome: 150, netIncome: 100,
  pretaxIncome: 100, taxExpense: 21, interestExpense: 20, da: 50, sbc: 10, cfo: 120, capex: 40, totalAssets: 1000, totalLiabilities: 600,
  equity: 400, currentAssets: 300, currentLiabilities: 200, cash: 100, debt: 300, receivables: 100, inventory: 80, goodwill: 50,
  retainedEarnings: 200, sharesDiluted: 100,
};
const y2023: Statement = {
  fiscalYear: 2023, end: '2023-12-31', revenue: 1200, costOfRevenue: 650, operatingIncome: 250, netIncome: 180,
  pretaxIncome: 120, taxExpense: 30, interestExpense: 15, da: 60, sbc: 12, cfo: 200, capex: 50, totalAssets: 1100, totalLiabilities: 620,
  equity: 480, currentAssets: 400, currentLiabilities: 210, cash: 150, debt: 280, receivables: 130, inventory: 90, goodwill: 60,
  retainedEarnings: 260, sharesDiluted: 100,
};

describe('year metrics', () => {
  const m = F.yearMetrics([y2022, y2023]);
  const last = m[1];

  it('computes margins, cash flow and growth on hand data', () => {
    near(last.grossMargin!, 550 / 1200, 1e-12, 'gross margin');
    near(last.operatingMargin!, 250 / 1200, 1e-12, 'operating margin');
    near(last.netMargin!, 180 / 1200, 1e-12, 'net margin');
    near(last.fcf!, 150, 1e-12, 'fcf');
    near(last.fcfMargin!, 150 / 1200, 1e-12, 'fcf margin');
    near(last.revenueGrowth!, 0.2, 1e-12, 'revenue growth');
    expect(m[0].revenueGrowth).toBeNull();
  });

  it('ROE and ROA use average equity and average assets', () => {
    near(last.roe!, 180 / ((400 + 480) / 2), 1e-12, 'roe');
    near(last.roa!, 180 / ((1000 + 1100) / 2), 1e-12, 'roa');
  });

  it('ROIC uses NOPAT at the effective tax rate over invested capital', () => {
    const tax = 30 / 120;
    near(last.roic!, (250 * (1 - tax)) / (480 + 280 - 150), 1e-12, 'roic');
  });

  it('leverage, liquidity and coverage', () => {
    near(last.debtToEquity!, 280 / 480, 1e-12, 'D/E');
    near(last.netDebt!, 130, 1e-12, 'net debt');
    near(last.currentRatio!, 400 / 210, 1e-12, 'current ratio');
    near(last.quickRatio!, (400 - 90) / 210, 1e-12, 'quick ratio');
    near(last.interestCoverage!, 250 / 15, 1e-12, 'coverage');
  });

  it('working capital days and quality of earnings', () => {
    near(last.dso!, (130 / 1200) * 365, 1e-9, 'dso');
    near(last.inventoryDays!, (90 / 650) * 365, 1e-9, 'inventory days');
    near(last.cashConversion!, 150 / 180, 1e-12, 'cash conversion');
    near(last.accrualRatio!, (180 - 200) / ((1000 + 1100) / 2), 1e-12, 'accrual ratio');
  });

  it('share change, SBC and capex intensity', () => {
    near(last.shareChange!, 0, 1e-12, 'share change');
    near(last.sbcToRevenue!, 12 / 1200, 1e-12, 'sbc');
    near(last.capexToRevenue!, 50 / 1200, 1e-12, 'capex');
  });

  it('sorts years chronologically before computing growth', () => {
    const reversed = F.yearMetrics([y2023, y2022]);
    expect(reversed.map((x) => x.fiscalYear)).toEqual([2022, 2023]);
    near(reversed[1].revenueGrowth!, 0.2, 1e-12);
  });

  it('missing fields give null, never NaN, and do not throw', () => {
    const sparse = F.yearMetrics([{ fiscalYear: 2024, end: '2024-12-31', revenue: 100 }]);
    expect(sparse).toHaveLength(1);
    for (const [k, v] of Object.entries(sparse[0])) {
      if (typeof v === 'number') expect(Number.isNaN(v), k).toBe(false);
    }
    expect(sparse[0].grossMargin).toBeNull();
    expect(sparse[0].fcf).toBeNull();
    expect(sparse[0].roe).toBeNull();
  });

  it('empty statement list gives an empty result', () => {
    expect(F.yearMetrics([])).toEqual([]);
  });
});

describe('piotroski F-score', () => {
  // The gross-margin test needs gross profit for both years; the statements below supply it explicitly.
  const withGp = (s: Statement): Statement => ({ ...s, grossProfit: (s.revenue ?? 0) - (s.costOfRevenue ?? 0) });
  it('scores 9 of 9 when every test improves', () => {
    const p = F.piotroski([withGp(y2022), withGp(y2023)]);
    expect(p).not.toBeNull();
    expect(p!.of).toBe(9);
    expect(p!.score).toBe(9);
  });

  it('derives gross profit from revenue minus cost of revenue the same way yearMetrics does', () => {
    // yearMetrics falls back to revenue - costOfRevenue when grossProfit is absent; piotroski currently does not.
    // Without grossProfit the gross-margin test is silently dropped, so a complete record scores 8 of 8, not 9 of 9.
    const p = F.piotroski([y2022, y2023]);
    expect(p!.of).toBe(9);
  });

  it('score stays within [0, of] when data is missing or deteriorating', () => {
    const worse: Statement = { ...y2023, netIncome: -50, cfo: -10, revenue: 900, sharesDiluted: 130, debt: 500, currentAssets: 100 };
    const p = F.piotroski([y2022, worse])!;
    expect(p.score).toBeGreaterThanOrEqual(0);
    expect(p.score).toBeLessThanOrEqual(p.of);
    expect(p.score).toBeLessThan(9);
    const sparse = F.piotroski([{ fiscalYear: 2022, end: 'a' }, { fiscalYear: 2023, end: 'b', netIncome: 5 }])!;
    expect(sparse.of).toBeLessThan(9);
    expect(sparse.score).toBeLessThanOrEqual(sparse.of);
  });

  it('returns null with fewer than two years', () => {
    expect(F.piotroski([y2023])).toBeNull();
  });
});

describe('Altman Z and red flags', () => {
  it('altmanZ returns null when inputs are missing and a consistent zone label otherwise', () => {
    expect(F.altmanZ(y2023, 800)).not.toBeNull();
    expect(F.altmanZ({ fiscalYear: 2023, end: 'x' }, 800)).toBeNull();
    const z = F.altmanZ(y2023, 800)!;
    expect(['safe', 'grey', 'distress']).toContain(z.zone);
    expect(z.zone).toBe(z.z > 2.99 ? 'safe' : z.z > 1.81 ? 'grey' : 'distress');
  });

  it('receivables_outpace triggers when receivables grow far faster than revenue', () => {
    const bad: Statement = { ...y2023, receivables: 300 };
    const flags = F.redFlags([y2022, bad]);
    const f = flags.find((x) => x.code === 'receivables_outpace');
    expect(f).toBeDefined();
    near(f!.values.revenueGrowth, 0.2, 1e-12);
    near(f!.values.receivablesGrowth, 2, 1e-12);
  });

  it('profit_no_cash triggers when net income is positive and free cash flow is negative', () => {
    const bad: Statement = { ...y2023, cfo: -10, capex: 50 };
    const f = F.redFlags([y2022, bad]).find((x) => x.code === 'profit_no_cash');
    expect(f).toBeDefined();
    expect(f!.severity).toBe('warn');
    near(f!.values.fcf, -60, 1e-12);
  });

  it('a healthy year raises none of the cash or receivables flags', () => {
    const codes = F.redFlags([y2022, y2023]).map((x) => x.code);
    expect(codes).not.toContain('profit_no_cash');
    expect(codes).not.toContain('receivables_outpace');
  });

  it('negative equity is reported as info', () => {
    const f = F.redFlags([y2022, { ...y2023, equity: -20 }]).find((x) => x.code === 'negative_equity');
    expect(f?.severity).toBe('info');
  });

  it('redFlags returns an empty list with fewer than two years or only sparse data', () => {
    expect(F.redFlags([y2023])).toEqual([]);
    expect(F.redFlags([{ fiscalYear: 2022, end: 'a' }, { fiscalYear: 2023, end: 'b' }])).toEqual([]);
  });
});

describe('field CAGR', () => {
  it('compounds a positive field between first and last year', () => {
    near(F.fieldCagr([y2022, y2023], 'revenue')!, 0.2, 1e-12);
  });

  it('returns null with fewer than two positive observations', () => {
    expect(F.fieldCagr([y2023], 'revenue')).toBeNull();
    expect(F.fieldCagr([{ fiscalYear: 2022, end: 'a', revenue: -1 }, { fiscalYear: 2023, end: 'b', revenue: 5 }], 'revenue')).toBeNull();
  });
});
