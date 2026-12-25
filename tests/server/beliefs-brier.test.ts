import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatAgent } from '../../apps/server/src/chat/agent.js';
import { brier } from '../../apps/server/src/routes/beliefs.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 判断簿 Brier score: only judgments with a probability that ended as confirmed (1) or refuted (0) count.
// Score = mean((p - y)^2), rounded to 3 decimals. Hand-computed values are given in each comment.

type In = { probability: number | null; status: 'active' | 'confirmed' | 'refuted' | 'revised'; source: string };

describe('brier() pure', () => {
  it('scores settled judgments: (0.04 + 0.64 + 0.04) / 3 = 0.24', () => {
    // p=0.8 confirmed -> (0.8-1)^2 = 0.04
    // p=0.8 refuted   -> (0.8-0)^2 = 0.64 (source manual)
    // p=0.2 refuted   -> (0.2-0)^2 = 0.04 (source first_principles, i.e. system)
    const r = brier([
      { probability: 0.8, status: 'confirmed', source: 'chat' },
      { probability: 0.8, status: 'refuted', source: 'manual' },
      { probability: 0.2, status: 'refuted', source: 'first_principles' },
    ]);
    expect(r.n).toBe(3);
    expect(r.score).toBe(0.24);
  });

  it('leaves out revised, active and null-probability judgments', () => {
    // Only the confirmed p=0.8 (0.04) counts. Excluded: revised p=0.5, active p=0.5, confirmed with null, refuted with null.
    const r = brier([
      { probability: 0.8, status: 'confirmed', source: 'manual' },
      { probability: 0.5, status: 'revised', source: 'manual' },
      { probability: 0.5, status: 'active', source: 'manual' },
      { probability: null, status: 'confirmed', source: 'manual' },
      { probability: null, status: 'refuted', source: 'chat' },
    ]);
    expect(r.n).toBe(1);
    expect(r.score).toBe(0.04);
    expect(r.bySource.manual).toBe(0.04);
    expect(r.bySource.system).toBeNull();
  });

  it('separates the system (any non-manual source) from manual judgments', () => {
    // system: chat confirmed p=0.8 -> 0.04, first_principles refuted p=0.2 -> 0.04; mean 0.04
    // manual: refuted p=0.8 -> 0.64
    const r = brier([
      { probability: 0.8, status: 'confirmed', source: 'chat' },
      { probability: 0.2, status: 'refuted', source: 'first_principles' },
      { probability: 0.8, status: 'refuted', source: 'manual' },
    ]);
    expect(r.bySource.system).toBe(0.04);
    expect(r.bySource.manual).toBe(0.64);
    expect(r.score).toBe(0.24);
  });

  it('buckets into 0-33, 33-67, 67-100 with n, mean said and observed rate', () => {
    // 0.1 confirmed -> bin 0-33, y=1
    // 0.2 refuted   -> bin 0-33, y=0
    // 0.5 refuted   -> bin 33-67, y=0
    // 0.9 confirmed -> bin 67-100, y=1
    // 0.8 confirmed -> bin 67-100, y=1
    // bin 0-33:    n=2, said (0.1+0.2)/2=0.15, happened (1+0)/2=0.5
    // bin 33-67:   n=1, said 0.5, happened 0
    // bin 67-100:  n=2, said (0.9+0.8)/2=0.85, happened 1
    // score: (0.81 + 0.04 + 0.25 + 0.01 + 0.04) / 5 = 1.15/5 = 0.23
    const r = brier([
      { probability: 0.1, status: 'confirmed', source: 'manual' },
      { probability: 0.2, status: 'refuted', source: 'manual' },
      { probability: 0.5, status: 'refuted', source: 'manual' },
      { probability: 0.9, status: 'confirmed', source: 'manual' },
      { probability: 0.8, status: 'confirmed', source: 'manual' },
    ]);
    expect(r.score).toBe(0.23);
    expect(r.bins.map((b) => [b.from, b.to, b.n])).toEqual([[0, 33, 2], [33, 67, 1], [67, 100, 2]]);
    expect(r.bins[0]).toMatchObject({ said: 0.15, happened: 0.5 });
    expect(r.bins[1]).toMatchObject({ said: 0.5, happened: 0 });
    expect(r.bins[2]).toMatchObject({ said: 0.85, happened: 1 });
  });

  it('returns n 0, score null for an empty list', () => {
    const r = brier([] as In[]);
    expect(r.n).toBe(0);
    expect(r.score).toBeNull();
    expect(r.bySource).toEqual({ system: null, manual: null });
    expect(r.bins.every((b) => b.n === 0 && b.said === null && b.happened === null)).toBe(true);
  });
});

let t: TestApp;

beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_brier_api' }); }, 120_000);
afterAll(async () => { await t?.close(); });

async function create(body: Record<string, unknown>) {
  const res = await t.call('POST', '/api/beliefs', { statement: '默认判断', ...body });
  expect(res.status).toBe(201);
  return res.body;
}

describe('POST /api/beliefs probability', () => {
  it('stores and returns probability 0.7', async () => {
    const b = await create({ statement: '概率 0.7', probability: 0.7 });
    expect(b.probability).toBe(0.7);
    const stored = (await t.db.query('SELECT probability FROM beliefs WHERE id=$1', [b.id])).rows[0] as { probability: number };
    expect(Number(stored.probability)).toBeCloseTo(0.7, 5);
  });

  it('rejects probability 1.5 and -0.1 with 400', async () => {
    expect((await t.call('POST', '/api/beliefs', { statement: 'x', probability: 1.5 })).status).toBe(400);
    expect((await t.call('POST', '/api/beliefs', { statement: 'x', probability: -0.1 })).status).toBe(400);
  });

  it('returns probability null when omitted', async () => {
    const b = await create({ statement: '没有概率' });
    expect(b.probability).toBeNull();
  });
});

describe('GET /api/beliefs brier', () => {
  it('is empty before anything is settled', async () => {
    const body = (await t.call('GET', '/api/beliefs')).body;
    expect(body.brier.n).toBe(0);
    expect(body.brier.score).toBeNull();
  });

  it('reflects settled beliefs after review: 0.24 over three settled judgments', async () => {
    // Judgments created here: p=0.8 confirmed, p=0.8 refuted, p=0.2 refuted (source manual), plus an
    // active one and a revised one that must not count. The revised one gets its own new judgment with null probability.
    const c1 = await create({ statement: '确认一', probability: 0.8 });
    const c2 = await create({ statement: '推翻一', probability: 0.8 });
    const c3 = await create({ statement: '推翻二', probability: 0.2 });
    await create({ statement: '仍开放', probability: 0.5 });
    const rev = await create({ statement: '修正前', probability: 0.5 });

    expect((await t.call('POST', `/api/beliefs/${c1.id}/review`, { verdict: 'confirmed', outcome: '发生了' })).status).toBe(200);
    expect((await t.call('POST', `/api/beliefs/${c2.id}/review`, { verdict: 'refuted', outcome: '没发生' })).status).toBe(200);
    expect((await t.call('POST', `/api/beliefs/${c3.id}/review`, { verdict: 'refuted', outcome: '没发生' })).status).toBe(200);
    const revRes = await t.call('POST', `/api/beliefs/${rev.id}/review`, { verdict: 'revised', outcome: '条件变了', revisedTo: '修正后' });
    expect(revRes.status).toBe(200);
    expect(revRes.body.next.probability).toBeNull();

    const body = (await t.call('GET', '/api/beliefs')).body;
    // (0.04 + 0.64 + 0.04) / 3 = 0.24
    expect(body.brier.n).toBe(3);
    expect(body.brier.score).toBe(0.24);
    expect(body.brier.bySource.manual).toBe(0.24);
    expect(body.brier.bySource.system).toBeNull();
  });
});

describe('calibrationNote gate', () => {
  it('stays empty below 5 scored judgments and appears at 5 (direct ChatAgent private method call)', async () => {
    // ChatAgent is built with a null AI service and engine: calibrationNote only reads the database.
    const gate = await setupTestApp({ prefix: 'sunos_brier_gate' });
    try {
      const agent = new ChatAgent(gate.db, null as any, null as any);
      const note = () => (agent as any).calibrationNote() as Promise<string>;
      const settle = async (statement: string, probability: number, verdict: 'confirmed' | 'refuted') => {
        const b = (await gate.call('POST', '/api/beliefs', { statement, probability })).body;
        expect((await gate.call('POST', `/api/beliefs/${b.id}/review`, { verdict, outcome: '结果' })).status).toBe(200);
      };

      // Four settled judgments: n=4 < 5, so the gate stays closed.
      for (let i = 0; i < 4; i++) await settle(`样本 ${i}`, 0.8, 'confirmed');
      expect(await note()).toBe('');
      const four = (await gate.call('GET', '/api/beliefs')).body.brier;
      expect(four.n).toBeLessThan(5);

      // Fifth settled judgment: n=5, all p=0.8 confirmed -> score (5 * 0.04) / 5 = 0.04, bin 67-100 said 80% happened 100%.
      await settle('样本 4', 0.8, 'confirmed');
      const five = (await gate.call('GET', '/api/beliefs')).body.brier;
      expect(five.n).toBeGreaterThanOrEqual(5);
      const text = await note();
      expect(text).toContain('判断簿里已有结论的 5 条带概率判断，Brier 0.04');
      expect(text).toContain('说 67-100% 的 5 条，平均说 80%，实际发生 100%');
    } finally {
      await gate.close();
    }
  }, 120_000);
});
