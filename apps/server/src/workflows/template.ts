/**
 * Minimal mustache-style templating used by every text field of a workflow node.
 *   {{ input.topic }}            path lookup in the run scope
 *   {{ summarize.text }}         a previous node's output (by node id)
 *   {{ feed.items | json }}      filters: json, join:"sep", first, last, length, lines, upper, lower, default:"x", links, pluck:"field"
 * A field that is exactly one expression returns the raw value (arrays stay arrays).
 */
import { HttpError } from '../http.js';
const expression = /\{\{\s*([^}]+?)\s*\}\}/g;

export function lookup(scope: Record<string, any>, path: string): any {
  let value: any = scope;
  for (const part of path.split('.').flatMap((p) => p.split(/\[(\d+)\]/).filter(Boolean))) {
    if (value === null || value === undefined) return undefined;
    // Workflow outputs are ordinary JSON objects, so prototype properties such
    // as `constructor` must not make an undeclared path look present. Preserve
    // the useful built-in length access for arrays and strings.
    if ((Array.isArray(value) || typeof value === 'string') && part === 'length') {
      value = value.length;
    } else {
      if (!Object.hasOwn(Object(value), part)) return undefined;
      value = value[part];
    }
  }
  return value;
}

function applyFilter(value: any, filter: string): any {
  const match = filter.match(/^(\w+)(?::\s*"((?:[^"\\]|\\.)*)")?$/);
  if (!match) return value;
  const [, name, rawArg] = match;
  const arg = rawArg?.replace(/\\n/g, '\n').replace(/\\"/g, '"');
  switch (name) {
    case 'json': return JSON.stringify(value ?? null, null, 2);
    case 'join': return Array.isArray(value) ? value.map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(arg ?? ', ') : value;
    case 'first': return Array.isArray(value) ? value[0] : value;
    case 'last': return Array.isArray(value) ? value.at(-1) : value;
    case 'length': return Array.isArray(value) || typeof value === 'string' ? value.length : 0;
    case 'lines': return typeof value === 'string' ? value.split('\n').map((l) => l.trim()).filter(Boolean) : value;
    case 'upper': return String(value ?? '').toUpperCase();
    case 'lower': return String(value ?? '').toLowerCase();
    case 'links': return Array.isArray(value) && value.length
      ? value.map((v, i) => (v && typeof v === 'object' ? `${i + 1}. [${(v as any).title ?? (v as any).url}](${(v as any).url ?? ''})` : `${i + 1}. ${v}`)).join('\n')
      : '（无）';
    case 'default': return value === undefined || value === null || value === '' ? arg ?? '' : value;
    case 'pluck': return Array.isArray(value) && arg ? value.map((v) => (v && typeof v === 'object' ? (v as any)[arg] : undefined)) : value;
    default: return value;
  }
}

/** Splits on `|` outside double-quoted filter arguments. */
function splitPipes(body: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && quoted) { current += ch + (body[++i] ?? ''); continue; }
    if (ch === '"') quoted = !quoted;
    if (ch === '|' && !quoted) { parts.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  parts.push(current.trim());
  return parts;
}

function evaluate(scope: Record<string, any>, body: string): any {
  const [path, ...filters] = splitPipes(body);
  let value = /^".*"$/.test(path) ? path.slice(1, -1) : lookup(scope, path);
  const source = path.split('.')[0];
  if (value === undefined && Object.hasOwn(scope, source) && path.startsWith(`${source}.data.`) && !filters.some((filter) => /^default(?::|$)/.test(filter))) throw new HttpError(400, 'WORKFLOW_OUTPUT_MISSING', `步骤输出「${path}」不存在，请重新选择字段；可选字段可使用default过滤器指定缺省值`);
  for (const filter of filters) value = applyFilter(value, filter);
  return value;
}

function stringify(value: any): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

export function render(template: unknown, scope: Record<string, any>): any {
  if (typeof template !== 'string') return template;
  const single = template.match(/^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/);
  if (single) return evaluate(scope, single[1]);
  return template.replace(expression, (_, body: string) => stringify(evaluate(scope, body)));
}

export function renderText(template: unknown, scope: Record<string, any>): string {
  return stringify(render(template, scope));
}

/** Node ids referenced by a template, used for validation in the editor. */
export function references(template: unknown): string[] {
  if (typeof template !== 'string') return [];
  return [...template.matchAll(expression)].map((m) => splitPipes(m[1])[0].split('.')[0].replace(/\[\d+\]$/, ''));
}

export function referencePaths(template: unknown): string[] {
  if (typeof template !== 'string') return [];
  return [...template.matchAll(expression)].map((match) => splitPipes(match[1])).filter((parts) => !parts.slice(1).some((filter) => /^default(?::|$)/.test(filter))).map((parts) => parts[0]);
}
