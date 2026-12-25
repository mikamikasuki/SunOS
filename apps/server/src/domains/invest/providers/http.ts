/**
 * HTTP for data providers: timeouts, per-provider rate limits, and recorded fixtures.
 * INVEST_FIXTURES=<dir> replays recorded responses (offline tests and evals); INVEST_RECORD=<dir> records live ones.
 * Query parameters named like keys are stripped from fixture names and never logged.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { ProviderError } from './types.js';
import { publicFetchStreaming } from '../../../public-fetch.js';
import { redirectFetch } from '../../../redirect-fetch.js';

interface Bucket { capacity: number; refillMs: number; tokens: number; last: number }
const buckets = new Map<string, Bucket>();

/** Requests allowed per window for each provider (stay under published limits). */
export const limits: Record<string, { capacity: number; windowMs: number }> = {
  sec: { capacity: 8, windowMs: 1000 },
  tiingo: { capacity: 50, windowMs: 3_600_000 },
  alphavantage: { capacity: 25, windowMs: 86_400_000 },
  massive: { capacity: 5, windowMs: 60_000 },
  marketdata: { capacity: 100, windowMs: 86_400_000 },
  coinbase: { capacity: 8, windowMs: 1000 },
  kraken: { capacity: 1, windowMs: 1000 },
  frankfurter: { capacity: 5, windowMs: 1000 },
  ecb: { capacity: 5, windowMs: 1000 },
  fred: { capacity: 2, windowMs: 1000 },
  treasury: { capacity: 2, windowMs: 1000 },
  bls: { capacity: 25, windowMs: 86_400_000 },
};

function take(provider: string) {
  const l = limits[provider] ?? { capacity: 5, windowMs: 1000 };
  const now = Date.now();
  const b = buckets.get(provider) ?? { capacity: l.capacity, refillMs: l.windowMs, tokens: l.capacity, last: now };
  b.tokens = Math.min(b.capacity, b.tokens + ((now - b.last) / b.refillMs) * b.capacity);
  b.last = now;
  if (b.tokens < 1) {
    const waitMs = ((1 - b.tokens) / b.capacity) * b.refillMs;
    buckets.set(provider, b);
    return waitMs;
  }
  b.tokens -= 1;
  buckets.set(provider, b);
  return 0;
}

const secretParams = /^(api_?key|apikey|token|key|x_cg_demo_api_key|registrationkey)$/i;
const maxResponseBytes = 32 * 1024 * 1024;

async function readResponseText(provider: string, res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponseBytes) {
        void reader.cancel().catch(() => {});
        throw new ProviderError(provider, 'bad_response', `${provider} 响应超过 ${maxResponseBytes / (1024 * 1024)} MiB 上限`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

export function redactUrl(url: string) {
  const u = new URL(url);
  for (const k of [...u.searchParams.keys()]) if (secretParams.test(k)) u.searchParams.set(k, 'REDACTED');
  return u.toString();
}

export const fixtureName = (provider: string, url: string, body?: string) => `${provider}-${createHash('sha1').update(redactUrl(url) + (body ?? '')).digest('hex').slice(0, 16)}.json`;

export interface HttpOptions { headers?: Record<string, string>; method?: 'GET' | 'POST'; body?: string; timeoutMs?: number; signal?: AbortSignal; userConfiguredEndpoint?: boolean }

/** GET/POST returning the body as text. Waits briefly for short rate windows and fails fast on long ones. */
export async function httpText(provider: string, url: string, opts: HttpOptions = {}): Promise<string> {
  const replay = process.env.INVEST_FIXTURES;
  if (replay) {
    // Several directories may be listed (path delimiter); earlier ones win, so variants can override a base set.
    const f = replay.split(delimiter).map((d) => join(d, fixtureName(provider, url, opts.body))).find((x) => existsSync(x));
    if (f) {
      const rec = JSON.parse(readFileSync(f, 'utf8')) as { status: number; body: string };
      if (rec.status === 404) throw new ProviderError(provider, 'not_found', '数据源没有这个代码的数据');
      if (rec.status === 401 || rec.status === 403) throw new ProviderError(provider, 'missing_key', `${provider} 拒绝访问（${rec.status}），请检查密钥或联系信息设置`);
      if (rec.status === 429) throw new ProviderError(provider, 'rate_limited', `${provider} 限流（429）`);
      if (rec.status >= 400) throw new ProviderError(provider, 'bad_response', `数据源返回 ${rec.status}`);
      return rec.body;
    }
    if (!process.env.INVEST_RECORD || (process.env.INVEST_OFFLINE_PROVIDERS ?? '').split(',').includes(provider)) throw new ProviderError(provider, 'network', `离线模式下没有录制的数据：${redactUrl(url)}`);
  }
  const wait = take(provider);
  if (wait > 5000) throw new ProviderError(provider, 'rate_limited', `${provider} 的调用额度暂时用完，约 ${Math.ceil(wait / 60000)} 分钟后恢复`);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20_000);
  const onAbort = () => controller.abort(opts.signal?.reason);
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  if (opts.signal?.aborted) onAbort();
  let res: Response;
  let body: string;
  try {
    res = await (opts.userConfiguredEndpoint ? redirectFetch : publicFetchStreaming)(url, { method: opts.method ?? 'GET', headers: { 'Accept-Encoding': 'gzip, deflate', ...opts.headers }, body: opts.body, signal: controller.signal });
    body = await readResponseText(provider, res);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(provider, 'network', `无法连接 ${provider}：${controller.signal.aborted ? '超时或已取消' : error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
  const record = process.env.INVEST_RECORD;
  if (record) {
    mkdirSync(record, { recursive: true });
    writeFileSync(join(record, fixtureName(provider, url, opts.body)), JSON.stringify({ url: redactUrl(url), status: res.status, body }));
  }
  if (res.status === 429) throw new ProviderError(provider, 'rate_limited', `${provider} 限流（429）`);
  if (res.status === 404) throw new ProviderError(provider, 'not_found', '数据源没有这个代码的数据');
  if (res.status === 401 || res.status === 403) throw new ProviderError(provider, 'missing_key', `${provider} 拒绝访问（${res.status}），请检查密钥或联系信息设置`);
  if (!res.ok) throw new ProviderError(provider, 'bad_response', `${provider} 返回 ${res.status}`);
  return body;
}

export async function httpJson<T = any>(provider: string, url: string, opts: HttpOptions = {}): Promise<T> {
  const text = await httpText(provider, url, opts);
  try { return JSON.parse(text) as T; } catch { throw new ProviderError(provider, 'bad_response', `${provider} 返回的不是 JSON`); }
}

/** Test hook: reset rate-limit state. */
export function resetLimits() { buckets.clear(); }
