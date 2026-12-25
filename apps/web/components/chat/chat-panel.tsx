'use client';
import { History, MessageSquarePlus, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Menu } from '@/components/ui/menu';
import { api, useApi } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import type { ChatContext, Conversation, ConversationSummary, Proposal } from '@/lib/types';
import { Thread } from './thread';

/** Slide-over assistant bound to what the user is looking at (a map, a node or a workflow). */
export function ChatPanel({ open, onClose, context, title, suggestions, seed, onApplied }: {
  open: boolean; onClose: () => void; context: ChatContext; title: string; suggestions?: string[]; seed?: string | null; onApplied?: (p: Proposal) => void;
}) {
  const router = useRouter();
  const key = context.workflowId ? `workflowId=${context.workflowId}` : context.mapId ? `mapId=${context.mapId}` : '';
  const { data: list, error: listError, mutate } = useApi<{ items: ConversationSummary[] }>(open ? `/chat/conversations?${key}` : null, { keepPreviousData: false });
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [seeded, setSeeded] = useState<string | null>(null);
  // Changes only when the user picks another conversation, so a thread that creates one is not remounted.
  const [threadKey, setThreadKey] = useState(0);
  const request = useRef(0);
  const requestedId = useRef<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const pick = (c: Conversation | null) => { request.current++; setConversation(c); setLoading(false); setLoadError(null); setThreadKey((k) => k + 1); };
  const load = async (id: string) => {
    requestedId.current = id;
    const version = ++request.current;
    setLoading(true); setLoadError(null);
    try {
      const value = await api<Conversation>(`/chat/conversations/${id}`);
      if (version === request.current) pick(value);
    } catch (error) {
      if (version === request.current) { setLoadError((error as Error).message); setLoading(false); }
    }
  };
  useEffect(() => {
    pick(null); setLoaded(false);
    return () => { request.current++; };
  }, [key]);
  useEffect(() => { if (!open) { request.current++; setLoaded(false); setLoading(false); } }, [open]);

  // Reopen the most recent conversation for this context.
  useEffect(() => {
    if (!open || loaded || !list) return;
    setLoaded(true);
    if (list.items[0] && !seed && !conversation) void load(list.items[0].id);
  }, [open, loaded, list, seed]);
  // A new seed starts a fresh conversation with the text ready to edit.
  useEffect(() => { if (seed && seed !== seeded) { setSeeded(seed); pick(null); } }, [seed, seeded]);

  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <aside className="chat-panel" role="dialog" aria-label="AI 助手">
      {listError && <div className="small" role="alert">{listError instanceof Error ? listError.message : '读取对话列表失败，请重试。'} <button className="btn btn-sm" onClick={() => { void mutate(); }}>重试</button></div>}
      <div className="chat-panel-head">
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="strong truncate">{conversation?.title && conversation.title !== '新对话' ? conversation.title : 'AI 助手'}</div>
          <div className="tiny faint truncate">关于：{title}</div>
        </div>
        <Menu trigger={(p) => <button className="btn btn-ghost btn-icon btn-sm" {...p} aria-label="历史对话"><History /></button>} items={[
          { label: '新对话', icon: <MessageSquarePlus />, onSelect: () => pick(null) },
          ...(list?.items.length ? [{ separator: true }, { heading: '最近的对话' }] : []),
          ...(list?.items.slice(0, 8) ?? []).map((c) => ({ label: c.title, hint: c.replying ? '生成中' : timeAgo(c.updatedAt), onSelect: () => { void load(c.id); } })),
          // Older conversations, renaming, deleting and search live on the chat page.
          ...(list?.items.length ? [{ separator: true }, { label: '查看全部对话', icon: <History />, onSelect: () => router.push(conversation ? `/chat?id=${conversation.id}` : '/chat') }] : []),
        ]} />
        <button className="btn btn-ghost btn-icon btn-sm" onClick={() => pick(null)} aria-label="新对话" title="新对话"><MessageSquarePlus /></button>
        <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="关闭"><X /></button>
      </div>
      {loading ? <p className="small muted">正在读取对话…</p> : loadError ? <div><p>{loadError}</p><button className="btn" onClick={() => { const id = requestedId.current ?? list?.items[0]?.id; if (id) void load(id); }}>重新读取</button><button className="btn" onClick={() => pick(null)}>新对话</button></div> : <Thread key={threadKey} conversation={conversation} context={context} suggestions={suggestions} draft={seed}
        onCreated={(c) => { setConversation(c); void mutate(); }} onApplied={onApplied} compact />
      }
    </aside>,
    document.body,
  );
}
