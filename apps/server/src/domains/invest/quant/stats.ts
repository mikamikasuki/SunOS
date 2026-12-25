/** Basic statistics shared by the quant modules. Pure functions, no I/O. */

export const finite = (xs: readonly (number | null | undefined)[]): number[] => xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));

export function sum(xs: readonly number[]) { let s = 0; for (const x of xs) s += x; return s; }
export function mean(xs: readonly number[]) { return xs.length ? sum(xs) / xs.length : NaN; }

/** Sample variance (n − 1). */
export function variance(xs: readonly number[]) {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) ** 2;
  return s / (xs.length - 1);
}
export const std = (xs: readonly number[]) => Math.sqrt(variance(xs));

export function covariance(a: readonly number[], b: readonly number[]) {
  const n = Math.min(a.length, b.length);
  if (n < 2) return NaN;
  const ma = mean(a.slice(0, n)), mb = mean(b.slice(0, n));
  let s = 0;
  for (let i = 0; i < n; i++) s += (a[i] - ma) * (b[i] - mb);
  return s / (n - 1);
}

export function correlation(a: readonly number[], b: readonly number[]) {
  const n = Math.min(a.length, b.length);
  const sa = std(a.slice(0, n)), sb = std(b.slice(0, n));
  if (!sa || !sb) return NaN;
  return covariance(a, b) / (sa * sb);
}

/** Linear-interpolated quantile (type 7, same as numpy default). */
export function quantile(xs: readonly number[], q: number) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((x, y) => x - y);
  const pos = (s.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Share of values ≤ x, in [0, 1]. */
export function percentileRank(xs: readonly number[], x: number) {
  if (!xs.length) return NaN;
  let below = 0;
  for (const v of xs) if (v <= x) below++;
  return below / xs.length;
}

export function median(xs: readonly number[]) { return quantile(xs, 0.5); }

/** Ordinary least squares y = alpha + beta·x. */
export function regress(x: readonly number[], y: readonly number[]) {
  const n = Math.min(x.length, y.length);
  const vx = variance(x.slice(0, n));
  if (n < 3 || !vx) return { alpha: NaN, beta: NaN, r2: NaN };
  const beta = covariance(x, y) / vx;
  const alpha = mean(y.slice(0, n)) - beta * mean(x.slice(0, n));
  const r = correlation(x, y);
  return { alpha, beta, r2: r * r };
}

export function normPdf(x: number) { return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI); }

/** Standard normal CDF, Hart (1968) double-precision algorithm as given by West (2005); |error| ~ 1e-14. */
export function normCdf(x: number) {
  const ax = Math.abs(x);
  let c: number;
  if (ax > 37) c = 0;
  else {
    const e = Math.exp(-(ax * ax) / 2);
    if (ax < 7.07106781186547) {
      let b = 3.52624965998911e-2 * ax + 0.700383064443688;
      b = b * ax + 6.37396220353165; b = b * ax + 33.912866078383; b = b * ax + 112.079291497871;
      b = b * ax + 221.213596169931; b = b * ax + 220.206867912376;
      c = e * b;
      b = 8.83883476483184e-2 * ax + 1.75566716318264;
      b = b * ax + 16.064177579207; b = b * ax + 86.7807322029461; b = b * ax + 296.564248779674;
      b = b * ax + 637.333633378831; b = b * ax + 793.826512519948; b = b * ax + 440.413735824752;
      c /= b;
    } else {
      let b = ax + 0.65;
      b = ax + 4 / b; b = ax + 3 / b; b = ax + 2 / b; b = ax + 1 / b;
      c = e / b / 2.506628274631;
    }
  }
  return x > 0 ? 1 - c : c;
}

/** Inverse standard normal CDF (Acklam's algorithm with one Halley refinement step). */
export function normInv(p: number) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  let x: number;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= 1 - pl) {
    const q = p - 0.5, r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const e = normCdf(x) - p;
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2);
  return x - u / (1 + (x * u) / 2);
}

/** Find a root of f on [lo, hi] by bisection with a secant step; returns NaN if no sign change. */
export function solve(f: (x: number) => number, lo: number, hi: number, tol = 1e-10, maxIter = 200) {
  let flo = f(lo), fhi = f(hi);
  if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) return NaN;
  if (flo === 0) return lo;
  if (fhi === 0) return hi;
  for (let i = 0; i < maxIter; i++) {
    let mid = hi - (fhi * (hi - lo)) / (fhi - flo);
    if (!(mid > lo && mid < hi)) mid = (lo + hi) / 2;
    // Alternate with plain bisection so the bracket always shrinks.
    if (i % 2) mid = (lo + hi) / 2;
    const fm = f(mid);
    if (Math.abs(fm) < tol || hi - lo < tol) return mid;
    if (fm * flo < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

/** Deterministic PRNG (mulberry32) for property tests and Monte Carlo. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rand: () => number) {
  let u = 0, v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export const round = (x: number, digits = 4) => (Number.isFinite(x) ? Math.round(x * 10 ** digits) / 10 ** digits : x);
