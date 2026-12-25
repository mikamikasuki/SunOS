import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadEnv, REPO_ROOT, setupTestApp, type TestApp } from './helpers.js';

// Feedback on replies, taking back the last turn, and the feedback export CLI. The model is stubbed; no real calls.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_chat_actions' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const execFileAsync = promisify(execFile);

/** Starts a conversation and sends one question with the model stubbed to return the given reply; review mode, so nothing auto-applies. */
async function exchange(reply: string, proposals: any[] = [], question = '这周的花销怎么样') {
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => ({ text: '', json: { reply, proposals, lookups: [] }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 }) as any);
  try {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: question, execution: 'review' });
    expect(sent.status).toBe(200);
    return { conversationId: conv.id as string, userId: sent.body.user.id as string, assistantId: sent.body.assistant.id as string, sent: sent.body };
  } finally {
    spy.mockRestore();
  }
}

describe('chat feedback and last turn', () => {
  it('feedback goes up, then down with a reason, then clears; the conversation shows each state', async () => {
    const { conversationId, assistantId } = await exchange('好的');

    const up = await t.call('POST', `/api/chat/messages/${assistantId}/feedback`, { rating: 'up' });
    expect(up.status).toBe(200);
    expect(up.body.feedback).toMatchObject({ rating: 'up' });
    expect(typeof up.body.feedback.at).toBe('string');
    let conv = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    expect(conv.body.messages.find((m: any) => m.id === assistantId).feedback).toMatchObject({ rating: 'up' });

    const down = await t.call('POST', `/api/chat/messages/${assistantId}/feedback`, { rating: 'down', reason: '没有回答花销' });
    expect(down.status).toBe(200);
    expect(down.body.feedback).toMatchObject({ rating: 'down', reason: '没有回答花销' });
    conv = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    expect(conv.body.messages.find((m: any) => m.id === assistantId).feedback).toMatchObject({ rating: 'down', reason: '没有回答花销' });

    const cleared = await t.call('POST', `/api/chat/messages/${assistantId}/feedback`, { rating: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.feedback).toBeUndefined();
    conv = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    expect(conv.body.messages.find((m: any) => m.id === assistantId).feedback).toBeUndefined();
  });

  it('feedback is refused for a user message, an unknown id, and an over-long reason', async () => {
    const { userId, assistantId } = await exchange('好的');
    const onUser = await t.call('POST', `/api/chat/messages/${userId}/feedback`, { rating: 'down' });
    expect(onUser.status).toBe(404);
    const unknown = await t.call('POST', '/api/chat/messages/00000000-0000-4000-8000-000000000000/feedback', { rating: 'up' });
    expect(unknown.status).toBe(404);
    const long = await t.call('POST', `/api/chat/messages/${assistantId}/feedback`, { rating: 'down', reason: '字'.repeat(501) });
    expect(long.status).toBe(400);
    const ok = await t.call('POST', `/api/chat/messages/${assistantId}/feedback`, { rating: 'down', reason: '字'.repeat(500) });
    expect(ok.status).toBe(200);
  });

  it('last-turn returns the question and removes the pair; a second call is refused with NO_LAST_TURN', async () => {
    const { conversationId, userId } = await exchange('好的', [], '昨天的报销要怎么记');
    const first = await t.call('DELETE', `/api/chat/conversations/${conversationId}/last-turn`);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ content: '昨天的报销要怎么记' });
    const conv = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    expect(conv.body.messages).toHaveLength(0);
    expect(conv.body.messages.find((m: any) => m.id === userId)).toBeUndefined();

    const second = await t.call('DELETE', `/api/chat/conversations/${conversationId}/last-turn`);
    expect(second.status).toBe(409);
    expect(second.body.code ?? second.body.error?.code).toBe('NO_LAST_TURN');
  });

  it('last-turn is refused with TURN_APPLIED when the reply’s proposal was applied, and the messages stay', async () => {
    const proposals = [{ kind: 'log_money', title: '山姆', args: { direction: 'spend', amount: 120, category: '山姆' } }];
    const { conversationId, assistantId } = await exchange('我提议记一笔支出，确认后生效。', proposals, '记一下山姆 120 元');
    const applied = await t.call('POST', `/api/chat/messages/${assistantId}/proposals/0/apply`);
    expect(applied.status).toBe(200);

    const refused = await t.call('DELETE', `/api/chat/conversations/${conversationId}/last-turn`);
    expect(refused.status).toBe(409);
    expect(refused.body.code ?? refused.body.error?.code).toBe('TURN_APPLIED');
    const conv = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    expect(conv.body.messages).toHaveLength(2);
  });
});

describe('evals/chat/export-feedback.ts', () => {
  const script = resolve(REPO_ROOT, 'evals/chat/export-feedback.ts');

  it('writes one draft case for a 👎 reply, with the question as the first message', async () => {
    const question = '帮我查一下上个月的房租';
    const { assistantId } = await exchange('房租是 3000 元。', [], question);
    const down = await t.call('POST', `/api/chat/messages/${assistantId}/feedback`, { rating: 'down', reason: '数字不对' });
    expect(down.status).toBe(200);

    const url = new URL(loadEnv().DATABASE_URL || process.env.DATABASE_URL || '');
    url.pathname = `/${t.dbName}`;
    const outDir = mkdtempSync(join(tmpdir(), 'sunos-feedback-'));

    const { stdout } = await execFileAsync(process.execPath, ['--import', 'tsx', script, url.toString()], {
      cwd: REPO_ROOT,
      env: { ...process.env, SUNOS_EVAL_RESULTS_DIR: outDir },
      timeout: 120_000,
    });
    expect(stdout).toContain(outDir);

    const files = readdirSync(outDir).filter((f) => f.startsWith('chat-feedback-drafts-') && f.endsWith('.json'));
    expect(files).toHaveLength(1);
    const report = JSON.parse(readFileSync(join(outDir, files[0]!), 'utf8'));
    // Earlier tests in this file leave other 👎 replies in the shared database: one draft per 👎 reply, this one among them.
    const { rows: [{ n }] } = await t.db.query("SELECT count(*)::int AS n FROM chat_messages WHERE role='assistant' AND meta->'feedback'->>'rating'='down'");
    expect(report.cases).toHaveLength(n);
    const draft = report.cases.find((c: any) => c.messages[0] === question);
    expect(draft).toBeDefined();
    expect(draft.note.startsWith('👎 数字不对')).toBe(true);
  }, 150_000);

  it('exits non-zero when no database URL is given', async () => {
    await expect(execFileAsync(process.execPath, ['--import', 'tsx', script], { cwd: REPO_ROOT, timeout: 120_000 })).rejects.toMatchObject({ code: 1 });
  }, 150_000);
});

describe('chat feedback archive', () => {
  it('taking back a 👎 turn archives its question and rating, and the export turns it into a draft', async () => {
    const question = '归档测试的提问';
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValueOnce({ text: '', json: { reply: '归档测试回答', proposals: [], lookups: [] }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 } as any);
    let conversationId: string;
    let assistantId: string;
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      conversationId = conv.id;
      const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: question, execution: 'review' });
      expect(sent.status).toBe(200);
      assistantId = sent.body.assistant.id;
    } finally {
      spy.mockRestore();
    }

    const down = await t.call('POST', `/api/chat/messages/${assistantId!}/feedback`, { rating: 'down', reason: '归档原因' });
    expect(down.status).toBe(200);

    const taken = await t.call('DELETE', `/api/chat/conversations/${conversationId!}/last-turn`);
    expect(taken.status).toBe(200);
    expect(taken.body).toEqual({ content: question });

    const { rows: [archiveRow] } = await t.db.query("SELECT value FROM settings WHERE key='chat_feedback_archive'");
    const items: any[] = archiveRow?.value?.items ?? [];
    const archived = items.find((i) => i.question === question);
    expect(archived).toBeDefined();
    expect(archived.feedback.reason).toBe('归档原因');

    const conv = await t.call('GET', `/api/chat/conversations/${conversationId!}`);
    expect(conv.body.messages).toHaveLength(0);

    const url = new URL(loadEnv().DATABASE_URL || process.env.DATABASE_URL || '');
    url.pathname = `/${t.dbName}`;
    const outDir = mkdtempSync(join(tmpdir(), 'sunos-feedback-archive-'));
    const script = resolve(REPO_ROOT, 'evals/chat/export-feedback.ts');
    await execFileAsync(process.execPath, ['--import', 'tsx', script, url.toString()], {
      cwd: REPO_ROOT,
      env: { ...process.env, SUNOS_EVAL_RESULTS_DIR: outDir },
      timeout: 120_000,
    });
    const files = readdirSync(outDir).filter((f) => f.startsWith('chat-feedback-drafts-') && f.endsWith('.json'));
    expect(files).toHaveLength(1);
    const report = JSON.parse(readFileSync(join(outDir, files[0]!), 'utf8'));
    const draft = report.cases.find((c: any) => c.messages[0] === question);
    expect(draft).toBeDefined();
    expect(draft.note.startsWith('👎 归档原因')).toBe(true);
  }, 150_000);
});
