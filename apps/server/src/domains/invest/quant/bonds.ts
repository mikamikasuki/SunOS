/** Fixed-rate bond math: price, yield, duration, convexity, DV01 and shock estimates. */

export interface Bond { face: number; couponRate: number; years: number; frequency?: number }

/** Remaining coupon dates counted backwards from the exact maturity; prices are dirty (no accrued-interest input). */
function cashflows(b: Bond) {
  const frequency = b.frequency ?? 2;
  if (!(b.years > 0)) return [{ time: 0, amount: b.face }];
  const periods = b.years * frequency;
  const nearest = Math.round(periods);
  const count = Math.abs(periods - nearest) < 1e-10 ? nearest : Math.ceil(periods);
  return Array.from({ length: count }, (_, i) => ({ time: b.years - (count - i - 1) / frequency, amount: b.face * b.couponRate / frequency + (i === count - 1 ? b.face : 0) }));
}

/** Price from yield to maturity (annual decimal), preserving fractional remaining coupon periods. */
export function bondPrice(b: Bond, ytm: number) {
  const f = b.frequency ?? 2;
  if (!Number.isFinite(ytm) || 1 + ytm / f <= 0) throw new Error('收益率不能用于这组付息周期');
  return cashflows(b).reduce((price, cf) => price + cf.amount / (1 + ytm / f) ** (cf.time * f), 0);
}

export function bondYield(b: Bond, price: number) {
  const frequency = b.frequency ?? 2;
  if (![price, b.face, b.years, frequency].every((value) => Number.isFinite(value) && value > 0) || !Number.isFinite(b.couponRate) || b.couponRate < 0) return NaN;
  const flows = cashflows(b).filter((flow) => flow.amount > 0);
  const target = Math.log(price);
  // Solve in log discount-factor space: it spans the full valid yield domain y > -frequency.
  const logPrice = (x: number) => {
    const terms = flows.map((flow) => Math.log(flow.amount) - x * flow.time * frequency);
    const largest = Math.max(...terms);
    if (!Number.isFinite(largest)) return largest;
    return largest + Math.log(terms.reduce((sum, term) => sum + Math.exp(term - largest), 0));
  };
  let lo = -1, hi = 1;
  while (logPrice(lo) < target && Number.isFinite(lo)) lo *= 2;
  while (logPrice(hi) > target && Number.isFinite(hi)) hi *= 2;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return NaN;
  for (let i = 0; i < 200; i++) {
    const middle = lo / 2 + hi / 2;
    const value = logPrice(middle);
    if (Math.abs(value - target) < 1e-12 || middle === lo || middle === hi) { lo = hi = middle; break; }
    if (value > target) lo = middle; else hi = middle;
  }
  const result = frequency * Math.expm1(lo / 2 + hi / 2);
  return Number.isFinite(result) && 1 + result / frequency > 0 ? result : NaN;
}

/** Macaulay and modified duration (years), convexity (years²) and DV01 (price change per 1bp). */
export function bondRisk(b: Bond, ytm: number) {
  const f = b.frequency ?? 2, y = ytm / f;
  const p = bondPrice(b, ytm);
  let mac = 0, conv = 0;
  for (const cf of cashflows(b)) {
    const periods = cf.time * f;
    const pv = cf.amount / (1 + y) ** periods;
    mac += cf.time * pv;
    conv += pv * periods * (periods + 1);
  }
  mac /= p;
  const modified = mac / (1 + y);
  const convexity = conv / (p * (1 + y) ** 2 * f * f);
  return { price: p, macaulay: mac, modified, convexity, dv01: (modified * p) / 10_000 };
}

/** Approximate percentage price change for a yield shock (decimal, e.g. 0.01 = +100bp). */
export function shockEstimate(modified: number, convexity: number, dy: number) {
  return -modified * dy + 0.5 * convexity * dy * dy;
}

/** Price change of a bond fund from its effective duration alone (no convexity data). */
export const durationShock = (duration: number, dy: number) => -duration * dy;
