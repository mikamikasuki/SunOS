/**
 * Structured answers sometimes carry the next fields inside a text field as tool-call markup: the text ends with
 * 「</reply>\n<parameter name="proposals">[…]」 (chat eval, 2026-11-13). The reader would see raw markup and the
 * leaked field would be empty. For every string field of the answer, the markup is cut off, and each leaked section
 * fills its field when the schema has that field and the answer left it missing or empty. Content is never
 * overwritten; a section that is not valid JSON fills a field only as plain text.
 */
export function repairLeakedFields(json: unknown, schema?: unknown): unknown {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return json;
  const known = new Set(Object.keys((schema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {}));
  const out: Record<string, unknown> = { ...(json as Record<string, unknown>) };
  for (const [key, value] of Object.entries(out)) {
    if (typeof value !== 'string') continue;
    const start = value.search(new RegExp(`</${key.replace(/[^\w]/g, '')}>|<parameter name="`));
    if (start < 0) continue;
    for (const m of value.slice(start).matchAll(/<parameter name="(\w+)">([\s\S]*?)(?=<\/parameter>|<parameter name="|$)/g)) {
      const [, name, raw] = m;
      if (name === key || (known.size && !known.has(name))) continue;
      const current = out[name];
      if (!(current === undefined || current === null || current === '' || (Array.isArray(current) && !current.length))) continue;
      const text = raw.replace(/<\/\w+>\s*$/, '').trim();
      try { out[name] = JSON.parse(text); } catch { if (text) out[name] = text; }
    }
    out[key] = value.slice(0, start).trimEnd();
  }
  return out;
}

/**
 * Everyday English words a model sometimes slips into Chinese text (「入睡自然变easy」, chat eval 2026-11-13), with the
 * Chinese word to use instead. Only plain words: technical terms (pandas, SQL, Python) are never in this list.
 */
const strayWords: Record<string, string> = {
  easy: '容易', easier: '更容易', hard: '难', harder: '更难', difficult: '困难', simple: '简单', better: '更好', worse: '更差',
  good: '好', bad: '不好', important: '重要', actually: '其实', basically: '基本上', really: '真的', maybe: '也许',
  very: '很', normal: '正常', stable: '稳定', healthy: '健康', tired: '累', busy: '忙', fast: '快', slow: '慢',
};
const cjk = '\\u4e00-\\u9fa5';
const stray = new RegExp(`(?<=[${cjk}])(${Object.keys(strayWords).join('|')})(?=[${cjk}，。！？、；：）」]|$)`, 'gi');

/** Replaces an everyday English word written between Chinese characters with its Chinese word. */
export function fixStrayEnglish(text: string): string {
  return text.replace(stray, (w) => strayWords[w.toLowerCase()] ?? w);
}
