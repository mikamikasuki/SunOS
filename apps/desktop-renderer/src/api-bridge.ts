import { invoke, errorText } from './native';

interface Request { id: string; path: string; method: string; headers: Record<string, string>; bodyBase64: string | null }
/** Only the exact embedded local workspace gets API transport; it never receives arbitrary native invocation. */
export function installApiBridge(workspace: () => HTMLIFrameElement | null) {
  const ports = new Set<MessagePort>();
  const pending = new Set<string>();
  const transfers = new Set<string>();
  const queueChanged = async () => {
    try {
      const [status, queue] = await Promise.all([invoke<{ profile: string }>('desktop_status'), invoke<{ profile: string; opId: string; state: string }[]>('desktop_queue')]);
      const items = queue.filter((item) => item.profile === status.profile).map(({ opId, state }) => ({ opId, state }));
      for (const port of ports) port.postMessage({ type: 'operationStates', items });
    } catch { /* Queue read failures do not change operation outcomes. */ }
  };
  window.addEventListener('sunos-native-queue', queueChanged);
  const receive = (event: MessageEvent) => {
    const frame = workspace();
    if (!frame || event.origin !== 'http://127.0.0.1:4300' || event.source !== frame.contentWindow || event.data?.type !== 'sunos-desktop-hello' || typeof event.data.nonce !== 'string') return;
    const channel = new MessageChannel();
    const port = channel.port1; ports.add(port);
    let profile: string | null = null;
    let bootstrap: Promise<unknown> | null = null;
    const ready = async () => {
      const status = await invoke<{ profile: string }>('desktop_status');
      if (profile !== null && profile !== status.profile) { port.postMessage({ type: 'profileChanged' }); throw new Error('连接已切换，请保存当前编辑后刷新工作区'); }
      profile = status.profile;
      if (!bootstrap) { bootstrap = invoke('desktop_bootstrap'); void bootstrap.catch(() => { bootstrap = null; }); }
      await bootstrap;
    };
    port.onmessage = async ({ data }) => {
      if (data?.type === 'cancel' && typeof data.id === 'string' && (pending.has(data.id) || transfers.has(data.id))) { transfers.delete(data.id); await invoke('desktop_cancel', { id: data.id }).catch(() => {}); return; }
      if (data?.type === 'stream' && typeof data.id === 'string' && typeof data.transferId === 'string') {
        try {
          let result: unknown;
          if (data.action === 'start') { if (transfers.has(data.transferId) || data.request?.id !== data.transferId) throw new Error('TRANSFER_INVALID'); transfers.add(data.transferId); await ready(); result = await invoke('desktop_stream_start', { request: data.request, hasBody: data.hasBody === true }); }
          else {
            if (!transfers.has(data.transferId)) throw new Error('TRANSFER_NOT_FOUND');
            if (data.action === 'upload' && typeof data.data === 'string') result = await invoke('desktop_stream_upload', { id: data.transferId, data: data.data });
            else if (data.action === 'save' && typeof data.name === 'string') { result = await invoke('desktop_stream_save', { id: data.transferId, name: data.name }); transfers.delete(data.transferId); }
            else if (data.action === 'finish') result = await invoke('desktop_stream_finish', { id: data.transferId });
            else if (data.action === 'read') { result = await invoke<{ type: string }>('desktop_stream_read', { id: data.transferId }); if (['end', 'error'].includes((result as { type: string }).type)) transfers.delete(data.transferId); }
            else throw new Error('TRANSFER_INVALID');
          }
          port.postMessage({ id: data.id, result });
        } catch (e) { if (data.action === 'start') { transfers.delete(data.transferId); void invoke('desktop_cancel', { id: data.transferId }).catch(() => {}); } port.postMessage({ id: data.id, error: { code: typeof e === 'object' && e && 'code' in e ? String(e.code) : 'DESKTOP_TRANSFER', message: errorText(e) } }); }
        return;
      }
      if (data?.type !== 'request') return;
      const request = data.request as Request;
      if (!request || typeof request.id !== 'string' || typeof request.path !== 'string' || !request.path.startsWith('/api/') || pending.has(request.id)) return;
      pending.add(request.id);
      try { await ready(); const result = await invoke('desktop_request', { request }); port.postMessage({ id: request.id, result }); }
      catch (e) { port.postMessage({ id: request.id, error: { code: typeof e === 'object' && e && 'code' in e ? String(e.code) : 'DESKTOP_TRANSPORT', message: errorText(e) } }); }
      finally { pending.delete(request.id); if (['POST', 'PATCH'].includes(request.method) && /^\/api\/(journal|tasks)(?:\/[\da-f-]+)?$/i.test(request.path)) window.dispatchEvent(new Event('sunos-native-queue')); }
    };
    port.start();
    void queueChanged();
    (event.source as Window).postMessage({ type: 'sunos-desktop-ready', nonce: event.data.nonce }, event.origin, [channel.port2]);
  };
  window.addEventListener('message', receive);
  return () => { window.removeEventListener('sunos-native-queue', queueChanged); window.removeEventListener('message', receive); for (const port of ports) port.close(); for (const id of [...pending, ...transfers]) void invoke('desktop_cancel', { id }).catch(() => {}); };
}
