'use client';
import { Download, History, Map as MapIcon, MessageSquarePlus, Pencil, Trash2, Workflow } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Thread } from '@/components/chat/thread';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import { isDesktopWorkspace, workspaceDownload } from '@/lib/desktop-fetch';
import { timeAgo } from '@/lib/format';
import type { Conversation, ConversationSummary } from '@/lib/types';

const suggestions = [
  '我想三个月练出薄肌，帮我定目标和训练饮食方案',
  '帮我研究一下 35 岁怎么配置家庭保险',
  '帮我建一张「心理学」的知识地图，我完全没基础',
  '给我的知识地图派一个每周追踪前沿进展的斥候',
  '我的每日简报太长了，帮我改成只列三件最重要的事',
  '我现在有哪些流程和斥候？各自在做什么？',
];

function ChatInner() {
  const ui = useUi();
  const router = useRouter();
  const params = useSearchParams();
  const id = params.get('id');
  // Search over titles and message text, applied a moment after typing stops.
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => { const timer = setTimeout(() => setQuery(search.trim()), 250); return () => clearTimeout(timer); }, [search]);
  const listPath = `/chat/conversations${query ? `?q=${encodeURIComponent(query)}` : ''}`;
  // While a reply is being written the list refreshes, so its 「生成中」 mark clears when it is done.
  const { data: list } = useApi<{ items: ConversationSummary[]; nextCursor: string | null }>(listPath, { refreshInterval: (latest) => (latest?.items.some((c) => c.replying) ? 3000 : 0) });
  const [olderPages, setOlderPages] = useState<{ items: ConversationSummary[]; nextCursor: string | null }[]>([]);
  useEffect(() => { setOlderPages([]); }, [query]);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  // The thread that just created a conversation keeps its own state; do not reload it.
  const justCreated = useRef<string | null>(null);
  const [threadKey, setThreadKey] = useState(id ?? 'new');
  const shownId = useRef(id);
  const [loading, setLoading] = useState(Boolean(id));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadVersion, setLoadVersion] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => { setHistoryOpen(false); }, [id]);

  const historyItems = [...(list?.items ?? []), ...olderPages.flatMap((page) => page.items)]
    .filter((item, index, items) => items.findIndex((candidate) => candidate.id === item.id) === index);
  const replying = historyItems.filter((c) => c.replying);
  const nextCursor = olderPages.length ? olderPages[olderPages.length - 1].nextCursor : list?.nextCursor;
  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api<{ items: ConversationSummary[]; nextCursor: string | null }>(`/chat/conversations?cursor=${encodeURIComponent(nextCursor)}${query ? `&q=${encodeURIComponent(query)}` : ''}`);
      setOlderPages((pages) => [...pages, page]);
    } catch (error) { ui.error(error); }
    finally { setLoadingMore(false); }
  };

  useEffect(() => {
    if (id && id === justCreated.current) { justCreated.current = null; shownId.current = id; setLoading(false); return; }
    const controller = new AbortController();
    let current = true;
    // A fresh thread when the conversation changes, but not on the first run: replacing the box right after the page
    // loads dropped whatever was typed in that moment.
    if (shownId.current !== id) { shownId.current = id; setThreadKey(id ?? `new-${Date.now()}`); }
    setConversation(null); setLoadError(null); setLoading(Boolean(id));
    if (id) void api<Conversation>(`/chat/conversations/${id}`, { signal: controller.signal })
      .then((result) => { if (current) setConversation(result); })
      .catch((e) => { if (current) setLoadError((e as Error).message); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; controller.abort(); };
  }, [id, loadVersion]);

  const remove = async (c: ConversationSummary) => {
    if (!(await ui.confirm({ title: `删除对话「${c.title}」？`, message: '已创建的地图、流程和记录会保留；定时流程继续按当前设置运行。', danger: true, confirmLabel: '删除' }))) return;
    try {
      await api(`/chat/conversations/${c.id}`, { method: 'DELETE' });
      setOlderPages([]);
      await invalidate('/chat');
      if (c.id === id) router.replace('/chat');
    } catch (error) { ui.error(error); }
  };

  const rename = async () => {
    if (!renaming) return;
    const title = renaming.title.trim();
    const before = historyItems.find((c) => c.id === renaming.id)?.title;
    setRenaming(null);
    if (!title || title === before) return;
    try {
      await api(`/chat/conversations/${renaming.id}`, { method: 'PATCH', body: { title } });
      setOlderPages((pages) => pages.map((page) => ({ ...page, items: page.items.map((c) => (c.id === renaming.id ? { ...c, title } : c)) })));
      await invalidate('/chat');
    } catch (error) { ui.error(error); }
  };

  return (
    <div className="chat-page">
      <header className="chat-mobile-bar">
        <button className="btn btn-ghost btn-sm chat-history-btn" onClick={() => setHistoryOpen(true)} aria-label={replying.length ? `历史对话，${replying.length} 个正在生成` : '历史对话'} aria-haspopup="dialog" aria-expanded={historyOpen}>
          <History />历史{replying.length > 0 && <span className="chat-history-count">{replying.length}</span>}
        </button>
        <h1>{historyItems.find((c) => c.id === id)?.title ?? conversation?.title ?? '对话'}</h1>
        <button className="btn btn-ghost btn-icon" onClick={() => router.push('/chat')} aria-label="新对话"><MessageSquarePlus /></button>
      </header>
      {historyOpen && <div className="overlay chat-history-backdrop" onMouseDown={() => setHistoryOpen(false)} />}
      <aside className={`chat-list${historyOpen ? ' open' : ''}`}>
        <button className="btn btn-block" onClick={() => { setHistoryOpen(false); router.push('/chat'); }}><MessageSquarePlus />新对话</button>
        <input className="input" type="search" style={{ marginTop: 10 }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索标题和对话内容" aria-label="搜索历史对话" />
        <div className="col gap-2" style={{ marginTop: 10 }}>
          {query && list && !historyItems.length && <p className="small muted">没有找到包含「{query}」的对话</p>}
          {historyItems.map((c) => renaming?.id === c.id ? (
            <div key={c.id} className="chat-list-item active">
              <input className="input" autoFocus maxLength={80} value={renaming.title} aria-label="新的对话标题"
                onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } else if (e.key === 'Escape') setRenaming(null); }}
                onBlur={() => void rename()} />
            </div>
          ) : (
            <div key={c.id} className={`chat-list-item${c.id === id ? ' active' : ''}`} role="link" tabIndex={0} aria-label={`打开对话：${c.title}`} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); router.push(`/chat?id=${c.id}`); } }} onClick={() => router.push(`/chat?id=${c.id}`)}>
              <div className="row gap-6">
                {c.context.workflowId ? <Workflow size={13} className="faint" /> : c.context.mapId ? <MapIcon size={13} className="faint" /> : null}
                <span className="truncate grow small strong">{c.title}</span>
                {c.replying && <span className="chip chat-replying"><Spinner />生成中</span>}
                <a className="btn btn-ghost btn-icon btn-sm chat-del" href={`/api/chat/conversations/${c.id}/export`} download aria-label="导出为 Markdown" title="导出为 Markdown"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isDesktopWorkspace()) return;
                    e.preventDefault();
                    void workspaceDownload(`/api/chat/conversations/${c.id}/export`, `${c.title.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 60) || '对话'}.md`).catch((error) => ui.error(error));
                  }}><Download /></a>
                <button className="btn btn-ghost btn-icon btn-sm chat-del" onClick={(e) => { e.stopPropagation(); setRenaming({ id: c.id, title: c.title }); }} aria-label="重命名" title="重命名"><Pencil /></button>
                <button className="btn btn-ghost btn-icon btn-sm chat-del" onClick={(e) => { e.stopPropagation(); void remove(c); }} aria-label="删除" title="删除"><Trash2 /></button>
              </div>
              <div className="tiny faint truncate">{timeAgo(c.updatedAt)} · {c.last}</div>
            </div>
          ))}
          {nextCursor && <button className="btn btn-block btn-ghost" onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore ? '正在加载…' : '加载更早对话'}</button>}
        </div>
      </aside>
      <section className="chat-main">
        {replying.some((c) => c.id !== id) && (
          <div className="chat-replying-strip" role="status">
            <Spinner />
            <span className="truncate grow">{replying.filter((c) => c.id !== id).length > 1 ? `${replying.filter((c) => c.id !== id).length} 个对话正在生成回答` : `「${replying.find((c) => c.id !== id)!.title}」正在生成回答`}</span>
            <button className="btn btn-sm" onClick={() => { const other = replying.filter((c) => c.id !== id); if (other.length === 1) router.push(`/chat?id=${other[0].id}`); else setHistoryOpen(true); }}>查看</button>
          </div>
        )}
        {loading ? <p className="small muted">正在读取对话…</p> : loadError ? <div><p>{loadError}</p><button className="btn" onClick={() => setLoadVersion((value) => value + 1)}>重新读取</button></div> : <Thread key={threadKey} draft={params.get('q')} conversation={conversation} context={conversation?.context ?? {}} suggestions={suggestions}
          onCreated={(c) => { justCreated.current = c.id; setOlderPages([]); router.replace(`/chat?id=${c.id}`); void invalidate('/chat'); }} />
        }
      </section>
    </div>
  );
}

export default function ChatPage() {
  return <Suspense><ChatInner /></Suspense>;
}
