/** Near-duplicate detection for map node titles: normalised text plus character-bigram Jaccard similarity. */

export const normTitle = (t: string) => t.replace(/[\s，,、。.:：；;（）()「」『』"'“”‘’《》<>【】\[\]\-—_/·]/g, '').toLowerCase();

function bigrams(t: string) {
  const s = normTitle(t);
  const out = new Set<string>();
  if (s.length < 2) { if (s) out.add(s); return out; }
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

export function similarity(a: string, b: string) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/** True when `title` repeats an existing one: same normalised text, one contains the other, or bigram Jaccard ≥ threshold. */
export function isDuplicate(title: string, existing: readonly string[], threshold = 0.72) {
  const n = normTitle(title);
  if (!n) return true;
  return existing.some((e) => {
    const m = normTitle(e);
    if (!m) return false;
    if (m === n) return true;
    if (Math.min(m.length, n.length) >= 4 && (m.includes(n) || n.includes(m))) return true;
    return similarity(title, e) >= threshold;
  });
}

/** Keep only items whose titles are new relative to `existing` and to each other. */
export function filterNew<T extends { title: string }>(items: readonly T[], existing: readonly string[], threshold = 0.72) {
  const seen = [...existing];
  const kept: T[] = [], dropped: T[] = [];
  for (const it of items) {
    if (isDuplicate(it.title, seen, threshold)) dropped.push(it);
    else { kept.push(it); seen.push(it.title); }
  }
  return { kept, dropped };
}

/**
 * For new children of a node. A child usually names a part of its parent (「工资流水」 → 「工资流水的取得方式」), so
 * ancestors only rule out a near-exact repeat; every other title in the map gets the full duplicate check.
 */
export function filterChildren<T extends { title: string }>(items: readonly T[], existing: readonly string[], ancestors: readonly string[], threshold = 0.72) {
  const up = new Set(ancestors.map(normTitle));
  const others = existing.filter((e) => !up.has(normTitle(e)));
  const seen = [...others];
  const kept: T[] = [], dropped: T[] = [];
  for (const it of items) {
    const repeatsAncestor = ancestors.some((a) => normTitle(a) === normTitle(it.title) || similarity(a, it.title) >= 0.9);
    if (repeatsAncestor || isDuplicate(it.title, seen, threshold)) dropped.push(it);
    else { kept.push(it); seen.push(it.title); }
  }
  return { kept, dropped };
}

/**
 * Models sometimes chain every concept under the previous one by ref, producing 9–11 levels. A parent must appear
 * earlier in the draft (insertDraft creates nodes in order), which rules out self-references and cycles; a node
 * deeper than `maxDepth` (1 = directly under the parent) moves up to its ancestor at the last allowed level.
 */
export function capDraftDepth<T extends { ref: string; parent: string }>(draft: readonly T[], maxDepth: number): T[] {
  const placed = new Map<string, { parent: string; depth: number }>();
  return draft.map((d) => {
    let parent = d.parent && d.parent !== 'root' && placed.has(d.parent) ? d.parent : 'root';
    let depth = parent === 'root' ? 1 : placed.get(parent)!.depth + 1;
    while (depth > maxDepth && parent !== 'root') { parent = placed.get(parent)!.parent; depth--; }
    placed.set(d.ref, { parent, depth });
    return parent === d.parent ? d : { ...d, parent };
  });
}
