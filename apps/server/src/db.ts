import pg from 'pg';
import { migrations } from './migrations.js';

// DATE columns come back as plain 'YYYY-MM-DD' strings instead of shifted JS Dates.
pg.types.setTypeParser(1082, (value) => value);
// NUMERIC (costs) as JS numbers.
pg.types.setTypeParser(1700, (value) => Number(value));

export type Db = pg.Pool;
export type Queryable = pg.Pool | pg.PoolClient;

export function createDb(connectionString: string): Db {
  return new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000, options: '-c search_path=app,public' });
}

export async function rows<T>(db: Queryable, sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await db.query(sql, params);
  return result.rows as T[];
}

export async function one<T>(db: Queryable, sql: string, params: unknown[] = []): Promise<T | null> {
  const result = await db.query(sql, params);
  return (result.rows[0] as T | undefined) ?? null;
}

export async function tx<T>(db: Db, fn: (client: pg.PoolClient) => Promise<T>, outcome?: { commitStarted: boolean; committed: boolean }, beforeCommit?: () => void): Promise<T> {
  if (outcome) { outcome.commitStarted = false; outcome.committed = false; }
  const client = await db.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    beforeCommit?.();
    if (outcome) outcome.commitStarted = true;
    await client.query('COMMIT');
    if (outcome) outcome.committed = true;
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    // Do not mask the original failure or return an unconfirmed transaction to the pool.
    throw error;
  } finally {
    client.release(discard);
  }
}

/**
 * Applies pending migrations. Runs with the migration (owner) role when one is
 * configured and grants the application role access to the `app` schema.
 */
export async function migrate(appUrl: string, migrationUrl?: string): Promise<void> {
  const admin = new pg.Client({ connectionString: migrationUrl || appUrl });
  await admin.connect();
  try {
    await admin.query("SELECT pg_advisory_lock(hashtext('sunos:app-migrate'))");
    await admin.query('CREATE SCHEMA IF NOT EXISTS app');
    await admin.query('CREATE TABLE IF NOT EXISTS app.schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await admin.query('SELECT id FROM app.schema_migrations')).rows.map((r) => r.id as string));
    for (const migration of migrations) {
      if (applied.has(migration.id)) continue;
      await admin.query('BEGIN');
      try {
        await admin.query('SET LOCAL search_path TO app, public');
        await admin.query(migration.sql);
        await admin.query('INSERT INTO app.schema_migrations(id) VALUES ($1)', [migration.id]);
        await admin.query('COMMIT');
      } catch (error) {
        await admin.query('ROLLBACK');
        throw new Error(`Migration ${migration.id} failed: ${(error as Error).message}`);
      }
    }
    const appUser = decodeURIComponent(new URL(appUrl).username);
    const adminUser = (await admin.query('SELECT current_user AS u')).rows[0].u as string;
    if (appUser && appUser !== adminUser) {
      const role = `"${appUser.replaceAll('"', '""')}"`;
      await admin.query(`GRANT USAGE ON SCHEMA app TO ${role}`);
      await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO ${role}`);
      await admin.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA app TO ${role}`);
      await admin.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`);
      await admin.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${role}`);
    }
  } finally {
    await admin.query("SELECT pg_advisory_unlock(hashtext('sunos:app-migrate'))").catch(() => {});
    await admin.end();
  }
}
