'use client';
import { useCallback } from 'react';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import type { MapDetail, MapKind, MapNode, NodeStatus } from '@/lib/types';

export const nodeKindLabels: Record<string, string> = {
  vision: '愿景', area: '领域', goal: '目标', milestone: '里程碑', action: '行动', habit: '习惯',
  topic: '主题', module: '模块', concept: '知识点', project: '实践项目', idea: '想法',
  asset: '标的', portfolio: '组合', section: '分析板块', thesis: '论点', bull: '看多', bear: '看空', evidence: '证据', risk: '风险', catalyst: '催化剂', valuation: '估值', position: '仓位',
};
export const kindsByMap: Record<MapKind, string[]> = {
  life: ['area', 'goal', 'milestone', 'action', 'habit'],
  knowledge: ['module', 'concept', 'project'],
  mind: ['idea'],
  invest: ['section', 'thesis', 'bull', 'bear', 'evidence', 'risk', 'catalyst', 'valuation', 'position'],
};
export const nodeKindTone: Record<string, string> = {
  vision: 'accent', area: 'amber', goal: 'red', milestone: 'purple', action: 'blue', habit: 'teal',
  topic: 'accent', module: 'purple', concept: 'blue', project: 'green', idea: 'purple',
  asset: 'accent', portfolio: 'accent', section: 'blue', thesis: 'purple', bull: 'green', bear: 'red', evidence: 'teal', risk: 'amber', catalyst: 'pink', valuation: 'blue', position: 'teal',
};
export const statusLabels: Record<NodeStatus, string> = { todo: '未开始', doing: '进行中', done: '已完成', skipped: '跳过' };
export const statusOrder: NodeStatus[] = ['todo', 'doing', 'done', 'skipped'];

export function childrenIndex(nodes: MapNode[]) {
  const map = new Map<string | null, MapNode[]>();
  for (const n of nodes) map.set(n.parentId, [...(map.get(n.parentId) ?? []), n]);
  for (const list of map.values()) list.sort((a, b) => a.position - b.position);
  return map;
}

export function useMapData(id: string) {
  const ui = useUi();
  const query = useApi<MapDetail>(`/maps/${id}`);
  const { data, mutate } = query;

  const patchNode = useCallback(async (nodeId: string, patch: Partial<MapNode> & { parentId?: string; position?: number }) => {
    if (data) {
      // Optimistic: field edits show instantly; structural moves wait for the server.
      const structural = 'parentId' in patch || 'position' in patch;
      if (!structural) mutate({ ...data, nodes: data.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)) }, false);
    }
    try {
      await api(`/maps/${id}/nodes/${nodeId}`, { method: 'PATCH', body: patch });
      await mutate();
      if ('status' in patch) void invalidate('/tasks', '/dashboard', '/maps');
    } catch (e) { ui.error(e); await mutate(); }
  }, [data, id, mutate, ui]);

  const addNode = useCallback(async (parentId: string, title = '新节点', position?: number, kind?: string) => {
    try {
      const node = await api<MapNode>(`/maps/${id}/nodes`, { body: { parentId, title, position, kind } });
      await mutate();
      return node;
    } catch (e) { ui.error(e); return null; }
  }, [id, mutate, ui]);

  const deleteNode = useCallback(async (node: MapNode, confirm = true) => {
    const hasChildren = data?.nodes.some((n) => n.parentId === node.id);
    if (confirm && hasChildren && !(await ui.confirm({ title: `删除「${node.title}」及其所有子节点？`, danger: true, confirmLabel: '删除' }))) return false;
    try { await api(`/maps/${id}/nodes/${node.id}`, { method: 'DELETE' }); await mutate(); return true; } catch (e) { ui.error(e); return false; }
  }, [data, id, mutate, ui]);

  const patchMap = useCallback(async (patch: Record<string, unknown>) => {
    try { const next = await api<MapDetail>(`/maps/${id}`, { method: 'PATCH', body: patch }); await mutate(next, false); void invalidate('/maps'); return true; } catch (e) { ui.error(e); return false; }
  }, [id, mutate, ui]);

  return { ...query, patchNode, addNode, deleteNode, patchMap };
}

export type MapApi = ReturnType<typeof useMapData>;
