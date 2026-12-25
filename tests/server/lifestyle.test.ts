import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'fake', effort: null }, durationMs: 1 });
const tasks = async (view: string) => (await t.call('GET', `/api/tasks?view=${view}`)).body;

describe('life kits', () => {
  it('lists every kit with defaults and validates configs', async () => {
    const r = (await t.call('GET', '/api/lifestyle')).body;
    expect(r.kits.map((k: any) => k.id)).toEqual(['boji', 'dashui', 'dajiao', 'sam', 'dingtou', 'ai', 'jianzhi']);
    expect(r.exercises.length).toBeGreaterThanOrEqual(8);
    const bad = await t.call('PUT', '/api/lifestyle/kits/dashui', { enabled: true, config: { goalMl: 50 } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toContain('每天喝多少');
  });

  it('Sam kit long notes patch contract', async () => {
    const items = Array.from({ length: 60 }, (_, index) => `${String(index).padStart(3, '0')}${'x'.repeat(180)}`);
    const put = await t.call('PUT', '/api/lifestyle/kits/sam', { enabled: true, config: { items } });
    expect(put.status).toBe(200);
    expect(put.body.tasks).toHaveLength(1);
    const task = put.body.tasks[0];
    expect(task.notes).toHaveLength(11_399);
    const patched = await t.call('PATCH', `/api/tasks/${task.id}`, { notes: task.notes });
    expect(patched.status).toBe(200);
    expect(patched.body.notes).toBe(task.notes);
  });

  it('薄肌: one habit per exercise; finishing one logs a workout, schedules the next and counts the streak', async () => {
    const res = await t.call('PUT', '/api/lifestyle/kits/boji', { enabled: true, config: { exercises: ['pushup', 'run'], weekdays: [0, 1, 2, 3, 4, 5, 6] } });
    expect(res.status).toBe(200);
    expect(res.body.tasks).toHaveLength(2);
    const push = res.body.tasks.find((x: any) => x.title.includes('俯卧撑'));
    expect(push).toMatchObject({ kind: 'habit', kit: 'boji', dueDate: today(), streak: 0 });
    await t.call('PATCH', `/api/tasks/${push.id}`, { status: 'done' });
    const habits = (await tasks('habits')).items.filter((x: any) => x.title.includes('俯卧撑'));
    expect(habits).toHaveLength(1);
    expect(habits[0].dueDate > today()).toBe(true);
    expect(habits[0].streak).toBe(1);
    expect(habits[0].seriesId).toBe(push.id);
    const workouts = (await t.call('GET', '/api/journal?kind=workout')).body.items;
    expect(workouts[0]).toMatchObject({ title: '俯卧撑 3 组 × 12 个', data: { activity: 'strength', minutes: 8, source: 'kit:boji' } });
  });

  it('switching a kit off removes its open tasks and keeps finished ones', async () => {
    await t.call('PUT', '/api/lifestyle/kits/boji', { enabled: false });
    expect((await tasks('habits')).items.filter((x: any) => x.kit === 'boji')).toHaveLength(0);
    expect((await tasks('done')).items.some((x: any) => x.kit === 'boji')).toBe(true);
  });

  it('a missed habit moves to its next day and loses its streak', async () => {
    const res = await t.call('PUT', '/api/lifestyle/kits/ai', { enabled: true });
    const id = res.body.tasks[0].id;
    await t.ctx.db.query("UPDATE tasks SET due_date = current_date - 3, meta = meta || '{\"streak\":5}' WHERE id=$1", [id]);
    const h = (await tasks('habits')).items.find((x: any) => x.id === id);
    expect(h.dueDate).toBe(today());
    expect(h.streak).toBe(0);
  });

  it('喝大水: glasses add up and reaching the goal ticks the habit', async () => {
    await t.call('PUT', '/api/lifestyle/kits/dashui', { enabled: true, config: { goalMl: 1000 } });
    // The response reports the water and the habit separately ({water, habit}), so a failed habit tick never makes the
    // client log the same water twice.
    expect((await t.call('POST', '/api/lifestyle/water', { ml: 500 })).body).toMatchObject({ water: { logged: true, today: 500, goal: 1000 }, habit: { status: 'not_due' } });
    expect((await t.call('POST', '/api/lifestyle/water', { ml: 500 })).body).toMatchObject({ water: { today: 1000 }, habit: { status: 'completed' } });
    expect((await t.call('GET', '/api/lifestyle')).body.water).toMatchObject({ today: 1000, goal: 1000, invalidRecords: 0 });
    const next = (await tasks('habits')).items.find((x: any) => x.kit === 'dashui');
    expect(next.dueDate > today()).toBe(true);
  });

  it('定投: finishing logs an investment, and money totals convert to iPhones and Teslas', async () => {
    const res = await t.call('PUT', '/api/lifestyle/kits/dingtou', { enabled: true, config: { amount: 8999, target: '沪深300', every: 'month' } });
    await t.call('PATCH', `/api/tasks/${res.body.tasks[0].id}`, { status: 'done' });
    await t.call('POST', '/api/journal', { kind: 'money', title: '奶茶', data: { direction: 'spend', amount: 36 } });
    const m = (await t.call('GET', '/api/lifestyle/money?days=30')).body;
    expect(m).toMatchObject({ invested: 8999, spent: 36 });
    expect(m.conversions.saved.find((c: any) => c.id === 'iphone').count).toBe(1);
    expect(m.conversions.spent.find((c: any) => c.id === 'milktea').count).toBe(2);
  });

  it('the overview reports each kit for today, the total invested and the nearest dates', async () => {
    const r = (await t.call('GET', '/api/lifestyle')).body;
    expect(r.today.dashui).toMatchObject({ total: 1, done: 1 });
    expect(r.today.dashui.next > today()).toBe(true);
    expect(r.today.ai.total).toBeGreaterThanOrEqual(1);
    expect(r.invested).toBe(8999);
    expect(Array.isArray(r.dates)).toBe(true);
  });

  it('anniversaries count days together and point at the next one', async () => {
    const bad = await t.call('POST', '/api/tasks', { title: '纪念日', kind: 'anniversary' });
    expect(bad.status).toBe(400);
    const r = (await t.call('POST', '/api/tasks', { title: '在一起', kind: 'anniversary', meta: { since: '2024-05-20' } })).body;
    expect(r.anniversary.together).toBeGreaterThan(800);
    expect(r.dueDate).toBe(r.anniversary.nextAnniversary);
    expect((await tasks('dates')).items.some((x: any) => x.id === r.id)).toBe(true);
    const d = (await t.call('GET', '/api/lifestyle')).body.dates.find((x: any) => x.id === r.id);
    expect(d.together).toBe(r.anniversary.together);
    expect(d.inDays).toBe(r.anniversary.inDays);
  });

  it('deadline extraction converts AoE to local time with code, not the model', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply({ deadlines: [{ title: '摘要截止', date: '2027-01-22', time: '23:59', zone: 'AoE', category: 'conference' }, { title: '坏日期', date: '下周' }] }) as any);
    const r = (await t.call('POST', '/api/lifestyle/deadlines/extract', { text: 'Abstract deadline: January 22, 2027 AoE. Full paper one week later.' })).body;
    expect(r.drafts).toHaveLength(1);
    expect(r.drafts[0].local).toMatchObject({ date: '2027-01-23', time: '19:59', zone: 'AoE', shifted: true, unresolved: false });
    spy.mockRestore();
  });

  it('deadline extraction returns every valid extracted item beyond twenty', async () => {
    const deadlines = Array.from({ length: 25 }, (_, index) => {
      const day = String(index + 1).padStart(2, '0');
      return { title: `截止事项 ${index + 1}`, date: `2027-01-${day}`, time: '12:00', zone: 'UTC' };
    });
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply({ deadlines }) as any);
    const r = (await t.call('POST', '/api/lifestyle/deadlines/extract', { text: 'A notice with twenty-five distinct deadline dates.' })).body;
    expect(r.drafts).toHaveLength(25);
    expect(r.drafts.map((draft: any) => [draft.title, draft.local.date])).toEqual(
      deadlines.map((deadline) => [deadline.title, deadline.date]),
    );
    spy.mockRestore();
  });

  it('黄毛视角 turns a stalled task into a first step due today', async () => {
    const task = (await t.call('POST', '/api/tasks', { title: '写论文引言' })).body;
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply({ firstStep: '列出引言要回答的三个问题', minutes: 10, noise: '先不管写得好不好', check: '三个问题能不能各用一句话回答' }) as any);
    const r = (await t.call('POST', `/api/tasks/${task.id}/huangmao`, {})).body;
    expect(r.step).toMatchObject({ title: '列出引言要回答的三个问题（10 分钟）', dueDate: today(), source: 'huangmao' });
    expect(r.step.notes).toContain('写论文引言');
    // The coach corrects by evidence after each step, and first asks whether the task is still worth doing (六律).
    expect(spy.mock.calls[0][0].system).toContain('按证据修正');
    expect(spy.mock.calls[0][0].system).toContain('值不值得');
    spy.mockRestore();
  });
});
