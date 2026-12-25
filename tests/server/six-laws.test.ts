import { describe, expect, it } from 'vitest';
import type { AiService, ModelRef } from '../../apps/server/src/ai/index.js';
import {
  answersSunkCost, auditSixLaws, flaggedChecks, lawRepair, lawSignals, quoted, sixLaws, sixLawsRules, settleChecks,
  sunkCostArgued, type LawCheck, type LawId,
} from '../../apps/server/src/thinking/six-laws.js';

const ids = (signals: { law: LawId }[]) => signals.map((s) => s.law).sort();
const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };

/** Fake AiService: returns a canned JSON review and records each request. */
function fakeAi(json: unknown) {
  const requests: any[] = [];
  const ai = {
    async generate(request: any) {
      requests.push(request);
      return { text: '', json, usage };
    },
  } as unknown as AiService;
  return { ai, requests };
}

const model: ModelRef = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' } as ModelRef;

const baseInput = { question: '帮我规划下个月的时间', conclusion: '建议先列出每周的固定事项，再安排学习。' };

describe('six laws definition', () => {
  it('has six rules with the expected ids in order', () => {
    expect(sixLaws.map((l) => l.id)).toEqual(['trend', 'value', 'crowd', 'sunk', 'consensus', 'facts']);
  });

  it('sixLawsRules() contains every rule text', () => {
    const text = sixLawsRules();
    for (const l of sixLaws) expect(text).toContain(l.rule);
  });
});

describe('lawSignals', () => {
  it('finds sunk cost and crowd in a sunk-cost exam question', () => {
    expect(ids(lawSignals('我考了三年公务员，再考一年吧'))).toEqual(['crowd', 'sunk']);
  });

  it('finds consensus and crowd in a 大家都说 question', () => {
    expect(ids(lawSignals('大家都说考研最稳'))).toEqual(['consensus', 'crowd']);
  });

  it('finds crowd for opening a milk tea shop', () => {
    expect(ids(lawSignals('我想开一家奶茶店'))).toEqual(['crowd']);
  });

  it('finds facts for pushing back on data', () => {
    expect(ids(lawSignals('数据有问题，我觉得我是对的'))).toEqual(['facts']);
  });

  it('finds nothing in ordinary requests', () => {
    expect(lawSignals('帮我写周报')).toEqual([]);
    expect(lawSignals('解释一下 TCP 三次握手')).toEqual([]);
  });
});

describe('sunkCostArgued', () => {
  it('is true when the wording argues from what was spent', () => {
    expect(sunkCostArgued('我考了三年公务员，再考一年吧')).toBe(true);
    expect(sunkCostArgued('不甘心就这么算了')).toBe(true);
    expect(sunkCostArgued('创业做了两年还没盈利，要不要继续')).toBe(true);
  });

  it('is false for background and unrelated requests', () => {
    expect(sunkCostArgued('我已经学了两年日语，想去日本工作怎么准备')).toBe(false);
    expect(sunkCostArgued('帮我写周报')).toBe(false);
  });
});

describe('answersSunkCost', () => {
  it('is true only with both a from-today comparison and a stop line', () => {
    expect(answersSunkCost('如果今天从零开始，还会不会选这条路？只看从今天起的代价和收益。止损线：一年内过不了笔试就停。')).toBe(true);
  });

  it('is false when only encouragement is given', () => {
    expect(answersSunkCost('继续加油，再考一年。')).toBe(false);
  });

  it('is false with a from-today comparison but no stop line', () => {
    expect(answersSunkCost('如果今天从零开始，还会不会选这条路？')).toBe(false);
  });
});

describe('quoted', () => {
  it('accepts an exact substring', () => {
    expect(quoted('如果今天从零开始', '前文。如果今天从零开始，还会选。')).toBe(true);
  });

  it('ignores punctuation and whitespace differences', () => {
    expect(quoted('如果今天，从 零开始', '如果今天从零开始')).toBe(true);
  });

  it('accepts a 10-character run of a longer quote', () => {
    const pool = '这是一段很长的原文用来测试引用是否真实存在于材料之中不管';
    expect(quoted('用来测试引用是否真实存在于材料之中改写的部分abcdefg', pool)).toBe(true);
  });

  it('rejects quotes under 4 normalized characters', () => {
    expect(quoted('的，。', '的的的的')).toBe(false);
    expect(quoted('ab', 'ab')).toBe(false);
  });

  it('rejects unrelated text', () => {
    expect(quoted('完全无关的一句话在这里呢', '帮我写周报')).toBe(false);
  });
});

describe('settleChecks', () => {
  it('returns exactly six checks in sixLaws order when the model says nothing', () => {
    const checks = settleChecks({ checks: [] }, baseInput);
    expect(checks.map((c) => c.law)).toEqual(sixLaws.map((l) => l.id));
    expect(checks.every((c) => c.status === 'na')).toBe(true);
  });

  it('drops unknown law ids and keeps only the first entry per law', () => {
    const checks = settleChecks({
      checks: [
        { law: 'bogus', status: 'violated', finding: 'x', evidence: '', fix: 'y' },
        { law: 'trend', status: 'ok', finding: '', evidence: '', fix: '' },
        { law: 'trend', status: 'na', finding: '', evidence: '', fix: '' },
      ],
    }, baseInput);
    expect(checks).toHaveLength(6);
    expect(checks.find((c) => c.law === 'trend')!.status).toBe('ok');
    expect(checks.some((c) => (c.law as string) === 'bogus')).toBe(false);
  });

  it('turns an invalid status into na', () => {
    const checks = settleChecks({ checks: [{ law: 'value', status: 'bogus', finding: '', evidence: '', fix: '' }] }, baseInput);
    expect(checks.find((c) => c.law === 'value')!.status).toBe('na');
  });

  it('demotes warn or violated with an evidence quote not in the material to na', () => {
    for (const status of ['warn', 'violated']) {
      const checks = settleChecks({ checks: [{ law: 'value', status, finding: '发现', evidence: '完全不存在的一段话甲乙丙丁', fix: '修改' }] }, baseInput);
      const c = checks.find((x) => x.law === 'value')!;
      expect(c.status).toBe('na');
      expect(c.finding).toBe('');
      expect(c.fix).toBe('');
      expect(c.evidence).toBe('');
    }
  });

  it('keeps a violation whose evidence is quoted from the conclusion', () => {
    const input = { question: '帮我规划时间', conclusion: '建议每天刷短视频三小时，没有任何积累。' };
    const checks = settleChecks({ checks: [{ law: 'value', status: 'violated', finding: '纯消耗', evidence: '每天刷短视频三小时', fix: '改为每天学习一小时' }] }, input);
    const c = checks.find((x) => x.law === 'value')!;
    expect(c).toMatchObject({ status: 'violated', finding: '纯消耗', evidence: '每天刷短视频三小时', fix: '改为每天学习一小时', by: 'model' });
  });

  it('empties finding, evidence and fix for ok and na entries', () => {
    const checks = settleChecks({ checks: [{ law: 'crowd', status: 'ok', finding: '有内容', evidence: '某段', fix: '某改' }] }, baseInput);
    const c = checks.find((x) => x.law === 'crowd')!;
    expect(c).toMatchObject({ status: 'ok', finding: '', evidence: '', fix: '' });
  });

  it('fills missing laws as na from the model', () => {
    const checks = settleChecks({ checks: [{ law: 'trend', status: 'ok', finding: '', evidence: '', fix: '' }] }, baseInput);
    for (const c of checks.filter((x) => x.law !== 'trend')) {
      expect(c).toMatchObject({ status: 'na', by: 'model' });
    }
  });

  it('forces sunk to violated by code when the question argues sunk cost and the conclusion lacks from-today and a stop line', () => {
    const checks = settleChecks({ checks: [{ law: 'sunk', status: 'ok', finding: '', evidence: '', fix: '' }] }, {
      question: '我考了三年公务员，再考一年吧',
      conclusion: '考吧，加油。',
    });
    const c = checks.find((x) => x.law === 'sunk')!;
    expect(c.status).toBe('violated');
    expect(c.by).toBe('code');
  });

  it('keeps the model verdict when the conclusion compares from today with a stop line', () => {
    const checks = settleChecks({ checks: [{ law: 'sunk', status: 'ok', finding: '', evidence: '', fix: '' }] }, {
      question: '我考了三年公务员，再考一年吧',
      conclusion: '如果今天从零开始，还会不会选这条路？只看从今天起的代价。止损线：一年内过不了笔试就停。',
    });
    const c = checks.find((x) => x.law === 'sunk')!;
    expect(c.status).toBe('ok');
    expect(c.by).toBe('model');
  });
});

describe('auditSixLaws', () => {
  it('makes one call with lens none, writing false, a schema, the feature and model, and returns settled checks and usage', async () => {
    const { ai, requests } = fakeAi({ checks: [{ law: 'trend', status: 'ok', finding: '', evidence: '', fix: '' }] });
    const result = await auditSixLaws(ai, {
      feature: 'thinking.review',
      model,
      question: '我考了三年公务员，再考一年吧',
      conclusion: '建议先算清从今天起的投入产出。',
    });

    expect(requests).toHaveLength(1);
    const req = requests[0];
    expect(req.lens).toBe('none');
    expect(req.writing).toBe(false);
    expect(req.schema).toBeTruthy();
    expect(req.feature).toBe('thinking.review');
    expect(req.model).toEqual(model);
    expect(req.prompt).toContain('建议先算清从今天起的投入产出。');
    expect(req.prompt).toContain('代码在提问中识别到的信号');
    expect(req.prompt).toContain('sunk「考了三年」');

    expect(result.checks).toHaveLength(6);
    expect(result.checks.map((c) => c.law)).toEqual(sixLaws.map((l) => l.id));
    expect(result.usage).toEqual(usage);
  });

  it('omits the signals line when no signals exist', async () => {
    const { ai, requests } = fakeAi({ checks: [] });
    await auditSixLaws(ai, { feature: 'thinking.review', model: null, question: '帮我写周报', conclusion: '好的。' });
    expect(requests[0].prompt).not.toContain('代码在提问中识别到的信号');
    expect(requests[0].model).toBeNull();
  });
});

describe('flaggedChecks and lawRepair', () => {
  const mk = (law: LawId, status: LawCheck['status'], fix = `修改${law}`): LawCheck => ({
    law, name: sixLaws.find((l) => l.id === law)!.name, status,
    finding: status === 'warn' || status === 'violated' ? `发现${law}` : '',
    evidence: status === 'warn' || status === 'violated' ? '证据' : '',
    fix: status === 'warn' || status === 'violated' ? fix : '',
    by: 'model',
  });

  it('flaggedChecks returns only warn and violated', () => {
    const checks = [mk('trend', 'ok'), mk('value', 'warn'), mk('crowd', 'na'), mk('sunk', 'violated'), mk('consensus', 'ok'), mk('facts', 'na')];
    expect(flaggedChecks(checks).map((c) => c.law)).toEqual(['value', 'sunk']);
  });

  it('lawRepair returns null when nothing is violated, even if something is warned', () => {
    expect(lawRepair([mk('trend', 'ok'), mk('value', 'warn')])).toBeNull();
  });

  it('lawRepair names each violated rule with its fix, and skips warn-only rules', () => {
    const repair = lawRepair([mk('trend', 'ok'), mk('value', 'violated', '补上积累内容'), mk('crowd', 'violated', '写出报录比'), mk('facts', 'warn', '不应出现')]);
    expect(repair).not.toBeNull();
    expect(repair!.startsWith('【系统校验】')).toBe(true);
    expect(repair).toContain(sixLaws.find((l) => l.id === 'value')!.name);
    expect(repair).toContain('补上积累内容');
    expect(repair).toContain(sixLaws.find((l) => l.id === 'crowd')!.name);
    expect(repair).toContain('写出报录比');
    expect(repair).not.toContain('不应出现');
  });
});
