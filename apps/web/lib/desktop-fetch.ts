'use client';

const parentOrigins = new Set(['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost', 'http://127.0.0.1:4320']);
let transport: Promise<MessagePort> | null = null;
let profileChanged = false;
const calls = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
interface NativeResponse { status: number; headers: Record<string, string>; bodyBase64: string }
export class DesktopTransportError extends Error { constructor(public code: string, message: string) { super(message); } }
export const isDesktopWorkspace = () => typeof window !== 'undefined' && window.parent !== window && window.name === 'sunos-desktop-workspace';

function connect() {
  if (!transport) transport = new Promise<MessagePort>((resolve) => {
    const nonce = crypto.randomUUID();
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || !parentOrigins.has(event.origin) || event.data?.type !== 'sunos-desktop-ready' || event.data.nonce !== nonce || !event.ports[0]) return;
      window.removeEventListener('message', receive);
      const port = event.ports[0];
      port.onmessage = ({ data }) => {
        if (data?.type === 'operationStates') { window.dispatchEvent(new CustomEvent('sunos-desktop-operation-states', { detail: data.items })); return; }
        if (data?.type === 'profileChanged') { profileChanged = true; window.dispatchEvent(new Event('sunos-desktop-profile')); for (const call of calls.values()) call.reject(new DesktopTransportError('CONNECTION_CHANGED', '连接已切换，请保存编辑后刷新工作区')); calls.clear(); return; }
        const pending = calls.get(data?.id); if (!pending) return;
        calls.delete(data.id);
        if (data.error) { const message = data.error.code === 'OPERATION_PENDING' ? '已保存在本机待提交队列，尚未得到服务端确认；请在本机资料的同步队列继续原操作。' : data.error.message; if (data.error.code === 'OPERATION_PENDING') window.dispatchEvent(new Event('sunos-desktop-pending')); pending.reject(new DesktopTransportError(data.error.code, message)); } else pending.resolve(data.result);
      };
      port.start(); resolve(port);
    };
    window.addEventListener('message', receive);
    // This hello contains no request body or credentials. The reply must authenticate its parent origin.
    window.parent.postMessage({ type: 'sunos-desktop-hello', nonce }, '*');
  });
  return transport;
}
function abortable<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(abortError()); };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    promise.then((value) => { signal.removeEventListener('abort', abort); resolve(value); }, (error) => { signal.removeEventListener('abort', abort); reject(error); });
  });
}
const abortError = () => new DOMException('Aborted', 'AbortError');

interface StreamEvent { type: 'headers' | 'chunk' | 'end' | 'error'; status?: number; headers?: Record<string, string>; data?: string; code?: string }
function streamCall<T>(port: MessagePort, transferId: string, action: string, data: Record<string, unknown> = {}, signal?: AbortSignal | null): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const abort = () => { calls.delete(id); signal?.removeEventListener('abort', abort); port.postMessage({ type: 'cancel', id: transferId }); reject(abortError()); };
    const finish = () => signal?.removeEventListener('abort', abort);
    calls.set(id, { resolve: (value) => { finish(); resolve(value as T); }, reject: (error) => { finish(); reject(error); } });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    port.postMessage({ type: 'stream', id, transferId, action, ...data });
  });
}
function encode(bytes: Uint8Array) { let raw = ''; for (let offset = 0; offset < bytes.length; offset += 32768) raw += String.fromCharCode(...bytes.subarray(offset, offset + 32768)); return btoa(raw); }
async function streamedFetch(request: Request, port: MessagePort, signal?: AbortSignal | null): Promise<Response> {
  const id = crypto.randomUUID();
  const url = new URL(request.url);
  await streamCall(port, id, 'start', { request: { id, path: url.pathname + url.search, method: request.method, headers: Object.fromEntries(request.headers.entries()), bodyBase64: null }, hasBody: request.body !== null }, signal);
  const reader = request.body?.getReader();
  let complete = false;
  const abortTransfer = () => { port.postMessage({ type: 'cancel', id }); void reader?.cancel().catch(() => {}); };
  const cleanup = () => signal?.removeEventListener('abort', abortTransfer);
  signal?.addEventListener('abort', abortTransfer, { once: true });
  const upload = async () => {
    try {
      if (reader) while (!complete) { const chunk = await reader.read(); if (chunk.done) break; await streamCall(port, id, 'upload', { data: encode(chunk.value) }, signal); }
      if (!complete) await streamCall(port, id, 'finish', {}, signal);
    } finally { reader?.releaseLock(); }
  };
  // Upload and response reading run concurrently, including early HTTP error responses.
  void upload().catch(() => { if (!complete) abortTransfer(); });
  let head: StreamEvent;
  try { head = await streamCall<StreamEvent>(port, id, 'read', {}, signal); } catch (error) { complete = true; cleanup(); abortTransfer(); throw error; }
  if (head.type === 'error') { complete = true; cleanup(); throw new DesktopTransportError(head.code ?? 'NETWORK', head.code ?? '桌面传输失败'); }
  if (head.type !== 'headers' || head.status === undefined) { complete = true; cleanup(); abortTransfer(); throw new DesktopTransportError('TRANSFER_INVALID', '桌面响应格式无效'); }
  if (['HEAD'].includes(request.method) || [204, 205, 304].includes(head.status)) {
    const end = await streamCall<StreamEvent>(port, id, 'read', {}, signal); complete = true; cleanup();
    if (end.type === 'error') throw new DesktopTransportError(end.code ?? 'NETWORK_INTERRUPTED', end.code ?? '桌面响应中断');
    return new Response(null, { status: head.status, headers: head.headers });
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await streamCall<StreamEvent>(port, id, 'read', {}, signal);
        if (next.type === 'chunk') controller.enqueue(Uint8Array.from(atob(next.data ?? ''), (char) => char.charCodeAt(0)));
        else if (next.type === 'end') { complete = true; cleanup(); controller.close(); }
        else throw new DesktopTransportError(next.code ?? 'NETWORK_INTERRUPTED', next.code ?? '桌面响应中断');
      } catch (error) { complete = true; cleanup(); controller.error(error); port.postMessage({ type: 'cancel', id }); }
    },
    cancel() { complete = true; cleanup(); void reader?.cancel().catch(() => {}); port.postMessage({ type: 'cancel', id }); },
  });
  return new Response([204, 205, 304].includes(head.status) ? null : body, { status: head.status, headers: head.headers });
}

/** Browser requests keep normal fetch. Desktop bytes travel only over the authenticated parent port. */
export async function workspaceFetch(input: string, init: RequestInit = {}): Promise<Response> {
  if (!isDesktopWorkspace()) return fetch(input, init);
  if (profileChanged) throw new DesktopTransportError('CONNECTION_CHANGED', '连接已切换，请保存编辑后刷新工作区');
  const url = new URL(input, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) throw new DesktopTransportError('API_PATH_DENIED', '桌面传输只接受当前工作区的API请求');
  if (init.signal?.aborted) throw abortError();
  const port = await abortable(connect(), init.signal);
  if (init.signal?.aborted) throw abortError();
  const request = new Request(url, init);
  const queuedWrite = ['POST', 'PATCH'].includes(request.method) && /^\/api\/(journal|tasks)(?:\/[\da-f-]+)?$/i.test(url.pathname);
  if ((!queuedWrite && !['GET', 'HEAD'].includes(request.method)) || /\/export(?:\/|$)|\/backup(?:\/|$)/.test(url.pathname)) return streamedFetch(request, port, init.signal);
  const bytes = new Uint8Array(await request.arrayBuffer());
  let binary = ''; for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  const id = crypto.randomUUID();
  const result = await new Promise<NativeResponse>((resolve, reject) => {
    const abort = () => { init.signal?.removeEventListener('abort', abort); calls.delete(id); port.postMessage({ type: 'cancel', id }); reject(abortError()); };
    const finish = () => init.signal?.removeEventListener('abort', abort);
    calls.set(id, { resolve: (value) => { finish(); resolve(value as NativeResponse); }, reject: (error) => { finish(); reject(error); } });
    init.signal?.addEventListener('abort', abort, { once: true });
    if (init.signal?.aborted) { abort(); return; }
    port.postMessage({ type: 'request', request: { id, path: url.pathname + url.search, method: request.method, headers: Object.fromEntries(request.headers.entries()), bodyBase64: bytes.length ? btoa(binary) : null } });
  });
  const offline = result.headers['x-sunos-offline'] === 'true';
  window.dispatchEvent(new CustomEvent('sunos-desktop-cache', { detail: { offline, cachedAt: result.headers['x-sunos-cached-at'] ?? null } }));
  const body = Uint8Array.from(atob(result.bodyBase64), (char) => char.charCodeAt(0));
  return new Response([101, 204, 205, 304].includes(result.status) ? null : body, { status: result.status, headers: result.headers });
}

/** Native file chooser and streaming save, without buffering a private backup in the webview. */
export async function workspaceDownload(path: string, name: string, signal?: AbortSignal): Promise<boolean> {
  if (!isDesktopWorkspace()) throw new DesktopTransportError('DESKTOP_REQUIRED', '此保存方式仅用于桌面应用');
  if (profileChanged) throw new DesktopTransportError('CONNECTION_CHANGED', '请保存编辑后刷新工作区');
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) throw new DesktopTransportError('API_PATH_DENIED', '下载地址无效');
  const port = await abortable(connect(), signal); const id = crypto.randomUUID();
  try {
    await streamCall(port, id, 'start', { request: { id, path: url.pathname + url.search, method: 'GET', headers: {}, bodyBase64: null }, hasBody: false }, signal);
    return await streamCall<boolean>(port, id, 'save', { name }, signal);
  } catch (error) { port.postMessage({ type: 'cancel', id }); throw error; }
}
