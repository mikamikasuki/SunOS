'use client';
import {
  BookOpen, Brain, CheckSquare, ExternalLink, GraduationCap, Link2, ListTree, NotebookPen, Plus, Sparkles, Target, Trash2, Wand2, X,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { workspaceFetch } from '@/lib/desktop-fetch';
import { ModelChip } from '@/components/model-picker';
import { Markdown, Segmented, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';
import { relativeDay } from '@/lib/format';
import type { KeyResult, MapDetail, MapNode, ModelRef, NodeStatus, Resource } from '@/lib/types';
import { QuizDialog } from './quiz';
import { kindsByMap, nodeKindLabels, statusLabels, type MapApi } from './use-map';

function AutoText({ value, onCommit, className, placeholder, rows = 1 }: { value: string; onCommit: (v: string) => void; className?: string; placeholder?: string; rows?: number }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  // Saved on blur, and also when the field goes away (panel closed with the keyboard, another node picked), which
  // fires no blur.
  const latest = useRef({ v, value, onCommit });
  latest.current = { v, value, onCommit };
  useEffect(() => () => { const { v: text, value: saved, onCommit: commit } = latest.current; if (text !== saved) commit(text); }, []);
  return (
    <textarea className={className} value={v} rows={rows} placeholder={placeholder}
      onChange={(e) => { setV(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${e.target.scrollHeight}px`; }}
      onBlur={() => { if (v !== value) onCommit(v); }} />
  );
}

function KeyResults({ node, api }: { node: MapNode; api: MapApi }) {
  const items = node.data.keyResults ?? [];
  const save = (next: KeyResult[]) => api.patchNode(node.id, { data: { ...node.data, keyResults: next } });
  return (
    <div className="panel-section">
      <div className="panel-label"><Target size={14} />关键结果</div>
      {items.map((kr) => {
        const pct = kr.target ? Math.round((kr.current / kr.target) * 100) : 0;
        return (
          <div key={kr.id} className="kr">
            <div className="row between"><span className="small">{kr.title}</span><button className="btn btn-ghost btn-icon btn-sm" onClick={() => save(items.filter((k) => k.id !== kr.id))} aria-label="删除"><X /></button></div>
            <div className="row gap-6">
              <input type="range" aria-label={`${kr.title}进度`} aria-valuetext={`${kr.current}/${kr.target}${kr.unit ?? ''}`} min={0} max={kr.target || 100} value={kr.current} onChange={(e) => save(items.map((k) => (k.id === kr.id ? { ...k, current: Number(e.target.value) } : k)))} />
              <span className="tiny mono" style={{ whiteSpace: 'nowrap' }}>{kr.current}/{kr.target}{kr.unit} · {pct}%</span>
            </div>
          </div>
        );
      })}
      <button className="btn btn-ghost btn-sm" onClick={() => {
        const title = prompt('关键结果（可量化）');
        if (!title) return;
        const target = Number(prompt('目标值', '100') ?? 100) || 100;
        void save([...items, { id: crypto.randomUUID(), title, current: 0, target, unit: prompt('单位', '%') ?? '' }]);
      }}><Plus />添加关键结果</button>
    </div>
  );
}

function Resources({ node, api }: { node: MapNode; api: MapApi }) {
  const items = node.data.resources ?? [];
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<Resource>({ title: '', url: '', type: 'article' });
  const save = (next: Resource[]) => api.patchNode(node.id, { data: { ...node.data, resources: next } });
  const typeLabel: Record<string, string> = { doc: '文档', article: '文章', video: '视频', book: '书', course: '课程' };
  return (
    <div className="panel-section">
      <div className="panel-label"><BookOpen size={14} />学习资源</div>
      {items.map((r, i) => (
        <div key={i} className="resource">
          <span className="badge">{typeLabel[r.type] ?? r.type}</span>
          {r.verification === 'unverified' && <span className="tiny faint">未核验</span>}
          {r.url ? <a href={r.url} target="_blank" rel="noreferrer" className="grow truncate">{r.title}<ExternalLink size={11} style={{ display: 'inline', marginLeft: 4 }} /></a> : <span className="grow truncate" title="未提供链接，可自行搜索">{r.title}</span>}
          <button className="btn btn-ghost btn-icon btn-sm" onClick={() => save(items.filter((_, j) => j !== i))} aria-label="删除"><X /></button>
        </div>
      ))}
      {adding ? (
        <div className="col gap-6">
          <input className="input input-sm" placeholder="标题" aria-label="资源标题" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} autoFocus />
          <input className="input input-sm" placeholder="https://…（可空）" aria-label="资源链接（可空）" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
          <div className="row">
            <select className="select input-sm" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{Object.entries(typeLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <button className="btn btn-sm" onClick={() => setAdding(false)}>取消</button>
            <button className="btn btn-primary btn-sm" disabled={!form.title} onClick={() => { void save([...items, form]); setForm({ title: '', url: '', type: 'article' }); setAdding(false); }}>添加</button>
          </div>
        </div>
      ) : <button className="btn btn-ghost btn-sm" onClick={() => setAdding(true)}><Plus />添加资源</button>}
    </div>
  );
}

function Notes({ node, api }: { node: MapNode; api: MapApi }) {
  const [mode, setMode] = useState<'edit' | 'view'>(node.notes ? 'view' : 'edit');
  const [value, setValue] = useState(node.notes);
  useEffect(() => { setValue(node.notes); }, [node.id, node.notes]);
  // Notes used to be saved only on blur, so closing the panel with the keyboard, switching nodes or reloading the
  // page while typing lost them. Unsaved text is now also saved when the editor goes away, and when the page is
  // closed or reloaded (keepalive lets that request finish after the page is gone).
  const pending = useRef({ value: node.notes, saved: node.notes });
  pending.current.value = value;
  useEffect(() => { pending.current.saved = node.notes; }, [node.notes]);
  const patchRef = useRef(api.patchNode);
  patchRef.current = api.patchNode;
  useEffect(() => {
    const flush = () => {
      const { value: text, saved } = pending.current;
      if (text === saved) return;
      pending.current.saved = text;
      void workspaceFetch(`/api/maps/${node.mapId}/nodes/${node.id}`, { method: 'PATCH', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ notes: text }) }).catch(() => {});
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      const { value: text, saved } = pending.current;
      if (text !== saved) { pending.current.saved = text; void patchRef.current(node.id, { notes: text }); }
    };
  }, [node.id, node.mapId]);
  return (
    <div className="panel-section">
      <div className="row between">
        <div className="panel-label"><NotebookPen size={14} />笔记</div>
        <Segmented value={mode} onChange={setMode} options={[{ value: 'edit', label: '编辑' }, { value: 'view', label: '预览' }]} />
      </div>
      {mode === 'edit'
        ? <textarea className="textarea notes-editor" rows={8} value={value} placeholder="支持 Markdown。记录理解、例子、链接、反思…" onChange={(e) => setValue(e.target.value)} onBlur={() => { if (value !== node.notes) void api.patchNode(node.id, { notes: value }); }} />
        : value ? <div className="notes-view" onDoubleClick={() => setMode('edit')}><Markdown>{value}</Markdown></div> : <p className="faint small">还没有笔记。</p>}
    </div>
  );
}

export function NodePanel({ detail, node, api: mapApi, onClose, onSelect, autoReview }: { detail: MapDetail; node: MapNode; api: MapApi; onClose: () => void; onSelect: (id: string) => void; autoReview?: boolean }) {
  const ui = useUi();
  const kind = detail.map.kind;
  const [model, setModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [instruction, setInstruction] = useState('');
  const [explanation, setExplanation] = useState<string | null>(null);
  const [quizOpen, setQuizOpen] = useState(false);
  const path: MapNode[] = [];
  for (let cur: MapNode | undefined = node; cur; cur = detail.nodes.find((n) => n.id === cur!.parentId)) path.unshift(cur);
  const children = detail.nodes.filter((n) => n.parentId === node.id).sort((a, b) => a.position - b.position);
  const prereqs = detail.links.filter((l) => l.targetId === node.id && l.kind === 'prerequisite').map((l) => detail.nodes.find((n) => n.id === l.sourceId)).filter(Boolean) as MapNode[];
  const unlocks = detail.links.filter((l) => l.sourceId === node.id && l.kind === 'prerequisite').map((l) => detail.nodes.find((n) => n.id === l.targetId)).filter(Boolean) as MapNode[];

  useEffect(() => { setExplanation(null); setInstruction(''); }, [node.id]);
  useEffect(() => { if (autoReview) setQuizOpen(true); }, [autoReview, node.id]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try { await fn(); } catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const expand = () => run('expand', async () => {
    const result = await api<{ created: string[] }>(`/maps/${detail.map.id}/nodes/${node.id}/expand`, { body: { instruction, model } });
    await mapApi.mutate();
    setInstruction('');
    ui.toast(`已生成 ${result.created.length} 个子节点`, 'success');
  });
  const explain = () => run('explain', async () => {
    const result = await api<{ markdown: string }>(`/maps/${detail.map.id}/nodes/${node.id}/explain`, { body: { question: instruction, model } });
    setExplanation(result.markdown);
  });
  const toTask = () => run('task', async () => {
    await api(`/maps/${detail.map.id}/nodes/${node.id}/task`, { body: {} });
    await mapApi.mutate();
    await invalidate('/tasks', '/dashboard');
    ui.toast('已加入待办', 'success');
  });

  const isRoot = !node.parentId;
  return (
    <aside className="node-panel">
      <div className="panel-head">
        <div className="crumbs">
          {path.slice(0, -1).map((p) => <button key={p.id} className="crumb truncate" onClick={() => onSelect(p.id)}>{p.title}</button>)}
        </div>
        <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="关闭"><X /></button>
      </div>
      <div className="panel-scroll">
        <div className="row gap-6" style={{ marginBottom: 6 }}>
          {isRoot ? <span className="badge badge-accent">{nodeKindLabels[node.kind]}</span> : (
            <select className="select input-sm" style={{ width: 'auto' }} value={node.kind} onChange={(e) => mapApi.patchNode(node.id, { kind: e.target.value })}>
              {kindsByMap[kind].map((k) => <option key={k} value={k}>{nodeKindLabels[k]}</option>)}
            </select>
          )}
          {typeof node.data.estimate === 'string' && <span className="badge">⏱ {node.data.estimate}</span>}
          {node.task && <Link href="/tasks" className="badge badge-green"><CheckSquare />已在待办</Link>}
        </div>
        <AutoText className="panel-title" value={node.title} onCommit={(v) => v.trim() && mapApi.patchNode(node.id, { title: v.trim() })} />
        <AutoText className="panel-summary" value={node.summary} placeholder="一句话描述：是什么、为什么、怎样算完成" onCommit={(v) => mapApi.patchNode(node.id, { summary: v })} rows={2} />

        {!isRoot && (
          <div className="panel-props">
            <span className="prop-k">状态</span>
            <Segmented<NodeStatus> value={node.status} onChange={(v) => mapApi.patchNode(node.id, { status: v })} options={(Object.keys(statusLabels) as NodeStatus[]).map((s) => ({ value: s, label: statusLabels[s] }))} />
            <span className="prop-k">截止</span>
            <div className="row gap-6">
              <input type="date" className="input input-sm" style={{ width: 150 }} value={node.dueDate ?? ''} onChange={(e) => mapApi.patchNode(node.id, { dueDate: e.target.value || null })} />
              {node.dueDate && <span className="tiny faint">{relativeDay(node.dueDate)}</span>}
            </div>
            <span className="prop-k">优先级</span>
            <select className="select input-sm" style={{ width: 150 }} value={node.priority} onChange={(e) => mapApi.patchNode(node.id, { priority: Number(e.target.value) })}>
              <option value={0}>无</option><option value={1}>低</option><option value={2}>中</option><option value={3}>高</option>
            </select>
            {node.progress && node.progress.total > 1 && <><span className="prop-k">进度</span><span className="small">{node.progress.done}/{node.progress.total} 项完成（{Math.round((node.progress.done / node.progress.total) * 100)}%）</span></>}
          </div>
        )}

        <div className="panel-section ai-box">
          <div className="row between">
            <div className="panel-label"><Sparkles size={14} />AI 助手</div>
            <ModelChip value={model} onChange={setModel} feature="maps" />
          </div>
          <textarea className="textarea" rows={2} placeholder={kind === 'knowledge' ? '可选：补充要求，如「侧重实战」「我已经懂基础」，或直接提问' : '可选：补充要求，如「按周拆分」「只要 3 个」，或直接提问'} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
          <div className="row wrap gap-6">
            <button className="btn btn-soft btn-sm" onClick={expand} disabled={Boolean(busy)}>{busy === 'expand' ? <Spinner /> : <ListTree />}展开子节点</button>
            <button className="btn btn-sm" onClick={explain} disabled={Boolean(busy)}>{busy === 'explain' ? <Spinner /> : <Wand2 />}{instruction.trim() ? '回答问题' : kind === 'knowledge' ? '讲解这个知识点' : '怎么推进'}</button>
            {kind === 'knowledge' && !isRoot && <button className="btn btn-sm" onClick={() => setQuizOpen(true)} disabled={Boolean(busy)}><GraduationCap />测验 / 复习</button>}
            {!isRoot && !node.task && <button className="btn btn-sm" onClick={toTask} disabled={Boolean(busy)}>{busy === 'task' ? <Spinner /> : <CheckSquare />}加入待办</button>}
          </div>
          {busy && <p className="tiny faint pulse">{busy === 'expand' ? 'AI 正在拆解，通常需要 10-40 秒…' : busy === 'explain' ? 'AI 正在思考…' : ''}</p>}
          {explanation && (
            <div className="ai-result">
              <Markdown>{explanation}</Markdown>
              <div className="row end gap-6" style={{ marginTop: 10 }}>
                <button className="btn btn-ghost btn-sm" onClick={() => setExplanation(null)}>收起</button>
                <button className="btn btn-sm" onClick={async () => { await mapApi.patchNode(node.id, { notes: `${node.notes ? `${node.notes}\n\n---\n\n` : ''}${explanation}` }); setExplanation(null); ui.toast('已保存到笔记', 'success'); }}><NotebookPen />保存到笔记</button>
              </div>
            </div>
          )}
        </div>

        {node.data.review && (
          <div className="panel-section">
            <div className="panel-label"><Brain size={14} />间隔复习</div>
            <p className="small muted">已复习 {node.data.review.reps} 次 · 下次 {relativeDay(node.data.review.due)}（间隔 {node.data.review.interval} 天）</p>
          </div>
        )}

        {kind === 'life' && node.kind === 'goal' && <KeyResults node={node} api={mapApi} />}
        {(kind === 'knowledge' || (node.data.resources?.length ?? 0) > 0) && !isRoot && <Resources node={node} api={mapApi} />}

        {(prereqs.length > 0 || unlocks.length > 0) && (
          <div className="panel-section">
            <div className="panel-label"><Link2 size={14} />关联</div>
            {prereqs.length > 0 && <div className="small"><span className="faint">先学：</span>{prereqs.map((p) => <button key={p.id} className="link-chip" onClick={() => onSelect(p.id)}>{p.status === 'done' ? '✓ ' : ''}{p.title}</button>)}</div>}
            {unlocks.length > 0 && <div className="small" style={{ marginTop: 6 }}><span className="faint">解锁：</span>{unlocks.map((p) => <button key={p.id} className="link-chip" onClick={() => onSelect(p.id)}>{p.title}</button>)}</div>}
          </div>
        )}

        {children.length > 0 && (
          <div className="panel-section">
            <div className="panel-label"><ListTree size={14} />子节点 · {children.length}</div>
            {children.map((c) => (
              <button key={c.id} className="child-row" onClick={() => onSelect(c.id)}>
                <span className={`dot status-dot-${c.status}`} /><span className={`grow truncate${c.status === 'done' ? ' done-text' : ''}`}>{c.title}</span>
                {c.progress && c.progress.total > 1 && <span className="tiny faint">{c.progress.done}/{c.progress.total}</span>}
              </button>
            ))}
          </div>
        )}

        <Notes node={node} api={mapApi} />

        <div className="panel-section row wrap gap-6">
          <button className="btn btn-sm" onClick={async () => { const created = await mapApi.addNode(node.id); if (created) onSelect(created.id); }}><Plus />加子节点</button>
          {node.parentId && <button className="btn btn-sm" onClick={async () => { const created = await mapApi.addNode(node.parentId!, '新节点', node.position + 1); if (created) onSelect(created.id); }}><Plus />加同级节点</button>}
        </div>
        {!isRoot && (
          <div className="panel-section">
            <button className="btn btn-ghost btn-sm btn-danger" onClick={async () => { const parent = node.parentId; if (await mapApi.deleteNode(node)) { if (parent) onSelect(parent); else onClose(); } }}><Trash2 />删除节点</button>
          </div>
        )}
      </div>
      {quizOpen && <QuizDialog mapId={detail.map.id} node={node} model={model} onClose={() => setQuizOpen(false)} onReviewed={() => mapApi.mutate()} />}
    </aside>
  );
}
