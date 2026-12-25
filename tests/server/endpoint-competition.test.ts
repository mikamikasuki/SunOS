import { describe, expect, it } from 'vitest';
import { endpointRule, entryOnly, settleChecks, sixLaws, sixLawsRules } from '../../apps/server/src/thinking/six-laws.js';
import { groundingRules } from '../../apps/server/src/research/reality.js';
import { sunxuePrinciples, userFramework } from '../../apps/server/src/thinking/sunxue.js';

// The user's correction of 2026-11-18: every judgment about a path works backward from the result that counts as
// winning. 同质化竞争 is the competition at that end (graduates of the same programme for the same jobs, people now
// crowding into AI), not the competition to get into the path (admission rates, applicant numbers).

const crowd = sixLaws.find((l) => l.id === 'crowd')!;

describe('the rule works backward from the end', () => {
  it('the crowd rule judges where people compete after finishing the path, and calls entry figures a cost', () => {
    expect(crowd.requires).toContain('从终点倒推');
    expect(crowd.requires).toContain('走完这条路以后');
    expect(crowd.requires).toMatch(/报录比、录取率[^。]*只是进入这条路的成本/);
    expect(crowd.violation).toContain('只用入口竞争');
  });

  it('the shared rule goes into every lensed prompt and into field research and planning, for all fields', () => {
    expect(endpointRule).toContain('同质化竞争指的是终点的竞争，不是入口的竞争');
    expect(endpointRule).toMatch(/升学.*考证.*转行.*开店.*创业.*投资/);
    expect(sixLawsRules()).toContain(endpointRule);
    expect(groundingRules).toContain(endpointRule);
  });

  it('本质是赢 starts from the end result, and 非对称竞争 counts competition at the end', () => {
    expect(sunxuePrinciples.find((p) => p.id === 'win')!.apply).toContain('倒推');
    expect(userFramework.principles.find((p) => p.name === '非对称竞争')!.apply).toContain('竞争多少看终点');
  });
});

describe('a crowding finding that judges only the entry does not stand', () => {
  // The finding the user quoted, as the reviewer wrote it.
  const pasted = {
    law: 'crowd', status: 'warn',
    finding: '对读研赛道的拥挤程度只用了「录取率低、资助少」这类定性描述，没有给出申请人数、录取率等数字，也没有写清自己凭什么在申请中有差异。',
    evidence: '录取率低、资助少',
    fix: '对计划申请的 2 至 3 个具体项目写出公开的申请人数与录取率（需标注来源或注明待核实），并说明自己在申请中的差异点。',
  };
  const input = { question: '具身智能读研还是转向现场电工', conclusion: '读研方向录取率低、资助少，先工作一年再决定。' };

  it('entryOnly tells entry-only wording from wording about the end', () => {
    expect(entryOnly(`${pasted.finding}${pasted.fix}`)).toBe(true);
    expect(entryOnly('没有写毕业后同类具身智能硕士有多少人在争对口岗位')).toBe(false);
    expect(entryOnly('报录比很高，但毕业后就业不挤')).toBe(false);
    expect(entryOnly('没有写清凭什么不同')).toBe(false);
  });

  it('the pasted finding is set aside', () => {
    const checks = settleChecks({ checks: [pasted] }, input);
    expect(checks.find((c) => c.law === 'crowd')!.status).toBe('na');
  });

  it('a finding about the end market stays', () => {
    const end = { ...pasted, finding: '没有写毕业后同期具身智能方向的硕士和对口岗位数量，也没有写在求职时凭什么胜出。', fix: '补上毕业那年对口岗位数和同类毕业生数的对比，以及 CS 加电工控制经验在求职中的差异。' };
    const checks = settleChecks({ checks: [end] }, input);
    expect(checks.find((c) => c.law === 'crowd')!.status).toBe('warn');
  });

  it('other rules are not affected by entry wording', () => {
    const value = { ...pasted, law: 'value' };
    expect(settleChecks({ checks: [value] }, input).find((c) => c.law === 'value')!.status).toBe('warn');
  });
});
