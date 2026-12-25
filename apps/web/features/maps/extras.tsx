'use client';
import { Brain, CheckSquare, Compass, RefreshCw, Sparkles, Target, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { Empty, Markdown, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';
import { localDate, relativeDay, timeAgo } from '@/lib/format';
import type { MapDetail, ModelRef } from '@/lib/types';
import type { MapApi } from './use-map';

interface Coach { assessment: string; nextActions: { title: string; reason: string; nodeId: string | null; dueInDays?: number }[]; risks?: string[]; sunView?: string; at: string }

export function CoachPanel({ detail, api: mapApi, onClose, onSelect }: { detail: MapDetail; api: MapApi; onClose: () => void; onSelect: (id: string) => void }) {
  const ui = useUi();
  const [model, setModel] = useState<ModelRef | null>(null);
  const [coach, setCoach] = useState<Coach | null>(detail.map.meta.coach ?? null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  useEffect(() => { setPicked(new Set(coach?.nextActions.map((_, i) => i) ?? [])); }, [coach]);

  const run = async () => {
    setBusy(true);
    try { setCoach(await api<Coach>(`/maps/${detail.map.id}/coach`, { body: { model } })); void mapApi.mutate(); }
    catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const addTasks = async () => {
    if (!coach) return;
    const items = coach.nextActions.filter((_, i) => picked.has(i)).map((a) => ({ title: a.title, reason: a.reason, nodeId: a.nodeId, dueInDays: a.dueInDays }));
    try { await api(`/maps/${detail.map.id}/actions`, { body: { items } }); await invalidate('/tasks', '/dashboard'); ui.toast(`已加入 ${items.length} 个待办`, 'success'); }
    catch (e) { ui.error(e); }
  };

  return (
    <aside className="node-panel">
      <div className="panel-head"><div className="strong row"><Sparkles size={16} style={{ color: 'var(--accent)' }} />AI 教练</div><button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="关闭"><X /></button></div>
      <div className="panel-scroll">
        <p className="small muted">教练会读取整张地图的结构、状态和截止日期，评估进度、指出卡点，并给出下一步最值得做的事。</p>
        <div className="row between" style={{ margin: '12px 0' }}>
          <ModelChip value={model} onChange={setModel} feature="maps" />
          <button className="btn btn-primary btn-sm" onClick={run} disabled={busy}>{busy ? <Spinner /> : coach ? <RefreshCw /> : <Sparkles />}{coach ? '重新评估' : '开始评估'}</button>
        </div>
        {busy && <p className="tiny faint pulse">正在分析地图…</p>}
        {coach && (
          <>
            <div className="tiny faint">评估于 {timeAgo(coach.at)}</div>
            <div className="ai-result" style={{ marginTop: 8 }}><Markdown>{coach.assessment}</Markdown></div>
            {coach.sunView && <div className="sun-take" style={{ marginTop: 10 }}><div className="label row gap-6" style={{ marginBottom: 4 }}><Target size={13} />孙学判断</div><Markdown>{coach.sunView}</Markdown></div>}
            <div className="panel-label" style={{ marginTop: 18 }}>下一步行动</div>
            <div className="col gap-6">
              {coach.nextActions.map((a, i) => (
                <label key={i} className="coach-action">
                  <input type="checkbox" checked={picked.has(i)} onChange={(e) => { const s = new Set(picked); if (e.target.checked) s.add(i); else s.delete(i); setPicked(s); }} />
                  <div className="grow">
                    <div className="small strong">{a.title}</div>
                    <div className="tiny muted">{a.reason}</div>
                    <div className="row gap-6" style={{ marginTop: 4 }}>
                      {a.dueInDays !== undefined && <span className="badge">{a.dueInDays === 0 ? '今天' : `${a.dueInDays} 天内`}</span>}
                      {a.nodeId && <button type="button" className="badge badge-accent" onClick={(e) => { e.preventDefault(); onSelect(a.nodeId!); }}>定位节点</button>}
                    </div>
                  </div>
                </label>
              ))}
            </div>
            <button className="btn btn-sm btn-block" style={{ marginTop: 10 }} disabled={!picked.size} onClick={addTasks}><CheckSquare />把选中的 {picked.size} 项加入待办</button>
            {coach.risks?.length ? (
              <>
                <div className="panel-label" style={{ marginTop: 18 }}>风险</div>
                <ul className="small muted" style={{ paddingLeft: 18, margin: 0 }}>{coach.risks.map((r, i) => <li key={i}>{r}</li>)}</ul>
              </>
            ) : null}
          </>
        )}
      </div>
    </aside>
  );
}

export const wheelAreas = ['健康', '事业', '财务', '家庭', '亲密关系', '朋友社交', '个人成长', '休闲娱乐'];

function Radar({ values }: { values: Record<string, number> }) {
  const size = 340, c = size / 2, r = 130;
  const n = wheelAreas.length;
  const point = (i: number, v: number) => {
    const a = (Math.PI * 2 * i) / n - Math.PI / 2;
    return [c + Math.cos(a) * r * (v / 10), c + Math.sin(a) * r * (v / 10)];
  };
  const poly = wheelAreas.map((k, i) => point(i, values[k] ?? 5).join(',')).join(' ');
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="radar" role="img" aria-label="生活平衡轮">
      {[2, 4, 6, 8, 10].map((v) => <polygon key={v} points={wheelAreas.map((_, i) => point(i, v).join(',')).join(' ')} className="radar-grid" />)}
      {wheelAreas.map((_, i) => { const [x, y] = point(i, 10); return <line key={i} x1={c} y1={c} x2={x} y2={y} className="radar-grid" />; })}
      <polygon points={poly} className="radar-area" />
      {wheelAreas.map((k, i) => { const [x, y] = point(i, values[k] ?? 5); return <circle key={k} cx={x} cy={y} r={4} className="radar-dot" />; })}
      {wheelAreas.map((k, i) => { const [x, y] = point(i, 11.8); return <text key={k} x={x} y={y} textAnchor="middle" dominantBaseline="middle" className="radar-label">{k}</text>; })}
    </svg>
  );
}

export function WheelView({ detail, api: mapApi }: { detail: MapDetail; api: MapApi }) {
  const [values, setValues] = useState<Record<string, number>>(() => ({ ...Object.fromEntries(wheelAreas.map((k) => [k, 5])), ...(detail.map.meta.wheel ?? {}) }));
  const [dirty, setDirty] = useState(false);
  const sorted = useMemo(() => Object.entries(values).sort((a, b) => a[1] - b[1]), [values]);
  const history: { date: string; wheel: Record<string, number> }[] = detail.map.meta.wheelHistory ?? [];
  const save = async () => {
    const entry = { date: localDate(), wheel: values };
    await mapApi.patchMap({ meta: { wheel: values, wheelHistory: [...history.filter((h) => h.date !== entry.date), entry].slice(-24) } });
    setDirty(false);
  };
  const avg = Object.values(values).reduce((a, b) => a + b, 0) / wheelAreas.length;
  return (
    <div className="extra-view">
      <div className="extra-inner wheel-layout">
        <div className="card card-pad center col">
          <Radar values={values} />
          <div className="small muted">平均满意度 <b style={{ color: 'var(--text)' }}>{avg.toFixed(1)}</b> / 10</div>
        </div>
        <div className="col gap-16">
          <div>
            <h2 style={{ fontSize: 17 }}>生活平衡轮</h2>
            <p className="small muted" style={{ marginTop: 4 }}>给每个领域当前的满意度打分（1-10）。AI 生成或扩展规划时会优先照顾得分低的领域。建议每月更新一次，对比变化。</p>
          </div>
          <div className="card card-pad col gap-12">
            {wheelAreas.map((k) => (
              <div key={k} className="wheel-row">
                <span className="small" style={{ width: 72 }}>{k}</span>
                <input type="range" aria-label={`${k}满意度`} aria-valuetext={`${values[k]}分，满分10分`} min={1} max={10} value={values[k]} onChange={(e) => { setValues({ ...values, [k]: Number(e.target.value) }); setDirty(true); }} />
                <span className="mono" style={{ width: 22, textAlign: 'right' }}>{values[k]}</span>
              </div>
            ))}
            <div className="row between">
              <span className="tiny faint">{history.length ? `上次记录：${relativeDay(history.at(-1)!.date)}` : '尚未保存过'}</span>
              <button className="btn btn-primary btn-sm" disabled={!dirty} onClick={save}>保存本次评分</button>
            </div>
          </div>
          <div className="card card-pad">
            <div className="panel-label">最需要关注</div>
            <div className="row wrap gap-6">{sorted.slice(0, 3).map(([k, v]) => <span key={k} className="badge badge-amber">{k} · {v}</span>)}</div>
            <p className="tiny faint" style={{ marginTop: 8 }}>可以在脑图中选中愿景节点，用「展开子节点」并输入「重点改善{sorted[0][0]}」。</p>
          </div>
        </div>
      </div>
    </div>
  );
}

interface Path { title: string; headline: string; summary: string; milestones: { year: number; title: string }[]; questions?: string[]; sunView?: string; scores: Record<string, number> }
const scoreLabels: Record<string, string> = { resources: '资源', likability: '喜爱', confidence: '信心', coherence: '一致性', increment: '增量', optionality: '选择权' };

export function PathsView({ detail, api: mapApi, onApplied }: { detail: MapDetail; api: MapApi; onApplied: () => void }) {
  const ui = useUi();
  const paths: Path[] | undefined = detail.map.meta.paths;
  const [context, setContext] = useState('');
  const [model, setModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const generate = async () => {
    setBusy('gen');
    try { await api(`/maps/${detail.map.id}/paths`, { body: { context, model } }); await mapApi.mutate(); } catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const apply = async (i: number) => {
    if (!(await ui.confirm({ title: `采用「${paths![i].title}」？`, message: 'AI 会把这条路径落地为领域、目标、里程碑和行动，添加到当前地图。' }))) return;
    setBusy(`apply-${i}`);
    try { await api(`/maps/${detail.map.id}/paths/${i}/apply`, { body: { model } }); await mapApi.mutate(); ui.toast('已添加到地图', 'success'); onApplied(); }
    catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  return (
    <div className="extra-view">
      <div className="extra-inner">
        <div className="row between wrap" style={{ marginBottom: 16 }}>
          <div>
            <h2 style={{ fontSize: 17 }} className="row"><Compass size={18} />Odyssey 人生路径</h2>
            <p className="small muted" style={{ marginTop: 4, maxWidth: 640 }}>来自斯坦福《Designing Your Life》：同时设想三种截然不同的五年人生——延续当前轨迹、当前路径不可行时的备选、不考虑金钱与面子的狂野版本。比较之后再决定投入哪一条。</p>
          </div>
        </div>
        <div className="card card-pad col gap-12" style={{ marginBottom: 18 }}>
          <textarea className="textarea" rows={2} placeholder="补充背景（可选）：现在的工作、技能、限制条件、真正在乎的东西…" value={context} onChange={(e) => setContext(e.target.value)} />
          <div className="row between">
            <ModelChip value={model} onChange={setModel} feature="maps" />
            <button className="btn btn-primary btn-sm" onClick={generate} disabled={Boolean(busy)}>{busy === 'gen' ? <Spinner /> : <Sparkles />}{paths ? '重新生成三条路径' : '生成三条路径'}</button>
          </div>
        </div>
        {!paths && !busy && <Empty icon={<Compass />} title="还没有生成路径">填写背景后点击生成。结果会保存在这张地图里。</Empty>}
        {paths && (
          <div className="paths-grid">
            {paths.map((p, i) => (
              <div key={i} className={`card path-card${detail.map.meta.chosenPath === i ? ' chosen' : ''}`}>
                <div className="tiny faint">路径 {i + 1}{detail.map.meta.chosenPath === i ? ' · 已采用' : ''}</div>
                <h3 style={{ fontSize: 16, marginTop: 2 }}>{p.title}</h3>
                <div className="small" style={{ color: 'var(--accent-text)', marginTop: 2 }}>{p.headline}</div>
                <p className="small muted" style={{ marginTop: 10 }}>{p.summary}</p>
                <div className="timeline">{p.milestones.map((m) => <div key={m.year} className="tl-item"><span className="tl-year">第{m.year}年</span><span className="small">{m.title}</span></div>)}</div>
                <div className="scores">
                  {Object.entries(p.scores).map(([k, v]) => (
                    <div key={k} className="score"><span className="tiny faint">{scoreLabels[k]}</span><div className="score-bar">{[1, 2, 3, 4, 5].map((s) => <span key={s} className={s <= v ? 'on' : ''} />)}</div></div>
                  ))}
                </div>
                {p.sunView && <div className="sun-take tiny" style={{ marginTop: 10 }}><b>孙学评价：</b>{p.sunView}</div>}
                {p.questions?.length ? <div className="tiny muted" style={{ marginTop: 10 }}><b>待验证：</b>{p.questions.join('；')}</div> : null}
                <button className="btn btn-sm btn-block" style={{ marginTop: 14 }} onClick={() => apply(i)} disabled={Boolean(busy)}>{busy === `apply-${i}` ? <Spinner /> : null}采用并落地到地图</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function ReviewView({ detail, onOpen }: { detail: MapDetail; onOpen: (id: string, review?: boolean) => void }) {
  const today = localDate();
  const concepts = detail.nodes.filter((n) => n.kind === 'concept');
  const due = concepts.filter((n) => n.data.review && n.data.review.due <= today);
  const fresh = concepts.filter((n) => !n.data.review && n.status !== 'skipped');
  const scheduled = concepts.filter((n) => n.data.review && n.data.review.due > today).sort((a, b) => a.data.review!.due.localeCompare(b.data.review!.due));
  const mastered = concepts.filter((n) => n.status === 'done').length;
  const Section = ({ title, items, review }: { title: string; items: typeof concepts; review?: boolean }) => items.length ? (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="card-header"><h3>{title}<span className="badge">{items.length}</span></h3></div>
      <div className="card-body list" style={{ paddingLeft: 6, paddingRight: 6 }}>
        {items.map((n) => (
          <button key={n.id} className="list-row" style={{ border: 0, background: 'transparent', width: '100%', textAlign: 'left' }} onClick={() => onOpen(n.id, review)}>
            <Brain size={15} style={{ color: 'var(--purple)' }} /><span className="grow truncate">{n.title}</span>
            {n.data.review && <span className="tiny faint">{relativeDay(n.data.review.due)} · 第 {n.data.review.reps} 次</span>}
          </button>
        ))}
      </div>
    </div>
  ) : null;
  return (
    <div className="extra-view">
      <div className="extra-inner narrow">
        <div className="stat-grid" style={{ marginBottom: 18 }}>
          <div className="card stat"><div className="v">{concepts.length}</div><div className="k">知识点</div></div>
          <div className="card stat"><div className="v">{mastered}</div><div className="k">已掌握</div></div>
          <div className="card stat"><div className="v" style={{ color: due.length ? 'var(--accent-text)' : undefined }}>{due.length}</div><div className="k">今天待复习</div></div>
          <div className="card stat"><div className="v">{fresh.length}</div><div className="k">未开始学习</div></div>
        </div>
        {!concepts.length && <Empty icon={<Brain />} title="还没有知识点" />}
        <Section title="今天待复习" items={due} review />
        <Section title="新知识点（学完后点「测验 / 复习」开始记忆曲线）" items={fresh.slice(0, 30)} review />
        <Section title="已安排" items={scheduled} />
      </div>
    </div>
  );
}
