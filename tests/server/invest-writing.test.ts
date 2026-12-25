import { describe, expect, it } from 'vitest';
import { checkWriting, writingScore, type WritingIssue } from '../../apps/server/src/writing/check.js';

const rules = (issues: WritingIssue[]) => issues.map((i) => i.rule);
const clean = '该股过去三年营收年均增长 8.2%，但自由现金流率先下滑。若毛利率在下一季度回到 40% 以上，当前估值仍有支撑；反之，市盈率需要进一步收缩才能匹配盈利增速。这一判断依赖下季度的毛利率数据，数据公布前保持观察即可。';

describe('investment certainty (error)', () => {
  it.each(['这只股票保证收益', '这笔交易稳赚', '明年必涨', '这里一定会涨', '这是无风险收益', 'this is guaranteed return'])('flags %s', (text) => {
    const issues = checkWriting(text, { invest: true }).filter((i) => i.rule === '确定性措辞');
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('error');
  });

  it('does not flag the same phrase outside invest mode', () => {
    expect(rules(checkWriting('这只股票必涨'))).not.toContain('确定性措辞');
  });
});

describe('vague phrasing (warn)', () => {
  it.each(['可能涨也可能跌', '走势难以预测', '仍需观察'])('flags %s', (text) => {
    const issues = checkWriting(text, { invest: true }).filter((i) => i.rule === '空话');
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('warn');
  });
});

describe('price targets need a method', () => {
  it('flags a target price with no method', () => {
    const issues = checkWriting('目标价 300 美元。', { invest: true }).filter((i) => i.rule === '无依据目标价');
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('error');
  });

  it('does not flag a value written with its method and assumptions', () => {
    expect(rules(checkWriting('按 DCF（折现率 9%、永续增长 2.5%），目标价约 300 美元。', { invest: true }))).not.toContain('无依据目标价');
    expect(rules(checkWriting('每股价值约 300 美元，按 DCF（折现率 9%、永续增长 2.5%）计算。', { invest: true }))).not.toContain('无依据目标价');
  });
});

describe('disclaimers', () => {
  it('flags a disclaimer repeated twice', () => {
    const text = '该分析不构成投资建议。另外提醒，本文内容不构成投资建议。';
    const issues = checkWriting(text, { invest: true });
    expect(issues.filter((i) => i.rule === '重复免责声明' && i.message.includes('2 次'))).toHaveLength(1);
    expect(issues.find((i) => i.message.includes('2 次'))!.severity).toBe('error');
  });

  it('filler 仅供参考 is an error in invest mode and a warning otherwise', () => {
    const inv = checkWriting('数据仅供参考。', { invest: true }).find((i) => i.excerpt.includes('仅供参考'));
    const gen = checkWriting('数据仅供参考。').find((i) => i.excerpt.includes('仅供参考'));
    expect(inv?.severity).toBe('error');
    expect(gen?.severity).toBe('warn');
  });
});

describe('AI tells', () => {
  it.each([
    ['值得注意的是这一点', '空洞过渡'],
    ['综上所述，可以买入', '套路总结'],
    ['希望对你有帮助', '结尾客套'],
  ])('flags %s', (text, rule) => {
    expect(rules(checkWriting(text))).toContain(rule);
  });
});

describe('paragraph rule', () => {
  it('flags several one-sentence short paragraphs', () => {
    const text = '收入增长放缓。\n\n利润率下滑。\n\n估值仍然偏高。';
    const issues = checkWriting(text);
    expect(issues.filter((i) => i.rule === '段落')).toHaveLength(1);
  });

  it('does not count headings or list items as paragraphs', () => {
    const text = '# 结论\n\n- 收入增长放缓\n\n- 利润率下滑\n\n1. 估值仍然偏高';
    expect(rules(checkWriting(text))).not.toContain('段落');
  });
});

describe('clean writing', () => {
  it('a well-written paragraph has zero issues in invest mode', () => {
    expect(checkWriting(clean, { invest: true })).toEqual([]);
    expect(writingScore(checkWriting(clean, { invest: true }))).toBe(100);
  });
});

describe('writingScore', () => {
  it('is 100 with no issues', () => {
    expect(writingScore([])).toBe(100);
  });
  it('costs 15 per error and 5 per warning', () => {
    const issues: WritingIssue[] = [
      { rule: 'a', severity: 'error', excerpt: '', message: '' },
      { rule: 'b', severity: 'warn', excerpt: '', message: '' },
    ];
    expect(writingScore(issues)).toBe(80);
  });
  it('never goes below zero', () => {
    const many: WritingIssue[] = Array.from({ length: 10 }, () => ({ rule: 'a', severity: 'error' as const, excerpt: '', message: '' }));
    expect(writingScore(many)).toBe(0);
  });
});
