import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { epley, gaitMet, goalReview, matchExercise, sessionFromEntry, sessionLoad, trainingSummary, type SessionRecord } from '../../apps/server/src/health/training.js';
import { BACKUP_TABLES } from '../../apps/server/src/routes/backup.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 训练记录、训练负荷、健身目标（计划、分析、待办）和对话里的 log_workout。模型全部打桩；数字由代码计算并在这里核对。

describe('training load (pure)', () => {
  it('volume load counts external weight plus the body-weight share, and Epley gives the 1RM', () => {
    const l = sessionLoad({ minutes: 60, rpe: 7, exercises: [
      { exerciseId: 'bench_press', sets: [{ reps: 8, weightKg: 60 }, { reps: 8, weightKg: 60 }, { reps: 6, weightKg: 65 }] },
      { exerciseId: 'pushup', sets: [{ reps: 20 }, { reps: 15 }] },
    ] }, 70);
    // Bench press has no body share: 8×60 + 8×60 + 6×65 = 1350. Push-up: 35 × 0.64 × 70 = 1568.
    expect(l.exercises[0].volumeKg).toBe(1350);
    expect(l.exercises[1].volumeKg).toBe(1568);
    expect(l.volumeKg).toBe(2918);
    expect(l.sets).toBe(5);
    expect(l.reps).toBe(57);
    // Session RPE × minutes (Foster).
    expect(l.load).toBe(420);
    expect(epley(60, 8)).toBe(76);
    expect(l.exercises[0].e1rm).toBe(78);
    expect(l.exercises[0].topSet).toEqual({ reps: 6, weightKg: 65 });
    // Chest: 3 (bench, primary) + 2 (push-up, primary) = 5; triceps: 1.5 (bench, secondary) + 2 = 3.5; shoulders 1.5 + 1 = 2.5.
    expect(l.muscleSets.chest).toBe(5);
    expect(l.muscleSets.triceps).toBe(3.5);
    expect(l.muscleSets.shoulders).toBe(2.5);
    expect(l.strength).toBe(true);
    expect(l.cardio).toBe(false);
  });

  it('running energy follows the ACSM equation for the pace, net of rest', () => {
    // 10 km/h: 166.7 m/min × 0.2 + 3.5 = 36.8 ml/kg/min = 10.5 MET.
    expect(gaitMet('run', 10)).toBe(10.5);
    const l = sessionLoad({ rpe: 6, exercises: [{ exerciseId: 'running', minutes: 30, distanceKm: 5 }] }, 70);
    expect(l.exercises[0].met).toBe(10.5);
    // (10.5 − 1) × 70 × 0.5 = 332.5
    expect(l.kcal).toBe(333);
    expect(l.vigorousMin).toBe(30);
    expect(l.distanceKm).toBe(5);
    expect(l.cardio).toBe(true);
  });

  it('stair floors without minutes estimate the time from 4 floors a minute; a stated session length rescales energy', () => {
    const stairs = sessionLoad({ exercises: [{ exerciseId: 'stair_climbing', floors: 40 }] }, 60);
    expect(stairs.minutes).toBe(10);
    expect(stairs.minutesEstimated).toBe(true);
    expect(stairs.floors).toBe(40);
    // (8 − 1) × 60 × 10/60 = 70
    expect(stairs.kcal).toBe(70);
    expect(stairs.load).toBeNull();
    // Three sets of squats estimate 7.5 minutes; a stated 15-minute session doubles that exercise's energy.
    const a = sessionLoad({ exercises: [{ exerciseId: 'bodyweight_squat', sets: [{ reps: 15 }, { reps: 15 }, { reps: 15 }] }] }, 60);
    const b = sessionLoad({ minutes: 15, exercises: [{ exerciseId: 'bodyweight_squat', sets: [{ reps: 15 }, { reps: 15 }, { reps: 15 }] }] }, 60);
    expect(a.minutes).toBe(7.5);
    expect(b.kcal).toBe(a.kcal * 2);
  });

  it('a weighted exercise without any weight is marked incomplete instead of counted as zero', () => {
    const l = sessionLoad({ exercises: [{ exerciseId: 'lat_pulldown', sets: [{ reps: 10 }, { reps: 10 }] }] }, 70);
    expect(l.volumeComplete).toBe(false);
    expect(l.exercises[0].volumeKg).toBe(0);
  });

  it('names match the catalogue, the longest alias first', () => {
    expect(matchExercise('哑铃卧推')?.id).toBe('incline_db_press');
    expect(matchExercise('卧推')?.id).toBe('bench_press');
    expect(matchExercise('爬楼')?.id).toBe('stair_climbing');
    expect(matchExercise('慢跑 5 公里')?.id).toBe('running');
    expect(matchExercise('冲浪')).toBeNull();
  });

  it('older single-activity records keep their stored energy and get an RPE estimated from intensity', () => {
    const s = sessionFromEntry({ id: 'x', date: '2026-11-01', title: '跑步 30 分钟', data: { activity: 'running', minutes: 30, intensity: 3, kcal: 300 } }, 70);
    expect(s.load.kcal).toBe(300);
    expect(s.load.rpe).toBe(5);
    expect(s.rpeEstimated).toBe(true);
    expect(s.load.load).toBe(150);
    expect(s.load.cardio).toBe(true);
    const strength = sessionFromEntry({ id: 'y', date: '2026-11-01', title: '力量训练 40 分钟', data: { activity: 'strength', minutes: 40, intensity: 4 } }, 70);
    expect(strength.load.strength).toBe(true);
  });

  const rec = (date: string, load: number): SessionRecord => ({ id: date, date, title: '', place: null, source: null, rpeEstimated: false,
    load: { ...sessionLoad({ minutes: load / 5, rpe: 5, exercises: [{ exerciseId: 'running', minutes: load / 5 }] }, 70) } });

  it('acute:chronic load needs 28 days of history; steady weeks give 1.0 and a doubled week is a spike', () => {
    const to = '2026-11-18';
    expect(trainingSummary([rec('2026-11-17', 300)], to).acwr.zone).toBe('insufficient');
    // Two sessions a week for four weeks, the first one 27 days ago (28 days of history).
    const steady = [0, 7, 14, 21].flatMap((w) => [rec(addDays(to, -w - 1), 300), rec(addDays(to, -w - 6), 300)]);
    const s = trainingSummary(steady, to);
    expect(s.historyDays).toBeGreaterThanOrEqual(28);
    expect(s.acwr.acute).toBe(600);
    expect(s.acwr.chronic).toBe(600);
    expect(s.acwr.ratio).toBe(1);
    expect(s.acwr.zone).toBe('steady');
    const spike = trainingSummary([...steady, rec(addDays(to, -2), 900)], to);
    // Acute 1500, chronic (1500 + 600 × 3) / 4 = 825 → 1.82.
    expect(spike.acwr.ratio).toBe(1.82);
    expect(spike.acwr.zone).toBe('spike');
  });

  it('monotony is the mean daily load over its spread, with rest days as 0', () => {
    const to = '2026-11-18';
    const every = Array.from({ length: 7 }, (_, i) => rec(addDays(to, -i), 300));
    // The same load every day has no spread: monotony is not defined.
    expect(trainingSummary(every, to).monotony.value).toBeNull();
    const six = every.slice(0, 6);
    const m = trainingSummary(six, to).monotony;
    // Daily loads 0,300×6: mean 257.1, sd 104.97 → 2.45.
    expect(m.value).toBe(2.45);
    expect(m.high).toBe(true);
    expect(m.strain).toBe(Math.round(1800 * 2.45));
  });

  it('the lean-muscle review checks sessions, sets per muscle, protein per kg and sleep debt', () => {
    const to = '2026-11-18';
    const session = (date: string): SessionRecord => ({ id: date, date, title: '', place: 'gym', source: null, rpeEstimated: false, load: sessionLoad({ minutes: 60, rpe: 7, exercises: [
      { exerciseId: 'bench_press', sets: Array(4).fill({ reps: 8, weightKg: 60 }) }, { exerciseId: 'seated_row', sets: Array(4).fill({ reps: 10, weightKg: 50 }) },
      { exerciseId: 'barbell_squat', sets: Array(4).fill({ reps: 6, weightKg: 80 }) }, { exerciseId: 'romanian_deadlift', sets: Array(4).fill({ reps: 8, weightKg: 60 }) },
      { exerciseId: 'overhead_press', sets: Array(4).fill({ reps: 8, weightKg: 30 }) },
    ] }, 70) });
    const summary = trainingSummary([session(addDays(to, -1)), session(addDays(to, -3)), session(addDays(to, -5))], to);
    const r = goalReview({ kind: 'lean_muscle', weightKg: 70, summary, protein: { average: 90, days: 5 }, sleep: { average: 6.4, nights: 7, debtHours: 7.7, target: 7.5 }, kcal: { average: null, days: 0, tdee: null }, weight: { state: 'steady', perWeek: 0.05 }, strain: false });
    const by = Object.fromEntries(r.checks.map((c) => [c.key, c]));
    expect(by.strength.state).toBe('met');
    expect(by.strength.value).toBe('3 次');
    // Over three sessions: chest and quads 12, back 12 + 6 (RDL secondary), hamstrings 12 + 6, glutes 24, shoulders 12 + 6.
    expect(by.sets.state).toBe('met');
    // 1.6 g/kg × 70 = 112 g; 90 g is 80 % → partial.
    expect(by.protein.target).toContain('112');
    expect(by.protein.state).toBe('partial');
    expect(by.sleep.state).toBe('missed');
    expect(by.weight.state).toBe('met');
    expect(r.score).not.toBeNull();
  });
});

let t: TestApp;
const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const PLAN = {
  summary: '一周三练，上下肢分开。',
  sessions: [
    { weekday: 1, title: '上肢', focus: '胸背肩', place: 'gym', minutes: 50, rpe: 7, why: '先练大肌群', exercises: [
      { exerciseId: 'bench_press', sets: 4, reps: 8, seconds: 0, minutes: 0, distanceKm: 0, restSec: 120, note: '最后两个吃力' },
      { exerciseId: 'not_a_real_move', sets: 3, reps: 10, seconds: 0, minutes: 0, distanceKm: 0, restSec: 60, note: '' },
      { exerciseId: 'seated_row', sets: 4, reps: 10, seconds: 0, minutes: 0, distanceKm: 0, restSec: 90, note: '' },
    ] },
    { weekday: 3, title: '下肢', focus: '腿臀', place: 'home', minutes: 40, rpe: 7, why: '', exercises: [{ exerciseId: 'goblet_squat', sets: 4, reps: 12, seconds: 0, minutes: 0, distanceKm: 0, restSec: 90, note: '' }] },
    { weekday: 5, title: '只有无效动作', focus: '', place: 'gym', minutes: 30, rpe: 5, why: '', exercises: [{ exerciseId: 'nope', sets: 3, reps: 10, seconds: 0, minutes: 0, distanceKm: 0, restSec: 60, note: '' }] },
  ],
  progression: '- 每周加 2.5 公斤', nutrition: ['每餐一掌心蛋白'], recovery: ['11 点前睡'], cautions: [],
};
const ANALYSIS = { headline: '训练够了，蛋白质差一点', summary: '总结', wins: ['三练都完成'], risks: ['蛋白质不足'], actions: [{ area: '营养', title: '早餐加两个鸡蛋', detail: '补 12 克蛋白', dueInDays: 1 }] };

beforeAll(async () => {
  t = await setupTestApp({ prefix: 'sunos_test_fitness' });
}, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const stubAi = (fn: (req: any) => unknown) => vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => reply(fn(req)) as any);

describe('workout API', () => {
  it('a structured workout is stored with computed load and counted in the day aggregates', async () => {
    await t.call('PUT', '/api/health/profile', { weightKg: 70, heightCm: 175, sex: 'male', birthYear: 1995 });
    const res = await t.call('POST', '/api/health/workouts', { place: 'gym', rpe: 7, minutes: 50, exercises: [
      { exerciseId: 'bench_press', sets: [{ reps: 8, weightKg: 60 }, { reps: 8, weightKg: 60 }] },
      { name: '爬楼梯', floors: 20, sets: [] },
    ] });
    expect(res.status).toBe(200);
    expect(res.body.load.volumeKg).toBe(960);
    expect(res.body.load.load).toBe(350);
    expect(res.body.bodyWeight).toEqual({ kg: 70, source: 'measurement' });
    expect(res.body.title).toBe('健身房 · 卧推、爬楼梯');
    const row = (await t.db.query('SELECT data FROM journal_entries WHERE id=$1', [res.body.id])).rows[0].data;
    expect(row.exercises[1].exerciseId).toBe('stair_climbing');
    expect(row.minutes).toBe(50);
    expect(row.activity).toBe('strength');
    expect(row.kcal).toBe(res.body.load.kcal);
    const dash = (await t.call('GET', '/api/health/dashboard?days=7')).body;
    expect(dash.today.exerciseMin).toBeGreaterThanOrEqual(50);
    const training = (await t.call('GET', '/api/health/training?days=28')).body;
    const s = training.sessions.find((x: any) => x.id === res.body.id);
    expect(s.editable).toBe(true);
    expect(s.load.volumeKg).toBe(960);
    expect(training.summary.week.sessions).toBeGreaterThanOrEqual(1);
    expect(training.summary.week.muscleSets.chest).toBeGreaterThanOrEqual(2);
  });

  it('preview computes without saving; edits recompute; bad input is rejected', async () => {
    const before = (await t.db.query("SELECT count(*)::int AS n FROM journal_entries WHERE kind='workout'")).rows[0].n;
    const p = await t.call('POST', '/api/health/workouts/preview', { exercises: [{ exerciseId: 'running', minutes: 30, distanceKm: 5 }], rpe: 6 });
    expect(p.status).toBe(200);
    expect(p.body.load.kcal).toBe(333);
    expect((await t.db.query("SELECT count(*)::int AS n FROM journal_entries WHERE kind='workout'")).rows[0].n).toBe(before);

    expect((await t.call('POST', '/api/health/workouts', { exercises: [] })).status).toBe(400);
    expect((await t.call('POST', '/api/health/workouts', { exercises: [{ exerciseId: 'made_up', sets: [{ reps: 5 }] }] })).status).toBe(400);
    expect((await t.call('POST', '/api/health/workouts', { date: addDays(today(), 2), exercises: [{ exerciseId: 'pushup', sets: [{ reps: 5 }] }] })).status).toBe(400);
    // Nothing to compute a duration from.
    expect((await t.call('POST', '/api/health/workouts', { exercises: [{ exerciseId: 'running', sets: [] }] })).status).toBe(400);

    // Estimated minutes (3 sets → 7.5) are stored unrounded, so the list shows the energy the form previewed (browser check, 2026-11-18).
    const est = (await t.call('POST', '/api/health/workouts', { rpe: 6, exercises: [{ exerciseId: 'bench_press', sets: [{ reps: 10, weightKg: 60 }, { reps: 10, weightKg: 60 }, { reps: 10, weightKg: 65 }] }] })).body;
    const listed = (await t.call('GET', '/api/health/training?days=7')).body.sessions.find((x: any) => x.id === est.id);
    expect(listed.load.minutes).toBe(7.5);
    expect(listed.load.kcal).toBe(est.load.kcal);
    expect(listed.load.load).toBe(45);

    const made = (await t.call('POST', '/api/health/workouts', { place: 'home', exercises: [{ exerciseId: 'pushup', sets: [{ reps: 10 }] }] })).body;
    const edit = await t.call('PUT', `/api/health/workouts/${made.id}`, { place: 'home', exercises: [{ exerciseId: 'pushup', sets: [{ reps: 10 }, { reps: 10 }] }] });
    expect(edit.status).toBe(200);
    expect(edit.body.load.reps).toBe(20);
    const stored = (await t.db.query('SELECT data FROM journal_entries WHERE id=$1', [made.id])).rows[0].data;
    expect(stored.exercises[0].sets).toHaveLength(2);
    expect((await t.call('PUT', '/api/health/workouts/00000000-0000-4000-8000-000000000000', { exercises: [{ exerciseId: 'pushup', sets: [{ reps: 1 }] }] })).status).toBe(404);
  });
});

describe('fitness goals', () => {
  let goalId = '';
  it('creating a goal returns it, and the list carries code checks', async () => {
    const res = await t.call('POST', '/api/health/fitness-goals', { kind: 'lean_muscle', title: '三个月练出薄肌', places: ['gym', 'home'], daysPerWeek: 3, minutesPerSession: 50 });
    expect(res.status).toBe(200);
    goalId = res.body.id;
    const list = (await t.call('GET', '/api/health/fitness-goals')).body.items;
    const g = list.find((x: any) => x.id === goalId);
    expect(g.kindLabel).toBe('薄肌');
    const keys = g.review.checks.map((c: any) => c.key);
    for (const k of ['strength', 'sets', 'active', 'protein', 'sleep', 'weight']) expect(keys).toContain(k);
    expect(g.review.checks.find((c: any) => c.key === 'protein').target).toContain('112');
    expect((await t.call('POST', '/api/health/fitness-goals', { kind: 'bulk' })).status).toBe(400);
  });

  it('the plan keeps only catalogue exercises, drops empty days, and computes targets by code', async () => {
    let prompt = '';
    const spy = stubAi((req) => { prompt = req.prompt; expect(req.schema.properties.sessions).toBeTruthy(); return PLAN; });
    const res = await t.call('POST', `/api/health/fitness-goals/${goalId}/plan`, {});
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(prompt).toContain('训练负荷（由代码计算');
    expect(prompt).toContain('蛋白质 112 克/天');
    const plan = res.body.plan;
    expect(plan.sessions).toHaveLength(2);
    expect(plan.sessions[0].exercises.map((x: any) => x.exerciseId)).toEqual(['bench_press', 'seated_row']);
    expect(plan.figures.proteinG).toBe(112);
    expect(plan.sessions[0].estimate.sets).toBe(8);
    // Planned week: chest 4, back 4, shoulders 2 … well below 10 for every major muscle.
    expect(plan.figures.week.shortMuscles).toContain('chest');
  });

  it('planned sessions become to-dos once; completing one logs the planned workout', async () => {
    const first = await t.call('POST', `/api/health/fitness-goals/${goalId}/tasks`, { mode: 'week' });
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(2);
    const again = await t.call('POST', `/api/health/fitness-goals/${goalId}/tasks`, { mode: 'week' });
    expect(again.body.created).toBe(0);
    expect(again.body.skipped).toHaveLength(2);
    const task = (await t.db.query('SELECT id, title, notes, due_date::text AS due FROM tasks WHERE id=$1', [first.body.ids[0]])).rows[0];
    expect(task.title).toBe('训练 · 上肢');
    expect(task.notes).toContain('卧推：4 组 × 8 次');
    expect(task.due >= today()).toBe(true);
    const done = await t.call('PATCH', `/api/tasks/${task.id}`, { status: 'done' });
    expect(done.status).toBe(200);
    const logged = (await t.db.query("SELECT title, data FROM journal_entries WHERE kind='workout' AND data->>'taskId'=$1", [task.id])).rows;
    expect(logged).toHaveLength(1);
    expect(logged[0].title).toBe('上肢（按计划）');
    expect(logged[0].data.source).toBe('plan');
    expect(logged[0].data.exercises.map((x: any) => x.exerciseId)).toEqual(['bench_press', 'seated_row']);
    expect(logged[0].data.load.sets).toBe(8);

    const repeat = await t.call('POST', `/api/health/fitness-goals/${goalId}/tasks`, { mode: 'repeat', sessions: [1] });
    // Session 1 already has an open to-do from the weekly batch.
    expect(repeat.body.created).toBe(0);
  });

  it('the analysis is stored with the checks it was written from', async () => {
    let prompt = '';
    const spy = stubAi((req) => { prompt = req.prompt; return ANALYSIS; });
    const res = await t.call('POST', `/api/health/fitness-goals/${goalId}/analysis`, {});
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(prompt).toContain('目标对照（代码计算');
    expect(prompt).toContain('身体信号');
    expect(prompt).toContain('最近 14 天每日记录');
    expect(res.body.analysis.headline).toBe(ANALYSIS.headline);
    expect(res.body.analysis.actions[0]).toMatchObject({ title: '早餐加两个鸡蛋', dueInDays: 1 });
    expect(res.body.analysis.checks.length).toBeGreaterThan(3);
  });

  it('a goal can be finished, edited and deleted; tasks without a plan are refused', async () => {
    const other = (await t.call('POST', '/api/health/fitness-goals', { kind: 'endurance' })).body;
    expect(other.title).toBe('耐力');
    expect((await t.call('POST', `/api/health/fitness-goals/${other.id}/tasks`, {})).status).toBe(409);
    expect((await t.call('PATCH', `/api/health/fitness-goals/${other.id}`, { status: 'done', daysPerWeek: 4 })).body).toMatchObject({ status: 'done', daysPerWeek: 4 });
    expect((await t.call('PATCH', `/api/health/fitness-goals/${other.id}`, { bogus: 1 })).status).toBe(400);
    expect((await t.call('DELETE', `/api/health/fitness-goals/${other.id}`)).status).toBe(200);
    expect((await t.call('DELETE', `/api/health/fitness-goals/${other.id}`)).status).toBe(404);
  });

  it('fitness_goals is in the backup tables', () => {
    expect(BACKUP_TABLES).toContain('fitness_goals');
  });
});

describe('chat: log_workout and the fitness lookup', () => {
  async function chat(steps: unknown[]) {
    const seen: any[] = [];
    let i = 0;
    const spy = stubAi((req) => { seen.push(req); return steps[Math.min(i++, steps.length - 1)]; });
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '今天练了', execution: 'review' });
      expect(sent.status).toBe(200);
      return { message: sent.body.assistant as any, seen };
    } finally { spy.mockRestore(); }
  }

  it('a described gym session is proposed with code-computed load and applied as a structured workout', async () => {
    const { message } = await chat([{ reply: '帮你记上。', lookups: [], proposals: [{ kind: 'log_workout', title: '记录训练', args: { place: 'gym', minutes: 40, rpe: 8, exercises: [
      { name: '深蹲', sets: [{ reps: 5, weightKg: 80 }, { reps: 5, weightKg: 80 }, { reps: 5, weightKg: 80 }] }, { name: '跑步', minutes: 10, distanceKm: 2 },
    ] } }] }]);
    const p = message.proposals.find((x: any) => x.kind === 'log_workout');
    expect(p.status).toBe('pending');
    const changes = p.changes.join('\n');
    // Squat: 15 reps × (80 + 0.7 × 70) = 15 × 129 = 1935 kg; load 8 × 40 = 320.
    expect(changes).toContain('杠铃深蹲 3 组共 15 次');
    expect(changes).toContain('容量 1935 kg');
    expect(changes).toContain('训练负荷 320');
    const applied = await t.call('POST', `/api/chat/messages/${message.id}/proposals/0/apply`);
    expect(applied.status).toBe(200);
    const row = (await t.db.query("SELECT data FROM journal_entries WHERE kind='workout' AND data->'exercises'->0->>'exerciseId'='barbell_squat' ORDER BY created_at DESC LIMIT 1")).rows[0];
    expect(row.data.load.volumeKg).toBe(1935);
    expect(row.data.place).toBe('gym');
  });

  it('a workout with nothing to measure is not offered', async () => {
    const { message } = await chat([{ reply: '好', lookups: [], proposals: [{ kind: 'log_workout', title: '记录', args: { exercises: [{ name: '跑步' }] } }] }]);
    expect((message.proposals ?? []).filter((x: any) => x.kind === 'log_workout')).toHaveLength(0);
  });

  it('the fitness lookup gives the computed load and the goal checks', async () => {
    const { seen } = await chat([{ reply: '', proposals: [], lookups: [{ type: 'fitness', ref: 'me' }] }, { reply: '这周练得不错。', proposals: [], lookups: [] }]);
    const text = JSON.stringify(seen[1]);
    expect(text).toContain('训练负荷（由代码计算');
    expect(text).toContain('健身目标「三个月练出薄肌」');
    expect(text).toContain('蛋白质');
  });
});
