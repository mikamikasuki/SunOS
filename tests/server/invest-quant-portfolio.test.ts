import { describe, expect, it } from 'vitest';
import * as P from '../../apps/server/src/domains/invest/quant/portfolio.js';
import { rng } from '../../apps/server/src/domains/invest/quant/stats.js';
import { TRADING_DAYS } from '../../apps/server/src/domains/invest/quant/returns.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);

const holding = (over: Partial<P.Holding>): P.Holding => ({
  id: 'x', symbol: 'X', assetClass: 'equity', currency: 'USD', quantity: 1, price: 100, ...over,
});

const randomReturns = (rnd: () => number, assets: number, n: number) =>
  Array.from({ length: assets }, () => Array.from({ length: n }, () => 0.02 * (rnd() - 0.5)));

describe('valuation', () => {
  const holdings: P.Holding[] = [
    holding({ id: 'a', symbol: 'AAA', quantity: 10, price: 100, costBasis: 800 }),
    holding({ id: 'b', symbol: 'BBB', currency: 'EUR', quantity: 5, price: 200, costBasis: null }),
    holding({ id: 'c', symbol: 'CCC', currency: 'JPY', quantity: 1, price: null }),
    holding({ id: 'd', symbol: 'DDD', currency: 'HKD', quantity: 1, price: 50 }),
  ];
  const v = P.valuation(holdings, { EUR: 1.1 }, 'USD');

  it('values holdings in base currency using FX and reports gain against cost basis', () => {
    near(v.rows[0].value!, 1000, 1e-9);
    near(v.rows[0].gain!, 200, 1e-9);
    near(v.rows[1].value!, 5 * 200 * 1.1, 1e-9);
    expect(v.rows[1].gain).toBeNull();
  });

  it('reports a missing price and a missing FX rate instead of guessing', () => {
    const reasons = v.missing.map((m) => `${m.symbol}:${m.reason}`);
    expect(reasons).toContain('CCC:缺少价格');
    expect(reasons).toContain('DDD:缺少 HKD/USD 汇率');
    expect(v.rows[2].value).toBeNull();
    expect(v.rows[3].value).toBeNull();
  });

  it('total covers only priced positions and weights sum to 1 across them', () => {
    near(v.total, 1000 + 1100, 1e-9);
    near(v.rows.reduce((s, r) => s + (r.weight ?? 0), 0), 1, 1e-12);
  });

  it('applies a contract multiplier', () => {
    const opt = P.valuation([holding({ id: 'o', quantity: 2, price: 3, multiplier: 100 })], {}, 'USD');
    near(opt.total, 600, 1e-9);
  });
});

describe('allocation and concentration', () => {
  it('allocation by key sums to 1 and groups unknown keys', () => {
    const rows = [{ weight: 0.5, value: 500 }, { weight: 0.3, value: 300 }, { weight: 0.2, value: 200 }];
    const alloc = P.allocation(rows, (i) => ['equity', 'bond', null][i]);
    near(alloc.reduce((s, a) => s + a.weight, 0), 1, 1e-12);
    expect(alloc[0].name).toBe('equity');
    expect(alloc.find((a) => a.name === '未知')).toBeDefined();
  });

  it('allocation skips positions without a weight', () => {
    const alloc = P.allocation([{ weight: null, value: null }, { weight: 1, value: 10 }], () => 'x');
    expect(alloc).toHaveLength(1);
    expect(alloc[0].count).toBe(1);
  });

  it('concentration reports top-1 and top-5 weights and HHI', () => {
    const c = P.concentration([0.5, 0.3, 0.2]);
    near(c.top1, 0.5, 1e-12);
    near(c.top5, 1, 1e-12);
    near(c.hhi, 0.25 + 0.09 + 0.04, 1e-12);
    expect(c.positions).toBe(3);
  });

  it('concentration of an empty list does not throw', () => {
    expect(() => P.concentration([])).not.toThrow();
    expect(P.concentration([]).top1).toBe(0);
  });
});

describe('fund overlap and look-through', () => {
  it('identical funds overlap completely and overlap is symmetric in argument order', () => {
    const c = { A: 0.6, B: 0.4 };
    const ab = P.fundOverlap([{ symbol: 'X', weight: 0.5, constituents: c }, { symbol: 'Y', weight: 0.5, constituents: c }]);
    near(ab.pairs[0].overlap, 1, 1e-12);
    const ba = P.fundOverlap([{ symbol: 'Y', weight: 0.5, constituents: c }, { symbol: 'X', weight: 0.5, constituents: c }]);
    near(ba.pairs[0].overlap, ab.pairs[0].overlap, 1e-12);
  });

  it('overlap is the sum of minimum shared weights', () => {
    const r = P.fundOverlap([
      { symbol: 'X', weight: 0.5, constituents: { A: 0.5, B: 0.3, C: 0.2 } },
      { symbol: 'Y', weight: 0.5, constituents: { A: 0.2, B: 0.3, D: 0.5 } },
    ]);
    near(r.pairs[0].overlap, 0.2 + 0.3, 1e-12);
  });

  it('look-through exposure is weight times constituent weight summed across funds', () => {
    const r = P.fundOverlap([
      { symbol: 'X', weight: 0.5, constituents: { A: 0.6, B: 0.4 } },
      { symbol: 'Y', weight: 0.5, constituents: { A: 0.6, B: 0.4 } },
    ]);
    const a = r.lookThrough.find((x) => x.symbol === 'A')!;
    near(a.weight, 0.6, 1e-12);
  });
});

describe('return matrix helpers', () => {
  it('portfolioReturns with fixed weights equals the weighted sum each day', () => {
    const rets = [[0.01, -0.02, 0.03], [0.00, 0.01, -0.01]];
    const p = P.portfolioReturns([0.6, 0.4], rets);
    near(p[0], 0.6 * 0.01 + 0.4 * 0.0, 1e-12);
    near(p[2], 0.6 * 0.03 + 0.4 * -0.01, 1e-12);
  });

  it('alignSeries keeps dates present in every series and computes returns on them', () => {
    const a = [{ date: '1', value: 100 }, { date: '2', value: 110 }, { date: '3', value: 121 }];
    const b = [{ date: '1', value: 50 }, { date: '3', value: 55 }];
    const r = P.alignSeries([a, b]);
    expect(r.dates).toEqual(['3']);
    near(r.returns[0][0], 121 / 100 - 1, 1e-12);
    near(r.returns[1][0], 55 / 50 - 1, 1e-12);
  });

  it('preserves FX-driven risk when foreign asset prices are flat', () => {
    const dates = Array.from({ length: 100 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
    const prices = dates.map((date) => ({ date, value: 100 }));
    const fx = dates.map((date, i) => ({ date, value: i % 2 === 0 ? 1 : 1.1 }));
    const converted = P.convertCurrencySeries(prices, fx);
    const aligned = P.alignSeries([converted], 365);
    const rp = P.riskProfile([1], aligned.returns, undefined, aligned.periods);

    [100, 110, 100, 110].forEach((expected, index) => near(converted[index].value, expected, 1e-12));
    expect(rp.volatility).toBeGreaterThan(0);
    expect(rp.var95.var).toBeGreaterThan(0);
  });
});

describe('risk profile', () => {
  const rnd = rng(61);
  const returns = randomReturns(rnd, 2, 300);
  const w = [0.6, 0.4];
  const rp = P.riskProfile(w, returns);

  it('volatility is the annualised portfolio standard deviation', () => {
    const port = P.portfolioReturns(w, returns);
    const m = port.reduce((s, x) => s + x, 0) / port.length;
    const v = port.reduce((s, x) => s + (x - m) ** 2, 0) / (port.length - 1);
    near(rp.volatility, Math.sqrt(v) * Math.sqrt(TRADING_DAYS), 1e-9);
  });

  it('risk contributions sum to portfolio volatility (daily units rescaled) and shares sum to 1', () => {
    const sumDaily = rp.contributions.reduce((s, c) => s + c.contribution, 0);
    near(sumDaily * Math.sqrt(TRADING_DAYS), rp.volatility, 1e-9);
    near(rp.contributions.reduce((s, c) => s + c.share, 0), 1, 1e-9);
  });

  it('reports VaR, drawdown and equity curve over the same portfolio series', () => {
    expect(rp.observations).toBe(300);
    expect(rp.equity).toHaveLength(301);
    expect(rp.maxDrawdown).toBeLessThanOrEqual(0);
    expect(rp.var95.var).toBeGreaterThan(-1);
  });

  it('relative statistics are attached only when a benchmark is supplied', () => {
    expect(rp.relative).toBeNull();
    const withBench = P.riskProfile(w, returns, returns[0]);
    expect(withBench.relative).not.toBeNull();
    expect(Number.isFinite(withBench.relative!.beta)).toBe(true);
  });
});

describe('historical stress', () => {
  const series = [
    [{ date: '2020-03-01', value: 100 }, { date: '2020-03-20', value: 50 }],
    [{ date: '2020-03-02', value: 10 }, { date: '2020-03-19', value: 12 }],
  ];

  it('applies each covered asset return to the current weights', () => {
    const s = P.historicalStress([0.5, 0.5], series, '2020-03-01', '2020-03-31');
    near(s.perAsset[0]!, -0.5, 1e-12);
    near(s.perAsset[1]!, 12 / 10 - 1, 1e-12);
    near(s.impact, 0.5 * -0.5 + 0.5 * 0.2, 1e-12);
    near(s.coveredWeight, 1, 1e-12);
  });

  it('partial coverage: an asset with no data in the window is excluded and the covered weight is reported', () => {
    const partial = [series[0], [{ date: '2019-01-01', value: 10 }, { date: '2019-02-01', value: 12 }]];
    const s = P.historicalStress([0.6, 0.4], partial, '2020-03-01', '2020-03-31');
    expect(s.perAsset[1]).toBeNull();
    near(s.coveredWeight, 0.6, 1e-12);
    near(s.impact, 0.6 * -0.5, 1e-12);
  });

  it('exposes named episodes with ids and dates', () => {
    expect(P.stressEpisodes.length).toBeGreaterThanOrEqual(5);
    for (const e of P.stressEpisodes) expect(e.from <= e.to).toBe(true);
  });
});

describe('factor shock', () => {
  it('equity beta and rates duration give weight-scaled moves', () => {
    const rows = [
      { weight: 0.6, assetClass: 'equity', currency: 'USD', beta: 1.2 },
      { weight: 0.4, assetClass: 'bond', currency: 'USD', duration: 5 },
    ];
    const r = P.factorShock(rows, { equity: -0.1, rates: 0.01 }, 'USD');
    near(r.perPosition[0], 0.6 * 1.2 * -0.1, 1e-12);
    near(r.perPosition[1], 0.4 * -5 * 0.01, 1e-12);
    near(r.impact, 0.6 * 1.2 * -0.1 + 0.4 * -0.05, 1e-12);
  });

  it('foreign-currency weight takes the FX move', () => {
    const rows = [{ weight: 1, assetClass: 'equity', currency: 'EUR', beta: 1 }];
    near(P.factorShock(rows, { fx: -0.05 }, 'USD').impact, -0.05, 1e-12);
  });

  it('positions without a weight contribute zero', () => {
    const rows = [{ weight: null, assetClass: 'equity', currency: 'USD' }];
    expect(P.factorShock(rows, { equity: -0.5 }, 'USD').impact).toBe(0);
  });
});

describe('attribution and rebalancing', () => {
  it('Brinson-Fachler effects sum to portfolio minus benchmark return', () => {
    const groups = [
      { name: 'A', wp: 0.6, wb: 0.5, rp: 0.1, rb: 0.08 },
      { name: 'B', wp: 0.4, wb: 0.5, rp: 0.02, rb: 0.05 },
    ];
    const b = P.brinson(groups);
    near(b.portfolioReturn, 0.068, 1e-12);
    near(b.benchmarkReturn, 0.065, 1e-12);
    near(b.allocation + b.selection + b.interaction, b.portfolioReturn - b.benchmarkReturn, 1e-12);
  });

  it('contributions are weight times return and sorted descending', () => {
    const c = P.contributions([0.5, 0.5], [0.1, -0.2], ['up', 'down']);
    expect(c.map((x) => x.label)).toEqual(['up', 'down']);
    near(c[0].contribution!, 0.05, 1e-12);
    near(c[1].contribution!, -0.1, 1e-12);
  });

  it('rebalance computes trades, one-way turnover and estimated cost', () => {
    const rnd = rng(71);
    const returns = randomReturns(rnd, 2, 200);
    const r = P.rebalance([0.5, 0.5], [0.7, 0.3], 1000, returns, 10);
    near(r.turnover, 0.2, 1e-12);
    near(r.estimatedCost, 0.2 * 2 * 1000 * 0.001, 1e-12);
    expect(r.trades).toHaveLength(2);
    near(r.trades[0].amount, 200, 1e-9);
    expect(Number.isFinite(r.after.volatility)).toBe(true);
  });

  it('feesAndIncome weights expense ratios and yields by value', () => {
    const f = P.feesAndIncome([{ value: 1000, expenseRatio: 0.01, dividendYield: 0.02 }, { value: 1000, expenseRatio: 0.03, dividendYield: 0 }]);
    near(f.annualFees, 40, 1e-12);
    near(f.feeRate, 0.02, 1e-12);
    near(f.incomeYield, 0.01, 1e-12);
  });
});

describe('portfolio properties and empty inputs', () => {
  it('empty collections return empty results without throwing', () => {
    expect(P.valuation([], {}, 'USD').total).toBe(0);
    expect(P.allocation([], () => 'x')).toEqual([]);
    expect(P.alignSeries([])).toEqual({ dates: [], returns: [] });
    expect(P.brinson([]).portfolioReturn).toBe(0);
    expect(P.factorShock([], {}, 'USD').impact).toBe(0);
    expect(P.feesAndIncome([]).feeRate).toBe(0);
    expect(P.contributions([], [], [])).toEqual([]);
    expect(() => P.historicalStress([], [], '2020-01-01', '2020-02-01')).not.toThrow();
  });

  it('random portfolios (200 seeded cases): weights summing to 1 yield brinson effects equal to return gap', () => {
    const rnd = rng(81);
    for (let c = 0; c < 200; c++) {
      const n = 2 + Math.floor(rnd() * 4);
      const raw = Array.from({ length: n }, () => rnd() + 0.01);
      const wp = raw.map((x) => x / raw.reduce((s, y) => s + y, 0));
      const raw2 = Array.from({ length: n }, () => rnd() + 0.01);
      const wb = raw2.map((x) => x / raw2.reduce((s, y) => s + y, 0));
      const groups = wp.map((p, i) => ({ name: String(i), wp: p, wb: wb[i], rp: rnd() * 0.2 - 0.1, rb: rnd() * 0.2 - 0.1 }));
      const b = P.brinson(groups);
      near(b.allocation + b.selection + b.interaction, b.portfolioReturn - b.benchmarkReturn, 1e-9);
    }
  });
});
