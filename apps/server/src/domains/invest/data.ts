/** Data service: settings, asset classification, cache with TTLs, and primary → fallback chains per data type. */
import { one, type Db } from '../../db.js';
import type { Bar } from './quant/returns.js';
import { alphaVantage, avEarnings, bls, coinbase, ecbRates, ecb, frankfurter, fred, kraken, marketdata, massive, tiingo, treasury, type Keys } from './providers/market.js';
import { secFilings, secStatements } from './providers/sec.js';
import { isStale, ProviderError, type AssetType, type PriceProvider, type Sourced, type staleAfterDays } from './providers/types.js';
import { nowDate, nowMs, todayIso } from './clock.js';
import { isCalendarDate, HttpError } from '../../http.js';

export interface InvestSettings {
  keys: Keys;
  /** SEC asks automated clients to declare "Name email". Stored locally, sent only to sec.gov. */
  secUserAgent: string | null;
  baseCurrency: string;
  privacy: { weightsOnly: boolean; hideTickers: boolean };
  noticeSeen: boolean;
}

const defaults: InvestSettings = { keys: {}, secUserAgent: null, baseCurrency: 'USD', privacy: { weightsOnly: true, hideTickers: false }, noticeSeen: false };

export async function getInvestSettings(db: Db): Promise<InvestSettings> {
  const row = await one<{ value: Partial<InvestSettings> }>(db, "SELECT value FROM settings WHERE key='invest'");
  const v = row?.value ?? {};
  return { ...defaults, ...v, keys: { ...(v.keys ?? {}) }, privacy: { ...defaults.privacy, ...(v.privacy ?? {}) } };
}

export async function saveInvestSettings(db: Db, s: InvestSettings) {
  await db.query("INSERT INTO settings(key,value) VALUES ('invest',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [JSON.stringify(s)]);
}

/** Explicit per-listed-unit share basis, shared by interactive and background analyses. */
export async function getShareRatios(db: Db): Promise<Record<string, number>> {
  const row = await one<{ value: unknown }>(db, "SELECT value FROM settings WHERE key='invest_share_ratios'");
  const value = row?.value ?? {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some((ratio) => typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0)) throw new HttpError(400, 'LISTED_SHARE_RATIO', '已保存的上市证券股本口径无效，请重新设置');
  return Object.fromEntries(Object.entries(value).map(([symbol, ratio]) => [classify(symbol).symbol, ratio as number]));
}

export async function saveShareRatio(db: Db, symbol: string, sharesPerUnit: number) {
  if (!Number.isFinite(sharesPerUnit) || sharesPerUnit <= 0) throw new HttpError(400, 'LISTED_SHARE_RATIO', '上市证券股本口径须为正数');
  const canonical = classify(symbol).symbol;
  await db.query("INSERT INTO settings(key,value) VALUES ('invest_share_ratios',$1::jsonb) ON CONFLICT (key) DO UPDATE SET value=settings.value || EXCLUDED.value, updated_at=now()", [JSON.stringify({ [canonical]: sharesPerUnit })]);
  return { symbol: canonical, sharesPerUnit };
}

/** Settings as shown to the client: keys masked. */
export function publicSettings(s: InvestSettings) {
  const mask = (k?: string | null) => (k ? `••••${k.slice(-4)}` : null);
  return { ...s, keys: Object.fromEntries(Object.entries(s.keys).map(([k, v]) => [k, mask(v)])) };
}

// ---------- asset classification ----------

const etfs: Record<string, { type: AssetType; name: string; proxyFor?: string; region?: string; style?: string }> = {
  SPY: { type: 'etf', name: 'SPDR S&P 500 ETF' }, VOO: { type: 'etf', name: 'Vanguard S&P 500 ETF' }, IVV: { type: 'etf', name: 'iShares Core S&P 500 ETF' },
  QQQ: { type: 'etf', name: 'Invesco QQQ（纳斯达克 100）' }, VTI: { type: 'etf', name: 'Vanguard Total Stock Market ETF' }, IWM: { type: 'etf', name: 'iShares Russell 2000 ETF' },
  DIA: { type: 'etf', name: 'SPDR Dow Jones ETF' }, VEA: { type: 'etf', name: 'Vanguard FTSE Developed Markets ETF' }, VWO: { type: 'etf', name: 'Vanguard FTSE Emerging Markets ETF' },
  EFA: { type: 'etf', name: 'iShares MSCI EAFE ETF' }, EEM: { type: 'etf', name: 'iShares MSCI Emerging Markets ETF' }, VXUS: { type: 'etf', name: 'Vanguard Total International Stock ETF' },
  XLK: { type: 'etf', name: '科技行业 SPDR' }, XLF: { type: 'etf', name: '金融行业 SPDR' }, XLE: { type: 'etf', name: '能源行业 SPDR' }, XLV: { type: 'etf', name: '医疗行业 SPDR' },
  XLI: { type: 'etf', name: '工业行业 SPDR' }, XLY: { type: 'etf', name: '可选消费 SPDR' }, XLP: { type: 'etf', name: '必需消费 SPDR' }, XLU: { type: 'etf', name: '公用事业 SPDR' },
  XLB: { type: 'etf', name: '原材料 SPDR' }, XLRE: { type: 'etf', name: '房地产 SPDR' }, XLC: { type: 'etf', name: '通信服务 SPDR' }, SMH: { type: 'etf', name: 'VanEck 半导体 ETF' },
  KWEB: { type: 'etf', name: 'KraneShares 中概互联网 ETF' }, FXI: { type: 'etf', name: 'iShares 中国大盘 ETF' }, MCHI: { type: 'etf', name: 'iShares MSCI 中国 ETF' }, ARKK: { type: 'etf', name: 'ARK Innovation ETF' },
  TLT: { type: 'bond', name: 'iShares 20 年以上美国国债 ETF' }, IEF: { type: 'bond', name: 'iShares 7–10 年美国国债 ETF' }, SHY: { type: 'bond', name: 'iShares 1–3 年美国国债 ETF' },
  BND: { type: 'bond', name: 'Vanguard 全美债券 ETF' }, AGG: { type: 'bond', name: 'iShares 核心美国综合债券 ETF' }, LQD: { type: 'bond', name: 'iShares 投资级公司债 ETF' },
  HYG: { type: 'bond', name: 'iShares 高收益公司债 ETF' }, TIP: { type: 'bond', name: 'iShares 通胀保值国债 ETF' }, BIL: { type: 'bond', name: 'SPDR 1–3 个月国库券 ETF' },
  GLD: { type: 'commodity', name: 'SPDR 黄金 ETF', proxyFor: '黄金' }, IAU: { type: 'commodity', name: 'iShares 黄金 ETF', proxyFor: '黄金' }, SLV: { type: 'commodity', name: 'iShares 白银 ETF', proxyFor: '白银' },
  USO: { type: 'commodity', name: '美国原油基金', proxyFor: 'WTI 原油（期货滚动，长期与现货偏离）' }, UNG: { type: 'commodity', name: '美国天然气基金', proxyFor: '天然气（期货滚动）' },
  DBC: { type: 'commodity', name: 'Invesco 大宗商品指数基金', proxyFor: '综合大宗商品' }, CPER: { type: 'commodity', name: '美国铜指数基金', proxyFor: '铜' },
  VNQ: { type: 'reit', name: 'Vanguard 房地产信托 ETF' }, SCHH: { type: 'reit', name: 'Schwab 美国 REIT ETF' }, IYR: { type: 'reit', name: 'iShares 美国房地产 ETF' },
};

const indexProxy: Record<string, string> = { '^GSPC': 'SPY', SPX: 'SPY', '^NDX': 'QQQ', NDX: 'QQQ', '^DJI': 'DIA', '^RUT': 'IWM', 'S&P500': 'SPY', '标普500': 'SPY', '纳斯达克100': 'QQQ' };
const commodityAlias: Record<string, string> = { GOLD: 'GLD', 黄金: 'GLD', SILVER: 'SLV', 白银: 'SLV', OIL: 'USO', WTI: 'USO', 原油: 'USO', 'NATURAL GAS': 'UNG', 天然气: 'UNG', COPPER: 'CPER', 铜: 'CPER' };
const cryptoBases = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'ADA', 'DOGE', 'AVAX', 'DOT', 'LINK', 'LTC', 'BCH', 'MATIC', 'UNI', 'ATOM', 'XLM', 'TRX', 'SHIB', 'NEAR', 'APT', 'ARB', 'OP', 'TON', 'SUI']);
const ccys = new Set(['USD', 'EUR', 'JPY', 'GBP', 'CNY', 'CHF', 'AUD', 'CAD', 'HKD', 'SGD', 'NZD', 'SEK', 'NOK', 'KRW', 'INR', 'MXN', 'BRL', 'ZAR', 'TRY', 'PLN', 'DKK', 'CZK', 'HUF', 'ILS', 'THB', 'IDR', 'MYR', 'PHP']);
const knownReits = new Set(['O', 'PLD', 'AMT', 'EQIX', 'SPG', 'PSA', 'WELL', 'DLR', 'VICI', 'AVB', 'EQR', 'CCI', 'SBAC', 'ARE', 'MAA', 'INVH', 'EXR', 'VTR', 'KIM', 'REG']);
const treasuryIds = new Set(['US1M', 'US3M', 'US6M', 'US1Y', 'US2Y', 'US5Y', 'US7Y', 'US10Y', 'US20Y', 'US30Y']);

export interface Asset { input: string; symbol: string; type: AssetType; name: string | null; priceSymbol: string; notes: string[]; fx?: { base: string; quote: string }; yieldTenor?: string }

/** Resolve user input (AAPL, btc, EUR/USD, 黄金, ^GSPC, US10Y) to an asset with a price symbol and notes about proxies. */
export function classify(input: string, hint?: AssetType): Asset {
  const raw = input.trim();
  const s = raw.toUpperCase().replace(/\s+/g, ' ');
  if (treasuryIds.has(s)) return { input: raw, symbol: s, type: 'bond', name: `美国国债 ${s.slice(2)} 收益率`, priceSymbol: s, notes: ['收益率曲线数据来自美国财政部；价格类分析请用国债 ETF（如 IEF、TLT）'], yieldTenor: s.slice(2) };
  if (Object.hasOwn(indexProxy, s)) return { input: raw, symbol: s, type: 'index', name: `${s}（用 ${indexProxy[s]} 作代理）`, priceSymbol: indexProxy[s], notes: [`指数本身不可交易，行情使用 ${indexProxy[s]} ETF 作代理，含费率和分红差异`] };
  if (Object.hasOwn(commodityAlias, raw) || Object.hasOwn(commodityAlias, s)) {
    const p = Object.hasOwn(commodityAlias, raw) ? commodityAlias[raw] : commodityAlias[s];
    return { input: raw, symbol: p, type: 'commodity', name: etfs[p].name, priceSymbol: p, notes: [`商品现货没有免费官方日线，使用 ${p} 作代理：${etfs[p].proxyFor}`] };
  }
  const fxm = s.match(/^([A-Z]{3})[/ ]?([A-Z]{3})(=X)?$/);
  if (fxm && ccys.has(fxm[1]) && ccys.has(fxm[2]) && hint !== 'stock') return { input: raw, symbol: `${fxm[1]}/${fxm[2]}`, type: 'fx', name: `${fxm[1]}/${fxm[2]}`, priceSymbol: `${fxm[1]}${fxm[2]}`, notes: ['外汇为央行参考汇率（每日一次），不含高低价和成交量'], fx: { base: fxm[1], quote: fxm[2] } };
  const cm = s.match(/^([A-Z0-9]{2,6})(?:[-/]?(USD|USDT|USDC))?$/);
  if (hint === 'crypto' || (cm && cryptoBases.has(cm[1]) && (cm[2] || !etfs[cm[1]]))) {
    const base = (cm?.[1] ?? s).replace(/[-/].*$/, '');
    return { input: raw, symbol: `${base}-USD`, type: 'crypto', name: base, priceSymbol: `${base}-USD`, notes: ['加密资产 7×24 交易，日线按 UTC 切分'] };
  }
  const e = etfs[s];
  if (e) return { input: raw, symbol: s, type: hint ?? e.type, name: e.name, priceSymbol: s, notes: e.proxyFor ? [`代理：${e.proxyFor}`] : [] };
  return { input: raw, symbol: s, type: hint ?? (knownReits.has(s) ? 'reit' : 'stock'), name: null, priceSymbol: s, notes: [] };
}

// ---------- cache ----------

export const ttl = { daily: 6 * 3600_000, statements: 24 * 3600_000, filings: 12 * 3600_000, options: 3600_000, fx: 12 * 3600_000, macro: 24 * 3600_000 };

export interface Attempt { provider: string; ok: boolean; error?: string; code?: string }
export type WithAttempts<T> = Sourced<T> & { attempts: Attempt[] };

// Compare decimal values, not their spellings (1.0 and 1e0 are equivalent).
// JSON.parse's source context lets us detect values rounded or underflowed by
// JavaScript while keeping ordinary decimal prices such as 0.1 usable.
export function decimalKey(text: string): string | null {
  const match = /^(-?)(\d*)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match || (!match[2] && !match[3])) return null;
  let digits = (match[2] + (match[3] ?? '')).replace(/^0+/, '');
  if (!digits) return '0';
  const trailing = digits.match(/0+$/)?.[0].length ?? 0;
  if (trailing) digits = digits.slice(0, -trailing);
  const exponent = BigInt(match[4] ?? '0') - BigInt((match[3] ?? '').length) + BigInt(trailing);
  return `${match[1]}${digits}e${exponent}`;
}

export function parseUserPriceHistory(raw: string): { data: unknown; precisionLoss: boolean; precisionRows: number[] } {
  const imprecise = new WeakSet<object>();
  const parseWithSource = JSON.parse as (text: string, reviver: (this: object, key: string, value: unknown, context?: { source: string }) => unknown) => unknown;
  const data = parseWithSource(raw, function (key, value, context) {
    if (['open', 'high', 'low', 'close', 'volume'].includes(key) && typeof value === 'number') {
      if (!context || !Number.isFinite(value) || decimalKey(context.source) !== decimalKey(String(value))) imprecise.add(this);
    }
    return value;
  });
  const precisionRows = Array.isArray(data) ? data.flatMap((item, index) => item && typeof item === 'object' && imprecise.has(item) ? [index + 1] : []) : [];
  return { data, precisionLoss: precisionRows.length > 0, precisionRows };
}

/** Do not silently discard malformed saved observations or splice returns across them. */
export function isValidUserPriceHistory(data: unknown): data is Bar[] {
  const dates = new Set<string>();
  return Array.isArray(data) && data.every((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const bar = item as Partial<Bar>;
    if (typeof bar.date !== 'string' || !isCalendarDate(bar.date) || bar.date.startsWith('0000-') || dates.has(bar.date)) return false;
    dates.add(bar.date);
    if (![bar.open, bar.high, bar.low, bar.close, bar.volume].every((value) => typeof value === 'number' && Number.isFinite(value))) return false;
    return bar.high! >= Math.max(bar.open!, bar.close!) && bar.low! <= Math.min(bar.open!, bar.close!) && bar.volume! >= 0;
  });
}

export class InvestData {
  private memo = new Map<string, Promise<unknown>>();
  constructor(private db: Db, private settings: InvestSettings, private opts: { offline?: boolean; shareRatios?: Record<string, number> } = {}) {}

  static async create(db: Db) { return new InvestData(db, await getInvestSettings(db), { shareRatios: await getShareRatios(db) }); }

  shareRatios() { return { ...(this.opts.shareRatios ?? {}) }; }

  private priceHistory<T extends Sourced<Bar[]>>(history: T, from: string): T {
    // Unknown exchanges may already be on the next civil day. Do not assume the server's timezone.
    const calendar = (zone: string) => {
      const parts = new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(nowDate());
      const get = (type: string) => parts.find((part) => part.type === type)!.value;
      return `${get('year')}-${get('month')}-${get('day')}`;
    };
    let latestDay: string;
    try { latestDay = calendar(history.timeZone || 'Pacific/Kiritimati'); }
    catch { latestDay = calendar('Pacific/Kiritimati'); }
    const data = history.data.filter((bar) => isCalendarDate(bar.date) && bar.date >= from && bar.date <= latestDay).sort((a, b) => a.date.localeCompare(b.date));
    if (!data.length) throw new ProviderError('prices', 'not_found', '所请求时段没有有效的已发生交易日行情');
    const excluded = history.data.filter((bar) => !isCalendarDate(bar.date) || bar.date > latestDay).length;
    return { ...history, data, asOf: data[data.length - 1].date, ...(excluded ? { notes: [...(history.notes ?? []), `已排除 ${excluded} 条无效或未来日期行情，未用于当前分析`] } : {}) };
  }

  private fxHistory(history: Sourced<{ date: string; value: number }[]>, from: string) {
    // Providers and older cache entries must meet the same contract before the
    // last observation is used for valuation. Allow the furthest-ahead civil
    // date so a valid rate is not discarded merely due to server timezone.
    const parts = new Intl.DateTimeFormat('en', { timeZone: 'Pacific/Kiritimati', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(nowDate());
    const part = (type: string) => parts.find((item) => item.type === type)!.value;
    const latestDay = `${part('year')}-${part('month')}-${part('day')}`;
    if (!Array.isArray(history.data)) throw new ProviderError('fx', 'bad_response', '历史汇率数据格式无效');
    const values = new Map<string, number>();
    let future = 0;
    for (const point of history.data) {
      if (!point || typeof point.date !== 'string' || !isCalendarDate(point.date) || typeof point.value !== 'number' || !Number.isFinite(point.value) || point.value <= 0) throw new ProviderError('fx', 'bad_response', '历史汇率包含无效日期或数值');
      if (point.date > latestDay) { future++; continue; }
      if (point.date < from) continue;
      if (values.has(point.date) && values.get(point.date) !== point.value) throw new ProviderError('fx', 'bad_response', `历史汇率在 ${point.date} 含冲突记录`);
      values.set(point.date, point.value);
    }
    const data = [...values].map(([date, value]) => ({ date, value })).sort((a, b) => a.date.localeCompare(b.date));
    if (!data.length) throw new ProviderError('fx', 'not_found', '所请求时段没有有效的已发生汇率');
    return { ...history, data, asOf: data[data.length - 1].date, ...(future ? { notes: [...(history.notes ?? []), `已排除 ${future} 条未来日期汇率，未用于当前分析`] } : {}) };
  }

  private async cached<T>(key: string, provider: string, ttlMs: number, noStore: boolean, fn: () => Promise<Sourced<T>>): Promise<Sourced<T>> {
    // Request-scoped memo so one analysis never fetches the same thing twice.
    const memoKey = `${provider}:${key}`;
    if (this.memo.has(memoKey)) return this.memo.get(memoKey) as Promise<Sourced<T>>;
    const p = (async () => {
      if (!noStore) {
        const hit = await one<{ provider: string; data: Sourced<T> }>(this.db, 'SELECT provider, data FROM invest_cache WHERE key=$1 AND expires_at > now()', [memoKey]);
        // The key is provider-scoped too, but retain the persisted provenance
        // check so a mismatched/legacy row cannot be reported as this source.
        if (hit?.provider === provider) return hit.data;
      }
      const fresh = await fn();
      if (!noStore) await this.db.query('INSERT INTO invest_cache(key,provider,data,expires_at) VALUES ($1,$2,$3,now() + make_interval(secs => $4)) ON CONFLICT (key) DO UPDATE SET data=EXCLUDED.data, expires_at=EXCLUDED.expires_at, created_at=now()', [memoKey, provider, JSON.stringify(fresh), ttlMs / 1000]);
      return fresh;
    })();
    this.memo.set(memoKey, p);
    p.catch(() => this.memo.delete(memoKey));
    return p;
  }

  /** Try providers in order; collect every failure so the UI can say exactly what was unavailable. */
  private async chain<T>(label: string, steps: { id: string; run: () => Promise<Sourced<T>> }[], staleKind: keyof typeof staleAfterDays): Promise<WithAttempts<T>> {
    const attempts: Attempt[] = [];
    // Evaluation runs mark fictional tickers so synthetic data is never presented under a real provider's name alone.
    const synthetic = (process.env.INVEST_SYNTHETIC_TICKERS ?? '').split(',').filter(Boolean).some((t) => label.startsWith(`${t} `));
    for (const s of steps) {
      try {
        const r = await s.run();
        attempts.push({ provider: s.id, ok: true });
        return { ...r, source: synthetic ? `${r.source}（合成评测数据）` : r.source, stale: isStale(r.asOf, staleKind), attempts };
      } catch (error) {
        const e = error as ProviderError;
        attempts.push({ provider: s.id, ok: false, error: e.message, code: e.code });
      }
    }
    const err = new ProviderError('all', 'not_found', `${label}不可用：${attempts.map((a) => `${a.provider}（${a.error}）`).join('；')}`) as ProviderError & { attempts: Attempt[] };
    err.attempts = attempts;
    throw err;
  }

  private priceProviders(asset: Asset): PriceProvider[] {
    const k = this.settings.keys;
    if (asset.type === 'crypto') return [coinbase, kraken];
    return [tiingo(k), massive(k), alphaVantage(k)];
  }

  /** Daily bars. User-imported history takes priority; FX uses reference rates; treasury tenors use the yield curve. */
  async prices(asset: Asset, from: string): Promise<WithAttempts<Bar[]>> {
    const noteCryptoGaps = <T extends Sourced<Bar[]>>(history: T): T => {
      if (asset.type !== 'crypto') return history;
      let missingDays = 0;
      let first = '';
      let last = '';
      for (let i = 1; i < history.data.length; i++) {
        const previous = history.data[i - 1].date;
        const current = history.data[i].date;
        const days = (Date.parse(`${current}T00:00:00Z`) - Date.parse(`${previous}T00:00:00Z`)) / 86_400_000;
        if (days > 1) { missingDays += days - 1; if (!first) first = previous; last = current; }
      }
      return missingDays ? { ...history, notes: [...(history.notes ?? []), `加密资产日线内部有 ${missingDays} 个日期没有观测（区间 ${first} 至 ${last}）；可能是无成交或数据缺口，期间价格路径未知`] } : history;
    };
    const user = await one<{ raw: string; label: string; as_of: string }>(this.db, "SELECT data::text AS raw, label, as_of::text FROM invest_user_data WHERE kind='prices' AND symbol=$1", [asset.priceSymbol]);
    if (user) {
      const parsed = parseUserPriceHistory(user.raw);
      if (parsed.precisionLoss) throw new HttpError(400, 'PRICE_HISTORY_PRECISION', '已保存价格的数值超出分析精度，无法可靠计算；请在价格历史中查看或下载原始数据');
      if (!isValidUserPriceHistory(parsed.data)) throw new HttpError(400, 'PRICE_HISTORY_INVALID', '已保存的价格历史包含无效或重复记录，无法用于分析；请先备份并检查历史数据');
      const history = noteCryptoGaps(this.priceHistory({ data: parsed.data, source: `用户导入：${user.label || '价格文件'}`, asOf: user.as_of, fetchedAt: user.as_of }, from));
      return { ...history, stale: isStale(history.asOf, 'daily'), attempts: [{ provider: 'user', ok: true }] };
    }
    if (asset.type === 'fx' && asset.fx) {
      const r = await this.fx(asset.fx.base, asset.fx.quote, from);
      return { ...r, data: r.data.map((p) => ({ date: p.date, open: p.value, high: p.value, low: p.value, close: p.value, volume: 0 })) };
    }
    if (asset.yieldTenor) {
      const r = await this.macro(`treasury:${asset.yieldTenor}`, from);
      return { ...r, data: r.data.map((p) => ({ date: p.date, open: p.value, high: p.value, low: p.value, close: p.value, volume: 0 })), notes: [...(r.notes ?? []), '数值为收益率（%），不是价格'] };
    }
    return this.chain(`${asset.symbol} 行情`, this.priceProviders(asset).map((p) => ({ id: p.id, run: async () => noteCryptoGaps(this.priceHistory(await this.cached(`daily${p.id === 'coinbase' ? ':v2' : ''}:${asset.priceSymbol}:${from}`, p.id, ttl.daily, false, async () => this.priceHistory(await p.daily(asset.priceSymbol, from), from)), from)) })), 'daily');
  }

  async statements(symbol: string) {
    const cfg = { userAgent: this.settings.secUserAgent };
    return this.chain(`${symbol} 财报`, [{ id: 'sec', run: () => this.cached(`facts:v2:${symbol}`, 'sec', ttl.statements, false, () => secStatements(symbol, cfg)) }], 'statements');
  }

  async filings(symbol: string) {
    const cfg = { userAgent: this.settings.secUserAgent };
    return this.chain(`${symbol} 公告`, [{ id: 'sec', run: () => this.cached(`filings:${symbol}`, 'sec', ttl.filings, false, () => secFilings(symbol, cfg)) }], 'filings');
  }

  async fx(base: string, quote: string, from: string) {
    if (base === quote) return { data: [{ date: from, value: 1 }], source: '同一币种', asOf: todayIso(), fetchedAt: nowDate().toISOString(), attempts: [], stale: false };
    return this.chain(`${base}/${quote} 汇率`, [frankfurter, ecb].map((p) => ({ id: p.id, run: async () => this.fxHistory(await this.cached(`fx${p.id === 'ecb' ? ':v2' : ''}:${base}${quote}:${from}`, p.id, ttl.fx, false, async () => this.fxHistory(await p.history(base, quote, from), from)), from) })), 'fx');
  }

  /**
   * Macro series. Ids: `fred:<SERIES>` (needs key, never cached), `treasury:<tenor>`, `bls:<SERIES>`, or a shorthand
   * (rate10y, rate2y, rate3m, cpi) that tries FRED then the official fallback.
   */
  async macro(id: string, from: string) {
    const k = this.settings.keys;
    const F = fred(k);
    const shorthand: Record<string, [string, string]> = { rate10y: ['DGS10', 'treasury:10Y'], rate2y: ['DGS2', 'treasury:2Y'], rate3m: ['DGS3MO', 'treasury:3M'], rate30y: ['DGS30', 'treasury:30Y'], cpi: ['CPIAUCSL', 'bls:CUUR0000SA0'] };
    const official = (ref: string) => {
      const [src, sid] = ref.split(':');
      const p = src === 'treasury' ? treasury : src === 'ecb' ? ecbRates : bls;
      return { id: p.id, run: () => this.cached(`macro:${ref}${src === 'treasury' ? ':v2' : ''}:${from}`, p.id, ttl.macro, false, () => p.series(sid, from)) };
    };
    const fromFred = (sid: string) => ({ id: 'fred', run: () => F.series(sid, from) });
    if (id === 'estr') return this.chain('€STR', [official('ecb:estr')], 'macro');
    if (shorthand[id]) return this.chain(`宏观序列 ${id}`, [...(k.fred ? [fromFred(shorthand[id][0])] : []), official(shorthand[id][1])], 'macro');
    if (id.startsWith('fred:')) return this.chain(`FRED ${id.slice(5)}`, [fromFred(id.slice(5))], 'macro');
    return this.chain(`宏观序列 ${id}`, [official(id)], 'macro');
  }

  async options(symbol: string, expiry?: string) {
    const user = await one<{ data: any; label: string; as_of: string }>(this.db, "SELECT data, label, as_of::text FROM invest_user_data WHERE kind='chain' AND symbol=$1", [symbol.toUpperCase()]);
    const steps = [
      ...(user ? [{ id: 'user', run: async () => ({ data: user.data, source: `用户导入：${user.label || '期权链'}`, asOf: user.as_of, fetchedAt: user.as_of }) }] : []),
      { id: 'marketdata', run: () => this.cached(`chain:${symbol}:${expiry ?? 'next'}`, 'marketdata', ttl.options, false, () => marketdata(this.settings.keys).chain(symbol, expiry)) },
    ];
    return this.chain(`${symbol} 期权链`, steps, 'options');
  }

  async earnings(symbol: string) {
    const p = avEarnings(this.settings.keys);
    return this.chain(`${symbol} 财报日历`, [{ id: p.id, run: () => this.cached(`earnings:${symbol}`, p.id, ttl.statements, false, () => p.earnings(symbol)) }], 'filings');
  }

  async recordIv(symbol: string, day: string, iv: number, source: string) {
    await this.db.query('INSERT INTO invest_iv_history(symbol,day,atm_iv,source) VALUES ($1,$2,$3,$4) ON CONFLICT (symbol,day) DO UPDATE SET atm_iv=EXCLUDED.atm_iv, source=EXCLUDED.source', [symbol.toUpperCase(), day, iv, source]);
  }
  async ivHistory(symbol: string, from: string) {
    return (await this.db.query('SELECT day::text AS day, atm_iv AS iv FROM invest_iv_history WHERE symbol=$1 AND day >= $2 ORDER BY day', [symbol.toUpperCase(), from])).rows as { day: string; iv: number }[];
  }

  /** Cross-check the last close between two crypto venues or two FX sources; returns the gap when both answer. */
  async crossCheck(asset: Asset, from: string) {
    try {
      if (asset.type === 'crypto') {
        const [a, b] = await Promise.allSettled([coinbase.daily(asset.priceSymbol, from), kraken.daily(asset.priceSymbol, from)]);
        if (a.status === 'fulfilled' && b.status === 'fulfilled') {
          const mb = new Map(b.value.data.map((x) => [x.date, x.close]));
          const la = [...a.value.data].reverse().find((x) => mb.has(x.date));
          if (la) return { date: la.date, a: { source: a.value.source, close: la.close }, b: { source: b.value.source, close: mb.get(la.date)! }, gap: la.close / mb.get(la.date)! - 1 };
        }
      }
      if (asset.type === 'fx' && asset.fx) {
        const [a, b] = await Promise.allSettled([frankfurter.history(asset.fx.base, asset.fx.quote, from), ecb.history(asset.fx.base, asset.fx.quote, from)]);
        if (a.status === 'fulfilled' && b.status === 'fulfilled') {
          const mb = new Map(b.value.data.map((x) => [x.date, x.value]));
          const la = [...a.value.data].reverse().find((x) => mb.has(x.date));
          if (la) return { date: la.date, a: { source: a.value.source, close: la.value }, b: { source: b.value.source, close: mb.get(la.date)! }, gap: la.value / mb.get(la.date)! - 1 };
        }
      }
    } catch { /* cross-check is best effort */ }
    return null;
  }
}

export const yearsAgo = (n: number) => new Date(nowMs() - n * 365.25 * 86_400_000).toISOString().slice(0, 10);
