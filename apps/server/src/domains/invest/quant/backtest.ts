/** Simple long/flat signal backtests with stated costs, plus forward-return studies for signals. */
import { cagr, daysBetween, maxDrawdown, sharpe, type Bar } from './returns.js';
import { bollinger, macd, rsi, sma } from './indicators.js';
import { mean, median, quantile } from './stats.js';

export interface Costs { feeBps: number; slippageBps: number }
export const defaultCosts: Costs = { feeBps: 5, slippageBps: 5 };

/**
 * Backtest a position series (1 = long, 0 = flat, decided at the close of day i and held over day i+1).
 * Each change in position pays fee + slippage on the traded notional.
 */
export function backtestPositions(bars: readonly Bar[], position: readonly number[], costs: Costs = defaultCosts, periods = 252) {
  const cost = (costs.feeBps + costs.slippageBps) / 10_000;
  const equity: number[] = [1];
  let trades = 0, wins = 0, entryEquity = NaN, exposure = 0, prev = 0;
  for (let i = 1; i < bars.length; i++) {
    const pos = Number.isFinite(position[i - 1]) ? position[i - 1] : 0;
    let e = equity[i - 1];
    if (pos !== prev) {
      // IMPLEMENTED_UNVERIFIED: compare closed-trade returns after both entry and exit costs.
      if (prev === 0 && pos > 0) entryEquity = e * (1 - cost * Math.abs(pos - prev));
      e *= 1 - cost * Math.abs(pos - prev);
      if (pos === 0 && prev > 0) { trades++; if (e > entryEquity) wins++; }
    }
    const r = bars[i].close / bars[i - 1].close - 1;
    e *= 1 + pos * r;
    if (pos) exposure++;
    equity.push(e);
    prev = pos;
  }
  const days = bars.length > 1 ? daysBetween(bars[0].date, bars[bars.length - 1].date) : 0;
  const daily = equity.slice(1).map((v, i) => v / equity[i] - 1);
  const hold = bars.map((b) => b.close / bars[0].close);
  return {
    totalReturn: equity[equity.length - 1] - 1, cagr: cagr(1, equity[equity.length - 1], days), maxDrawdown: maxDrawdown(equity), sharpe: sharpe(daily, 0, periods),
    trades, winRate: trades ? wins / trades : NaN, openTrades: prev > 0 ? 1 : 0, exposure: bars.length > 1 ? exposure / (bars.length - 1) : 0,
    buyHold: { totalReturn: hold[hold.length - 1] - 1, cagr: cagr(1, hold[hold.length - 1], days), maxDrawdown: maxDrawdown(hold) },
    costs, equity,
  };
}

export type SignalRule = 'sma_cross_50_200' | 'price_above_200' | 'rsi_30_70' | 'macd_cross' | 'bollinger_revert';

/** Positions for standard rules. All use only data available at the close of each day. */
export function rulePositions(bars: readonly Bar[], rule: SignalRule) {
  const c = bars.map((b) => b.close);
  const pos = new Array<number>(bars.length).fill(0);
  if (rule === 'sma_cross_50_200' || rule === 'price_above_200') {
    const s50 = sma(c, 50), s200 = sma(c, 200);
    for (let i = 0; i < c.length; i++) pos[i] = !Number.isFinite(s200[i]) ? 0 : rule === 'price_above_200' ? (c[i] > s200[i] ? 1 : 0) : s50[i] > s200[i] ? 1 : 0;
  } else if (rule === 'rsi_30_70') {
    const r = rsi(c);
    let p = 0;
    for (let i = 0; i < c.length; i++) { if (r[i] < 30) p = 1; else if (r[i] > 70) p = 0; pos[i] = p; }
  } else if (rule === 'macd_cross') {
    const m = macd(c);
    for (let i = 0; i < c.length; i++) pos[i] = Number.isFinite(m.signal[i]) && m.macd[i] > m.signal[i] ? 1 : 0;
  } else {
    const b = bollinger(c);
    let p = 0;
    for (let i = 0; i < c.length; i++) { if (c[i] < b.lower[i]) p = 1; else if (c[i] > b.mid[i]) p = 0; pos[i] = p; }
  }
  return pos;
}

/**
 * Forward-return study: when the signal fires, how did the next `horizon` days go compared with all days?
 * Reports hit rate, mean and median forward return, and the unconditional base rate for comparison.
 */
export function signalStudy(bars: readonly Bar[], fires: readonly boolean[], horizon = 20) {
  const fwd: number[] = [], all: number[] = [];
  let lastFire = -Infinity;
  for (let i = 0; i + horizon < bars.length; i++) {
    const r = bars[i + horizon].close / bars[i].close - 1;
    all.push(r);
    // Count overlapping signals once per horizon so clustered fires don't inflate the sample.
    if (fires[i] && i - lastFire >= horizon) { fwd.push(r); lastFire = i; }
  }
  const hit = (xs: number[]) => (xs.length ? xs.filter((x) => x > 0).length / xs.length : NaN);
  return {
    horizon, signals: fwd.length, hitRate: hit(fwd), meanForward: mean(fwd), medianForward: median(fwd), p10: quantile(fwd, 0.1), p90: quantile(fwd, 0.9),
    baseHitRate: hit(all), baseMeanForward: mean(all), samples: all.length,
    reliable: fwd.length >= 10,
  };
}
