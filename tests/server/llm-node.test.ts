import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// No real model is ever called: ai.generate is replaced on the live AiService instance.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

describe('llm node with a stubbed model', () => {
  it('passes the rendered upstream text in the prompt and lands JSON output in data', async () => {
    const schema = { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] };
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue({
      text: '{"summary":"先写报告"}',
      json: { summary: '先写报告' },
      usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      model: { providerId: 'fake', model: 'fake-model', effort: null },
      durationMs: 1,
    } as any);

    await t.call('POST', '/api/tasks', { title: '写报告', dueDate: today() });
    await t.call('POST', '/api/tasks', { title: '整理发票', dueDate: addDays(today(), -2) });

    const wf = await t.call('POST', '/api/workflows', {
      name: 'llm probe',
      graph: {
        nodes: [
          N('trigger', 'trigger'),
          N('tasks', 'data', { source: 'tasks_due' }),
          N('plan', 'llm', {
            system: '你是助手',
            prompt: '日期 {{trigger.date}}\n待办：\n{{tasks.text}}',
            output: 'json',
            schema,
          }),
          N('send', 'inbox', { title: '计划', body: '{{plan.data.summary}}' }),
        ],
        edges: [E('trigger', 'tasks'), E('tasks', 'plan'), E('plan', 'send')],
      },
    });
    expect(wf.status).toBe(200);
    expect((await t.call('GET', `/api/workflows/${wf.body.id}`)).body.issues).toEqual([]);

    const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, {});
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');

    expect(spy).toHaveBeenCalledTimes(1);
    const request = spy.mock.calls[0][0] as any;
    expect(request.feature).toBe('workflows');
    expect(request.system).toBe('你是助手');
    expect(request.prompt).toContain(`日期 ${today()}`);
    expect(request.prompt).toContain('写报告');
    expect(request.prompt).toContain('整理发票');
    expect(request.prompt).not.toContain('{{');
    expect(request.schema).toEqual(schema);

    const plan = run.steps.find((s: any) => s.nodeId === 'plan');
    expect(plan.status).toBe('succeeded');
    expect(plan.output.data).toEqual({ summary: '先写报告' });
    expect(plan.output.text).toBe('{"summary":"先写报告"}');

    const send = run.steps.find((s: any) => s.nodeId === 'send');
    expect(send.status).toBe('succeeded');
    const inbox = (await t.call('GET', '/api/inbox')).body.items.find((i: any) => i.runId === started.body.runId);
    expect(inbox.body).toBe('先写报告');

    // Token usage flows from the node result into the run totals.
    expect(run.usage).toMatchObject({ inputTokens: 1, outputTokens: 1, costUsd: 0 });
  });

  it('text output does not send a schema and returns the model text', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue({
      text: 'plain answer', json: null, usage: { inputTokens: 2, outputTokens: 3, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1,
    } as any);
    const wf = await t.call('POST', '/api/workflows', {
      name: 'text probe',
      inputs: [{ key: 'q', label: '问题', type: 'text', required: true }],
      graph: {
        nodes: [N('trigger', 'trigger'), N('ask', 'llm', { prompt: '问：{{input.q}}', output: 'text' }), N('out', 'inbox', { title: 'A', body: '{{ask.text}}' })],
        edges: [E('trigger', 'ask'), E('ask', 'out')],
      },
    });
    const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input: { q: '为什么' } });
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');
    const request = spy.mock.calls.at(-1)![0] as any;
    expect(request.prompt).toBe('问：为什么');
    expect(request.schema).toBeUndefined();
    expect(run.steps.find((s: any) => s.nodeId === 'ask').output).toMatchObject({ text: 'plain answer' });
  });

  it('an empty rendered prompt fails the node with EMPTY_PROMPT and does not call the model', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate');
    const wf = await t.call('POST', '/api/workflows', {
      name: 'empty prompt',
      graph: { nodes: [N('trigger', 'trigger'), N('ask', 'llm', { prompt: '{{trigger.nothing}}' })], edges: [E('trigger', 'ask')] },
    });
    const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, {});
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('failed');
    expect(run.error).toContain('还没有告诉 AI 要做什么');
    expect(spy).not.toHaveBeenCalled();
  });
});
