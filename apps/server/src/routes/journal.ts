import { z } from 'zod';
import { clientOperation, checkClientBase } from '../client-operations.js';
import { createHash } from 'node:crypto';
import { one, rows, tx, type Queryable } from '../db.js';
import { dateString, idParam, localDayBounds, modelRef, notFound, parse, today, uuid, type Route, isCalendarDate, HttpError } from '../http.js';
import { cleanupDeletedAssets, lockAssetReferences } from '../assets.js';
import { quoted } from '../thinking/six-laws.js';
import { aggregateWater, parseWaterGoal } from '../health/water.js';

const kinds = z.enum(['note', 'mood', 'meal', 'workout', 'sleep', 'reflection', 'money']);

interface EntryRow { id: string; entry_date: string; kind: string; title: string; body: string; data: Record<string, unknown>; created_at: string; updated_at: string }
export const toEntry = (e: EntryRow) => ({ id: e.id, date: e.entry_date, kind: e.kind, title: e.title, body: e.body, data: e.data, createdAt: e.created_at, updatedAt: e.updated_at });

const entryFields = {
  date: dateString,
  kind: kinds,
  title: z.string().max(200),
  body: z.string().max(50_000),
  data: z.record(z.string(), z.unknown()),
};
const entryInput = z.object({ ...entryFields, date: entryFields.date.optional(), kind: kinds.default('note'), title: entryFields.title.default(''), body: entryFields.body.default(''), data: entryFields.data.default({}) });
// PATCH must not inherit defaults, or omitted fields would be reset.
const entryPatch = z.object(entryFields).partial();

const nonnegative = z.number().nonnegative().nullable().optional();
const numericData: Record<string, z.ZodType> = {
  meal: z.object({ kcal: nonnegative, proteinG: nonnegative, carbsG: nonnegative, fatG: nonnegative, fiberG: nonnegative,
    items: z.array(z.object({ name: z.string().optional(), kcal: nonnegative, proteinG: nonnegative, carbsG: nonnegative, fatG: nonnegative }).passthrough()).optional() }).passthrough(),
  workout: z.object({ minutes: nonnegative, kcal: nonnegative, distanceKm: nonnegative, intensity: nonnegative }).passthrough(),
  sleep: z.object({ hours: z.number().nonnegative().max(24).nullable().optional(), quality: nonnegative }).passthrough(),
  mood: z.object({ mood: z.number().int().min(1).max(5).nullable().optional() }).passthrough(),
  money: z.object({ amount: nonnegative, direction: z.enum(['spend', 'save', 'invest', 'income']).optional() }).passthrough(),
};

/** Validate stored numeric shapes without interpreting or vetoing a person's manual record. */
export function validateJournalData(kind: string, data: Record<string, unknown>, previous?: Record<string, unknown>) {
  const schema = numericData[kind];
  if (!schema) return;
  const result = schema.safeParse(data);
  if (result.success) return;
  // Old clients send the whole data object when editing a text field. Permit
  // unchanged legacy invalid values while still validating every new value.
  const at = (value: unknown, path: PropertyKey[]) => path.reduce<unknown>((item, key) => item != null && typeof item === 'object' ? (item as Record<PropertyKey, unknown>)[key] : undefined, value);
  if (previous && result.error.issues.every((issue) => JSON.stringify(at(data, issue.path)) === JSON.stringify(at(previous, issue.path)))) return;
  parse(schema, data);
}

export async function retainAsset(c: Queryable, data: Record<string, unknown>, previous?: Record<string, unknown>) {
  const previousIds = new Set(assetReferences(previous));
  const ids = [...new Set((['assetId', 'photoId'] as const)
    .filter((key) => data[key] != null && data[key] !== previous?.[key])
    .map((key) => parse(z.string().uuid(), data[key]).toLowerCase())
    .filter((id) => !previousIds.has(id)))].sort();
  for (const id of ids) {
    if (!await one(c, 'SELECT id FROM assets WHERE id=$1 AND deleted_at IS NULL FOR KEY SHARE', [id])) throw notFound('图片');
  }
}

export function assetReferences(data: Record<string, unknown> | null | undefined): string[] {
  return [...new Set([data?.assetId, data?.photoId].filter((id): id is string => typeof id === 'string' && z.string().uuid().safeParse(id).success).map((id) => id.toLowerCase()))].sort();
}

export async function releaseAssets(c: Queryable, ids: string[]): Promise<string[]> {
  const removed: string[] = [];
  for (const id of ids) {
    if (await one(c, "SELECT id FROM journal_entries WHERE lower(data->>'assetId')=$1 OR lower(data->>'photoId')=$1 LIMIT 1", [id])) continue;
    const result = await c.query('UPDATE assets SET deleted_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING id', [id]);
    removed.push(...result.rows.map((asset) => asset.id as string));
  }
  return removed;
}

const nutritionSchema = {
  type: 'object',
  properties: {
    items: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, amount: { type: 'string' }, kcal: { type: 'number' } }, required: ['name', 'kcal'] } },
    kcal: { type: 'number' }, proteinG: { type: 'number' }, carbsG: { type: 'number' }, fatG: { type: 'number' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    note: { type: 'string' },
  },
  required: ['items', 'kcal', 'proteinG', 'carbsG', 'fatG', 'confidence'],
};

const reflectionSchema = {
  type: 'object', required: ['markdown', 'lesson'],
  properties: {
    markdown: { type: 'string', description: '每日复盘正文（Markdown）' },
    lesson: {
      type: ['object', 'null'], description: '今天最值得记住的一条教训；记录不足时为 null',
      required: ['happened', 'gap', 'why', 'rule'],
      properties: {
        happened: { type: 'string', description: '发生了什么，一句话' },
        gap: { type: 'string', description: '和预期差在哪' },
        why: { type: 'string', description: '背后的原因（机制）' },
        alt: { type: 'string', description: '另一种也能解释这件事的原因，和 why 不同；实在想不出就留空' },
        tell: { type: 'string', description: '下次再发生时，看什么能分清是 why 还是 alt；alt 为空时留空' },
        rule: { type: 'string', description: '下次可以照做的规则：「下次/如果/当……就……」' },
      },
    },
    repeat: {
      type: ['object', 'null'], description: '今天又犯了以前某条规则想避免的错误时填写；没有就填 null，不要硬凑',
      required: ['rule', 'evidence'],
      properties: {
        rule: { type: 'string', description: '被违反的那条旧规则，从「以前复盘总结的规则」里原样照抄' },
        evidence: { type: 'string', description: '今天的记录里说明又犯了的那句原话，逐字照抄' },
      },
    },
  },
};

/** `alt` and `tell` (2026-11-17): a rival cause and how the next occurrence would tell the two apart, so one guess is
 * not stored as the cause. Absent when the model gave none or the rival is the same cause reworded. */
export interface Lesson { happened: string; gap: string; why: string; rule: string; alt?: string; tell?: string }
/** One day on which an earlier rule was broken again: the rule as first written, the day it was written, the proof. */
export interface RuleRepeat { rule: string; since: string; evidence: string }

const sameRule = (a: string, b: string) => a.replace(/[\s，,。.、；;：:「」“”"'！!？?]/g, '') === b.replace(/[\s，,。.、；;：:「」“”"'！!？?]/g, '');

/**
 * 「又犯了」 counts only when it can be checked: the rule must be one of the earlier rules (same text, punctuation
 * aside) and the evidence must be a quote from the day's own records. Otherwise it is dropped, so the count of
 * repeats cannot be inflated by a model's impression.
 */
export function settleRepeat(raw: unknown, earlier: { rule: string; day: string }[], records: string): RuleRepeat | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rule = typeof r.rule === 'string' ? r.rule.trim() : '';
  const evidence = typeof r.evidence === 'string' ? r.evidence.trim().slice(0, 200) : '';
  if (!rule || !evidence) return null;
  // The oldest entry with that rule is when it was first written.
  const matches = earlier.filter((e) => sameRule(e.rule, rule)).sort((a, b) => a.day.localeCompare(b.day));
  if (!matches.length || !quoted(evidence, records)) return null;
  return { rule: matches[0].rule, since: matches[0].day, evidence };
}

/**
 * A lesson is kept only when its rule can be acted on: a condition and an action (「如果/当/下次……就/先/改……」), not a
 * slogan like 「要更自律」. Anything else is dropped rather than stored as a rule.
 */
export function settleLesson(raw: unknown): Lesson | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (x: unknown, n: number) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
  const lesson: Lesson = { happened: str(r.happened, 200), gap: str(r.gap, 200), why: str(r.why, 200), rule: str(r.rule, 160) };
  // A rival cause counts only when it is a different cause and comes with a way to tell the two apart.
  const alt = str(r.alt, 200), tell = str(r.tell, 200);
  const norm = (x: string) => x.replace(/[\s，,。.、；;：:「」！!？?]/g, '');
  if (alt && tell && norm(alt) !== norm(lesson.why) && !norm(lesson.why).includes(norm(alt)) && !norm(alt).includes(norm(lesson.why))) { lesson.alt = alt; lesson.tell = tell; }
  if (!lesson.happened || !lesson.rule) return null;
  // A trigger (下次/如果/当…), then an action word followed by what to do: 「下次就先关手机」 counts, 「下次多注意」 does not.
  const actionable = /(?:下次|如果|若|当|每当|一旦|只要)[^。]*?(?:就|先|改|再|立即|马上|把|用|停|不)[^。]{2,}/.test(lesson.rule) && !/^(?:下次)?(?:要|多|少|更|注意|保持|坚持|努力)[^，。]{0,8}$/.test(lesson.rule);
  return actionable ? lesson : null;
}

export const journalRoutes: Route = (app, { db, ai }) => {
  /** Rules drawn from daily reviews, newest first: the lesson library. */
  app.get('/api/journal/lessons', async () => {
    const list = await rows<{ day: string; lesson: Lesson }>(db, "SELECT entry_date::text AS day, data->'lesson' AS lesson FROM journal_entries WHERE kind='reflection' AND data ? 'lesson' ORDER BY entry_date DESC, created_at DESC LIMIT 100");
    // How often each rule was broken again afterwards, from the repeats the daily reviews recorded with their proof.
    const repeats = await rows<{ day: string; repeat: RuleRepeat }>(db, "SELECT entry_date::text AS day, data->'repeat' AS repeat FROM journal_entries WHERE kind='reflection' AND data ? 'repeat' ORDER BY entry_date DESC LIMIT 300");
    const broken = new Map<string, { count: number; last: string; evidence: string }>();
    for (const r of repeats) {
      if (!r.repeat || typeof r.repeat.rule !== 'string') continue;
      const k = r.repeat.rule;
      const cur = broken.get(k);
      if (cur) cur.count++; else broken.set(k, { count: 1, last: r.day, evidence: String(r.repeat.evidence ?? '') });
    }
    return { items: list.filter((x) => x.lesson && typeof x.lesson.rule === 'string').map((x) => { const b = broken.get(x.lesson.rule); return { day: x.day, ...x.lesson, broken: b?.count ?? 0, ...(b ? { lastBroken: b.last, lastEvidence: b.evidence } : {}) }; }) };
  });

  const reflectionWork = new Map<string, Promise<ReturnType<typeof toEntry>>>();
  app.get('/api/journal', async (req) => {
    const q = req.query as { from?: string; to?: string; kind?: string };
    // A real calendar date, not just its shape: 2026-02-30 reached Postgres and returned a 500 (code review, 2026-11-14).
    // An empty parameter means 「not given」: `??` let '' through to Postgres as a date → 500 (fuzz probe, 2026-11-14).
    const toRaw = q.to || undefined, fromRaw = q.from || undefined;
    if ((toRaw && !isCalendarDate(toRaw)) || (fromRaw && !isCalendarDate(fromRaw))) throw new HttpError(400, 'VALIDATION_ERROR', '请填写有效的日历日期（YYYY-MM-DD，年份在 1900 到 2999 之间）');
    const to = toRaw ?? today();
    const from = fromRaw ?? '1900-01-01';
    const items = await rows<EntryRow>(db,
      `SELECT * FROM journal_entries WHERE entry_date BETWEEN $1 AND $2 ${q.kind ? 'AND kind=$3' : ''} ORDER BY entry_date DESC, created_at DESC`,
      q.kind ? [from, to, q.kind] : [from, to]);
    return { items: items.map(toEntry) };
  });

  app.get('/api/journal/:id', async (req) => {
    const entry = await one<EntryRow>(db, 'SELECT * FROM journal_entries WHERE id=$1', [parse(idParam, req.params).id]);
    if (!entry) throw notFound('记录');
    return toEntry(entry);
  });

  app.post('/api/journal', async (req) => {
    const input = parse(entryInput, req.body);
    validateJournalData(input.kind, input.data);
    const opId = parse(z.object({ opId: uuid.optional() }), req.body).opId;
    return clientOperation(db, opId, 'journal.create', input, async (c) => {
      await retainAsset(c, input.data);
      const entry = await one<EntryRow>(c, 'INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,$2,$3,$4,$5) RETURNING *', [input.date ?? today(), input.kind, input.title, input.body, JSON.stringify(input.data)]);
      return toEntry(entry!);
    }, lockAssetReferences);
  });

  app.patch('/api/journal/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(entryPatch, req.body);
    const control = parse(z.object({ opId: uuid.optional(), _base: z.record(z.string(), z.unknown()).optional() }), req.body);
    let removedAssets: string[] = [];
    const result = await clientOperation(db, control.opId, `journal.patch:${id}`, { input, base: control._base }, async (c) => {
      const current = await one<EntryRow>(c, 'SELECT * FROM journal_entries WHERE id=$1 FOR UPDATE', [id]);
      if (!current) throw notFound('记录');
      checkClientBase(toEntry(current), control._base, Boolean(control.opId), Object.keys(input));
      // Existing malformed numeric fields must not prevent editing unrelated text.
      if (input.data !== undefined || (input.kind !== undefined && input.kind !== current.kind)) validateJournalData(input.kind ?? current.kind, input.data ?? current.data, (input.kind ?? current.kind) === current.kind ? current.data : undefined);
      const oldIds = assetReferences(current.data);
      const newIds = assetReferences(input.data ?? current.data);
      // Lock all affected assets in a stable order before testing or changing references.
      for (const assetId of [...new Set([...oldIds, ...newIds])].sort()) await c.query('SELECT id FROM assets WHERE id=$1 FOR UPDATE', [assetId]);
      if (input.data) await retainAsset(c, input.data, current.data);
      const entry = await one<EntryRow>(c, 'UPDATE journal_entries SET entry_date=$2, kind=$3, title=$4, body=$5, data=$6, updated_at=now() WHERE id=$1 RETURNING *',
        [id, input.date ?? current.entry_date, input.kind ?? current.kind, input.title ?? current.title, input.body ?? current.body, JSON.stringify(input.data ?? current.data)]);
      removedAssets = await releaseAssets(c, oldIds.filter((assetId) => !newIds.includes(assetId)));
      return toEntry(entry!);
    }, lockAssetReferences);
    if (removedAssets.length) await cleanupDeletedAssets(db, removedAssets);
    return result;
  });

  app.delete('/api/journal/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const removedAssets = await tx(db, async (c) => {
      await lockAssetReferences(c);
      const entry = await one<EntryRow>(c, 'DELETE FROM journal_entries WHERE id=$1 RETURNING *', [id]);
      const ids = entry ? assetReferences(entry.data) : [];
      for (const assetId of ids) await c.query('SELECT id FROM assets WHERE id=$1 FOR UPDATE', [assetId]);
      return releaseAssets(c, ids);
    });
    await cleanupDeletedAssets(db, removedAssets);
    return { ok: true };
  });

  app.post('/api/journal/estimate-meal', async (req) => {
    const input = parse(z.object({ description: z.string().min(2).max(2000), model: modelRef.nullable().optional() }), req.body);
    const result = await ai.generate({
      feature: 'journal', lens: 'none', model: input.model, schema: nutritionSchema, maxTokens: 3000,
      system: '你是营养师。根据用户对一餐的描述估算热量和三大营养素，份量不明确时按中国成年人常见份量估计并在 note 中说明假设。数值为整数，单位千卡和克。',
      prompt: input.description,
    });
    return result.json;
  });

  app.post('/api/journal/reflect', async (req) => {
    const input = parse(z.object({ date: dateString.optional(), model: modelRef.nullable().optional() }), req.body ?? {});
    const date = input.date ?? today();
    const [dayStart, dayEnd] = localDayBounds(date);
    const entries = await rows<EntryRow>(db, "SELECT * FROM journal_entries WHERE entry_date=$1 AND kind<>'reflection' ORDER BY created_at,id", [date]);
    const done = await rows<{ title: string }>(db, "SELECT title FROM tasks WHERE status='done' AND completed_at >= $1::timestamptz AND completed_at < $2::timestamptz ORDER BY title", [dayStart, dayEnd]);
    const open = await rows<{ title: string }>(db, "SELECT title FROM tasks WHERE status='todo' AND due_date <= $1 ORDER BY due_date,id LIMIT 20", [date]);
    // Older or restored records can contain JSON null or other non-object data.
    // Include nonempty context without failing the reflection on JSON null.
    const lines = entries.map((e) => {
      const data = e.data as unknown;
      const hasData = data !== null && (typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length > 0);
      return `- [${e.kind}] ${e.title} ${e.body} ${hasData ? JSON.stringify(data) : ''}`.trim();
    });
    // 生活模块 for the day: habits done and missed with streaks, water against the goal, money in and out.
    const habits = await rows<{ title: string; status: string; streak: number; kit: string | null }>(db, "SELECT title, status, coalesce((meta->>'streak')::int,0) AS streak, kit FROM tasks WHERE kind='habit' AND ((status='done' AND completed_at >= $2::timestamptz AND completed_at < $3::timestamptz) OR (status='todo' AND due_date=$1)) ORDER BY id", [date, dayStart, dayEnd]);
    const water = aggregateWater((await rows<{ value: number }>(db, "SELECT value FROM health_metrics WHERE metric='water_ml' AND day=$1", [date])).map((row) => row.value));
    const waterGoalRow = await one<{ goal: unknown }>(db, "SELECT config->'goalMl' AS goal FROM lifestyle_kits WHERE id='dashui' AND enabled");
    const waterGoal = waterGoalRow ? parseWaterGoal(waterGoalRow.goal) : null;
    const kitLines = [
      ...habits.map((h) => `- 习惯「${h.title}」${h.status === 'done' ? `已完成，连续 ${h.streak} 次` : '还没做'}`),
      ...(waterGoalRow ? [`- 喝大水：${water.total === null ? '未知' : `${water.invalid ? '已知部分 ' : ''}${water.total}`} / ${waterGoal ?? '目标未知'} ml${water.invalid ? `（${water.invalid} 条记录无效）` : ''}`] : []),
    ];
    // Earlier rules from these reviews, so a repeated mistake is named instead of rediscovered (「不重复犯同样的错误」).
    const earlier = (await rows<{ rule: string; day: string }>(db, "SELECT data->'lesson'->>'rule' AS rule, entry_date::text AS day FROM journal_entries WHERE kind='reflection' AND data ? 'lesson' AND entry_date < $1 ORDER BY entry_date DESC LIMIT 12", [date])).filter((r) => r.rule);
    const { ref } = await ai.resolve('journal', input.model);
    const prompt = `${earlier.length ? `以前复盘总结的规则：\n${earlier.map((r) => `- ${r.day}：${r.rule}`).join('\n')}\n\n` : ''}日期：${date}\n记录：\n${lines.join('\n') || '（无）'}${kitLines.length ? `\n生活模块：\n${kitLines.join('\n')}` : ''}\n已完成任务：${done.map((d) => d.title).join('、') || '无'}\n到期未完成：${open.map((d) => d.title).join('、') || '无'}`;
    const system = `你是温和而直接的复盘教练。复盘的目的是让每一次实践都成为下一轮认知升级的训练数据。基于用户当天的记录和任务：
1. markdown：每日复盘（Markdown，200-350 字）：今天的亮点、值得注意的模式（睡眠/饮食/情绪/运动/喝水之间的联系，习惯的连续天数，花钱和攒钱）、未完成事项的处理建议、明天最重要的 1-3 件事。习惯断了就直接说明天从哪一个最小动作接上，不评判。
2. lesson：从今天最值得记住的一件事里提炼一条教训：发生了什么、和预期差在哪、背后的原因（机制，不是情绪），以及一条下次可以照做的规则，写成「下次/如果/当……就……」。再写一个也能解释这件事、但和你给的原因不同的原因（alt），以及下次再发生时看什么能分清是哪一个（tell）；不要把一个猜测当成唯一的原因。记录里没有足够信息时 lesson 填 null，不要硬凑。
${earlier.length ? '3. repeat：如果今天的记录显示又犯了上面某条旧规则想避免的错误，把那条规则原样照抄到 repeat.rule，把今天记录里说明这一点的原话照抄到 repeat.evidence，并在 markdown 里直接点出来；没有就填 null。只有记录里有原话能证明时才填。' : ''}
不要编造记录中没有的事实。`;

    const key = createHash('sha256').update(JSON.stringify({ date, prompt, system, model: { providerId: ref.providerId, model: ref.model, effort: ref.effort ?? null } })).digest('hex');
    const existing = await one<EntryRow>(db, "SELECT * FROM journal_entries WHERE entry_date=$1 AND kind='reflection' AND data->>'reflectionInputKey'=$2", [date, key]);
    if (existing) return toEntry(existing);
    const pending = reflectionWork.get(key);
    if (pending) return pending;
    const create = async () => {
      const result = await ai.generate({ feature: 'journal', model: ref, maxTokens: 3000, system: system, prompt, schema: reflectionSchema });
      const out = (result.json ?? {}) as { markdown?: unknown; lesson?: unknown; repeat?: unknown };
      const body = typeof out.markdown === 'string' && out.markdown.trim() ? out.markdown : result.text;
      const lesson = settleLesson(out.lesson);
      const repeat = settleRepeat(out.repeat, earlier, [...lines, ...kitLines, ...open.map((d) => `到期未完成：${d.title}`)].join('\n'));
      const inserted = await one<EntryRow>(db, "INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','每日复盘',$2,$3) ON CONFLICT DO NOTHING RETURNING *", [date, body, JSON.stringify({ reflectionInputKey: key, ...(lesson ? { lesson } : {}), ...(repeat ? { repeat } : {}) })]);
      const entry = inserted ?? await one<EntryRow>(db, "SELECT * FROM journal_entries WHERE entry_date=$1 AND kind='reflection' AND data->>'reflectionInputKey'=$2", [date, key]);
      if (!entry) throw notFound('复盘');
      return toEntry(entry);
    };
    const work = create().finally(() => { if (reflectionWork.get(key) === work) reflectionWork.delete(key); });
    reflectionWork.set(key, work);
    return work;
  });
};
