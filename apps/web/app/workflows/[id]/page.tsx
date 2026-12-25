'use client';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { PageLoading } from '@/components/ui/misc';
import { WorkflowEditor } from '@/features/workflows/editor';
import { useApi } from '@/lib/api';
import type { NodeTypeSpec, Workflow } from '@/lib/types';

function Inner() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const { data, error, mutate } = useApi<Workflow>(`/workflows/${id}`, { revalidateOnFocus: false, revalidateIfStale: false });
  const { data: catalog } = useApi<{ nodes: NodeTypeSpec[] }>('/workflows/catalog', { revalidateOnFocus: false });
  if (error) return <div className="page"><div className="page-inner"><p style={{ color: 'var(--red)' }}>{error.message}</p><Link className="btn" href="/workflows" style={{ marginTop: 12 }}>返回</Link></div></div>;
  if (!data || !catalog) return <PageLoading />;
  return <WorkflowEditor key={data.id} workflow={data} catalog={catalog.nodes} initialRun={params.get('run')} initialAsk={params.get('ask') === '1'} onReload={() => mutate()} />;
}

export default function WorkflowPage() {
  return <Suspense fallback={<PageLoading />}><Inner /></Suspense>;
}
