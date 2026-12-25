/** Technical indicators. Arrays align with the input; warm-up positions are NaN. Definitions follow TA-Lib. */
import type { Bar } from './returns.js';
import { mean, std } from './stats.js';

const nan = (n: number) => new Array<number>(n).fill(NaN);

export function sma(xs: readonly number[], n: number) {
  const out = nan(xs.length);
  let s = 0;
  for (let i = 0; i < xs.length; i++) {
    s += xs[i];
    if (i >= n) s -= xs[i - n];
    if (i >= n - 1) out[i] = s / n;
  }
  return out;
}

/** EMA seeded with the SMA of the first n values (TA-Lib convention). */
export function ema(xs: readonly number[], n: number) {
  const out = nan(xs.length);
  if (xs.length < n) return out;
  const k = 2 / (n + 1);
  let e = mean(xs.slice(0, n));
  out[n - 1] = e;
  for (let i = n; i < xs.length; i++) { e = xs[i] * k + e * (1 - k); out[i] = e; }
  return out;
}

/** Wilder's RSI. */
export function rsi(closes: readonly number[], n = 14) {
  const out = nan(closes.length);
  if (closes.length <= n) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) { const d = closes[i] - closes[i - 1]; if (d > 0) gain += d; else loss -= d; }
  gain /= n; loss /= n;
  out[n] = gain === 0 && loss === 0 ? 50 : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (n - 1) + Math.max(0, d)) / n;
    loss = (loss * (n - 1) + Math.max(0, -d)) / n;
    out[i] = gain === 0 && loss === 0 ? 50 : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

export function macd(closes: readonly number[], fast = 12, slow = 26, signal = 9) {
  const ef = ema(closes, fast), es = ema(closes, slow);
  const line = closes.map((_, i) => ef[i] - es[i]);
  const start = line.findIndex((x) => Number.isFinite(x));
  const sig = nan(closes.length);
  if (start >= 0) {
    const s = ema(line.slice(start), signal);
    for (let i = 0; i < s.length; i++) sig[start + i] = s[i];
  }
  return { macd: line, signal: sig, histogram: line.map((x, i) => x - sig[i]) };
}

export function bollinger(closes: readonly number[], n = 20, k = 2) {
  const mid = sma(closes, n);
  const upper = nan(closes.length), lower = nan(closes.length), pctB = nan(closes.length), width = nan(closes.length);
  for (let i = n - 1; i < closes.length; i++) {
    // TA-Lib uses the population standard deviation for bands.
    const w = closes.slice(i - n + 1, i + 1);
    const sd = Math.sqrt(w.reduce((s, x) => s + (x - mid[i]) ** 2, 0) / n);
    upper[i] = mid[i] + k * sd; lower[i] = mid[i] - k * sd;
    pctB[i] = upper[i] === lower[i] ? NaN : (closes[i] - lower[i]) / (upper[i] - lower[i]);
    width[i] = mid[i] > 0 ? (upper[i] - lower[i]) / mid[i] : NaN;
  }
  return { mid, upper, lower, pctB, width };
}

export function trueRange(bars: readonly Bar[]) {
  return bars.map((b, i) => (i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close))));
}

/** Wilder's ATR. */
export function atr(bars: readonly Bar[], n = 14) {
  const tr = trueRange(bars);
  const out = nan(bars.length);
  if (bars.length <= n) return out;
  let a = mean(tr.slice(1, n + 1));
  out[n] = a;
  for (let i = n + 1; i < bars.length; i++) { a = (a * (n - 1) + tr[i]) / n; out[i] = a; }
  return out;
}

export function obv(bars: readonly Bar[]) {
  const out: number[] = [];
  let v = 0;
  bars.forEach((b, i) => {
    if (i > 0) v += b.close > bars[i - 1].close ? b.volume : b.close < bars[i - 1].close ? -b.volume : 0;
    out.push(v);
  });
  return out;
}

/** Stochastic %K (raw) and %D (SMA of %K). */
export function stochastic(bars: readonly Bar[], n = 14, d = 3) {
  const k = nan(bars.length);
  for (let i = n - 1; i < bars.length; i++) {
    const w = bars.slice(i - n + 1, i + 1);
    const hi = Math.max(...w.map((b) => b.high)), lo = Math.min(...w.map((b) => b.low));
    k[i] = hi === lo ? 50 : (100 * (bars[i].close - lo)) / (hi - lo);
  }
  const first = n - 1;
  const ds = nan(bars.length);
  const sm = sma(k.slice(first), d);
  sm.forEach((x, i) => { ds[first + i] = x; });
  return { k, d: ds };
}

/** Average directional index (Wilder). */
export function adx(bars: readonly Bar[], n = 14) {
  const len = bars.length;
  const out = nan(len);
  if (len < 2 * n + 1) return out;
  const tr = trueRange(bars);
  const pdm: number[] = [0], ndm: number[] = [0];
  for (let i = 1; i < len; i++) {
    const up = bars[i].high - bars[i - 1].high, dn = bars[i - 1].low - bars[i].low;
    pdm.push(up > dn && up > 0 ? up : 0);
    ndm.push(dn > up && dn > 0 ? dn : 0);
  }
  let str = 0, sp = 0, sn = 0;
  for (let i = 1; i <= n; i++) { str += tr[i]; sp += pdm[i]; sn += ndm[i]; }
  const dx: number[] = [];
  for (let i = n; i < len; i++) {
    if (i > n) { str = str - str / n + tr[i]; sp = sp - sp / n + pdm[i]; sn = sn - sn / n + ndm[i]; }
    const pdi = str ? (100 * sp) / str : 0, ndi = str ? (100 * sn) / str : 0;
    dx.push(pdi + ndi ? (100 * Math.abs(pdi - ndi)) / (pdi + ndi) : 0);
  }
  let a = mean(dx.slice(0, n));
  out[2 * n - 1] = a;
  for (let i = n; i < dx.length; i++) { a = (a * (n - 1) + dx[i]) / n; out[n + i] = a; }
  return out;
}

export interface Zone { low: number; high: number; mid: number; touches: number; kind: 'support' | 'resistance'; lastTouch: string }

/**
 * Support and resistance zones: cluster swing highs/lows (local extrema over ±k bars) within a band of
 * `tol` × ATR, keep clusters with at least two touches, rank by touches and recency.
 */
export function supportResistance(bars: readonly Bar[], k = 5, tol = 0.6, maxZones = 6): Zone[] {
  if (bars.length < 2 * k + 20) return [];
  const a = atr(bars, 14);
  const last = bars[bars.length - 1].close;
  const band = (Number.isFinite(a[a.length - 1]) ? a[a.length - 1] : last * 0.02) * tol;
  const pivots: { price: number; date: string }[] = [];
  for (let i = k; i < bars.length - k; i++) {
    const w = bars.slice(i - k, i + k + 1);
    if (bars[i].high === Math.max(...w.map((b) => b.high)) && w.some((b) => b.high < bars[i].high) && bars[i - 1].high !== bars[i].high) pivots.push({ price: bars[i].high, date: bars[i].date });
    if (bars[i].low === Math.min(...w.map((b) => b.low)) && w.some((b) => b.low > bars[i].low) && bars[i - 1].low !== bars[i].low) pivots.push({ price: bars[i].low, date: bars[i].date });
  }
  pivots.sort((x, y) => x.price - y.price);
  const clusters: { prices: number[]; dates: string[] }[] = [];
  for (const p of pivots) {
    const c = clusters[clusters.length - 1];
    if (c && p.price - c.prices[0] <= 2 * band) { c.prices.push(p.price); c.dates.push(p.date); }
    else clusters.push({ prices: [p.price], dates: [p.date] });
  }
  return clusters
    .filter((c) => new Set(c.dates).size >= 2)
    .map((c) => {
      const lo = Math.min(...c.prices), hi = Math.max(...c.prices), mid = mean(c.prices);
      return { low: lo, high: hi, mid, touches: new Set(c.dates).size, kind: (mid < last ? 'support' : 'resistance') as Zone['kind'], lastTouch: [...c.dates].sort().at(-1)! };
    })
    .sort((x, y) => y.touches - x.touches || y.lastTouch.localeCompare(x.lastTouch))
    .slice(0, maxZones)
    .sort((x, y) => x.mid - y.mid);
}

/** Trend regime from price versus the 50/200-day averages and the 200-day slope over 20 days. */
export function trendRegime(closes: readonly number[]) {
  if (closes.length < 220) return null;
  const s50 = sma(closes, 50), s200 = sma(closes, 200);
  const i = closes.length - 1;
  const slope = s200[i - 20] > 0 && s200[i] >= 0 ? s200[i] / s200[i - 20] - 1 : NaN;
  const price = closes[i];
  const above200 = price > s200[i], golden = s50[i] > s200[i];
  const label = !Number.isFinite(slope) ? null : above200 && golden && slope > 0 ? 'uptrend' : !above200 && !golden && slope < 0 ? 'downtrend' : 'range';
  // Most recent 50/200 cross.
  let cross: { index: number; kind: 'golden' | 'death' } | null = null;
  for (let j = i; j >= 200; j--) {
    const now = s50[j] > s200[j], prev = s50[j - 1] > s200[j - 1];
    if (now !== prev) { cross = { index: j, kind: now ? 'golden' : 'death' }; break; }
  }
  return { label, price, sma50: s50[i], sma200: s200[i], slope200: slope, distance200: s200[i] > 0 && price >= 0 ? price / s200[i] - 1 : NaN, cross } as const;
}

export function zscore(xs: readonly number[], n = 20) {
  const out = nan(xs.length);
  for (let i = n - 1; i < xs.length; i++) { const w = xs.slice(i - n + 1, i + 1); const s = std(w); out[i] = s ? (xs[i] - mean(w)) / s : NaN; }
  return out;
}
