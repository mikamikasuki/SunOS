import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { scoutTemplates } from '../../apps/server/src/workflows/scouts.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// Regression 3: every AI call is stubbed on the live AiService; no model is ever called.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}`, source, target, sourceHandle });

const reply = (text: string, json: unknown) => ({ text, json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

async function mindMap(title: string) {
  const res = await t.call('POST', '/api/maps', { kind: 'mind', title });
  expect(res.status).toBe(200);
  const root = res.body.nodes.find((n: any) => !n.parentId);
  return { mapId: res.body.map.id as string, rootId: root.id as string };
}

async function putGraph(id: string, name: string, nodes: any[], edges: any[]) {
  const put = await t.call('PUT', `/api/workflows/${id}`, { name, description: '', icon: 'radar', trigger: { type: 'manual' }, inputs: [], enabled: false, graph: { nodes, edges } });
  expect(put.status).toBe(200);
}

describe('regression 3: sunxue template', () => {
  it('sunxue template graph validates with zero issues', () => {
    const tpl = scoutTemplates.find((s) => s.id === 'sunxue');
    expect(tpl).toBeTruthy();
    expect(t.ctx.engine.validate(tpl!.graph)).toEqual([]);
  });

  it('a sunxue scout created from the template starts and reaches a terminal state (AI stubbed)', async () => {
    const stub = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply('R', { report: 'R', sources: [], data: { firstMoves: ['第一步'] } }) as any);
    const { mapId } = await mindMap('孙学回归图');
    const created = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'sunxue' });
    expect(created.status).toBe(200);
    const started = await t.call('POST', `/api/workflows/${created.body.id}/run`, {});
    expect(started.status).toBe(200);
    expect(started.body.runId).toBeTruthy();
    const run = await waitForRun(t, started.body.runId, 20000);
    expect(['succeeded', 'failed']).toContain(run.status);
    expect(JSON.stringify(run.error ?? '')).not.toContain('WORKFLOW_INVALID');
    stub.mockRestore();
  });
});

describe('regression 3: map_update note mode without nodeId or focus', () => {
  it('writes a node under 斥候报告 and leaves the root notes untouched', async () => {
    const { mapId, rootId } = await mindMap('斥候报告回归图');
    await t.call('PATCH', `/api/maps/${mapId}/nodes/${rootId}`, { notes: 'ROOT-OVERVIEW' });
    const before = (await t.db.query('SELECT notes FROM map_nodes WHERE id=$1', [rootId])).rows[0].notes as string;
    expect(before).toBe('ROOT-OVERVIEW');

    const created = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'questions' });
    expect(created.status).toBe(200);
    const scoutId = created.body.id as string;
    await putGraph(scoutId, '无焦点笔记', [N('trigger', 'trigger'), N('t', 'text', { template: '报告正文ABC' }), N('note', 'map_update', { mode: 'note', mapId, content: '{{t.text}}' })],
      [E('trigger', 't'), E('t', 'note')]);
    const started = await t.call('POST', `/api/workflows/${scoutId}/run`, {});
    expect((await waitForRun(t, started.body.runId)).status).toBe('succeeded');

    const rootAfter = (await t.db.query('SELECT notes FROM map_nodes WHERE id=$1', [rootId])).rows[0].notes as string;
    expect(rootAfter).toBe(before);
    expect(rootAfter).not.toContain('报告正文ABC');

    const group = (await t.db.query("SELECT id FROM map_nodes WHERE map_id=$1 AND title='斥候报告' AND parent_id=$2", [mapId, rootId])).rows;
    expect(group).toHaveLength(1);
    const filed = (await t.db.query('SELECT notes FROM map_nodes WHERE map_id=$1 AND parent_id=$2', [mapId, group[0].id])).rows;
    expect(filed).toHaveLength(1);
    expect(filed[0].notes).toContain('报告正文ABC');
  });
});

describe('regression 3: questions template', () => {
  it('files the question under 答疑 with the answer in its notes', async () => {
    const stub = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply('STUB-ANSWER', { report: 'STUB-ANSWER', sources: [] }) as any);
    const { mapId } = await mindMap('答疑回归图');
    const created = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'questions' });
    expect(created.status).toBe(200);
    const started = await t.call('POST', `/api/workflows/${created.body.id}/run`, { input: { question: '什么是回归测试Q' } });
    expect(started.status).toBe(200);
    expect((await waitForRun(t, started.body.runId, 20000)).status).toBe('succeeded');

    const group = (await t.db.query("SELECT id FROM map_nodes WHERE map_id=$1 AND title='答疑'", [mapId])).rows;
    expect(group).toHaveLength(1);
    const q = (await t.db.query("SELECT id, parent_id, notes FROM map_nodes WHERE map_id=$1 AND title='什么是回归测试Q'", [mapId])).rows;
    expect(q).toHaveLength(1);
    expect(q[0].parent_id).toBe(group[0].id);
    expect(q[0].notes).toContain('STUB-ANSWER');
    stub.mockRestore();
  });
});

describe('regression 3: chat update_workflow map ref', () => {
  it('a step config with mapId "m1" is stored with the real map uuid', async () => {
    const { mapId } = await mindMap('聊天引用地图');
    const wf = await t.call('POST', '/api/workflows', {
      name: '聊天引用回归流程',
      graph: { nodes: [N('trigger', 'trigger', {}, { name: '开始' }), N('t', 'text', { template: 'x' }, { name: '文本' })], edges: [E('trigger', 't')] },
    });
    expect(wf.status).toBe(200);
    const workflowId = wf.body.id as string;

    const stub = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const sys = String(req.system);
      const wRef = [...sys.matchAll(/- (w\d+)「([^」]+)」/g)].find((x) => x[2] === '聊天引用回归流程')?.[1];
      const mRef = [...sys.matchAll(/(m\d+)「聊天引用地图」/g)][0]?.[1];
      if (!wRef || !mRef) throw new Error(`refs missing w=${wRef} m=${mRef}`);
      return reply('好的，加一步', {
        reply: '好的，加一步',
        proposals: [{ kind: 'update_workflow', title: '加入地图步骤', args: { workflow: wRef, steps: [{ op: 'add', after: 'trigger', step: { type: 'map_nodes', name: '加到地图', config: { mapId: mRef, items: 'x' } } }] } }],
      }) as any;
    });
    const conv = await t.call('POST', '/api/chat/conversations', { context: { workflowId } });
    const sent = await t.call('POST', `/api/chat/conversations/${conv.body.id}/messages`, { content: '在开头加一步写到地图里', context: { workflowId } });
    expect(sent.status).toBe(200);
    expect(sent.body.assistant.proposals).toHaveLength(1);
    stub.mockRestore();

    const applied = await t.call('POST', `/api/chat/messages/${sent.body.assistant.id}/proposals/0/apply`);
    expect(applied.status).toBe(200);
    const graph = (await t.call('GET', `/api/workflows/${workflowId}`)).body.graph;
    const step = graph.nodes.find((n: any) => n.type === 'map_nodes');
    expect(step).toBeTruthy();
    expect(step.config.mapId).toBe(mapId);
    expect(JSON.stringify(graph)).not.toMatch(/"m\d+"/);
  });
});

describe('regression 3: request bodies and compose', () => {
  it('POST /api/inbox/read-all with application/json and an empty body returns 200', async () => {
    const res = await t.call('POST', '/api/inbox/read-all', '' as any, { 'content-type': 'application/json' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('POST /api/workflows/compose returns an issues array', async () => {
    const stub = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply('', {
      name: '组合回归', description: '测试', trigger: { type: 'manual' }, inputs: [],
      nodes: [{ id: 'trigger', type: 'trigger', name: '开始', config: {} }, { id: 't', type: 'text', name: '文本', config: { template: '你好' } }],
      edges: [{ source: 'trigger', target: 't' }],
    }) as any);
    const res = await t.call('POST', '/api/workflows/compose', { description: '写一句问候语的流程' });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.issues)).toBe(true);
    stub.mockRestore();
  });
});

describe('regression 3: interrupted atlas resume', () => {
  it('a map stuck at generation running is resumed by POST /api/maps/:id/resume and reaches done with paths', async () => {
    const stub = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const props = req.schema?.properties ?? {};
      if (props.concepts) {
        const m = String(req.prompt).match(/现在请深入展开第 \d+ 个分支「(.+?)」/);
        const title = m?.[1] ?? '?';
        return reply('', { concepts: [{ ref: 'c1', parent: 'root', title: `${title}核心概念`, summary: '核心', level: '入门' }], project: { title: `${title}小项目`, summary: 's' }, links: [] }) as any;
      }
      if (props.paths) {
        return reply('', { paths: [{ name: '快速了解', audience: '新手', duration: '1 小时', description: 'd', steps: [{ title: '数学基础核心概念', why: 'w' }] }], prerequisites: [] }) as any;
      }
      return reply('', { title: '恢复回归', oneLiner: 'o', overview: 'o', whyLearn: 'w', history: [], branches: [{ title: '数学基础', summary: 's', why: 'w', level: '入门' }, { title: '模型训练', summary: 's', why: 'w', level: '入门' }], people: [], misconceptions: [], adjacent: [], glossary: [], frontier: [], starterQuestions: [] }) as any;
    });
    const gen = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '恢复回归测试' });
    expect(gen.status).toBe(200);
    const mapId = gen.body.map.id as string;
    const pollDone = async (timeoutMs = 20000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const g = (await t.call('GET', `/api/maps/${mapId}`)).body.map.meta.generation;
        if (g?.status === 'done' || g?.status === 'failed') return g;
        if (Date.now() > deadline) throw new Error(`still ${JSON.stringify(g)}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    expect((await pollDone()).status).toBe('done');

    // Simulate a server restart in the middle of the paths stage: the build is marked running, paths are cleared.
    await t.db.query(
      `UPDATE maps SET meta = jsonb_set(jsonb_set(meta, '{generation,status}', '"running"'), '{atlas,paths}', '[]'::jsonb) WHERE id=$1`,
      [mapId],
    );
    const resumed = await t.call('POST', `/api/maps/${mapId}/resume`, {});
    expect(resumed.status).toBe(200);
    expect(await pollDone()).toMatchObject({ status: 'done' });

    const meta = (await t.call('GET', `/api/maps/${mapId}`)).body.map.meta;
    expect(Array.isArray(meta.atlas.paths)).toBe(true);
    expect(meta.atlas.paths.length).toBeGreaterThan(0);
    expect(meta.atlas.paths[0].steps.length).toBeGreaterThan(0);
    expect(meta.atlas.paths[0].steps[0].nodeId).toBeTruthy();
    stub.mockRestore();
  });
});
