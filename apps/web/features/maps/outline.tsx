'use client';
import { ArrowDown, ArrowUp, CalendarClock, Check, ChevronRight, CornerDownRight, IndentDecrease, IndentIncrease, PanelRightOpen, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CheckButton } from '@/components/ui/misc';
import { isOverdue, relativeDay } from '@/lib/format';
import type { MapDetail, MapNode } from '@/lib/types';
import { childrenIndex, nodeKindLabels, nodeKindTone, type MapApi } from './use-map';

interface Row { node: MapNode; depth: number; childCount: number }

function OutlineRow({ row, api, focused, onFocusRow, onKey, selected, onOpen, hideDone }: {
  row: Row; api: MapApi; focused: boolean; onFocusRow: (id: string) => void; onKey: (e: React.KeyboardEvent<HTMLInputElement>, row: Row, value: string) => void;
  selected: boolean; onOpen: (id: string) => void; hideDone: boolean;
}) {
  const { node, depth, childCount } = row;
  const [value, setValue] = useState(node.title);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { setValue(node.title); }, [node.title]);
  useEffect(() => { if (focused && document.activeElement !== input.current) input.current?.focus(); }, [focused]);
  const commit = () => { const v = value.trim(); if (v && v !== node.title) void api.patchNode(node.id, { title: v }); else if (!v) setValue(node.title); };
  if (hideDone && node.status === 'done' && node.parentId) return null;
  return (
    <div className={`orow${selected ? ' selected' : ''}${node.parentId ? '' : ' root'}`} style={{ '--depth': depth } as CSSProperties}>
      <button className={`orow-caret${childCount ? '' : ' leaf'}`} onClick={() => childCount && api.patchNode(node.id, { collapsed: !node.collapsed })} tabIndex={-1} aria-label={node.collapsed ? '展开' : '折叠'}>
        {childCount ? <ChevronRight size={14} style={{ transform: node.collapsed ? undefined : 'rotate(90deg)' }} /> : <span className="bullet" />}
      </button>
      {node.parentId && <CheckButton checked={node.status === 'done'} onChange={(v) => api.patchNode(node.id, { status: v ? 'done' : 'todo' })} />}
      <input ref={input} className={`orow-input${node.status === 'done' ? ' done-text' : ''}${node.status === 'skipped' ? ' faint' : ''}`} value={value}
        onChange={(e) => setValue(e.target.value)} onFocus={() => onFocusRow(node.id)} onBlur={commit}
        onKeyDown={(e) => { if (!e.nativeEvent.isComposing) onKey(e, row, value); }} />
      <div className="orow-meta">
        {node.status === 'doing' && <span className="badge badge-blue">进行中</span>}
        {node.dueDate && node.status !== 'done' && <span className={`badge${isOverdue(node.dueDate) ? ' badge-red' : ''}`}><CalendarClock />{relativeDay(node.dueDate)}</span>}
        <span className={`badge tone-${nodeKindTone[node.kind] ?? 'accent'}`}>{nodeKindLabels[node.kind] ?? node.kind}</span>
        {node.collapsed && childCount > 0 && <span className="tiny faint">{childCount} 项</span>}
        <button className="btn btn-ghost btn-icon btn-sm orow-open" tabIndex={-1} onClick={() => onOpen(node.id)} title="打开详情"><PanelRightOpen /></button>
      </div>
    </div>
  );
}

/** Workflowy / Logseq style keyboard-first outliner over the same tree as the canvas. */
export function Outline({ detail, api, selected, onSelect, hideDone }: { detail: MapDetail; api: MapApi; selected: string | null; onSelect: (id: string | null) => void; hideDone: boolean }) {
  const [focusId, setFocusId] = useState<string | null>(null);
  const index = useMemo(() => childrenIndex(detail.nodes), [detail.nodes]);
  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const n of index.get(parent) ?? []) {
        if (hideDone && n.status === 'done' && n.parentId) continue;
        out.push({ node: n, depth, childCount: index.get(n.id)?.length ?? 0 });
        if (!n.collapsed) walk(n.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [index, hideDone]);

  const onKey = async (e: React.KeyboardEvent<HTMLInputElement>, row: Row, value: string) => {
    const { node } = row;
    const i = rows.findIndex((r) => r.node.id === node.id);
    const siblings = index.get(node.parentId) ?? [];
    const si = siblings.findIndex((s) => s.id === node.id);
    if (value.trim() && value.trim() !== node.title && ['Enter', 'Tab'].includes(e.key)) await api.patchNode(node.id, { title: value.trim() });
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (node.parentId) void api.patchNode(node.id, { status: node.status === 'done' ? 'todo' : 'done' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const parent = node.parentId && (node.collapsed || !row.childCount) ? node.parentId : node.id;
      const position = parent === node.id ? 0 : node.position + 1;
      const created = await api.addNode(parent, '新节点', position);
      if (created) setFocusId(created.id);
    } else if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const prev = siblings[si - 1];
      if (prev && node.parentId) { await api.patchNode(node.id, { parentId: prev.id }); if (prev.collapsed) await api.patchNode(prev.id, { collapsed: false }); setFocusId(node.id); }
    } else if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      const parent = detail.nodes.find((n) => n.id === node.parentId);
      if (parent?.parentId) { await api.patchNode(node.id, { parentId: parent.parentId, position: parent.position + 1 }); setFocusId(node.id); }
    } else if (e.key === 'Backspace' && !value && node.parentId && !row.childCount) {
      e.preventDefault();
      const prev = rows[i - 1];
      if (await api.deleteNode(node, false)) setFocusId(prev?.node.id ?? null);
    } else if (e.key === 'ArrowUp' && e.altKey && si > 0) {
      e.preventDefault(); await api.patchNode(node.id, { position: si - 1 }); setFocusId(node.id);
    } else if (e.key === 'ArrowDown' && e.altKey && si < siblings.length - 1) {
      e.preventDefault(); await api.patchNode(node.id, { position: si + 1 }); setFocusId(node.id);
    } else if (e.key === 'ArrowUp' && rows[i - 1]) { e.preventDefault(); setFocusId(rows[i - 1].node.id); }
    else if (e.key === 'ArrowDown' && rows[i + 1]) { e.preventDefault(); setFocusId(rows[i + 1].node.id); }
  };

  // Everything the keyboard does here, for a phone: its keyboard has no Tab or Alt keys.
  const focusRow = rows.find((r) => r.node.id === focusId);
  const act = async (action: 'child' | 'sibling' | 'indent' | 'outdent' | 'up' | 'down' | 'done' | 'delete') => {
    if (!focusRow) return;
    const { node } = focusRow;
    const siblings = index.get(node.parentId) ?? [];
    const si = siblings.findIndex((s) => s.id === node.id);
    if (action === 'child') {
      if (node.collapsed) await api.patchNode(node.id, { collapsed: false });
      const created = await api.addNode(node.id, '新节点', 0);
      if (created) setFocusId(created.id);
    } else if (action === 'sibling' && node.parentId) {
      const created = await api.addNode(node.parentId, '新节点', node.position + 1);
      if (created) setFocusId(created.id);
    } else if (action === 'indent' && siblings[si - 1] && node.parentId) {
      const prev = siblings[si - 1];
      await api.patchNode(node.id, { parentId: prev.id });
      if (prev.collapsed) await api.patchNode(prev.id, { collapsed: false });
    } else if (action === 'outdent') {
      const parent = detail.nodes.find((n) => n.id === node.parentId);
      if (parent?.parentId) await api.patchNode(node.id, { parentId: parent.parentId, position: parent.position + 1 });
    } else if (action === 'up' && si > 0) await api.patchNode(node.id, { position: si - 1 });
    else if (action === 'down' && si < siblings.length - 1) await api.patchNode(node.id, { position: si + 1 });
    else if (action === 'done' && node.parentId) await api.patchNode(node.id, { status: node.status === 'done' ? 'todo' : 'done' });
    else if (action === 'delete' && node.parentId) {
      const i = rows.findIndex((r) => r.node.id === node.id);
      if (await api.deleteNode(node)) setFocusId(rows[i - 1]?.node.id ?? null);
    }
  };
  const tools: { action: Parameters<typeof act>[0]; label: string; icon: React.ReactNode }[] = [
    { action: 'child', label: '加子项', icon: <CornerDownRight /> }, { action: 'sibling', label: '加同级', icon: <Plus /> },
    { action: 'outdent', label: '取消缩进', icon: <IndentDecrease /> }, { action: 'indent', label: '缩进', icon: <IndentIncrease /> },
    { action: 'up', label: '上移', icon: <ArrowUp /> }, { action: 'down', label: '下移', icon: <ArrowDown /> },
    { action: 'done', label: '完成', icon: <Check /> }, { action: 'delete', label: '删除', icon: <Trash2 /> },
  ];

  return (
    <div className="outline-wrap">
      {focusRow && (
        // preventDefault keeps the field focused, so the keyboard stays up between actions.
        <div className="outline-tools" role="toolbar" aria-label="编辑节点" onMouseDown={(e) => e.preventDefault()}>
          {tools.map((t) => <button key={t.action} className="btn btn-ghost btn-icon" aria-label={t.label} title={t.label} onClick={() => void act(t.action)}>{t.icon}</button>)}
        </div>
      )}
      <div className="outline">
        {rows.map((row) => (
          <OutlineRow key={row.node.id} row={row} api={api} focused={focusId === row.node.id} onFocusRow={(id) => setFocusId(id)} onKey={onKey}
            selected={selected === row.node.id} onOpen={(id) => onSelect(id)} hideDone={hideDone} />
        ))}
        <div className="outline-hint hide-mobile">
          <span className="kbd">Enter</span>新建 <span className="kbd">Tab</span>缩进 <span className="kbd">⇧Tab</span>取消缩进 <span className="kbd">⌥↑↓</span>移动 <span className="kbd">⌘Enter</span>完成 <span className="kbd">⌫</span>删除空行
        </div>
      </div>
    </div>
  );
}
