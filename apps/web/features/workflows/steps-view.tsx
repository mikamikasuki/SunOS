'use client';
import { AlertTriangle, Check, Plus } from 'lucide-react';
import { Fragment, useMemo } from 'react';
import { Spinner } from '@/components/ui/misc';
import type { NodeTypeSpec, RunStep, WfGraph, WfNode, Workflow } from '@/lib/types';
import { describeStep } from './describe';
import { categoryTone, WfIcon } from './icons';
import { AddStepMenu } from './inspector';

type Wf = { graph: WfGraph; role: Workflow['role']; inputs: Workflow['inputs']; trigger: Workflow['trigger'] };

/** Rows by longest distance from the start, so parallel steps sit side by side. */
function rowsOf(graph: WfGraph) {
  const depth = new Map<string, number>();
  const start = graph.nodes.find((n) => n.type === 'trigger');
  if (start) depth.set(start.id, 0);
  for (let pass = 0; pass < graph.nodes.length; pass++) {
    for (const e of graph.edges) if (depth.has(e.source)) depth.set(e.target, Math.max(depth.get(e.target) ?? 0, depth.get(e.source)! + 1));
  }
  const rows: WfNode[][] = [];
  for (const n of graph.nodes) {
    const d = depth.get(n.id) ?? (rows.length || 1);
    (rows[d] ??= []).push(n);
  }
  return rows.filter(Boolean).map((r) => r.sort((a, b) => a.position.y - b.position.y));
}

export function StepsView({ wf, catalog, selected, onSelect, onAdd, steps, issues }: {
  wf: Wf; catalog: NodeTypeSpec[]; selected: string | null; onSelect: (id: string | null) => void;
  onAdd: (type: string, after: string, branch?: 'true' | 'false') => void; steps: Map<string, RunStep>; issues: Map<string, string[]>;
}) {
  const rows = useMemo(() => rowsOf(wf.graph), [wf.graph]);
  const order = useMemo(() => new Map(rows.flat().map((n, i) => [n.id, i])), [rows]);
  return (
    <div className="steps-view" onClick={() => onSelect(null)}>
      <div className="steps-inner">
        {rows.map((row, r) => (
          <Fragment key={r}>
            {r > 0 && <div className="steps-connector" />}
            {row.length > 1 && <div className="steps-parallel">同时进行</div>}
            <div className={`steps-row${row.length > 1 ? ' multi' : ''}`}>
              {row.map((node) => {
                const spec = catalog.find((c) => c.type === node.type);
                const step = steps.get(node.id);
                const branchIn = wf.graph.edges.find((e) => e.target === node.id && e.sourceHandle);
                const from = branchIn ? wf.graph.nodes.find((n) => n.id === branchIn.source) : null;
                const nodeIssues = issues.get(node.id);
                const isCondition = Boolean(spec?.branches);
                return (
                  <div key={node.id} className="step-col">
                    <div className={`step-card${selected === node.id ? ' selected' : ''}${step ? ` run-${step.status}` : ''}`} role="button" tabIndex={0} aria-label={`设置步骤：${node.name}`} aria-pressed={selected === node.id} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); onSelect(node.id); } }} onClick={(e) => { e.stopPropagation(); onSelect(node.id); }}>
                      {branchIn && <div className={`branch-tag ${branchIn.sourceHandle}`}>{branchIn.sourceHandle === 'true' ? '如果是' : '如果否'}{from ? `（${from.name}）` : ''}</div>}
                      <div className="row gap-12">
                        <span className="step-num">{(order.get(node.id) ?? 0) + 1}</span>
                        <span className={`kind-icon tone-${categoryTone[spec?.category ?? 'logic']}`} style={{ width: 30, height: 30 }}><WfIcon name={spec?.icon ?? 'workflow'} size={15} /></span>
                        <div className="grow" style={{ minWidth: 0 }}>
                          <div className="step-title">{node.name}</div>
                          <div className="step-sentence">{describeStep(node, spec, wf, catalog)}</div>
                        </div>
                        {step?.status === 'running' && <Spinner />}
                        {step?.status === 'succeeded' && <Check size={16} strokeWidth={3} style={{ color: 'var(--green)' }} />}
                        {step?.status === 'failed' && <AlertTriangle size={16} style={{ color: 'var(--red)' }} />}
                        {step?.status === 'skipped' && <span className="tiny faint">跳过</span>}
                        {!step && nodeIssues && <AlertTriangle size={16} style={{ color: 'var(--amber)' }} />}
                      </div>
                      {step?.status === 'failed' && step.error && <div className="step-card-error">{step.error}</div>}
                      {!step && nodeIssues && <div className="step-card-warn">{nodeIssues[0]}</div>}
                    </div>
                    <div className="step-add" onClick={(e) => e.stopPropagation()}>
                      {isCondition ? (
                        <>
                          <AddStepMenu catalog={catalog} onAdd={(t) => onAdd(t, node.id, 'true')}>{(p) => <button className="step-add-btn yes" {...p}><Plus size={12} />如果是</button>}</AddStepMenu>
                          <AddStepMenu catalog={catalog} onAdd={(t) => onAdd(t, node.id, 'false')}>{(p) => <button className="step-add-btn no" {...p}><Plus size={12} />如果否</button>}</AddStepMenu>
                        </>
                      ) : (
                        <AddStepMenu catalog={catalog} onAdd={(t) => onAdd(t, node.id)}>{(p) => <button className="step-add-btn" {...p} title="在这一步后面添加"><Plus size={13} /></button>}</AddStepMenu>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  );
}
