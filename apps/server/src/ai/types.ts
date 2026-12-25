export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export const efforts: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

export type ProviderKind = 'ollama' | 'openai_compatible' | 'anthropic' | 'claude_cli' | 'codex_cli';

export interface ModelInfo { id: string; label?: string }

export interface ProviderRecord {
  id: string;
  kind: ProviderKind;
  name: string;
  location: 'local' | 'remote';
  base_url: string | null;
  api_key: string | null;
  models: ModelInfo[];
  enabled: boolean;
}

/** A concrete model choice. Every AI call names one; there is no implicit fallback. */
export interface ModelRef { providerId: string; model: string; effort?: Effort | null }

export interface ChatMessage { role: 'user' | 'assistant'; content: string }

export interface AiImage { mime: string; base64: string }

export interface GenerateRequest {
  feature: string;
  model?: ModelRef | null;
  system?: string;
  prompt?: string;
  messages?: ChatMessage[];
  /** JSON schema for structured output. The result's `json` is populated when set. */
  schema?: Record<string, unknown>;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Override the per-call deadline for longer internal research steps. */
  timeoutMs?: number;
  /** Lets supported providers search and read the web. */
  web?: { maxTurns: number };
  /** Photos attached to the (last) user message. */
  images?: AiImage[];
  /** Thinking lens context; 'none' opts out. Defaults by feature. */
  lens?: string;
  /** Append the shared writing rules to the system prompt (default true). */
  writing?: boolean;
}

export type CostSource = 'provider_reported' | 'public_list_estimate' | 'local' | 'unknown' | 'mixed';
export interface Usage { inputTokens: number; outputTokens: number; costUsd: number | null; costSource?: CostSource }

/** Add one call's usage to an aggregate, preserving empty aggregates and cost provenance. */
export function addUsage(total: Usage, call?: Usage): Usage {
  if (!call) return total;
  const nextSource = call.costSource ?? 'unknown';
  const costSource = total.costSource == null ? nextSource
    : total.costSource === nextSource ? total.costSource : 'mixed';
  return {
    inputTokens: total.inputTokens + call.inputTokens,
    outputTokens: total.outputTokens + call.outputTokens,
    costUsd: total.costUsd == null || call.costUsd == null || nextSource === 'unknown' ? null : total.costUsd + call.costUsd,
    costSource,
  };
}

export interface GenerateResult {
  text: string;
  json: unknown;
  usage: Usage;
  model: ModelRef;
  durationMs: number;
}

export interface ProviderCall {
  provider: ProviderRecord;
  model: string;
  effort: Effort | null;
  system?: string;
  messages: ChatMessage[];
  schema?: Record<string, unknown>;
  maxTokens: number;
  signal: AbortSignal;
  web?: { maxTurns: number };
  images?: AiImage[];
}

export interface ProviderResponse {
  text: string; json?: unknown; usage: Partial<Usage>; searches?: number;
  failure?: { code: string; message: string };
}

export class AiError extends Error {
  constructor(public code: string, message: string, public status = 502, public partialText?: string) { super(message); }
}
