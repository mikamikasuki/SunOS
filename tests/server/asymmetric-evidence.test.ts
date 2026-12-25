import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asymmetricOptions } from '../../apps/server/src/routes/training.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Asymmetric options: an upside with a stated basis at least 3 times a known maximum loss. The pure rule is tested
// directly; the 'asymmetric' training item is tested through GET /api/training on isolated databases.

const opt = (name: string, payoff: Record<string, unknown> | null | undefined) => ({ name, payoff });
const backed = (upside: number, maxLoss: unknown) => ({ upside, upsideBasis: '有公开财报支撑', maxLoss });

describe('asymmetricOptions (pure)', () => {
  it('returns an empty list when options is not an array', () => {
    expect(asymmetricOptions(undefined)).toEqual([]);
    expect(asymmetricOptions(null)).toEqual([]);
    expect(asymmetricOptions({ name: 'x', payoff: backed(9, 1) })).toEqual([]);
    expect(asymmetricOptions('options')).toEqual([]);
  });

  it('skips options without a payoff or without a string name', () => {
    expect(asymmetricOptions([opt('没有收益卡', undefined), opt('空收益卡', null)])).toEqual([]);
    expect(asymmetricOptions([{ payoff: backed(9, 1) }, { name: 42, payoff: backed(9, 1) }])).toEqual([]);
  });

  it('counts an upside only when the basis is a non-empty string', () => {
    expect(asymmetricOptions([opt('无依据', { upside: 9, upsideBasis: '', maxLoss: 1 })])).toEqual([]);
    expect(asymmetricOptions([opt('空白依据', { upside: 9, upsideBasis: '   ', maxLoss: 1 })])).toEqual([]);
    expect(asymmetricOptions([opt('缺依据', { upside: 9, maxLoss: 1 })])).toEqual([]);
    expect(asymmetricOptions([opt('有依据', { upside: 9, upsideBasis: '合同', maxLoss: 1 })])).toEqual([{ name: '有依据', ratio: 9 }]);
  });

  it('includes a ratio of exactly 3 and excludes 2.9 (upside 2.9 over loss 1 is 2.9)', () => {
    // 3 / 1 = 3.0: included.
    expect(asymmetricOptions([opt('三倍', { upside: 3, upsideBasis: '合同', maxLoss: 1 })])).toEqual([{ name: '三倍', ratio: 3 }]);
    // 2.9 / 1 = 2.9: excluded.
    expect(asymmetricOptions([opt('两点九', { upside: 2.9, upsideBasis: '合同', maxLoss: 1 })])).toEqual([]);
  });

  it('rounds the ratio to one decimal: 3.4 / 1.1 = 3.09... rounds to 3.1', () => {
    expect(asymmetricOptions([opt('舍入', { upside: 3.4, upsideBasis: '合同', maxLoss: 1.1 })])).toEqual([{ name: '舍入', ratio: 3.1 }]);
  });

  it('treats a loss of 0 with a backed upside as infinite', () => {
    expect(asymmetricOptions([opt('零损失', { upside: 1, upsideBasis: '合同', maxLoss: 0 })])).toEqual([{ name: '零损失', ratio: '∞' }]);
  });

  it('excludes a null or non-finite maximum loss', () => {
    expect(asymmetricOptions([opt('空损失', { upside: 9, upsideBasis: '合同', maxLoss: null })])).toEqual([]);
    expect(asymmetricOptions([opt('缺损失', { upside: 9, upsideBasis: '合同' })])).toEqual([]);
    expect(asymmetricOptions([opt('无穷损失', { upside: 9, upsideBasis: '合同', maxLoss: Infinity })])).toEqual([]);
    expect(asymmetricOptions([opt('非数损失', { upside: 9, upsideBasis: '合同', maxLoss: NaN })])).toEqual([]);
  });

  it('uses the absolute value of a negative maximum loss: upside 4 over -1 is 4', () => {
    expect(asymmetricOptions([opt('负损失', { upside: 4, upsideBasis: '合同', maxLoss: -1 })])).toEqual([{ name: '负损失', ratio: 4 }]);
  });
});

async function insertMap(t: TestApp, title: string, options: unknown, finishedAtSql: string | null) {
  const meta: Record<string, unknown> = { atlas: { options } };
  const row = (await t.db.query(
    `INSERT INTO maps(kind, title, meta) VALUES ('knowledge', $1, $2::jsonb) RETURNING id`,
    [title, JSON.stringify(meta)],
  )).rows[0] as { id: string };
  if (finishedAtSql !== null) {
    await t.db.query(`UPDATE maps SET meta = jsonb_set(meta, '{generation}', jsonb_build_object('finishedAt', ${finishedAtSql})) WHERE id=$1`, [row.id]);
  }
  return row.id;
}

async function asymmetricToday(t: TestApp) {
  const res = await t.call('GET', '/api/training');
  expect(res.status).toBe(200);
  return res.body.today.items.find((i: any) => i.id === 'asymmetric');
}

describe('asymmetric evidence on GET /api/training', () => {
  let t: TestApp;
  let mapId: string;
  beforeAll(async () => {
    t = await setupTestApp({ prefix: 'sunos_asym_evidence' });
    mapId = await insertMap(t, '非对称探图', [opt('小额期权', { upside: 4, upsideBasis: '历史回测', maxLoss: 1 })], 'now()');
    await insertMap(t, '昨天的探图', [opt('昨天方案', { upside: 5, upsideBasis: '历史回测', maxLoss: 1 })], "now() - interval '1 day'");
    await insertMap(t, '坏时间的探图', [opt('坏时间方案', { upside: 6, upsideBasis: '历史回测', maxLoss: 1 })], "'garbage'");
  }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('marks today as done and automatic, with the map title, option name and 4 倍 in the evidence', async () => {
    const item = await asymmetricToday(t);
    expect(item.done).toBe(true);
    expect(item.auto).toBe(true);
    const ev = item.evidence.find((e: any) => e.text.includes('非对称探图'));
    expect(ev).toBeDefined();
    expect(ev.text).toContain('非对称探图');
    expect(ev.text).toContain('小额期权');
    expect(ev.text).toContain('4 倍');
    expect(ev.href).toBe(`/maps/${mapId}`);
  });

  it('does not count a map finished yesterday', async () => {
    const item = await asymmetricToday(t);
    const texts = item.evidence.map((e: any) => e.text).join('\n');
    expect(texts).not.toContain('昨天的探图');
  });

  it('does not crash on a malformed finishedAt and does not count that map', async () => {
    const res = await t.call('GET', '/api/training');
    expect(res.status).toBe(200);
    const item = res.body.today.items.find((i: any) => i.id === 'asymmetric');
    const texts = item.evidence.map((e: any) => e.text).join('\n');
    expect(texts).not.toContain('坏时间的探图');
  });
});

describe('asymmetric evidence when no option reaches 3', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await setupTestApp({ prefix: 'sunos_asym_below' });
    await insertMap(t, '低比例探图', [
      opt('两点九方案', { upside: 2.9, upsideBasis: '合同', maxLoss: 1 }),
      opt('两倍方案', { upside: 2, upsideBasis: '合同', maxLoss: 1 }),
    ], 'now()');
  }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('leaves the asymmetric item not done and not automatic', async () => {
    const item = await asymmetricToday(t);
    expect(item.evidence).toEqual([]);
    expect(item.auto).toBe(false);
    expect(item.done).toBe(false);
  });
});

describe('asymmetric evidence cap', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await setupTestApp({ prefix: 'sunos_asym_cap' });
    for (let i = 1; i <= 5; i++) {
      await insertMap(t, `上限探图${i}`, [opt(`方案${i}`, { upside: 4, upsideBasis: '合同', maxLoss: 1 })], 'now()');
    }
  }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('shows at most 3 asymmetric evidence entries', async () => {
    const item = await asymmetricToday(t);
    expect(item.evidence.length).toBeGreaterThan(0);
    expect(item.evidence.length).toBeLessThanOrEqual(3);
  });
});
