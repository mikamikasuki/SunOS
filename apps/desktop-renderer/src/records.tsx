import { useState } from 'react';
import { errorText, invoke } from './native';
interface Snapshot { path: string; savedAt: number; data: { items?: Record<string, unknown>[]; id?: string } & Record<string, unknown> }
export function CachedRecords() {
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const refresh = async () => { setBusy(true); setError(''); try { setSnapshots(await invoke<Snapshot[]>('desktop_cached_records')); setLoaded(true); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  const seen = new Set<string>();
  const records = snapshots.flatMap((snapshot) => (snapshot.data.items ?? (snapshot.data.id ? [snapshot.data] : [])).flatMap((record) => {
    const kind = snapshot.path.startsWith('/api/journal') ? 'journal' : 'tasks';
    const key = `${kind}:${record.id}`;
    if (typeof record.id !== 'string' || seen.has(key)) return []; seen.add(key);
    return [{ record, kind, at: snapshot.savedAt }];
  }));
  return <section className="local-library"><h3>缓存的日记与待办</h3><p>这里是当前连接曾读取的快照，可能不完整，也不代表服务端的最新状态。</p><button disabled={busy} onClick={refresh}>读取本机缓存</button>{error && <p role="alert">{error}</p>}{loaded && !records.length && <p>当前连接暂无可用快照；本机草稿仍可使用。</p>}{records.map(({ record, kind, at }) => <details key={`${kind}:${record.id}`}><summary>{kind === 'journal' ? '日记' : '待办'} · {String(record.title || '未命名记录')}</summary><p>快照时间：{new Date(at * 1000).toLocaleString()}{record.date ? ` · ${String(record.date)}` : ''}{record.status ? ` · ${String(record.status)}` : ''}</p><pre className="file-preview">{String(record.body ?? record.notes ?? '')}</pre>{record.data !== undefined && <pre className="file-preview">{JSON.stringify(record.data, null, 2)}</pre>}</details>)}</section>;
}
