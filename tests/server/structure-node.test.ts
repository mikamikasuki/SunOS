import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// The structure_analysis workflow node: catalog entry, a trigger → node run with stubbed model calls, the feature
// name the calls are billed under, the empty-topic failure, and workflow lint. The model is stubbed with vi.spyOn;
// each stub answers by the request's schema. No real model calls, and the database is an isolated throwaway one.

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_structure_node' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

type Kind = 'elements' | 'shifts' | 'audit' | 'chat';
const kindOf = (schema: any): Kind => {
  const p = schema?.properties ?? {};
  if ('elements' in p) return 'elements';
  if ('shifts' in p) return 'shifts';
  if ('checks' in p) return 'audit';
  return 'chat';
};
const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

// Four elements of four different kinds: they number as A1, R1, C1, K1.
const ELEMENTS = {
  elements: [
    { kind: '参与者', name: '平台', detail: '想扩大份额', evidence: '公开财报', inferred: false },
    { kind: '规则', name: '数据合规', detail: '限制训练数据的使用', evidence: '监管文件', inferred: false },
    { kind: '成本曲线', name: 'AI 生成代码', detail: '单位成本在下降', evidence: '行业报告', inferred: true },
    { kind: '资本', name: '工具公司融资', detail: '资金流向代码助手', evidence: '融资公告', inferred: false },
  ],
};

// Two shifts citing valid ids, and one citing a bogus id that must be dropped.
const SHIFTS = {
  shifts: [
    { change: '入门岗位的日常编码工作被工具替代', winners: '平台与工具公司', losers: '初级程序员', horizon: '1-2 年', uses: ['A1', 'C1'] },
    { change: '团队转而要求会审查 AI 产出的人', winners: '有经验的工程师', losers: '只会写基础代码的人', horizon: '2-3 年', uses: ['R1', 'K1'] },
    { change: '一条没有对应要素的推演', winners: '无', losers: '无', horizon: '1 年', uses: ['Z9'] },
  ],
  forYou: '如果你是初级程序员，应当向审查与集成方向靠近。',
  move: '本周找一个真实项目，练习审查一段 AI 生成的代码。',
};

const AUDIT = { checks: [] };

function stubAi() {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (opts: any) => {
    const kind = kindOf(opts.schema);
    if (kind === 'elements') return wrap(structuredClone(ELEMENTS));
    if (kind === 'shifts') return wrap(structuredClone(SHIFTS));
    if (kind === 'audit') return wrap(structuredClone(AUDIT));
    return wrap({ reply: '好的', proposals: [], lookups: [] });
  }) as any;
}

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

describe('structure_analysis workflow node', () => {
  it('is in the node catalog with label, category, fields and outputs', async () => {
    const res = await t.call('GET', '/api/workflows/catalog');
    expect(res.status).toBe(200);
    const node = res.body.nodes.find((n: any) => n.type === 'structure_analysis');
    expect(node).toBeDefined();
    expect(node.label).toBe('结构分析');
    expect(node.category).toBe('ai');
    expect(node.fields.map((f: any) => f.key)).toEqual(expect.arrayContaining(['topic', 'context', 'model']));
    expect(node.outputs.map((o: any) => o.key)).toEqual(['text', 'shifts', 'forYou', 'move', 'data']);
  });

  it('a templated topic renders, runs and produces text, shifts, forYou, move and data', async () => {
    const spy = stubAi();
    const created = await t.call('POST', '/api/workflows', {
      name: '结构分析测试',
      graph: {
        nodes: [N('trigger', 'trigger', {}, { name: '开始' }), N('sa', 'structure_analysis', { topic: '{{trigger.date}} 的某个话题' }, { name: '结构分析' })],
        edges: [E('trigger', 'sa')],
      },
    });
    expect(created.status).toBe(200);

    const started = await t.call('POST', `/api/workflows/${created.body.id}/run`, {});
    expect(started.status).toBe(200);
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');

    const step = run.steps.find((s: any) => s.nodeId === 'sa');
    expect(step.status).toBe('succeeded');
    expect(step.output.text).toContain('结构性变化');
    expect(Array.isArray(step.output.shifts)).toBe(true);
    expect(step.output.shifts).toHaveLength(2);
    for (const s of step.output.shifts) {
      expect(typeof s).toBe('string');
      expect(s).toContain('受益');
      expect(s).toContain('受损');
    }
    expect(step.output.forYou).toBe(SHIFTS.forYou);
    expect(step.output.move).toBe(SHIFTS.move);
    expect(step.output.data.dropped).toBe(1);
    expect(spy.mock.calls.map((c) => kindOf((c[0] as any).schema))).toEqual(['elements', 'shifts', 'audit']);
  }, 20_000);

  it('every model call made by the node is billed under feature workflows.structure', async () => {
    const spy = stubAi();
    const created = await t.call('POST', '/api/workflows', {
      name: '结构分析计费',
      graph: {
        nodes: [N('trigger', 'trigger', {}, { name: '开始' }), N('sa', 'structure_analysis', { topic: '共享单车的未来' }, { name: '结构分析' })],
        edges: [E('trigger', 'sa')],
      },
    });
    const started = await t.call('POST', `/api/workflows/${created.body.id}/run`, {});
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');

    expect(spy.mock.calls.length).toBeGreaterThan(0);
    for (const c of spy.mock.calls) expect((c[0] as any).feature).toBe('workflows.structure');
  }, 20_000);

  it('an empty topic fails the step with 还没有写要分析的话题 and makes no model call', async () => {
    const spy = stubAi();
    const created = await t.call('POST', '/api/workflows', {
      name: '结构分析空话题',
      graph: {
        nodes: [N('trigger', 'trigger', {}, { name: '开始' }), N('sa', 'structure_analysis', { topic: '   ' }, { name: '结构分析' })],
        edges: [E('trigger', 'sa')],
      },
    });
    expect(created.status).toBe(200);

    const started = await t.call('POST', `/api/workflows/${created.body.id}/run`, {});
    expect(started.status).toBe(200);
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('failed');
    expect(String(run.error)).toContain('还没有写要分析的话题');
    expect(spy).not.toHaveBeenCalled();
  }, 20_000);

  it('a trigger → structure_analysis graph has no lint warnings', () => {
    const graph = {
      nodes: [N('trigger', 'trigger', {}, { name: '开始' }), N('sa', 'structure_analysis', { topic: '{{trigger.date}} 的某个话题' }, { name: '结构分析' })],
      edges: [E('trigger', 'sa')],
    };
    expect(t.ctx.engine.lint(graph as any)).toEqual([]);
  });
});
