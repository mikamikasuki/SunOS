import { createReadStream, createWriteStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { one, rows, tx, type Db, type Queryable } from '../db.js';
import { integerQuery, addDays, dateString, HttpError, modelRef, notFound, parse, today, uuid, type Route } from '../http.js';
import { appleZipStream, fileStream, importAppleXml, parseCsv, parseIngest, saveMetrics } from '../health/imports.js';
import { photoAnalysisCopy } from '../health/photo-copy.js';
import { activities, dayScore, metricInfo, targets, workoutKcal, type DayAggregate, type HealthProfile } from '../health/model.js';
import { cleanupDeletedAssets, cleanupRestoreAssetFiles, ensurePrivateAssetDirectory, lockAssetReferences, retireUnattachedDrafts } from '../assets.js';
import { HealthImportOwner, importLockKey, importOwnerProtocol } from '../health/import-owner.js';
import { aggregateWater } from '../health/water.js';
import { assetReferences, releaseAssets } from './journal.js';

const assetDir = () => resolve(process.env.OBJECT_STORE_DIR || '.local/assets');
const finiteSum = (values: number[]): number | null => {
  if (!values.length) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  return Number.isFinite(sum) ? sum : null;
};
const nonnegativeNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const positiveNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const validMood = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5;
const mean = (values: number[]): number | null => {
  if (!values.length) return null;
  const scale = values.reduce((max, value) => Math.max(max, value), 0);
  if (scale === 0) return 0;
  const result = Math.min(1, values.reduce((sum, value) => sum + value / scale / values.length, 0)) * scale;
  return Number.isFinite(result) && result !== 0 ? result : null;
};
const roundedMean = (values: (number | null)[]) => {
  const result = mean(values.filter((v): v is number => v !== null));
  if (result === null || result > Number.MAX_VALUE / 10) return result;
  const rounded = Math.round(result * 10) / 10;
  return rounded === 0 && result !== 0 ? result : rounded;
};

export async function getProfile(db: Queryable): Promise<HealthProfile> {
  const row = await one<{ value: HealthProfile }>(db, "SELECT value FROM settings WHERE key='health_profile'");
  return row?.value ?? {};
}

// Call under the health-profile transaction lock before a read-modify-write.
// A legacy JSON null, array, or scalar must not be spread into a new object.
export async function getWritableProfile(db: Queryable): Promise<HealthProfile> {
  const row = await one<{ value: unknown }>(db, "SELECT value FROM settings WHERE key='health_profile' FOR UPDATE");
  if (!row) return {};
  if (row.value === null || typeof row.value !== 'object' || Array.isArray(row.value)) {
    throw new HttpError(409, 'HEALTH_PROFILE_INVALID', '历史健康档案格式无法安全修改，原始内容仍然保留');
  }
  return row.value as HealthProfile;
}

/** Daily aggregates combining journal entries (meals, workouts, sleep, mood) with device metrics. */
export async function aggregateDays(db: Queryable, from: string, to: string): Promise<DayAggregate[]> {
  const journal = await rows<{ entry_date: string; kind: string; data: any }>(db, "SELECT entry_date, kind, data FROM journal_entries WHERE entry_date BETWEEN $1 AND $2 AND kind IN ('meal','workout','sleep','mood')", [from, to]);
  const metrics = await rows<{ metric: string; day: string; value: number; source: string; at: number }>(db, 'SELECT metric, day, value, source, extract(epoch FROM recorded_at)::float8 AS at FROM health_metrics WHERE day BETWEEN $1 AND $2', [from, to]);
  const days: DayAggregate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const j = journal.filter((e) => e.entry_date === d);
    const meals = j.filter((e) => e.kind === 'meal');
    const water = aggregateWater(metrics.filter((x) => x.day === d && x.metric === 'water_ml').map((x) => x.value));
    const m = (key: string) => {
      // A zero body weight is not a measurement. Keep it in the source data,
      // but do not let it override a valid measurement or drive goal progress.
      const list = metrics.filter((x) => x.day === d && x.metric === key && (key === 'weight_kg' ? positiveNumber(x.value) : nonnegativeNumber(x.value)));
      if (!list.length) return null;
      const agg = metricInfo[key].agg;
      // Several devices report the same activity; the largest per-source total approximates de-duplication.
      if (agg === 'sum') return list.reduce((max, x) => Math.max(max, x.value), 0);
      if (agg === 'last') return [...list].sort((a, b) => b.at - a.at)[0].value;
      return mean(list.map((x) => x.value));
    };
    const sleeps = j.filter((e) => e.kind === 'sleep');
    const sleepEntries = sleeps.filter((e) => nonnegativeNumber(e.data?.hours) && e.data.hours <= 24);
    const missingSleepHours = sleeps.length - sleepEntries.length;
    const sleepHours = finiteSum(sleepEntries.map((entry) => entry.data.hours));
    const valid = nonnegativeNumber;
    const workouts = j.filter((e) => e.kind === 'workout');
    const workoutMin = finiteSum(workouts.map((e) => e.data?.minutes).filter(valid));
    const missingWorkoutMinutes = workouts.filter((e) => !valid(e.data?.minutes)).length;
    const keys = ['kcal', 'proteinG', 'carbsG', 'fatG'] as const;
    const missingMealFields = Object.fromEntries(keys.map((k) => [k, meals.filter((e) => !valid(e.data?.[k])).length])) as DayAggregate['missingMealFields'];
    const round = (v: number | null, p = 1) => {
      if (v === null || !Number.isFinite(v)) return null;
      if (Math.abs(v) > Number.MAX_VALUE / p) return v;
      const rounded = Math.round(v * p) / p;
      return rounded === 0 && v !== 0 ? v : rounded;
    };
    const sum = (k: typeof keys[number]) => round(finiteSum(meals.map((e) => e.data?.[k]).filter(valid)));
    const deviceExercise = m('exercise_min');
    const exerciseMin = workoutMin === null && workouts.some((e) => valid(e.data?.minutes)) ? null : workoutMin === null ? deviceExercise : deviceExercise === null ? workoutMin : Math.max(workoutMin, deviceExercise);
    days.push({
      date: d, kcalIn: sum('kcal'), proteinG: sum('proteinG'), carbsG: sum('carbsG'), fatG: sum('fatG'), meals: meals.length, missingMealFields, missingWorkoutMinutes, missingSleepHours,
      steps: round(m('steps')), activeKcal: round(m('active_kcal')), exerciseMin: round(exerciseMin),
      exerciseRecorded: workouts.some((e) => valid(e.data?.minutes)) || m('exercise_min') !== null,
      sleepHours: sleepEntries.length ? round(sleepHours, 10) : round(m('sleep_hours'), 10), restingHr: round(m('resting_hr')), hrv: round(m('hrv')),
      weightKg: round(m('weight_kg'), 10), bodyFatPct: round(m('body_fat_pct'), 10), waterMl: round(water.total), invalidWaterRecords: water.invalid, mood: (() => { const value = j.find((e) => e.kind === 'mood' && validMood(e.data?.mood))?.data?.mood; return validMood(value) ? value : null; })(),
    });
  }
  return days;
}

export const HEALTH_PROFILE_GOAL_LIMIT = 50;

export const profileSchema = z.object({
  sex: z.enum(['male', 'female']).optional(), birthYear: z.number().int().min(1900).refine((year) => year <= new Date().getFullYear(), '出生年份不能晚于今年').optional(),
  heightCm: z.number().min(80).max(250).optional(), weightKg: z.number().min(20).max(400).optional(),
  activityLevel: z.enum(['sedentary', 'light', 'moderate', 'active', 'very_active']).optional(), goal: z.enum(['lose', 'maintain', 'gain']).optional(),
  targetWeightKg: z.number().min(20).max(400).optional(), conditions: z.string().max(2000).optional(), diet: z.string().max(1000).optional(),
  overrides: z.record(z.string(), z.number().nonnegative()).optional(),
  goals: z.array(z.object({
    id: z.string(), title: z.string().min(1).max(100), type: z.enum(['body', 'fitness', 'nutrition', 'sleep', 'habit']),
    metric: z.enum(['weight_kg', 'body_fat_pct', 'steps', 'sleep_hours', 'exercise_min_week', 'resting_hr']).optional(), target: z.number().nonnegative().nullable().optional(), start: z.number().nonnegative().nullable().optional(),
    deadline: z.string().optional(), plan: z.string().max(20000).optional(), createdAt: z.string(), done: z.boolean().optional(),
  })).max(HEALTH_PROFILE_GOAL_LIMIT).optional(),
});

const healthProfileFields = ['sex', 'birthYear', 'heightCm', 'weightKg', 'activityLevel', 'goal', 'targetWeightKg', 'conditions', 'diet', 'overrides', 'goals'] as const;
/** The first `bytes` bytes of a file (fewer if it is shorter). */
async function readHead(file: string, bytes: number) {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

function invalidHealthProfileFields(value: unknown) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  return healthProfileFields.filter((field) => Object.hasOwn(record, field) && !profileSchema.shape[field].safeParse(record[field]).success);
}

// Older records can contain malformed goals. Keep the original profile intact;
// only expose goals whose fields can safely be consumed by the dashboard.
const goalLookupSchema = z.object({
  id: z.string(), title: z.string(), type: z.string(), metric: z.string().optional(),
  target: z.number().nullable().optional(), start: z.number().nullable().optional(),
  deadline: z.string().optional(), plan: z.string().optional(), createdAt: z.string(), done: z.boolean().optional(),
});
const readableGoalSchema = goalLookupSchema.extend({
  target: z.number().nonnegative().nullable().optional(), start: z.number().nonnegative().nullable().optional(),
});
export function readableHealthGoals(profile: HealthProfile) {
  const value: unknown = profile.goals;
  if (value === undefined) return { goals: [] as NonNullable<HealthProfile['goals']>, invalid: 0 };
  if (!Array.isArray(value)) return { goals: [] as NonNullable<HealthProfile['goals']>, invalid: 1 };
  const goals = value.filter((goal) => readableGoalSchema.safeParse(goal).success) as NonNullable<HealthProfile['goals']>;
  return { goals, invalid: value.length - goals.length };
}

export function editableHealthGoals(profile: HealthProfile) {
  if (profile.goals === undefined) return [];
  if (!Array.isArray(profile.goals)) throw new HttpError(409, 'HEALTH_GOALS_INVALID', '历史健康目标不是列表，暂时不能修改目标；原始档案仍然保留');
  // Keep unreadable entries in place when editing other goals.
  return profile.goals;
}

// An ID shared by legacy entries cannot identify which record the user meant.
// Count unreadable entries too, so an edit cannot silently target their namesake.
function healthGoalIdCounts(goals: unknown[]) {
  const counts = new Map<string, number>();
  for (const goal of goals) {
    if (goal === null || typeof goal !== 'object' || Array.isArray(goal)) continue;
    const id = (goal as { id?: unknown }).id;
    if (typeof id === 'string') counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
export function assertUniqueHealthGoalId(goals: unknown[], id: string) {
  if ((healthGoalIdCounts(goals).get(id) ?? 0) > 1) throw new HttpError(409, 'HEALTH_GOAL_ID_AMBIGUOUS', '历史健康目标存在重复编号，无法确定要修改哪一条；原始记录仍然保留');
}
const healthGoalRevision = (goal: NonNullable<HealthProfile['goals']>[number]) => createHash('sha256').update(JSON.stringify(goal)).digest('hex');

/** Current value of a goal's metric from the last 7 days (latest for body metrics). */
export function goalProgress(goal: NonNullable<HealthProfile['goals']>[number], days: DayAggregate[]) {
  const week = days.slice(-7);
  const avg = roundedMean;
  const current = goal.metric === 'weight_kg' ? [...days].reverse().find((d) => d.weightKg !== null)?.weightKg ?? null
    : goal.metric === 'body_fat_pct' ? [...days].reverse().find((d) => d.bodyFatPct !== null)?.bodyFatPct ?? null
    : goal.metric === 'steps' ? avg(week.map((d) => d.steps)) : goal.metric === 'sleep_hours' ? avg(week.filter((d) => !d.missingSleepHours).map((d) => d.sleepHours))
      : goal.metric === 'exercise_min_week' ? (week.some((d) => d.missingWorkoutMinutes || (d.exerciseRecorded && d.exerciseMin === null)) ? null : finiteSum(week.map((d) => d.exerciseMin).filter((v): v is number => v !== null))) : goal.metric === 'resting_hr' ? avg(week.map((d) => d.restingHr)) : null;
  let percent: number | null = null;
  // Older profiles may contain zero or negative targets. Keep them editable,
  // but do not turn an undefined ratio into a completed or NaN progress bar.
  if (current !== null && Number.isFinite(current) && goal.target != null && Number.isFinite(goal.target) && goal.target > 0) {
    if (((goal.start === undefined || goal.start === null) && ['weight_kg', 'body_fat_pct', 'resting_hr'].includes(goal.metric ?? '')) || goal.start === goal.target) percent = null;
    else if (goal.start !== undefined && goal.start !== null && Number.isFinite(goal.start) && goal.start !== goal.target) {
      const scale = Math.max(Math.abs(goal.start), Math.abs(current), Math.abs(goal.target));
      const ratio = (goal.start / scale - current / scale) / (goal.start / scale - goal.target / scale);
      percent = Number.isFinite(ratio) ? Math.round(Math.max(0, Math.min(1, ratio)) * 100) : null;
    }
    else if (goal.metric !== 'resting_hr' || current > 0) percent = Math.round(Math.max(0, Math.min(1, goal.metric === 'resting_hr' ? goal.target / current : current / goal.target)) * 100);
  }
  return { current, percent };
}

const photoSchema = {
  type: 'object',
  properties: {
    mealName: { type: 'string', description: '这一餐的简短名称，如「牛肉面加卤蛋」' },
    items: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, amount: { type: 'string', description: '估计份量，如「约 300g」「1 碗」' }, kcal: { type: 'number' }, proteinG: { type: 'number' }, carbsG: { type: 'number' }, fatG: { type: 'number' } }, required: ['name', 'amount', 'kcal', 'proteinG', 'carbsG', 'fatG'] } },
    kcal: { type: 'number' }, proteinG: { type: 'number' }, carbsG: { type: 'number' }, fatG: { type: 'number' }, fiberG: { type: 'number' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    tips: { type: 'string', description: '一两句针对这一餐的营养点评或建议' },
    isFood: { type: 'boolean', description: '图片里是否真的是食物' },
  },
  required: ['mealName', 'items', 'kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG', 'confidence', 'tips', 'isFood'],
};

const reportSchema = {
  type: 'object',
  properties: {
    score: { type: 'integer', description: '0-100 综合健康状态分' },
    headline: { type: 'string', description: '一句话结论' },
    summary: { type: 'string', description: 'Markdown 150-300 字的综合评价' },
    highlights: { type: 'array', items: { type: 'string' }, description: '做得好的地方' },
    concerns: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, detail: { type: 'string' }, level: { type: 'string', enum: ['info', 'watch', 'doctor'] } }, required: ['title', 'detail', 'level'] }, description: '需要注意的问题；level=doctor 表示建议就医' },
    recommendations: { type: 'array', items: { type: 'object', properties: { area: { type: 'string', enum: ['饮食', '运动', '睡眠', '恢复', '体重', '习惯'] }, title: { type: 'string' }, action: { type: 'string', description: '具体可执行的做法' }, why: { type: 'string' } }, required: ['area', 'title', 'action', 'why'] }, description: '3-5 条按优先级排序的建议' },
    sections: { type: 'object', properties: { nutrition: { type: 'string' }, activity: { type: 'string' }, sleep: { type: 'string' }, recovery: { type: 'string' } }, required: ['nutrition', 'activity', 'sleep', 'recovery'], description: '各方面一两句点评，没有数据就说明缺少数据' },
    sunView: { type: 'string', description: '孙学视角：把身体当作长期基础设施，这段时间最值得投资的一个习惯' },
  },
  required: ['score', 'headline', 'summary', 'highlights', 'concerns', 'recommendations', 'sections', 'sunView'],
};

const fmt = (d: DayAggregate) => {
  const nutrient = (key: 'kcal' | 'proteinG' | 'carbsG' | 'fatG', value: number | null) => value === null ? '未知' : `${d.missingMealFields?.[key] ? '已知部分 ' : ''}${value}`;
  return `${d.date}：摄入 ${d.meals ? `${nutrient('kcal', d.kcalIn)}kcal（蛋白${nutrient('proteinG', d.proteinG)}g 碳水${nutrient('carbsG', d.carbsG)}g 脂肪${nutrient('fatG', d.fatG)}g，${d.meals}餐；缺项数 ${JSON.stringify(d.missingMealFields)}）` : '未记录'}；步数 ${d.steps ?? '—'}；锻炼 ${d.exerciseMin === null ? '未知' : `${d.missingWorkoutMinutes ? '已知部分 ' : ''}${d.exerciseMin}`}分钟${d.missingWorkoutMinutes ? `（${d.missingWorkoutMinutes}条缺时长）` : ''}；活动消耗 ${d.activeKcal ?? '—'}；睡眠 ${d.sleepHours === null ? '未知' : `${d.missingSleepHours ? '已知部分 ' : ''}${d.sleepHours}`}h${d.missingSleepHours ? `（${d.missingSleepHours}条缺时长）` : ''}；静息心率 ${d.restingHr ?? '—'}；HRV ${d.hrv ?? '—'}；体重 ${d.weightKg ?? '—'}；饮水 ${d.waterMl === null ? '未知' : `${d.invalidWaterRecords ? '已知部分 ' : ''}${d.waterMl}`}ml${d.invalidWaterRecords ? `（${d.invalidWaterRecords}条无效）` : ''}；心情 ${d.mood ?? '—'}/5`;
};

export async function healthSummaryText(db: Db, days = 7) {
  const to = today();
  const list = await aggregateDays(db, addDays(to, -(days - 1)), to);
  const profile = await getProfile(db);
  const t = targets(profile);
  return `目标：每日 ${t.kcal ?? '未知'}kcal、蛋白 ${t.proteinG ?? '未知'}g、步数 ${t.steps ?? '未知'}、睡眠 ${t.sleepHours ?? '未知'}h、每周锻炼 ${t.exerciseMinWeek ?? '未知'} 分钟\n${list.map(fmt).join('\n')}`;
}

export const healthRoutes: Route = (app, { db, ai }) => {
  const failedImports = new Map<string, string>();
  const interruptedImportError = '导入进程已中断，原有数据保留，请重新上传继续';
  const importOwner = new HealthImportOwner(db);
  const activeImports = new Map<string, Promise<void>>();
  let draftSweep: Promise<unknown> | null = null;
  let draftSweepTimer: ReturnType<typeof setInterval> | null = null;
  const runDraftSweep = () => {
    if (draftSweep) return draftSweep;
    draftSweep = retireUnattachedDrafts(db).finally(() => { draftSweep = null; });
    return draftSweep;
  };
  app.addHook('onClose', async () => {
    if (draftSweepTimer) clearInterval(draftSweepTimer);
    draftSweepTimer = null;
    await draftSweep;
    await importOwner.close();
    await Promise.allSettled(activeImports.values());
  });
  const reconcileInterruptedImports = async () => {
    const running = await rows<{ id: string }>(db, "SELECT id FROM health_imports WHERE status='running' AND stats->>'ownerProtocol'=$1", [importOwnerProtocol]);
    for (const job of running) {
      if (failedImports.has(job.id)) continue;
      await tx(db, async (c) => {
        const lock = await one<{ acquired: boolean }>(c, 'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', [importLockKey(job.id)]);
        if (!lock?.acquired) return;
        await c.query("UPDATE health_imports SET status='failed', error=$2, finished_at=now() WHERE id=$1 AND status='running'", [job.id, interruptedImportError]);
      });
    }
  };
  const markImportFailed = async (id: string, message: string) => {
    failedImports.set(id, message);
    try {
      await db.query("UPDATE health_imports SET status='failed', error=$2, finished_at=now() WHERE id=$1 AND (status='running' OR (status='failed' AND error=$3))", [id, message, interruptedImportError]);
      failedImports.delete(id);
    } catch (error) {
      console.error('健康导入状态保存失败', { id, code: (error as { code?: string } | null)?.code });
    }
  };
  app.addHook('onReady', async () => {
    await cleanupRestoreAssetFiles(db);
    await cleanupDeletedAssets(db);
    await runDraftSweep();
    draftSweepTimer = setInterval(() => { void runDraftSweep(); }, 24 * 60 * 60 * 1000);
    draftSweepTimer.unref();
    try {
      await reconcileInterruptedImports();
    } catch (error) {
      console.error('健康导入中断状态读取失败', { code: (error as { code?: string } | null)?.code });
    }
  });
  app.get('/api/health/profile', async () => {
    const profile = await getProfile(db);
    return { profile, targets: targets(profile), activities: Object.entries(activities).map(([id, a]) => ({ id, ...a })), metrics: metricInfo };
  });

  app.get('/api/health/profile/inspection', async () => {
    const row = await one<{ value: unknown; raw: string; version: string }>(db, "SELECT value, value::text AS raw, encode(sha256(convert_to(value::text, 'UTF8')), 'hex') AS version FROM settings WHERE key='health_profile'");
    return { exists: !!row, value: row ? row.value : null, raw: row?.raw ?? null, version: row?.version ?? null, invalidFields: row ? invalidHealthProfileFields(row.value) : [] };
  });

  app.patch('/api/health/profile/repair-field', async (req) => {
    const { version, field } = parse(z.object({ version: z.string().regex(/^[0-9a-f]{64}$/), field: z.enum(healthProfileFields) }), req.body);
    return tx(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:health-profile'))");
      const current = await one<{ value: unknown; version: string }>(c, "SELECT value, encode(sha256(convert_to(value::text, 'UTF8')), 'hex') AS version FROM settings WHERE key='health_profile' FOR UPDATE");
      if (!current || current.version !== version || !invalidHealthProfileFields(current.value).includes(field)) {
        throw new HttpError(409, 'HEALTH_PROFILE_CHANGED', '档案已变化或该字段已可编辑，请重新读取后核对');
      }
      // Archive the original JSONB before removing this field from active use.
      const saved = await one<{ value: unknown; raw: string; version: string }>(c, `UPDATE settings
        SET value=jsonb_set(value - $2::text, ARRAY['_sunosLegacyHealthFieldRepairs'],
          COALESCE(value->'_sunosLegacyHealthFieldRepairs', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('field', $2::text, 'value', value->$2::text))), updated_at=now()
        WHERE key='health_profile' AND jsonb_typeof(value)='object' AND value ? $2::text
          AND (NOT (value ? '_sunosLegacyHealthFieldRepairs') OR jsonb_typeof(value->'_sunosLegacyHealthFieldRepairs')='array')
          AND encode(sha256(convert_to(value::text, 'UTF8')), 'hex')=$1
        RETURNING value, value::text AS raw, encode(sha256(convert_to(value::text, 'UTF8')), 'hex') AS version`, [version, field]);
      if (!saved) throw new HttpError(409, 'HEALTH_PROFILE_CHANGED', '档案已变化或历史保留字段格式无法识别，请重新读取后核对');
      return { exists: true, ...saved, invalidFields: invalidHealthProfileFields(saved.value) };
    });
  });

  app.patch('/api/health/profile/repair-shape', async (req) => {
    const { version } = parse(z.object({ version: z.string().regex(/^[0-9a-f]{64}$/) }), req.body);
    return tx(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:health-profile'))");
      const saved = await one<{ value: unknown; raw: string; version: string }>(c, `UPDATE settings
        SET value=jsonb_build_object('_sunosLegacyHealthProfileOriginal', value), updated_at=now()
        WHERE key='health_profile' AND jsonb_typeof(value) <> 'object'
          AND encode(sha256(convert_to(value::text, 'UTF8')), 'hex')=$1
        RETURNING value, value::text AS raw, encode(sha256(convert_to(value::text, 'UTF8')), 'hex') AS version`, [version]);
      if (!saved) throw new HttpError(409, 'HEALTH_PROFILE_CHANGED', '健康档案已变化或已可编辑，请重新读取后核对');
      return { exists: true, ...saved };
    });
  });

  app.put('/api/health/profile', async (req) => {
    const profile = parse(profileSchema, req.body);
    await tx(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:health-profile'))");
      const previous = await getWritableProfile(c);
      await c.query(`INSERT INTO settings(key,value) VALUES ('health_profile',$1::jsonb)
        ON CONFLICT (key) DO UPDATE SET value=(EXCLUDED.value ||
          CASE WHEN settings.value ? '_sunosLegacyHealthProfileOriginal' THEN jsonb_build_object('_sunosLegacyHealthProfileOriginal', settings.value->'_sunosLegacyHealthProfileOriginal') ELSE '{}'::jsonb END ||
          CASE WHEN settings.value ? '_sunosLegacyHealthFieldRepairs' THEN jsonb_build_object('_sunosLegacyHealthFieldRepairs', settings.value->'_sunosLegacyHealthFieldRepairs') ELSE '{}'::jsonb END), updated_at=now()`, [JSON.stringify(profile)]);
      if (profile.weightKg && profile.weightKg !== previous.weightKg) await saveMetrics(db, [{ metric: 'weight_kg', value: profile.weightKg, day: today(), source: 'manual' }], c);
    });
    return { profile, targets: targets(profile) };
  });

  // Edit only submitted fields so unrelated historical values remain intact.
  app.patch('/api/health/profile', async (req) => {
    const editable = profileSchema.pick({ sex: true, birthYear: true, heightCm: true, weightKg: true, activityLevel: true, goal: true, targetWeightKg: true, conditions: true, diet: true, overrides: true });
    const field = z.enum(['sex', 'birthYear', 'heightCm', 'weightKg', 'activityLevel', 'goal', 'targetWeightKg', 'conditions', 'diet', 'overrides']);
    const { changes, clear, expected } = parse(z.object({ changes: editable.partial(), clear: z.array(field).default([]), expected: z.array(z.object({ key: field, present: z.boolean(), value: z.unknown().optional() })).optional() }), req.body);
    const profile = await tx(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:health-profile'))");
      const previous = await getWritableProfile(c);
      for (const item of expected ?? []) {
        if (Object.hasOwn(previous, item.key) !== item.present || (item.present && JSON.stringify(previous[item.key]) !== JSON.stringify(item.value))) {
          throw new HttpError(409, 'HEALTH_PROFILE_CONFLICT', '健康档案中正在编辑的字段已被其他操作修改，请保留本次内容并重新打开后核对');
        }
      }
      const next = { ...previous, ...changes };
      for (const key of clear) delete next[key];
      // Merge only submitted fields in PostgreSQL. Serializing the entire
      // profile through JavaScript can round unrelated historical JSON numbers.
      await c.query(`INSERT INTO settings(key,value) VALUES ('health_profile',$1::jsonb - $2::text[])
        ON CONFLICT (key) DO UPDATE SET value=(settings.value || $1::jsonb) - $2::text[], updated_at=now()`, [JSON.stringify(changes), clear]);
      if (changes.weightKg && !clear.includes('weightKg') && changes.weightKg !== previous.weightKg) await saveMetrics(db, [{ metric: 'weight_kg', value: changes.weightKg, day: today(), source: 'manual' }], c);
      return next;
    });
    return { profile, targets: targets(profile) };
  });

  app.delete('/api/health/goals/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { expectedRevision } = parse(z.object({ expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional() }), req.body ?? {});
    await tx(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:health-profile'))");
      const profile = await getWritableProfile(c);
      const existing = editableHealthGoals(profile);
      assertUniqueHealthGoalId(existing, id);
      const index = existing.findIndex((goal) => goalLookupSchema.safeParse(goal).success && goal.id === id);
      const current = index < 0 ? undefined : existing[index];
      if (expectedRevision !== undefined && (!current || healthGoalRevision(current) !== expectedRevision)) {
        throw new HttpError(409, 'HEALTH_GOAL_CONFLICT', '健康目标已发生变化，请刷新后核对再删除');
      }
      if (index >= 0) {
        await c.query(`UPDATE settings SET value=jsonb_set(value, '{goals}', (value->'goals') - $1::int), updated_at=now()
          WHERE key='health_profile'`, [index]);
      }
    });
    return { ok: true };
  });

  app.get('/api/health/dashboard', async (req) => {
    const { days = '30' } = req.query as { days?: string };
    const n = integerQuery(days, 30, 7, 365);
    const to = today();
    const [list, profileRow] = await Promise.all([
      aggregateDays(db, addDays(to, -(n - 1)), to),
      one<{ value: unknown }>(db, "SELECT value FROM settings WHERE key='health_profile'"),
    ]);
    const invalidProfile = !!profileRow && (profileRow.value === null || typeof profileRow.value !== 'object' || Array.isArray(profileRow.value));
    const profile = invalidProfile || !profileRow ? {} : profileRow.value as HealthProfile;
    const t = targets(profile);
    const todayAgg = list.at(-1)!;
    const week = list.slice(-7);
    const avg = roundedMean;
    const weights = list.filter((d) => d.weightKg !== null);
    const latestWeight = weights.at(-1);
    const [meals, workouts, latest, sources] = await Promise.all([
      rows(db, "SELECT id, title, body, data, created_at AS \"createdAt\", entry_date AS date FROM journal_entries WHERE kind='meal' AND entry_date=$1 ORDER BY created_at", [to]),
      rows(db, "SELECT id, title, body, data, entry_date AS date FROM journal_entries WHERE kind='workout' ORDER BY entry_date DESC, created_at DESC LIMIT 12"),
      one<{ id: string; kind: string; content: unknown; created_at: string; period_start: string; period_end: string }>(db, 'SELECT * FROM health_reports ORDER BY created_at DESC LIMIT 1'),
      rows(db, "SELECT split_part(source, ':', 1) AS kind, source, count(*)::int AS n, max(day) AS last FROM health_metrics GROUP BY source ORDER BY max(day) DESC"),
    ]);
    const goalView = readableHealthGoals(profile);
    return {
      goals: goalView.goals.map((g) => ({ ...g, ...goalProgress(g, list) })),
      goalRevisions: goalView.goals.map(healthGoalRevision),
      invalidGoals: goalView.invalid,
      ambiguousGoalIds: Array.isArray(profile.goals) ? [...healthGoalIdCounts(profile.goals)].filter(([, count]) => count > 1).map(([id]) => id) : [],
      date: to, profile, invalidProfile, invalidProfileFields: invalidHealthProfileFields(profile), targets: t, today: todayAgg, score: dayScore(todayAgg, t), days: list.map((d) => ({ ...d, score: dayScore(d, t).total })),
      week: { exerciseMin: week.some((d) => d.exerciseRecorded && d.exerciseMin === null) ? null : finiteSum(week.map((d) => d.exerciseMin).filter((v): v is number => v !== null)), exerciseRecorded: week.some((d) => d.exerciseRecorded), missingWorkoutMinutes: week.reduce((s, d) => s + (d.missingWorkoutMinutes ?? 0), 0), sleepAvg: avg(week.filter((d) => !d.missingSleepHours).map((d) => d.sleepHours)), stepsAvg: avg(week.map((d) => d.steps)), kcalAvg: avg(week.filter((d) => d.meals && !d.missingMealFields?.kcal).map((d) => d.kcalIn)), restingHrAvg: avg(week.map((d) => d.restingHr)), hrvAvg: avg(week.map((d) => d.hrv)) },
      weight: { latest: latestWeight?.weightKg ?? (positiveNumber(profile.weightKg) ? profile.weightKg : null), latestDate: latestWeight?.date ?? null, latestSource: latestWeight ? 'measurement' : positiveNumber(profile.weightKg) ? 'profile' : null, change: weights.length > 1 ? (() => { const delta = weights.at(-1)!.weightKg! - weights[0].weightKg!; if (!Number.isFinite(delta)) return null; if (Math.abs(delta) > Number.MAX_VALUE / 10) return delta; const rounded = Math.round(delta * 10) / 10; return rounded === 0 && delta !== 0 ? delta : rounded; })() : null, target: positiveNumber(profile.targetWeightKg) ? profile.targetWeightKg : null },
      meals, workouts, sources,
      report: latest ? { id: latest.id, kind: latest.kind, createdAt: latest.created_at, periodStart: latest.period_start, periodEnd: latest.period_end, ...(latest.content as object) } : null,
    };
  });

  app.post('/api/health/metrics', async (req) => {
    const input = parse(z.object({ items: z.array(z.object({ metric: z.string(), value: z.number(), date: dateString.optional(), add: z.boolean().optional() })).min(1).max(500) }), req.body);
    const points = [];
    for (const i of input.items) {
      const day = i.date ?? today();
      points.push({ metric: i.metric, value: i.value, add: i.add, day, source: 'manual', recordedAt: new Date().toISOString() });
    }
    return { saved: await saveMetrics(db, points) };
  });

  // Endpoint for iOS Shortcuts / Health Auto Export automations pushing daily data.
  app.post('/api/health/ingest', async (req) => {
    const points = parseIngest(req.body, 'auto');
    return { saved: await saveMetrics(db, points), received: points.length };
  });

  app.post('/api/health/import/csv', { bodyLimit: 128 * 1024 * 1024 }, async (req) => {
    const { text } = parse(z.object({ text: z.string().min(1).max(20_000_000) }), req.body);
    let points;
    try { points = parseCsv(text, 'csv'); } catch (error) { throw new HttpError(400, 'CSV_INVALID', (error as Error).message); }
    const saved = await tx(db, async (c) => {
      const count = await saveMetrics(db, points, c);
      await c.query("INSERT INTO health_imports(source,filename,status,stats,finished_at) VALUES ('csv','','done',$1,now())", [JSON.stringify({ points: count })]);
      return count;
    });
    return { saved };
  });

  // Apple Health export (.zip or export.xml) uploaded as a raw body; parsed in the background.
  app.post('/api/health/import/apple', { bodyLimit: 4 * 1024 * 1024 * 1024 }, async (req) => {
    const filename = String((req.query as { name?: string }).name ?? 'export.zip');
    const dir = await mkdtemp(join(tmpdir(), 'sunos-apple-'));
    const file = join(dir, filename.toLowerCase().endsWith('.xml') ? 'export.xml' : 'export.zip');
    try {
      await pipeline(req.raw, createWriteStream(file, { mode: 0o600 }));
      const size = (await stat(file)).size;
      if (!size) throw new HttpError(400, 'EMPTY_FILE', '文件是空的');
      // A wrong or garbled file is refused here instead of reporting success and failing in the background: a zip
      // starts with its signature, and Apple's export.xml names HealthData near the top (after a long DOCTYPE).
      const head = await readHead(file, 128 * 1024);
      if (file.endsWith('.zip') ? !head.subarray(0, 4).equals(Buffer.from('PK\x03\x04', 'latin1')) : !head.toString('utf8').includes('HealthData')) {
        throw new HttpError(400, 'APPLE_FILE_INVALID', file.endsWith('.zip') ? '这不是有效的 zip 文件。请上传 Apple 健康导出的 export.zip，或解压后的 export.xml' : '这不是 Apple 健康导出的 export.xml。请在「健康」App 里导出全部健康数据后上传');
      }
      const id = randomUUID();
      const token = randomUUID();
      const ownership = await importOwner.acquire(id);
      try {
        ownership.signal.throwIfAborted();
        await db.query("INSERT INTO health_imports(id,source,filename,stats) VALUES ($1,'apple',$2,$3)", [id, filename, JSON.stringify({ bytes: size, ownerProtocol: importOwnerProtocol, ownerToken: token })]);
        const completion = (async () => {
          let stream: ReturnType<typeof fileStream> | Awaited<ReturnType<typeof appleZipStream>> | undefined;
          const stop = () => { stream?.destroy(); };
          ownership.signal.addEventListener('abort', stop, { once: true });
          try {
            ownership.signal.throwIfAborted();
            stream = file.endsWith('.xml') ? fileStream(file) : await appleZipStream(file, ownership.signal);
            ownership.signal.throwIfAborted();
            await importAppleXml(db, stream, undefined, { id, token, bytes: size, signal: ownership.signal });
          } catch (error) {
            const reason = ownership.signal.aborted ? ownership.signal.reason : error;
            await markImportFailed(id, reason instanceof Error ? reason.message : String(reason));
          } finally {
            ownership.signal.removeEventListener('abort', stop);
            stream?.destroy();
            try {
              await ownership.release();
            } finally {
              await rm(dir, { recursive: true, force: true });
            }
          }
        })().catch((error) => { console.error('健康导入临时文件清理失败', { id, code: (error as { code?: string } | null)?.code }); })
          .finally(() => { activeImports.delete(id); });
        activeImports.set(id, completion);
        return { id };
      } catch (error) {
        await ownership.release();
        throw error;
      }
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  });

  app.get('/api/health/imports', async () => {
    await reconcileInterruptedImports();
    for (const [id, message] of failedImports) await markImportFailed(id, message);
    const items = await rows<{ id: string; status: string; error: string | null; stats: Record<string, unknown> }>(db, 'SELECT id, source, filename, status, stats, error, created_at AS "createdAt", finished_at AS "finishedAt" FROM health_imports ORDER BY created_at DESC LIMIT 20');
    return { items: items.map((item) => failedImports.has(item.id) ? { ...item, status: 'failed', error: failedImports.get(item.id) }
      : item.status === 'running' && item.stats?.ownerProtocol !== importOwnerProtocol
        ? { ...item, status: 'unknown', error: '旧导入的状态无法确认，请先核对已有数据，需要时重新上传；已有记录会保留' } : item) };
  });

  app.delete('/api/health/metrics', async (req) => {
    // A real calendar date: 2026-02-30 passed the shape check and Postgres answered with a 500 (probe, 2026-11-14).
    const q = parse(z.object({ metric: z.string().min(1), day: dateString, source: z.string().min(1) }), req.query);
    const result = await db.query('DELETE FROM health_metrics WHERE metric=$1 AND day=$2 AND source=$3', [q.metric, q.day, q.source]);
    return { deleted: result.rowCount };
  });

  app.delete('/api/health/sources/:source', async (req) => {
    const { source } = req.params as { source: string };
    const result = await tx(db, async (c) => {
      await lockAssetReferences(c);
      const result = await c.query('DELETE FROM health_metrics WHERE source=$1', [source]);
      const workouts = await c.query("DELETE FROM journal_entries WHERE kind='workout' AND (data->>'importSource'=$1 OR ($1 LIKE 'apple:%' AND data->>'source'='apple' AND data->>'device'=substring($1 from 7))) RETURNING data", [source]);
      const ids = [...new Set(workouts.rows.flatMap((entry) => assetReferences(entry.data)))].sort();
      for (const id of ids) await c.query('SELECT id FROM assets WHERE id=$1 FOR UPDATE', [id]);
      return { deleted: result.rowCount, workoutsDeleted: workouts.rowCount, removedAssets: await releaseAssets(c, ids) };
    });
    if (result.removedAssets.length) await cleanupDeletedAssets(db, result.removedAssets);
    return { deleted: result.deleted, workoutsDeleted: result.workoutsDeleted };
  });

  app.post('/api/health/meals/photo', { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const input = parse(z.object({ image: z.string().min(100), note: z.string().max(500).default(''), model: modelRef.nullable().optional() }), req.body);
    const match = input.image.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
    if (!match) throw new HttpError(400, 'IMAGE_INVALID', '请上传 JPG、PNG 或 WebP 图片');
    const [, mime, base64] = match;
    const buffer = Buffer.from(base64, 'base64');
    const cancellation = new AbortController();
    let assetId: string | undefined;
    let draftInserted = false;
    let draftCleanup: Promise<void> | undefined;
    const cleanupDraft = () => {
      if (!assetId || !draftInserted) return Promise.resolve();
      draftCleanup ??= (async () => {
        const removed = await tx(db, async (c) => {
          await lockAssetReferences(c, true);
          return releaseAssets(c, [assetId!]);
        });
        if (removed.length) await cleanupDeletedAssets(db, removed);
      })().catch((error) => {
        console.error('照片草稿清理待重试', { code: (error as { code?: string } | null)?.code });
      });
      return draftCleanup;
    };
    const abortOnDisconnect = () => cancellation.abort();
    const abortOnResponseClose = () => {
      reply.raw.removeListener('finish', removeResponseCloseListener);
      if (reply.raw.writableEnded) return;
      cancellation.abort();
      void cleanupDraft();
    };
    const removeResponseCloseListener = () => reply.raw.removeListener('close', abortOnResponseClose);
    req.raw.once('aborted', abortOnDisconnect);
    reply.raw.once('close', abortOnResponseClose);
    reply.raw.once('finish', removeResponseCloseListener);
    try {
      const analysisBase64 = await photoAnalysisCopy(buffer, mime);
      if (cancellation.signal.aborted) throw new HttpError(499, 'REQUEST_CANCELLED', '照片识别已取消');
      const profile = await getProfile(db);
      if (cancellation.signal.aborted) throw new HttpError(499, 'REQUEST_CANCELLED', '照片识别已取消');
      const result = await ai.generate({
        feature: 'health.photo', lens: 'none', model: input.model, schema: photoSchema, images: [{ mime, base64: analysisBase64 }], maxTokens: 4000,
        signal: cancellation.signal,
        system: '你是专业营养师，擅长从照片估算中餐和各国饮食的份量与营养。根据餐具、手、包装等参照物估算份量；看不清的食材按常见做法估计并降低 confidence；酱汁和烹调油要计入。数值为整数。',
        prompt: `请识别这张照片里的食物并估算营养。${input.note ? `用户补充：${input.note}` : ''}${profile.diet ? `\n用户饮食偏好：${profile.diet}` : ''}`,
      });
      if (cancellation.signal.aborted) throw new HttpError(499, 'REQUEST_CANCELLED', '照片识别已取消');
      await ensurePrivateAssetDirectory(assetDir());
      assetId = randomUUID();
      const path = join(assetDir(), `${assetId}.${mime.split('/')[1]}`);
      try {
        await writeFile(path, buffer, { flag: 'wx', mode: 0o600 });
        await db.query('INSERT INTO assets(id,mime,size,path) VALUES ($1,$2,$3,$4)', [assetId, mime, buffer.length, path]);
        draftInserted = true;
      } catch (error) {
        await rm(path, { force: true }).catch(() => {});
        throw error;
      }
      if (cancellation.signal.aborted) {
        await cleanupDraft();
        throw new HttpError(499, 'REQUEST_CANCELLED', '照片识别已取消');
      }
      // Each upload also clears photos from forms abandoned more than a week ago, so drafts cannot pile up.
      void runDraftSweep();
      return { ...(result.json as object), assetId };
    } finally {
      req.raw.removeListener('aborted', abortOnDisconnect);
    }
  });

  app.delete('/api/health/meals/photo/:id', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const removed = await tx(db, async (c) => {
      await lockAssetReferences(c, true);
      return releaseAssets(c, [id]);
    });
    if (removed.length) await cleanupDeletedAssets(db, removed);
    return { deleted: removed.length > 0 };
  });

  app.get('/api/assets/:id', async (req, reply) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const asset = await one<{ mime: string; path: string }>(db, 'SELECT mime, path FROM assets WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!asset?.path) throw notFound('图片');
    reply.header('content-type', asset.mime).header('cache-control', 'private, no-store');
    return reply.send(createReadStream(asset.path));
  });

  app.post('/api/health/workouts/estimate', async (req) => {
    const input = parse(z.object({ activity: z.string(), minutes: z.number().min(1).max(1440), intensity: z.number().min(1).max(5).default(3) }), req.body);
    const profile = await getProfile(db);
    const weightKg = profile.weightKg ?? 65;
    if (!Number.isFinite(weightKg) || weightKg <= 0) throw new HttpError(400, 'HEALTH_PROFILE_WEIGHT', '健康档案中的体重无法用于计算，请先检查体重');
    const kcal = workoutKcal(input.activity, input.minutes, input.intensity, weightKg);
    if (!Number.isFinite(kcal)) throw new HttpError(400, 'HEALTH_ESTIMATE_RANGE', '运动消耗无法计算，请检查健康档案和运动记录');
    return { kcal, weightKg, weightSource: profile.weightKg == null ? 'reference' : 'profile' };
  });

  app.post('/api/health/report', async (req) => {
    const input = parse(z.object({ range: z.enum(['day', 'week', 'month']).default('week'), model: modelRef.nullable().optional() }), req.body ?? {});
    const to = today();
    const span = { day: 1, week: 7, month: 30 }[input.range];
    const from = addDays(to, -(span - 1));
    const list = await aggregateDays(db, addDays(to, -(Math.max(span, 14) - 1)), to);
    const profile = await getProfile(db);
    const t = targets(profile);
    const meals = await rows<{ entry_date: string; title: string; body: string; data: any }>(db, "SELECT entry_date, title, body, data FROM journal_entries WHERE kind='meal' AND entry_date BETWEEN $1 AND $2 ORDER BY entry_date, created_at", [from, to]);
    const workouts = await rows<{ entry_date: string; data: any }>(db, "SELECT entry_date, data FROM journal_entries WHERE kind='workout' AND entry_date BETWEEN $1 AND $2 ORDER BY entry_date", [from, to]);
    const age = Number.isInteger(profile.birthYear) && profile.birthYear! >= 1900 && profile.birthYear! <= new Date().getFullYear() ? new Date().getFullYear() - profile.birthYear! : null;
    const measurement = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : '未知';
    const activity = profile.activityLevel == null || ['sedentary', 'light', 'moderate', 'active', 'very_active'].includes(profile.activityLevel) ? profile.activityLevel ?? '未填' : '未知';
    const goal = profile.goal == null || ['lose', 'maintain', 'gain'].includes(profile.goal) ? profile.goal ?? '未填' : '未知';
    const result = await ai.generate({
      feature: 'health', model: input.model, schema: reportSchema, maxTokens: 8000,
      system: `你是一位严谨、温和的健康教练，结合营养学、运动科学和睡眠医学给出建议。只依据提供的数据，不编造；数据缺失时明确说明并建议补充记录。你不是医生：不做诊断、不推荐处方药；出现明显异常（如静息心率长期 >100 或 <40、血压 ≥140/90、血氧 <92%、短期体重剧烈变化、持续严重失眠）时，在 concerns 中用 level=doctor 建议就医。今天是 ${to}。`,
      prompt: `用户档案：${profile.sex === 'male' ? '男' : profile.sex === 'female' ? '女' : '性别未知'}，年龄 ${age ?? '未知'}，身高 ${measurement(profile.heightCm)}cm，体重 ${measurement(profile.weightKg)}kg，活动水平 ${activity}，目标 ${goal}${profile.targetWeightKg != null ? `（目标体重 ${measurement(profile.targetWeightKg)}kg）` : ''}；健康状况：${typeof profile.conditions === 'string' ? profile.conditions || '未填' : profile.conditions == null ? '未填' : '未知'}；饮食偏好：${typeof profile.diet === 'string' ? profile.diet || '未填' : profile.diet == null ? '未填' : '未知'}
每日目标：${t.kcal ?? '未知'}kcal，蛋白 ${t.proteinG ?? '未知'}g，碳水 ${t.carbsG ?? '未知'}g，脂肪 ${t.fatG ?? '未知'}g；步数 ${t.steps ?? '未知'}；睡眠 ${t.sleepHours ?? '未知'}h；每周锻炼 ${t.exerciseMinWeek ?? '未知'} 分钟；BMR ${t.bmr ?? '—'}，TDEE ${t.tdee ?? '—'}，BMI ${t.bmi ?? '—'}

分析范围：${from} 至 ${to}（${input.range === 'day' ? '今天' : input.range === 'week' ? '最近 7 天' : '最近 30 天'}），下面附带最近 ${list.length} 天的数据用于看趋势：
${list.map(fmt).join('\n')}

这段时间的饮食：
${meals.map((m) => `- ${m.entry_date} ${m.title || m.body.slice(0, 40)}：${nonnegativeNumber(m.data?.kcal) ? m.data.kcal : '未知'}kcal`).join('\n') || '（无）'}
运动：
${workouts.map((w) => `- ${w.entry_date} ${typeof w.data?.activity === 'string' ? activities[w.data.activity]?.label ?? w.data.activity : '运动'} ${nonnegativeNumber(w.data?.minutes) ? w.data.minutes : '未知'} 分钟${nonnegativeNumber(w.data?.kcal) ? ` ${w.data.kcal}kcal` : ''}`).join('\n') || '（无）'}`,
    });
    const content = result.json as Record<string, unknown>;
    const row = await one<{ id: string; created_at: string }>(db, 'INSERT INTO health_reports(kind,period_start,period_end,content) VALUES ($1,$2,$3,$4) RETURNING id, created_at', [input.range, from, to, JSON.stringify(content)]);
    return { id: row!.id, kind: input.range, createdAt: row!.created_at, periodStart: from, periodEnd: to, ...content };
  });

  app.get('/api/health/reports', async () => ({ items: (await rows<any>(db, 'SELECT * FROM health_reports ORDER BY created_at DESC LIMIT 30')).map((r) => ({ id: r.id, kind: r.kind, createdAt: r.created_at, periodStart: r.period_start, periodEnd: r.period_end, ...r.content })) }));
};
