import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { loadEnv, setupTestApp } from './helpers.js';

const env = loadEnv();
const adminBase = process.env.MIGRATION_DATABASE_URL || env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL || env.DATABASE_URL;
const appBase = process.env.DATABASE_URL || env.DATABASE_URL;
if (!adminBase || !appBase) throw new Error('DATABASE_URL / MIGRATION_DATABASE_URL missing from environment and .env');
const appDbName = new URL(appBase).pathname.slice(1);

const keptName = `sunos_sandbox_keeptest_${Date.now()}`;

async function databaseExists(name: string): Promise<boolean> {
  const client = new pg.Client({ connectionString: adminBase });
  await client.connect();
  try {
    const res = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [name]);
    return (res.rowCount ?? 0) > 0;
  } finally {
    await client.end();
  }
}

async function dropDatabase(name: string): Promise<void> {
  const client = new pg.Client({ connectionString: adminBase });
  await client.connect();
  try {
    await client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()', [name]);
    await client.query(`DROP DATABASE IF EXISTS "${name}"`);
  } finally {
    await client.end();
  }
}

afterAll(async () => {
  // Always clean up the kept database, even if a test failed midway.
  await dropDatabase(keptName);
});

describe('setupTestApp keep option', () => {
  it('reuses a kept database across runs and never drops it on close', async () => {
    const first = await setupTestApp({ dbName: keptName, keep: true });
    try {
      expect(first.fresh).toBe(true);
      const created = await first.call('POST', '/api/maps', { kind: 'mind', title: 'keep-test-map' });
      expect(created.status).toBeLessThan(300);
    } finally {
      await first.close();
    }

    const second = await setupTestApp({ dbName: keptName, keep: true });
    try {
      expect(second.fresh).toBe(false);
      const list = await second.call('GET', '/api/maps');
      expect(list.status).toBe(200);
      const titles = JSON.stringify(list.body);
      expect(titles).toContain('keep-test-map');
    } finally {
      await second.close();
    }

    expect(await databaseExists(keptName)).toBe(true);
  });

  it('a default call creates a random database and drops it on close', async () => {
    const t = await setupTestApp();
    expect(t.fresh).toBe(true);
    expect(t.dbName).toMatch(/^sunos_test_/);
    await t.close();
    expect(await databaseExists(t.dbName)).toBe(false);
  });

  it('rejects unsafe or invalid combinations without touching the app database', async () => {
    await expect(setupTestApp({ keep: true })).rejects.toThrow(/keep needs a fixed dbName/);
    await expect(setupTestApp({ dbName: 'Bad-Name' })).rejects.toThrow(/invalid database name/);
    await expect(setupTestApp({ dbName: appDbName, keep: true })).rejects.toThrow(/refusing to use the app database/);
    expect(await databaseExists(appDbName)).toBe(true);
  });
});
