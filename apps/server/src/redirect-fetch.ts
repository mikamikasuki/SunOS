import { NotDispatchedError } from './execution-outcome.js';
const directResponses = new WeakSet<Response>();
export const isDirectResponse = (response: Response) => directResponses.has(response);

const connectionFailures = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT']);
function notConnected(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { code?: string; errors?: unknown[]; cause?: unknown };
  if (value.errors?.length) return value.errors.every(notConnected);
  return Boolean(value.code && connectionFailures.has(value.code)) || Boolean(value.cause && notConnected(value.cause));
}

/** Follow HTTP redirects while keeping credentials scoped to their original origin. */
export async function redirectFetch(url: string, init: RequestInit = {}, fetcher: typeof fetch = fetch): Promise<Response> {
  let target = new URL(url);
  let method = (init.method ?? 'GET').toUpperCase();
  let body = init.body;
  const headers = new Headers(init.headers);
  const publicHeaders = new Set(['accept', 'accept-language', 'content-language', 'content-type', 'cache-control', 'user-agent']);
  for (let redirects = 0; ; redirects++) {
    let response: Response;
    try { response = await fetcher(target.href, { ...init, method, body, headers, redirect: 'manual' }); }
    catch (error) {
      // A failed first connection sent no request; later redirect failures may follow a committed write.
      if (redirects === 0 && notConnected(error)) throw new NotDispatchedError(error);
      throw error;
    }
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
      if (redirects === 0) directResponses.add(response);
      return response;
    }
    await response.body?.cancel();
    if (redirects >= 20) throw new Error('重定向次数过多');
    const next = new URL(location, target);
    if (!['http:', 'https:'].includes(next.protocol)) throw new Error('重定向目标必须是 HTTP 或 HTTPS');
    if (next.origin !== target.origin) {
      for (const name of [...headers.keys()]) if (!publicHeaders.has(name.toLowerCase())) headers.delete(name);
    }
    if ((response.status === 303 && method !== 'HEAD') || ([301, 302].includes(response.status) && method === 'POST')) {
      method = 'GET'; body = undefined;
      for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) headers.delete(name);
    }
    target = next;
  }
}
