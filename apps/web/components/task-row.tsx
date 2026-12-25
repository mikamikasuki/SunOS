'use client';
import { Atom, CalendarClock, Flag, Sprout, Flame, Heart, Hourglass, Map as MapIcon, MoreHorizontal, Repeat2, Trash2, Zap } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, invalidate } from '@/lib/api';
import { addDays, isOverdue, localDate, relativeDay } from '@/lib/format';
import type { Task } from '@/lib/types';
import { firstPrinciplesAsk } from '@/lib/first-principles-ask';
import { Menu } from './ui/menu';
import { CheckButton } from './ui/misc';
import { useUi } from './ui/toast';

const priorityLabel = ['无', '低', '中', '高'];
const valueLabel = { compound: '复利', maintain: '维护', consume: '消耗' } as const;
const valueHint = { compound: '会积累下技能、作品、资产或健康', maintain: '让事情正常运转', consume: '做完什么也不留下' } as const;
const priorityColor = ['var(--text-3)', 'var(--blue)', 'var(--amber)', 'var(--red)'];

export function useTaskActions() {
  const ui = useUi();
  const update = async (task: Task, patch: Record<string, unknown>, message?: string) => {
    try {
      await api(`/tasks/${task.id}`, { method: 'PATCH', body: patch });
      await invalidate('/tasks', '/dashboard', '/maps');
      if (message) ui.toast(message, 'success', patch.status === 'done' ? { label: '撤销', onClick: () => { void api(`/tasks/${task.id}`, { method: 'PATCH', body: { status: 'todo' } }).then(() => invalidate('/tasks', '/dashboard', '/maps')).catch((error) => ui.error(error)); } } : undefined);
    } catch (e) { ui.error(e); }
  };
  /** 黄毛视角: the model turns a stalled task into a first step due today. */
  const huangmao = async (task: Task) => {
    try {
      const r = await api<{ step: Task | null; verdict: 'do' | 'shrink' | 'drop'; why: string }>(`/tasks/${task.id}/huangmao`, { body: {} });
      await invalidate('/tasks', '/dashboard');
      // From today this may no longer be worth doing; deleting stays the person's call.
      const dropIt = { label: '删掉原待办', onClick: () => void remove(task) };
      if (!r.step) ui.toast(`这件事可能不值得再做了：${r.why}`, 'info', dropIt);
      else if (r.verdict === 'drop') ui.toast(`原来这件可能不值得做了（${r.why}）。换成：${r.step.title}`, 'info', dropIt);
      else ui.toast(`${r.verdict === 'shrink' ? `缩小做法（${r.why}），` : ''}第一步已加到今天：${r.step.title}`, 'success');
    } catch (e) { ui.error(e); }
  };
  // A to-do used to vanish on one click. A plain open to-do can be brought back with 「撤销」 (it is created again from
  // its fields); one that a copy could not fully restore (a module habit, a repeating series, a map node, a finished
  // one) asks first instead.
  const remove = async (task: Task) => {
    const plain = task.status === 'todo' && !task.kit && !task.seriesId && !task.nodeId;
    if (!plain && !(await ui.confirm({ title: `删除「${task.title}」？`, message: '删除后不能撤销。', danger: true, confirmLabel: '删除' }))) return;
    try {
      await api(`/tasks/${task.id}`, { method: 'DELETE' });
      await invalidate('/tasks', '/dashboard');
      if (plain) ui.toast(`已删除「${task.title.slice(0, 20)}」`, 'info', { label: '撤销', onClick: () => void (async () => {
        try {
          await api('/tasks', { body: { title: task.title, notes: task.notes ?? '', priority: task.priority ?? 0, dueDate: task.dueDate ?? null, mapId: task.mapId ?? null, kind: task.kind ?? 'todo', repeat: task.repeat ?? null, meta: task.meta ?? {} } });
          await invalidate('/tasks', '/dashboard');
        } catch (e) { ui.error(e); }
      })() });
    } catch (e) { ui.error(e); }
  };
  return { update, remove, huangmao };
}

export function TaskRow({ task, showMap = true, onOpen }: { task: Task; showMap?: boolean; onOpen?: (t: Task) => void }) {
  const { update, remove, huangmao } = useTaskActions();
  const router = useRouter();
  const done = task.status === 'done';
  return (
    <div className="list-row task-row" onClick={() => onOpen?.(task)} style={{ cursor: onOpen ? 'pointer' : undefined }}>
      <CheckButton checked={done} priority={task.priority} onChange={(v) => update(task, { status: v ? 'done' : 'todo' }, v ? `已完成「${task.title}」` : undefined)} />
      <div className="grow">
        <div className={`truncate${done ? ' done-text' : ''}`}>{task.title}</div>
        {(task.notes && !done) && <div className="tiny faint truncate">{task.notes}</div>}
      </div>
      {showMap && task.mapTitle && task.mapId && (
        <Link href={`/maps/${task.mapId}${task.nodeId ? `?node=${task.nodeId}` : ''}`} className="badge hide-mobile" onClick={(e) => e.stopPropagation()}><MapIcon />{task.mapTitle}</Link>
      )}
      {task.kind === 'habit' && !done && (task.streak ?? 0) > 0 && <span className="badge badge-amber" title="连续完成次数"><Flame />{task.streak}</span>}
      {task.kind === 'habit' && !done && !task.streak && task.repeat && <Repeat2 size={14} className="faint" aria-label="重复" />}
      {task.kind === 'anniversary' && task.anniversary && <span className="badge badge-pink" title={`下一个整数日：第 ${task.anniversary.milestone.day} 天（${task.anniversary.milestone.date}）`}><Heart />第 {task.anniversary.together} 天 · {task.anniversary.inDays === 0 ? '就是今天' : `还有 ${task.anniversary.inDays} 天`}</span>}
      {task.kind === 'deadline' && task.daysLeft !== undefined && !done && <span className={`badge ${task.daysLeft <= 3 ? 'badge-red' : task.daysLeft <= 14 ? 'badge-amber' : ''}`}><Hourglass />{task.daysLeft < 0 ? `已过 ${-task.daysLeft} 天` : task.daysLeft === 0 ? '今天截止' : `还剩 ${task.daysLeft} 天`}</span>}
      {task.priority > 0 && !done && <Flag size={14} style={{ color: priorityColor[task.priority] }} />}
      {task.dueDate && !done && task.kind !== 'anniversary' && task.kind !== 'deadline' && <span className={`tiny ${isOverdue(task.dueDate) ? '' : 'faint'}`} style={{ color: isOverdue(task.dueDate) ? 'var(--red)' : undefined, whiteSpace: 'nowrap' }}>{relativeDay(task.dueDate)}</span>}
      <div className="actions">
        <Menu trigger={(p) => <button className="btn btn-ghost btn-icon btn-sm" {...p} aria-label="更多"><MoreHorizontal /></button>} items={[
          { heading: '截止日期' },
          { label: '今天', icon: <CalendarClock />, onSelect: () => update(task, { dueDate: localDate() }) },
          { label: '明天', icon: <CalendarClock />, onSelect: () => update(task, { dueDate: addDays(localDate(), 1) }) },
          { label: '下周', icon: <CalendarClock />, onSelect: () => update(task, { dueDate: addDays(localDate(), 7) }) },
          { label: '清除日期', icon: <CalendarClock />, onSelect: () => update(task, { dueDate: null }) },
          { separator: true },
          { heading: '优先级' },
          ...[3, 2, 1, 0].map((p) => ({ label: priorityLabel[p], icon: <Flag style={{ color: priorityColor[p] }} />, onSelect: () => update(task, { priority: p }) })),
          { separator: true },
          ...(task.kind !== 'habit' && task.kind !== 'anniversary' && !done ? [{ label: '黄毛视角：值得做就拆出第一步', icon: <Zap />, onSelect: () => huangmao(task) }] : []),
          ...(task.kind !== 'habit' && task.kind !== 'anniversary' && !done ? [{ label: '用第一性原理想清楚这件事', icon: <Atom />, onSelect: () => router.push(`/chat?q=${encodeURIComponent(firstPrinciplesAsk(task))}`) }] : []),
          ...(task.kind !== 'anniversary' ? [
            { separator: true },
            { heading: `这件事是${task.valueKind ? `「${valueLabel[task.valueKind]}」${task.valueAuto ? '（自动）' : ''}` : '哪一类'}` },
            ...(['compound', 'maintain', 'consume'] as const).map((v) => ({ label: `${valueLabel[v]}：${valueHint[v]}`, icon: <Sprout style={{ opacity: task.valueKind === v ? 1 : 0.35 }} />, onSelect: () => update(task, { meta: { value: v } }) })),
            ...(task.valueKind && !task.valueAuto ? [{ label: '改回自动判断', icon: <Sprout style={{ opacity: 0.35 }} />, onSelect: () => update(task, { meta: { value: null } }) }] : []),
          ] : []),
          { label: '删除', icon: <Trash2 />, danger: true, onSelect: () => remove(task) },
        ]} />
      </div>
    </div>
  );
}

