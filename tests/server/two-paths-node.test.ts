import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// The two_paths (两条路对比) workflow node: catalog entry, a trigger → node run with a stubbed comparison, the
// empty-question failure, the unfair-comparison failure, and template rendering into the prompt. The model is stubbed
// with vi.spyOn; the stub answers the comparison's schema (the one with a `conventional` property). No real model
// calls, and the database is an isolated throwaway one.

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_two_paths_node' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

/** A fair comparison: each side has a choice, outcome, pros, cons and horizon; the 孙学 side names its principles with judgments. */
const FAIR = {
  conventional: {
    choice: '进大厂做后端开发', why: '工作稳定，身边的人都这么选', outcome: '三年后成为中级工程师，薪资稳步上涨',
    horizon: '3 年', pros: ['收入稳定', '有成熟的培养体系'], cons: ['成长速度可能较慢'], evidence: [],
    laws: [{ law: 'consensus', why: '父母和同学都说大厂稳' }], secondOrder: '晋升之后换赛道的成本会更高',
  },
  sunxue: {
    choice: '去创业公司做产品开发', why: '按非对称竞争和长期复利的原则', outcome: '一年内积累出可复用的完整项目经历',
    horizon: '1-2 年', pros: ['成长快', '接触完整业务'], cons: ['收入不稳定', '公司可能倒闭'], evidence: [],
    applied: [{ principle: '非对称竞争', judgment: '最坏是半年积蓄用完，上行是直接拿到一线产品经验' }],
    secondOrder: '作品会成为下一份工作的入场券',
  },
  same: false,
  difference: '对成长速度和风险承受力的判断不同',
  conventionalWins: '如果近期需要稳定现金流还房贷或学费，大厂更好',
  firstStep: '本周找两位创业公司的人聊一聊，看他们的真实工作内容',
  test: { signal: '月收入与存款余额', by: '2027 年 6 月', ifConventional: '存款低于 5 万', ifSunxue: '拿到第二个付费项目' },
};

/** A comparison the rules reject: the conventional side has no pros. */
const UNFAIR = { ...FAIR, conventional: { ...FAIR.conventional, pros: [] } };

const QUESTION = '毕业后进大厂还是去创业公司，两份 offer 都在手上，我该怎么选？';

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

/** Stubs the comparison's model calls; every other schema gets an empty answer. */
function stubPaths(answer: () => unknown) {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (opts: any) => {
    if ('conventional' in (opts.schema?.properties ?? {})) return wrap(structuredClone(answer())) as any;
    return wrap({}) as any;
  });
}
const pathCalls = (spy: { mock: { calls: any[][] } }) => spy.mock.calls.filter((c) => 'conventional' in (c[0]?.schema?.properties ?? {}));

async function runWith(nodes: any[], edges: any[], input?: Record<string, unknown>) {
  const created = await t.call('POST', '/api/workflows', { name: 'two_paths node test', graph: { nodes, edges } });
  expect(created.status).toBe(200);
  const started = await t.call('POST', `/api/workflows/${created.body.id}/run`, input === undefined ? {} : { input });
  expect(started.status).toBe(200);
  return waitForRun(t, started.body.runId);
}

describe('two_paths workflow node', () => {
  it('is in the node catalog with label, category, fields and outputs', async () => {
    const res = await t.call('GET', '/api/workflows/catalog');
    expect(res.status).toBe(200);
    const node = res.body.nodes.find((n: any) => n.type === 'two_paths');
    expect(node).toBeDefined();
    expect(node.label).toBe('两条路对比');
    expect(node.category).toBe('ai');
    expect(node.fields.map((f: any) => f.key)).toEqual(expect.arrayContaining(['question', 'context', 'model']));
    expect(node.outputs.map((o: any) => o.key)).toEqual(['text', 'conventional', 'sunxue', 'difference', 'firstStep', 'data']);
  });

  it('a fair stubbed comparison succeeds and fills text, conventional, sunxue, difference and firstStep', async () => {
    const spy = stubPaths(() => FAIR);
    const run = await runWith([N('trigger', 'trigger', {}, { name: '开始' }), N('tp', 'two_paths', { question: QUESTION }, { name: '两条路' })], [E('trigger', 'tp')]);
    expect(run.status).toBe('succeeded');
    const step = run.steps.find((s: any) => s.nodeId === 'tp');
    expect(step.status).toBe('succeeded');
    expect(step.output.text).toContain('传统路径：进大厂做后端开发');
    expect(step.output.text).toContain('孙学路径：去创业公司做产品开发');
    expect(step.output.text).toContain('再往后一步');
    expect(step.output.conventional).toBe('进大厂做后端开发');
    expect(step.output.sunxue).toBe('去创业公司做产品开发');
    expect(step.output.difference).toBe(FAIR.difference);
    expect(step.output.firstStep).toBe(FAIR.firstStep);
    expect(step.output.data.test.signal).toBe('月收入与存款余额');
    expect(pathCalls(spy)).toHaveLength(1);
  }, 20_000);

  it('an empty question fails the run with 还没有写要做的选择 and makes no comparison call', async () => {
    const spy = stubPaths(() => FAIR);
    const run = await runWith([N('trigger', 'trigger', {}, { name: '开始' }), N('tp', 'two_paths', { question: '   ' }, { name: '两条路' })], [E('trigger', 'tp')]);
    expect(run.status).toBe('failed');
    expect(String(run.error)).toContain('还没有写要做的选择');
    expect(pathCalls(spy)).toHaveLength(0);
  }, 20_000);

  it('two unfair stub replies fail the step (not a hang), the step error names the reason, after exactly two calls', async () => {
    const spy = stubPaths(() => UNFAIR);
    const run = await runWith([N('trigger', 'trigger', {}, { name: '开始' }), N('tp', 'two_paths', { question: QUESTION }, { name: '两条路' })], [E('trigger', 'tp')]);
    expect(run.status).toBe('failed');
    const step = run.steps.find((s: any) => s.nodeId === 'tp');
    expect(step.status).toBe('failed');
    expect(String(step.error)).toContain('传统路径没有写出任何好处');
    expect(pathCalls(spy)).toHaveLength(2);
  }, 20_000);

  it('{{input.x}} templates in question and context are rendered into the prompt the stub receives', async () => {
    const spy = stubPaths(() => FAIR);
    const run = await runWith(
      [N('trigger', 'trigger', {}, { name: '开始' }), N('tp', 'two_paths', { question: '{{input.choice}}', context: '情况：{{input.situation}}' }, { name: '两条路' })],
      [E('trigger', 'tp')],
      { choice: '毕业后进大厂还是去创业公司', situation: '我 27 岁，月薪 1 万，存款 15 万' },
    );
    expect(run.status).toBe('succeeded');
    const calls = pathCalls(spy);
    expect(calls).toHaveLength(1);
    const prompt = String(calls[0][0].prompt);
    expect(prompt).toContain('要决定的事：毕业后进大厂还是去创业公司');
    expect(prompt).toContain('我 27 岁，月薪 1 万，存款 15 万');
    expect(prompt).not.toContain('{{');
  }, 20_000);

  it('a trigger → two_paths graph has no lint warnings', () => {
    const graph = {
      nodes: [N('trigger', 'trigger', {}, { name: '开始' }), N('tp', 'two_paths', { question: '{{input.choice}}' }, { name: '两条路' })],
      edges: [E('trigger', 'tp')],
    };
    expect(t.ctx.engine.lint(graph as any)).toEqual([]);
  });
});
