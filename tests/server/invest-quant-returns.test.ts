import { describe, expect, it } from 'vitest';
import * as R from '../../apps/server/src/domains/invest/quant/returns.js';
import { rng } from '../../apps/server/src/domains/invest/quant/stats.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);

const dayStr = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dailySeries = (startIso: string, endIso: string, value: (dayIndex: number) => number) => {
  const start = Date.parse(`${startIso}T00:00:00Z`), end = Date.parse(`${endIso}T00:00:00Z`);
  const out: { date: string; value: number }[] = [];
  for (let t = start, i = 0; t <= end; t += 86_400_000, i++) out.push({ date: dayStr(t), value: value(i) });
  return out;
};

describe('simple and log returns', () => {
  it('simpleReturns computes p_t / p_{t-1} - 1', () => {
    const r = R.simpleReturns([100, 110, 99]);
    near(r[0], 0.1, 1e-12); near(r[1], -0.1, 1e-12);
  });

  it('non-positive and NaN prices break the chain: only valid adjacent pairs produce returns', () => {
    const z = R.simpleReturns([100, 0, 50, 55]);
    expect(z).toHaveLength(1);
    near(z[0], 0.1, 1e-12);
    expect(R.simpleReturns([100, NaN, 110])).toEqual([]);
    expect(R.simpleReturns([100, -5, 110])).toEqual([]);
  });

  it('logReturns equal ln(1 + simple return)', () => {
    const prices = [100, 103, 101.5, 107];
    const simple = R.simpleReturns(prices), logs = R.logReturns(prices);
    simple.forEach((x, i) => near(logs[i], Math.log(1 + x), 1e-12));
  });

  it('alignedReturns uses only dates present in both series', () => {
    const a = [{ date: '2024-01-01', value: 100 }, { date: '2024-01-02', value: 101 }, { date: '2024-01-03', value: 102 }, { date: '2024-01-04', value: 105 }];
    const b = [{ date: '2024-01-01', value: 50 }, { date: '2024-01-03', value: 51 }, { date: '2024-01-04', value: 52.02 }];
    const r = R.alignedReturns(a, b);
    // Returns are measured from the previous common date (2024-01-01), not the previous calendar day.
    expect(r.dates).toEqual(['2024-01-03', '2024-01-04']);
    near(r.a[0], 102 / 100 - 1, 1e-12);
    near(r.b[0], 51 / 50 - 1, 1e-12);
  });

  it('totalReturn and cagr', () => {
    near(R.totalReturn([100, 150]), 0.5, 1e-12);
    expect(R.totalReturn([0, -1])).toBeNaN();
    near(R.cagr(100, 200, 730.5), Math.SQRT2 - 1, 1e-12);
    expect(R.cagr(0, 100, 365)).toBeNaN();
    expect(R.cagr(100, 100, 0)).toBeNaN();
  });

  it('annualizedVol is the sample std times sqrt(252)', () => {
    const r = [0.01, -0.02, 0.015, 0.003, -0.007];
    const m = r.reduce((s, x) => s + x, 0) / r.length;
    const v = r.reduce((s, x) => s + (x - m) ** 2, 0) / (r.length - 1);
    near(R.annualizedVol(r), Math.sqrt(v) * Math.sqrt(252), 1e-12);
  });
});

describe('horizon returns', () => {
  it('reports exact growth over standard horizons on a synthetic series with known daily growth', () => {
    const g = 1.0002;
    const series = dailySeries('2020-01-01', '2024-12-31', (i) => 100 * g ** i);
    const h = R.horizonReturns(series);
    const last = series[series.length - 1];
    // 1Y: the start is the observation 365 calendar days before the last date.
    const from1Y = dayStr(Date.parse(`${last.date}T00:00:00Z`) - 365 * 86_400_000);
    expect(h['1Y']!.from).toBe(from1Y);
    near(h['1Y']!.return, g ** 365 - 1, 1e-12, '1Y');
    expect(h['1Y']!.annualized).toBeNull();
    // 3Y: annualized growth equals g^365.25 - 1 exactly for a constant daily rate.
    near(h['3Y']!.return, g ** 1095 - 1, 1e-12, '3Y');
    near(h['3Y']!.annualized!, g ** 365.25 - 1, 1e-9, '3Y annualized');
  });

  it('YTD is measured from the last observation before 1 January', () => {
    const series = dailySeries('2023-06-01', '2024-03-31', (i) => 100 + i);
    const h = R.horizonReturns(series);
    const start = series.find((p) => p.date === '2023-12-31')!;
    expect(h.YTD!.from).toBe('2023-12-31');
    near(h.YTD!.return, series[series.length - 1].value / start.value - 1, 1e-12);
  });

  it('YTD is null when the history starts inside the current year', () => {
    const series = dailySeries('2024-01-01', '2024-03-31', (i) => 100 + i);
    expect(R.horizonReturns(series).YTD).toBeNull();
  });

  it('returns null for horizons the history does not cover', () => {
    const series = dailySeries('2024-01-01', '2024-04-10', (i) => 100 + i);
    const h = R.horizonReturns(series);
    expect(h['1Y']).toBeNull();
    expect(h['6M']).toBeNull();
    expect(h['3M']).not.toBeNull();
  });

  it('returns an empty object for a series with fewer than two points', () => {
    expect(R.horizonReturns([{ date: '2024-01-01', value: 1 }])).toEqual({});
  });
});

describe('drawdowns', () => {
  const series = [
    { date: '2024-01-01', value: 100 },
    { date: '2024-01-02', value: 120 },
    { date: '2024-01-03', value: 90 },
    { date: '2024-01-04', value: 110 },
    { date: '2024-01-05', value: 130 },
    { date: '2024-01-06', value: 100 },
    { date: '2024-01-07', value: 140 },
  ];

  it('finds the deepest episode with peak, trough and recovery dates', () => {
    const d = R.drawdowns(series);
    expect(d.max).not.toBeNull();
    near(d.max!.depth, 90 / 120 - 1, 1e-12);
    expect(d.max!.peakDate).toBe('2024-01-02');
    expect(d.max!.troughDate).toBe('2024-01-03');
    expect(d.max!.recoveryDate).toBe('2024-01-05');
    expect(d.max!.days).toBe(3);
  });

  it('lists every episode, sorted by depth, and the current drawdown', () => {
    const d = R.drawdowns(series);
    expect(d.episodes).toHaveLength(2);
    expect(d.episodes[0].depth).toBeLessThan(d.episodes[1].depth);
    near(d.episodes[1].depth, 100 / 130 - 1, 1e-12);
    expect(d.episodes[1].recoveryDate).toBe('2024-01-07');
    near(d.current, 0, 1e-12);
  });

  it('drawdown series is zero at new highs and negative inside an episode', () => {
    const d = R.drawdowns(series);
    expect(d.series[1].value).toBe(0);
    expect(d.series[2].value).toBeLessThan(0);
  });

  it('empty input gives null max and NaN current without throwing', () => {
    const d = R.drawdowns([]);
    expect(d.max).toBeNull();
    expect(d.current).toBeNaN();
  });

  it('maxDrawdown on a hand-made value list', () => {
    near(R.maxDrawdown([100, 50, 75]), -0.5, 1e-12);
    near(R.maxDrawdown([100, 120, 60, 130]), 60 / 120 - 1, 1e-12);
    expect(R.maxDrawdown([100, 110, 120])).toBe(0);
  });

  it('maxDrawdown skips non-positive values', () => {
    near(R.maxDrawdown([100, 0, -3, 50]), -0.5, 1e-12);
  });

  it('calmar divides CAGR by the absolute max drawdown', () => {
    const values = [100, 50, 200];
    const days = 730.5;
    const expected = (200 / 100) ** (365.25 / days) - 1;
    near(R.calmar(values, days), expected / 0.5, 1e-12);
  });
});

describe('risk-adjusted ratios', () => {
  it('sharpe on an alternating 2% / 0% series matches the closed form', () => {
    const n = 40;
    const r = Array.from({ length: n }, (_, i) => (i % 2 ? 0 : 0.02));
    // mean = 0.01, sample std = 0.01 * sqrt(n / (n - 1))
    const expected = (0.01 / (0.01 * Math.sqrt(n / (n - 1)))) * Math.sqrt(252);
    near(R.sharpe(r), expected, 1e-9);
  });

  it('sortino on a 2% / -1% series uses root-mean-square downside deviation over all periods', () => {
    const n = 40;
    const r = Array.from({ length: n }, (_, i) => (i % 2 ? -0.01 : 0.02));
    const mean = 0.005;
    const dd = Math.sqrt((n / 2) * 0.01 ** 2 / n);
    near(R.sortino(r), (mean / dd) * Math.sqrt(252), 1e-9);
  });

  it('sortino is NaN with no downside, and sharpe is NaN for constant returns', () => {
    expect(R.sortino([0.01, 0.02, 0.03])).toBeNaN();
    expect(R.sharpe([0.01, 0.01, 0.01])).toBeNaN();
  });

  it('risk-free rate lowers sharpe', () => {
    const r = Array.from({ length: 100 }, (_, i) => 0.001 + 0.01 * Math.sin(i));
    expect(R.sharpe(r, 0.05)).toBeLessThan(R.sharpe(r, 0));
  });

  it('empty input gives NaN, not an exception', () => {
    expect(R.sharpe([])).toBeNaN();
    expect(R.sortino([])).toBeNaN();
    expect(R.totalReturn([])).toBeNaN();
    expect(R.annualizedVol([])).toBeNaN();
  });
});

describe('relative statistics', () => {
  it('beta is 2 and alpha is 0 when the asset is exactly 2x the benchmark', () => {
    const rnd = rng(3);
    const bench = Array.from({ length: 300 }, () => (rnd() - 0.5) * 0.02);
    const asset = bench.map((x) => 2 * x);
    const s = R.relativeStats(asset, bench);
    near(s.beta, 2, 1e-10);
    near(s.alphaAnnual, 0, 1e-10);
    near(s.correlation, 1, 1e-10);
    near(s.r2, 1, 1e-10);
    near(s.upCapture, 2, 1e-10);
    near(s.downCapture, 2, 1e-10);
    expect(s.observations).toBe(300);
  });

  it('tracking error is zero when asset equals benchmark', () => {
    const bench = [0.01, -0.02, 0.005, 0.003, -0.001];
    expect(R.relativeStats(bench, bench).trackingError).toBe(0);
  });
});

describe('volatility regime and moments', () => {
  it('rollingVol returns n - window + 1 values', () => {
    const r = Array.from({ length: 100 }, (_, i) => Math.sin(i));
    expect(R.rollingVol(r, 21)).toHaveLength(80);
  });

  it('volRegime returns null when the history is too short', () => {
    const r = Array.from({ length: 50 }, (_, i) => 0.01 * Math.sin(i));
    expect(R.volRegime(r)).toBeNull();
  });

  it('volRegime labels the current vol against its own history', () => {
    const rnd = rng(9);
    const r = Array.from({ length: 400 }, (_, i) => (i < 300 ? 0.005 : 0.05) * (rnd() - 0.5));
    const v = R.volRegime(r)!;
    expect(['low', 'normal', 'high', 'extreme']).toContain(v.label);
    expect(v.current).toBeGreaterThan(v.median);
    expect(v.p90).toBeGreaterThanOrEqual(v.median);
  });

  it('moments: symmetric data has zero skew, and short inputs give NaN', () => {
    near(R.moments([-2, -1, 0, 1, 2]).skew, 0, 1e-12);
    expect(R.moments([1, 2, 3]).skew).toBeNaN();
  });
});

describe('splits', () => {
  const bars = [
    { date: '2024-01-01', open: 100, high: 101, low: 99, close: 100, volume: 1000 },
    { date: '2024-01-02', open: 100, high: 101, low: 99, close: 102, volume: 1000 },
    { date: '2024-01-03', open: 52, high: 53, low: 50, close: 51, volume: 2000 },
    { date: '2024-01-04', open: 51, high: 52, low: 50, close: 52, volume: 2000 },
  ];

  it('detects a 2:1 split on the first post-split bar', () => {
    const s = R.detectSplits(bars);
    expect(s).toEqual([{ date: '2024-01-03', ratio: 2 }]);
  });

  it('adjustForSplits back-adjusts pre-split bars and removes the jump', () => {
    const s = R.detectSplits(bars);
    const adj = R.adjustForSplits(bars, s);
    near(adj[0].close, 50, 1e-12);
    near(adj[1].close, 51, 1e-12);
    near(adj[1].volume, 2000, 1e-12);
    expect(adj[2]).toEqual(bars[2]);
    near(adj[2].close / adj[1].close - 1, 51 / 51 - 1, 1e-12);
  });

  it('ignores ordinary moves and detects reverse splits', () => {
    expect(R.detectSplits([{ date: 'a', close: 100 }, { date: 'b', close: 105 }])).toEqual([]);
    expect(R.detectSplits([{ date: 'a', close: 10 }, { date: 'b', close: 20 }])).toEqual([{ date: 'b', ratio: 0.5 }]);
  });
});

describe('returns properties (seeded, 200 cases)', () => {
  it('bad prices (zero, negative, NaN) never crash the return functions and never leak non-finite returns', () => {
    const rnd = rng(77);
    for (let c = 0; c < 200; c++) {
      const prices = Array.from({ length: 30 }, () => {
        const u = rnd();
        return u < 0.05 ? 0 : u < 0.1 ? -5 : u < 0.15 ? NaN : 50 + 50 * rnd();
      });
      const r = R.simpleReturns(prices);
      expect(r.every((x) => Number.isFinite(x))).toBe(true);
      expect(() => R.logReturns(prices)).not.toThrow();
      expect(() => R.drawdowns(prices.map((v, i) => ({ date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}`, value: v })))).not.toThrow();
      expect(Number.isFinite(R.maxDrawdown(prices))).toBe(true);
    }
  });

  it('empty arrays return NaN or null without throwing', () => {
    expect(() => R.volRegime([])).not.toThrow();
    expect(R.volRegime([])).toBeNull();
    expect(R.rollingVol([])).toEqual([]);
    expect(R.moments([]).skew).toBeNaN();
    expect(R.cagr(NaN, 1, 1)).toBeNaN();
    expect(R.horizonReturns([])).toEqual({});
    // maxDrawdown([]) returns 0 (no drawdown observed); it must not throw.
    expect(() => R.maxDrawdown([])).not.toThrow();
  });
});
