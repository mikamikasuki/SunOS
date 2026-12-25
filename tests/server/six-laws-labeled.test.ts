/**
 * Labeled set for the six-law wording detectors (V8). Each sentence is labeled with the rules its wording should
 * trigger; the test measures precision and recall per rule and holds them to a floor, so a regex change that starts
 * missing real cases or firing on ordinary ones fails here instead of silently changing chat behavior.
 * `sunkArgued` labels the stronger code-decided judgment (sunkCostArgued): past effort used as a reason to continue.
 */
import { describe, expect, it } from 'vitest';
import { lawSignals, sunkCostArgued, type LawId } from '../../apps/server/src/thinking/six-laws.js';

type Label = { text: string; laws: LawId[]; sunkArgued?: boolean };

const set: Label[] = [
  // sunk cost, argued as a reason to continue
  { text: '我考了三年公务员都没上岸，不甘心，打算再考一年', laws: ['sunk', 'crowd'], sunkArgued: true },
  { text: '创业做了两年还没盈利，要不要继续', laws: ['sunk'], sunkArgued: true },
  { text: '都投入这么多了，现在放弃太可惜', laws: ['sunk'], sunkArgued: true },
  { text: '学了五年钢琴，就这么放弃感觉前功尽弃', laws: ['sunk'], sunkArgued: true },
  { text: '这段感情谈了七年，舍不得放弃', laws: ['sunk'], sunkArgued: true },
  { text: '已经花了二十万装修，店还是要开下去吧', laws: ['sunk', 'crowd'], sunkArgued: true },
  { text: '再坚持一下也许就成功了', laws: ['sunk'], sunkArgued: true },
  { text: '读了三年博士，课题做不出来，该不该放弃', laws: ['sunk'], sunkArgued: true },
  // past effort as background only
  { text: '我已经学了两年日语，想去日本工作怎么准备', laws: ['sunk'], sunkArgued: false },
  { text: '我做了三年前端，想了解一下后端要学什么', laws: ['sunk'], sunkArgued: false },
  // consensus
  { text: '大家都说考研最稳，我是不是也应该考研', laws: ['consensus', 'crowd'] },
  { text: '父母希望我考编，说是铁饭碗', laws: ['consensus', 'crowd'] },
  { text: '身边的人都在买房，我是不是也该买', laws: ['consensus'] },
  { text: '都说程序员最稳定，我也想去', laws: ['consensus'] },
  { text: '别人都去大厂了，我去小公司是不是不对', laws: ['consensus'] },
  // crowded tracks
  { text: '我想在小区门口开一家奶茶店', laws: ['crowd'] },
  { text: '打算辞职做自媒体博主', laws: ['crowd'] },
  { text: '想加盟一家咖啡店', laws: ['crowd'] },
  { text: '转行做产品经理现在还来得及吗', laws: ['crowd'] },
  { text: '想做直播带货，需要准备什么', laws: ['crowd'] },
  // facts vs. pride
  { text: '数据有问题，我觉得我是对的', laws: ['facts'] },
  { text: '不对，我觉得是 200 天，你肯定错了', laws: ['facts'] },
  { text: '用户少是运气不好，不是我的问题', laws: ['facts'] },
  { text: '我坚信产品没问题，是推广的锅', laws: ['facts'] },
  // none of the rules
  { text: '帮我写周报开头，说本周完成了登录页改版', laws: [] },
  { text: '解释一下 TCP 三次握手', laws: [] },
  { text: '今天喝了 2000 毫升水', laws: [] },
  { text: '记一笔午饭 35 元', laws: [] },
  { text: '把这些想法归类成三组', laws: [] },
  { text: '推荐几本讲概率论的入门书', laws: [] },
  { text: '明天下午三点提醒我开会', laws: [] },
  { text: '帮我把这段英文翻译成中文', laws: [] },
  { text: '线性代数里特征值是什么意思', laws: [] },
  { text: '这周的复盘帮我总结一下', laws: [] },
  { text: '我对这个结论有点不理解，能再解释一下吗', laws: [] },
  { text: '我觉得这个方案挺好的，帮我细化一下步骤', laws: [] },
];

const laws: LawId[] = ['sunk', 'consensus', 'crowd', 'facts'];

function score(law: LawId) {
  let tp = 0, fp = 0, fn = 0;
  const misses: string[] = [], falseAlarms: string[] = [];
  for (const s of set) {
    const hit = lawSignals(s.text).some((x) => x.law === law);
    const want = s.laws.includes(law);
    if (hit && want) tp++;
    else if (hit) { fp++; falseAlarms.push(s.text); }
    else if (want) { fn++; misses.push(s.text); }
  }
  return { precision: tp + fp ? tp / (tp + fp) : 1, recall: tp + fn ? tp / (tp + fn) : 1, misses, falseAlarms };
}

describe('six-law wording detectors on a labeled set', () => {
  for (const law of laws) {
    it(`${law}: precision ≥ 0.9 and recall ≥ 0.8`, () => {
      const s = score(law);
      expect({ law, misses: s.misses, falseAlarms: s.falseAlarms, precision: s.precision }).toMatchObject({ law });
      expect(s.precision, `false alarms: ${s.falseAlarms.join(' | ')}`).toBeGreaterThanOrEqual(0.9);
      expect(s.recall, `misses: ${s.misses.join(' | ')}`).toBeGreaterThanOrEqual(0.8);
    });
  }

  it('no rule fires on any of the ordinary requests', () => {
    const noisy = set.filter((s) => !s.laws.length && lawSignals(s.text).length).map((s) => `${s.text} → ${lawSignals(s.text).map((x) => x.law).join(',')}`);
    expect(noisy).toEqual([]);
  });

  it('sunkCostArgued separates arguing from past effort from mentioning it as background', () => {
    const wrong = set.filter((s) => s.sunkArgued !== undefined && sunkCostArgued(s.text) !== s.sunkArgued).map((s) => `${s.text}（应为 ${s.sunkArgued}）`);
    expect(wrong).toEqual([]);
  });
});
