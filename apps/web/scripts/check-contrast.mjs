// WCAG contrast check for every theme's text tokens. Translucent surfaces are composited over --bg.
// Usage: node apps/web/scripts/check-contrast.mjs   (exits 1 on any failure)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dirname, '../app');
const css = readFileSync(join(dir, 'globals.css'), 'utf8') + readFileSync(join(dir, 'themes.css'), 'utf8');

function block(selector) {
  const out = {};
  const re = new RegExp(`${selector.replace(/[[\]().'*]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g');
  for (const m of css.matchAll(re)) for (const d of m[1].matchAll(/--([\w-]+):\s*([^;]+);/g)) out[d[1]] = d[2].trim();
  return out;
}

function parse(c) {
  c = c.trim();
  let m = c.match(/^#([0-9a-f]{6})$/i);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), 1];
  m = c.match(/^rgba?\(([^)]+)\)$/);
  if (m) { const p = m[1].split(',').map((x) => parseFloat(x)); return [p[0], p[1], p[2], p[3] ?? 1]; }
  return null;
}
const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const base = block(':root');
const dark = { ...base, ...block(":root[data-scheme='dark']") };
const themes = {
  'default/light': base, 'default/dark': dark,
  paper: { ...base, ...block(":root[data-theme='paper']") },
  ink: { ...base, ...block(":root[data-theme='ink']") },
  starfield: { ...dark, ...block(":root[data-theme='starfield']") },
  aurora: { ...dark, ...block(":root[data-theme='aurora']") },
  'glass/light': { ...base, ...block(":root[data-theme='glass']") },
  'glass/dark': { ...dark, ...block(":root[data-theme='glass']"), ...block(":root[data-theme='glass'][data-scheme='dark']") },
};
const checks = [['text', 4.5], ['text-2', 4.5], ['text-3', 3], ['accent-text', 4.5]];
let failed = 0;
for (const [name, t] of Object.entries(themes)) {
  const bg = parse(t.bg);
  const grounds = { bg, surface: over(parse(t.surface), bg), 'bg-subtle': over(parse(t['bg-subtle']), bg) };
  const rows = [];
  for (const [tok, min] of checks) for (const [g, gc] of Object.entries(grounds)) {
    const r = ratio(over(parse(t[tok]), gc), gc);
    if (r < min) { failed++; rows.push(`FAIL ${tok} on ${g}: ${r.toFixed(2)} < ${min}`); }
  }
  const btn = ratio(parse(t['on-accent']), parse(t.accent));
  if (btn < 4.5) { failed++; rows.push(`FAIL on-accent on accent: ${btn.toFixed(2)} < 4.5`); }
  console.log(`${rows.length ? '✗' : '✓'} ${name}${rows.length ? `\n  ${rows.join('\n  ')}` : ''}`);
}
process.exit(failed ? 1 : 0);
