import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { await t?.close(); });

const bodyFor = (name: string) => ({
  name,
  graph: { nodes: [{ id: 'trigger', type: 'trigger', name: '开始', position: { x: 0, y: 0 }, config: {} }], edges: [] },
});

async function createWorkflow(name: string) {
  const response = await t.call('POST', '/api/workflows', bodyFor(name));
  expect(response.status).toBe(200);
  return response.body as { id: string };
}

describe('workflow revision API', () => {
  it('returns full precision revisions and allows legacy saves without expectedRevision', async () => {
    const workflow = await createWorkflow('precision and legacy save');
    const initial = await t.call('GET', `/api/workflows/${workflow.id}`);
    expect(typeof initial.body.revision).toBe('string');

    const saved = await t.call('PUT', `/api/workflows/${workflow.id}`, bodyFor('legacy client save'));
    expect(saved.status).toBe(200);
    expect(typeof saved.body.revision).toBe('string');
    expect(saved.body.revision).toMatch(/^\d+\.\d{6}$/);
    expect(saved.body.name).toBe('legacy client save');
  });

  it('rejects exactly one of two concurrent writes from the same revision', async () => {
    const workflow = await createWorkflow('concurrent writes');
    const revision = (await t.call('GET', `/api/workflows/${workflow.id}`)).body.revision as string;
    const [left, right] = await Promise.all([
      t.call('PUT', `/api/workflows/${workflow.id}`, { ...bodyFor('left wins or loses'), expectedRevision: revision }),
      t.call('PUT', `/api/workflows/${workflow.id}`, { ...bodyFor('right wins or loses'), expectedRevision: revision }),
    ]);

    expect([left.status, right.status].sort()).toEqual([200, 409]);
    const conflict = left.status === 409 ? left : right;
    expect(conflict.body.error.code).toBe('WORKFLOW_CONFLICT');
    const persisted = await t.call('GET', `/api/workflows/${workflow.id}`);
    expect(['left wins or loses', 'right wins or loses']).toContain(persisted.body.name);
  });

  it('does not treat scheduling metadata changes as content revision changes', async () => {
    const workflow = await createWorkflow('scheduling metadata');
    const revision = (await t.call('GET', `/api/workflows/${workflow.id}`)).body.revision as string;
    await t.db.query('UPDATE workflows SET next_run_at=now() WHERE id=$1', [workflow.id]);

    const saved = await t.call('PUT', `/api/workflows/${workflow.id}`, {
      ...bodyFor('content after schedule metadata'), expectedRevision: revision,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.name).toBe('content after schedule metadata');
  });
});
