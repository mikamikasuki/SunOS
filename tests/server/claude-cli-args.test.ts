import { afterAll, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invokeProvider } from '../../apps/server/src/ai/providers.js';

// A fake claude executable records its arguments; no model is called.
const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });
async function fakeCli() {
  const dir = await mkdtemp(join(tmpdir(), 'sunos-fake-cli-'));
  dirs.push(dir);
  const log = join(dir, 'args.txt');
  const bin = join(dir, 'claude');
  await writeFile(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\ncat > /dev/null\necho '{"result":"ok","structured_output":{"a":1},"usage":{"input_tokens":1,"output_tokens":1}}'\n`);
  await chmod(bin, 0o755);
  return { bin, args: async () => (await readFile(log, 'utf8')).split('\n') };
}
const call = (bin: string, extra: Record<string, unknown>) => invokeProvider({
  provider: { id: 'c', kind: 'claude_cli', name: 'c', location: 'remote', base_url: bin, api_key: null, models: [], enabled: true },
  model: 'claude-haiku-5-5', effort: 'low', messages: [{ role: 'user', content: 'q' }], maxTokens: 100, signal: new AbortController().signal, ...extra,
} as any);

/** A fake CLI that runs out of turns for the first `fails` calls, then answers; it counts its calls. */
async function turnLimitedCli(fails: number) {
  const dir = await mkdtemp(join(tmpdir(), 'sunos-fake-cli-'));
  dirs.push(dir);
  const count = join(dir, 'count');
  const bin = join(dir, 'claude');
  await writeFile(count, '0');
  await writeFile(bin, `#!/bin/sh
cat > /dev/null
n=$(cat '${count}'); n=$((n+1)); echo $n > '${count}'
printf '%s\\n' "$@" > '${dir}/args'$n
if [ $n -le ${fails} ]; then echo '{"is_error":true,"subtype":"error_max_turns","num_turns":7,"stop_reason":"tool_use"}'; exit 1; fi
echo '{"result":"ok","structured_output":{"a":1},"usage":{"input_tokens":1,"output_tokens":1}}'
`);
  await chmod(bin, 0o755);
  return { bin, calls: async () => Number(await readFile(count, 'utf8')), turns: async (n: number) => { const a = (await readFile(join(dir, `args${n}`), 'utf8')).split('\n'); return a[a.indexOf('--max-turns') + 1]; } };
}

describe('claude CLI arguments', () => {
  it('retries once with twice the turns when a search call runs out of turns', async () => {
    const f = await turnLimitedCli(1);
    const r = await call(f.bin, { web: { maxTurns: 6 }, schema: { type: 'object' } });
    expect(r.json).toEqual({ a: 1 });
    expect(await f.calls()).toBe(2);
    expect([await f.turns(1), await f.turns(2)]).toEqual(['7', '13']);
  });

  it('reports a second shortfall as incomplete instead of retrying again', async () => {
    const f = await turnLimitedCli(5);
    await expect(call(f.bin, { web: { maxTurns: 6 }, schema: { type: 'object' } })).rejects.toMatchObject({ code: 'MODEL_INCOMPLETE' });
    expect(await f.calls()).toBe(2);
  });

  it('gives a structured answer its own turn on top of the search budget', async () => {
    const f = await fakeCli();
    await call(f.bin, { web: { maxTurns: 6 }, schema: { type: 'object' } });
    const args = await f.args();
    expect(args[args.indexOf('--max-turns') + 1]).toBe('7');
  });

  it('keeps the search budget unchanged for plain-text calls', async () => {
    const f = await fakeCli();
    await call(f.bin, { web: { maxTurns: 6 } });
    const args = await f.args();
    expect(args[args.indexOf('--max-turns') + 1]).toBe('6');
  });
});
