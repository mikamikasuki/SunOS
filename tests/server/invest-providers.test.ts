import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const REPO = resolve(import.meta.dirname, '../..');
const FIXTURES = resolve(REPO, 'evals/invest/fixtures/live');

type Market = typeof import('../../apps/server/src/domains/invest/providers/market.js');
type Http = typeof import('../../apps/server/src/domains/invest/providers/http.js');
type Types = typeof import('../../apps/server/src/domains/invest/providers/types.js');
type Data = typeof import('../../apps/server/src/domains/invest/data.js');

let market: Market, http: Http, types: Types, data: Data;

beforeAll(async () => {
  // Pin the clock and replay recorded responses before the modules are imported.
  process.env.INVEST_FIXTURES = FIXTURES;
  process.env.INVEST_NOW = readFileSync(resolve(FIXTURES, 'now.txt'), 'utf8').trim();
  delete process.env.INVEST_RECORD;
  delete process.env.INVEST_OFFLINE_PROVIDERS;
  market = await import('../../apps/server/src/domains/invest/providers/market.js');
  http = await import('../../apps/server/src/domains/invest/providers/http.js');
  types = await import('../../apps/server/src/domains/invest/providers/types.js');
  data = await import('../../apps/server/src/domains/invest/data.js');
  http.resetLimits();
});

const sortedAsc = (xs: { date: string }[]) => xs.every((x, i) => i === 0 || xs[i - 1].date <= x.date);

describe('recorded fixtures (offline replay)', () => {
  it('coinbase.daily BTC-USD returns sorted positive closes', async () => {
    const r = await market.coinbase.daily('BTC-USD', '2026-09-16');
    expect(r.data.length).toBeGreaterThan(20);
    expect(sortedAsc(r.data)).toBe(true);
    expect(r.data.every((b) => b.close > 0)).toBe(true);
    expect(r.asOf).toBe(r.data.at(-1)!.date);
    expect(r.asOf).toBe('2026-10-23');
    expect(r.source).toContain('Coinbase');
    expect(r.source).toContain('BTC-USD');
  });

  it('kraken.daily BTC-USD maps to XBTUSD and returns sorted bars', async () => {
    const r = await market.kraken.daily('BTC-USD');
    expect(r.data.length).toBeGreaterThan(0);
    expect(sortedAsc(r.data)).toBe(true);
    expect(r.data.every((b) => b.close > 0 && b.high >= b.low)).toBe(true);
    expect(r.asOf).toBe(r.data.at(-1)!.date);
    expect(r.source).toContain('XBTUSD');
  });

  it('treasury.series 10Y returns sorted positive yields from the recorded years', async () => {
    const r = await market.treasury.series('10Y', '2025-10-01');
    expect(r.data.length).toBeGreaterThan(50);
    expect(sortedAsc(r.data)).toBe(true);
    expect(r.data.every((p) => p.value > 0 && p.date >= '2025-10-01')).toBe(true);
    expect(r.asOf).toBe(r.data.at(-1)!.date);
    expect(r.source).toContain('10Y');
  });

  it('bls.series CPI-U returns monthly first-of-month dates in order', async () => {
    const r = await market.bls.series('CUUR0000SA0', '2024-01-01');
    expect(r.data.length).toBeGreaterThan(20);
    expect(sortedAsc(r.data)).toBe(true);
    expect(r.data.every((p) => /^\d{4}-\d{2}-01$/.test(p.date) && p.value > 0)).toBe(true);
    expect(r.asOf).toBe('2026-09-01');
  });

  it('marketdata.chain AAPL returns contracts with positive strikes and expirations', async () => {
    const r = await market.marketdata({}).chain('AAPL', '2026-11-13');
    expect(r.data.contracts.length).toBeGreaterThan(10);
    expect(r.data.contracts.every((c) => c.strike > 0)).toBe(true);
    expect(r.data.contracts.every((c) => c.type === 'call' || c.type === 'put')).toBe(true);
    expect(r.data.contracts.every((c) => c.expiry === '2026-11-13')).toBe(true);
    expect(r.data.expirations.length).toBeGreaterThan(0);
    expect(sortedAsc(r.data.expirations.map((date) => ({ date })))).toBe(true);
    expect(r.source).toBeTruthy();
  });

  it('an unrecorded fx pair fails as network when offline', async () => {
    await expect(market.frankfurter.history('ZZZ', 'QQQ', '2026-01-01')).rejects.toMatchObject({ code: 'network' });
  });
});

describe('offline behaviour', () => {
  it('an unknown URL throws ProviderError code network when no recording exists', async () => {
    const err = await market.coinbase.daily('NOSUCH-USD', '2026-09-16').catch((e) => e);
    expect(err).toBeInstanceOf(types.ProviderError);
    expect(err.code).toBe('network');
  });

  it('a key-requiring provider without a key throws missing_key', async () => {
    const err = await market.tiingo({}).daily('AAPL', '2026-01-01').catch((e) => e);
    expect(err).toBeInstanceOf(types.ProviderError);
    expect(err.code).toBe('missing_key');
  });

  it('a recorded 401 from marketdata maps to missing_key, as live responses do', async () => {
    // Live path: 401/403 become missing_key (http.ts). Replay path returns bad_response for any status >= 400.
    const err = await market.marketdata({}).chain('DRFT').catch((e) => e);
    expect(err).toBeInstanceOf(types.ProviderError);
    expect(err.code).toBe('missing_key');
  });
});

describe('redactUrl', () => {
  it('hides API keys in query parameters', () => {
    const out = http.redactUrl('https://api.tiingo.com/tiingo/daily/aapl/prices?startDate=2026-01-01&token=SECRET123');
    expect(out).not.toContain('SECRET123');
    expect(out).toContain('token=REDACTED');
    expect(out).toContain('startDate=2026-01-01');
  });

  it('hides api_key and apikey variants', () => {
    expect(http.redactUrl('https://api.stlouisfed.org/fred/series?api_key=ABC&x=1')).not.toContain('ABC');
    expect(http.redactUrl('https://www.alphavantage.co/query?apikey=XYZ')).not.toContain('XYZ');
  });
});

describe('classify()', () => {
  let classify: Data['classify'];
  beforeAll(() => { classify = data.classify; });

  it('AAPL is a stock', () => {
    const a = classify('AAPL');
    expect(a.type).toBe('stock');
    expect(a.symbol).toBe('AAPL');
  });

  it('SPY is an ETF', () => {
    expect(classify('SPY').type).toBe('etf');
  });

  it('TLT is a bond', () => {
    expect(classify('TLT').type).toBe('bond');
  });

  it('BTC resolves to the BTC-USD crypto symbol', () => {
    const a = classify('BTC');
    expect(a.type).toBe('crypto');
    expect(a.symbol).toBe('BTC-USD');
    expect(a.priceSymbol).toBe('BTC-USD');
  });

  it('EUR/USD is an fx pair', () => {
    const a = classify('EUR/USD');
    expect(a.type).toBe('fx');
    expect(a.fx).toEqual({ base: 'EUR', quote: 'USD' });
  });

  it('黄金 maps to GLD with a proxy note', () => {
    const a = classify('黄金');
    expect(a.type).toBe('commodity');
    expect(a.symbol).toBe('GLD');
    expect(a.notes.some((n) => n.includes('GLD') && n.includes('代理'))).toBe(true);
  });

  it('US10Y is a bond yield with tenor 10Y', () => {
    const a = classify('US10Y');
    expect(a.type).toBe('bond');
    expect(a.yieldTenor).toBe('10Y');
  });

  it('^GSPC is an index proxied by SPY', () => {
    const a = classify('^GSPC');
    expect(a.type).toBe('index');
    expect(a.priceSymbol).toBe('SPY');
    expect(a.notes.length).toBeGreaterThan(0);
  });

  it('O is a REIT', () => {
    expect(classify('O').type).toBe('reit');
  });
});

// Needs a real key; skipped in the offline run. Clears the replay settings for this one test only.
describe('live smoke', () => {
  it.skipIf(!process.env.TIINGO_API_KEY)('tiingo returns daily bars from the live API', async () => {
    const saved = { fx: process.env.INVEST_FIXTURES, rec: process.env.INVEST_RECORD };
    delete process.env.INVEST_FIXTURES;
    try {
      const r = await market.tiingo({ tiingo: process.env.TIINGO_API_KEY! }).daily('AAPL', '2026-09-01');
      expect(r.data.length).toBeGreaterThan(0);
      expect(sortedAsc(r.data)).toBe(true);
      expect(r.data.every((b) => b.close > 0)).toBe(true);
    } finally {
      if (saved.fx) process.env.INVEST_FIXTURES = saved.fx;
    }
  });
});
