'use client';
import {
  Background, BackgroundVariant, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow,
  type Edge, type Node, type NodeProps,
} from '@xyflow/react';
import { CalendarClock, Check, ChevronLeft, ChevronRight, CircleDashed, Loader, Plus, SkipForward } from 'lucide-react';
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isOverdue, relativeDay } from '@/lib/format';
import type { MapDetail, MapNode, NodeStatus } from '@/lib/types';
import { childrenIndex, nodeKindLabels, nodeKindTone, statusOrder, type MapApi } from './use-map';

const NODE_W = 236;

interface CanvasCtx {
  selected: string | null;
  editing: string | null;
  select: (id: string | null) => void;
  setEditing: (id: string | null) => void;
  api: MapApi;
  childCount: (id: string) => number;
  highlight: Set<string>;
}
const Ctx = createContext<CanvasCtx | null>(null);

const statusIcon: Record<NodeStatus, React.ReactNode> = {
  todo: <CircleDashed size={14} />, doing: <Loader size={14} />, done: <Check size={14} strokeWidth={3} />, skipped: <SkipForward size={13} />,
};

function nodeHeight(n: MapNode, hasChildren: boolean) {
  const lines = Math.min(3, Math.ceil(n.title.length / 15));
  return (n.parentId ? 50 : 62) + lines * 19 + (hasChildren ? 14 : 0);
}

const MapNodeCard = memo(function MapNodeCard({ data }: NodeProps<Node<{ node: MapNode }>>) {
  const ctx = useContext(Ctx)!;
  const node = data.node;
  const children = ctx.childCount(node.id);
  const isRoot = !node.parentId;
  const progress = node.progress && node.progress.total > 1 ? node.progress : null;
  const [title, setTitle] = useState(node.title);
  const editing = ctx.editing === node.id;
  useEffect(() => { setTitle(node.title); }, [node.title, editing]);

  const commit = () => {
    ctx.setEditing(null);
    const value = title.trim();
    if (value && value !== node.title) void ctx.api.patchNode(node.id, { title: value });
  };
  const cycle = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = statusOrder[(statusOrder.indexOf(node.status) + 1) % 3];
    void ctx.api.patchNode(node.id, { status: next });
  };

  return (
    <div className={`mnode status-${node.status}${isRoot ? ' root' : ''}${ctx.selected === node.id ? ' selected' : ''}${ctx.highlight.size && !ctx.highlight.has(node.id) ? ' dim' : ''}`}
      style={{ width: NODE_W }} onDoubleClick={(e) => { e.stopPropagation(); ctx.setEditing(node.id); }}>
      <Handle type="target" position={Position.Left} className="mhandle" isConnectable={false} />
      <div className="mnode-top">
        <span className={`mnode-kind tone-${nodeKindTone[node.kind] ?? 'accent'}`}>{nodeKindLabels[node.kind] ?? node.kind}</span>
        {node.dueDate && node.status !== 'done' && (
          <span className={`mnode-due${isOverdue(node.dueDate) ? ' overdue' : ''}`}><CalendarClock size={11} />{relativeDay(node.dueDate)}</span>
        )}
        {node.data.review && node.data.review.due && <span className="mnode-due">复习 {relativeDay(node.data.review.due)}</span>}
        <button className="mnode-status nodrag" onClick={cycle} title="切换状态（空格）">{statusIcon[node.status]}</button>
      </div>
      {editing ? (
        <textarea className="mnode-input nodrag" autoFocus value={title} rows={2} onChange={(e) => setTitle(e.target.value)} onBlur={commit}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); commit(); }
            if (e.key === 'Escape') { setTitle(node.title); ctx.setEditing(null); }
          }} />
      ) : (
        <div className="mnode-title">{node.title}</div>
      )}
      {progress && (
        <div className="mnode-progress"><div className="progress"><span style={{ width: `${(progress.done / progress.total) * 100}%` }} /></div><span>{progress.done}/{progress.total}</span></div>
      )}
      <Handle type="source" position={Position.Right} className="mhandle" isConnectable={false} />
      {children > 0 && (
        <button className="mnode-collapse nodrag" onClick={(e) => { e.stopPropagation(); void ctx.api.patchNode(node.id, { collapsed: !node.collapsed }); }} title={node.collapsed ? '展开' : '折叠'}>
          {node.collapsed ? <><span>{children}</span><ChevronRight size={12} /></> : <ChevronLeft size={12} />}
        </button>
      )}
      <button className="mnode-add nodrag" title="添加子节点（Tab）" onClick={async (e) => {
        e.stopPropagation();
        const created = await ctx.api.addNode(node.id);
        if (created) { ctx.select(created.id); ctx.setEditing(created.id); }
      }}><Plus size={13} /></button>
    </div>
  );
});

const nodeTypes = { map: MapNodeCard };

const GAP_X = 72, GAP_Y = 14;

/** Deterministic left-to-right tidy tree: siblings keep their order, parents center on their children. */
function layout(detail: MapDetail) {
  const index = childrenIndex(detail.nodes);
  const heights = new Map<string, number>();
  const visible: MapNode[] = [];
  const kids = (n: MapNode) => (n.collapsed ? [] : index.get(n.id) ?? []);
  const span = (n: MapNode): number => {
    const own = nodeHeight(n, (index.get(n.id)?.length ?? 0) > 1);
    heights.set(n.id, own);
    const children = kids(n);
    const total = children.length ? children.reduce((sum, c) => sum + span(c), 0) + GAP_Y * (children.length - 1) : 0;
    const result = Math.max(own, total);
    spans.set(n.id, result);
    return result;
  };
  const spans = new Map<string, number>();
  const positions = new Map<string, { x: number; y: number }>();
  const place = (n: MapNode, depth: number, top: number) => {
    visible.push(n);
    const s = spans.get(n.id)!;
    const h = heights.get(n.id)!;
    positions.set(n.id, { x: depth * (NODE_W + GAP_X), y: top + s / 2 - h / 2 });
    const children = kids(n);
    const total = children.reduce((sum, c) => sum + spans.get(c.id)!, 0) + GAP_Y * Math.max(0, children.length - 1);
    let y = top + (s - total) / 2;
    for (const c of children) { place(c, depth + 1, y); y += spans.get(c.id)! + GAP_Y; }
  };
  let top = 0;
  for (const root of index.get(null) ?? []) { span(root); place(root, 0, top); top += spans.get(root.id)! + 60; }

  const nodes: Node<{ node: MapNode }>[] = visible.map((n) => ({
    id: n.id, type: 'map', position: positions.get(n.id)!, data: { node: n }, draggable: false, width: NODE_W, height: heights.get(n.id),
  }));
  const ids = new Set(visible.map((n) => n.id));
  const edges: Edge[] = visible.filter((n) => n.parentId && ids.has(n.parentId)).map((n) => ({
    id: `t-${n.id}`, source: n.parentId!, target: n.id, type: 'smoothstep', className: `tree-edge${n.status === 'done' ? ' done' : ''}`,
  }));
  for (const link of detail.links) {
    if (!ids.has(link.sourceId) || !ids.has(link.targetId)) continue;
    edges.push({
      id: `l-${link.id}`, source: link.sourceId, target: link.targetId, type: 'default', className: `link-edge link-${link.kind}`,
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 }, label: link.kind === 'prerequisite' ? '先修' : link.label || undefined,
    });
  }
  return { nodes, edges, index };
}

function Canvas({ detail, api, selected, onSelect, focusId, showLinks, highlight }: {
  detail: MapDetail; api: MapApi; selected: string | null; onSelect: (id: string | null) => void; focusId?: string | null; showLinks: boolean; highlight: Set<string>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const { nodes, edges, index } = useMemo(() => layout(detail), [detail]);
  const visibleEdges = useMemo(() => (showLinks ? edges : edges.filter((e) => !e.id.startsWith('l-'))), [edges, showLinks]);
  const flow = useReactFlow();
  const wrapper = useRef<HTMLDivElement>(null);
  const fitted = useRef(false);

  useEffect(() => {
    if (!fitted.current && nodes.length) {
      fitted.current = true;
      requestAnimationFrame(() => {
        flow.fitView({ padding: 0.15, maxZoom: 1, duration: 0 });
        // A huge tree would fit at an unreadable zoom; start at the root instead.
        if (flow.getZoom() < 0.55) {
          const root = nodes.find((n) => !n.data.node.parentId);
          if (root) flow.setViewport({ x: 80 - root.position.x * 0.7, y: (wrapper.current?.clientHeight ?? 600) / 2 - (root.position.y + 40) * 0.7, zoom: 0.7 });
        }
      });
    }
  }, [nodes.length, flow]);

  useEffect(() => {
    if (!focusId) return;
    const n = nodes.find((x) => x.id === focusId);
    if (n) flow.setCenter(n.position.x + NODE_W / 2, n.position.y + 40, { zoom: Math.max(flow.getZoom(), 0.9), duration: 400 });
  }, [focusId, nodes, flow]);

  // Keyboard model borrowed from XMind / markmap: Tab child, Enter sibling, arrows navigate.
  useEffect(() => {
    const el = wrapper.current;
    if (!el) return;
    const onKey = async (e: KeyboardEvent) => {
      if (editing || !selected) return;
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable]')) return;
      const node = detail.nodes.find((n) => n.id === selected);
      if (!node) return;
      const siblings = index.get(node.parentId) ?? [];
      const i = siblings.findIndex((s) => s.id === node.id);
      if (e.key === 'Tab') {
        e.preventDefault();
        const created = await api.addNode(node.id);
        if (created) { onSelect(created.id); setEditing(created.id); }
      } else if (e.key === 'Enter' && node.parentId) {
        e.preventDefault();
        const created = await api.addNode(node.parentId, '新节点', node.position + 1);
        if (created) { onSelect(created.id); setEditing(created.id); }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && node.parentId) {
        e.preventDefault();
        const next = siblings[i + 1] ?? siblings[i - 1] ?? detail.nodes.find((n) => n.id === node.parentId);
        if (await api.deleteNode(node)) onSelect(next?.id ?? null);
      } else if (e.key === 'F2') { e.preventDefault(); setEditing(node.id); }
      else if (e.key === ' ') { e.preventDefault(); void api.patchNode(node.id, { status: statusOrder[(statusOrder.indexOf(node.status) + 1) % 3] }); }
      else if (e.key === 'ArrowLeft' && node.parentId) { e.preventDefault(); onSelect(node.parentId); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); const c = index.get(node.id)?.[0]; if (c) { if (node.collapsed) void api.patchNode(node.id, { collapsed: false }); onSelect(c.id); } }
      else if (e.key === 'ArrowDown' && siblings[i + 1]) { e.preventDefault(); onSelect(siblings[i + 1].id); }
      else if (e.key === 'ArrowUp' && siblings[i - 1]) { e.preventDefault(); onSelect(siblings[i - 1].id); }
      else if (e.key === 'Escape') onSelect(null);
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, [editing, selected, detail.nodes, index, api, onSelect]);

  const ctx: CanvasCtx = { selected, editing, select: onSelect, setEditing, api, childCount: (id) => index.get(id)?.length ?? 0, highlight };

  return (
    <Ctx.Provider value={ctx}>
      <div className="map-canvas" ref={wrapper} tabIndex={0}>
        <ReactFlow nodes={nodes} edges={visibleEdges} nodeTypes={nodeTypes} onNodeClick={(_, n) => { onSelect(n.id); wrapper.current?.focus(); }}
          onPaneClick={() => onSelect(null)} minZoom={0.15} maxZoom={1.8} proOptions={{ hideAttribution: true }} nodesConnectable={false}
          panOnScroll selectionOnDrag={false} zoomOnDoubleClick={false} deleteKeyCode={null}>
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} />
          <Controls showInteractive={false} position="bottom-left" />
          <MiniMap pannable zoomable className="hide-mobile" nodeBorderRadius={6} nodeColor={(n) => {
            const node = (n.data as { node: MapNode }).node;
            if (!node.parentId) return '#5a5bd8';
            return node.status === 'done' ? '#3fbf7f' : node.status === 'doing' ? '#4a90e2' : '#c9c9d3';
          }} />
        </ReactFlow>
        <div className="canvas-hint hide-mobile"><span className="kbd">Tab</span>子节点<span className="kbd">Enter</span>同级<span className="kbd">空格</span>状态<span className="kbd">F2</span>重命名<span className="kbd">←→↑↓</span>移动</div>
      </div>
    </Ctx.Provider>
  );
}

export function MapCanvas(props: Parameters<typeof Canvas>[0]) {
  return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
}
