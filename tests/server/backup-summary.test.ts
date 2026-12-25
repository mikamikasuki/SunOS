import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// GET /api/backup/summary: record counts and the photos kept on disk. Counts are compared as deltas because the
// seeded defaults can already contain rows.
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const PHOTO_JSON = {
  mealName: '牛肉面', items: [{ name: '牛肉面', amount: '1 碗', kcal: 600, proteinG: 30, carbsG: 70, fatG: 20 }],
  kcal: 600, proteinG: 30, carbsG: 70, fatG: 20, fiberG: 4, confidence: 'medium', tips: '可以少喝汤', isFood: true,
};
const COUNT_KEYS = ['maps', 'map_nodes', 'conversations', 'chat_messages', 'journal_entries', 'tasks', 'workflows', 'workflow_runs', 'inbox_items', 'health_metrics', 'daily_briefs'];

let t: TestApp;
let dir: string;
const originalObjectStoreDir = process.env.OBJECT_STORE_DIR;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sunos-backup-summary-'));
  process.env.OBJECT_STORE_DIR = dir;
  t = await setupTestApp();
  vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    if (req.feature === 'health.photo') return reply(PHOTO_JSON) as any;
    throw new Error(`unexpected feature ${req.feature}`);
  });
}, 120_000);

afterAll(async () => {
  try { await t?.close(); }
  finally {
    vi.restoreAllMocks();
    if (originalObjectStoreDir === undefined) delete process.env.OBJECT_STORE_DIR;
    else process.env.OBJECT_STORE_DIR = originalObjectStoreDir;
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function summary() {
  const res = await t.call('GET', '/api/backup/summary');
  expect(res.status).toBe(200);
  return res.body as { counts: Record<string, number>; files: { count: number; bytes: number } };
}

async function uploadPhoto(): Promise<string> {
  const res = await t.call('POST', '/api/health/meals/photo', { image: `data:image/png;base64,${PNG_1PX}`, note: '' });
  expect(res.status).toBe(200);
  return res.body.assetId as string;
}

describe('GET /api/backup/summary', () => {
  it('1. on a fresh app every count is a non-negative number and files is zero when there are no assets', async () => {
    const body = await summary();
    expect(Object.keys(body.counts).sort()).toEqual([...COUNT_KEYS].sort());
    for (const key of COUNT_KEYS) {
      expect(typeof body.counts[key]).toBe('number');
      expect(body.counts[key]).toBeGreaterThanOrEqual(0);
    }
    const assetRows = Number((await t.db.query('SELECT count(*)::int AS n FROM assets WHERE deleted_at IS NULL')).rows[0].n);
    if (assetRows === 0) expect(body.files).toEqual({ count: 0, bytes: 0 });
    else expect(body.files.count).toBe(assetRows);
  });

  it('2. creating a map, a journal entry and a task increases the matching counts by exactly 1', async () => {
    const before = await summary();
    expect((await t.call('POST', '/api/maps', { kind: 'mind', title: '摘要测试地图' })).status).toBe(200);
    expect((await t.call('POST', '/api/journal', { kind: 'note', title: '摘要测试日记', body: '正文' })).status).toBe(200);
    expect((await t.call('POST', '/api/tasks', { title: '摘要测试待办' })).status).toBe(200);
    const after = await summary();
    expect(after.counts.maps - before.counts.maps).toBe(1);
    expect(after.counts.journal_entries - before.counts.journal_entries).toBe(1);
    expect(after.counts.tasks - before.counts.tasks).toBe(1);
  });

  it('3. uploaded photos add to files.count and files.bytes; deleting a referencing entry removes its asset from the totals', async () => {
    const before = await summary();
    const first = await uploadPhoto();
    const second = await uploadPhoto();
    const sizes = (await t.db.query('SELECT size FROM assets WHERE id = ANY($1::uuid[])', [[first, second]])).rows.map((r) => Number(r.size));
    expect(sizes).toHaveLength(2);

    const afterUpload = await summary();
    expect(afterUpload.files.count - before.files.count).toBe(2);
    expect(afterUpload.files.bytes - before.files.bytes).toBe(sizes[0] + sizes[1]);

    const entry = await t.call('POST', '/api/journal', { kind: 'meal', title: '摘要测试餐食', body: '', data: { assetId: first, kcal: 600 } });
    expect(entry.status).toBe(200);
    expect((await t.call('DELETE', `/api/journal/${entry.body.id}`)).status).toBe(200);

    const afterDelete = await summary();
    expect(afterUpload.files.count - afterDelete.files.count).toBe(1);
    expect(afterDelete.files.count - before.files.count).toBe(1);
  });

  it('4. the response contains only counts and files, never table rows or file contents', async () => {
    const res = await t.call('GET', '/api/backup/summary');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['counts', 'files']);
    expect(Object.keys(res.body.files).sort()).toEqual(['bytes', 'count']);
    for (const value of Object.values(res.body.counts)) expect(typeof value).toBe('number');
    expect(res.raw).not.toContain(PNG_1PX);
    expect(res.raw).not.toContain('摘要测试地图');
    expect(res.raw).not.toContain('摘要测试日记');
    expect(res.raw).not.toContain('摘要测试待办');
  });
});
