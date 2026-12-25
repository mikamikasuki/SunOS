import { z } from 'zod';
import { one, rows, tx, type Queryable } from '../db.js';
import { integerQuery, HttpError, idParam, modelRef, notFound, parse, today, type Route } from '../http.js';
import { cleanConfig, convertMoney, defaultConfig, defaultPrices, exercises, kitById, kits, localDeadline, nextDate, type PriceRef } from '../lifestyle/kits.js';
import { moneyAggregate, moneyTotal, type MoneyAggregate } from '../lifestyle/money.js';
import { aggregateWater, parseWaterGoal } from '../health/water.js';
import { saveMetrics } from '../health/imports.js';
import { completeWaterHabit, toTask } from './tasks.js';

const PRICES = 'lifestyle.prices';

const extractSchema = {
  type: 'object', required: ['deadlines'],
  properties: {
    deadlines: {
      type: 'array', description: '通知里出现的每一个截止时间（摘要、全文、修改稿、报名、缴费、考试、出分等）',
      items: { type: 'object', required: ['title', 'date'], properties: {
        title: { type: 'string', description: '例如「NeurIPS 摘要截止」「雅思报名截止」' },
        date: { type: 'string', description: 'YYYY-MM-DD，照原文' }, time: { type: 'string', description: 'HH:MM，原文没写就留空' },
        zone: { type: 'string', description: '原文的时区：AoE、UTC、PST、UTC+8、北京时间等；没写就留空' },
        category: { type: 'string', enum: ['conference', 'exam', 'work', 'study', 'other'] },
      } },
    },
  },
};

const huangmaoSchema = {
  type: 'object', required: ['verdict', 'why', 'firstStep', 'minutes', 'noise', 'check'],
  properties: {
    verdict: { type: 'string', enum: ['do', 'shrink', 'drop'], description: 'do=值得做，直接给第一步；shrink=值得但应该缩小或换个做法，第一步按缩小后的版本给；drop=从今天起算已经不值得做（不积累任何东西、目标已变、只是因为已经投入或别人都在做），建议删掉' },
    why: { type: 'string', description: '一句话：按从今天起的代价和收益，为什么这样判断；不能用「已经投入了」作为继续的理由' },
    firstStep: { type: 'string', description: '现在就能开始的第一步，动词开头，具体到产出物，10-15 分钟能做完；verdict 为 drop 时写替代它的、更值得做的一件事的第一步，没有就留空' },
    minutes: { type: 'integer', minimum: 5, maximum: 30 },
    noise: { type: 'string', description: '一句话：哪些担心或别人的评价可以先不管' },
    check: { type: 'string', description: '一句话：做完第一步后看什么证据，决定继续、调整还是放弃（Small Ego：按证据修正）' },
  },
};

/** Updates kit-generated tasks on the caller's transaction, preserving matching occurrences and streaks. */
export async function configureKitInTransaction(c: Queryable, id: string, payload: unknown) {
  const kit = kitById(id);
  if (!kit) throw notFound('生活模块');
  const input = parse(z.object({ enabled: z.boolean(), config: z.record(z.string(), z.unknown()).default({}) }), payload);
  const { config, errors } = cleanConfig(kit, input.config);
  if (errors.length) throw new HttpError(400, 'KIT_CONFIG', errors.join('；'));
  const now = today();
  const created = await (async () => {
    await c.query('INSERT INTO lifestyle_kits(id,enabled,config) VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET enabled=EXCLUDED.enabled, config=EXCLUDED.config, updated_at=now()', [kit.id, input.enabled, JSON.stringify(config)]);
    const existing = (await c.query("SELECT * FROM tasks WHERE kit=$1 AND source=$2 AND status='todo' ORDER BY created_at FOR UPDATE", [kit.id, `kit:${kit.id}`])).rows;
    if (!input.enabled) {
      await c.query("DELETE FROM tasks WHERE kit=$1 AND source=$2 AND status='todo'", [kit.id, `kit:${kit.id}`]);
      return [];
    }
    const out = [];
    const retained = new Set<string>();
    for (const p of kit.plan(config)) {
      const key = typeof p.meta.exercise === 'string' ? p.meta.exercise : 'main';
      const current = existing.find((task) => !retained.has(task.id) && (task.meta?.kitItem ?? task.meta?.exercise ?? 'main') === key);
      const sameRepeat = current && JSON.stringify(current.repeat) === JSON.stringify(p.repeat);
      const due = sameRepeat ? current.due_date : p.repeat ? nextDate(p.repeat, now, now, true) : now;
      const meta = { ...(current?.meta ?? {}), ...p.meta, kitItem: key, ...(sameRepeat ? {} : { repeatAnchor: due }) };
      let notes = p.notes ?? '';
      if (current && kit.id === 'sam') {
        const checked = new Set(String(current.notes).split('\n').flatMap((line) => line.match(/^- \[x\] (.*)$/)?.[1] ?? []));
        notes = notes.split('\n').map((line) => checked.has(line.replace(/^- \[ \] /, '')) ? line.replace('- [ ] ', '- [x] ') : line).join('\n');
      } else if (sameRepeat && current) notes = current.notes;
      const result = current
        ? await c.query('UPDATE tasks SET title=$2,notes=$3,due_date=$4,kind=$5,repeat=$6,meta=$7,updated_at=now() WHERE id=$1 RETURNING *', [current.id, p.title, notes, due, p.kind, p.repeat ? JSON.stringify(p.repeat) : null, JSON.stringify(meta)])
        : await c.query('INSERT INTO tasks(title,notes,due_date,source,kind,kit,repeat,meta) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [p.title, notes, due, `kit:${kit.id}`, p.kind, kit.id, p.repeat ? JSON.stringify(p.repeat) : null, JSON.stringify(meta)]);
      retained.add(result.rows[0].id);
      out.push(toTask(result.rows[0]));
    }
    const removed = existing.filter((task) => !retained.has(task.id)).map((task) => task.id);
    if (removed.length) await c.query("DELETE FROM tasks WHERE id=ANY($1::uuid[]) AND status='todo'", [removed]);
    return out;
  })();
  return { id: kit.id, enabled: input.enabled, config, tasks: created };
}

export const lifestyleRoutes: Route = (app, { db, ai }) => {
  const prices = async () => (await one<{ value: PriceRef[] }>(db, 'SELECT value FROM settings WHERE key=$1', [PRICES]))?.value ?? defaultPrices;
  const waterToday = async () => aggregateWater((await rows<{ value: number }>(db, "SELECT value FROM health_metrics WHERE metric='water_ml' AND day=$1", [today()])).map((r) => r.value));

  app.get('/api/lifestyle', async () => {
    const saved = await rows<{ id: string; enabled: boolean; config: Record<string, unknown> }>(db, 'SELECT id, enabled, config FROM lifestyle_kits');
    const counts = await rows<{ kit: string; open: number; streak: number }>(db, `SELECT kit, count(*)::int AS open,
      coalesce(max(CASE
        WHEN meta->>'streak' ~ '^(0|[1-9][0-9]*)$' AND length(meta->>'streak') <= 10
          THEN CASE WHEN (meta->>'streak')::numeric <= 2147483647 THEN (meta->>'streak')::int ELSE 0 END
        ELSE 0
      END),0)::int AS streak
      FROM tasks WHERE kit IS NOT NULL AND status='todo' GROUP BY kit`);
    const dashui = saved.find((k) => k.id === 'dashui' && k.enabled);
    // What each kit looks like today: items due or finished today, and the next date it asks for something.
    const day = today();
    const todayRows = await rows<{ kit: string; total: number; done: number; next: string | null }>(db, `SELECT kit,
        count(*) FILTER (WHERE (status='todo' AND due_date <= $1) OR (status='done' AND completed_at::date = $1))::int AS total,
        count(*) FILTER (WHERE status='done' AND completed_at::date = $1)::int AS done,
        min(due_date) FILTER (WHERE status='todo')::text AS next
      FROM tasks WHERE kit IS NOT NULL GROUP BY kit`, [day]);
    const investment = await one<MoneyAggregate>(db, `SELECT ${moneyAggregate} FROM journal_entries WHERE kind='money' AND data->>'direction'='invest'`);
    const invested = investment ? moneyTotal(investment) : null;
    const dates = await rows<{ id: string; title: string; kind: string; due: string; since: string | null }>(db, "SELECT id, title, kind, due_date::text AS due, meta->>'since' AS since FROM tasks WHERE status='todo' AND kind IN ('deadline','anniversary') AND due_date IS NOT NULL ORDER BY due_date LIMIT 6");
    return {
      today: Object.fromEntries(todayRows.map((r) => [r.kit, { total: r.total, done: r.done, next: r.next }])),
      invested, investedInvalidRecords: investment?.invalid ?? 0,
      dates: dates.map((d) => ({ id: d.id, title: d.title, kind: d.kind, due: d.due, inDays: Math.round((new Date(`${d.due}T00:00:00Z`).getTime() - new Date(`${day}T00:00:00Z`).getTime()) / 86_400_000), ...(d.kind === 'anniversary' && d.since ? { together: Math.round((new Date(`${day}T00:00:00Z`).getTime() - new Date(`${d.since}T00:00:00Z`).getTime()) / 86_400_000) + 1 } : {}) })),
      kits: kits.map((k) => {
        const s = saved.find((x) => x.id === k.id);
        const c = counts.find((x) => x.kit === k.id);
        return { id: k.id, label: k.label, tagline: k.tagline, origin: k.origin, fields: k.fields, enabled: Boolean(s?.enabled), config: { ...defaultConfig(k), ...(s?.config ?? {}) }, openTasks: c?.open ?? 0, streak: c?.streak ?? 0 };
      }),
      exercises,
      water: await waterToday().then((water) => ({ today: water.total, invalidRecords: water.invalid, goal: dashui ? parseWaterGoal(dashui.config.goalMl ?? 2000) : null })),
      prices: await prices(),
    };
  });

  app.put('/api/lifestyle/kits/:id', async (req) => tx(db, (c) => configureKitInTransaction(c, (req.params as { id: string }).id, req.body)));

  /** One glass of water. Reaching the 喝大水 goal ticks today's habit, which also schedules tomorrow's. */
  app.post('/api/lifestyle/water', async (req) => {
    const { ml } = parse(z.object({ ml: z.number().int().min(-2000).max(3000) }), req.body);
    const day = today();
    const logged = await tx(db, async (c) => {
      // Commit the water event separately: a later task failure must never make
      // clients retry this additive action and record the same water twice.
      await c.query("SELECT id FROM lifestyle_kits WHERE id='dashui' FOR UPDATE");
      await saveMetrics(db, [{ metric: 'water_ml', value: ml, unit: 'ml', day, recordedAt: new Date().toISOString(), source: 'sunos', add: true }], c);
      const water = aggregateWater((await rows<{ value: number }>(c, "SELECT value FROM health_metrics WHERE metric='water_ml' AND day=$1", [day])).map((r) => r.value));
      const habit = await one<{ id: string; goal: unknown }>(c, "SELECT id, meta->'waterGoal' AS goal FROM tasks WHERE kit='dashui' AND status='todo' AND due_date <= $1 ORDER BY due_date LIMIT 1", [day]);
      const goal = parseWaterGoal(habit?.goal);
      return { today: water.total, invalidRecords: water.invalid, goal, taskId: habit?.id ?? null,
        shouldComplete: Boolean(habit && goal !== null && water.total !== null && !water.invalid && water.total >= goal) };
    });
    if (!logged.shouldComplete || !logged.taskId) return {
      water: { logged: true, today: logged.today, invalidRecords: logged.invalidRecords, goal: logged.goal },
      habit: { status: 'not_due' as const },
    };

    try {
      const completion = await tx(db, async (c) => {
        await c.query("SELECT id FROM lifestyle_kits WHERE id='dashui' FOR UPDATE");
        const currentWater = aggregateWater((await rows<{ value: number }>(c, "SELECT value FROM health_metrics WHERE metric='water_ml' AND day=$1", [day])).map((r) => r.value));
        if (currentWater.total === null || currentWater.invalid || logged.goal === null || currentWater.total < logged.goal) return 'not_due' as const;
        return await completeWaterHabit(c, logged.taskId!, day) ? 'completed' as const : 'failed' as const;
      });
      return {
        water: { logged: true, today: logged.today, invalidRecords: logged.invalidRecords, goal: logged.goal },
        habit: completion === 'completed' ? { status: 'completed' as const } : completion === 'not_due' ? { status: 'not_due' as const } : { status: 'failed' as const, taskId: logged.taskId },
      };
    } catch {
      // The water transaction is already committed. Expose a task-only retry path
      // through PATCH /api/tasks/:id so the client does not repeat the water POST.
      return {
        water: { logged: true, today: logged.today, invalidRecords: logged.invalidRecords, goal: logged.goal },
        habit: { status: 'failed' as const, taskId: logged.taskId },
      };
    }
  });

  app.get('/api/lifestyle/money', async (req) => {
    const { days = '30' } = req.query as { days?: string };
    const n = integerQuery(days, 30, 1, 3650);
    const totals = await rows<MoneyAggregate & { direction: string | null; record_count: number }>(db, `SELECT data->>'direction' AS direction, count(*)::int AS record_count, ${moneyAggregate}
      FROM journal_entries WHERE kind='money' AND entry_date > current_date - $1::int GROUP BY 1`, [n]);
    const by = (d: string) => moneyTotal(totals.find((t) => t.direction === d));
    const p = await prices();
    const saved = by('save'), spent = by('spend'), invested = by('invest');
    const kept = saved === null || invested === null || !Number.isFinite(saved + invested) ? null : saved + invested;
    return { days: n, saved, spent, invested, invalidRecords: totals.reduce((count, row) => count + row.invalid, 0), unclassifiedRecords: totals.filter((row) => !['save', 'spend', 'invest', 'income'].includes(row.direction ?? '')).reduce((count, row) => count + row.record_count, 0), conversions: { saved: kept === null ? [] : convertMoney(kept, p), spent: spent === null ? [] : convertMoney(spent, p) }, prices: p };
  });

  app.put('/api/lifestyle/prices', async (req) => {
    const list = parse(z.array(z.object({ id: z.string().max(40), label: z.string().min(1).max(40), unit: z.string().max(6), price: z.number().positive().max(1e9), note: z.string().max(80).default('') })).max(20), req.body);
    await db.query('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [PRICES, JSON.stringify(list)]);
    return { prices: list };
  });

  /** Paste a call for papers or an exam notice; the model reads the dates, the code converts them to local time. */
  app.post('/api/lifestyle/deadlines/extract', async (req) => {
    const input = parse(z.object({ text: z.string().min(10).max(30_000), model: modelRef.nullable().optional() }), req.body);
    const r = await ai.generate({ feature: 'tasks', model: input.model, schema: extractSchema, maxTokens: 3000,
      system: `你从通知里抄录截止时间，今天是 ${today()}。只抄原文写明的日期和时间，不推算、不补全；原文没有年份时按最近的未来日期补年份。`,
      prompt: input.text });
    const list = ((r.json ?? {}) as { deadlines?: { title: string; date: string; time?: string; zone?: string; category?: string }[] }).deadlines ?? [];
    const invalid: { title: string; date: string; reason: string }[] = [];
    const drafts = list.flatMap((d) => {
      let local;
      try {
        local = localDeadline(d.date, d.time, d.zone);
      } catch (error) {
        // A bad model item must not discard valid deadlines from the same notice.
        // localDeadline is authoritative; invalid dates/times/zones are reported,
        // while unknown named zones remain explicit unresolved drafts.
        if (error instanceof HttpError && ['DEADLINE_DATE', 'DEADLINE_TIME', 'DEADLINE_ZONE'].includes(error.code)) {
          invalid.push({ title: typeof d.title === 'string' ? d.title : '未命名日期', date: typeof d.date === 'string' ? d.date : '', reason: error.message });
          return [];
        }
        throw error;
      }
      return [{ title: d.title, category: d.category ?? 'other', original: { date: d.date, time: d.time ?? '', zone: d.zone ?? '' }, local, past: !local.unresolved && local.date < today() }];
    });
    return { drafts, invalid };
  });

  /** 黄毛视角: no posing, no waiting, no explaining. A stalled to-do becomes a first step for today. */
  app.post('/api/tasks/:id/huangmao', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ model: modelRef.nullable().optional() }), req.body ?? {});
    const t = await one<{ title: string; notes: string; created_at: string; due_date: string | null }>(db, 'SELECT title, notes, created_at, due_date FROM tasks WHERE id=$1', [id]);
    if (!t) throw notFound('任务');
    const r = await ai.generate({ feature: 'tasks', model: input.model, schema: huangmaoSchema, maxTokens: 800,
      system: '你是行动教练：不装、不等、不解释，直接把事办了；做完一步就按证据修正。动手之前先判断这件事从今天起还值不值得做：拖着没做的事，有时正说明它不重要、目标已经变了，或者只是因为已经投入、别人都在做才留着。值得就给第一步，该缩小就缩小，不值得就直说可以删掉。不说教，不鼓励空话。',
      prompt: `拖着没做的事：${t.title}${t.notes ? `\n备注：${t.notes.slice(0, 1000)}` : ''}\n创建于 ${String(t.created_at).slice(0, 10)}${t.due_date ? `，原定 ${t.due_date}` : ''}\n\n先判断从今天起还值不值得做，再给出现在就能开始的第一步。` });
    const out = r.json as { verdict?: 'do' | 'shrink' | 'drop'; why?: string; firstStep: string; minutes: number; noise: string; check: string };
    const verdict = out?.verdict === 'drop' || out?.verdict === 'shrink' ? out.verdict : 'do';
    // Not worth doing any more: nothing is added; the person decides whether to delete it.
    if (verdict === 'drop' && !out?.firstStep?.trim()) return { step: null, verdict, why: String(out?.why ?? '').slice(0, 300), firstStep: '', minutes: 0, noise: '', check: '' };
    if (!out?.firstStep) throw new HttpError(502, 'MODEL_EMPTY', '模型没有给出第一步，请再试一次');
    const step = await one(db, "INSERT INTO tasks(title,notes,due_date,priority,source,meta) VALUES ($1,$2,$3,2,'huangmao',$4) RETURNING *",
      [`${out.firstStep}（${out.minutes} 分钟）`, `${verdict === 'drop' ? `替代「${t.title}」` : `来自「${t.title}」`}${verdict !== 'do' && out.why ? `（${verdict === 'drop' ? '原来那件不值得做了' : '缩小了做法'}：${out.why}）` : ''}。\n先不管：${out.noise}\n做完看：${out.check}`, today(), JSON.stringify({ parentTask: id, verdict })]);
    return { step: toTask(step as any), ...out, verdict, why: String(out.why ?? '').slice(0, 300) };
  });
};
