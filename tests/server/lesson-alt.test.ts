import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { settleLesson } from '../../apps/server/src/routes/journal.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 每日复盘的教训 (lesson) may carry `alt` (a rival cause) and `tell` (how to tell it from `why`).
// settleLesson keeps them only when both are present and alt is a genuinely different cause.
// generate is stubbed with vi.spyOn, so no model is called.

const reply = (json: unknown) => ({
  text: JSON.stringify(json),
  json,
  usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  model: { providerId: 'fake', model: 'm', effort: null },
  durationMs: 1,
});

const pickFakeModel = async (db: TestApp['db']) => {
  await db.query("INSERT INTO providers(id,kind,name,location,base_url,models,enabled) VALUES ('fake','openai_compatible','假模型服务','local','http://127.0.0.1:9','[]',true) ON CONFLICT (id) DO NOTHING");
  await db.query("INSERT INTO settings(key,value) VALUES ('models', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ default: { providerId: 'fake', model: 'fake-model', effort: null }, features: {} })]);
};

const RULE = '下次睡前就先把手机放到客厅';
const base = { happened: '睡前又刷手机到一点', gap: '本来想十一点睡', why: '睡前刷手机', rule: RULE };
const TELL = '下次不碰咖啡但照样刷手机，看能不能按时睡';

describe('settleLesson keeps alt and tell', () => {
  it('keeps alt and tell when the rival cause is distinct', () => {
    const out = settleLesson({ ...base, alt: '晚饭喝了咖啡', tell: TELL });
    expect(out).not.toBeNull();
    expect(out!.why).toBe('睡前刷手机');
    expect(out!.alt).toBe('晚饭喝了咖啡');
    expect(out!.tell).toBe(TELL);
  });

  it('drops both when alt equals why', () => {
    const out = settleLesson({ ...base, alt: '睡前刷手机', tell: TELL });
    expect(out).not.toBeNull();
    expect(out).not.toHaveProperty('alt');
    expect(out).not.toHaveProperty('tell');
  });

  it('drops both when alt differs from why only by punctuation or spaces', () => {
    const out = settleLesson({ ...base, alt: '睡前，刷 手机。', tell: TELL });
    expect(out).not.toHaveProperty('alt');
    expect(out).not.toHaveProperty('tell');
  });

  it('drops both when alt contains why', () => {
    const out = settleLesson({ ...base, alt: '晚上躺床上睡前刷手机', tell: TELL });
    expect(out).not.toHaveProperty('alt');
    expect(out).not.toHaveProperty('tell');
  });

  it('drops both when alt is contained in why', () => {
    const out = settleLesson({ ...base, why: '睡前一直刷手机', alt: '刷手机', tell: TELL });
    expect(out).not.toHaveProperty('alt');
    expect(out).not.toHaveProperty('tell');
  });

  it('drops both when tell is missing or blank', () => {
    const missing = settleLesson({ ...base, alt: '晚饭喝了咖啡' });
    expect(missing).not.toHaveProperty('alt');
    expect(missing).not.toHaveProperty('tell');
    const blank = settleLesson({ ...base, alt: '晚饭喝了咖啡', tell: '   ' });
    expect(blank).not.toHaveProperty('alt');
    expect(blank).not.toHaveProperty('tell');
  });

  it('drops both when alt is missing', () => {
    const out = settleLesson({ ...base, tell: TELL });
    expect(out).not.toHaveProperty('alt');
    expect(out).not.toHaveProperty('tell');
  });

  it('leaves the rest of the lesson unaffected', () => {
    const withAlt = settleLesson({ ...base, alt: '晚饭喝了咖啡', tell: TELL });
    const without = settleLesson({ ...base });
    expect(withAlt).toEqual({ ...without, alt: '晚饭喝了咖啡', tell: TELL });
  });

  it('rejects a non-actionable rule (null) regardless of alt', () => {
    expect(settleLesson({ ...base, rule: '要更自律', alt: '晚饭喝了咖啡', tell: TELL })).toBeNull();
    expect(settleLesson({ ...base, rule: '要更自律' })).toBeNull();
  });

  it('cuts alt and tell to 200 characters', () => {
    const out = settleLesson({ ...base, alt: `  ${'甲'.repeat(250)}  `, tell: `  ${'乙'.repeat(250)}  ` });
    expect(out!.alt).toBe('甲'.repeat(200));
    expect(out!.tell).toBe('乙'.repeat(200));
  });
});

describe('reflection route stores alt and tell', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await setupTestApp({ prefix: 'sunos_lesson_alt' });
    await pickFakeModel(t.db);
  });

  afterAll(async () => {
    await t?.close();
  });

  it('stores alt and tell in data.lesson when the stub gives a distinct rival cause', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply({
      markdown: '# 复盘 alt', lesson: { ...base, alt: '晚饭喝了咖啡', tell: TELL },
    }) as any);
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-20' });
      expect(res.status).toBe(200);
      expect(res.body.data.lesson).toEqual({ ...base, alt: '晚饭喝了咖啡', tell: TELL });
      const system: string = spy.mock.calls[0][0].system;
      expect(system).toContain('alt');
      expect(system).toContain('tell');
    } finally {
      spy.mockRestore();
    }
  });

  it('lacks alt and tell in data.lesson when alt repeats why', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply({
      markdown: '# 复盘 重复', lesson: { ...base, alt: '睡前刷手机', tell: TELL },
    }) as any);
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-21' });
      expect(res.status).toBe(200);
      expect(res.body.data.lesson).toEqual(base);
      expect(res.body.data.lesson).not.toHaveProperty('alt');
      expect(res.body.data.lesson).not.toHaveProperty('tell');
    } finally {
      spy.mockRestore();
    }
  });
});
