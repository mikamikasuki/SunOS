import { describe, expect, it } from 'vitest';
import {
  settleEvidence,
  updated,
  likelyValue,
  WEAK_HIGH,
  WEAK_LOW,
  type OpenBelief,
} from '../../apps/server/src/brief/belief-evidence.js';
import type { BriefItem } from '../../apps/server/src/brief/brief.js';

const CONDITION = '如果头部厂商连续两个季度不降价或涨价，就改判';

function item(over: Partial<BriefItem> = {}): BriefItem {
  return {
    keyword: 'k', category: 'ai', headline: '', what: '', why: '', action: '', level: '值得看',
    title: '', url: 'https://example.test/x', source: 's', sourceLabel: 's', date: null,
    ...over,
  } as BriefItem;
}

const items: BriefItem[] = [
  item({ headline: '某厂商 API 报价上调', what: '头部厂商连续两个季度涨价，按量计费的报价上调了两成。', url: 'https://example.test/1' }),
  item({ headline: '开源模型刷新榜单', what: '一个开源模型在代码基准上超过了当前最强的闭源模型。', url: 'https://example.test/2' }),
  item({ headline: '招聘报告', what: '今年一季度，初级前端岗位的招聘数量同比增加了两成。', url: 'https://example.test/3' }),
];

const beliefs: OpenBelief[] = [
  { id: 'B1', statement: '主流大模型 API 的价格会再降一半', conditions: CONDITION, probability: 0.7 },
  { id: 'B2', statement: '初级前端岗位会明显减少', conditions: '', probability: 0.6 },
  { id: 'B3', statement: '开源模型追不上闭源', conditions: '', probability: null },
];

const link = (over: Record<string, unknown> = {}) => ({
  belief: 'B1', item: 1, direction: 'contradicts', quote: '头部厂商连续两个季度涨价',
  ifTrue: '较低', ifFalse: '很高', why: '降价是预期', condition: null, ...over,
});

const raw = (...links: unknown[]) => ({ links });

describe('constants and updated()', () => {
  it('exposes the five likelihood values and the weak band', () => {
    expect(likelyValue).toEqual({ 很低: 0.1, 较低: 0.3, 一半: 0.5, 较高: 0.7, 很高: 0.9 });
    expect(WEAK_LOW).toBeCloseTo(2 / 3, 10);
    expect(WEAK_HIGH).toBe(1.5);
  });

  it('applies the odds form', () => {
    // odds = 0.7/0.3 * 0.33 = 0.77, probability = 0.77 / 1.77 = 0.435
    expect(updated(0.7, 0.33)).toBeCloseTo(0.435, 3);
    expect(updated(0.5, 1)).toBeCloseTo(0.5, 10);
    expect(updated(0.5, 5)).toBeCloseTo(0.8333, 3);
  });
});

describe('settleEvidence: link validation', () => {
  it('keeps a valid contradicting link with ratio 0.33', () => {
    const r = settleEvidence(raw(link()), beliefs, items);
    expect(r.checked).toBe(3);
    expect(r.items).toBe(3);
    expect(r.dropped).toEqual([]);
    expect(r.evidence).toHaveLength(1);
    const e = r.evidence[0];
    expect(e.beliefId).toBe('B1');
    expect(e.links).toHaveLength(1);
    expect(e.links[0]).toMatchObject({ item: 0, direction: 'contradicts', ratio: 0.33, condition: null, url: 'https://example.test/1' });
  });

  it('drops unknown belief B9 and malformed belief "2" as unknown', () => {
    const r = settleEvidence(raw(link({ belief: 'B9' }), link({ belief: '2', item: 2 })), beliefs, items);
    expect(r.evidence).toEqual([]);
    expect(r.dropped).toEqual([{ reason: 'unknown', count: 2 }]);
  });

  it('drops out-of-range and non-integer item numbers as unknown', () => {
    const r = settleEvidence(raw(link({ item: 5 }), link({ item: 1.5 }), link({ item: 0 })), beliefs, items);
    expect(r.evidence).toEqual([]);
    expect(r.dropped).toEqual([{ reason: 'unknown', count: 3 }]);
  });

  it('drops a quote that is not in the item text as no_quote', () => {
    const r = settleEvidence(raw(link({ quote: '火星探测器三月发射升空' })), beliefs, items);
    expect(r.evidence).toEqual([]);
    expect(r.dropped).toEqual([{ reason: 'no_quote', count: 1 }]);
  });

  it('accepts a quote that appears only in details or howItWorks', () => {
    const its = [
      item({ headline: '甲', what: '无关内容', details: ['按量计费的报价上调了两成'] }),
      item({ headline: '乙', what: '无关内容', howItWorks: '开源模型在代码基准上超过闭源最强模型' }),
    ];
    const r = settleEvidence(raw(
      link({ item: 1, quote: '按量计费的报价上调了两成' }),
      link({ belief: 'B3', item: 2, quote: '开源模型在代码基准上超过闭源最强模型', ifTrue: '很低', ifFalse: '很高', direction: 'contradicts' }),
    ), beliefs, its);
    expect(r.dropped).toEqual([]);
    expect(r.evidence.map((e) => e.beliefId).sort()).toEqual(['B1', 'B3']);
  });

  it('drops ifTrue equal to ifFalse as weak', () => {
    const r = settleEvidence(raw(link({ ifTrue: '一半', ifFalse: '一半' })), beliefs, items);
    expect(r.evidence).toEqual([]);
    expect(r.dropped).toEqual([{ reason: 'weak', count: 1 }]);
  });

  it('drops 较高 vs 一半 (ratio 1.4) as weak', () => {
    const r = settleEvidence(raw(link({ direction: 'supports', ifTrue: '较高', ifFalse: '一半' })), beliefs, items);
    expect(r.evidence).toEqual([]);
    expect(r.dropped).toEqual([{ reason: 'weak', count: 1 }]);
  });

  it('keeps 很高 vs 一半 (ratio 1.8) as supporting', () => {
    const r = settleEvidence(raw(link({ direction: 'supports', ifTrue: '很高', ifFalse: '一半' })), beliefs, items);
    expect(r.dropped).toEqual([]);
    expect(r.evidence[0].links[0]).toMatchObject({ direction: 'supports', ratio: 1.8 });
  });

  it('drops a stated direction that disagrees with the ratio', () => {
    const r = settleEvidence(raw(link({ direction: 'supports' })), beliefs, items);
    expect(r.evidence).toEqual([]);
    expect(r.dropped).toEqual([{ reason: 'direction', count: 1 }]);
  });

  it('clamps ratio 9 to 5', () => {
    const r = settleEvidence(raw(link({ direction: 'supports', ifTrue: '很高', ifFalse: '很低' })), beliefs, items);
    expect(r.evidence[0].links[0].ratio).toBe(5);
  });

  it('clamps ratio 0.11 to 0.2', () => {
    const r = settleEvidence(raw(link({ ifTrue: '很低', ifFalse: '很高' })), beliefs, items);
    expect(r.evidence[0].links[0]).toMatchObject({ ratio: 0.2, direction: 'contradicts' });
  });

  it('keeps condition only when quoted from the belief conditions', () => {
    const kept = settleEvidence(raw(link({ condition: '头部厂商连续两个季度不降价或涨价' })), beliefs, items);
    expect(kept.evidence[0].links[0].condition).toBe('头部厂商连续两个季度不降价或涨价');
    const other = settleEvidence(raw(link({ condition: '火星探测器三月发射升空' })), beliefs, items);
    expect(other.evidence[0].links[0].condition).toBeNull();
  });

  it('counts a duplicate (same belief and item) once', () => {
    const r = settleEvidence(raw(link(), link({ quote: '按量计费的报价上调了两成' })), beliefs, items);
    expect(r.evidence[0].links).toHaveLength(1);
    expect(r.dropped).toEqual([]);
  });

  it('keeps at most 4 links per belief', () => {
    const many = Array.from({ length: 6 }, (_, i) => item({ headline: `h${i}`, what: `第${i}条：头部厂商连续两个季度涨价` }));
    const links = many.map((_, i) => link({ item: i + 1, quote: `第${i}条：头部厂商连续两个季度涨价` }));
    const r = settleEvidence(raw(...links), beliefs, many);
    expect(r.evidence[0].links).toHaveLength(4);
  });
});

describe('settleEvidence: posterior', () => {
  it('prior 0.7 with one contradicting link of ratio 0.33 gives 0.435', () => {
    const r = settleEvidence(raw(link()), beliefs, items);
    expect(r.evidence[0].prior).toBe(0.7);
    // Exact odds since 2026-11-15 (ratio 1/3, not the displayed 0.33): 2.333 / 3 = 0.778 → 0.4375.
    expect(r.evidence[0].posterior).toBeCloseTo(0.4375, 2);
    expect(r.evidence[0].posterior).not.toBe(0.435);
  });

  it('gives null prior and posterior when probability is null', () => {
    const its = [item({ what: '开源模型在代码基准上超过闭源最强模型' })];
    const r = settleEvidence(raw(link({ belief: 'B3', item: 1, quote: '开源模型在代码基准上超过闭源最强模型', direction: 'supports', ifTrue: '很高', ifFalse: '一半' })), beliefs, its);
    expect(r.evidence[0].prior).toBeNull();
    expect(r.evidence[0].posterior).toBeNull();
    expect(r.evidence[0].links[0].ratio).toBe(1.8);
  });

  it('uses only the strongest of two supporting links, not the product', () => {
    const its = [
      item({ what: '第一条：价格有所下降的消息' }),
      item({ what: '第二条：价格有所下降的消息' }),
    ];
    const r = settleEvidence(raw(
      link({ belief: 'B2', item: 1, quote: '第一条：价格有所下降的消息', direction: 'supports', ifTrue: '很高', ifFalse: '一半' }),
      link({ belief: 'B2', item: 2, quote: '第二条：价格有所下降的消息', direction: 'supports', ifTrue: '很高', ifFalse: '一半' }),
    ), beliefs, its);
    // prior 0.6, strongest ratio 1.8: odds 0.6/0.4 * 1.8 = 2.7, probability 2.7 / 3.7 = 0.730
    expect(r.evidence[0].posterior).toBeCloseTo(0.730, 3);
    expect(r.evidence[0].posterior).not.toBeCloseTo(updated(0.6, 1.8 * 1.8), 2);
  });

  it('multiplies one supporting and one contradicting link', () => {
    const its = [
      item({ what: '支持的消息：招聘数量明显增长' }),
      item({ what: '反对的消息：招聘岗位大幅减少' }),
    ];
    const r = settleEvidence(raw(
      link({ belief: 'B2', item: 1, quote: '支持的消息：招聘数量明显增长', direction: 'supports', ifTrue: '很高', ifFalse: '一半' }),
      link({ belief: 'B2', item: 2, quote: '反对的消息：招聘岗位大幅减少', direction: 'contradicts', ifTrue: '较低', ifFalse: '很高' }),
    ), beliefs, its);
    // prior 0.6, 0.33 * 1.8 = 0.594: odds 1.5 * 0.594 = 0.891, probability 0.891 / 1.891 = 0.471
    // Exact ratios: 1/3 × 1.8 = 0.6; odds 1.5 × 0.6 = 0.9 → 0.4737.
    expect(r.evidence[0].posterior).toBeCloseTo(0.474, 3);
  });
});

describe('settleEvidence: ordering', () => {
  it('puts beliefs with contradicting evidence first and contradicting links first within a belief', () => {
    const its = [
      item({ what: '甲：头部厂商连续两个季度涨价' }),
      item({ what: '乙：招聘数量明显增长' }),
      item({ what: '丙：开源模型在代码基准上超过闭源最强模型' }),
    ];
    const r = settleEvidence(raw(
      link({ belief: 'B1', item: 2, quote: '乙：招聘数量明显增长', direction: 'supports', ifTrue: '很高', ifFalse: '一半' }),
      link({ belief: 'B2', item: 2, quote: '乙：招聘数量明显增长', direction: 'supports', ifTrue: '很高', ifFalse: '一半' }),
      link({ belief: 'B2', item: 3, quote: '丙：开源模型在代码基准上超过闭源最强模型', direction: 'contradicts', ifTrue: '较低', ifFalse: '很高' }),
      link({ belief: 'B2', item: 1, quote: '甲：头部厂商连续两个季度涨价', direction: 'contradicts', ifTrue: '较低', ifFalse: '很高' }),
    ), beliefs, its);
    expect(r.evidence.map((e) => e.beliefId)).toEqual(['B2', 'B1']);
    expect(r.evidence[0].links.map((l) => l.direction)).toEqual(['contradicts', 'contradicts', 'supports']);
  });
});

describe('settleEvidence: raw input', () => {
  it.each([null, undefined, 'text', 42, {}, { links: 'not an array' }])('returns empty evidence for %j without throwing', (bad) => {
    const r = settleEvidence(bad, beliefs, items);
    expect(r.checked).toBe(3);
    expect(r.evidence).toEqual([]);
    expect(r.dropped).toEqual([]);
  });
});

describe('quote check rejects a mostly invented quote (found by the labelled eval review, 2026-11-15)', () => {
  it('one real fragment at the end of an invented quote is not enough', async () => {
    const { quoted } = await import('../../apps/server/src/thinking/six-laws.js');
    const pool = '该厂商宣布 API 再次提价，这是它连续两个季度涨价。';
    expect(quoted('火星基地今年全面建成，外星人已签署合作协议，这是该厂商连续两个季度涨价的结果', pool)).toBe(false);
    expect(quoted('这是它连续两个季度涨价', pool)).toBe(true);
    expect(quoted('API 再次提价，这是它连续两个季度涨价', pool)).toBe(true);
  });
});
