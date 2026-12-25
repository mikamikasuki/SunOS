/** Deterministic portfolio analysis: valuation, composition, risk, stress, performance, options exposure, what-if. */
import { bsm, positionGreeks, scenarioGrid, strategyValue, type Leg } from '../quant/options.js';
import { allocation, alignSeries, concentration, contributions, convertCurrencySeries, distributeSymbolTargets, factorShock, feesAndIncome, historicalStress, rebalance, riskProfile, stressEpisodes, valuation, type Holding } from '../quant/portfolio.js';
import { annualizedVol, daysBetween, horizonReturns, simpleReturns, type Bar, type Point } from '../quant/returns.js';
import { covMatrix, minVariance, riskParity } from '../quant/risk.js';
import { correlation, mean, regress } from '../quant/stats.js';
import { classify, InvestData, yearsAgo } from '../data.js';
import { FactSheet } from '../facts.js';
import { nowMs, todayIso } from '../clock.js';
import { parseOptionSymbol } from '../portfolio/csv.js';

export interface HoldingRow {
  id: string; account: string; symbol: string; name: string; asset_class: string; currency: string; quantity: number; cost_basis: number | null;
  price: number | null; price_date: string | null; option_type: 'call' | 'put' | null; strike: number | null; expiry: string | null; multiplier: number | null; meta: Record<string, any>;
}

/** Region and style for well-known funds; stocks registered with the SEC default to the US. */
const fundMeta: Record<string, { region: string; style: string; sector?: string }> = {
  SPY: { region: '美国', style: '大盘混合' }, VOO: { region: '美国', style: '大盘混合' }, IVV: { region: '美国', style: '大盘混合' }, VTI: { region: '美国', style: '全市场' },
  QQQ: { region: '美国', style: '大盘成长' }, IWM: { region: '美国', style: '小盘' }, DIA: { region: '美国', style: '大盘价值' }, ARKK: { region: '美国', style: '主题成长' },
  VEA: { region: '发达市场（除美国）', style: '大盘混合' }, EFA: { region: '发达市场（除美国）', style: '大盘混合' }, VXUS: { region: '全球（除美国）', style: '全市场' },
  VWO: { region: '新兴市场', style: '大盘混合' }, EEM: { region: '新兴市场', style: '大盘混合' }, FXI: { region: '中国', style: '大盘' }, MCHI: { region: '中国', style: '全市场' }, KWEB: { region: '中国', style: '互联网', sector: '通信服务' },
  XLK: { region: '美国', style: '行业', sector: '信息技术' }, XLF: { region: '美国', style: '行业', sector: '金融' }, XLE: { region: '美国', style: '行业', sector: '能源' }, XLV: { region: '美国', style: '行业', sector: '医疗' },
  XLI: { region: '美国', style: '行业', sector: '工业' }, XLY: { region: '美国', style: '行业', sector: '可选消费' }, XLP: { region: '美国', style: '行业', sector: '必需消费' }, XLU: { region: '美国', style: '行业', sector: '公用事业' },
  XLB: { region: '美国', style: '行业', sector: '原材料' }, XLRE: { region: '美国', style: '行业', sector: '房地产' }, XLC: { region: '美国', style: '行业', sector: '通信服务' }, SMH: { region: '全球', style: '行业', sector: '信息技术' },
};

/** SEC SIC description → broad sector. */
export function sectorFromSic(sic?: string | null) {
  const s = (sic ?? '').toLowerCase();
  if (!s) return null;
  if (/semiconductor|computer|software|electronic|prepackaged|data processing|services-computer/.test(s)) return '信息技术';
  if (/bank|insurance|finance|credit|securit|investment|savings/.test(s)) return '金融';
  if (/pharmaceutical|medical|surgical|biolog|health|hospital/.test(s)) return '医疗';
  if (/petroleum|oil|gas|crude|coal|drilling/.test(s)) return '能源';
  if (/telephone|communications|broadcast|cable|motion picture|advertising/.test(s)) return '通信服务';
  if (/retail|motor vehicle|apparel|restaurant|hotel|eating|auto/.test(s)) return '可选消费';
  if (/food|beverage|tobacco|soap|household/.test(s)) return '必需消费';
  if (/electric|utilit|water supply/.test(s)) return '公用事业';
  if (/real estate|reit/.test(s)) return '房地产';
  if (/chemical|mining|steel|metal|paper|lumber/.test(s)) return '原材料';
  if (/aircraft|machinery|industrial|construction|transport|railroad|trucking|engineering/.test(s)) return '工业';
  return '其他';
}

export interface PortfolioOptions { benchmark?: string; benchmarkCurrency?: string; years?: number; shocks?: { equity?: number; rates?: number; fx?: number; crypto?: number; commodities?: number }[]; target?: Record<string, number>; hedge?: boolean }

// Measure only dates actually used by the aligned risk path. A gap can be a
// market closure or missing data; without a calendar it cannot be classified.
function longestCarry(points: readonly { date: string }[], dates: readonly string[]) {
  const observed = [...new Set(points.map((point) => point.date))].sort();
  let index = 0;
  let longest: { days: number; observed: string; used: string } | null = null;
  for (const date of dates) {
    while (index + 1 < observed.length && observed[index + 1] <= date) index++;
    if (!observed[index] || observed[index] > date) continue;
    const days = daysBetween(observed[index], date);
    if (Number.isFinite(days) && days > 0 && (!longest || days > longest.days)) longest = { days, observed: observed[index], used: date };
  }
  return longest;
}

export async function analyzePortfolio(data: InvestData, portfolio: { id: string; name: string; base_currency: string; benchmark: string }, rows: HoldingRow[], opts: PortfolioOptions = {}) {
  const base = portfolio.base_currency;
  const sheet = new FactSheet(portfolio.name);
  let invalidOptionIdentity = false;
  rows = rows.filter((row) => {
    if (row.asset_class !== 'option') return true;
    const expiry = row.expiry ?? '';
    const expiryTime = /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? Date.parse(`${expiry}T00:00:00Z`) : NaN;
    const validExpiry = Number.isFinite(expiryTime) && new Date(expiryTime).toISOString().slice(0, 10) === expiry;
    const underlying = row.meta?.underlying || parseOptionSymbol(row.symbol)?.underlying;
    const validIdentity = (row.option_type === 'call' || row.option_type === 'put')
      && Number.isFinite(row.strike) && Number(row.strike) > 0
      && validExpiry && typeof underlying === 'string' && /^[A-Z.]{1,6}$/i.test(underlying);
    if (!validIdentity) {
      invalidOptionIdentity = true;
      sheet.miss('options', `${row.symbol} 期权持仓`, '期权类型、正行权价或有效到期日缺失或无效；已从估值与风险计算中排除，请检查持仓身份');
    }
    return validIdentity;
  });
  const today = todayIso();
  const from = yearsAgo(opts.years ?? 3);
  const histories = new Map<string, { bars: Bar[]; source: string; asOf: string }>();
  const sources: { label: string; asOf: string; stale?: boolean; notes?: string[] }[] = [];
  const P = (section: string, label: string, v: number | null | undefined, unit: Parameters<FactSheet['add']>[3], source = '代码计算', asOf = today) => sheet.add(section, label, v, unit, source, asOf, unit === 'money' ? { ccy: base } : {});

  // ---- prices and FX ----
  const fx: Record<string, number> = {};
  const fxHistories = new Map<string, Point[]>();
  const fxSources = new Map<string, string>();
  const loadFx = async (currency: string) => {
    if (currency === base || fxHistories.has(currency)) return;
    try {
      const result = await data.fx(currency, base, from);
      if (!result.data.length || result.data.some((point) => !Number.isFinite(point.value) || point.value <= 0)) throw new Error('没有有效的历史汇率');
      const history = [...result.data].sort((a, b) => a.date.localeCompare(b.date));
      fxHistories.set(currency, history); fxSources.set(currency, result.source); fx[currency] = history.at(-1)!.value;
      sources.push({ label: `${currency}/${base} · ${result.source}`, asOf: result.asOf, stale: result.stale, notes: [...(('notes' in result && result.notes) || []), `最后汇率观测日：${history.at(-1)!.date}`] });
      // FX also feeds historical stress and current valuation.
      for (const section of ['risk', 'performance', 'stress', 'composition']) {
        for (const note of ('notes' in result && result.notes) || []) sheet.miss(section, `${currency}/${base} 汇率覆盖`, note);
        if (result.stale) sheet.miss(section, `${currency}/${base} 汇率时效`, `来源标记为过期，最后观测日 ${history.at(-1)!.date}；历史换算和当前估值可能使用陈旧汇率`);
      }
      P('composition', `${currency}/${base} 汇率`, fx[currency], 'ratio', result.source, result.asOf);
    } catch (error) { sheet.miss('composition', `${currency}/${base} 历史汇率`, (error as Error).message); }
  };
  for (const currency of new Set(rows.map((row) => row.currency))) await loadFx(currency);
  const underlyings = [...new Set(rows.filter((r) => r.asset_class !== 'cash').map((r) => (r.option_type ? (r.meta.underlying ?? r.symbol.split(/\s|\d/)[0]) : r.symbol)))];
  for (const u of underlyings) {
    try {
      const a = classify(u, rows.find((r) => r.symbol === u)?.asset_class === 'crypto' ? 'crypto' : undefined);
      const p = await data.prices(a, from);
      histories.set(u, { bars: p.data, source: p.source, asOf: p.asOf });
      const lastDate = p.data.reduce((last, bar) => bar.date > last ? bar.date : last, '');
      sources.push({ label: `${u} · ${p.source}`, asOf: p.asOf, stale: p.stale, notes: [...(('notes' in p && p.notes) || []), ...(lastDate ? [`最后行情观测日：${lastDate}`] : [])] });
      for (const section of ['risk', 'performance', 'stress', 'composition']) {
        for (const note of ('notes' in p && p.notes) || []) sheet.miss(section, `${u} 行情覆盖`, note);
        if (p.stale) sheet.miss(section, `${u} 行情时效`, `来源标记为过期，最后观测日 ${lastDate}；计算可能使用陈旧行情`);
      }
    } catch (e) { sheet.miss('risk', `${u} 行情`, (e as Error).message); }
  }
  const benchSym = opts.benchmark ?? portfolio.benchmark ?? 'SPY';
  let bench: Bar[] = [];
  try {
    const result = await data.prices(classify(benchSym), from);
    bench = result.data;
    const lastDate = bench.reduce((last, bar) => bar.date > last ? bar.date : last, '');
    sources.push({ label: `基准 ${benchSym} · ${result.source}`, asOf: result.asOf, stale: result.stale, notes: [...(('notes' in result && result.notes) || []), ...(lastDate ? [`最后行情观测日：${lastDate}`] : [])] });
    for (const section of ['performance', 'risk']) {
      for (const note of ('notes' in result && result.notes) || []) sheet.miss(section, `基准 ${benchSym} 行情覆盖`, note);
      if (result.stale) sheet.miss(section, `基准 ${benchSym} 行情时效`, `来源标记为过期，最后观测日 ${lastDate}；基准收益和相对比较可能使用陈旧行情`);
    }
  } catch (e) { sheet.miss('performance', `基准 ${benchSym}`, (e as Error).message); }
  const benchmarkCurrency = opts.benchmarkCurrency ?? rows.find((row) => row.symbol === benchSym)?.currency ?? 'USD';
  if (bench.length) await loadFx(benchmarkCurrency);
  const asBase = (points: Point[], currency: string) => currency === base ? points : fxHistories.has(currency) ? convertCurrencySeries(points, fxHistories.get(currency)!) : [];
  const benchmarkSeries = asBase(bench.map((bar) => ({ date: bar.date, value: bar.close })), benchmarkCurrency);
  if (bench.length && !benchmarkSeries.length) sheet.miss('performance', `基准 ${benchSym} 的${base}收益`, `${benchmarkCurrency}/${base} 历史汇率缺失或历史币种换算结果不可表示，不按恒定汇率推算`);


  // Holdings for the quant layer. Options value = premium × multiplier; their exposure uses delta below.
  const holdings: Holding[] = rows.map((r) => {
    const und = r.option_type ? (r.meta.underlying ?? r.symbol.split(/\s|\d/)[0]) : r.symbol;
    const h = histories.get(und);
    const live = !r.option_type && h?.bars.length ? h.bars.at(-1)!.close : null;
    const price = r.asset_class === 'cash' ? 1 : live ?? (r.price !== null ? Number(r.price) : null);
    return {
      id: r.id, symbol: r.symbol, label: r.name || r.symbol, assetClass: r.option_type ? 'option' : r.asset_class, sector: r.meta.sector ?? fundMeta[r.symbol]?.sector ?? null,
      region: r.meta.region ?? fundMeta[r.symbol]?.region ?? (['stock', 'reit'].includes(r.asset_class) ? '美国' : r.asset_class === 'crypto' ? '加密（无地域）' : null), style: r.meta.style ?? fundMeta[r.symbol]?.style ?? null,
      currency: r.currency, quantity: Number(r.quantity), price, costBasis: r.cost_basis !== null ? Number(r.cost_basis) : null, account: r.account,
      expenseRatio: r.meta.expenseRatio ?? null, dividendYield: null, multiplier: r.option_type ? Number(r.multiplier ?? 100) : 1,
    };
  });
  const priceSource = (h: Holding) => (h.assetClass === 'cash' ? '现金' : histories.get(h.symbol)?.source ?? '持仓记录中的价格');
  // Sectors for stocks from SEC SIC codes when available.
  for (const h of holdings) if (!h.sector && ['stock', 'reit'].includes(h.assetClass)) { try { h.sector = sectorFromSic((await data.filings(h.symbol)).data.sicDescription); } catch { /* sector stays unknown */ } }
  // Dividend yield from trailing dividends where the price source reports them.
  for (const h of holdings) {
    const bars = histories.get(h.symbol)?.bars as (Bar & { dividend?: number; rawClose?: number })[] | undefined;
    if (!bars?.some((b) => b.dividend)) continue;
    const ttm = bars.filter((b) => b.date >= yearsAgo(1)).reduce((s, b) => s + (b.dividend ?? 0), 0);
    const raw = bars.at(-1)!.rawClose ?? bars.at(-1)!.close;
    h.dividendYield = raw > 0 && Number.isFinite(raw) && Number.isFinite(ttm) && Number.isFinite(ttm / raw) ? ttm / raw : null;
  }
  const val = valuation(holdings, fx, base);
  for (const m of val.missing) sheet.miss(m.field === 'gain' ? 'performance' : 'composition', `${m.symbol} ${m.field === 'weight' ? '权重' : m.field === 'gain' ? '浮动盈亏' : '市值'}`, m.reason);
  const label = (h: { symbol: string }) => h.symbol;
  const missingValues = val.rows.filter((row) => row.value === null).length;
  const hasKnownValue = val.rows.length === 0 || missingValues < val.rows.length;
  const totalValue = hasKnownValue && Number.isFinite(val.total) ? val.total : null;
  const grossValue = hasKnownValue && Number.isFinite(val.gross) ? val.gross : null;
  const valuationComplete = missingValues === 0 && totalValue !== null && grossValue !== null;
  const navDenominatorValid = Number.isFinite(val.total) && Number.isFinite(val.gross) && val.total > 0;
  // Above 100x gross/net leverage, NAV-based ratios can be numerically valid but economically unstable.
  const navRiskCaveat = navDenominatorValid && val.gross > 0 && val.total < val.gross * 0.01
    ? '组合净市值低于总绝对敞口的 1%（总敞口/净值杠杆超过 100 倍）；基于净值的风险、表现、压力情景和配置比例可能极不稳定，请谨慎解读。持仓金额、总绝对敞口及现有指标仍按原值保留'
    : null;
  if (navRiskCaveat) for (const section of ['risk', 'performance', 'stress', 'composition']) sheet.miss(section, '净值比例稳定性提示', navRiskCaveat);
  const navUnavailableReason = Number.isFinite(val.total) && val.total <= 0
    ? '组合净市值非正，无法定义净值百分比；持仓金额和总绝对敞口仍保留'
    : '组合净市值缺失或不可表示，无法计算净值百分比';

  // ---- composition ----
  const valueLabel = missingValues ? '已知持仓净市值' : '组合总市值';
  if (totalValue !== null) P('composition', valueLabel, totalValue, 'money');
  else sheet.miss('composition', valueLabel, hasKnownValue ? '持仓市值合计超出可表示范围' : '没有可计算市值的持仓');
  if (grossValue !== null) P('composition', '已知持仓总绝对敞口', grossValue, 'money');
  else sheet.miss('composition', '已知持仓总绝对敞口', hasKnownValue ? '持仓绝对敞口合计超出可表示范围' : '没有可计算市值的持仓');
  if (missingValues) sheet.miss('composition', '组合市值覆盖', '部分或全部持仓缺少可表示的市值，已知持仓合计不代表完整组合');
  P('composition', '持仓数量', holdings.length, 'count');
  const valued = val.rows.filter((r) => r.weight !== null);
  for (const r of val.rows.filter((row) => row.value !== null)) {
    P('composition', `${label(r)} 市值`, r.value, 'money', `代码计算（${priceSource(r)}）`);
    if (r.gain !== null) { P('performance', `${label(r)} 浮动盈亏`, r.gain, 'money'); if (r.costBasis) P('performance', `${label(r)} 浮动盈亏比例`, r.gain / (r.costBasis * (r.currency === base ? 1 : fx[r.currency] ?? NaN)), 'pct'); }
  }
  for (const r of [...valued].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))) {
    P('composition', `${label(r)} 权重`, r.weight, 'pct', `代码计算（${priceSource(r)}）`);
  }
  const classNames: Record<string, string> = { stock: '股票', etf: 'ETF', fund: '基金', bond: '债券', reit: 'REIT', crypto: '加密', commodity: '商品', fx: '外汇', cash: '现金', option: '期权' };
  const byClass = allocation(val.rows, (i) => classNames[val.rows[i].assetClass] ?? val.rows[i].assetClass);
  const bySector = allocation(val.rows, (i) => val.rows[i].sector);
  const byRegion = allocation(val.rows, (i) => val.rows[i].region);
  const byCcy = allocation(val.rows, (i) => val.rows[i].currency);
  const byStyle = allocation(val.rows, (i) => val.rows[i].style);
  const byAccount = allocation(val.rows, (i) => val.rows[i].account || '默认账户');
  for (const [name, a] of [['资产类别', byClass], ['行业', bySector], ['地区', byRegion], ['币种', byCcy], ['风格', byStyle], ['账户', byAccount]] as const) a.forEach((x) => P('composition', `${name}·${x.name} 占比`, x.weight, 'pct'));
  const conc = !navDenominatorValid || val.rows.some((r) => r.value !== null && r.weight === null) ? null : concentration(valued.map((r) => r.weight!));
  if (conc) {
    P('composition', '最大单一持仓占比', conc.top1, 'pct'); P('composition', '前五大持仓合计占比', conc.top5, 'pct'); P('composition', 'HHI 集中度', conc.hhi, 'ratio'); P('composition', '等效持仓数（1/HHI）', conc.effectiveN, 'ratio');
  } else sheet.miss('composition', '净值权重集中度', navDenominatorValid ? '组合市值、总敞口或权重超出可表示范围，无法计算集中度' : navUnavailableReason);
  sheet.miss('composition', '基金穿透持仓', '免费官方数据源不提供 ETF 成分明细；下方用收益相关系数近似判断基金之间的重叠');

  // ---- risk on aligned history (non-cash, non-option positions with history) ----
  const baseHistories = new Map<string, Point[]>();
  const historyFor = (holding: { symbol: string; currency: string }) => {
    const key = JSON.stringify([holding.symbol, holding.currency]);
    if (!baseHistories.has(key)) baseHistories.set(key, asBase((histories.get(holding.symbol)?.bars ?? []).map((bar) => ({ date: bar.date, value: bar.close })), holding.currency));
    return baseHistories.get(key)!;
  };
  const riskRows = valued.filter((holding) => holding.assetClass !== 'cash' && holding.assetClass !== 'option' && historyFor(holding).length);
  const riskExcluded = val.rows.filter((holding) => !riskRows.includes(holding));
  const riskComplete = riskExcluded.length === 0 && valuationComplete;
  if (!riskComplete) {
    sheet.miss('risk', '历史风险覆盖', '历史风险只包含有可用历史行情和汇率的非现金、非期权持仓，并按这些持仓的净权重重新归一化；不代表完整组合风险');
    sheet.miss('whatif', '历史风险与配置覆盖', '风险、参考配置和再平衡只针对纳入历史风险计算的持仓；不代表完整组合');
  }
  for (const holding of valued) if (holding.assetClass !== 'cash' && holding.assetClass !== 'option' && histories.get(holding.symbol)?.bars.length && !historyFor(holding).length) sheet.miss('risk', `${holding.symbol} 的${base}历史风险`, '历史汇率缺失或历史币种换算结果不可表示，未将本币价格变化伪装为基币收益');
  const series: Point[][] = riskRows.map(historyFor);
  const annualizationPeriods = riskRows.some((holding) => holding.assetClass === 'crypto') ? 365 : undefined;
  const aligned = alignSeries(series, annualizationPeriods);
  const riskCarry = riskRows.map((holding) => ({
    symbol: holding.symbol, currency: holding.currency,
    price: longestCarry(histories.get(holding.symbol)?.bars ?? [], aligned.priceDates),
    fx: holding.currency === base ? null : longestCarry(fxHistories.get(holding.currency) ?? [], aligned.priceDates),
  }));
  const riskWeightTotal = riskRows.reduce((s, r) => s + r.weight!, 0);
  const w = riskWeightTotal !== 0 && Number.isFinite(riskWeightTotal) ? riskRows.map((r) => r.weight! / riskWeightTotal) : [];
  const signedWeightDiversification = riskRows.some((r) => r.weight! < 0);
  const diversificationLabel = signedWeightDiversification ? '带符号净值权重分散化比率（含空头）' : '分散化比率';
  let profile: ReturnType<typeof riskProfile> | null = null;
  const benchAligned = benchmarkSeries.length ? alignSeries([...series, benchmarkSeries], annualizationPeriods) : null;
  if (w.length && w.every(Number.isFinite) && aligned.returns.length && aligned.dates.length > 60) {
    // Keep the portfolio's full path even when the benchmark starts later.
    profile = riskProfile(w, aligned.returns, undefined, aligned.periods);
    for (const item of riskCarry) {
      if (item.price) sheet.miss('risk', `${item.symbol} 行情沿用`, `风险观测日期中最长沿用 ${item.price.days} 个日历日：${item.price.observed} 的报价用于 ${item.price.used}；无法据此区分休市与缺失`);
      if (item.fx) sheet.miss('risk', `${item.symbol} ${item.currency}/${base} 汇率沿用`, `风险观测日期中最长沿用 ${item.fx.days} 个日历日：${item.fx.observed} 的汇率用于 ${item.fx.used}；无法据此区分休市与缺失`);
    }
    if (benchAligned?.dates.length) {
      const relative = riskProfile(w, benchAligned.returns.slice(0, -1), benchAligned.returns.at(-1), benchAligned.periods);
      profile.relative = relative.relative;
      if (profile.relative) {
        const carries = [
          ...riskRows.flatMap((holding) => [
            { label: `${holding.symbol} 行情`, value: longestCarry(histories.get(holding.symbol)?.bars ?? [], benchAligned.priceDates) },
            ...(holding.currency === base ? [] : [{ label: `${holding.symbol} ${holding.currency}/${base} 汇率`, value: longestCarry(fxHistories.get(holding.currency) ?? [], benchAligned.priceDates) }]),
          ]),
          { label: `基准 ${benchSym} 行情`, value: longestCarry(bench, benchAligned.priceDates) },
          ...(benchmarkCurrency === base ? [] : [{ label: `基准 ${benchmarkCurrency}/${base} 汇率`, value: longestCarry(fxHistories.get(benchmarkCurrency) ?? [], benchAligned.priceDates) }]),
        ];
        for (const carry of carries) if (carry.value) sheet.miss('risk', `相对比较·${carry.label}沿用`, `最长沿用 ${carry.value.days} 个日历日：${carry.value.observed} 的观测用于 ${carry.value.used}；无法据此区分休市与缺失`);
      }
    }
    // IMPLEMENTED_UNVERIFIED: daily closes preserve asynchronous calendar-day moves, but not intraday lows that recover before the next close.
    sheet.miss('risk', '日线收盘间的盘中回撤', '历史行情为日线收盘观测；两次收盘之间发生并恢复的盘中损失不可见，最大回撤与单观测区间 VaR/CVaR 不代表盘中极值');
    const src = `代码计算（仅纳入有历史行情及汇率的非现金、非期权持仓，按其净权重归一化；${aligned.dates[0]} 至 ${aligned.dates.at(-1)} 共 ${aligned.dates.length} 个观测区间，按${base}历史汇率换算；缺报价日包括序列末尾沿用最近已知收盘，可能包含陈旧报价、停牌或数据缺口，区间长短可能不同，按每年${aligned.periods}个区间近似年化）`;
    P('risk', '纳入风险计算的持仓权重', riskWeightTotal, 'pct', src);
    P('risk', '组合年化波动率', profile.volatility, 'pct', src); P('risk', '组合最大回撤（按当前权重回看）', profile.maxDrawdown, 'pct', src);
    P('risk', '单观测区间 95% 历史 VaR', profile.var95.var, 'pct', src); P('risk', '单观测区间 95% 历史 CVaR', profile.var95.cvar, 'pct', src); P('risk', '单观测区间 99% 历史 VaR', profile.var99.var, 'pct', src);
    P('risk', '10 个观测区间 95% 参数 VaR', profile.parametric95_10d.var, 'pct', src);
    if (val.total) { P('risk', '单观测区间 95% 历史 VaR 金额', profile.var95.var * val.total * riskWeightTotal, 'money', src); }
    P('risk', diversificationLabel, profile.diversificationRatio, 'ratio', src);
    if (profile.relative && benchAligned) {
      const relativeSrc = `代码计算（${benchAligned.dates[0]} 至 ${benchAligned.dates.at(-1)} 共 ${benchAligned.dates.length} 个共同观测区间，按${base}历史汇率换算；缺报价日包括序列末尾沿用最近已知收盘，可能包含陈旧报价、停牌或数据缺口，区间长短可能不同，按每年${benchAligned.periods}个区间近似年化）`;
      P('risk', `相对 ${benchSym} 的 beta`, profile.relative.beta, 'ratio', relativeSrc); P('risk', `与 ${benchSym} 的相关系数`, profile.relative.correlation, 'ratio', relativeSrc); P('risk', '跟踪误差', profile.relative.trackingError, 'pct', relativeSrc);
    }
    riskRows.forEach((r, i) => {
      P('risk', `${label(r)} 风险贡献占比`, profile!.contributions[i].share, 'pct', src);
      P('risk', `${label(r)} 年化波动率`, profile!.assetVols[i], 'pct', src);
      P('risk', `${label(r)} 在风险计算中的权重（只按有行情的持仓归一化）`, w[i], 'pct', src);
      P('risk', `${label(r)} 风险贡献减风险计算中的权重`, profile!.contributions[i].share - w[i], 'pp', src);
    });
    const corr = profile.correlation;
    const pairs: { a: string; b: string; c: number }[] = [];
    for (let i = 0; i < corr.length; i++) for (let j = i + 1; j < corr.length; j++) pairs.push({ a: label(riskRows[i]), b: label(riskRows[j]), c: corr[i][j] });
    if (pairs.length) P('risk', '持仓两两相关系数均值', mean(pairs.map((p) => p.c)), 'ratio', src);
    pairs.sort((x, y) => y.c - x.c).slice(0, 5).forEach((p) => P('risk', `相关系数·${p.a} 与 ${p.b}`, p.c, 'ratio', src));
    // Fund overlap proxy: very high return correlation between two funds.
    pairs.filter((p) => p.c > 0.95 && [p.a, p.b].every((s) => ['etf', 'fund'].includes(riskRows.find((r) => label(r) === s)?.assetClass ?? ''))).forEach((p) => sheet.miss('composition', `${p.a} 与 ${p.b} 可能高度重叠`, `日收益相关系数达到 ${p.c.toFixed(2)}，两只基金很可能持有大量相同成分`));
  } else sheet.miss('risk', '组合风险', !navDenominatorValid ? navUnavailableReason : riskRows.length && (!w.length || !w.every(Number.isFinite)) ? '纳入风险计算的持仓净权重为零或无法表示，不能按净权重归一化；持仓金额仍保留' : aligned.unavailableReason ?? '能取到历史行情的持仓不足 60 个观测区间');
  const excluded = valued.filter((r) => r.assetClass !== 'cash' && r.assetClass !== 'option' && !histories.get(r.symbol)?.bars.length);
  if (excluded.length) sheet.miss('risk', '未纳入风险计算的持仓', `${excluded.map(label).join('、')} 没有行情历史`);

  // ---- empirical duration and rate sensitivity for bond funds ----
  let y10: Point[] = [];
  try { y10 = (await data.macro('rate10y', from)).data.map((p) => ({ date: p.date, value: p.value })); } catch (e) { sheet.miss('stress', '10 年期收益率', (e as Error).message); }
  const durations = new Map<string, number>();
  if (y10.length) for (const r of riskRows.filter((x) => x.assetClass === 'bond')) {
    const bars = histories.get(r.symbol)!.bars, ym = new Map(y10.map((p) => [p.date, p.value]));
    const xs: number[] = [], ys: number[] = [];
    let invalidReturn = false;
    for (let i = 1; i < bars.length; i++) { const a = ym.get(bars[i].date), b = ym.get(bars[i - 1].date); if (a !== undefined && b !== undefined) { const change = simpleReturns([bars[i - 1].close, bars[i].close]); if (!change.length) { invalidReturn = true; break; } xs.push((a - b) / 100); ys.push(change[0]); } }
    if (invalidReturn) { sheet.miss('stress', `${label(r)} 经验久期`, '行情包含无法计算百分比收益的区间，无法计算完整的利率敏感度'); continue; }
    const reg = regress(xs, ys);
    if (Number.isFinite(reg.beta)) {
      durations.set(r.symbol, -reg.beta);
      P('stress', `${label(r)} 经验久期（对 10 年期收益率回归）`, -reg.beta, 'years', '代码计算（行情 + 财政部收益率）');
      P('stress', `${label(r)} 利率 +1 个百分点时对组合的估算影响（权重 × 经验久期 × 1%）`, -(-reg.beta) * 0.01 * r.weight!, 'pct', '代码计算（线性近似，不含凸性）');
    }
  }

  // ---- stress tests ----
  const betas = new Map<string, number>();
  if (benchmarkSeries.length) for (const r of riskRows) {
    const a = alignSeries([historyFor(r), benchmarkSeries]);
    if (a.dates.length > 60) betas.set(r.symbol, regress(a.returns[1], a.returns[0]).beta);
  }
  const observedStressSeries = riskRows.map((r) => (histories.get(r.symbol)?.bars ?? []).map((bar) => ({ date: bar.date, value: bar.close })));
  const observedStressFx = riskRows.map((r) => r.currency === base ? null : fxHistories.get(r.currency) ?? []);
  const totalGrossWeight = valued.reduce((sum, r) => sum + Math.abs(r.weight ?? 0), 0);
  const stressCoverageUnknown = val.rows.some((r) => r.value === null || r.weight === null);
  const dateAt = (points: readonly Point[], date: string) => points.filter((point) => point.date <= date).reduce<string | null>((latest, point) => latest === null || point.date > latest ? point.date : latest, null);
  const stress = navDenominatorValid ? stressEpisodes.map((e) => {
    const result = historicalStress(riskRows.map((r) => r.weight!), series, e.from, e.to, observedStressSeries, totalGrossWeight, observedStressFx);
    const boundarySources = riskRows.flatMap((holding, i) => {
      if (result.perAsset[i] === null) return [];
      const history = histories.get(holding.symbol);
      const rates = fxHistories.get(holding.currency) ?? [];
      return [{ symbol: holding.symbol, currency: holding.currency, priceSource: history?.source ?? '未知',
        priceFrom: dateAt(observedStressSeries[i], e.from), priceTo: dateAt(observedStressSeries[i], e.to),
        fxSource: holding.currency === base ? null : fxSources.get(holding.currency) ?? '未知',
        fxFrom: holding.currency === base ? null : dateAt(rates, e.from), fxTo: holding.currency === base ? null : dateAt(rates, e.to) }];
    });
    return { ...e, ...result, coverageUnknown: stressCoverageUnknown, boundarySources };
  }) : [];
  if (!navDenominatorValid) sheet.miss('stress', '历史情景净值百分比影响', navUnavailableReason);
  for (const s of stress) {
    if (s.coverageUnknown) sheet.miss('stress', `历史情景·${s.label}`, '持仓估值或净值权重缺失，无法确定总绝对敞口覆盖比例及组合影响');
    else if (s.coveredWeight >= 0.5) { P('stress', `历史情景·${s.label}·组合影响`, s.impact, 'pct', '代码计算（当前权重 × 覆盖事件两端的持仓涨跌；边界采用最近已知收盘和汇率，未覆盖部分不计入；不保证期间没有停牌或数据缺口）'); P('stress', `历史情景·${s.label}·总绝对敞口覆盖比例`, s.coveredWeight, 'pct'); }
    else sheet.miss('stress', `历史情景·${s.label}`, `只有 ${(s.coveredWeight * 100).toFixed(0)}% 的总绝对敞口有覆盖事件两端的行情及所需汇率`);
  }
  // Worst rolling 20-observation stretches within the history actually available.
  const worstWindows: { from: string; to: string; ret: number }[] = [];
  if (navDenominatorValid && profile && aligned.dates.length > 40) {
    const eq = profile.equity;
    const wins = [] as { i: number; ret: number }[];
    for (let i = 20; i < eq.length; i++) {
      if (eq[i - 20] <= 0) continue;
      const ret = eq[i] / eq[i - 20] - 1;
      if (Number.isFinite(ret)) wins.push({ i, ret });
    }
    wins.sort((a, b) => a.ret - b.ret);
    for (const w of wins) {
      if (worstWindows.length >= 3) break;
      if (worstWindows.some((x) => Math.abs(aligned.dates.indexOf(x.to) - (w.i - 1)) < 20)) continue;
      worstWindows.push({ from: aligned.priceDates[w.i - 20], to: aligned.priceDates[w.i], ret: w.ret });
    }
    worstWindows.forEach((w, k) => P('stress', `历史最差 20 个观测区间 ${k + 1}（${w.from} 至 ${w.to}）·组合影响`, w.ret, 'pct', '代码计算（仅按纳入历史风险的持仓及其归一化权重回看；观测区间长短可能不同）'));
    if (!riskComplete) sheet.miss('stress', '历史最差区间覆盖', '最差区间只反映纳入历史风险的持仓，不能代表完整组合');
  }
  const shocks = opts.shocks ?? [{ equity: -0.2 }, { rates: 0.01 }, { fx: -0.1 }, { equity: -0.1, rates: 0.005, crypto: -0.4 }];
  const shockRows = val.rows.map((r) => ({ weight: r.assetClass === 'option' ? null : r.weight, assetClass: r.assetClass, currency: r.currency, beta: betas.get(r.symbol) ?? (r.assetClass === 'bond' ? 0 : 1), duration: durations.get(r.symbol) ?? null }));
  const shockDenominatorValid = navDenominatorValid;
  const shockOut = shocks.map((s) => ({ shock: s, ...factorShock(shockRows, s, base) }));
  if (!shockDenominatorValid) sheet.miss('stress', '净值百分比冲击', navUnavailableReason);
  const shockLabel = (s: typeof shocks[number]) => [s.equity ? `股市 ${s.equity > 0 ? '+' : ''}${s.equity * 100}%` : '', s.rates ? `利率 ${s.rates > 0 ? '+' : ''}${s.rates * 100}%` : '', s.fx ? `外币对${base} ${s.fx * 100}%` : '', s.crypto ? `加密 ${s.crypto * 100}%` : '', s.commodities ? `商品 ${s.commodities * 100}%` : ''].filter(Boolean).join('，');


  // ---- performance (current weights, look-back) ----
  // A portfolio total must use one interval, rather than adding returns whose
  // individual last quotes (and therefore one-year start dates) differ.
  const commonYear = (input: Point[][]) => {
    if (!input.length || input.some((points) => !points.length)) return null;
    const common = alignSeries(input);
    const results = common.prices.map((prices) => horizonReturns(prices.map((value, i) => ({ date: common.priceDates[i], value })))['1Y']);
    if (results.length !== input.length || results.some((result) => !result || !Number.isFinite(result.return))) return null;
    return { returns: results.map((result) => result!.return), from: results[0]!.from, to: common.priceDates.at(-1)! };
  };
  const individual1y = riskRows.map((r) => {
    const value = horizonReturns(historyFor(r))['1Y']?.return;
    return value !== undefined && Number.isFinite(value) ? value : null;
  });
  const aligned1y = commonYear(series);
  // The 1Y figures consume the converted levels directly. A recent latest FX
  // observation does not reveal an older internal gap, so report stale FX
  // carries on the exact dates used by each annual return as well as risk.
  const annualFxCarry = riskRows.flatMap((holding) => {
    if (holding.currency === base) return [];
    const path = historyFor(holding);
    const window = aligned1y ?? horizonReturns(path)['1Y'];
    if (!window) return [];
    const usedDates = aligned1y ? aligned.priceDates : path.map((point) => point.date);
    const to = aligned1y?.to ?? path.at(-1)!.date;
    const dates = usedDates.filter((date) => date >= window.from && date <= to);
    const carry = longestCarry(fxHistories.get(holding.currency) ?? [], dates);
    return carry && carry.days > 5 ? [{ label: `${holding.symbol} ${holding.currency}/${base}`, carry }] : [];
  });
  for (const item of annualFxCarry) sheet.miss('performance', `${item.label} 1Y 汇率沿用`, `一年收益计算沿用了超过 5 个日历日的汇率：${item.carry.observed} 的汇率用于 ${item.carry.used}；该区间可能含陈旧汇率或数据缺口`);
  const r1y = aligned1y?.returns ?? individual1y;
  const contrib = navDenominatorValid
    ? contributions(riskRows.map((r) => r.weight!), r1y, riskRows.map(label))
    : riskRows.map((r, i) => ({ label: label(r), weight: r.weight, return: r1y[i] ?? null, contribution: null }));
  contrib.forEach((c) => { if (c.contribution !== null) P('performance', `${c.label} 1Y 收益贡献（当前权重回看）`, c.contribution, 'pp'); if (c.return !== null) P('performance', `${c.label} 1Y 收益`, c.return, 'pct'); });
  const eligible = holdings.filter((r) => r.assetClass !== 'cash' && r.assetClass !== 'option');
  const complete1y = navDenominatorValid && eligible.length > 0 && val.missing.every((m) => m.field === 'gain') && riskRows.length === eligible.length && aligned1y !== null && contrib.every((c) => c.contribution !== null && Number.isFinite(c.contribution));
  const contributionSum = contrib.some((c) => c.contribution !== null) ? contrib.reduce((s, c) => s + (c.contribution ?? 0), 0) : null;
  const port1y = contributionSum !== null && Number.isFinite(contributionSum) ? contributionSum : null;
  if (port1y !== null && Number.isFinite(port1y)) P('performance', complete1y ? '组合 1Y 收益（当前权重回看，未含现金与期权）' : '可计算持仓的 1Y 收益贡献合计（各自可用期间）', port1y, 'pct', complete1y ? `代码计算（${aligned1y!.from} 至 ${aligned1y!.to}，按最近已知行情和汇率对齐，末尾可能沿用陈旧报价）` : '代码计算（各持仓可用期间可能不同，不代表完整组合收益）');
  if (!complete1y || port1y === null) sheet.miss('performance', '组合 1Y 收益', !navDenominatorValid ? navUnavailableReason : complete1y ? '组合收益超出可表示范围' : '部分持仓缺少估值、汇率或共同的一年历史区间，不能将可计算持仓的贡献合计当作完整收益');
  const benchmarkYear = benchmarkSeries.length ? horizonReturns(benchmarkSeries)['1Y'] : null;
  const benchmarkReturn = benchmarkYear?.return ?? null;
  if (benchmarkYear && benchmarkCurrency !== base) {
    const dates = benchmarkSeries.filter((point) => point.date >= benchmarkYear.from && point.date <= benchmarkSeries.at(-1)!.date).map((point) => point.date);
    const carry = longestCarry(fxHistories.get(benchmarkCurrency) ?? [], dates);
    if (carry && carry.days > 5) sheet.miss('performance', `基准 ${benchmarkCurrency}/${base} 1Y 汇率沿用`, `基准一年收益计算沿用了超过 5 个日历日的汇率：${carry.observed} 的汇率用于 ${carry.used}；该区间可能含陈旧汇率或数据缺口`);
  }
  const b1y = benchmarkReturn !== null && Number.isFinite(benchmarkReturn) ? benchmarkReturn : null;
  if (b1y !== null) {
    P('performance', `${benchSym} 1Y 收益`, b1y, 'pct', '代码计算（按最近已知行情和汇率换算，末尾可能沿用陈旧报价）');
    const relativeYear = complete1y ? commonYear([...series, benchmarkSeries]) : null;
    if (relativeYear) {
      const relativePortfolio = riskRows.reduce((sum, row, i) => sum + row.weight! * relativeYear.returns[i], 0);
      const excess = relativePortfolio - relativeYear.returns.at(-1)!;
      if (Number.isFinite(excess)) P('performance', `相对 ${benchSym} 1Y 超额（当前权重回看）`, excess, 'pp', `代码计算（${relativeYear.from} 至 ${relativeYear.to}，按最近已知行情和汇率对齐，末尾可能沿用陈旧报价）`);
      else sheet.miss('performance', `相对 ${benchSym} 1Y 超额`, '共同区间收益超出可表示范围');
    } else if (complete1y) sheet.miss('performance', `相对 ${benchSym} 1Y 超额`, '组合与基准缺少共同的一年历史区间，无法比较不同日期的收益');
  } else sheet.miss('performance', `${benchSym} 1Y 收益`, '基准缺少可计算的一年行情或历史汇率，无法计算相对收益');
  sheet.miss('performance', '真实收益率', '没有交易流水，无法计算资金加权或时间加权收益；以上为按当前权重回看');
  const fi = feesAndIncome(val.rows);
  const incomeKnown = val.rows.some((r) => r.value !== null && r.dividendYield !== null && r.dividendYield !== undefined);
  const incomeIncomplete = val.rows.some((r) => r.value === null || r.dividendYield === null || r.dividendYield === undefined);
  if (incomeKnown) {
    P('performance', incomeIncomplete ? '已知持仓年化股息收入（部分估算）' : '年化股息/利息收入（估算）', fi.annualIncome, 'money');
    if (navDenominatorValid) P('performance', incomeIncomplete ? '已知股息相对已知持仓净值' : '组合股息率', fi.incomeYield, 'pct');
  }
  if (incomeKnown && !navDenominatorValid) sheet.miss('performance', '股息率', navUnavailableReason);
  if (incomeIncomplete || !incomeKnown) sheet.miss('performance', '股息与利息覆盖', '部分持仓缺少股息率、利息或估值；仅显示可计算的股息部分，不能视为完整组合收入');
  const fundRows = val.rows.filter((r) => ['etf', 'fund'].includes(r.assetClass));
  const feeKnown = val.rows.some((r) => r.value !== null && r.expenseRatio !== null && r.expenseRatio !== undefined);
  const feeIncomplete = val.rows.some((r) => r.value === null) || fundRows.some((r) => r.expenseRatio === null || r.expenseRatio === undefined);
  if (feeKnown) {
    P('performance', feeIncomplete ? '已知持仓年化费用（部分估算）' : '持仓年化费用（估算）', fi.annualFees, 'money');
    if (navDenominatorValid) P('performance', feeIncomplete ? '已知费用相对已知持仓净值' : '持仓费用相对组合净值', fi.feeRate, 'pct');
  }
  if (feeKnown && !navDenominatorValid) sheet.miss('performance', '持仓费用率', navUnavailableReason);
  if (feeIncomplete || !feeKnown) sheet.miss('performance', '持仓费用覆盖', feeIncomplete ? '部分基金缺少费率或持仓缺少估值；仅显示可计算的费用，不能视为完整费用' : '没有填写可计算的持仓费率');
  const unreal = val.rows.reduce((s, r) => s + (r.gain ?? 0), 0);
  const gainIncomplete = val.rows.some((r) => r.gain === null);
  if (val.rows.some((r) => r.gain !== null)) P('performance', gainIncomplete ? '已知持仓浮动盈亏合计' : '浮动盈亏合计', unreal, 'money');
  if (gainIncomplete) sheet.miss('performance', '浮动盈亏覆盖', '部分持仓缺少可计算的浮动盈亏，已知合计不代表完整组合');

  // ---- options positions ----
  const optRows = rows.filter((r) => r.option_type && r.strike && r.expiry);
  for (const row of rows) {
    if (row.asset_class === 'option' && (!row.option_type || !row.strike || !row.expiry)) {
      sheet.miss('options', `${row.symbol} 希腊值与情景盈亏`, '期权类型、行权价或到期日缺失，请检查持仓');
    }
  }
  const options: any[] = [];
  const optionExposure = new Map<string, { leg: Leg; S: number; rate: number; underlying: string }>();
  for (const r of optRows) {
    // A current underlying quote cannot reconstruct the settlement price of an
    // already expired contract. Keep its holding valuation, but exclude its
    // model exposure and surface the missing settlement information.
    if (r.expiry! < today) {
      sheet.miss('options', `${r.symbol} 希腊值与情景盈亏`, '期权已过到期日；缺少到期结算信息，不能用当前标的价格推算结算或冲击');
      continue;
    }
    const und = r.meta.underlying ?? r.symbol.split(/\s|\d/)[0];
    const h = histories.get(und);
    if (!h?.bars.length) { sheet.miss('options', `${r.symbol} 希腊值`, `缺少标的 ${und} 行情`); continue; }
    const S = h.bars.at(-1)!.close;
    if (!(S > 0) || !Number.isFinite(S)) { sheet.miss('options', `${r.symbol} 希腊值与情景盈亏`, `标的 ${und} 的价格非正或不可用，现有期权模型无法计算`); continue; }
    const hv = annualizedVol(simpleReturns(h.bars.slice(-64).map((b) => b.close)), classify(und).type === 'crypto' ? 365 : 252);
    const iv = r.meta.iv ?? hv;
    if (typeof iv !== 'number' || !Number.isFinite(iv) || iv < 0) { sheet.miss('options', `${r.symbol} 希腊值与情景盈亏`, '缺少有效的隐含波动率，标的历史也无法计算实现波动率'); continue; }
    const T = Math.max(0, (Date.parse(r.expiry!) - nowMs()) / (365 * 86_400_000));
    if (!(Number(r.strike) > 0) || !Number.isFinite(Number(r.strike)) || !Number.isFinite(T) || !Number.isFinite(Number(r.quantity)) || !(Number(r.multiplier ?? 100) > 0) || !Number.isFinite(Number(r.multiplier ?? 100))) {
      sheet.miss('options', `${r.symbol} 希腊值与情景盈亏`, '期权行权价、到期日、数量或合约乘数无效，请检查持仓'); continue;
    }
    const leg: Leg = { kind: r.option_type!, side: Number(r.quantity) >= 0 ? 1 : -1, qty: Math.abs(Number(r.quantity)), strike: Number(r.strike), T, iv, price: r.price !== null ? Number(r.price) : bsm({ type: r.option_type!, S, K: Number(r.strike), T, r: 0.04, sigma: iv }).price, multiplier: Number(r.multiplier ?? 100) };
    const rate = r.currency === base ? 1 : fx[r.currency];
    if (!(rate > 0) || !Number.isFinite(rate)) { sheet.miss('options', `${r.symbol} 希腊值与情景盈亏`, `缺少 ${r.currency}/${base} 汇率`); continue; }
    const nativeGreeks = positionGreeks([leg], S, 0, 0.04);
    const g = { ...nativeGreeks, dollarDelta: nativeGreeks.dollarDelta * rate, dollarGamma1pct: nativeGreeks.dollarGamma1pct * rate, theta: nativeGreeks.theta * rate, vega: nativeGreeks.vega * rate, rho: nativeGreeks.rho * rate };
    // The spot after expiry does not reveal the earlier settlement price.
    const expiryDays = T * 365;
    // Compare every scenario with today's model value, not the possibly
    // different market quote used for the holding's current valuation.
    const modelBaseline = strategyValue([leg], S, 0, 0.04);
    const grid = scenarioGrid([leg], S, 0.04, 0, [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3], [...new Set([0, Math.min(7, expiryDays), expiryDays])]).map((row) => ({ ...row, row: row.row.map((cell) => ({ ...cell, pnl: (cell.pnl - modelBaseline) * rate })) }));
    if (!Number.isFinite(leg.price) || !Object.values(g).every(Number.isFinite) || grid.some((row) => row.row.some((cell) => !Number.isFinite(cell.pnl)))) {
      sheet.miss('options', `${r.symbol} 希腊值与情景盈亏`, '期权参数或计算结果超出可表示范围，请检查持仓'); continue;
    }
    optionExposure.set(r.id, { leg, S, rate, underlying: und });
    options.push({ symbol: r.symbol, underlying: und, currency: base, underlyingCurrency: r.currency, expiry: r.expiry, T, S, iv, ivAssumed: r.meta.iv == null, greeks: g, grid });
    sheet.miss('options', `${r.symbol} 标的报价币种`, `行情来源未提供报价币种；计算假设 ${und} 的报价及行权价均以持仓币种 ${r.currency} 计价，币种不一致时结果不可依赖`);
    const currencyAssumption = `代码计算（行情未声明报价币种；假设标的及行权价均以持仓币种 ${r.currency} 计价，并按该币种汇率换算）`;
    P('options', `${r.symbol} 等效股数 delta`, g.delta, 'ratio', currencyAssumption); P('options', `${r.symbol} 每日 theta`, g.theta, 'money', currencyAssumption); P('options', `${r.symbol} vega（每 1 个波动率点）`, g.vega, 'money', currencyAssumption);
    if (r.meta.iv == null) sheet.miss('options', `${r.symbol} 隐含波动率`, `没有记录 IV，按标的近 3 个月实现波动率 ${(hv * 100).toFixed(1)}% 估算希腊值`);
  }
  const missingOptionExposure = invalidOptionIdentity || val.rows.some((r) => r.assetClass === 'option' && (!optionExposure.has(r.id) || r.value === null));
  if (options.length) {
    const agg = options.reduce((a, o) => ({ delta: a.delta + o.greeks.dollarDelta, theta: a.theta + o.greeks.theta, vega: a.vega + o.greeks.vega, gamma: a.gamma + o.greeks.dollarGamma1pct }), { delta: 0, theta: 0, vega: 0, gamma: 0 });
    const totalLabel = missingOptionExposure ? '已覆盖期权合计' : '期权合计';
    if (missingOptionExposure) sheet.miss('options', '期权汇总覆盖', '部分期权缺少估值或计算参数，汇总仅包含已覆盖合约');
    const aggregateCurrencySource = `代码计算（各期权金额按持仓币种报价的假设换算为 ${base} 后汇总；标的行情未声明报价币种）`;
    P('options', `${totalLabel} ${base} delta`, agg.delta, 'money', aggregateCurrencySource); P('options', `${totalLabel}每日 theta`, agg.theta, 'money', aggregateCurrencySource); P('options', `${totalLabel} vega（每 1 个波动率点）`, agg.vega, 'money', aggregateCurrencySource); P('options', `${totalLabel} gamma（标的涨跌 1% 时 delta 盈亏变化）`, agg.gamma, 'money', aggregateCurrencySource);
    const byExp = new Map<string, number>();
    for (const o of options) byExp.set(o.expiry, (byExp.get(o.expiry) ?? 0) + o.greeks.dollarDelta);
    [...byExp.entries()].sort().forEach(([e, d]) => P('options', `到期日 ${e} 的 ${base} delta`, d, 'money', aggregateCurrencySource));
    // Each column is one common percentage move across all underlyings. Sum
    // the legs at that move before selecting the worst of the sampled moves.
    const scenarioTotals = options[0].grid[0].row.map((cell: any) => options.reduce((sum, option) => sum + option.grid[0].row.find((candidate: any) => candidate.move === cell.move).pnl, 0));
    const worstLabel = `${missingOptionExposure ? '已覆盖期权' : '期权'}同向同幅变动情景最差即时盈亏`;
    if (scenarioTotals.every(Number.isFinite)) {
      P('options', worstLabel, Math.min(...scenarioTotals), 'money', `代码计算（各标的同时变动 -30%、-20%、-10%、0%、+10%、+20%、+30%；相对当前模型价；假设标的及行权价币种等于各自持仓币种，再换算为 ${base}）`);
    } else {
      sheet.miss('options', worstLabel, '至少一个情景的合计超出可表示范围，无法比较全部情景');
    }
  }

  const incompleteShock = missingOptionExposure || val.rows.some((r) => r.weight === null || r.value === null);
  if (incompleteShock && navDenominatorValid) sheet.miss('stress', '冲击覆盖', '部分持仓缺少估值、期权参数、标的行情或汇率，以下冲击只代表可计算的持仓；缺少估值时百分比按已知持仓净值计算');
  if (options.length) sheet.miss('stress', '期权标的报价币种', '行情来源未提供标的报价币种；期权冲击假设标的报价及行权价均以对应持仓币种计价，币种不一致时结果不可依赖');
  for (const result of shockOut) {
    if (!shockDenominatorValid) continue;
    for (let i = 0; i < val.rows.length; i++) {
      const holding = val.rows[i];
      if (holding.assetClass !== 'option') continue;
      const exposure = optionExposure.get(holding.id);
      if (!exposure || holding.value === null || !val.total) continue;
      const { leg, S, rate, underlying } = exposure;
      const kind = classify(underlying).type;
      const move = kind === 'crypto' ? result.shock.crypto ?? 0 : kind === 'commodity' ? result.shock.commodities ?? 0 : result.shock.equity ?? 0;
      const pnl = (strategyValue([leg], Math.max(0, S * (1 + move)), 0, 0.04 + (result.shock.rates ?? 0)) - strategyValue([leg], S, 0, 0.04)) * rate;
      const fxMove = holding.currency === base ? 0 : result.shock.fx ?? 0;
      const impact = ((holding.value + pnl) * (1 + fxMove) - holding.value) / val.total;
      result.perPosition[i] = impact;
      result.impact += impact;
    }
    const scope = incompleteShock ? '已覆盖持仓影响' : '组合影响';
    if (!Number.isFinite(result.impact) || result.perPosition.some((value) => !Number.isFinite(value))) {
      sheet.miss('stress', `假设冲击·${shockLabel(result.shock)}`, '冲击或持仓计算结果超出可表示范围，无法计算该情景');
      continue;
    }
    P('stress', `假设冲击·${shockLabel(result.shock)}·${scope}`, result.impact, 'pct', `代码计算（股票 beta、债券久期、期权重新定价及汇率冲击；期权报价币种按持仓币种假设）`);
    if (val.total) P('stress', `假设冲击·${shockLabel(result.shock)}·${incompleteShock ? '已覆盖金额' : '金额'}`, result.impact * val.total, 'money', `代码计算（基准币种 ${base}；期权按持仓币种报价的假设换算）`);
  }

  // ---- what-if ----
  let whatIf: any = null;
  if (!navDenominatorValid) sheet.miss('whatif', '再平衡与参考配置', navUnavailableReason);
  if (profile && opts.target) {
    const target = distributeSymbolTargets(riskRows, opts.target);
    const tsum = target.reduce((a, b) => a + b, 0) || 1;
    whatIf = rebalance(w, target.map((x) => x / tsum), val.total * riskWeightTotal, aligned.returns, 10, aligned.periods);
    P('whatif', '再平衡后年化波动率', whatIf.after.volatility, 'pct'); P('whatif', '再平衡前年化波动率', whatIf.before.volatility, 'pct');
    P('whatif', '再平衡后最大回撤（回看）', whatIf.after.maxDrawdown, 'pct'); P('whatif', '再平衡换手率', whatIf.turnover, 'pct'); P('whatif', '再平衡估算交易成本', whatIf.estimatedCost, 'money');
  }
  // Trim-the-largest and hedge ideas are always computed so the report can compare options.
  const ideas: any[] = [];
  if (profile && riskRows.length > 1) {
    const top = riskRows.reduce((a, r, i) => (r.weight! > riskRows[a].weight! ? i : a), 0);
    const cap = Math.min(w[top], 0.15);
    if (w[top] > 0.15) {
      const t = w.map((x, i) => (i === top ? cap : x + ((w[top] - cap) * x) / (1 - w[top])));
      const rb = rebalance(w, t, val.total * riskWeightTotal, aligned.returns, 10, aligned.periods);
      ideas.push({ kind: 'trim', symbol: label(riskRows[top]), to: cap, ...rb });
      P('whatif', `把 ${label(riskRows[top])} 降到 15% 后的年化波动率`, rb.after.volatility, 'pct'); P('whatif', `把 ${label(riskRows[top])} 降到 15% 后的最大回撤（回看）`, rb.after.maxDrawdown, 'pct');
    }
  }
  // Reference allocations from the same covariance: equal risk contribution and minimum variance (cap 40%).
  const references: { name: string; weights: { symbol: string; weight: number }[]; volatility: number; maxDrawdown: number; var95: number }[] = [];
  if (profile && riskRows.length > 2) {
    const cov = covMatrix(aligned.returns);
    for (const [name, calculate] of [['风险平价', () => riskParity(cov)], ['最小方差（单个上限 40%）', () => minVariance(cov, 0.4)]] as const) {
      let wt: number[];
      try { wt = calculate(); } catch (error) { sheet.miss('whatif', `参考配置·${name}`, (error as Error).message); continue; }
      const p2 = riskProfile(wt, aligned.returns, undefined, aligned.periods);
      references.push({ name, weights: riskRows.map((r, i) => ({ symbol: label(r), weight: wt[i] })), volatility: p2.volatility, maxDrawdown: p2.maxDrawdown, var95: p2.var95.var });
      P('whatif', `参考配置·${name}·年化波动率`, p2.volatility, 'pct', '代码计算（同一段历史的协方差）'); P('whatif', `参考配置·${name}·最大回撤（回看）`, p2.maxDrawdown, 'pct', '代码计算（同一段历史的协方差）');
      riskRows.forEach((r, i) => P('whatif', `参考配置·${name}·${label(r)} 权重`, wt[i], 'pct', '代码计算'));
    }
  }
  if (profile?.relative && bench.length && val.total) {
    // Index put hedge: notional = beta × equity value; strike 10% out of the money, 3 months, vol from benchmark history.
    const S = bench.at(-1)!.close;
    const bv = annualizedVol(simpleReturns(bench.slice(-64).map((b) => b.close)), classify(benchSym).type === 'crypto' ? 365 : 252);
    const notional = profile.relative.beta * val.total * riskWeightTotal;
    const benchmarkFx = benchmarkCurrency === base ? 1 : fx[benchmarkCurrency];
    const contractValue = S * 100 * benchmarkFx;
    if (!(S > 0) || !Number.isFinite(S) || !Number.isFinite(bv) || !(benchmarkFx > 0) || !Number.isFinite(contractValue) || !(contractValue > 0)) {
      sheet.miss('whatif', `对冲示例·${benchSym}`, '基准价格、历史收益或基准币种汇率不可用于期权模型，无法计算对冲示例');
    } else if (!(notional > 0) || !Number.isFinite(notional)) {
      sheet.miss('whatif', `对冲示例·${benchSym}`, '已纳入持仓的 beta 名义价值非正或无法表示，买入看跌期权的示例不适用');
    } else {
      const contracts = Math.max(1, Math.round(notional / contractValue));
      const put = bsm({ type: 'put', S, K: S * 0.9, T: 0.25, r: 0.04, sigma: bv * 1.2 });
      const cost = put.price * 100 * contracts * benchmarkFx;
      if (!Number.isFinite(contracts) || !Number.isFinite(cost)) {
        sheet.miss('whatif', `对冲示例·${benchSym}`, '合约数或估算成本超出可表示范围');
      } else {
        ideas.push({ kind: 'hedge', symbol: benchSym, contracts, strike: S * 0.9, strikeCurrency: benchmarkCurrency, months: 3, vol: bv * 1.2, cost, costPct: cost / val.total });
        const hedgeSource = `代码计算（BSM 模型价，非报价；基准按 ${benchmarkCurrency} 计价，以 ${benchmarkCurrency}/${base} 汇率换算；按已纳入历史风险的持仓估算，不单独对冲汇率）`;
        P('whatif', `对冲示例·${benchSym} 3 个月 90% 行权价看跌期权·合约数（按 beta 名义价值）`, contracts, 'count', hedgeSource);
        P('whatif', `对冲示例·${benchSym} 看跌期权·估算成本`, cost, 'money', hedgeSource); P('whatif', `对冲示例·${benchSym} 看跌期权·成本占组合比例`, cost / val.total, 'pct', hedgeSource);
      }
    }
  }
  if (profile && val.total && riskComplete) {
    const v = profile.volatility;
    [1, 2].forEach((k) => { P('whatif', `按组合波动率的一年 −${k}σ 价值`, val.total * Math.exp(-k * v), 'money', '代码计算（对数正态、零漂移，非预测）'); P('whatif', `按组合波动率的一年 +${k}σ 价值`, val.total * Math.exp(k * v), 'money', '代码计算（对数正态、零漂移，非预测）'); });
  }
  if (profile && !riskComplete) sheet.miss('whatif', '按组合波动率的一年价值区间', '历史风险未覆盖全部持仓，不能将已纳入部分的波动率用于完整组合净值');

  // ---- health issues (deterministic, ranked) ----
  const issues: { code: string; severity: number; title: string; facts: string[] }[] = [];
  if (conc && conc.top1 > 0.2) issues.push({ code: 'concentration', severity: conc.top1 * 3, title: '单一持仓集中', facts: ['最大单一持仓占比', '等效持仓数（1/HHI）'] });
  if (profile) {
    riskRows.forEach((r, i) => { const d = profile!.contributions[i].share - w[i]; if (d > 0.1) issues.push({ code: `risk_${r.symbol}`, severity: d * 4, title: `${label(r)} 的风险贡献远超权重`, facts: [`${label(r)} 风险贡献占比`, `${label(r)} 在风险计算中的权重（只按有行情的持仓归一化）`] }); });
    const avgC = sheet.facts.find((f) => f.label === '持仓两两相关系数均值')?.value;
    if (avgC !== undefined && avgC > 0.6) issues.push({ code: 'correlation', severity: avgC * 1.5, title: '持仓高度相关，分散效果有限', facts: ['持仓两两相关系数均值', diversificationLabel] });
    if (profile.maxDrawdown < -0.3) issues.push({ code: 'drawdown', severity: -profile.maxDrawdown * 2, title: '按当前权重回看的回撤较深', facts: ['组合最大回撤（按当前权重回看）', '组合年化波动率'] });
  }
  const top = byRegion[0]; if (top && top.weight > 0.9 && byRegion.length) issues.push({ code: 'region', severity: 0.6, title: `几乎全部暴露在${top.name}`, facts: [`地区·${top.name} 占比`] });
  const crypto = byClass.find((x) => x.name === '加密'); if (crypto && crypto.weight > 0.1) issues.push({ code: 'crypto', severity: crypto.weight * 4, title: '加密资产占比较高', facts: ['资产类别·加密 占比'] });
  const finiteShocks = shockDenominatorValid ? shockOut.filter((s) => Number.isFinite(s.impact) && s.perPosition.every(Number.isFinite)) : [];
  const worstShock = finiteShocks.reduce((a, s) => (s.impact < a.impact ? s : a), finiteShocks[0]);
  if (worstShock && worstShock.impact < -0.15) issues.push({ code: 'shock', severity: -worstShock.impact * 2, title: `${incompleteShock ? '已覆盖持仓' : '组合'}对「${shockLabel(worstShock.shock)}」敏感`, facts: [`假设冲击·${shockLabel(worstShock.shock)}·${incompleteShock ? '已覆盖持仓影响' : '组合影响'}`] });
  const missingShare = val.rows.filter((r) => r.value === null).length / Math.max(1, val.rows.length);
  if (missingShare > 0.1 || excluded.length) issues.push({ code: 'data', severity: 0.5 + missingShare, title: '部分持仓缺少数据，结论覆盖不全', facts: ['纳入风险计算的持仓权重'] });
  if (options.length) { const totalLabel = missingOptionExposure ? '已覆盖期权合计' : '期权合计'; const t = sheet.facts.find((f) => f.label === `${totalLabel}每日 theta`)?.value ?? 0; if (Math.abs(t) > val.total * 0.0005) issues.push({ code: 'options', severity: 0.7, title: missingOptionExposure ? '已覆盖期权的时间价值损耗或收入显著' : '期权的时间价值损耗或收入显著', facts: [`${totalLabel}每日 theta`, `${totalLabel} ${base} delta`] }); }
  issues.sort((a, b) => b.severity - a.severity);
  const curveStep = Math.max(1, Math.floor(aligned.dates.length / 500));
  const curveIndices = aligned.dates.flatMap((_, index) => index % curveStep === 0 || index === aligned.dates.length - 1 ? [index] : []);

  return {
    portfolio: { id: portfolio.id, name: portfolio.name, base, benchmark: benchSym, benchmarkCurrency }, asOf: today, sheet, facts: sheet.toJSON(), sources,
    valuation: { total: totalValue, gross: grossValue, complete: valuationComplete, rows: val.rows.map((r) => ({ id: r.id, symbol: r.symbol, name: r.label, assetClass: r.assetClass, account: r.account, currency: r.currency, quantity: r.quantity, price: r.price, value: r.value, weight: r.weight, gain: r.gain, sector: r.sector, region: r.region, style: r.style, priceSource: priceSource(r) })), missing: val.missing },
    composition: { byClass, bySector, byRegion, byCcy, byStyle, byAccount, concentration: conc },
    risk: profile ? { complete: riskComplete, excluded: riskExcluded.map((r) => ({ id: r.id, symbol: r.symbol, assetClass: r.assetClass })), volatility: profile.volatility, maxDrawdown: profile.maxDrawdown, var95: profile.var95, var99: profile.var99, parametric95_10d: profile.parametric95_10d, diversificationRatio: riskRows.some((r) => r.weight! < 0) ? null : profile.diversificationRatio, relative: profile.relative, correlation: { labels: riskRows.map(label), matrix: profile.correlation }, contributions: riskRows.map((r, i) => ({ symbol: label(r), weight: w[i], share: profile!.contributions[i].share, vol: profile!.assetVols[i] })), periods: aligned.periods, forwardFilled: aligned.forwardFilled, carry: riskCarry, equity: [profile.equity[0], ...curveIndices.map((index) => profile!.equity[index + 1])], dates: curveIndices.map((index) => aligned.dates[index]) } : null,
    stress: { worstWindows, episodes: stress, shocks: shockOut.map((s) => {
      const calculable = shockDenominatorValid && Number.isFinite(s.impact) && s.perPosition.every(Number.isFinite);
      return { label: shockLabel(s.shock), shock: s.shock, impact: calculable ? s.impact : null, complete: calculable && !incompleteShock };
    }), durations: Object.fromEntries(durations) },
    performance: { contributions: contrib, port1y: complete1y ? port1y : null, bench1y: b1y, fees: { ...fi, feeRate: navDenominatorValid ? fi.feeRate : null, incomeYield: navDenominatorValid ? fi.incomeYield : null }, unrealized: unreal },
    options, whatIf, ideas, references, issues: issues.slice(0, 5),
  };
}

/** Privacy for model calls: drop money amounts (weights only) and replace tickers with labels. Returns the reverse map for display. */
export function privatize(sheet: FactSheet, symbols: string[], privacy: { weightsOnly: boolean; hideTickers: boolean }) {
  const out = new FactSheet(privacy.hideTickers ? '我的组合' : sheet.subject);
  const labels = new Map(symbols.map((s, i) => [s, `持仓${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}`]));
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Whole-symbol matches only, so single-letter tickers do not rewrite other words.
  const swap = (t: string) => (privacy.hideTickers ? [...labels.entries()].sort((a, b) => b[0].length - a[0].length).reduce((s, [sym, l]) => s.replace(new RegExp(`(?<![A-Za-z0-9])${esc(sym)}(?![A-Za-z0-9])`, 'g'), l), t) : t);
  for (const f of sheet.facts) {
    if (privacy.weightsOnly && f.unit === 'money') continue;
    out.add(f.section, swap(f.label), f.value, f.unit, f.source, f.asOf, { ccy: f.ccy, stale: f.stale });
  }
  for (const m of sheet.missing) out.miss(m.section, swap(m.label), swap(m.reason));
  const reveal = (t: string) => (privacy.hideTickers ? [...labels.entries()].sort((a, b) => b[1].length - a[1].length).reduce((s, [sym, l]) => s.split(l).join(sym), t) : t);
  return { sheet: out, reveal, labels: Object.fromEntries(labels) };
}

export { correlation };
