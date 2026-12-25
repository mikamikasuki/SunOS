import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { payoffTable, type PayoffOption } from '../../apps/web/lib/asymmetry';

// Pure ranking code: no model, no database.

type Pay = NonNullable<PayoffOption['payoff']>;
const pay = (over: Partial<Pay> = {}): Pay => ({ maxLoss: 1000, upside: 3000, upsideBasis: '同类案例', smallestTest: '试做一次', testCost: 100, ...over });
const opt = (name: string, payoff?: Partial<Pay> | null, crowd?: '拥挤' | '一般' | '空白'): PayoffOption => ({
  name,
  ...(crowd ? { crowding: { level: crowd } } : {}),
  ...(payoff === null ? {} : { payoff: pay(payoff) }),
});

describe('payoffTable', () => {
  it('returns null when fewer than 2 options state a payoff', () => {
    expect(payoffTable([])).toBeNull();
    expect(payoffTable([opt('A', {})])).toBeNull();
    expect(payoffTable([opt('A', {}), opt('B', null)])).toBeNull();
  });

  it('computes ratio = upside / |maxLoss| rounded to 1 decimal', () => {
    // A: 3000 / 1000 = 3.0; B: 1000 / 3000 = 0.333... -> round(3.33) / 10 = 0.3; C: 2000 / 3000 = 0.666... -> round(6.67) / 10 = 0.7
    const rows = payoffTable([opt('A', { maxLoss: 1000, upside: 3000 }), opt('B', { maxLoss: 3000, upside: 1000 }), opt('C', { maxLoss: 3000, upside: 2000 })])!;
    const byName = Object.fromEntries(rows.map((r) => [r.name, r.ratio]));
    expect(byName).toEqual({ A: 3, B: 0.3, C: 0.7 });
  });

  it('counts upside without a basis as 0 and adds the note', () => {
    const rows = payoffTable([opt('A', { upside: 5000, upsideBasis: '   ' }), opt('B', { maxLoss: 1000, upside: 2000 })])!;
    const a = rows.find((r) => r.name === 'A')!;
    expect(a.upside).toBe(0);
    expect(a.ratio).toBe(0);
    expect(a.notes).toContain('上行收益没有依据，按 0 计');
  });

  it('gives a null ratio, the unknown-loss note, and ranks it after every option with a ratio', () => {
    // Input puts the unknown-loss option first with the largest upside; it must still be last.
    const rows = payoffTable([opt('未知', { maxLoss: null, upside: 9000 }), opt('低', { maxLoss: 1000, upside: 0, upsideBasis: '' }), opt('高', { maxLoss: 1000, upside: 2000 })])!;
    expect(rows.map((r) => r.name)).toEqual(['高', '低', '未知']);
    const unknown = rows[2];
    expect(unknown.maxLoss).toBeNull();
    expect(unknown.ratio).toBeNull();
    expect(unknown.notes).toContain('说不清最大损失，不能算非对称');
  });

  it('ranks maxLoss 0 with positive upside first as Infinity, and maxLoss 0 with no upside as 0', () => {
    const rows = payoffTable([opt('有上行', { maxLoss: 0, upside: 500 }), opt('普通', { maxLoss: 100, upside: 500 }), opt('无上行', { maxLoss: 0, upside: 0, upsideBasis: '' })])!;
    expect(rows[0].name).toBe('有上行');
    expect(rows[0].ratio).toBe(Infinity);
    expect(rows.find((r) => r.name === '无上行')!.ratio).toBe(0);
  });

  it('breaks ratio ties by crowding: 空白 before 一般 before 拥挤', () => {
    // All three have ratio 2.0 (2000 / 1000).
    const rows = payoffTable([opt('拥挤项', { maxLoss: 1000, upside: 2000 }, '拥挤'), opt('一般项', { maxLoss: 1000, upside: 2000 }, '一般'), opt('空白项', { maxLoss: 1000, upside: 2000 }, '空白')])!;
    expect(rows.map((r) => r.crowd)).toEqual(['空白', '一般', '拥挤']);
    expect(rows.map((r) => r.name)).toEqual(['空白项', '一般项', '拥挤项']);
  });

  it('adds the note when testCost is greater than maxLoss', () => {
    const rows = payoffTable([opt('贵', { maxLoss: 500, testCost: 800 }), opt('便宜', { maxLoss: 500, testCost: 500 })])!;
    expect(rows.find((r) => r.name === '贵')!.notes).toContain('最小验证比最大损失还贵，验证方式要换');
    expect(rows.find((r) => r.name === '便宜')!.notes).not.toContain('最小验证比最大损失还贵，验证方式要换');
  });

  it('treats non-finite or negative upside as 0', () => {
    const rows = payoffTable([opt('无穷', { maxLoss: 1000, upside: Infinity }), opt('NaN', { maxLoss: 1000, upside: NaN }), opt('负', { maxLoss: 1000, upside: -500 }), opt('正', { maxLoss: 1000, upside: 1000 })])!;
    for (const name of ['无穷', 'NaN', '负']) {
      const r = rows.find((x) => x.name === name)!;
      expect(r.upside).toBe(0);
      expect(r.ratio).toBe(0);
    }
    expect(rows.find((x) => x.name === '正')!.upside).toBe(1000);
  });

  it('takes a negative maxLoss as its absolute value', () => {
    // 2000 / |-1000| = 2.0
    const rows = payoffTable([opt('A', { maxLoss: -1000, upside: 2000 }), opt('B', { maxLoss: 1000, upside: 1000 })])!;
    const a = rows.find((r) => r.name === 'A')!;
    expect(a.maxLoss).toBe(1000);
    expect(a.ratio).toBe(2);
  });

  it('excludes options without a payoff from the rows', () => {
    const rows = payoffTable([opt('有', { maxLoss: 1000, upside: 2000 }), opt('无', null), opt('也有', { maxLoss: 1000, upside: 500 })])!;
    expect(rows.map((r) => r.name).sort()).toEqual(['也有', '有']);
  });
});

describe('need-map option schema (apps/server/src/maps/atlas.ts)', () => {
  it('declares the payoff property with its five fields', () => {
    const src = readFileSync(fileURLToPath(new URL('../../apps/server/src/maps/atlas.ts', import.meta.url)), 'utf8');
    expect(src).toContain('payoff:');
    for (const field of ['maxLoss', 'upside', 'upsideBasis', 'smallestTest', 'testCost']) {
      expect(src).toContain(`${field}:`);
    }
  });
});

// Real map (sandbox, 2026-11-14): no option had an upside with a basis, and two put their maximum loss at 0.
describe('payoff table with no backed upside', () => {
  it('reports nothing to rank, lists tests cheapest first, and flags a zero maximum loss', async () => {
    const { payoffTable, noBackedUpside, testsFirst } = await import('../../apps/web/lib/asymmetry');
    const rows = payoffTable([
      { name: '闲鱼二手转卖', crowding: { level: '拥挤' }, payoff: { upside: null, maxLoss: 500, testCost: 100, upsideBasis: '没有找到可靠数据', smallestTest: '上架 5 件低价品' } },
      { name: '接设计外包', crowding: { level: '拥挤' }, payoff: { upside: null, maxLoss: 0, testCost: 0, upsideBasis: '', smallestTest: '做 3 个样例投 10 单' } },
      { name: '小红书账号', crowding: { level: '拥挤' }, payoff: { upside: null, maxLoss: 300, testCost: null, upsideBasis: '', smallestTest: '连发 3 篇笔记' } },
    ])!;
    expect(noBackedUpside(rows)).toBe(true);
    expect(testsFirst(rows).map((r) => r.name)).toEqual(['接设计外包', '闲鱼二手转卖', '小红书账号']);
    expect(rows.find((r) => r.name === '接设计外包')!.notes.some((n) => n.startsWith('最大损失写成 0'))).toBe(true);
  });
});
