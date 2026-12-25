/** Fundamental ratios, quality scores and accounting red flags from annual statements. */

export interface Statement {
  fiscalYear: number; end: string;
  /** Source metadata for values extracted from SEC CompanyFacts; absent values have no provenance. */
  factProvenance?: Record<string, { taxonomy: string; concept: string; unit: string; start?: string; end: string; form: string; filed: string }>;
  revenue?: number | null; costOfRevenue?: number | null; grossProfit?: number | null; operatingIncome?: number | null; netIncome?: number | null;
  pretaxIncome?: number | null; taxExpense?: number | null; interestExpense?: number | null; da?: number | null; sbc?: number | null;
  cfo?: number | null; capex?: number | null; dividendsPaid?: number | null; buybacks?: number | null;
  totalAssets?: number | null; totalLiabilities?: number | null; equity?: number | null; currentAssets?: number | null; currentLiabilities?: number | null;
  cash?: number | null; debt?: number | null; receivables?: number | null; inventory?: number | null; goodwill?: number | null; retainedEarnings?: number | null;
  sharesDiluted?: number | null; sharesOutstanding?: number | null;
}

const ok = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);
const div = (a: number | null | undefined, b: number | null | undefined) => (ok(a) && ok(b) && b !== 0 ? a / b : null);
const growth = (a: number | null | undefined, b: number | null | undefined) => (ok(a) && ok(b) && b > 0 ? a / b - 1 : null);

export interface YearMetrics {
  fiscalYear: number; end: string;
  revenueGrowth: number | null; grossMargin: number | null; operatingMargin: number | null; netMargin: number | null; fcf: number | null; fcfMargin: number | null;
  roe: number | null; roa: number | null; roic: number | null; debtToEquity: number | null; netDebt: number | null; netDebtToEbitda: number | null;
  currentRatio: number | null; quickRatio: number | null; interestCoverage: number | null; cashConversion: number | null; accrualRatio: number | null;
  sbcToRevenue: number | null; shareChange: number | null; dso: number | null; inventoryDays: number | null; capexToRevenue: number | null;
}

export function yearMetrics(s: readonly Statement[]): YearMetrics[] {
  const a = [...s].sort((x, y) => x.fiscalYear - y.fiscalYear);
  return a.map((y, i) => {
    const p = i > 0 ? a[i - 1] : null;
    const fcf = ok(y.cfo) && ok(y.capex) ? y.cfo - Math.abs(y.capex) : null;
    const ebitda = ok(y.operatingIncome) && ok(y.da) ? y.operatingIncome + y.da : null;
    const netDebt = ok(y.debt) && ok(y.cash) ? y.debt - y.cash : null;
    const taxRate = ok(y.taxExpense) && ok(y.pretaxIncome) && y.pretaxIncome > 0 ? Math.min(0.5, Math.max(0, y.taxExpense / y.pretaxIncome)) : 0.21;
    const investedCapital = ok(y.equity) && ok(y.debt) && ok(y.cash) ? y.equity + y.debt - y.cash : null;
    const avg = (f: keyof Statement) => (p && y.fiscalYear === p.fiscalYear + 1 && ok(p[f] as number) && ok(y[f] as number) ? ((p[f] as number) + (y[f] as number)) / 2 : (y[f] as number | null | undefined) ?? null);
    const gp = ok(y.grossProfit) ? y.grossProfit : ok(y.revenue) && ok(y.costOfRevenue) ? y.revenue - y.costOfRevenue : null;
    const cogs = ok(y.costOfRevenue) ? y.costOfRevenue : ok(y.revenue) && ok(gp) ? y.revenue - gp : null;
    return {
      fiscalYear: y.fiscalYear, end: y.end,
      revenueGrowth: p && y.fiscalYear === p.fiscalYear + 1 ? growth(y.revenue, p.revenue) : null,
      grossMargin: div(gp, y.revenue), operatingMargin: div(y.operatingIncome, y.revenue), netMargin: div(y.netIncome, y.revenue),
      fcf, fcfMargin: div(fcf, y.revenue),
      roe: div(y.netIncome, avg('equity')), roa: div(y.netIncome, avg('totalAssets')),
      roic: ok(y.operatingIncome) && ok(investedCapital) && investedCapital > 0 ? (y.operatingIncome * (1 - taxRate)) / investedCapital : null,
      debtToEquity: ok(y.equity) && y.equity > 0 ? div(y.debt, y.equity) : null, netDebt, netDebtToEbitda: ebitda && ebitda > 0 ? div(netDebt, ebitda) : null,
      currentRatio: div(y.currentAssets, y.currentLiabilities),
      quickRatio: ok(y.currentAssets) && ok(y.inventory) && ok(y.currentLiabilities) && y.currentLiabilities ? (y.currentAssets - y.inventory) / y.currentLiabilities : null,
      interestCoverage: ok(y.interestExpense) && Math.abs(y.interestExpense) > 0 ? div(y.operatingIncome, Math.abs(y.interestExpense)) : null,
      cashConversion: ok(y.netIncome) && y.netIncome > 0 ? div(fcf, y.netIncome) : null,
      accrualRatio: ok(y.netIncome) && ok(y.cfo) ? div(y.netIncome - y.cfo, avg('totalAssets')) : null,
      sbcToRevenue: div(y.sbc, y.revenue),
      shareChange: p && y.fiscalYear === p.fiscalYear + 1 ? growth(y.sharesDiluted ?? y.sharesOutstanding, p.sharesDiluted ?? p.sharesOutstanding) : null,
      dso: ok(y.receivables) && ok(y.revenue) && y.revenue > 0 ? (y.receivables / y.revenue) * 365 : null,
      inventoryDays: ok(y.inventory) && ok(cogs) && cogs > 0 ? (y.inventory / cogs) * 365 : null,
      capexToRevenue: ok(y.capex) ? div(Math.abs(y.capex), y.revenue) : null,
    };
  });
}

/** Compound annual growth of a field across the available years. */
export function fieldCagr(s: readonly Statement[], f: keyof Statement) {
  const a = [...s].filter((x) => ok(x[f] as number) && (x[f] as number) > 0).sort((x, y) => x.fiscalYear - y.fiscalYear);
  if (a.length < 2) return null;
  const yrs = a[a.length - 1].fiscalYear - a[0].fiscalYear;
  return yrs > 0 ? ((a[a.length - 1][f] as number) / (a[0][f] as number)) ** (1 / yrs) - 1 : null;
}

/** Piotroski F-score (0–9) for the latest year against the prior year; null components are skipped and reported. */
export function piotroski(s: readonly Statement[]) {
  const a = [...s].sort((x, y) => x.fiscalYear - y.fiscalYear);
  if (a.length < 2) return null;
  const y = a[a.length - 1], p = a[a.length - 2];
  const consecutive = y.fiscalYear === p.fiscalYear + 1;
  const roa = (x: Statement, prevAssets?: number | null) => div(x.netIncome, prevAssets ?? x.totalAssets);
  const gm = (x: Statement) => div(ok(x.grossProfit) ? x.grossProfit : ok(x.revenue) && ok(x.costOfRevenue) ? x.revenue - x.costOfRevenue : null, x.revenue);
  const tests: [string, boolean | null][] = [
    ['净利润为正', ok(y.netIncome) ? y.netIncome > 0 : null],
    ['经营现金流为正', ok(y.cfo) ? y.cfo > 0 : null],
    ['ROA 上升', consecutive && ok(roa(y, p.totalAssets)) && ok(roa(p)) ? roa(y, p.totalAssets)! > roa(p)! : null],
    ['经营现金流高于净利润', ok(y.cfo) && ok(y.netIncome) ? y.cfo > y.netIncome : null],
    ['杠杆下降', consecutive && ok(y.debt) && ok(p.debt) && ok(y.totalAssets) && ok(p.totalAssets) && y.totalAssets !== 0 && p.totalAssets !== 0 ? y.debt / y.totalAssets < p.debt / p.totalAssets : null],
    ['流动比率上升', consecutive && ok(div(y.currentAssets, y.currentLiabilities)) && ok(div(p.currentAssets, p.currentLiabilities)) ? div(y.currentAssets, y.currentLiabilities)! > div(p.currentAssets, p.currentLiabilities)! : null],
    ['没有增发', consecutive && ok(y.sharesDiluted ?? y.sharesOutstanding) && ok(p.sharesDiluted ?? p.sharesOutstanding) ? (y.sharesDiluted ?? y.sharesOutstanding)! <= (p.sharesDiluted ?? p.sharesOutstanding)! : null],
    ['毛利率上升', consecutive && ok(gm(y)) && ok(gm(p)) ? gm(y)! > gm(p)! : null],
    ['资产周转率上升', consecutive && ok(div(y.revenue, y.totalAssets)) && ok(div(p.revenue, p.totalAssets)) ? div(y.revenue, y.totalAssets)! > div(p.revenue, p.totalAssets)! : null],
  ];
  const scored = tests.filter(([, v]) => v !== null);
  return { score: scored.filter(([, v]) => v).length, of: scored.length, tests: tests.map(([name, pass]) => ({ name, pass })) };
}

/** Altman Z (original manufacturing form) given market value of equity. */
export function altmanZ(y: Statement, marketCap: number) {
  if (!ok(y.totalAssets) || !y.totalAssets || !ok(y.totalLiabilities) || !y.totalLiabilities) return null;
  const wc = ok(y.currentAssets) && ok(y.currentLiabilities) ? y.currentAssets - y.currentLiabilities : null;
  const ebit = y.operatingIncome;
  if (!ok(wc) || !ok(y.retainedEarnings) || !ok(ebit) || !ok(y.revenue)) return null;
  const z = 1.2 * (wc / y.totalAssets) + 1.4 * (y.retainedEarnings / y.totalAssets) + 3.3 * (ebit / y.totalAssets) + 0.6 * (marketCap / y.totalLiabilities) + 1.0 * (y.revenue / y.totalAssets);
  return { z, zone: z > 2.99 ? 'safe' : z > 1.81 ? 'grey' : 'distress' } as const;
}

export interface Flag { code: string; severity: 'info' | 'watch' | 'warn'; message: string; values: Record<string, number> }

/** Accounting and quality red flags over the latest years. Every flag carries the numbers that triggered it. */
export function redFlags(s: readonly Statement[]): Flag[] {
  const m = yearMetrics(s);
  const a = [...s].sort((x, y) => x.fiscalYear - y.fiscalYear);
  const flags: Flag[] = [];
  if (a.length < 2) return flags;
  const y = a[a.length - 1], p = a[a.length - 2], my = m[m.length - 1];
  const consecutive = y.fiscalYear === p.fiscalYear + 1;
  const rg = consecutive ? growth(y.revenue, p.revenue) : null, arg = consecutive ? growth(y.receivables, p.receivables) : null, ig = consecutive ? growth(y.inventory, p.inventory) : null;
  if (ok(rg) && ok(arg) && arg - rg > 0.15) flags.push({ code: 'receivables_outpace', severity: 'watch', message: '应收账款增速明显快于收入', values: { revenueGrowth: rg, receivablesGrowth: arg } });
  if (ok(rg) && ok(ig) && ig - rg > 0.2) flags.push({ code: 'inventory_build', severity: 'watch', message: '存货增速明显快于收入', values: { revenueGrowth: rg, inventoryGrowth: ig } });
  if (ok(y.netIncome) && y.netIncome > 0 && ok(my.fcf) && my.fcf < 0) flags.push({ code: 'profit_no_cash', severity: 'warn', message: '有利润但自由现金流为负', values: { netIncome: y.netIncome, fcf: my.fcf } });
  if (ok(my.accrualRatio) && my.accrualRatio > 0.1) flags.push({ code: 'high_accruals', severity: 'watch', message: '应计比例偏高，利润质量需要核对', values: { accrualRatio: my.accrualRatio } });
  if (ok(my.shareChange) && my.shareChange > 0.03) flags.push({ code: 'dilution', severity: 'watch', message: '稀释后股本一年增加超过 3%', values: { shareChange: my.shareChange } });
  if (ok(y.goodwill) && ok(y.totalAssets) && y.goodwill / y.totalAssets > 0.4) flags.push({ code: 'goodwill_heavy', severity: 'watch', message: '商誉占总资产超过 40%', values: { goodwillShare: y.goodwill / y.totalAssets } });
  if (ok(my.interestCoverage) && my.interestCoverage < 3) flags.push({ code: 'thin_coverage', severity: 'warn', message: '利息保障倍数低于 3', values: { interestCoverage: my.interestCoverage } });
  if (ok(my.currentRatio) && my.currentRatio < 1) flags.push({ code: 'tight_liquidity', severity: 'watch', message: '流动比率低于 1', values: { currentRatio: my.currentRatio } });
  if (ok(my.sbcToRevenue) && my.sbcToRevenue > 0.1) flags.push({ code: 'heavy_sbc', severity: 'watch', message: '股权激励费用超过收入的 10%', values: { sbcToRevenue: my.sbcToRevenue } });
  if (ok(y.equity) && y.equity < 0) flags.push({ code: 'negative_equity', severity: 'info', message: '股东权益为负（可能来自大额回购，也可能是亏损累积）', values: { equity: y.equity } });
  const recent = m.slice(-3);
  const margins = recent.map((x) => x.operatingMargin);
  if (recent.length === 3 && recent[1].fiscalYear === recent[0].fiscalYear + 1 && recent[2].fiscalYear === recent[1].fiscalYear + 1 && ok(margins[0]) && ok(margins[1]) && ok(margins[2]) && margins[2] < margins[1] && margins[1] < margins[0] && margins[0] - margins[2] > 0.05) flags.push({ code: 'margin_erosion', severity: 'watch', message: '经营利润率连续两年下滑', values: { from: margins[0], to: margins[2] } });
  return flags;
}

const flowFields = ['revenue', 'grossProfit', 'operatingIncome', 'netIncome', 'cfo', 'capex', 'sbc', 'da'] as const;
type Flow = (typeof flowFields)[number];

/**
 * Discrete quarters with Q4 derived as fiscal year minus its first three quarters, then the trailing twelve
 * months as the sum of the latest four consecutive quarters (each about 91 days apart). Returns null when
 * four consecutive quarters are not available.
 */
export function quarterSeries(annual: readonly Statement[], quarterly: readonly Statement[]) {
  const q = new Map<string, Partial<Record<Flow, number | null>>>();
  for (const s of quarterly) q.set(s.end, Object.fromEntries(flowFields.map((f) => [f, s[f] ?? null])));
  for (const y of annual) {
    const start = Date.parse(y.end) - 365 * 86_400_000;
    const inYear = [...q.keys()].filter((e) => Date.parse(e) > start + 20 * 86_400_000 && Date.parse(e) < Date.parse(y.end) - 20 * 86_400_000);
    if (inYear.length !== 3 || q.has(y.end)) continue;
    q.set(y.end, Object.fromEntries(flowFields.map((f) => {
      const parts = inYear.map((e) => q.get(e)![f]);
      return [f, ok(y[f]) && parts.every(ok) ? (y[f] as number) - (parts as number[]).reduce((a, b) => a + b, 0) : null];
    })));
  }
  return [...q.entries()].map(([end, v]) => ({ end, ...v })).sort((a, b) => a.end.localeCompare(b.end));
}

export function ttm(annual: readonly Statement[], quarterly: readonly Statement[], offset = 0) {
  const qs = quarterSeries(annual, quarterly);
  const last4 = qs.slice(qs.length - 4 - offset, qs.length - offset);
  if (last4.length < 4) return null;
  for (let i = 1; i < 4; i++) { const gap = (Date.parse(last4[i].end) - Date.parse(last4[i - 1].end)) / 86_400_000; if (gap < 80 || gap > 100) return null; }
  const sum = (f: Flow) => (last4.every((x) => ok(x[f] as number)) ? last4.reduce((a, x) => a + (x[f] as number), 0) : null);
  const out = Object.fromEntries(flowFields.map((f) => [f, sum(f)])) as Record<Flow, number | null>;
  return { end: last4[3].end, ...out, fcf: ok(out.cfo) && ok(out.capex) ? out.cfo - Math.abs(out.capex) : null };
}
