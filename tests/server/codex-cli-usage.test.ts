import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invokeProvider } from '../../apps/server/src/ai/providers.js';
import { setupTestApp, type TestApp } from './helpers.js';

const dirs: string[] = [];
afterAll(async () => { for (const dir of dirs) await rm(dir, { recursive: true, force: true }); });

async function fakeCodex() {
  const dir = await mkdtemp(join(tmpdir(), 'sunos-fake-codex-'));
  dirs.push(dir);
  const bin = join(dir, 'codex');
  await writeFile(bin, `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then response="$2"; shift 2; else shift; fi
done
printf '%s\\n' 'Recorded final response' > "$response"
echo 'OpenAI Codex (synthetic fake executable)'
echo '{"type":"turn.completed","usage":{"input_tokens":12,"cached_input_tokens":5,"output_tokens":7}}'
`);
  await chmod(bin, 0o755);
  return bin;
}

describe('Codex CLI usage', () => {
  it('includes cached input tokens and reports unavailable cost as unknown', async () => {
    const bin = await fakeCodex();
    const result = await invokeProvider({
      provider: { id: 'c', kind: 'codex_cli', name: 'c', location: 'remote', base_url: bin, api_key: null, models: [], enabled: true },
      model: 'gpt-5-codex', effort: 'low', messages: [{ role: 'user', content: 'q' }], maxTokens: 100,
      signal: new AbortController().signal,
    } as any);

    expect(result.text).toBe('Recorded final response');
    expect(result.usage).toMatchObject({ inputTokens: 17, outputTokens: 7, costUsd: null, costSource: 'unknown' });
  });

  it('persists REL-002 unknown cost provenance through the usage API', async () => {
    let t: TestApp | undefined;
    let binDir: string | undefined;
    let previousObjectStoreDir: string | undefined;
    let objectStoreEnvCaptured = false;
    try {
      binDir = await mkdtemp(join(tmpdir(), 'sunos-rel002-codex-'));
      previousObjectStoreDir = process.env.OBJECT_STORE_DIR;
      objectStoreEnvCaptured = true;
      process.env.OBJECT_STORE_DIR = join(binDir, 'object-store');
      t = await setupTestApp({ prefix: 'sunos_rel002_codex_usage' });
      const bin = join(binDir, 'codex');
      await writeFile(bin, `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then response="$2"; shift 2; else shift; fi
done
printf '%s\\n' 'Recorded REL-002 response' > "$response"
echo 'OpenAI Codex startup: model=gpt-5-codex reasoning=low'
echo '{"type":"turn.completed","usage":{"input_tokens":12,"cached_input_tokens":5,"output_tokens":7}}'
`);
      await chmod(bin, 0o755);
      const providerId = `rel002_${randomUUID().replaceAll('-', '')}`;
      const feature = `rel002.codex_cli_usage.${randomUUID()}`;
      await t.db.query(
        'INSERT INTO providers(id,kind,name,location,base_url,models,enabled) VALUES ($1,\'codex_cli\',$2,\'remote\',$3,\'[]\',true)',
        [providerId, 'REL-002 synthetic Codex CLI', bin],
      );

      const result = await t.ctx.ai.generate({
        feature,
        model: { providerId, model: 'gpt-5-codex', effort: 'low' },
        messages: [{ role: 'user', content: 'synthetic request' }],
        maxTokens: 100,
        lens: 'none',
        writing: false,
      });

      expect(result.text).toBe('Recorded REL-002 response');
      expect(result.usage).toMatchObject({ inputTokens: 17, outputTokens: 7, costUsd: null, costSource: 'unknown' });
      const persisted = await t.db.query(
        'SELECT input_tokens, output_tokens, cost_usd, cost_source FROM ai_calls WHERE feature=$1', [feature],
      );
      expect(persisted.rows).toEqual([{ input_tokens: 17, output_tokens: 7, cost_usd: null, cost_source: 'unknown' }]);

      const usage = await t.call('GET', '/api/usage');
      expect(usage.status).toBe(200);
      expect(usage.body.summary).toMatchObject({ cost: null, knownCost: 0, unpricedCalls: 1 });
      expect(usage.body.recent).toEqual(expect.arrayContaining([
        expect.objectContaining({ feature, inputTokens: 17, outputTokens: 7, costUsd: null, costSource: 'unknown' }),
      ]));
    } finally {
      try {
        await t?.close();
      } finally {
        if (objectStoreEnvCaptured) {
          if (previousObjectStoreDir === undefined) delete process.env.OBJECT_STORE_DIR;
          else process.env.OBJECT_STORE_DIR = previousObjectStoreDir;
        }
        if (binDir) await rm(binDir, { recursive: true, force: true });
      }
    }
  }, 120_000);

  it('passes AI-084 JSON schema to Codex CLI and rejects a wrong-shaped result', async () => {
    let t: TestApp | undefined;
    let binDir: string | undefined;
    let previousObjectStoreDir: string | undefined;
    let objectStoreEnvCaptured = false;
    try {
      binDir = await mkdtemp(join(tmpdir(), 'sunos_ai084_codex-'));
      previousObjectStoreDir = process.env.OBJECT_STORE_DIR;
      objectStoreEnvCaptured = true;
      process.env.OBJECT_STORE_DIR = join(binDir, 'object-store');
      t = await setupTestApp({ prefix: 'sunos_ai084_codex_schema' });
      const bin = join(binDir, 'codex');
      const schemaCapture = join(binDir, 'captured-schema.json');
      await writeFile(bin, `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then response="$2"; shift 2;
  elif [ "$1" = "--output-schema" ]; then cp "$2" '${schemaCapture}'; shift 2;
  else shift; fi
done
printf '%s\\n' '{"unexpected":true}' > "$response"
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
`);
      await chmod(bin, 0o755);
      const providerId = `ai084_${randomUUID().replaceAll('-', '')}`;
      await t.db.query(
        'INSERT INTO providers(id,kind,name,location,base_url,models,enabled) VALUES ($1,\'codex_cli\',$2,\'remote\',$3,\'[]\',true)',
        [providerId, 'AI-084 synthetic Codex CLI', bin],
      );
      const schema = {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
        required: ['ok'],
        additionalProperties: false,
      };

      await expect(t.ctx.ai.generate({
        feature: `ai084.codex_schema.${randomUUID()}`,
        model: { providerId, model: 'gpt-5-codex', effort: 'low' },
        messages: [{ role: 'user', content: 'synthetic request' }],
        schema,
        maxTokens: 100,
        lens: 'none',
        writing: false,
      })).rejects.toMatchObject({ code: 'MODEL_INVALID_JSON' });

      const capturedSchema = JSON.parse(await readFile(schemaCapture, 'utf8'));
      expect(capturedSchema).toEqual(schema);
    } finally {
      try {
        await t?.close();
      } finally {
        if (objectStoreEnvCaptured) {
          if (previousObjectStoreDir === undefined) delete process.env.OBJECT_STORE_DIR;
          else process.env.OBJECT_STORE_DIR = previousObjectStoreDir;
        }
        if (binDir) await rm(binDir, { recursive: true, force: true });
      }
    }
  }, 120_000);
});
