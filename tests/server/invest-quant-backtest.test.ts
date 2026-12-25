import { describe, expect, it } from 'vitest';
import * as B from '../../apps/server/src/domains/invest/quant/backtest.js';
import type { Bar } from '../../apps/server/src/domains/invest/quant/returns.js';
import { rng } from '../../apps/server/src/domains/invest/quant/stats.js';

const near = (actual: number, expected: number, tol: number, label = '') =>
  expect(Math.abs(actual - expected), `${label} actual=${actual} expected=${expected}`).toBeLessThanOrEqual(tol);

const barsFromCloses = (closes: number[]): Bar[] =>
  closes.map((c, i) => ({
    date: new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10),
    open: c, high: c, low: c, close: c, volume: 1,
  }));

const rising = (n: number) => Array.from({ length: n }, (_, i) => 100 + 0.3 * i);
const falling = (n: number) => Array.from({ length: n }, (_, i) => 400 - 0.5 * i);

describe('backtestPositions', () => {
  it('always-long position pays one entry cost and then tracks the price', () => {
    const closes = rising(300);
    const bars = barsFromCloses(closes);
    const r = B.backtestPositions(bars, closes.map(() => 1));
    // Entry cost is (5 + 5) bps on the traded notional, paid once; there is no exit inside the sample.
    near(r.totalReturn, 0.999 * (closes[299] / closes[0]) - 1, 1e-12, 'total');
    expect(r.trades).toBe(1);
    expect(r.winRate).toBe(1);
    expect(r.exposure).toBe(1);
    near(r.buyHold.totalReturn, closes[299] / closes[0] - 1, 1e-12, 'buy and hold');
  });

  it('flat position earns nothing, trades nothing and has undefined win rate', () => {
    const bars = barsFromCloses(rising(50));
    const r = B.backtestPositions(bars, new Array(50).fill(0));
    expect(r.totalReturn).toBe(0);
    expect(r.trades).toBe(0);
    expect(Number.isNaN(r.winRate)).toBe(true);
    expect(r.exposure).toBe(0);
  });

  it('with zero costs the equity curve equals the price ratio when long from day one', () => {
    const closes = rising(120);
    const r = B.backtestPositions(barsFromCloses(closes), closes.map(() => 1), { feeBps: 0, slippageBps: 0 });
    near(r.totalReturn, closes[119] / closes[0] - 1, 1e-12);
  });

  it('a position decided on day i is earned from day i+1 (no look-ahead)', () => {
    const closes = [100, 110, 100, 100];
    const bars = barsFromCloses(closes);
    // Position 1 on day 0 earns the move from day 0 to day 1; position 1 on day 1 earns nothing from close 110 to 100 (it does, it is a loss).
    const r = B.backtestPositions(bars, [1, 0, 0, 0], { feeBps: 0, slippageBps: 0 });
    near(r.equity[1], 1.1, 1e-12);
    near(r.equity[2], 1.1, 1e-12);
  });

  it('a round-trip trade is counted once and a losing round trip is not a win', () => {
    const closes = [100, 120, 90, 90, 90];
    const pos = [1, 0, 0, 0, 0];
    const r = B.backtestPositions(barsFromCloses(closes), pos, { feeBps: 0, slippageBps: 0 });
    expect(r.trades).toBe(1);
    expect(r.winRate).toBe(1);
    const lossing = B.backtestPositions(barsFromCloses([100, 80, 90]), [1, 0, 0], { feeBps: 0, slippageBps: 0 });
    expect(lossing.winRate).toBe(0);
  });

  it('max drawdown is non-positive and buy-and-hold drawdown is computed on the price path', () => {
    const closes = [100, 80, 120, 60, 90];
    const r = B.backtestPositions(barsFromCloses(closes), closes.map(() => 1), { feeBps: 0, slippageBps: 0 });
    expect(r.maxDrawdown).toBeLessThanOrEqual(0);
    near(r.buyHold.maxDrawdown, 60 / 120 - 1, 1e-12);
  });
});

describe('rule positions', () => {
  it('price_above_200 is flat before 200 bars and long on a rising series afterwards', () => {
    const bars = barsFromCloses(rising(260));
    const pos = B.rulePositions(bars, 'price_above_200');
    expect(pos.slice(0, 199).every((p) => p === 0)).toBe(true);
    expect(pos[259]).toBe(1);
  });

  it('price_above_200 stays flat on a falling series', () => {
    const pos = B.rulePositions(barsFromCloses(falling(260)), 'price_above_200');
    expect(pos[259]).toBe(0);
  });

  it('rsi_30_70 is always 0 or 1 and holds 0 on a strictly rising series', () => {
    const pos = B.rulePositions(barsFromCloses(rising(80)), 'rsi_30_70');
    expect(pos.every((p) => p === 0 || p === 1)).toBe(true);
    expect(pos.every((p) => p === 0)).toBe(true);
  });

  it('every rule returns a 0/1 array of the input length', () => {
    const rnd = rng(17);
    const closes = Array.from({ length: 300 }, (_, i) => 100 + 10 * Math.sin(i / 15) + rnd());
    const bars = barsFromCloses(closes);
    for (const rule of ['sma_cross_50_200', 'price_above_200', 'rsi_30_70', 'macd_cross', 'bollinger_revert'] as const) {
      const pos = B.rulePositions(bars, rule);
      expect(pos).toHaveLength(300);
      expect(pos.every((p) => p === 0 || p === 1), rule).toBe(true);
    }
  });
});

describe('signal study', () => {
  it('on a rising series every fire has a positive forward return, with non-overlapping samples', () => {
    const bars = barsFromCloses(rising(300));
    const fires = bars.map(() => true);
    const s = B.signalStudy(bars, fires, 20);
    // Fires at i = 0, 20, ..., 260 (14 non-overlapping samples); i + 20 must stay inside the series.
    expect(s.signals).toBe(14);
    expect(s.hitRate).toBe(1);
    expect(s.baseHitRate).toBe(1);
    expect(s.reliable).toBe(true);
    expect(s.meanForward).toBeGreaterThan(0);
  });

  it('reports no signals when nothing fires', () => {
    const s = B.signalStudy(barsFromCloses(rising(100)), new Array(100).fill(false), 10);
    expect(s.signals).toBe(0);
    expect(Number.isNaN(s.hitRate)).toBe(true);
    expect(s.reliable).toBe(false);
  });
});
