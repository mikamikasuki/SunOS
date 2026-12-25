import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { await t?.close(); });

describe('health import error recovery', () => {
  it('retries a failed terminal write', async () => {
    const originalQuery = t.db.query.bind(t.db);
    const querySpy = vi.spyOn(t.db, 'query');
    let injectedFailures = 0;
    querySpy.mockImplementation(((...args: Parameters<typeof t.db.query>) => {
      const [sql] = args;
      if (typeof sql === 'string' && /^\s*UPDATE health_imports SET status='failed'/i.test(sql) && injectedFailures === 0) {
        injectedFailures++;
        return Promise.reject(new Error('synthetic transient status-write failure')) as ReturnType<typeof t.db.query>;
      }
      return originalQuery(...args);
    }) as typeof t.db.query);

    try {
      const xml = '<?xml version="1.0"?>\n<HealthData locale="zh_CN">\n<Record type="HKQuantityTypeIdentifierStepCount"';
      const submitted = await t.call('POST', '/api/health/import/apple?name=export.xml', xml, { 'content-type': 'application/xml' });
      expect(submitted.status).toBe(200);
      const id = submitted.body.id as string;

      let imported: any;
      const deadline = Date.now() + 10_000;
      do {
        const response = await t.call('GET', '/api/health/imports');
        expect(response.status).toBe(200);
        imported = response.body.items.find((item: { id: string }) => item.id === id);
        if (imported?.status === 'failed') break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      } while (Date.now() < deadline);

      expect(injectedFailures).toBe(1);
      expect(imported).toMatchObject({ id, status: 'failed', error: expect.stringContaining('健康导出文件中的记录没有完整结束') });
    } finally {
      querySpy.mockRestore();
    }
  });
});
