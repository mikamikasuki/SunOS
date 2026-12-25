import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invokeProvider } from '../../apps/server/src/ai/providers.js';
import { repairLeakedFields } from '../../apps/server/src/ai/leaks.js';
import { setupTestApp, type TestApp } from './helpers.js';

// No real model is ever called: the provider call is replaced, while AiService.generate runs for real.
vi.mock('../../apps/server/src/ai/providers.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../apps/server/src/ai/providers.js')>();
  return { ...original, invokeProvider: vi.fn() };
});

const schema = {
  type: 'object',
  properties: { reply: { type: 'string' }, proposals: { type: 'array' }, summary: { type: 'string' } },
  required: ['reply', 'proposals'],
};

describe('repairLeakedFields', () => {
  it('cuts the leaked markup from the reply and fills the missing array field from the section', () => {
    const out = repairLeakedFields(
      { reply: '好。</reply>\n<parameter name="proposals">[{"kind":"x"}]', proposals: [] },
      schema,
    );
    expect(out).toEqual({ reply: '好。', proposals: [{ kind: 'x' }] });
  });

  it('ignores a section for a field the schema does not have, but still cuts the reply', () => {
    const out = repairLeakedFields(
      { reply: '好。</reply>\n<parameter name="extra">{"a":1}</parameter>', proposals: [] },
      schema,
    );
    expect(out).toEqual({ reply: '好。', proposals: [] });
  });

  it('never overwrites an existing non-empty field', () => {
    const out = repairLeakedFields(
      { reply: '好。</reply>\n<parameter name="proposals">[{"kind":"x"}]', proposals: [{ kind: 'keep' }] },
      schema,
    );
    expect(out).toEqual({ reply: '好。', proposals: [{ kind: 'keep' }] });
  });

  it('fills a string field as plain text when the section is not JSON', () => {
    const out = repairLeakedFields(
      { reply: '好。</reply>\n<parameter name="summary">一段总结</parameter>', summary: '' },
      schema,
    );
    expect(out).toEqual({ reply: '好。', summary: '一段总结' });
  });

  it('returns values unchanged when there are no markers', () => {
    const input = { reply: '好。', proposals: [{ kind: 'x' }], summary: null };
    expect(repairLeakedFields(input, schema)).toEqual(input);
  });

  it('returns arrays, null and strings as they are', () => {
    const arr = [1, 2];
    expect(repairLeakedFields(arr, schema)).toBe(arr);
    expect(repairLeakedFields(null, schema)).toBeNull();
    expect(repairLeakedFields('a</reply>', schema)).toBe('a</reply>');
  });

  it('fills any field name when no schema is given', () => {
    const out = repairLeakedFields({ reply: 'hi</reply>\n<parameter name="anything">{"k":2}</parameter>' });
    expect(out).toEqual({ reply: 'hi', anything: { k: 2 } });
  });
});

describe('AiService.generate applies the repair before schema validation', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await setupTestApp();
    await t.db.query("INSERT INTO providers(id,kind,name,location,base_url,models,enabled) VALUES ('fake','openai_compatible','假模型服务','local','http://127.0.0.1:9','[]',true)");
    await t.db.query("INSERT INTO settings(key,value) VALUES ('models', $1)", [JSON.stringify({ default: { providerId: 'fake', model: 'fake-model', effort: null }, features: {} })]);
  }, 120_000);
  afterAll(async () => { await t?.close(); });
  beforeEach(() => { vi.mocked(invokeProvider).mockReset(); });

  const answer = (json: unknown) => ({ text: '', json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 } } as any);

  it('returns the repaired fields when the leaked markup satisfies the schema', async () => {
    vi.mocked(invokeProvider).mockResolvedValueOnce(answer({
      reply: '好。</reply>\n<parameter name="proposals">[{"kind":"x"}]',
      proposals: [],
    }));
    const result = await t.ctx.ai.generate({ feature: 'ai_leaks_test', prompt: 'hi', schema });
    expect(result.json).toEqual({ reply: '好。', proposals: [{ kind: 'x' }] });
  });

  it('still rejects the answer when the leaked field is not recoverable', async () => {
    vi.mocked(invokeProvider).mockResolvedValueOnce(answer({ reply: '好。</reply>\n<parameter name="other">{}</parameter>', proposals: [] }));
    await expect(t.ctx.ai.generate({ feature: 'ai_leaks_test', prompt: 'hi', schema: { ...schema, properties: { reply: { type: 'string' }, proposals: { type: 'array' } } } }))
      .resolves.toMatchObject({ json: { reply: '好。', proposals: [] } });
    vi.mocked(invokeProvider).mockResolvedValueOnce(answer({ reply: '好。</reply>\n<parameter name="proposals">not json</parameter>', proposals: [] }));
    await expect(t.ctx.ai.generate({ feature: 'ai_leaks_test', prompt: 'hi', schema }))
      .rejects.toMatchObject({ code: 'MODEL_INVALID_JSON' });
  });
});

describe('fixStrayEnglish', () => {
  it('replaces everyday English words between Chinese characters', async () => {
    const { fixStrayEnglish } = await import('../../apps/server/src/ai/leaks.js');
    expect(fixStrayEnglish('身体的节律稳定下来，入睡自然变easy。')).toBe('身体的节律稳定下来，入睡自然变容易。');
    expect(fixStrayEnglish('这一步很important，也很simple')).toBe('这一步很重要，也很简单');
  });
  it('leaves technical terms, English sentences and words inside English untouched', async () => {
    const { fixStrayEnglish } = await import('../../apps/server/src/ai/leaks.js');
    expect(fixStrayEnglish('先学pandas和SQL，再用Python。')).toBe('先学pandas和SQL，再用Python。');
    expect(fixStrayEnglish('It is easy to start.')).toBe('It is easy to start.');
    expect(fixStrayEnglish('用 easy-mode 选项')).toBe('用 easy-mode 选项');
  });
});
