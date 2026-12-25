import { mapFreshness, MARKET_DAYS } from '../maps/freshness.js';
import { one, rows } from '../db.js';
import { z } from 'zod';
import { localDayBounds, parse, today, type Route } from '../http.js';
import { mapStats, toMap, type MapRow } from '../maps/service.js';
import { toInbox } from './inbox.js';
import { toEntry } from './journal.js';
import { personalSignals } from './training.js';
import { taskSelect, toTask } from './tasks.js';

export const dashboardRoutes: Route = (app, { db }) => {
  app.get('/api/dashboard', async () => {
    const now = today();
    const [dayStart, dayEnd] = localDayBounds(now);
    const [tasks, maps, reviews, inbox, journal, workflows, profile, completed] = await Promise.all([
      rows<any>(db, `${taskSelect} WHERE t.status='todo' AND (t.due_date <= $1 OR t.due_date IS NULL AND t.priority >= 2) ORDER BY t.due_date ASC NULLS LAST, t.priority DESC LIMIT 30`, [now]),
      rows<MapRow>(db, 'SELECT * FROM maps WHERE NOT archived ORDER BY updated_at DESC LIMIT 6'),
      rows<any>(db, `SELECT n.id, n.title, n.map_id, m.title AS map_title, n.data->'review'->>'due' AS due FROM map_nodes n JOIN maps m ON m.id=n.map_id
                     WHERE m.kind='knowledge' AND NOT m.archived AND n.data ? 'review' AND (n.data->'review'->>'due') <= $1 ORDER BY due LIMIT 12`, [now]),
      rows<any>(db, 'SELECT i.*, w.name AS workflow_name FROM inbox_items i LEFT JOIN workflows w ON w.id=i.workflow_id WHERE i.read_at IS NULL ORDER BY i.created_at DESC LIMIT 5'),
      rows<any>(db, 'SELECT * FROM journal_entries WHERE entry_date=$1 ORDER BY created_at DESC', [now]),
      rows<any>(db, 'SELECT id, name, icon, next_run_at, last_run_at FROM workflows WHERE enabled AND next_run_at IS NOT NULL ORDER BY next_run_at LIMIT 5'),
      one<{ value: unknown }>(db, "SELECT value FROM settings WHERE key='profile'"),
      one<{ today: number; week: number }>(db, `SELECT count(*) FILTER (WHERE completed_at >= $1::timestamptz AND completed_at < $2::timestamptz)::int today, count(*) FILTER (WHERE completed_at > now() - interval '7 days')::int week FROM tasks WHERE status='done'`, [dayStart, dayEnd]),
    ]);
    const stats = await mapStats(db, maps.map((m) => m.id));
    // Things that wait on the user and were only visible on their own pages (2026-11-14): runs paused for an answer,
    // maps whose generation stopped, AI proposals not acted on, and decision rechecks coming due. Acting on them is
    // what turns a decision into a result (孙学：坚定执行，现实验收).
    const [waitingRuns, stoppedMaps, pendingProposals, rechecks, dueBeliefs, recentMaps] = await Promise.all([
      rows<any>(db, "SELECT r.id, r.workflow_id, w.name FROM workflow_runs r JOIN workflows w ON w.id=r.workflow_id WHERE r.status='waiting' ORDER BY r.created_at DESC LIMIT 5"),
      rows<any>(db, "SELECT id, title FROM maps WHERE NOT archived AND meta->'generation'->>'status' = 'failed' ORDER BY updated_at DESC LIMIT 3"),
      rows<any>(db, `SELECT m.conversation_id, c.title, count(*)::int AS n FROM chat_messages m JOIN conversations c ON c.id=m.conversation_id
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.proposals)='array' THEN m.proposals ELSE '[]'::jsonb END) p
        WHERE m.role='assistant' AND p->>'status'='pending' AND m.created_at > now() - interval '7 days'
        GROUP BY m.conversation_id, c.title ORDER BY max(m.created_at) DESC LIMIT 3`),
      rows<any>(db, "SELECT id, title, due_date::text AS due FROM tasks WHERE status='todo' AND title LIKE '复查：%' AND due_date IS NOT NULL AND due_date <= ($1::date + 7) ORDER BY due_date LIMIT 3", [now]),
      rows<any>(db, "SELECT id, statement, recheck_on::text AS due FROM beliefs WHERE status='active' AND recheck_on IS NOT NULL AND recheck_on <= $1 ORDER BY recheck_on LIMIT 3", [now]),
      // Maps opened or edited in the last 30 days; only those whose conclusions are stale are shown.
      rows<any>(db, "SELECT id, title, kind, meta, created_at FROM maps WHERE NOT archived AND kind IN ('knowledge','life') AND updated_at > now() - interval '30 days' ORDER BY updated_at DESC LIMIT 20"),
    ]);
    const staleMaps = recentMaps.map((m) => ({ m, f: mapFreshness(m) })).filter((x) => x.f?.stale && x.f.limitDays === MARKET_DAYS).slice(0, 2);
    // The body's combined warning (resting heart rate up, variability down against the person's own baseline) belongs
    // where the day is planned, not only on the health page. A single metric off its baseline stays on the health page.
    const signals = await personalSignals(db).catch(() => null);
    const attention = [
      ...(signals?.combined === 'strain' ? [{ kind: 'signal', title: '静息心率升高，心率变异性下降', detail: '和你自己的基线比，这两项同时偏离，常见于疲劳、压力或快要生病：今天以恢复为主', href: '/health' }] : []),
      ...waitingRuns.map((r) => ({ kind: 'run', title: `「${r.name}」在等你回答`, detail: '流程停在这一步，回答后接着运行', href: `/workflows/${r.workflow_id}?run=${r.id}` })),
      ...stoppedMaps.map((m) => ({ kind: 'map', title: `「${m.title}」没有生成完`, detail: '点「继续生成」会从中断的地方接着做', href: `/maps/${m.id}` })),
      ...pendingProposals.map((p) => ({ kind: 'proposal', title: `${p.n} 个操作提议还没处理`, detail: `来自对话「${p.title}」`, href: `/chat?id=${p.conversation_id}` })),
      ...staleMaps.map(({ m, f }) => ({ kind: 'stale', title: `「${m.title}」的结论已经 ${f!.ageDays} 天了`, detail: '价格、岗位和政策可能变了，重新核实真实反馈再用它做决定', href: `/maps/${m.id}` })),
      ...dueBeliefs.map((b) => ({ kind: 'belief', title: `复查判断：${String(b.statement).slice(0, 60)}`, detail: '用现实结果确认它对了、错了还是要修正', href: '/beliefs?view=due' })),
      ...rechecks.map((t) => ({ kind: 'recheck', title: t.title, detail: t.due <= now ? '今天该复查了：按当初定下的条件判断要不要改做法' : `${t.due} 复查：按当初定下的条件判断要不要改做法`, href: '/tasks' })),
    ];
    const profileValue = profile?.value;
    const profileObject = profileValue && typeof profileValue === 'object' && !Array.isArray(profileValue) ? profileValue as Record<string, unknown> : null;
    const profileNameInvalid = !!profile && (!profileObject || (profileObject.name !== undefined && typeof profileObject.name !== 'string'));
    return {
      date: now,
      name: typeof profileObject?.name === 'string' ? profileObject.name : '',
      profileNameInvalid,
      tasks: tasks.map(toTask),
      completed,
      maps: maps.map((m) => ({ ...toMap(m), stats: stats.get(m.id) })),
      reviews: reviews.map((r) => ({ nodeId: r.id, title: r.title, mapId: r.map_id, mapTitle: r.map_title, due: r.due })),
      inbox: inbox.map(toInbox),
      journal: journal.map(toEntry),
      workflows: workflows.map((w) => ({ id: w.id, name: w.name, icon: w.icon, nextRunAt: w.next_run_at, lastRunAt: w.last_run_at })),
      attention,
    };
  });

  app.get('/api/search', async (req) => {
    const { q } = parse(z.object({ q: z.string().default('') }), req.query);
    const term = `%${q.trim().replace(/\\/g, '\\\\').replace(/[%_]/g, (c) => `\\${c}`)}%`;
    if (!q.trim()) return { items: [] };
    // Conversations and inbox messages are searched too: past answers and results used to be findable only by
    // scrolling their own pages.
    const [maps, nodes, tasks, workflows, journal, conversations, inbox] = await Promise.all([
      rows<any>(db, `SELECT m.id, m.kind,
        CASE WHEN m.title ILIKE $1 ESCAPE '\\' OR m.description ILIKE $1 ESCAPE '\\' THEN m.title ELSE root.title END AS title,
        (root.title ILIKE $1 ESCAPE '\\' AND m.title NOT ILIKE $1 ESCAPE '\\' AND coalesce(m.description, '') NOT ILIKE $1 ESCAPE '\\') AS root_match,
        m.title AS map_title
        FROM maps m LEFT JOIN LATERAL (
          SELECT title FROM map_nodes WHERE map_id=m.id AND parent_id IS NULL ORDER BY created_at LIMIT 1
        ) root ON TRUE
        WHERE m.title ILIKE $1 ESCAPE '\\' OR m.description ILIKE $1 ESCAPE '\\' OR root.title ILIKE $1 ESCAPE '\\' LIMIT 5`, [term]),
      rows<any>(db, 'SELECT n.id, n.title, n.map_id, m.title AS map_title FROM map_nodes n JOIN maps m ON m.id=n.map_id WHERE (n.parent_id IS NOT NULL OR n.title NOT ILIKE $1 ESCAPE \'\\\') AND (n.title ILIKE $1 ESCAPE \'\\\' OR n.notes ILIKE $1 ESCAPE \'\\\') ORDER BY n.updated_at DESC LIMIT 8', [term]),
      rows<any>(db, 'SELECT id, title, status FROM tasks WHERE title ILIKE $1 ESCAPE \'\\\' ORDER BY status, created_at DESC LIMIT 5', [term]),
      rows<any>(db, 'SELECT id, name FROM workflows WHERE name ILIKE $1 ESCAPE \'\\\' OR description ILIKE $1 ESCAPE \'\\\' LIMIT 5', [term]),
      rows<any>(db, 'SELECT id, title, body, entry_date FROM journal_entries WHERE title ILIKE $1 ESCAPE \'\\\' OR body ILIKE $1 ESCAPE \'\\\' ORDER BY entry_date DESC LIMIT 5', [term]),
      rows<any>(db, `SELECT c.id, c.title, c.updated_at,
          (SELECT m.content FROM chat_messages m WHERE m.conversation_id=c.id AND m.content ILIKE $1 ESCAPE '\\' ORDER BY m.created_at DESC LIMIT 1) AS hit
        FROM conversations c
        WHERE c.title ILIKE $1 ESCAPE '\\' OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id=c.id AND m.content ILIKE $1 ESCAPE '\\')
        ORDER BY c.updated_at DESC LIMIT 5`, [term]),
      rows<any>(db, 'SELECT id, title, created_at FROM inbox_items WHERE title ILIKE $1 ESCAPE \'\\\' OR body ILIKE $1 ESCAPE \'\\\' ORDER BY created_at DESC LIMIT 5', [term]),
    ]);
    // The matching line of a message, around the search term, so the result says why it matched.
    const around = (text: string) => {
      const flat = String(text ?? '').replace(/\s+/g, ' ');
      const at = flat.toLowerCase().indexOf(q.trim().toLowerCase());
      return at < 0 ? flat.slice(0, 40) : `${at > 12 ? '…' : ''}${flat.slice(Math.max(0, at - 12), at + 28)}`;
    };
    return {
      items: [
        ...maps.map((m) => ({ type: 'map', id: m.id, title: m.title, subtitle: m.root_match ? `根节点 · ${m.map_title}` : m.kind === 'life' ? '人生规划' : m.kind === 'knowledge' ? '知识地图' : '思维导图', href: `/maps/${m.id}` })),
        ...nodes.map((n) => ({ type: 'node', id: n.id, title: n.title, subtitle: n.map_title, href: `/maps/${n.map_id}?node=${n.id}` })),
        ...tasks.map((t) => ({ type: 'task', id: t.id, title: t.title, subtitle: t.status === 'done' ? '已完成' : '待办', href: '/tasks' })),
        ...workflows.map((w) => ({ type: 'workflow', id: w.id, title: w.name, subtitle: '工作流', href: `/workflows/${w.id}` })),
        ...journal.map((j) => ({ type: 'journal', id: j.id, title: j.title || j.body.slice(0, 40), subtitle: j.entry_date, href: `/journal?date=${j.entry_date}` })),
        ...conversations.map((c) => ({ type: 'conversation', id: c.id, title: c.title, subtitle: c.hit ? `对话 · ${around(c.hit)}` : '对话', href: `/chat?id=${c.id}` })),
        ...inbox.map((i) => ({ type: 'inbox', id: i.id, title: i.title, subtitle: '收件箱', href: `/inbox?id=${i.id}` })),
      ],
    };
  });
};
