'use client';
import { ChevronLeft, ChevronRight, Dumbbell, Moon, NotebookPen, Smile, Sparkles, Trash2, Utensils, Wallet, Wand2, BookOpen } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { readDraft, useDraftSaver, writeDraft } from '@/lib/draft';
import { ModelChip } from '@/components/model-picker';
import { Empty, Markdown, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { moods } from '@/features/journal/mood';
import { api, invalidate, useApi } from '@/lib/api';
import { addDays, clock, localDate, longDate } from '@/lib/format';
import { SuggestFlow } from '@/features/workflows/suggestions';
import type { JournalEntry, JournalKind, ModelRef } from '@/lib/types';

const kinds: { id: JournalKind; label: string; icon: typeof NotebookPen; tone: string; placeholder: string }[] = [
  { id: 'note', label: '笔记', icon: NotebookPen, tone: 'accent', placeholder: '记下想法、发生的事或任何灵感…' },
  { id: 'meal', label: '饮食', icon: Utensils, tone: 'amber', placeholder: '吃了什么？例如：午饭一碗牛肉面加一个卤蛋' },
  { id: 'workout', label: '运动', icon: Dumbbell, tone: 'green', placeholder: '做了什么运动？感觉如何？' },
  { id: 'sleep', label: '睡眠', icon: Moon, tone: 'purple', placeholder: '睡得怎么样？' },
  { id: 'mood', label: '心情', icon: Smile, tone: 'pink', placeholder: '为什么是这个心情？' },
  { id: 'money', label: '记账', icon: Wallet, tone: 'teal', placeholder: '花在哪、为什么攒？例如：山姆买了一周的菜' },
];
const directions = [{ value: 'spend', label: '花钱' }, { value: 'save', label: '攒钱' }, { value: 'invest', label: '定投' }];
const kindMeta = Object.fromEntries([...kinds, { id: 'reflection', label: '复盘', icon: Sparkles, tone: 'teal', placeholder: '' }].map((k) => [k.id, k]));

function Composer({ date }: { date: string }) {
  const ui = useUi();
  const [kind, setKind] = useState<JournalKind>('note');
  const [body, setBody] = useState('');
  const [data, setData] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [model, setModel] = useState<ModelRef | null>(null);
  const set = (k: string, v: unknown) => setData((d) => ({ ...d, [k]: v }));
  // What was typed but not saved is kept on this device per day, and comes back after a reload or leaving the page.
  const draftKey = `journal:${date}`;
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const draft = readDraft<{ kind: JournalKind; body: string; data: Record<string, any> }>(draftKey);
    if (draft && (draft.body || Object.keys(draft.data ?? {}).length)) { setKind(draft.kind); setBody(draft.body ?? ''); setData(draft.data ?? {}); setRestored(true); }
    else { setRestored(false); }
  }, [draftKey]);
  const draftValue = useMemo(() => ({ kind, body, data }), [kind, body, data]);
  useDraftSaver(draftKey, draftValue, !body.trim() && !Object.keys(data).length);

  const estimate = async () => {
    if (body.trim().length < 2) return ui.toast('先描述一下吃了什么');
    setEstimating(true);
    try {
      const result = await api<{ kcal: number; proteinG: number; carbsG: number; fatG: number; confidence: string; note?: string; items: { name: string; kcal: number }[] }>('/journal/estimate-meal', { body: { description: body, model } });
      setData((d) => ({ ...d, kcal: result.kcal, proteinG: result.proteinG, carbsG: result.carbsG, fatG: result.fatG, estimate: { confidence: result.confidence, note: result.note, items: result.items } }));
    } catch (e) { ui.error(e); } finally { setEstimating(false); }
  };

  const save = async () => {
    if (!body.trim() && !Object.keys(data).length) return;
    setBusy(true);
    try {
      if (kind === 'money' && !(Number(data.amount) > 0)) { setBusy(false); return ui.toast('先填金额'); }
      const payload = kind === 'money' ? { direction: 'spend', ...data } : data;
      const title = kind === 'money' ? `${directions.find((d) => d.value === payload.direction)?.label}${data.category ? ` · ${data.category}` : ''} ${data.amount} 元` : kind === 'workout' && data.activity ? `${data.activity}${data.minutes ? ` ${data.minutes} 分钟` : ''}` : kind === 'sleep' && data.hours ? `睡了 ${data.hours} 小时` : kind === 'mood' && data.mood ? `心情：${moods.find((m) => m.value === data.mood)?.label}` : '';
      await api('/journal', { body: { date, kind, title, body, data: payload } });
      setBody(''); setData({}); setRestored(false); writeDraft(draftKey, null);
      await invalidate('/journal', '/dashboard');
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };

  const meta = kindMeta[kind];
  return (
    <div className="card composer">
      <div className="row wrap gap-6" style={{ marginBottom: 8 }}>
        {kinds.map(({ id, label, icon: Icon }) => <button key={id} className="chip" aria-pressed={kind === id} onClick={() => { setKind(id); setData({}); }}><Icon />{label}</button>)}
      </div>
      {restored && <div className="row gap-6 small muted" role="status" style={{ marginBottom: 8 }}>已恢复上次没保存的内容<button className="btn btn-ghost btn-sm" onClick={() => { setBody(''); setData({}); setRestored(false); writeDraft(draftKey, null); }}>清空</button></div>}
      {kind === 'mood' && (
        <div className="mood-row" style={{ margin: '6px 0' }}>
          {moods.map((m) => <button key={m.value} className="mood" aria-pressed={data.mood === m.value} onClick={() => set('mood', m.value)} title={m.label}><span>{m.emoji}</span></button>)}
        </div>
      )}
      {kind === 'sleep' && (
        <div className="composer-fields">
          <label className="field"><span className="label">睡眠时长（小时）</span><input className="input" type="number" step="0.5" min="0" max="24" value={data.hours ?? ''} onChange={(e) => set('hours', e.target.value ? Number(e.target.value) : undefined)} /></label>
          <label className="field"><span className="label">质量（1-5）</span><input className="input" type="number" min="1" max="5" value={data.quality ?? ''} onChange={(e) => set('quality', e.target.value ? Number(e.target.value) : undefined)} /></label>
          <label className="field"><span className="label">入睡时间</span><input className="input" type="time" value={data.bedtime ?? ''} onChange={(e) => set('bedtime', e.target.value)} /></label>
        </div>
      )}
      {kind === 'money' && (
        <div className="composer-fields">
          <label className="field"><span className="label">类型</span><select className="input" value={data.direction ?? 'spend'} onChange={(e) => set('direction', e.target.value)}>{directions.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}</select></label>
          <label className="field"><span className="label">金额（元）</span><input className="input" type="number" min="0" step="0.01" value={data.amount ?? ''} onChange={(e) => set('amount', e.target.value ? Number(e.target.value) : undefined)} /></label>
          <label className="field"><span className="label">分类</span><input className="input" placeholder="吃饭 / 山姆 / 奶茶 / 工资…" value={data.category ?? ''} onChange={(e) => set('category', e.target.value)} /></label>
        </div>
      )}
      {kind === 'workout' && (
        <div className="composer-fields">
          <label className="field"><span className="label">运动项目</span><input className="input" placeholder="跑步 / 力量 / 瑜伽…" value={data.activity ?? ''} onChange={(e) => set('activity', e.target.value)} /></label>
          <label className="field"><span className="label">时长（分钟）</span><input className="input" type="number" min="0" value={data.minutes ?? ''} onChange={(e) => set('minutes', e.target.value ? Number(e.target.value) : undefined)} /></label>
          <label className="field"><span className="label">强度（1-5）</span><input className="input" type="number" min="1" max="5" value={data.intensity ?? ''} onChange={(e) => set('intensity', e.target.value ? Number(e.target.value) : undefined)} /></label>
        </div>
      )}
      <textarea className="textarea" placeholder={meta.placeholder} value={body} onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); }} />
      {kind === 'meal' && data.kcal !== undefined && (
        <div className="metric-row" style={{ margin: '4px 0 8px' }}>
          <span className="metric">热量 <b>{data.kcal}</b> kcal</span><span className="metric">蛋白质 <b>{data.proteinG}</b> g</span>
          <span className="metric">碳水 <b>{data.carbsG}</b> g</span><span className="metric">脂肪 <b>{data.fatG}</b> g</span>
          <span className="badge">{data.estimate?.confidence === 'high' ? '估算可信度高' : data.estimate?.confidence === 'medium' ? '估算可信度中' : '粗略估算'}</span>
        </div>
      )}
      <div className="row between" style={{ marginTop: 6 }}>
        <div className="row gap-4">
          {kind === 'meal' && <>
            <button className="btn btn-soft btn-sm" onClick={estimate} disabled={estimating}>{estimating ? <Spinner /> : <Wand2 />}AI 估算营养</button>
            <ModelChip value={model} onChange={setModel} feature="journal" />
          </>}
        </div>
        <div className="row"><span className="tiny faint hide-mobile">⌘ + Enter 保存</span><button className="btn btn-primary btn-sm" onClick={save} disabled={busy}>保存</button></div>
      </div>
    </div>
  );
}

function validMetric(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : '未知';
}

function journalSubtotal(entries: JournalEntry[], field: string) {
  let total = 0, known = 0, missing = 0;
  for (const entry of entries) {
    const value = entry.data?.[field];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) { missing++; continue; }
    total += value;
    known++;
  }
  return { value: known && Number.isFinite(total) ? total : null, missing };
}

function EntryView({ entry }: { entry: JournalEntry }) {
  const ui = useUi();
  const meta = kindMeta[entry.kind] ?? kindMeta.note;
  const Icon = meta.icon;
  const d = entry.data && typeof entry.data === 'object' ? entry.data : {};
  const remove = async () => {
    if (!(await ui.confirm({ title: '删除这条记录？', danger: true, confirmLabel: '删除' }))) return;
    try { await api(`/journal/${entry.id}`, { method: 'DELETE' }); await invalidate('/journal', '/dashboard'); } catch (e) { ui.error(e); }
  };
  return (
    <div className="entry">
      <div className={`entry-icon tone-${meta.tone}`}><Icon /></div>
      <div style={{ minWidth: 0 }}>
        <div className="row between">
          <div className="row gap-6"><span className="strong">{entry.title || meta.label}</span><span className="tiny faint">{clock(entry.createdAt)}</span></div>
          <div className="actions"><button className="btn btn-ghost btn-icon btn-sm" onClick={remove} aria-label="删除"><Trash2 /></button></div>
        </div>
        {entry.kind === 'mood' && d.mood && <div style={{ fontSize: 22 }}>{moods.find((m) => m.value === d.mood)?.emoji}</div>}
        {entry.kind === 'meal' && (
          <div className="metric-row"><span className="metric"><b>{validMetric(d.kcal)}</b> kcal</span><span className="metric">蛋白 <b>{validMetric(d.proteinG)}</b>g</span><span className="metric">碳水 <b>{validMetric(d.carbsG)}</b>g</span><span className="metric">脂肪 <b>{validMetric(d.fatG)}</b>g</span></div>
        )}
        {entry.kind === 'sleep' && <div className="metric-row"><span className="metric"><b>{validMetric(d.hours)}</b> 小时</span>{d.quality != null && <span className="metric">质量 <b>{validMetric(d.quality)}</b>/5</span>}{typeof d.bedtime === 'string' && d.bedtime && <span className="metric">入睡 <b>{d.bedtime}</b></span>}</div>}
        {entry.kind === 'money' && <div className="metric-row"><span className="metric">{directions.find((x) => x.value === d.direction)?.label ?? '方向未知'} <b>{validMetric(d.amount)}</b> 元</span>{typeof d.category === 'string' && d.category && <span className="metric">{d.category}</span>}</div>}
        {entry.kind === 'workout' && <div className="metric-row"><span className="metric"><b>{validMetric(d.minutes)}</b> 分钟</span>{d.intensity != null && <span className="metric">强度 <b>{validMetric(d.intensity)}</b>/5</span>}</div>}
        {entry.body && (entry.kind === 'reflection' ? <div style={{ marginTop: 6 }}><Markdown>{entry.body}</Markdown></div> : <p className="muted" style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{entry.body}</p>)}
        {entry.kind === 'reflection' && (entry.data as { lesson?: Lesson })?.lesson ? <LessonView lesson={(entry.data as { lesson: Lesson }).lesson} /> : null}
      </div>
    </div>
  );
}

function JournalInner() {
  const ui = useUi();
  const params = useSearchParams();
  const today = localDate();
  const [date, setDate] = useState(params.get('date') ?? today);
  const [anchor, setAnchor] = useState(params.get('date') ?? today);
  const [reflecting, setReflecting] = useState(false);
  const week = useMemo(() => {
    const d = new Date(`${anchor}T00:00:00`);
    const monday = addDays(anchor, -((d.getDay() + 6) % 7));
    return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  }, [anchor]);
  const { data: weekData } = useApi<{ items: JournalEntry[] }>(`/journal?from=${week[0]}&to=${week[6]}`, { keepPreviousData: false });
  const entries = weekData?.items.filter((e) => e.date === date) ?? [];
  const meals = entries.filter((e) => e.kind === 'meal');
  const kcal = journalSubtotal(meals, 'kcal');
  const sleep = journalSubtotal(entries.filter((e) => e.kind === 'sleep'), 'hours');
  const workout = journalSubtotal(entries.filter((e) => e.kind === 'workout'), 'minutes');
  const mood = entries.find((e) => e.kind === 'mood')?.data?.mood;

  const reflect = async () => {
    setReflecting(true);
    try { await api('/journal/reflect', { body: { date } }); await invalidate('/journal', '/dashboard'); ui.toast('复盘已生成', 'success'); }
    catch (e) { ui.error(e); } finally { setReflecting(false); }
  };

  return (
    <div className="page">
      <div className="page-inner narrow">
        <div className="page-header">
          <div><h1>日记</h1><p>记录饮食、运动、睡眠和心情，AI 帮你发现其中的规律。</p></div>
          <button className="btn" onClick={reflect} disabled={reflecting}>{reflecting ? <Spinner /> : <Sparkles />}生成{date === today ? '今日' : '当日'}复盘</button>
        </div>
        <div className="week-strip">
          <button className="btn btn-ghost btn-icon" onClick={() => { setAnchor(addDays(anchor, -7)); setDate(addDays(date, -7)); }} aria-label="上一周"><ChevronLeft /></button>
          {week.map((d) => {
            const count = weekData?.items.filter((e) => e.date === d).length ?? 0;
            const dt = new Date(`${d}T00:00:00`);
            return (
              <button key={d} className={`day-cell${d === today ? ' today' : ''}`} aria-pressed={d === date} onClick={() => setDate(d)}>
                <span className="wd">{['日', '一', '二', '三', '四', '五', '六'][dt.getDay()]}</span>
                <span className="d">{dt.getDate()}</span>
                <span className="marks">{Array.from({ length: Math.min(count, 4) }, (_, i) => <span key={i} />)}</span>
              </button>
            );
          })}
          <button className="btn btn-ghost btn-icon" onClick={() => { setAnchor(addDays(anchor, 7)); setDate(addDays(date, 7)); }} aria-label="下一周" disabled={week[6] >= today}><ChevronRight /></button>
        </div>
        <div className="journal-summary">
          <div className="card"><div className="tiny faint">热量{kcal.missing ? `（${kcal.missing} 条缺失）` : ''}</div><div className="v">{kcal.value === null ? '—' : `${kcal.missing ? '已知 ' : ''}${kcal.value}`}<span className="tiny faint"> kcal</span></div></div>
          <div className="card"><div className="tiny faint">睡眠{sleep.missing ? `（${sleep.missing} 条缺失）` : ''}</div><div className="v">{sleep.value === null ? '—' : `${sleep.missing ? '已知 ' : ''}${sleep.value}`}<span className="tiny faint"> 小时</span></div></div>
          <div className="card"><div className="tiny faint">运动{workout.missing ? `（${workout.missing} 条缺失）` : ''}</div><div className="v">{workout.value === null ? '—' : `${workout.missing ? '已知 ' : ''}${workout.value}`}<span className="tiny faint"> 分钟</span></div></div>
          <div className="card"><div className="tiny faint">心情</div><div className="v">{mood ? moods.find((m) => m.value === mood)?.emoji : '—'}</div></div>
        </div>
        <MoneyCard />
        <LessonsCard />
        <Composer key={date} date={date} />
        <div className="section-title"><h2>{longDate(date)}</h2><span className="faint small">{entries.length} 条记录</span></div>
        {weekData && !entries.length && <Empty compact icon={<NotebookPen />} title="这一天还没有记录" />}
        <div>{entries.map((e) => <EntryView key={e.id} entry={e} />)}</div>
      </div>
    </div>
  );
}

interface Money { invalidRecords?: number; unclassifiedRecords?: number; days: number; saved: number | null; spent: number | null; invested: number | null; conversions: { saved: { id: string; label: string; unit: string; count: number; price: number; note: string }[]; spent: { id: string; label: string; unit: string; price: number; count: number }[] } }

/** This month's money, expressed in things people actually compare against. Prices are editable references. */
function MoneyCard() {
  const { data } = useApi<Money>('/lifestyle/money?days=30');
  if (!data || !(data.saved || data.spent || data.invested || data.invalidRecords || data.unclassifiedRecords || data.saved === null || data.spent === null || data.invested === null)) return null;
  const keptTotal = data.saved === null || data.invested === null || !Number.isFinite(data.saved + data.invested) ? null : data.saved + data.invested;
  // Both sides are expressed in the same three things, the ones worth saving for (iPhone, 山姆, 特斯拉): spending is
  // shown as what it would have been had it been kept, not as cups of milk tea (changed at the user's request,
  // 2026-11-16). A share under one tenth is computed here to two decimals so a car does not round to nothing.
  const units = ['iphone', 'sam', 'tesla'];
  const pick = (list: { id: string; label: string; unit: string; price: number; count: number }[], amount: number | null) => units.flatMap((id) => {
    const c = list.find((x) => x.id === id);
    if (!c || amount === null || !Number.isFinite(amount) || !(amount > 0) || !(c.price > 0)) return [];
    const exact = amount / c.price;
    const count = exact >= 0.1 ? c.count : Math.floor(exact * 100) / 100;
    return count > 0 ? [{ ...c, count }] : [];
  });
  const kept = pick(data.conversions.saved, keptTotal);
  const gone = pick(data.conversions.spent, data.spent);
  return (
    <div className="card money-card">
      <div className="row between wrap gap-8"><span className="small strong"><Wallet size={14} /> 最近 30 天</span><span className="tiny faint">按参考价换算：{data.conversions.saved.filter((c) => ['iphone', 'tesla', 'sam'].includes(c.id)).map((c) => `${c.label} ${c.price.toLocaleString('zh-CN')} 元`).join('、')}</span></div>
      {!!data.invalidRecords && <p className="small muted">{data.invalidRecords} 条记录金额无效或缺失，以下仅合计有效金额；原始记录仍保留。</p>}
      {!!data.unclassifiedRecords && <p className="small muted">{data.unclassifiedRecords} 条记录方向未知，未计入下方分类合计。</p>}
      <div className="money-grid">
        <div><div className="tiny faint">攒下和定投</div><div className="v">{keptTotal === null ? '无法计算' : `${keptTotal.toLocaleString('zh-CN')} 元`}</div>{kept.length > 0 && <div className="small">≈ {kept.map((c) => `${c.count} ${c.unit}${c.label}`).join('，')}</div>}</div>
        <div><div className="tiny faint">花掉</div><div className="v">{data.spent === null ? '无法计算' : `${data.spent.toLocaleString('zh-CN')} 元`}</div>{gone.length > 0 && <div className="small">攒下来的话 ≈ {gone.map((c) => `${c.count} ${c.unit}${c.label}`).join('，')}</div>}</div>
      </div>
      <SuggestFlow ids={['money-monthly']} />
    </div>
  );
}

export default function JournalPage() {
  return <Suspense><JournalInner /></Suspense>;
}

interface Lesson { happened: string; gap: string; why: string; rule: string; alt?: string; tell?: string }

/** The lesson a daily review drew: what happened, the gap, why, and the rule for next time. */
function LessonView({ lesson }: { lesson: Lesson }) {
  return (
    <div className="lesson">
      <div className="small"><b>规则：</b>{lesson.rule}</div>
      <div className="tiny muted">{[`发生了：${lesson.happened}`, lesson.gap && `和预期差在：${lesson.gap}`, lesson.why && `原因：${lesson.why}`].filter(Boolean).map((t) => String(t).replace(/[。；;.\s]+$/, '')).join('；')}。</div>
      {/* A rival cause and how to tell them apart: one guess is not stored as the cause. */}
      {lesson.alt && <div className="tiny muted">也可能是：{lesson.alt.replace(/[。；;.\s]+$/, '')}。下次分辨：{lesson.tell?.replace(/[。；;.\s]+$/, '')}。</div>}
    </div>
  );
}

/** Rules from past reviews, newest first: the lesson library, so mistakes are not rediscovered. */
function LessonsCard() {
  const { data } = useApi<{ items: (Lesson & { day: string; broken?: number; lastBroken?: string; lastEvidence?: string })[] }>('/journal/lessons');
  const [all, setAll] = useState(false);
  if (!data?.items.length) return null;
  const ordered = [...data.items].sort((a, b) => (b.broken ?? 0) - (a.broken ?? 0));
  const shown = all ? ordered : ordered.slice(0, 3);
  return (
    <div className="card card-pad lessons-card">
      <div className="row between wrap gap-8"><span className="small strong"><BookOpen size={14} /> 复盘总结的规则</span><span className="tiny faint">{data.items.length} 条 · 决策时会被提起</span></div>
      {/* A rule broken again is the one to look at: it is listed first, with how often and the day's own words as proof. */}
      <ul className="tight small" style={{ marginTop: 6 }}>{shown.map((l, i) => <li key={i}><span className="faint">{l.day.slice(5)}</span> {l.rule}{l.broken ? <><span className="badge badge-red" style={{ marginLeft: 6 }}>又犯了 {l.broken} 次</span><div className="tiny muted">最近一次 {l.lastBroken?.slice(5)}：「{l.lastEvidence}」。一条规则反复被违反，说明它定得不对或太难做到：把它改小，或者换一个触发条件。</div></> : null}</li>)}</ul>
      {data.items.length > 3 && <button className="btn btn-ghost btn-sm" onClick={() => setAll(!all)}>{all ? '收起' : `看全部 ${data.items.length} 条`}</button>}
      <SuggestFlow ids={['rules-review']} />
    </div>
  );
}
