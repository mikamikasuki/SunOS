import type { NodeTypeSpec, OutputField, WfGraph, WfNode, Workflow } from '@/lib/types';

export interface DataOption { token: string; label: string; kind: string }
export interface DataGroup { id: string; title: string; icon: string; options: DataOption[] }

const scoutOnly = new Set(['map.title', 'map.outline', 'focus.title', 'focus.outline', 'mission']);

/** Outputs a step really produces, including the fields of a structured AI result. */
export function outputsOf(node: WfNode, spec: NodeTypeSpec | undefined, role: Workflow['role']): DataOption[] {
  if (!spec) return [];
  const base = spec.outputs
    .filter((o) => spec.type !== 'trigger' || role === 'scout' || !scoutOnly.has(o.key))
    .filter((o) => !(o.key === 'data' && node.config.output === 'json' && Array.isArray(node.config.fields) && node.config.fields.length))
    .filter((o) => !(o.key === 'data' && node.config.output !== 'json' && ['llm', 'research', 'foreach'].includes(spec.type)))
    .map((o) => ({ token: `{{${node.id}.${o.key}}}`, label: o.label, kind: o.kind }));
  const fields: OutputField[] = node.config.output === 'json' && Array.isArray(node.config.fields) ? node.config.fields : [];
  return [...base, ...fields.filter((f) => f?.name).map((f) => ({ token: `{{${node.id}.data.${f.name}}}`, label: f.label || f.name, kind: f.type === 'list' || f.type === 'objects' ? 'list' : f.type === 'number' ? 'number' : 'text' }))];
}

export function upstreamOf(graph: WfGraph, nodeId: string) {
  const seen = new Set<string>();
  const visit = (id: string) => { for (const e of graph.edges.filter((x) => x.target === id)) if (!seen.has(e.source)) { seen.add(e.source); visit(e.source); } };
  visit(nodeId);
  return graph.nodes.filter((n) => seen.has(n.id));
}

/** Everything a step may insert: earlier steps, run inputs and (inside 逐项处理) the current item. */
export function dataGroups(workflow: { graph: WfGraph; role: Workflow['role']; inputs: Workflow['inputs'] }, nodeId: string, catalog: NodeTypeSpec[]): DataGroup[] {
  const groups: DataGroup[] = [];
  const node = workflow.graph.nodes.find((n) => n.id === nodeId);
  if (node?.type === 'foreach') groups.push({ id: 'item', title: '当前这一项', icon: 'repeat', options: [{ token: '{{item}}', label: '当前项', kind: 'text' }, { token: '{{item.title}}', label: '当前项的标题', kind: 'text' }, { token: '{{index}}', label: '第几项', kind: 'number' }] });
  if (workflow.inputs.length) groups.push({ id: 'input', title: '运行时填写的内容', icon: 'play', options: workflow.inputs.map((i) => ({ token: `{{input.${i.key}}}`, label: i.label, kind: 'text' })) });
  const order = new Map(workflow.graph.nodes.map((n, i) => [n.id, i]));
  for (const up of upstreamOf(workflow.graph, nodeId).sort((a, b) => (order.get(a.id)! - order.get(b.id)!))) {
    const spec = catalog.find((c) => c.type === up.type);
    const options = outputsOf(up, spec, workflow.role);
    if (options.length) groups.push({ id: up.id, title: up.name, icon: spec?.icon ?? 'workflow', options });
  }
  return groups;
}

const filterNames: Record<string, string> = { links: '链接列表', json: '原始数据', length: '数量', first: '第一项', last: '最后一项', lines: '按行拆分', upper: '大写', lower: '小写' };

/** Human label for a `{{…}}` token anywhere in the workflow. */
export function tokenLabel(token: string, workflow: { graph: WfGraph; role: Workflow['role']; inputs: Workflow['inputs'] }, catalog: NodeTypeSpec[]): { label: string; missing: boolean } {
  const body = token.replace(/^\{\{\s*|\s*\}\}$/g, '');
  const [path, ...filters] = body.split('|').map((s) => s.trim());
  const suffix = filters.map((f) => filterNames[f.split(':')[0]] ?? (f.startsWith('join') ? '合并' : f.startsWith('default') ? '' : f)).filter(Boolean).map((f) => ` · ${f}`).join('');
  const [head, ...rest] = path.split('.');
  if (head === 'input') return { label: `${workflow.inputs.find((i) => i.key === rest[0])?.label ?? rest[0]}${suffix}`, missing: !workflow.inputs.some((i) => i.key === rest[0]) };
  if (head === 'item') return { label: `当前项${rest.length ? ` · ${rest.join('.')}` : ''}${suffix}`, missing: false };
  if (head === 'index') return { label: '第几项', missing: false };
  const node = workflow.graph.nodes.find((n) => n.id === head);
  if (!node) return { label: `已删除的步骤${suffix}`, missing: true };
  const spec = catalog.find((c) => c.type === node.type);
  const key = rest.join('.');
  const option = outputsOf(node, spec, workflow.role).find((o) => o.token === `{{${node.id}.${key}}}`);
  return { label: `${node.name} · ${option?.label ?? (key || '全部结果')}${suffix}`, missing: false };
}
