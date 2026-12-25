import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invokeProvider } from '../../apps/server/src/ai/providers.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// The real AiService.generate runs (so the central lens injection is exercised);
// only the provider call at the bottom of it is replaced, and it records the system prompt.
vi.mock('../../apps/server/src/ai/providers.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../apps/server/src/ai/providers.js')>();
  return { ...original, invokeProvider: vi.fn(async () => ({ text: '{}', json: { title: '测试', nodes: [], ok: true }, usage: { inputTokens: 3, outputTokens: 4, costUsd: 0 } })) };
});

const MARK = '【思维模式：孙学】';
let t: TestApp;

beforeAll(async () => {
  t = await setupTestApp();
  // A fake provider row, and it is the default model for every feature.
  await t.db.query("INSERT INTO providers(id,kind,name,location,base_url,models,enabled) VALUES ('fake','openai_compatible','假模型服务','local','http://127.0.0.1:9','[]',true)");
  await t.db.query("INSERT INTO settings(key,value) VALUES ('models', $1)", [JSON.stringify({ default: { providerId: 'fake', model: 'fake-model', effort: null }, features: {} })]);
}, 120_000);
afterAll(async () => { await t?.close(); });

beforeEach(() => { vi.mocked(invokeProvider).mockClear(); });

const systems = () => vi.mocked(invokeProvider).mock.calls.map((c) => (c[0] as any).system as string);
const lastSystem = () => systems().at(-1) ?? '';

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, name: id, position: pos, config });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

describe('h. thinking lens settings', () => {
  it('GET returns the default mode sunxue with principles and guardrails', async () => {
    const res = await t.call('GET', '/api/settings/thinking');
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('sunxue');
    expect(res.body.principles.length).toBeGreaterThanOrEqual(10);
    expect(res.body.guardrails.length).toBeGreaterThanOrEqual(3);
    expect(res.body.principles[0]).toHaveProperty('source');
  });

  it('PUT accepts sunxue and neutral and rejects other values', async () => {
    expect((await t.call('PUT', '/api/settings/thinking', { mode: 'neutral' })).status).toBe(200);
    expect((await t.call('GET', '/api/settings/thinking')).body.mode).toBe('neutral');
    const bad = await t.call('PUT', '/api/settings/thinking', { mode: 'extreme' });
    expect(bad.status).toBe(400);
    expect((await t.call('GET', '/api/settings/thinking')).body.mode).toBe('neutral');
    expect((await t.call('PUT', '/api/settings/thinking', { mode: 'sunxue' })).status).toBe(200);
  });
});

describe('h. lens injection inside AiService.generate', () => {
  it('feature maps in sunxue mode carries the 孙学 block in the system prompt', async () => {
    await t.call('PUT', '/api/settings/thinking', { mode: 'sunxue' });
    const res = await t.call('POST', '/api/maps/generate', { kind: 'mind', prompt: '学习烹饪的思维导图' });
    // The stub returns an empty draft, so the route answers 502 MODEL_EMPTY; the model call itself still happened.
    expect([200, 502]).toContain(res.status);
    const maps = systems().filter((s) => s.length > 0);
    expect(maps.length).toBeGreaterThan(0);
    expect(lastSystem()).toContain(MARK);
  });

  it('journal estimate-meal opts out with lens none, so no 孙学 block is sent', async () => {
    await t.call('PUT', '/api/settings/thinking', { mode: 'sunxue' });
    vi.mocked(invokeProvider).mockClear();
    // estimate-meal validates its answer against the nutrition schema, so this call needs an answer of that shape.
    vi.mocked(invokeProvider).mockResolvedValueOnce({ text: '{}', json: { items: [{ name: '牛肉面', kcal: 550 }], kcal: 550, proteinG: 25, carbsG: 80, fatG: 15, confidence: 'medium' }, usage: { inputTokens: 3, outputTokens: 4, costUsd: 0 } } as any);
    const res = await t.call('POST', '/api/journal/estimate-meal', { description: '一碗牛肉面' });
    expect(res.status).toBeLessThan(500);
    expect(vi.mocked(invokeProvider)).toHaveBeenCalled();
    expect(lastSystem()).not.toContain(MARK);
  });

  it('neutral mode never adds the 孙学 block, for any feature', async () => {
    await t.call('PUT', '/api/settings/thinking', { mode: 'neutral' });
    vi.mocked(invokeProvider).mockClear();
    await t.call('POST', '/api/maps/generate', { kind: 'mind', prompt: '学习摄影' });
    await t.call('POST', '/api/journal/estimate-meal', { description: '一个苹果' });
    expect(vi.mocked(invokeProvider)).toHaveBeenCalled();
    for (const s of systems()) expect(s).not.toContain(MARK);
    await t.call('PUT', '/api/settings/thinking', { mode: 'sunxue' });
  });

  it('a workflow llm node adds the lens by default and opts out with config lens none', async () => {
    await t.call('PUT', '/api/settings/thinking', { mode: 'sunxue' });
    const run = async (config: Record<string, unknown>) => {
      const wf = await t.call('POST', '/api/workflows', { name: 'lens probe', graph: { nodes: [N('trigger', 'trigger'), N('ask', 'llm', { prompt: '你好', output: 'text', ...config })], edges: [E('trigger', 'ask')] } });
      const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, {});
      expect((await waitForRun(t, started.body.runId)).status).toBe('succeeded');
    };
    vi.mocked(invokeProvider).mockClear();
    await run({});
    expect(lastSystem()).toContain(MARK);

    vi.mocked(invokeProvider).mockClear();
    await run({ lens: 'none' });
    expect(lastSystem()).not.toContain(MARK);
  });
});
