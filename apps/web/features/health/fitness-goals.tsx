'use client';
import { AlertTriangle, CalendarPlus, Check, CheckCircle2, CheckSquare, ChevronDown, CircleDashed, Flag, MoreHorizontal, Pencil, Plus, Repeat2, Sparkles, Target, Trash2, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { Dialog } from '@/components/ui/dialog';
import { Menu } from '@/components/ui/menu';
import { Empty, Field, Markdown, Segmented, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import { localDate, timeAgo } from '@/lib/format';
import type { ModelRef } from '@/lib/types';
import { placeIcon, placeName, type Muscle, type Place } from './training';

type Kind = 'lean_muscle' | 'fat_loss' | 'strength' | 'endurance' | 'general';
type CheckState = 'met' | 'partial' | 'missed' | 'unknown' | 'warning';
interface GoalCheck { key: string; area: string; label: string; state: CheckState; value: string; target: string; advice: string }
interface PlanExercise { exerciseId: string; label: string; sets: number; reps: number | null; seconds: number | null; minutes: number | null; distanceKm: number | null; restSec: number | null; note: string }
interface PlanSession { weekday: number; title: string; focus: string; place: Place; minutes: number; rpe: number; exercises: PlanExercise[]; why: string; estimate?: { kcal: number; load: number | null; sets: number } }
interface Plan { at: string; summary: string; sessions: PlanSession[]; progression: string; nutrition: string[]; recovery: string[]; cautions: string[];
  figures: { proteinG: number | null; proteinPerKg: number; kcal: number | null; kcalShift: number; week: { minutes: number; kcal: number; activeMin: number; strengthSessions: number; muscleSets: Partial<Record<Muscle, number>>; shortMuscles: Muscle[] } } }
interface Analysis { at: string; score: number | null; headline: string; summary: string; wins: string[]; risks: string[]; actions: { area: string; title: string; detail: string; dueInDays: number }[] }
export interface FitnessGoal { id: string; kind: Kind; kindLabel: string; title: string; note: string; places: Place[]; daysPerWeek: number; minutesPerSession: number; startDate: string; deadline: string | null; status: 'active' | 'done' | 'archived'; plan: Plan | null; analysis: Analysis | null; review: { checks: GoalCheck[]; met: number; known: number; score: number | null } }

export const kindMeta: Record<Kind, { label: string; tagline: string; emoji: string }> = {
  lean_muscle: { label: '薄肌', tagline: '低体脂、有线条：力量为主，蛋白质吃够，体重基本不动', emoji: '💪' },
  fat_loss: { label: '减脂', tagline: '每周掉 0.5%–1% 体重，同时保住肌肉', emoji: '🔥' },
  strength: { label: '增力', tagline: '深蹲、卧推、硬拉的重量稳步上涨', emoji: '🏋️' },
  endurance: { label: '耐力', tagline: '跑得更远、爬楼不喘，心肺更好', emoji: '🏃' },
  general: { label: '保持健康', tagline: '每周 150 分钟中等强度 + 两天力量训练', emoji: '🌿' },
};
const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const muscleName: Record<Muscle, string> = { chest: '胸', back: '背', shoulders: '肩', biceps: '二头', triceps: '三头', quads: '股四头', hamstrings: '腘绳肌', glutes: '臀', calves: '小腿', core: '核心' };
const stateIcon: Record<CheckState, { icon: typeof Check; color: string; label: string }> = {
  met: { icon: CheckCircle2, color: 'var(--status-good)', label: '达到' }, partial: { icon: CircleDashed, color: 'var(--status-warning)', label: '部分' },
  missed: { icon: XCircle, color: 'var(--status-serious)', label: '没达到' }, warning: { icon: AlertTriangle, color: 'var(--status-critical)', label: '注意' }, unknown: { icon: CircleDashed, color: 'var(--text-3)', label: '数据不足' },
};
const scoreTone = (s: number | null) => (s === null ? 'var(--text-3)' : s >= 80 ? 'var(--status-good)' : s >= 50 ? 'var(--status-warning)' : 'var(--status-serious)');

function GoalDialog({ open, onClose, goal, initialKind }: { open: boolean; onClose: () => void; goal?: FitnessGoal | null; initialKind?: Kind }) {
  const ui = useUi();
  const [kind, setKind] = useState<Kind>('lean_muscle');
  const [title, setTitle] = useState('');
  const [places, setPlaces] = useState<Place[]>(['gym']);
  const [days, setDays] = useState('3');
  const [minutes, setMinutes] = useState('45');
  const [deadline, setDeadline] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setKind(goal?.kind ?? initialKind ?? 'lean_muscle'); setTitle(goal?.title ?? ''); setPlaces(goal?.places?.length ? goal.places : ['gym']);
    setDays(String(goal?.daysPerWeek ?? 3)); setMinutes(String(goal?.minutesPerSession ?? 45)); setDeadline(goal?.deadline ?? ''); setNote(goal?.note ?? '');
  }, [open, goal, initialKind]);
  const save = async () => {
    setBusy(true);
    const body = { kind, title: title.trim() || kindMeta[kind].label, places, daysPerWeek: Number(days), minutesPerSession: Math.min(240, Math.max(10, Number(minutes) || 45)), deadline: deadline || null, note };
    try {
      if (goal) await api(`/health/fitness-goals/${goal.id}`, { method: 'PATCH', body });
      else await api('/health/fitness-goals', { body });
      await invalidate('/health/fitness-goals'); ui.toast(goal ? '目标已更新' : '目标已创建，可以让 AI 排训练计划了', 'success'); onClose();
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} size="wide" title={goal ? '编辑健身目标' : '新建健身目标'} description="选一个方向，告诉系统你每周能练几天、在哪练，计划会按这些来排。"
      footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={save} disabled={busy || !places.length}>{busy ? <Spinner /> : <Check />}保存</button></>}>
      <div className="kind-grid" role="radiogroup" aria-label="目标类型">
        {(Object.keys(kindMeta) as Kind[]).map((k) => (
          <button key={k} role="radio" aria-checked={kind === k} className="kind-card" onClick={() => setKind(k)}>
            <span className="kind-emoji" aria-hidden>{kindMeta[k].emoji}</span><span className="strong small">{kindMeta[k].label}</span><span className="tiny muted">{kindMeta[k].tagline}</span>
          </button>
        ))}
      </div>
      <div className="form-grid">
        <Field label="名称"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={`例如：三个月练出${kindMeta[kind].label}`} maxLength={100} /></Field>
        <Field label="截止日期（可选）"><input className="input" type="date" value={deadline} min={localDate()} onChange={(e) => setDeadline(e.target.value)} /></Field>
      </div>
      <Field label="在哪练（可多选）">
        <div className="activity-grid">
          {(['gym', 'home', 'outdoor'] as Place[]).map((p) => { const I = placeIcon[p]; return <button key={p} className="chip" aria-pressed={places.includes(p)} onClick={() => setPlaces(places.includes(p) ? places.filter((x) => x !== p) : [...places, p])}><I />{placeName[p]}</button>; })}
        </div>
      </Field>
      <div className="form-grid">
        <Field label="每周练几天"><Segmented label="每周天数" value={days} onChange={setDays} options={['2', '3', '4', '5', '6'].map((d) => ({ value: d, label: `${d} 天` }))} /></Field>
        <Field label="每次大约多久（分钟）"><input className="input" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>
      </div>
      <Field label="补充（可选）" help="伤病、器械条件、想重点练的部位，都会写进计划的考虑里。"><textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：膝盖做过手术，不能跳；家里只有一对 10 公斤哑铃" /></Field>
    </Dialog>
  );
}

function Checks({ review }: { review: FitnessGoal['review'] }) {
  return (
    <div className="check-list">
      {review.checks.map((c) => {
        const s = stateIcon[c.state]; const I = s.icon;
        return (
          <div key={c.key} className="check-item">
            <I size={16} style={{ color: s.color, flexShrink: 0, marginTop: 1 }} aria-label={s.label} />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="small"><span className="badge badge-outline" style={{ marginRight: 6 }}>{c.area}</span><b>{c.label}</b></div>
              <div className="tiny muted">{c.value} · 目标 {c.target}</div>
              <div className="tiny">{c.advice}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PlanView({ goal, plan }: { goal: FitnessGoal; plan: Plan }) {
  const ui = useUi();
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const toTasks = async (mode: 'week' | 'repeat', sessions?: number[]) => {
    setBusy(`${mode}${sessions?.join(',') ?? ''}`);
    try {
      const r = await api<{ created: number; skipped: string[] }>(`/health/fitness-goals/${goal.id}/tasks`, { body: { mode, ...(sessions ? { sessions } : {}) } });
      await invalidate('/tasks', '/dashboard');
      ui.toast(r.created ? `已加入 ${r.created} 个${mode === 'repeat' ? '每周重复的' : ''}待办${r.skipped.length ? `，${r.skipped.length} 个已经在待办里` : ''}` : '这些训练已经都在待办里了', r.created ? 'success' : 'info', r.created ? { label: '去看看', onClick: () => window.location.assign('/tasks') } : undefined);
    } catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const f = plan.figures;
  return (
    <div className="col gap-10">
      <p className="small" style={{ margin: 0 }}>{plan.summary}</p>
      <div className="plan-targets">
        <div><span className="tiny faint">蛋白质</span><b>{f.proteinG ?? '—'}<small> 克/天</small></b><span className="tiny muted">{f.proteinG ? `${f.proteinPerKg} 克/公斤体重` : '需要体重'}</span></div>
        <div><span className="tiny faint">热量</span><b>{f.kcal?.toLocaleString() ?? '—'}<small> kcal/天</small></b><span className="tiny muted">{f.kcal ? `估算消耗${f.kcalShift >= 0 ? '+' : ''}${f.kcalShift}` : '需要完整档案'}</span></div>
        <div><span className="tiny faint">计划每周</span><b>{f.week.minutes}<small> 分钟</small></b><span className="tiny muted">消耗约 {f.week.kcal} kcal</span></div>
      </div>
      {f.week.shortMuscles.length > 0 && <p className="tiny" style={{ color: 'var(--amber)', margin: 0 }}>按计划每周组数，{f.week.shortMuscles.map((m) => muscleName[m]).join('、')}还不到目标组数，可以加一个对应动作。</p>}
      <div className="plan-week">
        {plan.sessions.map((s, i) => {
          const I = placeIcon[s.place];
          return (
            <div key={i} className="plan-day">
              <button className="plan-day-head" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                <span className="weekday">{weekday[s.weekday]}</span>
                <div className="grow" style={{ minWidth: 0 }}><div className="small strong truncate">{s.title}</div><div className="tiny faint truncate"><I size={11} style={{ verticalAlign: -1 }} /> {placeName[s.place]} · {s.minutes} 分钟 · RPE {s.rpe}{s.estimate ? ` · 约 ${s.estimate.kcal} kcal` : ''}</div></div>
                <ChevronDown size={15} className="faint" style={{ transform: open === i ? 'rotate(180deg)' : undefined }} />
              </button>
              {open === i && (
                <div className="plan-day-body">
                  {s.focus && <div className="tiny muted">{s.focus}</div>}
                  {s.exercises.map((x, k) => (
                    <div key={k} className="session-ex"><span className="small grow">{x.label}</span><span className="tiny muted">{x.sets} 组{x.reps ? ` × ${x.reps}` : ''}{x.seconds ? ` × ${x.seconds} 秒` : ''}{x.minutes ? ` · ${x.minutes} 分钟` : ''}{x.distanceKm ? ` · ${x.distanceKm} 公里` : ''}{x.restSec ? ` · 歇 ${x.restSec}″` : ''}</span></div>
                  ))}
                  {s.exercises.some((x) => x.note) && <ul className="tight tiny muted" style={{ margin: '4px 0 0' }}>{s.exercises.filter((x) => x.note).map((x, k) => <li key={k}>{x.label}：{x.note}</li>)}</ul>}
                  {s.why && <div className="tiny faint">{s.why}</div>}
                  <button className="btn btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!!busy} onClick={() => toTasks('week', [i])}>{busy === `week${i}` ? <Spinner /> : <CheckSquare />}加入待办（{weekday[s.weekday]}）</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="row gap-6 wrap">
        <button className="btn btn-sm btn-primary" disabled={!!busy} onClick={() => toTasks('week')}>{busy === 'week' ? <Spinner /> : <CalendarPlus />}把这周的训练加入待办</button>
        <button className="btn btn-sm" disabled={!!busy} onClick={() => toTasks('repeat')}>{busy === 'repeat' ? <Spinner /> : <Repeat2 />}设为每周重复</button>
      </div>
      <p className="tiny faint" style={{ margin: 0 }}>在待办里勾掉一次训练，会按计划自动记一笔；实际做的不一样，到「训练」里改。</p>
      {plan.progression && <details className="plan-more"><summary className="small strong">接下来 4 周怎么加量</summary><Markdown>{plan.progression}</Markdown></details>}
      {(plan.nutrition.length > 0 || plan.recovery.length > 0) && (
        <details className="plan-more"><summary className="small strong">饮食和恢复</summary>
          {plan.nutrition.length > 0 && <><div className="label" style={{ marginTop: 6 }}>饮食</div><ul className="tight small">{plan.nutrition.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
          {plan.recovery.length > 0 && <><div className="label">睡眠与恢复</div><ul className="tight small">{plan.recovery.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
        </details>
      )}
      {plan.cautions.length > 0 && <div className="concern concern-watch"><AlertTriangle size={15} /><div className="tiny">{plan.cautions.join('；')}</div></div>}
    </div>
  );
}

function AnalysisView({ a }: { a: Analysis }) {
  const ui = useUi();
  const add = async (x: Analysis['actions'][number]) => {
    try { await api('/tasks', { body: { title: x.title, notes: x.detail, dueDate: x.dueInDays ? new Date(Date.now() + x.dueInDays * 86_400_000).toISOString().slice(0, 10) : localDate() } }); await invalidate('/tasks', '/dashboard'); ui.toast('已加入待办', 'success'); } catch (e) { ui.error(e); }
  };
  return (
    <div className="col gap-8">
      <div className="strong">{a.headline}</div>
      <Markdown>{a.summary}</Markdown>
      {a.wins.length > 0 && <div className="small"><b>做得好的：</b>{a.wins.join('；')}</div>}
      {a.risks.length > 0 && <div className="small"><b>卡在哪里：</b>{a.risks.join('；')}</div>}
      {a.actions.length > 0 && <div className="label">这周可以做的</div>}
      {a.actions.map((x, i) => (
        <div key={i} className="rec">
          <span className="badge">{x.area}</span>
          <div className="grow"><div className="small strong">{x.title}</div><div className="tiny muted">{x.detail}</div></div>
          <button className="btn btn-ghost btn-icon btn-sm" title="加入待办" aria-label={`把「${x.title}」加入待办`} onClick={() => add(x)}><CheckSquare /></button>
        </div>
      ))}
      <div className="tiny faint">{timeAgo(a.at)}分析，当时对照得分 {a.score ?? '—'}</div>
    </div>
  );
}

function GoalCard({ goal, onEdit, onAsk }: { goal: FitnessGoal; onEdit: () => void; onAsk?: (text: string) => void }) {
  const ui = useUi();
  const [model, setModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState<'plan' | 'analysis' | null>(null);
  const [tab, setTab] = useState<'checks' | 'plan' | 'analysis'>(goal.plan ? 'plan' : 'checks');
  const run = async (what: 'plan' | 'analysis') => {
    setBusy(what);
    try { await api(`/health/fitness-goals/${goal.id}/${what}`, { body: { model } }); await invalidate('/health/fitness-goals'); setTab(what); ui.toast(what === 'plan' ? '训练计划已生成' : '分析已完成', 'success'); }
    catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const status = async (next: 'done' | 'archived' | 'active') => {
    try { await api(`/health/fitness-goals/${goal.id}`, { method: 'PATCH', body: { status: next } }); await invalidate('/health/fitness-goals'); } catch (e) { ui.error(e); }
  };
  const remove = async () => {
    if (!(await ui.confirm({ title: `删除目标「${goal.title}」？`, message: '训练计划和分析会一起删除；已经加到待办和已记录的训练不受影响。', danger: true, confirmLabel: '删除' }))) return;
    try { await api(`/health/fitness-goals/${goal.id}`, { method: 'DELETE' }); await invalidate('/health/fitness-goals'); } catch (e) { ui.error(e); }
  };
  const left = goal.deadline ? Math.ceil((Date.parse(goal.deadline) - Date.parse(localDate())) / 86_400_000) : null;
  const r = goal.review;
  return (
    <section className="card card-pad fgoal">
      <div className="fgoal-head">
        <div className="fgoal-score" style={{ color: scoreTone(r.score) }} title="按最近 7 天的记录，对照这个目标的要求">
          <b>{r.score ?? '—'}</b><span className="tiny faint">{r.known ? `${r.met}/${r.known} 项达到` : '数据不足'}</span>
        </div>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row gap-6 wrap"><span className="badge badge-pink">{kindMeta[goal.kind].emoji} {goal.kindLabel}</span>{goal.status === 'done' && <span className="badge badge-green">已完成</span>}</div>
          <div className="strong" style={{ fontSize: 15, marginTop: 4 }}>{goal.title}</div>
          <div className="tiny faint">每周 {goal.daysPerWeek} 天 · 每次约 {goal.minutesPerSession} 分钟 · {goal.places.map((p) => placeName[p]).join('/')}{left !== null ? ` · ${left >= 0 ? `还剩 ${left} 天` : `已过截止 ${-left} 天`}` : ''}</div>
        </div>
        <Menu trigger={(p) => <button className="btn btn-ghost btn-icon btn-sm" aria-label="更多操作" {...p}><MoreHorizontal /></button>} items={[
          { label: '编辑目标', icon: <Pencil />, onSelect: onEdit },
          ...(onAsk ? [{ label: '在对话里调整', icon: <Sparkles />, onSelect: () => onAsk(`我的健身目标「${goal.title}」，`) }] : []),
          goal.status === 'done' ? { label: '重新进行', icon: <Flag />, onSelect: () => void status('active') } : { label: '标记为已完成', icon: <Check />, onSelect: () => void status('done') },
          { separator: true },
          { label: '删除', icon: <Trash2 />, danger: true, onSelect: () => void remove() },
        ]} />
      </div>
      <div className="row between wrap gap-8" style={{ marginTop: 10 }}>
        <Segmented label="查看" value={tab} onChange={setTab} options={[{ value: 'checks', label: '对照' }, { value: 'plan', label: '训练计划' }, { value: 'analysis', label: 'AI 分析' }]} />
        <ModelChip value={model} onChange={setModel} feature="health" />
      </div>
      <div style={{ marginTop: 12 }}>
        {tab === 'checks' && <><Checks review={r} /><p className="tiny faint" style={{ margin: '8px 0 0' }}>按最近 7 天的训练、饮食、睡眠和身体信号由系统计算，每次打开都会更新。</p></>}
        {tab === 'plan' && (goal.plan ? <>
          <PlanView goal={goal} plan={goal.plan} />
          <div className="row gap-6" style={{ marginTop: 10 }}><button className="btn btn-sm btn-ghost" onClick={() => run('plan')} disabled={!!busy}>{busy === 'plan' ? <Spinner /> : <Sparkles />}重新生成计划</button><span className="tiny faint">{timeAgo(goal.plan.at)}生成</span></div>
        </> : <Empty compact icon={<Sparkles />} title="还没有训练计划" action={<button className="btn btn-sm btn-primary" onClick={() => run('plan')} disabled={!!busy}>{busy === 'plan' ? <Spinner /> : <Sparkles />}{busy === 'plan' ? '正在排课…' : '生成训练计划'}</button>}>AI 会结合你的场地、时间、最近的训练和身体状态，排一周的课；蛋白质和热量目标由系统算好。</Empty>)}
        {tab === 'analysis' && (goal.analysis ? <>
          <AnalysisView a={goal.analysis} />
          <button className="btn btn-sm btn-ghost" style={{ marginTop: 8 }} onClick={() => run('analysis')} disabled={!!busy}>{busy === 'analysis' ? <Spinner /> : <Sparkles />}重新分析</button>
        </> : <Empty compact icon={<Target />} title="还没有分析" action={<button className="btn btn-sm btn-primary" onClick={() => run('analysis')} disabled={!!busy}>{busy === 'analysis' ? <Spinner /> : <Sparkles />}{busy === 'analysis' ? '正在分析…' : '分析进度'}</button>}>把训练、饮食、睡眠和身体信号放在一起，看离目标还差什么、这周先做哪几件事。</Empty>)}
      </div>
    </section>
  );
}

export function useFitnessGoals() { return useApi<{ items: FitnessGoal[] }>('/health/fitness-goals'); }

/** 目标 tab: fitness goals with checks, AI plans and analyses. */
export function FitnessGoals({ onAsk }: { onAsk?: (text: string) => void }) {
  const { data } = useFitnessGoals();
  const [dialog, setDialog] = useState<{ goal?: FitnessGoal | null; kind?: Kind } | null>(null);
  if (!data) return <div className="card card-pad"><Spinner /></div>;
  return (
    <>
      <div className="row between wrap gap-8" style={{ marginBottom: 12 }}>
        <div><h2 style={{ fontSize: 16, margin: 0 }}>健身目标</h2><p className="tiny faint" style={{ margin: '2px 0 0' }}>训练、饮食、睡眠和身体信号一起对照，AI 排计划、做分析，结果可以直接变成待办。</p></div>
        {data.items.length > 0 && <button className="btn" onClick={() => setDialog({})}><Plus />新目标</button>}
      </div>
      {data.items.length ? <div className="col gap-14">{data.items.map((g) => <GoalCard key={g.id} goal={g} onEdit={() => setDialog({ goal: g })} onAsk={onAsk} />)}</div> : (
        <section className="card card-pad">
          <div className="strong">想练成什么样？</div>
          <p className="small muted" style={{ marginTop: 4 }}>选一个方向开始。系统会按你的记录逐项对照，AI 再据此排一周的训练。</p>
          <div className="kind-grid" style={{ marginTop: 10 }}>
            {(Object.keys(kindMeta) as Kind[]).map((k) => (
              <button key={k} className="kind-card" onClick={() => setDialog({ kind: k })}><span className="kind-emoji" aria-hidden>{kindMeta[k].emoji}</span><span className="strong small">{kindMeta[k].label}</span><span className="tiny muted">{kindMeta[k].tagline}</span></button>
            ))}
          </div>
        </section>
      )}
      <GoalDialog open={dialog !== null} onClose={() => setDialog(null)} goal={dialog?.goal} initialKind={dialog?.kind} />
    </>
  );
}

/** One line per active goal for the overview tab. */
export function GoalsStrip({ onOpen }: { onOpen: () => void }) {
  const { data } = useFitnessGoals();
  const active = data?.items.filter((g) => g.status === 'active') ?? [];
  if (!data) return null;
  return (
    <section className="card card-pad" style={{ marginTop: 14 }}>
      <div className="row between"><h3 className="sec-h" style={{ margin: 0 }}><Flag size={16} />健身目标</h3><button className="btn btn-sm btn-ghost" onClick={onOpen}>{active.length ? '查看全部' : '设定目标'}</button></div>
      {active.length ? <div className="col gap-6" style={{ marginTop: 8 }}>{active.map((g) => {
        const next = g.review.checks.find((c) => c.state === 'warning') ?? g.review.checks.find((c) => c.state === 'missed') ?? g.review.checks.find((c) => c.state === 'partial');
        return (
          <button key={g.id} className="goal-line" onClick={onOpen}>
            <b style={{ color: scoreTone(g.review.score), width: 34 }}>{g.review.score ?? '—'}</b>
            <div className="grow" style={{ minWidth: 0, textAlign: 'left' }}><div className="small strong truncate">{kindMeta[g.kind].emoji} {g.title}</div><div className="tiny muted truncate">{next ? `${next.label}：${next.advice}` : '各项都达到了'}</div></div>
          </button>
        );
      })}</div> : <p className="small muted" style={{ margin: '6px 0 0' }}>比如「三个月练出薄肌」。设定后，系统会把训练、蛋白质、睡眠和身体信号放在一起对照。</p>}
    </section>
  );
}
