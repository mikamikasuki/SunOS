import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { writeFile } from 'node:fs/promises';
import { AiError, type ModelInfo, type ProviderCall, type ProviderRecord, type ProviderResponse, type Usage } from './types.js';

// Per-million-token list prices used to estimate API spend when a provider does not report cost.
const anthropicPrices: Record<string, [number, number]> = {
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
  'claude-fable-5-1': [10, 50],
};

/** List-price estimate: https://platform.claude.com/docs/en/about-claude/pricing */
function anthropicRequestCost(model: string, usage: Anthropic.Usage): number | null {
  const base = anthropicPrices[model];
  if (!base) return null;
  const read = usage.cache_read_input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  const write5m = usage.cache_creation?.ephemeral_5m_input_tokens ?? 0;
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  // Missing cache lifetime details must not become a made-up base-token charge.
  if (write !== write5m + write1h) return null;
  const prompt = usage.input_tokens + read + write;
  const multiplier = model === 'claude-haiku-5-5' && prompt > 100_000 ? 5 : 1;
  const cacheHitRate = model === 'claude-fable-5-1' ? 0.025 : ['claude-opus-5-5', 'claude-sonnet-5-5'].includes(model) ? 0.05 : 0.1;
  const input = (usage.input_tokens + read * cacheHitRate + write5m * 1.25 + write1h * 2) * base[0] * multiplier;
  const output = usage.output_tokens * base[1] * multiplier;
  return (input + output) / 1e6 + (usage.server_tool_use?.web_search_requests ?? 0) * 0.01;
}

export const claudeModels: ModelInfo[] = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
];

export const codexModels: ModelInfo[] = [
  { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
];

// Atlas generation runs three branches plus its sections call in parallel.
// Match that fan-out so queued requests do not expire before Codex can start them.
const maxConcurrentCodexCalls = 4;
let activeCodexCalls = 0;
const codexCallQueue: { signal: AbortSignal; resolve: () => void; reject: (error: Error) => void; onAbort: () => void }[] = [];

async function acquireCodexSlot(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) throw new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504);
  if (activeCodexCalls < maxConcurrentCodexCalls) activeCodexCalls++;
  else await new Promise<void>((resolve, reject) => {
    const waiter = {
      signal,
      resolve: () => { signal.removeEventListener('abort', waiter.onAbort); activeCodexCalls++; resolve(); },
      reject,
      onAbort: () => {
        const index = codexCallQueue.indexOf(waiter);
        if (index >= 0) codexCallQueue.splice(index, 1);
        reject(new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504));
      },
    };
    codexCallQueue.push(waiter);
    signal.addEventListener('abort', waiter.onAbort, { once: true });
  });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeCodexCalls--;
    while (codexCallQueue.length) {
      const next = codexCallQueue.shift()!;
      next.signal.removeEventListener('abort', next.onAbort);
      if (next.signal.aborted) {
        next.reject(new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504));
        continue;
      }
      next.resolve();
      break;
    }
  };
}

function system(call: ProviderCall): string | undefined {
  if (!call.schema) return call.system;
  // Providers without native schema enforcement still need the contract in the prompt.
  return `${call.system ?? ''}\n\nRespond with a single JSON value that matches this JSON Schema. No prose, no code fences.\n${JSON.stringify(call.schema)}`.trim();
}

function cliEnvironment(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  // Keep CLI authentication, proxies, and user context, but not explicit SunOS secrets.
  const serverSecrets = new Set([
    'DATABASE_URL', 'MIGRATION_DATABASE_URL', 'SUNOS_DB_APP_PASSWORD',
    'PGPASSWORD', 'PGPASSFILE', 'PGSERVICE', 'PGSERVICEFILE',
    'SUNOS_LAN_TOKEN', 'SUNOS_HEALTH_KEYRING', 'SUNOS_OURA_CLIENT_SECRET',
    'SUNOS_OURA_WEBHOOK_VERIFICATION_TOKEN',
  ]);
  for (const key of Object.keys(env)) if (serverSecrets.has(key.toUpperCase())) delete env[key];
  return env;
}

/** Cleanup errors must not erase a completed response, its usage, or the original call failure. */
async function cleanupCliDirectory(dir: string | undefined) {
  if (!dir) return;
  try { await rm(dir, { recursive: true, force: true }); }
  catch (error) {
    console.warn('模型临时目录未能删除', { directory: dir, code: (error as { code?: string } | null)?.code });
  }
}

function checkCliSignal(signal: AbortSignal) {
  if (signal.aborted) throw new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504);
}

/**
 * Kills the CLI's process group when the call is aborted (deadline or cancel). `giveUp` runs if the child has still not
 * closed a few seconds later: 'close' waits for every holder of its stdout/stderr, and a leftover process holding them
 * kept calls open for 18-58 minutes past their 240 s deadline (sandbox, 2026-11-14). The call must end on time even then.
 */
export const CLI_GIVE_UP_MS = 3000;
function bindCliCancellation(child: ChildProcess, signal: AbortSignal, giveUp?: () => void): () => void {
  let escalation: ReturnType<typeof setTimeout> | undefined;
  let abandon: ReturnType<typeof setTimeout> | undefined;
  const terminate = (kind: NodeJS.Signals) => {
    if (process.platform === 'win32' && child.pid) {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => child.kill(kind));
      killer.unref();
      return;
    }
    if (process.platform !== 'win32' && child.pid) {
      try { process.kill(-child.pid, kind); return; } catch { /* The process group may have exited. */ }
    }
    child.kill(kind);
  };
  const abort = () => {
    terminate('SIGTERM');
    escalation = setTimeout(() => terminate('SIGKILL'), 1000);
    escalation.unref();
    if (giveUp) { abandon = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); giveUp(); }, CLI_GIVE_UP_MS); abandon.unref(); }
  };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  return () => {
    signal.removeEventListener('abort', abort);
    clearTimeout(escalation);
    clearTimeout(abandon);
    if (signal.aborted) terminate('SIGKILL');
  };
}

async function http(url: string, init: RequestInit, signal: AbortSignal): Promise<any> {
  let response: Response;
  let body: string;
  try {
    response = await fetch(url, { ...init, signal });
    body = await response.text();
  } catch (error) {
    if (signal.aborted) throw new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504);
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    throw new AiError('PROVIDER_UNREACHABLE', `无法连接模型服务 ${new URL(url).origin}（${cause ?? (error as Error).message}），请确认服务已启动且地址正确`);
  }
  if (!response.ok) throw new AiError('PROVIDER_ERROR', `模型服务返回 ${response.status}：${body.slice(0, 300)}`);
  try { return JSON.parse(body); } catch { throw new AiError('PROVIDER_INVALID_RESPONSE', '模型服务返回了无法解析的内容'); }
}

async function ollama(call: ProviderCall): Promise<ProviderResponse> {
  const base = (call.provider.base_url || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const sys = call.schema ? call.system : system(call);
  const messages: Record<string, unknown>[] = [...(sys ? [{ role: 'system', content: sys }] : []), ...call.messages];
  if (call.images?.length) messages[messages.length - 1] = { ...messages[messages.length - 1], images: call.images.map((i) => i.base64) };
  const body = await http(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: call.model, messages, stream: false, ...(call.schema ? { format: call.schema } : {}), ...(call.effort ? { think: call.effort === 'low' ? 'low' : call.effort === 'medium' ? 'medium' : 'high' } : {}) }),
  }, call.signal);
  return { text: body.message?.content ?? '', usage: { inputTokens: body.prompt_eval_count ?? 0, outputTokens: body.eval_count ?? 0, costUsd: null, costSource: 'local' },
    ...(body.done_reason === 'length' ? { failure: { code: 'MODEL_INCOMPLETE', message: '模型输出达到长度上限，结果尚未完整生成' } } : {}) };
}

async function openaiCompatible(call: ProviderCall): Promise<ProviderResponse> {
  if (!call.provider.base_url) throw new AiError('PROVIDER_MISCONFIGURED', '该服务缺少 Base URL', 400);
  const base = call.provider.base_url.replace(/\/$/, '');
  const messages: Record<string, unknown>[] = [...(call.system ? [{ role: 'system', content: call.system }] : []), ...call.messages];
  if (call.images?.length) {
    const last = messages[messages.length - 1] as { role: string; content: string };
    messages[messages.length - 1] = { role: last.role, content: [{ type: 'text', text: last.content }, ...call.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.base64}` } }))] };
  }
  const body = await http(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(call.provider.api_key ? { authorization: `Bearer ${call.provider.api_key}` } : {}) },
    body: JSON.stringify({
      model: call.model,
      messages,
      max_tokens: call.maxTokens,
      ...(call.effort ? { reasoning_effort: call.effort === 'xhigh' || call.effort === 'max' || call.effort === 'ultra' ? 'high' : call.effort } : {}),
      ...(call.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'result', schema: call.schema, strict: false } } } : {}),
    }),
  }, call.signal);
  const choice = body.choices?.[0];
  const failure = choice?.message?.refusal || choice?.finish_reason === 'content_filter'
    ? { code: 'MODEL_REFUSED', message: '模型服务拒绝了本次请求，未生成可用结果' }
    : choice?.finish_reason === 'length'
      ? { code: 'MODEL_INCOMPLETE', message: '模型输出达到长度上限，结果尚未完整生成' }
      : !choice ? { code: 'PROVIDER_INVALID_RESPONSE', message: '模型服务没有返回结果' } : undefined;
  return {
    text: body.choices?.[0]?.message?.content ?? '',
    usage: {
      inputTokens: body.usage?.prompt_tokens ?? 0,
      outputTokens: body.usage?.completion_tokens ?? 0,
      costUsd: typeof body.usage?.cost_usd === 'number' && Number.isFinite(body.usage.cost_usd) ? body.usage.cost_usd : null,
      costSource: typeof body.usage?.cost_usd === 'number' && Number.isFinite(body.usage.cost_usd) ? 'provider_reported' : call.provider.location === 'local' ? 'local' : 'unknown',
    },
    ...(failure ? { failure } : {}),
  };
}

async function anthropic(call: ProviderCall): Promise<ProviderResponse> {
  if (!call.provider.api_key) throw new AiError('PROVIDER_MISCONFIGURED', 'Anthropic 服务缺少 API Key', 400);
  const effort = call.effort;
  if (effort === 'ultra') throw new AiError('EFFORT_UNSUPPORTED', 'Anthropic API 不支持 ultra 推理强度', 400);
  const client = new Anthropic({ apiKey: call.provider.api_key, ...(call.provider.base_url ? { baseURL: call.provider.base_url } : {}) });
  try {
    const tools = call.web
      ? [{ type: (call.model.includes('haiku') ? 'web_search_20250305' : 'web_search_20260209') as 'web_search_20250305', name: 'web_search' as const, max_uses: call.web.maxTurns }]
      : undefined;
    const messages: Anthropic.MessageParam[] = [...call.messages];
    if (call.images?.length) {
      const last = call.messages[call.messages.length - 1];
      messages[messages.length - 1] = { role: 'user', content: [
        ...call.images.map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mime as 'image/jpeg', data: i.base64 } })),
        { type: 'text' as const, text: last.content },
      ] };
    }
    let response!: Anthropic.Message;
    let accumulatedText = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let searches = 0;
    let costUsd: number | null = 0;
    // Server-side search can pause a long turn; resume it with the partial content.
    while (true) {
      response = await client.messages.create({
        model: call.model,
        max_tokens: call.maxTokens,
        ...(call.system ? { system: call.system } : {}),
        messages,
        ...(tools ? { tools } : {}),
        output_config: {
          ...(effort ? { effort } : {}),
          ...(call.schema ? { format: { type: 'json_schema' as const, schema: call.schema } } : {}),
        },
      }, { signal: call.signal });
      inputTokens += response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0);
      outputTokens += response.usage.output_tokens;
      searches += response.usage.server_tool_use?.web_search_requests ?? 0;
      const requestCost = anthropicRequestCost(call.model, response.usage);
      costUsd = costUsd === null || requestCost === null ? null : costUsd + requestCost;
      accumulatedText += response.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
      if (response.stop_reason !== 'pause_turn') break;
      messages.push({ role: 'assistant', content: response.content });
    }
    const text = accumulatedText;
    const failure = response.stop_reason === 'refusal'
      ? { code: 'MODEL_REFUSED', message: '模型拒绝了该请求' }
      : response.stop_reason !== 'end_turn' && response.stop_reason !== 'stop_sequence'
        ? { code: 'MODEL_INCOMPLETE', message: `模型尚未完成本次生成（${response.stop_reason ?? 'unknown'}）` } : undefined;
    return { text, usage: { inputTokens, outputTokens, costUsd, costSource: costUsd == null ? 'unknown' : 'public_list_estimate' }, searches, ...(failure ? { failure } : {}) };
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (error instanceof Anthropic.AuthenticationError) throw new AiError('PROVIDER_AUTH', 'Anthropic API Key 无效', 400);
    if (error instanceof Anthropic.RateLimitError) throw new AiError('PROVIDER_RATE_LIMIT', 'Anthropic 请求被限流，请稍后再试', 429);
    if (error instanceof Anthropic.APIError) throw new AiError('PROVIDER_ERROR', `Anthropic 返回错误 ${error.status}：${error.message}`);
    if (call.signal.aborted) throw new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504);
    throw new AiError('PROVIDER_UNREACHABLE', `无法连接 Anthropic：${(error as Error).message}`);
  }
}

/** Runs the local Claude Code CLI in print mode with every tool disabled. */
async function claudeCli(call: ProviderCall, retriedTurns = false): Promise<ProviderResponse> {
  checkCliSignal(call.signal);
  if (call.effort === 'ultra') throw new AiError('EFFORT_UNSUPPORTED', 'Claude Code CLI 不支持 ultra 推理强度，请选择该服务支持的强度', 400);
  const dir = await mkdtemp(join(tmpdir(), 'sunos-claude-'));
  try {
    const imagePaths: string[] = [];
    for (const [i, image] of (call.images ?? []).entries()) {
      const path = join(dir, `photo-${i + 1}.${image.mime.includes('png') ? 'png' : image.mime.includes('webp') ? 'webp' : 'jpg'}`);
      await writeFile(path, Buffer.from(image.base64, 'base64'));
      imagePaths.push(path);
    }
    // Photos are read with the Read tool from this private temp directory.
    const tools = [...(call.web ? ['WebSearch', 'WebFetch'] : []), ...(imagePaths.length ? ['Read'] : [])].join(',');
    const args = ['-p', '--model', call.model, '--output-format', 'json', '--tools', tools, '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config'];
    // With --json-schema the final structured answer is itself a tool call and uses a turn. A call that spends every
    // turn searching then ends on a tool call with no answer (exit 1, stop_reason tool_use); one map branch in S47
    // failed this way after 6 of 6 turns. The answer gets its own turn on top of the search budget.
    if (tools) args.push('--allowedTools', tools, '--max-turns', String((call.web?.maxTurns ?? 4) + (call.schema ? 1 : 0)));
    if (call.effort) args.push('--effort', call.effort);
    if (call.system) args.push('--system-prompt', call.system);
    if (call.schema) args.push('--json-schema', JSON.stringify(call.schema));
    const text = call.messages.length === 1
      ? call.messages[0].content
      : call.messages.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n\n');
    const prompt = imagePaths.length ? `${text}\n\n请先用 Read 工具查看这些图片：\n${imagePaths.join('\n')}` : text;
    const stdout = await new Promise<string>((resolve, reject) => {
      checkCliSignal(call.signal);
      const child = spawn(call.provider.base_url || process.env.SUNOS_CLAUDE_EXECUTABLE || 'claude', args, { cwd: dir, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], env: cliEnvironment({ CLAUDE_CODE_ENTRYPOINT: 'sunos' }) });
      let out = '';
      let err = '';
      const disposeCancellation = bindCliCancellation(child, call.signal, () => { disposeCancellation(); reject(new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504)); });
      child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
      child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString('utf8'); });
      child.on('error', () => { disposeCancellation(); reject(new AiError('CLAUDE_CLI_UNAVAILABLE', '未找到 claude 命令，请先安装 Claude Code CLI', 400)); });
      child.on('close', (code) => {
        disposeCancellation();
        if (call.signal.aborted) return reject(new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504));
        // Running out of turns exits with 1 but still prints the JSON result; it is handled below, not as a crash.
        if (code !== 0 && !/"subtype"\s*:\s*"error_max_turns"/.test(out)) return reject(new AiError('CLAUDE_CLI_FAILED', `claude 退出码 ${code}：${(err || out).slice(0, 300)}`));
        resolve(out);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
    });
    let result: any;
    try { result = JSON.parse(stdout.trim().split('\n').at(-1) ?? ''); } catch { throw new AiError('PROVIDER_INVALID_RESPONSE', 'claude CLI 输出无法解析'); }
    // How many turns a search takes varies (3-5 for one search in a test), so a call can use up its budget before it
    // writes the answer. One retry with twice the budget, same model; a second shortfall is reported as an error.
    if (result.is_error && result.subtype === 'error_max_turns' && call.web && !retriedTurns) {
      return claudeCli({ ...call, web: { maxTurns: call.web.maxTurns * 2 } }, true);
    }
    if (result.is_error && result.subtype === 'error_max_turns') throw new AiError('MODEL_INCOMPLETE', '模型用完了搜索轮数还没有给出结果，请调高研究深度或缩小问题');
    if (result.is_error) throw new AiError('CLAUDE_CLI_FAILED', String(result.result ?? result.subtype ?? 'claude CLI 返回错误').slice(0, 300));
    const usage = result.usage ?? {};
    return {
      text: typeof result.result === 'string' ? result.result : '',
      json: result.structured_output,
      usage: {
        inputTokens: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
        outputTokens: usage.output_tokens ?? 0,
        costUsd: typeof result.total_cost_usd === 'number' && Number.isFinite(result.total_cost_usd) ? result.total_cost_usd : null,
        costSource: typeof result.total_cost_usd === 'number' && Number.isFinite(result.total_cost_usd) ? 'provider_reported' : 'unknown',
      },
      searches: (usage.server_tool_use?.web_search_requests ?? 0) + (usage.server_tool_use?.web_fetch_requests ?? 0),
    };
  } finally {
    await cleanupCliDirectory(dir);
  }
}

/** Runs the signed-in Codex CLI with an isolated, read-only working directory. */
async function codexCli(call: ProviderCall): Promise<ProviderResponse> {
  const releaseSlot = await acquireCodexSlot(call.signal);
  let dir: string | undefined;
  try {
    checkCliSignal(call.signal);
    dir = await mkdtemp(join(tmpdir(), 'sunos-codex-'));
    const outputPath = join(dir, 'response.json');
    const schemaPath = call.schema ? join(dir, 'output-schema.json') : undefined;
    if (call.schema && schemaPath) await writeFile(schemaPath, JSON.stringify(call.schema), { mode: 0o600 });
    const args = [
      'exec', '--ephemeral', '--json', '--color', 'never', '--skip-git-repo-check',
      '--sandbox', 'read-only', '--model', call.model,
      '-c', `model_reasoning_effort=${JSON.stringify(call.effort ?? 'low')}`,
      '-C', dir, '-o', outputPath,
    ];
    if (schemaPath) args.push('--output-schema', schemaPath);
    args.push('-c', `web_search=${JSON.stringify(call.web ? 'live' : 'disabled')}`);
    for (const [index, image] of (call.images ?? []).entries()) {
      const path = join(dir, `image-${index + 1}.${image.mime.includes('png') ? 'png' : image.mime.includes('webp') ? 'webp' : 'jpg'}`);
      await writeFile(path, Buffer.from(image.base64, 'base64'));
      args.push('--image', path);
    }
    const baseInstructions = system(call);
    const instructions = call.web
      ? `${baseInstructions ?? ''}\n\nYou must use live web search for this request. Base factual claims on the pages you retrieve, and include clickable source URLs in the final structured response.`.trim()
      : baseInstructions;
    const transcript = [
      ...(instructions ? [`System instructions:\n${instructions}`] : []),
      ...call.messages.map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}:\n${message.content}`),
    ].join('\n\n');
    const result = await new Promise<{ text: string; usage: Partial<Usage> }>((resolve, reject) => {
      checkCliSignal(call.signal);
      const child = spawn(call.provider.base_url || process.env.SUNOS_CODEX_EXECUTABLE || 'codex', args, {
        cwd: dir,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
        env: cliEnvironment({ CODEX_CLI_SESSION_NAME: 'sunos' }),
      });
      let stdout = '';
      let stderr = '';
      let finalText = '';
      let usage: Partial<Usage> = {};
      let outputOverflow = false;
      const disposeCancellation = bindCliCancellation(child, call.signal, () => { disposeCancellation(); reject(new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504)); });
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        if (stdout.length > 8_000_000) { outputOverflow = true; child.kill('SIGTERM'); }
        const lines = stdout.split('\n');
        stdout = lines.pop() ?? '';
        for (const line of lines) {
          try {
            const event = JSON.parse(line);
            if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') finalText = event.item.text;
            if (event.type === 'turn.completed' && event.usage) {
              usage = {
                inputTokens: Number(event.usage.input_tokens ?? 0) + Number(event.usage.cached_input_tokens ?? 0),
                outputTokens: Number(event.usage.output_tokens ?? 0),
                costUsd: null,
                costSource: 'unknown',
              };
            }
            if (event.type === 'error') stderr += `${String(event.message ?? event.error ?? 'Codex CLI returned an error')}\n`;
          } catch { /* Ignore non-JSON progress lines; the final message is taken from JSONL or -o. */ }
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
        if (stderr.length > 16_000) stderr = stderr.slice(-16_000);
      });
      child.on('error', (error: NodeJS.ErrnoException) => { disposeCancellation(); reject(new AiError(
        error.code === 'ENOENT' ? 'CODEX_CLI_UNAVAILABLE' : 'CODEX_CLI_SPAWN_FAILED',
        error.code === 'ENOENT' ? '未找到 Codex CLI。请安装并登录 Codex CLI，或在模型服务设置中填写可执行文件路径。' : `Codex CLI 启动失败（${error.code ?? '未知错误'}）：${error.message}`,
        400,
      )); });
      child.on('close', async (code) => {
        disposeCancellation();
        if (call.signal.aborted) return reject(new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504));
        if (outputOverflow) return reject(new AiError('CODEX_CLI_OUTPUT_TOO_LARGE', 'Codex CLI 输出超过限制', 502));
        try {
          const saved = await readFile(outputPath, 'utf8').catch(() => '');
          if (saved.trim()) finalText = saved.trim();
        } catch { /* Fall back to the JSONL agent_message. */ }
        if (code !== 0) {
          const detail = stderr.trim().slice(-500);
          const authError = /login|authenticat|not logged in|unauthorized/i.test(detail);
          return reject(new AiError(authError ? 'CODEX_CLI_AUTH' : 'CODEX_CLI_FAILED', authError ? 'Codex CLI 尚未登录，请先在本机运行 codex login。' : `Codex CLI 退出码 ${code}：${detail || '没有返回错误详情'}`, 502));
        }
        if (!finalText) return reject(new AiError('PROVIDER_INVALID_RESPONSE', 'Codex CLI 没有返回最终文本'));
        resolve({ text: finalText, usage });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(transcript);
    });
    // Parsing and schema checks happen after usage is captured by AiService.
    return result;
  } finally {
    try { await cleanupCliDirectory(dir); }
    finally { releaseSlot(); }
  }
}

export function invokeProvider(call: ProviderCall): Promise<ProviderResponse> {
  switch (call.provider.kind) {
    case 'ollama': return ollama(call);
    case 'openai_compatible': return openaiCompatible(call);
    case 'anthropic': return anthropic(call);
    case 'claude_cli': return claudeCli(call);
    case 'codex_cli': return codexCli(call);
  }
}

/** Lists models a provider currently serves. Falls back to the configured list. */
export async function discoverModels(provider: ProviderRecord): Promise<ModelInfo[]> {
  const signal = AbortSignal.timeout(4000);
  try {
    if (provider.kind === 'ollama') {
      const base = (provider.base_url || 'http://127.0.0.1:11434').replace(/\/$/, '');
      const body = await http(`${base}/api/tags`, {}, signal);
      return (body.models ?? []).map((m: any) => ({ id: m.name, label: m.name }));
    }
    if (provider.kind === 'openai_compatible' && provider.base_url) {
      const body = await http(`${provider.base_url.replace(/\/$/, '')}/models`, { headers: provider.api_key ? { authorization: `Bearer ${provider.api_key}` } : {} }, signal);
      return (body.data ?? []).map((m: any) => ({ id: m.id, label: m.id }));
    }
  } catch {
    return provider.models;
  }
  return provider.models.length ? provider.models : provider.kind === 'anthropic' || provider.kind === 'claude_cli' ? claudeModels : provider.kind === 'codex_cli' ? codexModels : [];
}
