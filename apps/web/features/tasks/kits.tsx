'use client';
import { Bot, CalendarHeart, Droplets, Dumbbell, Flame, Hourglass, Moon, Plus, Scale, Settings2, ShoppingCart, Sparkles, TrendingUp, Undo2, Wand2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Field, Progress, Spinner, Switch } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import { localDate } from '@/lib/format';

interface KitField { key: string; label: string; type: 'number' | 'text' | 'time' | 'weekdays' | 'exercises' | 'select' | 'list'; default: unknown; options?: { value: string; label: string }[]; help?: string; min?: number; max?: number }
interface Kit { id: string; label: string; tagline: string; origin: string; fields: KitField[]; enabled: boolean; config: Record<string, any>; openTasks: number; streak: number }
interface Price { id: string; label: string; unit: string; price: number; note: string }
interface DateRef { id: string; title: string; kind: 'deadline' | 'anniversary'; due: string; inDays: number; together?: number }
interface InvalidDeadline { title: string; date: string; reason: string }
interface Lifestyle { kits: Kit[]; exercises: { id: string; label: string; dose: string }[]; water: { today: number | null; goal: number | null; invalidRecords?: number }; prices: Price[]; today: Record<string, { total: number; done: number; next: string | null }>; invested: number | null; investedInvalidRecords?: number; dates: DateRef[] }
interface WaterLogResult { water: { logged: true; today: number | null; invalidRecords: number; goal: number | null }; habit: { status: 'completed' | 'not_due' } | { status: 'failed'; taskId: string } }

const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

function showWaterResult(r: WaterLogResult, goal: number | null, ui: ReturnType<typeof useUi>) {
  if (r.habit.status === 'completed') ui.toast(`今天喝够 ${goal ?? r.water.goal ?? ''} ml 了`, 'success');
  // Narrowing on r.habit does not reach the closure below, so the task id is captured while it is known.
  const failedTaskId = r.habit.status === 'failed' ? r.habit.taskId : null;
  if (failedTaskId) ui.toast('饮水已记录，习惯打卡失败。可单独重试打卡，不会重复记录饮水。', 'error', {
    label: '重试打卡', onClick: () => {
      void api(`/tasks/${failedTaskId}`, { method: 'PATCH', body: { status: 'done' } })
        .then(() => invalidate('/lifestyle', '/tasks', '/dashboard'))
        .then(() => ui.toast('习惯已打卡', 'success'))
        .catch((e) => ui.error(e));
    },
  });
}

function KitForm({ kit, exercises, onSaved }: { kit: Kit; exercises: Lifestyle['exercises']; onSaved: () => void }) {
  const ui = useUi();
  const [config, setConfig] = useState<Record<string, any>>(kit.config);
  const [busy, setBusy] = useState(false);
  useEffect(() => setConfig(kit.config), [kit.config]);
  const set = (k: string, v: unknown) => setConfig((c) => ({ ...c, [k]: v }));
  const save = async (enabled: boolean) => {
    setBusy(true);
    try {
      await api(`/lifestyle/kits/${kit.id}`, { method: 'PUT', body: { enabled, config } });
      await invalidate('/lifestyle', '/tasks', '/dashboard');
      ui.toast(enabled ? `「${kit.label}」已开启，待办已经排好` : `「${kit.label}」已关闭，没完成的待办已移除`, 'success');
      onSaved();
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="kit-form col gap-12">
      {kit.fields.map((f) => (
        <Field key={f.key} label={f.label} help={f.help}>
          {f.type === 'exercises' ? (
            <div className="row wrap gap-6">{exercises.map((e) => {
              const on = (config[f.key] as string[]).includes(e.id);
              return <button key={e.id} type="button" className="chip" aria-pressed={on} title={e.dose} onClick={() => set(f.key, on ? (config[f.key] as string[]).filter((x) => x !== e.id) : [...config[f.key], e.id])}>{e.label}</button>;
            })}</div>
          ) : f.type === 'weekdays' ? (
            <div className="row wrap gap-6">{weekdays.map((w, i) => {
              const on = (config[f.key] as number[]).includes(i);
              return <button key={i} type="button" className="chip" aria-pressed={on} aria-label={`周${w}`} onClick={() => set(f.key, on ? (config[f.key] as number[]).filter((x) => x !== i) : [...config[f.key], i])}>周{w}</button>;
            })}</div>
          ) : f.type === 'select' ? (
            <select className="input input-sm" value={String(config[f.key])} onChange={(e) => set(f.key, e.target.value)}>{f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
          ) : f.type === 'list' ? (
            <textarea className="textarea" rows={4} value={(config[f.key] as string[]).join('\n')} onChange={(e) => set(f.key, e.target.value.split('\n'))} />
          ) : (
            <input className="input input-sm" type={f.type === 'number' ? 'number' : f.type === 'time' ? 'time' : 'text'} min={f.min} max={f.max} value={config[f.key] ?? ''} onChange={(e) => set(f.key, f.type === 'number' ? Number(e.target.value) : e.target.value)} />
          )}
        </Field>
      ))}
      <div className="row gap-8">
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => save(true)}>{busy ? <Spinner /> : null}{kit.enabled ? '保存并重排待办' : '开启'}</button>
        {kit.enabled && <button className="btn btn-sm" disabled={busy} onClick={() => save(false)}>关闭</button>}
      </div>
    </div>
  );
}

/** 生活模块: pick the routines you want; each one writes its own repeating to-dos. */
export function KitsPanel() {
  const { data } = useApi<Lifestyle>('/lifestyle');
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <div className="col" style={{ marginTop: 12 }}><Spinner /></div>;
  return (
    <div className="kits col gap-12">
      <p className="small muted">开启一个模块，它会按你的设置排好重复的待办；完成薄肌动作会自动记一笔运动，完成定投会记一笔账。关闭模块只移除还没完成的待办，完成记录都保留。</p>
      {data.kits.map((k) => (
        <section key={k.id} className={`card kit-card${k.enabled ? ' on' : ''}`}>
          <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
            <div className="grow">
              <div className="row gap-8 wrap"><span className="strong">{k.label}</span>{k.enabled && <span className="badge badge-green">已开启 · {k.openTasks} 项</span>}{k.streak > 0 && <span className="badge badge-amber"><Flame />连续 {k.streak}</span>}</div>
              <div className="small" style={{ marginTop: 2 }}>{k.tagline}</div>
              <div className="tiny faint" style={{ marginTop: 2 }}>{k.origin}</div>
            </div>
            {k.fields.length ? <button className="btn btn-sm" onClick={() => setOpen(open === k.id ? null : k.id)}>{open === k.id ? '收起' : k.enabled ? '设置' : '设置并开启'}</button>
              : <Switch checked={k.enabled} label={`开启「${k.label}」`} onChange={(v) => void api(`/lifestyle/kits/${k.id}`, { method: 'PUT', body: { enabled: v } }).then(() => invalidate('/lifestyle', '/tasks', '/dashboard'))} />}
          </div>
          {open === k.id && <KitForm kit={k} exercises={data.exercises} onSaved={() => setOpen(null)} />}
        </section>
      ))}
      <PricesEditor prices={data.prices} />
    </div>
  );
}

/** Reference prices for the journal's money converter. */
function PricesEditor({ prices }: { prices: Price[] }) {
  const ui = useUi();
  const [list, setList] = useState(prices);
  const [busy, setBusy] = useState(false);
  useEffect(() => setList(prices), [prices]);
  const save = async () => {
    setBusy(true);
    try { await api('/lifestyle/prices', { method: 'PUT', body: list }); await invalidate('/lifestyle'); ui.toast('参考价已保存', 'success'); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <section className="card kit-card">
      <div className="strong">记账换算的参考价</div>
      <div className="small muted" style={{ margin: '2px 0 10px' }}>日记里攒下和花掉的钱会换算成这些东西。价格会变，按你看到的改。</div>
      <div className="col gap-6">{list.map((p, i) => (
        <div key={p.id} className="row gap-8 wrap">
          <span className="small" style={{ width: 130 }}>{p.label}</span>
          <input className="input input-sm" type="number" min="1" style={{ width: 120 }} value={p.price} aria-label={`${p.label}的价格`} onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, price: Number(e.target.value) } : x)))} />
          <span className="tiny faint">元 / {p.unit}　{p.note}</span>
        </div>
      ))}</div>
      <div style={{ marginTop: 10 }}><button className="btn btn-sm" disabled={busy || list.some((p) => !(p.price > 0))} onClick={save}>{busy ? <Spinner /> : null}保存参考价</button></div>
    </section>
  );
}

/** 喝大水 progress with one-tap glasses; reaching the goal ticks the day's habit. */
export function WaterCard() {
  const ui = useUi();
  const { data } = useApi<Lifestyle>('/lifestyle');
  const [busy, setBusy] = useState(false);
  if (!data?.water.goal) return null;
  const { today, goal, invalidRecords } = data.water;
  const progress = today == null || invalidRecords ? null : Math.round(Math.min(1, today / goal) * 100);
  const add = async (ml: number) => {
    setBusy(true);
    try {
      const r = await api<WaterLogResult>('/lifestyle/water', { body: { ml } });
      await invalidate('/lifestyle', '/tasks', '/dashboard', '/health');
      showWaterResult(r, goal, ui);
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="card water-card">
      <Droplets size={18} className="water-icon" />
      <div className="grow">
        <div className="row between"><span className="small strong">喝大水</span><span className="tiny muted">{today == null ? '未知' : `${invalidRecords ? '已知 ' : ''}${today}`} / {goal} ml{invalidRecords ? ` · ${invalidRecords} 条无效` : ''}</span></div>
        {progress !== null && <div style={{ marginTop: 6 }}><Progress value={progress} tone={progress >= 100 ? 'green' : undefined} /></div>}
      </div>
      <div className="row gap-6">
        <button className="btn btn-sm" disabled={busy} onClick={() => add(250)}>+250</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => add(500)}>+500</button>
        <button className="btn btn-sm btn-ghost" disabled={busy || today == null || today <= 0} onClick={() => add(-250)} aria-label="撤回 250 毫升">−</button>
      </div>
    </div>
  );
}

interface Draft { title: string; category: string; original: { date: string; time: string; zone: string }; local: { date: string; time: string; zone: string; shifted: boolean; unresolved?: boolean; warning?: string }; past: boolean }
const categoryLabel: Record<string, string> = { conference: '学术会议', exam: '考试', work: '工作', study: '学习', other: '其他' };

/** Deadlines (雅思、学术会议、工作学习) and anniversaries; a pasted notice is read by AI, the time zones by code. */
export function DatesTools() {
  const ui = useUi();
  const [mode, setMode] = useState<'deadline' | 'anniversary' | 'paste' | null>(null);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(localDate());
  const [category, setCategory] = useState('exam');
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [invalidDrafts, setInvalidDrafts] = useState<InvalidDeadline[]>([]);
  const batchRequest = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reset = () => { setMode(null); setTitle(''); setText(''); setDrafts(null); setInvalidDrafts([]); batchRequest.current = null; };
  const create = async (body: Record<string, unknown>) => api('/tasks', { body });
  const submit = async () => {
    setBusy(true);
    try {
      if (mode === 'deadline') await create({ title, dueDate: date, kind: 'deadline', meta: { category } });
      if (mode === 'anniversary') await create({ title: title || '在一起', kind: 'anniversary', meta: { since: date } });
      await invalidate('/tasks', '/dashboard');
      reset();
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const extract = async () => {
    setBusy(true);
    try { const next = await api<{ drafts: Draft[]; invalid?: InvalidDeadline[] }>('/lifestyle/deadlines/extract', { body: { text } }); batchRequest.current = null; setDrafts(next.drafts); setInvalidDrafts(next.invalid ?? []); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const addDrafts = async () => {
    batchRequest.current ??= crypto.randomUUID();
    setBusy(true);
    try {
      await api('/tasks/batch', { method: 'POST', body: { requestId: batchRequest.current, items: drafts!.filter((x) => !x.past).map((d) => ({ title: d.title, dueDate: d.local.date, kind: 'deadline', notes: `原文：${d.original.date} ${d.original.time} ${d.original.zone}，${d.local.unresolved ? '尚未换算，按原文保存' : '换算为北京时间'} ${d.local.date} ${d.local.time}`, meta: { category: d.category, time: d.local.time, originalZone: d.original.zone, timezoneUnresolved: Boolean(d.local.unresolved) } })) } });
      await invalidate('/tasks', '/dashboard');
      ui.toast(`已添加 ${drafts!.filter((x) => !x.past).length} 个截止日期`, 'success');
      reset();
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="card dates-tools">
      <div className="row wrap gap-8">
        <button className="btn btn-sm" aria-pressed={mode === 'deadline'} onClick={() => setMode('deadline')}><Hourglass />加截止日期</button>
        <button className="btn btn-sm" aria-pressed={mode === 'anniversary'} onClick={() => setMode('anniversary')}><CalendarHeart />加纪念日</button>
        <button className="btn btn-sm" aria-pressed={mode === 'paste'} onClick={() => setMode('paste')}><Wand2 />粘贴通知，AI 读出截止日期</button>
      </div>
      {(mode === 'deadline' || mode === 'anniversary') && (
        <div className="row wrap gap-8" style={{ marginTop: 12, alignItems: 'flex-end' }}>
          <Field label={mode === 'deadline' ? '是什么' : '叫什么'}><input className="input input-sm" value={title} placeholder={mode === 'deadline' ? '例如：雅思考试、CVPR 全文截止、季度汇报' : '例如：在一起、结婚、第一次约会'} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label={mode === 'deadline' ? '截止日期' : '开始的那一天'}><input className="input input-sm" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          {mode === 'deadline' && <Field label="类型"><select className="input input-sm" value={category} onChange={(e) => setCategory(e.target.value)}>{Object.entries(categoryLabel).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>}
          <button className="btn btn-sm btn-primary" disabled={busy || (mode === 'deadline' && !title.trim())} onClick={submit}><Plus />添加</button>
        </div>
      )}
      {mode === 'paste' && (
        <div className="col gap-8" style={{ marginTop: 12 }}>
          <textarea className="textarea" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="粘贴会议征稿通知（Call for Papers）、雅思考位通知或项目排期。AI 会抄出每个截止时间，AoE、PST 等时区由程序换算成北京时间。" />
          <div><button className="btn btn-sm" disabled={busy || text.trim().length < 10} onClick={extract}>{busy ? <Spinner /> : <Sparkles />}读出截止日期</button></div>
          {drafts && (drafts.length || invalidDrafts.length ? (
            <div className="col gap-6">
              {invalidDrafts.map((d, i) => <div key={`invalid-${i}`} className="small row gap-8 wrap"><span className="badge badge-red">日期无效</span><b>{d.title}</b><span>{d.date || '日期缺失'}</span><span className="tiny faint">{d.reason}</span></div>)}
              {drafts.map((d, i) => <div key={i} className="small row gap-8 wrap"><span className="badge">{categoryLabel[d.category] ?? '其他'}</span><b>{d.title}</b><span>{d.local.unresolved ? `原文时区 ${d.original.zone}` : '北京时间'} {d.local.date} {d.local.time}</span>{d.local.warning && <span className="tiny faint">{d.local.warning}</span>}{d.local.shifted && <span className="tiny faint">原文 {d.original.date} {d.original.time} {d.original.zone}</span>}{d.past && <span className="badge badge-red">已过</span>}</div>)}
              {drafts.length > 0 && <div><button className="btn btn-sm btn-primary" disabled={busy || drafts.every((d) => d.past)} onClick={addDrafts}>全部添加</button></div>}
            </div>
          ) : <p className="small muted">没有读到明确的日期，可以手动添加。</p>)}
        </div>
      )}
    </div>
  );
}


const kitIcon: Record<string, typeof Dumbbell> = { boji: Dumbbell, dashui: Droplets, dajiao: Moon, sam: ShoppingCart, dingtou: TrendingUp, ai: Bot, jianzhi: Scale };
const weekday = (d: string) => `周${weekdays[new Date(`${d}T00:00:00`).getDay()]}`;
const when = (d: string | null) => {
  if (!d) return '';
  const diff = Math.round((new Date(`${d}T00:00:00`).getTime() - new Date(`${localDate()}T00:00:00`).getTime()) / 86_400_000);
  return diff <= 0 ? '今天' : diff === 1 ? '明天' : diff < 7 ? weekday(d) : `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;
};

/**
 * The 今天 dashboard in 待办: one small card per life module. A card that is off switches on with its defaults in one
 * tap; a card that is on shows today's state and its one-tap action.
 */
export function KitTiles({ onOpenKits, onOpenHabits, onOpenDates, compact }: { onOpenKits: () => void; onOpenHabits: () => void; onOpenDates: () => void; compact?: boolean }) {
  const ui = useUi();
  const { data } = useApi<Lifestyle>('/lifestyle');
  const [busy, setBusy] = useState<string | null>(null);
  if (!data) return <div className="kit-tiles">{[0, 1, 2, 3].map((i) => <div key={i} className="kit-tile skeleton" />)}</div>;
  const enable = async (k: Kit) => {
    setBusy(k.id);
    try {
      await api(`/lifestyle/kits/${k.id}`, { method: 'PUT', body: { enabled: true, config: k.config } });
      await invalidate('/lifestyle', '/tasks', '/dashboard');
      ui.toast(`「${k.label}」已开启，按默认设置排好了待办`, 'success', { label: '调整', onClick: onOpenKits });
    } catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  /** The undo arrow: switch the module off again, with a toast that switches it back on. */
  const undo = async (k: Kit) => {
    setBusy(k.id);
    try {
      await api(`/lifestyle/kits/${k.id}`, { method: 'PUT', body: { enabled: false, config: k.config } });
      await invalidate('/lifestyle', '/tasks', '/dashboard');
      ui.toast(`已撤回「${k.label}」，没完成的待办已移除`, 'info', { label: '重新开启', onClick: () => void api(`/lifestyle/kits/${k.id}`, { method: 'PUT', body: { enabled: true, config: k.config } }).then(() => invalidate('/lifestyle', '/tasks', '/dashboard')) });
    } catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const water = async (ml: number) => {
    setBusy('dashui');
    try {
      const r = await api<WaterLogResult>('/lifestyle/water', { body: { ml } });
      await invalidate('/lifestyle', '/tasks', '/dashboard', '/health');
      showWaterResult(r, data.water.goal, ui);
    } catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const status = (k: Kit) => {
    const t = data.today?.[k.id];
    if (k.id === 'dashui') return `${data.water.today == null ? '未知' : `${data.water.invalidRecords ? '已知 ' : ''}${data.water.today}`} / ${data.water.goal ?? '目标未知'} ml${data.water.invalidRecords ? ` · ${data.water.invalidRecords} 条无效` : ''}`;
    if (k.id === 'dingtou') return `累计 ${data.invested === null ? '无法计算' : `${data.investedInvalidRecords ? '已知 ' : ''}${data.invested.toLocaleString('zh-CN')} 元`}${data.investedInvalidRecords ? ` · ${data.investedInvalidRecords}条金额待补` : ''} · 下次${when(t?.next ?? null)}`;
    if (k.id === 'dajiao') return `${k.config.bedtime} 前上床${t?.total ? (t.done ? ' · 已打卡' : '') : ''}`;
    if (t?.total) return `今天 ${t.done}/${t.total}`;
    return t?.next ? `下次${when(t.next)}` : '';
  };
  const next = data.dates?.find((d) => d.kind === 'deadline');
  const anni = data.dates?.find((d) => d.kind === 'anniversary');
  const on = data.kits.filter((k) => k.enabled);
  const off = data.kits.filter((k) => !k.enabled);
  // On the home page only the active modules show; with none active, one line points to where they are switched on.
  if (compact && !on.length) return <button className="kit-hint small muted" onClick={onOpenKits}><Sparkles size={14} />开启薄肌、喝大水、睡大觉等生活模块，每天的提醒会出现在这里</button>;
  return (
    <div className={`kit-tiles${compact ? ' compact' : ''}`}>
      {(compact ? on : [...on, ...off]).map((k) => {
        const Icon = kitIcon[k.id] ?? Sparkles;
        const t = data.today?.[k.id];
        const pct = k.id === 'dashui' ? (data.water.today == null || data.water.invalidRecords || data.water.goal == null || data.water.goal <= 0 ? null : Math.round(Math.min(1, data.water.today / data.water.goal) * 100)) : t?.total ? Math.round((t.done / t.total) * 100) : null;
        if (!k.enabled) return (
          <button key={k.id} className="kit-tile off" onClick={() => enable(k)} disabled={busy === k.id} title={`${k.tagline}。点击按默认设置开启`}>
            <span className="kit-tile-head"><Icon size={15} /><span className="strong">{k.label}</span></span>
            <span className="tiny kit-tile-cta">{busy === k.id ? <Spinner /> : <Plus size={12} />}一键开启</span>
          </button>
        );
        return (
          <div key={k.id} className={`kit-tile on${pct === 100 ? ' complete' : ''}`}>
            {!compact && <button className="kit-tile-undo" onClick={() => undo(k)} disabled={busy === k.id} aria-label={`撤回：关闭「${k.label}」`} title="撤回：关闭这个模块"><Undo2 size={13} /></button>}
            <button className="kit-tile-main" onClick={k.id === 'dashui' ? undefined : onOpenHabits} tabIndex={k.id === 'dashui' ? -1 : 0}>
              <span className="kit-tile-head"><Icon size={16} /><span className="strong">{k.label}</span>{k.streak > 0 && <span className="badge badge-amber"><Flame />{k.streak}</span>}</span>
              <span className="small">{status(k)}</span>
              {pct !== null && <Progress value={pct} tone={pct === 100 ? 'green' : undefined} />}
            </button>
            {k.id === 'dashui' && (
              <span className="row gap-4">
                <button className="btn btn-sm" disabled={busy === 'dashui'} onClick={() => water(250)}>+250</button>
                <button className="btn btn-sm" disabled={busy === 'dashui'} onClick={() => water(500)}>+500</button>
              </span>
            )}
          </div>
        );
      })}
      {!compact && <>
      <button className="kit-tile on" onClick={onOpenDates}>
        <span className="kit-tile-head"><Hourglass size={16} /><span className="strong">截止日期</span></span>
        <span className="small clamp-2">{next ? `${next.title} · ${next.inDays <= 0 ? '今天' : `还剩 ${next.inDays} 天`}` : '雅思、会议投稿、工作 deadline'}</span>
        {!next && <span className="tiny kit-tile-cta"><Plus size={12} />添加</span>}
      </button>
      <button className="kit-tile on" onClick={onOpenDates}>
        <span className="kit-tile-head"><CalendarHeart size={16} /><span className="strong">纪念日</span></span>
        <span className="small clamp-2">{anni ? `${anni.title} · 第 ${anni.together} 天 · ${anni.inDays === 0 ? '就是今天' : `还有 ${anni.inDays} 天`}` : '在一起第几天、下一个整数日'}</span>
        {!anni && <span className="tiny kit-tile-cta"><Plus size={12} />添加</span>}
      </button>
      <button className="kit-tile settings" onClick={onOpenKits} aria-label="设置生活模块"><Settings2 size={16} /><span className="small">设置模块</span></button>
      </>}
    </div>
  );
}
