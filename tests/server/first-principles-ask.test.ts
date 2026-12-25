import { describe, expect, it } from 'vitest';
import { firstPrinciplesAsk, firstStepTitle } from '../../apps/web/lib/first-principles-ask';

const base = { title: '交房租', notes: undefined, mapTitle: undefined, daysLeft: undefined, kind: 'todo' } as const;

describe('firstPrinciplesAsk', () => {
  it('starts with the command prefix and wraps the task title in 「」', () => {
    const out = firstPrinciplesAsk({ ...base });
    expect(out.startsWith('/第一性原理 ')).toBe(true);
    expect(out).toContain('我的待办「交房租」');
  });

  it('cuts a title longer than 200 chars to 80 chars', () => {
    const title = 'a'.repeat(200);
    const out = firstPrinciplesAsk({ ...base, title });
    expect(out).toContain('「' + 'a'.repeat(80) + '」');
    expect(out).not.toContain('a'.repeat(81));
  });

  it('adds trimmed notes after 已知： as 备注：, cut to 200 chars', () => {
    const out = firstPrinciplesAsk({ ...base, notes: '  ' + 'n'.repeat(300) + '  ' });
    expect(out).toContain('已知：备注：' + 'n'.repeat(200));
    expect(out).not.toContain('n'.repeat(201));
  });

  it('adds the map title as 属于「…」', () => {
    const out = firstPrinciplesAsk({ ...base, mapTitle: '生活地图' });
    expect(out).toContain('已知：属于「生活地图」');
  });

  it('says days left for a deadline task with daysLeft 3', () => {
    const out = firstPrinciplesAsk({ ...base, kind: 'deadline', daysLeft: 3 });
    expect(out).toContain('离截止还剩 3 天');
  });

  it('says days past for a deadline task with daysLeft -2', () => {
    const out = firstPrinciplesAsk({ ...base, kind: 'deadline', daysLeft: -2 });
    expect(out).toContain('已过截止 2 天');
  });

  it('adds nothing about deadlines for a non-deadline kind', () => {
    const out = firstPrinciplesAsk({ ...base, kind: 'todo', daysLeft: 3 });
    expect(out).not.toContain('离截止');
    expect(out).not.toContain('已过截止');
    expect(out).not.toContain('已知：');
  });

  it('has no 已知： when there are no notes, map, or deadline', () => {
    const out = firstPrinciplesAsk({ ...base });
    expect(out).not.toContain('已知：');
  });
});

describe('firstStepTitle', () => {
  it('takes the first sentence when the step has several sentences', () => {
    expect(firstStepTitle('打电话给房东。然后确认时间！之后付款？')).toBe('打电话给房东');
    expect(firstStepTitle('查资料!再问朋友?最后写稿；收尾;')).toBe('查资料!');
  });

  it('removes a trailing 。, ； or ; from the title', () => {
    expect(firstStepTitle('买票。')).toBe('买票');
    expect(firstStepTitle('买票；')).toBe('买票');
    expect(firstStepTitle('买票;')).toBe('买票');
  });

  it('trims surrounding whitespace', () => {
    expect(firstStepTitle('   打印合同  \n')).toBe('打印合同');
    expect(firstStepTitle('  打印合同。  再签字  ')).toBe('打印合同');
  });

  it('returns a single sentence without ending punctuation whole', () => {
    expect(firstStepTitle('整理书桌')).toBe('整理书桌');
  });

  it('cuts a first sentence longer than 80 characters to 80 ending with …', () => {
    const out = firstStepTitle('a'.repeat(120) + '。第二句。');
    expect(out).toBe('a'.repeat(79) + '…');
    expect(out.length).toBe(80);
  });

  it('does not cut a first sentence of exactly 80 characters', () => {
    const sentence = 'b'.repeat(80);
    expect(firstStepTitle(sentence + '。后面还有')).toBe(sentence);
    expect(firstStepTitle(sentence)).toBe(sentence);
  });
});
