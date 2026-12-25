'use client';
import { Building2, Check, ChevronDown, Copy, Dumbbell, Flame, Home, Pencil, Plus, Search, Timer, Trash2, Trees, TrendingUp, Weight, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { BarChart } from '@/components/charts';
import { Dialog } from '@/components/ui/dialog';
import { Empty, Field, Segmented, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import { localDate } from '@/lib/format';

export type Place = 'gym' | 'home' | 'outdoor';
export type Muscle = 'chest' | 'back' | 'shoulders' | 'biceps' | 'triceps' | 'quads' | 'hamstrings' | 'glutes' | 'calves' | 'core';
type Mode = 'weight' | 'reps' | 'time' | 'distance' | 'floors';
type Category = 'strength' | 'bodyweight' | 'cardio' | 'mobility' | 'sport';
export interface ExerciseDef { id: string; label: string; category: Category; places: Place[]; mode: Mode; met: number; primary: Muscle[]; secondary?: Muscle[]; bodyShare?: number }
export interface Catalogue { exercises: ExerciseDef[]; muscles: Record<Muscle, string>; places: Record<Place, string>; categories: Record<Category, string>; goalKinds: { id: string; label: string; tagline: string }[] }
interface SetRow { reps?: number | null; weightKg?: number | null; seconds?: number | null }
interface ExerciseRow { exerciseId: string | null; name: string; sets: SetRow[]; minutes?: number | null; distanceKm?: number | null; floors?: number | null }
interface ExerciseLoad { exerciseId: string | null; label: string; category: Category | null; sets: number; reps: number; volumeKg: number | null; minutes: number; distanceKm: number | null; floors: number | null; kcal: number; e1rm: number | null; topSet: { reps: number; weightKg: number } | null }
interface SessionLoad { minutes: number; minutesEstimated: boolean; kcal: number; volumeKg: number; sets: number; reps: number; distanceKm: number; floors: number; rpe: number | null; load: number | null; muscleSets: Partial<Record<Muscle, number>>; strength: boolean; cardio: boolean; exercises: ExerciseLoad[] }
interface Session { id: string; date: string; title: string; place: Place | null; source: string | null; rpeEstimated: boolean; load: SessionLoad; note: string; editable: boolean; input: { place: Place | null; minutes: number | null; rpe: number | null; exercises: ExerciseRow[] } | null }
interface Week { from: string; to: string; sessions: number; strengthSessions: number; cardioSessions: number; minutes: number; kcal: number; volumeKg: number; load: number; activeMin: number }
export interface TrainingData {
  bodyWeight: { kg: number; source: 'measurement' | 'profile' | 'reference' };
  summary: { historyDays: number; week: Week & { muscleSets: Partial<Record<Muscle, number>>; unknownLoadSessions: number }; weeks: Week[];
    acwr: { acute: number; chronic: number | null; ratio: number | null; zone: 'low' | 'steady' | 'rising' | 'spike' | 'insufficient' };
    monotony: { value: number | null; strain: number | null; high: boolean };
    lifts: { exerciseId: string; label: string; best: number; previous: number | null; change: number | null; top: { reps: number; weightKg: number } }[];
    lastTrained: Partial<Record<Muscle, string>>; daily: { date: string; load: number; minutes: number }[] };
  sessions: Session[];
}

export const placeIcon: Record<Place, typeof Home> = { gym: Building2, home: Home, outdoor: Trees };
export const placeName: Record<Place, string> = { gym: '健身房', home: '居家', outdoor: '户外' };
const rpeWords = ['', '非常轻松', '很轻松', '轻松', '适中', '有点吃力', '吃力', '很吃力', '非常吃力', '接近极限', '极限'];
const short = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const num = (v: string) => (v.trim() === '' ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);
const zoneInfo = {
  low: { label: '比平时少', tone: 'badge-blue', text: '本周练得比近 4 周平均少。偶尔一周减量没关系，连续几周就会退步。' },
  steady: { label: '平稳', tone: 'badge-green', text: '本周负荷和近 4 周平均相当，是比较稳妥的加量节奏。' },
  rising: { label: '涨得偏快', tone: 'badge-amber', text: '本周负荷比近 4 周平均高 30% 以上。先别再加，留意关节和睡眠。' },
  spike: { label: '骤增', tone: 'badge-red', text: '本周负荷比平时高出一半以上。下周减量，给身体适应的时间。' },
  insufficient: { label: '记录不足', tone: 'badge-outline', text: '满 4 周的记录后，才能比较本周和平时的负荷变化。' },
};

function newRow(def: ExerciseDef, last?: ExerciseRow): ExerciseRow {
  if (last && last.exerciseId === def.id) return structuredClone(last);
  if (def.mode === 'weight') return { exerciseId: def.id, name: def.label, sets: [{ reps: 10, weightKg: null }, { reps: 10, weightKg: null }, { reps: 10, weightKg: null }] };
  if (def.mode === 'reps') return { exerciseId: def.id, name: def.label, sets: [{ reps: 12 }, { reps: 12 }, { reps: 12 }] };
  if (def.mode === 'time' && (def.category === 'bodyweight')) return { exerciseId: def.id, name: def.label, sets: [{ seconds: 45 }, { seconds: 45 }, { seconds: 45 }] };
  if (def.mode === 'distance') return { exerciseId: def.id, name: def.label, sets: [], minutes: 30, distanceKm: null };
  if (def.mode === 'floors') return { exerciseId: def.id, name: def.label, sets: [], floors: 20, minutes: null };
  return { exerciseId: def.id, name: def.label, sets: [], minutes: 30 };
}

/** One exercise in the logger: set rows for strength and body-weight moves, time / distance / floors for cardio. */
function ExerciseEditor({ row, def, onChange, onRemove }: { row: ExerciseRow; def?: ExerciseDef; onChange: (r: ExerciseRow) => void; onRemove: () => void }) {
  const mode: Mode = def?.mode ?? 'time';
  const timed = mode === 'time' && def?.category === 'bodyweight';
  const setRows = mode === 'weight' || mode === 'reps' || timed;
  const update = (i: number, patch: SetRow) => onChange({ ...row, sets: row.sets.map((s, k) => (k === i ? { ...s, ...patch } : s)) });
  const pace = mode === 'distance' && row.minutes && row.distanceKm ? row.minutes / row.distanceKm : null;
  return (
    <div className="ex-card">
      <div className="ex-head">
        <span className="strong small grow">{row.name}</span>
        {def && <span className="tiny faint">{def.primary.length ? def.primary.map((m) => muscleShort[m]).join(' · ') : def.category === 'cardio' ? '有氧' : ''}</span>}
        <button className="btn btn-ghost btn-icon btn-sm" aria-label={`移除${row.name}`} onClick={onRemove}><X /></button>
      </div>
      {setRows && (
        <div className="set-table">
          <div className="set-row head"><span>组</span>{timed ? <span>秒</span> : <span>次数</span>}{mode === 'weight' ? <span>重量 kg</span> : mode === 'reps' ? <span>负重 kg</span> : <span />}<span /></div>
          {row.sets.map((s, i) => (
            <div key={i} className="set-row">
              <span className="set-no">{i + 1}</span>
              {timed
                ? <input className="input" inputMode="numeric" aria-label={`第 ${i + 1} 组秒数`} value={s.seconds ?? ''} onChange={(e) => update(i, { seconds: num(e.target.value) })} />
                : <input className="input" inputMode="numeric" aria-label={`第 ${i + 1} 组次数`} value={s.reps ?? ''} onChange={(e) => update(i, { reps: num(e.target.value) })} />}
              {timed ? <span /> : <input className="input" inputMode="decimal" aria-label={`第 ${i + 1} 组重量`} placeholder={mode === 'reps' ? '自重' : ''} value={s.weightKg ?? ''} onChange={(e) => update(i, { weightKg: num(e.target.value) })} />}
              <button className="btn btn-ghost btn-icon btn-sm" aria-label={`删除第 ${i + 1} 组`} disabled={row.sets.length <= 1} onClick={() => onChange({ ...row, sets: row.sets.filter((_, k) => k !== i) })}><Trash2 /></button>
            </div>
          ))}
          <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => onChange({ ...row, sets: [...row.sets, { ...(row.sets.at(-1) ?? {}) }] })}><Plus />加一组</button>
        </div>
      )}
      {!setRows && (
        <div className="ex-fields">
          {mode === 'floors' && <label className="mini-field"><span>楼层</span><input className="input" inputMode="numeric" value={row.floors ?? ''} onChange={(e) => onChange({ ...row, floors: num(e.target.value) })} /></label>}
          <label className="mini-field"><span>分钟{mode === 'floors' ? '（可选）' : ''}</span><input className="input" inputMode="numeric" value={row.minutes ?? ''} onChange={(e) => onChange({ ...row, minutes: num(e.target.value) })} /></label>
          {(mode === 'distance') && <label className="mini-field"><span>公里</span><input className="input" inputMode="decimal" value={row.distanceKm ?? ''} onChange={(e) => onChange({ ...row, distanceKm: num(e.target.value) })} /></label>}
          {pace && <span className="tiny faint" style={{ alignSelf: 'flex-end', paddingBottom: 8 }}>配速 {Math.floor(pace)}′{String(Math.round((pace % 1) * 60)).padStart(2, '0')}″/公里</span>}
        </div>
      )}
    </div>
  );
}
const muscleShort: Record<Muscle, string> = { chest: '胸', back: '背', shoulders: '肩', biceps: '二头', triceps: '三头', quads: '股四头', hamstrings: '腘绳肌', glutes: '臀', calves: '小腿', core: '核心' };

export interface LoggerSeed { id?: string; date?: string; title?: string; note?: string; place: Place | null; minutes: number | null; rpe: number | null; exercises: ExerciseRow[] }

/** 记录训练: place, exercises with sets / reps / weight or time / distance / floors, effort; load previewed by the server. */
export function WorkoutLogger({ open, onClose, seed, last }: { open: boolean; onClose: () => void; seed?: LoggerSeed | null; last?: LoggerSeed | null }) {
  const ui = useUi();
  const { data: cat } = useApi<Catalogue>(open ? '/health/exercises' : null);
  const [date, setDate] = useState(localDate());
  const [place, setPlace] = useState<Place>('gym');
  const [rows, setRows] = useState<ExerciseRow[]>([]);
  const [minutes, setMinutes] = useState('');
  const [rpe, setRpe] = useState(6);
  const [note, setNote] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [picking, setPicking] = useState(true);
  const [preview, setPreview] = useState<{ load: SessionLoad; bodyWeight: TrainingData['bodyWeight'] } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setDate(seed?.date ?? localDate()); setPlace(seed?.place ?? 'gym'); setRows(seed?.exercises ? structuredClone(seed.exercises) : []);
    setMinutes(seed?.minutes ? String(seed.minutes) : ''); setRpe(seed?.rpe ?? 6); setNote(seed?.note ?? ''); setQuery(''); setCategory('all'); setPicking(!seed?.exercises?.length); setPreview(null);
  }, [open, seed]);
  const defs = useMemo(() => new Map((cat?.exercises ?? []).map((e) => [e.id, e])), [cat]);
  const body = useMemo(() => ({ date, place, minutes: num(minutes), rpe, note, exercises: rows.map((r) => ({ exerciseId: r.exerciseId, name: r.name, sets: r.sets, minutes: r.minutes ?? null, distanceKm: r.distanceKm ?? null, floors: r.floors ?? null })) }), [date, place, minutes, rpe, note, rows]);
  useEffect(() => {
    if (!open || !rows.length) { setPreview(null); return; }
    let live = true;
    const t = setTimeout(() => { void api<{ load: SessionLoad; bodyWeight: TrainingData['bodyWeight'] }>('/health/workouts/preview', { body }).then((r) => { if (live) setPreview(r); }).catch(() => { if (live) setPreview(null); }); }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [open, body, rows.length]);
  const list = (cat?.exercises ?? []).filter((e) => e.places.includes(place) && (category === 'all' || e.category === category) && (!query.trim() || e.label.includes(query.trim())));
  const add = (def: ExerciseDef) => { setRows((r) => [...r, newRow(def)]); setPicking(false); setQuery(''); };
  const save = async () => {
    if (!rows.length) { ui.toast('先添加至少一个动作', 'info'); return; }
    setBusy(true);
    try {
      if (seed?.id) await api(`/health/workouts/${seed.id}`, { method: 'PUT', body: { ...body, title: seed.title } });
      else await api('/health/workouts', { body });
      await invalidate('/health', '/journal', '/dashboard');
      ui.toast(seed?.id ? '已更新训练' : '已记录训练', 'success'); onClose();
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const p = preview?.load;
  return (
    <Dialog open={open} onClose={onClose} size="wide" title={seed?.id ? '编辑训练' : '记录训练'}
      description="训练量、消耗和负荷由系统按动作库和你的体重计算。"
      footer={<>
        <div className="logger-sum grow">
          {p ? <><span><Timer size={13} />{Math.round(p.minutes)} 分钟{p.minutesEstimated ? '（估）' : ''}</span><span><Flame size={13} />{p.kcal} kcal</span>{p.volumeKg > 0 && <span><Weight size={13} />{p.volumeKg.toLocaleString()} kg</span>}{p.load !== null && <span><TrendingUp size={13} />负荷 {p.load}</span>}</> : <span className="faint">添加动作后显示训练量</span>}
        </div>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={save} disabled={busy || !rows.length}>{busy ? <Spinner /> : <Check />}保存</button>
      </>}>
      <div className="logger-top">
        <Segmented label="训练场地" value={place} onChange={(v) => setPlace(v)} options={(['gym', 'home', 'outdoor'] as Place[]).map((k) => { const I = placeIcon[k]; return { value: k, label: placeName[k], icon: <I /> }; })} />
        <input className="input" type="date" aria-label="训练日期" value={date} max={localDate()} onChange={(e) => setDate(e.target.value)} style={{ width: 150 }} />
        {!seed?.id && last && !rows.length && <button className="btn btn-sm btn-ghost" onClick={() => { setPlace(last.place ?? place); setRows(structuredClone(last.exercises)); setMinutes(last.minutes ? String(last.minutes) : ''); setRpe(last.rpe ?? 6); setPicking(false); }}><Copy />照上次练的填</button>}
      </div>

      <div className="col gap-8">
        {rows.map((r, i) => <ExerciseEditor key={i} row={r} def={r.exerciseId ? defs.get(r.exerciseId) : undefined} onChange={(n) => setRows(rows.map((x, k) => (k === i ? n : x)))} onRemove={() => setRows(rows.filter((_, k) => k !== i))} />)}
      </div>

      {picking ? (
        <div className="ex-picker">
          <div className="row gap-8 wrap">
            <div className="search-box grow"><Search size={14} /><input className="input" placeholder="搜索动作，如 深蹲、卧推、爬楼梯" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="搜索动作" /></div>
            {rows.length > 0 && <button className="btn btn-sm btn-ghost" onClick={() => setPicking(false)}>收起</button>}
          </div>
          <div className="activity-grid">
            <button className="chip" aria-pressed={category === 'all'} onClick={() => setCategory('all')}>全部</button>
            {cat && (Object.keys(cat.categories) as Category[]).filter((c) => cat.exercises.some((e) => e.category === c && e.places.includes(place))).map((c) => <button key={c} className="chip" aria-pressed={category === c} onClick={() => setCategory(c)}>{cat.categories[c]}</button>)}
          </div>
          <div className="ex-options">
            {!cat && <Spinner />}
            {list.map((e) => <button key={e.id} className="ex-option" onClick={() => add(e)}><span className="small">{e.label}</span><span className="tiny faint">{e.primary.length ? e.primary.slice(0, 2).map((m) => muscleShort[m]).join('·') : cat?.categories[e.category]}</span></button>)}
            {cat && !list.length && query.trim() && <button className="ex-option" onClick={() => { setRows((r) => [...r, { exerciseId: null, name: query.trim(), sets: [], minutes: 20 }]); setPicking(false); setQuery(''); }}><span className="small">添加「{query.trim()}」</span><span className="tiny faint">动作库里没有，按时长估算</span></button>}
          </div>
        </div>
      ) : <button className="btn btn-soft" onClick={() => setPicking(true)}><Plus />添加动作</button>}

      {rows.length > 0 && (
        <>
          <Field label={<>用力程度（RPE）：<b>{rpe}</b> · {rpeWords[rpe]}</>} help="整场训练下来有多累。1 是几乎不费力，10 是一点都做不动了；它和时长相乘就是这次的训练负荷。">
            <input type="range" min={1} max={10} step={1} value={rpe} onChange={(e) => setRpe(Number(e.target.value))} aria-label="用力程度" />
          </Field>
          <div className="form-grid">
            <Field label="总时长（分钟，可选）" help={p && !minutes ? `不填按动作估算约 ${Math.round(p.minutes)} 分钟` : undefined}><input className="input" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="包括热身和组间休息" /></Field>
            <Field label="感受（可选）"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：右肩有点紧" /></Field>
          </div>
          {preview?.bodyWeight.source === 'reference' && <p className="tiny muted">还没有体重记录，自重动作的容量和消耗按 65 公斤估算。记一次体重后会更准。</p>}
        </>
      )}
    </Dialog>
  );
}

const sessionSeed = (s: Session): LoggerSeed | null => (s.input ? { id: s.id, date: s.date, title: s.title, note: s.note, place: s.input.place, minutes: s.input.minutes, rpe: s.input.rpe, exercises: s.input.exercises.map((x) => ({ ...x, sets: x.sets ?? [] })) } : null);
export const lastSeed = (sessions?: Session[]): LoggerSeed | null => {
  const s = sessions?.find((x) => x.input);
  return s?.input ? { place: s.input.place, minutes: s.input.minutes, rpe: s.input.rpe, exercises: s.input.exercises.map((x) => ({ ...x, sets: x.sets ?? [] })) } : null;
};

function SessionItem({ s, onEdit }: { s: Session; onEdit: (seed: LoggerSeed) => void }) {
  const ui = useUi();
  const [open, setOpen] = useState(false);
  const I = s.place ? placeIcon[s.place] : Dumbbell;
  const remove = async () => {
    if (!(await ui.confirm({ title: `删除训练「${s.title || '训练'}」？`, message: '会同时从日记里删除这条记录。', danger: true, confirmLabel: '删除' }))) return;
    try { await api(`/journal/${s.id}`, { method: 'DELETE' }); await invalidate('/health', '/journal', '/dashboard'); ui.toast('已删除', 'success'); } catch (e) { ui.error(e); }
  };
  const seed = sessionSeed(s);
  return (
    <div className="session">
      <button className="session-main" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="meal-ph tone-green"><I size={16} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="small strong truncate">{s.title || '训练'}</div>
          <div className="tiny faint">{short(s.date)}{s.place ? ` · ${placeName[s.place]}` : ''} · {Math.round(s.load.minutes)} 分钟{s.load.rpe ? ` · RPE ${s.load.rpe}${s.rpeEstimated ? '（估）' : ''}` : ''}{s.source === 'plan' ? ' · 按计划' : s.source === 'apple' ? ' · Apple' : s.source?.startsWith('kit:') ? ' · 生活模块' : ''}</div>
        </div>
        <div className="session-stats">
          <span className="small strong">{s.load.kcal} <span className="tiny faint">kcal</span></span>
          {s.load.volumeKg > 0 && <span className="tiny faint">{s.load.volumeKg.toLocaleString()} kg</span>}
        </div>
        <ChevronDown size={15} className="faint" style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
      </button>
      {open && (
        <div className="session-detail">
          {s.load.exercises.map((x, i) => (
            <div key={i} className="session-ex">
              <span className="small grow">{x.label}</span>
              <span className="tiny muted">{x.sets ? `${x.sets} 组${x.reps ? ` · ${x.reps} 次` : ''}` : ''}{x.topSet ? ` · 最重 ${x.topSet.weightKg}kg×${x.topSet.reps}` : ''}{x.distanceKm ? ` · ${x.distanceKm} 公里` : ''}{x.floors ? ` · ${x.floors} 层` : ''}{!x.sets && !x.distanceKm && !x.floors ? `${Math.round(x.minutes)} 分钟` : ''}{x.e1rm ? ` · 估算 1RM ${x.e1rm}kg` : ''}</span>
            </div>
          ))}
          {s.note && <p className="tiny muted" style={{ margin: '4px 0 0' }}>{s.note}</p>}
          <div className="row gap-6" style={{ marginTop: 6 }}>
            {seed ? <button className="btn btn-sm" onClick={() => onEdit(seed)}><Pencil />编辑</button> : <span className="tiny faint grow">这条是简单记录或导入的数据，只能删除。</span>}
            {seed && <button className="btn btn-sm btn-ghost" onClick={() => onEdit({ ...seed, id: undefined, date: undefined, title: undefined, note: undefined })}><Copy />再练一次</button>}
            <button className="btn btn-sm btn-ghost" style={{ marginLeft: 'auto' }} onClick={remove}><Trash2 />删除</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Small numbers row: this week's training. */
export function WeekStats({ w }: { w: TrainingData['summary']['week'] }) {
  return (
    <div className="kpi-row">
      <div className="kpi"><span className="tiny faint">本周训练</span><b>{w.sessions}<small> 次</small></b><span className="tiny muted">力量 {w.strengthSessions} · 有氧 {w.cardioSessions}</span></div>
      <div className="kpi"><span className="tiny faint">时长</span><b>{w.minutes}<small> 分钟</small></b><span className="tiny muted">中高强度 {w.activeMin} 分钟</span></div>
      <div className="kpi"><span className="tiny faint">运动消耗</span><b>{w.kcal.toLocaleString()}<small> kcal</small></b><span className="tiny muted">不含基础代谢</span></div>
      <div className="kpi"><span className="tiny faint">力量容量</span><b>{w.volumeKg >= 10000 ? `${Math.round(w.volumeKg / 100) / 10}` : w.volumeKg.toLocaleString()}<small>{w.volumeKg >= 10000 ? ' 吨' : ' kg'}</small></b><span className="tiny muted">次数 × 重量</span></div>
      <div className="kpi"><span className="tiny faint">训练负荷</span><b>{w.load.toLocaleString()}</b><span className="tiny muted">RPE × 分钟{w.unknownLoadSessions ? `，${w.unknownLoadSessions} 次缺 RPE` : ''}</span></div>
    </div>
  );
}

/** 训练 tab: this week, load trend, muscles, lifts, and the session log. */
export function TrainingPanel({ target }: { target?: number | null }) {
  const { data } = useApi<TrainingData>('/health/training?days=28');
  const [logger, setLogger] = useState<LoggerSeed | null | undefined>(undefined);
  if (!data) return <div className="card card-pad"><Spinner /></div>;
  const s = data.summary;
  const zone = zoneInfo[s.acwr.zone];
  const muscles = (Object.keys(muscleShort) as Muscle[]);
  const maxSets = Math.max(target ?? 10, ...muscles.map((m) => s.week.muscleSets[m] ?? 0));
  const today = localDate();
  const recovering = (m: Muscle) => { const d = s.lastTrained[m]; if (!d) return false; return (Date.parse(today) - Date.parse(d)) / 86_400_000 < 2; };
  return (
    <>
      <div className="row between wrap gap-8" style={{ marginBottom: 12 }}>
        <div><h2 style={{ fontSize: 16, margin: 0 }}>训练</h2><p className="tiny faint" style={{ margin: '2px 0 0' }}>健身房、居家、户外都能记；数字由系统计算，不由 AI 估。</p></div>
        <button className="btn btn-primary" onClick={() => setLogger(null)}><Plus />记录训练</button>
      </div>
      <WeekStats w={s.week} />
      <div className="health-grid" style={{ marginTop: 14 }}>
        <section className="card card-pad">
          <div className="row between"><h3 className="sec-h" style={{ margin: 0 }}><TrendingUp size={16} />负荷变化</h3><span className={`badge ${zone.tone}`}>{zone.label}</span></div>
          <BarChart label="每周训练负荷" data={s.weeks.map((w, i) => ({ label: i === 7 ? '本周' : short(w.from), value: w.load || null, hint: `${w.from} 至 ${w.to} · ${w.sessions} 次 · ${w.minutes} 分钟` }))} target={s.acwr.chronic} unit="" color="var(--series-3)" height={130} />
          <p className="tiny muted" style={{ margin: 0 }}>{zone.text}{s.acwr.ratio !== null ? ` 本周 ${s.acwr.acute}，近 4 周平均 ${s.acwr.chronic}（虚线），比值 ${s.acwr.ratio}。` : ''}</p>
          {s.monotony.high && <p className="tiny" style={{ color: 'var(--amber)', margin: '6px 0 0' }}>单调度 {s.monotony.value}：这周每天强度都差不多。安排轻重交替，再留一个完整休息日。</p>}
        </section>
        <section className="card card-pad">
          <h3 className="sec-h"><Dumbbell size={16} />本周各肌群组数</h3>
          <div className="col gap-6">
            {muscles.map((m) => {
              const v = s.week.muscleSets[m] ?? 0;
              return (
                <div key={m} className="muscle-row">
                  <span className="small">{muscleShort[m]}</span>
                  <div className="macro-track grow" style={{ marginTop: 0 }}><span style={{ width: `${Math.min(100, (v / maxSets) * 100)}%`, background: target && v >= target ? 'var(--status-good)' : 'var(--series-1)' }} /></div>
                  <span className="tiny" style={{ width: 30, textAlign: 'right' }}>{v}</span>
                  {recovering(m) ? <span className="badge badge-amber" title="48 小时内练过">恢复中</span> : <span style={{ width: 46 }} />}
                </div>
              );
            })}
          </div>
          <p className="tiny faint" style={{ margin: '8px 0 0' }}>主练肌群每组记 1，协同肌群记 0.5。{target ? `你的目标是每个主要肌群每周至少 ${target} 组（绿色是已达到）。` : '增肌通常需要每个肌群每周 10 组以上。'}</p>
        </section>
        <section className="card card-pad">
          <h3 className="sec-h"><Weight size={16} />力量进步</h3>
          {s.lifts.length ? (
            <div className="col gap-2">
              {s.lifts.map((l) => (
                <div key={l.exerciseId} className="source-row">
                  <span className="small grow">{l.label}</span>
                  <span className="tiny faint">{l.top.weightKg}kg × {l.top.reps}</span>
                  <span className="small strong" style={{ width: 70, textAlign: 'right' }}>{l.best} kg</span>
                  <span className="tiny" style={{ width: 54, textAlign: 'right', color: l.change === null ? 'var(--text-3)' : l.change > 0 ? 'var(--status-good)' : l.change < 0 ? 'var(--status-serious)' : 'var(--text-3)' }}>{l.change === null ? '新' : `${l.change > 0 ? '+' : ''}${l.change}`}</span>
                </div>
              ))}
              <p className="tiny faint" style={{ margin: '6px 0 0' }}>估算 1RM（Epley 公式，用 12 次以内的组），对比之前 4 周的最好成绩。</p>
            </div>
          ) : <Empty compact icon={<Weight />} title="还没有带重量的记录">记几组带重量的动作，这里会显示估算最大重量和进步。</Empty>}
        </section>
      </div>
      <section className="card card-pad" style={{ marginTop: 14 }}>
        <div className="row between"><h3 className="sec-h" style={{ margin: 0 }}><Timer size={16} />最近 4 周</h3><span className="tiny faint">{data.sessions.length} 次</span></div>
        <div className="col" style={{ marginTop: 8 }}>
          {data.sessions.map((x) => <SessionItem key={x.id} s={x} onEdit={(seed) => setLogger(seed)} />)}
          {!data.sessions.length && <Empty icon={<Dumbbell />} title="还没有训练记录" action={<button className="btn btn-sm btn-primary" onClick={() => setLogger(null)}><Plus />记第一次</button>}>跑步、深蹲、爬楼梯、器械都可以记，组数、重量、距离、楼层都会算进训练量。</Empty>}
        </div>
      </section>
      <WorkoutLogger open={logger !== undefined} onClose={() => setLogger(undefined)} seed={logger} last={lastSeed(data.sessions)} />
    </>
  );
}
