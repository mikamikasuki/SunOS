import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { repairDraft } from '../../apps/server/src/maps/service.js';
import { setupTestApp, type TestApp } from './helpers.js';

// A model draft with one bad line (a parent that is not in the draft, a repeated ref, a dangling link) used to fail the
// whole generation with 「引用的父节点不存在」 (seen with Haiku 5.5 on a life plan, 2026-11-18). Model drafts are now
// repaired before insertion; imports stay strict. The model is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_repair_draft' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

const n = (ref: string, parent: string, title = ref) => ({ ref, parent, kind: 'goal', title });

const expectMapDraftRefError = (callback: () => unknown) => {
  let thrown: unknown;
  try {
    callback();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toMatchObject({ code: 'MAP_DRAFT_REF' });
};

describe('repairDraft', () => {
  it('hangs a node whose parent is not in the draft under the root, keeping it', () => {
    const r = repairDraft([n('a', 'root'), n('b', 'ghost', '攒够 9 个月现金缓冲')]);
    expect(r.nodes.find((x) => x.ref === 'b')!.parent).toBe('root');
    expect(r.repaired).toBe(1);
  });

  it('turns a parent written as a title into that node\'s ref', () => {
    const r = repairDraft([n('a', 'root', '财务安全'), n('b', '财务安全', '攒钱')]);
    expect(r.nodes.find((x) => x.ref === 'b')!.parent).toBe('a');
  });

  it('gives a repeated or missing ref a new unique one', () => {
    const r = repairDraft([n('a', 'root', '一'), n('a', 'root', '二'), { parent: 'root', kind: 'goal', title: '三' }]);
    const refs = r.nodes.map((x) => x.ref);
    expect(new Set(refs).size).toBe(3);
    expect(refs).not.toContain('root');
  });

  it.each(['root', 'parent'])('rejects reserved node ref %s with MAP_DRAFT_REF', (ref) => {
    expectMapDraftRefError(() => repairDraft([n(ref, 'root')]));
  });

  it('rejects a parent that references a duplicated raw ref with MAP_DRAFT_REF', () => {
    expectMapDraftRefError(() => repairDraft([n('a', 'root', '一'), n('a', 'root', '二'), n('child', 'a')]));
  });

  it('rejects a link endpoint that references a duplicated raw ref with MAP_DRAFT_REF', () => {
    expectMapDraftRefError(() => repairDraft([n('a', 'root', '一'), n('a', 'root', '二'), n('b', 'root')], [{ from: 'a', to: 'b' }]));
  });

  it('drops an untitled node and moves its children to its parent', () => {
    const r = repairDraft([n('a', 'root', '领域'), { ref: 'x', parent: 'a', kind: 'goal', title: '  ' }, n('c', 'x', '行动')]);
    expect(r.nodes.map((x) => x.ref)).toEqual(['a', 'c']);
    expect(r.nodes.find((x) => x.ref === 'c')!.parent).toBe('a');
  });

  it('breaks self-parents and cycles', () => {
    const r = repairDraft([n('a', 'b'), n('b', 'a'), n('c', 'c')]);
    expect(r.nodes.find((x) => x.ref === 'c')!.parent).toBe('root');
    // At least one node of the a↔b cycle is moved to the root, so the draft is a tree.
    expect(r.nodes.filter((x) => x.ref !== 'c').some((x) => x.parent === 'root')).toBe(true);
  });

  it('drops links whose ends are unknown or the same node, and resolves title endpoints', () => {
    const r = repairDraft([n('a', 'root', '基础'), n('b', 'root', '进阶')], [{ from: '基础', to: 'b' }, { from: 'a', to: 'nope' }, { from: 'a', to: 'a' }]);
    expect(r.links).toEqual([{ from: 'a', to: 'b' }]);
  });

  it('leaves a valid draft unchanged', () => {
    const nodes = [n('a', 'root'), n('b', 'a')];
    const r = repairDraft(nodes, [{ from: 'a', to: 'b' }]);
    expect(r.repaired).toBe(0);
    expect(r.nodes).toEqual(nodes);
  });
});

const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

describe('generation with a bad parent', () => {
  it('a life plan whose draft points at a missing parent still finishes, with every node kept', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.schema?.properties?.nodes) return wrap({ title: '转行', nodes: [n('area', 'root', '财务'), n('g1', 'area', '攒钱'), n('m1', 'g-missing', '2027-03-31 前把现金缓冲攒到 9 个月生活费')], links: [{ from: 'g1', to: 'nowhere' }] }) as any;
      return wrap({}) as any;
    });
    const id = (await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: '一年内转行', reality: false })).body.map.id;
    let d: any;
    for (let i = 0; i < 400; i++) {
      d = (await t.call('GET', `/api/maps/${id}`)).body;
      if (d.map.meta.generation?.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(d.map.meta.generation.error ?? '').not.toContain('父节点');
    expect(d.nodes.map((x: any) => x.title)).toEqual(expect.arrayContaining(['财务', '攒钱', '2027-03-31 前把现金缓冲攒到 9 个月生活费']));
  });

});
