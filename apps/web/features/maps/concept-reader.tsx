'use client';
import { AlertTriangle, ArrowLeft, ArrowRight, BookOpen, CheckSquare, ChevronsDown, ExternalLink, GraduationCap, Layers, Link2, MessageSquare, NotebookPen, Plus, Radar, Sparkles, Target, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { Markdown, Segmented, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';
import { relativeDay } from '@/lib/format';
import type { Lesson, MapDetail, MapNode, ModelRef, NodeStatus } from '@/lib/types';
import { MasteryDot } from './atlas-view';
import { QuizDialog } from './quiz';
import { childrenIndex, type MapApi } from './use-map';

function LessonView({ lesson, detail, onOpen, onAddTopic }: { lesson: Lesson & { sunTake?: string }; detail: MapDetail; onOpen: (id: string) => void; onAddTopic: (t: { title: string; summary: string }) => void }) {
  const find = (title: string) => detail.nodes.find((n) => n.title === title || n.title.includes(title) || title.includes(n.title));
  return (
    <div className="lesson">
      <div className="lesson-layer"><Layers size={13} />第 {lesson.layer} 层 · {lesson.title}</div>
      <div className="callout">{lesson.oneLiner}</div>
      <h4>直观理解</h4><Markdown>{lesson.intuition}</Markdown>
      <h4>详细讲解</h4><Markdown>{lesson.explanation}</Markdown>
      <h4>例子</h4><Markdown>{lesson.example}</Markdown>
      {lesson.sunTake && <><h4 className="row gap-6"><Target size={14} />孙学视角</h4><div className="sun-take"><Markdown>{lesson.sunTake}</Markdown></div></>}
      {lesson.misconceptions?.length > 0 && <><h4>常见误解</h4><ul className="warn-list">{lesson.misconceptions.map((m, i) => <li key={i}><AlertTriangle size={13} />{m}</li>)}</ul></>}
      {lesson.connections?.length > 0 && (
        <><h4>和其他知识的联系</h4>
          <div className="col gap-6">{lesson.connections.map((c, i) => { const n = find(c.title); return <div key={i} className="small">{n ? <button className="link-chip" onClick={() => onOpen(n.id)}>{c.title}</button> : <span className="badge">{c.title}</span>} <span className="muted">{c.relation}</span></div>; })}</div></>
      )}
      {lesson.checkQuestions?.length > 0 && <><h4>自测一下</h4><ol className="tight small">{lesson.checkQuestions.map((q, i) => <li key={i}>{q}</li>)}</ol></>}
      {lesson.deeperTopics?.length > 0 && (
        <><h4>想再深入可以研究</h4>
          <div className="col gap-6">{lesson.deeperTopics.map((t, i) => (
            <div key={i} className="deeper">
              <div className="grow"><div className="small strong">{t.title}</div><div className="tiny muted">{t.summary}</div></div>
              <button className="btn btn-ghost btn-sm" onClick={() => onAddTopic(t)} title="作为子知识点加入地图"><Plus />加入地图</button>
            </div>
          ))}</div></>
      )}
    </div>
  );
}

/**
 * Reading view for one concept, like a textbook page: layered lesson, notes,
 * resources, quiz and mastery, with previous / next navigation in learning order.
 */
export function ConceptReader({ detail, node, api: mapApi, onClose, onOpen, onAsk, autoReview }: {
  detail: MapDetail; node: MapNode; api: MapApi; onClose: () => void; onOpen: (id: string) => void; onAsk: (q: string, nodeId?: string) => void; autoReview?: boolean;
}) {
  const ui = useUi();
  const [tab, setTab] = useState<'lesson' | 'notes' | 'resources'>('lesson');
  const [model, setModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [quiz, setQuiz] = useState(false);
  const [notes, setNotes] = useState(node.notes);
  const [layer, setLayer] = useState(0);
  const lessons = (node.data.lessons ?? []) as (Lesson & { sunTake?: string })[];
  useEffect(() => { setNotes(node.notes); setLayer(Math.max(0, lessons.length - 1)); setTab(node.notes && !lessons.length && !node.parentId ? 'notes' : 'lesson'); }, [node.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setLayer(Math.max(0, lessons.length - 1)); }, [lessons.length]);
  useEffect(() => { if (autoReview) setQuiz(true); }, [autoReview, node.id]);

  const kids = useMemo(() => childrenIndex(detail.nodes), [detail.nodes]);
  const order = useMemo(() => {
    const out: MapNode[] = [];
    const walk = (p: string | null) => { for (const n of kids.get(p) ?? []) { out.push(n); walk(n.id); } };
    walk(null);
    return out.filter((n) => n.parentId);
  }, [kids]);
  const i = order.findIndex((n) => n.id === node.id);
  const prev = order[i - 1], next = order[i + 1];
  const path: MapNode[] = [];
  for (let cur: MapNode | undefined = node; cur; cur = detail.nodes.find((n) => n.id === cur!.parentId)) path.unshift(cur);
  const children = kids.get(node.id) ?? [];
  const prereqs = detail.links.filter((l) => l.targetId === node.id && l.kind === 'prerequisite').map((l) => detail.nodes.find((n) => n.id === l.sourceId)).filter(Boolean) as MapNode[];

  const learn = async () => {
    setBusy('lesson');
    try { await api(`/maps/${detail.map.id}/nodes/${node.id}/lesson`, { body: { model } }); await mapApi.mutate(); }
    catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const expand = async () => {
    setBusy('expand');
    try { const r = await api<{ created: string[] }>(`/maps/${detail.map.id}/nodes/${node.id}/expand`, { body: { model } }); await mapApi.mutate(); ui.toast(`拆分出 ${r.created.length} 个子知识点`, 'success'); }
    catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const addTopic = async (t: { title: string; summary: string }) => {
    const created = await mapApi.addNode(node.id, t.title, undefined, 'concept');
    if (created) { await mapApi.patchNode(created.id, { summary: t.summary }); ui.toast(`已加入「${t.title}」`, 'success'); }
  };
  const toTask = async () => {
    try { await api(`/maps/${detail.map.id}/nodes/${node.id}/task`, { body: {} }); await mapApi.mutate(); await invalidate('/tasks', '/dashboard'); ui.toast('已加入待办', 'success'); } catch (e) { ui.error(e); }
  };
  const resources = node.data.resources ?? [];
  const isBranch = node.kind === 'module' || !node.parentId;

  return (
    <aside className="reader">
      <div className="panel-head">
        <div className="crumbs">{path.slice(0, -1).map((p) => <button key={p.id} className="crumb truncate" onClick={() => onOpen(p.id)}>{p.title}</button>)}</div>
        <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="关闭"><X /></button>
      </div>
      <div className="reader-scroll">
        <div className="row gap-6 wrap">
          {node.data.level && <span className={`lvl lvl-${node.data.level}`}>{node.data.level}</span>}
          {node.data.estimate && <span className="badge">⏱ {node.data.estimate}</span>}
          {node.data.source?.scoutId && <span className="badge badge-teal"><Radar />斥候发现</span>}
          {node.data.review && <span className="badge badge-purple">下次复习 {relativeDay(node.data.review.due)}</span>}
        </div>
        <h2 className="reader-title">{node.title}</h2>
        {node.summary && <p className="reader-summary">{node.summary}</p>}
        {!isBranch && (
          <div className="mastery-row">
            <span className="small muted">掌握程度</span>
            <Segmented<NodeStatus> value={node.status} onChange={(v) => mapApi.patchNode(node.id, { status: v })} options={[{ value: 'todo', label: '未学' }, { value: 'doing', label: '学习中' }, { value: 'done', label: '已掌握' }, { value: 'skipped', label: '跳过' }]} />
          </div>
        )}
        {prereqs.length > 0 && <div className="small" style={{ marginTop: 10 }}><Link2 size={13} style={{ display: 'inline', verticalAlign: -2 }} /> 建议先学：{prereqs.map((p) => <button key={p.id} className="link-chip" onClick={() => onOpen(p.id)}><MasteryDot status={p.status} /> {p.title}</button>)}</div>}

        <div className="tabs" style={{ marginTop: 18, marginBottom: 14 }}>
          <button className="tab" aria-selected={tab === 'lesson'} onClick={() => setTab('lesson')}><BookOpen size={14} />{isBranch ? '内容' : '讲解'}</button>
          <button className="tab" aria-selected={tab === 'notes'} onClick={() => setTab('notes')}><NotebookPen size={14} />笔记{node.notes ? ' ·' : ''}</button>
          <button className="tab" aria-selected={tab === 'resources'} onClick={() => setTab('resources')}><ExternalLink size={14} />资料 {resources.length || ''}</button>
        </div>

        {tab === 'lesson' && (
          <>
            {isBranch && (
              <div className="col gap-2" style={{ marginBottom: 16 }}>
                {children.map((c) => <button key={c.id} className="branch-link" onClick={() => onOpen(c.id)}><MasteryDot status={c.status} /><span className="grow truncate">{c.title}</span>{c.data.estimate && <span className="tiny faint">{c.data.estimate}</span>}</button>)}
                {!children.length && <p className="small faint">这个部分还没有子内容。</p>}
              </div>
            )}
            {lessons.length > 0 ? (
              <>
                {lessons.length > 1 && <div className="seg" style={{ marginBottom: 12 }}>{lessons.map((l, j) => <button key={j} aria-pressed={layer === j} onClick={() => setLayer(j)}>第 {j + 1} 层 · {l.title}</button>)}</div>}
                <LessonView lesson={lessons[layer] ?? lessons[0]} detail={detail} onOpen={onOpen} onAddTopic={addTopic} />
                {lessons.length < 3 && <button className="btn btn-block" style={{ marginTop: 14 }} onClick={learn} disabled={Boolean(busy)}>{busy === 'lesson' ? <><Spinner />正在准备下一层…</> : <><ChevronsDown />再深入一层（{['', '原理与细节', '专家视角'][lessons.length]}）</>}</button>}
              </>
            ) : (
              <div className="learn-cta">
                <BookOpen size={22} />
                <div className="strong">{isBranch ? `深入了解「${node.title}」` : '从零开始学这个知识点'}</div>
                <p className="small muted">AI 会先用类比建立直觉，再系统讲解、举例、指出常见误解，并告诉你下一步可以深入什么。之后可以一层层往深里讲。</p>
                <button className="btn btn-primary" onClick={learn} disabled={Boolean(busy)}>{busy === 'lesson' ? <><Spinner />正在准备讲解…</> : <><Sparkles />开始学习</>}</button>
              </div>
            )}
          </>
        )}
        {tab === 'notes' && (
          <textarea className="textarea notes-editor" rows={14} value={notes} placeholder="用自己的话写下理解（费曼法：能讲给别人听才算懂）。支持 Markdown。" onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== node.notes && mapApi.patchNode(node.id, { notes })} />
        )}
        {tab === 'resources' && (
          <div className="col gap-6">
            {resources.map((r, j) => (
              <div key={j} className="resource">
                <span className="badge">{({ doc: '文档', article: '文章', video: '视频', book: '书', course: '课程' } as Record<string, string>)[r.type] ?? '资料'}</span>
                {r.verification === 'unverified' && <span className="tiny faint">未核验</span>}
                {r.url ? <a href={r.url} target="_blank" rel="noreferrer" className="grow truncate">{r.title}</a> : <span className="grow truncate" title="没有链接，可以自行搜索">{r.title}</span>}
              </div>
            ))}
            {!resources.length && <p className="small faint">还没有学习资料。可以派「资源猎手」斥候去找，或在笔记里记下你找到的资料。</p>}
          </div>
        )}

        <div className="reader-actions">
          <ModelChip value={model} onChange={setModel} feature="maps" />
          <div className="row gap-6 wrap">
            {!isBranch && <button className="btn btn-sm" onClick={() => setQuiz(true)}><GraduationCap />测验与复习</button>}
            <button className="btn btn-sm" onClick={expand} disabled={Boolean(busy)}>{busy === 'expand' ? <Spinner /> : <Layers />}拆成更细的知识点</button>
            <button className="btn btn-sm" onClick={() => onAsk(`关于「${node.title}」，我想问：`, node.id)}><MessageSquare />提问</button>
            {!node.task && !isBranch && <button className="btn btn-sm" onClick={toTask}><CheckSquare />加入待办</button>}
          </div>
        </div>
      </div>
      <div className="reader-foot">
        <button className="btn btn-ghost btn-sm" disabled={!prev} onClick={() => prev && onOpen(prev.id)}><ArrowLeft />{prev ? <span className="truncate" style={{ maxWidth: 140 }}>{prev.title}</span> : '上一个'}</button>
        <button className="btn btn-ghost btn-sm" disabled={!next} onClick={() => next && onOpen(next.id)}>{next ? <span className="truncate" style={{ maxWidth: 140 }}>{next.title}</span> : '下一个'}<ArrowRight /></button>
      </div>
      {quiz && <QuizDialog mapId={detail.map.id} node={node} model={model} onClose={() => setQuiz(false)} onReviewed={() => mapApi.mutate()} />}
    </aside>
  );
}
