/**
 * Which deeper analysis, if any, a chat message calls for. The person never has to know a command: the chat model
 * fills an `analysis` field in its first output (chat/agent.ts has the instructions), with the whole conversation in
 * view, and the chosen analysis runs while the rest of the answer is prepared.
 *
 *   two_paths         the person is choosing between ways to go in their own life (work, study, money, where to
 *                     live) and one of the options is what most people would do → thinking/two-paths.ts
 *   structure         the question is about a change in the world (an industry, a technology, a policy, a market)
 *                     and what it does to whom → thinking/structure.ts
 *   first_principles  the person wants to know whether a widely held belief or a usual way of doing something
 *                     actually holds, from the ground up → thinking/first-principles.ts
 *   none              everything else, which is most messages: recording, to-dos, facts, health, small talk,
 *                     operating the app
 *
 * Each analysis costs tens of seconds and a card of text, so a wrong 「yes」 is worse than a wrong 「no」: the model is
 * told to answer none when unsure, and code turns the answer into none when the message is a command, too short to
 * carry a decision, or when no topic is given. Accuracy is measured on labelled
 * chat scenarios (evals/chat, tag `route`), per class, with false positives counted separately.
 */
export type AnalysisKind = 'none' | 'two_paths' | 'structure' | 'first_principles';
/** `requested`: the person asked for this analysis in so many words, so they accept waiting for it. */
export interface AnalysisRoute { kind: AnalysisKind; topic: string; reason: string; requested?: boolean }
export const NO_ANALYSIS: AnalysisRoute = { kind: 'none', topic: '', reason: '' };

const kinds: AnalysisKind[] = ['none', 'two_paths', 'structure', 'first_principles'];

/** Messages that cannot call for an analysis, decided without a model. */
export function skipRouting(message: string): boolean {
  const text = message.trim();
  // An answer to a clarifying question (【补充信息】…) is routed like any other message: it is exactly when the situation
  // has just become complete, and skipping it meant a decision that started with a question never got its analysis
  // (3 of 8 labelled decisions, 2026-11-16).
  return text.length < 8 || /^[/／]/.test(text);
}

export function settleRoute(raw: unknown): AnalysisRoute {
  const r = (raw ?? {}) as Record<string, unknown>;
  const kind = kinds.includes(r.kind as AnalysisKind) ? r.kind as AnalysisKind : 'none';
  const topic = typeof r.topic === 'string' ? r.topic.trim().slice(0, 600) : '';
  if (kind === 'none' || topic.length < 6) return NO_ANALYSIS;
  return { kind, topic, reason: typeof r.reason === 'string' ? r.reason.trim().slice(0, 200) : '', ...(r.requested === true ? { requested: true } : {}) };
}
