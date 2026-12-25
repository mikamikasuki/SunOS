import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { schemaFromFields } from '../../apps/server/src/workflows/nodes.js';
import { render } from '../../apps/server/src/workflows/template.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// AI is always stubbed on the live AiService instance; no model is ever called.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}`, source, target, sourceHandle });

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const model = { providerId: 'fake', model: 'fake-model', effort: null };

async function runGraph(graph: { nodes: any[]; edges: any[] }, input: Record<string, unknown> = {}) {
  const wf = await t.call('POST', '/api/workflows', { name: 'extra probe', graph });
  expect(wf.status).toBe(200);
  const issues = (await t.call('GET', `/api/workflows/${wf.body.id}`)).body.issues;
  expect(issues).toEqual([]);
  const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input });
  expect(started.status).toBe(200);
  const run = await waitForRun(t, started.body.runId);
  return { wfId: wf.body.id as string, run, runId: started.body.runId as string };
}

const stepOutput = (run: any, nodeId: string) => run.steps.find((s: any) => s.nodeId === nodeId)?.output;

describe('a. schemaFromFields', () => {
  it('maps text, number, boolean, list and objects to JSON Schema, objects default to title/summary items', () => {
    const schema = schemaFromFields([
      { name: 'name', label: '名称', type: 'text' },
      { name: 'score', label: '分数', type: 'number', description: '0-100' },
      { name: 'ok', label: '是否通过', type: 'boolean' },
      { name: 'tags', label: '标签', type: 'list' },
      { name: 'findings', label: '发现', type: 'objects' },
    ] as any) as any;
    expect(schema.type).toBe('object');
    expect(schema.properties.name).toEqual({ type: 'string', description: '名称' });
    expect(schema.properties.score).toEqual({ type: 'number', description: '0-100' });
    expect(schema.properties.ok).toEqual({ type: 'boolean', description: '是否通过' });
    expect(schema.properties.tags).toMatchObject({ type: 'array', items: { type: 'string' } });
    expect(schema.properties.findings.type).toBe('array');
    expect(schema.properties.findings.items).toEqual({
      type: 'object',
      properties: { title: { type: 'string' }, summary: { type: 'string' } },
      required: ['title', 'summary'],
    });
    expect(schema.required).toEqual(['name', 'score', 'ok', 'tags', 'findings']);
  });

  it('objects with explicit itemFields use those fields, number item fields keep their type', () => {
    const schema = schemaFromFields([
      { name: 'items', label: '资源', type: 'objects', itemFields: [{ name: 'url', type: 'text' }, { name: 'rank', type: 'number' }] },
    ] as any) as any;
    expect(schema.properties.items.items.properties).toEqual({ url: { type: 'string' }, rank: { type: 'number' } });
    expect(schema.properties.items.items.required).toEqual(['url', 'rank']);
  });

  it('an llm node with output json and fields sends exactly that schema to the model', async () => {
    const fields = [
      { name: 'summary', label: '摘要', type: 'text' },
      { name: 'findings', label: '发现', type: 'objects' },
    ];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue({ text: '{"summary":"好","findings":[]}', json: { summary: '好', findings: [] }, usage, model, durationMs: 1 } as any);
    const { run } = await runGraph({
      nodes: [N('trigger', 'trigger'), N('plan', 'llm', { prompt: '请总结', output: 'json', fields }), N('out', 'text', { template: '{{plan.data.summary}}' })],
      edges: [E('trigger', 'plan'), E('plan', 'out')],
    });
    expect(run.status).toBe('succeeded');
    const request = spy.mock.calls.at(-1)![0] as any;
    expect(request.schema).toEqual(schemaFromFields(fields as any));
    expect(request.schema.properties.findings.items.required).toEqual(['title', 'summary']);
    expect(stepOutput(run, 'out').text).toBe('好');
  });
});

describe('b. links filter', () => {
  it('renders [{title,url}] as a numbered markdown list', () => {
    const out = render('{{x | links}}', { x: [{ title: 'Alpha', url: 'https://a.example' }, { title: 'Beta', url: 'https://b.example' }] });
    expect(out).toBe('1. [Alpha](https://a.example)\n2. [Beta](https://b.example)');
  });

  it('empty or missing lists render as （无）', () => {
    expect(render('{{x | links}}', { x: [] })).toBe('（无）');
    expect(render('{{x | links}}', {})).toBe('（无）');
    expect(render('结论：{{x | links}}', { x: [] })).toBe('结论：（无）');
  });
});

describe('c. foreach node', () => {
  it('runs once per item, renders {{item}} into each prompt, and returns one result per item', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => ({
      text: `讲解：${req.prompt}`, json: null, usage, model, durationMs: 1,
    }) as any);
    spy.mockClear();
    const { run } = await runGraph({
      nodes: [
        N('trigger', 'trigger'),
        N('calc', 'code', { code: "return { items: ['甲', '乙', '丙'] };" }),
        N('each', 'foreach', { list: '{{calc.items}}', prompt: '解释{{item}}（第{{index}}项）', limit: 10 }),
      ],
      edges: [E('trigger', 'calc'), E('calc', 'each')],
    });
    expect(run.status).toBe('succeeded');
    const out = stepOutput(run, 'each');
    expect(out.count).toBe(3);
    expect(out.results).toHaveLength(3);
    expect(out.results).toEqual(expect.arrayContaining(['讲解：解释甲（第1项）', '讲解：解释乙（第2项）', '讲解：解释丙（第3项）']));
    const prompts = spy.mock.calls.map((c) => (c[0] as any).prompt);
    expect(prompts).toHaveLength(3);
    for (const p of ['甲', '乙', '丙']) expect(prompts.some((x) => x.includes(`解释${p}`))).toBe(true);
    expect(prompts.some((x) => x.includes('{{'))).toBe(false);
  });

  it('limit caps how many items are processed', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue({ text: 'ok', json: null, usage, model, durationMs: 1 } as any);
    spy.mockClear();
    const { run } = await runGraph({
      nodes: [
        N('trigger', 'trigger'),
        N('calc', 'code', { code: "return { items: ['a', 'b', 'c', 'd', 'e'] };" }),
        N('each', 'foreach', { list: '{{calc.items}}', prompt: '处理{{item}}', limit: 2 }),
      ],
      edges: [E('trigger', 'calc'), E('calc', 'each')],
    });
    expect(run.status).toBe('succeeded');
    expect(stepOutput(run, 'each').results).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('d. text, map_update note and bulk modes', () => {
  it('text node composes a string from upstream outputs', async () => {
    const { run } = await runGraph({
      nodes: [N('trigger', 'trigger'), N('calc', 'code', { code: "return { title: 'X' };" }), N('t', 'text', { template: '标题：{{calc.title}}' })],
      edges: [E('trigger', 'calc'), E('calc', 't')],
    });
    expect(run.status).toBe('succeeded');
    expect(stepOutput(run, 't').text).toBe('标题：X');
  });

  it('note mode appends to the node notes with a separator and the workflow name, on every run', async () => {
    const map = (await t.call('POST', '/api/maps', { kind: 'mind', title: '笔记测试图' })).body;
    const rootId = map.nodes.find((n: any) => !n.parentId).id;
    const wf = await t.call('POST', '/api/workflows', {
      name: '笔记写入器',
      graph: {
        nodes: [N('trigger', 'trigger'), N('t', 'text', { template: '第一段内容' }), N('note', 'map_update', { mode: 'note', mapId: map.map.id, nodeId: rootId, content: '{{t.text}}' })],
        edges: [E('trigger', 't'), E('t', 'note')],
      },
    });
    for (let i = 0; i < 2; i++) {
      const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, {});
      expect((await waitForRun(t, started.body.runId)).status).toBe('succeeded');
    }
    const node = (await t.call('GET', `/api/maps/${map.map.id}`)).body.nodes.find((n: any) => n.id === rootId);
    // Each append is: existing notes + "\n\n---\n*date · workflow name*\n\n" + new content.
    const parts = node.notes.split('\n\n---\n');
    expect(parts[0]).toBe('第一段内容');
    expect(parts).toHaveLength(2);
    expect(parts[1]).toMatch(/^\*\d{4}-\d{2}-\d{2} · 笔记写入器\*\n\n第一段内容$/);
    expect(node.notes.match(/第一段内容/g)).toHaveLength(2);
  });

  it('bulk mode matches nodes by title, adds resources in both shapes and never duplicates a URL', async () => {
    const map = (await t.call('POST', '/api/maps', { kind: 'mind', title: '批量测试图' })).body;
    const rootId = map.nodes.find((n: any) => !n.parentId).id;
    const alpha = (await t.call('POST', `/api/maps/${map.map.id}/nodes`, { parentId: rootId, title: 'Alpha' })).body;
    const beta = (await t.call('POST', `/api/maps/${map.map.id}/nodes`, { parentId: rootId, title: 'Beta' })).body;
    const items = [
      { title: 'Alpha', summary: '阿尔法的说明', resources: [{ title: 'Alpha 文档', url: 'https://alpha.example/doc' }] },
      { title: 'Beta', resource: 'Beta 博客', url: 'https://beta.example/post' },
      { title: '不存在的节点', resource: 'X', url: 'https://x.example' },
    ];
    const wf = await t.call('POST', '/api/workflows', {
      name: '资源补充',
      graph: {
        nodes: [N('trigger', 'trigger'), N('calc', 'code', { code: `return { items: ${JSON.stringify(items)} };` }), N('bulk', 'map_update', { mode: 'bulk', mapId: map.map.id, items: '{{calc.items}}' })],
        edges: [E('trigger', 'calc'), E('calc', 'bulk')],
      },
    });
    const runOnce = async () => {
      const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, {});
      const run = await waitForRun(t, started.body.runId);
      expect(run.status).toBe('succeeded');
      return stepOutput(run, 'bulk');
    };
    expect((await runOnce()).count).toBe(2);
    expect((await runOnce()).count).toBe(2);

    const nodes = (await t.call('GET', `/api/maps/${map.map.id}`)).body.nodes as any[];
    const a = nodes.find((n) => n.id === alpha.id);
    const b = nodes.find((n) => n.id === beta.id);
    expect(a.summary).toBe('阿尔法的说明');
    expect(a.data.resources).toEqual([{ title: 'Alpha 文档', url: 'https://alpha.example/doc', type: 'article', verification: 'unverified' }]);
    expect(b.data.resources).toEqual([{ title: 'Beta 博客', url: 'https://beta.example/post', type: 'article', verification: 'unverified' }]);
    expect(nodes.some((n) => n.title === '不存在的节点')).toBe(false);
  });
});

describe('e. map_nodes group and scout source', () => {
  it('group is created once and reused by a second run; repeated titles are not duplicated', async () => {
    const map = (await t.call('POST', '/api/maps', { kind: 'mind', title: '分组测试图' })).body;
    const mapId = map.map.id as string;
    const wf = await t.call('POST', '/api/workflows', {
      name: '分组写入',
      graph: {
        nodes: [N('trigger', 'trigger'), N('calc', 'code', { code: "return { items: ['一', '二'] };" }), N('add', 'map_nodes', { items: '{{calc.items}}', mapId, group: '前沿动态' })],
        edges: [E('trigger', 'calc'), E('calc', 'add')],
      },
    });
    for (let i = 0; i < 2; i++) {
      const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, {});
      expect((await waitForRun(t, started.body.runId)).status).toBe('succeeded');
    }
    const nodes = (await t.call('GET', `/api/maps/${mapId}`)).body.nodes as any[];
    const groups = nodes.filter((n) => n.title === '前沿动态');
    expect(groups).toHaveLength(1);
    const children = nodes.filter((n) => n.parentId === groups[0].id).map((n) => n.title).sort();
    expect(children).toEqual(['一', '二']);
  });

  it('a node added by a scout records data.source.scoutId; a plain workflow records no scoutId', async () => {
    const map = (await t.call('POST', '/api/maps', { kind: 'mind', title: '斥候来源图' })).body;
    const mapId = map.map.id as string;
    const scout = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'questions' });
    expect(scout.status).toBe(200);
    const scoutId = scout.body.id as string;
    // Swap the scout's graph for a deterministic one that only writes map nodes (no web calls).
    const put = await t.call('PUT', `/api/workflows/${scoutId}`, {
      name: '测试斥候', description: '', icon: 'radar', trigger: { type: 'manual' }, inputs: [], enabled: false,
      graph: {
        nodes: [N('trigger', 'trigger'), N('calc', 'code', { code: "return { items: ['斥候发现'] };" }), N('add', 'map_nodes', { items: '{{calc.items}}' })],
        edges: [E('trigger', 'calc'), E('calc', 'add')],
      },
    });
    expect(put.status).toBe(200);
    const started = await t.call('POST', `/api/workflows/${scoutId}/run`, {});
    expect((await waitForRun(t, started.body.runId)).status).toBe('succeeded');

    const found = await t.db.query("SELECT data FROM map_nodes WHERE map_id=$1 AND title='斥候发现'", [mapId]);
    expect(found.rows).toHaveLength(1);
    expect(found.rows[0].data.source.scoutId).toBe(scoutId);

    const plain = await t.call('POST', '/api/workflows', {
      name: '普通写入',
      graph: {
        nodes: [N('trigger', 'trigger'), N('calc', 'code', { code: "return { items: ['普通节点'] };" }), N('add', 'map_nodes', { items: '{{calc.items}}', mapId })],
        edges: [E('trigger', 'calc'), E('calc', 'add')],
      },
    });
    const started2 = await t.call('POST', `/api/workflows/${plain.body.id}/run`, {});
    expect((await waitForRun(t, started2.body.runId)).status).toBe('succeeded');
    const plainRow = await t.db.query("SELECT data FROM map_nodes WHERE map_id=$1 AND title='普通节点'", [mapId]);
    expect(plainRow.rows[0].data.source?.scoutId ?? null).toBeNull();
  });
});
