'use client';
import { Check, Hand, X } from 'lucide-react';
import { useState } from 'react';
import { Markdown, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';
import type { RunDetail } from '@/lib/types';

interface Question { id: string; label: string; kind: 'choice' | 'text'; options?: string[] }

/**
 * Answers a run that stopped at an ask_user or approve step. The run continues in a new run that reuses every
 * finished step; onDone receives its id.
 */
export function WaitingForm({ run, onDone }: { run: RunDetail; onDone?: (nextRunId: string) => void }) {
  const ui = useUi();
  const step = run.steps.find((s) => s.status === 'waiting');
  const [values, setValues] = useState<Record<string, string>>({});
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  if (run.status !== 'waiting' || !step) return null;
  const request = step.output as { kind: 'ask_user' | 'approve'; prompt?: string; content?: string; questions?: Question[]; expiresAt?: string };
  const name = run.graph?.nodes.find((n) => n.id === step.nodeId)?.name ?? '这一步';
  const expired = request.expiresAt ? Date.parse(request.expiresAt) < Date.now() : false;
  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const next = await api<{ runId: string }>(`/runs/${run.id}/answer`, { body: { nodeId: step.nodeId, ...body } });
      ui.toast('已提交，流程继续运行', 'success');
      void invalidate('/inbox', '/dashboard', `/runs/${run.id}`);
      onDone?.(next.runId);
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const filled = (request.questions ?? []).filter((q) => values[q.id]?.trim()).length;
  return (
    <div className="waiting-form">
      <div className="ask-head"><Hand size={14} />「{name}」{request.kind === 'approve' ? '等你确认' : '等你回答'}</div>
      {request.kind === 'approve'
        ? <div className="waiting-content"><Markdown>{request.content || '（没有内容）'}</Markdown></div>
        : request.prompt ? <div className="waiting-content"><Markdown>{request.prompt}</Markdown></div> : null}
      {expired && <div className="small" style={{ color: 'var(--red)' }}>已经超过等待时间，不能再回答；可以重新运行流程。</div>}
      {!expired && request.kind === 'ask_user' && (request.questions ?? []).map((q) => (
        <div key={q.id} className="ask-question">
          <div className="small">{q.label}</div>
          {q.kind === 'choice'
            ? <div className="ask-options" role="radiogroup" aria-label={q.label}>{q.options!.map((o) => <button key={o} type="button" role="radio" aria-checked={values[q.id] === o} className={`ask-option${values[q.id] === o ? ' on' : ''}`} onClick={() => setValues((v) => ({ ...v, [q.id]: v[q.id] === o ? '' : o }))}>{o}</button>)}</div>
            : <textarea className="input" rows={2} aria-label={q.label} value={values[q.id] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [q.id]: e.target.value }))} />}
        </div>
      ))}
      {!expired && request.kind === 'approve' && <textarea className="input" rows={2} aria-label="备注（可选）" placeholder="备注（可选）" value={comment} onChange={(e) => setComment(e.target.value)} />}
      {!expired && (
        <div className="row end gap-6">
          {request.kind === 'approve' ? <>
            <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => send({ approved: false, comment })}><X />拒绝</button>
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => send({ approved: true, comment })}>{busy ? <Spinner /> : <Check />}确认</button>
          </> : <button className="btn btn-primary btn-sm" disabled={busy || !filled} onClick={() => send({ values })}>{busy ? <Spinner /> : <Check />}提交并继续</button>}
        </div>
      )}
    </div>
  );
}
