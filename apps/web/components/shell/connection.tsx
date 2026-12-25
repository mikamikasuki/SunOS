'use client';
import { workspaceFetch } from '@/lib/desktop-fetch';
import { WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { invalidate } from '@/lib/api';

/**
 * A banner while the browser is offline or the local server does not answer. It checks /api/health every five
 * seconds while down and refreshes every view once the server is back.
 */
export function ConnectionBanner() {
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [pending, setPending] = useState(false);
  const [down, setDown] = useState<'offline' | 'server' | null>(null);
  useEffect(() => {
    const onConn = (e: Event) => setDown((cur) => ((e as CustomEvent<{ up: boolean }>).detail.up ? null : cur === 'offline' ? cur : 'server'));
    const onOffline = () => setDown('offline');
    const onOnline = () => setDown((cur) => (cur === 'offline' ? 'server' : cur));
    const onCache = (event: Event) => { const detail = (event as CustomEvent<{ offline: boolean; cachedAt: string | null }>).detail; if (detail.offline) setCachedAt(detail.cachedAt ?? '未知'); };
    const onProfile = () => setChanged(true);
    const onPending = () => setPending(true);
    window.addEventListener('sunos-desktop-pending', onPending);
    window.addEventListener('sunos-desktop-cache', onCache); window.addEventListener('sunos-desktop-profile', onProfile);
    window.addEventListener('sunos-connection', onConn);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    if (!navigator.onLine) setDown('offline');
    return () => { window.removeEventListener('sunos-desktop-pending', onPending); window.removeEventListener('sunos-desktop-cache', onCache); window.removeEventListener('sunos-desktop-profile', onProfile); window.removeEventListener('sunos-connection', onConn); window.removeEventListener('offline', onOffline); window.removeEventListener('online', onOnline); };
  }, []);
  useEffect(() => {
    if ((!down && !cachedAt) || changed) return;
    const timer = setInterval(async () => {
      try {
        const r = await workspaceFetch('/api/health', { cache: 'no-store' });
        if (r.ok && r.headers.get('x-sunos-offline') !== 'true') { setDown(null); setCachedAt(null); void invalidate('/'); }
      } catch { /* still down */ }
    }, 5000);
    return () => clearInterval(timer);
  }, [down, cachedAt, changed]);
  if (changed) return <div className="conn-banner" role="status">桌面连接已切换。请先保存当前编辑，再刷新工作区。<button onClick={() => { if (window.confirm('已保存当前编辑？刷新将载入新连接的数据。')) window.location.reload(); }}>刷新并切换</button></div>;
  if (!down && cachedAt) return <div className="conn-banner" role="status">正在显示本机缓存，尚未连接服务。缓存时间：{Number.isFinite(Number(cachedAt)) ? new Date(Number(cachedAt) * 1000).toLocaleString() : cachedAt}</div>;
  if (!down && pending) return <div className="conn-banner" role="status">有操作曾保存在本机待提交队列，尚未确认全部提交。请在「本机资料 → 同步队列」查看最新结果。</div>;
  if (!down) return null;
  return (
    <div className="conn-banner" role="status" aria-live="polite">
      <WifiOff size={15} />
      {down === 'offline'
        ? '电脑没有联网。本地的地图、待办和日记照常可用，联网研究和远程模型要等网络恢复。'
        : '连不上 SunOS 本地服务，可能正在重启。恢复后页面会自动刷新；如果一直连不上，在终端运行 pnpm dev:api。'}
    </div>
  );
}
