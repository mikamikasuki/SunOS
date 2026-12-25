'use client';
import { Copy, PencilLine, RefreshCw, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';
import type { ChatMessage } from '@/lib/types';

/**
 * Under an assistant reply: copy, 👍 / 👎 (a 👎 may say why), and on the latest reply 重新生成 / 改一下问题. Ratings are
 * kept with the message so bad replies can become eval cases.
 */
export function MessageActions({ message, latest, busy, onChange, onRetake }: {
  message: ChatMessage; latest: boolean; busy: boolean; onChange: (m: ChatMessage) => void; onRetake?: (mode: 'regenerate' | 'edit') => void;
}) {
  const ui = useUi();
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState(message.feedback?.reason ?? '');
  const rating = message.feedback?.rating ?? null;
  const rate = async (value: 'up' | 'down' | null, why?: string) => {
    try { onChange(await api<ChatMessage>(`/chat/messages/${message.id}/feedback`, { body: { rating: value, ...(why ? { reason: why } : {}) } })); }
    catch (e) { ui.error(e); }
  };
  return (
    <div className="msg-actions">
      <div className="row gap-4">
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="复制回答" title="复制" onClick={async () => { try { await navigator.clipboard.writeText(message.content); ui.toast('已复制', 'success'); } catch { ui.toast('复制失败，请手动选择文字', 'error'); } }}><Copy size={14} /></button>
        <button className={`btn btn-ghost btn-icon btn-sm${rating === 'up' ? ' on' : ''}`} aria-label="有帮助" aria-pressed={rating === 'up'} title="有帮助" onClick={() => { setReasonOpen(false); void rate(rating === 'up' ? null : 'up'); }}><ThumbsUp size={14} /></button>
        <button className={`btn btn-ghost btn-icon btn-sm${rating === 'down' ? ' on' : ''}`} aria-label="没帮助" aria-pressed={rating === 'down'} title="没帮助" onClick={() => { if (rating === 'down') { setReasonOpen(false); void rate(null); } else { setReasonOpen(true); void rate('down'); } }}><ThumbsDown size={14} /></button>
        {latest && onRetake && <>
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onRetake('regenerate')} title="收回这次问答，重新回答"><RefreshCw size={13} />重新生成</button>
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onRetake('edit')} title="收回这次问答，把问题放回输入框修改"><PencilLine size={13} />改一下问题</button>
        </>}
      </div>
      {reasonOpen && (
        <form className="row gap-6" onSubmit={(e) => { e.preventDefault(); setReasonOpen(false); void rate('down', reason.trim()); }}>
          <input className="input" aria-label="哪里不好（可选）" placeholder="哪里不好？例如：数字不对、没回答问题（可选）" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          <button className="btn btn-sm" type="submit">提交</button>
        </form>
      )}
    </div>
  );
}
