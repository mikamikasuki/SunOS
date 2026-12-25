import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { factReplacements, newFacts } from '../../apps/server/src/chat/agent.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Remember facts (「记住这些？」): the reply may propose up to three facts; the user keeps them through the memory route.
// The model is a fake: ai.generate is stubbed, so no real model call happens here.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const reply = (content: string, memory?: string[]) => answer({ reply: content, proposals: [], lookups: [], ...(memory ? { memory } : {}) });

async function savedFacts(): Promise<{ id: string; text: string }[]> {
  return (await t.call('GET', '/api/settings/memory')).body.facts;
}

describe('newFacts', () => {
  it('keeps a fact that the user actually said', async () => {
    expect(await newFacts(t.db, ['用户对花生过敏'], '我对花生过敏，推荐早餐')).toEqual(['用户对花生过敏']);
  });

  it('drops a guessed fact the user never mentioned', async () => {
    expect(await newFacts(t.db, ['用户对花生过敏'], '推荐早餐')).toEqual([]);
  });

  it('keeps at most three facts', async () => {
    const question = '我对花生过敏，住在成都，喜欢跑步，工作是设计师';
    const out = await newFacts(t.db, ['用户对花生过敏', '用户住在成都', '用户喜欢跑步', '用户是设计师'], question);
    expect(out).toEqual(['用户对花生过敏', '用户住在成都', '用户喜欢跑步']);
  });

  it('keeps a duplicate once', async () => {
    expect(await newFacts(t.db, ['用户对花生过敏', '用户 对花生过敏。', '对花生过敏'], '我对花生过敏')).toEqual(['用户对花生过敏']);
  });

  it('returns nothing for a supplementary answer to an ask card', async () => {
    expect(await newFacts(t.db, ['用户对花生过敏'], '【补充信息】我对花生过敏')).toEqual([]);
  });

  it('drops a fact that is already saved in settings memory', async () => {
    await t.db.query(
      "INSERT INTO settings(key,value) VALUES ('memory',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value",
      [JSON.stringify({ facts: [{ id: '00000000-0000-4000-8000-000000000001', text: '用户对花生过敏', at: new Date().toISOString(), source: 'chat' }] })],
    );
    expect(await newFacts(t.db, ['用户对花生过敏'], '我对花生过敏')).toEqual([]);
    await t.db.query("DELETE FROM settings WHERE key='memory'");
  });
});

describe('remember facts flow', () => {
  let conv: string;
  let flowAssistantId: string;
  let catAssistantId: string;
  let plainAssistantId: string;

  it('returns the proposed facts on the assistant message', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply('好的，记下了。', ['用户对花生过敏', '用户住在成都']) as any);
    conv = (await t.call('POST', '/api/chat/conversations', {})).body.id;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: '我对花生过敏，住在成都' })).body;
    flowAssistantId = sent.assistant.id;
    expect(sent.assistant.memory.facts).toEqual(['用户对花生过敏', '用户住在成都']);
    expect(sent.assistant.memory.saved).toBeUndefined();
    expect(await savedFacts()).toEqual([]);
  });

  it('saves the kept facts and marks the message with what was saved', async () => {
    const res = await t.call('POST', `/api/chat/messages/${flowAssistantId}/memory`, { facts: ['用户对花生过敏'] });
    expect(res.status).toBe(200);
    expect(res.body.memory.saved).toEqual(['用户对花生过敏']);

    const facts = await savedFacts();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ text: '用户对花生过敏', source: 'chat' });

    const loaded = (await t.call('GET', `/api/chat/conversations/${conv}`)).body;
    const message = loaded.messages.find((m: any) => m.id === flowAssistantId);
    expect(message.memory.saved).toEqual(['用户对花生过敏']);
  });

  it('returns the message unchanged when the same memory is posted again', async () => {
    const before = await savedFacts();
    const res = await t.call('POST', `/api/chat/messages/${flowAssistantId}/memory`, { facts: ['用户住在上海'] });
    expect(res.status).toBe(200);
    expect(res.body.memory.saved).toEqual(['用户对花生过敏']);
    expect(await savedFacts()).toEqual(before);
    expect(await savedFacts()).toHaveLength(1);
  });

  it('gives the next reply the kept facts in the system prompt', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockClear().mockResolvedValue(reply('可以避开花生类食物。') as any);
    await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: '早餐吃什么好' });
    const system = String(spy.mock.calls[0]![0].system);
    expect(system).toContain('用户确认过的事实');
    expect(system).toContain('花生');
  });

  it('dismisses a memory card with an empty list and adds nothing', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply('明白了，我养了一只猫。', ['用户养了一只猫']) as any);
    const sent = (await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: '我养了一只猫' })).body;
    catAssistantId = sent.assistant.id;
    expect(sent.assistant.memory.facts).toEqual(['用户养了一只猫']);

    const deleted = await t.call('DELETE', `/api/settings/memory/${(await savedFacts())[0]!.id}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.facts).toEqual([]);
    expect(await savedFacts()).toEqual([]);

    const res = await t.call('POST', `/api/chat/messages/${catAssistantId}/memory`, { facts: [] });
    expect(res.status).toBe(200);
    expect(res.body.memory.saved).toEqual([]);
    expect(await savedFacts()).toEqual([]);
  });

  it('answers 404 when the message has no memory to confirm', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply('你好。') as any);
    const sent = (await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: '你好' })).body;
    plainAssistantId = sent.assistant.id;
    expect(sent.assistant.memory).toBeUndefined();
    const res = await t.call('POST', `/api/chat/messages/${plainAssistantId}/memory`, { facts: ['用户对花生过敏'] });
    expect(res.status).toBe(404);
    expect(await savedFacts()).toEqual([]);
  });
});

describe('newFacts first-person statements', () => {
  it('turns 「我住在X」 into a fact about the user', async () => {
    expect(await newFacts(t.db, [], '我住在成都，周末有什么适合运动的地方？')).toEqual(['用户住在成都']);
  });

  it('turns 「我在X工作」 into a fact about the user', async () => {
    expect(await newFacts(t.db, [], '我在杭州工作，房租多少合适')).toEqual(['用户在杭州工作']);
  });

  it('does not treat 「我在想要不要换工作」 as a place', async () => {
    expect(await newFacts(t.db, [], '我在想要不要换工作')).toEqual([]);
  });

  it('does not treat 「我在家里怎么练」 as a fact', async () => {
    expect(await newFacts(t.db, [], '我在家里怎么练')).toEqual([]);
  });

  it('does not duplicate an allergy the model already listed', async () => {
    const out = await newFacts(t.db, ['用户对花生过敏'], '我对花生过敏，推荐早餐');
    expect(out).toHaveLength(1);
    expect(out).toEqual(['用户对花生过敏']);
  });

  it('adds nothing for a 【补充信息】 answer', async () => {
    expect(await newFacts(t.db, [], '【补充信息】城市=成都')).toEqual([]);
  });
});

describe('moving house replaces the saved place', () => {
  // Each test starts with an empty memory; the fake model replies are stubbed per test.
  beforeEach(async () => { await t.db.query("DELETE FROM settings WHERE key='memory'"); });

  async function saveFacts(conv: string, content: string, facts: string[], proposed: string[] = facts) {
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply('好的。', proposed) as any);
    const sent = (await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content })).body;
    const res = await t.call('POST', `/api/chat/messages/${sent.assistant.id}/memory`, { facts });
    expect(res.status).toBe(200);
    return sent.assistant.id as string;
  }

  it('offers to replace the saved place when the user moves', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body.id;
    await saveFacts(conv, '我住在成都', ['用户住在成都']);
    const oldId = (await savedFacts())[0]!.id;

    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply('祝你乔迁新居。', ['用户住在上海']) as any);
    const sent = (await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: '我搬到上海了' })).body;
    expect(sent.assistant.memory.facts).toContain('用户住在上海');
    expect(sent.assistant.memory.replaces['用户住在上海']).toMatchObject({ id: oldId, text: '用户住在成都' });
  });

  it('removes the offered old place when the user keeps the new one', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body.id;
    const oldId = (await (async () => { await saveFacts(conv, '我住在成都', ['用户住在成都']); return (await savedFacts())[0]!.id; })());

    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply('祝你乔迁新居。', ['用户住在上海']) as any);
    const sent = (await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: '我搬到上海了' })).body;

    const res = await t.call('POST', `/api/chat/messages/${sent.assistant.id}/memory`, { facts: ['用户住在上海'], replace: [oldId] });
    expect(res.status).toBe(200);
    const texts = (await savedFacts()).map((f) => f.text);
    expect(texts).toContain('用户住在上海');
    expect(texts).not.toContain('用户住在成都');
  });

  it('ignores a replace id that this message did not offer', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body.id;
    await saveFacts(conv, '我对花生过敏', ['用户对花生过敏']);
    const allergyId = (await savedFacts())[0]!.id;
    await saveFacts(conv, '我住在成都', ['用户住在成都']);

    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply('祝你乔迁新居。', ['用户住在上海']) as any);
    const sent = (await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: '我搬到上海了' })).body;

    const res = await t.call('POST', `/api/chat/messages/${sent.assistant.id}/memory`, { facts: ['用户住在上海'], replace: [allergyId] });
    expect(res.status).toBe(200);
    const texts = (await savedFacts()).map((f) => f.text);
    expect(texts).toContain('用户对花生过敏');
    expect(texts).toContain('用户住在成都');
    expect(texts).toContain('用户住在上海');
  });

  it('never offers a replacement for an allergy', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body.id;
    await saveFacts(conv, '我对花生过敏', ['用户对花生过敏']);

    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply('记下了。', ['用户对芒果过敏']) as any);
    const sent = (await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: '我对芒果过敏' })).body;
    expect(sent.assistant.memory.facts).toEqual(['用户对芒果过敏']);
    expect(sent.assistant.memory.replaces).toBeUndefined();
  });

  it('factReplacements maps a new work place to the saved one', async () => {
    await t.db.query(
      "INSERT INTO settings(key,value) VALUES ('memory',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value",
      [JSON.stringify({ facts: [{ id: '00000000-0000-4000-8000-000000000002', text: '用户在北京上班', at: new Date().toISOString(), source: 'chat' }] })],
    );
    expect(await factReplacements(t.db, ['用户在杭州工作'])).toEqual({
      '用户在杭州工作': { id: '00000000-0000-4000-8000-000000000002', text: '用户在北京上班' },
    });
    expect(await factReplacements(t.db, ['用户在北京上班'])).toEqual({});
    await t.db.query("DELETE FROM settings WHERE key='memory'");
  });
});
