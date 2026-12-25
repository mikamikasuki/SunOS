import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { checkBlocks } from '../../apps/server/src/chat/agent.js';
import { today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Content blocks: numbers in a block must come from the model's context, lookups or the user's words. The model is a fake.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

describe('checkBlocks', () => {
  it('keeps bars whose values appear in the evidence', () => {
    const { blocks, dropped } = checkBlocks([{ type: 'bars', title: '本周支出', items: [{ label: '餐饮', value: 120 }, { label: '交通', value: 45 }] }], '餐饮 120 元、交通 45 元');
    expect(dropped).toEqual([]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: 'bars', title: '本周支出', items: [{ label: '餐饮', value: 120 }, { label: '交通', value: 45 }] });
  });

  it('drops a bars block with a value not in the evidence and reports its title', () => {
    const { blocks, dropped } = checkBlocks([{ type: 'bars', title: '花销', items: [{ label: '餐饮', value: 120 }, { label: '交通', value: 999 }] }], '餐饮 120 元、交通 45 元');
    expect(blocks).toEqual([]);
    expect(dropped).toEqual(['花销']);
  });

  it('accepts a comma-separated evidence number', () => {
    const { blocks, dropped } = checkBlocks([{ type: 'metrics', title: '近 30 天', items: [{ label: '支出', value: 1883 }] }], '最近 30 天你花了 1,883 元');
    expect(dropped).toEqual([]);
    expect(blocks).toHaveLength(1);
  });

  it('accepts a non-integer value within half a unit of an evidence number', () => {
    const { blocks, dropped } = checkBlocks([{ type: 'line', title: '汇率', items: [{ label: '周一', value: 6.55 }, { label: '数量', value: 2 }] }], '汇率 6.6，数量 2');
    expect(dropped).toEqual([]);
    expect(blocks).toHaveLength(1);
  });

  it('rejects a value one unit away from an evidence number', () => {
    const { blocks, dropped } = checkBlocks([{ type: 'line', title: '汇率', items: [{ label: '周一', value: 7 }, { label: '数量', value: 2 }] }], '汇率 6，数量 2');
    expect(blocks).toEqual([]);
    expect(dropped).toEqual(['汇率']);
  });

  it('keeps a table whose cell number is in the evidence, with comma formatting', () => {
    const table = { type: 'table', title: '房租', columns: ['项目', '金额'], rows: [['房租', '3,610 元']] };
    const kept = checkBlocks([table], '本月 3610 元');
    expect(kept.dropped).toEqual([]);
    expect(kept.blocks).toHaveLength(1);
    expect(kept.blocks[0]).toMatchObject({ type: 'table', rows: [['房租', '3,610 元']] });
  });

  it('drops a table whose cell number is not in the evidence', () => {
    const { blocks, dropped } = checkBlocks([{ type: 'table', title: '房租', columns: ['项目', '金额'], rows: [['房租', '3,610 元']] }], '本月 3000 元');
    expect(blocks).toEqual([]);
    expect(dropped).toEqual(['房租']);
  });

  it('keeps a checklist without numbers', () => {
    const { blocks, dropped } = checkBlocks([{ type: 'checklist', title: '这周要做', items: [{ label: '买菜' }, { label: '交房租' }] }], '');
    expect(dropped).toEqual([]);
    expect(blocks).toEqual([{ type: 'checklist', title: '这周要做', items: [{ label: '买菜' }, { label: '交房租' }] }]);
  });

  it('keeps only the first three valid blocks', () => {
    const list = Array.from({ length: 4 }, (_, i) => ({ type: 'checklist', title: `清单${i + 1}`, items: [{ label: '事项' }] }));
    const { blocks } = checkBlocks(list, '');
    expect(blocks.map((b) => b.title)).toEqual(['清单1', '清单2', '清单3']);
  });

  it('skips an invalid block type', () => {
    const { blocks, dropped } = checkBlocks([{ type: 'pie', title: '饼图', items: [{ label: 'a', value: 1 }, { label: 'b', value: 2 }] }, { type: 'checklist', title: '清单', items: [{ label: '事项' }] }], '1 2');
    expect(dropped).toEqual([]);
    expect(blocks.map((b) => b.type)).toEqual(['checklist']);
  });

  it('skips metrics with no numeric value', () => {
    const { blocks, dropped } = checkBlocks([{ type: 'metrics', title: '指标', items: [{ label: '甲' }, { label: '乙', value: '12' }] }], '12');
    expect(blocks).toEqual([]);
    expect(dropped).toEqual([]);
  });
});

describe('content blocks in chat', () => {
  let blocksConv: string;

  it('lets the model look up journal money, then saves only the block whose numbers came from that lookup', async () => {
    const day = today();
    await t.call('POST', '/api/journal', { date: day, kind: 'money', title: '餐饮', data: { amount: 120, direction: 'spend', category: '餐饮' } });
    await t.call('POST', '/api/journal', { date: day, kind: 'money', title: '交通', data: { amount: 45, direction: 'spend', category: '交通' } });

    const spy = vi.spyOn(t.ctx.ai, 'generate')
      .mockResolvedValueOnce(answer({ reply: '我先看看这周的记录。', proposals: [], lookups: [{ type: 'journal', ref: 'me' }] }) as any)
      .mockResolvedValueOnce(answer({ reply: '这周主要花在餐饮上。', proposals: [], lookups: [], blocks: [
        { type: 'bars', title: '本周支出', unit: '元', items: [{ label: '餐饮', value: 120 }, { label: '交通', value: 45 }] },
        { type: 'metrics', title: '总计', items: [{ label: '合计', value: 123456 }] },
      ] }) as any);

    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    blocksConv = conv.id;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '这周我花了多少钱？' })).body;

    const lookupMessages = spy.mock.calls[1][0].messages as { role: string; content: string }[];
    const lookupText = lookupMessages.filter((m) => m.role === 'user').at(-1)!.content;
    expect(lookupText).toContain('【系统提供的查询结果】');
    expect(lookupText).toContain('120');
    expect(lookupText).toContain('45');

    expect(sent.assistant.blocks).toHaveLength(1);
    expect(sent.assistant.blocks[0]).toMatchObject({ type: 'bars', title: '本周支出', unit: '元', items: [{ label: '餐饮', value: 120 }, { label: '交通', value: 45 }] });

    const loaded = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    const saved = loaded.messages.find((m: any) => m.id === sent.assistant.id);
    expect(saved.blocks).toHaveLength(1);
    expect(saved.blocks[0].type).toBe('bars');
  });

  it('shows the saved block to the model in the next turn as a history note', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValueOnce(answer({ reply: '好的，还有别的想看吗？', proposals: [], lookups: [] }) as any);
    await t.call('POST', `/api/chat/conversations/${blocksConv}/messages`, { content: '那上周呢？' });
    const messages = spy.mock.calls[0][0].messages as { role: string; content: string }[];
    expect(messages.map((m) => m.content).join('\n')).toContain('[附带了图表：');
  });

  it('does not accept a number that appeared only in the model\'s own earlier reply', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate')
      .mockResolvedValueOnce(answer({ reply: '记下了，这个数是 777。', proposals: [], lookups: [] }) as any)
      .mockResolvedValueOnce(answer({ reply: '两项对比如下。', proposals: [], lookups: [], blocks: [
        { type: 'bars', title: '对比', items: [{ label: '刚才的数', value: 777 }, { label: '另一项', value: 42 }] },
      ] }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '帮我记一个数，后面会用到。' });
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '用刚才那个数和 42 做个对比。' })).body;

    const secondMessages = spy.mock.calls[1][0].messages as { role: string; content: string }[];
    expect(secondMessages.some((m) => m.role === 'assistant' && m.content.includes('777'))).toBe(true);
    expect(secondMessages.filter((m) => m.role === 'user').map((m) => m.content).join('\n')).not.toContain('777');
    expect(sent.assistant.blocks ?? []).toEqual([]);
  });
});
