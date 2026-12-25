'use client';
import {
  addEdge, applyEdgeChanges, applyNodeChanges, Background, BackgroundVariant, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow,
  type Connection, type Edge, type EdgeChange, type Node, type NodeChange, type NodeProps,
} from '@xyflow/react';
import { AlertTriangle, ArrowLeft, Check, Copy, History, LayoutList, Map as MapIcon, MoreHorizontal, Network, Play, Plus, Radar, Settings2, Sparkles, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChatPanel } from '@/components/chat/chat-panel';
import { Menu } from '@/components/ui/menu';
import { Segmented, Spinner, Switch } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, ApiError, invalidate, useApi } from '@/lib/api';
import { describeCron, timeAgo } from '@/lib/format';
import type { NodeTypeSpec, RunDetail, RunStep, WfEdge, WfGraph, WfNode, Workflow } from '@/lib/types';
import { describeStep } from './describe';
import { categoryTone, WfIcon } from './icons';
import { AddStepMenu, NodeInspector, WorkflowSettings } from './inspector';
import { RunDialog } from './run-dialog';
import { failureQuestion, RunsPanel } from './runs';
import { StepsView } from './steps-view';
import { createSaveQueue } from './save-queue';

type Wf = { graph: WfGraph; role: Workflow['role']; inputs: Workflow['inputs']; trigger: Workflow['trigger'] };
interface FlowCtx { catalog: NodeTypeSpec[]; steps: Map<string, RunStep>; issues: Map<string, string[]>; wf: Wf }
const Ctx = createContext<FlowCtx>({ catalog: [], steps: new Map(), issues: new Map(), wf: { graph: { nodes: [], edges: [] }, role: 'automation', inputs: [], trigger: { type: 'manual' } } });

const CanvasCard = memo(function CanvasCard({ data, selected }: NodeProps<Node<{ node: WfNode }>>) {
  const { catalog, steps, issues, wf } = useContext(Ctx);
  const node = data.node;
  const spec = catalog.find((c) => c.type === node.type);
  const step = steps.get(node.id);
  return (
    <div className={`wfnode${selected ? ' selected' : ''}${step ? ` run-${step.status}` : ''}`}>
      {node.type !== 'trigger' && <Handle type="target" position={Position.Left} className="wf-handle" />}
      <div className="wfnode-head">
        <span className={`kind-icon tone-${categoryTone[spec?.category ?? 'logic']}`} style={{ width: 28, height: 28 }}><WfIcon name={spec?.icon ?? 'workflow'} size={15} /></span>
        <div className="wfnode-name grow truncate">{node.name}</div>
        {step?.status === 'running' && <Spinner />}
        {step?.status === 'succeeded' && <Check size={15} style={{ color: 'var(--green)' }} strokeWidth={3} />}
        {step?.status === 'failed' && <AlertTriangle size={15} style={{ color: 'var(--red)' }} />}
        {!step && issues.get(node.id) && <AlertTriangle size={15} style={{ color: 'var(--amber)' }} />}
      </div>
      <div className="wfnode-summary">{describeStep(node, spec, wf, catalog)}</div>
      {spec?.branches ? (
        <>
          <Handle type="source" id="true" position={Position.Right} className="wf-handle branch-true" style={{ top: '38%' }} />
          <span className="branch-label" style={{ top: 'calc(38% - 8px)' }}>是</span>
          <Handle type="source" id="false" position={Position.Right} className="wf-handle branch-false" style={{ top: '72%' }} />
          <span className="branch-label" style={{ top: 'calc(72% - 8px)' }}>否</span>
        </>
      ) : <Handle type="source" position={Position.Right} className="wf-handle" />}
    </div>
  );
});
const nodeTypes = { wf: CanvasCard };

function uniqueId(base: string, graph: WfGraph) {
  if (!graph.nodes.some((n) => n.id === base)) return base;
  let i = 2;
  while (graph.nodes.some((n) => n.id === `${base}_${i}`)) i++;
  return `${base}_${i}`;
}

function Canvas({ graph, setGraph, selected, onSelect, touch }: { graph: WfGraph; setGraph: (fn: (g: WfGraph) => WfGraph) => void; selected: string | null; onSelect: (id: string | null) => void; touch: () => void }) {
  const { steps } = useContext(Ctx);
  const nodes: Node<{ node: WfNode }>[] = useMemo(() => graph.nodes.map((n) => ({ id: n.id, type: 'wf', position: n.position, data: { node: n }, selected: n.id === selected, deletable: n.type !== 'trigger', width: 260 })), [graph.nodes, selected]);
  const edges: Edge[] = useMemo(() => graph.edges.map((e) => {
    const s = steps.get(e.target);
    return { id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? undefined, animated: steps.get(e.source)?.status === 'succeeded' && s?.status === 'running', className: `wf-edge${s && s.status !== 'skipped' && steps.get(e.source)?.status === 'succeeded' ? ' active' : ''}${e.sourceHandle ? ` handle-${e.sourceHandle}` : ''}` };
  }), [graph.edges, steps]);
  const onNodesChange = (changes: NodeChange<Node<{ node: WfNode }>>[]) => {
    const relevant = changes.filter((c) => c.type === 'position' || c.type === 'remove');
    if (!relevant.length) return;
    setGraph((g) => {
      const updated = applyNodeChanges(relevant, g.nodes.map((n) => ({ id: n.id, position: n.position, data: { node: n } })) as Node<{ node: WfNode }>[]);
      const ids = new Set(updated.map((n) => n.id));
      return { nodes: updated.map((n) => ({ ...(n.data as { node: WfNode }).node, position: n.position })).filter((n) => ids.has(n.id)), edges: g.edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
    });
    if (relevant.some((c) => c.type === 'remove' || (c.type === 'position' && !c.dragging))) touch();
  };
  const onEdgesChange = (changes: EdgeChange[]) => {
    if (!changes.some((c) => c.type === 'remove')) return;
    setGraph((g) => ({ ...g, edges: applyEdgeChanges(changes, g.edges as Edge[]).map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null })) }));
    touch();
  };
  const onConnect = (c: Connection) => {
    if (c.source === c.target) return;
    setGraph((g) => {
      if (g.edges.some((e) => e.source === c.source && e.target === c.target && (e.sourceHandle ?? null) === (c.sourceHandle ?? null))) return g;
      const next = addEdge({ ...c, id: `e${Date.now().toString(36)}` }, g.edges as Edge[]);
      return { ...g, edges: next.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null })) };
    });
    touch();
  };
  return (
    <div className="wf-canvas">
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
        onNodeClick={(_, n) => onSelect(n.id)} onPaneClick={() => onSelect(null)} fitView fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
        minZoom={0.2} maxZoom={1.6} proOptions={{ hideAttribution: true }} deleteKeyCode={['Backspace', 'Delete']} defaultEdgeOptions={{ type: 'smoothstep' }}>
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
      <div className="canvas-tip tiny faint">拖动连接点可以改连线；选中连线按删除键可断开</div>
    </div>
  );
}

function Editor({ workflow, catalog, initialRun, initialAsk, onReload }: { workflow: Workflow; catalog: NodeTypeSpec[]; initialRun: string | null; initialAsk?: boolean; onReload: () => Promise<Workflow | undefined> }) {
  const ui = useUi();
  const router = useRouter();
  const flow = useReactFlow();
  const [graph, setGraph] = useState<WfGraph>(workflow.graph);
  const [meta, setMeta] = useState({ name: workflow.name, description: workflow.description, trigger: workflow.trigger, inputs: workflow.inputs });
  const [enabled, setEnabled] = useState(workflow.enabled);
  const [issues, setIssues] = useState(workflow.issues ?? []);
  const [warnings, setWarnings] = useState(workflow.warnings ?? []);
  const [selected, setSelected] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [runsOpen, setRunsOpen] = useState(Boolean(initialRun));
  const [activeRun, setActiveRun] = useState<string | null>(initialRun);
  const [runDialog, setRunDialog] = useState(false);
  const [nextRunAt, setNextRunAt] = useState(workflow.nextRunAt);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatSeed, setChatSeed] = useState<string | null>(null);
  // From a failure message in the inbox (?run=…&ask=1): open the assistant with that failure ready to send.
  useEffect(() => {
    if (!initialAsk || !initialRun) return;
    let live = true;
    api<RunDetail>(`/runs/${initialRun}`).then((run) => { if (live && run.status === 'failed') { setChatSeed(failureQuestion(run, run.graph ?? workflow.graph)); setChatOpen(true); } }).catch(() => {});
    return () => { live = false; };
  }, [initialAsk, initialRun]); // eslint-disable-line react-hooks/exhaustive-deps
  // On phones the inspector is a bottom sheet that opens only when asked for.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [view, setViewState] = useState<'steps' | 'canvas'>('steps');
  const [incomingUpdate, setIncomingUpdate] = useState<Workflow | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ graph, meta, enabled });
  latest.current = { graph, meta, enabled };
  const editVersion = useRef(0);
  const savedVersion = useRef(0);
  const saveEpoch = useRef(0);
  const serverRevision = useRef(workflow.revision);
  const pendingSaves = useRef(0);
  const saveQueue = useRef(createSaveQueue());
  const incomingRef = useRef<Workflow | null>(null);
  const draftKey = `sunos.workflowDraft.${workflow.id}`;
  const draftOwner = useId();
  const mounted = useRef(true);
  const removeOwnDraft = useCallback(() => {
    try {
      const cached = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null');
      if (cached?.owner === draftOwner) sessionStorage.removeItem(draftKey);
    } catch { /* Storage may be unavailable. */ }
  }, [draftKey, draftOwner]);
  const cacheDraft = useCallback((claim = false) => {
    if (!mounted.current || editVersion.current === savedVersion.current) return;
    try {
      const cached = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null');
      // A previous editor's late response must not replace a newly restored draft.
      if (!claim && cached?.owner && cached.owner !== draftOwner) return;
      sessionStorage.setItem(draftKey, JSON.stringify({ ...latest.current, owner: draftOwner, baseRevision: serverRevision.current ?? workflow.updatedAt }));
    } catch { /* Saving to the server is still attempted. */ }
  }, [draftKey, draftOwner, workflow.updatedAt]);
  const holdIncoming = useCallback((fresh: Workflow) => {
    clearTimeout(saveTimer.current);
    saveEpoch.current++;
    incomingRef.current = fresh;
    setIncomingUpdate(fresh);
    cacheDraft();
  }, [cacheDraft]);

  useEffect(() => { try { const v = localStorage.getItem('sunos.wfView'); if (v === 'canvas') setViewState('canvas'); } catch {} }, []);
  const setView = (v: 'steps' | 'canvas') => { setViewState(v); try { localStorage.setItem('sunos.wfView', v); } catch {} };

  const { data: run } = useApi<RunDetail>(activeRun ? `/runs/${activeRun}` : null, { keepPreviousData: false, refreshInterval: (d) => (d && (d.status === 'running' || d.status === 'queued') ? 1000 : 0) });
  const steps = useMemo(() => new Map((run?.steps ?? []).map((s) => [s.nodeId, s])), [run]);
  const issueMap = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const i of [...issues, ...warnings]) if (i.nodeId) m.set(i.nodeId, [...(m.get(i.nodeId) ?? []), i.message]);
    return m;
  }, [issues, warnings]);
  const generalIssues = issues.filter((i) => !i.nodeId);

  const save = useCallback((opts: { enabled?: boolean } = {}) => {
    clearTimeout(saveTimer.current);
    if (incomingRef.current) return Promise.resolve(null);
    const snapshot = structuredClone(latest.current);
    const version = editVersion.current;
    const epoch = saveEpoch.current;
    pendingSaves.current++;
    setSaving(true);
    cacheDraft();
    return saveQueue.current.run(async () => {
      try {
        if (epoch !== saveEpoch.current || incomingRef.current) return null;
        const result = await api<Workflow & { autoDisabled?: boolean }>(`/workflows/${workflow.id}`, { method: 'PUT', body: { ...snapshot.meta, icon: workflow.icon, graph: snapshot.graph, enabled: opts.enabled ?? snapshot.enabled, expectedRevision: serverRevision.current } });
        if (epoch !== saveEpoch.current) return result;
        serverRevision.current = result.revision;
        savedVersion.current = version;
        if (version === editVersion.current) {
          setIssues(result.issues ?? []);
          setWarnings(result.warnings ?? []);
          setEnabled(result.enabled);
          setNextRunAt(result.nextRunAt);
          setDirty(false);
          removeOwnDraft();
        } else cacheDraft();
        if (result.autoDisabled) ui.toast(opts.enabled ? `还不能自动运行：${result.issues?.[0]?.message ?? '请先处理提示的问题'}` : '流程有需要处理的问题，自动运行已暂停', 'error');
        void invalidate('/workflows', '/dashboard');
        return result;
      } catch (e) {
        if (epoch !== saveEpoch.current) return null;
        if (e instanceof ApiError && e.code === 'WORKFLOW_CONFLICT') {
          try { holdIncoming(await api<Workflow>(`/workflows/${workflow.id}`)); } catch (readError) { ui.error(readError); }
        } else ui.error(e);
        return null;
      } finally {
        pendingSaves.current--;
        setSaving(pendingSaves.current > 0);
      }
    });
  }, [workflow.id, workflow.icon, cacheDraft, removeOwnDraft, holdIncoming, ui]);
  const saveRef = useRef(save);
  saveRef.current = save;
  const cacheRef = useRef(cacheDraft);
  cacheRef.current = cacheDraft;

  const touch = () => {
    editVersion.current++;
    setDirty(true);
    clearTimeout(saveTimer.current);
    if (!incomingRef.current) saveTimer.current = setTimeout(() => void saveRef.current(), 1000);
  };
  useEffect(() => { cacheDraft(); }, [graph, meta, enabled, cacheDraft]);
  const restoredDraft = useRef(false);
  useEffect(() => {
    if (restoredDraft.current) return;
    restoredDraft.current = true;
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null');
      if (!draft || !Array.isArray(draft.graph?.nodes) || !Array.isArray(draft.graph?.edges) || typeof draft.meta?.name !== 'string' || typeof draft.meta?.description !== 'string' || !['manual', 'schedule'].includes(draft.meta?.trigger?.type) || !Array.isArray(draft.meta?.inputs) || typeof draft.enabled !== 'boolean') return;
      if (typeof draft.baseRevision === 'string') serverRevision.current = draft.baseRevision;
      latest.current = { graph: draft.graph, meta: draft.meta, enabled: draft.enabled };
      setGraph(draft.graph); setMeta(draft.meta); setEnabled(draft.enabled);
      editVersion.current++;
      setDirty(true);
      cacheDraft(true);
      if (draft.baseRevision !== (workflow.revision ?? workflow.updatedAt)) holdIncoming(workflow);
      else saveTimer.current = setTimeout(() => void saveRef.current(), 1000);
    } catch { /* An unavailable or invalid cache must not block the editor. */ }
  }, [draftKey, workflow, cacheDraft, holdIncoming]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      clearTimeout(saveTimer.current);
      cacheRef.current();
      if (editVersion.current !== savedVersion.current && !incomingRef.current) void saveRef.current();
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); void save(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  /** Inserts a step after `afterId` (and its branch), moving that step's followers behind the new one. */
  const addStep = (type: string, afterId?: string | null, branch?: 'true' | 'false') => {
    const spec = catalog.find((c) => c.type === type)!;
    setGraph((g) => {
      const after = g.nodes.find((n) => n.id === (afterId ?? selected)) ?? [...g.nodes].sort((a, b) => b.position.x - a.position.x)[0];
      const id = uniqueId(type, g);
      const config = Object.fromEntries(spec.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));
      const position = after ? { x: after.position.x + 300, y: after.position.y + (branch === 'false' ? 170 : 0) } : flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
      const node: WfNode = { id, type, name: spec.label, position, config };
      if (!after) return { nodes: [...g.nodes, node], edges: g.edges };
      const afterSpec = catalog.find((c) => c.type === after.type);
      const handle = afterSpec?.branches ? branch ?? 'true' : null;
      const moving = g.edges.filter((e) => e.source === after.id && (e.sourceHandle ?? null) === handle);
      const edges: WfEdge[] = [
        ...g.edges.filter((e) => !moving.includes(e)),
        { id: `e${Date.now().toString(36)}`, source: after.id, target: id, sourceHandle: handle },
        ...moving.map((e) => ({ ...e, id: `${e.id}_${id}`, source: id, sourceHandle: null })),
      ];
      // Push downstream steps right so the canvas stays readable.
      const downstream = new Set<string>();
      const visit = (n: string) => { for (const e of edges.filter((x) => x.source === n)) if (!downstream.has(e.target) && e.target !== id) { downstream.add(e.target); visit(e.target); } };
      visit(id);
      return { nodes: [...g.nodes.map((n) => (downstream.has(n.id) ? { ...n, position: { ...n.position, x: n.position.x + 300 } } : n)), node], edges };
    });
    setTimeout(() => setSelected(uniqueId(type, latest.current.graph) === type ? type : [...latest.current.graph.nodes].reverse().find((n) => n.type === type)?.id ?? null), 0);
    touch();
  };

  const updateNode = (n: WfNode) => { setGraph((g) => ({ ...g, nodes: g.nodes.map((x) => (x.id === n.id ? n : x)) })); touch(); };
  const deleteNode = (id: string) => {
    setGraph((g) => {
      const incoming = g.edges.filter((e) => e.target === id);
      const outgoing = g.edges.filter((e) => e.source === id);
      // Keep the chain connected when a middle step is removed.
      const bridge = incoming.length === 1 ? outgoing.map((o) => ({ id: `${incoming[0].id}_${o.id}`, source: incoming[0].source, target: o.target, sourceHandle: incoming[0].sourceHandle ?? null })) : [];
      return { nodes: g.nodes.filter((n) => n.id !== id), edges: [...g.edges.filter((e) => e.source !== id && e.target !== id), ...bridge] };
    });
    setSelected(null);
    touch();
  };

  const startRun = async (input: Record<string, string> = {}) => {
    if (!mounted.current || incomingRef.current) return false;
    // Edits made while a save is pending must also reach the server before running.
    while (editVersion.current !== savedVersion.current) {
      if (!(await save()) || !mounted.current || incomingRef.current) return false;
    }
    setActiveRun(null);
    try {
      const { runId } = await api<{ runId: string }>(`/workflows/${workflow.id}/run`, { body: { input } });
      setActiveRun(runId);
      setRunsOpen(true);
      void invalidate(`/workflows/${workflow.id}/runs`);
      return true;
    } catch (e) { ui.error(e); return false; }
  };
  const toggleEnabled = async (v: boolean) => {
    if (v && meta.trigger.type !== 'schedule') { ui.toast('先在「流程设置」里把运行方式改为「按时间自动」'); setSelected(null); return; }
    latest.current = { ...latest.current, enabled: v };
    setEnabled(v);
    editVersion.current++;
    setDirty(true);
    const result = await save({ enabled: v });
    if (v && result?.enabled) ui.toast(`已开启：${describeCron(meta.trigger.cron)}`, 'success');
  };
  const reload = async () => {
    clearTimeout(saveTimer.current);
    try {
      const fresh = await onReload();
      if (!fresh) return;
      if (editVersion.current !== savedVersion.current || pendingSaves.current) { holdIncoming(fresh); return; }
      applyFresh(fresh);
    } catch (error) { cacheRef.current(); ui.error(error); }
  };
  const applyFresh = (fresh: Workflow) => {
    saveEpoch.current++;
    serverRevision.current = fresh.revision;
    incomingRef.current = null;
    setIncomingUpdate(null);
    setGraph(fresh.graph);
    setMeta({ name: fresh.name, description: fresh.description, trigger: fresh.trigger, inputs: fresh.inputs });
    latest.current = { graph: fresh.graph, meta: { name: fresh.name, description: fresh.description, trigger: fresh.trigger, inputs: fresh.inputs }, enabled: fresh.enabled };
    setEnabled(fresh.enabled);
    setIssues(fresh.issues ?? []);
    setWarnings(fresh.warnings ?? []);
    setNextRunAt(fresh.nextRunAt);
    savedVersion.current = ++editVersion.current;
    setDirty(false);
    removeOwnDraft();
  };

  const wf: Wf = { graph, role: workflow.role, inputs: meta.inputs, trigger: meta.trigger };
  const selectedNode = graph.nodes.find((n) => n.id === selected);
  const selectedSpec = selectedNode && catalog.find((c) => c.type === selectedNode.type);
  const isScout = workflow.role === 'scout';

  return (
    <Ctx.Provider value={{ catalog, steps, issues: issueMap, wf }}>
      <div className="wf-page">
        {incomingUpdate && <div className="card card-pad row wrap gap-12" role="status">
          <span className="grow">流程有新版本，你的未保存草稿已保留。</span>
          <button className="btn btn-sm" onClick={() => applyFresh(incomingUpdate)}>放弃草稿，载入新版本</button>
          <button className="btn btn-primary btn-sm" onClick={() => {
            serverRevision.current = incomingUpdate.revision;
            saveEpoch.current++;
            incomingRef.current = null;
            setIncomingUpdate(null);
            void saveRef.current();
          }}>用当前草稿保存</button>
        </div>}
        <div className="toolbar">
          <Link href={isScout && workflow.mapId ? `/maps/${workflow.mapId}?tab=scouts` : '/workflows'} className="btn btn-ghost btn-icon btn-sm" aria-label="返回"><ArrowLeft /></Link>
          <span className={`kind-icon ${isScout ? 'tone-teal' : 'tone-accent'}`} style={{ width: 26, height: 26 }}>{isScout ? <Radar size={14} /> : <WfIcon name={workflow.icon} size={14} />}</span>
          <input className="map-title-input" value={meta.name} onChange={(e) => { setMeta({ ...meta, name: e.target.value }); touch(); }} aria-label="流程名称" />
          {isScout && workflow.mapId && <Link href={`/maps/${workflow.mapId}?tab=scouts`} className="badge badge-teal hide-mobile"><MapIcon />{workflow.mapTitle} 的斥候</Link>}
          <span className={`tiny faint wf-save${saving || dirty ? '' : ' hide-mobile'}`}>{saving ? '保存中…' : dirty ? '有未保存的修改' : '已保存'}</span>
          <div className="grow" />
          {meta.trigger.type === 'schedule' && (
            <label className="row gap-6 small wf-auto" title={enabled && nextRunAt ? `下次：${new Date(nextRunAt).toLocaleString('zh-CN')}` : ''}>
              <Switch checked={enabled} onChange={toggleEnabled} label="自动运行" />{enabled ? <span>自动运行{nextRunAt ? ` · ${timeAgo(nextRunAt)}` : ''}</span> : <span className="faint">自动运行已关闭</span>}
            </label>
          )}
          <button className={`btn btn-sm ${chatOpen ? 'btn-soft' : ''}`} aria-label="让 AI 修改" aria-pressed={chatOpen} onClick={() => setChatOpen(!chatOpen)}><Sparkles /><span className="hide-mobile">让 AI 修改</span></button>
          <button className={`btn btn-sm ${runsOpen ? 'btn-soft' : 'btn-ghost'}`} aria-label="运行记录" aria-pressed={runsOpen} onClick={() => setRunsOpen(!runsOpen)}><History /><span className="hide-mobile">运行记录</span></button>
          <button className="btn btn-primary btn-sm" onClick={() => (meta.inputs.length ? setRunDialog(true) : startRun())} disabled={issues.length > 0 && !dirty} title={issues.length ? '先处理提示的问题' : ''}><Play />运行</button>
          <Menu trigger={(p) => <button className="btn btn-ghost btn-icon btn-sm" {...p} aria-label="更多"><MoreHorizontal /></button>} items={[
            { label: '复制一份', icon: <Copy />, onSelect: async () => { const w = await api<Workflow>(`/workflows/${workflow.id}/duplicate`, { body: {} }); router.push(`/workflows/${w.id}`); } },
            { label: '删除', icon: <Trash2 />, danger: true, onSelect: async () => {
              if (!(await ui.confirm({ title: `删除「${meta.name}」？`, message: '删除会停止正在运行的流程并保留运行记录；已派发到外部服务的操作仍可能完成。', danger: true, confirmLabel: '删除' }))) return;
              await api(`/workflows/${workflow.id}`, { method: 'DELETE' }); await invalidate('/workflows', '/maps'); router.push(isScout && workflow.mapId ? `/maps/${workflow.mapId}?tab=scouts` : '/workflows');
            } },
          ]} />
        </div>
        <div className={`wf-body${selected || settingsOpen ? ' panel-open' : ''}`}>
          {(selected || settingsOpen) && <div className="sheet-backdrop" onClick={() => { setSelected(null); setSettingsOpen(false); }} />}
          <div className="wf-canvas-wrap">
            <div className="wf-subbar">
              <Segmented value={view} onChange={setView} options={[{ value: 'steps', label: '步骤', icon: <LayoutList /> }, { value: 'canvas', label: '画布', icon: <Network /> }]} />
              <AddStepMenu catalog={catalog} onAdd={(t) => addStep(t)}>{(p) => <button className="btn btn-sm" {...p}><Plus />添加步骤</button>}</AddStepMenu>
              <div className="grow" />
              {generalIssues.length > 0 && <span className="small" style={{ color: 'var(--amber)' }}><AlertTriangle size={13} style={{ display: 'inline', verticalAlign: -2 }} /> {generalIssues[0].message}</span>}
              <button className={`btn btn-sm ${!selected ? 'btn-soft' : 'btn-ghost'}`} onClick={() => { setSelected(null); setSettingsOpen(true); }}><Settings2 />流程设置{issues.length ? <span className="count" style={{ background: 'var(--amber)' }}>{issues.length}</span> : null}</button>
            </div>
            {view === 'steps'
              ? <StepsView wf={wf} catalog={catalog} selected={selected} onSelect={setSelected} onAdd={addStep} steps={steps} issues={issueMap} />
              : <Canvas graph={graph} setGraph={setGraph} selected={selected} onSelect={setSelected} touch={touch} />}
            {runsOpen && <RunsPanel workflowId={workflow.id} graph={graph} catalog={catalog} activeRun={activeRun} onSelectRun={setActiveRun} onAsk={(text) => { setChatSeed(text); setChatOpen(true); }} />}
          </div>
          {selectedNode && selectedSpec
            ? <NodeInspector key={selectedNode.id} node={selectedNode} spec={selectedSpec} wf={{ graph, role: workflow.role, inputs: meta.inputs, mapId: workflow.mapId }} catalog={catalog} issues={issueMap.get(selectedNode.id) ?? []}
              onChange={updateNode} onDelete={() => deleteNode(selectedNode.id)} onClose={() => setSelected(null)}
              onTest={async () => {
                if (dirty) await save();
                try { return await api(`/workflows/${workflow.id}/test-node`, { body: { graph, nodeId: selectedNode.id, input: Object.fromEntries(meta.inputs.map((i) => [i.key, i.default ?? ''])) } }); }
                catch (e) { return { ok: false, error: (e as Error).message, durationMs: 0 }; }
              }} />
            : <WorkflowSettings workflow={workflow} graph={graph} {...meta} issues={issues} onClose={() => setSettingsOpen(false)} onChange={(patch) => { setMeta({ ...meta, ...patch }); touch(); }} />}
        </div>
      </div>
      <RunDialog open={runDialog} inputs={meta.inputs} onClose={() => setRunDialog(false)} onRun={startRun} />
      <ChatPanel open={chatOpen} seed={chatSeed} onClose={() => setChatOpen(false)} title={`${isScout ? '斥候' : '流程'}「${meta.name}」`} context={{ workflowId: workflow.id, mapId: workflow.mapId }}
        onApplied={() => { void reload(); }}
        suggestions={isScout
          ? ['这个斥候每一步在做什么？', '让它研究得更深入一些，并只用中文资料', '改成每天早上 8 点运行', '在最后加一步：把要点整理成 5 条待办']
          : ['用大白话解释这个流程每一步在做什么', '运行失败了，帮我看看可能的原因', '在最后加一步：把结果也写进日记', '改成每个工作日早上 9 点运行']} />
    </Ctx.Provider>
  );
}

export function WorkflowEditor(props: { workflow: Workflow; catalog: NodeTypeSpec[]; initialRun: string | null; initialAsk?: boolean; onReload: () => Promise<Workflow | undefined> }) {
  return <ReactFlowProvider><Editor {...props} /></ReactFlowProvider>;
}
