/**
 * 你的规律: relations between the person's own daily records (sleep, steps, mood, tasks done) that no single chart
 * shows. All of it is statistics done by code; no model is involved.
 *
 * Rules that keep this from producing horoscope-style findings:
 * - the pairs are fixed in advance (`pairs`), each with a mechanism that could explain it, instead of scanning every
 *   combination for something that looks significant (the "garden of forking paths", Gelman & Loken 2013);
 * - a pair is tested only with at least MIN_DAYS days where both values exist;
 * - the measure is Spearman's rank correlation (mood is ordinal, steps and task counts have outliers), with a
 *   permutation test for the p-value, so no distribution is assumed;
 * - p-values are corrected across the tested pairs with Holm's method, and a relation is reported only when the
 *   corrected p is below 0.05 and |ρ| is at least MIN_RHO, so a tiny effect in a long record is not presented as a
 *   finding;
 * - a reported relation comes with the plain comparison behind it (the mean on higher-than-median days against the
 *   rest) and the number of days, and is worded as a correlation to test, never as a cause. Daily records are
 *   autocorrelated, which makes any such test somewhat optimistic; that is why the output proposes an experiment.
 * - "no relation seen" and "not enough days yet" are results too and are returned as such.
 */
export interface DayValues { day: string; sleep?: number; steps?: number; mood?: number; done?: number }
export type Metric = 'sleep' | 'steps' | 'mood' | 'done';
export interface PairDef { x: Metric; y: Metric; /** y is taken this many days after x. */ lag: 0 | 1; mechanism: string }
export interface PairResult {
  x: Metric; y: Metric; lag: 0 | 1; n: number;
  state: 'insufficient' | 'none' | 'found';
  rho: number | null; p: number | null; pAdjusted: number | null;
  /** Mean of y on days where x is above its median, and on the other days. */
  high: number | null; low: number | null; split: number | null;
  mechanism: string;
}

export const MIN_DAYS = 14;
export const MIN_RHO = 0.3;
export const ALPHA = 0.05;
export const pairs: PairDef[] = [
  { x: 'sleep', y: 'mood', lag: 0, mechanism: '睡眠不足会降低情绪调节能力' },
  { x: 'sleep', y: 'done', lag: 0, mechanism: '睡眠影响注意力和执行力' },
  { x: 'steps', y: 'mood', lag: 0, mechanism: '身体活动对情绪有即时的改善作用' },
  { x: 'steps', y: 'sleep', lag: 1, mechanism: '白天活动量会影响当晚的睡眠' },
];

/** Average ranks, ties sharing the mean rank. */
export function ranks(values: number[]): number[] {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array<number>(values.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1].v === order[i].v) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k].i] = rank;
    i = j + 1;
  }
  return out;
}

function pearson(a: number[], b: number[]) {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da === 0 || db === 0 ? null : num / Math.sqrt(da * db);
}

/** Spearman's ρ; null when either side has no variation. */
export const spearman = (x: number[], y: number[]) => (x.length < 3 || x.length !== y.length ? null : pearson(ranks(x), ranks(y)));

/** Deterministic generator (mulberry32) so the same records always give the same p-value. */
function rng(seed: number) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Two-sided permutation p-value of Spearman's ρ: the share of shuffles at least as extreme as the observed value. */
export function permutationP(x: number[], y: number[], rounds = 2000, seed = 20261115): number | null {
  const rx = ranks(x), ry = ranks(y);
  const observed = pearson(rx, ry);
  if (observed == null) return null;
  const next = rng(seed);
  const shuffled = ry.slice();
  let extreme = 0;
  for (let r = 0; r < rounds; r++) {
    for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
    if (Math.abs(pearson(rx, shuffled) ?? 0) >= Math.abs(observed) - 1e-12) extreme++;
  }
  return (extreme + 1) / (rounds + 1);
}

/** Holm's step-down correction; returns adjusted p-values in the input order. */
export function holm(ps: number[]): number[] {
  const order = ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Array<number>(ps.length);
  let running = 0;
  order.forEach((o, k) => { running = Math.max(running, Math.min(1, o.p * (ps.length - k))); out[o.i] = running; });
  return out;
}

const median = (v: number[]) => { const s = v.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (v: number[]) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : null);
const round = (x: number | null, d = 2) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
const nextDay = (day: string) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

export function findPatterns(days: DayValues[], defs: PairDef[] = pairs): PairResult[] {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const tested: { index: number; p: number }[] = [];
  const results: PairResult[] = defs.map((def, index) => {
    const xs: number[] = [], ys: number[] = [];
    for (const d of days) {
      const other = def.lag ? byDay.get(nextDay(d.day)) : d;
      const x = d[def.x], y = other?.[def.y];
      if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) { xs.push(x); ys.push(y); }
    }
    const base: PairResult = { x: def.x, y: def.y, lag: def.lag, n: xs.length, state: 'insufficient', rho: null, p: null, pAdjusted: null, high: null, low: null, split: null, mechanism: def.mechanism };
    if (xs.length < MIN_DAYS) return base;
    const rho = spearman(xs, ys);
    const p = rho == null ? null : permutationP(xs, ys);
    // No variation on one side (the same mood every day) cannot show a relation either way.
    if (rho == null || p == null) return { ...base, state: 'none' };
    tested.push({ index, p });
    const split = median(xs);
    const high = mean(ys.filter((_, i) => xs[i] > split)), low = mean(ys.filter((_, i) => xs[i] <= split));
    return { ...base, state: 'none', rho: round(rho), p: round(p, 4), high: round(high), low: round(low), split: round(split) };
  });
  const adjusted = holm(tested.map((t) => t.p));
  tested.forEach((t, k) => {
    const r = results[t.index];
    r.pAdjusted = round(adjusted[k], 4);
    if (adjusted[k] < ALPHA && Math.abs(r.rho!) >= MIN_RHO) r.state = 'found';
  });
  return results;
}
