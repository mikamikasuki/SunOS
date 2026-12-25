import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_runs_paging' }); }, 120_000);
afterAll(async () => { await t?.close(); });

const TRIGGER_GRAPH = { nodes: [{ id: 'trigger', type: 'trigger', name: '开始', position: { x: 0, y: 0 }, config: {} }], edges: [] };
const BASE_MS = Date.now() - 24 * 60 * 60 * 1000;

async function createWorkflow(name: string): Promise<string> {
  const res = await t.call('POST', '/api/workflows', { name, graph: TRIGGER_GRAPH });
  expect(res.status).toBe(200);
  return res.body.id as string;
}

/** Inserts a finished run directly. Timestamps are whole milliseconds so JS and Postgres agree on ordering. */
async function insertRun(workflowId: string, createdAtMs: number, id: string = randomUUID()): Promise<string> {
  await t.db.query(
    "INSERT INTO workflow_runs(id, workflow_id, status, trigger, input, graph, created_at, started_at, finished_at) VALUES ($1,$2,'succeeded','manual','{}'::jsonb,$3::jsonb,$4,$4,$4)",
    [id, workflowId, JSON.stringify(TRIGGER_GRAPH), new Date(createdAtMs)],
  );
  return id;
}

/** Expected order: created_at DESC, then id DESC (the same tie-break the query uses). */
function expectedOrder(rows: { id: string; createdAtMs: number }[]): string[] {
  return [...rows].sort((a, b) => (b.createdAtMs - a.createdAtMs) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).map((r) => r.id);
}

/** Walks every page of a runs list, following nextCursor until it is null. */
async function walk(url: string): Promise<{ ids: string[]; items: any[]; pages: number; lastCursor: string | null }> {
  const ids: string[] = [];
  const items: any[] = [];
  let pages = 0;
  let cursor: string | null = null;
  let last: string | null = null;
  do {
    const sep = url.includes('?') ? '&' : '?';
    const res = await t.call('GET', cursor ? `${url}${sep}cursor=${cursor}` : url);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    pages += 1;
    ids.push(...res.body.items.map((r: any) => r.id));
    items.push(...res.body.items);
    last = res.body.nextCursor;
    cursor = last;
    if (pages > 20) throw new Error(`pagination did not terminate for ${url}`);
  } while (cursor);
  return { ids, items, pages, lastCursor: last };
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

describe('paged run history', () => {
  let workflowA = '';
  let workflowB = '';
  let runsA: { id: string; createdAtMs: number }[] = [];
  let runsB: { id: string; createdAtMs: number }[] = [];

  beforeAll(async () => {
    workflowA = await createWorkflow('分页 A');
    workflowB = await createWorkflow('分页 B');
    // 120 runs for A; every group of three shares one created_at so the id tie-break is exercised.
    for (let i = 0; i < 120; i += 1) {
      const createdAtMs = BASE_MS + Math.floor(i / 3) * 1000;
      runsA.push({ id: await insertRun(workflowA, createdAtMs), createdAtMs });
    }
    for (let i = 0; i < 30; i += 1) {
      const createdAtMs = BASE_MS + 500 + i * 1000;
      runsB.push({ id: await insertRun(workflowB, createdAtMs), createdAtMs });
    }
  }, 120_000);

  it('per-workflow list returns all 120 runs of A once each, newest first, in 3 pages', async () => {
    const result = await walk(`/api/workflows/${workflowA}/runs`);
    expect(result.pages).toBe(3);
    expect(result.lastCursor).toBeNull();
    expect(result.ids).toHaveLength(120);
    expect(new Set(result.ids).size).toBe(120);
    expect(result.ids).toEqual(expectedOrder(runsA));
    expect(result.items.every((r: any) => r.workflowId === workflowA)).toBe(true);
  });

  it('B list returns its 30 runs in one page with nextCursor null', async () => {
    const res = await t.call('GET', `/api/workflows/${workflowB}/runs`);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(30);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.items.map((r: any) => r.id)).toEqual(expectedOrder(runsB));
  });

  it('GET /api/runs pages through all 150 runs once each, every item has workflowName', async () => {
    const result = await walk('/api/runs');
    expect(result.ids).toHaveLength(150);
    expect(new Set(result.ids).size).toBe(150);
    expect(result.ids).toEqual(expectedOrder([...runsA, ...runsB]));
    expect(result.pages).toBe(3);
    expect(result.items.every((r: any) => typeof r.workflowName === 'string' && r.workflowName.length > 0)).toBe(true);
    expect(result.items.find((r: any) => r.id === runsB[0].id)?.workflowName).toBe('分页 B');
  });

  it('invalid cursors return 400 INVALID_CURSOR on both endpoints, never 500', async () => {
    const badCursors = [
      'abc',
      b64('{}'),
      b64(JSON.stringify({ createdAt: 'not a date', id: randomUUID() })),
    ];
    for (const cursor of badCursors) {
      for (const url of [`/api/workflows/${workflowA}/runs?cursor=${cursor}`, `/api/runs?cursor=${cursor}`]) {
        const res = await t.call('GET', url);
        expect(res.status, `${url}`).toBe(400);
        expect(res.body?.error?.code ?? res.body?.code, `${url}`).toBe('INVALID_CURSOR');
      }
    }
  });

  it('a run newer than page 1 appears at the top of page 1 after insertion', async () => {
    const before = await t.call('GET', '/api/runs');
    expect(before.status).toBe(200);
    const newestId = await insertRun(workflowB, Date.now() + 60_000);
    const after = await t.call('GET', '/api/runs');
    expect(after.status).toBe(200);
    expect(after.body.items[0].id).toBe(newestId);
    expect(after.body.items[0].workflowName).toBe('分页 B');
    expect(after.body.items).toHaveLength(50);
    expect(after.body.nextCursor).not.toBeNull();
  });
});
