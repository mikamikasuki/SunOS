/** Discounted cash flow, reverse DCF, sensitivity grids, multiples and cost of capital. */
import { mean, median, percentileRank, quantile, solve, std } from './stats.js';

export interface DcfInput {
  /** Base-year free cash flow to the firm. */
  fcf0: number;
  /** Growth per projection year (length = projection years), or a single rate repeated. */
  growth: number[] | number;
  years?: number;
  wacc: number;
  /** Perpetual growth after the projection; ignored when exitMultiple is set. */
  terminalGrowth?: number;
  /** Exit multiple applied to the final year's FCF. */
  exitMultiple?: number;
  netDebt: number;
  shares: number;
  /** Mid-year convention discounts each year's cash flow by t − 0.5. */
  midYear?: boolean;
}

export function dcf(p: DcfInput) {
  const years = Array.isArray(p.growth) ? p.growth.length : p.years ?? 5;
  const g = Array.isArray(p.growth) ? p.growth : new Array(years).fill(p.growth);
  if (!Number.isFinite(p.shares) || !(p.shares > 0)) throw new Error('股本必须为有限正数');
  if (!(years >= 1)) throw new Error('预测期至少 1 年');
  if (p.exitMultiple === undefined && !(p.wacc > (p.terminalGrowth ?? 0))) throw new Error('折现率必须高于永续增长率');
  const flows: { year: number; fcf: number; discount: number; pv: number }[] = [];
  let f = p.fcf0;
  for (let t = 1; t <= years; t++) {
    f *= 1 + g[t - 1];
    const discount = 1 / (1 + p.wacc) ** (p.midYear ? t - 0.5 : t);
    flows.push({ year: t, fcf: f, discount, pv: f * discount });
  }
  const last = flows[flows.length - 1];
  const tv = p.exitMultiple !== undefined ? last.fcf * p.exitMultiple : (last.fcf * (1 + (p.terminalGrowth ?? 0))) / (p.wacc - (p.terminalGrowth ?? 0));
  const tvPv = tv / (1 + p.wacc) ** years;
  const ev = flows.reduce((s, x) => s + x.pv, 0) + tvPv;
  const equity = ev - p.netDebt;
  return { flows, terminalValue: tv, terminalPv: tvPv, enterpriseValue: ev, equityValue: equity, perShare: equity / p.shares, terminalShare: ev ? tvPv / ev : NaN };
}

/** Value per share across a grid of discount rates × terminal growth rates. */
export function dcfGrid(p: DcfInput, waccs: number[], growths: number[]) {
  return waccs.map((w) => ({ wacc: w, row: growths.map((tg) => ({ terminalGrowth: tg, perShare: w > tg ? dcf({ ...p, wacc: w, terminalGrowth: tg, exitMultiple: undefined }).perShare : NaN })) }));
}

/** Reverse DCF: the constant growth rate over the projection that makes the DCF equal the market price. */
export function reverseDcf(p: Omit<DcfInput, 'growth'> & { price: number; years?: number }) {
  const years = p.years ?? 10;
  const f = (g: number) => dcf({ ...p, growth: g, years }).perShare - p.price;
  const g = solve(f, -0.5, 1.5, 1e-9);
  return { impliedGrowth: g, years, solvable: Number.isFinite(g) };
}

/** CAPM cost of equity and WACC. Tax shield applies to debt. */
export function costOfCapital(p: { riskFree: number; beta: number; equityPremium: number; equityValue: number; debtValue: number; costOfDebt: number; taxRate: number }) {
  const ke = p.riskFree + p.beta * p.equityPremium;
  const v = p.equityValue + p.debtValue;
  const wacc = v > 0 ? (p.equityValue / v) * ke + (p.debtValue / v) * p.costOfDebt * (1 - p.taxRate) : NaN;
  return { costOfEquity: ke, wacc, equityWeight: v ? p.equityValue / v : NaN };
}

/** Where today's multiple sits in its own history: percentile, z-score, median and quartiles. */
export function multipleVsHistory(current: number, history: readonly number[]) {
  const h = history.filter((x) => Number.isFinite(x) && x > 0);
  if (h.length < 4 || !Number.isFinite(current)) return null;
  const s = std(h);
  return { current, median: median(h), p25: quantile(h, 0.25), p75: quantile(h, 0.75), percentile: percentileRank(h, current), z: s ? (current - mean(h)) / s : NaN, observations: h.length };
}

/** Multiple versus peers: median, premium/discount to median, and rank. */
export function multipleVsPeers(current: number, peers: readonly { symbol: string; value: number }[]) {
  const v = peers.filter((p) => Number.isFinite(p.value) && p.value > 0);
  if (!v.length || !Number.isFinite(current)) return null;
  const med = median(v.map((p) => p.value));
  return { current, peerMedian: med, premium: current / med - 1, rank: v.filter((p) => p.value < current).length + 1, of: v.length + 1 };
}

/** Earnings-power style checks: price implied by a multiple and a value at a target multiple (method shown with the number). */
export function priceAtMultiple(metricPerShare: number, multiple: number) {
  return { price: metricPerShare * multiple, method: `${multiple}× 每股指标` };
}

/** Gordon growth dividend discount model. */
export function ddm(dividend: number, costOfEquity: number, growth: number) {
  if (!(costOfEquity > growth)) return NaN;
  return (dividend * (1 + growth)) / (costOfEquity - growth);
}
