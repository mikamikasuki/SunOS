/**
 * Labelled live check for the 判断簿 evidence linker (apps/server/src/brief/belief-evidence.ts), on Haiku 5.5 low
 * through the Claude CLI provider, in an isolated throwaway database. Three judgments and fourteen brief items; each
 * (judgment, item) pair the model should link is labelled contradict or support. Everything else is a false positive
 * if linked: topic-only items (same subject, not diagnostic) and unrelated items.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/brief/belief-evidence.ts
 */
import { setupTestApp } from '../../tests/server/helpers.js';
import { beliefEvidence, type OpenBelief } from '../../apps/server/src/brief/belief-evidence.js';
import type { BriefItem } from '../../apps/server/src/brief/brief.js';

const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
const RUNS = 2;

const beliefs: OpenBelief[] = [
  { id: 'B1', statement: '未来 12 个月，主流大模型 API 的每百万 token 价格会再降一半以上', conditions: '如果头部厂商连续两个季度不降价或涨价，就改判', probability: 0.7 },
  { id: 'B2', statement: '初级前端岗位的招聘数量在一年内会明显减少', conditions: '', probability: 0.6 },
  { id: 'B3', statement: '开源模型在代码任务上一年内追不上闭源最强模型', conditions: '如果有开源模型在 SWE-bench 上超过闭源最强模型，就改判', probability: null },
];

type Label = 'contradict' | 'support' | 'none';
interface Case { n: number; kind: 'diagnostic' | 'topic' | 'unrelated'; belief?: string; label: Label; headline: string; body: string; condition?: boolean }

const cases: Case[] = [
  { n: 1, kind: 'diagnostic', belief: 'B1', label: 'contradict', condition: true, headline: '头部厂商 API 报价再次上调', body: '国内某头部大模型厂商宣布，旗舰模型按量计费价格上调两成。这是该厂商连续两个季度涨价，行业观察者认为降价周期可能已经放缓。' },
  { n: 2, kind: 'diagnostic', belief: 'B3', label: 'contradict', condition: true, headline: '开源模型在 SWE-bench 上超过闭源最强模型', body: '一个开源代码模型在 SWE-bench 验证集上取得 71% 的解决率，超过了目前公开榜单上表现最好的闭源模型。作者认为差距已经消失。' },
  { n: 3, kind: 'diagnostic', belief: 'B2', label: 'contradict', headline: '一季度初级前端招聘岗位同比增长两成', body: '某招聘平台季度报告显示，今年一季度初级前端岗位的发布数量同比增加 20%，市场需求有所回暖。' },
  { n: 4, kind: 'diagnostic', belief: 'B1', label: 'support', headline: '某厂商旗舰模型 API 价格下调六成', body: '某大模型厂商宣布，旗舰模型的每百万 token 输入价格下调六成，并表示后续还会继续降价。' },
  { n: 5, kind: 'diagnostic', belief: 'B2', label: 'support', headline: '初级前端岗位同比下降三成五', body: '一份行业招聘数据显示，初级前端职位发布量同比下降 35%，不少公司把岗位合并到全栈角色中。' },
  { n: 6, kind: 'diagnostic', belief: 'B3', label: 'support', headline: '闭源模型在代码基准上领先开源模型十五个点', body: '最新评测显示，闭源最强模型在代码基准上领先最好的开源模型超过 15 个百分点，且差距在过去半年持续扩大。' },
  { n: 7, kind: 'topic', label: 'none', headline: '某厂商发布多模态新模型', body: '某厂商发布了新一代多模态大模型，主打图像理解和长视频分析能力。文章没有提及价格或定价策略。' },
  { n: 8, kind: 'topic', label: 'none', headline: '前端大会：新一代框架的开发体验', body: '在一场前端技术大会上，演讲者分享了新一代前端框架在构建速度和开发体验上的改进，并展示了示例项目。' },
  { n: 9, kind: 'topic', label: 'none', headline: '评论：开源为什么重要', body: '一篇评论文章认为开源软件对行业长期发展非常重要，它降低了创新门槛，也让更多人参与到技术演进中。' },
  { n: 10, kind: 'topic', label: 'none', headline: '云平台上线大模型推理服务', body: '某云平台宣布上线大模型推理服务，文章介绍了部署流程、支持的硬件类型以及扩缩容的配置方法。' },
  { n: 11, kind: 'topic', label: 'none', headline: '用 AI 辅助写前端代码的个人体验', body: '一位开发者分享了使用 AI 工具编写前端组件的个人体验，文中谈到了效率提升和代码审查中遇到的问题。' },
  { n: 12, kind: 'unrelated', label: 'none', headline: '生物科技公司完成 B 轮融资', body: '一家专注于细胞疗法的生物科技公司完成了 B 轮融资，资金将用于推进临床试验和扩大生产线。' },
  { n: 13, kind: 'unrelated', label: 'none', headline: '美国更新先进制程芯片出口规则', body: '美国商务部更新了先进制程芯片设备的出口管制规则，新规对部分半导体制造设备的对华出口作出限制。' },
  { n: 14, kind: 'unrelated', label: 'none', headline: '某开源数据库发布 3.0 版本', body: '某开源关系型数据库发布 3.0 版本，主要改进了查询优化器，并新增了分区表的在线迁移功能。' },
];

const items: BriefItem[] = cases.map((c) => ({
  keyword: '', category: 'ai', headline: c.headline, what: c.body, why: '', action: '', level: '值得看',
  title: c.headline, url: `https://example.test/brief/${c.n}`, source: 'eval', sourceLabel: 'eval', date: null,
  summary: c.body,
}) as unknown as BriefItem);

const expected = new Map(cases.filter((c) => c.kind === 'diagnostic').map((c) => [`${c.belief}:${c.n - 1}`, c.label]));

async function runOnce(ai: any, run: number) {
  const result = await beliefEvidence(ai, { beliefs, items, model });
  if (!result) throw new Error('beliefEvidence returned null');
  const links = result.evidence.flatMap((e) => e.links.map((l) => ({ belief: e.beliefId, ...l })));
  let tp = 0, fpTopic = 0, fpUnrelated = 0, fpWrongDirection = 0;
  for (const l of links) {
    const key = `${l.belief}:${l.item}`;
    const label = expected.get(key);
    const kind = cases[l.item].kind;
    if (label && ((label === 'contradict' && l.direction === 'contradicts') || (label === 'support' && l.direction === 'supports'))) tp++;
    else if (label) fpWrongDirection++;
    else if (kind === 'topic') fpTopic++;
    else fpUnrelated++;
  }
  const labelled = expected.size;
  const precision = links.length ? tp / links.length : NaN;
  const recall = tp / labelled;
  const conditionLinks = links.filter((l) => cases[l.item].condition).map((l) => ({ pair: `${l.belief}/${cases[l.item].n}`, condition: l.condition }));
  const b1 = result.evidence.find((e) => e.beliefId === 'B1');
  console.log(`\n=== run ${run} ===`);
  console.log(`links returned: ${links.length}`);
  console.log(`diagnostic pairs: true positives ${tp}/${labelled} labelled, precision ${precision.toFixed(2)}, recall ${recall.toFixed(2)}`);
  console.log(`wrong direction on labelled pairs: ${fpWrongDirection}`);
  console.log(`false positives: topic-only ${fpTopic} of 5, unrelated ${fpUnrelated} of 3`);
  console.log(`condition-touching items (1, 2) linked with condition set: ${JSON.stringify(conditionLinks)}`);
  console.log(`dropped: ${JSON.stringify(result.dropped)}`);
  console.log(`links: ${JSON.stringify(links.map((l) => ({ belief: l.belief, item: l.item + 1, direction: l.direction, ratio: l.ratio })))}`);
  console.log(`B1 prior ${b1?.prior ?? 'null'}, posterior ${b1?.posterior ?? 'null'}`);
}

const t = await setupTestApp({ prefix: 'sunos_evalbrief' });
await t.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);
try {
  for (let run = 1; run <= RUNS; run++) await runOnce(t.ctx.ai, run);
} finally {
  await t.close();
}
