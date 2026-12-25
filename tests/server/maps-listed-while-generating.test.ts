import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// A map shows up in the map list from the moment generation starts, for every kind that the model generates, so
// leaving the page mid-generation never loses it. The model is stubbed and held until the test releases it.

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_listed' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

/** The model blocks until `release` is called, then answers with `answer(req)`. */
function holdModel(answer: (req: any) => unknown) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let started!: () => void;
  const firstCall = new Promise<void>((r) => { started = r; });
  vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => { started(); await gate; return wrap(answer(req)) as any; });
  return { release, firstCall };
}

const listed = async () => (await t.call('GET', '/api/maps')).body.items as any[];
const waitDone = async (id: string) => {
  for (let i = 0; i < 400; i++) {
    const m = (await t.call('GET', `/api/maps/${id}`)).body.map;
    if (m.meta.generation?.status !== 'running') return m;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('still running');
};

describe('maps are listed while they are being generated', () => {
  it('a mind map is listed as running with its prompt as the title before the model answers, then gets the drafted title', async () => {
    const { release, firstCall } = holdModel(() => ({ title: '摄影入门', description: '从构图开始', nodes: [{ ref: 'a', parent: 'root', kind: 'idea', title: '构图' }] }));
    const pending = t.call('POST', '/api/maps/generate', { kind: 'mind', prompt: '学习摄影的思维导图' });
    await firstCall;
    const during = (await listed()).find((m) => m.title === '学习摄影的思维导图');
    expect(during).toBeTruthy();
    expect(during.meta.generation).toMatchObject({ status: 'running', workerActive: true });
    release();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.body.map.title).toBe('摄影入门');
    expect(res.body.map.meta.generation.status).toBe('done');
    expect(res.body.nodes.map((n: any) => n.title)).toContain('构图');
    const after = (await listed()).find((m) => m.id === during.id);
    expect(after.title).toBe('摄影入门');
    expect(after.description).toBe('从构图开始');
  });

  it('an empty draft still answers 502 MODEL_EMPTY, and the map stays listed as failed instead of vanishing', async () => {
    const { release } = holdModel(() => ({ title: '', nodes: [] }));
    release();
    const res = await t.call('POST', '/api/maps/generate', { kind: 'mind', prompt: '一个空的导图' });
    expect(res.status).toBe(502);
    expect(res.body?.code ?? res.body?.error?.code).toBe('MODEL_EMPTY');
    const map = (await listed()).find((m) => m.title === '一个空的导图');
    expect(map.meta.generation.status).toBe('failed');
    expect(map.meta.generation.error).toContain('没有生成任何节点');
  });

  it('a title the user changes while the mind map is generating is kept', async () => {
    const { release, firstCall } = holdModel(() => ({ title: '模型起的名字', nodes: [{ ref: 'a', parent: 'root', kind: 'idea', title: '一点' }] }));
    const pending = t.call('POST', '/api/maps/generate', { kind: 'mind', prompt: '改名测试' });
    await firstCall;
    const id = (await listed()).find((m) => m.title === '改名测试').id;
    expect((await t.call('PATCH', `/api/maps/${id}`, { title: '我自己的名字' })).status).toBe(200);
    release();
    expect((await pending).body.map.title).toBe('我自己的名字');
  });

  it('knowledge and life maps are listed as running before the model answers', async () => {
    const { release, firstCall } = holdModel(() => ({}));
    const k = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '家庭预算怎么做', depth: 'standard' });
    const l = await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: '一年内存下三万', reality: false });
    expect(k.status).toBe(200);
    expect(l.status).toBe(200);
    await firstCall;
    const items = await listed();
    for (const id of [k.body.map.id, l.body.map.id]) expect(items.find((m) => m.id === id)?.meta.generation.status).toBe('running');
    release();
    await waitDone(k.body.map.id);
    await waitDone(l.body.map.id);
  });
});
