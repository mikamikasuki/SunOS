import { describe, expect, it } from 'vitest';
import { shuffleOptions } from '../../apps/server/src/maps/ai.js';
import { applyEdit, baselineOf, cleanSummary, dropCutTail, excerpt, fixArithmetic, stripRefs } from '../../apps/server/src/maps/atlas.js';
import { buildTimeline, calc, compareOptions, extractFacts, formatCitations, parseVars, ToolError, withTimeout } from '../../apps/server/src/tools/index.js';
import { capDraftDepth, filterChildren, filterNew, isDuplicate, similarity } from '../../apps/server/src/maps/dedupe.js';
import { activeSections, commonSections, guessPack, packById, packs, sectionBlurb, sectionLabels, sectionsSchema } from '../../apps/server/src/domains/explore/packs.js';

const code = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as ToolError).code; } return null; };

describe('calc', () => {
  it('follows precedence, right-associative powers and unary minus', () => {
    expect(calc('1 + 2 * 3')).toBe(7);
    expect(calc('2 ^ 3 ^ 2')).toBe(512);
    expect(calc('-2 ^ 2')).toBe(-4);
    expect(calc('(1 + 2) * 3')).toBe(9);
    expect(calc('2**10')).toBe(1024);
  });
  it('reads percent and Chinese magnitude suffixes and full-width symbols', () => {
    expect(calc('100万 * 3.5%')).toBeCloseTo(35000);
    expect(calc('1.2亿 ÷ 4')).toBe(3e7);
    expect(calc('（2＋3）×4'.replace('＋', '+'))).toBe(20);
  });
  it('computes a mortgage payment and total interest', () => {
    const vars = parseVars('本金=1,000,000; 月利率=3.5%/12; 期数=360');
    expect(vars.本金).toBe(1_000_000);
    const pay = calc('pmt(月利率, 期数, 本金)', vars);
    expect(pay).toBeCloseTo(4490.45, 1);
    expect(calc('pmt(0.035/12,360,1000000) * 360 - 1000000')).toBeCloseTo(616_560.9, 0);
  });
  it('treats commas as argument separators, never thousands', () => {
    expect(calc('max(1,234)')).toBe(234);
  });
  it('rejects bad input with actionable codes', () => {
    expect(code(() => calc(''))).toBe('CALC_EMPTY');
    expect(code(() => calc('1/0'))).toBe('CALC_DIV_ZERO');
    expect(code(() => calc('x + 1'))).toBe('CALC_UNKNOWN_VAR');
    expect(code(() => calc('foo(1)'))).toBe('CALC_UNKNOWN_FN');
    expect(code(() => calc('pmt(1,2)'))).toBe('CALC_ARGS');
    expect(code(() => calc('1 +'))).toBe('CALC_SYNTAX');
    expect(code(() => calc('2 3'))).toBe('CALC_SYNTAX');
    expect(code(() => calc('ln(-1)'))).toBe('CALC_NOT_FINITE');
    expect(code(() => calc('process.exit()'))).not.toBeNull();
    expect(code(() => calc('a=1'))).toBe('CALC_SYNTAX');
  });
  it('sums list variables and rejects bare lists or bad items', () => {
    const vars = parseVars('工时=[20, 10, 5.5]\n每周=5');
    expect(calc('sum(工时)', vars)).toBe(35.5);
    expect(calc('ceil(sum(工时)/每周)', vars)).toBe(8);
    expect(calc('avg(工时)', vars)).toBeCloseTo(11.833, 3);
    expect(calc('count(工时)', vars)).toBe(3);
    expect(code(() => calc('工时 + 1', vars))).toBe('CALC_LIST');
    expect(code(() => calc('sum(每周)', vars))).toBe('CALC_ARGS');
    expect(code(() => parseVars('工时=[20, undefined]'))).toBe('CALC_BAD_LIST');
  });
  it('chains variables in order', () => {
    expect(parseVars('a=2, b=a*3, c=b+a')).toEqual({ a: 2, b: 6, c: 8 });
    expect(code(() => parseVars('1a=2'))).toBe('CALC_BAD_VAR');
  });
});

describe('compareOptions', () => {
  const criteria = [{ name: '薪资', weight: 3 }, { name: '稳定', weight: 2 }, { name: '通勤分钟', weight: 1, higherIsBetter: false }];
  const options = [
    { name: '大厂', scores: { 薪资: 35, 稳定: 5, 通勤分钟: 60 } },
    { name: '创业', scores: { 薪资: 28, 稳定: 2, 通勤分钟: 20 } },
  ];
  it('ranks with normalised weights and reports the margin', () => {
    const r = compareOptions(criteria, options);
    expect(r.winner).toBe('大厂');
    expect(r.ranked[0].total).toBeCloseTo(83.3, 1);
    expect(r.ranked[1].total).toBeCloseTo(16.7, 1);
    expect(r.weights.map((w) => w.share)).toEqual([50, 33.3, 16.7]);
  });
  it('finds the weight change that flips the winner', () => {
    const r = compareOptions(criteria, options);
    const commute = r.sensitivity.find((s) => s.criterion === '通勤分钟')!;
    expect(commute.flipsAt).toBe(5);
    expect(commute.newWinner).toBe('创业');
    expect(r.sensitivity.find((s) => s.criterion === '薪资')!.flipsAt).toBeNull();
  });
  it('validates inputs', () => {
    expect(code(() => compareOptions([], options))).toBe('COMPARE_NO_CRITERIA');
    expect(code(() => compareOptions(criteria, options.slice(0, 1)))).toBe('COMPARE_FEW_OPTIONS');
    expect(code(() => compareOptions([{ name: 'x', weight: -1 }], options))).toBe('COMPARE_BAD_WEIGHT');
    expect(code(() => compareOptions(criteria, [{ name: 'a', scores: {} }, { name: 'b', scores: {} }]))).toBe('COMPARE_MISSING_SCORES');
  });
});

describe('extractFacts', () => {
  it('finds numbers with units, dates and links without splitting dates into numbers', () => {
    const r = extractFacts('2025年3月1日起，首付比例降到 15%，贷款上限 120万元，详见 https://example.gov.cn/notice?id=1。体重 82kg，每天 50mg。');
    expect(r.dates.map((d) => d.date)).toEqual(['2025-03-01']);
    expect(r.percentages.map((p) => p.value)).toEqual([15]);
    expect(r.numbers.find((n) => n.unit === '万元')?.value).toBe(120);
    expect(r.numbers.find((n) => n.unit === 'mg')?.value).toBe(50);
    expect(r.numbers.find((n) => n.unit === 'kg')?.value).toBe(82);
    expect(r.links).toEqual(['https://example.gov.cn/notice?id=1']);
    expect(r.numbers.some((n) => n.value === 2025)).toBe(false);
  });
  it('ignores digits glued to identifiers', () => {
    const r = extractFacts('用 bge-m3 和 chunk512gpu');
    expect(r.numbers.length).toBe(0);
  });
});

describe('formatCitations', () => {
  it('numbers sources, strips tracking parameters and drops duplicates', () => {
    const r = formatCitations([
      { title: 'A', url: 'https://a.org/x?utm_source=t' },
      { title: 'A again', url: 'https://a.org/x' },
      { title: 'B', url: 'ftp://b.org' },
      { title: 'C', url: 'https://www.c.com/p#top', date: '2026-01-02' },
    ], '2026-10-23');
    expect(r.sources.map((s) => s.n)).toEqual([1, 2]);
    expect(r.dropped).toBe(1);
    expect(r.problems).toEqual(['「B」的链接无效']);
    expect(r.hosts).toEqual(['a.org', 'c.com']);
    // Links are written as <url> and titles are escaped, so a source title cannot inject Markdown.
    expect(r.markdown).toContain('[2] C，2026-01-02。<https://www.c.com/p>（访问于 2026-10-23）');
  });
});

describe('buildTimeline', () => {
  it('sorts partial dates and reports the largest gaps', () => {
    const r = buildTimeline([{ date: '1127', title: '南宋建立' }, { date: '960年', title: '北宋建立' }, { date: '1279-03', title: '崖山' }, { date: '不详', title: '某事' }]);
    expect(r.events.map((e) => e.title)).toEqual(['北宋建立', '南宋建立', '崖山']);
    expect(r.span).toBe('960 – 1279-03');
    expect(r.gaps[0]).toMatchObject({ after: '北宋建立', before: '南宋建立', years: 167 });
    expect(r.undated.map((e) => e.title)).toEqual(['某事']);
  });
});

describe('withTimeout', () => {
  it('passes results through and converts slow work into TOOL_TIMEOUT', async () => {
    await expect(withTimeout(() => 3)).resolves.toBe(3);
    await expect(withTimeout(() => new Promise((r) => setTimeout(r, 200)), 20)).rejects.toMatchObject({ code: 'TOOL_TIMEOUT' });
  });
});

describe('dedupe', () => {
  it('scores near-duplicates and keeps new items', () => {
    expect(similarity('梯度下降法', '梯度下降')).toBeGreaterThan(0.7);
    expect(isDuplicate('「梯度 下降」', ['梯度下降'])).toBe(true);
    expect(isDuplicate('反向传播', ['梯度下降'])).toBe(false);
    const r = filterNew([{ title: '劳动仲裁' }, { title: '劳动仲裁流程' }, { title: '经济补偿' }], ['证据收集']);
    expect(r.kept.map((x) => x.title)).toEqual(['劳动仲裁', '经济补偿']);
    expect(r.dropped.length).toBe(1);
  });
  it('caps chained drafts at the allowed depth and breaks cycles', () => {
    const chain = ['a', 'b', 'c', 'd', 'e'].map((ref, i, all) => ({ ref, parent: i ? all[i - 1] : 'root' }));
    expect(capDraftDepth(chain, 2).map((d) => d.parent)).toEqual(['root', 'a', 'a', 'a', 'a']);
    expect(capDraftDepth(chain, 1).every((d) => d.parent === 'root')).toBe(true);
    const cyc = [{ ref: 'x', parent: 'y' }, { ref: 'y', parent: 'x' }, { ref: 'z', parent: 'z' }, { ref: 'w', parent: 'missing' }];
    expect(capDraftDepth(cyc, 2).map((d) => d.parent)).toEqual(['root', 'x', 'root', 'root']);
  });
  it('lets a child extend its parent title but not repeat it or a sibling elsewhere', () => {
    const r = filterChildren([{ title: '工资流水的取得方式' }, { title: '工资流水' }, { title: '考勤记录' }, { title: '证据清单' }], ['劳动维权', '证据', '工资流水', '考勤记录'], ['劳动维权', '证据', '工资流水']);
    expect(r.kept.map((x) => x.title)).toEqual(['工资流水的取得方式', '证据清单']);
    expect(r.dropped.map((x) => x.title)).toEqual(['工资流水', '考勤记录']);
  });
});

describe('explore packs', () => {
  it('has at least eight packs with unique section ids and workflow ids', () => {
    expect(packs.length).toBeGreaterThanOrEqual(8);
    for (const p of packs) {
      const ids = sectionLabels(p).map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(p.workflows.length).toBeGreaterThan(0);
      const schema = sectionsSchema(p) as { properties: Record<string, unknown> };
      expect(Object.keys(schema.properties).sort()).toEqual([...ids].sort());
    }
  });
  it('guesses packs from keywords and falls back to general', () => {
    expect(guessPack('公司口头辞退没有补偿怎么维权').id).toBe('law');
    expect(guessPack('膝盖跑步疼').id).toBe('health');
    expect(guessPack('苹果').id).toBe('general');
    expect(packById('nope').id).toBe('general');
  });
  it('turns model instructions into plain section descriptions', () => {
    for (const sp of [...commonSections, ...packs.flatMap((p) => p.sections)]) {
      const b = sectionBlurb(sp.description);
      expect(b).not.toMatch(/title|detail|tag|用户/);
      expect(b.length).toBeGreaterThan(8);
    }
  });
  it('drops disabled sections but never all of them', () => {
    const law = packById('law');
    expect(activeSections(law, ['debates']).map((s) => s.id)).not.toContain('debates');
    const all = [...commonSections, ...law.sections].map((s) => s.id);
    expect(activeSections(law, all)).toHaveLength(all.length);
  });
});

describe('stripRefs', () => {
  it('removes listing ids but keeps model names and ordinary numbers', () => {
    expect(stripRefs('具体测算见 n12，按两人班')).toBe('具体测算，按两人班');
    expect(stripRefs('参考（见 s3）的数字')).toBe('参考的数字');
    expect(stripRefs('OpenAI o1 和 o3 在 2024 年发布')).toBe('OpenAI o1 和 o3 在 2024 年发布');
    expect(stripRefs('数字见 c11 的表格')).toBe('数字见表格');
    expect(stripRefs('第一段。\n\n- 一\n- 二')).toBe('第一段。\n\n- 一\n- 二');
  });
});


describe('cleanSummary', () => {
  it('drops a fenced dump of the structured output but keeps real code', () => {
    const dump = '先投简历。\n\n```yaml\n- title: 求职\n  summary: 写简历\n```';
    expect(cleanSummary(dump)).toBe('先投简历。');
    const code = '用这个配置：\n\n```yaml\nreplicas: 3\nimage: nginx\n```';
    expect(cleanSummary(code)).toBe(code);
    expect(cleanSummary('向量检索用 HNSW。\n\n### pgvector HNSW\n\n```sql\n```\n\n```python\n```')).toBe('向量检索用 HNSW。');
    expect(cleanSummary('# 标题\n\n正文。')).toBe('# 标题\n\n正文。');
  });

  it('removes 孙学 cited as a source and keeps the judgement', () => {
    expect(cleanSummary('孙学认为，稀缺的是渠道而不是手艺。')).toBe('稀缺的是渠道而不是手艺。');
    expect(cleanSummary('按孙学的观点看来，先算账。')).toBe('先算账。');
    expect(cleanSummary('按孙学的思路，钱要留在手里。')).toBe('钱要留在手里。');
    expect(cleanSummary('用孙学视角看，这是一个价值断点。')).toBe('用孙学视角看，这是一个价值断点。');
  });

  it('trims a last sentence cut off by the token limit, not lists or numbers', () => {
    expect(dropCutTail('每天对账。出错时要先停下再查，并且每次都要记录')).toBe('每天对账。');
    expect(dropCutTail('- 第一步\n- 第二步')).toBe('- 第一步\n- 第二步');
    expect(dropCutTail('一杯成本约 9.5 元，月销 3000 杯')).toBe('一杯成本约 9.5 元，月销 3000 杯');
    expect(dropCutTail('没有完整句子的短语')).toBe('没有完整句子的短语');
  });
});

describe('consistency edits', () => {
  it('replaces a snippet copied from the collapsed listing inside the full text', () => {
    expect(applyEdit('第一段：月租 3 万。\n\n第二段', '月租 3 万。 第二段', '月租 3.5 万。 第二段')).toBe('第一段：月租 3.5 万。 第二段');
    expect(applyEdit('月租 3 万', '月租 4 万', 'x')).toBeNull();
    expect(applyEdit('价格 (含税) 9.5 元', '(含税) 9.5', '(含税) 10')).toBe('价格 (含税) 10 元');
  });

  it('shows the opening and the later sentences with figures', () => {
    const long = '开头介绍。'.repeat(20) + '这里没有数。'.repeat(10) + '保本 80 杯。';
    const e = excerpt(long, 100);
    expect(e.startsWith('开头介绍。')).toBe(true);
    expect(e).toContain('保本 80 杯。');
    expect(e).not.toContain('这里没有数');
  });
});

describe('fixArithmetic', () => {
  it('corrects a wrong result of a plain-number equation and leaves right ones alone', () => {
    expect(fixArithmetic('盈亏产量 F/(p−v)=12000/(6−3.5)=8000 件/月')).toBe('盈亏产量 F/(p−v)=12000/(6−3.5)=4800 件/月');
    expect(fixArithmetic('每天 60×7=420 单')).toBe('每天 60×7=420 单');
    expect(fixArithmetic('25万÷(3840+4167)≈约 2.6 年')).toBe('25万÷(3840+4167)≈约 2.6 年');
    expect(fixArithmetic('有效毛利 11.4/29.9≈45%')).toBe('有效毛利 11.4/29.9≈38%');
    expect(fixArithmetic('合计 1,200×12=15,000 元')).toBe('合计 1,200×12=14,400 元');
    expect(fixArithmetic('近似 100/3≈33 杯')).toBe('近似 100/3≈33 杯');
    // Only part of the expression is plain numbers: leave it.
    expect(fixArithmetic('实际年利率 = (1 + 3.5%÷12)^12 − 1 ≈ 3.56%')).toBe('实际年利率 = (1 + 3.5%÷12)^12 − 1 ≈ 3.56%');
    expect(fixArithmetic('约为 √40 × 0.5 ≈ 3.2 分钟')).toBe('约为 √40 × 0.5 ≈ 3.2 分钟');
    expect(fixArithmetic('每天 40 × 0.5 ≈ 3.2 分钟')).toBe('每天 40 × 0.5 ≈ 20 分钟');
  });

  it('leaves correct results alone when the visible part starts after an operator or ends in a scale unit', () => {
    for (const text of [
      '罚息约为 4490.45 × 5.25% ÷ 360 × 10 ≈ 6.5 元',
      '损失约为 100000 × 0.3% ÷ 365 × 30 ≈ 24.7 元',
      '总利息 = 4490.45 × 360 − 1000000 ≈ 61.66 万元',
      '月利润 120 × 30 × 15 − 42900 ≈ 1.11 万元',
    ]) expect(fixArithmetic(text)).toBe(text);
  });
});

describe('baselineOf', () => {
  it('takes the overview baseline table up to the next heading', () => {
    const o = '**现在先做的三件事**\n1. 数人流\n\n### 基准假设\n| 参数 | 值 |\n|---|---|\n| 月固定成本 | 2.6 万 |\n| 单杯贡献 | 14.4 元 |\n保本约 60 杯/天。\n\n### 选址\n看人流。';
    const b = baselineOf(o);
    expect(b).toContain('月固定成本 | 2.6 万');
    expect(b).toContain('保本约 60 杯');
    expect(b).not.toContain('看人流');
    expect(baselineOf('没有测算的概览。')).toBe('');
    expect(baselineOf('### 关键阈值\n- 体重：3 天增加 2 公斤要联系医生\n\n### 其他\nx')).toContain('3 天增加 2 公斤');
  });
});

describe('shuffleOptions', () => {
  it('reorders choices, keeps the answer among them and leaves short-answer questions alone', () => {
    const qs = [{ q: '1', options: ['甲', '乙', '丙', '丁'], answer: '甲' }, { q: '2', answer: '自由作答' }];
    let seed = 3; const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const positions = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const [mc, open] = shuffleOptions(qs, random) as any[];
      expect([...mc.options].sort()).toEqual(['丁', '丙', '乙', '甲']);
      expect(mc.options).toContain(mc.answer);
      expect(open).toBe(qs[1]);
      positions.add(mc.options.indexOf('甲'));
    }
    expect(positions.size).toBe(4);
    expect(qs[0].options).toEqual(['甲', '乙', '丙', '丁']);
  });
});
