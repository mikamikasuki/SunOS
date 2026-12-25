/**
 * Option pricing and analytics. Black-Scholes-Merton with continuous dividend yield, Black-76 for futures,
 * Cox-Ross-Rubinstein binomial trees for American exercise, implied-volatility solving, chain analytics and
 * a multi-leg strategy engine. Formulas follow Hull (Options, Futures and Other Derivatives) and Haug
 * (The Complete Guide to Option Pricing Formulas). Time is in years; rates and vols are decimals.
 */
import { normCdf as N, normInv, normPdf as n, percentileRank, solve } from './stats.js';

export type OptionType = 'call' | 'put';
export interface BsInput { type: OptionType; S: number; K: number; T: number; r: number; sigma: number; q?: number }

export interface Greeks {
  price: number; delta: number; gamma: number; vega: number; theta: number; rho: number;
  vanna: number; volga: number; charm: number; speed: number; zomma: number; color: number;
  d1: number; d2: number; probItm: number;
}

const intrinsic = (type: OptionType, S: number, K: number) => (type === 'call' ? Math.max(0, S - K) : Math.max(0, K - S));

/**
 * Price and Greeks. Units: vega and volga per 1.00 of volatility (divide by 100 for per vol point),
 * theta per year (divide by 365 for per calendar day), rho per 1.00 of rate, charm per year.
 */
export function bsm({ type, S, K, T, r, sigma, q = 0 }: BsInput): Greeks {
  if (!(S > 0) || !(K > 0)) throw new Error('标的价格和行权价必须为正');
  if (T <= 0 || sigma <= 0) {
    // Expired (or zero vol): value is the discounted intrinsic on the forward.
    const fwd = T > 0 ? S * Math.exp((r - q) * T) : S;
    const df = T > 0 ? Math.exp(-r * T) : 1;
    const v = df * intrinsic(type, fwd, K);
    const itm = type === 'call' ? fwd > K : fwd < K;
    const kink = fwd === K;
    const sign = type === 'call' ? 1 : -1;
    const eq = Math.exp(-q * Math.max(0, T)), er = Math.exp(-r * Math.max(0, T));
    // At the forward strike the deterministic payoff is not differentiable.
    const theta = T > 0 && itm ? sign * (q * S * eq - r * K * er) : 0;
    const rho = T > 0 && itm ? sign * K * T * er : 0;
    const charm = T > 0 && itm ? sign * q * eq : 0;
    return { price: v, delta: kink ? NaN : itm ? sign * eq : 0, gamma: kink ? NaN : 0, vega: kink && T > 0 ? S * eq * n(0) * Math.sqrt(T) : 0, theta: kink ? NaN : theta, rho: kink ? NaN : rho, vanna: kink ? NaN : 0, volga: kink ? NaN : 0, charm: kink ? NaN : charm, speed: kink ? NaN : 0, zomma: kink ? NaN : 0, color: kink ? NaN : 0, d1: NaN, d2: NaN, probItm: kink ? NaN : itm ? 1 : 0 };
  }
  const sq = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r - q + (sigma * sigma) / 2) * T) / (sigma * sq);
  const d2 = d1 - sigma * sq;
  const eq = Math.exp(-q * T), er = Math.exp(-r * T);
  const pdf = n(d1);
  const call = type === 'call';
  const price = call ? S * eq * N(d1) - K * er * N(d2) : K * er * N(-d2) - S * eq * N(-d1);
  const delta = call ? eq * N(d1) : -eq * N(-d1);
  const gamma = (eq * pdf) / (S * sigma * sq);
  const vega = S * eq * pdf * sq;
  const theta = call
    ? (-S * eq * pdf * sigma) / (2 * sq) - r * K * er * N(d2) + q * S * eq * N(d1)
    : (-S * eq * pdf * sigma) / (2 * sq) + r * K * er * N(-d2) - q * S * eq * N(-d1);
  const rho = call ? K * T * er * N(d2) : -K * T * er * N(-d2);
  const vanna = (-eq * pdf * d2) / sigma;
  const volga = (vega * d1 * d2) / sigma;
  const charmCore = (eq * pdf * (2 * (r - q) * T - d2 * sigma * sq)) / (2 * T * sigma * sq);
  // Charm here is −∂Δ/∂T expressed as the change in delta as time passes (per year).
  const charm = call ? q * eq * N(d1) - charmCore : -q * eq * N(-d1) - charmCore;
  const speed = (-gamma / S) * (d1 / (sigma * sq) + 1);
  const zomma = (gamma * (d1 * d2 - 1)) / sigma;
  // Color as the change in gamma as time passes (same convention as theta and charm).
  const color = (eq * pdf / (2 * S * T * sigma * sq)) * (2 * q * T + 1 + ((2 * (r - q) * T - d2 * sigma * sq) / (sigma * sq)) * d1);
  return { price, delta, gamma, vega, theta, rho, vanna, volga, charm, speed, zomma, color, d1, d2, probItm: call ? N(d2) : N(-d2) };
}

/** Black-76 for options on futures/forwards F. */
export function black76(type: OptionType, F: number, K: number, T: number, r: number, sigma: number) {
  if (T <= 0 || sigma <= 0) return Math.exp(-r * Math.max(0, T)) * intrinsic(type, F, K);
  const sq = Math.sqrt(T);
  const d1 = (Math.log(F / K) + (sigma * sigma * T) / 2) / (sigma * sq), d2 = d1 - sigma * sq;
  const df = Math.exp(-r * T);
  return type === 'call' ? df * (F * N(d1) - K * N(d2)) : df * (K * N(-d2) - F * N(-d1));
}

/**
 * Cox-Ross-Rubinstein binomial tree. American or European exercise, continuous dividend yield.
 * Averages N and N+1 steps to damp the odd/even oscillation. Returns price, delta, gamma and theta (per year)
 * read off the tree, and the early-exercise premium over the European value.
 */
export function binomial({ type, S, K, T, r, sigma, q = 0 }: BsInput, american = true, steps = 400) {
  if (T <= 0 || sigma <= 0) {
    const g = bsm({ type, S, K, T, r, sigma, q });
    if (!american || T <= 0) return { price: g.price, delta: g.delta, gamma: g.gamma, theta: g.theta, earlyExercisePremium: 0 };
    // With no diffusion, exercise at time t yields this deterministic payoff
    // discounted to today. Its maximum can also occur between the endpoints.
    const times = [0, T];
    const ratio = r * K / (q * S);
    if (r !== q && ratio > 0 && Number.isFinite(ratio)) {
      const stationary = Math.log(ratio) / (r - q);
      if (stationary > 0 && stationary < T) times.push(stationary);
    }
    const sign = type === 'call' ? 1 : -1;
    const candidates = times.map((time) => ({ time, value: Math.max(0, sign * (S * Math.exp(-q * time) - K * Math.exp(-r * time))) }));
    candidates.sort((a, b) => b.value - a.value);
    const best = candidates[0];
    const tied = best.value > 0 && !(r === 0 && q === 0) && candidates.some((candidate, index) => index > 0 && candidate.value === best.value && candidate.time !== best.time);
    const kink = best.value === 0 && times.some((time) => S * Math.exp(-q * time) === K * Math.exp(-r * time));
    const delta = tied || kink ? NaN : best.value > 0 ? sign * Math.exp(-q * best.time) : 0;
    // An interior optimal exercise time moves with S, so its gamma is not
    // generally zero; leave it unavailable rather than report a false value.
    const interior = best.time > 0 && best.time < T;
    return { price: best.value, delta, gamma: tied || kink || interior ? NaN : 0, theta: tied || kink ? NaN : best.time === T ? g.theta : 0, earlyExercisePremium: Math.max(0, best.value - g.price) };
  }
  const one = (N: number) => {
    const dt = T / N, u = Math.exp(sigma * Math.sqrt(dt)), d = 1 / u;
    const p = (Math.exp((r - q) * dt) - d) / (u - d), disc = Math.exp(-r * dt);
    if (!(p > 0 && p < 1)) throw new Error('二叉树参数无效：步数太少或波动率过低');
    const v = new Float64Array(N + 1);
    for (let i = 0; i <= N; i++) v[i] = intrinsic(type, S * u ** (N - 2 * i), K);
    let at1: number[] = [], at2: number[] = [];
    for (let step = N - 1; step >= 0; step--) {
      for (let i = 0; i <= step; i++) {
        let cont = disc * (p * v[i] + (1 - p) * v[i + 1]);
        if (american) cont = Math.max(cont, intrinsic(type, S * u ** (step - 2 * i), K));
        v[i] = cont;
      }
      if (step === 2) at2 = [v[0], v[1], v[2]];
      if (step === 1) at1 = [v[0], v[1]];
    }
    const delta = (at1[0] - at1[1]) / (S * u - S * d);
    const gUp = (at2[0] - at2[1]) / (S * u * u - S), gDn = (at2[1] - at2[2]) / (S - S * d * d);
    const gamma = (gUp - gDn) / (0.5 * (S * u * u - S * d * d));
    const theta = (at2[1] - v[0]) / (2 * dt);
    return { price: v[0], delta, gamma, theta };
  };
  const a = one(steps), b = one(steps + 1);
  const avg = { price: (a.price + b.price) / 2, delta: (a.delta + b.delta) / 2, gamma: (a.gamma + b.gamma) / 2, theta: (a.theta + b.theta) / 2 };
  const euro = bsm({ type, S, K, T, r, sigma, q }).price;
  return { ...avg, earlyExercisePremium: american ? Math.max(0, avg.price - euro) : 0 };
}

/** No-arbitrage bounds for a European option; a market price outside them has no implied volatility. */
export function priceBounds(type: OptionType, S: number, K: number, T: number, r: number, q = 0) {
  const fS = S * Math.exp(-q * T), fK = K * Math.exp(-r * T);
  return type === 'call' ? { lower: Math.max(0, fS - fK), upper: fS } : { lower: Math.max(0, fK - fS), upper: fK };
}

/** Implied volatility from a market price. European (BSM) by default; American via the binomial tree. Returns NaN when no vol fits. */
export function impliedVol(price: number, input: Omit<BsInput, 'sigma'>, american = false) {
  const { type, S, K, T, r, q = 0 } = input;
  if (!(price > 0) || T <= 0) return NaN;
  const b = priceBounds(type, S, K, T, r, q);
  if (!american && (price < b.lower - 1e-9 || price > b.upper + 1e-9)) return NaN;
  const f = american
    ? (s: number) => binomial({ type, S, K, T, r, q, sigma: s }, true, 150).price - price
    : (s: number) => bsm({ type, S, K, T, r, q, sigma: s }).price - price;
  // Newton from the Brenner-Subrahmanyam guess for European, then fall back to the bracketed solver.
  if (!american) {
    let s = Math.max(0.05, Math.sqrt((2 * Math.PI) / T) * (price / S));
    for (let i = 0; i < 30; i++) {
      const g = bsm({ type, S, K, T, r, q, sigma: s });
      const diff = g.price - price;
      if (Math.abs(diff) < 1e-10) return s;
      if (g.vega < 1e-8) break;
      s -= diff / g.vega;
      if (!(s > 1e-4 && s < 10)) break;
    }
  }
  // The tree needs σ√dt > |r − q|·dt for valid probabilities; start the bracket above that.
  const lo = american ? Math.max(1e-4, Math.abs(r - q) * Math.sqrt(T / 150) * 1.05 + 1e-4) : 1e-4;
  const safe = (s: number) => { try { return f(s); } catch { return NaN; } };
  return solve(safe, lo, 8, 1e-9);
}

/** Put-call parity residual for European options: C − P − (S·e^{−qT} − K·e^{−rT}). */
export function parityGap(call: number, put: number, S: number, K: number, T: number, r: number, q = 0) {
  return call - put - (S * Math.exp(-q * T) - K * Math.exp(-r * T));
}

/** One-standard-deviation move implied by volatility over T years, and the lognormal ±1σ price range. */
export function expectedMove(S: number, sigma: number, T: number) {
  const move = S * sigma * Math.sqrt(T);
  return { move, pct: sigma * Math.sqrt(T), low: S * Math.exp(-sigma * Math.sqrt(T)), high: S * Math.exp(sigma * Math.sqrt(T)) };
}

/** Probability of finishing above/below a level under a lognormal with drift mu (risk-neutral: mu = r − q). */
export function probAbove(S: number, level: number, sigma: number, T: number, mu: number) {
  if (T <= 0 || sigma <= 0) return S * Math.exp(mu * Math.max(0, T)) > level ? 1 : 0;
  return N((Math.log(S / level) + (mu - (sigma * sigma) / 2) * T) / (sigma * Math.sqrt(T)));
}

/** Probability of touching a barrier before T (reflection principle, driftless log price; upper bound for small drift). */
export function probTouch(S: number, barrier: number, sigma: number, T: number, mu = 0) {
  if (S === barrier) return 1;
  if (T <= 0) return 0;
  if (sigma <= 0) return barrier > S ? Number(S * Math.exp(mu * T) >= barrier) : Number(S * Math.exp(mu * T) <= barrier);
  const up = barrier > S;
  const nu = mu - (sigma * sigma) / 2;
  const b = Math.log(barrier / S), s = sigma * Math.sqrt(T);
  // First-passage probability for Brownian motion with drift nu.
  const term1 = N(((up ? -b : b) + (up ? nu : -nu) * T) / s);
  const term2 = Math.exp((2 * nu * b) / (sigma * sigma)) * N(((up ? -b : b) - (up ? nu : -nu) * T) / s);
  return Math.min(1, term1 + term2);
}

// ---------- chain analytics ----------

export interface ChainContract {
  type: OptionType; strike: number; expiry: string; bid?: number | null; ask?: number | null; last?: number | null;
  iv?: number | null; volume?: number | null; openInterest?: number | null; delta?: number | null;
}

export const mid = (c: ChainContract) => (c.bid != null && c.ask != null && c.bid >= 0 && c.ask >= c.bid && c.bid + c.ask > 0 ? (c.bid + c.ask) / 2 : c.last ?? null);

export const yearFrac = (from: string, to: string) => Math.max(0, (Date.parse(`${to}T21:00:00Z`) - Date.parse(`${from}T21:00:00Z`)) / (365 * 86_400_000));

/** Fill IV (from mid, if missing) and Greeks for every contract; flag wide spreads and parity breaks. */
export function enrichChain(chain: readonly ChainContract[], S: number, asOf: string, r: number, q = 0) {
  return chain.map((c) => {
    const T = yearFrac(asOf, c.expiry);
    const m = mid(c);
    const solved = m && T > 0 ? impliedVol(m, { type: c.type, S, K: c.strike, T, r, q }) : NaN;
    const iv = c.iv && c.iv > 0 ? c.iv : Number.isFinite(solved) ? solved : null;
    const g = iv && T > 0 ? bsm({ type: c.type, S, K: c.strike, T, r, q, sigma: iv }) : null;
    const spreadRatio = c.bid != null && c.ask != null && Number.isFinite(c.bid) && Number.isFinite(c.ask) && c.bid >= 0 && c.ask >= c.bid && c.ask + c.bid > 0 ? (c.ask - c.bid) / ((c.ask + c.bid) / 2) : null;
    const spreadPct = spreadRatio === null ? null : spreadRatio * 100;
    return { ...c, T, mid: m, iv, ivSource: c.iv && c.iv > 0 ? 'provider' : iv ? 'solved' : 'missing', greeks: g, spreadRatio, spreadPct, illiquid: (c.bid === 0 && c.ask === 0) || (spreadRatio !== null && spreadRatio > 0.25) || !(c.openInterest && c.openInterest > 0) };
  });
}
export type EnrichedContract = ReturnType<typeof enrichChain>[number];

/** ATM IV per expiry (interpolated at the forward), sorted by time: the term structure. */
export function termStructure(chain: readonly EnrichedContract[], S: number, r: number, q = 0) {
  const byExp = new Map<string, EnrichedContract[]>();
  for (const c of chain) if (c.iv && c.T > 0) byExp.set(c.expiry, [...(byExp.get(c.expiry) ?? []), c]);
  return [...byExp.entries()].map(([expiry, cs]) => {
    const T = cs[0].T, F = S * Math.exp((r - q) * T);
    const pts = cs.map((c) => ({ k: c.strike, iv: c.iv! })).sort((a, b) => a.k - b.k);
    return { expiry, T, days: Math.round(T * 365), atmIv: interpolate(pts, F), contracts: cs.length };
  }).filter((x) => Number.isFinite(x.atmIv)).sort((a, b) => a.T - b.T);
}

function interpolate(pts: { k: number; iv: number }[], x: number) {
  if (!pts.length) return NaN;
  // Average calls and puts at the same strike first.
  const merged = new Map<number, number[]>();
  for (const p of pts) merged.set(p.k, [...(merged.get(p.k) ?? []), p.iv]);
  const s = [...merged.entries()].map(([k, v]) => ({ k, iv: v.reduce((a, b) => a + b, 0) / v.length })).sort((a, b) => a.k - b.k);
  if (x <= s[0].k) return s[0].iv;
  if (x >= s[s.length - 1].k) return s[s.length - 1].iv;
  for (let i = 1; i < s.length; i++) if (s[i].k >= x) { const w = (x - s[i - 1].k) / (s[i].k - s[i - 1].k); return s[i - 1].iv + w * (s[i].iv - s[i - 1].iv); }
  return NaN;
}

/** Skew for one expiry: 25-delta put and call IV, risk reversal and butterfly, plus the smile by moneyness. */
export function skew(chain: readonly EnrichedContract[], expiry: string, S: number) {
  const cs = chain.filter((c) => c.expiry === expiry && c.iv && c.greeks);
  const at = (type: OptionType, target: number) => {
    const pts = cs.filter((c) => c.type === type).map((c) => ({ d: c.greeks!.delta, iv: c.iv! })).sort((a, b) => a.d - b.d);
    for (let i = 1; i < pts.length; i++) if ((pts[i - 1].d - target) * (pts[i].d - target) <= 0) {
      const w = (target - pts[i - 1].d) / (pts[i].d - pts[i - 1].d || 1);
      return pts[i - 1].iv + w * (pts[i].iv - pts[i - 1].iv);
    }
    return NaN;
  };
  const put25 = at('put', -0.25), call25 = at('call', 0.25), atm = (at('call', 0.5) + at('put', -0.5)) / 2;
  const smile = cs.filter((c) => (c.type === 'put' ? c.strike <= S : c.strike >= S)).map((c) => ({ strike: c.strike, moneyness: c.strike / S, iv: c.iv!, type: c.type })).sort((a, b) => a.strike - b.strike);
  return { expiry, put25, call25, atm, riskReversal: call25 - put25, butterfly: (call25 + put25) / 2 - atm, smile };
}

/** IV rank and percentile of the current IV within its own history (e.g. one year of daily ATM IV). */
export function ivRank(current: number, history: readonly number[]) {
  const h = history.filter((x) => Number.isFinite(x) && x > 0);
  if (h.length < 20 || !Number.isFinite(current)) return { rank: NaN, percentile: NaN, min: NaN, max: NaN, observations: h.length };
  const min = Math.min(...h), max = Math.max(...h);
  return { rank: max > min ? (current - min) / (max - min) : NaN, percentile: percentileRank(h, current), min, max, observations: h.length };
}

/** Max pain: the strike at which option holders' total intrinsic value at expiry is smallest (by open interest). */
export function maxPain(chain: readonly ChainContract[], expiry: string) {
  const cs = chain.filter((c) => c.expiry === expiry && (c.openInterest ?? 0) > 0);
  const strikes = [...new Set(cs.map((c) => c.strike))].sort((a, b) => a - b);
  let best = { strike: NaN, payout: Infinity };
  for (const k of strikes) {
    const payout = cs.reduce((s, c) => s + intrinsic(c.type, k, c.strike) * (c.openInterest ?? 0), 0);
    if (payout < best.payout) best = { strike: k, payout };
  }
  return best;
}

export function putCallRatios(chain: readonly ChainContract[]) {
  const t = (type: OptionType, f: 'volume' | 'openInterest') => chain.filter((c) => c.type === type).reduce((s, c) => s + (c[f] ?? 0), 0);
  const cv = t('call', 'volume'), pv = t('put', 'volume'), co = t('call', 'openInterest'), po = t('put', 'openInterest');
  return { volume: cv ? pv / cv : NaN, openInterest: co ? po / co : NaN, callVolume: cv, putVolume: pv, callOi: co, putOi: po };
}

// ---------- strategies ----------

export interface Leg {
  kind: OptionType | 'stock'; side: 1 | -1; qty: number; strike?: number;
  /** Years to expiry at entry (options only). */
  T?: number;
  /** Entry price per share (premium for options, cost for stock). */
  price: number;
  /** Volatility used to value the leg before expiry. */
  iv?: number;
  multiplier?: number;
}

const mult = (l: Leg) => l.multiplier ?? (l.kind === 'stock' ? 1 : 100);

/** P&L of the whole position at underlying price S after `elapsed` years, with an optional parallel vol shift. */
export function strategyValue(legs: readonly Leg[], S: number, elapsed: number, r: number, q = 0, volShift = 0) {
  let pnl = 0;
  for (const l of legs) {
    const m = mult(l) * l.qty * l.side;
    if (l.kind === 'stock') { pnl += m * (S - l.price); continue; }
    const rem = (l.T ?? 0) - elapsed;
    // At zero spot, an unexpired European put is worth the discounted strike;
    // intrinsic value is only the expiry payoff. This matters for calendars.
    const v = rem <= 1e-9 ? intrinsic(l.kind, Math.max(0, S), l.strike!)
      : S <= 0 ? (l.kind === 'put' ? l.strike! * Math.exp(-r * rem) : 0)
      : bsm({ type: l.kind, S, K: l.strike!, T: rem, r, q, sigma: Math.max(0, (l.iv ?? 0.3) + volShift) }).price;
    pnl += m * (v - l.price);
  }
  return pnl;
}

/** Net premium: positive = debit paid, negative = credit received. */
export const netDebit = (legs: readonly Leg[]) => legs.filter((l) => l.kind !== 'stock').reduce((s, l) => s + l.side * l.qty * mult(l) * l.price, 0);

/** Analyse a strategy at the first option expiry: breakevens, max gain/loss (with unbounded detection), POP and expected P&L. */
export function analyzeStrategy(legs: readonly Leg[], S0: number, r: number, q = 0, opts: { sigma?: number; mu?: number } = {}) {
  const options = legs.filter((l) => l.kind !== 'stock');
  const horizon = options.length ? Math.min(...options.map((l) => l.T ?? 0)) : 0;
  const f = (S: number) => strategyValue(legs, S, horizon, r, q);
  const strikes = [...new Set(options.map((l) => l.strike!))].sort((a, b) => a - b);
  const hi = Math.max(S0, ...strikes) * 4;
  // Sample the curve densely, then refine sign changes for breakevens.
  const grid: number[] = [];
  for (let i = 0; i <= 3000; i++) grid.push((hi * i) / 3000);
  for (const k of strikes) grid.push(k);
  grid.sort((a, b) => a - b);
  const vals = grid.map(f);
  const breakevens: number[] = [];
  for (let i = 1; i < grid.length; i++) {
    if (vals[i - 1] === 0 && (i === 1 || vals[i - 2] !== 0)) breakevens.push(grid[i - 1]);
    else if (vals[i - 1] * vals[i] < 0) breakevens.push(solve(f, grid[i - 1], grid[i], 1e-8));
  }
  // Slope beyond the last strike decides whether gain/loss is unbounded on the upside.
  const far = hi * 10;
  const slope = (f(far * 1.01) - f(far)) / (far * 0.01);
  const maxGain = slope > 1e-6 ? Infinity : Math.max(...vals);
  const maxLoss = slope < -1e-6 ? -Infinity : Math.min(...vals);
  const sigma = opts.sigma ?? (options.length ? options.reduce((s, l) => s + (l.iv ?? 0.3), 0) / options.length : 0.3);
  const mu = opts.mu ?? r - q;
  // Integrate over the lognormal terminal distribution (risk-neutral by default).
  let pop = 0, ev = 0, wsum = 0;
  const Tm = horizon;
  for (let z = -8; z <= 8; z += 0.004) {
    const w = Math.exp(-0.5 * z * z);
    const S = S0 * Math.exp((mu - (sigma * sigma) / 2) * Tm + sigma * Math.sqrt(Tm) * z);
    const v = f(S);
    wsum += w; ev += w * v; if (v > 0) pop += w;
  }
  return {
    horizonYears: horizon, netDebit: netDebit(legs), breakevens: breakevens.map((b) => Math.round(b * 1e4) / 1e4),
    maxGain, maxLoss, probProfit: pop / wsum, expectedPnl: ev / wsum, sigmaUsed: sigma, driftUsed: mu,
    payoff: grid.filter((_, i) => i % 15 === 0).map((S) => ({ S, pnl: f(S) })),
  };
}

/** Aggregate position Greeks (share-equivalent delta, dollar delta, gamma, vega per vol point, theta per day). */
export function positionGreeks(legs: readonly Leg[], S: number, elapsed: number, r: number, q = 0) {
  const tot = { delta: 0, dollarDelta: 0, gamma: 0, dollarGamma1pct: 0, vega: 0, theta: 0, rho: 0, vanna: 0, charm: 0 };
  for (const l of legs) {
    const m = mult(l) * l.qty * l.side;
    if (l.kind === 'stock') { tot.delta += m; continue; }
    const rem = (l.T ?? 0) - elapsed;
    if (rem <= 0) {
      // The expiry payoff has no derivative at the strike.
      if (S === l.strike) { tot.delta = NaN; tot.gamma = NaN; }
      else { const itm = l.kind === 'call' ? S > l.strike! : S < l.strike!; tot.delta += itm ? m * (l.kind === 'call' ? 1 : -1) : 0; }
      continue;
    }
    const g = bsm({ type: l.kind, S, K: l.strike!, T: rem, r, q, sigma: l.iv ?? 0.3 });
    tot.delta += m * g.delta; tot.gamma += m * g.gamma; tot.vega += (m * g.vega) / 100; tot.theta += (m * g.theta) / 365; tot.rho += (m * g.rho) / 100;
    tot.vanna += m * g.vanna; tot.charm += (m * g.charm) / 365;
  }
  tot.dollarDelta = tot.delta * S;
  tot.dollarGamma1pct = 0.5 * tot.gamma * (S * 0.01) ** 2;
  return tot;
}

/** P&L grid over price moves × days forward (× optional vol shift). */
export function scenarioGrid(legs: readonly Leg[], S0: number, r: number, q = 0, moves = [-0.3, -0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2, 0.3], days = [0, 7, 30], volShift = 0) {
  return days.map((d) => ({ days: d, row: moves.map((m) => ({ move: m, S: S0 * (1 + m), pnl: strategyValue(legs, S0 * (1 + m), d / 365, r, q, volShift) })) }));
}

/** Common strategy templates built from a chain-free spec (strikes in absolute terms). */
export function buildStrategy(name: string, p: { S: number; T: number; iv: number; r: number; q?: number; width?: number; strikes?: number[]; qty?: number }) {
  const q = p.q ?? 0, qty = p.qty ?? 1;
  const leg = (kind: OptionType, side: 1 | -1, K: number): Leg => ({ kind, side, qty, strike: K, T: p.T, iv: p.iv, price: bsm({ type: kind, S: p.S, K, T: p.T, r: p.r, q, sigma: p.iv }).price });
  const w = p.width ?? Math.max(1, Math.round(p.S * 0.05));
  const atm = Math.round(p.S);
  const k = p.strikes ?? [];
  switch (name) {
    case 'long_call': return [leg('call', 1, k[0] ?? atm)];
    case 'long_put': return [leg('put', 1, k[0] ?? atm)];
    case 'covered_call': return [{ kind: 'stock', side: 1, qty: 100 * qty, price: p.S, multiplier: 1 } as Leg, leg('call', -1, k[0] ?? atm + w)];
    case 'cash_secured_put': return [leg('put', -1, k[0] ?? atm - w)];
    case 'protective_put': return [{ kind: 'stock', side: 1, qty: 100 * qty, price: p.S, multiplier: 1 } as Leg, leg('put', 1, k[0] ?? atm - w)];
    case 'collar': return [{ kind: 'stock', side: 1, qty: 100 * qty, price: p.S, multiplier: 1 } as Leg, leg('put', 1, k[0] ?? atm - w), leg('call', -1, k[1] ?? atm + w)];
    case 'bull_call_spread': return [leg('call', 1, k[0] ?? atm), leg('call', -1, k[1] ?? atm + w)];
    case 'bear_put_spread': return [leg('put', 1, k[0] ?? atm), leg('put', -1, k[1] ?? atm - w)];
    case 'bull_put_spread': return [leg('put', -1, k[0] ?? atm - w), leg('put', 1, k[1] ?? atm - 2 * w)];
    case 'bear_call_spread': return [leg('call', -1, k[0] ?? atm + w), leg('call', 1, k[1] ?? atm + 2 * w)];
    case 'long_straddle': return [leg('call', 1, k[0] ?? atm), leg('put', 1, k[0] ?? atm)];
    case 'short_straddle': return [leg('call', -1, k[0] ?? atm), leg('put', -1, k[0] ?? atm)];
    case 'long_strangle': return [leg('call', 1, k[1] ?? atm + w), leg('put', 1, k[0] ?? atm - w)];
    case 'short_strangle': return [leg('call', -1, k[1] ?? atm + w), leg('put', -1, k[0] ?? atm - w)];
    case 'iron_condor': return [leg('put', 1, k[0] ?? atm - 2 * w), leg('put', -1, k[1] ?? atm - w), leg('call', -1, k[2] ?? atm + w), leg('call', 1, k[3] ?? atm + 2 * w)];
    case 'iron_butterfly': return [leg('put', 1, k[0] ?? atm - w), leg('put', -1, k[1] ?? atm), leg('call', -1, k[1] ?? atm), leg('call', 1, k[2] ?? atm + w)];
    case 'call_butterfly': return [leg('call', 1, k[0] ?? atm - w), { ...leg('call', -1, k[1] ?? atm), qty: 2 * qty }, leg('call', 1, k[2] ?? atm + w)];
    default: throw new Error(`未知策略：${name}`);
  }
}
export const strategyNames: Record<string, string> = {
  long_call: '买入看涨', long_put: '买入看跌', covered_call: '备兑看涨', cash_secured_put: '现金担保卖看跌', protective_put: '保护性看跌', collar: '领口策略',
  bull_call_spread: '牛市看涨价差', bear_put_spread: '熊市看跌价差', bull_put_spread: '牛市看跌价差（收权利金）', bear_call_spread: '熊市看涨价差（收权利金）',
  long_straddle: '买入跨式', short_straddle: '卖出跨式', long_strangle: '买入宽跨式', short_strangle: '卖出宽跨式', iron_condor: '铁鹰', iron_butterfly: '铁蝶', call_butterfly: '看涨蝶式',
};

export { normInv };
