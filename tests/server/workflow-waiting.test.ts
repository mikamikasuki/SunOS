import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_waiting_test' }); }, 120_000);
afterAll(async () => { await t?.close(); });

type Edge = { id: string; source: string; target: string; sourceHandle?: string };
const N = (id: string, type: string, config: Record<string, unknown> = {}, name = id) =>
  ({ id, type, name, position: { x: 0, y: 0 }, config });
const E = (source: string, target: string, sourceHandle?: string): Edge =>
  ({ id: `${source}->${target}${sourceHandle ? `:${sourceHandle}` : ''}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) });

async function createWorkflow(name: string, nodes: ReturnType<typeof N>[], edges: Edge[]) {
  const res = await t.call('POST', '/api/workflows', {
    name, description: '', icon: 'workflow', trigger: { type: 'manual' }, inputs: [], enabled: false,
    graph: { nodes, edges },
  });
  expect(res.status).toBe(200);
  return res.body as { id: string };
}

async function startRun(workflowId: string) {
  const res = await t.call('POST', `/api/workflows/${workflowId}/run`, { input: {} });
  expect(res.status).toBe(200);
  return res.body.runId as string;
}

const stepsOf = (run: any) => run.steps as { nodeId: string; status: string; output: any }[];

const reflectionGraph = () => [
  N('trigger', 'trigger', {}, '开始'),
  N('ask', 'ask_user', {
    prompt: '回顾一下这一周',
    questions: '这周最大的收获？\n下周重点|工作/学习/健康',
    timeoutHours: 72,
  }, '提问'),
  N('text', 'text', { template: '收获：{{ask.answers.这周最大的收获？}} | {{ask.text}}' }, '整理'),
  N('inbox', 'inbox', { title: '周回顾', body: '{{text.text}}' }, '记录'),
];
const reflectionEdges = (): Edge[] => [E('trigger', 'ask'), E('ask', 'text'), E('text', 'inbox')];

const approveGraph = () => [
  N('trigger', 'trigger', {}, '开始'),
  N('gate', 'approve', { content: 'send {{trigger.date}}', timeoutHours: 72 }, '确认发送'),
  N('textYes', 'text', { template: '已发送' }, '发送'),
  N('textNo', 'text', { template: '已取消' }, '取消'),
];
const approveEdges = (): Edge[] => [E('trigger', 'gate'), E('gate', 'textYes', 'true'), E('gate', 'textNo', 'false')];

describe('workflow waiting steps (ask_user / approve)', () => {
  it('a run stops at ask_user: waiting run, waiting step with questions, no downstream step, inbox item', async () => {
    const wf = await createWorkflow('周回顾等待', reflectionGraph(), reflectionEdges());
    const runId = await startRun(wf.id);
    const run = await waitForRun(t, runId);

    expect(run.status).toBe('waiting');
    const steps = stepsOf(run);
    expect(steps.find((s) => s.nodeId === 'trigger')?.status).toBe('succeeded');
    const ask = steps.find((s) => s.nodeId === 'ask');
    expect(ask?.status).toBe('waiting');
    expect(ask?.output.kind).toBe('ask_user');
    expect(ask?.output.questions).toHaveLength(2);
    expect(ask?.output.questions[1].kind).toBe('choice');
    expect(ask?.output.questions[1].options).toEqual(['工作', '学习', '健康']);
    expect(typeof ask?.output.expiresAt).toBe('string');
    expect(steps.some((s) => s.nodeId === 'text')).toBe(false);

    const inbox = (await t.call('GET', '/api/inbox')).body.items as any[];
    const items = inbox.filter((i) => i.runId === runId);
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain('等你回答');
    expect(items[0].title).toContain('提问');
  });

  it('answering continues the run in a continuation; the original run succeeds and the inbox item is read', async () => {
    const wf = await createWorkflow('周回顾回答', reflectionGraph(), reflectionEdges());
    const runId = await startRun(wf.id);
    expect((await waitForRun(t, runId)).status).toBe('waiting');

    const answered = await t.call('POST', `/api/runs/${runId}/answer`, {
      nodeId: 'ask', values: { q1: '学会了 SQL', q2: '学习' },
    });
    expect(answered.status).toBe(200);
    expect(answered.body.reused).toBeGreaterThan(0);
    const continuationId = answered.body.runId as string;
    expect(continuationId).not.toBe(runId);

    const continuation = await waitForRun(t, continuationId);
    expect(continuation.status).toBe('succeeded');
    const link = await t.db.query('SELECT resumed_from FROM workflow_runs WHERE id=$1', [continuationId]);
    expect(link.rows[0].resumed_from).toBe(runId);
    const text = stepsOf(continuation).find((s) => s.nodeId === 'text');
    expect(text?.status).toBe('succeeded');
    const rendered = JSON.stringify(text?.output);
    expect(rendered).toContain('学会了 SQL');
    expect(rendered).toContain('下周重点：学习');

    const original = await t.call('GET', `/api/runs/${runId}`);
    expect(original.body.status).toBe('succeeded');

    const readAt = await t.db.query('SELECT read_at FROM inbox_items WHERE run_id=$1', [runId]);
    expect(readAt.rows).toHaveLength(1);
    expect(readAt.rows[0].read_at).not.toBeNull();

    const again = await t.call('POST', `/api/runs/${runId}/answer`, { nodeId: 'ask', values: { q1: '再答一次' } });
    expect(again.status).toBe(409);
  });

  it('approve with approved:false takes the false branch; approved:true takes the true branch', async () => {
    const wf = await createWorkflow('确认分支', approveGraph(), approveEdges());

    const noRun = await startRun(wf.id);
    expect((await waitForRun(t, noRun)).status).toBe('waiting');
    const no = await t.call('POST', `/api/runs/${noRun}/answer`, { nodeId: 'gate', approved: false, comment: '先不发' });
    expect(no.status).toBe(200);
    const noCont = await waitForRun(t, no.body.runId);
    expect(noCont.status).toBe('succeeded');
    const noSteps = stepsOf(noCont);
    expect(noSteps.find((s) => s.nodeId === 'textNo')?.status).toBe('succeeded');
    expect(noSteps.find((s) => s.nodeId === 'textYes')?.status).toBe('skipped');

    const yesRun = await startRun(wf.id);
    expect((await waitForRun(t, yesRun)).status).toBe('waiting');
    const yes = await t.call('POST', `/api/runs/${yesRun}/answer`, { nodeId: 'gate', approved: true });
    expect(yes.status).toBe(200);
    const yesCont = await waitForRun(t, yes.body.runId);
    expect(yesCont.status).toBe('succeeded');
    const yesSteps = stepsOf(yesCont);
    expect(yesSteps.find((s) => s.nodeId === 'textYes')?.status).toBe('succeeded');
    expect(yesSteps.find((s) => s.nodeId === 'textNo')?.status).toBe('skipped');
  });

  it('wrong node id, missing approval, empty answers, expired wait and resume are all refused', async () => {
    const reflection = await createWorkflow('错误路径回顾', reflectionGraph(), reflectionEdges());
    const reflectionRun = await startRun(reflection.id);
    expect((await waitForRun(t, reflectionRun)).status).toBe('waiting');

    const wrongNode = await t.call('POST', `/api/runs/${reflectionRun}/answer`, { nodeId: 'nobody', values: { q1: 'x' } });
    expect(wrongNode.status).toBe(409);

    const resumeWaiting = await t.call('POST', `/api/runs/${reflectionRun}/resume`);
    expect(resumeWaiting.status).toBe(409);
    expect(resumeWaiting.body.error.code).toBe('RUN_WAITING');

    const emptyAnswer = await t.call('POST', `/api/runs/${reflectionRun}/answer`, { nodeId: 'ask', values: { q1: '  ', q2: '' } });
    expect(emptyAnswer.status).toBe(400);
    expect(emptyAnswer.body.error.code).toBe('ANSWER_REQUIRED');

    // Still waiting after the rejected attempts: the expired-wait check comes next.
    await t.db.query(
      `UPDATE workflow_steps SET output = jsonb_set(output, '{expiresAt}', '"2000-01-01T00:00:00.000Z"') WHERE run_id=$1 AND node_id='ask'`,
      [reflectionRun],
    );
    const expired = await t.call('POST', `/api/runs/${reflectionRun}/answer`, { nodeId: 'ask', values: { q1: '太晚了' } });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe('WAIT_EXPIRED');

    const approve = await createWorkflow('错误路径确认', approveGraph(), approveEdges());
    const approveRun = await startRun(approve.id);
    expect((await waitForRun(t, approveRun)).status).toBe('waiting');
    const noApproved = await t.call('POST', `/api/runs/${approveRun}/answer`, { nodeId: 'gate' });
    expect(noApproved.status).toBe(400);
    expect(noApproved.body.error.code).toBe('APPROVAL_REQUIRED');
  });

  it('a waiting step cannot be tested on its own', async () => {
    const wf = await createWorkflow('单独测试等待节点', reflectionGraph(), reflectionEdges());
    const ask = reflectionGraph().find((n) => n.id === 'ask')!;
    const result = await t.ctx.engine.testNode(wf.id, { nodes: reflectionGraph(), edges: reflectionEdges() }, ask.id, {});
    expect(result.ok).toBe(false);
    expect(result.error).toContain('不能单独测试');
    // The spec says the failure is NEEDS_PERSON; testNode returns only the message, so the code is not visible to callers.
    expect(result).toMatchObject({ code: 'NEEDS_PERSON' });
  });

  it('ask_user without questions is rejected by validation when the workflow is enabled', async () => {
    const res = await t.call('POST', '/api/workflows', {
      name: '空问题', description: '', icon: 'workflow', trigger: { type: 'manual' }, inputs: [], enabled: true,
      graph: { nodes: [N('trigger', 'trigger', {}, '开始'), N('ask', 'ask_user', { prompt: 'hi', questions: '' }, '提问')], edges: [E('trigger', 'ask')] },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('WORKFLOW_INVALID');
    expect(res.body.error.message).toMatch(/questions|问题/);
  });

  it('approve without content is rejected by validation when the workflow is enabled', async () => {
    const res = await t.call('POST', '/api/workflows', {
      name: '空内容确认', description: '', icon: 'workflow', trigger: { type: 'manual' }, inputs: [], enabled: true,
      graph: { nodes: [N('trigger', 'trigger', {}, '开始'), N('gate', 'approve', { content: '' }, '确认')], edges: [E('trigger', 'gate')] },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('WORKFLOW_INVALID');
    expect(res.body.error.message).toMatch(/content|内容/);
  });
});
