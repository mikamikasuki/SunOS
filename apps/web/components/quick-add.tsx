'use client';
import { CalendarDays, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, invalidate } from '@/lib/api';
import { addDays, localDate, relativeDay } from '@/lib/format';
import { useIsMobile } from '@/lib/use-mobile';
import { useUi } from './ui/toast';

/** Single-line task capture. Natural shortcuts: "明天"/"今天"/"下周" in the text set the due date. */
export function QuickAdd({ defaultDue = null, placeholder = '添加待办，回车保存…', autoFocus }: { defaultDue?: string | null; placeholder?: string; autoFocus?: boolean }) {
  const ui = useUi();
  const mobile = useIsMobile();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState<string | null>(defaultDue);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDue(defaultDue); }, [defaultDue]);

  const submit = async () => {
    if (busy) return;
    let text = title.trim();
    if (!text) return;
    let dueDate = due;
    const words: [RegExp, number][] = [[/\s*(今天|today)$/i, 0], [/\s*(明天|tomorrow)$/i, 1], [/\s*(后天)$/, 2], [/\s*(下周|next week)$/i, 7]];
    for (const [re, days] of words) if (re.test(text)) { text = text.replace(re, ''); dueDate = addDays(localDate(), days); }
    const priority = /!!!$/.test(text) ? 3 : /!!$/.test(text) ? 2 : 0;
    text = text.replace(/!+$/, '').trim();
    if (!text) { setDue(dueDate); ui.toast('请写下要做的事'); return; }
    setBusy(true);
    try {
      await api('/tasks', { body: { title: text, dueDate, priority } });
      setTitle('');
      await invalidate('/tasks', '/dashboard');
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };

  return (
    <div className="quick-add">
      <Plus className="quick-add-icon" />
      <input className="grow" placeholder={mobile ? '添加待办…' : placeholder} value={title} autoFocus={autoFocus} disabled={busy}
        onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit(); }} />
      <label className="quick-add-due" title="截止日期">
        <CalendarDays />
        <span>{due ? relativeDay(due) : '无日期'}</span>
        <input type="date" value={due ?? ''} onChange={(e) => setDue(e.target.value || null)} />
      </label>
      {title && <button className="btn btn-primary btn-sm" onClick={submit} disabled={busy}>添加</button>}
    </div>
  );
}
