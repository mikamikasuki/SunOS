'use client';
import { ArrowLeft, CheckCheck, ExternalLink, Inbox, ListChecks, ListPlus, MailOpen, MessageSquare, Trash2, Workflow } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Empty, Markdown, PageLoading, Segmented } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import type { InboxItem, RunDetail } from '@/lib/types';
import { mainText } from '@/lib/readable';
import { WaitingForm } from '@/features/workflows/waiting-form';

function InboxInner() {
  const ui = useUi();
  const router = useRouter();
  const params = useSearchParams();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [openedItem, setOpenedItem] = useState<InboxItem | null>(null);
  const { data: firstPage, error: listError, mutate: reloadList } = useApi<{ items: InboxItem[]; unread: number; nextCursor?: string | null }>(`/inbox${filter === 'unread' ? '?filter=unread' : ''}`, { refreshInterval: 20000 });
  // The list comes in pages of 50; older pages are added on request and dropped when the filter changes.
  const [olderPages, setOlderPages] = useState<{ items: InboxItem[]; nextCursor?: string | null }[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => { setOlderPages([]); }, [filter]);
  const nextCursor = olderPages.length ? olderPages[olderPages.length - 1].nextCursor : firstPage?.nextCursor;
  const data = firstPage && { ...firstPage, items: [...firstPage.items, ...olderPages.flatMap((p) => p.items)].filter((item, index, all) => all.findIndex((x) => x.id === item.id) === index) };
  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try { const page = await api<{ items: InboxItem[]; nextCursor?: string | null }>(`/inbox?cursor=${encodeURIComponent(nextCursor)}${filter === 'unread' ? '&filter=unread' : ''}`); setOlderPages((pages) => [...pages, page]); }
    catch (e) { ui.error(e); } finally { setLoadingMore(false); }
  };
  const selectedId = params.get('id');
  const { data: detail, error: detailError, mutate: retryDetail } = useApi<InboxItem>(selectedId ? `/inbox/${selectedId}` : null, { keepPreviousData: false });
  const selected = data?.items.find((i) => i.id === selectedId) ?? (openedItem?.id === selectedId ? openedItem : null) ?? (detail?.id === selectedId ? detail : null);
  // A message about a run waiting for an answer carries the form to answer it.
  const { data: run, mutate: reloadRun } = useApi<RunDetail>(selected?.runId ? `/runs/${selected.runId}` : null, { keepPreviousData: false });
  // To-dos the run already added (「已为下周创建 5 个待办」): link to them, so 「转成待办」 is not mistaken for the way to get them.
  const createdTasks = run && run.id === selected?.runId ? run.steps.filter((s) => s.nodeType === 'tasks' && s.status === 'succeeded').reduce((n, s) => n + (Number(s.output?.count) || 0), 0) : 0;

  useEffect(() => {
    if (selected && !selected.readAt) void api(`/inbox/${selected.id}`, { method: 'PATCH', body: { read: true } }).then(() => invalidate('/inbox', '/dashboard')).catch((error) => ui.error(error));
  }, [selected?.id, selected?.readAt]);

  const open = (id: string | null) => {
    setOpenedItem(id ? data?.items.find((item) => item.id === id) ?? null : null);
    router.replace(id ? `/inbox?id=${id}` : '/inbox', { scroll: false });
  };
  const remove = async (item: InboxItem) => {
    // Messages are the only record of what a workflow produced, so deleting one asks first.
    if (!(await ui.confirm({ title: `删除消息「${item.title.slice(0, 30)}」？`, message: '删除后不能恢复。这次运行添加的待办和记录会保留。', danger: true, confirmLabel: '删除' }))) return;
    try { await api(`/inbox/${item.id}`, { method: 'DELETE' }); open(null); await invalidate('/inbox', '/dashboard'); } catch (e) { ui.error(e); }
  };

  return (
    <>
      <div className="toolbar">
        <h1>收件箱</h1>
        {data?.unread ? <span className="badge badge-accent">{data.unread} 未读</span> : null}
        <div className="grow" />
        <Segmented value={filter} onChange={setFilter} options={[{ value: 'all', label: '全部' }, { value: 'unread', label: '未读' }]} />
        <button className="btn btn-ghost btn-sm" disabled={!data?.unread} onClick={async () => { await api('/inbox/read-all', { body: {} }); await invalidate('/inbox', '/dashboard'); }}><CheckCheck />全部已读</button>
      </div>
      <div className={`inbox-layout${selected ? ' reading' : ''}`} style={{ flex: 1, minHeight: 0 }}>
        <div className="inbox-list">
          {!data && !listError && <PageLoading />}
          {!data && listError && <Empty icon={<Inbox />} title="收件箱没有读出来"><button className="btn btn-sm" onClick={() => void reloadList()}>重试</button></Empty>}
          {data && !data.items.length && <Empty icon={<Inbox />} title="收件箱是空的">工作流运行的结果、每日简报和复习卡片会出现在这里。</Empty>}
          {data?.items.map((item) => (
            <button key={item.id} className={`inbox-item${item.readAt ? '' : ' unread'}`} aria-selected={item.id === selectedId} onClick={() => open(item.id)}>
              <span className="t truncate">{item.title}</span>
              <span className="tiny faint clamp-2">{(mainText(item.body) || item.body).replace(/[#*>`_\-[\]]/g, '').slice(0, 140)}</span>
              <span className="tiny faint">{item.workflowName ? `${item.workflowName} · ` : ''}{timeAgo(item.createdAt)}</span>
            </button>
          ))}
          {nextCursor && <button className="btn btn-block btn-ghost" onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore ? '正在加载…' : '加载更早消息'}</button>}
        </div>
        <div className="inbox-reader">
          {selected ? (
            <div className="inbox-reader-inner">
              <div className="row between" style={{ marginBottom: 16 }}>
                <button className="btn btn-ghost btn-sm" onClick={() => open(null)}><ArrowLeft />返回</button>
                <div className="row gap-4">
                  <button className="btn btn-ghost btn-sm" onClick={async () => { await api(`/inbox/${selected.id}`, { method: 'PATCH', body: { read: false } }); await invalidate('/inbox', '/dashboard'); open(null); }}><MailOpen />标为未读</button>
                  <button className="btn btn-ghost btn-sm btn-danger" onClick={() => remove(selected)}><Trash2 />删除</button>
                </div>
              </div>
              <h1 style={{ fontSize: 22, marginBottom: 6 }}>{selected.title}</h1>
              <div className="row small faint" style={{ marginBottom: 22 }}>
                {selected.workflowId && <Link className="badge" href={`/workflows/${selected.workflowId}${selected.runId ? `?run=${selected.runId}` : ''}`}><Workflow />{selected.workflowName ?? '工作流'}<ExternalLink /></Link>}
                <span>{new Date(selected.createdAt).toLocaleString('zh-CN')}</span>
              </div>
              {/* A workflow that sent a structured result shows its report text, not the raw JSON. */}
              <Markdown>{mainText(selected.body) || selected.body || '（无内容）'}</Markdown>
              <div className="row gap-6 wrap" style={{ marginTop: 14 }}>
                {createdTasks > 0 && <Link className="btn btn-sm btn-soft" href="/tasks"><ListChecks />查看这次添加的 {createdTasks} 条待办</Link>}
                <button className={`btn btn-sm${createdTasks > 0 ? ' btn-ghost' : ''}`} onClick={async () => {
                  try { await api('/tasks', { body: { title: selected.title.slice(0, 200), notes: (mainText(selected.body) || selected.body).slice(0, 1000) } }); ui.toast('已转成待办', 'success'); void invalidate('/tasks', '/dashboard'); }
                  catch (e) { ui.error(e); }
                }}><ListPlus />转成待办</button>
                <Link className="btn btn-sm" href={`/chat?q=${encodeURIComponent(`关于收件箱里的「${selected.title.slice(0, 60)}」：\n> ${(mainText(selected.body) || selected.body).replace(/\s+/g, ' ').slice(0, 300)}\n\n`)}`}><MessageSquare />问助手</Link>
              </div>
              {run?.status === 'waiting' && run.id === selected.runId && <div style={{ marginTop: 16 }}><WaitingForm run={run} onDone={() => void reloadRun()} /></div>}
            </div>
          ) : (
            <Empty icon={<MailOpen />} title={detailError ? '消息加载失败，请重新打开' : selectedId ? '正在读取消息…' : '选择一条消息阅读'}>
              {detailError && <button className="btn btn-sm" onClick={() => void retryDetail()}>重试</button>}
            </Empty>
          )}
        </div>
      </div>
    </>
  );
}

export default function InboxPage() {
  return <Suspense><InboxInner /></Suspense>;
}
