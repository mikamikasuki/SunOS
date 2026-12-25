import { z } from 'zod';
import { one, rows } from '../db.js';
import { HttpError, idParam, notFound, parse, type Route } from '../http.js';

interface InboxRow { id: string; title: string; body: string; source: string; workflow_id: string | null; run_id: string | null; read_at: string | null; created_at: string; workflow_name?: string | null }
export const toInbox = (i: InboxRow) => ({ id: i.id, title: i.title, body: i.body, source: i.source, workflowId: i.workflow_id, workflowName: i.workflow_name ?? null, runId: i.run_id, readAt: i.read_at, createdAt: i.created_at });

export const inboxRoutes: Route = (app, { db }) => {
  // Pages of 50, newest first. The whole inbox used to be returned on every 20-second refresh, so the request grew
  // with every daily brief and workflow result for as long as the app was used.
  app.get('/api/inbox', async (req) => {
    const { filter, cursor, summary } = req.query as { filter?: string; cursor?: string; summary?: string };
    // The unread badge only needs the count (asked every 30 seconds by the app shell); no messages are read for it.
    if (summary === '1') {
      const unread = await one<{ n: number }>(db, 'SELECT count(*)::int n FROM inbox_items WHERE read_at IS NULL');
      return { items: [], unread: unread?.n ?? 0, nextCursor: null };
    }
    const pageSize = 50;
    const conditions: string[] = filter === 'unread' ? ['i.read_at IS NULL'] : [];
    const values: unknown[] = [];
    if (cursor) {
      let boundary: { createdAt: string; id: string };
      try {
        const parsed = z.object({ createdAt: z.string().min(1).max(64).refine((v) => Number.isFinite(Date.parse(v))), id: z.string().uuid() }).safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
        if (!parsed.success) throw new Error('invalid cursor');
        boundary = parsed.data;
      } catch { throw new HttpError(400, 'INVALID_CURSOR', '收件箱翻页位置无效，请重新加载'); }
      values.push(boundary.createdAt, boundary.id);
      conditions.push(`(i.created_at, i.id) < ($1::timestamptz, $2::uuid)`);
    }
    values.push(pageSize + 1);
    const items = await rows<InboxRow & { cursor_created_at: string }>(db, `SELECT i.*, i.created_at::text AS cursor_created_at, w.name AS workflow_name FROM inbox_items i LEFT JOIN workflows w ON w.id=i.workflow_id
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY i.created_at DESC, i.id DESC LIMIT $${values.length}`, values);
    const page = items.slice(0, pageSize);
    const last = page.at(-1);
    const nextCursor = items.length > pageSize && last ? Buffer.from(JSON.stringify({ createdAt: last.cursor_created_at, id: last.id })).toString('base64url') : null;
    const unread = await one<{ n: number }>(db, 'SELECT count(*)::int n FROM inbox_items WHERE read_at IS NULL');
    return { items: page.map(toInbox), unread: unread?.n ?? 0, nextCursor };
  });

  app.get('/api/inbox/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const item = await one<InboxRow>(db, 'SELECT i.*, w.name AS workflow_name FROM inbox_items i LEFT JOIN workflows w ON w.id=i.workflow_id WHERE i.id=$1', [id]);
    if (!item) throw notFound('消息');
    return toInbox(item);
  });

  app.patch('/api/inbox/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const { read } = parse(z.object({ read: z.boolean() }), req.body);
    const updated = await db.query('UPDATE inbox_items SET read_at=CASE WHEN $2 THEN coalesce(read_at, now()) ELSE NULL END WHERE id=$1', [id, read]);
    if (!updated.rowCount) throw notFound('消息');
    return { ok: true };
  });

  app.post('/api/inbox/read-all', async () => {
    await db.query('UPDATE inbox_items SET read_at=now() WHERE read_at IS NULL');
    return { ok: true };
  });

  app.delete('/api/inbox/:id', async (req) => {
    const { rowCount } = await db.query('DELETE FROM inbox_items WHERE id=$1', [parse(idParam, req.params).id]);
    if (!rowCount) throw notFound('消息');
    return { ok: true };
  });
};
