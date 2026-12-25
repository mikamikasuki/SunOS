import { z } from 'zod';
import { one, tx } from '../db.js';
import { integerQuery, HttpError, idParam, modelRef, notFound, parse, type Route } from '../http.js';
import { buildBrief, enrichBriefItems, type BriefItem } from '../brief/brief.js';
import { categoryLabel, sources } from '../brief/sources.js';

interface BriefRow { id: string; day: string; status: string; stage: string; theme: string; items: unknown[]; stats: Record<string, unknown>; error: string | null; created_at: string; finished_at: string | null }
const toBrief = (b: BriefRow) => ({ id: b.id, day: b.day, status: b.status, stage: b.stage, theme: b.theme, items: b.items, stats: b.stats, error: b.error, createdAt: b.created_at, finishedAt: b.finished_at });

export const briefRoutes: Route = (app, { db, ai }) => {
  const failed = new Map<string, string>();
  const active = new Set<string>();
  const failureWrites = new Map<string, Promise<void>>();
  const persistFailures = async () => {
    for (const [id, error] of failed) {
      if (active.has(id)) continue;
      let writing = failureWrites.get(id);
      if (!writing) {
        writing = (async () => {
          try {
            await db.query("UPDATE daily_briefs SET status='failed', error=$2, finished_at=now() WHERE id=$1 AND status='running'", [id, error]);
            if (failed.get(id) === error) failed.delete(id);
          } catch { /* Retain the terminal state until storage is available again. */ }
        })();
        failureWrites.set(id, writing);
      }
      await writing;
      if (failureWrites.get(id) === writing) failureWrites.delete(id);
    }
  };
  const launch = (id: string, work: () => Promise<void>) => {
    active.add(id);
    void Promise.resolve().then(work)
      .catch((error: unknown) => { failed.set(id, error instanceof Error ? error.message : String(error)); })
      .finally(async () => { active.delete(id); await persistFailures(); })
      .catch((error: unknown) => { console.error('日报终态保存待重试', { id, code: (error as { code?: string } | null)?.code }); });
  };
  // A brief is built in-process, so one still marked running when the server starts was cut off by the restart.
  app.addHook('onReady', async () => {
    await db.query("UPDATE daily_briefs SET status='failed', error='服务重启，这一期没有生成完，请重新生成', finished_at=now() WHERE status='running'");
  });

  app.get('/api/brief/sources', async () => ({ sources: sources.map(({ id, label, category, url }) => ({ id, label, category, categoryLabel: categoryLabel[category], url })), categories: categoryLabel }));

  /** The newest brief, plus the newest finished one while a new one is still being written. */
  app.get('/api/brief/latest', async () => {
    await persistFailures();
    const latest = await one<BriefRow>(db, 'SELECT * FROM daily_briefs ORDER BY created_at DESC LIMIT 1');
    if (latest && failed.has(latest.id)) { latest.status = 'failed'; latest.error = failed.get(latest.id)!; }
    const done = latest?.status === 'done' ? latest : await one<BriefRow>(db, "SELECT * FROM daily_briefs WHERE status='done' ORDER BY created_at DESC LIMIT 1");
    return { latest: latest ? toBrief(latest) : null, done: done ? toBrief(done) : null };
  });

  /** Finished issues, newest first, with their lead keywords for the sidebar and the 往期 list. */
  app.get('/api/brief/history', async (req) => {
    const { limit = '30' } = req.query as { limit?: string };
    const n = integerQuery(limit, 30, 1, 200);
    const list = await db.query<{ id: string; day: string; created_at: string; finished_at: string; count: number; keywords: string[] }>(`SELECT id, day::text AS day, created_at, finished_at, jsonb_array_length(items)::int AS count,
        ARRAY(SELECT jsonb_array_elements(items)->>'keyword' LIMIT 4) AS keywords
      FROM daily_briefs WHERE status='done' ORDER BY created_at DESC LIMIT $1`, [n]);
    return { items: list.rows.map((r) => ({ id: r.id, day: r.day, createdAt: r.created_at, finishedAt: r.finished_at, count: r.count, keywords: r.keywords })) };
  });

  app.get('/api/brief/:id', async (req) => {
    await persistFailures();
    const row = await one<BriefRow>(db, 'SELECT * FROM daily_briefs WHERE id=$1', [parse(idParam, req.params).id]);
    if (!row) throw notFound('日报');
    if (failed.has(row.id)) { row.status = 'failed'; row.error = failed.get(row.id)!; }
    return toBrief(row);
  });

  app.post('/api/brief/generate', async (req) => {
    const input = parse(z.object({ web: z.boolean().default(true), model: modelRef.nullable().optional() }), req.body ?? {});
    const requestKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() || null : null;
    await persistFailures();
    const row = await tx(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:daily-brief'))");
      if (requestKey) {
        const existing = await one<BriefRow & { same: boolean }>(c, 'SELECT *, request_input=$2::jsonb AS same FROM daily_briefs WHERE request_key=$1', [requestKey, JSON.stringify(input)]);
        if (existing) {
          if (!existing.same) throw new HttpError(409, 'BRIEF_REQUEST_CONFLICT', '这次生成的设置已变化，请发起新的生成请求');
          return { ...existing, replay: true };
        }
      }
      if (await one(c, "SELECT 1 FROM daily_briefs WHERE status='running'")) throw new HttpError(409, 'BRIEF_RUNNING', '日报正在生成，可以先阅读已完成的内容');
      return (await one<BriefRow>(c, "INSERT INTO daily_briefs(status,request_key,request_input) VALUES ('running',$1,$2) RETURNING *", [requestKey, requestKey ? JSON.stringify(input) : null]))!;
    });
    if (!('replay' in row)) launch(row.id, () => buildBrief(db, ai, row.id, { model: input.model, web: input.web }));
    return toBrief(row!);
  });

  /**
   * Mark one item 有用 (or clear it). It is kept on the item with the time, and counts as the day's 「发现一个真正有价值的
   * 新信息」 in 孙学每日修炼 (routes/training.ts). An optional one-line note says why it is valuable.
   */
  app.put('/api/brief/:id/items/:index/useful', async (req) => {
    const { id, index } = parse(z.object({ id: z.string().uuid(), index: z.coerce.number().int().min(0).max(200) }), req.params);
    const body = parse(z.object({ useful: z.boolean(), note: z.string().trim().max(300).default('') }), req.body ?? {});
    return tx(db, async (c) => {
      const row = await one<BriefRow>(c, 'SELECT * FROM daily_briefs WHERE id=$1 FOR UPDATE', [id]);
      if (!row) throw notFound('日报');
      const items = Array.isArray(row.items) ? [...row.items] : [];
      if (!items[index]) throw notFound('日报条目');
      const item = { ...items[index] } as BriefItem & { useful?: { at: string; note: string } };
      if (body.useful) item.useful = { at: new Date().toISOString(), note: body.note };
      else delete item.useful;
      items[index] = item;
      const saved = await one<BriefRow>(c, 'UPDATE daily_briefs SET items=$2 WHERE id=$1 RETURNING *', [id, JSON.stringify(items)]);
      return toBrief(saved!);
    });
  });

  app.post('/api/brief/:id/retry', async (req) => {
    await persistFailures();
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ model: modelRef.nullable().optional() }), req.body ?? {});
    if (active.has(id)) throw new HttpError(409, 'BRIEF_RUNNING', '这一期仍在生成');
    const job = await tx(db, async (c) => {
      const row = await one<BriefRow>(c, 'SELECT * FROM daily_briefs WHERE id=$1 FOR UPDATE', [id]);
      if (!row) throw notFound('日报');
      if (row.status === 'running') throw new HttpError(409, 'BRIEF_RUNNING', '这一期仍在生成');
      const items = (row.items as BriefItem[]).map((item) => item.enrichState === 'failed' || item.enrichState === 'running'
        ? { ...item, enrichErrorCategory: undefined }
        : item);
      const indices = items.flatMap((item, index) => item.enrichState === 'failed' || item.enrichState === 'running' ? [index] : []);
      if (!indices.length) throw new HttpError(400, 'BRIEF_NO_FAILED_ITEMS', '没有需要重试的扩写条目');
      const model = input.model !== undefined ? input.model : row.stats.model == null ? null : parse(modelRef, row.stats.model);
      await c.query("UPDATE daily_briefs SET status='running',stage='enrich',error=NULL,items=$2,finished_at=NULL WHERE id=$1", [id, JSON.stringify(items)]);
      return { items, indices, stats: row.stats, model };
    });
    launch(id, async () => {
      await enrichBriefItems(db, ai, id, job.items, job.indices, { model: job.model }, true);
      const enrichmentFailures = job.items.filter((item) => item.enrichState === 'failed').length;
      await db.query("UPDATE daily_briefs SET status='done',stage='done',items=$2,stats=$3,finished_at=now() WHERE id=$1", [id, JSON.stringify(job.items), JSON.stringify({ ...job.stats, enrichmentFailures, partial: enrichmentFailures > 0, model: job.model })]);
    });
    return { started: true, retrying: job.indices.length };
  });
};
