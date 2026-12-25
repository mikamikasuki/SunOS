/**
 * Deterministic single-asset analysis. Fetches data through InvestData, computes every section with the quant
 * library, and registers each number in a FactSheet. No model is involved here.
 */
import { backtestPositions, defaultCosts, rulePositions, signalStudy, type SignalRule } from '../quant/backtest.js';
import { adx, atr, bollinger, ema, macd, obv, rsi, sma, stochastic, supportResistance, trendRegime } from '../quant/indicators.js';
import { altmanZ, fieldCagr, piotroski, redFlags, ttm, yearMetrics, type Statement } from '../quant/fundamentals.js';
import { enrichChain, expectedMove, ivRank, maxPain, putCallRatios, skew, termStructure, yearFrac, type ChainContract } from '../quant/options.js';
import { alignedReturns, annualizedVol, rollingBeta, daysBetween, detectSplits, drawdowns, horizonReturns, moments, relativeStats, simpleReturns, volRegime, yearStartObservation, type Bar, type Point } from '../quant/returns.js';
import { historicalVaR, parametricVaR } from '../quant/risk.js';
import { correlation, mean, quantile } from '../quant/stats.js';
import { costOfCapital, dcf, dcfGrid, multipleVsHistory, multipleVsPeers, reverseDcf } from '../quant/valuation.js';
import { classify, InvestData, yearsAgo, type Asset, type Attempt } from '../data.js';
import { HttpError } from '../../../http.js';
import { FactSheet } from '../facts.js';
import type { AssetType, Filing } from '../providers/types.js';
import { nowMs, todayIso } from '../clock.js';
import { valuationFx, valuationStatements } from './valuation-currency.js';

export type SectionId = 'snapshot' | 'technical' | 'fundamentals' | 'valuation' | 'options' | 'events' | 'macro' | 'risk';
export const sectionLabels: Record<SectionId, string> = { snapshot: '概览与走势', technical: '技术面', fundamentals: '基本面', valuation: '估值', options: '期权', events: '催化剂与事件', macro: '宏观与行业', risk: '风险与情景' };

/** Which sections apply to each asset type. */
export const sectionsFor: Record<AssetType, SectionId[]> = {
  stock: ['snapshot', 'technical', 'fundamentals', 'valuation', 'options', 'events', 'macro', 'risk'],
  reit: ['snapshot', 'technical', 'fundamentals', 'valuation', 'options', 'events', 'macro', 'risk'],
  etf: ['snapshot', 'technical', 'options', 'events', 'macro', 'risk'],
  fund: ['snapshot', 'technical', 'events', 'macro', 'risk'],
  index: ['snapshot', 'technical', 'options', 'macro', 'risk'],
  bond: ['snapshot', 'technical', 'macro', 'risk'],
  fx: ['snapshot', 'technical', 'macro', 'risk'],
  crypto: ['snapshot', 'technical', 'macro', 'risk'],
  commodity: ['snapshot', 'technical', 'options', 'macro', 'risk'],
};

export interface SectionResult { id: SectionId; label: string; available: boolean; reason?: string; data?: any; sources: string[] }

export interface AssetAnalysis {
  asset: Asset; asOf: string; sections: SectionResult[]; facts: ReturnType<FactSheet['toJSON']>; sheet: FactSheet;
  sources: { label: string; asOf: string; stale?: boolean; notes?: string[] }[]; attempts: Record<string, Attempt[]>;
  crossCheck: Awaited<ReturnType<InvestData['crossCheck']>>;
}

export interface AssetOptions { sections?: SectionId[]; benchmark?: string; peers?: string[]; years?: number; expiry?: string; type?: AssetType; sharesPerUnit?: number; shareRatios?: Record<string, number>; scenario?: { probs?: [number, number, number] } }

export function isValidScenarioProbabilities(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every((probability) => typeof probability === 'number' && Number.isFinite(probability) && probability >= 0 && probability <= 1)
    && Math.abs(value.reduce((sum, probability) => sum + probability, 0) - 1) <= 1e-6;
}

const toPoints = (bars: readonly Bar[]): Point[] => bars.map((b) => ({ date: b.date, value: b.close }));
const last = <T,>(xs: readonly T[]) => xs[xs.length - 1];
const lastFinite = (xs: readonly number[]) => { for (let i = xs.length - 1; i >= 0; i--) if (Number.isFinite(xs[i])) return xs[i]; return NaN; };
const errMsg = (e: unknown) => (e as Error).message;

const fomc = ['2026-01-28', '2026-03-18', '2026-04-29', '2026-06-17', '2026-07-29', '2026-09-16', '2026-10-28', '2026-12-09', '2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-10-27', '2027-12-08'];

export async function analyzeAsset(data: InvestData, input: string, opts: AssetOptions = {}): Promise<AssetAnalysis> {
  if (opts.sharesPerUnit !== undefined && (!Number.isFinite(opts.sharesPerUnit) || opts.sharesPerUnit <= 0)) throw new HttpError(400, 'LISTED_SHARE_RATIO', '每份上市证券对应的普通股数量须为正数');
  if (opts.shareRatios && Object.values(opts.shareRatios).some((value) => !Number.isFinite(value) || value <= 0)) throw new HttpError(400, 'LISTED_SHARE_RATIO', '每个标的的上市证券换算比例须为正数');
  const probabilities = opts.scenario?.probs;
  if (probabilities !== undefined && !isValidScenarioProbabilities(probabilities)) {
    throw new HttpError(400, 'SCENARIO_PROBABILITIES', '三个情景的概率须在0到1之间，且合计为1（100%）');
  }
  const asset = classify(input, opts.type);
  const shareRatios = Object.fromEntries(Object.entries({ ...(data.shareRatios?.() ?? {}), ...(opts.shareRatios ?? {}) }).map(([symbol, value]) => [classify(symbol).symbol, value]));
  const periods = asset.type === 'crypto' ? 365 : 252;
  const sheet = new FactSheet(asset.symbol);
  const wanted = (opts.sections ?? sectionsFor[asset.type]).filter((s) => sectionsFor[asset.type].includes(s));
  const sections: SectionResult[] = [];
  const sources: AssetAnalysis['sources'] = [];
  const attempts: Record<string, Attempt[]> = {};
  const from = yearsAgo(opts.years ?? 5);
  const note = (label: string, r: { source: string; asOf: string; stale?: boolean; notes?: string[]; attempts?: Attempt[] }, key: string) => {
    sources.push({ label: r.source, asOf: r.asOf, stale: r.stale, notes: r.notes });
    if (r.attempts) attempts[key] = r.attempts;
    if (r.stale) sheet.miss(label, '数据新鲜度', `最新数据日期为 ${r.asOf}，可能已过期`);
  };

  // ---- prices (needed by almost everything) ----
  let bars: Bar[] = [];
  let priceSrc = '';
  let priceAsOf = '';
  try {
    const p = await data.prices(asset, from);
    let b = p.data;
    // Unadjusted sources can contain split jumps; detect and back-adjust so returns are not distorted.
    const splits = /未复权/.test(p.source) ? detectSplits(b) : [];
    if (splits.length) { b = (await import('../quant/returns.js')).adjustForSplits(b, splits); p.notes = [...(p.notes ?? []), `检测到疑似拆股并已调整：${splits.map((s) => `${s.date} ${s.ratio}:1`).join('，')}`]; }
    bars = b; priceSrc = p.source; priceAsOf = p.asOf;
    note('snapshot', p, 'prices');
  } catch (e) {
    attempts.prices = (e as any).attempts ?? [];
    sheet.miss('snapshot', '行情', errMsg(e));
  }
  const closes = bars.map((b) => b.close);
  const rets = simpleReturns(closes);
  const asOf = priceAsOf || todayIso();
  const F = (section: SectionId, label: string, value: number | null | undefined, unit: Parameters<FactSheet['add']>[3], source = priceSrc || '计算', date = asOf, extra = {}) => sheet.add(section, label, value, unit, source, date, extra);
  const calc = (s: string) => `代码计算（基于 ${s || '行情'}）`;
  const isYield = !!asset.yieldTenor;
  if (!isYield && closes.length > 1 && !rets.length) sheet.miss('snapshot', '完整期间百分比收益', '历史价格存在无法定义或无法表示的收益区间；原始价格保留，未删除日期后拼接收益');
  const ccy = asset.type === 'fx' ? asset.fx!.quote : 'USD';

  // ---- benchmark ----
  const benchSymbol = opts.benchmark ?? (asset.type === 'crypto' ? (asset.symbol === 'BTC-USD' ? 'QQQ' : 'BTC-USD') : ['stock', 'etf', 'reit', 'fund', 'index'].includes(asset.type) ? (asset.priceSymbol === 'SPY' ? 'QQQ' : 'SPY') : null);
  let bench: Bar[] = [];
  let benchSrc = '';
  let benchAsOf = '';
  if (benchSymbol && bars.length && wanted.some((s) => ['snapshot', 'risk', 'valuation', 'macro'].includes(s))) {
    try { const b = await data.prices(classify(benchSymbol), from); bench = b.data; benchSrc = b.source; benchAsOf = b.asOf; sources.push({ label: `${b.source}（基准 ${benchSymbol}）`, asOf: b.asOf, stale: b.stale }); }
    catch (e) { sheet.miss('snapshot', `基准 ${benchSymbol}`, errMsg(e)); }
  }
  const rel = bench.length ? alignedReturns(toPoints(bars), toPoints(bench)) : null;
  const relativePeriods = asset.type === 'crypto' || benchSymbol && classify(benchSymbol).type === 'crypto' || rel?.dates.some((date) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay())) ? 365 : 252;
  const relStats = rel && rel.a.length > 60 ? relativeStats(rel.a, rel.b, relativePeriods) : null;

  const unavailable = (id: SectionId, reason: string) => sections.push({ id, label: sectionLabels[id], available: false, reason, sources: [] });
  const noPrices = !bars.length;

  for (const id of wanted) {
    try {
      if (id === 'snapshot') {
        if (noPrices) { unavailable(id, '没有可用的行情数据'); continue; }
        const lastBar = last(bars);
        const hr: ReturnType<typeof horizonReturns> = isYield ? {} : horizonReturns(toPoints(bars));
        const yearStart = yearStartObservation(bars, lastBar.date);
        if (!yearStart) sheet.miss(id, isYield ? 'YTD 收益率变化' : 'YTD 收益', '年初前五天内缺少起始行情，无法确认年初至今的变化');
        // Yield levels may legitimately be zero or negative. Their changes are
        // differences in percentage points, not percentage investment returns.
        if (isYield && bars.length > 1) {
          const levelChange = (label: string, start: Bar | undefined) => {
            if (start) F(id, `${label} 收益率变化`, (lastBar.close - start.close) / 100, 'pp', `代码计算（基于 ${priceSrc}，${start.date} 至 ${lastBar.date}）`, asOf);
          };
          for (const [label, days] of Object.entries({ '1M': 30, '3M': 91, '6M': 182, '1Y': 365, '3Y': 1095, '5Y': 1826 })) {
            const target = new Date(Date.parse(`${lastBar.date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
            const start = [...bars].reverse().find((bar) => bar.date <= target);
            if (start && daysBetween(start.date, target) <= 5) levelChange(label, start);
          }
          levelChange('YTD', yearStart);
        }
        const year = bars.filter((b) => b.date >= yearsAgo(1));
        const hi52 = Math.max(...year.map((b) => b.high)), lo52 = Math.min(...year.map((b) => b.low));
        const dd = drawdowns(toPoints(bars));
        const vr = volRegime(rets, 21, periods);
        const vol1y = annualizedVol(simpleReturns(year.map((b) => b.close)), periods);
        const dollarVol = mean(bars.slice(-20).map((b) => b.close * b.volume));
        F(id, isYield ? '最新收益率（%）' : '最新收盘价', lastBar.close, isYield ? 'level' : 'price', priceSrc, lastBar.date, { ccy });
        if (bars.length > 1) F(id, '最近一日涨跌', isYield ? (lastBar.close - bars[bars.length - 2].close) / 100 : (bars[bars.length - 2].close > 0 && lastBar.close >= 0 ? lastBar.close / bars[bars.length - 2].close - 1 : NaN), isYield ? 'pp' : 'pct', calc(priceSrc));
        for (const [k, v] of Object.entries(hr)) {
          if (!v) continue;
          F(id, `${k} 收益`, v.return, 'pct', `代码计算（基于 ${priceSrc}，${v.from} 至 ${lastBar.date}）`, asOf);
          if (v.annualized !== null && v.annualized !== undefined) F(id, `${k} 年化收益`, v.annualized, 'pct', calc(priceSrc));
        }
        if (!isYield) {
          F(id, '52 周最高', hi52, 'price', priceSrc, asOf, { ccy }); F(id, '52 周最低', lo52, 'price', priceSrc, asOf, { ccy });
          F(id, '距 52 周高点', hi52 > 0 && lastBar.close >= 0 ? lastBar.close / hi52 - 1 : NaN, 'pct', calc(priceSrc));
          F(id, '近一年年化波动率', vol1y, 'pct', calc(priceSrc));
          if (dd.max) { F(id, '历史最大回撤', dd.max.depth, 'pct', calc(priceSrc)); }
          F(id, '当前回撤', dd.current, 'pct', calc(priceSrc));
          if (vr) { F(id, '21 日波动率（年化）', vr.current, 'pct', calc(priceSrc)); F(id, '21 日波动率（年化）历史分位', vr.percentile, 'pct', calc(priceSrc)); }
          if (asset.type !== 'fx' && Number.isFinite(dollarVol) && dollarVol > 0) F(id, '20 日日均成交额', dollarVol, 'money', calc(priceSrc), asOf, { ccy });
        }
        // Relative strength: asset / benchmark, rebased to 1 at the start of the shared window.
        let rs: { date: string; value: number }[] = [];
        if (bench.length) {
          const bm = new Map(bench.map((b) => [b.date, b.close]));
          const common = bars.filter((b) => bm.has(b.date));
          if (common.length > 130) {
            const firstDate = common[0].date, lastDate = common[common.length - 1].date;
            // Non-common dates still belong to the underlying paths. In
            // particular, a zero between common dates cannot be bridged.
            const validAssetPath = bars.every((b) => b.date < firstDate || b.date > lastDate || (Number.isFinite(b.close) && (b.date === lastDate ? b.close >= 0 : b.close > 0)));
            const validBenchmarkPath = bench.every((b) => b.date < firstDate || b.date > lastDate || (Number.isFinite(b.close) && b.close > 0));
            const base = common[0].close / bm.get(common[0].date)!;
            const values = common.map((b) => ({ date: b.date, value: b.close / bm.get(b.date)! / base }));
            if (validAssetPath && validBenchmarkPath && base > 0 && Number.isFinite(base) && values.every((point) => Number.isFinite(point.value))) {
              rs = values;
              const at = (n: number) => rs[rs.length - 1 - n]?.value;
              const lastRs = rs[rs.length - 1].value;
              if (at(63)) F(id, `相对 ${benchSymbol} 强弱·3 个月变化`, lastRs / at(63)! - 1, 'pct', calc(priceSrc));
              if (at(126)) F(id, `相对 ${benchSymbol} 强弱·6 个月变化`, lastRs / at(126)! - 1, 'pct', calc(priceSrc));
              rs = rs.filter((_, i) => i % Math.max(1, Math.floor(rs.length / 500)) === 0);
            } else sheet.miss(id, '相对强弱', '资产或基准价格路径无法定义完整相对强弱；保留原始行情');
          }
        }
        let rolling: { date: string; beta: number; corr: number }[] = [];
        if (rel && rel.a.length > 126) {
          const rb = rollingBeta(rel.a, rel.b, 63);
          rolling = rb.map((x, i) => ({ date: rel.dates[i + 62], ...x })).filter((_, i, arr) => i % Math.max(1, Math.floor(arr.length / 400)) === 0);
          const betas = rb.map((x) => x.beta).filter(Number.isFinite);
          if (betas.length) { F(id, `63 日滚动 beta（最新，相对 ${benchSymbol}）`, betas[betas.length - 1], 'ratio', calc(priceSrc)); F(id, '63 日滚动 beta 区间低点', Math.min(...betas), 'ratio', calc(priceSrc)); F(id, '63 日滚动 beta 区间高点', Math.max(...betas), 'ratio', calc(priceSrc)); }
        }
        if (relStats && benchSymbol) {
          F(id, `相对 ${benchSymbol} 的 beta`, relStats.beta, 'ratio', calc(priceSrc)); F(id, `与 ${benchSymbol} 的相关系数`, relStats.correlation, 'ratio', calc(priceSrc));
          const bhr = horizonReturns(toPoints(bench));
          if (hr['1Y'] && bhr['1Y']) {
            F(id, `${benchSymbol} 1Y 收益`, bhr['1Y'].return, 'pct', `代码计算（基于 ${benchSrc}，${bhr['1Y'].from} 至 ${last(bench).date}）`, benchAsOf);
            if (hr['1Y'].from === bhr['1Y'].from && lastBar.date === last(bench).date) {
              F(id, `1Y 相对 ${benchSymbol} 超额`, hr['1Y'].return - bhr['1Y'].return, 'pp', `代码计算（资产与基准共同区间 ${hr['1Y'].from} 至 ${lastBar.date}）`);
            } else {
              sheet.miss(id, `1Y 相对 ${benchSymbol} 超额`, '资产和基准的一年收益起止日期不同，无法直接比较；请检查两者行情覆盖');
            }
          }
        }
        const thin = asset.type !== 'fx' && !isYield && closes.slice(-20).every((value) => value >= 0) && dollarVol < 1_000_000;
        if (thin) sheet.miss(id, '流动性', '近 20 日日均成交额低于 100 万美元，价格和指标受冲击成本影响大');
        sections.push({ id, label: sectionLabels[id], available: true, sources: [priceSrc], data: {
          series: bars.map((b) => ({ date: b.date, close: b.close, volume: b.volume })), bench: bench.length ? { symbol: benchSymbol, series: toPoints(bench) } : null,
          horizons: hr, drawdown: { series: dd.series.filter((_, i) => i % Math.max(1, Math.floor(dd.series.length / 600)) === 0), episodes: dd.episodes, current: dd.current },
          volRegime: vr, high52: hi52, low52: lo52, relative: relStats, thinLiquidity: thin, isYield, rolling, rs,
        } });
      }

      if (id === 'technical') {
        if (bars.length < 60) { unavailable(id, `历史太短（${bars.length} 个交易日），技术指标至少需要 60 天`); continue; }
        const s20 = sma(closes, 20), s50 = sma(closes, 50), s200 = sma(closes, 200), e21 = ema(closes, 21);
        const r = rsi(closes), m = macd(closes), bb = bollinger(closes), a = atr(bars), ad = adx(bars), st = stochastic(bars), ob = obv(bars);
        const zones = supportResistance(bars.slice(-500));
        const tr = trendRegime(closes);
        const price = last(closes);
        F(id, 'RSI(14)', lastFinite(r), 'score', calc(priceSrc));
        F(id, 'MACD 柱', lastFinite(m.histogram), 'level', calc(priceSrc));
        F(id, '布林带 %B', lastFinite(bb.pctB), 'ratio', calc(priceSrc));
        F(id, '布林带宽度', lastFinite(bb.width), 'pct', calc(priceSrc));
        F(id, 'ATR(14)', lastFinite(a), isYield ? 'level' : 'price', calc(priceSrc), asOf, { ccy });
        if (!isYield) F(id, 'ATR 占价格比例', price > 0 ? lastFinite(a) / price : NaN, 'pct', calc(priceSrc));
        F(id, 'ADX(14)', lastFinite(ad), 'score', calc(priceSrc));
        F(id, '随机指标 %K', lastFinite(st.k), 'score', calc(priceSrc));
        if (Number.isFinite(lastFinite(s50))) F(id, '50 日均线', lastFinite(s50), isYield ? 'level' : 'price', calc(priceSrc), asOf, { ccy });
        if (Number.isFinite(lastFinite(s200))) { F(id, '200 日均线', lastFinite(s200), isYield ? 'level' : 'price', calc(priceSrc), asOf, { ccy }); F(id, '价格相对 200 日均线', lastFinite(s200) > 0 && price >= 0 ? price / lastFinite(s200) - 1 : NaN, 'pct', calc(priceSrc)); }
        if (tr) F(id, '200 日均线 20 日斜率', tr.slope200, 'pct', calc(priceSrc));
        if (bars.some((b) => b.volume > 0)) {
          const obvChange = ob.length > 60 ? ob[ob.length - 1] - ob[ob.length - 61] : NaN;
          const vol20 = mean(bars.slice(-20).map((b) => b.volume)), vol120 = mean(bars.slice(-120).map((b) => b.volume));
          F(id, '20 日均量 / 120 日均量', vol20 / vol120, 'ratio', calc(priceSrc));
          if (Number.isFinite(obvChange)) F(id, 'OBV 近 60 日变化方向（1 为上升，-1 为下降）', Math.sign(obvChange), 'count', calc(priceSrc));
        }
        zones.forEach((z, i) => F(id, `${z.kind === 'support' ? '支撑' : '阻力'}区 ${i + 1} 中值（${z.touches} 次触及）`, z.mid, isYield ? 'level' : 'price', calc(priceSrc), asOf, { ccy }));
        // Reliability on this asset: each rule's backtest with stated costs, versus buy-and-hold.
        const rules: SignalRule[] = ['price_above_200', 'sma_cross_50_200', 'rsi_30_70', 'macd_cross', 'bollinger_revert'];
        const ruleLabel: Record<SignalRule, string> = { price_above_200: '价格在 200 日均线上方持有', sma_cross_50_200: '50/200 日均线金叉持有', rsi_30_70: 'RSI 低于 30 买入、高于 70 卖出', macd_cross: 'MACD 在信号线上方持有', bollinger_revert: '跌破布林下轨买入、回到中轨卖出' };
        const percentagePath = closes.every((value, index) => Number.isFinite(value) && (value > 0 || (value === 0 && index === closes.length - 1)));
        if (!isYield && !percentagePath) sheet.miss(id, '回测与信号收益', '价格路径含零或负数，无法定义完整的百分比收益路径；保留价格和其他技术指标');
        const backtests = isYield || !percentagePath ? [] : rules.map((rule) => ({ rule, label: ruleLabel[rule], ...backtestPositions(bars, rulePositions(bars, rule), defaultCosts, periods) }));
        for (const b of backtests) {
          F(id, `回测·${b.label}·总收益`, b.totalReturn, 'pct', calc(priceSrc)); F(id, `回测·${b.label}·最大回撤`, b.maxDrawdown, 'pct', calc(priceSrc));
          F(id, `回测·${b.label}·交易次数`, b.trades, 'count', calc(priceSrc)); if (b.trades) F(id, `回测·${b.label}·胜率`, b.winRate, 'pct', calc(priceSrc));
        }
        if (backtests[0]) {
          F(id, '回测·买入持有·总收益', backtests[0].buyHold.totalReturn, 'pct', calc(priceSrc)); F(id, '回测·买入持有·最大回撤', backtests[0].buyHold.maxDrawdown, 'pct', calc(priceSrc));
          // Comparisons precomputed so explanations never do arithmetic.
          for (const b of backtests) { F(id, `回测·${b.label}·相对买入持有的总收益差`, b.totalReturn - b.buyHold.totalReturn, 'pp', calc(priceSrc)); F(id, `回测·${b.label}·相对买入持有的最大回撤差`, b.maxDrawdown - b.buyHold.maxDrawdown, 'pp', calc(priceSrc)); }
        }
        F(id, '回测成本假设（单边，基点）', defaultCosts.feeBps + defaultCosts.slippageBps, 'bp', '假设');
        F(id, '信号统计可靠性门槛（样本数，低于此数视为不可靠）', 10, 'count', '代码规则');
        for (const [l, v] of [['RSI 超买阈值', 70], ['RSI 超卖阈值', 30], ['ADX 强趋势阈值', 25], ['ADX 无趋势阈值', 20], ['随机指标超买阈值', 80], ['随机指标超卖阈值', 20]] as const) F(id, `指标惯例·${l}`, v, 'score', '指标惯例（Wilder、Lane 等常用阈值）', asOf);
        const studies = isYield || !percentagePath ? [] : [
          { label: 'RSI 低于 30 后 20 日', ...signalStudy(bars, r.map((x) => x < 30), 20) },
          { label: 'RSI 高于 70 后 20 日', ...signalStudy(bars, r.map((x) => x > 70), 20) },
          { label: '收盘跌破布林下轨后 20 日', ...signalStudy(bars, closes.map((c, i) => c < bb.lower[i]), 20) },
          { label: '站上 200 日均线后 60 日', ...signalStudy(bars, closes.map((c, i) => i > 0 && c > s200[i] && closes[i - 1] <= s200[i - 1]), 60) },
        ];
        for (const s of studies) {
          F(id, `信号统计·${s.label}·样本数`, s.signals, 'count', calc(priceSrc));
          if (s.signals) { F(id, `信号统计·${s.label}·上涨概率`, s.hitRate, 'pct', calc(priceSrc)); F(id, `信号统计·${s.label}·平均收益`, s.meanForward, 'pct', calc(priceSrc)); }
          F(id, `信号统计·${s.label}·全部交易日基准上涨概率`, s.baseHitRate, 'pct', calc(priceSrc));
          if (s.signals) F(id, `信号统计·${s.label}·上涨概率相对基准差`, s.hitRate - s.baseHitRate, 'pp', calc(priceSrc));
        }
        const step = Math.max(1, Math.floor(bars.length / 750));
        sections.push({ id, label: sectionLabels[id], available: true, sources: [priceSrc], data: {
          trend: tr ? { ...tr, crossDate: tr.cross ? bars[tr.cross.index]?.date ?? null : null } : null, zones, backtests: backtests.map(({ equity, ...b }) => ({ ...b, equity: equity.filter((_, i) => i % step === 0) })), studies,
          chart: bars.map((b, i) => ({ date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, sma20: s20[i], sma50: s50[i], sma200: s200[i], ema21: e21[i], bbU: bb.upper[i], bbL: bb.lower[i], rsi: r[i], macd: m.macd[i], signal: m.signal[i], hist: m.histogram[i] })).slice(-750),
          costs: defaultCosts,
        } });
      }

      if (id === 'fundamentals' || id === 'valuation') {
        if (sections.some((s) => s.id === id)) continue;
        let st: Statement[] = [], quarterly: Statement[] = [], shares: number | null = null, src = '', stAsOf = '', statementCurrency = 'USD';
        try {
          const s = await data.statements(asset.symbol);
          statementCurrency = s.data.currency ?? 'USD';
          st = s.data.annual; quarterly = s.data.quarterly; shares = s.data.sharesOutstanding; src = s.source; stAsOf = s.asOf;
          if (!sources.some((x) => x.label === s.source)) note('fundamentals', s, 'statements');
          if (!asset.name) asset.name = s.data.name;
        } catch (e) { attempts.statements = (e as any).attempts ?? []; unavailable(id, errMsg(e)); continue; }
        if (st.length < 2) { unavailable(id, 'EDGAR 里可用的年报不足两年'); continue; }
        let ym = yearMetrics(st);
        let ly = last(st), lm = last(ym);
        if (id === 'fundamentals') {
          let nativeMarketCap: number | null = null;
          let marketCapSource = `代码计算（${src} + ${priceSrc}）`;
          const shareRatio = opts.sharesPerUnit ?? shareRatios[asset.symbol] ?? (statementCurrency === 'USD' ? 1 : null);
          const marketShares = shares ?? ly.sharesOutstanding ?? ly.sharesDiluted;
          if (marketShares && marketShares > 0 && bars.length && shareRatio && Number.isFinite(last(closes)) && last(closes) >= 0) {
            try {
              let usdRate = 1;
              if (statementCurrency !== 'USD') {
                const rates = await valuationFx(data, statementCurrency, from), point = rates.rateAt(asOf);
                if (!point) throw new Error('报价日前没有有效汇率');
                usdRate = point.value;
                note(id, rates, `fx:${statementCurrency}USD`);
                sheet.add(id, `${statementCurrency}/USD市值折算汇率`, usdRate, 'ratio', rates.source, point.date);
                marketCapSource += `，按${point.date} ${rates.source}换回${statementCurrency}`;
              }
              nativeMarketCap = (marketShares / shareRatio) * last(closes) / usdRate;
              sheet.add(id, '每份上市证券对应普通股数量', shareRatio, 'ratio', opts.sharesPerUnit !== undefined || shareRatios[asset.symbol] !== undefined ? '用户提供的上市证券换算比例' : '现有股本口径：1股/份', asOf);
            } catch (error) { sheet.miss(id, '报表与行情交叉指标', errMsg(error)); }
          } else if (bars.length && (!Number.isFinite(last(closes)) || last(closes) < 0)) sheet.miss(id, '报表与行情交叉指标', '非有限或负价格不能用于股票市值和股东收益率；原始行情仍可查看');
          else if (statementCurrency !== 'USD' && !shareRatio) sheet.miss(id, '报表与行情交叉指标', '缺少每份上市证券对应的普通股数量，未猜测ADR/ADS换算比例');
          const S = (label: string, v: number | null | undefined, unit: Parameters<FactSheet['add']>[3], date = ly.end) => sheet.add(id, label, v, unit, src, date, unit === 'money' ? { ccy: statementCurrency } : {});
          for (const y of ym.slice(-5)) {
            const row = st.find((x) => x.end === y.end)!;
            S(`${y.fiscalYear} 财年营收`, row.revenue, 'money', y.end); S(`${y.fiscalYear} 财年净利润`, row.netIncome, 'money', y.end);
            S(`${y.fiscalYear} 财年营收增速`, y.revenueGrowth, 'pct', y.end); S(`${y.fiscalYear} 财年毛利率`, y.grossMargin, 'pct', y.end);
            S(`${y.fiscalYear} 财年经营利润率`, y.operatingMargin, 'pct', y.end); S(`${y.fiscalYear} 财年自由现金流`, y.fcf, 'money', y.end);
            S(`${y.fiscalYear} 财年 ROIC`, y.roic, 'pct', y.end);
          }
          S('最新财年 ROE', lm.roe, 'pct'); S('最新财年 ROA', lm.roa, 'pct');
          // Shareholder returns: dividends and buybacks against earnings, free cash flow and market value.
          const divs = ly.dividendsPaid !== null && ly.dividendsPaid !== undefined ? Math.abs(ly.dividendsPaid) : null, bb = ly.buybacks !== null && ly.buybacks !== undefined ? Math.abs(ly.buybacks) : null;
          if (divs !== null && ly.netIncome && ly.netIncome > 0) S('分红支付率（分红/净利润）', divs / ly.netIncome, 'pct');
          if ((divs !== null || bb !== null) && lm.fcf && lm.fcf > 0) S('股东回报占自由现金流（分红+回购）/FCF', ((divs ?? 0) + (bb ?? 0)) / lm.fcf, 'pct');
          const mcapF = nativeMarketCap;
          if (mcapF && bb !== null) sheet.add(id, '回购收益率（回购/市值）', bb / mcapF, 'pct', marketCapSource, asOf);
          if (mcapF && (divs !== null || bb !== null)) sheet.add(id, '股东收益率（分红+回购）/市值', ((divs ?? 0) + (bb ?? 0)) / mcapF, 'pct', marketCapSource, asOf);
          // DuPont: ROE = net margin × asset turnover × equity multiplier.
          if (ly.revenue && ly.totalAssets && ly.equity && ly.equity > 0) {
            S('杜邦拆解·净利率', lm.netMargin, 'pct'); S('杜邦拆解·资产周转率（营收/总资产）', ly.revenue / ly.totalAssets, 'ratio'); S('杜邦拆解·权益乘数（总资产/股东权益）', ly.totalAssets / ly.equity, 'ratio');
            if (st.length >= 2) { const py = st[st.length - 2]; if (ly.fiscalYear === py.fiscalYear + 1 && py.revenue && py.totalAssets && py.equity && py.equity > 0 && py.netIncome !== null && py.netIncome !== undefined) { S('杜邦拆解·上一财年净利率', py.netIncome / py.revenue, 'pct', py.end); S('杜邦拆解·上一财年资产周转率', py.revenue / py.totalAssets, 'ratio', py.end); S('杜邦拆解·上一财年权益乘数', py.totalAssets / py.equity, 'ratio', py.end); } }
          } S('最新财年净利率', lm.netMargin, 'pct'); S('最新财年自由现金流率', lm.fcfMargin, 'pct');
          S('债务/股东权益', lm.debtToEquity, 'ratio'); S('净债务', lm.netDebt, 'money'); S('净债务/EBITDA', lm.netDebtToEbitda, 'x');
          S('流动比率', lm.currentRatio, 'ratio'); S('速动比率', lm.quickRatio, 'ratio'); S('利息保障倍数', lm.interestCoverage, 'x');
          S('现金转化率（自由现金流/净利润）', lm.cashConversion, 'ratio'); S('应计比率', lm.accrualRatio, 'pct'); S('股权激励/营收', lm.sbcToRevenue, 'pct');
          S('稀释股本年变化', lm.shareChange, 'pct'); S('应收账款周转天数', lm.dso, 'days'); S('存货周转天数', lm.inventoryDays, 'days'); S('资本开支/营收', lm.capexToRevenue, 'pct');
          const rc = fieldCagr(st.slice(-4), 'revenue'), nc = fieldCagr(st.slice(-4), 'netIncome');
          S('近 3 年营收年复合增速', rc, 'pct'); S('近 3 年净利润年复合增速', nc, 'pct');
          const pf = piotroski(st);
          if (pf) { S('Piotroski F 分', pf.score, 'count'); S('Piotroski 可评项数', pf.of, 'count'); }
          const mcap = nativeMarketCap;
          const z = mcap ? altmanZ(ly, mcap) : null;
          if (z) sheet.add(id, 'Altman Z 值', z.z, 'score', marketCapSource, asOf);
          const flags = redFlags(st);
          flags.forEach((f, i) => Object.entries(f.values).forEach(([k, v]) => S(`警示 ${i + 1}（${f.message}）·${k}`, v, Math.abs(v) < 5 && !/equity|netIncome|fcf/.test(k) ? 'pct' : 'money')));
          const t0 = ttm(st, quarterly), t1 = ttm(st, quarterly, 4);
          if (t0 && t0.end > ly.end) {
            const T = (label: string, v: number | null | undefined, unit: Parameters<FactSheet['add']>[3] = 'money') => sheet.add(id, label, v, unit, `代码计算（${src} 季报，第四季度 = 全年 − 前三季度）`, t0.end, unit === 'money' ? { ccy: statementCurrency } : {});
            T(`近 12 个月营收（截至 ${t0.end}）`, t0.revenue); T(`近 12 个月净利润（截至 ${t0.end}）`, t0.netIncome); T(`近 12 个月自由现金流（截至 ${t0.end}）`, t0.fcf);
            if (t0.revenue && t0.operatingIncome !== null) T('近 12 个月经营利润率', t0.operatingIncome / t0.revenue, 'pct');
            if (t1 && t1.revenue && t0.revenue) T('近 12 个月营收同比（对比上一个 12 个月）', t0.revenue / t1.revenue - 1, 'pct');
          }
          const lq = last(quarterly);
          if (lq) { sheet.add(id, '最近一季营收', lq.revenue, 'money', src, lq.end, { ccy: statementCurrency }); sheet.add(id, '最近一季净利润', lq.netIncome, 'money', src, lq.end, { ccy: statementCurrency }); }
          let insider: { form4_90d: number; latest: string | null } | null = null;
          try {
            const fl = await data.filings(asset.symbol);
            const f4 = fl.data.filings.filter((f) => f.form === '4' && f.date >= yearsAgo(0.25));
            insider = { form4_90d: f4.length, latest: f4[0]?.date ?? null };
            sheet.add(id, '近 90 天内部人交易申报（Form 4）份数', f4.length, 'count', fl.source, fl.asOf);
          } catch (e) { sheet.miss(id, '内部人交易', errMsg(e)); }
          sheet.miss(id, '机构持股明细', '免费官方数据源不提供结构化的 13F 汇总，未纳入');
          sections.push({ id, label: sectionLabels[id], available: true, sources: [src], data: { currency: statementCurrency, years: ym, statements: st.slice(-8), quarterly: quarterly.slice(-6), piotroski: pf, altman: z, flags, insider, asOf: stAsOf } });
        } else {
          if (noPrices) { unavailable(id, '估值需要当前价格，但行情不可用'); continue; }
          const nativeAnnual = st;
          const nativeShares = shares;
          const nativeStatementSource = src;
          const selectedShareRatio = opts.sharesPerUnit ?? shareRatios[asset.symbol];
          const shareRatio = selectedShareRatio ?? 1;
          let fx: Awaited<ReturnType<typeof valuationFx>> | null = null;
          if (statementCurrency !== 'USD') {
            if (selectedShareRatio === undefined) { unavailable(id, `报表使用${statementCurrency}，需提供每份上市证券对应的普通股数量（普通股为1，ADR/ADS按实际比例），以对齐报表股本与美元行情`); continue; }
            try {
              fx = await valuationFx(data, statementCurrency, from);
              const point = fx.rateAt(asOf);
              if (!point) throw new Error('报价日之前没有有效汇率');
              note(id, fx, `fx:${statementCurrency}USD`);
              sheet.add(id, `${statementCurrency}/USD估值折算汇率`, point.value, 'ratio', fx.source, point.date);
              st = valuationStatements(st, point.value, shareRatio);
              quarterly = valuationStatements(quarterly, point.value, shareRatio);
              src = `${src}（金额按${point.date} ${fx.source}折算USD）`;
            } catch (error) { unavailable(id, `估值缺少${statementCurrency}/USD汇率：${errMsg(error)}`); continue; }
          } else {
            st = valuationStatements(st, 1, shareRatio);
            quarterly = valuationStatements(quarterly, 1, shareRatio);
          }
          if (shares !== null) shares /= shareRatio;
          ym = yearMetrics(st); ly = last(st); lm = last(ym);
          sheet.add(id, '每份上市证券对应普通股数量', shareRatio, 'ratio', selectedShareRatio === undefined ? '现有股本口径：1股/份' : '用户提供的上市证券换算比例', asOf);
          const price = last(closes);
          const sh = ly.sharesDiluted ?? shares;
          if (price < 0) { unavailable(id, '负价格无法用于股票市值和倍数估值；原始行情仍可查看'); continue; }
          if (!sh) { unavailable(id, '缺少股本数据'); continue; }
          const mcap = price * (shares ?? sh);
          const ebitda = ly.operatingIncome !== null && ly.operatingIncome !== undefined && ly.da !== null && ly.da !== undefined ? ly.operatingIncome + ly.da : null;
          const ev = mcap + (lm.netDebt ?? 0);
          const V = (label: string, v: number | null | undefined, unit: Parameters<FactSheet['add']>[3], s = `代码计算（${priceSrc} 价格 + ${src}）`) => sheet.add(id, label, v, unit, s, asOf, unit === 'money' || unit === 'price' ? { ccy: 'USD' } : {});
          const pe = ly.netIncome && ly.netIncome > 0 ? mcap / ly.netIncome : null;
          V('总市值', mcap, 'money'); V('企业价值 EV', ev, 'money');
          V('市盈率（最新财年）', pe, 'x'); V('市销率', ly.revenue ? mcap / ly.revenue : null, 'x');
          V('市现率（P/FCF）', lm.fcf && lm.fcf > 0 ? mcap / lm.fcf : null, 'x'); V('EV/EBITDA', ebitda && ebitda > 0 ? ev / ebitda : null, 'x');
          V('EV/营收', ly.revenue ? ev / ly.revenue : null, 'x'); V('自由现金流收益率', lm.fcf ? lm.fcf / mcap : null, 'pct'); V('盈利收益率', ly.netIncome ? ly.netIncome / mcap : null, 'pct');
          if (!pe) sheet.miss(id, '市盈率', '最新财年净利润为负或缺失，市盈率没有意义');
          // Multiples at each past fiscal year end, using the price on that date.
          const priceAt = (d: string) => [...bars].reverse().find((b) => b.date <= d) ?? null;
          const historicalMultiple = (y: Statement, denominator: 'netIncome' | 'revenue') => {
            const bar = priceAt(y.end), amount = y[denominator], units = (y.sharesDiluted ?? nativeShares);
            const rate = statementCurrency === 'USD' ? 1 : bar ? fx?.rateAt(bar.date)?.value : null;
            return bar && Number.isFinite(bar.close) && bar.close >= 0 && amount && amount > 0 && units && rate ? bar.close * (units / shareRatio) / (amount * rate) : NaN;
          };
          const histPe = nativeAnnual.slice(0, -1).map((y) => historicalMultiple(y, 'netIncome')).filter(Number.isFinite);
          const peHist = pe ? multipleVsHistory(pe, histPe) : null;
          const histPs = nativeAnnual.slice(0, -1).map((y) => historicalMultiple(y, 'revenue')).filter(Number.isFinite);
          const psNow = ly.revenue ? mcap / ly.revenue : null;
          const psHist = psNow ? multipleVsHistory(psNow, histPs) : null;
          const historySource = `代码计算（${priceSrc}历史价格 + ${nativeStatementSource}原币报表${fx ? `，${fx.source}按各历史报价日折算USD` : ''}）`;
          if (psHist) { V('历史市销率中位数（财年末）', psHist.median, 'x', historySource); V('当前市销率在历史中的分位', psHist.percentile, 'pct', historySource); }
          if (peHist) { V('历史市盈率中位数（财年末）', peHist.median, 'x', historySource); V('当前市盈率在历史中的分位', peHist.percentile, 'pct', historySource); V('历史市盈率样本数', peHist.observations, 'count', historySource); }
          else sheet.miss(id, '市盈率历史对比', '行情覆盖的财年少于 4 个，无法比较');
          // Peers.
          const peerRows: { symbol: string; pe: number | null; ps: number | null; source: string; asOf: string }[] = [];
          for (const peer of (opts.peers ?? []).slice(0, 5)) {
            try {
              const [ps, pp] = await Promise.all([data.statements(peer), data.prices(classify(peer), yearsAgo(0.1))]);
              const currency = ps.data.currency ?? 'USD';
              const ratio = shareRatios[classify(peer).symbol] ?? (currency === 'USD' ? 1 : null);
              if (!ratio) throw new Error(`同行${peer}缺少上市份额换算比例，未猜测ADR/ADS股本`);
              const py = last(ps.data.annual), quote = last(pp.data);
              if (!py || !quote) throw new Error('同行缺少年报或行情');
              if (!Number.isFinite(quote.close) || quote.close < 0) throw new Error('同行价格为负或非有限值，无法计算股票市值和估值倍数');
              let rate = 1;
              let peerSource = `代码计算（${ps.source} + ${pp.source}）`;
              if (currency !== 'USD') {
                const rates = await valuationFx(data, currency, yearsAgo(0.1)), point = rates.rateAt(quote.date);
                if (!point) throw new Error(`同行${peer}报价日之前缺少${currency}/USD汇率`);
                rate = point.value; note(id, rates, `fx:${peer}`);
                peerSource += `，${currency}/USD按${point.date} ${rates.source}折算`;
                sheet.add(id, `同行${peer} ${currency}/USD折算汇率`, rate, 'ratio', rates.source, point.date);
              }
              const psh = py.sharesDiluted ?? ps.data.sharesOutstanding;
              const pm = psh ? quote.close * (psh / ratio) : null;
              sheet.add(id, `同行${peer}每上市份对应普通股数量`, ratio, 'ratio', shareRatios[classify(peer).symbol] === undefined ? '现有股本口径：1股/份' : '用户提供的上市证券换算比例', quote.date);
              peerRows.push({ symbol: peer, pe: pm && py.netIncome && py.netIncome > 0 ? pm / (py.netIncome * rate) : null, ps: pm && py.revenue ? pm / (py.revenue * rate) : null, source: peerSource, asOf: quote.date });
            } catch (e) { sheet.miss(id, `同行 ${peer}`, errMsg(e)); }
          }
          const peerPe = pe ? multipleVsPeers(pe, peerRows.filter((p) => p.pe).map((p) => ({ symbol: p.symbol, value: p.pe! }))) : null;
          peerRows.forEach((p) => { sheet.add(id, `同行 ${p.symbol} 市盈率`, p.pe, 'x', p.source, p.asOf); sheet.add(id, `同行 ${p.symbol} 市销率`, p.ps, 'x', p.source, p.asOf); });
          if (peerPe) { V('同行市盈率中位数', peerPe.peerMedian, 'x'); V('相对同行市盈率溢价', peerPe.premium, 'pct'); }
          if (!opts.peers?.length) sheet.miss(id, '同行对比', '没有指定同行；在分析设置里填写 2–5 个同行代码即可对比');
          // DCF with every assumption registered as a fact.
          let rf: number | null = null;
          try { const t = await data.macro('rate10y', yearsAgo(0.1)); rf = last(t.data).value / 100; sheet.add(id, '10 年期美债收益率（无风险利率）', rf, 'pct', t.source, t.asOf); } catch (e) { sheet.miss(id, '无风险利率', errMsg(e)); }
          if (rf !== null) {
            if (lm.fcf) V('自由现金流收益率 − 10 年期美债收益率', lm.fcf / mcap - rf, 'pp');
            if (ly.netIncome) V('盈利收益率 − 10 年期美债收益率', ly.netIncome / mcap - rf, 'pp');
          }
          const t0 = ttm(st, quarterly);
          if (t0 && t0.end > ly.end) {
            const Vt = (label: string, v: number | null) => sheet.add(id, label, v, 'x', `代码计算（${priceSrc} 价格 + ${src} 近 12 个月）`, asOf);
            Vt(`市盈率（近 12 个月，截至 ${t0.end}）`, t0.netIncome && t0.netIncome > 0 ? mcap / t0.netIncome : null);
            Vt(`市销率（近 12 个月，截至 ${t0.end}）`, t0.revenue ? mcap / t0.revenue : null);
            if (t0.fcf) {
              sheet.add(id, `自由现金流收益率（近 12 个月，截至 ${t0.end}）`, t0.fcf / mcap, 'pct', `代码计算（${priceSrc} 价格 + ${src} 近 12 个月）`, asOf);
              if (rf !== null) sheet.add(id, `自由现金流收益率（近 12 个月）− 10 年期美债收益率`, t0.fcf / mcap - rf, 'pp', '代码计算', asOf);
            }
          }
          const beta = relStats?.beta && Number.isFinite(relStats.beta) ? relStats.beta : 1;
          const erp = 0.05;
          const coc = costOfCapital({ riskFree: rf ?? 0.042, beta, equityPremium: erp, equityValue: mcap, debtValue: Math.max(0, ly.debt ?? 0), costOfDebt: (rf ?? 0.042) + 0.015, taxRate: 0.21 });
          const wacc = Math.min(0.14, Math.max(0.06, coc.wacc));
          if (lm.roic !== null) V('ROIC − WACC（资本回报相对资本成本）', lm.roic - wacc, 'pp');
          const g0raw = fieldCagr(st.slice(-4), 'revenue') ?? 0.04;
          const g0 = Math.min(0.25, Math.max(-0.05, g0raw));
          const tg = 0.025, years = 10;
          const growth = Array.from({ length: years }, (_, i) => g0 + ((tg - g0) * i) / (years - 1));
          const fcf0 = lm.fcf;
          const assumptions = { fcf0, startGrowth: g0, terminalGrowth: tg, years, wacc, riskFree: rf ?? 0.042, riskFreeAssumed: rf === null, beta, equityPremium: erp, netDebt: lm.netDebt ?? 0, shares: sh, taxRate: 0.21 };
          if (g0raw !== g0) V('DCF 假设·起始增速被区间限制调整的幅度（限制后 − 近 3 年实际）', g0 - g0raw, 'pp');
          V('DCF 假设·基期自由现金流', fcf0, 'money'); V('DCF 假设·起始增速（近 3 年营收复合增速，限制在 -5% 到 25%）', g0, 'pct'); V('DCF 假设·永续增长率', tg, 'pct', '假设');
          V('DCF 假设·预测年数', years, 'count', '假设'); V('DCF 假设·折现率（WACC，限制在 6% 到 14%）', wacc, 'pct'); V('DCF 假设·股权风险溢价', erp, 'pct', '假设'); V('DCF 假设·beta', beta, 'ratio');
          let dcfOut = null as null | ReturnType<typeof dcf>, grid = null as null | ReturnType<typeof dcfGrid>, rev = null as null | ReturnType<typeof reverseDcf>;
          const dcfShares = typeof sh === 'number' && Number.isFinite(sh) && sh > 0 ? sh : null;
          if (fcf0 && fcf0 > 0 && dcfShares !== null) {
            try {
              const result = dcf({ fcf0, growth, wacc, terminalGrowth: tg, netDebt: lm.netDebt ?? 0, shares: dcfShares });
              const finiteFlows = result.flows.every((flow) => Number.isFinite(flow.fcf) && Number.isFinite(flow.discount) && Number.isFinite(flow.pv));
              const finiteResult = finiteFlows && Number.isFinite(result.enterpriseValue) && Number.isFinite(result.equityValue)
                && Number.isFinite(result.terminalValue) && Number.isFinite(result.terminalPv) && Number.isFinite(result.perShare)
                && Number.isFinite(result.terminalShare) && !(result.perShare === 0 && result.equityValue !== 0);
              if (!finiteResult) {
                sheet.miss(id, 'DCF', 'SEC EDGAR XBRL 股数或估值计算超出可表示范围，DCF 每股价值不可用；请核对稀释股数及其单位，其他估值指标仍可参考');
              } else {
                dcfOut = result;
                V('DCF 每股价值（基准假设）', dcfOut.perShare, 'price'); V('DCF 每股价值相对现价', dcfOut.perShare / price - 1, 'pct'); V('终值占企业价值比例', dcfOut.terminalShare, 'pct');
                const waccs = [-0.02, -0.01, 0, 0.01, 0.02].map((d) => Math.round((wacc + d) * 1000) / 1000), tgs = [0.015, 0.02, 0.025, 0.03, 0.035];
                grid = dcfGrid({ fcf0, growth, wacc, terminalGrowth: tg, netDebt: lm.netDebt ?? 0, shares: dcfShares }, waccs, tgs);
                grid.forEach((r) => r.row.forEach((c) => V(`敏感性·折现率 ${(r.wacc * 100).toFixed(1)}%·永续增长 ${(c.terminalGrowth * 100).toFixed(1)}%·每股价值`, c.perShare, 'price')));
                rev = reverseDcf({ fcf0, wacc, terminalGrowth: tg, netDebt: lm.netDebt ?? 0, shares: dcfShares, price, years });
                if (rev.solvable) { V('反向 DCF：现价隐含的 10 年自由现金流年增速', rev.impliedGrowth, 'pct'); V('反向 DCF 隐含增速 − 近 3 年营收实际复合增速', rev.impliedGrowth - g0raw, 'pp'); }
              }
            } catch (error) {
              sheet.miss(id, 'DCF', `SEC EDGAR XBRL 股数或估值计算不可用：${errMsg(error)}；其他估值指标仍可参考`);
            }
          } else if (!(fcf0 && fcf0 > 0)) sheet.miss(id, 'DCF', '最新财年自由现金流为负或缺失，DCF 不适用；请看市销率和同行对比');
          else sheet.miss(id, 'DCF', 'SEC EDGAR XBRL 稀释股数缺失、非有限、非正数或单位换算溢出，DCF 每股价值不可用；其他估值指标仍可参考');
          // Scenarios: bull/base/bear vary growth and discount rate; probabilities are the user's to set.
          const probs = opts.scenario?.probs ?? [0.25, 0.5, 0.25];
          const scenarioRows = dcfOut && fcf0 && fcf0 > 0 ? ([['看多', g0 + 0.04, wacc - 0.01], ['基准', g0, wacc], ['看空', g0 - 0.05, wacc + 0.015]] as const).map(([name, g, w], i) => {
            const gp = Array.from({ length: years }, (_, k) => g + ((tg - g) * k) / (years - 1));
            const result = dcf({ fcf0, growth: gp, wacc: w, terminalGrowth: tg, netDebt: lm.netDebt ?? 0, shares: dcfShares! });
            V(`情景·${name}·起始增速`, g, 'pct', '假设'); V(`情景·${name}·折现率`, w, 'pct', '假设'); V(`情景·${name}·概率（用户可调）`, probs[i], 'pct', '用户设定');
            return { name, growth: g, wacc: w, perShare: result.perShare, equityValue: result.equityValue, prob: probs[i] };
          }) : [];
          const scenariosValid = scenarioRows.every((scenario) => Number.isFinite(scenario.perShare) && Number.isFinite(scenario.equityValue)
            && !(scenario.perShare === 0 && scenario.equityValue !== 0));
          const scen = scenariosValid ? scenarioRows.map(({ equityValue: _equityValue, ...scenario }) => scenario) : [];
          if (scenarioRows.length && !scenariosValid) sheet.miss(id, '情景 DCF', 'SEC EDGAR XBRL 股数或情景估值超出可表示范围，情景每股价值不可用；其他估值指标仍可参考');
          scen.forEach((scenario) => V(`情景·${scenario.name}·每股价值`, scenario.perShare, 'price'));
          if (scen.length) V('情景加权每股价值', scen.reduce((s, x) => s + x.perShare * x.prob, 0), 'price');
          sections.push({ id, label: sectionLabels[id], available: true, sources: [priceSrc, src], data: { price, marketCap: mcap, ev, multiples: { pe, ps: ly.revenue ? mcap / ly.revenue : null, pfcf: lm.fcf && lm.fcf > 0 ? mcap / lm.fcf : null, evEbitda: ebitda && ebitda > 0 ? ev / ebitda : null }, peHistory: peHist, histPe, peers: peerRows, peerPe, assumptions, dcf: dcfOut, grid, reverse: rev, scenarios: scen } });
        }
      }

      if (id === 'options') {
        let chain: { underlying: number | null; contracts: ChainContract[]; expirations: string[] };
        let src: string, chAsOf: string;
        try { const c = await data.options(asset.priceSymbol, opts.expiry); chain = c.data; src = c.source; chAsOf = c.asOf; note('options', c, 'options'); }
        catch (e) { attempts.options = (e as any).attempts ?? []; unavailable(id, errMsg(e)); continue; }
        const S = chain.underlying ?? (bars.length ? last(closes) : null);
        if (S === null || !Number.isFinite(S) || S <= 0) { unavailable(id, '期权模型需要正的标的价格；原始行情仍可查看'); continue; }
        const day = chAsOf.slice(0, 10);
        if (src.startsWith('用户导入：')) {
        }
        let r = 0.042;
        try { const t = await data.macro('rate3m', yearsAgo(0.1)); r = last(t.data).value / 100; sheet.add(id, '3 个月美债收益率（期权定价无风险利率）', r, 'pct', t.source, t.asOf); } catch { sheet.add(id, '期权定价无风险利率（假设）', r, 'pct', '假设', day); }
        const enriched = enrichChain(chain.contracts, S, day, r, 0);
        const ts = termStructure(enriched, S, r);
        const exp = [...new Set(enriched.map((c) => c.expiry))].sort()[0];
        const sk = exp ? skew(enriched, exp, S) : null;
        const atmIv = ts[0]?.atmIv ?? NaN;
        const T = exp ? yearFrac(day, exp) : 0;
        const em = Number.isFinite(atmIv) && T > 0 ? expectedMove(S, atmIv, T) : null;
        const pcr = putCallRatios(chain.contracts);
        const mp = exp ? maxPain(chain.contracts, exp) : null;
        const hv30 = annualizedVol(rets.slice(asset.type === 'crypto' ? -30 : -21), periods);
        const O = (label: string, v: number | null | undefined, unit: Parameters<FactSheet['add']>[3], s = src) => sheet.add(id, label, v, unit, s, chAsOf, unit === 'price' ? { ccy: 'USD' } : {});
        O('期权链标的价格', S, 'price'); O('期权到期日数量', chain.expirations.length, 'count');
        if (exp) { O(`最近分析到期日距期权链数据日的天数（${exp}，数据日 ${day}）`, Math.round(T * 365), 'days', calc(src)); }
        O('平值隐含波动率', atmIv, 'pct', calc(src)); O('近 21 日实现波动率', hv30, 'pct', calc(priceSrc));
        if (Number.isFinite(atmIv) && hv30) O('隐含/实现波动率比', atmIv / hv30, 'ratio', calc(src));
        if (em) { O('到期前预期波动（±1σ，按平值 IV）', em.pct, 'pct', calc(src)); O('±1σ 下沿（对数正态，上下不对称）', em.low, 'price', calc(src)); O('±1σ 上沿（对数正态，上下不对称）', em.high, 'price', calc(src)); O('±1σ 下沿相对现价', em.low / S - 1, 'pct', calc(src)); O('±1σ 上沿相对现价', em.high / S - 1, 'pct', calc(src)); }
        if (sk) { O('25Δ 看跌 IV', sk.put25, 'pct', calc(src)); O('25Δ 看涨 IV', sk.call25, 'pct', calc(src)); O('风险逆转（25Δ 看涨 − 看跌）', sk.riskReversal, 'pp', calc(src)); O('蝶式（25Δ 均值 − 平值）', sk.butterfly, 'pp', calc(src)); }
        O('看跌/看涨成交量比', pcr.volume, 'ratio'); O('看跌/看涨持仓比', pcr.openInterest, 'ratio'); O('看涨总持仓', pcr.callOi, 'count'); O('看跌总持仓', pcr.putOi, 'count');
        if (mp && Number.isFinite(mp.strike)) O('最大痛点行权价', mp.strike, 'price', calc(src));
        ts.forEach((t) => O(`期限结构·${t.expiry}·平值 IV`, t.atmIv, 'pct', calc(src)));
        // IV rank needs a history of daily ATM IV; the app records one point per chain fetch and builds it up locally.
        if (Number.isFinite(atmIv)) await data.recordIv(asset.priceSymbol, day, atmIv, src);
        const ivHist = await data.ivHistory(asset.priceSymbol, yearsAgo(1));
        const rank = ivRank(atmIv, ivHist.map((h) => h.iv));
        if (Number.isFinite(rank.rank)) { O('IV 秩（近一年本地记录）', rank.rank, 'pct', calc('本地记录的每日平值 IV')); O('IV 分位（近一年本地记录）', rank.percentile, 'pct', calc('本地记录的每日平值 IV')); O('IV 历史记录天数', rank.observations, 'count', '本地记录'); }
        else sheet.miss(id, 'IV 秩与 IV 分位', `需要至少 20 天的每日隐含波动率记录；本机已记录 ${ivHist.length} 天，之后每次取期权链都会记一笔`);
        // Probability cone from the term structure (linear in variance between listed expiries, flat outside them).
        const ivAt = (days: number) => {
          if (!ts.length) return NaN;
          const pts = ts.map((t) => ({ d: t.days, v: t.atmIv * t.atmIv * t.T }));
          if (days <= pts[0].d) return ts[0].atmIv;
          if (days >= pts[pts.length - 1].d) return ts[ts.length - 1].atmIv;
          for (let i = 1; i < pts.length; i++) if (pts[i].d >= days) { const w = (days - pts[i - 1].d) / (pts[i].d - pts[i - 1].d); const tv = pts[i - 1].v + w * (pts[i].v - pts[i - 1].v); return Math.sqrt(tv / (days / 365)); }
          return NaN;
        };
        const cone = [7, 30, 90, 180].map((days) => { const iv = ivAt(days), T = days / 365; return { days, iv, low1: S * Math.exp(-iv * Math.sqrt(T)), high1: S * Math.exp(iv * Math.sqrt(T)), low2: S * Math.exp(-2 * iv * Math.sqrt(T)), high2: S * Math.exp(2 * iv * Math.sqrt(T)) }; }).filter((c) => Number.isFinite(c.iv));
        cone.forEach((c) => { O(`概率锥·${c.days} 天·隐含波动率`, c.iv, 'pct', calc(src)); O(`概率锥·${c.days} 天·±1σ 下沿`, c.low1, 'price', calc(src)); O(`概率锥·${c.days} 天·±1σ 上沿`, c.high1, 'price', calc(src)); });
        const illiquid = enriched.filter((c) => c.illiquid).length;
        O('流动性差的合约数（价差超过 25% 或无持仓）', illiquid, 'count', calc(src));
        sections.push({ id, label: sectionLabels[id], available: true, sources: [src], data: { cone, underlying: S, asOf: chAsOf, rate: r, expirations: chain.expirations, expiry: exp, chain: enriched.map(({ greeks, ...c }) => ({ ...c, delta: greeks?.delta ?? c.delta ?? null, gamma: greeks?.gamma ?? null, theta: greeks ? greeks.theta / 365 : null, vega: greeks ? greeks.vega / 100 : null })), termStructure: ts, skew: sk, expectedMove: em, pcr, maxPain: mp, hv30, atmIv } });
      }

      if (id === 'events') {
        const out: any = { filings: [], earnings: [], dividends: [], splits: [], macroDates: [] };
        if (['stock', 'reit', 'etf', 'fund'].includes(asset.type)) {
          try {
            const fl = await data.filings(asset.symbol);
            note('events', fl, 'filings');
            const key = fl.data.filings.filter((f) => ['10-K', '10-Q', '8-K', '20-F', '6-K', 'DEF 14A', 'S-1', 'S-3'].includes(f.form)).slice(0, 25);
            out.filings = key;
            // Earnings releases are 8-Ks with item 2.02; measure the price reaction around each.
            const earn = fl.data.filings.filter((f: Filing) => f.form === '8-K' && /2\.02/.test(f.items ?? '')).slice(0, 12);
            const reaction = (d: string, n: number) => {
              const i = bars.findIndex((b) => b.date >= d);
              if (i < 1 || i + n - 1 >= bars.length) return null;
              const path = bars.slice(i - 1, i + n);
              if (path.some((bar, index) => index < path.length - 1 ? bar.close <= 0 : bar.close < 0)) return null;
              const value = path[path.length - 1].close / path[0].close - 1;
              return Number.isFinite(value) ? value : null;
            };
            out.earnings = earn.map((f) => ({ date: f.date, move1d: reaction(f.date, 1), move5d: reaction(f.date, 5), url: f.url }));
            const moves = out.earnings.map((e: any) => e.move1d).filter((x: any) => x !== null) as number[];
            if (moves.length) {
              sheet.add(id, '近几次财报发布后首日平均绝对涨跌', mean(moves.map(Math.abs)), 'pct', calc(`${fl.source} + ${priceSrc}`), asOf);
              sheet.add(id, '财报反应样本数', moves.length, 'count', fl.source, fl.asOf);
              sheet.add(id, '财报首日最大跌幅', Math.min(...moves), 'pct', calc(priceSrc), asOf); sheet.add(id, '财报首日最大涨幅', Math.max(...moves), 'pct', calc(priceSrc), asOf);
            }
            let official: { date: string; estimate: number | null } | null = null;
            try {
              const cal = await data.earnings(asset.symbol);
              official = cal.data.upcoming.find((u) => u.date >= todayIso()) ?? null;
              if (official) {
                out.nextEarnings = official;
                sheet.add(id, `下次财报日期（${official.date}）距今天数`, Math.round((Date.parse(official.date) - nowMs()) / 86_400_000), 'days', cal.source, cal.asOf);
                if (official.estimate !== null) sheet.add(id, '下次财报一致预期 EPS', official.estimate, 'price', cal.source, cal.asOf, { ccy: 'USD' });
              }
            } catch { /* no key or no schedule: fall back to the estimate below */ }
            if (earn[0] && !official) {
              const nextEst = new Date(Date.parse(earn[0].date) + 91 * 86_400_000).toISOString().slice(0, 10);
              out.nextEarningsEstimate = nextEst;
              sheet.add(id, `推算的下次财报（${nextEst}）距今天数`, Math.round((Date.parse(nextEst) - nowMs()) / 86_400_000), 'days', '推算（上次 8-K 2.02 公告日加 91 天）', fl.asOf);
              sheet.add(id, '距上次财报公告天数', Math.round((nowMs() - Date.parse(earn[0].date)) / 86_400_000), 'days', fl.source, fl.asOf);
              sheet.miss(id, '下次财报日期', `没有官方日程数据；按上次公告 ${earn[0].date} 加一个季度推算约为 ${nextEst}，仅作提示`);
            }
          } catch (e) { sheet.miss(id, '公告与财报日期', errMsg(e)); }
        }
        const divs = (bars as any[]).filter((b) => b.dividend > 0).map((b) => ({ date: b.date, amount: b.dividend }));
        const splits = (bars as any[]).filter((b) => b.split && b.split !== 1).map((b) => ({ date: b.date, ratio: b.split }));
        out.dividends = divs.slice(-12); out.splits = splits;
        if (divs.length) {
          const ttm = divs.filter((d) => d.date >= yearsAgo(1)).reduce((s, d) => s + d.amount, 0);
          const rawClose = (last(bars) as any).rawClose ?? last(closes);
          sheet.add(id, '近 12 个月每股分红', ttm, 'price', priceSrc, asOf, { ccy: 'USD' });
          if (rawClose > 0 && Number.isFinite(rawClose) && Number.isFinite(ttm / rawClose)) sheet.add(id, '近 12 个月股息率', ttm / rawClose, 'pct', calc(priceSrc), asOf);
          else sheet.miss(id, '近 12 个月股息率', '最新未复权价格非正或结果无法表示，保留每股分红但不计算股息率');
        } else if (/Tiingo/.test(priceSrc)) sheet.miss(id, '分红', '近 5 年没有分红记录');
        else sheet.miss(id, '分红与拆股', '当前行情源不提供公司行为数据');
        const today = todayIso();
        out.macroDates = fomc.filter((d) => d >= today).slice(0, 4).map((d) => ({ date: d, label: '美联储议息会议（FOMC）结果公布' }));
        out.macroDates.forEach((m: any, i: number) => sheet.add(id, `第 ${i + 1} 个即将到来的 FOMC 距今天数（${m.date}）`, Math.round((Date.parse(m.date) - nowMs()) / 86_400_000), 'days', 'federalreserve.gov 日程', today));
        sections.push({ id, label: sectionLabels[id], available: true, sources: sources.map((s) => s.label), data: out });
      }

      if (id === 'macro') {
        const series: Record<string, Point[]> = {};
        const M = (label: string, v: number | null | undefined, unit: Parameters<FactSheet['add']>[3], s: string, d: string) => sheet.add(id, label, v, unit, s, d);
        for (const [key, label] of [['rate10y', '10 年期美债收益率'], ['rate2y', '2 年期美债收益率'], ['rate3m', '3 个月美债收益率']] as const) {
          try {
            const r = await data.macro(key, yearsAgo(2));
            series[key] = r.data.map((p) => ({ date: p.date, value: p.value }));
            const lv = last(r.data).value / 100;
            M(label, lv, 'pct', r.source, r.asOf);
            const ago = [...r.data].reverse().find((p) => p.date <= yearsAgo(1));
            if (ago) M(`${label}一年变化`, lv - ago.value / 100, 'pp', calc(r.source), r.asOf);
            if (!sources.some((s) => s.label === r.source)) note('macro', r, `macro_${key}`);
          } catch (e) { sheet.miss(id, label, errMsg(e)); }
        }
        if (series.rate10y && series.rate2y) {
          M('10 年 − 2 年利差', (last(series.rate10y).value - last(series.rate2y).value) / 100, 'pp', '代码计算（财政部收益率曲线）', last(series.rate10y).date);
          const ago = (s: Point[]) => [...s].reverse().find((p) => p.date <= yearsAgo(1));
          const a10 = ago(series.rate10y), a2 = ago(series.rate2y);
          if (a10 && a2) { M('10 年 − 2 年利差（一年前）', (a10.value - a2.value) / 100, 'pp', '代码计算（财政部收益率曲线）', a10.date); M('10 年 − 2 年利差一年变化', ((last(series.rate10y).value - last(series.rate2y).value) - (a10.value - a2.value)) / 100, 'pp', '代码计算（财政部收益率曲线）', last(series.rate10y).date); }
          const a3 = series.rate3m ? ago(series.rate3m) : null;
          if (a10 && a3 && series.rate3m) M('10 年 − 3 个月利差一年变化', ((last(series.rate10y).value - last(series.rate3m).value) - (a10.value - a3.value)) / 100, 'pp', '代码计算（财政部收益率曲线）', last(series.rate10y).date);
        }
        if (series.rate10y && series.rate3m) M('10 年 − 3 个月利差', (last(series.rate10y).value - last(series.rate3m).value) / 100, 'pp', '代码计算（财政部收益率曲线）', last(series.rate10y).date);
        try {
          const c = await data.macro('cpi', yearsAgo(2));
          const lc = last(c.data), yago = c.data.find((p) => p.date === `${Number(lc.date.slice(0, 4)) - 1}${lc.date.slice(4)}`);
          if (yago) M('CPI 同比', lc.value / yago.value - 1, 'pct', calc(c.source), lc.date);
          series.cpi = c.data;
        } catch (e) { sheet.miss(id, 'CPI', errMsg(e)); }
        // Sensitivity of the asset to daily changes in the 10-year yield (keyless factor).
        if (series.rate10y && bars.length > 120 && !isYield) {
          const ym = new Map(series.rate10y.map((p) => [p.date, p.value]));
          const pairs: [number, number][] = [];
          for (let i = 1; i < bars.length; i++) {
            const a = ym.get(bars[i].date), b = ym.get(bars[i - 1].date);
            if (a !== undefined && b !== undefined && bars[i - 1].close > 0 && bars[i].close >= 0) {
              const change = bars[i].close / bars[i - 1].close - 1;
              if (Number.isFinite(change) && Number.isFinite(a - b)) pairs.push([change, (a - b) / 100]);
            }
          }
          if (pairs.length > 100) {
            const c = correlation(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
            M('与 10 年期收益率日变化的相关系数', c, 'ratio', calc(`${priceSrc} + 财政部`), asOf);
            M('利率相关性样本天数', pairs.length, 'count', calc(priceSrc), asOf);
          }
        }
        // EUR pairs: short-rate differential (USD 3-month bill minus €STR), the carry behind the exchange rate.
        if (asset.fx && [asset.fx.base, asset.fx.quote].includes('EUR') && [asset.fx.base, asset.fx.quote].includes('USD') && series.rate3m) {
          try {
            const e = await data.macro('estr', yearsAgo(1.1));
            const estr = last(e.data).value / 100, us = last(series.rate3m).value / 100;
            M('欧元短期利率 €STR', estr, 'pct', e.source, e.asOf);
            M('美元 3 个月 − €STR 利差', us - estr, 'pp', '代码计算（财政部 3 个月 + 欧洲央行 €STR）', e.asOf);
            const eAgo = [...e.data].reverse().find((p) => p.date <= yearsAgo(1)), uAgo = [...series.rate3m].reverse().find((p) => p.date <= yearsAgo(1));
            if (eAgo && uAgo) M('美元 3 个月 − €STR 利差一年变化', (us - estr) - (uAgo.value - eAgo.value) / 100, 'pp', '代码计算（财政部 3 个月 + 欧洲央行 €STR）', e.asOf);
          } catch (err) { sheet.miss(id, '€STR', errMsg(err)); }
        }
        if (relStats && benchSymbol) M(`与 ${benchSymbol}（股市风险因子）的相关系数`, relStats.correlation, 'ratio', calc(priceSrc), asOf);
        // Sector rotation from sector ETFs (3-month return ranking) when a price key is available.
        const sectorEtfs = ['XLK', 'XLF', 'XLE', 'XLV', 'XLI', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE', 'XLC'];
        const rotation: { symbol: string; r3m: number; source: string; asOf: string }[] = [];
        if (['stock', 'etf', 'reit', 'index'].includes(asset.type)) {
          for (const s of sectorEtfs) {
            try {
              const p = await data.prices(classify(s), yearsAgo(0.3));
              const h = horizonReturns(toPoints(p.data))['3M'];
              if (h) rotation.push({ symbol: s, r3m: h.return, source: p.source, asOf: p.asOf });
              else sheet.miss(id, `行业轮动 ${s}`, '缺少可计算的三个月收益');
            } catch (error) { sheet.miss(id, `行业轮动 ${s}`, errMsg(error)); }
          }
          rotation.sort((a, b) => b.r3m - a.r3m);
          rotation.forEach((x, i) => M(`行业轮动·${x.symbol} 3M 收益（可用数据中第 ${i + 1} 名）`, x.r3m, 'pct', calc(x.source), x.asOf));
          if (rotation.length < sectorEtfs.length) sheet.miss(id, '行业轮动覆盖', `仅有 ${rotation.length}/${sectorEtfs.length} 个行业可计算，排名不代表全部行业`);
        }
        sheet.miss(id, '信用利差', 'ICE 信用利差序列在 FRED 上受版权限制且不能缓存；配置 FRED 密钥后可在单次分析中实时取用');
        sections.push({ id, label: sectionLabels[id], available: Object.keys(series).length > 0 || rotation.length > 0, reason: Object.keys(series).length ? undefined : '宏观数据源都不可用', sources: sources.map((s) => s.label), data: { series, rotation } });
      }

      if (id === 'risk') {
        if (rets.length < 60) { unavailable(id, closes.length > 60 && !rets.length ? '历史含无法定义的百分比收益区间，无法估计完整期间风险；原始价格仍可查看' : '历史太短，无法估计风险'); continue; }
        const R = (label: string, v: number | null | undefined, unit: Parameters<FactSheet['add']>[3]) => sheet.add(id, label, v, unit, calc(priceSrc), asOf, unit === 'price' ? { ccy } : {});
        const r2y = rets.slice(-2 * periods);
        const h95 = historicalVaR(r2y, 0.95), h99 = historicalVaR(r2y, 0.99), p95 = parametricVaR(r2y, 0.95), p95_10 = parametricVaR(r2y, 0.95, 10);
        const mo = moments(r2y);
        R('1 日 95% 历史 VaR', h95.var, 'pct'); R('1 日 95% 历史 CVaR', h95.cvar, 'pct'); R('1 日 99% 历史 VaR', h99.var, 'pct'); R('1 日 99% 历史 CVaR', h99.cvar, 'pct');
        R('1 日 95% 参数 VaR（正态）', p95.var, 'pct');
        if (!isYield) { const last = closes[closes.length - 1]; R('1 日 95% 历史 VaR 按最新价折算（每单位）', h95.var * last, 'price'); R('1 日 99% 历史 VaR 按最新价折算（每单位）', h99.var * last, 'price'); } R('10 日 95% 参数 VaR', p95_10.var, 'pct'); R('风险估计样本天数', r2y.length, 'count');
        R('日收益偏度', mo.skew, 'ratio'); R('日收益超额峰度', mo.kurtosis, 'ratio');
        const worst = [...rets.map((r, i) => ({ r, date: bars[i + 1]?.date }))].sort((a, b) => a.r - b.r).slice(0, 5);
        worst.forEach((w, i) => R(`最差单日 ${i + 1}（${w.date}）`, w.r, 'pct'));
        // One-year ranges from realized volatility (lognormal, zero drift): what the data supports, not a forecast.
        const vol = annualizedVol(r2y, periods);
        const price = last(closes);
        const ranges = price > 0 ? [1, 2].map((k) => ({ k, low: price * Math.exp(-k * vol), high: price * Math.exp(k * vol) })) : [];
        if (!isYield && price <= 0) sheet.miss(id, '对数正态价格区间', '最新价格不为正，无法计算对数正态区间');
        if (!isYield) ranges.forEach((x) => { R(`按实现波动率的一年 ±${x.k}σ 区间下沿`, x.low, 'price'); R(`按实现波动率的一年 ±${x.k}σ 区间上沿`, x.high, 'price'); });
        R('用于区间的年化波动率（近两年）', vol, 'pct');
        const q05 = quantile(r2y, 0.05);
        sections.push({ id, label: sectionLabels[id], available: true, sources: [priceSrc], data: { var: { h95, h99, p95, p95_10 }, moments: mo, worst, ranges, vol, histogram: histogram(r2y), q05 } });
      }
    } catch (e) {
      unavailable(id, `计算出错：${errMsg(e)}`);
    }
  }

  // Does the nearest analysed expiry reach the next earnings date? Otherwise its implied move does not price the report.
  const nearestExp = sheet.facts.find((f) => /^最近分析到期日距期权链数据日的天数/.test(f.label));
  const nextEarn = sheet.facts.find((f) => /^(推算的下次财报|下次财报日期).+距今天数$/.test(f.label));
  if (nearestExp && nextEarn) sheet.add('events', '最近分析到期日减去下次财报距今天数（负数表示到期在财报之前，隐含波动不包含这次财报）', nearestExp.value - nextEarn.value, 'days', '代码计算', nearestExp.asOf);
  // Cross-section comparisons precomputed for the earnings preview.
  const em = sheet.facts.find((f) => f.label === '到期前预期波动（±1σ，按平值 IV）');
  const er = sheet.facts.find((f) => f.label === '近几次财报发布后首日平均绝对涨跌');
  if (em && er && er.value > 0) {
    sheet.add('events', '期权隐含到期前波动 ÷ 历史财报首日平均绝对涨跌', em.value / er.value, 'ratio', '代码计算（期权链 + 历史财报反应）', em.asOf);
    sheet.add('events', '期权隐含到期前波动 − 历史财报首日平均绝对涨跌', em.value - er.value, 'pp', '代码计算（期权链 + 历史财报反应）', em.asOf);
  }
  const crossCheck = bars.length && ['crypto', 'fx'].includes(asset.type) ? await data.crossCheck(asset, yearsAgo(0.1)) : null;
  if (crossCheck) {
    sheet.add('snapshot', `交叉核对·${crossCheck.a.source} 收盘`, crossCheck.a.close, 'price', crossCheck.a.source, crossCheck.date, { ccy });
    sheet.add('snapshot', `交叉核对·${crossCheck.b.source} 收盘`, crossCheck.b.close, 'price', crossCheck.b.source, crossCheck.date, { ccy });
    sheet.add('snapshot', '两个数据源收盘价差异', crossCheck.gap, 'pct', '代码计算', crossCheck.date);
    if (Math.abs(crossCheck.gap) > 0.01) sheet.miss('snapshot', '数据源一致性', `两个来源的收盘价相差超过 1%，分析使用 ${priceSrc}，结论需对照两者`);
  }
  for (const n of asset.notes) sheet.miss('snapshot', '标的说明', n);
  return { asset, asOf, sections, facts: sheet.toJSON(), sheet, sources, attempts, crossCheck };
}

function histogram(xs: readonly number[], bins = 30) {
  if (!xs.length) return [];
  const lo = quantile(xs, 0.005), hi = quantile(xs, 0.995);
  const w = (hi - lo) / bins || 1;
  const out = Array.from({ length: bins }, (_, i) => ({ from: lo + i * w, to: lo + (i + 1) * w, count: 0 }));
  for (const x of xs) { const i = Math.min(bins - 1, Math.max(0, Math.floor((x - lo) / w))); out[i].count++; }
  return out;
}
