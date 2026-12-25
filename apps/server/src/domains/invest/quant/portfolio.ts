/** Portfolio composition, risk, stress tests, attribution and what-if rebalancing. */
import { alignedReturns, annualizedVol, drawdowns, maxDrawdown, relativeStats, TRADING_DAYS, type Point } from './returns.js';
import { corrFromCov, covMatrix, diversificationRatio, hhi, historicalVaR, parametricVaR, portfolioVariance, riskContributions } from './risk.js';
import { mean } from './stats.js';

export interface Holding {
  id: string; symbol: string; label?: string; assetClass: string; sector?: string | null; region?: string | null; currency: string; style?: string | null;
  quantity: number; price: number | null; costBasis?: number | null; account?: string | null;
  /** Annual expense ratio for funds, decimal. */
  expenseRatio?: number | null; dividendYield?: number | null;
  /** For bond funds: effective duration in years. */
  duration?: number | null;
  /** For option positions: share-equivalent delta per unit. */
  delta?: number | null; multiplier?: number | null;
}

/** Market value of each holding in the base currency. `fx[ccy]` converts 1 unit of ccy into base. Missing prices or FX are reported. */
export function valuation(holdings: readonly Holding[], fx: Record<string, number>, base: string) {
  const missing: { id: string; symbol: string; reason: string; field?: 'weight' | 'gain' }[] = [];
  const rows: (Holding & { value: number | null; weight: number | null; gain: number | null })[] = holdings.map((h) => {
    const rate = h.currency === base ? 1 : fx[h.currency];
    if (h.price === null || !Number.isFinite(h.price)) { missing.push({ id: h.id, symbol: h.symbol, reason: '缺少价格' }); return { ...h, value: null, weight: null, gain: null }; }
    if (!(rate > 0) || !Number.isFinite(rate)) { missing.push({ id: h.id, symbol: h.symbol, reason: `缺少有效的 ${h.currency}/${base} 汇率` }); return { ...h, value: null, weight: null, gain: null }; }
    const m = h.multiplier ?? 1;
    const value = h.quantity * h.price * m * rate;
    if (!Number.isFinite(value) || (value === 0 && h.quantity !== 0 && h.price !== 0 && m !== 0)) { missing.push({ id: h.id, symbol: h.symbol, reason: '持仓市值超出可表示范围，未计入已知持仓市值' }); return { ...h, value: null, weight: null, gain: null }; }
    const cost = h.costBasis !== null && h.costBasis !== undefined ? h.costBasis * rate : null;
    const calculatedGain = cost !== null && (cost !== 0 || h.costBasis === 0) ? value - cost : null;
    const gain = calculatedGain !== null && Number.isFinite(calculatedGain) ? calculatedGain : null;
    if (h.costBasis != null && gain === null) missing.push({ id: h.id, symbol: h.symbol, field: 'gain', reason: '成本换算或浮动盈亏超出可表示范围' });
    return { ...h, value, weight: 0, gain };
  });
  const total = rows.reduce((s, r) => s + (r.value ?? 0), 0);
  const gross = rows.reduce((s, r) => s + Math.abs(r.value ?? 0), 0);
  for (const r of rows) if (r.value !== null) {
    const weight = total > 0 ? r.value / total : null;
    r.weight = weight !== null && Number.isFinite(total) && Number.isFinite(gross) && Number.isFinite(weight) ? weight : null;
    if (r.weight === null) missing.push({ id: r.id, symbol: r.symbol, field: 'weight', reason: Number.isFinite(total) && Number.isFinite(gross) && total <= 0 ? '组合净市值非正，无法定义正常净值权重；持仓金额和总绝对敞口仍保留' : '组合市值、总敞口或权重超出可表示范围，无法计算净值权重' });
  }
  return { rows, total, gross, missing, base };
}

/** Allocation by any key, sorted by weight. Unknown keys group under 「未知」. */
export function allocation(rows: readonly { weight: number | null; value: number | null }[], key: (i: number) => string | null | undefined) {
  const m = new Map<string, { weight: number; value: number; count: number }>();
  rows.forEach((r, i) => {
    if (r.weight === null) return;
    const k = key(i) || '未知';
    const e = m.get(k) ?? { weight: 0, value: 0, count: 0 };
    e.weight += r.weight; e.value += r.value ?? 0; e.count++;
    m.set(k, e);
  });
  return [...m.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.weight - a.weight);
}

export function concentration(weights: readonly number[]) {
  const s = [...weights].sort((a, b) => b - a);
  const h = hhi(weights);
  return { ...h, top1: s[0] ?? 0, top5: s.slice(0, 5).reduce((a, b) => a + b, 0), top10: s.slice(0, 10).reduce((a, b) => a + b, 0), positions: weights.length };
}

/**
 * Fund overlap: given each fund's constituent weights, the weight two funds share (sum of min weights),
 * and the look-through exposure of the portfolio to each underlying name.
 */
export function fundOverlap(funds: readonly { symbol: string; weight: number; constituents: Record<string, number> }[]) {
  const pairs: { a: string; b: string; overlap: number }[] = [];
  for (let i = 0; i < funds.length; i++) for (let j = i + 1; j < funds.length; j++) {
    const a = funds[i].constituents, b = funds[j].constituents;
    let o = 0;
    for (const k of Object.keys(a)) if (b[k]) o += Math.min(a[k], b[k]);
    pairs.push({ a: funds[i].symbol, b: funds[j].symbol, overlap: o });
  }
  const look = new Map<string, number>();
  for (const f of funds) for (const [k, w] of Object.entries(f.constituents)) look.set(k, (look.get(k) ?? 0) + f.weight * w);
  return { pairs: pairs.sort((x, y) => y.overlap - x.overlap), lookThrough: [...look.entries()].map(([symbol, weight]) => ({ symbol, weight })).sort((x, y) => y.weight - x.weight) };
}

/** Build daily portfolio returns from aligned position return series with fixed (daily rebalanced) weights. */
export function portfolioReturns(weights: readonly number[], returns: readonly (readonly number[])[]) {
  if (!weights.length || !returns.length) return [];
  const n = Math.min(...returns.map((r) => r.length));
  const out: number[] = [];
  for (let t = 0; t < n; t++) { let s = 0; for (let i = 0; i < weights.length; i++) s += weights[i] * returns[i][t]; out.push(s); }
  return out;
}

/** Union of observed market dates, carrying each market's latest known close across its closed days. */
export function alignSeries(series: readonly Point[][], annualizationPeriods?: number) {
  const sorted = series.map((points) => [...new Map(points.map((point) => [point.date, point])).values()].sort((a, b) => a.date.localeCompare(b.date)));
  const empty = { dates: [] as string[], returns: [] as number[][], priceDates: [] as string[], prices: [] as number[][], periods: TRADING_DAYS, forwardFilled: false, unavailableReason: null as string | null };
  if (!sorted.length || sorted.some((points) => !points.length)) return empty;
  if (sorted.some((points) => points.some((point) => !Number.isFinite(point.value)))) return { ...empty, unavailableReason: '历史行情包含无法表示的价格，未删除该日后拼接收益' };
  const start = sorted.map((points) => points[0].date).sort().at(-1)!;
  // A final Friday quote can still represent a closed market on a weekend
  // when another asset trades. Dates alone cannot prove that a missing quote
  // is a closure rather than stale data, so expose the carry in the result.
  const dates = [...new Set(sorted.flatMap((points) => points.map((point) => point.date)))].filter((date) => date >= start).sort();
  let forwardFilled = false;
  const prices = sorted.map((points) => {
    let index = 0;
    return dates.map((date) => {
      while (index + 1 < points.length && points[index + 1].date <= date) index++;
      if (points[index].date !== date) forwardFilled = true;
      return points[index].value;
    });
  });
  const periods = annualizationPeriods ?? (dates.some((date) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay())) ? 365 : TRADING_DAYS);
  if (prices.some((values) => values.some((value, index) => index === values.length - 1 ? value < 0 : value <= 0))) return { ...empty, priceDates: dates, prices, periods, forwardFilled, unavailableReason: '历史价格中存在无法定义百分比收益的零或负值，完整期间的风险无法计算；原始价格与金额仍保留' };
  const returns = prices.map((values) => values.slice(1).map((value, index) => value / values[index] - 1));
  if (returns.some((values) => values.some((value) => !Number.isFinite(value)))) return { ...empty, priceDates: dates, prices, periods, forwardFilled, unavailableReason: '历史收益超出可表示范围，未伪造风险结果' };
  return { dates: dates.slice(1), returns, priceDates: dates, prices, periods, forwardFilled, unavailableReason: null };
}

/** Convert the full observed path, using each day's available FX instead of today's rate. */
export function convertCurrencySeries(prices: Point[], exchange: Point[]) {
  // Currency conversion operates on levels, including legitimate zero/negative
  // commodity prices; the positivity rules of percentage returns do not apply.
  if (prices.some((point) => !Number.isFinite(point.value)) || exchange.some((point) => !Number.isFinite(point.value) || point.value <= 0)) return [];
  const sort = (points: Point[]) => [...new Map(points.map((point) => [point.date, point])).values()].sort((a, b) => a.date.localeCompare(b.date));
  const values = sort(prices), rates = sort(exchange);
  if (!values.length || !rates.length) return [];
  const start = values[0].date > rates[0].date ? values[0].date : rates[0].date;
  // Both the asset and FX can move on dates when the other market is closed.
  // Use only already observed levels, including after either final quote.
  const dates = [...new Set([...values, ...rates].map((point) => point.date))].filter((date) => date >= start).sort();
  const converted: Point[] = [];
  let priceIndex = 0, rateIndex = 0;
  for (const date of dates) {
    while (priceIndex + 1 < values.length && values[priceIndex + 1].date <= date) priceIndex++;
    while (rateIndex + 1 < rates.length && rates[rateIndex + 1].date <= date) rateIndex++;
    const value = values[priceIndex].value * rates[rateIndex].value;
    // A nonzero price cannot become a genuine zero merely because the
    // currency conversion underflowed. Treat the path as unavailable instead
    // of manufacturing a total loss (or bridging through that observation).
    if (!Number.isFinite(value) || (values[priceIndex].value !== 0 && value === 0)) return [];
    converted.push({ date, value });
  }
  return converted;
}

/** Full risk profile for weights over a return matrix (rows = assets). */
export function riskProfile(weights: readonly number[], returns: readonly (readonly number[])[], bench?: readonly number[], periods = TRADING_DAYS) {
  const cov = covMatrix(returns);
  const port = portfolioReturns(weights, returns);
  const vol = Math.sqrt(portfolioVariance(weights, cov) * periods);
  const equity = [1];
  for (const r of port) equity.push(equity[equity.length - 1] * (1 + r));
  return {
    volatility: vol, assetVols: returns.map((r) => annualizedVol(r, periods)), correlation: corrFromCov(cov),
    contributions: riskContributions(weights, cov), diversificationRatio: diversificationRatio(weights, cov),
    var95: historicalVaR(port, 0.95), var99: historicalVaR(port, 0.99), parametric95: parametricVaR(port, 0.95), parametric95_10d: parametricVaR(port, 0.95, 10),
    maxDrawdown: maxDrawdown(equity), relative: bench ? relativeStats(port, bench, periods) : null, observations: port.length, periods, portReturns: port, equity,
  };
}

/** Historical episode stress: compound each asset's return over the window and apply current weights. */
export function historicalStress(weights: readonly number[], series: readonly Point[][], from: string, to: string, observedSeries: readonly Point[][] = series, totalGross = weights.reduce((s, w) => s + Math.abs(w), 0), observedFx: readonly (readonly Point[] | null)[] = []) {
  const hasOverlongGap = (points: readonly Point[], maxDays: number) => {
    const ordered = [...points].sort((a, b) => a.date.localeCompare(b.date));
    const day = (date: string) => Date.parse(`${date}T00:00:00Z`);
    const start = ordered.filter((point) => point.date <= from).at(-1);
    const end = ordered.filter((point) => point.date <= to).at(-1);
    if (!start || !end || (Date.parse(`${from}T00:00:00Z`) - day(start.date)) / 86_400_000 > maxDays || (Date.parse(`${to}T00:00:00Z`) - day(end.date)) / 86_400_000 > maxDays) return true;
    let previous = start;
    for (const point of ordered.filter((item) => item.date > from && item.date <= to)) {
      if ((day(point.date) - day(previous.date)) / 86_400_000 > maxDays) return true;
      previous = point;
    }
    return false;
  };
  const per = series.map((s, index) => {
    const ordered = [...s].sort((a, b) => a.date.localeCompare(b.date));
    const observed = [...(observedSeries[index] ?? [])].sort((a, b) => a.date.localeCompare(b.date));
    // Two observations inside an episode do not establish coverage of its
    // beginning and end. Use the last known close at each boundary, without
    // borrowing a future price, and require history to extend through the end.
    if (!ordered.length || ordered[0].date > from || ordered[ordered.length - 1].date < to || !observed.length || observed[0].date > from || observed[observed.length - 1].date < to || !observed.some((point) => point.date >= from && point.date <= to)) return null;
    // The converted path can continue after the final FX observation because
    // prices and rates are forward-filled independently. Require the FX source
    // itself to span the episode before treating an external-currency holding
    // as covered. Null denotes a holding already in the base currency.
    const fx = observedFx[index];
    if (fx) {
      const dates = fx.map((point) => point.date).sort();
      if (!dates.length || dates[0] > from || dates[dates.length - 1] < to || !dates.some((date) => date >= from && date <= to) || hasOverlongGap(fx, 5)) return null;
    }
    // IMPLEMENTED_UNVERIFIED: dates at episode boundaries alone do not prove the path was
    // observed throughout it. Exclude holdings whose quote gaps exceed the
    // existing daily or FX freshness windows instead of carrying stale levels.
    if (hasOverlongGap(observed, 6)) return null;
    const start = ordered.filter((p) => p.date <= from).at(-1);
    const end = ordered.filter((p) => p.date <= to).at(-1);
    if (!start || !end || !(start.value > 0) || !Number.isFinite(start.value) || !Number.isFinite(end.value)) return null;
    // Do not bridge through a zero or negative observation to a later price.
    // The final observed level can still represent a total loss or a negative
    // commodity settlement, as in the existing episode-return contract.
    if (ordered.some((p) => p.date > start.date && p.date < end.date && (!Number.isFinite(p.value) || p.value <= 0))) return null;
    const result = end.value / start.value - 1;
    return Number.isFinite(result) ? result : null;
  });
  const covered = totalGross > 0 ? per.reduce<number>((s, r, i) => s + (r === null ? 0 : Math.abs(weights[i])), 0) / totalGross : 0;
  const impact = per.reduce<number>((s, r, i) => s + (r === null ? 0 : weights[i] * r), 0);
  return { from, to, impact, coveredWeight: covered, perAsset: per };
}

export const stressEpisodes = [
  { id: 'gfc', label: '2008 金融危机', from: '2008-09-01', to: '2009-03-09' },
  { id: 'euro2011', label: '2011 欧债与美债降级', from: '2011-07-22', to: '2011-10-03' },
  { id: 'china2015', label: '2015 人民币贬值冲击', from: '2015-08-10', to: '2015-08-25' },
  { id: 'q4_2018', label: '2018 年第四季度加息抛售', from: '2018-10-01', to: '2018-12-24' },
  { id: 'covid', label: '2020 新冠暴跌', from: '2020-02-19', to: '2020-03-23' },
  { id: 'rates2022', label: '2022 加息熊市', from: '2022-01-03', to: '2022-10-12' },
  { id: 'svb', label: '2023 硅谷银行事件', from: '2023-03-08', to: '2023-03-17' },
];

/** Factor shock: equity move × beta, rate move × duration, FX move on foreign-currency weight. */
export function factorShock(rows: readonly { weight: number | null; assetClass: string; currency: string; beta?: number | null; duration?: number | null }[], shock: { equity?: number; rates?: number; fx?: number; crypto?: number; commodities?: number }, base: string) {
  const per = rows.map((r) => {
    if (r.weight === null) return 0;
    let move = 0;
    if (['stock', 'equity', 'etf', 'fund', 'reit', 'index'].includes(r.assetClass)) move += (r.beta ?? 1) * (shock.equity ?? 0);
    if (r.assetClass === 'bond' || (r.duration ?? 0) > 0) move += -(r.duration ?? 0) * (shock.rates ?? 0);
    if (r.assetClass === 'crypto') move += shock.crypto ?? 0;
    if (r.assetClass === 'commodity') move += shock.commodities ?? 0;
    if (r.currency !== base) move += shock.fx ?? 0;
    return r.weight * move;
  });
  return { impact: per.reduce((a, b) => a + b, 0), perPosition: per };
}

/** Contribution to return: weight × asset return, sorted by contribution. */
export function contributions(weights: readonly number[], assetReturns: readonly (number | null)[], labels: readonly string[]) {
  return weights.map((w, i) => ({ label: labels[i], weight: w, return: assetReturns[i], contribution: assetReturns[i] === null ? null : w * assetReturns[i]! }))
    .sort((a, b) => (b.contribution ?? -Infinity) - (a.contribution ?? -Infinity));
}

/** Brinson-Fachler attribution by group: allocation, selection and interaction effects. */
export function brinson(groups: readonly { name: string; wp: number; wb: number; rp: number; rb: number }[]) {
  const Rb = groups.reduce((s, g) => s + g.wb * g.rb, 0);
  const rows = groups.map((g) => ({ name: g.name, allocation: (g.wp - g.wb) * (g.rb - Rb), selection: g.wb * (g.rp - g.rb), interaction: (g.wp - g.wb) * (g.rp - g.rb) }));
  const sum = (k: 'allocation' | 'selection' | 'interaction') => rows.reduce((s, r) => s + r[k], 0);
  return { rows, allocation: sum('allocation'), selection: sum('selection'), interaction: sum('interaction'), benchmarkReturn: Rb, portfolioReturn: groups.reduce((s, g) => s + g.wp * g.rp, 0) };
}

/** What-if: trades to move from current to target weights, and the before/after risk on the same history. */
export function distributeSymbolTargets(rows: readonly { symbol: string; weight: number | null }[], target: Record<string, number>) {
  const groups = new Map<string, { gross: number; count: number }>();
  for (const row of rows) {
    const group = groups.get(row.symbol) ?? { gross: 0, count: 0 };
    group.gross += Math.abs(row.weight ?? 0); group.count++;
    groups.set(row.symbol, group);
  }
  return rows.map((row) => {
    const group = groups.get(row.symbol)!;
    const share = group.gross ? Math.abs(row.weight ?? 0) / group.gross : 1 / group.count;
    return (target[row.symbol] ?? 0) * share;
  });
}

export function rebalance(current: readonly number[], target: readonly number[], total: number, returns: readonly (readonly number[])[], costBps = 10, periods = TRADING_DAYS) {
  const trades = current.map((w, i) => ({ index: i, from: w, to: target[i], amount: (target[i] - w) * total }));
  const turnover = trades.reduce((s, t) => s + Math.abs(t.to - t.from), 0) / 2;
  const before = riskProfile(current, returns, undefined, periods), after = riskProfile(target, returns, undefined, periods);
  return {
    trades: trades.filter((t) => Math.abs(t.amount) > 0.005 * total), turnover, estimatedCost: turnover * 2 * total * (costBps / 10_000),
    before: { volatility: before.volatility, var95: before.var95.var, maxDrawdown: before.maxDrawdown, meanDaily: mean(before.portReturns) },
    after: { volatility: after.volatility, var95: after.var95.var, maxDrawdown: after.maxDrawdown, meanDaily: mean(after.portReturns) },
  };
}

/** Weighted fees and income in base currency per year. */
export function feesAndIncome(rows: readonly { value: number | null; expenseRatio?: number | null; dividendYield?: number | null }[]) {
  let fees = 0, income = 0, total = 0;
  for (const r of rows) {
    if (r.value === null) continue;
    total += r.value;
    fees += r.value * (r.expenseRatio ?? 0);
    income += r.value * (r.dividendYield ?? 0);
  }
  const finite = (value: number) => Number.isFinite(value) ? value : null;
  return { annualFees: finite(fees), feeRate: total && Number.isFinite(total) ? finite(fees / total) : null, annualIncome: finite(income), incomeYield: total && Number.isFinite(total) ? finite(income / total) : null };
}

export { drawdowns, alignedReturns };
