/** Returns, drawdowns, volatility and benchmark-relative statistics on daily price series. */
import { correlation, mean, percentileRank, quantile, regress, std, variance } from './stats.js';

export interface Bar { date: string; open: number; high: number; low: number; close: number; volume: number }
export interface Point { date: string; value: number }

export const TRADING_DAYS = 252;

/** Simple returns over the complete path; an undefined interval makes that path unavailable. */
export function simpleReturns(prices: readonly number[]) {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const a = prices[i - 1], b = prices[i];
    // A terminal zero is a total loss, not a missing quote. A non-positive
    // denominator cannot define the next investment percentage return.
    if (!(a > 0) || b < 0 || !Number.isFinite(a) || !Number.isFinite(b)) return [];
    const value = b / a - 1;
    if (!Number.isFinite(value)) return [];
    out.push(value);
  }
  return out;
}

export function logReturns(prices: readonly number[]) {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const a = prices[i - 1], b = prices[i];
    if (!(a > 0) || !(b > 0) || !Number.isFinite(a) || !Number.isFinite(b)) return [];
    const change = (b - a) / a;
    out.push(Number.isFinite(change) && change > -1 ? Math.log1p(change) : Math.log(b) - Math.log(a));
  }
  return out;
}

/** Returns aligned by date: only dates present in both series (and their previous common date) are used. */
export function alignedReturns(a: readonly Point[], b: readonly Point[]) {
  const mb = new Map(b.map((p) => [p.date, p.value]));
  const common = a.filter((p) => mb.has(p.date));
  const ra: number[] = [], rb: number[] = [], dates: string[] = [];
  if (common.length < 2) return { a: ra, b: rb, dates };
  // A non-common observation still belongs to the price path. Ignoring a
  // zero there would silently join returns across a total loss.
  const first = common[0].date, last = common[common.length - 1].date;
  const invalid = (p: Point) => p.date >= first && p.date <= last && (!Number.isFinite(p.value) || (p.date === last ? p.value < 0 : p.value <= 0));
  if (a.some(invalid) || b.some(invalid)) return { a: ra, b: rb, dates };
  for (let i = 1; i < common.length; i++) {
    const av = common[i - 1].value, bv = mb.get(common[i - 1].date)!;
    const ar = common[i].value / av - 1, br = mb.get(common[i].date)! / bv - 1;
    if (!(av > 0) || !(bv > 0) || common[i].value < 0 || mb.get(common[i].date)! < 0 || ![av, bv, ar, br].every(Number.isFinite)) return { a: [], b: [], dates: [] };
    ra.push(ar); rb.push(br);
    dates.push(common[i].date);
  }
  return { a: ra, b: rb, dates };
}

export function totalReturn(prices: readonly number[]) {
  if (prices.length < 2 || prices.some((value, index) => !Number.isFinite(value) || (index === prices.length - 1 ? value < 0 : value <= 0))) return NaN;
  const value = prices[prices.length - 1] / prices[0] - 1;
  return Number.isFinite(value) ? value : NaN;
}

/** Compound annual growth rate from first and last value over a span in calendar days. */
export function cagr(first: number, last: number, days: number) {
  if (!(first > 0) || last < 0 || !(days > 0) || ![first, last, days].every(Number.isFinite)) return NaN;
  if (last === 0) return -1;
  return (last / first) ** (365.25 / days) - 1;
}

export const daysBetween = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

/** Last pre-year observation, using the same five-day boundary tolerance as other horizons. */
export function yearStartObservation<T extends { date: string }>(series: readonly T[], lastDate: string): T | undefined {
  const boundary = `${lastDate.slice(0, 4)}-01-01`;
  const start = [...series].reverse().find((point) => point.date < boundary);
  return start && daysBetween(start.date, boundary) <= 5 ? start : undefined;
}

export function annualizedVol(returns: readonly number[], periods = TRADING_DAYS) {
  return std(returns) * Math.sqrt(periods);
}

/** Returns over standard horizons, measured from the last date back to the closest earlier date. */
export function horizonReturns(series: readonly Point[], horizons: Record<string, number> = { '1M': 30, '3M': 91, '6M': 182, '1Y': 365, '3Y': 1095, '5Y': 1826 }) {
  const out: Record<string, { return: number; from: string; annualized: number | null } | null> = {};
  if (series.length < 2) return out;
  const last = series[series.length - 1];
  const startFor = (target: string) => {
    let pick: Point | null = null;
    for (const p of series) { if (p.date <= target) pick = p; else break; }
    return pick;
  };
  // A zero or negative intermediate close cannot be the denominator of the
  // next percentage return. Do not bridge across it to a later observation.
  const continuousFrom = (start: Point) => series.every((point, index) => point.date < start.date || index === series.length - 1 || (Number.isFinite(point.value) && point.value > 0));
  for (const [label, days] of Object.entries(horizons)) {
    const target = new Date(Date.parse(`${last.date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
    const start = startFor(target);
    // Only report a horizon the history actually covers (allow 5 days slack for weekends/holidays).
    if (!start || daysBetween(start.date, target) > 5 || start.value <= 0 || !continuousFrom(start) || last.value < 0) { out[label] = null; continue; }
    const r = last.value / start.value - 1;
    out[label] = Number.isFinite(r) ? { return: r, from: start.date, annualized: days > 365 ? cagr(start.value, last.value, daysBetween(start.date, last.date)) : null } : null;
  }
  const ys = yearStartObservation(series, last.date);
  const ytdReturn = ys && ys.value > 0 && last.value >= 0 && continuousFrom(ys) ? last.value / ys.value - 1 : NaN;
  out.YTD = ys && Number.isFinite(ytdReturn) ? { return: ytdReturn, from: ys.date, annualized: null } : null;
  return out;
}

export interface Drawdown { depth: number; peakDate: string; troughDate: string; recoveryDate: string | null; days: number }

/** Drawdown series (value / running max − 1) and the deepest distinct episodes. */
export function drawdowns(series: readonly Point[], top = 5) {
  const unavailable = { series: [] as Point[], max: null as Drawdown | null, episodes: [] as Drawdown[], current: NaN };
  if (!series.length || !(series[0].value > 0) || series.some((point, index) => !Number.isFinite(point.value) || (index === series.length - 1 ? point.value < 0 : point.value <= 0))) return unavailable;
  const dd: Point[] = [];
  const episodes: Drawdown[] = [];
  let peak = -Infinity, peakDate = '';
  let cur: Drawdown | null = null;
  for (const p of series) {
    if (p.value >= peak) {
      if (cur) { cur.recoveryDate = p.date; cur.days = daysBetween(cur.peakDate, p.date); episodes.push(cur); cur = null; }
      peak = p.value; peakDate = p.date;
      dd.push({ date: p.date, value: 0 });
      continue;
    }
    const depth = p.value / peak - 1;
    if (!Number.isFinite(depth)) return unavailable;
    dd.push({ date: p.date, value: depth });
    if (!cur) cur = { depth, peakDate, troughDate: p.date, recoveryDate: null, days: 0 };
    if (depth < cur.depth) { cur.depth = depth; cur.troughDate = p.date; }
  }
  if (cur) { cur.days = series.length ? daysBetween(cur.peakDate, series[series.length - 1].date) : 0; episodes.push(cur); }
  episodes.sort((a, b) => a.depth - b.depth);
  const max = episodes[0] ?? null;
  return { series: dd, max, episodes: episodes.slice(0, top), current: dd.length ? dd[dd.length - 1].value : NaN };
}

export function maxDrawdown(values: readonly number[]) {
  if (!values.length || !(values[0] > 0)) return NaN;
  let peak = values[0], m = 0;
  for (const value of values) {
    // A negative value is invalid input (a drawdown deeper than -100% does not exist); a zero is a total loss.
    if (!Number.isFinite(value) || value < 0) return NaN;
    peak = Math.max(peak, value);
    const depth = value / peak - 1;
    if (!Number.isFinite(depth)) return NaN;
    m = Math.min(m, depth);
  }
  return m;
}

/** Sharpe on daily returns with an annual risk-free rate. */
export function sharpe(returns: readonly number[], rfAnnual = 0, periods = TRADING_DAYS) {
  const rf = (1 + rfAnnual) ** (1 / periods) - 1;
  const ex = returns.map((r) => r - rf);
  const s = std(ex);
  return s ? (mean(ex) / s) * Math.sqrt(periods) : NaN;
}

/** Sortino with downside deviation around the target (root mean square of shortfalls over all periods). */
export function sortino(returns: readonly number[], rfAnnual = 0, periods = TRADING_DAYS) {
  const rf = (1 + rfAnnual) ** (1 / periods) - 1;
  if (!returns.length) return NaN;
  const ex = returns.map((r) => r - rf);
  const dd = Math.sqrt(ex.reduce((s, r) => s + Math.min(0, r) ** 2, 0) / ex.length);
  return dd ? (mean(ex) / dd) * Math.sqrt(periods) : NaN;
}

export function calmar(values: readonly number[], days: number) {
  const md = maxDrawdown(values);
  const g = cagr(values[0], values[values.length - 1], days);
  return md < 0 ? g / -md : NaN;
}

/** Beta, alpha (annualized), correlation, tracking error and information ratio versus a benchmark. */
export function relativeStats(asset: readonly number[], bench: readonly number[], periods = TRADING_DAYS) {
  const n = Math.min(asset.length, bench.length);
  const a = asset.slice(0, n), b = bench.slice(0, n);
  const { alpha, beta, r2 } = regress(b, a);
  const active = a.map((r, i) => r - b[i]);
  const te = std(active) * Math.sqrt(periods);
  const upDays = b.map((r, i) => [r, a[i]] as const).filter(([r]) => r > 0);
  const downDays = b.map((r, i) => [r, a[i]] as const).filter(([r]) => r < 0);
  const capture = (xs: readonly (readonly [number, number])[]) => {
    const mb = mean(xs.map((x) => x[0]));
    return xs.length && mb ? mean(xs.map((x) => x[1])) / mb : NaN;
  };
  return {
    beta, alphaAnnual: alpha * periods, r2, correlation: correlation(a, b), trackingError: te,
    informationRatio: te ? (mean(active) * periods) / te : NaN, upCapture: capture(upDays), downCapture: capture(downDays), observations: n,
  };
}

/** Rolling beta and correlation of `a` on `b` (aligned daily returns) over a moving window. */
export function rollingBeta(a: readonly number[], b: readonly number[], window = 63) {
  const out: { beta: number; corr: number }[] = [];
  for (let i = window; i <= Math.min(a.length, b.length); i++) {
    const x = b.slice(i - window, i), y = a.slice(i - window, i);
    const { beta } = regress(x, y);
    out.push({ beta, corr: correlation(x, y) });
  }
  return out;
}

/** Rolling standard deviation (annualized) with the given window. */
export function rollingVol(returns: readonly number[], window = 21, periods = TRADING_DAYS) {
  const out: number[] = [];
  for (let i = window; i <= returns.length; i++) out.push(std(returns.slice(i - window, i)) * Math.sqrt(periods));
  return out;
}

/** Where today's 21-day volatility sits in its own history: low / normal / high / extreme. */
export function volRegime(returns: readonly number[], window = 21, periods = TRADING_DAYS) {
  const rv = rollingVol(returns, window, periods);
  if (rv.length < 60) return null;
  const current = rv[rv.length - 1];
  const pct = percentileRank(rv, current);
  const label = pct < 0.2 ? 'low' : pct < 0.7 ? 'normal' : pct < 0.95 ? 'high' : 'extreme';
  return { current, percentile: pct, median: quantile(rv, 0.5), p90: quantile(rv, 0.9), label };
}

/** Skewness and excess kurtosis (sample, bias-adjusted). */
export function moments(xs: readonly number[]) {
  const n = xs.length;
  if (n < 4) return { skew: NaN, kurtosis: NaN };
  const m = mean(xs), s2 = variance(xs), s = Math.sqrt(s2);
  let m3 = 0, m4 = 0;
  for (const x of xs) { m3 += ((x - m) / s) ** 3; m4 += ((x - m) / s) ** 4; }
  const skew = (n / ((n - 1) * (n - 2))) * m3;
  const kurtosis = ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * m4 - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3));
  return { skew, kurtosis };
}

/**
 * Detect probable unadjusted splits: overnight moves close to a common split ratio (2:1, 3:1, 3:2, 4:1, 5:1, 10:1, reverse splits)
 * with no matching move in the benchmark. Returns candidate dates and ratios; callers decide whether to adjust.
 */
export function detectSplits(bars: readonly { date: string; close: number }[]) {
  const ratios = [2, 3, 1.5, 4, 5, 10, 20, 1 / 2, 1 / 3, 1 / 5, 1 / 10, 1 / 20];
  const found: { date: string; ratio: number }[] = [];
  for (let i = 1; i < bars.length; i++) {
    const a = bars[i - 1].close, b = bars[i].close;
    if (!(a > 0 && b > 0)) continue;
    const move = a / b;
    for (const r of ratios) if (Math.abs(move / r - 1) < 0.04 && Math.abs(move - 1) > 0.3) { found.push({ date: bars[i].date, ratio: r }); break; }
  }
  return found;
}

/** Back-adjust prices before each split date by the split ratio. */
export function adjustForSplits<T extends { date: string; open: number; high: number; low: number; close: number; volume: number }>(bars: readonly T[], splits: readonly { date: string; ratio: number }[]): T[] {
  return bars.map((b) => {
    let f = 1;
    for (const s of splits) if (b.date < s.date) f *= s.ratio;
    return f === 1 ? b : { ...b, open: b.open / f, high: b.high / f, low: b.low / f, close: b.close / f, volume: b.volume * f };
  });
}

