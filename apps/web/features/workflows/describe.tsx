import type { ReactNode } from 'react';
import { describeCron } from '@/lib/format';
import type { NodeTypeSpec, WfGraph, WfNode, Workflow } from '@/lib/types';
import { tokenLabel } from './data-sources';

type Wf = { graph: WfGraph; role: Workflow['role']; inputs: Workflow['inputs']; trigger: Workflow['trigger'] };

/** The host a fixed address really goes to; a shortened address alone can look like another site. Templates have none. */
function hostOf(url: unknown) {
  if (typeof url !== 'string' || url.includes('{{')) return '';
  try { const u = new URL(url.trim()); return `${u.username || u.password ? '⚠️ 含账号信息 · ' : ''}${u.host}`; } catch { return ''; }
}

/** Template text shortened for a card, with references shown as pills. */
export function Preview({ text, wf, catalog, max = 90 }: { text: unknown; wf: Wf; catalog: NodeTypeSpec[]; max?: number }) {
  if (typeof text !== 'string' || !text.trim()) return <span className="faint">（未填写）</span>;
  const parts = text.replace(/\s+/g, ' ').split(/(\{\{[^}]+\}\})/g).filter(Boolean);
  let budget = max;
  const out: ReactNode[] = [];
  for (const [i, part] of parts.entries()) {
    if (budget <= 0) { out.push('…'); break; }
    if (/^\{\{/.test(part)) {
      const { label, missing } = tokenLabel(part, wf, catalog);
      out.push(<span key={i} className={`pill sm${missing ? ' missing' : ''}`}>{label}</span>);
      budget -= 8;
    } else {
      out.push(part.length > budget ? `${part.slice(0, budget)}…` : part);
      budget -= part.length;
    }
  }
  return <>{out}</>;
}

const option = (spec: NodeTypeSpec | undefined, key: string, value: unknown) => spec?.fields.find((f) => f.key === key)?.options?.find((o) => o.value === (value ?? spec?.fields.find((f) => f.key === key)?.default))?.label;

/** One plain sentence saying what a step does, as on a Zapier or Shortcuts card. */
export function describeStep(node: WfNode, spec: NodeTypeSpec | undefined, wf: Wf, catalog: NodeTypeSpec[]): ReactNode {
  const c = node.config;
  const p = (text: unknown, max?: number) => <Preview text={text} wf={wf} catalog={catalog} max={max} />;
  const fieldsNote = c.output === 'json' && Array.isArray(c.fields) && c.fields.length ? <> → 整理为 {c.fields.map((f: { name: string; label?: string }) => f.label || f.name).join('、')}</> : null;
  switch (node.type) {
    case 'trigger': {
      const when = wf.trigger.type === 'schedule' ? `${describeCron(wf.trigger.cron)}自动运行` : '点击「运行」时开始';
      return <>{when}{wf.inputs.length ? `，先填写：${wf.inputs.map((i) => i.label).join('、')}` : ''}</>;
    }
    case 'llm': return <>让 AI {p(c.prompt, 70)}{fieldsNote}</>;
    case 'research': return <>上网研究（{option(spec, 'depth', c.depth)}）：{p(c.question, 70)}{fieldsNote}</>;
    case 'verify': return <>逐条追问 {p(c.text, 40)} 里的关键说法：出处、时间、利益和反面证据</>;
    case 'foreach': return <>对 {p(c.list, 20)} 中的每一项：{p(c.prompt, 50)}</>;
    case 'data': return <>读取{option(spec, 'source', c.source)}{['journal', 'tasks_completed'].includes(c.source) ? `（最近 ${c.days ?? 7} 天）` : ''}</>;
    case 'http': return <>打开网页 {p(c.url, 60)}</>;
    case 'rss': return <>读取订阅 {p(c.url, 60)}</>;
    case 'condition': return <>如果 {p(c.left, 30)} {option(spec, 'operator', c.operator)}{c.right !== undefined && c.right !== '' && ['contains', 'equals', 'gt', 'lt', 'matches'].includes(c.operator) ? ` ${c.right}` : ''}</>;
    case 'ask_user': { const n = String(c.questions ?? '').split('\n').filter((l) => l.trim()).length; return <>停下来问你{n ? ` ${n} 个问题` : ''}，回答后继续</>; }
    case 'approve': return <>停下来等你确认：{p(c.content, 50)}</>;
    case 'text': return <>组合文字：{p(c.template, 70)}</>;
    case 'code': return <>运行一段 JavaScript 代码</>;
    case 'inbox': return <>发到收件箱：{p(c.title, 50)}</>;
    case 'journal': return <>写入日记（{c.kind === 'note' ? '笔记' : '复盘'}）：{p(c.title, 50)}</>;
    case 'tasks': return <>把 {p(c.items, 30)} 变成待办{c.dueInDays !== undefined && c.dueInDays !== null && c.dueInDays !== '' ? `，${c.dueInDays} 天后到期` : ''}</>;
    case 'map_nodes': return <>把 {p(c.items, 30)} 添加到{wf.role === 'scout' && !c.mapId ? '这张' : ''}地图{c.group ? `的「${c.group}」分组` : ''}</>;
    case 'map_update': return (c.mode ?? 'note') === 'note' ? <>把 {p(c.content, 40)} 写进{c.nodeId ? '节点' : wf.role === 'scout' ? '关注节点的' : '节点'}笔记</> : <>按标题补充节点：{p(c.items, 40)}</>;
    case 'webhook': return <>发送到外部服务{hostOf(c.url) ? <> <strong>{hostOf(c.url)}</strong></> : ''} {p(c.url, 40)}</>;
    default: return spec?.description ?? '';
  }
}
