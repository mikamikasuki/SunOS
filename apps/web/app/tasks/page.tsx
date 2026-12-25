'use client';
import { Archive, CalendarDays, CalendarHeart, CalendarRange, CheckCircle2, Inbox, LayoutGrid, Repeat2, Sun } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { QuickAdd } from '@/components/quick-add';
import { TaskRow } from '@/components/task-row';
import { Empty, Skeleton } from '@/components/ui/misc';
import { useApi } from '@/lib/api';
import { localDate, longDate, relativeDay } from '@/lib/format';
import type { Task } from '@/lib/types';
import { DatesTools, KitsPanel, KitTiles } from '@/features/tasks/kits';
import { StaleTasks } from '@/features/tasks/stale';
import { SuggestFlow } from '@/features/workflows/suggestions';
import { ValueSummaryBar } from '@/features/tasks/value';

const views = [
  { id: 'today', label: '今天', icon: Sun, empty: '今天的事都处理完了 🎉' },
  { id: 'upcoming', label: '即将到来', icon: CalendarRange, empty: '未来没有安排的待办' },
  { id: 'habits', label: '习惯', icon: Repeat2, empty: '还没有习惯。在「生活模块」里开启薄肌、喝大水、睡大觉等' },
  { id: 'dates', label: '日子', icon: CalendarHeart, empty: '还没有截止日期和纪念日' },
  { id: 'someday', label: '无日期', icon: Inbox, empty: '没有未安排日期的待办' },
  { id: 'open', label: '全部未完成', icon: CalendarDays, empty: '没有未完成的待办' },
  { id: 'done', label: '已完成', icon: Archive, empty: '最近 30 天没有完成记录' },
  { id: 'kits', label: '生活模块', icon: LayoutGrid, empty: '' },
] as const;

/** 「明天 · 11月15日 周日」; a weekday or date that 「11月15日 周日」 already shows is not repeated (「周日 · 11月15日 周日」). */
function dayLabel(date: string) {
  const relative = relativeDay(date);
  const long = longDate(date);
  return relative && !long.includes(relative) ? `${relative} · ${long}` : long;
}

function group(tasks: Task[], view: string) {
  if (view === 'upcoming') {
    const groups = new Map<string, Task[]>();
    for (const t of tasks) groups.set(t.dueDate!, [...(groups.get(t.dueDate!) ?? []), t]);
    return [...groups].map(([date, items]) => ({ key: date, label: dayLabel(date), items }));
  }
  if (view === 'today') {
    const today = localDate();
    const habits = tasks.filter((t) => t.kind === 'habit');
    const todos = tasks.filter((t) => t.kind !== 'habit');
    const overdue = todos.filter((t) => t.dueDate! < today);
    const rest = todos.filter((t) => t.dueDate! >= today);
    return [
      ...(overdue.length ? [{ key: 'overdue', label: `已逾期 · ${overdue.length}`, items: overdue, danger: true }] : []),
      ...(habits.length ? [{ key: 'habits', label: `今日习惯 · ${habits.length}`, items: habits }] : []),
      { key: 'today', label: `${longDate(today)}${rest.length ? ` · ${rest.length} 件事` : ''}`, items: rest },
    ];
  }
  if (view === 'done') {
    const groups = new Map<string, Task[]>();
    for (const t of tasks) { const d = t.completedAt ? localDate(new Date(t.completedAt)) : ''; groups.set(d, [...(groups.get(d) ?? []), t]); }
    return [...groups].map(([date, items]) => ({ key: date, label: relativeDay(date) || '更早', items }));
  }
  return [{ key: 'all', label: '', items: tasks }];
}

function TasksInner() {
  const params = useSearchParams();
  // ?view= opens a specific view, for links from the home page.
  const [view, setView] = useState<string>(() => (views.some((v) => v.id === params.get('view')) ? params.get('view')! : 'today'));
  const { data, isLoading, error, mutate } = useApi<{ items: Task[]; counts: Record<string, number> }>(`/tasks?view=${view === 'kits' ? 'habits' : view}`, { keepPreviousData: false });
  const current = views.find((v) => v.id === view)!;
  const groups = data ? group(data.items, view).filter((g) => g.items.length) : [];

  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-header"><div><h1>待办</h1><p>地图中的行动、工作流生成的任务和随手记下的事，都在这里。</p></div></div>
        <div className="tasks-layout">
          <nav className="tasks-nav">
            {views.map(({ id, label, icon: Icon }) => (
              <button key={id} aria-pressed={view === id} onClick={() => setView(id)}><Icon />{label}<span className="n">{id === 'kits' ? '' : data?.counts[id] ?? ''}</span></button>
            ))}
          </nav>
          {view === 'kits' ? <div><KitsPanel /></div> : <div>
            {view === 'today' || view === 'done' ? <ValueSummaryBar /> : null}
            {view === 'dates' && <DatesTools />}
            {view !== 'done' && view !== 'dates' && view !== 'habits' && <QuickAdd autoFocus={params.get('new') === '1'} defaultDue={view === 'today' ? localDate() : null} />}
            {view === 'today' && data && <StaleTasks tasks={data.items} />}
            {view === 'today' && <SuggestFlow ids={['compound-weekly', 'weekly-review']} />}
            {view === 'today' && <KitTiles onOpenKits={() => setView('kits')} onOpenHabits={() => setView('habits')} onOpenDates={() => setView('dates')} />}
            {isLoading && !data && <div className="col" style={{ marginTop: 18 }}>{[0, 1, 2, 3].map((i) => <Skeleton key={i} height={36} />)}</div>}
            {error && <div role="alert" className="card card-pad">待办加载失败。<button className="btn btn-sm" onClick={() => void mutate()}>重试</button></div>}
            {data && !data.items.length && <Empty icon={<CheckCircle2 />} title={current.empty} />}
            {groups.map((g) => (
              <div key={g.key} className="task-group">
                {g.label && <h3 style={'danger' in g && g.danger ? { color: 'var(--red)' } : undefined}>{g.label}</h3>}
                <div className="list">{g.items.map((t) => <TaskRow key={t.id} task={t} />)}</div>
              </div>
            ))}
          </div>}
        </div>
      </div>
    </div>
  );
}

export default function TasksPage() {
  return <Suspense><TasksInner /></Suspense>;
}
