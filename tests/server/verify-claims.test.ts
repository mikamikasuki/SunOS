import { describe, expect, it, vi } from 'vitest';
import type { AiService, ModelRef } from '../../apps/server/src/ai/index.js';
import {
  contradictionRepair,
  extractClaims,
  numbersOf,
  settleClaims,
  verifyClaims,
  type VerifiedClaim,
} from '../../apps/server/src/thinking/verify-claims.js';

function stubAi(json: unknown = { claims: [] }) {
  const generate = vi.fn(async (_req: unknown) => ({
    text: '',
    json,
    usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  }));
  return { ai: { generate } as unknown as AiService, generate };
}

describe('numbersOf', () => {
  it('normalizes commas and keeps decimals', () => {
    expect(numbersOf('失业率 18.9%，岗位 1,200 个')).toEqual(['18.9', '1200']);
  });

  it('drops zeros', () => {
    expect(numbersOf('0 人，0.0%，没有变化')).toEqual([]);
  });
});

describe('extractClaims', () => {
  it('keeps sentences that state numbers as facts', () => {
    expect(extractClaims('失业率为 5.2%。今天天气不错。')).toEqual(['失业率为 5.2%。']);
  });

  it('drops written-out arithmetic', () => {
    expect(extractClaims('8000×12＝9.6 万。')).toEqual([]);
    expect(extractClaims('每月 8000 元，一年约 9.6 万。')).toEqual(['每月 8000 元，一年约 9.6 万。']);
  });

  it('drops a sentence whose only numbers the person said', () => {
    expect(extractClaims('你存了 5000 元。', '5000 元')).toEqual([]);
    expect(extractClaims('你存了 5000 元，行业平均是 7%。', '5000 元')).toEqual(['你存了 5000 元，行业平均是 7%。']);
  });

  it('drops single-number advice counts', () => {
    expect(extractClaims('至少投 60 份简历。')).toEqual([]);
  });

  it('dedupes identical claims', () => {
    expect(extractClaims('失业率 5% 上升。失业率 5% 上升。')).toEqual(['失业率 5% 上升。']);
  });

  it('orders longest first', () => {
    const out = extractClaims('短句 5%。这是一句明显更长的说法，其中包含 7% 的数字。');
    expect(out[0].length).toBeGreaterThan(out[1].length);
    expect(out[0]).toContain('7%');
  });

  it('returns at most max claims', () => {
    expect(extractClaims('甲 1%。乙 2%。丙 3%。', '', 2)).toHaveLength(2);
  });

  it('clips each claim to 200 characters', () => {
    const long = '失业率 5% ' + '很长'.repeat(150);
    const out = extractClaims(long);
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(200);
  });

  it('strips leading list markers', () => {
    expect(extractClaims('- 失业率 5% 上升。')).toEqual(['失业率 5% 上升。']);
    expect(extractClaims('> * 失业率 5% 上升。')).toEqual(['失业率 5% 上升。']);
  });
});

describe('settleClaims', () => {
  const evidence = ['失业率 5%', '岗位 1,200 个'];

  it('returns one verdict per claim in claim order', () => {
    const raw = {
      claims: [
        { index: 2, verdict: 'supported', evidence: 2, note: '' },
        { index: 1, verdict: 'supported', evidence: 1, note: '' },
      ],
    };
    const out = settleClaims(raw, ['失业率 5%', '岗位 1200 个'], evidence);
    expect(out.map((c) => c.claim)).toEqual(['失业率 5%', '岗位 1200 个']);
    expect(out.map((c) => c.verdict)).toEqual(['supported', 'supported']);
  });

  it('treats a missing or invalid verdict as unsupported', () => {
    const raw = { claims: [{ index: 1, verdict: 'maybe', evidence: 1, note: '' }] };
    const out = settleClaims(raw, ['失业率 5%', '岗位 1200 个'], evidence);
    expect(out[0]).toMatchObject({ verdict: 'unsupported', evidence: null });
    expect(out[1]).toMatchObject({ verdict: 'unsupported', evidence: null, note: '' });
  });

  it('downgrades supported or contradicted without a valid evidence index', () => {
    const claims = ['失业率 5%', '失业率 5%', '失业率 5%', '失业率 5%'];
    const raw = {
      claims: [
        { index: 1, verdict: 'supported', evidence: null, note: '' },
        { index: 2, verdict: 'contradicted', evidence: 9, note: '不对' },
        { index: 3, verdict: 'supported', evidence: 0, note: '' },
        { index: 4, verdict: 'supported', evidence: 'abc', note: '' },
      ],
    };
    const out = settleClaims(raw, claims, evidence);
    expect(out.map((c) => c.verdict)).toEqual(['unsupported', 'unsupported', 'unsupported', 'unsupported']);
    expect(out.every((c) => c.evidence === null)).toBe(true);
  });

  it('downgrades supported when the cited evidence lacks the claim number', () => {
    const raw = { claims: [{ index: 1, verdict: 'supported', evidence: 1, note: '' }] };
    const out = settleClaims(raw, ['失业率 7%'], evidence);
    expect(out[0]).toMatchObject({ verdict: 'unsupported', evidence: null });
  });

  it('keeps supported when the evidence contains the number despite commas', () => {
    const raw = { claims: [{ index: 1, verdict: 'supported', evidence: 2, note: '' }] };
    const out = settleClaims(raw, ['岗位 1200 个'], evidence);
    expect(out[0]).toMatchObject({ verdict: 'supported', evidence: 2 });
  });

  it('keeps contradicted with its note clipped to 200 characters', () => {
    const raw = { claims: [{ index: 1, verdict: 'contradicted', evidence: 1, note: 'y'.repeat(300) }] };
    const out = settleClaims(raw, ['失业率 7%'], evidence);
    expect(out[0].verdict).toBe('contradicted');
    expect(out[0].evidence).toBe(1);
    expect(out[0].note).toHaveLength(200);
  });

  it('gives non-contradicted verdicts an empty note', () => {
    const raw = { claims: [{ index: 1, verdict: 'supported', evidence: 1, note: '多余的备注' }] };
    const out = settleClaims(raw, ['失业率 5%'], evidence);
    expect(out[0].note).toBe('');
  });
});

describe('verifyClaims', () => {
  it('makes no model call when there are no claims', async () => {
    const { ai, generate } = stubAi();
    const r = await verifyClaims(ai, { feature: 'decision', claims: [], evidence: ['证据 5%'] });
    expect(generate).not.toHaveBeenCalled();
    expect(r).toEqual({ claims: [] });
  });

  it('makes one call with lens none, writing false, and a claims-and-evidence-only prompt', async () => {
    const json = { claims: [{ index: 1, verdict: 'supported', evidence: 1, note: '' }] };
    const { ai, generate } = stubAi(json);
    const model: ModelRef = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' };
    const r = await verifyClaims(ai, { feature: 'decision', model, claims: ['失业率 5%'], evidence: ['失业率 5%'] });

    expect(generate).toHaveBeenCalledTimes(1);
    const req = generate.mock.calls[0][0] as Record<string, any>;
    expect(req.feature).toBe('decision');
    expect(req.model).toEqual(model);
    expect(req.lens).toBe('none');
    expect(req.writing).toBe(false);
    expect(req.schema).toBeDefined();
    expect(req.prompt).toBe('证据：\n[1] 失业率 5%\n\n要核查的说法：\n1. 失业率 5%');
    expect(r.claims).toEqual([{ claim: '失业率 5%', verdict: 'supported', evidence: 1, note: '' }]);
    expect(r.usage).toEqual({ inputTokens: 1, outputTokens: 1, costUsd: 0 });
  });

  it('marks missing evidence as none in the prompt', async () => {
    const { ai, generate } = stubAi();
    await verifyClaims(ai, { feature: 'decision', claims: ['失业率 5%'], evidence: [] });
    const req = generate.mock.calls[0][0] as Record<string, any>;
    expect(req.prompt).toContain('证据：\n（没有）');
  });
});

describe('contradictionRepair', () => {
  it('returns null when nothing contradicts', () => {
    const claims: VerifiedClaim[] = [
      { claim: 'a 5%', verdict: 'supported', evidence: 1, note: '' },
      { claim: 'b 7%', verdict: 'unsupported', evidence: null, note: '' },
    ];
    expect(contradictionRepair(claims)).toBeNull();
  });

  it('names each contradicted claim with its evidence and note', () => {
    const claims: VerifiedClaim[] = [
      { claim: '失业率 7%', verdict: 'contradicted', evidence: 2, note: '证据写的是 5%' },
      { claim: '岗位 900 个', verdict: 'contradicted', evidence: 1, note: '证据写的是 1200 个' },
      { claim: '其他 3%', verdict: 'unsupported', evidence: null, note: '' },
    ];
    const msg = contradictionRepair(claims);
    expect(msg).not.toBeNull();
    expect(msg!.startsWith('【系统校验】')).toBe(true);
    expect(msg).toContain('「失业率 7%」与证据 [2] 不符：证据写的是 5%');
    expect(msg).toContain('「岗位 900 个」与证据 [1] 不符：证据写的是 1200 个');
    expect(msg).not.toContain('其他 3%');
    expect(msg).toContain('用户没有看到你之前的版本');
  });
});

// Regressions from a real run (sandbox, Haiku 5.5, 2026-11-14): 8 「claims」 of which only 2 were claims about the world.
describe('extractClaims on real-run sentences', () => {
  it('ignores citation markers as figures', () => {
    expect(numbersOf('建议非科班者把数据能力用在原岗位上[4]。')).toEqual([]);
    expect(extractClaims('建议非科班者把数据能力用在原岗位上[4]。')).toEqual([]);
  });
  it('drops advice, conditions, own assumptions and arithmetic in words', () => {
    const answer = [
      '3 个月后检查边学边投的结果，如果投递不到 50 份或面试少于 5 次，就停掉全职转行的念头。',
      '培训按约 1 万元（我的假设）加上停薪 6 个月的 4.8 万元，合计约 5.8 万元。',
      '如果转行 6 个月没拿到 offer，你的存款会基本耗尽。',
      '5 万存款除以 8000 月薪约等于 6 个月。',
      '转行求职如果超过 6 个月，你的风险会明显上升。',
      '面向 1 年以内经验者的岗位约减少 20%[1]。',
    ].join('');
    expect(extractClaims(answer)).toEqual(['面向 1 年以内经验者的岗位约减少 20%[1]。']);
  });
  it('keeps a leading figure that is part of the sentence', () => {
    expect(extractClaims('2026 年新发岗位里超过七成要求 3 年以上经验。')[0]).toMatch(/^2026 年/);
  });
});

describe('settleClaims drops what the verifier judged not to be a claim', () => {
  it('removes not_claim items and keeps the rest in order', () => {
    const claims = ['两周内日均能到 66 杯，再考虑小档口测试；', '闭店率约 16.2%[1]。'];
    const out = settleClaims({ claims: [{ index: 1, verdict: 'not_claim', evidence: null, note: '' }, { index: 2, verdict: 'supported', evidence: 1, note: '' }] }, claims, ['近一年茶饮门店闭店率约 16.2%']);
    expect(out).toEqual([{ claim: '闭店率约 16.2%[1]。', verdict: 'supported', evidence: 1, note: '' }]);
  });
});
