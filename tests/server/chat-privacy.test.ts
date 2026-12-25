import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// What the chat model is shown about workflows; the model is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

const graph = { nodes: [
  { id: 'trigger', type: 'trigger', name: '开始', position: { x: 0, y: 0 }, config: {} },
  { id: 'h', type: 'http', name: '拉数据', position: { x: 0, y: 100 }, config: { url: 'https://api.example.com/x?api_key=SECRET-query', method: 'GET', headers: { Authorization: 'Bearer SECRET-header' } } },
], edges: [{ id: 'e1', source: 'trigger', target: 'h' }] };

describe('chat and workflow credentials', () => {
  it('hides header and query values from the model and keeps them when an edit sends the hidden values back', async () => {
    const w = (await t.call('POST', '/api/workflows', { name: '拉数据', description: '', icon: 'x', graph, trigger: { type: 'manual' } })).body;
    const seen: any[] = [];
    const proposals = [{ kind: 'update_workflow', title: '改名并调整网址', args: { workflow: 'w1', steps: [
      { op: 'update', id: 'h', name: '拉取数据', config: { url: 'https://api.example.com/x?api_key=%5BREDACTED%5D', headers: { Authorization: '[REDACTED]', 'X-Trace': '1' } } },
    ] } }];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => { seen.push(req); return answer({ reply: '好', proposals, lookups: [] }) as any; });
    const conv = (await t.call('POST', '/api/chat/conversations', { context: { workflowId: w.id } })).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '这个流程做什么？', context: { workflowId: w.id } })).body;
    spy.mockRestore();
    expect(JSON.stringify(seen)).not.toContain('SECRET-');
    expect(JSON.stringify(seen)).toContain('[REDACTED]');
    const proposal = sent.assistant.proposals[0];
    expect(proposal.status).toBe('pending');
    expect(JSON.stringify(proposal.changes)).not.toContain('网址');
    expect((await t.call('POST', `/api/chat/messages/${sent.assistant.id}/proposals/0/apply`)).status).toBe(200);
    const node = (await t.call('GET', `/api/workflows/${w.id}`)).body.graph.nodes.find((n: any) => n.id === 'h');
    expect(node.name).toBe('拉取数据');
    expect(node.config.url).toBe('https://api.example.com/x?api_key=SECRET-query');
    expect(node.config.headers).toEqual({ Authorization: 'Bearer SECRET-header', 'X-Trace': '1' });
  });
});
