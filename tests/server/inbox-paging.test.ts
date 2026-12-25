import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;

beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_inbox' }); }, 120_000);
afterAll(async () => { await t?.close(); });
beforeEach(async () => { await t.db.query('DELETE FROM inbox_items'); });

const BASE_MS = Date.UTC(2026, 0, 1);

interface Seeded { id: string; createdAt: string; unread: boolean }

/**
 * Inserts `count` inbox rows. Rows are grouped in threes sharing one created_at so the id tie-break is exercised.
 * The first `unreadCount` rows are unread, the rest are read.
 */
async function seed(count: number, unreadCount = count): Promise<Seeded[]> {
  const out: Seeded[] = [];
  for (let i = 0; i < count; i++) {
    const id = randomUUID();
    const createdAt = new Date(BASE_MS + Math.floor(i / 3) * 60_000).toISOString();
    const unread = i < unreadCount;
    await t.db.query(
      'INSERT INTO inbox_items(id,title,body,source,read_at,created_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, `消息 ${i}`, '', 'system', unread ? null : createdAt, createdAt],
    );
    out.push({ id, createdAt, unread });
  }
  return out;
}

/** The order the API promises: created_at DESC, then id DESC. Computed in JS, independent of the route's SQL. */
function expectedOrder(rows: Seeded[]): string[] {
  return [...rows]
    .sort((a, b) => {
      const byTime = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      if (byTime !== 0) return byTime;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    })
    .map((r) => r.id);
}

/** Walks every page through nextCursor, returning the page responses in order. */
async function walk(url: string) {
  const pages: any[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 20; guard++) {
    const sep = url.includes('?') ? '&' : '?';
    const res = await t.call('GET', cursor ? `${url}${sep}cursor=${encodeURIComponent(cursor)}` : url);
    expect(res.status).toBe(200);
    pages.push(res.body);
    cursor = res.body.nextCursor;
    if (!cursor) return pages;
  }
  throw new Error(`paging did not terminate for ${url}`);
}

describe('GET /api/inbox paging', () => {
  it('walks 120 items in 3 pages, every id once, in created_at DESC, id DESC order', async () => {
    const rows = await seed(120);
    const pages = await walk('/api/inbox');

    expect(pages).toHaveLength(3);
    expect(pages.map((p) => p.items.length)).toEqual([50, 50, 20]);
    expect(pages[2].nextCursor).toBeNull();

    const got = pages.flatMap((p) => p.items.map((i: any) => i.id));
    expect(new Set(got).size).toBe(120);
    expect(got).toEqual(expectedOrder(rows));
  });

  it('filter=unread pages through exactly the 70 unread items, with unread=70 on every page', async () => {
    const rows = await seed(120, 70);
    const pages = await walk('/api/inbox?filter=unread');

    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) expect(p.unread).toBe(70);

    const got = pages.flatMap((p) => p.items.map((i: any) => i.id));
    const expected = expectedOrder(rows.filter((r) => r.unread));
    expect(expected).toHaveLength(70);
    expect(new Set(got).size).toBe(70);
    expect(got).toEqual(expected);
    expect(pages.at(-1).nextCursor).toBeNull();
  });

  it('summary=1 returns the unread count without listing items, and marking one read lowers it by one', async () => {
    const rows = await seed(120, 70);
    const first = await t.call('GET', '/api/inbox?summary=1');
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ items: [], unread: 70, nextCursor: null });

    const target = rows.find((r) => r.unread)!;
    expect((await t.call('PATCH', `/api/inbox/${target.id}`, { read: true })).status).toBe(200);

    const after = await t.call('GET', '/api/inbox?summary=1');
    expect(after.body).toEqual({ items: [], unread: 69, nextCursor: null });
  });

  it('rejects invalid cursors with 400 INVALID_CURSOR and never 500', async () => {
    await seed(60);
    const badDate = Buffer.from(JSON.stringify({ createdAt: 'not-a-date', id: randomUUID() })).toString('base64url');
    const emptyObject = Buffer.from('{}').toString('base64url');

    for (const cursor of ['abc', emptyObject, badDate]) {
      const res = await t.call('GET', `/api/inbox?cursor=${encodeURIComponent(cursor)}`);
      expect(res.status, `cursor ${cursor}`).toBe(400);
      expect(res.body.error.code, `cursor ${cursor}`).toBe('INVALID_CURSOR');
    }
  });

  it('fewer than 50 items gives nextCursor null', async () => {
    await seed(10);
    const res = await t.call('GET', '/api/inbox');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(10);
    expect(res.body.nextCursor).toBeNull();
  });
});
