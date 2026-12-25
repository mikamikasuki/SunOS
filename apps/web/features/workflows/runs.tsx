'use client';
import { Ban, Hand, Sparkles, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, Clock, Loader2, MinusCircle, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Markdown } from '@/components/ui/misc';
import { api, invalidate, useApi } from '@/lib/api';
import { usePaged } from '@/lib/paged';
import { useUi } from '@/components/ui/toast';
import { duration, money, timeAgo, tokens } from '@/lib/format';
import type { NodeTypeSpec, Run, RunDetail, RunStatus, RunStep, WfGraph } from '@/lib/types';
import { WaitingForm } from './waiting-form';
import { WfIcon } from './icons';

export const runStatus: Record<RunStatus | RunStep['status'], { label: string; icon: React.ReactNode; tone: string }> = {
  queued: { label: '排队中', icon: <Clock size={14} />, tone: 'badge' },
  running: { label: '运行中', icon: <Loader2 size={14} className="spin" />, tone: 'badge badge-blue' },
  succeeded: { label: '成功', icon: <CheckCircle2 size={14} />, tone: 'badge badge-green' },
  failed: { label: '失败', icon: <XCircle size={14} />, tone: 'badge badge-red' },
  cancelled: { label: '已取消', icon: <Ban size={14} />, tone: 'badge' },
  skipped: { label: '跳过', icon: <MinusCircle size={14} />, tone: 'badge' },
  waiting: { label: '等你回答', icon: <Hand size={14} />, tone: 'badge badge-amber' },
};

export function StatusBadge({ status }: { status: RunStatus | RunStep['status'] }) {
  const s = runStatus[status] ?? { label: status, icon: <CircleDashed size={14} />, tone: 'badge' };
  return <span className={s.tone}>{s.icon}{s.label}</span>;
}

function OutputView({ output }: { output: any }) {
  const [raw, setRaw] = useState(false);
  if (output === null || output === undefined) return <span className="faint tiny">无输出</span>;
  const text = typeof output.text === 'string' && output.text.length > 0 && !raw ? output.text : null;
  return (
    <div className="step-output">
      <div className="row end"><button className="btn btn-ghost btn-sm" onClick={() => setRaw(!raw)}>{raw ? '格式化' : 'JSON'}</button></div>
      {text ? <Markdown>{text.length > 20000 ? `${text.slice(0, 20000)}\n\n…（已截断）` : text}</Markdown> : <pre className="json">{JSON.stringify(output, null, 2).slice(0, 30000)}</pre>}
    </div>
  );
}

function ExternalEffectResult({ run, effect }: { run: RunDetail; effect: NonNullable<RunDetail['externalEffects']>[number] }) {
  const ui = useUi();
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const resolve = async (resolution: 'completed' | 'retry') => {
    setBusy(true);
    try {
      const value = resolution === 'completed' && output.trim() ? JSON.parse(output) : {};
      await api(`/runs/${run.id}/effects/${effect.id}/resolve`, { body: { resolution, output: value } });
      await invalidate(`/runs/${run.id}`);
      ui.toast('核对结果已保存', 'success');
    } catch (error) { ui.error(error); } finally { setBusy(false); }
  };
  return <section className="card card-pad">
    <strong>{run.graph.nodes.find((node) => node.id === effect.nodeId)?.name ?? effect.nodeId} · 动作结果未确认</strong>
    <p className="small muted">这一步可能已产生修改。请先核对目标服务或本机结果，再选择如何继续；这一步尚未再次执行。</p>
    <label className="small">已完成时可补充实际返回数据（JSON）<textarea className="textarea" value={output} onChange={(event) => setOutput(event.target.value)} placeholder="{}" /></label>
    <div className="row wrap gap-6"><button className="btn btn-sm" disabled={busy} onClick={() => resolve('completed')}>已完成，复用结果</button><button className="btn btn-sm" disabled={busy} onClick={() => resolve('retry')}>确认未完成，允许重试</button></div>
  </section>;
}

export function StepList({ run, graph, catalog }: { run: RunDetail; graph: WfGraph; catalog: NodeTypeSpec[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const ordered = run.steps;
  return (
    <div className="steps">
      {!['running', 'queued'].includes(run.status) && run.externalEffects?.map((effect) => <ExternalEffectResult key={effect.id} run={run} effect={effect} />)}
      {ordered.map((step) => {
        const node = graph.nodes.find((n) => n.id === step.nodeId) ?? run.graph.nodes.find((n) => n.id === step.nodeId);
        const spec = catalog.find((c) => c.type === step.nodeType);
        const expanded = open === step.id;
        return (
          <div key={step.id} className={`step step-${step.status}`}>
            <button className="step-head" onClick={() => setOpen(expanded ? null : step.id)} disabled={step.status === 'skipped'}>
              {step.status === 'skipped' ? <span style={{ width: 14 }} /> : expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span className="step-icon"><WfIcon name={spec?.icon ?? 'workflow'} size={14} /></span>
              <span className="grow truncate small strong">{node?.name ?? step.nodeId}</span>
              {step.usage?.inputTokens != null && (step.usage.inputTokens > 0 || step.usage.outputTokens > 0) ? <span className="tiny faint">{tokens(step.usage.inputTokens + step.usage.outputTokens)} tok · {step.usage.costUsd == null ? '费用未知' : `${money(step.usage.costUsd)} · ${step.usage.costSource === 'public_list_estimate' ? '公开价估算' : step.usage.costSource === 'provider_reported' ? '提供商报告' : step.usage.costSource === 'local' ? '本地用量' : '费用来源未知'}`}</span> : null}
              {step.usage?.attempts > 1 && <span className="tiny faint">重试 {step.usage.attempts - 1} 次</span>}
              <span className="tiny faint">{duration(step.startedAt, step.finishedAt)}</span>
              <StatusBadge status={step.status} />
            </button>
            {expanded && (
              <div className="step-body">
                {step.error && <div className="step-error">{step.error}</div>}
                {step.usage?.model && <div className="tiny faint" style={{ marginBottom: 6 }}>模型：{step.usage.model.model}{step.usage.model.effort ? ` · ${step.usage.model.effort}` : ''} · 费用来源：{step.usage.costSource === 'public_list_estimate' ? '公开价估算' : step.usage.costSource === 'provider_reported' ? '提供商报告' : step.usage.costSource === 'local' ? '本地用量' : step.usage.costSource === 'mixed' ? '多种来源' : '未记录/未知'}</div>}
                {step.status !== 'failed' && <OutputView output={step.output} />}
              </div>
            )}
          </div>
        );
      })}
      {run.status === 'running' && <div className="tiny faint pulse" style={{ padding: 10 }}>正在执行…</div>}
    </div>
  );
}

/** The question handed to the assistant about a failed run: which step failed and its error. */
export function failureQuestion(run: RunDetail, graph: WfGraph) {
  const failedStep = run.steps.find((st) => st.status === 'failed');
  const name = graph.nodes.find((n) => n.id === failedStep?.nodeId)?.name;
  return `这次运行在${name ? `「${name}」这一步` : '中途'}失败了：${(failedStep?.error ?? run.error ?? '').slice(0, 300)}。帮我看看原因，需要的话直接给出修改方案。`;
}

export function RunsPanel({ workflowId, graph, catalog, activeRun, onSelectRun, onAsk }: { workflowId: string; graph: WfGraph; catalog: NodeTypeSpec[]; activeRun: string | null; onSelectRun: (id: string | null) => void; onAsk?: (text: string) => void }) {
  const ui = useUi();
  const [resuming, setResuming] = useState(false);
  const paged = usePaged<Run>(`/workflows/${workflowId}/runs`, { refreshInterval: (d: { items: Run[] } | undefined) => (d?.items.some((r) => r.status === 'running' || r.status === 'queued') ? 1500 : 0) });
  const runs = paged.items && { items: paged.items };
  const { data: detail } = useApi<RunDetail>(activeRun ? `/runs/${activeRun}` : null, { keepPreviousData: false, refreshInterval: (d) => (d && (d.status === 'running' || d.status === 'queued') ? 1000 : 0) });
  if (activeRun && detail?.id === activeRun) {
    return (
      <div className="runs-panel">
        <div className="runs-head">
          <button className="btn btn-ghost btn-sm" onClick={() => onSelectRun(null)}>← 全部运行</button>
          <StatusBadge status={detail.status} />
          <span className="tiny faint">{timeAgo(detail.createdAt)} · {detail.trigger === 'schedule' ? '定时' : '手动'} · {duration(detail.startedAt, detail.finishedAt)}</span>
          <div className="grow" />
          {['failed', 'cancelled'].includes(detail.status) && <button className="btn btn-sm" disabled={resuming} onClick={async () => {
            setResuming(true);
            try { const next = await api<{ runId: string }>(`/runs/${detail.id}/resume`, { body: {} }); onSelectRun(next.runId); await invalidate(`/workflows/${workflowId}/runs`); }
            catch (error) { ui.error(error); } finally { setResuming(false); }
          }}>继续运行</button>}
          {(detail.usage?.inputTokens > 0 || detail.usage?.outputTokens > 0) && <span className="tiny faint">{tokens(detail.usage.inputTokens + detail.usage.outputTokens)} tokens · {detail.usage.costUsd == null ? '费用未知' : money(detail.usage.costUsd)} · {detail.usage.costSource === 'public_list_estimate' ? '公开价估算' : detail.usage.costSource === 'provider_reported' ? '提供商报告' : detail.usage.costSource === 'local' ? '本地用量' : detail.usage.costSource === 'mixed' ? '多种来源' : '未记录/未知'}</span>}
          {(detail.status === 'running' || detail.status === 'queued') && <button className="btn btn-sm btn-danger" onClick={() => api(`/runs/${detail.id}/cancel`, { body: {} })}>取消</button>}
        </div>
        {detail.error && <div className="step-error" style={{ margin: '0 12px 8px' }}>{detail.error}</div>}
        {detail.status === 'failed' && onAsk && (() => {
          // Hand the failure to the assistant beside this workflow: it sees every step's settings and can propose the fix.
          const text = failureQuestion(detail, detail.graph);
          return <div style={{ margin: '0 12px 8px' }}><button className="btn btn-sm" onClick={() => onAsk(text)}><Sparkles size={14} />让助手看看</button></div>;
        })()}
        {detail.status === 'waiting' && <div style={{ margin: '0 12px 8px' }}><WaitingForm run={detail} onDone={(next) => { onSelectRun(next); void invalidate(`/workflows/${workflowId}/runs`); }} /></div>}
        {Object.keys(detail.input ?? {}).length > 0 && <div className="tiny faint" style={{ padding: '0 14px 6px' }}>输入：{Object.entries(detail.input).map(([k, v]) => `${k}=${String(v).slice(0, 60)}`).join('，')}</div>}
        <StepList run={detail} graph={detail.graph} catalog={catalog} />
      </div>
    );
  }
  return (
    <div className="runs-panel">
      {!runs?.items.length && <p className="faint small" style={{ padding: 16 }}>还没有运行记录。点击右上角「运行」试一试。</p>}
      {runs?.items.map((r) => (
        <button key={r.id} className="run-row" onClick={() => onSelectRun(r.id)}>
          <StatusBadge status={r.status} />
          <span className="small">{new Date(r.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          <span className="tiny faint">{r.trigger === 'schedule' ? '定时' : '手动'}</span>
          <span className="grow truncate tiny" style={{ color: 'var(--red)' }}>{r.error}</span>
          <span className="tiny faint">{duration(r.startedAt, r.finishedAt)}</span>
          {(r.usage?.inputTokens > 0 || r.usage?.outputTokens > 0) && <span className="tiny faint">{r.usage.costUsd == null ? '费用未知' : money(r.usage.costUsd)} · {r.usage.costSource === 'public_list_estimate' ? '估算' : r.usage.costSource === 'provider_reported' ? '提供商' : r.usage.costSource === 'local' ? '本地' : r.usage.costSource === 'mixed' ? '多来源' : '未知来源'}</span>}
        </button>
      ))}
      {paged.nextCursor && <button className="btn btn-block btn-ghost btn-sm" onClick={() => void paged.loadMore().catch((e) => ui.error(e))} disabled={paged.loadingMore}>{paged.loadingMore ? '正在加载…' : '加载更早的运行记录'}</button>}
    </div>
  );
}
