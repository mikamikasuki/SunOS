import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invokeProvider, CLI_GIVE_UP_MS } from '../../apps/server/src/ai/providers.js';

// Regression: after an abort the CLI process group is killed, but 'close' only fires once every holder of the
// stdout/stderr pipes exits. A grandchild in its own process group kept the pipes open and the call hung for
// minutes past its deadline. The call must now reject on time even if 'close' never arrives.
// Fake CLIs only; no model is called, no database is used.

const SKIP = process.platform === 'win32';
let dir = '';
let pidfile = '';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sunos-cli-abort-'));
  pidfile = join(dir, 'grandchild.pid');
});

afterEach(async () => {
  // Kill the leftover grandchild so nothing keeps running after the test.
  try {
    const pid = Number((await readFile(pidfile, 'utf8')).trim());
    if (pid > 0) {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* group already gone */ }
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  } catch { /* no pidfile: the fake never started */ }
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = '';
});

async function writeFakeCli(script: string) {
  const bin = join(dir, 'claude');
  await writeFile(bin, script);
  await chmod(bin, 0o755);
  return bin;
}

const call = (bin: string, signal: AbortSignal) => invokeProvider({
  provider: { id: 'c', kind: 'claude_cli', name: 'c', location: 'remote', base_url: bin, api_key: null, models: [], enabled: true },
  model: 'claude-haiku-5-5', effort: 'low', messages: [{ role: 'user', content: 'q' }], maxTokens: 100, signal,
} as any);

describe.skipIf(SKIP)('claude CLI abort does not hang on a leftover pipe holder', () => {
  it('rejects with MODEL_TIMEOUT within the give-up window even when close never fires', async () => {
    // The grandchild is detached (own process group), so killing the parent's group leaves it running and
    // holding the inherited stdout/stderr pipes. The parent ignores SIGTERM and never prints a result.
    const grandchild = `setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 60000);`;
    const bin = await writeFakeCli(`#!/usr/bin/env node
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
process.on('SIGTERM', () => {});
const g = spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
writeFileSync(${JSON.stringify(pidfile)}, String(g.pid));
g.unref();
setInterval(() => {}, 1000);
`);
    const ac = new AbortController();
    const started = Date.now();
    setTimeout(() => ac.abort(), 300);
    await expect(call(bin, ac.signal)).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(300 + CLI_GIVE_UP_MS + 2000);
  }, 20000);

  it('still resolves normally when the CLI prints a valid JSON result', async () => {
    const bin = await writeFakeCli(`#!/bin/sh
cat > /dev/null
echo '{"result":"ok","structured_output":{"a":1},"usage":{"input_tokens":1,"output_tokens":1}}'
`);
    const r = await call(bin, new AbortController().signal);
    expect(r.json).toEqual({ a: 1 });
  });
});
