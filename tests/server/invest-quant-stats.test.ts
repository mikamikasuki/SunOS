import { describe, expect, it } from 'vitest';
import * as S from '../../apps/server/src/domains/invest/quant/stats.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);

describe('stats: descriptive statistics', () => {
  it('mean, sample variance and sample std', () => {
    const xs = [2, 4, 4, 4, 5, 5, 7, 9];
    expect(S.mean(xs)).toBe(5);
    expect(S.variance(xs)).toBeCloseTo(32 / 7, 12);
    expect(S.std(xs)).toBeCloseTo(Math.sqrt(32 / 7), 12);
  });

  it('empty and single-element inputs return NaN instead of throwing', () => {
    expect(S.mean([])).toBeNaN();
    expect(S.variance([1])).toBeNaN();
    expect(S.quantile([], 0.5)).toBeNaN();
    expect(S.correlation([1], [1])).toBeNaN();
    expect(S.percentileRank([], 1)).toBeNaN();
    expect(S.regress([], [])).toMatchObject({ alpha: NaN, beta: NaN, r2: NaN });
  });

  it('quantile uses type-7 linear interpolation (numpy default)', () => {
    expect(S.quantile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75, 12);
    expect(S.quantile([1, 2, 3, 4], 0.5)).toBeCloseTo(2.5, 12);
    expect(S.median([3, 1, 2])).toBe(2);
  });

  it('quantile clamps q to [0, 1] and does not mutate its input', () => {
    const xs = [3, 1, 2];
    expect(S.quantile(xs, -1)).toBe(1);
    expect(S.quantile(xs, 2)).toBe(3);
    expect(xs).toEqual([3, 1, 2]);
  });

  it('percentileRank is the share of values less than or equal to x', () => {
    expect(S.percentileRank([1, 2, 3, 4], 2)).toBe(0.5);
    expect(S.percentileRank([1, 2, 3, 4], 0)).toBe(0);
    expect(S.percentileRank([1, 2, 3, 4], 10)).toBe(1);
  });

  it('covariance and correlation match a naive computation', () => {
    const a = [1.2, -0.4, 3.3, 2.1, 0.7], b = [0.5, 0.1, 2.0, 1.4, -0.3];
    const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
    let c = 0, va = 0, vb = 0;
    for (let i = 0; i < n; i++) { c += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; }
    near(S.covariance(a, b), c / (n - 1), 1e-12);
    near(S.correlation(a, b), c / Math.sqrt(va * vb), 1e-12);
  });

  it('correlation is +1 / -1 for exact linear relationships and NaN for a constant series', () => {
    const x = [1, 2, 3, 4, 5];
    near(S.correlation(x, x.map((v) => 2 * v + 1)), 1, 1e-12);
    near(S.correlation(x, x.map((v) => -3 * v)), -1, 1e-12);
    expect(S.correlation([1, 1, 1], [1, 2, 3])).toBeNaN();
  });

  it('regress recovers alpha and beta exactly on noiseless data', () => {
    const x = Array.from({ length: 10 }, (_, i) => i + 1);
    const y = x.map((v) => 3 + 2 * v);
    const r = S.regress(x, y);
    near(r.alpha, 3, 1e-10); near(r.beta, 2, 1e-10); near(r.r2, 1, 1e-10);
  });

  it('regress returns NaN for fewer than 3 points or a constant regressor', () => {
    expect(S.regress([1, 2], [1, 2]).beta).toBeNaN();
    expect(S.regress([2, 2, 2, 2], [1, 2, 3, 4]).beta).toBeNaN();
  });

  it('finite() keeps only finite numbers', () => {
    expect(S.finite([1, null, undefined, NaN, Infinity, -Infinity, 0, 2])).toEqual([1, 0, 2]);
  });

  it('round() rounds to the requested digits and leaves non-finite values alone', () => {
    expect(S.round(1.23456, 2)).toBe(1.23);
    expect(S.round(1.23456)).toBe(1.2346);
    expect(S.round(NaN)).toBeNaN();
  });
});

describe('stats: normal distribution and root finding', () => {
  it('normCdf reference values', () => {
    near(S.normCdf(0), 0.5, 1e-15);
    near(S.normCdf(1.96), 0.9750021048517795, 1e-12);
    near(S.normCdf(-1), 0.15865525393145707, 1e-12);
  });

  it('normCdf is symmetric, bounded and monotone (property, 200 random points)', () => {
    const rnd = S.rng(1);
    let prev = -Infinity;
    const xs = Array.from({ length: 200 }, () => -8 + 16 * rnd()).sort((a, b) => a - b);
    for (const x of xs) {
      const c = S.normCdf(x);
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
      near(c + S.normCdf(-x), 1, 1e-14);
      expect(c).toBeGreaterThanOrEqual(prev);
      prev = c;
    }
  });

  it('normInv inverts normCdf on [-5, 5] to 1e-9', () => {
    for (let x = -5; x <= 5; x += 0.25) near(S.normInv(S.normCdf(x)), x, 1e-9, `x=${x}`);
  });

  it('normInv known quantiles and boundary behaviour', () => {
    near(S.normInv(0.975), 1.959963984540054, 1e-9);
    near(S.normInv(0.5), 0, 1e-12);
    expect(S.normInv(0)).toBe(-Infinity);
    expect(S.normInv(1)).toBe(Infinity);
  });

  it('normPdf at 0 and symmetry', () => {
    near(S.normPdf(0), 1 / Math.sqrt(2 * Math.PI), 1e-15);
    near(S.normPdf(1.3), S.normPdf(-1.3), 1e-15);
  });

  it('solve finds sqrt(2) by bracketing and returns NaN without a sign change', () => {
    near(S.solve((x) => x * x - 2, 0, 2), Math.SQRT2, 1e-9);
    expect(S.solve((x) => x * x + 1, -1, 1)).toBeNaN();
  });

  it('rng is deterministic for a seed and stays in [0, 1)', () => {
    const a = S.rng(42), b = S.rng(42);
    const seqA = Array.from({ length: 50 }, () => a());
    const seqB = Array.from({ length: 50 }, () => b());
    expect(seqA).toEqual(seqB);
    expect(seqA.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(S.rng(1)()).not.toBe(S.rng(2)());
  });

  it('gaussian draws have roughly zero mean and unit variance for a fixed seed', () => {
    const rnd = S.rng(123);
    const zs = Array.from({ length: 20000 }, () => S.gaussian(rnd));
    near(S.mean(zs), 0, 0.02);
    near(S.std(zs), 1, 0.02);
  });
});

describe('stats: quantile property tests', () => {
  it('quantile is monotone in q and bounded by min and max (200 random samples)', () => {
    const rnd = S.rng(5);
    for (let c = 0; c < 200; c++) {
      const n = 1 + Math.floor(rnd() * 50);
      const xs = Array.from({ length: n }, () => rnd() * 100 - 50);
      let prev = -Infinity;
      for (const q of [0, 0.1, 0.25, 0.5, 0.9, 1]) {
        const v = S.quantile(xs, q);
        expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
        expect(v).toBeGreaterThanOrEqual(Math.min(...xs) - 1e-12);
        expect(v).toBeLessThanOrEqual(Math.max(...xs) + 1e-12);
        prev = v;
      }
    }
  });
});
