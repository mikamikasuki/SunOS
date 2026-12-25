/** Provider interfaces. One interface per data type; implementations are swappable and chained primary → fallback. */
import type { Bar } from '../quant/returns.js';
import type { Statement } from '../quant/fundamentals.js';
import type { ChainContract } from '../quant/options.js';
import { nowDate } from '../clock.js';

/** Every value the module shows carries where it came from and how old it is. */
export interface Sourced<T> {
  data: T;
  source: string;
  /** Date (or timestamp) the data describes, e.g. the last bar's date. */
  asOf: string;
  fetchedAt: string;
  /** Calendar used for daily observation dates, when supplied by the source. */
  timeZone?: string;
  url?: string;
  /** Set when asOf is older than the data type's freshness threshold. */
  stale?: boolean;
  notes?: string[];
}

export type AssetType = 'stock' | 'etf' | 'fund' | 'index' | 'bond' | 'fx' | 'crypto' | 'commodity' | 'reit';

export interface PriceProvider { id: string; label: string; supports: AssetType[]; needsKey?: string; daily(symbol: string, from: string): Promise<Sourced<Bar[]>> }
export interface FundamentalsProvider { id: string; label: string; needsKey?: string; statements(symbol: string): Promise<Sourced<{ annual: Statement[]; quarterly: Statement[]; currency?: string; sharesOutstanding: number | null; name: string; cik?: string; sic?: string }>> }
export interface Filing { form: string; date: string; reportDate?: string; accession: string; url: string; items?: string }
export interface FilingsProvider { id: string; label: string; filings(symbol: string): Promise<Sourced<{ filings: Filing[]; name: string; sicDescription?: string; exchange?: string }>> }
export interface MacroProvider { id: string; label: string; needsKey?: string; noStore?: boolean; series(id: string, from: string): Promise<Sourced<{ date: string; value: number }[]>> }
export interface OptionsProvider { id: string; label: string; needsKey?: string; chain(symbol: string, expiry?: string): Promise<Sourced<{ underlying: number | null; contracts: ChainContract[]; expirations: string[] }>> }
export interface FxProvider { id: string; label: string; needsKey?: string; history(base: string, quote: string, from: string): Promise<Sourced<{ date: string; value: number }[]>> }
export interface EventsProvider { id: string; label: string; needsKey?: string; earnings(symbol: string): Promise<Sourced<{ upcoming: { date: string; estimate: number | null }[] }>> }

export class ProviderError extends Error {
  constructor(public provider: string, public code: 'missing_key' | 'rate_limited' | 'not_found' | 'network' | 'bad_response' | 'unsupported', message: string) { super(message); }
}

/** Freshness thresholds in calendar days per data type. */
export const staleAfterDays = { daily: 6, statements: 140, options: 3, fx: 5, macro: 45, filings: 120 } as const;

export function isStale(asOf: string, kind: keyof typeof staleAfterDays, now = nowDate()) {
  const t = Date.parse(asOf.length === 10 ? `${asOf}T23:59:59Z` : asOf);
  return Number.isFinite(t) ? (now.getTime() - t) / 86_400_000 > staleAfterDays[kind] : true;
}
