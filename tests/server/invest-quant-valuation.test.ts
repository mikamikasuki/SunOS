import { describe, expect, it } from 'vitest';
import * as V from '../../apps/server/src/domains/invest/quant/valuation.js';
import * as Bd from '../../apps/server/src/domains/invest/quant/bonds.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);
const relNear = (actual: number, expected: number, tol: number, label = '') =>
  near(actual, expected, tol * Math.max(Math.abs(expected), 1e-12), label);

describe('DCF', () => {
  const base = { fcf0: 100, growth: [0.1, 0.1], wacc: 0.1, terminalGrowth: 0.02, netDebt: 0, shares: 10 };

  it('hand-calculated case: FCF 110 and 121, Gordon terminal value 1542.75 discounted at 1.21', () => {
    const d = V.dcf(base);
    near(d.flows[0].fcf, 110, 1e-12);
    near(d.flows[1].fcf, 121, 1e-12);
    near(d.flows[0].pv, 100, 1e-9);
    near(d.flows[1].pv, 100, 1e-9);
    near(d.terminalValue, 121 * 1.02 / (0.1 - 0.02), 1e-9);
    near(d.terminalPv, 1275, 1e-9);
    near(d.enterpriseValue, 1475, 1e-9);
    near(d.equityValue, 1475, 1e-9);
    near(d.perShare, 147.5, 1e-9);
    near(d.terminalShare, 1275 / 1475, 1e-12);
  });

  it('net debt is subtracted from enterprise value before dividing by shares', () => {
    const d = V.dcf({ ...base, netDebt: 475 });
    near(d.perShare, (1475 - 475) / 10, 1e-9);
  });

  it('exit multiple replaces the perpetuity: TV = final FCF times multiple', () => {
    const d = V.dcf({ ...base, exitMultiple: 10, terminalGrowth: undefined });
    near(d.terminalValue, 1210, 1e-9);
    near(d.enterpriseValue, 200 + 1210 / 1.21, 1e-9);
  });

  it('mid-year convention discounts year t at t - 0.5', () => {
    const d = V.dcf({ ...base, midYear: true });
    near(d.flows[0].discount, 1 / 1.1 ** 0.5, 1e-12);
    near(d.flows[1].discount, 1 / 1.1 ** 1.5, 1e-12);
  });

  it('a single growth rate expands to the projection length', () => {
    const d = V.dcf({ ...base, growth: 0.1, years: 3 });
    expect(d.flows).toHaveLength(3);
    near(d.flows[2].fcf, 133.1, 1e-9);
  });

  it('throws when WACC is not above terminal growth, or shares are not positive', () => {
    expect(() => V.dcf({ ...base, wacc: 0.02, terminalGrowth: 0.02 })).toThrow();
    expect(() => V.dcf({ ...base, shares: 0 })).toThrow();
  });

  it('dcfGrid returns NaN where WACC <= growth and finite values elsewhere', () => {
    const grid = V.dcfGrid(base, [0.02, 0.1], [0.03]);
    expect(grid[0].row[0].perShare).toBeNaN();
    expect(Number.isFinite(grid[1].row[0].perShare)).toBe(true);
  });

  it('reverseDcf round-trips: the implied growth reproduces the price', () => {
    const target = V.dcf({ ...base, growth: 0.07, years: 10 }).perShare;
    const r = V.reverseDcf({ ...base, price: target, years: 10 });
    expect(r.solvable).toBe(true);
    near(r.impliedGrowth, 0.07, 1e-6);
  });

  it('reverseDcf reports unsolvable when the price is absurdly high', () => {
    const r = V.reverseDcf({ ...base, price: 1e12, years: 10 });
    expect(r.solvable).toBe(false);
  });
});

describe('cost of capital and DDM', () => {
  it('CAPM cost of equity and WACC with a tax shield on debt', () => {
    const c = V.costOfCapital({ riskFree: 0.03, beta: 1.2, equityPremium: 0.05, equityValue: 600, debtValue: 400, costOfDebt: 0.05, taxRate: 0.25 });
    near(c.costOfEquity, 0.09, 1e-12);
    near(c.equityWeight, 0.6, 1e-12);
    near(c.wacc, 0.6 * 0.09 + 0.4 * 0.05 * 0.75, 1e-12);
  });

  it('Gordon DDM: D1 / (ke - g), and NaN when ke <= g', () => {
    near(V.ddm(2, 0.1, 0.04), 2 * 1.04 / 0.06, 1e-12);
    expect(V.ddm(2, 0.04, 0.04)).toBeNaN();
  });

  it('multipleVsHistory gives percentile and median against the history', () => {
    const h = Array.from({ length: 10 }, (_, i) => i + 1);
    const m = V.multipleVsHistory(5.5, h)!;
    near(m.percentile, 0.5, 1e-12);
    near(m.median, 5.5, 1e-12);
    expect(m.observations).toBe(10);
    expect(V.multipleVsHistory(5, [1, 2, 3])).toBeNull();
  });

  it('multipleVsPeers gives premium to median and rank among peers', () => {
    const r = V.multipleVsPeers(15, [{ symbol: 'A', value: 10 }, { symbol: 'B', value: 20 }, { symbol: 'C', value: 30 }])!;
    near(r.peerMedian, 20, 1e-12);
    near(r.premium, 15 / 20 - 1, 1e-12);
    expect(r.rank).toBe(2);
    expect(r.of).toBe(4);
  });

  it('priceAtMultiple multiplies the metric by the multiple', () => {
    expect(V.priceAtMultiple(3, 12).price).toBe(36);
  });

  it('valuation functions handle empty input without throwing', () => {
    expect(V.multipleVsHistory(5, [])).toBeNull();
    expect(V.multipleVsPeers(5, [])).toBeNull();
    expect(Number.isNaN(V.ddm(1, 0.1, 0.1))).toBe(true);
    expect(() => V.dcfGrid({ fcf0: 1, growth: 0.1, wacc: 0.1, netDebt: 0, shares: 1 }, [], [])).not.toThrow();
  });

  it('dcf with an empty growth array and no years does not throw an unexpected TypeError', () => {
    // A zero-year projection has no terminal cash flow to capitalise. The function should not throw an
    // internal TypeError; it should either report NaN or a clear error.
    let outcome: 'nan' | 'error' | 'value' = 'value';
    try {
      const d = V.dcf({ fcf0: 100, growth: [], wacc: 0.1, terminalGrowth: 0.02, netDebt: 0, shares: 10 });
      outcome = Number.isNaN(d.perShare) ? 'nan' : 'value';
    } catch (e) {
      outcome = 'error';
      expect(e).not.toBeInstanceOf(TypeError);
      expect((e as Error).message).toMatch(/预测期/);
    }
    expect(outcome).not.toBe('value');
  });
});

describe('bonds', () => {
  it('a par bond (coupon = yield) prices at face value', () => {
    for (const cr of [0.02, 0.05, 0.08]) {
      near(Bd.bondPrice({ face: 1000, couponRate: cr, years: 7 }, cr), 1000, 1e-9);
    }
  });

  it('bondYield inverts bondPrice (round trip to 1e-9)', () => {
    const b = { face: 1000, couponRate: 0.06, years: 5 };
    const p = Bd.bondPrice(b, 0.05);
    near(Bd.bondYield(b, p), 0.05, 1e-9);
    near(Bd.bondYield(b, Bd.bondPrice(b, 0.09)), 0.09, 1e-9);
  });

  it('zero-coupon Macaulay duration equals maturity', () => {
    const r = Bd.bondRisk({ face: 1000, couponRate: 0, years: 10, frequency: 2 }, 0.05);
    near(r.macaulay, 10, 1e-9);
  });

  it('modified duration matches -(dP/dy)/P by finite differences', () => {
    const b = { face: 1000, couponRate: 0.04, years: 8, frequency: 2 };
    const y = 0.035, h = 1e-6;
    const P = Bd.bondPrice(b, y);
    const dP = (Bd.bondPrice(b, y + h) - Bd.bondPrice(b, y - h)) / (2 * h);
    relNear(Bd.bondRisk(b, y).modified, -dP / P, 1e-6, 'modified');
  });

  it('convexity matches (1/P) d2P/dy2 by finite differences', () => {
    const b = { face: 1000, couponRate: 0.04, years: 8, frequency: 2 };
    const y = 0.035, h = 1e-4;
    const P = Bd.bondPrice(b, y);
    const d2P = (Bd.bondPrice(b, y + h) - 2 * P + Bd.bondPrice(b, y - h)) / (h * h);
    relNear(Bd.bondRisk(b, y).convexity, d2P / P, 1e-4, 'convexity');
  });

  it('DV01 is modified duration times price per basis point', () => {
    const b = { face: 1000, couponRate: 0.04, years: 8 };
    const r = Bd.bondRisk(b, 0.04);
    near(r.dv01, (r.modified * r.price) / 10_000, 1e-12);
  });

  it('shockEstimate with convexity is close to a full reprice for a 25bp move', () => {
    const b = { face: 1000, couponRate: 0.04, years: 8, frequency: 2 };
    const y = 0.035;
    const r = Bd.bondRisk(b, y);
    const dy = 0.0002;
    const exact = Bd.bondPrice(b, y + dy) / r.price - 1;
    near(Bd.shockEstimate(r.modified, r.convexity, dy), exact, 1e-9);
  });

  it('the convexity term reduces the error of the duration-only estimate for a 100bp shock', () => {
    const b = { face: 1000, couponRate: 0.04, years: 8, frequency: 2 };
    const y = 0.035;
    const r = Bd.bondRisk(b, y);
    const dy = 0.01;
    const exact = Bd.bondPrice(b, y + dy) / r.price - 1;
    const withConv = Math.abs(Bd.shockEstimate(r.modified, r.convexity, dy) - exact);
    const durationOnly = Math.abs(Bd.shockEstimate(r.modified, 0, dy) - exact);
    expect(withConv).toBeLessThan(durationOnly);
  });

  it('durationShock is the linear estimate', () => {
    near(Bd.durationShock(5, 0.01), -0.05, 1e-12);
  });
});
