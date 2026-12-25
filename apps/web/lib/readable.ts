/**
 * The text a person reads from a structured AI result (an object, or its JSON text): its report/summary field, else
 * its longest text field. Plain text is returned as it is.
 */
export function mainText(value: unknown): string {
  let v = value;
  if (typeof v === 'string' && /^\s*\{/.test(v)) { try { v = JSON.parse(v); } catch { return value as string; } }
  if (typeof v === 'string') return v;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return '';
  const o = v as Record<string, unknown>;
  for (const key of ['report', 'summary', 'markdown', 'text', 'body']) if (typeof o[key] === 'string' && o[key]) return o[key] as string;
  return Object.values(o).filter((x): x is string => typeof x === 'string').sort((a, b) => b.length - a.length)[0] ?? '';
}

/** A workflow step's output as readable text: its text, its structured data, or the text of nested step results. */
export function outputText(output: unknown): string {
  if (output == null) return '';
  if (typeof output === 'string') return mainText(output);
  const o = output as Record<string, unknown>;
  if (typeof o.text === 'string' && o.text) return mainText(o.text);
  if (o.data && typeof o.data === 'object') { const t = mainText(o.data); if (t) return t; }
  const values = Object.values(o);
  if (values.length && values.every((v) => v && typeof v === 'object')) return values.map(outputText).filter(Boolean).join('\n\n');
  return '';
}
