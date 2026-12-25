/**
 * Claim-by-claim verification of a decision answer (Chain-of-Verification, Dhuliawala et al. 2023; tool-grounded
 * critique, CRITIC, Gou et al. 2024).
 *
 * 1. Code pulls the factual claims out of the answer: sentences that state a number, minus written-out arithmetic
 *    (「8000×12＝9.6 万」 is a calculation, checked elsewhere) and minus the person's own figures.
 * 2. A separate call judges each claim against the evidence list only. It never sees the answer, so the answer's
 *    framing cannot carry it along (factored verification).
 * 3. Code re-checks every 「supported」 verdict: the cited entry must exist and must contain the claim's number;
 *    otherwise the claim is downgraded to unsupported. A model saying "supported" is not enough.
 * A contradicted claim costs the answer one rewrite; unsupported ones are listed under it.
 */
import type { AiService, ModelRef } from '../ai/index.js';

/** 'not_claim': advice, a plan, a condition or the answer's own estimate, not a statement about the world; dropped. */
export type ClaimVerdict = 'supported' | 'unsupported' | 'contradicted' | 'not_claim';
export interface VerifiedClaim { claim: string; verdict: ClaimVerdict; evidence: number | null; note: string }

const numberIn = /(?<![\d.])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(%|万|亿|美元|元|倍|个岗位|人|家|年|个月)?/g;
// Written-out arithmetic, in symbols or words (「5 万除以 8000 约等于 6 个月」).
// `*` only between numbers (as ×): a bare `*` is Markdown bold, and treating it as arithmetic skipped every bolded claim
// (code review, 2026-11-14).
const arithmetic = /[×÷]|\d\s*\*\s*\d|[=＝≈]\s*\d|除以|乘以|加上|减去|合计|约等于|算下来/;

/** Citation markers like [2] or [1,3] point at evidence; their digits are not figures the sentence states. */
const citation = /\[\d{1,2}(?:\s*[,，、]\s*\d{1,2})*\]/g;

/** The numbers a text states, normalized (commas removed), ignoring citation markers. */
export const numbersOf = (text: string) => [...text.replace(citation, '').matchAll(numberIn)].map((m) => m[1].replace(/,/g, '')).filter((n) => Number(n) !== 0);

/**
 * Sentences that are not claims about the world: advice and plans (「第一步」「建议」「就停」), conditions and branches
 * (「如果……」), and the answer's own assumptions or estimates (「我的假设」「按……估算」). They were listed as
 * 「没有证据」 in a real run, which reads as if the answer made something up.
 */
const notAClaim = /^(?:若|假如|要是|否则|一旦)|如果|第一步|建议|可以先|你可以|你需要|就(?:停|换|改|放弃|不再)|止损|改判|复查|检查|我的假设|假设|估算|估计|按[^，。]{0,12}(?:计|算|估)|我(?:没有|没)(?:找到|查到)/;

/**
 * Sentences of the answer that state a number as a fact: not arithmetic, not only numbers the person gave, not advice
 * counts (「看 30 个」). At most `max`, longest first so the substantive claims are kept.
 */
export function extractClaims(answer: string, said = '', max = 8): string[] {
  // Whole numbers, not substrings: 「1500 万」 must not hide an answer's 「5 年」 (code review, 2026-11-14).
  const pool = new Set(numbersOf(said));
  // Strip only real list markers (「1. 」「2、」「- 」); a leading figure like 「3 个月后」 is part of the sentence.
  const sentences = answer.replace(/\n+/g, '。').split(/(?<=[。！？；])/).map((s) => s.replace(/^[\s>*\-]*(?:\d{1,2}[.、)）]\s*)?/, '').trim()).filter(Boolean);
  const claims = sentences.filter((s) => {
    if (arithmetic.test(s)) return false;
    if (notAClaim.test(s)) return false;
    const nums = numbersOf(s);
    if (!nums.length) return false;
    // Advice counts and the person's own figures are not claims about the world.
    if (/(?:看|投|收集|读|做|找|问|记录|准备|至少|每周|每天)\s*\d/.test(s) && nums.length === 1) return false;
    return nums.some((n) => !pool.has(n));
  });
  return [...new Set(claims)].sort((a, b) => b.length - a.length).slice(0, max).map((c) => c.slice(0, 200));
}

const verifySchema = {
  type: 'object', required: ['claims'],
  properties: {
    claims: {
      type: 'array', items: {
        type: 'object', required: ['index', 'verdict', 'evidence', 'note'],
        properties: {
          index: { type: 'integer', description: '说法的编号（从 1 开始）' },
          verdict: { type: 'string', enum: ['supported', 'unsupported', 'contradicted', 'not_claim'], description: '先判断它是不是对现实世界的陈述：建议、计划、条件（达到某个数就怎样）、回答自己的估算或假设，都填 not_claim。是陈述时：supported=证据里有直接支持它的内容；contradicted=证据里有与它冲突的内容；其余都是 unsupported' },
          evidence: { type: ['integer', 'null'], description: 'supported 或 contradicted 时引用的证据编号；unsupported 填 null' },
          note: { type: 'string', description: 'contradicted 时写证据实际说的是什么；其余可以留空' },
        },
      },
    },
  },
};

/** Judge each claim against the evidence only (the answer is never shown). Code then re-checks every 「supported」. */
export async function verifyClaims(ai: AiService, input: { feature: string; model?: ModelRef | null; signal?: AbortSignal; claims: string[]; evidence: string[] }): Promise<{ claims: VerifiedClaim[]; usage?: import('../ai/types.js').Usage }> {
  if (!input.claims.length) return { claims: [] };
  const r = await ai.generate({ feature: input.feature, model: input.model ?? null, signal: input.signal, lens: 'none', writing: false, schema: verifySchema, maxTokens: 1500,
    system: '你是事实核查员。先看每条是不是对现实世界的陈述（建议、计划、条件和估算不是，判 not_claim）；是陈述的，只根据给出的证据判断，不用自己的知识补充，证据没有直接说到的一律判 unsupported。使用简体中文。',
    prompt: `证据：\n${input.evidence.map((e, i) => `[${i + 1}] ${e}`).join('\n') || '（没有）'}\n\n要核查的说法：\n${input.claims.map((c, i) => `${i + 1}. ${c}`).join('\n')}` });
  return { claims: settleClaims(r.json, input.claims, input.evidence), usage: r.usage };
}

/**
 * One verdict per claim; a 「supported」 that cites a missing entry, or an entry without the claim's number, is downgraded.
 * Items the verifier judged not to be claims about the world are dropped from the result.
 */
export function settleClaims(raw: unknown, claims: string[], evidence: string[]): VerifiedClaim[] {
  const list = Array.isArray((raw as { claims?: unknown })?.claims) ? (raw as { claims: any[] }).claims : [];
  return claims.map((claim, i): VerifiedClaim => {
    const v = list.find((x) => Number(x?.index) === i + 1);
    let verdict: ClaimVerdict = ['supported', 'unsupported', 'contradicted', 'not_claim'].includes(v?.verdict) ? v.verdict : 'unsupported';
    if (verdict === 'not_claim') return { claim, verdict, evidence: null, note: '' };
    const n = Number.isInteger(v?.evidence) && v.evidence >= 1 && v.evidence <= evidence.length ? Number(v.evidence) : null;
    if (verdict !== 'unsupported' && n === null) verdict = 'unsupported';
    if (verdict === 'supported' && n !== null) {
      // The same number, not a substring of another: 「6 个月」 is not supported by 「2026 年」 (code review, 2026-11-14).
      const source = new Set(numbersOf(evidence[n - 1]));
      if (!numbersOf(claim).some((num) => source.has(num))) verdict = 'unsupported';
    }
    return { claim, verdict, evidence: verdict === 'unsupported' ? null : n, note: verdict === 'contradicted' ? String(v?.note ?? '').slice(0, 200) : '' };
  }).filter((c) => c.verdict !== 'not_claim');
}

/** The rewrite instruction when a claim contradicts the evidence, or null. */
export function contradictionRepair(claims: VerifiedClaim[]): string | null {
  const bad = claims.filter((c) => c.verdict === 'contradicted');
  if (!bad.length) return null;
  return `【系统校验】回答里这些说法和核查证据矛盾，请改正后重新给出完整回答，提案保持不变：\n${bad.map((c) => `- 「${c.claim}」与证据 [${c.evidence}] 不符：${c.note}`).join('\n')}\n按证据改写或删掉；用户没有看到你之前的版本，按第一次回答来写，不要提及这次校验。`;
}
