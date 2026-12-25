/**
 * 适合你的流程: built-in flows worth switching on, chosen by rules over the person's own records, each with the
 * record that makes it relevant. A flow already created from the same template is not suggested again. The rules
 * are plain conditions on counts, so every suggestion can be checked against the data it cites.
 */
import { rows, type Db } from '../db.js';
import { templates } from './templates.js';

export interface FlowSuggestion { templateId: string; name: string; description: string; reason: string; scheduled: boolean; needsInput: boolean }

interface Facts {
  existing: Set<string>; openBeliefs: number; dueBeliefs: number; healthDays: number; brokenRules: number; doneWeek: number;
  moneyMonth: number; staleMaps: number; knowledgeMaps: number; decisionMaps: number; stalled: number; lifeMaps?: number;
}

/** Pure: which templates to suggest for these facts, most useful first, at most `limit`. */
export function chooseSuggestions(f: Facts, limit = 4): FlowSuggestion[] {
  const rules: { id: string; when: boolean; reason: string }[] = [
    { id: 'body-signal-alert', when: f.healthDays >= 14, reason: `你有 ${f.healthDays} 天的身体数据，够和你自己的基线比了；偏离时才提醒你` },
    { id: 'beliefs-recheck', when: f.openBeliefs >= 2 || f.dueBeliefs > 0, reason: f.dueBeliefs ? `判断簿里有 ${f.dueBeliefs} 条判断已经到期还没复查` : `判断簿里有 ${f.openBeliefs} 条判断还没有结论，到期容易忘` },
    { id: 'beliefs-evidence', when: f.openBeliefs >= 2, reason: `${f.openBeliefs} 条判断在等现实检验，每周替你找一次证据，反面的优先` },
    { id: 'rules-review', when: f.brokenRules > 0, reason: `有 ${f.brokenRules} 条复盘规则被违反了两次以上，规则可能定得不对` },
    { id: 'compound-weekly', when: f.doneWeek >= 5, reason: `这两周你完成了 ${f.doneWeek} 件事，看看有多少是在积累` },
    { id: 'money-monthly', when: f.moneyMonth >= 5, reason: `最近一个月记了 ${f.moneyMonth} 笔账，够做一次月度对比了` },
    { id: 'stale-maps-monthly', when: f.staleMaps > 0 || f.decisionMaps >= 2, reason: f.staleMaps ? `已经有 ${f.staleMaps} 张地图的结论过期了` : `你有 ${f.decisionMaps} 张做决定或做计划的地图，它们的结论会过期` },
    { id: 'life-milestones', when: (f.lifeMaps ?? 0) > 0, reason: `你有 ${f.lifeMaps ?? 0} 张人生规划地图，每月对照一次它定下的里程碑` },
    { id: 'weekly-learning-plan', when: f.knowledgeMaps > 0, reason: `你有 ${f.knowledgeMaps} 张知识地图，每周挑 3 个点配上练习` },
    { id: 'weekly-review', when: f.stalled >= 3, reason: `有 ${f.stalled} 件事拖了很久，每周复盘里会列出止损清单` },
    { id: 'blindspot-scan', when: f.openBeliefs >= 3, reason: `${f.openBeliefs} 条判断，每月找一次它们没考虑到的变量` },
  ];
  return rules.filter((r) => r.when && !f.existing.has(r.id)).flatMap((r) => {
    const t = templates.find((x) => x.id === r.id);
    return t ? [{ templateId: t.id, name: t.name, description: t.description, reason: r.reason, scheduled: t.trigger.type === 'schedule', needsInput: t.inputs.some((i) => i.required && !i.default) }] : [];
  }).slice(0, limit);
}

export async function flowSuggestions(db: Db, limit = 4): Promise<FlowSuggestion[]> {
  const n = async (sql: string) => Number((await rows<{ n: number }>(db, sql))[0]?.n ?? 0);
  const existing = new Set((await rows<{ template_id: string }>(db, 'SELECT DISTINCT template_id FROM workflows WHERE template_id IS NOT NULL')).map((r) => r.template_id));
  const [openBeliefs, dueBeliefs, healthDays, doneWeek, moneyMonth, knowledgeMaps, decisionMaps, stalled, lifeMaps] = await Promise.all([
    n("SELECT count(*)::int AS n FROM beliefs WHERE status='active'"),
    n("SELECT count(*)::int AS n FROM beliefs WHERE status='active' AND recheck_on <= current_date"),
    n("SELECT count(DISTINCT day)::int AS n FROM health_metrics WHERE day > current_date - 45 AND metric IN ('resting_hr','hrv','steps','sleep_hours')"),
    n("SELECT count(*)::int AS n FROM tasks WHERE status='done' AND completed_at > now() - interval '14 days'"),
    n("SELECT count(*)::int AS n FROM journal_entries WHERE kind='money' AND entry_date > current_date - 30"),
    n("SELECT count(*)::int AS n FROM maps WHERE NOT archived AND kind='knowledge' AND coalesce(meta->'atlas'->>'intent','learn')='learn'"),
    n("SELECT count(*)::int AS n FROM maps WHERE NOT archived AND (kind='life' OR (kind='knowledge' AND meta->'atlas'->>'intent' IN ('decide','plan','solve')))"),
    n("SELECT count(*)::int AS n FROM tasks WHERE status='todo' AND kind IN ('todo','deadline') AND (created_at < now() - interval '30 days' OR due_date < current_date - 14)"),
    n("SELECT count(*)::int AS n FROM maps WHERE NOT archived AND kind='life' AND jsonb_array_length(coalesce(meta->'life'->'signals','[]'::jsonb)) > 0"),
  ]);
  const repeats = await rows<{ rule: string; n: number }>(db, "SELECT data->'repeat'->>'rule' AS rule, count(*)::int AS n FROM journal_entries WHERE kind='reflection' AND data ? 'repeat' GROUP BY 1");
  const maps = await rows<any>(db, "SELECT id, title, kind, meta, created_at FROM maps WHERE NOT archived AND kind IN ('knowledge','life')");
  const { staleMaps } = await import('./insights.js');
  return chooseSuggestions({ existing, openBeliefs, dueBeliefs, healthDays, brokenRules: repeats.filter((r) => r.rule && r.n >= 2).length, doneWeek, moneyMonth, staleMaps: staleMaps(maps).count, knowledgeMaps, decisionMaps, stalled, lifeMaps }, limit);
}
