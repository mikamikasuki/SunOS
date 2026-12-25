import { describe, expect, it } from 'vitest';
import { WorkflowEngine } from '../../apps/server/src/workflows/engine.js';
import type { WfGraph, WfNode } from '../../apps/server/src/workflows/types.js';

// validate() is pure; db and ai are only used by run paths, so they are not needed here.
const engine = new WorkflowEngine(null as any, null as any);
const node = (id: string, type: string, config: Record<string, any> = {}, name = id): WfNode =>
  ({ id, type, name, position: { x: 0, y: 0 }, config });
const edge = (source: string, target: string, sourceHandle?: string | null) =>
  ({ id: `${source}->${target}`, source, target, sourceHandle: sourceHandle ?? null });
const graph = (nodes: WfNode[], edges: ReturnType<typeof edge>[]): WfGraph => ({ nodes, edges });
const messages = (g: WfGraph) => engine.validate(g).map((i) => i.message);

describe('WorkflowEngine.validate', () => {
  it('a well formed graph has no issues', () => {
    const g = graph(
      [node('trigger', 'trigger', {}, '开始'), node('tasks', 'data', { source: 'tasks_due' }), node('send', 'inbox', { title: 'T {{trigger.date}}', body: '{{tasks.text}}' })],
      [edge('trigger', 'tasks'), edge('tasks', 'send')],
    );
    expect(engine.validate(g)).toEqual([]);
  });

  it('missing trigger is reported', () => {
    const g = graph([node('tasks', 'data', { source: 'tasks_due' })], []);
    expect(messages(g).some((m) => m.includes('只能有一个「开始」节点'))).toBe(true);
  });

  it('two triggers are reported', () => {
    const g = graph([node('t1', 'trigger'), node('t2', 'trigger')], []);
    expect(messages(g).some((m) => m.includes('只能有一个「开始」节点'))).toBe(true);
  });

  it('a cycle is reported', () => {
    const g = graph(
      [node('trigger', 'trigger'), node('a', 'code', { code: 'return 1' }), node('b', 'code', { code: 'return 2' })],
      [edge('trigger', 'a'), edge('a', 'b'), edge('b', 'a')],
    );
    expect(messages(g).some((m) => m.includes('循环'))).toBe(true);
  });

  it('an unknown node type is reported with its node id', () => {
    const issues = engine.validate(graph([node('trigger', 'trigger'), node('x', 'teleport')], [edge('trigger', 'x')]));
    expect(issues).toContainEqual(expect.objectContaining({ nodeId: 'x', message: expect.stringContaining('未知节点类型「teleport」') }));
  });

  it('a dangling reference to an unknown node is reported', () => {
    const g = graph(
      [node('trigger', 'trigger'), node('ai', 'llm', { prompt: 'Use {{ghost.text}}' })],
      [edge('trigger', 'ai')],
    );
    expect(engine.validate(g)).toContainEqual(expect.objectContaining({ nodeId: 'ai', message: expect.stringContaining('不存在的节点「ghost」') }));
  });

  it('a reference to a node that is not upstream is reported', () => {
    // "other" exists, but is a sibling branch, so its output is never available to "ai".
    const g = graph(
      [node('trigger', 'trigger'), node('ai', 'llm', { prompt: '{{other.text}}' }), node('other', 'data', { source: 'inbox' })],
      [edge('trigger', 'ai'), edge('trigger', 'other')],
    );
    expect(engine.validate(g)).toContainEqual(expect.objectContaining({ nodeId: 'ai', message: expect.stringContaining('不在它的上游') }));
  });

  it('a node referencing itself is not upstream of itself', () => {
    const g = graph([node('trigger', 'trigger'), node('ai', 'llm', { prompt: '{{ai.text}}' })], [edge('trigger', 'ai')]);
    expect(messages(g).some((m) => m.includes('不在它的上游'))).toBe(true);
  });

  it('references to transitive upstream nodes and to the trigger are allowed', () => {
    const g = graph(
      [node('trigger', 'trigger'), node('a', 'data', { source: 'inbox' }), node('b', 'llm', { prompt: '{{trigger.date}} {{a.text}}' }), node('c', 'inbox', { body: '{{b.text}}' })],
      [edge('trigger', 'a'), edge('a', 'b'), edge('b', 'c')],
    );
    expect(engine.validate(g)).toEqual([]);
  });

  it('references inside nested config objects are checked', () => {
    const g = graph(
      [node('trigger', 'trigger'), node('ai', 'llm', { prompt: 'x', schema: { description: '{{nobody.text}}' } })],
      [edge('trigger', 'ai')],
    );
    expect(messages(g).some((m) => m.includes('不存在的节点「nobody」'))).toBe(true);
  });

  it('a node with no incoming edge is reported', () => {
    const g = graph([node('trigger', 'trigger'), node('orphan', 'inbox', { title: 'x' })], []);
    expect(messages(g).some((m) => m.includes('没有上游连线'))).toBe(true);
  });

  it('an edge to a missing node is reported', () => {
    const g = graph([node('trigger', 'trigger')], [edge('trigger', 'ghost')]);
    expect(messages(g).some((m) => m.includes('指向不存在节点的连线'))).toBe(true);
  });

  it('bad node ids are reported (leading digit, dash)', () => {
    const g1 = graph([node('trigger', 'trigger'), node('1bad', 'inbox', { title: 'x' })], [edge('trigger', '1bad')]);
    const g2 = graph([node('trigger', 'trigger'), node('has-dash', 'inbox', { title: 'x' })], [edge('trigger', 'has-dash')]);
    expect(engine.validate(g1)).toContainEqual(expect.objectContaining({ nodeId: '1bad', message: expect.stringContaining('只能包含字母') }));
    expect(engine.validate(g2)).toContainEqual(expect.objectContaining({ nodeId: 'has-dash' }));
  });

  it('duplicate node ids are reported', () => {
    const g = graph([node('trigger', 'trigger'), node('a', 'data', { source: 'inbox' }), node('a', 'data', { source: 'inbox' })], [edge('trigger', 'a')]);
    expect(messages(g).some((m) => m.includes('重复'))).toBe(true);
  });

  it('duplicate edge IDs are reported', () => {
    const duplicateId = 'shared-edge-id';
    const first = { ...edge('trigger', 'a'), id: duplicateId };
    const second = { ...edge('trigger', 'b'), id: duplicateId };
    const g = graph([node('trigger', 'trigger'), node('a', 'data', { source: 'inbox' }), node('b', 'data', { source: 'inbox' })], [first, second]);
    expect(messages(g)).toContain(`连线 ID「${duplicateId}」重复`);
  });

  it('"input" and quoted literals are never treated as node references', () => {
    const g = graph([node('trigger', 'trigger'), node('ai', 'llm', { prompt: '{{input.topic}} {{"lit"}}' })], [edge('trigger', 'ai')]);
    expect(engine.validate(g)).toEqual([]);
  });
});
