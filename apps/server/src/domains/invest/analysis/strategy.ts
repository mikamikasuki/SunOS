/** Options strategy builder: legs priced from the chain when available (else BSM with a stated vol), full analytics as facts. */
import { analyzeStrategy, binomial, bsm, buildStrategy, enrichChain, positionGreeks, probAbove, probTouch, scenarioGrid, strategyNames, strategyValue, yearFrac, type EnrichedContract, type Leg } from '../quant/options.js';
import { annualizedVol, simpleReturns } from '../quant/returns.js';
import { classify, InvestData, yearsAgo } from '../data.js';
import { FactSheet } from '../facts.js';
import { todayIso } from '../clock.js';

export interface StrategyRequest { symbol: string; strategy?: string; legs?: Leg[]; strikes?: number[]; expiry?: string; qty?: number; iv?: number | null; volShift?: number }

export async function strategyAnalysis(data: InvestData, req: StrategyRequest) {
  for (const leg of req.legs ?? []) {
    if (leg.kind !== 'stock' && (!Number.isFinite(leg.strike) || !(leg.strike! > 0))) throw new Error('期权腿需要有效的正数行权价');
    if (leg.T !== undefined && (!Number.isFinite(leg.T) || leg.T < 0)) throw new Error('期权剩余期限需要是非负年数');
  }
  const asset = classify(req.symbol);
  const sheet = new FactSheet(`${asset.symbol} 期权策略`);
  const today = todayIso();
  let S: number | null = null, priceSrc = '', hv: number | null = null, returnSampleCount: number | null = null;
  let priceError: string | null = null;
  try {
    const p = await data.prices(asset, yearsAgo(1));
    S = p.data.at(-1)!.close; priceSrc = p.source;
    const returns = simpleReturns(p.data.slice(-64).map((b) => b.close));
    returnSampleCount = returns.length;
    const measured = annualizedVol(returns, asset.type === 'crypto' ? 365 : 252);
    hv = Number.isFinite(measured) ? measured : null;
    sheet.add('strategy', '标的价格', S, 'price', p.source, p.asOf, { ccy: 'USD' });
    if (hv === null) sheet.miss('strategy', '近 3 个月实现波动率', returns.length < 2
      ? `${p.source} 仅形成 ${returns.length} 个有效日收益，数据不足，无法计算实现波动率`
      : `${p.source} 的历史收益无法得出有限实现波动率`);
    else sheet.add('strategy', '近 3 个月实现波动率', hv, 'pct', `代码计算（${p.source}）`, p.asOf);
  } catch (e) { priceError = (e as Error).message; sheet.miss('strategy', '标的行情', priceError); }
  if (S !== null && (!(S > 0) || !Number.isFinite(S))) throw new Error('标的价格不是有限正数，当前期权定价模型无法计算；原始行情已保留');
  let chain: EnrichedContract[] = [], chainSrc = '', chainAsOf = today, expiry = req.expiry ?? null, expirations: string[] = [];
  let r = 0.042;
  try { const t = await data.macro('rate3m', yearsAgo(0.1)); r = t.data.at(-1)!.value / 100; sheet.add('strategy', '无风险利率（3 个月美债）', r, 'pct', t.source, t.asOf); } catch { sheet.add('strategy', '无风险利率（假设）', r, 'pct', '假设', today); }
  try {
    const c = await data.options(asset.priceSymbol, req.expiry);
    S = S ?? c.data.underlying;
    chainAsOf = c.asOf.slice(0, 10); chainSrc = c.source; expirations = c.data.expirations;
    chain = enrichChain(c.data.contracts, S!, chainAsOf, r);
    expiry = expiry ?? chain[0]?.expiry ?? null;
  } catch (e) { sheet.miss('strategy', '期权链', `${(e as Error).message}；改用模型价（BSM）`); }
  if (S === null || !Number.isFinite(S) || S <= 0) throw new Error(`没有可用于当前期权定价模型的有限正数标的价格，无法构建策略${priceError ? `：${priceError}` : ''}`);
  const T = expiry ? yearFrac(chainAsOf, expiry) : 30 / 365;
  const atmIv = (() => {
    const near = chain.filter((c) => c.expiry === expiry && c.iv && !c.illiquid).sort((a, b) => Math.abs(a.strike - S!) - Math.abs(b.strike - S!));
    return near[0]?.iv ?? null;
  })();
  const customLegIvs = (req.legs ?? []).filter((leg) => leg.kind !== 'stock' && Number.isFinite(leg.iv) && leg.iv! >= 0).map((leg) => leg.iv!);
  const customLegIvMean = customLegIvs.length ? customLegIvs.reduce((sum, iv) => sum + iv / customLegIvs.length, 0) : null;
  if (returnSampleCount !== null && returnSampleCount < 2 && req.iv == null && atmIv == null && hv == null && customLegIvMean == null) {
    throw new Error(`历史价格仅形成 ${returnSampleCount} 个有效日收益，无法估算策略波动率；请提供顶层 IV 或足够的有效价格历史`);
  }
  const sigma = req.iv ?? atmIv ?? hv ?? customLegIvMean ?? 0.3;
  const sigmaSrc = req.iv != null ? '用户设定' : atmIv != null ? `${chainSrc} 平值隐含波动率` : hv != null ? '近 3 个月实现波动率（没有期权链时的假设）' : customLegIvMean != null ? '用户自定义期权腿 IV 算术平均（策略分布假设）' : '默认假设 30%';
  sheet.add('strategy', '定价波动率', sigma, 'pct', sigmaSrc, chainAsOf);
  sheet.add('strategy', '到期剩余天数', Math.round(T * 365), 'days', expiry ? `到期日 ${expiry}` : '假设 30 天', chainAsOf);

  let legs: Leg[] = req.legs?.map((leg) => leg.kind === 'stock' ? leg : ({ ...leg, T: leg.T ?? T, iv: leg.iv ?? sigma })) ?? buildStrategy(req.strategy ?? 'long_call', { S, T, iv: sigma, r, strikes: req.strikes, qty: req.qty });
  // Snap option legs to listed strikes and use market mids when the chain has them.
  const priced: { leg: Leg; source: string }[] = legs.map((l) => {
    if (req.legs) return { leg: l, source: '用户设定的合约与价格' };
    if (l.kind === 'stock' || !chain.length) return { leg: l, source: l.kind === 'stock' ? priceSrc : 'BSM 模型价' };
    const same = chain.filter((c) => c.expiry === expiry && c.type === l.kind);
    const byDistance = (a: EnrichedContract, b: EnrichedContract) => Math.abs(a.strike - l.strike!) - Math.abs(b.strike - l.strike!);
    const best = same.filter((c) => !c.illiquid && c.mid != null).sort(byDistance)[0];
    if (!best) {
      const hadIlliquid = same.some((c) => c.illiquid && c.mid != null);
      return { leg: l, source: hadIlliquid ? `${chainSrc} 匹配合约报价流动性不足，跳过报价并使用 BSM 假设价；价格及相关指标不是可成交报价` : 'BSM 模型价（没有可用流动合约报价）' };
    }
    const hasMid = best.bid != null && best.ask != null && best.bid >= 0 && best.ask >= best.bid && best.bid + best.ask > 0;
    return { leg: { ...l, strike: best.strike, price: best.mid, iv: req.iv ?? best.iv ?? l.iv, T }, source: `${chainSrc} ${hasMid ? '买卖中间价' : '最近成交价（非买卖中间价）'}` };
  });
  legs = priced.map((p) => p.leg);
  priced.forEach((p, i) => {
    const l = p.leg, name = l.kind === 'stock' ? '正股' : `${l.side > 0 ? '买' : '卖'} ${l.strike} ${l.kind === 'call' ? '看涨' : '看跌'}`;
    sheet.add('strategy', `第 ${i + 1} 腿 ${name}·价格`, l.price, 'price', p.source, chainAsOf, { ccy: 'USD' });
    if (l.kind !== 'stock') sheet.add('strategy', `第 ${i + 1} 腿 ${name}·数量（张）`, l.qty * l.side, 'count', '用户设定', chainAsOf);
    if (l.kind !== 'stock' && l.iv != null) sheet.add('strategy', `第 ${i + 1} 腿 ${name}·IV`, l.iv, 'pct', !req.legs && req.iv != null ? '用户设定' : p.source.includes('BSM') ? sigmaSrc : p.source, chainAsOf);
    if (l.kind !== 'stock' && l.T && l.iv != null) {
      const euro = bsm({ type: l.kind, S: S!, K: l.strike!, T: l.T, r, sigma: l.iv }).price;
      sheet.add('strategy', `第 ${i + 1} 腿 ${name}·BSM 欧式模型价`, euro, 'price', '代码计算（BSM）', chainAsOf, { ccy: 'USD' });
      try {
        const am = binomial({ type: l.kind, S: S!, K: l.strike!, T: l.T, r, sigma: l.iv }, true, 300);
        sheet.add('strategy', `第 ${i + 1} 腿 ${name}·美式二叉树模型价`, am.price, 'price', l.iv === 0 ? '代码计算（零波动率确定性行权）' : '代码计算（CRR 二叉树 300 步）', chainAsOf, { ccy: 'USD' });
        if (am.earlyExercisePremium > 0.005) sheet.add('strategy', `第 ${i + 1} 腿 ${name}·提前行权溢价`, am.earlyExercisePremium, 'price', '代码计算', chainAsOf, { ccy: 'USD' });
      } catch (error) {
        sheet.miss('strategy', `第 ${i + 1} 腿 ${name}·美式二叉树模型价`, (error as Error).message);
      }
    }
  });
  const a = analyzeStrategy(legs, S, r, 0, { sigma });
  const g = positionGreeks(legs, S, 0, r);
  // Align the final scenario with the first expiry used by the payoff curve,
  // including custom legs whose maturities differ from the selected chain.
  const horizonDays = a.horizonYears * 365;
  const horizonLabel = legs.some((leg) => leg.kind !== 'stock') ? '首个到期时点' : '当前时点';
  const grid = scenarioGrid(legs, S, r, 0, [-0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2], [...new Set([0, horizonDays / 2, horizonDays])], req.volShift ?? 0);
  // A later spot cannot determine the settlement of an already expired leg.
  const volDays = legs.some((leg) => leg.kind !== 'stock') ? Math.min(7, horizonDays) : 7;
  const volGrid = [-0.1, 0, 0.1].map((dv) => ({ volShift: dv, row: scenarioGrid(legs, S!, r, 0, [-0.1, 0, 0.1], [volDays], dv)[0].row }));
  const C = (label: string, v: number | null | undefined, unit: Parameters<FactSheet['add']>[3]) => sheet.add('strategy', label, v, unit, '代码计算（BSM / 到期盈亏）', chainAsOf, unit === 'money' || unit === 'price' ? { ccy: 'USD' } : {});
  C(a.netDebit >= 0 ? '净支出权利金' : '净收取权利金', Math.abs(a.netDebit), 'money');
  a.breakevens.forEach((b, i) => { C(`盈亏平衡点 ${i + 1}`, b, 'price'); C(`盈亏平衡点 ${i + 1} 相对标的现价的涨跌`, b / S! - 1, 'pct'); });
  if (Number.isFinite(a.maxGain)) C('最大盈利（首个到期日）', a.maxGain, 'money'); else sheet.miss('strategy', '最大盈利', '理论上无上限');
  if (Number.isFinite(a.maxLoss)) C('最大亏损（首个到期日）', a.maxLoss, 'money'); else sheet.miss('strategy', '最大亏损', '理论上无下限（裸卖空或比例价差），需要单独管理风险');
  C('盈利概率（风险中性、对数正态）', a.probProfit, 'pct'); C('模型期望盈亏（风险中性）', a.expectedPnl, 'money');
  C('组合 delta（等效股数；正数表示标的上涨时组合赚钱，负数表示下跌时赚钱）', g.delta, 'ratio'); C('组合美元 delta', g.dollarDelta, 'money'); C('组合 gamma（每 1 美元）', g.gamma, 'ratio');
  C('组合 theta（每天）', g.theta, 'money'); C('组合 vega（每 1 个波动率点）', g.vega, 'money'); C('组合 rho（每 1 个百分点利率）', g.rho, 'money');
  grid.forEach((row) => row.row.forEach((c) => C(`情景·${row.days} 天后·标的 ${c.move >= 0 ? '+' : ''}${Math.round(c.move * 100)}%·盈亏`, c.pnl, 'money')));
  // Strategies with a stock leg are compared with holding the same shares alone.
  const shares = legs.filter((l) => l.kind === 'stock').reduce((s, l) => s + l.side * l.qty * (l.multiplier ?? 1), 0);
  if (shares && a.netDebit < 0) {
    const yieldPct = -a.netDebit / (shares * S!);
    C('权利金收入占正股市值', yieldPct, 'pct');
    if (T > 0) C('权利金收入占正股市值（按剩余天数年化，单利）', yieldPct / T, 'pct');
  }
  if (shares) grid.at(-1)!.row.forEach((c) => { C(`情景·${horizonLabel}·标的 ${c.move >= 0 ? '+' : ''}${Math.round(c.move * 100)}%·单纯持股盈亏`, shares * S! * c.move, 'money'); C(`情景·${horizonLabel}·标的 ${c.move >= 0 ? '+' : ''}${Math.round(c.move * 100)}%·相对单纯持股的盈亏差`, c.pnl - shares * S! * c.move, 'money'); });
  C(`标的跌到 0 时${horizonLabel}的盈亏`, strategyValue(legs, 0, a.horizonYears, r), 'money');
  // Short legs: chance the underlying reaches the strike before expiry (reflection principle) and finishes beyond it.
  legs.forEach((l, i) => {
    if (l.kind === 'stock' || l.side > 0 || !l.T || !l.strike) return;
    const name = `第 ${i + 1} 腿 卖 ${l.strike} ${l.kind === 'call' ? '看涨' : '看跌'}`;
    const sig = l.iv ?? sigma;
    C(`${name}·到期前触及行权价的概率（模型）`, probTouch(S!, l.strike, sig, l.T, r), 'pct');
    const above = probAbove(S!, l.strike, sig, l.T, r);
    const deterministicAtStrike = sig === 0 && S! * Math.exp(r * l.T) === l.strike;
    C(`${name}·到期时处于实值的概率（模型）`, l.kind === 'call' ? above : deterministicAtStrike ? 0 : 1 - above, 'pct');
  });
  volGrid.forEach((row) => row.row.forEach((c) => C(`波动率情景·IV ${row.volShift >= 0 ? '+' : ''}${Math.round(row.volShift * 100)} 点·${volDays} 天后·标的 ${c.move >= 0 ? '+' : ''}${Math.round(c.move * 100)}%·盈亏`, c.pnl, 'money')));
  return {
    sheet, facts: sheet.toJSON(), S, r, sigma, sigmaSource: sigmaSrc, expiry, expirations, T, legs: priced.map((p) => ({ ...p.leg, priceSource: p.source })),
    analysis: a, todayCurve: a.payoff.map((p) => ({ S: p.S, pnl: strategyValue(legs, p.S, 0, r, 0, req.volShift ?? 0) })), greeks: g, grid, volDays, volGrid, strategyName: req.strategy ? strategyNames[req.strategy] ?? req.strategy : '自定义', chainAvailable: chain.length > 0,
    chain: chain.filter((c) => c.expiry === expiry).map((c) => ({ type: c.type, strike: c.strike, mid: c.mid, iv: c.iv, delta: c.greeks?.delta ?? null, openInterest: c.openInterest, volume: c.volume, illiquid: c.illiquid, spreadRatio: c.spreadRatio, spreadPct: c.spreadPct })),
  };
}
