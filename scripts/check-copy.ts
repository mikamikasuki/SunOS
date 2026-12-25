/**
 * Copy check for UI text: every Chinese string literal and JSX text in the web app, plus the names, descriptions and
 * input labels of workflow templates, scouts and 探图 packs, run through the phrase-level writing rules.
 * Paragraph-level rules do not apply to single UI strings. Exits 1 when anything is found.
 *
 *   node --import tsx scripts/check-copy.ts
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { checkWriting } from '../apps/server/src/writing/check.js';
import { templates } from '../apps/server/src/workflows/templates.js';
import { exploreTemplates } from '../apps/server/src/workflows/explore-templates.js';
import { packs } from '../apps/server/src/domains/explore/packs.js';

const root = resolve(import.meta.dirname, '..');
const phraseRules = new Set(['空洞过渡', '套路总结', '空洞强调', '套话开头', 'AI 腔', '结尾客套', '自称 AI', '预告式开头', 'AI 腔（英文）', '拔高', '拔高（英文）', '模糊出处', '客套开头', '空洞结尾', '复述问题', '防御性套话', '表情标题']);
const cjk = /[一-龥]/;

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(tsx|ts)$/.test(name)) yield p;
  }
}

const found: string[] = [];
const check = (where: string, text: string) => {
  // Quoting a banned phrase to name it (「值得注意的是」) is not using it.
  const plain = text.replace(/「[^」]{1,20}」/g, '');
  for (const issue of checkWriting(plain)) if (phraseRules.has(issue.rule)) found.push(`${where}  ${issue.rule}：${issue.excerpt}`);
};

for (const dir of ['app', 'components', 'features', 'lib']) {
  for (const file of files(join(root, 'apps/web', dir))) {
    const src = readFileSync(file, 'utf8');
    const rel = relative(root, file);
    const lines = src.split('\n');
    lines.forEach((line, i) => {
      const literals = [...line.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`|>([^<>{}]+)</g)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4] ?? '');
      for (const s of literals) if (cjk.test(s)) check(`${rel}:${i + 1}`, s);
    });
  }
}
for (const t of [...templates, ...exploreTemplates]) {
  check(`template ${t.id}`, `${t.name}\n${t.description}`);
  for (const input of t.inputs) check(`template ${t.id} input`, input.label);
  for (const n of t.graph.nodes) if (n.type === 'inbox') check(`template ${t.id} ${n.id}`, String(n.config.title ?? ''));
}
for (const p of packs) check(`pack ${p.id}`, `${p.label}\n${p.description}\n${p.sections.map((s) => `${s.label}：${s.description}`).join('\n')}`);

if (found.length) { console.log(found.join('\n')); console.log(`\n${found.length} 处文案问题`); process.exit(1); }
console.log('文案检查通过');
