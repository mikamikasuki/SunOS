import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';
import { templates } from '../../apps/server/src/workflows/templates.js';
import { scoutTemplates } from '../../apps/server/src/workflows/scouts.js';

// update_workflow proposals are linted after the edit: only NEW lint warnings (not present before the edit) are problems.
// A problem makes the chat agent send a 【系统校验】 repair message and call the model again. The model is a fake.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, name: string, config: Record<string, unknown>) => ({ id, type, name, position: pos, config });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

/** llm step `summary` feeding inbox step `send`; `body` is the send body reference under test. */
const graph = (body: string) => ({
  nodes: [
    N('trigger', 'trigger', '开始', {}),
    N('summary', 'llm', '写摘要', { prompt: '用一句话总结：{{input.text}}' }),
    N('send', 'inbox', '发到收件箱', { title: '摘要', body }),
  ],
  edges: [E('trigger', 'summary'), E('summary', 'send')],
});

const createWorkflow = async (name: string, body: string) => (await t.call('POST', '/api/workflows', {
  name, description: '', icon: 'x', graph: graph(body), trigger: { type: 'manual' },
})).body;

/** Opens a chat bound to the workflow, sends one message with execution 'review', returns the saved assistant message. */
async function converseOn(workflowId: string) {
  const conv = (await t.call('POST', '/api/chat/conversations', { context: { workflowId } })).body;
  const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '帮我改一下这个流程', execution: 'review' })).body;
  return sent.assistant as any;
}

const updateWorkflow = (steps: unknown[], title = '改流程') => ({ kind: 'update_workflow', title, args: { workflow: 'w1', steps } });

describe('update_workflow lint repair', () => {
  it('a new bad reference is repaired: the model is called again with the 取不到值 problem and the fixed proposal is kept', async () => {
    const w = await createWorkflow('摘要转发', '{{summary.text}}');
    expect(w.id).toBeTruthy();

    const spy = vi.spyOn(t.ctx.ai, 'generate');
    spy
      .mockResolvedValueOnce(answer({ reply: '好', proposals: [updateWorkflow([{ op: 'update', id: 'send', config: { body: '{{summary.txt}}' } }])], lookups: [] }) as any)
      .mockResolvedValueOnce(answer({ reply: '好', proposals: [updateWorkflow([{ op: 'update', id: 'send', config: { body: '{{summary.text}} 完毕' } }])], lookups: [] }) as any);

    const message = await converseOn(w.id);
    const seen = spy.mock.calls.map((c: any[]) => c[0]);
    spy.mockRestore();

    expect(seen).toHaveLength(2);
    const lastUser = (req: any) => [...req.messages].reverse().find((m: any) => m.role === 'user');
    const repairText = String(lastUser(seen[1]).content);
    expect(repairText).toContain('【系统校验】');
    expect(repairText).toContain('取不到值');

    const updates = message.proposals.filter((p: any) => p.kind === 'update_workflow');
    expect(updates).toHaveLength(1);
    expect(updates[0].status).toBe('pending');
    expect(updates[0].args.graph.nodes.find((n: any) => n.id === 'send').config.body).toBe('{{summary.text}} 完毕');
    expect(message.content).not.toContain('无法执行');
  });

  it('a bad reference that already existed is not a new problem: the unrelated edit is proposed once with no repair', async () => {
    const w = await createWorkflow('已有坏引用', '{{summary.txt}}');
    expect(w.id).toBeTruthy();

    const spy = vi.spyOn(t.ctx.ai, 'generate');
    spy.mockResolvedValueOnce(answer({ reply: '好', proposals: [updateWorkflow([{ op: 'update', id: 'summary', config: { prompt: '用三句话总结：{{input.text}}' } }], '改摘要提示词')], lookups: [] }) as any);

    const message = await converseOn(w.id);
    const seen = spy.mock.calls.map((c: any[]) => c[0]);
    spy.mockRestore();

    expect(seen).toHaveLength(1);
    const updates = message.proposals.filter((p: any) => p.kind === 'update_workflow');
    expect(updates).toHaveLength(1);
    expect(updates[0].status).toBe('pending');
    expect(updates[0].args.graph.nodes.find((n: any) => n.id === 'summary').config.prompt).toBe('用三句话总结：{{input.text}}');
  });
});

// Lint warnings: {{step.output}} naming an output the step type does not declare, and {{input.key}} naming a run input
// the workflow does not declare. Warnings never block; validate() does not report them.
const lintGraph = (body: string, extra: Record<string, unknown> = {}) => ({
  nodes: [
    N('trigger', 'trigger', '开始', {}),
    N('summary', 'llm', '写摘要', { prompt: '用一句话总结：{{input.topic}}' }),
    N('text1', 'text', '文本', { template: body, ...extra }),
  ],
  edges: [E('trigger', 'summary'), E('summary', 'text1')],
});
const LINT_MESSAGES = ['取不到值', '不是这个流程的运行输入'];
const hasLint = (issues: { message: string }[]) => issues.some((i) => LINT_MESSAGES.some((m) => i.message.includes(m)));

describe('lint: step output references', () => {
  it('an llm output that does not exist warns once, with the available outputs and a typo hint', () => {
    const issues = t.ctx.engine.lint(lintGraph('{{summary.txt}}'));
    expect(issues).toHaveLength(1);
    expect(issues[0].nodeId).toBe('text1');
    expect(issues[0].message).toContain('取不到值');
    expect(issues[0].message).toContain('是不是想写「text」');
  });

  it('a correct llm output reference produces no warning', () => {
    expect(t.ctx.engine.lint(lintGraph('{{summary.text}}'))).toEqual([]);
  });

  it('a misspelled research output suggests the closest real output', () => {
    const graph = { nodes: [N('trigger', 'trigger', '开始', {}), N('research', 'research', '调研', { question: 'q' }), N('out', 'text', '文本', { template: '{{research.reprot}}' })], edges: [E('trigger', 'research'), E('research', 'out')] };
    const issues = t.ctx.engine.lint(graph);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain('是不是想写「report」');
  });

  it('a trigger map output with a nested key is valid (first segment is checked)', () => {
    const graph = { nodes: [N('trigger', 'trigger', '开始', {}), N('out', 'text', '文本', { template: '{{trigger.map.title}}' })], edges: [E('trigger', 'out')] };
    expect(t.ctx.engine.lint(graph)).toEqual([]);
  });

  it('code steps are skipped: any output name passes', () => {
    const graph = { nodes: [N('trigger', 'trigger', '开始', {}), N('code1', 'code', '代码', { code: 'x' }), N('out', 'text', '文本', { template: '{{code1.anything}}' })], edges: [E('trigger', 'code1'), E('code1', 'out')] };
    expect(t.ctx.engine.lint(graph)).toEqual([]);
  });

  it('{{item}} and {{index}} references are ignored', () => {
    const graph = { nodes: [N('trigger', 'trigger', '开始', {}), N('out', 'text', '文本', { template: '{{item.title}} {{index}}' })], edges: [E('trigger', 'out')] };
    expect(t.ctx.engine.lint(graph)).toEqual([]);
  });

  it('validate() does not report output-reference warnings', () => {
    const issues = t.ctx.engine.validate(lintGraph('{{summary.txt}}'), { mapId: null });
    expect(hasLint(issues)).toBe(false);
  });
});

describe('lint: run input references', () => {
  it('a declared input reference is clean', () => {
    expect(t.ctx.engine.lint(lintGraph('{{input.topic}}'), [{ key: 'topic', label: '主题', type: 'text' }] as any)).toEqual([]);
  });

  it('an undeclared input reference warns with the declared inputs listed', () => {
    const issues = t.ctx.engine.lint(lintGraph('{{input.topic}}'), [{ key: 'subject', label: '主题', type: 'text' }] as any);
    expect(issues.some((i) => i.message.includes('不是这个流程的运行输入'))).toBe(true);
    expect(issues[0].message).toContain('subject');
  });

  it('without an inputs array the input references are not checked', () => {
    expect(t.ctx.engine.lint(lintGraph('{{input.topic}}'))).toEqual([]);
  });

  it('validate() does not report undeclared input references', () => {
    const issues = t.ctx.engine.validate(lintGraph('{{input.topic}}'), { mapId: null });
    expect(hasLint(issues)).toBe(false);
  });
});

describe('lint: built-in templates', () => {
  it.each(templates.map((tpl) => [tpl.id, tpl] as const))('template %s has no lint warnings with its own inputs', (_id, tpl) => {
    expect(t.ctx.engine.lint(tpl.graph, tpl.inputs)).toEqual([]);
  });

  it.each(scoutTemplates.map((tpl) => [tpl.id, tpl] as const))('scout template %s has no lint warnings with its own inputs', (_id, tpl) => {
    expect(t.ctx.engine.lint(tpl.graph, tpl.inputs)).toEqual([]);
  });
});

describe('lint: workflow API', () => {
  it('POST /api/workflows accepts a bad reference with a warning and the workflow can still run', async () => {
    const res = await t.call('POST', '/api/workflows', {
      name: '坏引用仍可运行', description: '', icon: 'x', graph: graph('{{summary.txt}}'), trigger: { type: 'manual' },
    });
    expect(res.status).toBe(200);
    expect(res.body.issues).toHaveLength(0);
    expect(res.body.warnings.length).toBeGreaterThanOrEqual(1);

    // The llm step is the only model call; it is answered by a stub so the run never reaches a real model.
    const stub = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(answer({ text: '摘要' }) as any);
    try {
      const started = await t.call('POST', `/api/workflows/${res.body.id}/run`, { input: {} });
      expect(started.status).toBe(200);
      expect(typeof started.body.runId).toBe('string');
      expect(started.body.runId).toBeTruthy();
      await waitForRun(t, started.body.runId);
    } finally {
      stub.mockRestore();
    }
  });
});

describe('lint: composer retry', () => {
  const composed = (text: string) => ({
    name: '组合校验', description: '测试', trigger: { type: 'manual' }, inputs: [],
    nodes: [
      { id: 'trigger', type: 'trigger', name: '开始', config: {} },
      { id: 'summary', type: 'llm', name: '写摘要', config: { prompt: '用一句话总结' } },
      { id: 'out', type: 'text', name: '文本', config: { template: text } },
    ],
    edges: [{ source: 'trigger', target: 'summary' }, { source: 'summary', target: 'out' }],
  });

  it('a bad reference is regenerated once; the fixed draft is accepted with no warnings', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate')
      .mockResolvedValueOnce(answer(composed('{{summary.txt}}')) as any)
      .mockResolvedValueOnce(answer(composed('{{summary.text}}')) as any);
    try {
      const res = await t.call('POST', '/api/workflows/compose', { description: '把内容总结后输出' });
      expect(res.status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(String((spy.mock.calls[1][0] as any).prompt)).toContain('取不到值');
      expect(res.body.warnings).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('a bad reference that persists is accepted on the second attempt and reported as a warning', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(answer(composed('{{summary.txt}}')) as any);
    try {
      const res = await t.call('POST', '/api/workflows/compose', { description: '把内容总结后输出' });
      expect(res.status).toBe(200);
      expect(res.body.error).toBeUndefined();
      expect(spy).toHaveBeenCalledTimes(2);
      expect(res.body.warnings.length).toBeGreaterThanOrEqual(1);
    } finally {
      spy.mockRestore();
    }
  });
});
