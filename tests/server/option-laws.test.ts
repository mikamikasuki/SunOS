import { describe, expect, it } from 'vitest';
import { optionLawFlags, type LawOption } from '../../apps/web/lib/option-laws';

// Pure function: no database, no model. Each flag is checked by its law and the option it names.

describe('optionLawFlags', () => {
  it('gives no flags when no option states any field', () => {
    const options: LawOption[] = [{ name: '甲' }, { name: '乙' }];
    expect(optionLawFlags(options)).toEqual([]);
    expect(optionLawFlags(options, '甲')).toEqual([]);
  });

  it('flags a shrinking trend, with stronger wording when the option is the top pick', () => {
    const shrinking: LawOption = { name: '甲', trend: { direction: '萎缩', why: '用户数连续下降' } };
    const notTop = optionLawFlags([shrinking], '乙');
    expect(notTop).toHaveLength(1);
    expect(notTop[0]).toMatchObject({ option: '甲', law: 'trend' });
    expect(notTop[0].text).toContain('用户数连续下降');
    expect(notTop[0].text).not.toContain('排在第一');

    const top = optionLawFlags([shrinking], '甲');
    expect(top).toHaveLength(1);
    expect(top[0].law).toBe('trend');
    expect(top[0].text).toContain('排在第一');
    expect(top[0].text).toContain('逆势');
  });

  it('flags crowding only when the option gives no edge', () => {
    const crowded = (edge: string): LawOption => ({ name: '甲', crowding: { level: '拥挤', figure: '约 900 个同类', edge } });
    const flags = optionLawFlags([crowded('')]);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ option: '甲', law: 'crowd' });
    expect(optionLawFlags([crowded('  ')])).toHaveLength(1);
    expect(optionLawFlags([crowded('有一个没人做的细分客户')])).toEqual([]);
  });

  it('flags an empty accrues as pure consumption, and does not flag a missing accrues', () => {
    const flags = optionLawFlags([{ name: '甲', accrues: '' }], '甲');
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ option: '甲', law: 'value' });
    expect(flags[0].text).toContain('不应排第一');
    expect(optionLawFlags([{ name: '甲', accrues: undefined }])).toEqual([]);
    expect(optionLawFlags([{ name: '甲', trend: { direction: '平稳', why: '' } }])).toEqual([]);
  });

  it('adds one consensus flag when every marked option is mainstream, and none on a mix', () => {
    const all = optionLawFlags([{ name: '甲', mainstream: true }, { name: '乙', mainstream: true }]);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ option: null, law: 'consensus' });

    const mixed = optionLawFlags([{ name: '甲', mainstream: true }, { name: '乙', mainstream: false }]);
    expect(mixed).toEqual([]);
  });
});
