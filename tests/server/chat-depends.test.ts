import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Proposals in one reply that depend on a map created by an earlier proposal of the same reply (「@p0」).
// The model is a fake: ai.generate is stubbed, so no real model calls happen.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

/** Sends one message; every generate call returns the given reply. Returns the saved assistant message and the requests seen. */
async function converse(proposals: any[], options: { execution?: 'auto' | 'review' } = {}) {
  const seen: any[] = [];
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => { seen.push(req); return answer({ reply: '好', proposals, lookups: [] }) as any; });
  const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
  const body: Record<string, unknown> = { content: '帮我做这件事' };
  if (options.execution) body.execution = options.execution;
  const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, body)).body;
  spy.mockRestore();
  return { convId: conv.id as string, message: sent.assistant as any, seen };
}

const apply = (messageId: string, index: number) => t.call('POST', `/api/chat/messages/${messageId}/proposals/${index}/apply`);
const getMessage = async (messageId: string) => (await t.call('GET', `/api/chat/messages/${messageId}`)).body;

/** Marks a saved proposal as applied to a given href, the way applying a create_map would. */
async function markApplied(messageId: string, index: number, href: string) {
  const row = await t.db.query('SELECT proposals FROM chat_messages WHERE id=$1', [messageId]);
  const proposals = row.rows[0].proposals;
  proposals[index] = { ...proposals[index], status: 'applied', result: { message: '已新建地图', href } };
  await t.db.query('UPDATE chat_messages SET proposals=$2 WHERE id=$1', [messageId, JSON.stringify(proposals)]);
}

describe('proposals depending on a map created earlier in the same reply', () => {
  it('add_map_nodes with map "@p0" is stored with mapFrom 0 and mapId null, and the changes say the map is applied first', async () => {
    const { message } = await converse([
      { kind: 'create_map', title: '新建线性代数', args: { kind: 'knowledge', prompt: '线性代数入门' } },
      { kind: 'add_map_nodes', title: '加入矩阵', args: { map: '@p0', items: [{ title: '矩阵' }] } },
    ], { execution: 'review' });
    expect(message.proposals).toHaveLength(2);
    const dependent = message.proposals[1];
    expect(dependent.args.mapFrom).toBe(0);
    expect(dependent.args.mapId).toBeNull();
    expect(dependent.changes.join('\n')).toContain('先应用新建地图');
  });

  it('applying the dependent proposal before the create_map is applied returns 409 DEPENDS_ON_PROPOSAL', async () => {
    const { message } = await converse([
      { kind: 'create_map', title: '新建线性代数', args: { kind: 'knowledge', prompt: '线性代数入门' } },
      { kind: 'add_map_nodes', title: '加入矩阵', args: { map: '@p0', items: [{ title: '矩阵' }] } },
    ], { execution: 'review' });
    const res = await apply(message.id, 1);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DEPENDS_ON_PROPOSAL');
    const saved = await getMessage(message.id);
    expect(saved.proposals[1].status).toBe('pending');
  });

  it('after the create_map is applied (href /maps/<id>), the dependent proposal applies to that map', async () => {
    const created = (await t.call('POST', '/api/maps', { kind: 'mind', title: '线性代数' })).body;
    const { message } = await converse([
      { kind: 'create_map', title: '新建线性代数', args: { kind: 'knowledge', prompt: '线性代数入门' } },
      { kind: 'add_map_nodes', title: '加入矩阵', args: { map: '@p0', items: [{ title: '矩阵' }] } },
    ], { execution: 'review' });
    await markApplied(message.id, 0, `/maps/${created.map.id}`);

    const res = await apply(message.id, 1);
    expect(res.status).toBe(200);
    expect(res.body.proposals[1].status).toBe('applied');

    const map = (await t.call('GET', `/api/maps/${created.map.id}`)).body;
    expect(map.nodes.map((n: any) => n.title)).toContain('矩阵');
  });

  it('a proposal pointing at "@p3" (no such proposal) fails validation, the repair round is sent, and the second call mentions "@p3"', async () => {
    const seen: any[] = [];
    const bad = [{ kind: 'add_map_nodes', title: '加入节点', args: { map: '@p3', items: [{ title: '孤儿' }] } }];
    const spy = vi.spyOn(t.ctx.ai, 'generate')
      .mockImplementationOnce(async (req: any) => { seen.push(req); return answer({ reply: '好', proposals: bad, lookups: [] }) as any; })
      .mockImplementationOnce(async (req: any) => { seen.push(req); return answer({ reply: '好', proposals: [], lookups: [] }) as any; });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '加几个节点', execution: 'review' })).body;
    spy.mockRestore();

    expect(seen).toHaveLength(2);
    const lastOfSecond = seen[1].messages.at(-1);
    expect(lastOfSecond.role).toBe('user');
    expect(String(lastOfSecond.content)).toContain('@p3');
    expect(sent.assistant.proposals).toHaveLength(0);
  });

  it('create_scout with map "@p0" and template "frontier" (no focus needed) stays pending under auto execution, with mapFrom 0', async () => {
    const { message } = await converse([
      { kind: 'create_map', title: '新建线性代数', args: { kind: 'knowledge', prompt: '线性代数入门' } },
      { kind: 'create_scout', title: '派出前沿追踪', args: { map: '@p0', template: 'frontier', focus: null, mission: '' } },
    ]);
    expect(message.proposals).toHaveLength(2);
    const scout = message.proposals[1];
    expect(scout.kind).toBe('create_scout');
    expect(scout.status).toBe('pending');
    expect(scout.args.mapFrom).toBe(0);
    expect(scout.args.mapId).toBeNull();
  });
});

describe('add_map_nodes with children', () => {
  it('a branch with children is one proposal, its changes name the children, and applying nests them under the branch', async () => {
    const created = (await t.call('POST', '/api/maps', { kind: 'mind', title: '转行' })).body;
    const { message } = await converse([
      { kind: 'create_map', title: '新建转行', args: { kind: 'mind', prompt: '转行' } },
      { kind: 'add_map_nodes', title: '加 Python 分支', args: { map: '@p0', items: [{ title: 'Python 数据处理', children: [{ title: 'pandas' }, { title: '数据清洗', summary: '缺失值和异常值' }] }, { title: '面试' }] } },
    ], { execution: 'review' });
    const p = message.proposals[1];
    expect(p.changes.join('\n')).toContain('添加「Python 数据处理」，下面放「pandas」、「数据清洗」');
    expect(p.changes.join('\n')).toContain('添加「面试」');
    await markApplied(message.id, 0, `/maps/${created.map.id}`);

    const res = await apply(message.id, 1);
    expect(res.status).toBe(200);
    const map = (await t.call('GET', `/api/maps/${created.map.id}`)).body;
    const byTitle = new Map(map.nodes.map((n: any) => [n.title, n]));
    const branch: any = byTitle.get('Python 数据处理');
    expect(branch).toBeDefined();
    expect((byTitle.get('pandas') as any)?.parentId).toBe(branch.id);
    expect((byTitle.get('数据清洗') as any)?.parentId).toBe(branch.id);
    expect((byTitle.get('数据清洗') as any)?.summary).toBe('缺失值和异常值');
    expect((byTitle.get('面试') as any)?.parentId).toBe(branch.parentId);
  });
});
