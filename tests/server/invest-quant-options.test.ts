import { describe, expect, it } from 'vitest';
import * as O from '../../apps/server/src/domains/invest/quant/options.js';
import { gaussian, normCdf, rng } from '../../apps/server/src/domains/invest/quant/stats.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);
const relNear = (actual: number, expected: number, tol = 1e-4, floor = 1e-6, label = '') =>
  near(actual, expected, tol * Math.max(Math.abs(expected), floor), label);

type Rand = () => number;
const draw = (rnd: Rand): O.BsInput => ({
  type: rnd() < 0.5 ? 'call' : 'put',
  S: 50 + 100 * rnd(), K: 60 + 80 * rnd(), T: 0.1 + 1.9 * rnd(), r: -0.01 + 0.09 * rnd(), sigma: 0.1 + 0.5 * rnd(), q: 0.04 * rnd(),
});

const base = { S: 100, K: 100, T: 1, r: 0.05, sigma: 0.2, q: 0 };

// ---------- reference values ----------

describe('BSM reference values', () => {
  it('ATM call and put prices', () => {
    near(O.bsm({ type: 'call', ...base }).price, 10.450583572185565, 1e-9);
    near(O.bsm({ type: 'put', ...base }).price, 5.573526022256971, 1e-9);
  });

  it('ATM call Greeks match reference values', () => {
    const g = O.bsm({ type: 'call', ...base });
    near(g.delta, 0.6368306511756191, 1e-9, 'delta');
    near(g.gamma, 0.018762017345846895, 1e-9, 'gamma');
    near(g.vega, 37.52403469169379, 1e-9, 'vega');
    near(g.theta, -6.414027546438197, 1e-9, 'theta');
    near(g.rho, 53.232481545376345, 1e-9, 'rho');
  });

  it('Hull example S=42 K=40 r=0.10 sigma=0.2 T=0.5', () => {
    const h = { S: 42, K: 40, r: 0.1, sigma: 0.2, T: 0.5 };
    near(O.bsm({ type: 'call', ...h }).price, 4.759422, 1e-5, 'call');
    near(O.bsm({ type: 'put', ...h }).price, 0.808599, 1e-5, 'put');
  });

  it('Merton dividend case S=100 K=95 T=0.5 r=0.10 q=0.05 sigma=0.2 matches the closed form', () => {
    // Closed form written out independently of bsm(): C = S e^{-qT} N(d1) - K e^{-rT} N(d2).
    // NOTE: the 9.5208 figure in the brief does not reproduce; the closed form gives about 9.62898.
    const S = 100, K = 95, T = 0.5, r = 0.1, q = 0.05, sig = 0.2;
    const d1 = (Math.log(S / K) + (r - q + sig * sig / 2) * T) / (sig * Math.sqrt(T));
    const d2 = d1 - sig * Math.sqrt(T);
    const closed = S * Math.exp(-q * T) * normCdf(d1) - K * Math.exp(-r * T) * normCdf(d2);
    const c = O.bsm({ type: 'call', S, K, T, r, q, sigma: sig }).price;
    const p = O.bsm({ type: 'put', S, K, T, r, q, sigma: sig }).price;
    near(c, closed, 1e-12, 'call vs closed form');
    near(c - p, S * Math.exp(-q * T) - K * Math.exp(-r * T), 1e-9, 'parity');
    near(p + S * Math.exp(-q * T) - K * Math.exp(-r * T), closed, 1e-9, 'call via parity');
  });

  it('rejects non-positive spot or strike', () => {
    expect(() => O.bsm({ type: 'call', S: 0, K: 100, T: 1, r: 0, sigma: 0.2 })).toThrow();
    expect(() => O.bsm({ type: 'put', S: 100, K: -1, T: 1, r: 0, sigma: 0.2 })).toThrow();
  });
});

// ---------- Greeks versus finite differences ----------

const greekCases: O.BsInput[] = (() => {
  const rnd = rng(7);
  return Array.from({ length: 25 }, () => draw(rnd));
})();

describe('Greeks versus central finite differences', () => {
  it.each(greekCases.map((c, i) => [i, c] as const))('case %i matches finite differences', (_i, c) => {
    const at = (patch: Partial<O.BsInput>) => O.bsm({ ...c, ...patch });
    // Central difference of f(g) with respect to one input; `key` is shifted by ±h.
    const central = (key: 'S' | 'sigma' | 'T' | 'r', h: number, f: (g: O.Greeks) => number) =>
      (f(at({ [key]: c[key] + h } as Partial<O.BsInput>)) - f(at({ [key]: c[key] - h } as Partial<O.BsInput>))) / (2 * h);
    const g = at({});
    const hS = 1e-4 * c.S;

    relNear(g.delta, central('S', hS, (x) => x.price), 1e-4, 1e-6, 'delta');
    relNear(g.gamma, central('S', hS, (x) => x.delta), 1e-4, 1e-6, 'gamma');
    relNear(g.vega, central('sigma', 1e-5, (x) => x.price), 1e-4, 1e-6, 'vega');
    relNear(g.rho, central('r', 1e-5, (x) => x.price), 1e-4, 1e-6, 'rho');
    // Theta is the change in value as time passes, i.e. -dV/dT.
    relNear(g.theta, -central('T', 1e-5, (x) => x.price), 1e-4, 1e-6, 'theta');
    relNear(g.vanna, central('sigma', 1e-5, (x) => x.delta), 1e-4, 1e-6, 'vanna');
    relNear(g.volga, central('sigma', 1e-5, (x) => x.vega), 1e-4, 1e-6, 'volga');
    // Charm is the change in delta as time passes, i.e. -dDelta/dT.
    relNear(g.charm, -central('T', 1e-5, (x) => x.delta), 1e-4, 1e-6, 'charm');
    relNear(g.speed, central('S', hS, (x) => x.gamma), 1e-4, 1e-6, 'speed');
    relNear(g.zomma, central('sigma', 1e-5, (x) => x.gamma), 1e-4, 1e-6, 'zomma');
    // Colour is the change in gamma as time passes, i.e. -dGamma/dT.
    relNear(g.color, -central('T', 1e-5, (x) => x.gamma), 1e-4, 1e-6, 'color');
  });
});

describe('Greeks: structural properties', () => {
  it('call and put deltas differ by exp(-qT) and gamma/vega are identical for call and put', () => {
    for (const c of greekCases) {
      const call = O.bsm({ ...c, type: 'call' }), put = O.bsm({ ...c, type: 'put' });
      near(call.delta - put.delta, Math.exp(-c.q! * c.T), 1e-12);
      relNear(call.gamma, put.gamma, 1e-12, 1e-12);
      relNear(call.vega, put.vega, 1e-12, 1e-12);
    }
  });

  it('call gamma and vega are non-negative', () => {
    for (const c of greekCases) {
      const g = O.bsm({ ...c, type: 'call' });
      expect(g.gamma).toBeGreaterThanOrEqual(0);
      expect(g.vega).toBeGreaterThanOrEqual(0);
    }
  });
});

// ---------- parity, binomial, implied vol, black76 ----------

describe('put-call parity', () => {
  it('parityGap is ~0 for random inputs (200 cases)', () => {
    const rnd = rng(11);
    for (let i = 0; i < 200; i++) {
      const c = draw(rnd);
      const call = O.bsm({ ...c, type: 'call' }).price, put = O.bsm({ ...c, type: 'put' }).price;
      near(O.parityGap(call, put, c.S, c.K, c.T, c.r, c.q), 0, 1e-9);
    }
  });
});

describe('binomial tree', () => {
  it('European tree converges to BSM within 1e-2 at 400 steps (call and put, with dividend)', () => {
    const inp = { S: 100, K: 105, T: 1, r: 0.03, sigma: 0.25, q: 0.01 };
    near(O.binomial({ type: 'call', ...inp }, false, 400).price, O.bsm({ type: 'call', ...inp }).price, 1e-2, 'call');
    near(O.binomial({ type: 'put', ...inp }, false, 400).price, O.bsm({ type: 'put', ...inp }).price, 1e-2, 'put');
  });

  it('European tree delta is close to BSM delta', () => {
    const inp = { type: 'call' as const, S: 100, K: 100, T: 1, r: 0.05, sigma: 0.2 };
    near(O.binomial(inp, false, 400).delta, O.bsm(inp).delta, 5e-3);
  });

  it('American put S=36 K=40 r=0.06 sigma=0.2 T=1 is about 4.478 (+-0.01)', () => {
    const p = O.binomial({ type: 'put', S: 36, K: 40, T: 1, r: 0.06, sigma: 0.2 }, true).price;
    near(p, 4.478, 0.01);
  });

  it('American call with no dividend equals the European call (+-1e-2)', () => {
    for (const inp of [{ S: 100, K: 90, T: 1, r: 0.05, sigma: 0.3 }, { S: 120, K: 100, T: 2, r: 0.08, sigma: 0.2 }]) {
      const am = O.binomial({ type: 'call', ...inp }, true).price;
      near(am, O.bsm({ type: 'call', ...inp }).price, 1e-2);
    }
  });

  it('early exercise premium is non-negative, and positive for a deep ITM American put', () => {
    const rnd = rng(21);
    for (let i = 0; i < 20; i++) {
      const c = draw(rnd);
      const r = O.binomial(c, true, 200);
      expect(r.earlyExercisePremium).toBeGreaterThanOrEqual(0);
    }
    const deep = O.binomial({ type: 'put', S: 40, K: 100, T: 1, r: 0.08, sigma: 0.2 }, true, 300);
    expect(deep.earlyExercisePremium).toBeGreaterThan(1);
    expect(deep.price).toBeGreaterThanOrEqual(60 - 1e-9);
  });

  it('expired inputs fall back to the BSM intrinsic value', () => {
    const r = O.binomial({ type: 'call', S: 110, K: 100, T: 0, r: 0.05, sigma: 0.2 }, true);
    near(r.price, 10, 1e-12);
    expect(r.earlyExercisePremium).toBe(0);
  });
});

describe('implied volatility', () => {
  it('recovers sigma from BSM prices for random inputs (1e-6, 200 cases)', () => {
    const rnd = rng(31);
    let solved = 0;
    for (let i = 0; i < 200; i++) {
      const c = {
        type: rnd() < 0.5 ? ('call' as const) : ('put' as const), S: 80 + 40 * rnd(), K: 80 + 40 * rnd(), T: 0.25 + 1.75 * rnd(),
        r: 0.05 * rnd(), sigma: 0.1 + 0.4 * rnd(), q: 0.03 * rnd(),
      };
      const price = O.bsm(c).price;
      const { sigma, ...input } = c;
      const iv = O.impliedVol(price, input);
      near(iv, sigma, 1e-6, `case ${i}`);
      solved++;
    }
    expect(solved).toBe(200);
  });

  it('returns NaN for a price below the no-arbitrage lower bound', () => {
    // Lower bound for S=100 K=90 T=1 r=0.05 is 100 - 90e^{-0.05}, about 14.4.
    expect(O.impliedVol(13, { type: 'call', S: 100, K: 90, T: 1, r: 0.05 })).toBeNaN();
  });

  it('returns NaN for a European put priced above K e^{-rT}', () => {
    expect(O.impliedVol(100, { type: 'put', S: 100, K: 90, T: 1, r: 0.05 })).toBeNaN();
  });

  it('returns NaN for non-positive price or expired option', () => {
    expect(O.impliedVol(0, { type: 'call', S: 100, K: 100, T: 1, r: 0.05 })).toBeNaN();
    expect(O.impliedVol(5, { type: 'call', S: 100, K: 100, T: 0, r: 0.05 })).toBeNaN();
  });

  it('American implied vol recovers sigma from the tree price (1e-3)', () => {
    const input = { type: 'put' as const, S: 100, K: 110, T: 1, r: 0.05, q: 0 };
    const price = O.binomial({ ...input, sigma: 0.25 }, true, 150).price;
    near(O.impliedVol(price, input, true), 0.25, 1e-3);
  });

  it('priceBounds gives the European no-arbitrage range', () => {
    const b = O.priceBounds('call', 100, 90, 1, 0.05, 0.02);
    near(b.lower, Math.max(0, 100 * Math.exp(-0.02) - 90 * Math.exp(-0.05)), 1e-12);
    near(b.upper, 100 * Math.exp(-0.02), 1e-12);
    const p = O.priceBounds('put', 100, 90, 1, 0.05);
    near(p.upper, 90 * Math.exp(-0.05), 1e-12);
  });
});

describe('Black-76', () => {
  it('equals BSM with S = F and q = r (1e-9), for calls and puts', () => {
    const rnd = rng(41);
    for (let i = 0; i < 50; i++) {
      const F = 50 + 100 * rnd(), K = 60 + 80 * rnd(), T = 0.1 + 1.9 * rnd(), r = 0.06 * rnd(), sigma = 0.1 + 0.4 * rnd();
      for (const type of ['call', 'put'] as const) {
        near(O.black76(type, F, K, T, r, sigma), O.bsm({ type, S: F, K, T, r, q: r, sigma }).price, 1e-9);
      }
    }
  });

  it('expired Black-76 returns discounted intrinsic on the futures price', () => {
    near(O.black76('call', 110, 100, 0, 0.05, 0.2), 10, 1e-12);
  });
});

// ---------- probabilities, moves, barrier ----------

describe('probabilities and expected move', () => {
  it('expectedMove returns S sigma sqrt(T) and the lognormal ±1 sigma range', () => {
    const m = O.expectedMove(100, 0.2, 0.25);
    near(m.move, 100 * 0.2 * 0.5, 1e-12);
    near(m.pct, 0.1, 1e-12);
    near(m.high, 100 * Math.exp(0.1), 1e-12);
    near(m.low, 100 * Math.exp(-0.1), 1e-12);
  });

  it('probAbove is a probability and equals 0.5 at the forward when drift is zero in log terms', () => {
    const sigma = 0.2, T = 1;
    near(O.probAbove(100, 100, sigma, T, sigma * sigma / 2), 0.5, 1e-12);
    for (let L = 60; L <= 140; L += 10) {
      const p = O.probAbove(100, L, sigma, T, 0.05);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }
  });

  it('probTouch equals 2 * probAbove for a driftless up barrier (mu = sigma^2/2)', () => {
    const sigma = 0.2, T = 1, mu = sigma * sigma / 2;
    near(O.probTouch(100, 120, sigma, T, mu), 2 * O.probAbove(100, 120, sigma, T, mu), 1e-12);
  });

  it('probTouch matches a discretely monitored Monte Carlo within 0.02 (driftless log price)', () => {
    const S = 100, B = 120, sigma = 0.2, T = 1, mu = sigma * sigma / 2;
    const steps = 1000, paths = 20000, dt = T / steps;
    // Broadie-Glasserman-Kou: discrete monitoring behaves like a continuous barrier moved out by 0.5826 sigma sqrt(dt).
    const shifted = B * Math.exp(0.5826 * sigma * Math.sqrt(dt));
    const analytic = O.probTouch(S, shifted, sigma, T, mu);
    const rnd = rng(99);
    const barrier = Math.log(B / S);
    let hits = 0;
    for (let p = 0; p < paths; p++) {
      let x = 0;
      for (let i = 0; i < steps; i++) {
        x += sigma * Math.sqrt(dt) * gaussian(rnd);
        if (x >= barrier) { hits++; break; }
      }
    }
    near(hits / paths, analytic, 0.02, 'MC vs analytic');
  });

  it('probTouch is 1 when the barrier is at the spot and 0 when expired and not already through', () => {
    expect(O.probTouch(100, 100 + 1e-12, 0.2, 1)).toBeCloseTo(1, 6);
    expect(O.probTouch(100, 120, 0.2, 0)).toBe(0);
  });
});

// ---------- chain analytics ----------

describe('chain analytics', () => {
  it('ivRank gives the position of the current IV in its own history', () => {
    const history = Array.from({ length: 30 }, (_, i) => 0.1 + i * 0.01);
    const r = O.ivRank(0.2, history);
    near(r.min, 0.1, 1e-12); near(r.max, 0.39, 1e-12);
    near(r.rank, (0.2 - 0.1) / (0.39 - 0.1), 1e-12);
    expect(r.observations).toBe(30);
  });

  it('ivRank returns NaN with fewer than 20 observations', () => {
    expect(O.ivRank(0.2, [0.1, 0.2, 0.3]).rank).toBeNaN();
  });

  it('maxPain picks the strike with the least total intrinsic payout', () => {
    const chain: O.ChainContract[] = [
      { type: 'call', strike: 100, expiry: 'E', openInterest: 100 },
      { type: 'put', strike: 100, expiry: 'E', openInterest: 100 },
      { type: 'call', strike: 110, expiry: 'E', openInterest: 50 },
      { type: 'put', strike: 90, expiry: 'E', openInterest: 50 },
    ];
    expect(O.maxPain(chain, 'E')).toEqual({ strike: 100, payout: 0 });
  });

  it('putCallRatios uses the put/call volume and open interest ratios', () => {
    const chain: O.ChainContract[] = [
      { type: 'call', strike: 100, expiry: 'E', volume: 100, openInterest: 400 },
      { type: 'put', strike: 90, expiry: 'E', volume: 50, openInterest: 200 },
    ];
    const r = O.putCallRatios(chain);
    near(r.volume, 0.5, 1e-12); near(r.openInterest, 0.5, 1e-12);
  });

  it('enrichChain solves IV from mid, computes Greeks and flags illiquid contracts', () => {
    const asOf = '2026-10-23', expiry = '2026-12-18';
    const T = O.yearFrac(asOf, expiry);
    expect(T).toBeCloseTo(56 / 365, 12);
    const p = O.bsm({ type: 'call', S: 100, K: 100, T, r: 0.05, sigma: 0.25 }).price;
    const chain: O.ChainContract[] = [
      { type: 'call', strike: 100, expiry, bid: 0.99 * p, ask: 1.01 * p, openInterest: 500 },
      { type: 'call', strike: 105, expiry, bid: 1, ask: 1.1, iv: 0.3, openInterest: null },
    ];
    const [a, b] = O.enrichChain(chain, 100, asOf, 0.05);
    near(a.iv!, 0.25, 1e-6);
    expect(a.ivSource).toBe('solved');
    expect(a.illiquid).toBe(false);
    expect(a.greeks!.delta).toBeGreaterThan(0.5);
    expect(b.ivSource).toBe('provider');
    expect(b.illiquid).toBe(true);
  });

  it('termStructure returns ATM IV per expiry sorted by time', () => {
    const chain: O.ChainContract[] = [
      { type: 'call', strike: 100, expiry: '2026-12-18', iv: 0.3, openInterest: 1, bid: 1, ask: 1.1 },
      { type: 'call', strike: 100, expiry: '2026-11-20', iv: 0.25, openInterest: 1, bid: 1, ask: 1.1 },
    ];
    const enriched = O.enrichChain(chain, 100, '2026-10-23', 0.05);
    const ts = O.termStructure(enriched, 100, 0.05);
    expect(ts.map((x) => x.expiry)).toEqual(['2026-11-20', '2026-12-18']);
  });
});

// ---------- strategies ----------

describe('strategy analytics', () => {
  it('bull call spread 100/110 has maxLoss = -netDebit, maxGain = 1000 - netDebit and one breakeven at 100 + netDebit/100', () => {
    const legs: O.Leg[] = [
      { kind: 'call', side: 1, qty: 1, strike: 100, T: 0.25, price: 6, iv: 0.2 },
      { kind: 'call', side: -1, qty: 1, strike: 110, T: 0.25, price: 2, iv: 0.2 },
    ];
    const a = O.analyzeStrategy(legs, 100, 0.03);
    const debit = O.netDebit(legs);
    near(debit, 400, 1e-9);
    near(a.maxLoss, -debit, 1e-6, 'maxLoss');
    near(a.maxGain, 10 * 100 - debit, 1e-6, 'maxGain');
    expect(a.breakevens).toHaveLength(1);
    near(a.breakevens[0], 100 + debit / 100, 1e-3, 'breakeven');
    expect(a.probProfit).toBeGreaterThanOrEqual(0);
    expect(a.probProfit).toBeLessThanOrEqual(1);
  });

  it('short straddle has unbounded loss; long call has unbounded gain', () => {
    const short: O.Leg[] = [
      { kind: 'call', side: -1, qty: 1, strike: 100, T: 0.5, price: 5, iv: 0.3 },
      { kind: 'put', side: -1, qty: 1, strike: 100, T: 0.5, price: 5, iv: 0.3 },
    ];
    const s = O.analyzeStrategy(short, 100, 0.03);
    expect(s.maxLoss).toBe(-Infinity);
    near(s.maxGain, 1000, 1e-6);
    expect(s.breakevens).toHaveLength(2);

    const longCall = O.analyzeStrategy([{ kind: 'call', side: 1, qty: 1, strike: 100, T: 0.5, price: 5, iv: 0.3 }], 100, 0.03);
    expect(longCall.maxGain).toBe(Infinity);
    near(longCall.maxLoss, -500, 1e-6);
  });

  it('iron condor has two breakevens and a positive max gain equal to the credit', () => {
    const legs = O.buildStrategy('iron_condor', { S: 100, T: 0.25, iv: 0.2, r: 0.03 });
    const a = O.analyzeStrategy(legs, 100, 0.03);
    expect(a.breakevens).toHaveLength(2);
    expect(a.netDebit).toBeLessThan(0);
    near(a.maxGain, -a.netDebit, 1e-6);
    expect(a.maxLoss).toBeLessThan(0);
  });

  it('buildStrategy returns legs for every named strategy and analyzeStrategy does not throw', () => {
    for (const name of Object.keys(O.strategyNames)) {
      const legs = O.buildStrategy(name, { S: 100, T: 0.5, iv: 0.25, r: 0.03, q: 0.01 });
      expect(legs.length, name).toBeGreaterThan(0);
      let a: ReturnType<typeof O.analyzeStrategy> | undefined;
      expect(() => { a = O.analyzeStrategy(legs, 100, 0.03, 0.01); }, name).not.toThrow();
      expect(Number.isFinite(a!.netDebit), name).toBe(true);
      expect(a!.probProfit, name).toBeGreaterThanOrEqual(0);
      expect(a!.probProfit, name).toBeLessThanOrEqual(1);
    }
  });

  it('buildStrategy rejects unknown names', () => {
    expect(() => O.buildStrategy('moon_shot', { S: 100, T: 1, iv: 0.2, r: 0 })).toThrow();
  });

  it('scenarioGrid at 0 days and 0 move is ~0 for freshly BSM-priced legs', () => {
    for (const name of ['bull_call_spread', 'iron_condor', 'covered_call', 'long_straddle']) {
      const legs = O.buildStrategy(name, { S: 100, T: 0.5, iv: 0.25, r: 0.03, q: 0.01 });
      const grid = O.scenarioGrid(legs, 100, 0.03, 0.01);
      const cell = grid[0].row.find((c) => c.move === 0)!;
      near(cell.pnl, 0, 1e-8, name);
    }
  });

  it('strategyValue marks a long put to BSM value minus the entry premium, times multiplier and qty', () => {
    const legs: O.Leg[] = [{ kind: 'put', side: 1, qty: 2, strike: 95, T: 0.5, price: 3, iv: 0.2 }];
    const fair = O.bsm({ type: 'put', S: 100, K: 95, T: 0.5, r: 0.03, sigma: 0.2 }).price;
    near(O.strategyValue(legs, 100, 0, 0.03), 2 * 100 * (fair - 3), 1e-6);
  });

  it('positionGreeks has dollar delta equal to delta times spot', () => {
    const legs = O.buildStrategy('long_call', { S: 100, T: 0.5, iv: 0.2, r: 0.03 });
    const g = O.positionGreeks(legs, 100, 0, 0.03);
    near(g.dollarDelta, g.delta * 100, 1e-9);
    expect(g.delta).toBeGreaterThan(0);
  });
});

// ---------- expiry edge cases ----------

describe('expiry and zero-volatility edge cases', () => {
  it('expired call returns intrinsic with zero gamma and vega', () => {
    const c = O.bsm({ type: 'call', S: 110, K: 100, T: 0, r: 0.05, sigma: 0.2 });
    near(c.price, 10, 1e-12);
    expect(c.gamma).toBe(0);
    expect(c.vega).toBe(0);
  });

  it('expired put returns intrinsic on either side of the strike', () => {
    near(O.bsm({ type: 'put', S: 110, K: 100, T: 0, r: 0.05, sigma: 0.2 }).price, 0, 1e-12);
    near(O.bsm({ type: 'put', S: 90, K: 100, T: 0, r: 0.05, sigma: 0.2 }).price, 10, 1e-12);
  });

  it('sigma = 0 does not throw and returns the discounted forward intrinsic', () => {
    const g = O.bsm({ type: 'call', S: 100, K: 90, T: 1, r: 0.05, sigma: 0, q: 0 });
    near(g.price, 100 - 90 * Math.exp(-0.05), 1e-9);
    expect(Number.isFinite(g.price)).toBe(true);
  });
});

// ---------- property tests ----------

describe('option pricing properties (200 random cases each)', () => {
  it('prices are non-negative and inside no-arbitrage bounds', () => {
    const rnd = rng(51);
    for (let i = 0; i < 200; i++) {
      const c = draw(rnd);
      const price = O.bsm(c).price;
      const b = O.priceBounds(c.type, c.S, c.K, c.T, c.r, c.q);
      expect(price).toBeGreaterThanOrEqual(0);
      expect(price).toBeGreaterThanOrEqual(b.lower - 1e-9);
      expect(price).toBeLessThanOrEqual(b.upper + 1e-9);
    }
  });

  it('call price increases in spot and put price decreases in spot', () => {
    const rnd = rng(52);
    for (let i = 0; i < 200; i++) {
      const c = draw(rnd);
      const S1 = c.S, S2 = c.S * 1.01;
      const call1 = O.bsm({ ...c, type: 'call', S: S1 }).price, call2 = O.bsm({ ...c, type: 'call', S: S2 }).price;
      const put1 = O.bsm({ ...c, type: 'put', S: S1 }).price, put2 = O.bsm({ ...c, type: 'put', S: S2 }).price;
      expect(call2).toBeGreaterThanOrEqual(call1 - 1e-12);
      expect(put2).toBeLessThanOrEqual(put1 + 1e-12);
    }
  });

  it('call and put prices increase in volatility', () => {
    const rnd = rng(53);
    for (let i = 0; i < 200; i++) {
      const c = draw(rnd);
      for (const type of ['call', 'put'] as const) {
        const lo = O.bsm({ ...c, type, sigma: c.sigma }).price, hi = O.bsm({ ...c, type, sigma: c.sigma * 1.05 }).price;
        expect(hi).toBeGreaterThanOrEqual(lo - 1e-12);
      }
    }
  });
});
