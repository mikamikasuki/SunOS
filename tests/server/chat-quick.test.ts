import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { quickCommand, quickCommands } from '../../apps/server/src/chat/quick.js';
import { rows } from '../../apps/server/src/db.js';
import { today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Slash commands are parsed without a model. The model is a fake: ai.generate is stubbed and must stay uncalled
// for a parsable command. Requests run against an isolated throwaway database.

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

/** Weekday offset to the next 周五 counted from the server's today(), today included. */
const daysToFriday = () => {
  const now = new Date(`${today()}T12:00:00Z`).getUTCDay();
  return (5 - now + 7) % 7;
};

describe('quickCommand parsing', () => {
  it('parses 记账 into a spend log_money proposal', async () => {
    const result = await quickCommand('/记账 35 午饭');
    expect(result).not.toBeNull();
    expect(result!.proposals).toHaveLength(1);
    expect(result!.proposals[0]).toMatchObject({ kind: 'log_money', status: 'pending' });
    expect(result!.proposals[0].args).toMatchObject({ direction: 'spend', amount: 35, category: '午饭' });
  });

  it('parses 存钱 as save and 定投 as invest', async () => {
    const save = await quickCommand('/存钱 2000');
    expect(save!.proposals[0].kind).toBe('log_money');
    expect(save!.proposals[0].args).toMatchObject({ direction: 'save', amount: 2000 });

    const invest = await quickCommand('/定投 500');
    expect(invest!.proposals[0].args).toMatchObject({ direction: 'invest', amount: 500 });
  });

  it('parses 待办 with a 明天 due date of one day', async () => {
    const result = await quickCommand('/待办 明天交周报');
    expect(result!.proposals[0].kind).toBe('add_tasks');
    expect(result!.proposals[0].args.items).toEqual([{ title: '交周报', dueInDays: 1 }]);
  });

  it('parses 待办 with a 3天后 due date', async () => {
    const result = await quickCommand('/待办 3天后体检');
    expect(result!.proposals[0].args.items).toEqual([{ title: '体检', dueInDays: 3 }]);
  });

  it('parses 待办 with 周五 as the next Friday, today included', async () => {
    const result = await quickCommand('/待办 周五 交房租');
    const items = result!.proposals[0].args.items;
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('交房租');
    expect(items[0].dueInDays).toBeGreaterThanOrEqual(0);
    expect(items[0].dueInDays).toBeLessThanOrEqual(6);
    expect(items[0].dueInDays).toBe(daysToFriday());
  });

  it('parses 待办 without a date as a task with no dueInDays', async () => {
    const result = await quickCommand('/待办 买菜');
    expect(result!.proposals[0].args.items).toHaveLength(1);
    expect(result!.proposals[0].args.items[0].title).toBe('买菜');
    expect(result!.proposals[0].args.items[0]).not.toHaveProperty('dueInDays');
  });

  it('parses 喝水 500 and 500ml as log_health water', async () => {
    const plain = await quickCommand('/喝水 500');
    expect(plain!.proposals[0]).toMatchObject({ kind: 'log_health' });
    expect(plain!.proposals[0].args).toMatchObject({ kind: 'water', data: { ml: 500 } });

    const ml = await quickCommand('/喝水 500ml');
    expect(ml!.proposals[0].args).toMatchObject({ kind: 'water', data: { ml: 500 } });
  });

  it('parses 运动 跑步 30 as a running workout', async () => {
    const result = await quickCommand('/运动 跑步 30');
    expect(result!.proposals[0].kind).toBe('log_health');
    expect(result!.proposals[0].args).toMatchObject({ kind: 'workout', data: { activity: 'running', minutes: 30 } });
  });

  it('parses 睡眠 7.5 4 as sleep with hours and quality', async () => {
    const result = await quickCommand('/睡眠 7.5 4');
    expect(result!.proposals[0].args).toMatchObject({ kind: 'sleep', data: { hours: 7.5, quality: 4 } });
  });

  it('accepts the fullwidth slash', async () => {
    const result = await quickCommand('／记账 20 咖啡');
    expect(result!.proposals[0].args).toMatchObject({ direction: 'spend', amount: 20, category: '咖啡' });
  });

  it('replies with a proposal sentence that starts with 我提议 and ends with 确认后生效。', async () => {
    const result = await quickCommand('/记账 35 午饭');
    expect(result!.reply.startsWith('我提议')).toBe(true);
    expect(result!.reply.endsWith('确认后生效。')).toBe(true);
  });

  it('returns null for plain text, unknown commands, bad numbers, out-of-range values and empty 待办', async () => {
    const cases = ['今天天气怎么样', '/天气', '/记账 abc', '/喝水 9000', '/睡眠 30', '/待办'];
    for (const content of cases) expect(await quickCommand(content), content).toBeNull();
  });

  // 结构分析 added 2026-11-14 (structure agent), so the menu has nine commands.
  it('lists nine commands with name, usage and example, every parsed command, 第一性原理 and 结构分析 among them', () => {
    expect(quickCommands).toHaveLength(9);
    expect(quickCommands.map((c) => c.name)).not.toContain('两条路');
    expect(quickCommands.map((c) => c.name)).toEqual(expect.arrayContaining(['记账', '存钱', '定投', '待办', '喝水', '运动', '睡眠', '第一性原理', '结构分析']));
    for (const command of quickCommands) {
      expect(command.name).toBeTruthy();
      expect(command.usage).toBeTruthy();
      expect(command.example).toBeTruthy();
    }
  });
});

describe('chat route with quick commands', () => {
  let t: TestApp;
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_quick' }); }, 120_000);
  afterEach(() => { vi.restoreAllMocks(); });
  afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

  it('GET /api/chat/commands returns eight commands', async () => {
    const res = await t.call('GET', '/api/chat/commands');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(9);
    for (const item of res.body.items) {
      expect(item).toHaveProperty('name');
      expect(item).toHaveProperty('usage');
      expect(item).toHaveProperty('example');
    }
  });

  it('answers a parsable command without calling the model and saves the proposal', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate');
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '/记账 35 午饭', execution: 'review' });
    expect(res.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
    expect(res.body.assistant.proposals).toHaveLength(1);
    expect(res.body.assistant.proposals[0]).toMatchObject({ kind: 'log_money', status: 'pending' });
    expect(res.body.assistant.proposals[0].args).toMatchObject({ direction: 'spend', amount: 35, category: '午饭' });
    expect(res.body.assistant.content.startsWith('我提议')).toBe(true);

    const loaded = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    const saved = loaded.messages.find((m: any) => m.id === res.body.assistant.id);
    expect(saved.proposals).toHaveLength(1);
  });

  it('applies the proposal and writes a journal money row of 35', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '/记账 35 午饭', execution: 'review' })).body;
    const messageId = sent.assistant.id;

    const applied = await t.call('POST', `/api/chat/messages/${messageId}/proposals/0/apply`, {});
    expect(applied.status).toBe(200);

    const money = await rows<{ amount: string; data: any }>(t.db, "SELECT data->>'amount' AS amount, data FROM journal_entries WHERE kind='money' AND (data->>'amount')::numeric = 35 AND data->>'source' = 'chat'");
    expect(money.length).toBeGreaterThanOrEqual(1);
    expect(Number(money[0].amount)).toBe(35);
    expect(money[0].data).toMatchObject({ direction: 'spend', category: '午饭' });
  });

  it('sends an unparsable 记账 command to the model', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(answer({ reply: '好的', proposals: [], lookups: [] }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '/记账 abc', execution: 'review' });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalled();
    expect(res.body.assistant.content).toBe('好的');
  });
});
