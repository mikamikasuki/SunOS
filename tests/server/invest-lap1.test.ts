import { describe, expect, it } from 'vitest';
import * as R from '../../apps/server/src/domains/invest/quant/risk.js';
import { rng } from '../../apps/server/src/domains/invest/quant/stats.js';
import { factorShock } from '../../apps/server/src/domains/invest/quant/portfolio.js';
import { format, type Fact } from '../../apps/server/src/domains/invest/facts.js';
import { strategyValue, type Leg } from '../../apps/server/src/domains/invest/quant/options.js';
import { checkComparisons } from '../../apps/server/src/domains/invest/analysis/roles.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);

/** Random positive-definite covariance: A·Aᵀ + diag. */
function randomCov(rnd: () => number, n: number) {
  const A = Array.from({ length: n }, () => Array.from({ length: n }, () => rnd() - 0.5));
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => {
      let s = 0;
      for (let k = 0; k < n; k++) s += A[i][k] * A[j][k];
      return s + (i === j ? 0.01 : 0);
    }),
  );
}

const randomSeries = (rnd: () => number, n: number, scale = 0.01) => Array.from({ length: n }, () => scale * (rnd() - 0.5));

/** Naive pairwise sample covariance (n − 1) over the shared length. */
function naiveCov(a: readonly number[], b: readonly number[]) {
  const n = Math.min(a.length, b.length);
  const ma = a.slice(0, n).reduce((s, x) => s + x, 0) / n;
  const mb = b.slice(0, n).reduce((s, x) => s + x, 0) / n;
  let s = 0;
  for (let t = 0; t < n; t++) s += (a[t] - ma) * (b[t] - mb);
  return s / (n - 1);
}

describe('riskParity', () => {
  it('weights are non-negative, sum to 1 and equalise risk contributions across random covariances', () => {
    for (const seed of [1, 2, 3, 7, 11]) {
      for (const n of [2, 3, 5]) {
        const rnd = rng(seed * 100 + n);
        const cov = randomCov(rnd, n);
        const w = R.riskParity(cov);
        expect(w).toHaveLength(n);
        for (const x of w) expect(x).toBeGreaterThanOrEqual(0);
        near(w.reduce((a, b) => a + b, 0), 1, 1e-9, `sum seed=${seed} n=${n}`);
        for (const c of R.riskContributions(w, cov)) near(c.share, 1 / n, 1e-4, `share seed=${seed} n=${n}`);
      }
    }
  });

  it('diagonal covariance gives weights proportional to 1 / sigma', () => {
    const sig = [0.1, 0.2, 0.4];
    const cov = sig.map((s, i) => sig.map((_, j) => (i === j ? s * s : 0)));
    const w = R.riskParity(cov);
    const inv = sig.map((s) => 1 / s);
    const invSum = inv.reduce((a, b) => a + b, 0);
    w.forEach((x, i) => near(x, inv[i] / invSum, 1e-9, `w${i}`));
  });
});

describe('minVariance and projectSimplex', () => {
  it('weights are non-negative, sum to 1 and not above the cap', () => {
    const rnd = rng(42);
    const cov = randomCov(rnd, 3);
    const w = R.minVariance(cov, 0.4);
    for (const x of w) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(0.4 + 1e-9);
    }
    near(w.reduce((a, b) => a + b, 0), 1, 1e-6, 'sum');
  });

  it('portfolio variance is at most the equal-weight variance on random covariances', () => {
    for (const seed of [5, 9, 13]) {
      const rnd = rng(seed);
      const n = 4;
      const cov = randomCov(rnd, n);
      const w = R.minVariance(cov);
      const eq = new Array(n).fill(1 / n);
      expect(R.portfolioVariance(w, cov)).toBeLessThanOrEqual(R.portfolioVariance(eq, cov) + 1e-12);
    }
  });

  it('two uncorrelated assets match the analytic long-only minimum-variance weight', () => {
    const s1 = 0.04, s2 = 0.01;
    const cov = [[s1, 0], [0, s2]];
    const w = R.minVariance(cov);
    near(w[0], s2 / (s1 + s2), 1e-3, 'w1');
    near(w[1], s1 / (s1 + s2), 1e-3, 'w2');
  });

  it('with cap 0.4 on three assets no weight exceeds 0.4', () => {
    const cov = [[0.01, 0, 0], [0, 0.04, 0], [0, 0, 0.09]];
    const w = R.minVariance(cov, 0.4);
    for (const x of w) expect(x).toBeLessThanOrEqual(0.4 + 1e-9);
    near(w.reduce((a, b) => a + b, 0), 1, 1e-6, 'sum');
  });

  it('projectSimplex output sums to 1 and is non-negative', () => {
    const rnd = rng(77);
    for (let k = 0; k < 20; k++) {
      const v = Array.from({ length: 5 }, () => (rnd() - 0.3) * 2);
      const p = R.projectSimplex(v);
      near(p.reduce((a, b) => a + b, 0), 1, 1e-9, 'sum');
      for (const x of p) expect(x).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('covMatrix and corrMatrix', () => {
  it('match a naive pairwise sample covariance within 1e-12', () => {
    const rnd = rng(2024);
    const series = Array.from({ length: 4 }, () => randomSeries(rnd, 60));
    const cov = R.covMatrix(series);
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) near(cov[i][j], naiveCov(series[i], series[j]), 1e-12, `cov[${i}][${j}]`);
  });

  it('is symmetric and corrMatrix has unit diagonal', () => {
    const rnd = rng(31);
    const series = Array.from({ length: 3 }, () => randomSeries(rnd, 40));
    const cov = R.covMatrix(series);
    const corr = R.corrMatrix(series);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        expect(cov[i][j]).toBe(cov[j][i]);
        expect(corr[i][j]).toBe(corr[j][i]);
      }
    for (let i = 0; i < 3; i++) near(corr[i][i], 1, 1e-12, `corr[${i}][${i}]`);
  });

  it('a zero-variance series gives NaN correlations without throwing', () => {
    const rnd = rng(8);
    const series = [randomSeries(rnd, 30), new Array(30).fill(0.001)];
    let corr: number[][] = [];
    expect(() => {
      corr = R.corrMatrix(series);
    }).not.toThrow();
    expect(Number.isNaN(corr[0][1])).toBe(true);
    expect(Number.isNaN(corr[1][0])).toBe(true);
  });

  it('series of different lengths are truncated to the shortest', () => {
    const rnd = rng(55);
    const long = randomSeries(rnd, 50), short = randomSeries(rnd, 30);
    const cov = R.covMatrix([long, short]);
    near(cov[0][1], naiveCov(long.slice(0, 30), short), 1e-12, 'cov01');
    near(cov[0][0], naiveCov(long.slice(0, 30), long.slice(0, 30)), 1e-12, 'cov00');
    const corr = R.corrMatrix([long, short]);
    near(corr[0][1], R.corrFromCov(cov)[0][1], 1e-12, 'corr01');
  });
});

describe('checkComparisons (roles)', () => {
  const fact = (id: string, value: number, unit: Fact['unit'] = 'pct'): Fact => ({
    id, label: `指标${id}`, value, unit, source: 'test', asOf: '2026-01-01', section: 'technical',
  });

  it('flags "仍深于" when the first drawdown is shallower', () => {
    const facts = [fact('F1', -0.877), fact('F2', -0.963)];
    const issues = checkComparisons('A -87.7%〔F1〕仍深于 B -96.3%〔F2〕。', facts);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('更深');
  });

  it('accepts "仍深于" when the direction is correct', () => {
    const facts = [fact('F1', -0.877), fact('F2', -0.963)];
    expect(checkComparisons('A -96.3%〔F2〕仍深于 B -87.7%〔F1〕。', facts)).toEqual([]);
  });

  it('"浅于" is correct when the first drawdown is shallower, and flagged otherwise', () => {
    const facts = [fact('F1', -0.877), fact('F2', -0.963)];
    expect(checkComparisons('A -87.7%〔F1〕浅于 B -96.3%〔F2〕。', facts)).toEqual([]);
    expect(checkComparisons('A -96.3%〔F2〕浅于 B -87.7%〔F1〕。', facts)).toHaveLength(1);
  });

  it('高于 / 低于 / 跑赢 / 跑输 are checked in both directions', () => {
    const facts = [fact('F1', 0.183), fact('F2', 0.121)];
    expect(checkComparisons('A 18.3%〔F1〕高于 B 12.1%〔F2〕。', facts)).toEqual([]);
    expect(checkComparisons('A 12.1%〔F2〕高于 B 18.3%〔F1〕。', facts)).toHaveLength(1);
    expect(checkComparisons('A 12.1%〔F2〕低于 B 18.3%〔F1〕。', facts)).toEqual([]);
    expect(checkComparisons('A 18.3%〔F1〕低于 B 12.1%〔F2〕。', facts)).toHaveLength(1);
    expect(checkComparisons('A 18.3%〔F1〕跑赢 B 12.1%〔F2〕。', facts)).toEqual([]);
    expect(checkComparisons('A 12.1%〔F2〕跑赢 B 18.3%〔F1〕。', facts)).toHaveLength(1);
    expect(checkComparisons('A 12.1%〔F2〕跑输 B 18.3%〔F1〕。', facts)).toEqual([]);
    expect(checkComparisons('A 18.3%〔F1〕跑输 B 12.1%〔F2〕。', facts)).toHaveLength(1);
  });

  it('does not compare values with different units', () => {
    const facts = [fact('F1', 0.183), fact('F3', 1e8, 'money')];
    expect(checkComparisons('A 18.3%〔F1〕高于 B 1亿〔F3〕。', facts)).toEqual([]);
  });

  it('does not compare when the gap between the two tags is longer than 40 characters', () => {
    const facts = [fact('F1', 0.183), fact('F2', 0.121)];
    const gap = '一'.repeat(45);
    expect(checkComparisons(`A 12.1%〔F2〕${gap}高于 B 18.3%〔F1〕。`, facts)).toEqual([]);
    // Control: the same sentence with a short gap is flagged.
    expect(checkComparisons('A 12.1%〔F2〕高于 B 18.3%〔F1〕。', facts)).toHaveLength(1);
  });

  it('still works when a tag closes with the wrong bracket', () => {
    const facts = [fact('F1', -0.877), fact('F2', -0.963)];
    expect(checkComparisons('A -87.7%〔F1〕仍深于 B -96.3%〔F2}。', facts)).toHaveLength(1);
    expect(checkComparisons('A -96.3%〔F2}仍深于 B -87.7%〔F1〕。', facts)).toEqual([]);
  });
});

describe('factorShock', () => {
  it('shocks a stock with beta 1.5 and weight 0.4 by -0.12 under equity -0.2', () => {
    const r = factorShock([{ weight: 0.4, assetClass: 'stock', currency: 'USD', beta: 1.5 }], { equity: -0.2 }, 'USD');
    near(r.impact, -0.12, 1e-12, 'impact');
    near(r.perPosition[0], -0.12, 1e-12, 'perPosition');
  });

  it('shocks etf and reit as equities and leaves cash unshocked', () => {
    const rows = [
      { weight: 0.3, assetClass: 'etf', currency: 'USD' },
      { weight: 0.3, assetClass: 'reit', currency: 'USD' },
      { weight: 0.5, assetClass: 'cash', currency: 'USD' },
    ];
    const r = factorShock(rows, { equity: -0.2 }, 'USD');
    near(r.perPosition[0], -0.06, 1e-12, 'etf');
    near(r.perPosition[1], -0.06, 1e-12, 'reit');
    expect(r.perPosition[2]).toBe(0);
    near(r.impact, -0.12, 1e-12, 'impact');
  });
});

describe('facts format', () => {
  it('pct of 7e-7 shows "<0.01%" and pct of -0 shows "0%"', () => {
    expect(format({ value: 7e-7, unit: 'pct' })).toBe('<0.01%');
    expect(format({ value: -0, unit: 'pct' })).toBe('0%');
  });

  it('pp below 0.1 uses two decimals', () => {
    expect(format({ value: 0.0025, unit: 'pp' })).toBe('0.25 个百分点');
    expect(format({ value: 0.0005, unit: 'pp' })).toBe('0.05 个百分点');
  });
});

describe('strategyValue at S = 0', () => {
  it('does not throw and a long put is worth K×100 minus premium×100', () => {
    const put: Leg = { kind: 'put', side: 1, qty: 1, strike: 100, T: 0.5, price: 3, iv: 0.3 };
    let v = NaN;
    expect(() => {
      v = strategyValue([put], 0, 0, 0.02);
    }).not.toThrow();
    near(v, 100 * 100 - 3 * 100, 1e-9, 'long put at S=0');
  });
});
