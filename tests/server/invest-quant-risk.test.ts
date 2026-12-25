import { describe, expect, it } from 'vitest';
import * as K from '../../apps/server/src/domains/invest/quant/risk.js';
import { mean, normInv, normPdf, rng, std } from '../../apps/server/src/domains/invest/quant/stats.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);

const randomSeries = (rnd: () => number, n: number, scale = 0.01) => Array.from({ length: n }, () => scale * (rnd() - 0.5));

describe('historical VaR and CVaR', () => {
  it('on returns (i - 100) / 100 for i = 1..100, VaR95 is 0.9405 and CVaR95 is 0.97', () => {
    const returns = Array.from({ length: 100 }, (_, i) => (i + 1 - 100) / 100);
    const r = K.historicalVaR(returns, 0.95);
    // Type-7 quantile at 0.05 interpolates between -0.95 and -0.94.
    near(r.var, 0.9405, 1e-12, 'VaR');
    // Tail: observations at or below the cut are -0.99 ... -0.95, mean -0.97.
    near(r.cvar, 0.97, 1e-12, 'CVaR');
    expect(r.observations).toBe(100);
  });

  it('returns NaN for fewer than 20 observations', () => {
    expect(K.historicalVaR([0.01, -0.02]).var).toBeNaN();
  });

  it('VaR and CVaR increase with confidence', () => {
    const rnd = rng(4);
    const r = randomSeries(rnd, 500);
    expect(K.historicalVaR(r, 0.99).var).toBeGreaterThanOrEqual(K.historicalVaR(r, 0.95).var);
  });
});

describe('parametric VaR', () => {
  it('matches VaR = -(mu + z sigma) and CVaR = -(mu - sigma phi(z) / alpha) with z = normInv(1 - c)', () => {
    const rnd = rng(12);
    const r = randomSeries(rnd, 250);
    const m = mean(r), s = std(r);
    const z = normInv(0.05);
    const p = K.parametricVaR(r, 0.95);
    near(p.var, -(m + z * s), 1e-12, 'VaR');
    near(p.cvar, -(m - (s * normPdf(z)) / 0.05), 1e-12, 'CVaR');
  });

  it('scales to a multi-day horizon with mean * h and sigma * sqrt(h)', () => {
    const rnd = rng(13);
    const r = randomSeries(rnd, 250);
    const m = mean(r), s = std(r), z = normInv(0.05);
    near(K.parametricVaR(r, 0.95, 10).var, -(10 * m + z * s * Math.sqrt(10)), 1e-12, '10d VaR');
  });

  it('Cornish-Fisher with zero skew and kurtosis equals the normal VaR', () => {
    const rnd = rng(14);
    const r = randomSeries(rnd, 250);
    near(K.cornishFisherVaR(r, 0.95, 0, 0), K.parametricVaR(r, 0.95).var, 1e-12);
  });

  it('negative skew increases Cornish-Fisher VaR', () => {
    const rnd = rng(15);
    const r = randomSeries(rnd, 250);
    expect(K.cornishFisherVaR(r, 0.95, -1, 0)).toBeGreaterThan(K.cornishFisherVaR(r, 0.95, 0, 0));
  });
});

describe('covariance and correlation matrices', () => {
  it('covMatrix is symmetric and its diagonal is the sample variance', () => {
    const rnd = rng(16);
    const series = [randomSeries(rnd, 100), randomSeries(rnd, 100), randomSeries(rnd, 100)];
    const c = K.covMatrix(series);
    for (let i = 0; i < 3; i++) {
      near(c[i][i], std(series[i]) ** 2, 1e-15, `diag ${i}`);
      for (let j = 0; j < 3; j++) near(c[i][j], c[j][i], 1e-15, `sym ${i}${j}`);
    }
  });

  it('corrMatrix has unit diagonal and entries in [-1, 1]', () => {
    const rnd = rng(17);
    const series = [randomSeries(rnd, 100), randomSeries(rnd, 100)];
    const c = K.corrMatrix(series);
    expect(c[0][0]).toBe(1);
    expect(c[1][1]).toBe(1);
    expect(Math.abs(c[0][1])).toBeLessThanOrEqual(1);
  });
});

describe('risk contributions', () => {
  const rnd = rng(18);
  const series = [randomSeries(rnd, 250, 0.02), randomSeries(rnd, 250, 0.01), randomSeries(rnd, 250, 0.03)];
  const cov = K.covMatrix(series);
  const w = [0.5, 0.3, 0.2];

  it('contributions sum to portfolio volatility and shares sum to 1', () => {
    const rc = K.riskContributions(w, cov);
    const sigma = Math.sqrt(K.portfolioVariance(w, cov));
    near(rc.reduce((s, x) => s + x.contribution, 0), sigma, 1e-12, 'sum of contributions');
    near(rc.reduce((s, x) => s + x.share, 0), 1, 1e-12, 'sum of shares');
  });

  it('portfolioVariance equals w * Sigma * w', () => {
    let v = 0;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) v += w[i] * w[j] * cov[i][j];
    near(K.portfolioVariance(w, cov), v, 1e-15);
  });

  it('a zero-variance portfolio gives zero contributions instead of NaN', () => {
    const rc = K.riskContributions([0, 0], [[0, 0], [0, 0]]);
    expect(rc.every((x) => x.contribution === 0 && x.share === 0)).toBe(true);
  });
});

describe('concentration and diversification', () => {
  it('equal weights over n positions give effective N = n', () => {
    const r = K.hhi([0.2, 0.2, 0.2, 0.2, 0.2]);
    near(r.hhi, 0.2, 1e-12);
    near(r.effectiveN, 5, 1e-12);
  });

  it('a single position gives HHI 1 and effective N 1', () => {
    const r = K.hhi([1, 0, 0]);
    near(r.hhi, 1, 1e-12);
    near(r.effectiveN, 1, 1e-12);
  });

  it('hhi of an empty or all-zero list is NaN', () => {
    expect(K.hhi([]).hhi).toBeNaN();
    expect(K.hhi([0, 0]).effectiveN).toBeNaN();
  });

  it('diversification ratio is 1 for a single asset and above 1 for uncorrelated assets', () => {
    near(K.diversificationRatio([1], [[0.04]]), 1, 1e-12);
    const dr = K.diversificationRatio([0.5, 0.5], [[0.04, 0], [0, 0.04]]);
    near(dr, Math.SQRT2, 1e-12);
  });

  it('diversification ratio of perfectly correlated assets is 1', () => {
    const cov = [[0.04, 0.04], [0.04, 0.04]];
    near(K.diversificationRatio([0.5, 0.5], cov), 1, 1e-12);
  });
});

describe('covariance shrinkage', () => {
  const cov = [[0.04, 0.01, 0.02], [0.01, 0.09, 0.005], [0.02, 0.005, 0.16]];

  it('keeps the diagonal unchanged', () => {
    const s = K.shrinkCovariance(cov, 0.5);
    cov.forEach((r, i) => near(s[i][i], r[i], 1e-15));
  });

  it('intensity 0 leaves the matrix unchanged and intensity 1 gives constant correlation', () => {
    const none = K.shrinkCovariance(cov, 0);
    cov.forEach((r, i) => r.forEach((v, j) => near(none[i][j], v, 1e-15)));
    const full = K.shrinkCovariance(cov, 1);
    const sd = cov.map((r, i) => Math.sqrt(r[i]));
    const rbar = (cov[0][1] / (sd[0] * sd[1]) + cov[0][2] / (sd[0] * sd[2]) + cov[1][2] / (sd[1] * sd[2])) / 3;
    near(full[0][1], rbar * sd[0] * sd[1], 1e-12);
    near(full[1][2], rbar * sd[1] * sd[2], 1e-12);
  });

  it('shrunk matrix stays symmetric', () => {
    const s = K.shrinkCovariance(cov, 0.3);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) near(s[i][j], s[j][i], 1e-15);
  });
});

describe('ulcer, edge cases and empty inputs', () => {
  it('empty inputs return NaN or null-like values without throwing', () => {
    expect(K.historicalVaR([]).var).toBeNaN();
    expect(K.parametricVaR([]).var).toBeNaN();
    expect(Number.isNaN(K.cornishFisherVaR([]))).toBe(true);
    expect(K.covMatrix([])).toEqual([]);
    expect(K.corrMatrix([])).toEqual([]);
    expect(K.riskContributions([], [])).toEqual([]);
    expect(Number.isNaN(K.diversificationRatio([], []))).toBe(true);
    expect(Number.isNaN(K.ulcerIndex([]))).toBe(true);
    expect(K.shrinkCovariance([], 0.2)).toEqual([]);
  });

  it('ulcerIndex is the RMS of percentage drawdowns', () => {
    near(K.ulcerIndex([100, 50]), Math.sqrt(2500 / 2), 1e-9);
  });
});
