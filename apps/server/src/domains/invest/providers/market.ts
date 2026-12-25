/** Price, crypto, FX, macro and options providers built on official APIs. */
import type { Bar } from '../quant/returns.js';
import { isCalendarDate } from '../../../http.js';
import { readCsvRows } from '../../../csv.js';
import type { ChainContract } from '../quant/options.js';
import { httpJson, httpText } from './http.js';
import { ProviderError, type EventsProvider, type FxProvider, type MacroProvider, type OptionsProvider, type PriceProvider, type Sourced } from './types.js';
import { nowDate, nowMs } from '../clock.js';

const now = () => nowDate().toISOString();
const need = (provider: string, key: string | null | undefined, label: string) => { if (!key) throw new ProviderError(provider, 'missing_key', `没有配置 ${label} 密钥`); return key; };
const lastDate = (b: { date: string }[]) => b.at(-1)?.date ?? '';

export interface Keys { tiingo?: string | null; alphavantage?: string | null; massive?: string | null; marketdata?: string | null; fred?: string | null }

// ---------- stocks / ETFs ----------

export const tiingo = (keys: Keys): PriceProvider => ({
  id: 'tiingo', label: 'Tiingo', needsKey: 'tiingo', supports: ['stock', 'etf', 'fund', 'reit', 'index', 'commodity', 'bond'],
  async daily(symbol, from) {
    const key = need('tiingo', keys.tiingo, 'Tiingo');
    const url = `https://api.tiingo.com/tiingo/daily/${encodeURIComponent(symbol.toLowerCase())}/prices?startDate=${from}&token=${key}`;
    const rows = await httpJson<any[]>('tiingo', url);
    if (!Array.isArray(rows) || !rows.length) throw new ProviderError('tiingo', 'not_found', `Tiingo 没有 ${symbol} 的日线`);
    // Adjusted fields fold in splits and dividends; raw close and corporate actions are kept for events.
    const bars: (Bar & { rawClose: number; dividend: number; split: number })[] = rows.map((r) => ({ date: String(r.date).slice(0, 10), open: r.adjOpen, high: r.adjHigh, low: r.adjLow, close: r.adjClose, volume: r.adjVolume, rawClose: r.close, dividend: r.divCash ?? 0, split: r.splitFactor ?? 1 }));
    return { data: bars, source: 'Tiingo（复权日线）', asOf: lastDate(bars), fetchedAt: now(), url: url.replace(key, 'REDACTED') };
  },
});

export const massive = (keys: Keys): PriceProvider => ({
  id: 'massive', label: 'Massive', needsKey: 'massive', supports: ['stock', 'etf', 'fund', 'reit', 'index', 'commodity', 'bond'],
  async daily(symbol, from) {
    const key = need('massive', keys.massive, 'Massive');
    const to = now().slice(0, 10);
    const url = `https://api.massive.com/v2/aggs/ticker/${encodeURIComponent(symbol.toUpperCase())}/range/1/day/${from}/${to}?adjusted=true&sort=asc&limit=50000&apiKey=${key}`;
    const d = await httpJson<any>('massive', url);
    const bars: Bar[] = (d.results ?? []).map((r: any) => ({ date: new Date(r.t).toISOString().slice(0, 10), open: r.o, high: r.h, low: r.l, close: r.c, volume: r.v }));
    if (!bars.length) throw new ProviderError('massive', 'not_found', `Massive 没有 ${symbol} 的日线`);
    return { data: bars, source: 'Massive（复权日线，免费档最多 2 年）', asOf: lastDate(bars), fetchedAt: now() };
  },
});

export const alphaVantage = (keys: Keys): PriceProvider => ({
  id: 'alphavantage', label: 'Alpha Vantage', needsKey: 'alphavantage', supports: ['stock', 'etf', 'fund', 'reit', 'index', 'bond', 'commodity'],
  async daily(symbol) {
    const key = need('alphavantage', keys.alphavantage, 'Alpha Vantage');
    // Free keys get the compact (≈100 trading days) unadjusted series only.
    const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(symbol)}&outputsize=compact&apikey=${key}`;
    const d = await httpJson<any>('alphavantage', url);
    if (d.Note || d.Information) throw new ProviderError('alphavantage', 'rate_limited', `Alpha Vantage：${d.Note ?? d.Information}`);
    const ts = d['Time Series (Daily)'];
    if (!ts) throw new ProviderError('alphavantage', 'not_found', `Alpha Vantage 没有 ${symbol}`);
    const bars: Bar[] = Object.entries<any>(ts).map(([date, r]) => ({ date, open: +r['1. open'], high: +r['2. high'], low: +r['3. low'], close: +r['4. close'], volume: +r['5. volume'] })).sort((a, b) => a.date.localeCompare(b.date));
    return { data: bars, source: 'Alpha Vantage（未复权，约 100 个交易日）', timeZone: typeof d['Meta Data']?.['5. Time Zone'] === 'string' ? d['Meta Data']['5. Time Zone'] : undefined, asOf: lastDate(bars), fetchedAt: now(), notes: ['未复权：拆股和分红会让历史收益失真，仅用于近期走势'] };
  },
});

// ---------- crypto ----------

const cryptoPair = (symbol: string, quote = 'USD') => {
  const s = symbol.toUpperCase().replace(/[-/]?(USD|USDT|USDC)$/, '');
  return { base: s, quote };
};

export const coinbase: PriceProvider = {
  id: 'coinbase', label: 'Coinbase Exchange', supports: ['crypto'],
  async daily(symbol, from) {
    const { base, quote } = cryptoPair(symbol);
    const product = `${base}-${quote}`;
    const bars = new Map<string, Bar>();
    let end = nowMs();
    const start = Date.parse(`${from}T00:00:00Z`);
    let emptyWindow: string | null = null;
    // 300 candles per request; walk backwards in 300-day windows.
    while (end >= start) {
      const s = Math.max(start, end - 299 * 86_400_000);
      const url = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=86400&start=${new Date(s).toISOString()}&end=${new Date(end).toISOString()}`;
      const rows = await httpJson<number[][]>('coinbase', url);
      if (!Array.isArray(rows)) throw new ProviderError('coinbase', 'not_found', `Coinbase 没有 ${product}`);
      for (const [t, low, high, open, close, volume] of rows) { const date = new Date(t * 1000).toISOString().slice(0, 10); bars.set(date, { date, open, high, low, close, volume }); }
      if (!rows.length) {
        emptyWindow = `${new Date(s).toISOString()} 至 ${new Date(end).toISOString()}`;
        break;
      }
      if (s === start) break;
      // Adjacent windows must meet: subtracting a day skips the candle whose
      // UTC timestamp falls between the two boundaries. The map deduplicates
      // any boundary candle returned by both requests.
      end = s;
    }
    const data = [...bars.values()].sort((a, b) => a.date.localeCompare(b.date));
    if (!data.length) throw new ProviderError('coinbase', 'not_found', `Coinbase 没有 ${product}`);
    return { data, source: `Coinbase Exchange ${product}（UTC 日线）`, timeZone: 'UTC', asOf: lastDate(data), fetchedAt: now(),
      ...(emptyWindow ? { notes: [`${emptyWindow} 未返回日线，未继续向更早时间查询；历史覆盖可能不完整`] } : {}) };
  },
};

export const kraken: PriceProvider = {
  id: 'kraken', label: 'Kraken', supports: ['crypto'],
  async daily(symbol) {
    const { base } = cryptoPair(symbol);
    const pair = `${base === 'BTC' ? 'XBT' : base}USD`;
    const d = await httpJson<any>('kraken', `https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1440`);
    if (d.error?.length) throw new ProviderError('kraken', 'not_found', `Kraken：${d.error.join(', ')}`);
    const key = Object.keys(d.result ?? {}).find((k) => k !== 'last');
    const data: Bar[] = (key ? d.result[key] : []).map((r: any[]) => ({ date: new Date(r[0] * 1000).toISOString().slice(0, 10), open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[6] }));
    if (!data.length) throw new ProviderError('kraken', 'not_found', `Kraken 没有 ${pair}`);
    return { data, source: `Kraken ${pair}（最近 720 天）`, timeZone: 'UTC', asOf: lastDate(data), fetchedAt: now() };
  },
};

// ---------- FX ----------

export const frankfurter: FxProvider = {
  id: 'frankfurter', label: 'Frankfurter',
  async history(base, quote, from) {
    const url = `https://api.frankfurter.dev/v2/rates?from=${from}&base=${base.toUpperCase()}&quotes=${quote.toUpperCase()}`;
    const rows = await httpJson<{ date: string; quote: string; rate: number }[]>('frankfurter', url);
    const data = (Array.isArray(rows) ? rows : []).filter((r) => r.quote === quote.toUpperCase()).map((r) => ({ date: r.date, value: r.rate }));
    if (data.some((row) => !Number.isFinite(row.value) || row.value <= 0 || !isCalendarDate(row.date))) throw new ProviderError('frankfurter', 'bad_response', 'Frankfurter 返回了无效日期或汇率，未用于估值');
    data.sort((a, b) => a.date.localeCompare(b.date));
    if (!data.length) throw new ProviderError('frankfurter', 'not_found', `Frankfurter 没有 ${base}/${quote}`);
    return { data, source: 'Frankfurter（央行参考汇率）', asOf: lastDate(data), fetchedAt: now(), url };
  },
};

/** ECB reference rates are quoted per EUR; crosses go through EUR. */
export const ecb: FxProvider = {
  id: 'ecb', label: 'ECB',
  async history(base, quote, from) {
    const leg = async (ccy: string) => {
      if (ccy === 'EUR') return null;
      const text = await httpText('ecb', `https://data-api.ecb.europa.eu/service/data/EXR/D.${ccy}.EUR.SP00.A?startPeriod=${from}&format=csvdata`);
      const [head = [], ...lines] = readCsvRows(text);
      const di = head.indexOf('TIME_PERIOD'), vi = head.indexOf('OBS_VALUE');
      if (di < 0 || vi < 0) throw new ProviderError('ecb', 'bad_response', `ECB ${ccy} 汇率缺少日期或数值列`);
      const values = new Map<string, number>();
      let unavailable = 0;
      for (const row of lines) {
        const date = row[di]?.trim();
        const raw = row[vi]?.trim();
        if (!date || !isCalendarDate(date)) throw new ProviderError('ecb', 'bad_response', `ECB ${ccy} 汇率含无效日期`);
        const value = raw ? Number(raw) : NaN;
        if (!Number.isFinite(value) || value <= 0) { unavailable++; continue; }
        if (values.has(date) && values.get(date) !== value) throw new ProviderError('ecb', 'bad_response', `ECB ${ccy} 汇率在 ${date} 含冲突记录`);
        values.set(date, value);
      }
      return { values, unavailable, ccy };
    };
    const b = await leg(base.toUpperCase()), q = await leg(quote.toUpperCase());
    if (!b && !q) return { data: [{ date: from, value: 1 }], source: '同一币种', asOf: now().slice(0, 10), fetchedAt: now() };
    const dates = [...new Set([...(b?.values.keys() ?? []), ...(q?.values.keys() ?? [])])].sort();
    const missing = dates.filter((date) => (b && !b.values.has(date)) || (q && !q.values.has(date)));
    const calculated = dates.filter((date) => (!b || b.values.has(date)) && (!q || q.values.has(date)))
      .map((date) => ({ date, value: (q ? q.values.get(date)! : 1) / (b ? b.values.get(date)! : 1) }));
    const data = calculated.filter((p) => Number.isFinite(p.value) && p.value > 0);
    if (!data.length) throw new ProviderError('ecb', 'not_found', `ECB 没有 ${base}/${quote}`);
    const notes = [
      ...[b, q].flatMap((item) => item?.unavailable ? [`ECB ${item.ccy} 有 ${item.unavailable} 条无有效汇率的记录，未用于计算`] : []),
      ...(missing.length ? [`交叉汇率有 ${missing.length} 个日期仅一侧有有效观测（${missing[0]} 至 ${missing.at(-1)}），未计算这些日期；沿用较早汇率可能掩盖波动`] : []),
      ...(calculated.length !== data.length ? [`${calculated.length - data.length} 个日期的交叉汇率无法表示，未用于计算`] : []),
    ];
    return { data, source: 'ECB 参考汇率', asOf: lastDate(data), fetchedAt: now(), ...(notes.length ? { notes } : {}) };
  },
};

// ---------- macro ----------

/** FRED terms forbid storing or caching content, so this provider is marked noStore. */
export const fred = (keys: Keys): MacroProvider => ({
  id: 'fred', label: 'FRED', needsKey: 'fred', noStore: true,
  async series(id, from) {
    const key = need('fred', keys.fred, 'FRED');
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${encodeURIComponent(id)}&observation_start=${from}&file_type=json&api_key=${key}`;
    const d = await httpJson<any>('fred', url);
    const data = (d.observations ?? []).filter((o: any) => o.value !== '.').map((o: any) => ({ date: o.date, value: Number(o.value) }));
    if (!data.length) throw new ProviderError('fred', 'not_found', `FRED 没有序列 ${id}`);
    return { data, source: `FRED ${id}`, asOf: lastDate(data), fetchedAt: now(), notes: ['This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.'] };
  },
});

/** U.S. Treasury daily par yield curve. Series ids: 1M, 3M, 6M, 1Y, 2Y, 5Y, 10Y, 30Y. */
export const treasury: MacroProvider = {
  id: 'treasury', label: '美国财政部',
  async series(id, from) {
    const field = { '1M': 'BC_1MONTH', '3M': 'BC_3MONTH', '6M': 'BC_6MONTH', '1Y': 'BC_1YEAR', '2Y': 'BC_2YEAR', '5Y': 'BC_5YEAR', '7Y': 'BC_7YEAR', '10Y': 'BC_10YEAR', '20Y': 'BC_20YEAR', '30Y': 'BC_30YEAR' }[id];
    if (!field) throw new ProviderError('treasury', 'unsupported', `财政部收益率曲线没有期限 ${id}`);
    const years: number[] = [];
    for (let y = Number(from.slice(0, 4)); y <= nowDate().getUTCFullYear(); y++) years.push(y);
    const data: { date: string; value: number }[] = [];
    for (const y of years) {
      const xml = await httpText('treasury', `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=${y}`);
      const re = new RegExp(`<d:NEW_DATE[^>]*>([^<]+)</d:NEW_DATE>[\\s\\S]*?<d:${field}[^>]*>([^<]*)</d:${field}>`, 'g');
      for (const m of xml.matchAll(re)) if (m[2]) data.push({ date: m[1].slice(0, 10), value: Number(m[2]) });
    }
    data.sort((a, b) => a.date.localeCompare(b.date));
    const out = data.filter((p) => p.date >= from);
    if (!out.length) throw new ProviderError('treasury', 'not_found', `没有 ${id} 收益率数据`);
    return { data: out, source: `美国财政部每日国债收益率曲线 ${id}`, asOf: lastDate(out), fetchedAt: now() };
  },
};

/** ECB data API (no key): the euro short-term rate (€STR), series EST.B.EU000A2X2A25.WT, in percent. */
export const ecbRates: MacroProvider = {
  id: 'ecb', label: '欧洲央行',
  async series(id, from) {
    const key = id === 'estr' ? 'EST/B.EU000A2X2A25.WT' : id;
    const text = await httpText('ecb', `https://data-api.ecb.europa.eu/service/data/${key}?startPeriod=${from}&format=csvdata`);
    const lines = text.trim().split('\n');
    const head = lines[0].split(',');
    const di = head.indexOf('TIME_PERIOD'), vi = head.indexOf('OBS_VALUE');
    const data = lines.slice(1).map((l) => l.split(',')).map((c) => ({ date: c[di], value: Number(c[vi]) })).filter((p) => p.date && Number.isFinite(p.value)).sort((a, b) => a.date.localeCompare(b.date));
    if (!data.length) throw new ProviderError('ecb', 'not_found', `欧洲央行没有序列 ${id}`);
    return { data, source: id === 'estr' ? '欧洲央行 €STR' : `欧洲央行 ${id}`, asOf: lastDate(data), fetchedAt: now() };
  },
};

/** BLS public API v1 (no key, 25 queries a day, 10 years per query). CPI-U all items: CUUR0000SA0. */
export const bls: MacroProvider = {
  id: 'bls', label: 'BLS',
  async series(id, from) {
    const body = JSON.stringify({ seriesid: [id], startyear: from.slice(0, 4), endyear: String(nowDate().getUTCFullYear()) });
    const d = await httpJson<any>('bls', 'https://api.bls.gov/publicAPI/v1/timeseries/data/', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
    if (d.status !== 'REQUEST_SUCCEEDED') throw new ProviderError('bls', 'bad_response', `BLS：${(d.message ?? []).join(' ')}`);
    const data = (d.Results?.series?.[0]?.data ?? []).filter((r: any) => /^M\d\d$/.test(r.period) && r.period !== 'M13')
      .map((r: any) => ({ date: `${r.year}-${r.period.slice(1)}-01`, value: Number(r.value) })).filter((p: { value: number }) => Number.isFinite(p.value)).sort((a: any, b: any) => a.date.localeCompare(b.date));
    if (!data.length) throw new ProviderError('bls', 'not_found', `BLS 没有序列 ${id}`);
    return { data, source: `BLS ${id}`, asOf: lastDate(data), fetchedAt: now() };
  },
};

// ---------- events ----------

/** Alpha Vantage EARNINGS_CALENDAR (CSV, needs a key): the next scheduled report dates and consensus EPS. */
export const avEarnings = (keys: Keys): EventsProvider => ({
  id: 'alphavantage', label: 'Alpha Vantage 财报日历', needsKey: 'alphavantage',
  async earnings(symbol) {
    const key = need('alphavantage', keys.alphavantage, 'Alpha Vantage');
    const text = await httpText('alphavantage', `https://www.alphavantage.co/query?function=EARNINGS_CALENDAR&symbol=${encodeURIComponent(symbol)}&horizon=6month&apikey=${key}`);
    if (/^\s*\{/.test(text)) throw new ProviderError('alphavantage', 'rate_limited', `Alpha Vantage：${JSON.parse(text).Note ?? JSON.parse(text).Information ?? '没有数据'}`);
    const [head, ...rows] = text.trim().split('\n');
    const cols = head.split(',');
    const di = cols.indexOf('reportDate'), ei = cols.indexOf('estimate');
    const upcoming = rows.map((r) => r.split(',')).filter((c) => c[di]).map((c) => ({ date: c[di], estimate: c[ei] ? Number(c[ei]) : null })).sort((a, b) => a.date.localeCompare(b.date));
    if (!upcoming.length) throw new ProviderError('alphavantage', 'not_found', `${symbol} 未来 6 个月没有排期的财报`);
    return { data: { upcoming }, source: 'Alpha Vantage 财报日历', asOf: now().slice(0, 10), fetchedAt: now() };
  },
});

// ---------- options ----------

export const marketdata = (keys: Keys): OptionsProvider => ({
  id: 'marketdata', label: 'Marketdata.app', needsKey: 'marketdata',
  async chain(symbol, expiry) {
    const headers: Record<string, string> = keys.marketdata ? { Authorization: `Bearer ${keys.marketdata}` } : {};
    const exp = await httpJson<any>('marketdata', `https://api.marketdata.app/v1/options/expirations/${encodeURIComponent(symbol.toUpperCase())}/`, { headers });
    if (exp.s !== 'ok') throw new ProviderError('marketdata', exp.s === 'no_data' ? 'not_found' : 'missing_key', `Marketdata：${exp.errmsg ?? '没有期权数据（免费额度可能需要密钥）'}`);
    const expirations: string[] = exp.expirations ?? [];
    const target = expiry ?? expirations.find((e) => (Date.parse(e) - nowMs()) / 86_400_000 >= 20) ?? expirations[0];
    const fetchOne = async (exp: string) => {
      const r = await httpJson<any>('marketdata', `https://api.marketdata.app/v1/options/chain/${encodeURIComponent(symbol.toUpperCase())}/?expiration=${exp}`, { headers });
      if (r.s !== 'ok') throw new ProviderError('marketdata', 'not_found', `Marketdata：${r.errmsg ?? '这个到期日没有数据'}`);
      return r;
    };
    const d = await fetchOne(target);
    // Two more expiries (about 60 and 120 days out) give the term structure real points; failures there are not fatal.
    if (!expiry) {
      const days = (e: string) => (Date.parse(e) - nowMs()) / 86_400_000;
      const extra = [60, 120].map((t) => expirations.filter((e) => e !== target).sort((a, b) => Math.abs(days(a) - t) - Math.abs(days(b) - t))[0]).filter((e, i, a) => e && a.indexOf(e) === i);
      for (const e of extra) {
        try {
          const more = await fetchOne(e);
          for (const k of Object.keys(d)) if (Array.isArray(d[k]) && Array.isArray(more[k])) d[k] = [...d[k], ...more[k]];
        } catch { /* keep the main expiry */ }
      }
    }
    const contracts: ChainContract[] = d.optionSymbol.map((_: string, i: number) => ({
      type: d.side[i], strike: d.strike[i], expiry: new Date(d.expiration[i] * 1000).toISOString().slice(0, 10),
      bid: d.bid[i], ask: d.ask[i], last: d.last[i], iv: d.iv?.[i] ?? null, volume: d.volume?.[i] ?? null, openInterest: d.openInterest?.[i] ?? null, delta: d.delta?.[i] ?? null,
    }));
    const updated = Math.max(...(d.updated ?? [0]));
    return { data: { underlying: d.underlyingPrice?.[0] ?? null, contracts, expirations }, source: 'Marketdata.app（免费档延迟 24 小时）', asOf: updated ? new Date(updated * 1000).toISOString() : now(), fetchedAt: now() };
  },
});
