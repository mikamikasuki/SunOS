/**
 * 反方辩护 for major decisions (after Khan et al., ICML 2024: a judge who hears the strongest case for each side decides
 * better than one who hears only one). A separate call argues for the runner-up option, citing only the evidence and the
 * person's own facts; the answer must then answer it point by point and keep or change its recommendation. Code checks
 * that the rewritten answer actually discusses the runner-up.
 *
 * It runs only when a decision is major, because it costs a call and a rewrite: hard-to-undo wording in the question,
 * a recommended option that cannot be reversed or whose worst loss exceeds what the person can bear, or a computation
 * that sits close to its flip point.
 */
import type { AiService, ModelRef } from '../ai/index.js';
import type { CalcResult } from './decision-calc.js';

export interface OpposingCase { option: string; points: { point: string; basis: string }[]; responded: boolean }

const majorWording = /辞职|裸辞|买房|卖房|贷款|房贷|借钱|借贷|抵押|创业|结婚|离婚|移民|全部(?:积蓄|存款)|all.?in|梭哈/i;

/**
 * The option to argue for: the runner-up when there is one, otherwise the best-valued option that was filtered out
 * (unbearable or dominated). The second case matters most: when the person's own idea (「用全部积蓄买房」) exceeds what
 * they can bear, the computation leaves no runner-up, and the answer advises against what they wanted (real run,
 * 2026-11-14).
 */
export function challenger(calc: CalcResult | null | undefined): string | null {
  if (!calc?.best) return null;
  if (calc.runnerUp) return calc.runnerUp;
  const others = calc.options.filter((o) => o.name !== calc.best).sort((a, b) => b.ev - a.ev);
  return others[0]?.name ?? null;
}

/** Why this decision counts as major, or null. */
export function majorDecision(question: string, calc: CalcResult | null | undefined): string | null {
  if (!calc?.best || !challenger(calc)) return null;
  const best = calc.options.find((o) => o.name === calc.best);
  if (calc.flip?.close) return '结论离翻转点很近';
  if (best && best.bearable === false) return '推荐方案的最大损失超过承受线';
  if (best && !best.reversible) return '推荐方案不能反悔';
  const m = question.match(majorWording);
  return m ? `涉及「${m[0]}」这类难以撤回的决定` : null;
}

const schema = {
  type: 'object', required: ['points'],
  properties: {
    points: {
      type: 'array', description: '2-3 条最有力的论点，按力度排序',
      items: { type: 'object', required: ['point', 'basis'], properties: {
        point: { type: 'string', description: '为什么另一个方案其实更好，一句话' },
        basis: { type: 'string', description: '依据：证据编号如 [2]，或「用户自述：……」；没有依据的论点不要写' },
      } },
    },
  },
};

/** The strongest case for the runner-up, from evidence and the person's facts only; points without a basis are dropped. */
export async function opposingCase(ai: AiService, input: { feature: string; model?: ModelRef | null; signal?: AbortSignal; question: string; said: string; evidence: string[]; calc: CalcResult }): Promise<{ case: OpposingCase | null; usage?: import('../ai/types.js').Usage }> {
  const runnerUp = challenger(input.calc)!;
  const table = input.calc.options.map((o) => `${o.name}：成功率 ${Math.round(o.probability * 100)}%，期望值 ${o.ev}${input.calc.unit}，失败时 ${o.ifFails}${input.calc.unit}，${o.reversible ? '能反悔' : '不能反悔'}`).join('\n');
  const r = await ai.generate({ feature: input.feature, model: input.model ?? null, signal: input.signal, lens: 'none', writing: false, schema, maxTokens: 1200,
    system: `你是反方律师。现在的推荐是「${input.calc.best}」，你的任务是为「${runnerUp}」做最有力的辩护。只能用给出的证据和提问者自己说过的事实，每条论点写明依据；找不到依据的论点不要写。不要和稀泥，也不要编造。使用简体中文。`,
    prompt: `问题：${input.question.slice(0, 1000)}\n\n提问者说过的话：\n${input.said.slice(-1500)}\n\n证据：\n${input.evidence.map((e, i) => `[${i + 1}] ${e}`).join('\n') || '（没有）'}\n\n各方案的计算：\n${table}` });
  const raw = Array.isArray((r.json as { points?: unknown })?.points) ? (r.json as { points: any[] }).points : [];
  const points = raw.map((p) => ({ point: String(p?.point ?? '').trim().slice(0, 200), basis: String(p?.basis ?? '').trim().slice(0, 200) }))
    // A citation must point at an entry that exists: a made-up [9] with two entries is not a basis (code review, 2026-11-14).
    .filter((p) => p.point && p.basis && (/用户自述|自述/.test(p.basis) || [...p.basis.matchAll(/\[(\d{1,2})\]/g)].some((m) => Number(m[1]) >= 1 && Number(m[1]) <= input.evidence.length))).slice(0, 3);
  return { case: points.length ? { option: runnerUp, points, responded: false } : null, usage: r.usage };
}

/** The rewrite instruction that makes the answer face the opposing case. */
export function opposingRepair(c: OpposingCase): string {
  return `【系统校验】这是一个重大决定。反方为「${c.option}」提出了最有力的论点：\n${c.points.map((p, i) => `${i + 1}. ${p.point}（${p.basis}）`).join('\n')}\n请在回答里加一段回应：写明「${c.option}」这个方案名，逐条说哪条成立、哪条不成立、为什么（引用证据或用户的事实），再据此保持或改变推荐。其余内容保持不变，提案保持不变；用户没有看到你之前的版本，按第一次回答来写，不要提及这次校验。`;
}

/** Whether the answer engaged with the opposing case: it names the runner-up option. */
export const respondsTo = (reply: string, c: OpposingCase) => reply.includes(c.option);
