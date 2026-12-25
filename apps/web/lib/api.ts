'use client';
import { prepareDesktopWrite, rememberDesktopRecords, confirmDesktopWrite } from './desktop-writes';
import { DesktopTransportError, workspaceFetch } from '@/lib/desktop-fetch';
import useSWR, { mutate as globalMutate, type SWRConfiguration } from 'swr';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new DOMException('Aborted', 'AbortError')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
});

/** Tells the connection banner whether the local server answered. */
function report(up: boolean) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('sunos-connection', { detail: { up } }));
}

async function once<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await workspaceFetch(`/api${path}`, {
      method: options.method ?? (options.body !== undefined ? 'POST' : 'GET'),
      headers: options.body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
    text = await response.text();
  } catch (error) {
    if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    if (error instanceof DesktopTransportError) { report(false); throw new ApiError(0, error.code, error.message); }
    report(false);
    throw new ApiError(0, 'NETWORK', '无法连接 SunOS 服务，请确认后端已启动（pnpm dev:api）');
  }
  let data: any = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  // The web server's proxy answers 5xx with a non-JSON page when the API process is not running.
  if (response.status >= 500 && !data?.error) { report(false); throw new ApiError(0, 'NETWORK', '无法连接 SunOS 服务，请确认后端已启动（pnpm dev:api）'); }
  report(true);
  if (!response.ok) {
    const error = data?.error;
    const detail = error?.fields?.length ? `：${error.fields.map((f: { path: string; message: string }) => `${f.path} ${f.message}`).join('；')}` : '';
    throw new ApiError(response.status, error?.code ?? 'HTTP_ERROR', (error?.message ?? `请求失败（${response.status}）`) + detail);
  }
  rememberDesktopRecords(data);
  confirmDesktopWrite(options.body);
  return data as T;
}

/**
 * Calls the local API. Reads (GET) retry twice with backoff when the server is unreachable, which covers a restart;
 * writes never retry, so nothing is submitted twice.
 */
export async function api<T = any>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  options = { ...options, body: prepareDesktopWrite(path, options.method ?? (options.body !== undefined ? 'POST' : 'GET'), options.body) };
  const idempotent = (options.method ?? (options.body !== undefined ? 'POST' : 'GET')) === 'GET';
  for (let attempt = 0; ; attempt++) {
    try { return await once<T>(path, options); }
    catch (error) {
      if (!idempotent || attempt >= 2 || !(error instanceof ApiError) || error.code !== 'NETWORK') throw error;
      await sleep(400 * 3 ** attempt, options.signal);
    }
  }
}

export const fetcher = (path: string) => api(path);

export function useApi<T>(path: string | null, config?: SWRConfiguration<T>) {
  return useSWR<T>(path, fetcher, { revalidateOnFocus: true, keepPreviousData: true, ...config });
}

/** Revalidates every cached key starting with one of the prefixes. */
export function invalidate(...prefixes: string[]) {
  return globalMutate((key) => typeof key === 'string' && prefixes.some((p) => key.startsWith(p)));
}

/**
 * POSTs and reads a server-sent event stream (Accept: text/event-stream), calling onEvent for each event, and resolves
 * with the data of the `final` event. A server that answers with plain JSON resolves with that body, so callers work
 * against both. An `error` event rejects with its code and message.
 */
export async function apiStream<T = any>(path: string, body: unknown, onEvent: (event: string, data: any) => void, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await workspaceFetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body), signal });
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    if (error instanceof DesktopTransportError) { report(false); throw new ApiError(0, error.code, error.message); }
    report(false);
    throw new ApiError(0, 'NETWORK', '无法连接 SunOS 服务，请确认后端已启动（pnpm dev:api）');
  }
  if (!(response.headers.get('content-type') ?? '').includes('text/event-stream') || !response.body) {
    const text = await response.text();
    let data: any = null;
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }
    if (response.status >= 500 && !data?.error) { report(false); throw new ApiError(0, 'NETWORK', '无法连接 SunOS 服务，请确认后端已启动（pnpm dev:api）'); }
    report(true);
    if (!response.ok) throw new ApiError(response.status, data?.error?.code ?? 'HTTP_ERROR', data?.error?.message ?? `请求失败（${response.status}）`);
    return data as T;
  }
  report(true);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let final: T | undefined;
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += value;
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      let event = 'message';
      const lines: string[] = [];
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) lines.push(line.slice(5).trimStart());
      }
      if (!lines.length) continue;
      let data: any;
      try { data = JSON.parse(lines.join('\n')); } catch { continue; }
      if (event === 'error') throw new ApiError(500, data?.code ?? 'STREAM_ERROR', data?.message ?? '回答中断，请重试');
      if (event === 'final') final = data as T;
      else onEvent(event, data);
    }
    if (done) break;
  }
  if (final === undefined) throw new ApiError(0, 'STREAM_INCOMPLETE', '连接中断，回答没有收完；刷新后可以看到已保存的结果');
  return final;
}
