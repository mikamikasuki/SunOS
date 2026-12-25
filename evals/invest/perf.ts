/** Performance check for large portfolios and long price histories (pure computation, no I/O). */
import { backtestPositions, rulePositions, signalStudy } from '../../apps/server/src/domains/invest/quant/backtest.js';
import { adx, atr, bollinger, macd, rsi, sma, stochastic, supportResistance } from '../../apps/server/src/domains/invest/quant/indicators.js';
import { alignSeries, riskProfile } from '../../apps/server/src/domains/invest/quant/portfolio.js';
import { drawdowns, type Bar } from '../../apps/server/src/domains/invest/quant/returns.js';
import { gaussian, rng } from '../../apps/server/src/domains/invest/quant/stats.js';

const time = <T,>(label: string, f: () => T) => { const t = performance.now(); const r = f(); console.log(`${label.padEnd(46)} ${(performance.now() - t).toFixed(0).padStart(6)} ms`); return r; };
const days = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2006, 0, 2) + i * 86_400_000).toISOString().slice(0, 10));
const r = rng(1);
const mk = (n: number, d = days(n)) => { let p = 100; return d.map((date) => { const o = p; p *= 1 + 0.0003 + 0.015 * gaussian(r); return { date, open: o, high: Math.max(o, p) * 1.005, low: Math.min(o, p) * 0.995, close: p, volume: 1e6 }; }); };

const long: Bar[] = mk(5040);
time('20 年日线：SMA/RSI/MACD/布林/ATR/ADX/随机', () => { const c = long.map((b) => b.close); sma(c, 200); rsi(c); macd(c); bollinger(c); atr(long); adx(long); stochastic(long); });
time('20 年日线：支撑阻力（最近 500 天）', () => supportResistance(long.slice(-500)));
time('20 年日线：5 条规则回测', () => (['price_above_200', 'sma_cross_50_200', 'rsi_30_70', 'macd_cross', 'bollinger_revert'] as const).map((x) => backtestPositions(long, rulePositions(long, x))));
time('20 年日线：信号统计 ×4', () => { const c = long.map((b) => b.close), rr = rsi(c); for (let k = 0; k < 4; k++) signalStudy(long, rr.map((x) => x < 30), 20); });
time('20 年日线：回撤分析', () => drawdowns(long.map((b) => ({ date: b.date, value: b.close }))));

const d10 = days(2520);
const assets = Array.from({ length: 300 }, () => mk(2520, d10).map((b) => ({ date: b.date, value: b.close })));
const al = time('300 个持仓 × 10 年：对齐日期', () => alignSeries(assets));
const w = assets.map(() => 1 / assets.length);
time('300 个持仓 × 10 年：协方差、风险贡献、VaR、回撤', () => riskProfile(w, al.returns));
