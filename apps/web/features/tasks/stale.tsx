'use client';
import { Hourglass } from 'lucide-react';
import { useState } from 'react';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';
import { localDate } from '@/lib/format';
import { staleTasks } from '@/lib/stale-tasks';
import type { Task } from '@/lib/types';

const addDays = (date: string, n: number) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** 拖了很久的事: to-dos overdue for a week or more, each with a suggestion (lib/stale-tasks.ts) and three ways out. */
export function StaleTasks({ tasks }: { tasks: Task[] }) {
  const ui = useUi();
  const [busy, setBusy] = useState<string | null>(null);
  const today = localDate();
  const list = staleTasks(tasks, today);
  if (!list.length) return null;
  const act = async (id: string, run: () => Promise<unknown>, done: string) => {
    setBusy(id);
    try { await run(); await invalidate('/tasks', '/dashboard'); ui.toast(done, 'success'); } catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const drop = async (t: Task) => {
    if (!(await ui.confirm({ title: `放下「${t.title}」？`, message: '会从待办里删除。放下一件不必做的事，不算失败。', confirmLabel: '放下' }))) return;
    await act(t.id, () => api(`/tasks/${t.id}`, { method: 'DELETE' }), '已放下');
  };
  return (
    <section className="card card-pad" style={{ marginBottom: 14 }}>
      <h3 className="sec-h"><Hourglass size={16} />拖了很久的事</h3>
      <p className="tiny faint" style={{ marginBottom: 8 }}>逾期一周以上的待办每天都在占注意力。每一件现在就定：今天做一小步、换个真的会做的日期，或者放下。</p>
      <div className="col gap-10">{list.map(({ task: t, advice, reason }) => (
        <div key={t.id} className="digest-item">
          <div className="small strong">{t.title}</div>
          <div className="small muted" style={{ marginTop: 3 }}>{reason}</div>
          <div className="row gap-6 wrap" style={{ marginTop: 6 }}>
            <button className={`btn btn-sm${advice === 'shrink' ? ' btn-primary' : ''}`} disabled={busy === t.id} onClick={() => act(t.id, () => api(`/tasks/${t.id}`, { method: 'PATCH', body: { dueDate: today } }), '改到今天了：只做 15 分钟的一小步')}>今天做一小步</button>
            <button className={`btn btn-sm${advice === 'decide' ? ' btn-primary' : ''}`} disabled={busy === t.id} onClick={() => act(t.id, () => api(`/tasks/${t.id}`, { method: 'PATCH', body: { dueDate: addDays(today, 7) } }), '改到一周后')}>改到一周后</button>
            <button className={`btn btn-sm${advice === 'drop' ? ' btn-primary' : ''}`} disabled={busy === t.id} onClick={() => drop(t)}>放下</button>
          </div>
        </div>
      ))}</div>
    </section>
  );
}
