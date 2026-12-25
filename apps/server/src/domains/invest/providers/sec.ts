/** SEC EDGAR: ticker → CIK, filings (submissions API) and annual/quarterly statements (XBRL company facts). No key; contact User-Agent required. */
import type { Statement } from '../quant/fundamentals.js';
import { httpJson } from './http.js';
import { ProviderError, type Filing, type Sourced } from './types.js';
import { nowDate } from '../clock.js';

const now = () => nowDate().toISOString();

export interface SecConfig { userAgent: string | null }

function headers(cfg: SecConfig) {
  if (!cfg.userAgent || !/\S+@\S+/.test(cfg.userAgent)) throw new ProviderError('sec', 'missing_key', 'SEC 要求自动访问时声明联系人：请在「设置 → 投资数据」里填写「名称 邮箱」');
  return { 'User-Agent': cfg.userAgent };
}

let tickerMap: Map<string, { cik: string; name: string }> | null = null;
let tickerLoadedAt = 0;
let tickerVersion = 0;
let tickerLoading: Promise<void> | null = null;
const tickerKey = (symbol: string) => symbol.toUpperCase().replaceAll('.', '-');
async function loadTickers(cfg: SecConfig) {
  if (tickerLoading) return tickerLoading;
  const version = tickerVersion;
  const pending = httpJson<Record<string, { cik_str: number; ticker: string; title: string }>>('sec', 'https://www.sec.gov/files/company_tickers.json', { headers: headers(cfg) }).then((data) => {
    if (version !== tickerVersion) return;
    tickerMap = new Map(Object.values(data).map((row) => [tickerKey(row.ticker), { cik: String(row.cik_str).padStart(10, '0'), name: row.title }]));
    tickerLoadedAt = nowDate().getTime();
  }).finally(() => { if (tickerLoading === pending) tickerLoading = null; });
  tickerLoading = pending;
  return pending;
}
export async function cikFor(symbol: string, cfg: SecConfig) {
  let refreshed = false;
  if (!tickerMap || nowDate().getTime() - tickerLoadedAt >= 86_400_000) { await loadTickers(cfg); refreshed = true; }
  let hit = tickerMap?.get(tickerKey(symbol));
  if (!hit && !refreshed) { await loadTickers(cfg); hit = tickerMap?.get(tickerKey(symbol)); }
  if (!hit) throw new ProviderError('sec', 'not_found', `SEC 没有登记 ${symbol}（非美国上市公司、基金或加密资产没有 EDGAR 报表）`);
  return hit;
}
export function resetSecCache() { tickerVersion++; tickerMap = null; tickerLoadedAt = 0; tickerLoading = null; }

export async function secFilings(symbol: string, cfg: SecConfig): Promise<Sourced<{ filings: Filing[]; name: string; sicDescription?: string; sic?: string; exchange?: string }>> {
  const { cik, name } = await cikFor(symbol, cfg);
  const url = `https://data.sec.gov/submissions/CIK${cik}.json`;
  const d = await httpJson<any>('sec', url, { headers: headers(cfg) });
  const r = d.filings?.recent ?? {};
  const filings: Filing[] = (r.accessionNumber ?? []).map((acc: string, i: number) => ({
    form: r.form[i], date: r.filingDate[i], reportDate: r.reportDate[i] || undefined, accession: acc, items: r.items?.[i] || undefined,
    url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, '')}/${r.primaryDocument[i]}`,
  }));
  return { data: { filings, name: d.name ?? name, sicDescription: d.sicDescription, sic: d.sic, exchange: d.exchanges?.[0] }, source: 'SEC EDGAR', asOf: filings[0]?.date ?? now().slice(0, 10), fetchedAt: now(), url };
}

/** XBRL tags tried in order for each statement field. */
const tags: Record<string, string[]> = {
  revenue: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax'],
  costOfRevenue: ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold'],
  grossProfit: ['GrossProfit'],
  operatingIncome: ['OperatingIncomeLoss'],
  netIncome: ['NetIncomeLoss', 'ProfitLoss'],
  pretaxIncome: ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments'],
  taxExpense: ['IncomeTaxExpenseBenefit'],
  interestExpense: ['InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt'],
  da: ['DepreciationDepletionAndAmortization', 'DepreciationAndAmortization', 'DepreciationAmortizationAndAccretionNet', 'Depreciation'],
  sbc: ['ShareBasedCompensation', 'AllocatedShareBasedCompensationExpense'],
  cfo: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
  dividendsPaid: ['PaymentsOfDividends', 'PaymentsOfDividendsCommonStock'],
  buybacks: ['PaymentsForRepurchaseOfCommonStock'],
  totalAssets: ['Assets'],
  totalLiabilities: ['Liabilities'],
  equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
  currentAssets: ['AssetsCurrent'],
  currentLiabilities: ['LiabilitiesCurrent'],
  cash: ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents', 'Cash'],
  receivables: ['AccountsReceivableNetCurrent', 'ReceivablesNetCurrent'],
  inventory: ['InventoryNet'],
  goodwill: ['Goodwill'],
  retainedEarnings: ['RetainedEarningsAccumulatedDeficit'],
  sharesDiluted: ['WeightedAverageNumberOfDilutedSharesOutstanding'],
  ltDebtTotal: ['LongTermDebt'],
  ltDebtNon: ['LongTermDebtNoncurrent'],
  ltDebtCurrent: ['LongTermDebtCurrent', 'DebtCurrent'],
  shortDebt: ['ShortTermBorrowings', 'CommercialPaper'],
};
const instant = new Set(['totalAssets', 'totalLiabilities', 'equity', 'currentAssets', 'currentLiabilities', 'cash', 'receivables', 'inventory', 'goodwill', 'retainedEarnings', 'ltDebtTotal', 'ltDebtNon', 'ltDebtCurrent', 'shortDebt']);

// IFRS names differ from US-GAAP; unmatched concepts stay missing instead of guessed equivalents.
const ifrsTags: Record<string, string[]> = {
  revenue: ['Revenue'], costOfRevenue: ['CostOfSales'], operatingIncome: ['ProfitLossFromOperatingActivities'],
  netIncome: ['ProfitLossAttributableToOwnersOfParent', 'ProfitLoss'], pretaxIncome: ['ProfitLossBeforeTax'],
  taxExpense: ['IncomeTaxExpenseContinuingOperations'], equity: ['EquityAttributableToOwnersOfParent', 'Equity'],
  currentAssets: ['CurrentAssets'], currentLiabilities: ['CurrentLiabilities'], cash: ['CashAndCashEquivalents'],
  receivables: ['TradeAndOtherCurrentReceivables'], inventory: ['Inventories'],
};

interface Fact { start?: string; end: string; val: number; form: string; filed: string; fp?: string; taxonomy?: string; concept?: string; unit?: string }

const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

/** Select one reporting currency for the whole history, preferring USD only at the latest date. */
function reportingCurrency(facts: any) {
  let latest = '', currency = 'USD';
  for (const taxonomy of ['us-gaap', 'ifrs-full']) {
    const names = [...tags.revenue, ...tags.netIncome, ...(ifrsTags.revenue ?? []), ...(ifrsTags.netIncome ?? [])];
    for (const name of new Set(names)) for (const [unit, raw] of Object.entries(facts?.[taxonomy]?.[name]?.units ?? {})) {
      if (!/^[A-Z]{3}$/.test(unit) || !Array.isArray(raw)) continue;
      for (const fact of raw) if (Number.isFinite(fact.val) && typeof fact.end === 'string' && (fact.end > latest || (fact.end === latest && unit === 'USD'))) {
        latest = fact.end; currency = unit;
      }
    }
  }
  return currency;
}

/** Pick one value per period end for a field: flows by duration (annual ≈ 1 year, quarterly ≈ 1 quarter), instants by end date; latest filing wins. */
function series(facts: any, field: string, period: 'annual' | 'quarterly', currency: string) {
  const combined = new Map<string, Fact>();
  const concepts = [
    ...tags[field].map((tag) => ({ taxonomy: 'us-gaap', name: tag, concept: facts?.['us-gaap']?.[tag] })),
    ...[...new Set([...(ifrsTags[field] ?? []), ...tags[field]])].map((tag) => ({ taxonomy: 'ifrs-full', name: tag, concept: facts?.['ifrs-full']?.[tag] })),
  ];
  for (const candidate of concepts) {
    const { taxonomy, name, concept } = candidate;
    const units = concept?.units;
    if (!units) continue;
    const unit = field === 'sharesDiluted' ? 'shares' : currency;
    const list: Fact[] = units[unit] ?? [];
    const out = new Map<string, Fact>();
    for (const raw of list) {
      const f: Fact = { ...raw, taxonomy, concept: name, unit };
      // Preserve invalid diluted-share facts so valuation can report why its
      // per-share DCF is unavailable instead of silently falling back to a
      // different share count. Other statement fields still require finite values.
      if (!Number.isFinite(f.val) && field !== 'sharesDiluted') continue;
      const forms = period === 'annual' ? ['10-K', '10-K/A', '20-F', '40-F'] : ['10-Q', '10-Q/A'];
      if (!forms.includes(f.form)) continue;
      if (!instant.has(field)) {
        if (!f.start) continue;
        const d = days(f.start, f.end);
        if (period === 'annual' ? d < 350 || d > 380 : d < 80 || d > 100) continue;
      }
      const prev = out.get(f.end);
      if (!prev || f.filed > prev.filed) out.set(f.end, f);
    }
    for (const [end, fact] of out) if (!combined.has(end)) combined.set(end, fact);
  }
  return combined;
}

export function statementsFromFacts(facts: any, period: 'annual' | 'quarterly', currency = reportingCurrency(facts)): Statement[] {
  const fields = Object.keys(tags);
  const byField = Object.fromEntries(fields.map((f) => [f, series(facts, f, period, currency)]));
  // Periods are defined by revenue or net income flows.
  const ends = new Set<string>([...byField.revenue.keys(), ...byField.netIncome.keys()]);
  const nearest = (m: Map<string, Fact>, end: string) => {
    if (m.has(end)) return m.get(end)!;
    // Instants sometimes land a day or two off the flow end date.
    for (const [k, v] of m) if (Math.abs(days(k, end)) <= 7) return v;
    return null;
  };
  return [...ends].sort().map((end) => {
    const selected = Object.fromEntries(fields.map((f) => [f, nearest(byField[f], end)])) as Record<string, Fact | null>;
    const get = (f: string) => selected[f]?.val ?? null;
    // LongTermDebt already includes the current portion; otherwise add non-current and current parts.
    const total = get('ltDebtTotal'), non = get('ltDebtNon'), cur = get('ltDebtCurrent'), sd = get('shortDebt');
    const lt = total ?? (non === null && cur === null ? null : (non ?? 0) + (cur ?? 0));
    const debt = lt === null && sd === null ? null : (lt ?? 0) + (sd ?? 0);
    const s: Statement = { fiscalYear: Number(end.slice(0, 4)), end,
      factProvenance: Object.fromEntries(Object.entries(selected).filter((entry): entry is [string, Fact] => entry[1] !== null).map(([field, fact]) => [field, {
        taxonomy: fact.taxonomy!, concept: fact.concept!, unit: fact.unit!, start: fact.start, end: fact.end, form: fact.form, filed: fact.filed,
      }])) };
    for (const f of fields) if (!['ltDebtTotal', 'ltDebtNon', 'ltDebtCurrent', 'shortDebt'].includes(f)) (s as any)[f] = get(f);
    s.debt = debt;
    if (s.capex !== null && s.capex !== undefined) s.capex = Math.abs(s.capex);
    return s;
  });
}

export async function secStatements(symbol: string, cfg: SecConfig) {
  const { cik, name } = await cikFor(symbol, cfg);
  const url = `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`;
  const d = await httpJson<any>('sec', url, { headers: headers(cfg) });
  const currency = reportingCurrency(d.facts);
  const annual = statementsFromFacts(d.facts, 'annual', currency).slice(-10);
  const quarterly = statementsFromFacts(d.facts, 'quarterly', currency).slice(-8);
  const so = d.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares as Fact[] | undefined;
  const latestShares = so?.length ? [...so].sort((a, b) => a.end.localeCompare(b.end)).at(-1)! : null;
  const asOf = [annual.at(-1)?.end, quarterly.at(-1)?.end].filter(Boolean).sort().at(-1) ?? now().slice(0, 10);
  const sharesOutstanding = latestShares && Number.isFinite(latestShares.val) && latestShares.val > 0 ? latestShares.val : null;
  return { data: { annual, quarterly, currency, sharesOutstanding, name: d.entityName ?? name, cik }, source: 'SEC EDGAR XBRL', asOf, fetchedAt: now(), url } satisfies Sourced<unknown>;
}
