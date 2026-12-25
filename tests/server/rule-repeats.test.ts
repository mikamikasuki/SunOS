import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { settleRepeat } from '../../apps/server/src/routes/journal.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 「又犯了」 (repeat): a daily review may say that an earlier rule was broken again. settleRepeat keeps it only when the
// rule is one of the earlier rules and the evidence is quoted from the day's own records. generate is stubbed with vi.spyOn.

const RULE = '如果连续两天睡不到 7 小时，就取消晚上的加班';
const EARLIER_DAY = '2026-10-03';
const EVIDENCE = '今晚又加班到十点，连续第二天睡不到七小时';
const RECORDS = `- [note] 工作 ${EVIDENCE}\n- [mood] 累 `;
const earlier = [{ rule: RULE, day: EARLIER_DAY }];

describe('settleRepeat', () => {
  it('keeps a copied rule whose evidence is quoted from the records', () => {
    expect(settleRepeat({ rule: RULE, evidence: EVIDENCE }, earlier, RECORDS)).toEqual({ rule: RULE, since: EARLIER_DAY, evidence: EVIDENCE });
  });

  it('matches a rule that differs only in punctuation and whitespace, and returns the earlier rule text', () => {
    const written = '「如果连续两天睡不到7小时,就取消晚上的加班」';
    const out = settleRepeat({ rule: written, evidence: EVIDENCE }, earlier, RECORDS);
    expect(out).not.toBeNull();
    expect(out!.rule).toBe(RULE);
    expect(out!.since).toBe(EARLIER_DAY);
  });

  it('uses the oldest day when the rule appears on several earlier days', () => {
    const many = [
      { rule: RULE, day: '2026-10-09' },
      { rule: RULE, day: '2026-10-02' },
      { rule: '当花费超过 500 元先等 24 小时再买', day: '2026-09-01' },
      { rule: RULE, day: '2026-10-05' },
    ];
    expect(settleRepeat({ rule: RULE, evidence: EVIDENCE }, many, RECORDS)).toEqual({ rule: RULE, since: '2026-10-02', evidence: EVIDENCE });
  });

  it('returns null when the rule is not among the earlier rules (paraphrased or invented)', () => {
    expect(settleRepeat({ rule: '连续两天睡不好就别加班', evidence: EVIDENCE }, earlier, RECORDS)).toBeNull();
    expect(settleRepeat({ rule: '下次周末就先休息', evidence: EVIDENCE }, earlier, RECORDS)).toBeNull();
  });

  it('returns null when the evidence is not in the records', () => {
    expect(settleRepeat({ rule: RULE, evidence: '昨天在办公室喝了三杯奶茶，完全没提醒自己' }, earlier, RECORDS)).toBeNull();
  });

  it('returns null when only one short real fragment sits at the end of an invented sentence', () => {
    const invented = '火星基地今年已经全面建成外星人签署了协议连续第二天睡不到七小时';
    expect(settleRepeat({ rule: RULE, evidence: invented }, earlier, RECORDS)).toBeNull();
  });

  it('returns null when the evidence is shorter than 4 characters', () => {
    expect(settleRepeat({ rule: RULE, evidence: '又加班' }, earlier, '又加班')).toBeNull();
  });

  it('returns null for a missing or blank rule or evidence', () => {
    expect(settleRepeat({ evidence: EVIDENCE }, earlier, RECORDS)).toBeNull();
    expect(settleRepeat({ rule: RULE }, earlier, RECORDS)).toBeNull();
    expect(settleRepeat({ rule: '   ', evidence: EVIDENCE }, earlier, RECORDS)).toBeNull();
    expect(settleRepeat({ rule: RULE, evidence: '   ' }, earlier, RECORDS)).toBeNull();
  });

  it('returns null for null, a string, or an array', () => {
    expect(settleRepeat(null, earlier, RECORDS)).toBeNull();
    expect(settleRepeat(RULE, earlier, RECORDS)).toBeNull();
    expect(settleRepeat([{ rule: RULE, evidence: EVIDENCE }], earlier, RECORDS)).toBeNull();
  });

  it('cuts evidence to 200 characters', () => {
    const long = '这一整天的记录'.repeat(60).slice(0, 300);
    const records = `- [note] 日记 ${long}`;
    const out = settleRepeat({ rule: RULE, evidence: long }, earlier, records);
    expect(out).not.toBeNull();
    expect(out!.evidence.length).toBe(200);
    expect(out!.evidence).toBe(long.slice(0, 200));
  });

  it('returns null when there are no earlier rules', () => {
    expect(settleRepeat({ rule: RULE, evidence: EVIDENCE }, [], RECORDS)).toBeNull();
  });
});

// Route tests: the review is requested through the real app, with the model stubbed.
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

const lesson = (rule: string) => ({ happened: '睡前刷手机到一点', gap: '想十一点睡', why: '手机放在床边', rule });
const SENTENCE = '今晚又刷手机刷到一点，明明说好十一点睡';

describe('reflection route records a repeat', () => {
  let t: TestApp;

  const addNote = (day: string, body: string) =>
    t.db.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'note','',$2,'{}')", [day, body]);

  beforeAll(async () => {
    t = await setupTestApp({ prefix: 'sunos_test_rule_repeats' });
    await pickFakeModel(t.db);
    await t.db.query(
      "INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','每日复盘','旧复盘',$2)",
      [EARLIER_DAY, JSON.stringify({ reflectionInputKey: 'earlier-rule-key', lesson: lesson(RULE) })],
    );
  });

  afterAll(async () => {
    await t?.close();
  });

  const stubWith = (json: unknown) => vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => reply(json) as any);

  it('stores data.repeat with the earlier rule, its day and the quoted evidence', async () => {
    await addNote('2026-11-10', `今天的记录：${SENTENCE}`);
    const spy = stubWith({ markdown: '# 复盘一', lesson: null, repeat: { rule: RULE, evidence: SENTENCE } });
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-10' });
      expect(res.status).toBe(200);
      expect(res.body.data.repeat).toEqual({ rule: RULE, since: EARLIER_DAY, evidence: SENTENCE });
    } finally {
      spy.mockRestore();
    }
  });

  it('stores no repeat when the rule was never written', async () => {
    await addNote('2026-11-11', `今天的记录：${SENTENCE}`);
    const spy = stubWith({ markdown: '# 复盘二', lesson: null, repeat: { rule: '下次就先把手机放客厅', evidence: SENTENCE } });
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-11' });
      expect(res.status).toBe(200);
      expect(res.body.data.repeat).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('stores no repeat when the evidence is not in the day records', async () => {
    await addNote('2026-11-12', '今天很平静，去公园散步了');
    const spy = stubWith({ markdown: '# 复盘三', lesson: null, repeat: { rule: RULE, evidence: '昨天在办公室喝了三杯奶茶，完全没提醒自己' } });
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-12' });
      expect(res.status).toBe(200);
      expect(res.body.data.repeat).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('stores no repeat when the stub returns repeat null, and the review still succeeds', async () => {
    const spy = stubWith({ markdown: '# 复盘四', lesson: null, repeat: null });
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-13' });
      expect(res.status).toBe(200);
      expect(res.body.body).toBe('# 复盘四');
      expect(res.body.data.repeat).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('stores no repeat when the stub omits repeat, and the review still succeeds', async () => {
    const spy = stubWith({ markdown: '# 复盘五', lesson: null });
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-14' });
      expect(res.status).toBe(200);
      expect(res.body.body).toBe('# 复盘五');
      expect(res.body.data.repeat).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('names the earlier rules in the prompt and asks for repeat in the system text only when they exist', async () => {
    const spy = stubWith({ markdown: '# 复盘六', lesson: null, repeat: null });
    try {
      const res = await t.call('POST', '/api/journal/reflect', { date: '2026-11-15' });
      expect(res.status).toBe(200);
      const call = spy.mock.calls[0][0] as { prompt: string; system: string };
      expect(call.prompt).toContain(RULE);
      expect(call.system).toContain('repeat');
    } finally {
      spy.mockRestore();
    }
  });

  it('does not ask for repeat in the system text when there are no earlier rules', async () => {
    const fresh = await setupTestApp({ prefix: 'sunos_test_rule_repeats' });
    await pickFakeModel(fresh.db);
    const spy = vi.spyOn(fresh.ctx.ai, 'generate').mockImplementation(async () => reply({ markdown: '# 第一次', lesson: null }) as any);
    try {
      const res = await fresh.call('POST', '/api/journal/reflect', { date: '2026-11-10' });
      expect(res.status).toBe(200);
      const call = spy.mock.calls[0][0] as { prompt: string; system: string };
      expect(call.prompt).not.toContain('以前复盘总结的规则');
      expect(call.system).not.toContain('repeat');
    } finally {
      spy.mockRestore();
      await fresh.close();
    }
  });
});

describe('GET /api/journal/lessons with repeats', () => {
  it('counts repeats per rule and ignores unmatched or malformed ones', async () => {
    const app = await setupTestApp({ prefix: 'sunos_test_rule_repeats' });
    try {
      const R = RULE;
      const Q = '当花费超过 500 元先等 24 小时再买';
      const E1 = '今晚又加班到十点，连续第二天睡不到七小时';
      const E2 = '周五又连着熬夜，第三天还是没睡够七小时';
      await app.db.query(
        "INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','每日复盘','a',$2),($3,'reflection','每日复盘','b',$4),($5,'reflection','每日复盘','c',$6),($7,'reflection','每日复盘','d',$8),($9,'reflection','每日复盘','e',$10),($11,'reflection','每日复盘','f',$12),($13,'reflection','每日复盘','g',$14)",
        [
          '2026-11-01', JSON.stringify({ lesson: lesson(R) }),
          '2026-11-02', JSON.stringify({ lesson: lesson(Q) }),
          '2026-11-05', JSON.stringify({ repeat: { rule: R, since: '2026-11-01', evidence: E1 } }),
          '2026-11-08', JSON.stringify({ repeat: { rule: R, since: '2026-11-01', evidence: E2 } }),
          '2026-11-09', JSON.stringify({ repeat: { rule: '一条从来没写过的规则', since: '2026-11-01', evidence: E1 } }),
          '2026-11-07', JSON.stringify({ repeat: 'oops' }),
          '2026-11-06', JSON.stringify({ repeat: { evidence: E1 } }),
        ],
      );
      const res = await app.call('GET', '/api/journal/lessons');
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(2);
      const byRule = new Map<string, any>(res.body.items.map((i: any) => [i.rule, i]));
      const ruleItem = byRule.get(R);
      expect(ruleItem.broken).toBe(2);
      expect(ruleItem.lastBroken).toBe('2026-11-08');
      expect(ruleItem.lastEvidence).toBe(E2);
      const neverBroken = byRule.get(Q);
      expect(neverBroken.broken).toBe(0);
      expect(neverBroken).not.toHaveProperty('lastBroken');
      expect(byRule.has('一条从来没写过的规则')).toBe(false);
    } finally {
      await app.close();
    }
  });
});
