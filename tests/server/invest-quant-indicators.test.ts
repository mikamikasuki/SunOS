import { describe, expect, it } from 'vitest';
import * as I from '../../apps/server/src/domains/invest/quant/indicators.js';
import type { Bar } from '../../apps/server/src/domains/invest/quant/returns.js';
import { rng } from '../../apps/server/src/domains/invest/quant/stats.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);
const expectSeries = (actual: readonly number[], expected: readonly number[], tol: number, label = '') => {
  expect(actual.length, `${label} length`).toBe(expected.length);
  actual.forEach((a, i) => {
    if (Number.isNaN(expected[i])) expect(Number.isNaN(a), `${label}[${i}] should be NaN`).toBe(true);
    else near(a, expected[i], tol, `${label}[${i}]`);
  });
};

// ---------- naive reference implementations (written independently for the tests) ----------

const naiveSma = (xs: number[], n: number) => xs.map((_, i) => (i < n - 1 ? NaN : xs.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n));

const naiveEma = (xs: number[], n: number) => {
  const out = xs.map(() => NaN);
  if (xs.length < n) return out;
  const k = 2 / (n + 1);
  let e = xs.slice(0, n).reduce((a, b) => a + b, 0) / n;
  out[n - 1] = e;
  for (let i = n; i < xs.length; i++) { e = e + k * (xs[i] - e); out[i] = e; }
  return out;
};

const naiveRsi = (c: number[], n = 14) => {
  const out = c.map(() => NaN);
  let ag = 0, al = 0;
  for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; ag += Math.max(d, 0); al += Math.max(-d, 0); }
  ag /= n; al /= n;
  out[n] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = n + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    ag = (ag * (n - 1) + Math.max(d, 0)) / n;
    al = (al * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
};

const naiveBands = (c: number[], n = 20, k = 2) => {
  const mid: number[] = [], up: number[] = [], lo: number[] = [];
  for (let i = 0; i < c.length; i++) {
    if (i < n - 1) { mid.push(NaN); up.push(NaN); lo.push(NaN); continue; }
    const w = c.slice(i - n + 1, i + 1);
    const m = w.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n); // population std
    mid.push(m); up.push(m + k * sd); lo.push(m - k * sd);
  }
  return { mid, up, lo };
};

const naiveAtr = (bars: Bar[], n = 14) => {
  const tr = bars.map((b, i) => (i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close))));
  const out = bars.map(() => NaN);
  if (bars.length <= n) return out;
  let a = tr.slice(1, n + 1).reduce((x, y) => x + y, 0) / n;
  out[n] = a;
  for (let i = n + 1; i < bars.length; i++) { a = (a * (n - 1) + tr[i]) / n; out[i] = a; }
  return out;
};

const makeBars = (n: number, seed: number): Bar[] => {
  const rnd = rng(seed);
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const open = p;
    p = Math.max(1, p * (1 + 0.02 * (rnd() - 0.5)));
    const high = Math.max(open, p) * (1 + 0.01 * rnd());
    const low = Math.min(open, p) * (1 - 0.01 * rnd());
    return { date: new Date(Date.UTC(2024, 0, 1) + i * 86_400_000).toISOString().slice(0, 10), open, high, low, close: p, volume: 1000 + Math.floor(rnd() * 500) };
  });
};

const closesOf = (bars: Bar[]) => bars.map((b) => b.close);

// ---------- tests ----------

describe('moving averages', () => {
  const rnd = rng(1);
  const xs = Array.from({ length: 200 }, () => 50 + 20 * rnd());

  it('sma matches a naive window average', () => {
    expectSeries(I.sma(xs, 5), naiveSma(xs, 5), 1e-9, 'sma5');
    expectSeries(I.sma(xs, 50), naiveSma(xs, 50), 1e-9, 'sma50');
  });

  it('ema is seeded with the SMA of the first n values (TA-Lib convention)', () => {
    const e = I.ema(xs, 12);
    expectSeries(e, naiveEma(xs, 12), 1e-9, 'ema12');
    near(e[11], xs.slice(0, 12).reduce((a, b) => a + b, 0) / 12, 1e-12, 'seed');
  });

  it('moving averages return warm-up NaNs and empty output for empty input', () => {
    expect(I.sma([1, 2], 5).every(Number.isNaN)).toBe(true);
    expect(I.ema([1, 2], 5).every(Number.isNaN)).toBe(true);
    expect(I.sma([], 3)).toEqual([]);
    expect(I.ema([], 3)).toEqual([]);
  });
});

describe('RSI', () => {
  it('RSI of a strictly rising series is 100 after warm-up', () => {
    const r = I.rsi(Array.from({ length: 40 }, (_, i) => 100 + i));
    expect(r[13]).toBeNaN();
    for (let i = 14; i < 40; i++) expect(r[i]).toBe(100);
  });

  it('RSI matches a naive Wilder implementation on a random series', () => {
    const rnd = rng(2);
    const c = Array.from({ length: 150 }, () => 100 + 10 * (rnd() - 0.5));
    expectSeries(I.rsi(c), naiveRsi(c), 1e-9, 'rsi');
  });

  it('RSI stays within [0, 100]', () => {
    const rnd = rng(4);
    const c = Array.from({ length: 300 }, () => 100 * Math.exp(0.05 * (rnd() - 0.5)));
    for (const v of I.rsi(c)) if (!Number.isNaN(v)) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(100); }
  });
});

describe('MACD', () => {
  it('matches naive EMA(12) - EMA(26), signal EMA(9) of the MACD line, and histogram', () => {
    const rnd = rng(3);
    const c = Array.from({ length: 200 }, (_, i) => 100 + 5 * Math.sin(i / 7) + rnd());
    const m = I.macd(c);
    const e12 = naiveEma(c, 12), e26 = naiveEma(c, 26);
    const line = c.map((_, i) => e12[i] - e26[i]);
    expectSeries(m.macd, line, 1e-9, 'macd');
    const start = line.findIndex((x) => Number.isFinite(x));
    const sig = naiveEma(line.slice(start), 9);
    const fullSig = c.map((_, i) => (i < start ? NaN : sig[i - start]));
    expectSeries(m.signal, fullSig, 1e-9, 'signal');
    expectSeries(m.histogram, line.map((x, i) => x - fullSig[i]), 1e-9, 'histogram');
  });
});

describe('Bollinger bands', () => {
  it('matches naive bands with population standard deviation', () => {
    const rnd = rng(5);
    const c = Array.from({ length: 120 }, () => 100 + 4 * (rnd() - 0.5));
    const b = I.bollinger(c);
    const n = naiveBands(c);
    expectSeries(b.mid, n.mid, 1e-9, 'mid');
    expectSeries(b.upper, n.up, 1e-9, 'upper');
    expectSeries(b.lower, n.lo, 1e-9, 'lower');
  });

  it('%B is 0 at the lower band and 1 at the upper band; width is (upper - lower)/mid', () => {
    const c = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
    const b = I.bollinger(c, 5, 2);
    const i = 10;
    const pctB = (c[i] - b.lower[i]) / (b.upper[i] - b.lower[i]);
    near(b.pctB[i], pctB, 1e-12);
    near(b.width[i], (b.upper[i] - b.lower[i]) / b.mid[i], 1e-12);
  });
});

describe('ATR, OBV and stochastic', () => {
  const bars = makeBars(120, 6);

  it('ATR matches a naive Wilder implementation', () => {
    expectSeries(I.atr(bars, 14), naiveAtr(bars, 14), 1e-9, 'atr');
  });

  it('true range uses the previous close when it extends the bar', () => {
    const b: Bar[] = [
      { date: 'a', open: 10, high: 11, low: 9, close: 10, volume: 1 },
      { date: 'b', open: 12, high: 13, low: 12, close: 12.5, volume: 1 },
    ];
    // Second bar: max(13-12, |13-10|, |12-10|) = 3.
    expect(I.trueRange(b)).toEqual([2, 3]);
  });

  it('OBV adds volume on up closes, subtracts on down closes and ignores flat closes', () => {
    const b: Bar[] = [
      { date: 'a', open: 1, high: 1, low: 1, close: 10, volume: 100 },
      { date: 'b', open: 1, high: 1, low: 1, close: 11, volume: 50 },
      { date: 'c', open: 1, high: 1, low: 1, close: 11, volume: 70 },
      { date: 'd', open: 1, high: 1, low: 1, close: 9, volume: 30 },
    ];
    expect(I.obv(b)).toEqual([0, 50, 50, 20]);
  });

  it('stochastic %K and %D match a naive computation', () => {
    const n = 14, d = 3;
    const s = I.stochastic(bars, n, d);
    const k: number[] = bars.map(() => NaN);
    for (let i = n - 1; i < bars.length; i++) {
      const w = bars.slice(i - n + 1, i + 1);
      const hi = Math.max(...w.map((x) => x.high)), lo = Math.min(...w.map((x) => x.low));
      k[i] = hi === lo ? 50 : (100 * (bars[i].close - lo)) / (hi - lo);
    }
    expectSeries(s.k, k, 1e-9, '%K');
    const dd = k.map((_, i) => (i < n - 1 + d - 1 ? NaN : (k[i] + k[i - 1] + k[i - 2]) / 3));
    expectSeries(s.d, dd, 1e-9, '%D');
  });

  it('ADX values stay in [0, 100] once computed', () => {
    const a = I.adx(bars, 14);
    expect(a.slice(0, 27).every(Number.isNaN)).toBe(true);
    for (const v of a) if (!Number.isNaN(v)) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(100); }
  });
});

describe('zscore', () => {
  it('equals (x - rolling mean) / rolling sample std', () => {
    const rnd = rng(8);
    const xs = Array.from({ length: 60 }, () => rnd());
    const z = I.zscore(xs, 10);
    const i = 30;
    const w = xs.slice(i - 9, i + 1);
    const m = w.reduce((a, b) => a + b, 0) / 10;
    const s = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / 9);
    near(z[i], (xs[i] - m) / s, 1e-9);
  });
});

describe('support and resistance and trend regime', () => {
  it('supportResistance returns zones sorted by mid with at least two touches each', () => {
    const bars: Bar[] = Array.from({ length: 220 }, (_, i) => {
      const c = 100 + 10 * Math.sin((2 * Math.PI * i) / 20);
      return { date: `d${i}`, open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 1 };
    });
    const zones = I.supportResistance(bars);
    expect(zones.length).toBeGreaterThan(0);
    for (let i = 1; i < zones.length; i++) expect(zones[i].mid).toBeGreaterThanOrEqual(zones[i - 1].mid);
    for (const z of zones) {
      expect(z.touches).toBeGreaterThanOrEqual(2);
      expect(z.low).toBeLessThanOrEqual(z.mid);
      expect(z.mid).toBeLessThanOrEqual(z.high);
      expect(['support', 'resistance']).toContain(z.kind);
    }
  });

  it('supportResistance returns [] for short input', () => {
    expect(I.supportResistance(makeBars(10, 1))).toEqual([]);
  });

  it('trendRegime is uptrend for a steadily rising 300-day series and downtrend for a falling one', () => {
    const up = Array.from({ length: 300 }, (_, i) => 100 + 0.5 * i);
    const down = Array.from({ length: 300 }, (_, i) => 400 - 0.5 * i);
    expect(I.trendRegime(up)!.label).toBe('uptrend');
    expect(I.trendRegime(down)!.label).toBe('downtrend');
  });

  it('trendRegime is null with fewer than 220 closes', () => {
    expect(I.trendRegime(Array.from({ length: 100 }, (_, i) => i + 1))).toBeNull();
  });

  it('empty inputs return empty arrays or null without throwing', () => {
    expect(I.sma([], 5)).toEqual([]);
    expect(I.rsi([])).toEqual([]);
    expect(I.bollinger([]).mid).toEqual([]);
    expect(I.atr([])).toEqual([]);
    expect(I.obv([])).toEqual([]);
    expect(I.adx([])).toEqual([]);
    expect(I.supportResistance([])).toEqual([]);
    expect(I.trendRegime([])).toBeNull();
    expect(I.zscore([])).toEqual([]);
    expect(() => I.macd([])).not.toThrow();
    expect(() => I.stochastic([])).not.toThrow();
  });

  it('closesOf helper sanity: indicators on closes match indicators on bars', () => {
    const bars = makeBars(60, 12);
    expectSeries(I.sma(closesOf(bars), 5), naiveSma(closesOf(bars), 5), 1e-9, 'sma from bars');
  });
});
