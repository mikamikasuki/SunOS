import type { Task } from './types';

/** The /第一性原理 command for one to-do: what it is really for, whether it is the cheapest way there, and the first step. */
export function firstPrinciplesAsk(task: Pick<Task, 'title' | 'notes' | 'mapTitle' | 'daysLeft' | 'kind'>): string {
  const known = [
    task.notes?.trim() ? `备注：${task.notes.trim().slice(0, 200)}` : '',
    task.mapTitle ? `属于「${task.mapTitle}」` : '',
    task.kind === 'deadline' && task.daysLeft !== undefined ? (task.daysLeft < 0 ? `已过截止 ${-task.daysLeft} 天` : `离截止还剩 ${task.daysLeft} 天`) : '',
  ].filter(Boolean).join('；');
  return `/第一性原理 我的待办「${task.title.slice(0, 80)}」：做这件事真正要达到的目的是什么，它是不是达到目的最省力的做法，哪一步是真正卡住的，今天能做的第一步是什么？${known ? `已知：${known}` : ''}`;
}

/** A to-do title from a first step: its first sentence, at most 80 characters. */
export function firstStepTitle(step: string): string {
  const first = step.trim().split(/(?<=[。！？!?；;])/)[0]?.replace(/[。；;]$/, '').trim() || step.trim();
  return first.length > 80 ? `${first.slice(0, 79)}…` : first;
}
