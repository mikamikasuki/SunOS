import { describe, expect, it } from 'vitest';
import { quarterSeries, ttm, type Statement } from '../../apps/server/src/domains/invest/quant/fundamentals.js';
import { parseFilters } from '../../apps/server/src/domains/invest/analysis/screen.js';
import { checkComparisons, displayText } from '../../apps/server/src/domains/invest/analysis/roles.js';
import { format, type Fact } from '../../apps/server/src/domains/invest/facts.js';
import { analyzeStrategy, buildStrategy, strategyValue } from '../../apps/server/src/domains/invest/quant/options.js';
import { riskParity } from '../../apps/server/src/domains/invest/quant/risk.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);

describe('quarterSeries / ttm', () => {
  const annual: Statement[] = [
    { fiscalYear: 2024, end: '2024-12-31', revenue: 360, cfo: 160, capex: -40 },
    { fiscalYear: 2025, end: '2025-12-31', revenue: 400, cfo: 200, capex: -40 },
  ];
  const quarterly: Statement[] = [
    { fiscalYear: 2024, end: '2024-03-31', revenue: 80, cfo: 40, capex: -10 },
    { fiscalYear: 2024, end: '2024-06-30', revenue: 90, cfo: 40, capex: -10 },
    { fiscalYear: 2024, end: '2024-09-30', revenue: 90, cfo: 40, capex: -10 },
    { fiscalYear: 2025, end: '2025-03-31', revenue: 90, cfo: 40, capex: -10 },
    { fiscalYear: 2025, end: '2025-06-30', revenue: 100, cfo: 50, capex: -10 },
    { fiscalYear: 2025, end: '2025-09-30', revenue: 100, cfo: 50, capex: -10 },
    { fiscalYear: 2026, end: '2026-03-31', revenue: 110, cfo: 55, capex: -10 },
    { fiscalYear: 2026, end: '2026-06-30', revenue: 120, cfo: 60, capex: -12 },
  ];

  it('derives Q4 as annual minus Q1–Q3', () => {
    const qs = quarterSeries(annual, quarterly);
    const q4 = qs.find((q) => q.end === '2025-12-31');
    expect(q4).toBeDefined();
    expect(q4!.revenue).toBe(110);
    expect(q4!.cfo).toBe(60);
    expect(q4!.capex).toBe(-10);
    const q4_24 = qs.find((q) => q.end === '2024-12-31');
    expect(q4_24!.revenue).toBe(100);
  });

  it('TTM sums the latest four consecutive quarters with fcf = cfo − |capex|', () => {
    const t = ttm(annual, quarterly);
    expect(t).not.toBeNull();
    expect(t!.end).toBe('2026-06-30');
    // Q3'25 100 + Q4'25 110 + Q1'26 110 + Q2'26 120
    expect(t!.revenue).toBe(440);
    // cfo: 50 + 60 + 55 + 60 = 225; capex: -10 -10 -10 -12 = -42
    expect(t!.cfo).toBe(225);
    expect(t!.capex).toBe(-42);
    expect(t!.fcf).toBe(225 - 42);
  });

  it('offset=4 returns the prior TTM window, or null when there is none', () => {
    const prior = ttm(annual, quarterly, 4);
    expect(prior).not.toBeNull();
    expect(prior!.end).toBe('2025-06-30');
    // Q3'24 90 + Q4'24 100 + Q1'25 90 + Q2'25 100
    expect(prior!.revenue).toBe(380);
    // Only 2025–2026 data: six quarters, so no window ends four quarters before the latest one.
    expect(ttm([annual[1]], quarterly.slice(3), 4)).toBeNull();
  });

  it('returns null when quarters are not about 91 days apart', () => {
    const gappy: Statement[] = [
      { fiscalYear: 2025, end: '2025-03-31', revenue: 90, cfo: 40, capex: -10 },
      { fiscalYear: 2025, end: '2025-06-30', revenue: 100, cfo: 50, capex: -10 },
      { fiscalYear: 2025, end: '2025-09-30', revenue: 100, cfo: 50, capex: -10 },
      { fiscalYear: 2026, end: '2026-03-31', revenue: 110, cfo: 55, capex: -10 },
    ];
    expect(ttm([], gappy)).toBeNull();
  });

  it('returns null when fewer than four quarters are available', () => {
    const three: Statement[] = quarterly.slice(0, 3);
    expect(ttm([], three)).toBeNull();
  });

  it('a missing field in any quarter makes that TTM field null, not NaN', () => {
    const withGap = quarterly.map((q) => (q.end === '2026-06-30' ? { ...q, revenue: undefined } : q));
    const t = ttm(annual, withGap);
    expect(t).not.toBeNull();
    expect(t!.revenue).toBeNull();
    expect(Number.isNaN(t!.revenue as unknown as number)).toBe(false);
    expect(t!.cfo).toBe(225);
    expect(JSON.stringify(t)).not.toContain('NaN');
  });
});

describe('parseFilters', () => {
  it('parses an RSI condition', () => {
    expect(parseFilters('RSI(14) < 35')).toEqual([{ label: 'RSI(14)', op: '<', value: 35, pct: false }]);
  });

  it('parses a Chinese label with >= and a zero value', () => {
    expect(parseFilters('价格相对 200 日均线 >= 0')).toEqual([{ label: '价格相对 200 日均线', op: '>=', value: 0, pct: false }]);
  });

  it('parses 市盈率 <= 25', () => {
    expect(parseFilters('市盈率 <= 25')).toEqual([{ label: '市盈率', op: '<=', value: 25, pct: false }]);
  });

  it('marks percentage values with pct true', () => {
    expect(parseFilters('波动 < 20%')).toEqual([{ label: '波动', op: '<', value: 20, pct: true }]);
  });

  it('splits on newlines and full-width semicolons', () => {
    const fs = parseFilters('RSI(14) < 35\n市盈率 <= 25；波动 < 20%;  价格相对 200 日均线 >= 0');
    expect(fs.map((f) => f.label)).toEqual(['RSI(14)', '市盈率', '波动', '价格相对 200 日均线']);
    expect(fs.map((f) => f.op)).toEqual(['<', '<=', '<', '>=']);
  });

  it('throws a Chinese message containing 看不懂 for invalid text', () => {
    expect(() => parseFilters('RSI 很低')).toThrow(/看不懂/);
  });
});

describe('checkComparisons and displayText', () => {
  const facts: Fact[] = [
    { id: 'F1', label: 'A 年化收益', value: 0.183, unit: 'pct', source: 't', asOf: '2026-01-01', section: 'x' },
    { id: 'F2', label: 'B 年化收益', value: 0.121, unit: 'pct', source: 't', asOf: '2026-01-01', section: 'x' },
    { id: 'F3', label: 'A 最大回撤', value: -0.3, unit: 'pct', source: 't', asOf: '2026-01-01', section: 'x' },
    { id: 'F4', label: 'B 最大回撤', value: -0.2, unit: 'pct', source: 't', asOf: '2026-01-01', section: 'x' },
  ];

  it('accepts a correct higher-than comparison', () => {
    expect(checkComparisons('A 18.3%〔F1〕高于 B 12.1%〔F2〕。', facts)).toEqual([]);
  });

  it('flags a reversed higher-than comparison', () => {
    const issues = checkComparisons('A 12.1%〔F2〕高于 B 18.3%〔F1〕。', facts);
    expect(issues.length).toBe(1);
    expect(issues[0]).toContain('比较方向错误');
  });

  it('uses deeper for drawdowns: the more negative value is deeper', () => {
    expect(checkComparisons('甲 -30%〔F3〕深于乙 -20%〔F4〕。', facts)).toEqual([]);
    expect(checkComparisons('甲 -10%〔F4〕深于乙 -20%〔F3〕。', facts).length).toBe(1);
  });

  it('preserves single, list and range tags with numeric prose', () => {
    const text = '收益 18.3%〔F1〕，两者合计〔F1、F2〕，区间〔F3–F7〕内波动 12.1%〔F2〕结束。';
    const out = displayText(text);
    expect(out).toBe(text);
  });
});

describe('format', () => {
  const price = (value: number, ccy?: string) => format({ value, unit: 'price', ccy });

  it('uses 4 decimals for prices under 10', () => {
    expect(price(1.3412)).toBe('$1.3412');
  });

  it('uses 2 decimals for prices from 10 to 1000', () => {
    expect(price(12.3456)).toBe('$12.35');
    expect(price(999.5)).toBe('$999.5');
  });

  it('uses no decimals for prices of 1000 or more', () => {
    expect(price(1234.4)).toBe('$1234');
  });

  it('formats negative prices with a leading minus after the symbol', () => {
    const out = price(-5.25);
    expect(out).toBe('-$5.25');
  });

  it('money uses 万 / 亿 / 万亿 thresholds', () => {
    expect(format({ value: 9999, unit: 'money', ccy: 'USD' })).toBe('$9999');
    expect(format({ value: 12000, unit: 'money', ccy: 'USD' })).toBe('$1.2万');
    expect(format({ value: 1.5e8, unit: 'money', ccy: 'CNY' })).toBe('¥1.5亿');
    expect(format({ value: 2e12, unit: 'money', ccy: 'USD' })).toBe('$2万亿');
    expect(format({ value: -1.5e8, unit: 'money', ccy: 'USD' })).toBe('-$1.5亿');
  });
});

describe('options strategies', () => {
  const p = { S: 100, T: 0.5, iv: 0.3, r: 0.02 };

  it('covered call contains a stock leg', () => {
    const legs = buildStrategy('covered_call', p);
    expect(legs.some((l) => l.kind === 'stock')).toBe(true);
    expect(legs.some((l) => l.kind === 'call' && l.side === -1)).toBe(true);
  });

  it('covered call at +20% at expiry equals stock gain plus short call payoff, and is below stock-only P&L', () => {
    const legs = buildStrategy('covered_call', p);
    const stockLeg = legs.find((l) => l.kind === 'stock')!;
    const callLeg = legs.find((l) => l.kind === 'call')!;
    const S1 = 120;
    const stockPnl = 100 * (S1 - stockLeg.price);
    const callPnl = -100 * (Math.max(0, S1 - callLeg.strike!) - callLeg.price);
    const value = strategyValue(legs, S1, p.T, p.r);
    near(value, stockPnl + callPnl, 1e-6, 'covered call');
    const stockOnly = 100 * (S1 - p.S);
    expect(value).toBeLessThan(stockOnly);
  });

  it('short straddle has unbounded maxLoss and finite value at S = 0', () => {
    const legs = buildStrategy('short_straddle', p);
    const a = analyzeStrategy(legs, p.S, p.r);
    expect(a.maxLoss).toBe(-Infinity);
    expect(Number.isFinite(strategyValue(legs, 0, 0, p.r))).toBe(true);
  });
});

describe('riskParity', () => {
  const cov = [
    [0.39 + 0.01, -0.054, -0.295],
    [-0.054, 0.272 + 0.01, 0.004],
    [-0.295, 0.004, 0.293 + 0.01],
  ];

  it('gives all positive weights with equal risk shares for a negatively correlated covariance', () => {
    const w = riskParity(cov);
    expect(w.length).toBe(3);
    for (const x of w) expect(x).toBeGreaterThan(0);
    const Σw = cov.map((row) => row.reduce((s, c, j) => s + c * w[j], 0));
    const rc = w.map((x, i) => x * Σw[i]);
    const total = rc.reduce((s, x) => s + x, 0);
    const shares = rc.map((x) => x / total);
    for (const s of shares) near(s, 1 / 3, 1e-4, 'risk share');
  });
});
