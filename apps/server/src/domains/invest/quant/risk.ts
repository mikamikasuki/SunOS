/** Value at risk, expected shortfall, covariance-based risk decomposition and concentration. */
import { mean, normInv, normPdf, quantile, std } from './stats.js';

/** Historical VaR and CVaR at confidence c (e.g. 0.95), as positive loss fractions over one period. */
export function historicalVaR(returns: readonly number[], c = 0.95) {
  if (returns.length < 20) return { var: NaN, cvar: NaN, observations: returns.length };
  const cut = quantile(returns, 1 - c);
  const tail = returns.filter((r) => r <= cut);
  return { var: -cut, cvar: -mean(tail), observations: returns.length };
}

/** Parametric (normal) VaR and CVaR at confidence c, scaled to `horizon` periods by √h. */
export function parametricVaR(returns: readonly number[], c = 0.95, horizon = 1) {
  const m = mean(returns) * horizon, s = std(returns) * Math.sqrt(horizon);
  const z = normInv(1 - c);
  return { var: -(m + z * s), cvar: -(m - (s * normPdf(z)) / (1 - c)) };
}

/** Cornish-Fisher VaR: adjusts the normal quantile for skew and excess kurtosis. */
export function cornishFisherVaR(returns: readonly number[], c = 0.95, skew = 0, exKurt = 0) {
  const z = normInv(1 - c);
  const zcf = z + ((z * z - 1) * skew) / 6 + ((z ** 3 - 3 * z) * exKurt) / 24 - ((2 * z ** 3 - 5 * z) * skew * skew) / 36;
  return -(mean(returns) + zcf * std(returns));
}

/** Sample covariance matrix in one pass over centered data (series truncated to the shortest length). */
export function covMatrix(series: readonly (readonly number[])[]) {
  const k = series.length;
  if (!k) return [];
  const n = Math.min(...series.map((s) => s.length));
  if (n < 2) return series.map(() => series.map(() => NaN));
  const centered = series.map((s) => {
    let m = 0, lo = Infinity, hi = -Infinity;
    for (let t = 0; t < n; t++) { m += s[t]; lo = Math.min(lo, s[t]); hi = Math.max(hi, s[t]); }
    m /= n;
    const c = new Float64Array(n);
    // A constant series has exactly zero variance; rounding in the mean must not invent a tiny one.
    if (hi - lo <= 1e-15 * Math.max(1, Math.abs(hi))) return c;
    for (let t = 0; t < n; t++) c[t] = s[t] - m;
    return c;
  });
  const out = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (let i = 0; i < k; i++) {
    const a = centered[i];
    for (let j = i; j < k; j++) {
      const b = centered[j];
      let dot = 0;
      for (let t = 0; t < n; t++) dot += a[t] * b[t];
      out[i][j] = out[j][i] = dot / (n - 1);
    }
  }
  return out;
}

export function corrFromCov(cov: readonly (readonly number[])[]) {
  return cov.map((row, i) => row.map((v, j) => (i === j ? 1 : cov[i][i] > 0 && cov[j][j] > 0 ? v / Math.sqrt(cov[i][i] * cov[j][j]) : NaN)));
}
export function corrMatrix(series: readonly (readonly number[])[]) {
  return corrFromCov(covMatrix(series));
}

export function portfolioVariance(w: readonly number[], cov: readonly (readonly number[])[]) {
  let v = 0;
  for (let i = 0; i < w.length; i++) for (let j = 0; j < w.length; j++) v += w[i] * w[j] * cov[i][j];
  return v;
}

/**
 * Euler risk decomposition: each position's contribution to portfolio volatility.
 * Contributions sum to portfolio volatility; `share` sums to 1.
 */
export function riskContributions(w: readonly number[], cov: readonly (readonly number[])[]) {
  const pv = portfolioVariance(w, cov);
  const sigma = Math.sqrt(pv);
  return w.map((wi, i) => {
    let mc = 0;
    for (let j = 0; j < w.length; j++) mc += cov[i][j] * w[j];
    const contribution = sigma ? (wi * mc) / sigma : 0;
    return { marginal: sigma ? mc / sigma : 0, contribution, share: sigma ? contribution / sigma : 0 };
  });
}

/** Herfindahl-Hirschman index on weights (0–1) and the equivalent number of equal positions. */
export function hhi(weights: readonly number[]) {
  const tot = weights.reduce((s, w) => s + Math.abs(w), 0);
  if (!tot) return { hhi: NaN, effectiveN: NaN };
  const h = weights.reduce((s, w) => s + (Math.abs(w) / tot) ** 2, 0);
  return { hhi: h, effectiveN: 1 / h };
}

/** Diversification ratio: weighted average volatility over portfolio volatility (≥ 1 for long-only). */
export function diversificationRatio(w: readonly number[], cov: readonly (readonly number[])[]) {
  const avg = w.reduce((s, wi, i) => s + wi * Math.sqrt(cov[i][i]), 0);
  const p = Math.sqrt(portfolioVariance(w, cov));
  return p ? avg / p : NaN;
}

/** Ulcer index on a value series: RMS of percentage drawdowns. */
export function ulcerIndex(values: readonly number[]) {
  let peak = -Infinity, s = 0, n = 0;
  for (const v of values) { if (!(v > 0)) continue; peak = Math.max(peak, v); s += (100 * (v / peak - 1)) ** 2; n++; }
  return n ? Math.sqrt(s / n) : NaN;
}

/** Ledoit-Wolf style constant-correlation shrinkage of a sample covariance (fixed intensity). */
export function shrinkCovariance(cov: readonly (readonly number[])[], intensity = 0.2) {
  const n = cov.length;
  const sd = cov.map((r, i) => Math.sqrt(r[i]));
  let rs = 0, c = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { if (sd[i] && sd[j]) { rs += cov[i][j] / (sd[i] * sd[j]); c++; } }
  const rbar = c ? rs / c : 0;
  return cov.map((r, i) => r.map((v, j) => (i === j ? v : (1 - intensity) * v + intensity * rbar * sd[i] * sd[j])));
}

/**
 * Long-only risk parity (equal risk contribution) by cyclical coordinate descent (Griveau-Billion, Richard & Roncalli 2013).
 * Each step solves the per-asset quadratic exactly, so weights stay strictly positive even with negative correlations.
 */
export function riskParity(cov: readonly (readonly number[])[], iters = 500, tol = 1e-12) {
  const n = cov.length;
  if (!n) return [];
  if (cov.some((row, i) => row.length !== n || row.some((value) => !Number.isFinite(value)) || !(row[i] > 0))) throw new Error('风险平价需要完整且对角线为正的协方差矩阵');
  const w = cov.map((row, i) => 1 / Math.sqrt(row[i]));
  const b = 1 / n;
  const residual = () => {
    const variance = portfolioVariance(w, cov);
    if (!(variance > 0) || !Number.isFinite(variance)) return Infinity;
    return Math.max(...w.map((weight, i) => Math.abs(weight * cov[i].reduce((sum, value, j) => sum + value * w[j], 0) / variance - b)));
  };
  for (let k = 0; k < iters; k++) {
    for (let i = 0; i < n; i++) {
      let c = 0;
      for (let j = 0; j < n; j++) if (j !== i) c += cov[i][j] * w[j];
      const root = Math.hypot(c, 2 * Math.sqrt(cov[i][i] * b));
      w[i] = c >= 0 ? 2 * b / (root + c) : (root - c) / (2 * cov[i][i]);
    }
    if (residual() <= Math.max(tol, 1e-8)) break;
  }
  if (w.some((weight) => !Number.isFinite(weight) || weight < 0) || residual() > Math.max(tol, 1e-8)) throw new Error('风险平价未达到等风险贡献精度，本次不提供该参考配置');
  const total = w.reduce((sum, value) => sum + value, 0);
  return w.map((weight) => weight / total);
}

/** Long-only minimum-variance weights by projected gradient descent onto the simplex (optional per-asset cap). */
export function minVariance(cov: readonly (readonly number[])[], cap = 1, iters = 3000) {
  const n = cov.length;
  if (!n) return [];
  let w = new Array<number>(n).fill(1 / n);
  const maxDiag = Math.max(...cov.map((r, i) => r[i])) || 1;
  const step = 0.5 / maxDiag / n;
  for (let k = 0; k < iters; k++) {
    const g = w.map((_, i) => 2 * cov[i].reduce((acc, c, j) => acc + c * w[j], 0));
    w = projectSimplex(w.map((x, i) => x - step * g[i]), cap);
  }
  return w;
}

/** Euclidean projection onto { w ≥ 0, Σw = 1, w ≤ cap } by bisection on the shift. */
export function projectSimplex(v: readonly number[], cap = 1) {
  const f = (t: number) => v.reduce((s, x) => s + Math.min(cap, Math.max(0, x - t)), 0) - 1;
  let lo = Math.min(...v) - 1, hi = Math.max(...v);
  for (let k = 0; k < 100; k++) { const mid = (lo + hi) / 2; if (f(mid) > 0) lo = mid; else hi = mid; }
  const t = (lo + hi) / 2;
  return v.map((x) => Math.min(cap, Math.max(0, x - t)));
}
