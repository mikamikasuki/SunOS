/**
 * Reality review: after a map is drafted, its own assumptions are checked against the field research and the affected
 * nodes are rewritten with the evidence worked into them, instead of the research sitting in a separate digest that the
 * draft mentions once. For each assumption the review states whether it holds, what the evidence is, what it means for
 * this person (background, mechanism, conditions), and how the content changes. The original text is kept in the node's
 * data so the change can be seen and undone.
 */
import type { AiService, ModelRef } from '../ai/index.js';
import { rows, tx, type Db } from '../db.js';
import { adjudicationText, skepticismRules } from './adjudicate.js';
import type { RealityReport } from './reality.js';
import { feasibilityWithoutOutcome, sellsToReaders } from './source-tiers.js';

export interface RealityRevision {
  nodeId: string;
  title: string;
  assumption: string;
  verdict: '成立' | '不成立' | '部分成立' | '证据不足';
  evidence: string;
  meaning: string;
}

const reviewSchema = {
  type: 'object', required: ['revisions'],
  properties: {
    revisions: {
      type: 'array', maxItems: 12,
      items: {
        type: 'object', required: ['ref', 'assumption', 'verdict', 'evidence', 'meaning', 'summary'],
        properties: {
          ref: { type: 'string', description: '节点编号，原样照抄，例如 n12' },
          assumption: { type: 'string', description: '这个节点隐含或明说的、需要现实检验的前提（例如「转数据分析更容易」「6 个月能找到工作」「起薪约 X」）' },
          verdict: { type: 'string', enum: ['成立', '不成立', '部分成立', '证据不足'] },
          evidence: { type: 'string', description: '调研里支持这个判断的具体证据：数字、口径、平台和日期；只能来自下面的调研' },
          meaning: { type: 'string', description: '这对提问者意味着什么：背景（为什么会这样，机制是什么）、在什么条件下成立或不成立、他该怎么调整。3-5 句，具体' },
          summary: { type: 'string', description: '改写后的节点内容：保留原内容中仍然成立的部分，把修正后的判断、证据（写明来源和时间）、背景和条件、具体做法融入正文，不要只在末尾加一句。长度与原内容相近或略长' },
        },
      },
    },
  },
};

/** The whole report as evidence, including the voices and the evidence behind each verdict, not only the verdicts. */
export function realityEvidenceText(r: RealityReport) {
  const beliefs = r.beliefs.map((b) => `- 「${b.belief}」→ ${b.verdict}：${b.reality}${b.evidence?.length ? `\n  依据：${b.evidence.slice(0, 4).map((e) => `${e.point}（${e.platform}${e.date ? `，${e.date}` : ''}）`).join('；')}` : ''}`).join('\n');
  const markets = (r.markets ?? []).map((m) => `- ${m.option}：${m.verdict}；需求 ${m.demand}；竞争 ${m.competition}；趋势 ${m.trend}（${m.source}${m.date ? `，${m.date}` : ''}）`).join('\n');
  const signals = r.signals.slice(0, 15).map((s) => `- ${s.metric}：${s.value}（${s.source}${s.date ? `，${s.date}` : ''}）`).join('\n');
  const voices = r.voices.slice(0, 15).map((v) => `- [${v.stance}] ${v.gist}（${v.platform}${v.date ? `，${v.date}` : ''}）`).join('\n');
  return `调研时间：${r.asOf}
基本面：${r.firstPrinciples}
常见说法检验：
${beliefs || '（无）'}
各方向供需对比：
${markets || '（无）'}
硬数据：
${signals || '（无）'}
亲历者反馈：
${voices || '（无）'}
对用户的含义：${r.implications.join('；')}
局限：${r.caveats.join('；')}${adjudicationText(r.adjudication)}`;
}

export async function reviewWithReality(db: Db, ai: AiService, mapId: string, report: RealityReport, brief: string, model?: ModelRef | null): Promise<{ reviewed: number; revised: number; revisions: RealityRevision[] }> {
  const nodes = await rows<{ id: string; title: string; summary: string; parent_id: string | null }>(db, 'SELECT id, title, summary, parent_id FROM map_nodes WHERE map_id=$1 AND parent_id IS NOT NULL ORDER BY position, created_at LIMIT 160', [mapId]);
  if (!nodes.length) return { reviewed: 0, revised: 0, revisions: [] };
  const refs = new Map(nodes.map((n, i) => [`n${i + 1}`, n]));
  const listing = [...refs].map(([ref, n]) => `[${ref}] ${n.title}：${String(n.summary ?? '').replace(/\s+/g, ' ').slice(0, 260)}`).join('\n');
  const result = await ai.generate({
    feature: 'maps', model, schema: reviewSchema, maxTokens: 12000,
    system: `你在用真实世界调研核对一张地图。地图是先写好的，里面有很多没经过检验的前提。你的任务：
1. 找出最影响用户决定的 6-12 个节点：它们的前提被调研推翻、只部分成立，或者调研里有对用户有决定性、但节点没用上的证据。
2. 对每个节点写清：前提是什么、调研结论、具体证据（只能来自调研，写来源和时间）、这对用户意味着什么（背景、机制、条件、怎么调整）。
3. 改写节点内容，把这些融入正文。不是在末尾加一句「据调研」，而是让判断、证据、背景和做法成为内容本身。
调研没覆盖的节点不要改；调研对某个前提证据不足时，verdict 写「证据不足」，summary 原样照抄原内容，不要把原内容改成「这需要验证」。行业规模、长期预测和平均薪资不能作为「有前景」的依据。证据来自卖课、招生或招聘平台宣传时，在正文里写明是谁发布的。
判断「容易不容易进入」只能用结果侧证据（每岗投递数、回复率或面试率、录取率、应届生失业率、亲历者从投递到 offer 的记录）；入门级岗位占比、市场规模、增长预测只是供给侧数字，不能单独写成「更容易」「入口更宽」。调研里供给侧数字和亲历者反馈冲突时，以亲历者的结果为准，并在正文里写明冲突。
调研附有证据裁决时，裁决优先于调研里的原始结论：被裁决为「经不起检验」的说法不能作为任何改写的依据，节点里如果用了它，就把它改成「常见但不成立的说法」并写明谁在说、为什么不成立；「有争议」的写成冲突并按较坏的一方规划；只有「可作事实」的能直接当事实写。节点里的乐观前提（更快、更容易、更赚钱）没有离结果近的证据支持时，要改成按较坏情况规划，并写出结果落在较坏四分之一时会怎样。
${skepticismRules}
改写后的内容会直接给用户看：不要写节点编号（n1、n26 这类），提到其他步骤时写它的名称。`,
    prompt: `${brief}\n\n真实世界调研：\n${realityEvidenceText(report)}\n\n地图节点（编号、标题、当前内容）：\n${listing}`,
  });
  const out = ((result.json ?? {}) as { revisions?: { ref: string; assumption: string; verdict: RealityRevision['verdict']; evidence: string; meaning: string; summary: string }[] }).revisions ?? [];
  const revisions: RealityRevision[] = [];
  const skipped: RealityRevision[] = [];
  await tx(db, async (c) => {
    for (const r of out) {
      const node = refs.get(String(r.ref).trim());
      if (!node || !r.summary?.trim() || revisions.some((x) => x.nodeId === node.id)) continue;
      // 「证据不足」 is reported, not written into the node: turning a concrete step into 「需要验证」 makes the map worse.
      if (r.verdict === '证据不足') { skipped.push({ nodeId: node.id, title: node.title, assumption: r.assumption, verdict: r.verdict, evidence: r.evidence, meaning: r.meaning }); continue; }
      // A rewrite that calls a path easier on supply numbers alone, or leans on a course seller without saying so, is
      // exactly the kind of misleading text the review exists to remove; it is recorded but not written.
      if (feasibilityWithoutOutcome(r.summary) || (sellsToReaders(`${r.summary} ${r.evidence}`) && !/卖课|培训机构|课程|招生|宣传|有利益|获益/.test(r.summary))) {
        skipped.push({ nodeId: node.id, title: node.title, assumption: r.assumption, verdict: '证据不足', evidence: r.evidence, meaning: r.meaning });
        continue;
      }
      // Internal node references must never reach the user.
      if (/\bn\d{1,3}\b/.test(r.summary)) continue;
      // Only the generated text is replaced; the original stays in data.realityReview so it can be shown and restored.
      const applied = await c.query(`UPDATE map_nodes SET summary=$2, data = data || jsonb_build_object('realityReview', $3::jsonb) WHERE id=$1 AND map_id=$4 AND summary=$5`,
        [node.id, r.summary.trim(), JSON.stringify({ before: node.summary, assumption: r.assumption, verdict: r.verdict, evidence: r.evidence, meaning: r.meaning, asOf: report.asOf }), mapId, node.summary]);
      if (!applied.rowCount) continue;
      revisions.push({ nodeId: node.id, title: node.title, assumption: r.assumption, verdict: r.verdict, evidence: r.evidence, meaning: r.meaning });
    }
    await c.query("UPDATE maps SET meta = meta || jsonb_build_object('realityReview', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify({ asOf: report.asOf, reviewed: nodes.length, revisions, unverified: skipped })]);
  });
  return { reviewed: nodes.length, revised: revisions.length, revisions };
}
