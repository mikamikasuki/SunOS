import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Chat proposals for the life modules, money, dates, the brief and field research; the model is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

/** Sends one message with the given stubbed proposals and applies them all; returns the applied proposals. */
async function propose(proposals: any[], seen: any[] = []) {
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => { seen.push(req); return answer({ reply: '好', proposals, lookups: [] }) as any; });
  const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
  const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '帮我安排' })).body;
  spy.mockRestore();
  const out = [];
  for (let i = 0; i < sent.assistant.proposals.length; i++) out.push((await t.call('POST', `/api/chat/messages/${sent.assistant.id}/proposals/${i}/apply`)).body.proposals[i]);
  return { sent, applied: out };
}

describe('chat and the new features', () => {
  it('the prompt describes the features and the 孙学 method', async () => {
    const seen: any[] = [];
    await propose([], seen);
    expect(seen[0].system).toContain('孙学日报');
    expect(seen[0].system).toContain('set_kit');
    expect(seen[0].system).toContain('第一性原理');
    expect(seen[0].system).toContain('reality=true');
  });

  it('switches on 薄肌 with the configuration from the conversation', async () => {
    const { sent, applied } = await propose([{ kind: 'set_kit', title: '开启薄肌', args: { kit: 'boji', enabled: true, config: { exercises: ['pushup', 'run'], weekdays: [1, 4] } } }]);
    expect(sent.assistant.proposals[0].changes[0]).toContain('薄肌 · 俯卧撑');
    expect(applied[0].status).toBe('applied');
    const habits = (await t.call('GET', '/api/tasks?view=habits')).body.items.filter((x: any) => x.kit === 'boji');
    expect(habits.map((h: any) => h.repeat.weekdays)).toEqual([[1, 4], [1, 4]]);
  });

  it('rejects an unknown kit or a bad config before the user sees a card', async () => {
    const { sent } = await propose([{ kind: 'set_kit', title: 'x', args: { kit: 'nope', enabled: true } }, { kind: 'set_kit', title: 'y', args: { kit: 'dashui', enabled: true, config: { goalMl: 10 } } }]);
    expect(sent.assistant.proposals).toHaveLength(0);
  });

  it('logs money and adds a deadline converted from AoE, and an anniversary', async () => {
    const { applied } = await propose([
      { kind: 'log_money', title: '记账', args: { direction: 'spend', amount: 680, category: '山姆' } },
      { kind: 'add_date', title: '投稿截止', args: { kind: 'deadline', title: 'ICML 全文截止', date: '2027-01-29', time: '23:59', zone: 'AoE' } },
      { kind: 'add_date', title: '纪念日', args: { kind: 'anniversary', title: '在一起', date: '2024-05-20' } },
    ]);
    expect(applied.map((p: any) => p.status)).toEqual(['applied', 'applied', 'applied']);
    expect((await t.call('GET', '/api/lifestyle/money?days=30')).body.spent).toBe(680);
    const dates = (await t.call('GET', '/api/tasks?view=dates')).body.items;
    expect(dates.find((d: any) => d.title === 'ICML 全文截止').dueDate).toBe('2027-01-30');
    expect(dates.find((d: any) => d.title === '在一起').anniversary.together).toBeGreaterThan(800);
  });

  it('starts a brief and a life map with field research', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockRejectedValue(new Error('后台生成不在这个测试里'));
    const { applied } = await propose([{ kind: 'generate_brief', title: '日报', args: {} }, { kind: 'create_map', title: '规划', args: { kind: 'life', prompt: 'CS 毕业转什么方向', reality: true } }]);
    spy.mockRestore();
    expect(applied.map((p: any) => p.status)).toEqual(['applied', 'applied']);
    expect((await t.call('GET', '/api/brief/latest')).body.latest).toBeTruthy();
    const map = (await t.call('GET', '/api/maps')).body.items.find((m: any) => m.kind === 'life');
    expect(map.meta.realityRequested).toBe(true);
  });

  it('lookups return the latest brief and the life modules', async () => {
    await t.ctx.db.query("UPDATE daily_briefs SET status='done', theme='主线', items=$1", [JSON.stringify([{ kind: 'deep', headline: '一个 Agent 运行时', sourceLabel: 'GitHub', url: 'https://github.com/a/b', what: 'w', whatItIs: '运行时', howItWorks: '沙箱调度', sunTake: '基础设施增量', keyword: '运行时' }])]);
    const seen: any[] = [];
    let n = 0;
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      seen.push(req);
      return answer(n++ === 0 ? { reply: '', proposals: [], lookups: [{ type: 'brief', ref: 'latest' }, { type: 'lifestyle', ref: 'me' }] } : { reply: '好', proposals: [], lookups: [] }) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '最近有什么值得关注的？我坚持得怎么样？' });
    spy.mockRestore();
    const all = JSON.stringify(seen);
    expect(seen[0].system).toContain('最新一期孙学日报');
    expect(all).toContain('[项目与原理] 一个 Agent 运行时');
    expect(all).toContain('沙箱调度');
    expect(all).toContain('boji（开）');
    expect(all).toContain('花掉 680 元');
    expect(today()).toBeTruthy();
  });
});
