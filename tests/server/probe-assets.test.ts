import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Probe tests for the lifecycle of uploaded files (assets). Each `it` asserts what a user expects.
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG = Buffer.from(PNG_1PX, 'base64');
const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const PHOTO_JSON = {
  mealName: '牛肉面', items: [{ name: '牛肉面', amount: '1 碗', kcal: 600, proteinG: 30, carbsG: 70, fatG: 20 }],
  kcal: 600, proteinG: 30, carbsG: 70, fatG: 20, fiberG: 4, confidence: 'medium', tips: '可以少喝汤', isFood: true,
};

let t: TestApp;
let dir: string;
const originalObjectStoreDir = process.env.OBJECT_STORE_DIR;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sunos-probe-assets-'));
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

/** Every regular file currently under the test asset directory. */
async function filePaths(): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => join((e as any).parentPath ?? (e as any).path, e.name)).sort();
}

async function uploadPhoto(note = ''): Promise<string> {
  const res = await t.call('POST', '/api/health/meals/photo', { image: `data:image/png;base64,${PNG_1PX}`, note });
  expect(res.status).toBe(200);
  return res.body.assetId as string;
}

async function assetRow(db: TestApp['db'], id: string) {
  return (await db.query('SELECT id, path, deleted_at FROM assets WHERE id=$1', [id])).rows[0] as { id: string; path: string; deleted_at: Date | null } | undefined;
}

async function fetchAsset(app: TestApp, id: string) {
  return app.app.inject({ method: 'GET', url: `/api/assets/${id}`, remoteAddress: '127.0.0.1' });
}

async function addMeal(assetId: string): Promise<string> {
  const res = await t.call('POST', '/api/journal', { kind: 'meal', title: '牛肉面', body: '', data: { assetId, kcal: 600 } });
  expect(res.status).toBe(200);
  return res.body.id as string;
}

describe('asset lifecycle probes', () => {
  it('1. uploading a meal photo stores an asset row and a file, and GET returns the bytes with the image content type', async () => {
    const id = await uploadPhoto('半份');
    const row = await assetRow(t.db, id);
    expect(row).toBeTruthy();
    expect(row!.deleted_at).toBeNull();
    expect(existsSync(row!.path)).toBe(true);
    const res = await fetchAsset(t, id);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(Buffer.from(res.rawPayload)).toEqual(PNG);
  });

  it('2. deleting the journal entry of a photo removes the asset row file and makes GET 404 with no orphan file', async () => {
    const id = await uploadPhoto();
    const entryId = await addMeal(id);
    const path = (await assetRow(t.db, id))!.path;
    expect(existsSync(path)).toBe(true);
    const del = await t.call('DELETE', `/api/journal/${entryId}`);
    expect(del.status).toBe(200);
    const row = await assetRow(t.db, id);
    expect(row === undefined || row.deleted_at !== null).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect((await fetchAsset(t, id)).statusCode).toBe(404);
    expect((await filePaths()).filter((p) => p.includes(id))).toEqual([]);
  });

  it('3. an asset referenced by two records survives deleting the first and is removed when the second is deleted', async () => {
    const id = await uploadPhoto();
    const first = await addMeal(id);
    const second = await addMeal(id);
    const path = (await assetRow(t.db, id))!.path;
    expect((await t.call('DELETE', `/api/journal/${first}`)).status).toBe(200);
    expect(existsSync(path)).toBe(true);
    expect((await fetchAsset(t, id)).statusCode).toBe(200);
    expect((await t.call('DELETE', `/api/journal/${second}`)).status).toBe(200);
    expect(existsSync(path)).toBe(false);
    expect((await fetchAsset(t, id)).statusCode).toBe(404);
  });

  it('4. backup carries the file bytes and a restore into a fresh app serves the same photo', async () => {
    const id = await uploadPhoto();
    const entryId = await addMeal(id);
    const backup = await t.call('GET', '/api/backup');
    expect(backup.status).toBe(200);
    expect(backup.body.files?.[id]).toBe(PNG_1PX);
    const fresh = await setupTestApp();
    try {
      const restored = await fresh.call('POST', '/api/backup/restore', backup.body);
      expect(restored.status).toBe(200);
      const res = await fetchAsset(fresh, id);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(Buffer.from(res.rawPayload)).toEqual(PNG);
      expect((await fresh.call('GET', `/api/journal/${entryId}`)).body.data.assetId).toBe(id);
    } finally {
      await fresh.close();
    }
  });

  it('5. restoring the same backup twice creates no duplicate asset rows, files, or journal entries', async () => {
    const id = await uploadPhoto();
    await addMeal(id);
    const backup = (await t.call('GET', '/api/backup')).body;
    const target = await setupTestApp();
    try {
      const first = await target.call('POST', '/api/backup/restore', backup);
      expect(first.status).toBe(200);
      const filesAfterFirst = await filePaths();
      const second = await target.call('POST', '/api/backup/restore', backup);
      expect(second.status).toBe(200);
      expect(second.body.tables.assets.inserted).toBe(0);
      expect((await target.db.query('SELECT id FROM assets WHERE id=$1', [id])).rowCount).toBe(1);
      expect((await target.db.query("SELECT count(*)::int AS n FROM journal_entries WHERE data->>'assetId'=$1", [id])).rows[0].n).toBe(1);
      expect(Buffer.from((await fetchAsset(target, id)).rawPayload)).toEqual(PNG);
      expect(await filePaths()).toEqual(filesAfterFirst);
    } finally {
      await target.close();
    }
  });

  it('6. a photo whose model step fails leaves no asset row and no file behind', async () => {
    const rowsBefore = (await t.db.query('SELECT id FROM assets ORDER BY id')).rows.map((r) => r.id);
    const filesBefore = await filePaths();
    vi.mocked(t.ctx.ai.generate).mockRejectedValueOnce(new Error('model down'));
    const res = await t.call('POST', '/api/health/meals/photo', { image: `data:image/png;base64,${PNG_1PX}`, note: '' });
    expect(res.status).not.toBe(200);
    expect((await t.db.query('SELECT id FROM assets ORDER BY id')).rows.map((r) => r.id)).toEqual(rowsBefore);
    expect(await filePaths()).toEqual(filesBefore);
  });

  it('7. GET /api/assets with an unknown uuid is 404, a non-uuid is 400, and traversal attempts are rejected', async () => {
    expect((await t.call('GET', `/api/assets/${randomUUID()}`)).status).toBe(404);
    expect((await t.call('GET', '/api/assets/not-a-uuid')).status).toBe(400);
    const id = await uploadPhoto();
    const attempts = [
      encodeURIComponent('../../etc/passwd'),
      encodeURIComponent(`${id}/../../x`),
      '..%2F..%2Fetc%2Fpasswd',
      '%2e%2e%2f%2e%2e%2fetc%2fpasswd',
      '%00',
      `${id}.png`,
      encodeURIComponent(dir),
    ];
    for (const bad of attempts) {
      const res = await t.call('GET', `/api/assets/${bad}`);
      expect([400, 404], `attempt ${bad}`).toContain(res.status);
    }
  });

  it('8a. removing the photo from an entry (PATCH without assetId) releases the asset and its file', async () => {
    const id = await uploadPhoto();
    const entryId = await addMeal(id);
    const path = (await assetRow(t.db, id))!.path;
    const res = await t.call('PATCH', `/api/journal/${entryId}`, { data: { kcal: 600 } });
    expect(res.status).toBe(200);
    expect(existsSync(path)).toBe(false);
    expect((await fetchAsset(t, id)).statusCode).toBe(404);
  });

  it('8b. a photo uploaded but never attached to any record is not left as an unreachable orphan', async () => {
    // The user abandons the meal form after the upload. Policy (assets.ts retireUnattachedDrafts): an unattached photo
    // is kept for 7 days so an open form can still save it, then the next upload removes its row and file.
    const id = await uploadPhoto();
    const path = (await assetRow(t.db, id))!.path;
    const attached = (await t.db.query("SELECT 1 FROM journal_entries WHERE data->>'assetId'=$1 OR data->>'photoId'=$1", [id])).rowCount;
    expect(attached).toBe(0);
    expect(existsSync(path)).toBe(true);

    await t.db.query("UPDATE assets SET created_at = now() - interval '8 days' WHERE id=$1", [id]);
    const fresh = await uploadPhoto();
    const { retireUnattachedDrafts } = await import('../../apps/server/src/assets.js');
    await retireUnattachedDrafts(t.db); // the upload starts the sweep without waiting; wait for one here
    expect(existsSync(path)).toBe(false);
    expect((await t.call('GET', `/api/assets/${id}`)).status).toBe(404);
    // The photo uploaded just now is still a draft within its 7 days.
    expect((await t.call('GET', `/api/assets/${fresh}`)).status).toBe(200);
  });

  it('8c. an attached photo is never removed by the draft sweep, however old', async () => {
    const id = await uploadPhoto();
    const entry = await t.call('POST', '/api/journal', { kind: 'meal', title: '午饭', data: { assetId: id } });
    expect(entry.status).toBe(200);
    await t.db.query("UPDATE assets SET created_at = now() - interval '30 days' WHERE id=$1", [id]);
    const { retireUnattachedDrafts } = await import('../../apps/server/src/assets.js');
    expect(await retireUnattachedDrafts(t.db)).not.toContain(id);
    expect((await t.call('GET', `/api/assets/${id}`)).status).toBe(200);
  });
});
