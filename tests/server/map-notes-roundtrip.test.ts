import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fromMarkdown, toMarkdown } from '../../apps/server/src/maps/service.js';
import { setupTestApp, type TestApp } from './helpers.js';

const map = (title = 'Map') => ({ id: 'm1', kind: 'mind', title, description: '', icon: '', color: 'blue', meta: {}, archived: false, createdAt: '', updatedAt: '' }) as any;
const node = (over: Record<string, unknown>) => ({
  id: 'n', mapId: 'm1', parentId: null, position: 0, kind: 'concept', title: '', summary: '', notes: '', status: 'todo',
  priority: 0, dueDate: null, data: {}, collapsed: false, createdAt: '', updatedAt: '', ...over,
}) as any;

const NOTES = [
  '## Heading inside notes',
  '',
  '- list item one',
  '- list item two',
  '',
  '```js',
  'const x = 1;',
  '```',
  '',
  '> quoted line',
  '',
  'Trailing text after the quote.',
].join('\n');

describe('map notes: markdown round trip', () => {
  it('notes with heading, list, blank line, js fence, quote and trailing text come back identical', () => {
    const root = node({ id: 'root', title: 'Root' });
    const a = node({ id: 'a', parentId: 'root', position: 0, title: 'Alpha', summary: 'alpha summary', status: 'doing', dueDate: '2026-12-01', notes: NOTES });
    const b = node({ id: 'b', parentId: 'a', position: 0, title: 'Beta', status: 'done' });
    const md = toMarkdown(map('Root'), [root, a, b]);
    const parsed = fromMarkdown(md);

    const alpha = parsed.nodes.find((d) => d.title === 'Alpha')!;
    const beta = parsed.nodes.find((d) => d.title === 'Beta')!;
    expect(alpha.notes).toBe(NOTES);
    expect(alpha.title).toBe('Alpha');
    expect(alpha.parent).toBe('root');
    expect(alpha.status).toBe('doing');
    expect(alpha.dueDate).toBe('2026-12-01');
    expect(alpha.summary).toBe('alpha summary');
    expect(beta.parent).toBe(alpha.ref);
    expect(beta.title).toBe('Beta');
    expect(beta.status).toBe('done');
    expect(beta.notes ?? '').toBe('');
  });

  it('a run of five backticks in the notes still round trips (fence is at least six)', () => {
    const notes = 'before\n`````\ninside five backticks\n`````\nafter';
    const a = node({ id: 'a', parentId: 'root', title: 'Alpha', notes });
    const md = toMarkdown(map(), [node({ id: 'root', title: 'Root' }), a]);
    expect(md).toContain('``````note');
    const parsed = fromMarkdown(md);
    expect(parsed.nodes).toHaveLength(1);
    expect(parsed.nodes[0].notes).toBe(notes);
  });

  it('an unclosed note block at the end of the file keeps the collected lines and does not throw', () => {
    const md = '# M\n\n- [ ] Alpha\n    ```note\n    first line\n    second line';
    let parsed: ReturnType<typeof fromMarkdown> | undefined;
    expect(() => { parsed = fromMarkdown(md); }).not.toThrow();
    expect(parsed!.nodes).toHaveLength(1);
    expect(parsed!.nodes[0].title).toBe('Alpha');
    expect(parsed!.nodes[0].notes).toBe('first line\nsecond line');
  });

  it('a note block before any node is not attached to anything and does not throw', () => {
    const md = '```note\norphan note text\n```\n# T\n- [ ] Alpha';
    let parsed: ReturnType<typeof fromMarkdown> | undefined;
    expect(() => { parsed = fromMarkdown(md); }).not.toThrow();
    expect(parsed!.title).toBe('T');
    expect(parsed!.nodes).toHaveLength(1);
    expect(parsed!.nodes[0].title).toBe('Alpha');
    expect(parsed!.nodes[0].notes ?? '').toBe('');
    expect(parsed!.nodes.some((d) => (d.notes ?? '').includes('orphan note text'))).toBe(false);
  });
});

describe('map notes: API export and import', () => {
  let t: TestApp;
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_notes' }); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('notes on one node survive export then import into a new map', async () => {
    const created = await t.call('POST', '/api/maps', { kind: 'mind', title: 'Notes Source' });
    expect(created.status).toBe(200);
    const sourceId = created.body.map.id;
    const root = created.body.nodes.find((n: any) => !n.parentId);

    const alpha = await t.call('POST', `/api/maps/${sourceId}/nodes`, { parentId: root.id, title: 'Alpha Node' });
    const beta = await t.call('POST', `/api/maps/${sourceId}/nodes`, { parentId: root.id, title: 'Beta Node' });
    expect(alpha.status).toBe(200);
    expect(beta.status).toBe(200);

    const before = await t.call('GET', `/api/maps/${sourceId}`);
    const alphaId = before.body.nodes.find((n: any) => n.title === 'Alpha Node').id;
    const patched = await t.call('PATCH', `/api/maps/${sourceId}/nodes/${alphaId}`, { notes: NOTES });
    expect(patched.status).toBe(200);

    const exported = await t.call('GET', `/api/maps/${sourceId}/export`);
    expect(exported.status).toBe(200);
    expect(exported.raw).toContain('```note');

    const imported = await t.call('POST', '/api/maps/import', { kind: 'mind', markdown: exported.raw });
    expect(imported.status).toBe(200);
    const importedNodes: any[] = imported.body.nodes;
    const titles = importedNodes.map((n) => n.title);
    expect(titles).toEqual(expect.arrayContaining(['Notes Source', 'Alpha Node', 'Beta Node']));

    const importedAlpha = importedNodes.find((n) => n.title === 'Alpha Node');
    const importedBeta = importedNodes.find((n) => n.title === 'Beta Node');
    expect(importedAlpha.notes).toBe(NOTES);
    expect(importedBeta.notes).toBe('');
  });

  it('import of markdown without note blocks behaves as before', async () => {
    const md = '# Plain Import\n\n- [ ] One\n  - [x] Two\n- [/] Three';
    const imported = await t.call('POST', '/api/maps/import', { kind: 'mind', markdown: md });
    expect(imported.status).toBe(200);
    const nodes: any[] = imported.body.nodes;
    expect(nodes.map((n) => n.title)).toEqual(expect.arrayContaining(['Plain Import', 'One', 'Two', 'Three']));
    expect(nodes.every((n) => n.notes === '')).toBe(true);
    expect(nodes.find((n) => n.title === 'Two').status).toBe('done');
    expect(nodes.find((n) => n.title === 'Three').status).toBe('doing');
  });
});
