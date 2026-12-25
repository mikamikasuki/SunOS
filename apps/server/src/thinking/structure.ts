/**
 * 结构分析 (structural thinking): look past events to the structure that produces them, the way first-principles
 * analysis looks past analogies to facts.
 *
 *   1. 结构图   the elements, each with an id: actors and their incentives and power (A), rules and regulation (R),
 *              cost curves of the technologies involved with their direction (C), where capital is flowing (K), and
 *              population and demand (P). Each element states its evidence or is marked as an inference.
 *   2. 推演     the structural shifts these produce (what changes, who gains, who loses, over what horizon), each citing
 *              the element ids it rests on; then what it means for this person and one move to make.
 *   3. Code drops shifts that cite no existing element, so nothing floats free of the structure, and an independent
 *      six-law review (six-laws.ts) checks the implications.
 */
import { addUsage, type AiService, type ModelRef, type Usage } from '../ai/index.js';
import { auditSixLaws, flaggedChecks, type LawCheck } from './six-laws.js';

export type ElementKind = '参与者' | '规则' | '成本曲线' | '资本' | '人群与需求';
export interface Element { id: string; kind: ElementKind; name: string; detail: string; evidence: string; inferred: boolean }
export interface Shift { change: string; winners: string; losers: string; horizon: string; uses: string[] }
export interface Structure {
  topic: string; at: string;
  elements: Element[];
  shifts: Shift[];
  /** Shifts the model gave that cited no existing element; dropped from `shifts`, counted so the page can say so. */
  dropped: number;
  forYou: string; move: string;
  lawChecks?: LawCheck[];
  usage: Usage;
}

const prefix: Record<ElementKind, string> = { 参与者: 'A', 规则: 'R', 成本曲线: 'C', 资本: 'K', 人群与需求: 'P' };
const kinds = Object.keys(prefix) as ElementKind[];

const mapSchema = {
  type: 'object', required: ['elements'],
  properties: {
    elements: {
      type: 'array', description: '8-14 个结构要素，五类都要覆盖到（确实不相关的类可以缺）',
      items: { type: 'object', required: ['kind', 'name', 'detail', 'evidence', 'inferred'], properties: {
        kind: { type: 'string', enum: kinds },
        name: { type: 'string', description: '简短名称，例如「平台」「监管部门」「AI 生成工具」' },
        detail: { type: 'string', description: '参与者写激励和权力；规则写它限制或鼓励什么；成本曲线写方向（在降还是在升）和速度；资本写流向；人群写规模和变化' },
        evidence: { type: 'string', description: '依据：数据、来源或可核实的事实；只是推断就写推断的理由' },
        inferred: { type: 'boolean', description: '没有直接依据、是推断时为 true' },
      } },
    },
  },
};

const shiftSchema = {
  type: 'object', required: ['shifts', 'forYou', 'move'],
  properties: {
    shifts: {
      type: 'array', description: '2-5 个由这些要素共同推出的结构性变化',
      items: { type: 'object', required: ['change', 'winners', 'losers', 'horizon', 'uses'], properties: {
        change: { type: 'string', description: '什么在变，一句话' },
        winners: { type: 'string', description: '谁因此受益' },
        losers: { type: 'string', description: '谁因此受损' },
        horizon: { type: 'string', description: '大约多长时间内显现' },
        uses: { type: 'array', items: { type: 'string' }, description: '推出这个变化用到的要素编号，原样照抄，例如 ["A1","C2"]' },
      } },
    },
    forYou: { type: 'string', description: '对提问者的处境意味着什么：该站在受益的一边还是避开受损的一边，具体到他' },
    move: { type: 'string', description: '今天或本周可以做的一步，顺着结构走而不是逆着走' },
  },
};

const str = (x: unknown, n: number) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
const add = (a: Structure['usage'], b?: Usage) => addUsage(a, b);

/** Elements numbered by kind (A1, R1, C1…), from whatever order the model gave. */
export function numberElements(raw: unknown): Element[] {
  const list = Array.isArray((raw as { elements?: unknown })?.elements) ? (raw as { elements: any[] }).elements : [];
  const counts: Partial<Record<ElementKind, number>> = {};
  return list.filter((e) => kinds.includes(e?.kind) && str(e?.name, 40)).slice(0, 16).map((e) => {
    const kind = e.kind as ElementKind;
    counts[kind] = (counts[kind] ?? 0) + 1;
    return { id: `${prefix[kind]}${counts[kind]}`, kind, name: str(e.name, 40), detail: str(e.detail, 300), evidence: str(e.evidence, 200), inferred: Boolean(e.inferred) || !str(e.evidence, 200) };
  });
}

/** Shifts that cite at least one existing element; unknown ids are removed from `uses`. */
export function settleShifts(raw: unknown, elements: Element[]): { shifts: Shift[]; dropped: number } {
  const ids = new Set(elements.map((e) => e.id));
  const list = Array.isArray((raw as { shifts?: unknown })?.shifts) ? (raw as { shifts: any[] }).shifts : [];
  const shifts: Shift[] = [];
  let dropped = 0;
  for (const s of list.slice(0, 6)) {
    const uses = (Array.isArray(s?.uses) ? s.uses : []).map((u: unknown) => String(u).trim().toUpperCase()).filter((u: string) => ids.has(u));
    if (!str(s?.change, 200) || !uses.length) { dropped++; continue; }
    shifts.push({ change: str(s.change, 200), winners: str(s.winners, 160), losers: str(s.losers, 160), horizon: str(s.horizon, 40), uses: [...new Set<string>(uses)] });
  }
  return { shifts, dropped };
}

export async function analyzeStructure(ai: AiService, input: { topic: string; context?: string; feature: string; model?: ModelRef | null; signal?: AbortSignal; onStage?: (label: string) => void }): Promise<Structure> {
  const base = { feature: input.feature, model: input.model ?? null, signal: input.signal, lens: 'principles' as const };
  const known = input.context?.trim() ? `\n\n已知信息：\n${input.context.trim().slice(0, 4000)}` : '';
  let usage: Structure['usage'] = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  input.onStage?.('画出参与者、规则、成本曲线、资本和人群');
  const m = await ai.generate({ ...base, schema: mapSchema, maxTokens: 4000,
    system: '你在做结构分析：不看单个事件，看产生事件的结构。列出相关的参与者（激励和权力）、规则和监管、技术的成本曲线（方向和速度）、资本流向、人群和需求的变化。每个要素写依据，没有依据就标为推断。不要编造数字。使用简体中文。',
    prompt: `问题：${input.topic}${known}` });
  usage = add(usage, m.usage);
  const elements = numberElements(m.json);
  if (elements.length < 3) throw Object.assign(new Error('没有得到足够的结构要素，无法做结构分析，请换个问法或换一个模型重试'), { code: 'STRUCTURE_EMPTY' });
  input.onStage?.('推演结构性变化：谁受益、谁受损');
  const s = await ai.generate({ ...base, schema: shiftSchema, maxTokens: 3000,
    system: '根据给出的结构要素，推演由它们共同决定的结构性变化。每个变化必须写明用到了哪些要素编号；只用给出的要素，不要引入新的事实。最后说明对提问者意味着什么，以及顺着结构走的一步。使用简体中文。',
    prompt: `问题：${input.topic}${known}\n\n结构要素：\n${elements.map((e) => `${e.id}［${e.kind}］${e.name}：${e.detail}（依据：${e.evidence || '推断'}）`).join('\n')}` });
  usage = add(usage, s.usage);
  const { shifts, dropped } = settleShifts(s.json, elements);
  const out = (s.json ?? {}) as Record<string, unknown>;
  const result: Structure = { topic: input.topic, at: new Date().toISOString(), elements, shifts, dropped, forYou: str(out.forYou, 600), move: str(out.move, 300), usage };
  input.onStage?.('检查结论是否守住六条底线');
  try {
    const audit = await auditSixLaws(ai, { feature: input.feature, model: input.model ?? null, signal: input.signal, question: input.topic, userText: input.context,
      conclusion: `结构性变化：${shifts.map((x) => `${x.change}（受益：${x.winners}；受损：${x.losers}）`).join('；')}\n对你意味着：${result.forYou}\n下一步：${result.move}`,
      evidence: elements.map((e) => `${e.id} ${e.name}：${e.detail}`).join('\n') });
    result.usage = add(result.usage, audit.usage);
    result.lawChecks = flaggedChecks(audit.checks);
  } catch (error) { if (input.signal?.aborted) throw error; }
  return result;
}

/** Markdown for chat replies. */
export function structureMarkdown(r: Structure) {
  const byKind = kinds.map((k) => ({ k, items: r.elements.filter((e) => e.kind === k) })).filter((g) => g.items.length);
  return [
    `**结构性变化**`,
    ...r.shifts.map((s) => `- ${s.change}（${s.horizon}）\n  受益：${s.winners}；受损：${s.losers}；依据 ${s.uses.join('、')}`),
    r.dropped ? `\n> 有 ${r.dropped} 条推演没有对应到结构要素，已去掉。` : '',
    `\n**对你意味着**：${r.forYou}`,
    `\n**顺着结构走的一步**：${r.move}`,
    `\n**结构要素**`,
    ...byKind.map((g) => `- ${g.k}：${g.items.map((e) => `${e.id} ${e.name}${e.inferred ? '（推断）' : ''}——${e.detail}`).join('；')}`),
  ].filter(Boolean).join('\n');
}
