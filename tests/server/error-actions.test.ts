import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { errorAction } from '../../apps/web/lib/error-actions.js';
import { REPO_ROOT, setupTestApp, type TestApp } from './helpers.js';

const actionsFile = resolve(REPO_ROOT, 'apps/web/lib/error-actions.ts');
const apiFile = resolve(REPO_ROOT, 'apps/web/lib/api.ts');
const serverSrc = resolve(REPO_ROOT, 'apps/server/src');
const CLIENT_ONLY_CODES = ['NETWORK', 'STREAM_INCOMPLETE'];

function walkTs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walkTs(full);
    return name.endsWith('.ts') ? [full] : [];
  });
}

describe('error-actions table', () => {
  it('every code in the table is emitted by the server or is a client-only code', () => {
    const source = readFileSync(actionsFile, 'utf8');
    const codes = [...source.matchAll(/^\s+([A-Z_]+):/gm)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(0);

    // Each code must be listed through errorAction (so the table lookup itself is exercised).
    for (const code of codes) expect(errorAction(code), `errorAction(${code}) should return an action`).not.toBeNull();

    const serverText = walkTs(serverSrc).map((file) => readFileSync(file, 'utf8')).join('\n');
    const apiText = readFileSync(apiFile, 'utf8');
    for (const code of CLIENT_ONLY_CODES) expect(apiText, `apps/web/lib/api.ts should contain ${code}`).toContain(`'${code}'`);

    const missing = codes.filter((code) => !CLIENT_ONLY_CODES.includes(code) && !serverText.includes(`'${code}'`));
    expect(missing, `codes in error-actions.ts that appear nowhere under apps/server/src: ${missing.join(', ')}`).toEqual([]);
  });
});

describe('errorAction lookup', () => {
  it('maps model and provider codes to settings anchors', () => {
    expect(errorAction('MODEL_NOT_SELECTED')).toMatchObject({ href: '/settings#models' });
    expect(errorAction('PROVIDER_AUTH')).toMatchObject({ href: '/settings#providers' });
  });

  it('maps NETWORK to a retry action', () => {
    expect(errorAction('NETWORK')).toMatchObject({ retry: true });
  });

  it('returns null for unknown, undefined, null or empty codes', () => {
    expect(errorAction('NO_SUCH_CODE')).toBeNull();
    expect(errorAction(undefined)).toBeNull();
    expect(errorAction(null)).toBeNull();
    expect(errorAction('')).toBeNull();
  });
});

describe('chat error meta', () => {
  let t: TestApp;
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_errors' }); }, 120_000);
  afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

  const newConversation = async () => {
    const res = await t.call('POST', '/api/chat/conversations', {});
    expect(res.status).toBe(200);
    return res.body.id as string;
  };

  it('saves error.code on the assistant message when the agent throws, and returns it on GET', async () => {
    const id = await newConversation();
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockRejectedValue(Object.assign(new Error('没有选择模型'), { code: 'MODEL_NOT_SELECTED' }));
    try {
      const res = await t.call('POST', `/api/chat/conversations/${id}/messages`, { content: '你好', execution: 'review' });
      expect(res.status).toBe(200);
      expect(res.body.failed).toBe(true);
      expect(res.body.assistant.error).toEqual({ code: 'MODEL_NOT_SELECTED' });

      const conv = await t.call('GET', `/api/chat/conversations/${id}`);
      expect(conv.status).toBe(200);
      const saved = conv.body.messages.find((m: any) => m.role === 'assistant');
      expect(saved.error).toEqual({ code: 'MODEL_NOT_SELECTED' });
    } finally {
      spy.mockRestore();
    }
  });

  it('does not add an error field to a successful reply', async () => {
    const id = await newConversation();
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue({
      text: '好的', json: { reply: '好的', proposals: [] }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1,
    } as any);
    try {
      const res = await t.call('POST', `/api/chat/conversations/${id}/messages`, { content: '你好', execution: 'review' });
      expect(res.status).toBe(200);
      expect(res.body.failed).toBe(false);
      expect(res.body.assistant).not.toHaveProperty('error');

      const conv = await t.call('GET', `/api/chat/conversations/${id}`);
      const saved = conv.body.messages.find((m: any) => m.role === 'assistant');
      expect(saved).not.toHaveProperty('error');
    } finally {
      spy.mockRestore();
    }
  });
});
