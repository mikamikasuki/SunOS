import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';
import { withAnswers } from '../../apps/server/src/workflows/composer.js';

// POST /api/workflows/compose with ask/answers. The model is a fake: clarify calls are told apart from compose calls by
// req.schema (the clarify schema has properties.ready, the compose schema has properties.nodes).
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

const composed = {
  name: '待办整理', description: '整理待办', trigger: { type: 'manual' }, inputs: [],
  nodes: [
    { id: 'trigger', type: 'trigger', name: '开始', config: {} },
    { id: 't', type: 'text', name: '文本', config: { template: '整理待办' } },
  ],
  edges: [{ source: 'trigger', target: 't' }],
};

const isClarify = (req: any) => Boolean(req?.schema?.properties?.ready);
const isCompose = (req: any) => Boolean(req?.schema?.properties?.nodes);
const callsOf = (spy: { mock: { calls: any[][] } }, pred: (req: any) => boolean) => spy.mock.calls.map(([req]) => req).filter(pred);

/** Stubs the model: clarify returns `clarify` (or throws when it is an Error); compose returns the workflow graph. */
function stubModel(clarify: unknown) {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    if (isClarify(req)) {
      if (clarify instanceof Error) throw clarify;
      return answer(clarify) as any;
    }
    return answer(composed) as any;
  });
}

const workflowCount = async () => (await t.call('GET', '/api/workflows')).body.items.length;

describe('withAnswers', () => {
  it('returns the description unchanged when there are no answers', () => {
    expect(withAnswers('帮我建一个自动化流程', [])).toBe('帮我建一个自动化流程');
  });

  it('ignores answers whose value is empty or only whitespace', () => {
    expect(withAnswers('帮我建一个自动化流程', [{ label: '这个流程做什么？', value: '   ' }, { label: '结果放哪？', value: '' }])).toBe('帮我建一个自动化流程');
  });

  it('appends one 补充说明 line with the label (trailing ？ removed) and value', () => {
    expect(withAnswers('帮我建一个自动化流程', [{ label: '这个流程做什么？', value: '整理待办' }]))
      .toBe('帮我建一个自动化流程\n补充说明：这个流程做什么：整理待办');
  });

  it('removes a trailing ASCII question mark too and trims the value', () => {
    expect(withAnswers('帮我建一个自动化流程', [{ label: 'Where to?', value: '  收件箱  ' }]))
      .toBe('帮我建一个自动化流程\n补充说明：Where to：收件箱');
  });

  it('joins several answers with 中文分号 and skips the empty ones', () => {
    expect(withAnswers('帮我建一个自动化流程', [
      { label: '这个流程做什么？', value: '整理待办' },
      { label: '结果放到哪里？', value: '' },
      { label: '读哪些数据？', value: '日记' },
    ])).toBe('帮我建一个自动化流程\n补充说明：这个流程做什么：整理待办；读哪些数据：日记');
  });
});

describe('POST /api/workflows/compose with ask', () => {
  it('ask:true with missing essentials returns questions, creates no workflow and never calls compose', async () => {
    const before = await workflowCount();
    const spy = stubModel({
      ready: false, why: '不知道要做什么',
      questions: [{ label: '这个流程做什么？', kind: 'choice', options: ['整理待办', '汇总新闻'] }],
    });
    const res = await t.call('POST', '/api/workflows/compose', { description: '帮我建一个自动化流程', ask: true });

    expect(res.status).toBe(200);
    expect(res.body.id).toBeUndefined();
    expect(res.body.ask.questions).toHaveLength(1);
    expect(res.body.ask.questions[0].label).toBe('这个流程做什么？');
    expect(res.body.ask.questions[0].options).toEqual(['整理待办', '汇总新闻']);
    expect(await workflowCount()).toBe(before);
    expect(callsOf(spy, isClarify)).toHaveLength(1);
    expect(callsOf(spy, isCompose)).toHaveLength(0);
  });

  it('ask:true with a complete description (ready:true) creates the workflow', async () => {
    const before = await workflowCount();
    const spy = stubModel({ ready: true });
    const res = await t.call('POST', '/api/workflows/compose', { description: '帮我建一个自动化流程', ask: true });

    expect(res.status).toBe(200);
    expect(res.body.id).toBeTruthy();
    expect(res.body.ask).toBeUndefined();
    expect(await workflowCount()).toBe(before + 1);
    expect(callsOf(spy, isClarify)).toHaveLength(1);
    expect(callsOf(spy, isCompose)).toHaveLength(1);
  });

  it('answers given: no clarify call, the compose prompt carries the 补充说明 and the value, and the workflow is created', async () => {
    const before = await workflowCount();
    const spy = stubModel({ ready: false, why: '不知道要做什么', questions: [{ label: '这个流程做什么？', kind: 'text' }] });
    const res = await t.call('POST', '/api/workflows/compose', {
      description: '帮我建一个自动化流程', answers: [{ label: '这个流程做什么？', value: '整理待办' }],
    });

    expect(res.status).toBe(200);
    expect(res.body.id).toBeTruthy();
    expect(await workflowCount()).toBe(before + 1);
    expect(callsOf(spy, isClarify)).toHaveLength(0);
    const compose = callsOf(spy, isCompose);
    expect(compose).toHaveLength(1);
    expect(String(compose[0].prompt)).toContain('补充说明');
    expect(String(compose[0].prompt)).toContain('整理待办');
  });

  it('ask defaults to false: no clarify call and the workflow is created', async () => {
    const before = await workflowCount();
    const spy = stubModel({ ready: false, why: '缺信息', questions: [{ label: '这个流程做什么？', kind: 'text' }] });
    const res = await t.call('POST', '/api/workflows/compose', { description: '帮我建一个自动化流程' });

    expect(res.status).toBe(200);
    expect(res.body.id).toBeTruthy();
    expect(res.body.ask).toBeUndefined();
    expect(await workflowCount()).toBe(before + 1);
    expect(callsOf(spy, isClarify)).toHaveLength(0);
    expect(callsOf(spy, isCompose)).toHaveLength(1);
  });

  it('when the clarify call throws, compose still proceeds and a workflow is created', async () => {
    const before = await workflowCount();
    const spy = stubModel(new Error('模型暂时不可用'));
    const res = await t.call('POST', '/api/workflows/compose', { description: '帮我建一个自动化流程', ask: true });

    expect(res.status).toBe(200);
    expect(res.body.id).toBeTruthy();
    expect(res.body.ask).toBeUndefined();
    expect(await workflowCount()).toBe(before + 1);
    expect(callsOf(spy, isClarify)).toHaveLength(1);
    expect(callsOf(spy, isCompose)).toHaveLength(1);
  });
});
