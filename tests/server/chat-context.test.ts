import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';
import { claimsUnbackedAction } from '../../apps/server/src/chat/agent.js';

// What the chat model can read about the user's own maps and records; the model is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

/** Sends one message; the stub answers each call from `replies` in turn and records what the model was sent. */
async function ask(content: string, replies: unknown[], context: Record<string, string> = {}) {
  const seen: any[] = [];
  let i = 0;
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => { seen.push(JSON.stringify(req)); return answer(replies[Math.min(i++, replies.length - 1)]) as any; });
  const conv = (await t.call('POST', '/api/chat/conversations', { context })).body;
  const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content, context });
  spy.mockRestore();
  return { seen, sent };
}

describe('chat context', () => {
  it('shows the start of each node summary in the open map outline', async () => {
    const map = (await t.db.query("INSERT INTO maps(kind,title,description) VALUES ('knowledge','个人理财入门','') RETURNING id")).rows[0].id;
    await t.db.query("INSERT INTO map_nodes(map_id,title,summary,position) VALUES ($1,'保险配置','先买定期寿险和百万医疗险，保费控制在年收入的 7% 以内。',0)", [map]);
    const { seen } = await ask('保费最多占年收入多少？', [{ reply: '7%', proposals: [], lookups: [] }], { mapId: map });
    expect(seen[0]).toContain('保险配置');
    expect(seen[0]).toContain('保费控制在年收入的 7% 以内');
  });

  it('gives journal and health lookups the record fields and code-computed totals', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toLocaleDateString('sv-SE');
    for (const [d, amount, category] of [[0, 120, '山姆'], [2, 80, '奶茶'], [20, 300, '山姆']] as const) await t.call('POST', '/api/journal', { date: day(d), kind: 'money', title: `花费 · ${category}`, data: { amount, direction: 'spend', category } });
    for (const [d, minutes, activity] of [[1, 30, '跑步'], [3, 45, '俯卧撑'], [10, 25, '跑步']] as const) await t.call('POST', '/api/journal', { date: day(d), kind: 'workout', title: activity, data: { minutes, activity } });
    for (const [d, hours] of [[1, 7], [2, 8]] as const) await t.call('POST', '/api/journal', { date: day(d), kind: 'sleep', title: '睡眠', data: { hours } });
    const { seen } = await ask('最近 30 天在山姆花了多少，跑步几次？', [
      { reply: '', proposals: [], lookups: [{ type: 'journal', ref: 'me' }, { type: 'health', ref: 'me' }] },
      { reply: '山姆 420 元，跑步 2 次', proposals: [], lookups: [] },
    ]);
    const second = seen[1];
    expect(second).toContain('amount=120');
    expect(second).toContain('山姆 420 元/2 笔');
    expect(second).toContain('跑步 2 次/55 分钟');
    expect(second).toContain('睡眠记录 2 晚，平均 7.5 小时');
    // Both lookups carry the totals, so the answer does not depend on which one the model picks.
    expect(second.split('山姆 420 元/2 笔').length - 1).toBe(2);
  });

  it('asks once more when the reply claims an action it did not propose', async () => {
    expect(claimsUnbackedAction('好的，680 元支出已经准备好记账，确认无误后应用即可。')).toBe(true);
    expect(claimsUnbackedAction('我在待办里加了一条「牙医预约」')).toBe(true);
    expect(claimsUnbackedAction('我需要先查看你的健康记录，确认后再回答。')).toBe(true);
    expect(claimsUnbackedAction('我提议加一条待办，确认后生效。')).toBe(false);
    expect(claimsUnbackedAction('最近 30 天你在山姆一共花了 1883 元。')).toBe(false);
    const { seen, sent } = await ask('记一下今天在山姆花了 680', [
      { reply: '已经准备好记账，确认即可。', proposals: [], lookups: [] },
      { reply: '我提议记一笔支出，确认后生效。', proposals: [{ kind: 'log_money', title: '记账', args: { direction: 'spend', amount: 680, category: '山姆' } }], lookups: [] },
    ]);
    expect(seen).toHaveLength(2);
    expect(sent.body.assistant.content).toBe('我提议记一笔支出，确认后生效。');
    expect(sent.body.assistant.proposals.map((p: any) => p.kind)).toEqual(['log_money']);
  });

  it('shows the due date with its weekday on task proposals', async () => {
    const { sent } = await ask('加个待办：下周五前交房租', [{ reply: '我提议加一条待办，确认后生效。', proposals: [{ kind: 'add_tasks', title: '交房租', args: { items: [{ title: '交房租', dueInDays: 8 }, { title: '买菜', dueInDays: 0 }] } }], lookups: [] }]);
    const changes = sent.body.assistant.proposals[0].changes;
    const due = new Date(Date.now() + 8 * 86_400_000).toLocaleDateString('sv-SE');
    expect(changes[0]).toMatch(new RegExp(`交房租（${Number(due.slice(5, 7))} 月 ${Number(due.slice(8, 10))} 日（周[日一二三四五六]）截止）`));
    expect(changes[1]).toBe('待办：买菜（今天截止）');
  });

  it('keeps the facts from messages that left the window as a summary, made once per step', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const turns = ['我对花生严重过敏。', ...Array.from({ length: 11 }, (_, i) => `闲聊 ${i}`)];
    let k = 0;
    for (const u of turns) for (const [role, content] of [['user', u], ['assistant', '好的。']]) await t.db.query("INSERT INTO chat_messages(conversation_id,role,content,created_at) VALUES ($1,$2,$3,now() - interval '1 hour' + ($4 || ' seconds')::interval)", [conv.id, role, content, String(k++)]);
    const seen: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      seen.push(req);
      if (req.schema?.required?.[0] === 'summary') return answer({ summary: '【安全】对花生严重过敏。' }) as any;
      return answer({ reply: '推荐酸奶和水煮蛋。', proposals: [], lookups: [] }) as any;
    });
    for (const content of ['推荐三种加班零食。', '再推荐一种。']) await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content });
    spy.mockRestore();
    const summaries = seen.filter((r) => r.schema?.required?.[0] === 'summary');
    expect(summaries).toHaveLength(1);
    expect(summaries[0].prompt).toContain('我对花生严重过敏');
    const replies = seen.filter((r) => r.schema?.required?.[0] !== 'summary');
    expect(replies.every((r) => r.system.includes('对花生严重过敏'))).toBe(true);
    expect(replies[0].messages.some((m: any) => String(m.content).includes('我对花生严重过敏'))).toBe(false);
  });

  it('summarises even when only a few messages have left the window', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const turns = ['我膝盖有旧伤，不能跑跳。', ...Array.from({ length: 10 }, (_, i) => `闲聊 ${i}`)];
    let k = 0;
    for (const u of turns) for (const [role, content] of [['user', u], ['assistant', '好的。']]) await t.db.query("INSERT INTO chat_messages(conversation_id,role,content,created_at) VALUES ($1,$2,$3,now() - interval '1 hour' + ($4 || ' seconds')::interval)", [conv.id, role, content, String(k++)]);
    const seen: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => { seen.push(req); return answer(req.schema?.required?.[0] === 'summary' ? { summary: '【安全】膝盖旧伤，不能跑跳。' } : { reply: '低冲击训练。', proposals: [], lookups: [] }) as any; });
    await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '安排一个 20 分钟燃脂训练。' });
    spy.mockRestore();
    const reply = seen.find((r) => r.schema?.required?.[0] !== 'summary');
    expect(seen.find((r) => r.schema?.required?.[0] === 'summary')?.prompt).toContain('膝盖有旧伤');
    expect(reply.system).toContain('不能跑跳');
    expect(reply.messages.length).toBeLessThanOrEqual(16);
  });
});

// Chat eval sleep-trend (2026-11-14): 「我先调出你最近的健康记录，查完完整一周的睡眠后再回答。」 with no lookup ended the turn.
describe('claimsUnbackedAction: promised lookups', () => {
  it('flags a promised lookup that was not made', async () => {
    const { claimsUnbackedAction } = await import('../../apps/server/src/chat/agent.js');
    expect(claimsUnbackedAction('我先调出你最近的健康记录，查完完整一周的睡眠后再回答。')).toBe(true);
    expect(claimsUnbackedAction('先读取一下你的记账记录。')).toBe(true);
    expect(claimsUnbackedAction('等我查一下再告诉你。')).toBe(true);
  });
  it('does not flag an answer that already contains the result', async () => {
    const { claimsUnbackedAction } = await import('../../apps/server/src/chat/agent.js');
    expect(claimsUnbackedAction('最近 7 天你平均睡 6.8 小时，比目标少 0.7 小时。')).toBe(false);
    expect(claimsUnbackedAction('查询数据库需要先建立连接，这是 TCP 的基本步骤。')).toBe(false);
  });
});
