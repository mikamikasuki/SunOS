import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// POST /api/tasks/:id/huangmao: the model's verdict decides whether a new first-step task is added. The model is
// stubbed with vi.spyOn; no real call is made.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_huangmao' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(async () => {
  vi.restoreAllMocks();
  await t.db.query('DELETE FROM tasks');
});

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

async function createTask(title: string, notes = '') {
  const res = await t.call('POST', '/api/tasks', { title, notes });
  expect(res.status).toBe(200);
  return res.body.id as string;
}
const countTasks = async () => (await t.db.query('SELECT count(*)::int AS n FROM tasks')).rows[0].n as number;

describe('POST /api/tasks/:id/huangmao', () => {
  it('drop verdict with no first step returns step null and adds no task', async () => {
    const id = await createTask('学习某个已经过时的工具');
    const before = await countTasks();
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(wrap({ verdict: 'drop', why: '目标已经变了', firstStep: '', minutes: 0, noise: '', check: '' }) as any);
    const res = await t.call('POST', `/api/tasks/${id}/huangmao`, {});
    expect(res.status).toBe(200);
    expect(res.body.step).toBeNull();
    expect(res.body.verdict).toBe('drop');
    expect(res.body.why).toBe('目标已经变了');
    expect(await countTasks()).toBe(before);
  });

  it('shrink verdict with a first step adds a task due today whose notes mention 缩小', async () => {
    const id = await createTask('写完整的年度报告');
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(wrap({ verdict: 'shrink', why: '整篇太大', firstStep: '列出报告的三个小标题', minutes: 10, noise: '别人的看法', check: '标题是否能讲清楚' }) as any);
    const res = await t.call('POST', `/api/tasks/${id}/huangmao`, {});
    expect(res.status).toBe(200);
    expect(res.body.step).not.toBeNull();
    expect(res.body.step.title).toBe('列出报告的三个小标题（10 分钟）');
    expect(res.body.step.dueDate).toBe(today());
    expect(res.body.step.notes).toContain('缩小');
    const row = (await t.db.query("SELECT meta FROM tasks WHERE source='huangmao'")).rows[0];
    expect(row.meta).toMatchObject({ parentTask: id, verdict: 'shrink' });
  });

  it('do verdict creates a task whose notes start with 来自「', async () => {
    const id = await createTask('整理照片');
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(wrap({ verdict: 'do', why: '值得', firstStep: '挑出十张要保留的照片', minutes: 15, noise: '', check: '' }) as any);
    const res = await t.call('POST', `/api/tasks/${id}/huangmao`, {});
    expect(res.status).toBe(200);
    expect(res.body.step.notes.startsWith('来自「整理照片」')).toBe(true);
    const row = (await t.db.query("SELECT meta FROM tasks WHERE source='huangmao'")).rows[0];
    expect(row.meta).toMatchObject({ verdict: 'do' });
  });

  it('a missing verdict is treated as do', async () => {
    const id = await createTask('读一本书');
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(wrap({ firstStep: '读第一章的前两页', minutes: 12, noise: '', check: '' }) as any);
    const res = await t.call('POST', `/api/tasks/${id}/huangmao`, {});
    expect(res.status).toBe(200);
    expect(res.body.verdict).toBe('do');
    const row = (await t.db.query("SELECT meta, notes FROM tasks WHERE source='huangmao'")).rows[0];
    expect(row.meta.verdict).toBe('do');
    expect(String(row.notes).startsWith('来自「读一本书」')).toBe(true);
  });

  it('sends the request as feature tasks with a system prompt about 值不值得', async () => {
    const id = await createTask('练琴');
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(wrap({ verdict: 'do', why: '', firstStep: '练十分钟音阶', minutes: 10, noise: '', check: '' }) as any);
    const res = await t.call('POST', `/api/tasks/${id}/huangmao`, {});
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    const opts = spy.mock.calls[0][0] as any;
    expect(opts.feature).toBe('tasks');
    expect(opts.system).toContain('值不值得');
  });
});
