import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import yauzl from 'yauzl';
import { tx, type Db, type Queryable } from '../db.js';
import { addDays, HttpError, isCalendarDate, today } from '../http.js';
import { readCsvRows } from '../csv.js';
import { metricInfo } from './model.js';

export interface MetricPoint { metric: string; value: number; day: string; source: string; unit?: string; recordedAt?: string; add?: boolean }

// A nonzero decimal can be smaller than the least representable JS number.
// Reject it instead of silently persisting a fabricated zero.
function numericInput(value: string): number {
  const n = Number(value);
  const decimal = value.trim().match(/^[+-]?((?:\d+(?:\.\d*)?|\.\d+))(?:e[+-]?\d+)?$/i);
  if (decimal && ((!Number.isFinite(n)) || (n === 0 && /[1-9]/.test(decimal[1])))) {
    throw new HttpError(400, 'HEALTH_METRIC_INVALID', '健康数值超出可表示范围，没有写入本批数据');
  }
  return n;
}

/** Upserts daily values. Sum metrics from one source accumulate; others replace. */
export async function saveMetrics(db: Db, points: MetricPoint[], client?: Queryable) {
  const supported = points.filter((p) => Object.hasOwn(metricInfo, p.metric));
  for (const p of supported) {
    if (!Number.isFinite(p.value) || (!p.add && (p.value < 0 || (p.metric === 'weight_kg' && p.value === 0))) || (['spo2', 'body_fat_pct'].includes(p.metric) && p.value > 100) || (p.metric === 'sleep_hours' && p.value > 24) || !isCalendarDate(p.day) || (p.recordedAt !== undefined && !Number.isFinite(Date.parse(p.recordedAt)))) {
      throw new HttpError(400, 'HEALTH_METRIC_INVALID', `健康记录「${p.metric}」的日期、时间或数值无效，没有写入本批数据`);
    }
  }
  const save = async (c: Queryable) => {
    for (const p of supported) {
      const rounded = Math.abs(p.value) > Number.MAX_VALUE / 100 ? p.value : Math.round(p.value * 100) / 100;
      const storedValue = rounded === 0 && p.value !== 0 ? p.value : rounded;
      const saved = await c.query<{ valid_weight: boolean }>(
        `INSERT INTO health_metrics(metric,value,unit,day,recorded_at,source)
         VALUES ($1,CASE WHEN $7::boolean THEN GREATEST(0,$2::numeric) ELSE $2::numeric END,$3,$4,$5,$6)
         ON CONFLICT (metric, day, source) DO UPDATE SET
         value=CASE WHEN $7::boolean THEN GREATEST(0,health_metrics.value::numeric+$2::numeric) ELSE EXCLUDED.value::numeric END,
         unit=EXCLUDED.unit, recorded_at=EXCLUDED.recorded_at
         WHERE (CASE WHEN $7::boolean THEN health_metrics.value::numeric+$2::numeric ELSE EXCLUDED.value::numeric END) <= 1.7976931348623157e308::numeric
           AND ($8::numeric IS NULL OR
           (CASE WHEN $7::boolean THEN health_metrics.value::numeric+$2::numeric ELSE EXCLUDED.value::numeric END)<=$8::numeric)
           AND ($1 <> 'weight_kg' OR (CASE WHEN $7::boolean THEN health_metrics.value::numeric+$2::numeric ELSE EXCLUDED.value::numeric END)>0)
         RETURNING (metric <> 'weight_kg' OR value > 0) AS valid_weight`,
        [p.metric, storedValue, p.unit ?? metricInfo[p.metric].unit, p.day, p.recordedAt ?? `${p.day}T12:00:00Z`, p.source, p.add ?? false, p.metric === 'sleep_hours' ? 24 : ['spo2', 'body_fat_pct'].includes(p.metric) ? 100 : null]);
      if (!saved.rowCount || !saved.rows[0].valid_weight) throw new HttpError(400, 'HEALTH_METRIC_INVALID', `「${p.metric}」的当日合计超出有效范围，本批数据没有写入`);
    }
    return supported.length;
  };
  return client ? save(client) : tx(db, save);
}

const appleQuantity: Record<string, { metric: string; convert?: (v: number, unit: string) => number }> = {
  HKQuantityTypeIdentifierStepCount: { metric: 'steps' },
  HKQuantityTypeIdentifierActiveEnergyBurned: { metric: 'active_kcal', convert: (v, u) => (u === 'kJ' ? v / 4.184 : v) },
  HKQuantityTypeIdentifierAppleExerciseTime: { metric: 'exercise_min' },
  HKQuantityTypeIdentifierDistanceWalkingRunning: { metric: 'distance_km', convert: (v, u) => (u === 'mi' ? v * 1.609 : u === 'm' ? v / 1000 : v) },
  HKQuantityTypeIdentifierRestingHeartRate: { metric: 'resting_hr' },
  HKQuantityTypeIdentifierHeartRate: { metric: 'heart_rate' },
  HKQuantityTypeIdentifierHeartRateVariabilitySDNN: { metric: 'hrv' },
  HKQuantityTypeIdentifierBodyMass: { metric: 'weight_kg', convert: (v, u) => (u === 'lb' ? v * 0.4536 : v) },
  HKQuantityTypeIdentifierBodyFatPercentage: { metric: 'body_fat_pct', convert: (v) => (v <= 1 ? v * 100 : v) },
  HKQuantityTypeIdentifierOxygenSaturation: { metric: 'spo2', convert: (v) => (v <= 1 ? v * 100 : v) },
  HKQuantityTypeIdentifierBloodPressureSystolic: { metric: 'bp_sys' },
  HKQuantityTypeIdentifierBloodPressureDiastolic: { metric: 'bp_dia' },
  HKQuantityTypeIdentifierDietaryWater: { metric: 'water_ml', convert: (v, u) => (u === 'L' ? v * 1000 : u === 'fl_oz_us' ? v * 29.57 : v) },
  HKQuantityTypeIdentifierVO2Max: { metric: 'vo2max' },
};

const appleWorkouts: Record<string, string> = {
  Running: 'running', Walking: 'walking', Cycling: 'cycling', Swimming: 'swimming', TraditionalStrengthTraining: 'strength', FunctionalStrengthTraining: 'strength',
  HighIntensityIntervalTraining: 'hiit', Yoga: 'yoga', Pilates: 'pilates', Hiking: 'hiking', Basketball: 'basketball', Soccer: 'football',
  Badminton: 'badminton', Tennis: 'tennis', TableTennis: 'table_tennis', Rowing: 'rowing', Elliptical: 'elliptical', JumpRope: 'jump_rope',
  Dance: 'dance', SocialDance: 'dance', CardioDance: 'dance', Flexibility: 'stretching',
};

const attr = (line: string, name: string) => line.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
/** Apple dates look like "2025-03-01 07:12:00 +0800"; the local calendar day is the first 10 chars. */
const dayOf = (s: string) => s.slice(0, 10);
const isoOf = (s: string) => s.replace(' ', 'T').replace(/ ([+-]\d{2})(\d{2})$/, '$1:$2');

export interface ImportStats { records: number; days: number; metrics: Record<string, number>; workouts: number; skipped: number }

/**
 * Streams Apple Health export.xml line by line and aggregates per day and source,
 * so a multi-gigabyte export never sits in memory.
 */
export async function importAppleXml(db: Db, input: Readable, sinceDays = 365, job?: { id: string; token: string; bytes: number; signal: AbortSignal }): Promise<ImportStats> {
  const since = addDays(today(), -sinceDays);
  const sums = new Map<string, { metric: string; day: string; source: string; total: number; count: number; last: number; lastAt: string; agg: string }>();
  const sleep = new Map<string, number>();
  const workouts: { activity: string; minutes: number; kcal: number | null; distanceKm: number | null; start: string; day: string; source: string }[] = [];
  const stats: ImportStats = { records: 0, days: 0, metrics: {}, workouts: 0, skipped: 0 };
  const rl = createInterface({ input, crlfDelay: Infinity });
  const stopReading = () => rl.close();
  job?.signal.addEventListener('abort', stopReading, { once: true });
  let pendingWorkout: (typeof workouts)[number] | null = null;
  let openedDocument = false, closedDocument = false;
  const energyKcal = (value: number, unit: string) => unit === 'kJ' ? value / 4.184 : unit === 'J' ? value / 4184 : value;
  const distanceKm = (value: number, unit: string) => unit === 'mi' ? value * 1.609344 : unit === 'm' ? value / 1000 : value;
  try {
    for await (const raw of rl) {
      job?.signal.throwIfAborted();
      const line = raw.trim();
      if (/<HealthData(?:\s|>)/.test(line)) openedDocument = true;
      if (/<\/HealthData\s*>/.test(line)) closedDocument = true;
      if (line.startsWith('<Record ')) {
        // Apple exports emit each Record as a complete, self-closing element.
        // Do not accept a truncated record just because a later byte sequence
        // happens to contain the HealthData closing tag.
        if (!line.endsWith('/>')) throw new HttpError(400, 'HEALTH_XML_INCOMPLETE', '健康导出文件中的记录没有完整结束，本次没有写入数据');
        stats.records++;
        const type = attr(line, 'type') ?? '';
        const start = attr(line, 'startDate') ?? '';
        const day = dayOf(attr(line, 'endDate') ?? start);
        if (day < since) { stats.skipped++; continue; }
        const source = `apple:${attr(line, 'sourceName') ?? 'Health'}`;
        if (type === 'HKCategoryTypeIdentifierSleepAnalysis') {
          const value = attr(line, 'value') ?? '';
          if (!/Asleep/.test(value)) continue;
          const ms = new Date(isoOf(attr(line, 'endDate') ?? start)).getTime() - new Date(isoOf(start)).getTime();
          if (ms > 0 && ms < 16 * 3600000) sleep.set(`${day}|${source}`, (sleep.get(`${day}|${source}`) ?? 0) + ms / 3600000);
          continue;
        }
        const spec = appleQuantity[type];
        if (!spec) continue;
        const unit = attr(line, 'unit') ?? '';
        const value = spec.convert ? spec.convert(Number(attr(line, 'value')), unit) : Number(attr(line, 'value'));
        if (!Number.isFinite(value)) continue;
        const key = `${spec.metric}|${day}|${source}`;
        const at = isoOf(attr(line, 'endDate') ?? start);
        const cur = sums.get(key) ?? { metric: spec.metric, day, source, total: 0, count: 0, last: value, lastAt: at, agg: metricInfo[spec.metric].agg };
        cur.total += value; cur.count++;
        if (Date.parse(at) >= Date.parse(cur.lastAt)) { cur.last = value; cur.lastAt = at; }
        sums.set(key, cur);
      } else if (line.startsWith('<Workout ')) {
        const start = attr(line, 'startDate') ?? '';
        if (dayOf(start) < since) continue;
        const type = (attr(line, 'workoutActivityType') ?? '').replace('HKWorkoutActivityType', '');
        const unit = attr(line, 'durationUnit') ?? 'min';
        const rawDuration = attr(line, 'duration');
        const duration = Number(rawDuration) * (unit === 'hr' ? 60 : unit === 's' ? 1 / 60 : 1);
        const end = attr(line, 'endDate') ?? '';
        const startMs = Date.parse(isoOf(start));
        const endMs = Date.parse(isoOf(end));
        if (rawDuration === undefined || rawDuration.trim() === '' || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs || duration * 60000 > endMs - startMs + 60000) { stats.skipped++; pendingWorkout = null; continue; }
        const energy = attr(line, 'totalEnergyBurned');
        const distance = attr(line, 'totalDistance');
        const kcal = energy ? energyKcal(Number(energy), attr(line, 'totalEnergyBurnedUnit') ?? 'kcal') : null;
        const km = distance ? distanceKm(Number(distance), attr(line, 'totalDistanceUnit') ?? 'km') : null;
        pendingWorkout = { activity: appleWorkouts[type] ?? 'other', minutes: Math.round(duration), kcal: kcal !== null && Number.isFinite(kcal) && kcal >= 0 ? Math.round(kcal) : null, distanceKm: km !== null && Number.isFinite(km) && km >= 0 ? Math.round(km * 100) / 100 : null, start: isoOf(start), day: dayOf(start), source: attr(line, 'sourceName') ?? 'Apple' };
        if (line.endsWith('/>')) { workouts.push(pendingWorkout); pendingWorkout = null; }
      } else if (pendingWorkout && line.startsWith('<WorkoutStatistics ')) {
        const type = attr(line, 'type');
        if (type === 'HKQuantityTypeIdentifierActiveEnergyBurned' && pendingWorkout.kcal === null) {
          const value = energyKcal(Number(attr(line, 'sum')), attr(line, 'unit') ?? 'kcal');
          if (Number.isFinite(value) && value >= 0) pendingWorkout.kcal = Math.round(value);
        }
        if (type === 'HKQuantityTypeIdentifierDistanceWalkingRunning') {
          const value = distanceKm(Number(attr(line, 'sum')), attr(line, 'unit') ?? 'km');
          if (Number.isFinite(value) && value >= 0 && pendingWorkout.distanceKm === null) pendingWorkout.distanceKm = Math.round(value * 100) / 100;
        }
      } else if (pendingWorkout && line.startsWith('</Workout>')) {
        workouts.push(pendingWorkout); pendingWorkout = null;
      }
    }
  } finally {
    job?.signal.removeEventListener('abort', stopReading);
    rl.close();
  }
  job?.signal.throwIfAborted();
  if (!openedDocument || !closedDocument || pendingWorkout) throw new HttpError(400, 'HEALTH_XML_INCOMPLETE', '健康导出文件没有完整结束，本次没有写入数据');
  if (!stats.records && !workouts.length) throw new Error('没有在文件里找到健康记录。请确认上传的是「健康」App 导出的 export.zip 或其中的 export.xml');
  const points: MetricPoint[] = [];
  for (const s of sums.values()) points.push({ metric: s.metric, day: s.day, source: s.source, value: s.agg === 'sum' ? s.total : s.agg === 'last' ? s.last : s.total / s.count, recordedAt: s.lastAt });
  for (const [key, hours] of sleep) { const [day, source] = key.split('|'); points.push({ metric: 'sleep_hours', day, source, value: hours }); }
  for (const p of points) stats.metrics[p.metric] = (stats.metrics[p.metric] ?? 0) + 1;
  stats.days = new Set(points.map((p) => p.day)).size;
  await tx(db, async (c) => {
    job?.signal.throwIfAborted();
    if (job && !(await c.query("SELECT id FROM health_imports WHERE id=$1 AND status='running' AND stats->>'ownerToken'=$2 FOR UPDATE", [job.id, job.token])).rowCount) throw new Error('导入已中断，原有数据保留，请重新上传继续');
    // Lock only identities in this import, in stable order; unrelated imports remain concurrent.
    const ids = [...new Set(workouts.map((w) => `apple:${w.start}:${w.activity}`))].sort();
    for (const id of ids) await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [id]);
    await saveMetrics(db, points, c);
    for (const w of workouts) {
      const externalId = `apple:${w.start}:${w.activity}`;
      const exists = await c.query("SELECT 1 FROM journal_entries WHERE kind='workout' AND data->>'externalId'=$1", [externalId]);
      if (exists.rowCount) continue;
      await c.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'workout',$2,$3)", [w.day, `${w.minutes} 分钟`, JSON.stringify({ activity: w.activity, minutes: w.minutes, kcal: w.kcal, distanceKm: w.distanceKm, source: 'apple', device: w.source, importSource: `apple:${w.source}`, externalId, intensity: 3 })]);
      stats.workouts++;
    }
    job?.signal.throwIfAborted();
    if (job) await c.query("UPDATE health_imports SET status='done', stats=stats || $2::jsonb, error=NULL, finished_at=now() WHERE id=$1", [job.id, JSON.stringify({ bytes: job.bytes, ...stats })]);
    job?.signal.throwIfAborted();
  });
  return stats;
}

/** Finds export.xml inside the zip Apple's Health app produces and streams it. */
export function appleZipStream(path: string, signal?: AbortSignal): Promise<Readable> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error('导入已取消')); return; }
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? new Error('无法打开压缩包'));
      let opened: Readable | null = null;
      const abort = () => { opened?.destroy(); zip.close(); reject(signal?.reason ?? new Error('导入已取消')); };
      zip.once('close', () => signal?.removeEventListener('abort', abort));
      zip.once('error', (error) => { if (opened) opened.destroy(error); else reject(error); zip.close(); });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      zip.on('entry', (entry: yauzl.Entry) => {
        if (signal?.aborted) { zip.close(); return; }
        if (/(^|\/)export\.xml$/.test(entry.fileName)) zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) { zip.close(); reject(e ?? new Error('无法读取 export.xml')); return; }
          if (signal?.aborted) { stream.destroy(); zip.close(); reject(signal.reason ?? new Error('导入已取消')); return; }
          opened = stream;
          stream.once('end', () => zip.close());
          stream.once('close', () => zip.close());
          stream.once('error', () => zip.close());
          resolve(stream);
        });
        else zip.readEntry();
      });
      zip.on('end', () => { zip.close(); reject(new Error('压缩包里没有找到 export.xml，请确认是「健康」App 导出的文件')); });
      zip.readEntry();
    });
  });
}

export const fileStream = (path: string) => createReadStream(path);

/** Health Auto Export / Shortcuts style payloads → metric points. */
const autoExportNames: Record<string, { metric: string; scale?: number }> = {
  step_count: { metric: 'steps' }, active_energy: { metric: 'active_kcal' }, apple_exercise_time: { metric: 'exercise_min' },
  walking_running_distance: { metric: 'distance_km' }, resting_heart_rate: { metric: 'resting_hr' }, heart_rate: { metric: 'heart_rate' },
  heart_rate_variability: { metric: 'hrv' }, weight_body_mass: { metric: 'weight_kg' }, body_fat_percentage: { metric: 'body_fat_pct' },
  blood_oxygen_saturation: { metric: 'spo2' }, dietary_water: { metric: 'water_ml' }, vo2_max: { metric: 'vo2max' }, sleep_analysis: { metric: 'sleep_hours' },
};

export function parseIngest(body: any, source: string): MetricPoint[] {
  const points: MetricPoint[] = [];
  const sleepPoints = new Map<string, MetricPoint & { summary: boolean }>();
  const ingestDay = (value: unknown) => {
    if (value == null || value === '') return today();
    const text = String(value);
    // Device date-only values already identify a calendar day. For timestamps,
    // use the server's local calendar day instead of the UTC date in ISO text.
    if (/^\d{4}-\d{2}-\d{2}(?:$|\s)/.test(text)) return text.slice(0, 10);
    const timestamp = Date.parse(text);
    if (!Number.isFinite(timestamp)) return text.slice(0, 10);
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const recordUnit = (value: unknown, envelope: unknown) => value == null || (typeof value === 'string' && !value.trim()) ? envelope : value;
  const number = (value: unknown): number | null => {
    if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'object' || (typeof value === 'string' && !value.trim())) return null;
    const parsed = typeof value === 'string' ? numericInput(value) : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const normalize = (metric: string, value: number, rawUnit: unknown) => {
    const unit = String(rawUnit ?? '').trim();
    const u = unit.toLowerCase();
    const factor = !u ? (['body_fat_pct', 'spo2'].includes(metric) && value <= 1 ? 100 : 1)
      : metric === 'weight_kg' ? ({ kg: 1, lb: 0.45359237, lbs: 0.45359237, g: 0.001, st: 6.35029318 } as Record<string, number>)[u]
      : metric === 'distance_km' ? ({ km: 1, mi: 1.609344, miles: 1.609344, m: 0.001, ft: 0.0003048 } as Record<string, number>)[u]
      : metric === 'active_kcal' ? (unit === 'Cal' ? 1 : ({ kcal: 1, calories: 1, cal: 0.001, kj: 1 / 4.184, j: 1 / 4184 } as Record<string, number>)[u])
      : metric === 'water_ml' ? ({ ml: 1, l: 1000, fl_oz_us: 29.5735295625, floz: 29.5735295625 } as Record<string, number>)[u]
      : metric === 'sleep_hours' ? ({ h: 1, hr: 1, hours: 1, min: 1 / 60, minutes: 1 / 60, s: 1 / 3600, sec: 1 / 3600 } as Record<string, number>)[u]
      : ['bp_sys', 'bp_dia'].includes(metric) ? ({ mmhg: 1, kpa: 7.50062 } as Record<string, number>)[u]
      : metric === 'exercise_min' ? ({ min: 1, minutes: 1, h: 60, hr: 60, s: 1 / 60, sec: 1 / 60 } as Record<string, number>)[u]
      : ['body_fat_pct', 'spo2'].includes(metric) ? ({ '%': 1, percent: 1, fraction: 100, ratio: 100 } as Record<string, number>)[u]
      : null;
    if (factor === undefined) throw new HttpError(400, 'HEALTH_UNIT_UNSUPPORTED', `「${metric}」的单位「${unit}」尚不支持，没有写入本批数据`);
    const converted = factor === null ? value : value * factor;
    if (!Number.isFinite(converted) || (value !== 0 && converted === 0)) throw new HttpError(400, 'HEALTH_METRIC_INVALID', `「${metric}」单位换算后的数值无法表示，没有写入本批数据`);
    return converted;
  };
  if (Array.isArray(body?.items)) {
    for (const i of body.items) {
      if (!i || typeof i !== 'object') continue;
      const value = number(i.value);
      if (value === null) continue;
      const metric = String(i.metric);
      if (!Object.hasOwn(metricInfo, metric)) continue;
      points.push({ metric, value: normalize(metric, value, i.unit), day: ingestDay(i.date ?? i.day), source: typeof i.source === 'string' ? i.source : source, recordedAt: i.recordedAt ?? undefined });
    }
  }
  for (const m of Array.isArray(body?.data?.metrics) ? body.data.metrics : []) {
    if (!m || !Array.isArray(m.data)) continue;
    const map = Object.hasOwn(autoExportNames, m.name) ? autoExportNames[m.name] : undefined;
    if (!map && m.name !== 'blood_pressure') continue;
    for (const d of m.data) {
      if (!d || typeof d !== 'object') {
        if (m.name === 'blood_pressure') throw new HttpError(400, 'HEALTH_METRIC_INVALID', '血压数据点格式无效，没有写入本批数据');
        continue;
      }
      const device = typeof d.source === 'string' ? d.source : source;
      const day = ingestDay(d.date ?? d.endDate ?? d.startDate);
      if (m.name === 'blood_pressure') {
        for (const [metric, raw] of [['bp_sys', d.systolic], ['bp_dia', d.diastolic]] as const) {
          const value = number(raw);
          if (value === null) throw new HttpError(400, 'HEALTH_METRIC_INVALID', `血压记录缺少有效的${metric === 'bp_sys' ? '收缩压' : '舒张压'}数值，没有写入本批数据`);
          points.push({ metric, value: normalize(metric, value, recordUnit(d.units, m.units)), day, source: device });
        }
        continue;
      }
      const metric = map!.metric;
      if (metric === 'sleep_hours') {
        const segment = !d.date && d.startDate && d.endDate;
        if (segment && /awake|in.?bed/i.test(String(d.value ?? ''))) continue;
        let value = number(d.asleep ?? d.totalSleep ?? d.qty);
        if (value === null && segment) value = (Date.parse(d.endDate) - Date.parse(d.startDate)) / 3600000;
        else if (value !== null) value = normalize(metric, value, recordUnit(d.units, m.units));
        if (value === null || !Number.isFinite(value) || value < 0) continue;
        const key = JSON.stringify([day, device]);
        const old = sleepPoints.get(key);
        if (segment && old?.summary) continue;
        sleepPoints.set(key, { metric, value: segment ? (old?.value ?? 0) + value : value, day, source: device, summary: !segment });
      } else {
        const value = number(d.qty ?? d.Avg ?? d.avg);
        if (value !== null) points.push({ metric, value: normalize(metric, value, recordUnit(d.units, m.units)), day, source: device });
      }
    }
  }
  for (const { summary: _summary, ...point } of sleepPoints.values()) points.push(point);
  return points;
}

const csvHeaders: Record<string, string> = Object.fromEntries(Object.entries(metricInfo).flatMap(([k, v]) => [[k, k], [v.label, k]]));
Object.assign(csvHeaders, { weight: 'weight_kg', 体重kg: 'weight_kg', sleep: 'sleep_hours', 睡眠时长: 'sleep_hours', water: 'water_ml', 心率: 'heart_rate', 静息心率: 'resting_hr' });

/** Wide CSV: a date column plus one column per metric (English keys or Chinese labels). */
export function parseCsv(text: string, source: string): MetricPoint[] {
  const rows = readCsvRows(text.replace(/^\uFEFF/, ''));
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim());
  const dateCol = header.findIndex((h) => /^(date|day|日期|时间)$/i.test(h));
  if (dateCol < 0) throw new Error('CSV 需要一列「日期」或 date');
  const points: MetricPoint[] = [];
  for (const row of rows.slice(1)) {
    const cells = row.map((cell) => cell.trim());
    const day = (cells[dateCol] ?? '').replace(/\//g, '-').slice(0, 10);
    header.forEach((h, i) => {
      const metric = csvHeaders[h];
      if (i === dateCol || !metric || cells[i] === '' || cells[i] === undefined) return;
      const raw = cells[i];
      const normalized = /^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw) ? raw.replace(/,/g, '') : /^[-+]?\d+,\d{1,2}$/.test(raw) ? raw.replace(',', '.') : raw;
      const value = numericInput(normalized);
      points.push({ metric, value, day, source });
    });
  }
  return points;
}
