import { describe, expect, it } from 'vitest';
import { prepareDecision, situationSlots } from '../../apps/server/src/thinking/decision.js';

// The web check (pulse) may start while routing is still running (6.2). These tests use a plain fake ai object: no
// model is called. Calls are told apart by req.web (pulse), the route schema's `kind` property, or else analysis.

interface FakeOptions { route: 'market' | 'personal' | 'none'; routeDelay?: number; pulseDelay?: number }

function makeFakeAi({ route, routeDelay = 150, pulseDelay = 300 }: FakeOptions) {
  const log = {
    pulseStart: null as number | null,
    pulseAborted: null as boolean | null,
    routeStart: null as number | null,
    routeResolve: null as number | null,
    pulseCalls: 0,
    routeCalls: 0,
    analysisCalls: 0,
  };
  const now = () => performance.now();
  const generate = async (req: any) => {
    if (req.web) {
      log.pulseCalls += 1;
      log.pulseStart ??= now();
      const signal: AbortSignal = req.signal;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, pulseDelay);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        }, { once: true });
      }).catch((error) => { log.pulseAborted = Boolean(signal?.aborted); throw error; });
      log.pulseAborted = Boolean(signal?.aborted);
      return {
        text: '', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null },
        durationMs: 1,
        json: {
          decisive: ['数据分析岗位的投递比'],
          evidence: [{ claim: '数据分析岗位好找', reality: '投递比约 80:1', source: '官方统计（测试替身）', date: '2025', dataType: '官方统计', stake: false, tilt: 'neutral', counter: '未找到' }],
          baseRate: null,
        },
      };
    }
    if (req.schema?.properties?.kind) {
      log.routeCalls += 1;
      log.routeStart ??= now();
      await new Promise((resolve) => setTimeout(resolve, routeDelay));
      log.routeResolve = now();
      return {
        text: '', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null },
        durationMs: 1, json: { kind: route, situationKnown: false },
      };
    }
    log.analysisCalls += 1;
    return {
      text: '', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null },
      durationMs: 1, json: { notes: '内部分析（测试替身）' },
    };
  };
  return { ai: { generate: (req: any) => generate(req) } as any, log };
}

describe('decision pulse speculation (6.2)', () => {
  it('starts the web check before routing finishes for a market question', async () => {
    const stages: string[] = [];
    const fake = makeFakeAi({ route: 'market' });
    const prep = await prepareDecision(fake.ai, null, '现在转行做数据分析还有前景吗？', '', undefined, (label) => stages.push(label));
    expect(fake.log.pulseCalls).toBe(1);
    expect(fake.log.pulseStart).not.toBeNull();
    expect(fake.log.routeResolve).not.toBeNull();
    expect(fake.log.pulseStart!).toBeLessThan(fake.log.routeResolve!);
    expect(prep?.kind).toBe('market');
    expect(prep?.evidence.length).toBeGreaterThan(0);
    expect(fake.log.pulseAborted).toBe(false);
    const checkIndex = stages.indexOf('联网核对最新数据和反面证据（通常要 1 分钟左右）');
    const doneIndex = stages.indexOf('核对完成，正在汇总证据');
    expect(checkIndex).toBeGreaterThanOrEqual(0);
    expect(doneIndex).toBeGreaterThan(checkIndex);
  });

  it('aborts the speculative web check when routing says personal', async () => {
    const stages: string[] = [];
    const fake = makeFakeAi({ route: 'personal' });
    const prep = await prepareDecision(fake.ai, null, '要不要转行做数据分析？', '', undefined, (label) => stages.push(label));
    expect(fake.log.pulseCalls).toBe(1);
    expect(fake.log.pulseAborted).toBe(true);
    expect(prep?.kind).toBe('personal');
    expect(prep?.evidence).toEqual([]);
    expect(stages).not.toContain('联网核对最新数据和反面证据（通常要 1 分钟左右）');
  });

  it('does not speculate when private terms reject the public query, even with a market cue', async () => {
    const fake = makeFakeAi({ route: 'market' });
    const prep = await prepareDecision(fake.ai, null, '我有焦虑症，现在转行做数据分析还有前景吗？', '', undefined, () => {});
    expect(fake.log.pulseCalls).toBe(1);
    expect(fake.log.routeResolve).not.toBeNull();
    expect(fake.log.pulseStart!).toBeGreaterThanOrEqual(fake.log.routeResolve!);
    expect(prep?.kind).toBe('market');
  });

  it('makes no web check at all for a personal question without a market cue', async () => {
    const fake = makeFakeAi({ route: 'personal' });
    const prep = await prepareDecision(fake.ai, null, '要不要辞职读全日制 MBA？', '', undefined, () => {});
    expect(fake.log.routeCalls).toBe(1);
    expect(fake.log.pulseCalls).toBe(0);
    expect(fake.log.pulseStart).toBeNull();
    expect(prep?.kind).toBe('personal');
    expect(prep?.evidence).toEqual([]);
  });
});

describe('situation slots (7.1)', () => {
  it('counts the stated situation kinds in a store question', () => {
    expect(situationSlots('我在三线城市，有 40 万存款，想加盟一家奶茶店，店面在学校门口，月租 8000。一年能回本吗？')).toBeGreaterThanOrEqual(2);
  });

  it('counts many kinds in a full personal situation', () => {
    expect(situationSlots('我 28 岁，在杭州做了 5 年电商运营，月薪 1.4 万，会 SQL 和 Excel，存款 15 万，没有房贷。要不要转行做数据分析？')).toBeGreaterThanOrEqual(4);
  });

  it.each([
    '要不要转行做数据分析？',
    '开一家奶茶店能赚钱吗？',
    '现在该不该买房？',
    '我想辞职创业，靠谱吗？',
  ])('counts nothing for a bare question: %s', (question) => {
    expect(situationSlots(question)).toBe(0);
  });

  it('marks the situation known when the router says unknown but the message states two kinds', async () => {
    const fake = makeFakeAi({ route: 'market' });
    const prep = await prepareDecision(fake.ai, null, '我在三线城市，有 40 万存款，想加盟一家奶茶店，店面在学校门口，月租 8000。一年能回本吗？', '', undefined, () => {});
    expect(prep?.kind).toBe('market');
    expect(prep?.situationKnown).toBe(true);
  });

  it('keeps the situation unknown for a bare market question', async () => {
    const fake = makeFakeAi({ route: 'market' });
    const prep = await prepareDecision(fake.ai, null, '开一家奶茶店能赚钱吗？', '', undefined, () => {});
    expect(prep?.kind).toBe('market');
    expect(prep?.situationKnown).toBe(false);
  });
});
