'use client';
import { api, invalidate } from '@/lib/api';
import type { JournalEntry } from '@/lib/types';
import { useUi } from '@/components/ui/toast';

export const moods = [
  { value: 1, emoji: '😞', label: '很差' },
  { value: 2, emoji: '🙁', label: '不太好' },
  { value: 3, emoji: '😐', label: '一般' },
  { value: 4, emoji: '🙂', label: '不错' },
  { value: 5, emoji: '😄', label: '很好' },
];

/** One mood entry per day; picking again updates it. */
export function MoodPicker({ date, entries }: { date?: string; entries: JournalEntry[] }) {
  const ui = useUi();
  const current = entries.find((e) => e.kind === 'mood');
  const pick = async (value: number) => {
    const mood = moods.find((m) => m.value === value)!;
    try {
      if (current) await api(`/journal/${current.id}`, { method: 'PATCH', body: { data: { ...current.data, mood: value }, title: `心情：${mood.label}` } });
      else await api('/journal', { body: { date, kind: 'mood', title: `心情：${mood.label}`, data: { mood: value } } });
      await invalidate('/dashboard', '/journal');
    } catch (e) { ui.error(e); }
  };
  return (
    <div>
      <div className="label" style={{ marginBottom: 6 }}>今天感觉怎么样？</div>
      <div className="mood-row">
        {moods.map((m) => (
          <button key={m.value} className="mood" aria-pressed={current?.data.mood === m.value} title={m.label} onClick={() => pick(m.value)}>
            <span>{m.emoji}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
