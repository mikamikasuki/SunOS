import { describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { fromMarkdown, progress, reviewSchedule, toMarkdown } from '../../apps/server/src/maps/service.js';

type N = { id: string; parent_id: string | null; status: 'todo' | 'doing' | 'done' | 'skipped' };
const n = (id: string, parent: string | null, status: N['status'] = 'todo'): N => ({ id, parent_id: parent, status });

describe('maps: progress', () => {
  const tree = (rootStatus: N['status'] = 'todo', aStatus: N['status'] = 'todo'): N[] => [
    n('r', null, rootStatus),
    n('a', 'r', aStatus),
    n('a1', 'a', 'done'),
    n('a2', 'a', 'todo'),
    n('b', 'r', 'done'),
    n('c', 'r', 'skipped'),
  ];

  it('leaf-weighted: counts leaves, skipped subtrees excluded from the total', () => {
    const p = progress(tree());
    expect(p.get('a1')).toEqual({ done: 1, total: 1 });
    expect(p.get('a2')).toEqual({ done: 0, total: 1 });
    expect(p.get('c')).toEqual({ done: 0, total: 0 });
    expect(p.get('a')).toEqual({ done: 1, total: 2 });
    expect(p.get('r')).toEqual({ done: 2, total: 3 });
  });

  it('a skipped parent is excluded even if its children are done', () => {
    const p = progress([n('r', null), n('x', 'r', 'skipped'), n('x1', 'x', 'done')]);
    expect(p.get('x')).toEqual({ done: 0, total: 0 });
    expect(p.get('r')).toEqual({ done: 0, total: 0 });
  });

  it('a done parent does not override incomplete descendant leaves', () => {
    const p = progress(tree('todo', 'done'));
    expect(p.get('a')).toEqual({ done: 1, total: 2 });
    expect(p.get('r')).toEqual({ done: 2, total: 3 });
  });

  it('a childless done node is complete, a childless todo node is not', () => {
    const p = progress([n('r', null, 'done')]);
    expect(p.get('r')).toEqual({ done: 1, total: 1 });
    expect(progress([n('r', null, 'todo')]).get('r')).toEqual({ done: 0, total: 1 });
  });

  it('a done parent whose children are all skipped has no weighted leaves', () => {
    const p = progress([n('r', null, 'done'), n('s', 'r', 'skipped')]);
    expect(p.get('r')).toEqual({ done: 0, total: 0 });
  });
});

describe('maps: reviewSchedule (SM-2)', () => {
  const daysFromToday = (due: string) => Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86400000);

  it('first successful review: interval 1, reps 1, ease 2.5 + 0.1 for grade 5', () => {
    const r = reviewSchedule(undefined, 5);
    expect(r).toMatchObject({ interval: 1, reps: 1, ease: 2.6, lastGrade: 5 });
    expect(r.due).toBe(addDays(today(), 1));
  });

  it('second successful review: interval 6', () => {
    const first = reviewSchedule(undefined, 4);
    const second = reviewSchedule(first, 4);
    expect(second).toMatchObject({ interval: 6, reps: 2 });
    expect(second.ease).toBe(first.ease);
  });

  it('third and later reviews: interval = round(previous interval * ease)', () => {
    const r1 = reviewSchedule(undefined, 5); // ease 2.6
    const r2 = reviewSchedule(r1, 5);        // ease 2.7, interval 6
    const r3 = reviewSchedule(r2, 5);        // interval round(6 * 2.7) = 16
    expect(r3.reps).toBe(3);
    expect(r3.interval).toBe(Math.round(6 * 2.7));
    expect(r3.due).toBe(addDays(today(), r3.interval));
    expect(daysFromToday(r3.due)).toBe(r3.interval);
  });

  it('grade below 3 resets reps and interval to 1', () => {
    const seasoned = { interval: 20, ease: 2.5, reps: 5 };
    const r = reviewSchedule(seasoned, 2);
    expect(r).toMatchObject({ reps: 0, interval: 1 });
    expect(r.ease).toBeCloseTo(2.18, 2);
  });

  it('grade 3 is a successful review (no reset)', () => {
    expect(reviewSchedule({ interval: 3, ease: 2.5, reps: 2 }, 3).reps).toBe(3);
  });

  it('ease never drops below 1.3', () => {
    expect(reviewSchedule({ interval: 1, ease: 1.3, reps: 0 }, 0).ease).toBe(1.3);
    expect(reviewSchedule({ interval: 1, ease: 1.31, reps: 0 }, 0).ease).toBe(1.3);
  });

  it('ease changes follow the SM-2 formula for grade 4 (no change) and grade 5 (+0.1)', () => {
    expect(reviewSchedule({ interval: 1, ease: 2.5, reps: 0 }, 4).ease).toBe(2.5);
    expect(reviewSchedule({ interval: 1, ease: 2.5, reps: 0 }, 5).ease).toBe(2.6);
  });
});

describe('maps: markdown round trip', () => {
  const map = { id: 'm', kind: 'mind', title: '学习计划', description: '', icon: '', color: 'blue', meta: {}, archived: false, createdAt: '', updatedAt: '' } as any;
  const node = (id: string, parentId: string | null, position: number, title: string, status: string, kind = '') =>
    ({ id, parentId, position, kind, title, summary: '', status, dueDate: null }) as any;
  const nodes = [
    node('r', null, 0, '学习计划', 'todo'),
    node('a', 'r', 0, '学习 Rust', 'todo'),
    node('a1', 'a', 0, '所有权', 'done', 'concept'),
    node('a1x', 'a1', 0, '借用', 'doing'),
    node('a2', 'a', 1, '生命周期', 'skipped'),
    node('b', 'r', 1, '写博客', 'done'),
  ];
  const expected = [
    '# 学习计划',
    '',
    '- [ ] 学习 Rust',
    '  - [x] 所有权 #concept',
    '    - [/] 借用',
    '  - [-] 生命周期',
    '- [x] 写博客',
  ].join('\n');

  it('toMarkdown emits headings, nested bullets and checkbox states', () => {
    expect(toMarkdown(map, nodes)).toBe(expected);
  });

  it('fromMarkdown recovers the title and the nested parent structure', () => {
    const parsed = fromMarkdown(expected);
    expect(parsed.title).toBe('学习计划');
    expect(parsed.nodes.map((x) => x.title)).toEqual(['学习 Rust', '所有权', '借用', '生命周期', '写博客']);
    const [rust, owner, borrow, lifetime, blog] = parsed.nodes;
    expect(rust.parent).toBe('root');
    expect(owner.parent).toBe(rust.ref);
    expect(borrow.parent).toBe(owner.ref);
    expect(lifetime.parent).toBe(rust.ref);
    expect(blog.parent).toBe('root');
  });

  // BUG (see report): fromMarkdown() reads the checkbox into bullet[2] but never uses it, and the
  // DraftNode type has no status field, so checkbox states are lost on import.
  it('checkbox states survive a markdown import', () => {
    const parsed = fromMarkdown(expected);
    expect(parsed.nodes.map((x: any) => x.status)).toEqual(['todo', 'done', 'doing', 'skipped', 'done']);
  });

  // BUG (see report): the "#concept" kind tag written by toMarkdown is stripped on import and the
  // kind is discarded (kind is always ''), so kind does not round trip.
  it('node kind survives a markdown import', () => {
    const parsed = fromMarkdown(expected);
    expect(parsed.nodes[1].kind).toBe('concept');
  });

  it('headings beyond the title become nested nodes', () => {
    const parsed = fromMarkdown('# T\n## A\n- x\n### B\n- y\n## C');
    expect(parsed.nodes.map((x) => [x.title, x.parent])).toEqual([
      ['A', 'root'],
      ['x', 'm0'],
      ['B', 'm0'],
      ['y', 'm2'],
      ['C', 'root'],
    ]);
  });

  it('a document without a title falls back to the first node', () => {
    expect(fromMarkdown('- only\n- two').title).toBe('only');
  });
});
