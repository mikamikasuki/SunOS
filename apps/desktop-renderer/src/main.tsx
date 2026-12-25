import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import './desktop.css';
import { invoke, errorText } from './native';
import { LocalLibrary } from './library';
import { LocalSettings } from './settings';
import { LocalModels } from './models';
import { CachedRecords } from './records';
import { installApiBridge } from './api-bridge';

const WEB_URL = 'http://127.0.0.1:4300';
interface Draft { id: string; kind: string; title: string; body: unknown; revision: number }

function Desktop() {
  const [url, setUrl] = useState(WEB_URL);
  const [online, setOnline] = useState(false);
  const [connectedOnce, setConnectedOnce] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [panel, setPanel] = useState(false);
  const [attachment, setAttachment] = useState<{ name: string; text: string } | null>(null);
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const workspace = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => installApiBridge(() => workspace.current), []);
  const edits = useRef(new Map<string, { draft: Draft; text: string }>());
  const refresh = async () => {
    const [nextStatus, nextDrafts, queue] = await Promise.all([invoke<Record<string, unknown>>('desktop_status'), invoke<Draft[]>('desktop_drafts'), invoke<{ profile: string; state: string }[]>('desktop_queue')]);
    setStatus(nextStatus); setDrafts(nextDrafts); setPendingCount(queue.filter((item) => item.profile === nextStatus.profile && !['succeeded', 'cancelled'].includes(item.state)).length);
  };
  useEffect(() => {
    const updated = () => { void refresh().catch((e) => setError(errorText(e))); };
    window.addEventListener('sunos-native-queue', updated);
    return () => window.removeEventListener('sunos-native-queue', updated);
  }, []);
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try { await fetch(WEB_URL, { cache: 'no-store', mode: 'no-cors' }); if (!cancelled) { setOnline(true); setConnectedOnce(true); } }
      catch { if (!cancelled) { setOnline(false); setPanel(true); } }
    };
    void check(); const timer = setInterval(check, 5000);
    void refresh().catch((e) => { if (!cancelled) setError(errorText(e)); });
    return () => { cancelled = true; clearInterval(timer); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    const navigate = async () => {
      try {
        const links = await invoke<{ view: string; workflowId?: string }[]>('desktop_navigation');
        if (cancelled) return;
        const routes: Record<string, string> = { today: '/', health: '/health', explore: '/maps', chat: '/chat', workflows: '/workflows', library: '/maps', settings: '/settings' };
        for (const link of links) if (routes[link.view]) {
          if (link.view === 'library' || link.view === 'settings') setPanel(true);
          else setUrl(`${WEB_URL}${link.workflowId ? `/workflows/${encodeURIComponent(link.workflowId)}` : routes[link.view]}`);
        }
      } catch { /* Native availability errors are shown by refresh. */ }
    };
    void navigate(); const timer = setInterval(navigate, 1500);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);
  const open = (item: Draft) => {
    if (draft) edits.current.set(draft.id, { draft, text });
    const cached = edits.current.get(item.id);
    setDraft(cached?.draft ?? item); setText(cached?.text ?? (typeof item.body === 'string' ? item.body : JSON.stringify(item.body, null, 2) ?? ''));
  };
  const save = async () => {
    if (!draft) return;
    setBusy(true); setError('');
    try {
      const next = await invoke<Draft>('desktop_save_draft', { input: { id: draft.id, kind: draft.kind, title: draft.title, body: typeof draft.body === 'string' ? text : JSON.parse(text), baseRevision: draft.revision } });
      const cached = edits.current.get(next.id);
      if (cached) edits.current.set(next.id, { draft: { ...cached.draft, revision: next.revision, body: next.body }, text: cached.text });
      setDraft((current) => current?.id === next.id ? { ...current, revision: next.revision, body: next.body } : current);
      await refresh();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const persisted = drafts.find((item) => item.id === draft?.id);
  const readyToSubmit = Boolean(draft && persisted && draft.revision === persisted.revision && draft.title === persisted.title && text === (typeof persisted.body === 'string' ? persisted.body : JSON.stringify(persisted.body, null, 2) ?? ''));
  const submitDraft = async (target: 'journal' | 'tasks') => {
    if (!draft || !readyToSubmit) return;
    setBusy(true); setError('');
    try {
      const now = new Date(); const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const response = await invoke<{ status: number; bodyBase64: string }>('desktop_submit_draft', { id: draft.id, revision: draft.revision, date, target });
      if (response.status < 200 || response.status >= 300) throw new Error(`服务端未接受草稿（HTTP ${response.status}）；本机草稿仍保留，可在同步队列查看详情`);
      setError('服务端已确认保存，本机草稿也已保留。');
    } catch (e) { setError(`${errorText(e)}；尚未获得服务端确认，请在同步队列核对或继续提交原操作。本机草稿仍保留。`); }
    finally { setBusy(false); window.dispatchEvent(new Event('sunos-native-queue')); }
  };
  return <main className="desktop">
    <header className="desktop-bar"><strong>SunOS</strong><span>{online ? '本地工作台已连接' : '离线 · 草稿仍可使用'}</span><button onClick={() => { setPanel(!panel); if (!panel) void refresh().catch((e) => setError(errorText(e))); }}>本机资料{pendingCount ? ` · ${pendingCount} 项待处理` : ''}</button></header>
    <div className="desktop-body">
      {connectedOnce ? <iframe ref={workspace} name="sunos-desktop-workspace" className="workspace" title="SunOS 工作台" src={url} /> : <section className="boot workspace"><div className="mark">☀</div><h1>暂时无法连接工作台</h1><p>本机草稿可继续编辑，服务恢复后自动连接。</p></section>}
      <aside hidden={!panel} className="native-panel" aria-label="本机资料">
        <h2>本机资料</h2><p>这些草稿保存在当前设备。</p>
        {status && <p>凭据：{String(status.credentialStatus ?? '未知')}<br />资料目录：{String(status.localDataPath ?? '')}</p>}
        {error && <p role="alert">{error}</p>}
        <button onClick={() => open({ id: crypto.randomUUID(), kind: 'note', title: '', body: '', revision: 0 })}>新建离线草稿</button>
        <nav aria-label="本机草稿">{[...new Map([...drafts, ...[...edits.current.values()].map((item) => item.draft)].map((item) => [item.id, item])).values()].map((item) => <button key={item.id} onClick={() => open(item)}>{item.title || '未命名草稿'}</button>)}</nav>
        {draft && <section><label>标题<input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label><label>内容<textarea rows={12} value={text} onChange={(e) => setText(e.target.value)} /></label><button disabled={busy} onClick={save}>{busy ? '保存中…' : '保存到本机'}</button><p>先保存当前版本；提交会新增服务端记录，不删除本机草稿。同一已保存版本再次提交会复用原操作。</p><button disabled={busy || !readyToSubmit || !['note', 'meal', 'activity'].includes(draft.kind)} onClick={() => submitDraft('journal')}>提交为日记记录</button><button disabled={busy || !readyToSubmit || !draft.title.trim()} onClick={() => submitDraft('tasks')}>提交为待办</button></section>}
        <CachedRecords />
        <LocalLibrary onRestored={refresh} onAttach={setAttachment} />
        <LocalSettings onChanged={refresh} />
        <LocalModels attachment={attachment} onDetach={() => setAttachment(null)} />
      </aside>
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Desktop />);
