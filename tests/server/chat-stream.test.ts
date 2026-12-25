import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lookupLabel } from '../../apps/server/src/chat/agent.js';
import { prepareDecision } from '../../apps/server/src/thinking/decision.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Streaming chat replies (SSE), the cancel endpoint and lookup labels. The model is a fake: ai.generate is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

/** Parses a text/event-stream body into { event, data } blocks; comment lines (heartbeats) are skipped. */
function parseSse(raw: string): { event: string; data: any }[] {
  return raw.split('\n\n').filter((block) => block.trim()).flatMap((block) => {
    const lines = block.split('\n');
    const event = lines.find((l) => l.startsWith('event: '))?.slice(7);
    const data = lines.find((l) => l.startsWith('data: '))?.slice(6);
    if (!event || data === undefined) return [];
    return [{ event, data: JSON.parse(data) }];
  });
}

describe('chat streaming', () => {
  it('streams user, stage, lookup and final events in order and saves the reply', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate')
      .mockResolvedValueOnce(answer({ reply: '', proposals: [], lookups: [{ type: 'tasks', ref: 'me' }] }) as any)
      .mockResolvedValueOnce(answer({ reply: '好的', proposals: [] }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/chat/conversations/${conv.id}/messages`,
      payload: { content: '我今天有什么待办？' },
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
      remoteAddress: '127.0.0.1',
    });
    spy.mockRestore();

    expect(String(res.headers['content-type'])).toMatch(/^text\/event-stream/);
    const events = parseSse(res.body);
    expect(events[0].event).toBe('user');
    expect(events[0].data.content).toBe('我今天有什么待办？');
    expect(events.some((e) => e.event === 'stage' && e.data.key === 'context')).toBe(true);
    expect(events.some((e) => e.event === 'stage' && e.data.key === 'answer')).toBe(true);
    expect(events.find((e) => e.event === 'lookup')?.data.label).toBe('查看待办');
    const last = events.at(-1)!;
    expect(last.event).toBe('final');
    expect(last.data.assistant.content).toBe('好的');
    expect(last.data.failed).toBe(false);

    const saved = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    expect(saved.messages).toHaveLength(2);
    expect(saved.messages[1].content).toBe('好的');
  });

  it('without the accept header the JSON body is unchanged', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(answer({ reply: '好的', proposals: [] }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '你好' });
    spy.mockRestore();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: expect.objectContaining({ role: 'user', content: '你好' }), assistant: expect.objectContaining({ role: 'assistant', content: '好的' }), failed: false });
  });

  it('cancel aborts the reply in progress and reports whether one was running', async () => {
    // The fake model waits until the signal fires, then rejects the way an aborted request does.
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation((req: any) => new Promise((_resolve, reject) => {
      req.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const pending = t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '写一个很长的回答' });
    await new Promise((r) => setTimeout(r, 200));

    const cancelled = await t.call('POST', `/api/chat/conversations/${conv.id}/cancel`);
    expect(cancelled.body).toEqual({ ok: true, cancelled: true });

    const res = await pending;
    spy.mockRestore();
    expect(res.body.failed).toBe(true);
    expect(res.body.assistant.content).toBe('已按你的要求停止回答。问题已保存，可以修改后重新发送。');

    const again = await t.call('POST', `/api/chat/conversations/${conv.id}/cancel`);
    expect(again.body).toEqual({ ok: true, cancelled: false });
  });

  it('a reply the AI itself fails on is saved as a failure, not as a user stop', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockRejectedValue(new Error('模型请求超时或已取消') as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '你好' });
    spy.mockRestore();

    expect(res.body.failed).toBe(true);
    expect(res.body.assistant.content.startsWith('这次没能完成：')).toBe(true);
    expect(res.body.assistant.content).not.toContain('已按你的要求停止回答');
  });
});

// Decision stages: the chat streams stage events with key 'decision' while the routing, reality check and analysis run.
const decisionReply = { reply: '先别急着转，先做一个小试验。', proposals: [], lookups: [] };
const evidence = [{ claim: '入门岗位', reality: '面向 0-2 年经验的数据岗位只占 3.2%', source: '某招聘平台研究报告', date: '2026-05', dataType: '大样本数据', stake: true }];
/** The decision-calculation stage that ends decision preparation (added 2026-11-14). */
const CALC_STAGE = '把方案放进同一张账里计算';
// 'verify' is the claim-by-claim check, 'calc' the decision-calculation input call and 'laws' the 六律 review (all added 2026-11-14).
const kindOf = (req: any) => req.schema?.properties?.points?.items?.properties?.basis ? 'opposing' : req.schema?.properties?.claims?.items?.properties?.verdict ? 'verify' : req.schema?.required?.includes('applicable') ? 'calc' : req.schema?.required?.includes('checks') ? 'laws' : req.schema?.required?.includes('situationKnown') ? 'route' : req.schema?.required?.includes('evidence') ? 'pulse' : req.schema?.required?.[0] === 'notes' ? 'analysis' : 'reply';
const decisionStages = (events: { event: string; data: any }[]) => events.filter((e) => e.event === 'stage' && e.data.key === 'decision').map((e) => e.data.label);

describe('decision stages in the chat stream', () => {
  it('streams the market decision stages in order, then the answer stage, then the final event', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const kind = kindOf(req);
      if (kind === 'route') return answer({ kind: 'market', situationKnown: false }) as any;
      if (kind === 'calc') return answer({ applicable: false, unit: '万元', tolerance: null, options: [] }) as any;
      if (kind === 'laws') return answer({ checks: [] }) as any;
      if (kind === 'verify') return answer({ claims: [] }) as any;
      if (kind === 'opposing') return answer({ points: [] }) as any;
      if (kind === 'pulse') return answer({ decisive: ['面向 0-2 年经验的岗位占比'], evidence, baseRate: { referenceClass: '未找到', rate: '未找到', source: '' } }) as any;
      if (kind === 'analysis') return answer({ notes: '分析' }) as any;
      return answer(decisionReply) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/chat/conversations/${conv.id}/messages`,
      payload: { content: '我要不要转行做数据分析？' },
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
      remoteAddress: '127.0.0.1',
    });
    spy.mockRestore();

    const events = parseSse(res.body);
    expect(decisionStages(events)).toEqual(['判断这是什么类型的决定', '联网核对最新数据和反面证据（通常要 1 分钟左右）', '核对完成，正在汇总证据', CALC_STAGE]);
    const answerAt = events.findIndex((e) => e.event === 'stage' && e.data.key === 'answer');
    const lastDecisionAt = events.map((e) => e.event === 'stage' && e.data.key === 'decision').lastIndexOf(true);
    expect(answerAt).toBeGreaterThan(lastDecisionAt);
    expect(lastDecisionAt).toBeGreaterThanOrEqual(0);
    expect(events.at(-1)!.event).toBe('final');
  });

  it('a personal decision shows the cost-and-benefit stage and no web check', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const kind = kindOf(req);
      if (kind === 'route') return answer({ kind: 'personal', situationKnown: true }) as any;
      if (kind === 'calc') return answer({ applicable: false, unit: '万元', tolerance: null, options: [] }) as any;
      if (kind === 'laws') return answer({ checks: [] }) as any;
      if (kind === 'verify') return answer({ claims: [] }) as any;
      if (kind === 'opposing') return answer({ points: [] }) as any;
      if (kind === 'analysis') return answer({ notes: '分析' }) as any;
      return answer(decisionReply) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/chat/conversations/${conv.id}/messages`,
      payload: { content: '要不要辞职去读全日制研究生？' },
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
      remoteAddress: '127.0.0.1',
    });
    spy.mockRestore();

    const labels = decisionStages(parseSse(res.body));
    expect(labels).toContain('分析利弊和代价');
    expect(labels.some((l) => l.includes('联网核对'))).toBe(false);
    expect(labels).toEqual(['判断这是什么类型的决定', '分析利弊和代价', CALC_STAGE]);
  });
});

describe('prepareDecision onStage', () => {
  // Unique questions keep the module-level reality-check cache from answering these calls.
  const fakeAi = (pulse: (req: any) => Promise<any>) => ({
    generate: vi.fn(async (req: any) => {
      const kind = kindOf(req);
      if (kind === 'route') return answer({ kind: 'market', situationKnown: true });
      if (kind === 'calc') return answer({ applicable: false, unit: '万元', tolerance: null, options: [] }) as any;
      if (kind === 'laws') return answer({ checks: [] }) as any;
      if (kind === 'verify') return answer({ claims: [] }) as any;
      if (kind === 'opposing') return answer({ points: [] }) as any;
      if (kind === 'pulse') return pulse(req);
      return answer({ notes: '分析' });
    }),
  }) as any;

  it('reports the web check, then the summary, for a market question', async () => {
    const ai = fakeAi(async () => answer({ decisive: ['岗位数'], evidence, baseRate: { referenceClass: '未找到', rate: '未找到', source: '' } }));
    const labels: string[] = [];
    const prep = await prepareDecision(ai, null, '单元测试：我要不要转行做产品经理？', '', undefined, (label) => labels.push(label));
    expect(labels).toEqual(['联网核对最新数据和反面证据（通常要 1 分钟左右）', '核对完成，正在汇总证据', CALC_STAGE]);
    expect(prep?.evidence).toHaveLength(1);
  });

  it('does not report the summary when the web check rejects', async () => {
    const ai = fakeAi(async () => { throw new Error('网络错误'); });
    const labels: string[] = [];
    const prep = await prepareDecision(ai, null, '单元测试：我要不要转行做运营？', '', undefined, (label) => labels.push(label));
    expect(labels).toEqual(['联网核对最新数据和反面证据（通常要 1 分钟左右）', CALC_STAGE]);
    expect(labels).not.toContain('核对完成，正在汇总证据');
    expect(prep?.evidenceNote).toContain('网络错误');
  });
});

describe('lookupLabel', () => {
  it('names an asset by its ticker', () => {
    expect(lookupLabel('invest_asset', 'AAPL')).toContain('AAPL');
  });

  it('falls back to a generic label for unknown types', () => {
    expect(lookupLabel('no_such_type', 'x')).toBe('查看相关信息');
  });

  it('never shows internal refs such as m1 or w2', () => {
    expect(lookupLabel('map_outline', 'm1')).not.toContain('m1');
    expect(lookupLabel('map_outline', 'm1')).toBe('查看地图大纲');
    expect(lookupLabel('workflow', 'w2')).not.toContain('w2');
  });
});
