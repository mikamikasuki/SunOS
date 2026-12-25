import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChatAgent } from '../../apps/server/src/chat/agent.js';
import { settleLesson } from '../../apps/server/src/routes/journal.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 每日复盘的教训 (lesson): settleLesson keeps only rules that can be acted on, and the reflection route stores them.
// generate is stubbed with vi.spyOn, so no model is called.

const reply = (json: unknown) => ({
  text: JSON.stringify(json),
  json,
  usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  model: { providerId: 'fake', model: 'm', effort: null },
  durationMs: 1,
});

// The journal feature needs a selected model; the stubbed generate never reaches a provider.
const pickFakeModel = async (db: TestApp['db']) => {
  await db.query("INSERT INTO providers(id,kind,name,location,base_url,models,enabled) VALUES ('fake','openai_compatible','假模型服务','local','http://127.0.0.1:9','[]',true) ON CONFLICT (id) DO NOTHING");
  await db.query("INSERT INTO settings(key,value) VALUES ('models', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ default: { providerId: 'fake', model: 'fake-model', effort: null }, features: {} })]);
};

const lesson = (rule: string, over: Record<string, string> = {}) => ({
  happened: '周一晚上又刷到凌晨一点', gap: '本来想 11 点前睡', why: '睡前没有放下手机的动作', rule, ...over,
});

describe('settleLesson', () => {
  it('returns null for non-object input', () => {
    expect(settleLesson(null)).toBeNull();
    expect(settleLesson(undefined)).toBeNull();
    expect(settleLesson('下次就先睡觉')).toBeNull();
    expect(settleLesson(42)).toBeNull();
  });

  it('returns null when happened or rule is missing or blank', () => {
    expect(settleLesson({ gap: 'g', why: 'w', rule: '下次周日晚上就先把周一的三件事写好' })).toBeNull();
    expect(settleLesson({ happened: 'h', gap: 'g', why: 'w' })).toBeNull();
    expect(settleLesson({ happened: '   ', gap: 'g', why: 'w', rule: '下次周日晚上就先把周一的三件事写好' })).toBeNull();
  });

  it.each([
    '下次周日晚上就先把周一的三件事写好',
    '如果连续两天睡不到 7 小时，就取消晚上的加班',
    '当花费超过 500 元先等 24 小时再买',
  ])('keeps the actionable rule %s', (rule) => {
    const out = settleLesson(lesson(rule));
    expect(out).not.toBeNull();
    expect(out!.rule).toBe(rule);
  });

  it.each(['要更自律', '多运动', '保持好心态'])('drops the slogan rule %s', (rule) => {
    expect(settleLesson(lesson(rule))).toBeNull();
  });

  it('trims every field and clips rule to 160 and the others to 200 characters', () => {
    const rule = '下次就先把' + '做'.repeat(300);
    const out = settleLesson({
      happened: `  ${'甲'.repeat(250)}  `,
      gap: `  ${'乙'.repeat(250)}  `,
      why: `  ${'丙'.repeat(250)}  `,
      rule: `  ${rule}  `,
    });
    expect(out).not.toBeNull();
    expect(out!.happened).toBe('甲'.repeat(200));
    expect(out!.gap).toBe('乙'.repeat(200));
    expect(out!.why).toBe('丙'.repeat(200));
    expect(out!.rule).toBe(rule.slice(0, 160));
    expect(out!.rule.length).toBe(160);
  });

  it('trims surrounding whitespace before storing', () => {
    const out = settleLesson({ happened: '  熬夜  ', gap: ' 差 ', why: ' 手机 ', rule: '  下次睡前就先把手机放到客厅  ' });
    expect(out).toEqual({ happened: '熬夜', gap: '差', why: '手机', rule: '下次睡前就先把手机放到客厅' });
  });
});

describe('reflection route and lessons', () => {
  let t: TestApp;
  const DAY = '2026-11-10';
  const NEXT = '2026-11-11';

  beforeAll(async () => {
    t = await setupTestApp({ prefix: 'sunos_review_lessons' });
    await pickFakeModel(t.db);
  });

  afterAll(async () => {
    await t?.close();
  });

  it('stores the markdown as body and the lesson in data when the rule is actionable', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply({
      markdown: '# 复盘\n\n今天睡得晚，明天先从一件小事接上。',
      lesson: lesson('下次周日晚上就先把周一的三件事写好'),
    }) as any);
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: DAY });
      expect(res.status).toBe(200);
      expect(res.body.kind).toBe('reflection');
      expect(res.body.body).toBe('# 复盘\n\n今天睡得晚，明天先从一件小事接上。');
      expect(res.body.data.lesson).toEqual({
        happened: '周一晚上又刷到凌晨一点', gap: '本来想 11 点前睡', why: '睡前没有放下手机的动作', rule: '下次周日晚上就先把周一的三件事写好',
      });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0].schema).toBeTruthy();
      expect(spy.mock.calls[0][0].schema.required).toEqual(['markdown', 'lesson']);
    } finally {
      spy.mockRestore();
    }
  });

  it('stores no lesson when the stub returns a slogan rule', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply({
      markdown: '# 复盘 slogan', lesson: lesson('要更自律'),
    }) as any);
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-12' });
      expect(res.status).toBe(200);
      expect(res.body.body).toBe('# 复盘 slogan');
      expect(res.body.data.lesson).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('stores no lesson when the stub returns lesson null, and still saves the body', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply({
      markdown: '# 复盘 无教训', lesson: null,
    }) as any);
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-13' });
      expect(res.status).toBe(200);
      expect(res.body.body).toBe('# 复盘 无教训');
      expect(res.body.data.lesson).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('falls back to the raw text as body when json has no markdown', async () => {
    const raw = 'plain text reflection without json markdown';
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => ({
      text: raw, json: { lesson: null }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1,
    }) as any);
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-14' });
      expect(res.status).toBe(200);
      expect(res.body.body).toBe(raw);
    } finally {
      spy.mockRestore();
    }
  });

  it('puts earlier stored rules in the next prompt', async () => {
    // Older reflection with a lesson, inserted directly.
    await t.db.query(
      "INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','每日复盘','旧复盘',$2)",
      ['2026-11-01', JSON.stringify({ reflectionInputKey: 'old-rule-key', lesson: lesson('如果连续两天睡不到 7 小时，就取消晚上的加班') })],
    );
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply({ markdown: '# 新复盘', lesson: null }) as any);
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: NEXT });
      expect(res.status).toBe(200);
      const prompt: string = spy.mock.calls[0][0].prompt;
      expect(prompt).toContain('以前复盘总结的规则');
      expect(prompt).toContain('如果连续两天睡不到 7 小时，就取消晚上的加班');
    } finally {
      spy.mockRestore();
    }
  });

  it('omits the earlier-rules section when there are no earlier rules', async () => {
    const fresh = await setupTestApp({ prefix: 'sunos_review_norules' });
    await pickFakeModel(fresh.db);
    const spy = vi.spyOn(fresh.ctx.ai, 'generate').mockImplementation(async () => reply({ markdown: '# 第一次复盘', lesson: null }) as any);
    try {
      const res = await fresh.call('POST', '/api/journal/reflect', { date: DAY });
      expect(res.status).toBe(200);
      const prompt: string = spy.mock.calls[0][0].prompt;
      expect(prompt).not.toContain('以前复盘总结的规则');
      expect(prompt).not.toContain('下次周日晚上就先把周一的三件事写好');
    } finally {
      spy.mockRestore();
      await fresh.close();
    }
  });

  it('GET /api/journal/lessons lists lessons newest first with day and fields, skipping reflections without one', async () => {
    const lessons = await setupTestApp({ prefix: 'sunos_review_list' });
    try {
      await lessons.db.query(
        "INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','每日复盘','a',$2),($3,'reflection','每日复盘','b',$4),($5,'reflection','每日复盘','c',$6)",
        [
          '2026-11-01', JSON.stringify({ lesson: lesson('下次周日晚上就先把周一的三件事写好') }),
          '2026-11-03', JSON.stringify({}),
          '2026-11-05', JSON.stringify({ lesson: lesson('当花费超过 500 元先等 24 小时再买') }),
        ],
      );
      const res = await lessons.call('GET', '/api/journal/lessons');
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(2);
      expect(res.body.items[0]).toEqual({
        day: '2026-11-05', happened: '周一晚上又刷到凌晨一点', gap: '本来想 11 点前睡', why: '睡前没有放下手机的动作', rule: '当花费超过 500 元先等 24 小时再买',
        // Added 2026-11-16: how often the rule was broken again afterwards; 0 when no review recorded a repeat.
        broken: 0,
      });
      expect(res.body.items[1].day).toBe('2026-11-01');
      expect(res.body.items[1].rule).toBe('下次周日晚上就先把周一的三件事写好');
    } finally {
      await lessons.close();
    }
  });
});

describe('ChatAgent lessonsNote', () => {
  let gate: TestApp;

  beforeAll(async () => {
    gate = await setupTestApp({ prefix: 'sunos_review_chat' });
  });

  afterAll(async () => {
    await gate?.close();
  });

  it('returns an empty string with no lessons', async () => {
    // ChatAgent is built with null AI and engine: lessonsNote only reads the database.
    const agent = new ChatAgent(gate.db, null as any, null as any);
    const note = await (agent as any).lessonsNote();
    expect(note).toBe('');
  });

  it('includes the user lesson rules when lessons exist', async () => {
    await gate.db.query(
      "INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','每日复盘','x',$2)",
      ['2026-11-07', JSON.stringify({ lesson: lesson('当花费超过 500 元先等 24 小时再买') })],
    );
    const agent = new ChatAgent(gate.db, null as any, null as any);
    const note: string = await (agent as any).lessonsNote();
    expect(note).toContain('用户自己复盘总结的规则');
    expect(note).toContain('当花费超过 500 元先等 24 小时再买');
    expect(note).toContain('2026-11-07');
  });
});

// Haiku's test run (2026-11-14) noted that the concrete rule 「下次就先关手机」 was dropped as a slogan.
describe('settleLesson accepts a short concrete rule', () => {
  it('keeps 「下次就先关手机」 and still drops slogans', async () => {
    const { settleLesson } = await import('../../apps/server/src/routes/journal.js');
    const base = { happened: '睡前刷手机到一点', gap: '想十一点睡', why: '手机在床边' };
    expect(settleLesson({ ...base, rule: '下次就先关手机' })?.rule).toBe('下次就先关手机');
    for (const slogan of ['下次要更自律', '下次多注意', '要更自律', '保持好心态']) expect(settleLesson({ ...base, rule: slogan })).toBeNull();
  });
});
