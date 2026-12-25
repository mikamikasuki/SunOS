import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedSandbox } from '../../scripts/sandbox-seed.js';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await setupTestApp({ prefix: 'sunos_sandbox' });
  await seedSandbox(t);
}, 120_000);
afterAll(async () => { await t?.close(); });

describe('sandbox seed', () => {
  it('runs against a throwaway sandbox database', () => {
    expect(t.dbName.startsWith('sunos_sandbox_')).toBe(true);
  });

  it('writes the two demo maps through the API', async () => {
    const res = await t.call('GET', '/api/maps');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    const titles = res.body.items.map((m: { title: string }) => m.title);
    expect(titles).toEqual(expect.arrayContaining(['转行数据分析', '机器学习入门']));
  });

  it('writes the three workflow templates through the API', async () => {
    const res = await t.call('GET', '/api/workflows');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(3);
  });

  it('writes at least three open todo tasks', async () => {
    const res = await t.call('GET', '/api/tasks');
    expect(res.status).toBe(200);
    const todos = res.body.items.filter((task: { status: string; kind: string }) => task.status === 'todo' && task.kind === 'todo');
    expect(todos.length).toBeGreaterThanOrEqual(3);
  });

  it('writes money, workout and sleep journal entries', async () => {
    const { rows } = await t.db.query('SELECT DISTINCT kind FROM journal_entries');
    const kinds = rows.map((r: { kind: string }) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(['money', 'workout', 'sleep']));
  });

  it('stores the Claude Haiku default model in settings', async () => {
    const { rows } = await t.db.query("SELECT value FROM settings WHERE key='models'");
    expect(rows).toHaveLength(1);
    expect(rows[0].value.default).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' });
  });

  it('builds the mind map with a root and three child nodes', async () => {
    const { rows: maps } = await t.db.query("SELECT id FROM maps WHERE title='转行数据分析'");
    expect(maps).toHaveLength(1);
    const { rows: nodes } = await t.db.query('SELECT id FROM map_nodes WHERE map_id=$1', [maps[0].id]);
    expect(nodes).toHaveLength(4);
  });
});
