import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importAppleXml, parseCsv, parseIngest } from '../../apps/server/src/health/imports.js';
import { aggregateDays } from '../../apps/server/src/routes/health.js';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { await t?.close(); });

const D = addDays(today(), -3);
const OLD = addDays(today(), -800);
const PREV = addDays(D, -1);
const xml = (s: string) => Readable.from([s]);

const EXPORT = `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="zh_CN">
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="iPhone" unit="count" startDate="${D} 09:00:00 +0800" endDate="${D} 09:10:00 +0800" value="5000"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Watch" unit="count" startDate="${D} 09:00:00 +0800" endDate="${D} 21:00:00 +0800" value="6000"/>
 <Record type="HKQuantityTypeIdentifierRestingHeartRate" sourceName="Watch" unit="count/min" startDate="${D} 06:00:00 +0800" endDate="${D} 06:00:00 +0800" value="58"/>
 <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Scale" unit="lb" startDate="${D} 07:00:00 +0800" endDate="${D} 07:00:00 +0800" value="154.3"/>
 <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Watch" startDate="${PREV} 23:00:00 +0800" endDate="${D} 03:00:00 +0800" value="HKCategoryValueSleepAnalysisAsleepCore"/>
 <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Watch" startDate="${D} 03:00:00 +0800" endDate="${D} 07:00:00 +0800" value="HKCategoryValueSleepAnalysisAsleepDeep"/>
 <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Watch" startDate="${PREV} 22:30:00 +0800" endDate="${PREV} 23:00:00 +0800" value="HKCategoryValueSleepAnalysisInBed"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="iPhone" unit="count" startDate="${OLD} 09:00:00 +0800" endDate="${OLD} 09:10:00 +0800" value="99999"/>
 <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" startDate="${D} 07:00:00 +0800" endDate="${D} 07:30:00 +0800" sourceName="Watch">
  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="250" unit="kcal"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="5.2" unit="km"/>
 </Workout>
</HealthData>`;

async function metricRows(metric: string) {
  return (await t.db.query('SELECT value, source, day FROM health_metrics WHERE metric=$1 AND day=$2 ORDER BY source', [metric, D])).rows;
}

describe('health imports: Apple Health XML', () => {
  let first: any;

  it('imports the synthetic export and reports stats', async () => {
    first = await importAppleXml(t.db, xml(EXPORT));
    expect(first.workouts).toBe(1);
    expect(first.records).toBeGreaterThan(0);
    expect(first.skipped).toBeGreaterThanOrEqual(1);
  });

  it('keeps step records per source rather than summing devices', async () => {
    const steps = await metricRows('steps');
    expect(steps.map((r: any) => [r.source, Number(r.value)])).toEqual([['apple:Watch', 6000], ['apple:iPhone', 5000]]);
  });

  it('dashboard aggregate takes the largest source for steps (6000, not 11000)', async () => {
    const [day] = await aggregateDays(t.db, D, D);
    expect(day.steps).toBe(6000);
  });

  it('stores resting heart rate and converts body mass from lb to kg', async () => {
    expect(Number((await metricRows('resting_hr'))[0].value)).toBe(58);
    const weight = Number((await metricRows('weight_kg'))[0].value);
    expect(weight).toBeCloseTo(154.3 * 0.4536, 1);
  });

  it('sums Asleep segments only (InBed ignored): 4h + 4h = 8h', async () => {
    expect(Number((await metricRows('sleep_hours'))[0].value)).toBeCloseTo(8, 5);
    const [day] = await aggregateDays(t.db, D, D);
    expect(day.sleepHours).toBeCloseTo(8, 5);
  });

  it('records the workout as one journal entry with kcal and distance from WorkoutStatistics', async () => {
    const entries = (await t.db.query("SELECT data FROM journal_entries WHERE kind='workout' AND entry_date=$1", [D])).rows;
    expect(entries).toHaveLength(1);
    expect(entries[0].data).toMatchObject({ activity: 'running', minutes: 30, kcal: 250, distanceKm: 5.2, source: 'apple' });
  });

  it('re-importing the same export does not duplicate the workout', async () => {
    const again = await importAppleXml(t.db, xml(EXPORT));
    expect(again.workouts).toBe(0);
    const entries = (await t.db.query("SELECT id FROM journal_entries WHERE kind='workout' AND entry_date=$1", [D])).rows;
    expect(entries).toHaveLength(1);
  });

  it('re-importing upserts metrics instead of duplicating rows', async () => {
    expect(await metricRows('steps')).toHaveLength(2);
  });

  it('skips records older than the since window', async () => {
    const old = await t.db.query('SELECT 1 FROM health_metrics WHERE day=$1', [OLD]);
    expect(old.rowCount).toBe(0);
  });
});

describe('health imports: CSV', () => {
  it('parses Chinese headers and skips empty cells', () => {
    const points = parseCsv('日期,体重,静息心率,饮水\n2026-10-20,70.5,58,2000\n2026/10/21,71,,1500', 'csv');
    const find = (metric: string, day: string) => points.find((p) => p.metric === metric && p.day === day);
    expect(find('weight_kg', '2026-10-20')?.value).toBe(70.5);
    expect(find('resting_hr', '2026-10-20')?.value).toBe(58);
    expect(find('water_ml', '2026-10-20')?.value).toBe(2000);
    expect(find('weight_kg', '2026-10-21')?.value).toBe(71);
    expect(points.some((p) => p.metric === 'resting_hr' && p.day === '2026-10-21')).toBe(false);
  });

  it('accepts English metric keys and the date header in English', () => {
    const points = parseCsv('date,steps,weight_kg\n2026-10-20,8000,70', 'csv');
    expect(points.map((p) => p.metric).sort()).toEqual(['steps', 'weight_kg']);
  });

  it('throws when there is no date column', () => {
    expect(() => parseCsv('步数,体重\n8000,70', 'csv')).toThrow(/日期|date/);
  });
});

describe('health imports: push ingest shapes', () => {
  it('converts a Health Auto Export body-mass value from pounds to kilograms', () => {
    const points = parseIngest({
      data: { metrics: [
        { name: 'weight_body_mass', units: 'lb', data: [{ date: '2026-10-22 00:00:00 +0800', qty: 154 }] },
      ] },
    }, 'auto');

    expect(points).toHaveLength(1);
    expect(points[0].metric).toBe('weight_kg');
    expect(points[0].day).toBe('2026-10-22');
    expect(points[0].source).toBe('auto');
    expect(points[0].value).toBeCloseTo(69.853225, 5);
  });

  it('parses a Health Auto Export payload with unit conversion and sleep', () => {
    const points = parseIngest({
      data: { metrics: [
        { name: 'step_count', units: 'count', data: [{ date: '2026-10-20 00:00:00 +0800', qty: 8000 }] },
        { name: 'walking_running_distance', units: 'mi', data: [{ date: '2026-10-20 00:00:00 +0800', qty: 2 }] },
        { name: 'sleep_analysis', units: 'hr', data: [{ date: '2026-10-20 00:00:00 +0800', asleep: 7.2, totalSleep: 7.2 }] },
        { name: 'not_a_metric', data: [{ date: '2026-10-20', qty: 1 }] },
      ] },
    }, 'auto');
    expect(points.find((p) => p.metric === 'steps')).toMatchObject({ value: 8000, day: '2026-10-20', source: 'auto' });
    expect(points.find((p) => p.metric === 'distance_km')!.value).toBeCloseTo(3.218688, 6);
    expect(points.find((p) => p.metric === 'sleep_hours')!.value).toBeCloseTo(7.2, 5);
    expect(points.some((p) => p.metric === 'not_a_metric')).toBe(false);
  });

  it('parses the simple items shape and keeps a per-item source', () => {
    const points = parseIngest({ items: [
      { metric: 'water_ml', value: 500, date: '2026-10-20' },
      { metric: 'weight_kg', value: 70, date: '2026-10-20', source: 'scale' },
    ] }, 'shortcut');
    expect(points).toEqual([
      expect.objectContaining({ metric: 'water_ml', value: 500, day: '2026-10-20', source: 'shortcut' }),
      expect.objectContaining({ metric: 'weight_kg', value: 70, day: '2026-10-20', source: 'scale' }),
    ]);
  });

  it('returns no points for an empty or unknown body', () => {
    expect(parseIngest({}, 'x')).toEqual([]);
    expect(parseIngest(null, 'x')).toEqual([]);
  });
});
