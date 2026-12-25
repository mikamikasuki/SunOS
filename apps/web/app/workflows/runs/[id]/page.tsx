'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { PageLoading } from '@/components/ui/misc';
import { StepList, StatusBadge } from '@/features/workflows/runs';
import { useApi } from '@/lib/api';
import { duration, timeAgo } from '@/lib/format';
import type { NodeTypeSpec, RunDetail } from '@/lib/types';

export default function DeletedWorkflowRunPage() {
  const { id } = useParams<{ id: string }>();
  const { data: run, error } = useApi<RunDetail>(`/runs/${id}`, {
    refreshInterval: (detail) => detail && (detail.status === 'running' || detail.status === 'queued') ? 1000 : 0,
  });
  const { data: catalog } = useApi<{ nodes: NodeTypeSpec[] }>('/workflows/catalog', { revalidateOnFocus: false });

  if (error) return <div className="page"><div className="page-inner"><p style={{ color: 'var(--red)' }}>{error.message}</p><Link className="btn" href="/workflows?tab=runs" style={{ marginTop: 12 }}>返回运行记录</Link></div></div>;
  if (!run) return <PageLoading />;

  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-header">
          <div>
            <Link href="/workflows?tab=runs" className="btn btn-ghost btn-sm" style={{ marginBottom: 12 }}>← 返回运行记录</Link>
            <h1>{run.workflowName ?? '已删除的工作流'}</h1>
            <div className="row wrap gap-8" style={{ marginTop: 8 }}>
              <StatusBadge status={run.status} />
              <span className="tiny faint">{timeAgo(run.createdAt)} · {run.trigger === 'schedule' ? '定时' : '手动'} · {duration(run.startedAt, run.finishedAt)}</span>
            </div>
          </div>
        </div>
        {run.error && <div className="step-error" style={{ marginBottom: 12 }}>{run.error}</div>}
        {Object.keys(run.input ?? {}).length > 0 && <section className="card card-pad" style={{ marginBottom: 12 }}>
          <strong className="small">运行输入</strong>
          <pre className="json" style={{ marginTop: 8 }}>{JSON.stringify(run.input, null, 2)}</pre>
        </section>}
        <section className="card card-pad">
          <h2 className="small" style={{ margin: '0 0 12px' }}>步骤记录</h2>
          <StepList run={run} graph={run.graph} catalog={catalog?.nodes ?? []} />
        </section>
      </div>
    </div>
  );
}
