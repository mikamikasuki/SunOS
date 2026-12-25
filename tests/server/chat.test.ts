import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { applySteps } from '../../apps/server/src/chat/agent.js';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, name = id) => ({ id, type, name, position: pos, config });
const E = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}`, source, target, sourceHandle });

const base = () => ({
  nodes: [
    N('trigger', 'trigger', {}, '开始'),
    N('a', 'data', { source: 'tasks_due' }, '读取待办'),
    N('b', 'inbox', { title: '旧标题', body: '{{a.text}}' }, '发到收件箱'),
  ],
  edges: [E('trigger', 'a'), E('a', 'b')],
});

describe('g. applySteps', () => {
  const engine = () => t.ctx.engine;

  it('update changes config and name, reports a change line, and leaves the source graph untouched', () => {
    const source = base();
    const { graph, changes } = applySteps(source, [{ op: 'update', id: 'b', name: '收件', config: { title: '新标题' } }], engine());
    expect(graph.nodes.find((n) => n.id === 'b')).toMatchObject({ name: '收件', config: { title: '新标题', body: '{{a.text}}' } });
    expect(changes.length).toBeGreaterThanOrEqual(2);
    expect(source.nodes.find((n) => n.id === 'b')!.config.title).toBe('旧标题');
  });

  it('add after a step rewires the chain: a -> new -> b, the old a -> b edge is gone', () => {
    const { graph, changes } = applySteps(base(), [{ op: 'add', after: 'a', step: { id: 'mid', type: 'text', name: '整理', config: { template: 'x' } } }], engine());
    expect(graph.nodes.some((n) => n.id === 'mid' && n.type === 'text')).toBe(true);
    expect(graph.edges.some((e) => e.source === 'a' && e.target === 'mid')).toBe(true);
    expect(graph.edges.some((e) => e.source === 'mid' && e.target === 'b')).toBe(true);
    expect(graph.edges.some((e) => e.source === 'a' && e.target === 'b')).toBe(false);
    expect(changes.join('；')).toContain('整理');
    expect(engine().validate(graph)).toEqual([]);
  });

  it('a duplicate new step id is made unique instead of overwriting', () => {
    const once = applySteps(base(), [{ op: 'add', after: 'a', step: { id: 'mid', type: 'text', config: {} } }], engine()).graph;
    const twice = applySteps(once, [{ op: 'add', after: 'a', step: { id: 'mid', type: 'text', config: {} } }], engine()).graph;
    expect(twice.nodes.filter((n) => n.id.startsWith('mid'))).toHaveLength(2);
    expect(new Set(twice.nodes.map((n) => n.id)).size).toBe(twice.nodes.length);
  });

  it('branch insertion keeps the other branch: cond -true-> new -> b, cond -false-> c stays', () => {
    const source = {
      nodes: [N('trigger', 'trigger', {}, '开始'), N('cond', 'condition', { left: '{{trigger.date}}', operator: 'not_empty' }), N('b', 'inbox', { title: 'T', body: 'B' }), N('c', 'inbox', { title: 'C', body: 'C' })],
      edges: [E('trigger', 'cond'), E('cond', 'b', 'true'), E('cond', 'c', 'false')],
    };
    const { graph } = applySteps(source, [{ op: 'add', after: 'cond', branch: 'true', step: { id: 'extra', type: 'text', config: { template: 'x' } } }], engine());
    expect(graph.edges.some((e) => e.source === 'cond' && e.target === 'extra' && e.sourceHandle === 'true')).toBe(true);
    expect(graph.edges.some((e) => e.source === 'extra' && e.target === 'b')).toBe(true);
    expect(graph.edges.some((e) => e.source === 'cond' && e.target === 'c' && e.sourceHandle === 'false')).toBe(true);
    expect(graph.edges.some((e) => e.source === 'cond' && e.target === 'b')).toBe(false);
  });

  it('remove reconnects the neighbours so the chain stays intact', () => {
    const withMid = applySteps(base(), [{ op: 'add', after: 'a', step: { id: 'mid', type: 'text', config: {} } }], engine()).graph;
    const { graph, changes } = applySteps(withMid, [{ op: 'remove', id: 'mid' }], engine());
    expect(graph.nodes.some((n) => n.id === 'mid')).toBe(false);
    expect(graph.edges.some((e) => e.source === 'a' && e.target === 'b')).toBe(true);
    expect(engine().validate(graph)).toEqual([]);
    expect(changes.join()).toContain('删除');
  });

  it('an unknown step id throws a readable error for update and remove and add-after', () => {
    expect(() => applySteps(base(), [{ op: 'update', id: 'nope', config: {} }], engine())).toThrow('没有步骤「nope」');
    expect(() => applySteps(base(), [{ op: 'remove', id: 'nope' }], engine())).toThrow('没有步骤「nope」');
    expect(() => applySteps(base(), [{ op: 'add', after: 'nope', step: { id: 'z', type: 'text' } }], engine())).toThrow('没有步骤「nope」');
  });

  it('an unknown node type and removing the trigger are rejected', () => {
    expect(() => applySteps(base(), [{ op: 'add', after: 'a', step: { id: 'z', type: 'teleport' } }], engine())).toThrow('teleport');
    expect(() => applySteps(base(), [{ op: 'remove', id: 'trigger' }], engine())).toThrow('不能删除「开始」');
  });
});

/** Stub for ai.generate that answers the chat agent with a scripted proposal. */
function chatStub(build: (system: string) => { reply: string; proposals?: any[] }) {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    const out = build(req.system);
    return { text: out.reply, json: { reply: out.reply, proposals: out.proposals ?? [] }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 } as any;
  });
}

/** The system prompt lists flows as "- wN「name」"; find the ref for a flow by its name. */
const refFor = (system: string, name: string) => {
  const m = [...system.matchAll(/- (w\d+)「([^」]+)」/g)].find((x) => x[2] === name);
  if (!m) throw new Error(`no ref for ${name} in prompt`);
  return m[1];
};

describe('g. chat API', () => {
  let workflowId: string;
  const name = '聊天改造目标';
  beforeAll(async () => {
    const wf = await t.call('POST', '/api/workflows', {
      name,
      graph: {
        nodes: [N('trigger', 'trigger', {}, '开始'), N('research', 'research', { question: '调研一下', depth: 'quick', output: 'text' }, '联网研究'), N('out', 'inbox', { title: '结果', body: '{{research.report}}' }, '发到收件箱')],
        edges: [E('trigger', 'research'), E('research', 'out')],
      },
    });
    expect(wf.status).toBe(200);
    workflowId = wf.body.id;
  });

  it('a proposal from the assistant is stored pending, applying it changes the workflow', async () => {
    const stub = chatStub((system) => ({
      reply: '好的，我把调研加深，并每天 8 点运行。',
      proposals: [{ kind: 'update_workflow', title: '改为深入调研，每天 8 点运行', args: { workflow: refFor(system, name), schedule: '0 8 * * *', steps: [{ op: 'update', id: 'research', config: { depth: 'deep' } }] } }],
    }));
    const conv = await t.call('POST', '/api/chat/conversations', { context: { workflowId } });
    expect(conv.status).toBe(200);
    const sent = await t.call('POST', `/api/chat/conversations/${conv.body.id}/messages`, { content: '把调研做深一点，每天 8 点跑', context: { workflowId } });
    expect(sent.status).toBe(200);
    expect(sent.body.assistant.role).toBe('assistant');
    expect(sent.body.assistant.proposals).toHaveLength(1);
    expect(sent.body.assistant.proposals[0]).toMatchObject({ kind: 'update_workflow', status: 'pending' });
    expect(sent.body.assistant.proposals[0].changes.length).toBeGreaterThan(0);
    expect(stub).toHaveBeenCalled();

    const messageId = sent.body.assistant.id;
    const applied = await t.call('POST', `/api/chat/messages/${messageId}/proposals/0/apply`);
    expect(applied.status).toBe(200);
    expect(applied.body.proposals[0]).toMatchObject({ status: 'applied' });

    const wf = (await t.call('GET', `/api/workflows/${workflowId}`)).body;
    expect(wf.graph.nodes.find((n: any) => n.id === 'research').config.depth).toBe('deep');
    expect(wf.trigger).toEqual({ type: 'schedule', cron: '0 8 * * *' });

    const again = await t.call('POST', `/api/chat/messages/${messageId}/proposals/0/apply`);
    expect(again.status).toBe(200);
    expect(again.body.proposals[0]).toEqual(applied.body.proposals[0]);
    expect((await t.call('GET', `/api/workflows/${workflowId}`)).body).toEqual(wf);
  });

  it('discard marks the proposal discarded and leaves the workflow alone; applying it afterwards is 409', async () => {
    chatStub((system) => ({
      reply: '这是另一个改动',
      proposals: [{ kind: 'update_workflow', title: '改名', args: { workflow: refFor(system, name), name: '不应该生效', steps: [] } }],
    }));
    const conv = await t.call('POST', '/api/chat/conversations', {});
    const sent = await t.call('POST', `/api/chat/conversations/${conv.body.id}/messages`, { content: '改个名字', context: { workflowId } });
    const messageId = sent.body.assistant.id;
    const discarded = await t.call('POST', `/api/chat/messages/${messageId}/proposals/0/discard`);
    expect(discarded.body.proposals[0].status).toBe('discarded');
    const apply = await t.call('POST', `/api/chat/messages/${messageId}/proposals/0/apply`);
    expect(apply.status).toBe(409);
    const wf = (await t.call('GET', `/api/workflows/${workflowId}`)).body;
    expect(wf.name).toBe(name);
  });

  it('a proposal that refers to an unknown ref is dropped, and the warning is appended to the reply', async () => {
    const stub = chatStub(() => ({
      reply: '我帮你改好了',
      proposals: [{ kind: 'update_workflow', title: '改一个不存在的流程', args: { workflow: 'w999', steps: [] } }],
    }));
    const conv = await t.call('POST', '/api/chat/conversations', {});
    const sent = await t.call('POST', `/api/chat/conversations/${conv.body.id}/messages`, { content: '改那个', context: {} });
    expect(sent.status).toBe(200);
    expect(sent.body.assistant.proposals).toEqual([]);
    expect(sent.body.assistant.content).toContain('⚠️');
    expect(sent.body.assistant.content).toContain('找不到流程「w999」');
    // The assistant is re-asked a few times before giving up.
    expect(stub.mock.calls.length).toBeGreaterThanOrEqual(2);
    const stored = await t.call('GET', `/api/chat/conversations/${conv.body.id}`);
    expect(stored.body.messages.at(-1).proposals).toEqual([]);
  });
});
