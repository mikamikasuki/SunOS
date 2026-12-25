import { Ajv } from 'ajv';
import { repairLeakedFields } from './leaks.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { one, rows, type Db } from '../db.js';
import { featureContext, sunxuePrompt, type LensContext } from '../thinking/sunxue.js';
import { sixLawsRules } from '../thinking/six-laws.js';
import { invokeProvider } from './providers.js';
import { AiError, type GenerateRequest, type GenerateResult, type ModelRef, type ProviderRecord, type Usage } from './types.js';

export * from './types.js';
import { writingExempt, writingRules } from '../writing/rules.js';
import { executionSignals } from '../execution.js';
import { modelRef } from '../http.js';

export interface ModelSettings { default: ModelRef | null; features: Record<string, ModelRef | null> }

async function validateOutput(schema: Record<string, unknown>, value: unknown) {
  const outputSchemas = new Ajv({ strict: false, allErrors: true, validateFormats: false });
  let validate;
  try { validate = outputSchemas.compile(schema); }
  catch { throw new AiError('MODEL_INVALID_SCHEMA', '结构化结果的 JSON Schema 无效，请检查结果字段设置', 400); }
  try {
    const result = validate(value);
    const errors = validate.errors;
    if (result === false) {
      const detail = (errors ?? []).slice(0, 3).map((error) => `${error.instancePath || '/'} ${error.message ?? ''}`).join('；');
      throw new AiError('MODEL_INVALID_JSON', `模型结果的字段或类型不符合要求：${detail}`);
    }
    await result;
  } catch (error) {
    if (error instanceof AiError) throw error;
    throw new AiError('MODEL_INVALID_JSON', '模型结果的字段或类型不符合要求');
  }
}

export async function getModelSettings(db: Db): Promise<ModelSettings> {
  const row = await one<{ value: ModelSettings | null }>(db, "SELECT value FROM settings WHERE key='models'");
  return { default: row?.value?.default ?? null, features: row?.value?.features ?? {} };
}

export interface ThinkingSettings { mode: 'sunxue' | 'neutral' }

export async function getThinking(db: Db): Promise<ThinkingSettings> {
  const row = await one<{ value: ThinkingSettings }>(db, "SELECT value FROM settings WHERE key='thinking'");
  return { mode: row?.value.mode === 'neutral' ? 'neutral' : 'sunxue' };
}

export async function listProviders(db: Db): Promise<ProviderRecord[]> {
  return rows<ProviderRecord>(db, 'SELECT * FROM providers ORDER BY created_at');
}

/** Extracts the first JSON value from model text, tolerating code fences and leading prose. */
export function parseJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(trimmed); } catch {}
  const start = trimmed.search(/[[{]/);
  if (start < 0) throw new AiError('MODEL_INVALID_JSON', '模型没有返回 JSON');
  const open = trimmed[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) {
      try { return JSON.parse(trimmed.slice(start, i + 1)); } catch { break; }
    }
  }
  throw new AiError('MODEL_INVALID_JSON', '模型返回的 JSON 无法解析');
}

export class AiService {
  private active = new Set<AbortController>();
  private closing = false;
  private pendingRecords = new Map<string, unknown[]>();
  private memoryOnlyRecords = new Set<string>();
  private writingRecords = new Set<string>();
  private recordFlush: Promise<void> | null = null;
  private accountingError: string | null = null;
  constructor(private db: Db) {}

  accounting() { return { pending: this.pendingRecords.size, warning: this.accountingError }; }
  pendingUsageRecords() {
    const keys = ['id', 'feature', 'provider_id', 'model', 'effort', 'input_tokens', 'output_tokens', 'cost_usd', 'cost_source', 'duration_ms', 'ok', 'error', 'created_at'];
    return [...this.pendingRecords.values()].map((values) => Object.fromEntries(keys.map((key, index) => [key, values[index]])));
  }
  private recordDirectory() {
    const identity = createHash('sha256').update(JSON.stringify(this.db.options.connectionString ?? { host: this.db.options.host, database: this.db.options.database, user: this.db.options.user, port: this.db.options.port })).digest('hex');
    return join(resolve(process.env.OBJECT_STORE_DIR || '.local/assets'), '..', 'ai-call-outbox', identity);
  }
  private insertRecord(values: unknown[]) {
    return this.db.query('INSERT INTO ai_calls(id,feature,provider_id,model,effort,input_tokens,output_tokens,cost_usd,cost_source,duration_ms,ok,error,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(id) DO NOTHING', values);
  }
  async flushRecords(): Promise<void> {
    if (this.recordFlush) return this.recordFlush;
    const flush = async () => {
      this.accountingError = null;
      const directory = this.recordDirectory();
      try {
        const files = await readdir(directory).catch((error) => { if (error.code === 'ENOENT') return []; throw error; });
        for (const name of files) {
          if (!/^[a-f0-9-]{36}\.(json|tmp)$/.test(name)) continue;
          const id = name.replace(/\.(json|tmp)$/, '');
          if (this.writingRecords.has(id)) continue;
          try {
            const values: unknown = JSON.parse(await readFile(join(directory, name), 'utf8'));
            if (!Array.isArray(values) || ![12, 13].includes(values.length) || values[0] !== id) throw new Error('Invalid accounting receipt');
            const normalized = values.length === 12 ? [...values.slice(0, 8), null, ...values.slice(8)] : values;
            this.pendingRecords.set(String(normalized[0]), normalized);
            this.memoryOnlyRecords.delete(id);
          } catch { this.accountingError = '部分用量回执暂时无法读取，原文件仍保留'; }
        }
        for (const [id, values] of this.pendingRecords) {
          if (this.writingRecords.has(id)) continue;
          try {
            await this.insertRecord(values);
            await rm(join(directory, `${id}.json`), { force: true });
            await rm(join(directory, `${id}.tmp`), { force: true });
            this.pendingRecords.delete(id);
            this.memoryOnlyRecords.delete(id);
          } catch {
            this.accountingError = [...this.pendingRecords.keys()].some((pendingId) => this.memoryOnlyRecords.has(pendingId))
              ? '部分模型用量仅保存在当前进程内存中；重启或进程退出会丢失。请恢复数据库或本机存储后重试'
              : '部分模型用量尚未入账，已保留回执，恢复数据库后会自动重试';
            break;
          }
        }
      } catch { this.accountingError = '用量回执暂时无法读取，内存记录仍保留'; }
    };
    this.recordFlush = flush();
    try { await this.recordFlush; } finally { this.recordFlush = null; }
  }

  shutdown() {
    this.closing = true;
    for (const controller of this.active) controller.abort();
  }

  async resolve(feature: string, explicit?: ModelRef | null): Promise<{ ref: ModelRef; provider: ProviderRecord }> {
    const settings = await getModelSettings(this.db);
    const path = feature.split('.');
    let inherited: ModelRef | null | undefined;
    while (path.length && inherited == null) {
      const key = path.join('.');
      inherited = Object.hasOwn(settings.features, key) ? settings.features[key] : undefined;
      path.pop();
    }
    const ref = explicit ?? inherited ?? settings.default;
    if (ref == null) throw new AiError('MODEL_NOT_SELECTED', '尚未选择模型。请在「设置 → 模型」里选择默认模型。', 400);
    if (!modelRef.safeParse(ref).success || !ref.providerId.trim() || !ref.model.trim()) throw new AiError('MODEL_REFERENCE_INVALID', '模型配置不完整或推理强度无效，请重新选择模型；没有改用其他模型', 400);
    const provider = await one<ProviderRecord>(this.db, 'SELECT * FROM providers WHERE id=$1', [ref.providerId]);
    if (!provider) throw new AiError('PROVIDER_NOT_FOUND', `模型服务「${ref.providerId}」不存在`, 400);
    if (!provider.enabled) throw new AiError('PROVIDER_DISABLED', `模型服务「${provider.name}」已停用`, 400);
    return { ref, provider };
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    if (this.closing) throw new AiError('SERVICE_SHUTDOWN', '服务正在关闭，本次调用已取消', 503);
    const { ref, provider } = await this.resolve(request.feature, request.model);
    const messages = request.messages ?? [{ role: 'user' as const, content: request.prompt ?? '' }];
    // The thinking lens is applied centrally so every AI feature reasons the same way.
    const context = request.lens === 'none' ? null : (request.lens as LensContext | undefined) ?? featureContext[request.feature] ?? null;
    // The six rules (六律) are the user's hard rules, so they apply in neutral mode too; only the 孙学 principles are optional.
    const lensed = !context ? request.system
      : (await getThinking(this.db)).mode === 'sunxue' ? `${request.system ?? ''}\n\n${sunxuePrompt(context)}`.trim()
        : `${request.system ?? ''}\n\n${sixLawsRules()}`.trim();
    // Writing rules apply to every prose-producing call (docs/writing-style.md).
    const system = writingExempt.has(request.feature) || request.writing === false ? lensed : `${lensed ?? ''}\n\n${writingRules}`.trim();
    const started = Date.now();
    if (this.closing) throw new AiError('SERVICE_SHUTDOWN', '服务正在关闭，本次调用已取消', 503);
    const controller = new AbortController();
    this.active.add(controller);
    let usage: Usage | null = null;
    try {
      const timeout = request.timeoutMs ?? Number(process.env.SUNOS_MODEL_TIMEOUT_MS ?? 240_000);
      if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647) throw new AiError('MODEL_TIMEOUT_CONFIG', '模型超时配置无效，请检查 SUNOS_MODEL_TIMEOUT_MS 或本次调用的 timeoutMs', 400);
      const signal = AbortSignal.any([controller.signal, ...[request.signal, executionSignals.getStore()].filter((value): value is AbortSignal => value !== undefined), AbortSignal.timeout(timeout)]);
      if (request.web && provider.kind !== 'claude_cli' && provider.kind !== 'anthropic' && provider.kind !== 'codex_cli') {
        throw new AiError('WEB_UNSUPPORTED', `「${provider.name}」不能联网搜索。请为这一步选择 Codex CLI、Claude Code CLI 或 Anthropic API。`, 400);
      }
      const response = await invokeProvider({ provider, model: ref.model, effort: ref.effort ?? null, system, messages, schema: request.schema, maxTokens: request.maxTokens ?? 8000, signal, web: request.web, images: request.images });
      usage = { inputTokens: response.usage.inputTokens ?? 0, outputTokens: response.usage.outputTokens ?? 0, costUsd: response.usage.costUsd ?? null, costSource: response.usage.costSource ?? (response.usage.costUsd == null ? 'unknown' : 'provider_reported') };
      if (signal.aborted) throw new AiError('MODEL_TIMEOUT', '模型请求超时或已取消', 504);
      if (response.failure) throw new AiError(
        response.failure.code,
        response.failure.message,
        502,
        response.failure.code === 'MODEL_INCOMPLETE' ? response.text : undefined,
      );
      const json = request.schema ? repairLeakedFields(response.json ?? parseJson(response.text), request.schema) : null;
      if (request.schema) await validateOutput(request.schema, json);
      const durationMs = Date.now() - started;
      await this.record(request.feature, ref, usage, durationMs, true, null);
      return { text: response.text || (json ? JSON.stringify(json) : ''), json, usage, model: ref, durationMs };
    } catch (error) {
      await this.record(request.feature, ref, usage, Date.now() - started, false, error instanceof Error ? error.message : error == null ? '模型调用失败，未返回错误详情' : String(error));
      throw error;
    } finally {
      this.active.delete(controller);
    }
  }

  private async record(feature: string, ref: ModelRef, usage: Usage | null, durationMs: number, ok: boolean, error: string | null) {
    void this.flushRecords();
    const id = randomUUID();
    const values = [id, feature, ref.providerId, ref.model, ref.effort ?? null, usage?.inputTokens ?? null, usage?.outputTokens ?? null, usage?.costUsd ?? null, usage?.costSource ?? 'unknown', durationMs, ok, error?.slice(0, 500) ?? null, new Date().toISOString()];
    try { await this.insertRecord(values); }
    catch {
      this.pendingRecords.set(id, values);
      const directory = this.recordDirectory();
      this.writingRecords.add(id);
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const temporary = join(directory, `${id}.tmp`);
        const file = await open(temporary, 'wx', 0o600);
        try { await file.writeFile(JSON.stringify(values)); await file.sync(); } finally { await file.close(); }
        await rename(temporary, join(directory, `${id}.json`));
        this.accountingError = '模型结果已保留，用量回执等待入账';
      } catch {
        this.memoryOnlyRecords.add(id);
        this.accountingError = '模型结果已保留，但用量仅保存在当前进程内存中；重启或进程退出会丢失。请恢复数据库或本机存储';
      }
      finally { this.writingRecords.delete(id); }
    }
  }
}
