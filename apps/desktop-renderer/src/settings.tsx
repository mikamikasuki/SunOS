import { useEffect, useState } from 'react';
import { errorText, invoke } from './native';

interface Config { serverUrl: string; modelUrl: string; cacheEnabled: boolean }
interface Status { config: Config; profile: string; credentialStatus: string; localDataPath: string; version: string; updater: { state: string; reason: string } }
interface Operation { profile: string; opId: string; path: string; method: string; input: unknown; state: string; errorCode?: string; result?: string }

export function LocalSettings({ onChanged }: { onChanged: () => Promise<void> }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [token, setToken] = useState('');
  const [pairId, setPairId] = useState('');
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState('SunOS 桌面');
  const [queue, setQueue] = useState<Operation[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState<{ operation: Operation; current: Record<string, unknown>; text: string; opId: string } | null>(null);
  const refresh = async (replaceConfig = false) => {
    const [next, operations] = await Promise.all([invoke<Status>('desktop_status'), invoke<Operation[]>('desktop_queue')]);
    setStatus(next); setQueue(operations); if (replaceConfig) setConfig(next.config);
  };
  useEffect(() => { let active = true; void Promise.all([invoke<Status>('desktop_status'), invoke<Operation[]>('desktop_queue')]).then(([next, operations]) => { if (active) { setStatus(next); setConfig(next.config); setQueue(operations); } }).catch((e) => { if (active) setError(errorText(e)); }); return () => { active = false; }; }, []);
  const action = async (run: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('');
    try { await run(); await refresh(); await onChanged(); window.dispatchEvent(new Event('sunos-native-queue')); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  useEffect(() => {
    const updated = () => { void refresh().catch((e) => setError(errorText(e))); };
    window.addEventListener('sunos-native-queue', updated);
    return () => window.removeEventListener('sunos-native-queue', updated);
  }, []);
  const request = (path: string, method: string, body?: unknown) => invoke<{ status: number; bodyBase64: string; headers: Record<string, string> }>('desktop_request', { request: { id: crypto.randomUUID(), path, method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, bodyBase64: body === undefined ? null : btoa(Array.from(new TextEncoder().encode(JSON.stringify(body)), (byte) => String.fromCharCode(byte)).join('')) } });
  const openConflict = async (operation: Operation) => {
    const response = await request(operation.path, 'GET');
    if (response.status !== 200 || response.headers['x-sunos-offline'] === 'true') throw new Error('需要服务端当前版本才能合并；本机待提交内容仍保留');
    const current = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(response.bodyBase64), (char) => char.charCodeAt(0)))) as Record<string, unknown>;
    const original = operation.input as Record<string, unknown>;
    const { opId: _op, _base: _base, ...editable } = original;
    setConflict({ operation, current, text: JSON.stringify(editable, null, 2), opId: crypto.randomUUID() });
  };
  const resolveConflict = async () => {
    if (!conflict) return;
    const patch = JSON.parse(conflict.text);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('合并内容须为对象');
    const fields = conflict.operation.path.startsWith('/api/tasks/') ? ['title', 'notes', 'priority', 'dueDate', 'status', 'repeat', 'kind', 'mapId', 'meta'] : ['date', 'kind', 'title', 'body', 'data'];
    const base = Object.fromEntries(fields.filter((field) => field in conflict.current).map((field) => [field, conflict.current[field]]));
    const response = await request(conflict.operation.path, 'PATCH', { ...patch, opId: conflict.opId, _base: base });
    if (response.status < 200 || response.status >= 300) throw new Error(`合并未被确认（HTTP ${response.status}），请重新读取当前版本后处理`);
    setConflict(null); setNotice('合并修改已获服务端确认；原冲突回执保留供核对');
  };
  return <section className="local-library"><h3>桌面连接与本机设置</h3>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {config && <>
      <label>SunOS API 地址<input value={config.serverUrl} onChange={(e) => setConfig({ ...config, serverUrl: e.target.value })} /></label>
      <label>Ollama 地址<input value={config.modelUrl} onChange={(e) => setConfig({ ...config, modelUrl: e.target.value })} /></label>
      <label><input type="checkbox" checked={config.cacheEnabled} onChange={(e) => setConfig({ ...config, cacheEnabled: e.target.checked })} />保留成功读取的离线缓存</label>
      <label>服务端 LAN 令牌（本机连接可留空）<input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} /></label>
      <button disabled={busy} onClick={() => action(async () => { await invoke('desktop_configure', { config, sessionToken: token || null }); setToken(''); await refresh(true); setNotice('连接设置已保存；不会自动启动服务'); })}>保存连接</button>
      <details><summary>兼容设备配对协议</summary><p>仅用于提供设备配对接口的服务端；当前个人版 SunOS 远端连接使用上方 LAN 令牌。</p>
        <label>配对编号<input value={pairId} onChange={(e) => setPairId(e.target.value)} /></label>
        <label>配对码<input type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></label>
        <label>设备名称<input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} /></label>
        <button disabled={busy || !pairId || !code || !deviceName.trim()} onClick={() => action(async () => { await invoke('desktop_pair', { serverUrl: config.serverUrl, pairingId: pairId.trim(), code: code.trim(), deviceName: deviceName.trim() }); setCode(''); setPairId(''); await refresh(true); setNotice('设备已配对'); })}>配对此设备</button>
      </details>
      <button disabled={busy} onClick={() => { if (window.confirm('移除本机保存的连接授权和该连接缓存？本机草稿、文件与服务端记录会保留。')) void action(async () => { await invoke('desktop_disconnect'); setNotice('本机连接授权已移除'); }); }}>移除本机授权</button>
      <button disabled={busy} onClick={() => { if (window.confirm('向服务端撤销当前设备授权？')) void action(async () => { await invoke('desktop_revoke_device'); setNotice('设备授权已撤销'); }); }}>撤销设备授权</button>
    </>}
    <h3>同步队列</h3><button disabled={busy} onClick={() => action(async () => { await refresh(); })}>刷新队列</button>
    {!queue.length && <p>暂无待查看的操作。</p>}
    {queue.map((operation) => <details key={`${operation.profile}:${operation.opId}`}><summary>{operation.method} {operation.path} · {operation.state}</summary><pre className="file-preview">{JSON.stringify({ input: operation.input, error: operation.errorCode, result: operation.result }, null, 2)}</pre>
      {['queued', 'uncertain', 'failed'].includes(operation.state) && operation.profile === status?.profile && <button disabled={busy} onClick={() => { if ((operation.method === 'POST' && ['/api/journal', '/api/tasks'].includes(operation.path)) || window.confirm('此旧操作使用兼容接口，请先核对服务端是否已生效，再决定重新提交。')) void action(async () => { const result = await invoke<{ status: number }>('desktop_retry_operation', { opId: operation.opId }); setNotice(`重新提交返回 HTTP ${result.status}；请查看操作结果`); }); }}>继续原操作</button>}
      {operation.state === 'conflict' && operation.method === 'PATCH' && operation.profile === status?.profile && <button disabled={busy} onClick={() => action(() => openConflict(operation))}>读取当前版本并合并</button>}
    </details>)}
    {conflict && <section><h4>合并冲突</h4><p>当前服务端记录</p><pre className="file-preview">{JSON.stringify(conflict.current, null, 2)}</pre><label>准备提交的修改<textarea rows={9} value={conflict.text} onChange={(event) => setConflict({ ...conflict, text: event.target.value, opId: crypto.randomUUID() })} /></label><button disabled={busy} onClick={() => action(resolveConflict)}>提交合并后的内容</button><button onClick={() => setConflict(null)}>保留待处理</button></section>}
    {status && <p>版本 {status.version}<br />本机资料：{status.localDataPath}<br />凭据状态：{status.credentialStatus}</p>}
  </section>;
}
