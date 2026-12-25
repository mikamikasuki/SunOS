'use client';
import { Check, Dumbbell } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, useApi } from '@/lib/api';

interface Item { id: string; label: string; hint: string; done: boolean; auto: boolean; evidence: { text: string; href: string }[]; note: string }
interface Training { today: { day: string; items: Item[]; done: number }; week: { day: string; done: number }[]; mostMissed: { id: string; label: string; missed: number } | null; streak: number }

/**
 * 孙学每日修炼: six items a day. Items with a record that shows they happened are checked automatically and link to it;
 * the rest are checked by hand with a one-line note of what was actually done, so a check stands for something real.
 */
export function DailyTraining() {
  const ui = useUi();
  const { data, mutate } = useApi<Training>('/training');
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const { today } = data;
  const save = async (item: Item, done: boolean) => {
    setBusy(true);
    try {
      await api(`/training/${today.day}/${item.id}`, { method: 'PUT', body: { done, note: done ? note : '' } });
      await mutate();
      setEditing(null); setNote('');
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const max = 6;
  return (
    <section className="card training-card">
      <div className="card-header"><h3><Dumbbell />孙学每日修炼</h3><span className="tiny faint">{today.done}/{max}{data.streak > 1 ? ` · 连续 ${data.streak} 天` : ''}</span></div>
      <div className="card-body">
        <ul className="training-list">
          {today.items.map((it) => (
            <li key={it.id} className={it.done ? 'done' : ''}>
              <button className="training-check" aria-pressed={it.done} aria-label={it.label} disabled={it.auto || busy}
                title={it.auto ? '有记录证明已经做到' : it.done ? '取消勾选' : '勾选并写一句做了什么'}
                onClick={() => (it.done ? void save(it, false) : (setEditing(editing === it.id ? null : it.id), setNote('')))}>
                {it.done ? <Check size={13} /> : null}
              </button>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="small">{it.label}</div>
                {it.auto && it.evidence.map((e, i) => <Link key={i} href={e.href} className="tiny muted training-evidence">✓ {e.text}</Link>)}
                {!it.auto && it.done && it.note && <div className="tiny muted">{it.note}</div>}
                {editing === it.id && !it.done && (
                  <form className="row gap-6" style={{ marginTop: 6 }} onSubmit={(e) => { e.preventDefault(); if (note.trim()) void save(it, true); }}>
                    <input className="input input-sm grow" autoFocus value={note} maxLength={300} placeholder={it.hint} onChange={(e) => setNote(e.target.value)} />
                    <button className="btn btn-sm btn-primary" disabled={busy || !note.trim()}>{busy ? <Spinner /> : '记下'}</button>
                  </form>
                )}
              </div>
            </li>
          ))}
        </ul>
        <div className="training-week" aria-label="最近 7 天">
          {data.week.map((d) => <span key={d.day} title={`${d.day}：${d.done}/${max}`} style={{ height: `${Math.max(3, (d.done / max) * 24)}px` }} className={d.day === today.day ? 'today' : ''} />)}
        </div>
        {data.mostMissed && <p className="tiny muted" style={{ marginTop: 6 }}>最近 7 天有 {data.mostMissed.missed} 天没做到「{data.mostMissed.label}」，这是最该补的一项。</p>}
      </div>
    </section>
  );
}
