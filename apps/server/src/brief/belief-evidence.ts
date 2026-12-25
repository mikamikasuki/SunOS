/**
 * 检验你的判断: which of today's brief items are evidence for or against a judgment the reader has on record (判断簿).
 *
 * A news item being about the same topic as a judgment is not evidence. Evidence is diagnostic: it is more likely to
 * be seen if the judgment is right than if it is wrong, or the other way round (likelihood ratio ≠ 1; Good 1950,
 * and the "diagnosticity" step of Heuer's Analysis of Competing Hypotheses). So a separate call, which did not write
 * the brief, answers two questions for each candidate link: how likely is this report if the judgment is right, and
 * how likely if it is wrong. Code then:
 * - keeps a link only when the item and the judgment exist and the quote is really in the item's text;
 * - turns the two answers into a likelihood ratio and drops links that barely discriminate (0.67–1.5), which removes
 *   "related but proves nothing" matches;
 * - drops links whose stated direction disagrees with their own ratio;
 * - accepts 「触及改判条件」 only when the quoted condition is in the conditions the reader wrote down;
 * - for a judgment with a recorded probability, shows what the probability becomes if the evidence is accepted. Items
 *   in one issue often report the same event, so they are not independent: only the strongest link in each direction
 *   counts, and the ratio stays within the range decision-calc.ts allows.
 * Nothing is written to the judgment: the reader decides whether to revise it. Contradicting evidence is listed first,
 * because the evidence people look for least is the evidence against what they already think (Nickerson 1998).
 */
import type { AiService, ModelRef } from '../ai/index.js';
import type { Db } from '../db.js';
import { LR_MAX, LR_MIN } from '../thinking/decision-calc.js';
import { quoted } from '../thinking/six-laws.js';
import type { BriefItem } from './brief.js';

export type Likely = '很低' | '较低' | '一半' | '较高' | '很高';
/** The five answers as probabilities of seeing the report. Coarse on purpose: a model cannot tell 0.62 from 0.68. */
export const likelyValue: Record<Likely, number> = { 很低: 0.1, 较低: 0.3, 一半: 0.5, 较高: 0.7, 很高: 0.9 };
/** Ratios inside this band do not discriminate between the judgment being right and wrong. */
export const WEAK_LOW = 2 / 3;
export const WEAK_HIGH = 1.5;

export interface OpenBelief { id: string; statement: string; conditions: string; probability: number | null }
export interface EvidenceLink { item: number; headline: string; url: string; direction: 'supports' | 'contradicts'; quote: string; why: string; ratio: number; condition: string | null }
export interface BeliefEvidence { beliefId: string; statement: string; prior: number | null; posterior: number | null; links: EvidenceLink[] }
export interface BeliefEvidenceResult { checked: number; items: number; evidence: BeliefEvidence[]; dropped: { reason: 'unknown' | 'no_quote' | 'weak' | 'direction'; count: number }[] }

const schema = {
  type: 'object', required: ['links'],
  properties: { links: { type: 'array', description: '只列真正能检验某条判断的信息；只是话题相关、判断对错都会出现的信息不要列。没有就留空数组', items: {
    type: 'object', required: ['belief', 'item', 'direction', 'quote', 'ifTrue', 'ifFalse', 'why'],
    properties: {
      belief: { type: 'string', description: '判断编号，原样照抄，例如 B2' },
      item: { type: 'integer', description: '信息编号' },
      direction: { type: 'string', enum: ['supports', 'contradicts'], description: '这条信息支持还是反对这条判断' },
      quote: { type: 'string', description: '信息里作为证据的原话，逐字照抄 10-60 个字，不要改写' },
      ifTrue: { type: 'string', enum: Object.keys(likelyValue), description: '假设这条判断是对的，会出现这条信息的可能性' },
      ifFalse: { type: 'string', enum: Object.keys(likelyValue), description: '假设这条判断是错的，会出现这条信息的可能性' },
      why: { type: 'string', description: '一句话：它为什么能区分判断的对错' },
      condition: { type: 'string', description: '如果这条信息正好触及这条判断写下的「改判条件」，逐字照抄那条条件；否则留空' },
    },
  } } },
};

const text = (it: BriefItem) => [it.headline, it.title, it.what, it.summary, ...(it.details ?? []), it.background, it.counterpoint, it.whatItIs, it.problem, it.howItWorks, it.business, it.difference].filter(Boolean).join('\n');
const clamp = (x: number) => Math.min(LR_MAX, Math.max(LR_MIN, x));
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

/** Probability after accepting evidence with this likelihood ratio (odds form). */
export function updated(prior: number, ratio: number) {
  const odds = (prior / (1 - prior)) * ratio;
  return odds / (1 + odds);
}

/** The model's links reduced to those that hold up; see the file comment for each rule. */
export function settleEvidence(raw: unknown, beliefs: OpenBelief[], items: BriefItem[]): BeliefEvidenceResult {
  const list = Array.isArray((raw as { links?: unknown })?.links) ? (raw as { links: any[] }).links : [];
  const drops = { unknown: 0, no_quote: 0, weak: 0, direction: 0 };
  const byBelief = new Map<string, EvidenceLink[]>();
  // Unrounded ratios, so the shown probability is computed from exact odds.
  const exact = new Map<EvidenceLink, number>();
  const seen = new Set<string>();
  for (const l of list.slice(0, 40)) {
    const index = Number(l?.item) - 1;
    const belief = beliefs[Number(String(l?.belief ?? '').trim().toUpperCase().replace(/^B/, '')) - 1];
    const item = items[index];
    if (!belief || !item || !Number.isInteger(index) || !/^B\d+$/i.test(String(l?.belief ?? '').trim())) { drops.unknown++; continue; }
    if (seen.has(`${belief.id}:${index}`)) continue;
    const quote = typeof l.quote === 'string' ? l.quote.trim().slice(0, 120) : '';
    if (!quoted(quote, text(item))) { drops.no_quote++; continue; }
    const t = likelyValue[l.ifTrue as Likely], f = likelyValue[l.ifFalse as Likely];
    if (!t || !f) { drops.unknown++; continue; }
    const ratio = clamp(t / f);
    if (ratio > WEAK_LOW && ratio < WEAK_HIGH) { drops.weak++; continue; }
    const direction = ratio > 1 ? 'supports' : 'contradicts';
    if (l.direction !== direction) { drops.direction++; continue; }
    seen.add(`${belief.id}:${index}`);
    const condition = typeof l.condition === 'string' && l.condition.trim() && belief.conditions && quoted(l.condition, belief.conditions) ? l.condition.trim().slice(0, 160) : null;
    const link: EvidenceLink = { item: index, headline: item.headline, url: item.url, direction, quote, why: typeof l.why === 'string' ? l.why.trim().slice(0, 200) : '', ratio: round(ratio), condition };
    exact.set(link, ratio);
    byBelief.set(belief.id, [...(byBelief.get(belief.id) ?? []), link]);
  }
  const evidence: BeliefEvidence[] = [];
  for (const b of beliefs) {
    const links = byBelief.get(b.id);
    if (!links?.length) continue;
    // Strongest first within each direction, contradicting evidence before supporting.
    links.sort((a, c) => Number(c.direction === 'contradicts') - Number(a.direction === 'contradicts') || Math.abs(Math.log(c.ratio)) - Math.abs(Math.log(a.ratio)));
    const prior = b.probability != null && b.probability > 0 && b.probability < 1 ? b.probability : null;
    const against = Math.min(1, ...links.filter((l) => l.direction === 'contradicts').map((l) => exact.get(l)!));
    const forIt = Math.max(1, ...links.filter((l) => l.direction === 'supports').map((l) => exact.get(l)!));
    evidence.push({ beliefId: b.id, statement: b.statement, prior: prior == null ? null : round(prior, 3), posterior: prior == null ? null : round(updated(prior, clamp(against * forIt)), 3), links: links.slice(0, 4) });
  }
  // Judgments with contradicting evidence come first.
  evidence.sort((a, c) => Number(c.links[0].direction === 'contradicts') - Number(a.links[0].direction === 'contradicts'));
  return { checked: beliefs.length, items: items.length, evidence, dropped: (Object.keys(drops) as (keyof typeof drops)[]).filter((k) => drops[k]).map((k) => ({ reason: k, count: drops[k] })) };
}

export async function openBeliefs(db: Db, limit = 20): Promise<OpenBelief[]> {
  const r = await db.query<OpenBelief>("SELECT id, statement, conditions, probability FROM beliefs WHERE status = 'active' ORDER BY recheck_on NULLS LAST, created_at DESC LIMIT $1", [limit]);
  return r.rows.map((b) => ({ ...b, probability: b.probability == null ? null : Number(b.probability) }));
}

/** Returns null when there is nothing to check (no open judgments or no items). */
export async function beliefEvidence(ai: AiService, input: { beliefs: OpenBelief[]; items: BriefItem[]; model?: ModelRef | null; signal?: AbortSignal }): Promise<BeliefEvidenceResult | null> {
  const { beliefs, items } = input;
  if (!beliefs.length || !items.length) return null;
  const r = await ai.generate({ feature: 'brief', model: input.model ?? null, signal: input.signal, schema, maxTokens: 4000, lens: 'none', writing: false,
    system: '你在做证据审查：判断今天的信息里，哪些能检验一个人记录下来的判断。标准是「能区分对错」：如果这条判断是对的和是错的两种情况下，这条信息出现的可能性差不多，它就不是证据，不要列。话题相同不等于证据。反对这条判断的证据和支持的证据同样要找，不要偏向支持。引用必须逐字来自信息原文。使用简体中文。',
    prompt: `记录下来的判断：\n${beliefs.map((b, i) => `B${i + 1}　${b.statement}${b.conditions ? `\n　　改判条件：${b.conditions.slice(0, 300)}` : ''}`).join('\n')}\n\n今天的信息：\n${items.map((it, i) => `${i + 1}. ${text(it).slice(0, 700)}`).join('\n\n')}` });
  return settleEvidence(r.json, beliefs, items);
}
