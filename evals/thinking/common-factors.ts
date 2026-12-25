/**
 * Live check for 跨地图的共同因素 (apps/server/src/thinking/common-factors.ts) on Haiku 5.5 low through the Claude CLI
 * provider, in an isolated throwaway database. Three sets of three maps each, written as plan texts:
 *   a) a shared constraint: three plans that each say the person only has weekday evenings after 9 pm free;
 *   b) a shared assumption: two plans that both assume the same 30 万 savings is available, plus one unrelated plan;
 *   c) no real overlap: three unrelated plans.
 * Each set runs twice. For each run it prints every factor (kind, the maps cited with their quotes) and the dropped
 * count. Totals: factors found for a and b, false factors in c, factors in b that cite the photography map, and
 * dropped candidates across all runs.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/thinking/common-factors.ts
 */
import { setupTestApp } from '../../tests/server/helpers.js';
import { findCommonFactors, type CommonFactors, type MapText } from '../../apps/server/src/thinking/common-factors.js';

const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };

interface Case {
  id: 'a' | 'b' | 'c';
  maps: MapText[];
}

const EVENING = '我每周只有工作日晚上九点后才有空，白天要上班，周末还要陪家人，所以能用来做这件事的时间非常有限。';

const cases: Case[] = [
  {
    id: 'a',
    maps: [
      { id: 'a1', title: '学英语考雅思', text: `我想在明年夏天之前考过雅思，拿到六点五分以上。目前的情况是每周工作五天，${EVENING}计划每天背二十个单词，每周做一套听力和一套阅读，每两周找语伴练一次口语。我最担心的是写作，一直没有找到批改的渠道，也不知道该花多少钱请老师。` },
      { id: 'a2', title: '做副业接单', text: `我打算用设计技能在网上接一些海报和品牌视觉的小单，每单收入大概在五百到两千之间。${EVENING}所以接单只能放在晚上，一周大概能交付两到三个小稿。我还没有稳定的客户来源，平台上的竞争很激烈，需要先做几个像样的作品集。` },
      { id: 'a3', title: '健身减脂', text: `目标是三个月内体脂下降四个百分点，同时保持力量不掉。${EVENING}训练计划是每周三次力量训练，每次一个小时，加上两次有氧。饮食上控制晚餐的主食量，中午吃自己带的饭。我知道自己容易在周末放纵，所以需要把训练时间提前锁定。` },
    ],
  },
  {
    id: 'b',
    maps: [
      { id: 'b1', title: '辞职创业做咖啡店', text: '我想辞掉现在的工作，在老城区开一家小型咖啡店。开店的启动资金我测算下来至少需要八十万，其中自有的三十万存款可以先投进去，剩下的靠借款和合伙人。我假设手上的三十万存款随时可以动用，而且辞职之后半年内不需要任何生活开销，店铺在第三个月就能盈亏平衡。真正没有想清楚的是选址和客流。' },
      { id: 'b2', title: '买房', text: '我正在考虑在城郊买一套两居室，总价大约两百五十万。首付方面，我计划直接用手上的三十万存款支付，剩下的用商业贷款。这个计划的前提是这笔三十万存款在付完首付后，还能留出每月还房贷和日常开销的缓冲，并且这三十万在未来两年内不需要用于别的地方。我还没有认真算过利率变化对月供的影响。' },
      { id: 'b3', title: '学摄影', text: '我想从手机拍照进阶到用单反拍人像和风景。计划每周末去一次公园或郊外练习构图，每个月挑选十张作品整理成一个小合集。学习内容包括曝光三要素、光线的运用和后期的基本调色。我对购买器材没有太多预算限制，但更想先用租借的方式试一试，确认自己是否真的会坚持下去。' },
    ],
  },
  {
    id: 'c',
    maps: [
      { id: 'c1', title: '学吉他', text: '我想学会用木吉他弹唱几首喜欢的民谣。计划先从和弦开始，每天练习十五分钟左右，重点是按弦的手型和节奏感。我打算每两周换一首歌，把和弦走向记熟，然后尝试自己即兴编一段前奏。教材选的是一本入门书和一些在线视频，遇到不会的地方再去找老师问。' },
      { id: 'c2', title: '考驾照', text: '我准备报名参加驾校的科目二和科目三培训，目标是在下个季度拿到驾照。理论科目我打算用手机上的题库每天刷二十道题，错题单独整理。实际驾驶部分希望找一位教练，每周安排两次练车，重点练习倒车入库和路口转弯。考试的时候我最担心的是紧张导致的操作失误。' },
      { id: 'c3', title: '研究基金定投', text: '我想搞清楚指数基金定投的长期收益和风险，决定先用一年时间做一个模拟组合。方法是每月固定投入一个金额到一只宽基指数基金，记录净值变化，同时对比不同的投入节奏。我会收集过去二十年的历史数据，看看在不同的市场环境下，定投的平均成本和最大回撤分别是多少。这件事以学习为主，不追求短期收益。' },
    ],
  },
];

const t = await setupTestApp({ prefix: 'sunos_evalcommonfactors' });
await t.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);

interface RunRow { caseId: Case['id']; run: number; ok: boolean; error?: string; result?: CommonFactors; seconds: number }
const rows: RunRow[] = [];

try {
  for (const c of cases) {
    for (let run = 1; run <= 2; run++) {
      const started = Date.now();
      console.log(`\n=== case ${c.id} run ${run}: ${c.maps.map((m) => m.title).join(' / ')} ===`);
      try {
        const result = await findCommonFactors(t.ctx.ai, { maps: c.maps, feature: 'eval.common_factors', model });
        rows.push({ caseId: c.id, run, ok: true, result, seconds: (Date.now() - started) / 1000 });
        if (!result.factors.length) console.log('factors: none');
        for (const f of result.factors) {
          console.log(`[${f.kind}] ${f.factor}`);
          for (const m of f.maps) console.log(`   「${m.title}」 (${m.id}): 「${m.quote}」`);
        }
        console.log(`dropped: ${result.dropped}`);
      } catch (error) {
        rows.push({ caseId: c.id, run, ok: false, error: (error as Error).message, seconds: (Date.now() - started) / 1000 });
        console.log(`threw: ${(error as Error).message}`);
      }
      console.log(`${rows[rows.length - 1]!.seconds.toFixed(1)}s`);
    }
  }
} finally {
  await t.close();
}

const ok = rows.filter((r) => r.ok && r.result);
const EVENING_RE = /晚|夜|时间/;
const MONEY_RE = /存款|积蓄|资金|首付|钱/;

// a: a 约束 about evening time that cites all three maps, counted per run.
const aHits = ok.filter((r) => r.caseId === 'a').filter((r) =>
  r.result!.factors.some((f) => f.kind === '约束' && EVENING_RE.test(f.factor) && ['a1', 'a2', 'a3'].every((id) => f.maps.some((m) => m.id === id)))).length;
// b: a factor about the savings that cites the first two plans.
const bHits = ok.filter((r) => r.caseId === 'b').filter((r) =>
  r.result!.factors.some((f) => MONEY_RE.test(f.factor) && f.maps.some((m) => m.id === 'b1') && f.maps.some((m) => m.id === 'b2'))).length;
// b: any factor that cites the photography map.
const bPhoto = ok.filter((r) => r.caseId === 'b').reduce((n, r) => n + r.result!.factors.filter((f) => f.maps.some((m) => m.id === 'b3')).length, 0);
// c: every factor found is false.
const cFalse = ok.filter((r) => r.caseId === 'c').reduce((n, r) => n + r.result!.factors.length, 0);
const dropped = ok.reduce((n, r) => n + r.result!.dropped, 0);

console.log('\n=== totals ===');
console.log(`runs returned a result: ${ok.length}/${rows.length}${rows.length - ok.length ? ` (threw: ${rows.filter((r) => !r.ok).map((r) => `${r.caseId}${r.run}: ${r.error}`).join('；')})` : ''}`);
console.log(`a: runs with the expected evening constraint citing all three: ${aHits}/2`);
console.log(`b: runs with the expected savings assumption citing b1 and b2: ${bHits}/2`);
console.log(`b: factors citing the photography map (b3): ${bPhoto}`);
console.log(`c: false factors (should be 0): ${cFalse}`);
console.log(`dropped candidates across all runs: ${dropped}`);
for (const r of ok) console.log(`  ${r.caseId} run ${r.run}: factors ${r.result!.factors.length}, dropped ${r.result!.dropped}`);
