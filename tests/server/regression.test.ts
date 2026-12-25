import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { insertDraft, getMap } from '../../apps/server/src/maps/service.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// Regression coverage for the fixes in commit 54beb37. Isolated DB; the AI model is always stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });
const fakeAi = (text = 'ok') => ({ text, json: null, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 } as any);

async function runGraph(name: string, nodes: any[], edges: any[], input: Record<string, unknown> = {}) {
  const wf = await t.call('POST', '/api/workflows', { name, graph: { nodes, edges } });
  expect(wf.status).toBe(200);
  const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input });
  return waitForRun(t, started.body.runId);
}

describe('PATCH keeps omitted task fields', () => {
  it('PATCH {status:"done"} only changes status', async () => {
    const created = await t.call('POST', '/api/tasks', { title: '保留字段', notes: '重要备注', priority: 2, dueDate: '2026-12-01' });
    expect(created.status).toBe(200);
    const res = await t.call('PATCH', `/api/tasks/${created.body.id}`, { status: 'done' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'done', notes: '重要备注', priority: 2, dueDate: '2026-12-01' });
  });
});

describe('markdown import', () => {
  it('keeps checkbox status, due date (📅) and the indented summary line', async () => {
    const md = '# 导入测试\n- [ ] 写周报 📅 2026-12-01 #task\n  每周五提交给团队\n';
    const imported = await t.call('POST', '/api/maps/import', { kind: 'mind', markdown: md });
    expect(imported.status).toBe(200);
    const mapId = imported.body.map.id;
    const map = await t.call('GET', `/api/maps/${mapId}`);
    const node = map.body.nodes.find((n: any) => n.title === '写周报');
    expect(node).toBeTruthy();
    expect(node.dueDate).toBe('2026-12-01');
    expect(node.summary).toBe('每周五提交给团队');
  });
});

describe('tasks workflow node per-item due dates', () => {
  it('object items get distinct due dates; string items use the fallback', async () => {
    const run = await runGraph('regression tasks items', [
      N('trigger', 'trigger'),
      N('mk', 'tasks', { items: [{ title: 'REG-A', dueInDays: 1 }, { title: 'REG-B', dueInDays: 5 }, { title: 'REG-C', dueInDays: 9 }, 'REG-S'], dueInDays: 3 }),
    ], [E('trigger', 'mk')]);
    expect(run.status).toBe('succeeded');
    const list = await t.call('GET', '/api/tasks?view=open');
    const byTitle = (s: string) => list.body.items.find((i: any) => i.title === s);
    expect(byTitle('REG-A').dueDate).toBe(addDays(today(), 1));
    expect(byTitle('REG-B').dueDate).toBe(addDays(today(), 5));
    expect(byTitle('REG-C').dueDate).toBe(addDays(today(), 9));
    expect(byTitle('REG-S').dueDate).toBe(addDays(today(), 3));
    const dates = ['REG-A', 'REG-B', 'REG-C'].map((s) => byTitle(s).dueDate);
    expect(new Set(dates).size).toBe(3);
  });
});

describe('llm node with empty model', () => {
  it('config.model "" falls back to the default model (never "")', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(fakeAi('done'));
    const run = await runGraph('regression empty model', [
      N('trigger', 'trigger'),
      N('ask', 'llm', { prompt: '你好', model: '', output: 'text' }),
    ], [E('trigger', 'ask')]);
    expect(run.status).toBe('succeeded');
    const request = spy.mock.calls.at(-1)![0] as any;
    expect(request.model).not.toBe('');
    expect(request.model === null || (typeof request.model === 'object' && request.model !== null)).toBe(true);
    spy.mockRestore();
  });
});

describe('insertDraft dedupe', () => {
  it('a draft area whose title equals an existing child reuses it', async () => {
    const created = await t.call('POST', '/api/maps', { kind: 'mind', title: 'REG 去重地图' });
    const mapId = created.body.map.id;
    const rootId = created.body.nodes.find((n: any) => !n.parentId).id;
    await insertDraft(t.db, mapId, 'mind', rootId, [{ ref: 'a', parent: 'root', title: '学习编程' }]);
    await insertDraft(t.db, mapId, 'mind', rootId, [
      { ref: 'x', parent: 'root', title: '学习编程' },
      { ref: 'y', parent: 'x', title: '每天练习' },
    ]);
    const map = await getMap(t.db, mapId);
    const children = map.nodes.filter((n: any) => n.parentId === rootId);
    expect(children.filter((n: any) => n.title === '学习编程')).toHaveLength(1);
    const reused = children.find((n: any) => n.title === '学习编程');
    expect(map.nodes.filter((n: any) => n.parentId === reused.id).map((n: any) => n.title)).toContain('每天练习');
  });
});

describe('data node journal source', () => {
  it('days:1 returns only today entries', async () => {
    const todayTitle = 'REG今天记录';
    const yesterdayTitle = 'REG昨天记录';
    await t.call('POST', '/api/journal', { date: today(), kind: 'note', title: todayTitle, body: 'x' });
    await t.call('POST', '/api/journal', { date: addDays(today(), -1), kind: 'note', title: yesterdayTitle, body: 'y' });
    const run = await runGraph('regression journal', [
      N('trigger', 'trigger'),
      N('j', 'data', { source: 'journal', days: 1 }),
    ], [E('trigger', 'j')]);
    expect(run.status).toBe('succeeded');
    const text: string = run.steps.find((s: any) => s.nodeId === 'j').output.text;
    expect(text).toContain(todayTitle);
    expect(text).not.toContain(yesterdayTitle);
  });
});

describe('API errors', () => {
  it('unknown route returns JSON NOT_FOUND', async () => {
    const res = await t.call('GET', '/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });
});

describe('schedule workflow with invalid graph', () => {
  it('PUT enabled schedule with invalid graph returns 200, enabled:false, autoDisabled:true', async () => {
    const wf = await t.call('POST', '/api/workflows', { name: 'regression schedule', graph: { nodes: [N('trigger', 'trigger')], edges: [] } });
    const res = await t.call('PUT', `/api/workflows/${wf.body.id}`, {
      name: 'regression schedule',
      graph: { nodes: [N('trigger', 'trigger'), N('bad', 'nope')], edges: [E('trigger', 'bad')] },
      trigger: { type: 'schedule', cron: '0 9 * * *' },
      enabled: true,
    });
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
    expect(res.body.autoDisabled).toBe(true);
    expect(res.body.issues.length).toBeGreaterThan(0);
  });
});
