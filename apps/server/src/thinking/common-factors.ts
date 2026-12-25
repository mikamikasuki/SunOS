/**
 * 跨地图的共同因素: a constraint, assumption, resource or risk that recurs across several of the person's maps. Each
 * map on its own shows a plan; the same bottleneck showing up in three plans is a lever none of them shows (结构性思维:
 * look for the structure behind separate events).
 *
 * The model proposes the factors; code keeps a factor only when it names at least two of the given maps by number and
 * gives, for each, a quote that is really in that map's own text (six-laws.ts `quoted`). Factors resting on one map,
 * on unknown maps or on invented quotes are dropped and counted, so the card can say how many were rejected.
 */
import type { AiService, ModelRef } from '../ai/index.js';
import { quoted } from './six-laws.js';

export type FactorKind = '约束' | '假设' | '资源' | '风险';
export interface MapText { id: string; title: string; text: string }
export interface CommonFactor { kind: FactorKind; factor: string; maps: { id: string; title: string; quote: string }[]; implication: string; move: string }
export interface CommonFactors { factors: CommonFactor[]; dropped: number; mapCount: number; at: string; /** Maps left out as near-copies of another map. */ duplicates?: string[]; usage?: { inputTokens: number; outputTokens: number; costUsd: number | null } }

const kinds: FactorKind[] = ['约束', '假设', '资源', '风险'];
const schema = {
  type: 'object', required: ['factors'],
  properties: { factors: { type: 'array', description: '在两张以上地图里都出现的因素，最多 5 个；没有就留空数组，不要硬凑', items: {
    type: 'object', required: ['kind', 'factor', 'maps', 'implication', 'move'],
    properties: {
      kind: { type: 'string', enum: kinds, description: '约束（时间、钱、身体、地点等限制）/ 假设（几个计划都默认成立的前提）/ 资源（几个计划都依赖的能力、人或资产）/ 风险（几个计划共同暴露的风险）' },
      factor: { type: 'string', description: '这个共同因素是什么，一句话' },
      maps: { type: 'array', description: '它出现在哪些地图，至少两张', items: { type: 'object', required: ['map', 'quote'], properties: {
        map: { type: 'integer', description: '地图编号（M 后面的数字）' },
        quote: { type: 'string', description: '这张地图里体现这个因素的原话，逐字照抄 6-60 个字' },
      } } },
      implication: { type: 'string', description: '这个因素同时影响几个计划意味着什么：例如它一旦出问题几个计划会一起受影响，或者改善它能同时推进几件事' },
      move: { type: 'string', description: '针对这个共同因素、这个月能做的一步' },
    },
  } } },
};

const str = (x: unknown, n: number) => (typeof x === 'string' ? x.trim().slice(0, n) : '');

const normQuote = (t: string) => t.replace(/[\s，,。.、；;：:「」“”"'（）()！!？?…]/g, '');
// Three-character runs made only of these are grammar, not content, and do not count as a shared anchor.
const FUNCTION_CHARS = /[的了和是在与及或也都就要会能个这那有没不一]/;
/**
 * Two quotes share an anchor when they contain the same number, or the same three-character run that is not grammar.
 * Generic factors such as 「都需要时间」 or 「都需要有人指导」 quote each map truthfully but share no wording; on three
 * unrelated plans the model produced 4 of them in 2 runs (evaluation, 2026-11-17), so a real quote per map is not
 * enough: the maps must say the same concrete thing.
 */
const CONCRETE_WORDS = ['晚上', '早上', '凌晨', '午休', '周末', '工作日', '存款', '积蓄', '首付', '房贷', '贷款', '工资', '月薪', '年薪', '父母', '孩子', '伴侣', '老板', '导师'];

export function sharesAnchor(a: string, b: string): boolean {
  const x = normQuote(a), y = normQuote(b);
  // A number counts only with the same unit after it (「30万」 and 「30 万」, 「9点」): a bare 「5」 in 「每周跑5次」 and
  // 「存款5万」 is not the same thing (review, 2026-11-17).
  const nums = (t: string) => new Set(t.match(/\d+(?:\.\d+)?[万千百元块点岁天周月年次个小时分钟公斤斤]/g) ?? []);
  const ny = nums(y);
  for (const n of nums(x)) if (ny.has(n)) return true;
  // Two-character words that already name one concrete thing: the same evening, the same savings.
  for (const w of CONCRETE_WORDS) if (x.includes(w) && y.includes(w)) return true;
  for (let i = 0; i + 3 <= x.length; i++) {
    const run = x.slice(i, i + 3);
    if (/^\d+$/.test(run) || [...run].every((c) => FUNCTION_CHARS.test(c))) continue;
    if ([...run].some((c) => FUNCTION_CHARS.test(c)) && !/[\d万千百元点晚早周月年]/.test(run)) continue;
    if (y.includes(run)) return true;
  }
  return false;
}

export function settleFactors(raw: unknown, maps: MapText[]): Omit<CommonFactors, 'at' | 'usage'> {
  const list = Array.isArray((raw as { factors?: unknown })?.factors) ? (raw as { factors: any[] }).factors : [];
  let dropped = 0;
  const factors: CommonFactor[] = [];
  for (const f of list.slice(0, 8)) {
    const seen = new Set<number>();
    const cited = (Array.isArray(f?.maps) ? f.maps : []).flatMap((m: any) => {
      const i = Number(m?.map) - 1;
      const map = maps[i];
      const quote = str(m?.quote, 120);
      if (!map || seen.has(i) || !quote || !quoted(quote, map.text)) return [];
      seen.add(i);
      return [{ id: map.id, title: map.title, quote }];
    });
    const kind = kinds.includes(f?.kind) ? f.kind as FactorKind : null;
    // Each cited map must say the same concrete thing as at least one other cited map.
    const anchored = cited.filter((c: { quote: string }, i: number) => cited.some((d: { quote: string }, j: number) => i !== j && sharesAnchor(c.quote, d.quote)));
    if (!kind || !str(f?.factor, 200) || anchored.length < 2) { dropped++; continue; }
    factors.push({ kind, factor: str(f.factor, 200), maps: anchored, implication: str(f.implication, 300), move: str(f.move, 200) });
  }
  return { factors: factors.slice(0, 5), dropped, mapCount: maps.length };
}

const bigrams = (t: string) => { const x = t.replace(/[\s，,。.、；;：:「」（）()]/g, ''); const set = new Set<string>(); for (let i = 0; i + 1 < x.length; i++) set.add(x.slice(i, i + 2)); return set; };
/**
 * Share of the shorter text's character pairs that also occur in the longer one (overlap coefficient); 1 when one
 * text is contained in the other. Jaccard missed a short test copy whose option text was copied from a long map
 * (0.09, sandbox 2026-11-17), because the long map's extra text dilutes it.
 */
export function similarity(a: string, b: string) {
  const x = bigrams(a), y = bigrams(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const g of x) if (y.has(g)) both++;
  return both / Math.min(x.size, y.size);
}
export const DUPLICATE_SIMILARITY = 0.8;
export const MIN_PAIRS = 60;

/**
 * Maps that are near-copies of an earlier one in the list (a test copy, a regenerated map) are left out: two copies of
 * one plan would make every line of it look like a 「common factor」 (seen in the sandbox, 2026-11-17).
 */
export function dropDuplicates(maps: MapText[]): { kept: MapText[]; duplicates: string[] } {
  const kept: MapText[] = [], duplicates: string[] = [];
  // Containment is only meaningful when the shorter text says enough: a 20-character request shares most of its pairs
  // with any long plan that uses the same everyday words, and a real, different map was dropped that way (review,
  // 2026-11-17). Below MIN_PAIRS the near-copy test is not applied.
  for (const m of maps) {
    if (kept.some((k) => Math.min(bigrams(k.text).size, bigrams(m.text).size) >= MIN_PAIRS && similarity(k.text, m.text) >= DUPLICATE_SIMILARITY)) duplicates.push(m.title);
    else kept.push(m);
  }
  return { kept, duplicates };
}

export async function findCommonFactors(ai: AiService, input: { maps: MapText[]; feature: string; model?: ModelRef | null; signal?: AbortSignal }): Promise<CommonFactors> {
  const at = new Date().toISOString();
  // Each map's text is cut the same way for the prompt and for the quote check, so a quote must come from what was shown.
  const { kept, duplicates } = dropDuplicates(input.maps.map((m) => ({ ...m, text: m.text.slice(0, 2500) })));
  const maps = kept;
  if (maps.length < 2) return { factors: [], dropped: 0, mapCount: maps.length, at, ...(duplicates.length ? { duplicates } : {}) };
  const r = await ai.generate({ feature: input.feature, model: input.model ?? null, signal: input.signal, schema, maxTokens: 3000, lens: 'none', writing: false,
    system: '你在看一个人同时在做的几件事（每张地图是一件），找出在两张以上地图里都出现的同一个因素：共同的约束、共同默认的假设、共同依赖的资源，或共同暴露的风险。只找具体到同一样东西的：同一笔钱、同一段时间、同一个人、同一项能力、同一个前提。「都需要时间」「都需要有人指导」「都需要坚持」这种对任何计划都成立的不算；每个因素都要从每张相关地图里逐字引用原话。没有就留空。使用简体中文。',
    prompt: maps.map((m, i) => `M${i + 1}「${m.title}」：\n${m.text}`).join('\n\n') });
  return { ...settleFactors(r.json, maps), at, usage: r.usage, ...(duplicates.length ? { duplicates } : {}) };
}

/** The text of one map that the analysis may quote: its request, overview and the parts that state plans and limits. */
export function mapText(map: { title: string; description?: string; kind: string; meta: Record<string, any> }, rootNotes = ''): string {
  const m = map.meta ?? {};
  const life = m.life ?? {}, atlas = m.atlas ?? {};
  const parts = [
    m.prompt ? `需求：${m.prompt}` : '',
    map.description ? `一句话：${map.description}` : '',
    life.situation ? `现状：${life.situation}` : '', life.coreProblem ? `本质：${life.coreProblem}` : '',
    Array.isArray(life.priorities) ? `先后顺序：${life.priorities.join('；')}` : '',
    Array.isArray(life.risks) ? `风险：${life.risks.map((r: any) => `${r?.risk ?? ''}（${r?.signal ?? ''}）`).join('；')}` : '',
    atlas.personal?.answers ? `情况：${Object.entries(atlas.personal.answers as Record<string, string>).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join('；')}` : '',
    Array.isArray(atlas.options) ? `方案：${atlas.options.map((o: any) => `${o?.name ?? ''}（${o?.cost ?? ''}）`).join('；')}` : '',
    rootNotes ? `概览：${rootNotes.replace(/\s+/g, ' ').slice(0, 1200)}` : '',
  ];
  return parts.filter(Boolean).join('\n');
}

export function commonFactorsMarkdown(r: CommonFactors) {
  if (r.mapCount < 2) return '正在做的地图不到两张，还找不了共同点。';
  if (!r.factors.length) return `在 ${r.mapCount} 张地图里没有找到确实相同的约束、假设、资源或风险。${r.dropped ? `（另有 ${r.dropped} 个候选没有在两张以上地图里找到原话，已去掉。）` : ''}`;
  return [...r.factors.map((f) => `**${f.kind}：${f.factor}**\n${f.maps.map((m) => `- 「${m.title}」：「${m.quote}」`).join('\n')}\n影响：${f.implication}\n这个月：${f.move}`),
    r.dropped ? `> 另有 ${r.dropped} 个候选只出现在一张地图里或引用不到原话，已去掉。` : ''].filter(Boolean).join('\n\n');
}
