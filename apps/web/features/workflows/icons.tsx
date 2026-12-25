import {
  Atom, BookMarked, Brain, Calculator, CalendarCheck, GanttChart, Quote, ScanText, Code2, Database, FileInput, FilePen, Globe, Hash, HeartPulse, Inbox, LineChart, List, ListChecks, MessageCircleQuestion,
  Network, NotebookPen, Pickaxe, Play, Radar, Repeat, Rss, Scale, Send, Sparkles, Split, Sunrise, Target, Telescope, Type, ShieldCheck, Workflow } from 'lucide-react';

const icons: Record<string, typeof Play> = {
  play: Play, atom: Atom, sparkles: Sparkles, database: Database, globe: Globe, rss: Rss, split: Split, code: Code2, inbox: Inbox, notebook: NotebookPen,
  'list-checks': ListChecks, network: Network, send: Send, sunrise: Sunrise, 'calendar-check': CalendarCheck, brain: Brain,
  'file-input': FileInput, target: Target, 'heart-pulse': HeartPulse, workflow: Workflow, telescope: Telescope, repeat: Repeat, text: Type,
  'file-pen': FilePen, radar: Radar, pickaxe: Pickaxe, 'book-marked': BookMarked, 'message-circle-question': MessageCircleQuestion, scale: Scale, 'shield-check': ShieldCheck,
  'line-chart': LineChart, list: List, hash: Hash, calculator: Calculator, quote: Quote, 'scan-text': ScanText, 'gantt-chart': GanttChart,
};

export function WfIcon({ name, size = 16 }: { name: string; size?: number }) {
  const Icon = icons[name] ?? Workflow;
  return <Icon size={size} />;
}

export const categoryTone: Record<string, string> = { trigger: 'green', ai: 'accent', data: 'blue', logic: 'amber', action: 'pink' };
export const categoryLabel: Record<string, string> = { trigger: '触发', ai: 'AI', data: '数据', logic: '逻辑', action: '动作' };
