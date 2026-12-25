import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HealthImportOwner, importOwnerProtocol } from '../../apps/server/src/health/import-owner.js';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;

beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_health_owner_recovery' }); }, 120_000);
afterAll(async () => { await t?.close(); });

describe('health import owner recovery', () => {
  it('keeps a running import while its session lock is held, then marks it interrupted', async () => {
    const id = '00000000-0000-4000-8000-000000000041';
    await t.db.query(
      "INSERT INTO health_imports(id, source, filename, status, stats) VALUES ($1, 'apple', 'synthetic.xml', 'running', $2)",
      [id, JSON.stringify({ ownerProtocol: importOwnerProtocol })],
    );

    const owner = new HealthImportOwner(t.db);
    let ownership: Awaited<ReturnType<HealthImportOwner['acquire']>> | undefined;
    try {
      ownership = await owner.acquire(id);

      const whileOwned = await t.call('GET', '/api/health/imports');
      expect(whileOwned.status).toBe(200);
      expect(whileOwned.body.items).toContainEqual(expect.objectContaining({ id, status: 'running', error: null }));

      await ownership.release();
      ownership = undefined;

      const afterRelease = await t.call('GET', '/api/health/imports');
      expect(afterRelease.status).toBe(200);
      expect(afterRelease.body.items).toContainEqual(expect.objectContaining({
        id,
        status: 'failed',
        error: '导入进程已中断，原有数据保留，请重新上传继续',
      }));
    } finally {
      if (ownership) await ownership.release();
      await owner.close();
    }
  });
});
