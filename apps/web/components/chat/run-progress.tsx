'use client';
import { AlertTriangle, Check, Circle, Hand, Minus } from 'lucide-react';
import { useState } from 'react';
import { Markdown, Spinner } from '@/components/ui/misc';
import { useApi } from '@/lib/api';
import type { RunDetail } from '@/lib/types';
import { outputText } from '@/lib/readable';
import { WaitingForm } from '@/features/workflows/waiting-form';

const active = (s?: string) => s === 'queued' || s === 'running';

/** The result a person reads: the text of the last step, or a short JSON when it has no text. */
/**
 * A workflow run started from the chat: its steps as they finish, then the result (or the error), and the answer form
 * when it stops for the person. Answering follows the continuation run.
 */
export function RunProgress({ runId: initial }: { runId: string }) {
  const [runId, setRunId] = useState(initial);
  const { data: run } = useApi<RunDetail>(`/runs/${runId}`, { keepPreviousData: false, refreshInterval: (d) => (!d || active(d.status) ? 1500 : 0) });
  if (!run) return <div className="run-progress"><Spinner />正在读取运行状态…</div>;
  const nodes = (run.graph?.nodes ?? []).filter((n) => n.type !== 'trigger');
  const stepOf = (id: string) => run.steps.find((s) => s.nodeId === id);
  // The last step is often 发到收件箱 with no text of its own; show the newest step that produced text.
  const text = run.status === 'succeeded'
    ? outputText(run.output) || [...run.steps].reverse().filter((s) => s.status === 'succeeded' && s.nodeType !== 'trigger').map((s) => outputText(s.output)).find(Boolean) || ''
    : '';
  return (
    <div className="run-progress">
      <ol className="run-steps">
        {nodes.map((n) => {
          const s = stepOf(n.id)?.status;
          const icon = s === 'succeeded' ? <Check size={12} /> : s === 'failed' ? <AlertTriangle size={12} /> : s === 'running' ? <Spinner /> : s === 'waiting' ? <Hand size={12} /> : s === 'skipped' ? <Minus size={12} /> : <Circle size={10} />;
          return <li key={n.id} className={`run-step ${s ?? 'pending'}`}>{icon}<span>{n.name}</span></li>;
        })}
      </ol>
      {run.status === 'failed' && <div className="small" style={{ color: 'var(--red)' }}>{run.error ?? '运行失败'}</div>}
      {run.status === 'cancelled' && <div className="small faint">运行已取消</div>}
      {run.status === 'waiting' && <WaitingForm run={run} onDone={setRunId} />}
      {text && <div className="run-result"><Markdown>{text.length > 1500 ? `${text.slice(0, 1500)}…` : text}</Markdown></div>}
    </div>
  );
}
