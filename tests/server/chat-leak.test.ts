import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { recoverLeakedFields } from '../../apps/server/src/chat/agent.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Leaked tool-call markup: the model writes '</reply>' and '<parameter name="X">' sections into the reply text
// instead of the structured fields. The reply is cut at the markup and parseable sections move to their fields.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

describe('recoverLeakedFields', () => {
  it('moves a leaked proposals section into an empty proposals field and cuts the reply', () => {
    const json = {
      reply: '我提议新增一条，确认后生效。</reply>\n<parameter name="proposals">[{"kind":"log_health","title":"t","args":{"kind":"sleep","data":{"hours":6.5}}}]',
      proposals: [],
    };
    const out = recoverLeakedFields(json) as any;
    expect(out.reply).toBe('我提议新增一条，确认后生效。');
    expect(out.proposals).toHaveLength(1);
    expect(out.proposals[0].kind).toBe('log_health');
  });

  it('does not overwrite a non-empty proposals field, but still cuts the reply', () => {
    const existing = [{ kind: 'log_money', title: '已有', args: {} }];
    const json = {
      reply: '好的。</reply>\n<parameter name="proposals">[{"kind":"log_health","title":"t","args":{}}]',
      proposals: existing,
    };
    const out = recoverLeakedFields(json) as any;
    expect(out.proposals).toEqual(existing);
    expect(out.reply).toBe('好的。');
  });

  it('recovers two sections, including one closed with </parameter>', () => {
    const json = {
      reply: '记下了。</reply>\n<parameter name="proposals">[{"kind":"log_health","title":"t","args":{"kind":"sleep","data":{"hours":6.5}}}]</parameter>\n<parameter name="memory">["用户睡眠偏少"]</parameter>',
      proposals: [],
      memory: [],
    };
    const out = recoverLeakedFields(json) as any;
    expect(out.reply).toBe('记下了。');
    expect(out.proposals).toHaveLength(1);
    expect(out.proposals[0].kind).toBe('log_health');
    expect(out.memory).toEqual(['用户睡眠偏少']);
  });

  it('leaves the field as it was when the section content does not parse, and still cuts the reply', () => {
    const json = {
      reply: '我提议新增一条。</reply>\n<parameter name="proposals">[{"kind":"log_health", 坏掉了',
      proposals: [],
    };
    const out = recoverLeakedFields(json) as any;
    expect(out.proposals).toEqual([]);
    expect(out.reply).toBe('我提议新增一条。');
  });

  it('returns a reply without markup with the same content', () => {
    const json = { reply: '最近 30 天你花了 1883 元。', proposals: [], lookups: [] };
    const out = recoverLeakedFields(json);
    expect(out).toEqual(json);
  });

  it('returns null and strings unchanged', () => {
    expect(recoverLeakedFields(null)).toBeNull();
    expect(recoverLeakedFields('记一下。</reply>')).toBe('记一下。</reply>');
  });
});

describe('recoverLeakedFields in the chat flow', () => {
  it('saves the cut reply and the recovered proposal', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValueOnce(answer({
      reply: '记一下。</reply>\n<parameter name="proposals">[{"kind":"log_health","title":"记录睡眠","args":{"kind":"sleep","data":{"hours":6.5,"quality":3}}}]',
      proposals: [],
    }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '昨晚睡了 6.5 小时，质量一般。' })).body;

    expect(sent.assistant.content).toBe('记一下。');
    expect(sent.assistant.content).not.toContain('<parameter');

    const loaded = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    const saved = loaded.messages.find((m: any) => m.id === sent.assistant.id);
    expect(saved.content).toBe('记一下。');
    expect(saved.content).not.toContain('<parameter');
    const logs = (saved.proposals ?? []).filter((p: any) => p.kind === 'log_health');
    expect(logs).toHaveLength(1);
  });
});
