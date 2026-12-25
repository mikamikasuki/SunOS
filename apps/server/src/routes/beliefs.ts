import { z } from 'zod';
import { one, rows, tx } from '../db.js';
import { dateString, HttpError, idParam, notFound, parse, today, uuid, type Route } from '../http.js';

/**
 * 判断簿: the judgments behind the user's decisions, each with what it rests on, what would change it and when to
 * check it against reality. Checking one records what actually happened; a wrong one is kept (refuted) and a revised
 * one is replaced by a new judgment that points back at it, so the history of changed minds stays visible.
 */
interface BeliefRow {
  id: string; statement: string; basis: string; confidence: '高' | '中' | '低'; conditions: string; recheck_on: string | null;
  source: string; source_ref: Record<string, unknown>; map_id: string | null; previous_id: string | null;
  status: 'active' | 'confirmed' | 'refuted' | 'revised'; reviews: BeliefReview[]; probability: number | null; created_at: string; updated_at: string; map_title?: string | null;
}
export interface BeliefReview { at: string; verdict: Verdict; outcome: string; revisedTo?: string; nextId?: string }
type Verdict = 'holds' | 'confirmed' | 'refuted' | 'revised';

export const toBelief = (b: BeliefRow) => ({
  id: b.id, statement: b.statement, basis: b.basis, confidence: b.confidence, probability: b.probability == null ? null : Math.round(Number(b.probability) * 1000) / 1000, conditions: b.conditions, recheckOn: b.recheck_on,
  source: b.source, sourceRef: b.source_ref ?? {}, mapId: b.map_id, mapTitle: b.map_title ?? null, previousId: b.previous_id,
  status: b.status, reviews: b.reviews ?? [], createdAt: b.created_at, updatedAt: b.updated_at,
  due: b.status === 'active' && b.recheck_on !== null && b.recheck_on <= today(),
});

const select = 'SELECT b.*, b.recheck_on::text AS recheck_on, m.title AS map_title FROM beliefs b LEFT JOIN maps m ON m.id = b.map_id';
const confidence = z.enum(['高', '中', '低']);
const fields = {
  statement: z.string().trim().min(1, '判断不能为空').max(500),
  basis: z.string().max(2000),
  confidence,
  conditions: z.string().max(1000),
  recheckOn: dateString.nullable(),
};
const createSchema = z.object({
  ...fields,
  basis: fields.basis.optional(), confidence: confidence.optional(), conditions: fields.conditions.optional(), recheckOn: fields.recheckOn.optional(),
  source: z.enum(['manual', 'chat', 'first_principles', 'map', 'brief', 'journal']).optional(),
  sourceRef: z.record(z.string(), z.unknown()).optional(),
  mapId: uuid.nullable().optional(),
  probability: z.number().min(0).max(1).nullable().optional(),
});
const patchSchema = z.object(fields).partial().refine((v) => Object.keys(v).length > 0, '没有要修改的内容');
const reviewSchema = z.object({
  verdict: z.enum(['holds', 'confirmed', 'refuted', 'revised']),
  outcome: z.string().trim().min(1, '写一句现实中实际发生了什么').max(1000),
  revisedTo: z.string().trim().min(1).max(500).optional(),
  nextRecheckOn: dateString.nullable().optional(),
}).refine((v) => v.verdict !== 'revised' || Boolean(v.revisedTo), { message: '修正判断时要写修正后的判断', path: ['revisedTo'] });

/**
 * How often the user's judgments held up, per stated confidence. 「仍成立」 at a check is not counted: it is not settled.
 * A revised judgment counts apart from a wrong one, since part of it survived.
 */
export function calibration(list: Pick<BeliefRow, 'confidence' | 'status'>[]) {
  const by = (c: '高' | '中' | '低') => {
    const settled = list.filter((b) => b.confidence === c && b.status !== 'active');
    const right = settled.filter((b) => b.status === 'confirmed').length;
    const wrong = settled.filter((b) => b.status === 'refuted').length;
    const revised = settled.filter((b) => b.status === 'revised').length;
    return { confidence: c, settled: settled.length, right, wrong, revised, hitRate: settled.length ? right / settled.length : null };
  };
  return [by('高'), by('中'), by('低')];
}

/**
 * Brier score and a reliability table for judgments that carried a probability and have been settled as confirmed (1)
 * or refuted (0). Revised and still-open judgments are left out: neither is a clean outcome. 0 is perfect; always saying
 * 50% scores 0.25. `bySource` separates the system's own judgments (chat decisions, first principles) from hand-written
 * ones, so the system is scored too.
 */
export function brier(list: Pick<BeliefRow, 'probability' | 'status' | 'source'>[]) {
  const scored = list.filter((b) => b.probability !== null && b.probability !== undefined && (b.status === 'confirmed' || b.status === 'refuted'))
    .map((b) => ({ p: Number(b.probability), y: b.status === 'confirmed' ? 1 : 0, system: b.source !== 'manual' }));
  const score = (xs: typeof scored) => (xs.length ? Math.round((xs.reduce((s, x) => s + (x.p - x.y) ** 2, 0) / xs.length) * 1000) / 1000 : null);
  const bins = [[0, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 1.0000001]].map(([lo, hi]) => {
    const xs = scored.filter((x) => x.p >= lo && x.p < hi);
    return { from: Math.round(lo * 100), to: Math.min(100, Math.round(hi * 100)), n: xs.length, said: xs.length ? Math.round((xs.reduce((s, x) => s + x.p, 0) / xs.length) * 1000) / 1000 : null, happened: xs.length ? Math.round((xs.reduce((s, x) => s + x.y, 0) / xs.length) * 1000) / 1000 : null };
  });
  return { n: scored.length, score: score(scored), bySource: { system: score(scored.filter((x) => x.system)), manual: score(scored.filter((x) => !x.system)) }, bins };
}

export const beliefRoutes: Route = (app, { db }) => {
  app.get('/api/beliefs', async (req) => {
    const q = parse(z.object({ status: z.enum(['active', 'confirmed', 'refuted', 'revised', 'all']).optional(), due: z.enum(['1']).optional(), mapId: uuid.optional() }), req.query);
    const where: string[] = []; const params: unknown[] = [];
    if (q.status && q.status !== 'all') { params.push(q.status); where.push(`b.status = $${params.length}`); }
    if (q.due) { params.push(today()); where.push(`b.status = 'active' AND b.recheck_on IS NOT NULL AND b.recheck_on <= $${params.length}`); }
    if (q.mapId) { params.push(q.mapId); where.push(`b.map_id = $${params.length}`); }
    const list = await rows<BeliefRow>(db, `${select} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY (b.status = 'active') DESC, b.recheck_on ASC NULLS LAST, b.created_at DESC LIMIT 500`, params);
    const all = await rows<Pick<BeliefRow, 'confidence' | 'status' | 'probability' | 'source'>>(db, 'SELECT confidence, status, probability, source FROM beliefs');
    return { items: list.map(toBelief), calibration: calibration(all), brier: brier(all), counts: { active: all.filter((b) => b.status === 'active').length, changed: all.filter((b) => b.status === 'refuted' || b.status === 'revised').length } };
  });

  app.get('/api/beliefs/:id', async (req) => {
    const b = await one<BeliefRow>(db, `${select} WHERE b.id=$1`, [parse(idParam, req.params).id]);
    if (!b) throw notFound('判断');
    // The chain this judgment came from, oldest first, so a revision shows what it replaced.
    const chain: ReturnType<typeof toBelief>[] = [];
    let prev = b.previous_id;
    for (let i = 0; prev && i < 20; i++) {
      const p = await one<BeliefRow>(db, `${select} WHERE b.id=$1`, [prev]);
      if (!p) break;
      chain.unshift(toBelief(p));
      prev = p.previous_id;
    }
    return { belief: toBelief(b), history: chain };
  });

  app.post('/api/beliefs', async (req, reply) => {
    const v = parse(createSchema, req.body);
    if (v.mapId && !(await one(db, 'SELECT 1 FROM maps WHERE id=$1', [v.mapId]))) throw notFound('地图');
    const b = await one<BeliefRow>(db, `INSERT INTO beliefs(statement, basis, confidence, conditions, recheck_on, source, source_ref, map_id, probability) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [v.statement, v.basis ?? '', v.confidence ?? '中', v.conditions ?? '', v.recheckOn ?? null, v.source ?? 'manual', JSON.stringify(v.sourceRef ?? {}), v.mapId ?? null, v.probability ?? null]);
    reply.code(201);
    return toBelief((await one<BeliefRow>(db, `${select} WHERE b.id=$1`, [b!.id]))!);
  });

  app.patch('/api/beliefs/:id', async (req) => {
    const id = parse(idParam, req.params).id;
    const v = parse(patchSchema, req.body);
    const cols: Record<string, string> = { statement: 'statement', basis: 'basis', confidence: 'confidence', conditions: 'conditions', recheckOn: 'recheck_on' };
    const sets: string[] = []; const params: unknown[] = [id];
    for (const [k, col] of Object.entries(cols)) if (k in v) { params.push((v as Record<string, unknown>)[k]); sets.push(`${col}=$${params.length}`); }
    const updated = await one<{ id: string }>(db, `UPDATE beliefs SET ${sets.join(', ')}, updated_at=now() WHERE id=$1 RETURNING id`, params);
    if (!updated) throw notFound('判断');
    return toBelief((await one<BeliefRow>(db, `${select} WHERE b.id=$1`, [id]))!);
  });

  /** Check a judgment against what happened. Only an active judgment can be checked. */
  app.post('/api/beliefs/:id/review', async (req) => {
    const id = parse(idParam, req.params).id;
    const v = parse(reviewSchema, req.body);
    return tx(db, async (c) => {
      const b = await one<BeliefRow>(c, 'SELECT *, recheck_on::text AS recheck_on FROM beliefs WHERE id=$1 FOR UPDATE', [id]);
      if (!b) throw notFound('判断');
      if (b.status !== 'active') throw new HttpError(409, 'BELIEF_SETTLED', '这条判断已经有结论，不能再复查；可以新记一条');
      const review: BeliefReview = { at: new Date().toISOString(), verdict: v.verdict, outcome: v.outcome };
      let next: BeliefRow | null = null;
      if (v.verdict === 'revised') {
        review.revisedTo = v.revisedTo;
        next = await one<BeliefRow>(c, `INSERT INTO beliefs(statement, basis, confidence, conditions, recheck_on, source, source_ref, map_id, previous_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [v.revisedTo, `修正自「${b.statement.slice(0, 120)}」：${v.outcome}`.slice(0, 2000), b.confidence, b.conditions, v.nextRecheckOn ?? null, b.source, JSON.stringify(b.source_ref ?? {}), b.map_id, b.id]);
        review.nextId = next!.id;
      }
      const status = v.verdict === 'holds' ? 'active' : v.verdict;
      // 「仍成立」 keeps it open: move the recheck to the next date given, or clear it so it does not stay due.
      const recheck = v.verdict === 'holds' ? (v.nextRecheckOn ?? null) : b.recheck_on;
      await c.query('UPDATE beliefs SET status=$2, reviews = reviews || $3::jsonb, recheck_on=$4, updated_at=now() WHERE id=$1', [id, status, JSON.stringify([review]), recheck]);
      const saved = (await one<BeliefRow>(c, `${select} WHERE b.id=$1`, [id]))!;
      const created = next ? (await one<BeliefRow>(c, `${select} WHERE b.id=$1`, [next.id]))! : null;
      return { belief: toBelief(saved), next: created ? toBelief(created) : null };
    });
  });

  app.delete('/api/beliefs/:id', async (req) => {
    const id = parse(idParam, req.params).id;
    const gone = await one(db, 'DELETE FROM beliefs WHERE id=$1 RETURNING id', [id]);
    if (!gone) throw notFound('判断');
    return { ok: true };
  });
};
