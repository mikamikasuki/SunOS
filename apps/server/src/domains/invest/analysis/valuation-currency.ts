import { isCalendarDate } from '../../../http.js';
import { todayIso } from '../clock.js';
import type { InvestData } from '../data.js';
import type { Statement } from '../quant/fundamentals.js';
import { isStale } from '../providers/types.js';

const monetaryFields: (keyof Statement)[] = ['revenue', 'costOfRevenue', 'grossProfit', 'operatingIncome', 'netIncome', 'pretaxIncome', 'taxExpense', 'interestExpense', 'da', 'sbc', 'cfo', 'capex', 'dividendsPaid', 'buybacks', 'totalAssets', 'totalLiabilities', 'equity', 'currentAssets', 'currentLiabilities', 'cash', 'debt', 'receivables', 'inventory', 'goodwill', 'retainedEarnings'];

/** Snapshot translation for valuation, separate from native-currency accounting history. */
export function valuationStatements(statements: readonly Statement[], usdPerReportingUnit: number, reportingSharesPerListedUnit: number) {
  return statements.map((original) => {
    const converted = { ...original };
    for (const field of monetaryFields) {
      const value = original[field];
      if (typeof value === 'number' && Number.isFinite(value)) Object.assign(converted, { [field]: value * usdPerReportingUnit });
    }
    if (original.sharesDiluted != null) converted.sharesDiluted = original.sharesDiluted / reportingSharesPerListedUnit;
    if (original.sharesOutstanding != null) converted.sharesOutstanding = original.sharesOutstanding / reportingSharesPerListedUnit;
    return converted;
  });
}

export async function valuationFx(data: InvestData, currency: string, from: string) {
  const result = await data.fx(currency, 'USD', from);
  const points = result.data.filter((point) => isCalendarDate(point.date) && point.date <= todayIso() && Number.isFinite(point.value) && point.value > 0).sort((a, b) => a.date.localeCompare(b.date));
  const asOf = points.at(-1)?.date ?? result.asOf;
  return { ...result, asOf, stale: !points.length || isStale(asOf, 'fx'), rateAt: (date: string) => [...points].reverse().find((point) => point.date <= date) ?? null };
}
