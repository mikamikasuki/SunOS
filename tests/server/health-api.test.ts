import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Every model call is stubbed on the live AiService; the stub answers by feature.
let t: TestApp;
const previousObjectStoreDir = process.env.OBJECT_STORE_DIR;
let testObjectStoreDir: string | undefined;
const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PHOTO_JSON = {
  mealName: '牛肉面', items: [{ name: '牛肉面', amount: '1 碗', kcal: 600, proteinG: 30, carbsG: 70, fatG: 20 }],
  kcal: 600, proteinG: 30, carbsG: 70, fatG: 20, fiberG: 4, confidence: 'medium', tips: '可以少喝汤', isFood: true,
};
const REPORT_JSON = {
  score: 72, headline: '整体稳定', summary: '总结', highlights: ['睡眠稳定'], concerns: [{ title: '饮水少', detail: '偏少', level: 'info' }],
  recommendations: [{ area: '饮食', title: '多喝水', action: '每天 2000ml', why: '基础' }], sections: { nutrition: 'a', activity: 'b', sleep: 'c', recovery: 'd' }, sunView: '身体是基础设施',
};

beforeAll(async () => {
  testObjectStoreDir = mkdtempSync(join(tmpdir(), 'sunos-test-assets-'));
  process.env.OBJECT_STORE_DIR = testObjectStoreDir;
  try {
    t = await setupTestApp();
    vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.feature === 'health.photo') return reply(PHOTO_JSON) as any;
      if (req.feature === 'health') return reply(REPORT_JSON) as any;
      throw new Error(`unexpected feature ${req.feature}`);
    });
  } catch (error) {
    restoreTestAssets();
    throw error;
  }
}, 120_000);
afterAll(async () => {
  vi.restoreAllMocks();
  try { await t?.close(); } finally { restoreTestAssets(); }
});

function restoreTestAssets() {
  if (previousObjectStoreDir === undefined) delete process.env.OBJECT_STORE_DIR;
  else process.env.OBJECT_STORE_DIR = previousObjectStoreDir;
  if (testObjectStoreDir) {
    const cleanedDir = testObjectStoreDir;
    rmSync(cleanedDir, { recursive: true, force: true });
    expect(existsSync(cleanedDir)).toBe(false);
  }
  testObjectStoreDir = undefined;
}

const TODAY = today();

async function pollImport(id: string, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await t.call('GET', '/api/health/imports');
    const job = res.body.items.find((i: any) => i.id === id);
    if (job && job.status !== 'running') return job;
    if (Date.now() > deadline) throw new Error(`import ${id} still running`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('health profile', () => {
  it('GET profile without data returns null BMR and the 2000 kcal fallback', async () => {
    const res = await t.call('GET', '/api/health/profile');
    expect(res.status).toBe(200);
    expect(res.body.targets.bmr).toBeNull();
    expect(res.body.targets.kcal).toBe(2000);
    expect(res.body.activities.length).toBeGreaterThanOrEqual(20);
  });

  it('PUT profile stores it, returns targets, and writes today\'s weight', async () => {
    const put = await t.call('PUT', '/api/health/profile', { sex: 'male', birthYear: 1990, heightCm: 175, weightKg: 70, activityLevel: 'moderate', goal: 'lose' });
    expect(put.status).toBe(200);
    const age = new Date().getFullYear() - 1990;
    const bmr = Math.round(10 * 70 + 6.25 * 175 - 5 * age + 5);
    expect(put.body.targets.bmr).toBe(bmr);
    expect(put.body.targets.kcal).toBe(Math.round(bmr * 1.55) - 500);
    const get = await t.call('GET', '/api/health/profile');
    expect(get.body.profile).toMatchObject({ sex: 'male', heightCm: 175, goal: 'lose' });
    const w = await t.db.query("SELECT value FROM health_metrics WHERE metric='weight_kg' AND day=$1 AND source='manual'", [TODAY]);
    expect(Number(w.rows[0].value)).toBe(70);
  });

  it('PUT profile rejects out-of-range values with 400', async () => {
    expect((await t.call('PUT', '/api/health/profile', { birthYear: 1800 })).status).toBe(400);
    expect((await t.call('PUT', '/api/health/profile', { activityLevel: 'extreme' })).status).toBe(400);
  });
});

describe('health metrics and dashboard', () => {
  it('POST ingest saves date-less Health Auto Export sleep segments', async () => {
    const day = addDays(TODAY, -32);
    const res = await t.call('POST', '/api/health/ingest', {
      data: { metrics: [{
        name: 'sleep_analysis',
        units: 'hr',
        data: [
          { startDate: `${day} 01:00:00`, endDate: `${day} 03:00:00`, qty: 2, value: 'HKCategoryValueSleepAnalysisAsleepDeep' },
          { startDate: `${day} 03:00:00`, endDate: `${day} 09:00:00`, qty: 6, value: 'HKCategoryValueSleepAnalysisAsleepCore' },
        ],
      }] },
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ received: 1, saved: 1 });
    const row = await t.db.query(
      "SELECT value FROM health_metrics WHERE metric='sleep_hours' AND day=$1 AND source='auto'",
      [day],
    );
    expect(row.rows[0].value).toBe(8);

    const dashboard = await t.call('GET', '/api/health/dashboard?days=60');
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.days.find((entry: any) => entry.date === day).sleepHours).toBe(8);
  });

  it('POST ingest saves Health Auto Export blood pressure readings', async () => {
    const day = addDays(TODAY, -31);
    const res = await t.call('POST', '/api/health/ingest', {
      data: { metrics: [{
        name: 'blood_pressure',
        units: 'mmHg',
        data: [{ date: day, systolic: 128, diastolic: 82 }],
      }] },
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ received: 2, saved: 2 });
    const rows = await t.db.query(
      "SELECT metric, source, value FROM health_metrics WHERE day=$1 AND metric IN ('bp_sys', 'bp_dia') ORDER BY metric",
      [day],
    );
    expect(rows.rows).toEqual([
      { metric: 'bp_dia', source: 'auto', value: 82 },
      { metric: 'bp_sys', source: 'auto', value: 128 },
    ]);
  });

  it('POST ingest preserves same-day step records from distinct Health Auto Export sources', async () => {
    const day = addDays(TODAY, -30);
    const res = await t.call('POST', '/api/health/ingest', {
      data: { metrics: [{
        name: 'step_count',
        units: 'count',
        data: [
          { date: day, qty: 6000, source: 'Apple Watch' },
          { date: day, qty: 5000, source: 'iPhone' },
        ],
      }] },
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ received: 2, saved: 2 });
    const rows = await t.db.query(
      "SELECT source, value FROM health_metrics WHERE metric='steps' AND day=$1 ORDER BY source",
      [day],
    );
    expect(rows.rows).toEqual([
      { source: 'Apple Watch', value: 6000 },
      { source: 'iPhone', value: 5000 },
    ]);

    const dashboard = await t.call('GET', '/api/health/dashboard?days=60');
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.days.find((entry: any) => entry.date === day).steps).toBe(6000);
  });

  it('POST metrics preserves concurrent add:true water increments for the same date', async () => {
    const day = addDays(TODAY, -17);
    const [first, second] = await Promise.all([
      t.call('POST', '/api/health/metrics', { items: [{ metric: 'water_ml', value: 175, date: day, add: true }] }),
      t.call('POST', '/api/health/metrics', { items: [{ metric: 'water_ml', value: 260, date: day, add: true }] }),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const row = await t.db.query("SELECT value FROM health_metrics WHERE metric='water_ml' AND day=$1 AND source='manual'", [day]);
    expect(Number(row.rows[0].value)).toBe(435);
  });

  it('POST metrics with add:true accumulates water on the same day', async () => {
    expect((await t.call('POST', '/api/health/metrics', { items: [{ metric: 'water_ml', value: 250, add: true }] })).status).toBe(200);
    expect((await t.call('POST', '/api/health/metrics', { items: [{ metric: 'water_ml', value: 300, add: true }] })).status).toBe(200);
    const row = await t.db.query("SELECT value FROM health_metrics WHERE metric='water_ml' AND day=$1 AND source='manual'", [TODAY]);
    expect(Number(row.rows[0].value)).toBe(550);
  });

  it('POST metrics without add replaces the value', async () => {
    await t.call('POST', '/api/health/metrics', { items: [{ metric: 'steps', value: 1000 }] });
    await t.call('POST', '/api/health/metrics', { items: [{ metric: 'steps', value: 4000 }] });
    const row = await t.db.query("SELECT value FROM health_metrics WHERE metric='steps' AND day=$1 AND source='manual'", [TODAY]);
    expect(Number(row.rows[0].value)).toBe(4000);
  });

  it('POST metrics rejects an unknown body', async () => {
    expect((await t.call('POST', '/api/health/metrics', { items: [] })).status).toBe(400);
  });

  it('GET dashboard aggregates meals, workouts, sleep and metrics into today and days[]', async () => {
    await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'meal','午饭',$2),($1,'meal','晚饭',$3)", [
      TODAY, JSON.stringify({ kcal: 600, proteinG: 30, carbsG: 70, fatG: 20 }), JSON.stringify({ kcal: 500, proteinG: 25, carbsG: 50, fatG: 15 }),
    ]);
    await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'workout','30 分钟',$2)", [TODAY, JSON.stringify({ activity: 'running', minutes: 30 })]);
    await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'sleep','睡眠',$2)", [TODAY, JSON.stringify({ hours: 7.5 })]);
    const res = await t.call('GET', '/api/health/dashboard?days=7');
    expect(res.status).toBe(200);
    expect(res.body.days).toHaveLength(7);
    expect(res.body.today).toMatchObject({ date: TODAY, kcalIn: 1100, proteinG: 55, meals: 2, exerciseMin: 30, sleepHours: 7.5, waterMl: 550, steps: 4000 });
    expect(typeof res.body.score.total).toBe('number');
    expect(res.body.days.at(-1).date).toBe(TODAY);
    expect(res.body.targets.kcal).toBeGreaterThan(0);
    expect(res.body.week.exerciseMin).toBeGreaterThanOrEqual(30);
    expect(res.body.meals).toHaveLength(2);
    expect(res.body.workouts.length).toBeGreaterThanOrEqual(1);
    expect(res.body.report).toBeNull();
  });

  it('GET dashboard clamps the day window to at least 7 days', async () => {
    const res = await t.call('GET', '/api/health/dashboard?days=1');
    expect(res.body.days).toHaveLength(7);
    expect(res.body.days[0].date).toBe(addDays(TODAY, -6));
  });
});

describe('health CSV import and the import log', () => {
  it('POST import/csv stores points and logs the import', async () => {
    const res = await t.call('POST', '/api/health/import/csv', { text: '日期,体重,静息心率\n2026-10-01,69.5,60\n2026-10-02,69.2,59' });
    expect(res.status).toBe(200);
    expect(res.body.saved).toBe(4);
    const list = await t.call('GET', '/api/health/imports');
    expect(list.body.items.some((i: any) => i.source === 'csv' && i.status === 'done')).toBe(true);
  });

  it('POST import/csv without a date column returns 400', async () => {
    const res = await t.call('POST', '/api/health/import/csv', { text: 'steps,weight\n8000,70' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('CSV_INVALID');
  });
});

describe('health Apple export import over HTTP', () => {
  it('POST import/apple takes a raw XML body and finishes in the background', async () => {
    const day = addDays(TODAY, -2);
    const xml = `<?xml version="1.0"?>\n<HealthData>\n <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Watch" unit="count" startDate="${day} 08:00:00 +0800" endDate="${day} 08:10:00 +0800" value="4321"/>\n</HealthData>`;
    const res = await t.call('POST', '/api/health/import/apple?name=export.xml', xml, { 'content-type': 'application/xml' });
    expect(res.status).toBe(200);
    const job = await pollImport(res.body.id);
    expect(job.status).toBe('done');
    expect(job.stats.metrics.steps).toBe(1);
    const row = await t.db.query("SELECT value FROM health_metrics WHERE metric='steps' AND day=$1", [day]);
    expect(Number(row.rows[0].value)).toBe(4321);
  });

  it('POST import/apple accepts concurrent exports with the same metric and date from distinct sources', async () => {
    const day = addDays(TODAY, -3);
    const makeXml = (sourceName: string, value: number) => `<?xml version="1.0"?>\n<HealthData>\n <Record type="HKQuantityTypeIdentifierStepCount" sourceName="${sourceName}" unit="count" startDate="${day} 08:00:00 +0800" endDate="${day} 08:10:00 +0800" value="${value}"/>\n</HealthData>`;
    const [first, second] = await Promise.all([
      t.call('POST', '/api/health/import/apple?name=export.xml', makeXml('Watch A', 6100), { 'content-type': 'application/xml' }),
      t.call('POST', '/api/health/import/apple?name=export.xml', makeXml('Watch B', 7200), { 'content-type': 'application/xml' }),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.id).not.toBe(second.body.id);
    const [firstJob, secondJob] = await Promise.all([pollImport(first.body.id), pollImport(second.body.id)]);
    expect(firstJob.status).toBe('done');
    expect(secondJob.status).toBe('done');

    const rows = await t.db.query(
      "SELECT source, value FROM health_metrics WHERE metric='steps' AND day=$1 AND source IN ('apple:Watch A','apple:Watch B') ORDER BY source",
      [day],
    );
    expect(rows.rows).toEqual([
      { source: 'apple:Watch A', value: 6100 },
      { source: 'apple:Watch B', value: 7200 },
    ]);
  });

  it('a file that is not a zip at all is refused up front, and no import is recorded', async () => {
    const before = (await t.call('GET', '/api/health/imports')).body;
    const res = await t.call('POST', '/api/health/import/apple?name=export.zip', 'not a zip at all', { 'content-type': 'application/zip' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('APPLE_FILE_INVALID');
    expect((await t.call('GET', '/api/health/imports')).body).toEqual(before);
  });

  it('a broken zip (right signature, wrong contents) is reported as a failed import, not a crash', async () => {
    const res = await t.call('POST', '/api/health/import/apple?name=export.zip', 'PK\x03\x04 then garbage, not a real archive', { 'content-type': 'application/zip' });
    expect(res.status).toBe(200);
    const job = await pollImport(res.body.id);
    expect(job.status).toBe('failed');
    expect(job.error).toBeTruthy();
  });
});

describe('meal photo', () => {
  it('stores the image as an asset and GET /api/assets/:id returns the bytes with the right type', async () => {
    const generate = vi.mocked(t.ctx.ai.generate);
    generate.mockClear();
    const res = await t.call('POST', '/api/health/meals/photo', { image: `data:image/png;base64,${PNG_1PX}`, note: '半份' });
    expect(res.status).toBe(200);
    expect(res.body.assetId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.mealName).toBe('牛肉面');
    const call = generate.mock.calls.find((c) => (c[0] as any).feature === 'health.photo')![0] as any;
    expect(call.images).toHaveLength(1);
    expect(call.images[0].mime).toBe('image/png');
    expect(call.images[0].base64).toBeTruthy();
    const aiImage = await sharp(Buffer.from(call.images[0].base64, 'base64')).metadata();
    expect(aiImage.format).toBe('png');
    expect(aiImage.width).toBeGreaterThan(0);
    expect(aiImage.height).toBeGreaterThan(0);

    const asset = await t.app.inject({ method: 'GET', url: `/api/assets/${res.body.assetId}`, remoteAddress: '127.0.0.1' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toBe('image/png');
    const assetBytes = Buffer.from(asset.rawPayload);
    expect(assetBytes).toEqual(Buffer.from(PNG_1PX, 'base64'));
  });

  it('a non-image data URL is rejected with 400 IMAGE_INVALID', async () => {
    const res = await t.call('POST', '/api/health/meals/photo', { image: `data:text/plain;base64,${'A'.repeat(120)}` });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IMAGE_INVALID');
  });

  it('an unknown asset id returns 404', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/assets/00000000-0000-4000-8000-000000000000', remoteAddress: '127.0.0.1' });
    expect(res.statusCode).toBe(404);
  });
});

describe('workout estimate and reports', () => {
  it('POST workouts/estimate returns kcal that grows with minutes', async () => {
    const a = await t.call('POST', '/api/health/workouts/estimate', { activity: 'running', minutes: 20, intensity: 3 });
    const b = await t.call('POST', '/api/health/workouts/estimate', { activity: 'running', minutes: 40, intensity: 3 });
    expect(a.body.kcal).toBeGreaterThan(0);
    expect(b.body.kcal).toBeGreaterThan(a.body.kcal);
  });

  it('POST report stores the stubbed report, GET /reports lists it and dashboard.report shows it', async () => {
    const res = await t.call('POST', '/api/health/report', { range: 'week' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'week', score: 72, headline: '整体稳定' });
    const list = await t.call('GET', '/api/health/reports');
    expect(list.body.items[0]).toMatchObject({ id: res.body.id, kind: 'week', headline: '整体稳定', score: 72 });
    const dash = await t.call('GET', '/api/health/dashboard');
    expect(dash.body.report).toMatchObject({ id: res.body.id, headline: '整体稳定' });
  });
});
