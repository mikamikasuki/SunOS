import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scoutTemplates } from '../../apps/server/src/workflows/scouts.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}`, source, target, sourceHandle });

async function mindMap(title: string) {
  const res = await t.call('POST', '/api/maps', { kind: 'mind', title });
  expect(res.status).toBe(200);
  const root = res.body.nodes.find((n: any) => !n.parentId);
  return { mapId: res.body.map.id as string, rootId: root.id as string };
}

async function addChild(mapId: string, parentId: string, title: string) {
  const res = await t.call('POST', `/api/maps/${mapId}/nodes`, { parentId, title });
  expect(res.status).toBe(200);
  return res.body.id as string;
}

describe('f. scouts API', () => {
  it('GET /api/scouts/templates lists eight templates including sunxue and options, without graphs', async () => {
    const res = await t.call('GET', '/api/scouts/templates');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(8);
    const ids = res.body.items.map((i: any) => i.id);
    expect(ids).toEqual(expect.arrayContaining(['frontier', 'deep-dive', 'resources', 'questions', 'debates', 'sunxue', 'progress', 'options']));
    expect(res.body.items.find((i: any) => i.id === 'sunxue')).toMatchObject({ name: '孙学透视', needsFocus: false });
    expect(res.body.items[0].graph).toBeUndefined();
    expect(Array.isArray(res.body.items[0].steps)).toBe(true);
  });

  it('every scout template graph passes engine.validate with zero issues', () => {
    for (const tpl of scoutTemplates) {
      expect(t.ctx.engine.validate(tpl.graph), `template ${tpl.id}`).toEqual([]);
    }
  });

  it('a template that needs focus without focusNodeId returns 400 FOCUS_REQUIRED', async () => {
    const { mapId } = await mindMap('斥候焦点图');
    const res = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'deep-dive' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('FOCUS_REQUIRED');
    const rows = await t.db.query("SELECT 1 FROM workflows WHERE map_id=$1", [mapId]);
    expect(rows.rows).toHaveLength(0);
  });

  it('creating a scout stores role scout and map_id; the list endpoint returns it with found and lastRun', async () => {
    const { mapId, rootId } = await mindMap('斥候列表图');
    const gamma = await addChild(mapId, rootId, 'Gamma');
    const created = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'deep-dive', focusNodeId: gamma });
    expect(created.status).toBe(200);
    expect(created.body.name).toBe('深挖分支 · Gamma');

    const row = await t.db.query('SELECT role, map_id, scout FROM workflows WHERE id=$1', [created.body.id]);
    expect(row.rows[0].role).toBe('scout');
    expect(row.rows[0].map_id).toBe(mapId);
    expect(row.rows[0].scout).toMatchObject({ focusNodeId: gamma, templateId: 'deep-dive' });

    const list = await t.call('GET', `/api/maps/${mapId}/scouts`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    const item = list.body.items[0];
    expect(item).toMatchObject({ id: created.body.id, templateId: 'deep-dive', focusNodeId: gamma, focusTitle: 'Gamma', found: 0, lastRun: null });
  });

  it('after a run the list shows lastRun and found counts the nodes the scout added', async () => {
    const { mapId, rootId } = await mindMap('斥候运行图');
    const focus = await addChild(mapId, rootId, '焦点');
    const created = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'deep-dive', focusNodeId: focus });
    const scoutId = created.body.id as string;
    // Deterministic graph: the scout only writes two findings to the map.
    const put = await t.call('PUT', `/api/workflows/${scoutId}`, {
      name: '运行测试斥候', description: '', icon: 'radar', trigger: { type: 'manual' }, inputs: [], enabled: false,
      graph: {
        nodes: [N('trigger', 'trigger'), N('calc', 'code', { code: "return { items: ['发现甲', '发现乙'] };" }), N('add', 'map_nodes', { items: '{{calc.items}}', parentId: focus })],
        edges: [E('trigger', 'calc'), E('calc', 'add')],
      },
    });
    expect(put.status).toBe(200);
    const started = await t.call('POST', `/api/workflows/${scoutId}/run`, {});
    expect((await waitForRun(t, started.body.runId)).status).toBe('succeeded');

    const item = (await t.call('GET', `/api/maps/${mapId}/scouts`)).body.items[0];
    expect(item.lastRun).toMatchObject({ id: started.body.runId, status: 'succeeded' });
    expect(item.found).toBe(2);
  });

  it('PATCH /api/scouts/:id updates mission and focus; an unknown focus is 404', async () => {
    const { mapId, rootId } = await mindMap('斥候修改图');
    const a = await addChild(mapId, rootId, '分支甲');
    const b = await addChild(mapId, rootId, '分支乙');
    const created = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'deep-dive', focusNodeId: a, mission: '旧要求' });
    const id = created.body.id as string;

    const ok = await t.call('PATCH', `/api/scouts/${id}`, { mission: '重点看价格', focusNodeId: b });
    expect(ok.status).toBe(200);
    const item = (await t.call('GET', `/api/maps/${mapId}/scouts`)).body.items[0];
    expect(item).toMatchObject({ mission: '重点看价格', focusNodeId: b, focusTitle: '分支乙' });

    const bad = await t.call('PATCH', `/api/scouts/${id}`, { focusNodeId: '00000000-0000-4000-8000-000000000000' });
    expect(bad.status).toBe(404);
  });

  it('a sunxue scout created from its template can be started (its graph is valid)', async () => {
    const { mapId } = await mindMap('孙学透视图');
    const created = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'sunxue' });
    expect(created.status).toBe(200);
    const started = await t.call('POST', `/api/workflows/${created.body.id}/run`, {});
    expect(started.status).toBe(200);
    expect(started.body.runId).toBeTruthy();
  });

  it('trigger output of a scout run carries map.title, map.outline, focus.title and mission', async () => {
    const { mapId, rootId } = await mindMap('斥候触发图');
    const gamma = await addChild(mapId, rootId, 'Gamma');
    await addChild(mapId, gamma, '子知识点');
    const created = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'deep-dive', focusNodeId: gamma, mission: '找增量' });
    const scoutId = created.body.id as string;
    const put = await t.call('PUT', `/api/workflows/${scoutId}`, {
      name: '触发变量测试', description: '', icon: 'radar', trigger: { type: 'manual' }, inputs: [], enabled: false,
      graph: {
        nodes: [
          N('trigger', 'trigger'),
          N('txt', 'text', { template: '{{trigger.map.title}}|{{trigger.focus.title}}|{{trigger.mission}}' }),
          N('outline', 'text', { template: '{{trigger.map.outline}}' }),
          N('report', 'inbox', { title: '测试', body: '{{txt.text}}\n{{outline.text}}' }),
        ],
        edges: [E('trigger', 'txt'), E('trigger', 'outline'), E('txt', 'report'), E('outline', 'report')],
      },
    });
    expect(put.status).toBe(200);
    const started = await t.call('POST', `/api/workflows/${scoutId}/run`, {});
    expect((await waitForRun(t, started.body.runId)).status).toBe('succeeded');
    const inbox = (await t.call('GET', '/api/inbox')).body.items.find((i: any) => i.runId === started.body.runId);
    expect(inbox).toBeTruthy();
    expect(inbox.body.split('\n')[0]).toBe('斥候触发图|Gamma|找增量');
    expect(inbox.body).toContain('子知识点');
  });
});
