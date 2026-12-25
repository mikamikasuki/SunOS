/**
 * 里程碑对照: a life plan against the signals it set for itself (「怎么知道走对了」) and the early warnings of its risks,
 * using what the person actually recorded since: finished and open to-dos linked to the map, and journal entries.
 *
 * 实践检验论 only works if the verdict rests on records, so code enforces it:
 * - a signal is 「达到」 or 「落后」 only with a quote that is really in the records (six-laws.ts `quoted`); without
 *   one it is 「没有记录」, which is a finding too: the plan is not being measured;
 * - a risk's early warning is 「出现了」 only with a quote; otherwise it is not reported;
 * - signals and risks are matched by their index in the plan, so the model cannot rename or invent them.
 */
import type { AiService, ModelRef } from '../ai/index.js';
import { quoted } from './six-laws.js';

export type SignalStatus = 'reached' | 'behind' | 'no_record';
export interface SignalCheck { signal: string; status: SignalStatus; evidence: string; next: string }
export interface RiskWarning { risk: string; signal: string; evidence: string; response: string }
export interface MilestoneCheck { signals: SignalCheck[]; warnings: RiskWarning[]; usage?: { inputTokens: number; outputTokens: number; costUsd: number | null } }

const schema = {
  type: 'object', required: ['signals', 'warnings'],
  properties: {
    signals: { type: 'array', items: { type: 'object', required: ['index', 'status', 'evidence', 'next'], properties: {
      index: { type: 'integer', description: '信号编号（S 后面的数字）' },
      status: { type: 'string', enum: ['reached', 'behind', 'no_record'], description: 'reached=记录显示已达到或在按计划推进；behind=记录显示落后；no_record=记录里看不出来' },
      evidence: { type: 'string', description: '支持这个判断的记录原话，逐字照抄；no_record 时留空' },
      next: { type: 'string', description: '落后或没有记录时，这个月能做的一步；达到时可以留空' },
    } } },
    warnings: { type: 'array', description: '只列记录里已经出现了早期信号的风险；没有就留空数组', items: { type: 'object', required: ['index', 'evidence'], properties: {
      index: { type: 'integer', description: '风险编号（R 后面的数字）' },
      evidence: { type: 'string', description: '记录里说明早期信号出现了的原话，逐字照抄' },
    } } },
  },
};

const str = (x: unknown, n: number) => (typeof x === 'string' ? x.trim().slice(0, n) : '');

export function settleMilestones(raw: unknown, signals: string[], risks: { risk: string; signal: string; response: string }[], records: string): MilestoneCheck {
  const r = (raw ?? {}) as Record<string, any>;
  const given = new Map<number, any>();
  for (const s of Array.isArray(r.signals) ? r.signals : []) { const i = Number(s?.index); if (Number.isInteger(i) && !given.has(i)) given.set(i, s); }
  const checks: SignalCheck[] = signals.map((signal, n) => {
    const s = given.get(n + 1);
    const evidence = str(s?.evidence, 200);
    const claimed = s?.status === 'reached' || s?.status === 'behind' ? s.status as SignalStatus : 'no_record';
    // A verdict without a real quote from the records is not a verdict.
    const status: SignalStatus = claimed !== 'no_record' && evidence && quoted(evidence, records) ? claimed : 'no_record';
    return { signal, status, evidence: status === 'no_record' ? '' : evidence, next: str(s?.next, 200) };
  });
  const seen = new Set<number>();
  const warnings: RiskWarning[] = (Array.isArray(r.warnings) ? r.warnings : []).flatMap((w: any) => {
    const i = Number(w?.index) - 1;
    const risk = risks[i];
    const evidence = str(w?.evidence, 200);
    if (!risk || seen.has(i) || !evidence || !quoted(evidence, records)) return [];
    seen.add(i);
    return [{ risk: risk.risk, signal: risk.signal, evidence, response: risk.response }];
  });
  return { signals: checks, warnings };
}

export async function checkMilestones(ai: AiService, input: { goal: string; signals: string[]; risks: { risk: string; signal: string; response: string }[]; records: string; feature: string; model?: ModelRef | null; signal?: AbortSignal }): Promise<MilestoneCheck> {
  if (!input.signals.length) return { signals: [], warnings: [] };
  // The quote check uses exactly what the model was shown: quotes from records beyond the cut used to pass (found by the
  // test agent, 2026-11-17).
  const shown = input.records.slice(0, 8000);
  const r = await ai.generate({ feature: input.feature, model: input.model ?? null, signal: input.signal, schema, maxTokens: 2500, lens: 'none', writing: false,
    system: '你在用一个人自己的记录，检验他的计划有没有走在正确的路上。只依据给出的记录判断，不推测，不安慰。记录里看不出来的就判 no_record，这本身说明计划没有被衡量。引用必须逐字来自记录。使用简体中文。',
    prompt: `目标：${input.goal}\n\n计划里定下的「怎么知道走对了」：\n${input.signals.map((s, i) => `S${i + 1}. ${s}`).join('\n')}\n\n计划里的风险和它的早期信号：\n${input.risks.map((x, i) => `R${i + 1}. ${x.risk}（早期信号：${x.signal}）`).join('\n') || '（无）'}\n\n这个人最近的记录：\n${shown || '（没有记录）'}` });
  return { ...settleMilestones(r.json, input.signals, input.risks, shown), usage: r.usage };
}

const statusLabel: Record<SignalStatus, string> = { reached: '达到', behind: '落后', no_record: '没有记录' };
export function milestonesMarkdown(goal: string, m: MilestoneCheck) {
  const lines = m.signals.map((s) => `- **${statusLabel[s.status]}**　${s.signal}${s.evidence ? `\n  依据：「${s.evidence}」` : ''}${s.next ? `\n  这个月：${s.next}` : ''}`);
  const none = m.signals.filter((s) => s.status === 'no_record').length;
  return [`**「${goal}」的里程碑对照**`, lines.join('\n') || '这张地图没有写「怎么知道走对了」。',
    m.warnings.length ? `**已经出现的风险信号**\n${m.warnings.map((w) => `- ${w.risk}：「${w.evidence}」。应对：${w.response}`).join('\n')}` : '',
    none ? `> ${none} 个信号在记录里看不出来。把对应的进展记进日记或待办，下个月才能判断。` : ''].filter(Boolean).join('\n\n');
}
