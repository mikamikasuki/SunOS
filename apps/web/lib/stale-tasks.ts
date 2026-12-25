/**
 * 拖了很久的事: what to do with a to-do that has been overdue for a week or more. Leaving it on the list costs
 * attention every day and decides nothing, so each one gets a suggestion with its reason, by fixed rules:
 * - it builds something (复利, linked to a map, or marked important) → 'shrink': the usual cause is a first step that
 *   is too big, so do a 15-minute piece of it today;
 * - it is marked 消耗, or it has been overdue DROP_DAYS or more with nothing having gone wrong → 'drop';
 * - otherwise → 'decide': give it a date it will really be done on, or drop it.
 * Habits, anniversaries, deadlines and 「复查：」 rechecks are not judged here: they have their own handling.
 */
export const STALE_DAYS = 7;
export const DROP_DAYS = 30;
export type StaleAdvice = 'shrink' | 'drop' | 'decide';
export interface StaleInput { id: string; title: string; status: string; dueDate: string | null; priority: number; kind?: string | null; valueKind?: 'compound' | 'maintain' | 'consume' | null }
export interface StaleTask<T> { task: T; days: number; advice: StaleAdvice; reason: string }

// A well-formed but impossible date (2026-02-30) is rolled over by Date.parse; it must be unknown, not a nearby day.
const dayNumber = (date: string) => { const ms = Date.parse(`${date}T00:00:00Z`); return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date ? Math.floor(ms / 86_400_000) : NaN; };

export function overdueDays(dueDate: string | null, today: string): number | null {
  if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const a = dayNumber(dueDate), b = dayNumber(today);
  return Number.isFinite(a) && Number.isFinite(b) ? b - a : null;
}

export function staleAdvice(t: StaleInput, today: string): { days: number; advice: StaleAdvice; reason: string } | null {
  if (t.status !== 'todo' || (t.kind && t.kind !== 'todo') || t.title.startsWith('复查：')) return null;
  const days = overdueDays(t.dueDate, today);
  if (days == null || days < STALE_DAYS) return null;
  if (t.valueKind === 'consume') return { days, advice: 'drop', reason: `它不积累任何东西，又拖了 ${days} 天：放下它，不用再让它占着注意力。` };
  if (t.valueKind === 'compound' || t.priority > 0) return { days, advice: 'shrink', reason: `这件事有长期价值，却拖了 ${days} 天，多半是第一步太大：今天只做 15 分钟能做完的一小步。` };
  if (days >= DROP_DAYS) return { days, advice: 'drop', reason: `拖了 ${days} 天，没做也没有出事，说明它多半不必做：放下它。真重要的话，改成今天做。` };
  return { days, advice: 'decide', reason: `拖了 ${days} 天：给它一个你真的会做的日期，或者放下。` };
}

/** The stalest first, at most `limit`. */
export function staleTasks<T extends StaleInput>(tasks: T[], today: string, limit = 5): StaleTask<T>[] {
  return tasks.map((task) => ({ task, ...(staleAdvice(task, today) ?? { days: -1, advice: 'decide' as StaleAdvice, reason: '' }) }))
    .filter((x) => x.days >= STALE_DAYS).sort((a, b) => b.days - a.days).slice(0, limit);
}
