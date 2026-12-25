'use client';
import { AskCard } from '@/components/chat/ask-card';
import { TabList } from '@/components/tab-list';
import { Clock, LayoutTemplate, Map as MapIcon, Plus, Radar, Sparkles, Workflow as WorkflowIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { Dialog } from '@/components/ui/dialog';
import { Empty, Field, Skeleton, Spinner, Switch } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { categoryTone, WfIcon } from '@/features/workflows/icons';
import { StatusBadge } from '@/features/workflows/runs';
import { api, invalidate, useApi } from '@/lib/api';
import { usePaged } from '@/lib/paged';
import { describeCron, duration, money, timeAgo } from '@/lib/format';
import { FlowSuggestions } from '@/features/workflows/suggestions';
import type { ModelRef, NodeTypeSpec, Run, Workflow, WorkflowTemplate, Ask } from '@/lib/types';

const composeExamples = [
  '每天晚上 10 点，根据今天的日记和完成的待办，写一段简短复盘发到收件箱',
  '输入一个 YouTube 或博客链接，总结要点并生成 5 张复习卡片，写入我的知识地图',
  '每周一早上读取 Hacker News 和少数派的 RSS，挑出和我的学习地图相关的文章',
  '输入一个想法，分析可行性、风险和第一步行动，并把行动加入待办',
];

function ComposeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ui = useUi();
  const router = useRouter();
  const [text, setText] = useState('');
  const [model, setModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState(false);
  // Missing essentials come back as questions (the same card the assistant uses) before anything is generated.
  const [ask, setAsk] = useState<Ask | null>(null);
  const submit = async (answers?: { label: string; value: string }[]) => {
    setBusy(true);
    try {
      const r = await api<Workflow | { ask: Ask }>('/workflows/compose', { body: { description: text, model, ask: !answers, ...(answers ? { answers } : {}) } });
      if ('ask' in r) { setAsk(r.ask); return; }
      await invalidate('/workflows');
      setAsk(null);
      onClose();
      router.push(`/workflows/${r.id}`);
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={() => !busy && onClose()} size="wide" title="用 AI 创建工作流" description="用一句话描述你想自动化的事。AI 会选择节点、写好提示词并连线，生成后可以在编辑器里调整。"
      footer={<><ModelChip value={model} onChange={setModel} feature="workflows.compose" /><div className="grow" /><button className="btn" onClick={onClose} disabled={busy}>取消</button><button className="btn btn-primary" onClick={() => void submit()} disabled={busy || text.trim().length < 4}>{busy ? <><Spinner />生成中…</> : <><Sparkles />生成工作流</>}</button></>}>
      {ask && <AskCard ask={ask} busy={busy} onAnswer={(_text, values) => void submit(ask.questions.map((q) => ({ label: q.label, value: values[q.id] ?? '' })))} />}
      <Field label="想自动化什么？"><textarea className="textarea" rows={4} autoFocus value={text} onChange={(e) => { setText(e.target.value); setAsk(null); }} placeholder={composeExamples[0]} disabled={busy} /></Field>
      <div className="col gap-6">{composeExamples.map((ex) => <button key={ex} className="chip" style={{ height: 'auto', padding: '6px 12px', textAlign: 'left', borderRadius: 10 }} onClick={() => setText(ex)} disabled={busy}>{ex}</button>)}</div>
    </Dialog>
  );
}

function WorkflowCard({ w }: { w: Workflow }) {
  const ui = useUi();
  const toggle = async (enabled: boolean) => {
    try { await api(`/workflows/${w.id}/enabled`, { method: 'PATCH', body: { enabled } }); await invalidate('/workflows', '/dashboard'); } catch (e) { ui.error(e); }
  };
  return (
    <Link href={`/workflows/${w.id}`} className="card card-link wf-card">
      <div className="row gap-12">
        <span className="kind-icon tone-accent" style={{ width: 36, height: 36 }}><WfIcon name={w.icon} size={18} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="strong truncate">{w.name}</div>
          <div className="tiny faint">{w.trigger.type === 'schedule' ? describeCron(w.trigger.cron) : '手动运行'} · {w.graph.nodes.length - 1} 个步骤{w.role === 'scout' && w.mapTitle ? <> · <MapIcon size={11} style={{ display: 'inline', verticalAlign: -1 }} /> {w.mapTitle}</> : null}</div>
        </div>
        {w.trigger.type === 'schedule' && <span onClick={(e) => e.preventDefault()}><Switch checked={w.enabled} onChange={toggle} label="启用" /></span>}
      </div>
      <p className="small muted clamp-2" style={{ marginTop: 10 }}>{w.description}</p>
      {/* What the last successful run did and what the automation costs, to judge whether it is worth keeping. */}
      {(w.lastOutcome || w.cost30d != null || (w.unpricedSteps30d ?? 0) > 0) ? <div className="tiny wf-outcome">{w.lastOutcome && <span>上次：{w.lastOutcome}</span>}{w.cost30d != null ? <span className="faint">近 30 天已知费用{(w.unpricedSteps30d ?? 0) > 0 ? '（部分）' : ''} {money(w.cost30d)}</span> : null}{(w.unpricedSteps30d ?? 0) > 0 && <span className="faint">{w.unpricedSteps30d} 个步骤费用未报告</span>}</div> : null}
      <div className="row between tiny faint" style={{ marginTop: 'auto', paddingTop: 12 }}>
        <span className="row gap-6">{w.lastStatus ? <StatusBadge status={w.lastStatus} /> : <span>从未运行</span>}{w.lastRunAt && timeAgo(w.lastRunAt)}</span>
        {w.enabled && w.nextRunAt && <span className="row gap-4"><Clock size={12} />{timeAgo(w.nextRunAt)}</span>}
      </div>
    </Link>
  );
}

function Templates({ templates, catalog, onUse }: { templates: WorkflowTemplate[]; catalog: NodeTypeSpec[]; onUse: (id: string) => void }) {
  const categories = [...new Set(templates.map((t) => t.category))];
  return (
    <div className="col gap-24">
      {categories.map((cat) => (
        <div key={cat}>
          <h3 className="small faint" style={{ marginBottom: 10 }}>{cat}</h3>
          <div className="tile-grid">
            {templates.filter((t) => t.category === cat).map((t) => (
              <div key={t.id} className="card wf-card">
                <div className="row gap-12">
                  <span className="kind-icon tone-accent" style={{ width: 36, height: 36 }}><WfIcon name={t.icon} size={18} /></span>
                  <div className="grow"><div className="strong">{t.name}</div><div className="tiny faint">{t.trigger.type === 'schedule' ? describeCron(t.trigger.cron) : '手动运行'} · {t.nodeCount} 个节点</div></div>
                </div>
                <p className="small muted" style={{ marginTop: 10 }}>{t.description}</p>
                <div className="row wrap gap-4" style={{ marginTop: 10 }}>
                  {t.nodeTypes.filter((n) => n !== 'trigger').map((n) => { const s = catalog.find((c) => c.type === n); return s ? <span key={n} className={`badge tone-${categoryTone[s.category]}`}><WfIcon name={s.icon} size={11} />{s.label}</span> : null; })}
                </div>
                <button className="btn btn-sm" style={{ marginTop: 'auto', alignSelf: 'flex-start' }} onClick={() => onUse(t.id)}><Plus />使用模板</button>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function AllRuns() {
  const ui = useUi();
  const { items, nextCursor, loadMore, loadingMore } = usePaged<Run>('/runs', { refreshInterval: 5000 });
  const data = items && { items };
  if (data && !data.items.length) return <Empty icon={<Clock />} title="还没有运行记录" />;
  return (
    <div className="card" style={{ overflowX: 'auto' }}>
      <table className="table">
        <thead><tr><th>状态</th><th>工作流</th><th>开始</th><th>触发</th><th>耗时</th><th>费用</th><th>错误</th></tr></thead>
        <tbody>
          {data?.items.map((r) => (
            <tr key={r.id}>
              <td><StatusBadge status={r.status} /></td>
              <td>{r.workflowId ? <Link href={`/workflows/${r.workflowId}?run=${r.id}`} className="strong">{r.workflowName}</Link> : <Link href={`/workflows/runs/${r.id}`} className="strong">{r.workflowName}（已删除）</Link>}</td>
              <td className="faint">{timeAgo(r.createdAt)}</td><td>{r.trigger === 'schedule' ? '定时' : '手动'}</td>
              <td>{duration(r.startedAt, r.finishedAt)}</td><td>{money(r.usage?.costUsd)}</td>
              <td className="truncate" style={{ maxWidth: 280, color: 'var(--red)' }} title={r.error ?? ''}>{r.error}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {nextCursor && <button className="btn btn-block btn-ghost" onClick={() => void loadMore().catch((e) => ui.error(e))} disabled={loadingMore}>{loadingMore ? '正在加载…' : '加载更早的运行记录'}</button>}
    </div>
  );
}

function WorkflowsInner() {
  const ui = useUi();
  const router = useRouter();
  const params = useSearchParams();
  const [tab, setTab] = useState<'mine' | 'scouts' | 'templates' | 'runs'>(params.get('tab') === 'runs' ? 'runs' : 'mine');
  const [compose, setCompose] = useState(false);
  const { data, isLoading } = useApi<{ items: Workflow[] }>('/workflows');
  const { data: catalog } = useApi<{ nodes: NodeTypeSpec[]; templates: WorkflowTemplate[] }>('/workflows/catalog');

  useEffect(() => { if (params.get('compose') === '1') { setCompose(true); router.replace('/workflows'); } }, [params, router]);
  const automations = (data?.items ?? []).filter((w) => w.role !== 'scout');
  const scouts = (data?.items ?? []).filter((w) => w.role === 'scout');
  useEffect(() => { if (data && !data.items.length) setTab('templates'); }, [data]);

  const create = async (body: Record<string, unknown>) => {
    try { const w = await api<Workflow>('/workflows', { body }); await invalidate('/workflows'); router.push(`/workflows/${w.id}`); } catch (e) { ui.error(e); }
  };
  const blank = () => create({ name: '新工作流', description: '', graph: { nodes: [{ id: 'trigger', type: 'trigger', name: '开始', position: { x: 0, y: 160 }, config: {} }], edges: [] } });

  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-header">
          <div><h1>流程</h1><p>把重复的思考和整理交给自动化：读取你的待办、日记、地图和网页，让 AI 处理后写回来。</p></div>
          <div className="row">
            <button className="btn" onClick={blank}><Plus />空白流程</button>
            <button className="btn btn-primary" onClick={() => setCompose(true)}><Sparkles />用 AI 创建</button>
          </div>
        </div>
        <TabList className="tabs" role="tablist">
          <button className="tab" role="tab" aria-selected={tab === 'mine'} onClick={() => setTab('mine')}><WorkflowIcon size={15} />我的流程{automations.length ? <span className="badge">{automations.length}</span> : null}</button>
          <button className="tab" role="tab" aria-selected={tab === 'scouts'} onClick={() => setTab('scouts')}><Radar size={15} />斥候{scouts.length ? <span className="badge">{scouts.length}</span> : null}</button>
          <button className="tab" role="tab" aria-selected={tab === 'templates'} onClick={() => setTab('templates')}><LayoutTemplate size={15} />模板</button>
          <button className="tab" role="tab" aria-selected={tab === 'runs'} onClick={() => setTab('runs')}><Clock size={15} />运行记录</button>
        </TabList>
        {(tab === 'mine' || tab === 'templates') && <FlowSuggestions />}
        {tab === 'mine' && (
          <>
            {isLoading && !data && <div className="tile-grid">{[0, 1, 2].map((i) => <Skeleton key={i} height={150} />)}</div>}
            {data && !automations.length && <Empty icon={<WorkflowIcon />} title="还没有流程" action={<button className="btn btn-primary" onClick={() => setTab('templates')}>浏览模板</button>}>从模板开始最快：每日简报、每周复盘、知识复习都能直接用。</Empty>}
            <div className="tile-grid">{automations.map((w) => <WorkflowCard key={w.id} w={w} />)}</div>
          </>
        )}
        {tab === 'scouts' && (
          <>
            <p className="small muted" style={{ marginBottom: 14 }}>斥候是挂在地图上的探索流程。在地图的「斥候」页派出，或在对话里描述你想让它做什么。</p>
            {data && !scouts.length && <Empty icon={<Radar />} title="还没有斥候" action={<Link href="/maps" className="btn btn-primary">去探图</Link>} />}
            <div className="tile-grid">{scouts.map((w) => <WorkflowCard key={w.id} w={w} />)}</div>
          </>
        )}
        {tab === 'templates' && catalog && <Templates templates={catalog.templates} catalog={catalog.nodes} onUse={(templateId) => create({ templateId })} />}
        {tab === 'runs' && <AllRuns />}
      </div>
      <ComposeDialog open={compose} onClose={() => setCompose(false)} />
    </div>
  );
}

export default function WorkflowsPage() {
  return <Suspense><WorkflowsInner /></Suspense>;
}
