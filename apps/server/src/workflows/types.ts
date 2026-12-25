import type { ModelRef, Usage } from '../ai/index.js';

export interface WfNode {
  id: string;
  type: string;
  name: string;
  position: { x: number; y: number };
  config: Record<string, any>;
  retries?: number;
  onError?: 'stop' | 'continue';
}

export interface WfEdge { id: string; source: string; target: string; sourceHandle?: string | null }

export interface WfGraph { nodes: WfNode[]; edges: WfEdge[] }

export interface WfTrigger { type: 'manual' | 'schedule'; cron?: string; timezone?: string }

export interface WfInput { key: string; label: string; type: 'text' | 'textarea' | 'url' | 'number' | 'map'; default?: string; required?: boolean }

export interface FieldSpec {
  key: string;
  label: string;
  /**
   * template: text with data pills; fields: structured-output field builder;
   * node: a node of the chosen map (or the scout's map); map: a map picker.
   */
  type: 'text' | 'textarea' | 'template' | 'select' | 'number' | 'model' | 'json' | 'map' | 'node' | 'code' | 'boolean' | 'keyvalue' | 'fields';
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  default?: unknown;
  required?: boolean;
  showIf?: { key: string; equals: unknown };
  /** Shown only after the user opens "更多设置". */
  advanced?: boolean;
}

/** A value a step produces, as people see it in the data picker. */
export interface OutputSpec { key: string; label: string; kind: 'text' | 'list' | 'number' | 'object' | 'boolean' }

/** A field of a structured AI result, built in the editor instead of hand-written JSON Schema. */
export interface OutputField { name: string; label?: string; type: 'text' | 'number' | 'boolean' | 'list' | 'objects'; description?: string; itemFields?: { name: string; type: 'text' | 'number' }[] }

export interface WorkflowContext {
  id: string;
  name: string;
  role: 'automation' | 'scout';
  mapId: string | null;
  scout: { mission?: string; focusNodeId?: string | null; [k: string]: unknown };
}

export interface NodeContext {
  /** Template scope: input, trigger, and each finished node's output keyed by node id. */
  scope: Record<string, any>;
  node: WfNode;
  signal: AbortSignal;
  runId: string | null;
  workflowId: string;
  workflow: WorkflowContext;
  defaultModel: ModelRef | null;
}

export interface NodeResult { output: any; usage?: Usage; branch?: 'true' | 'false'; model?: ModelRef }

export interface NodeType {
  type: string;
  label: string;
  description: string;
  category: 'trigger' | 'ai' | 'data' | 'logic' | 'action';
  icon: string;
  fields: FieldSpec[];
  outputs: OutputSpec[];
  /** Model must support web research (Claude CLI / Anthropic). */
  needsWeb?: boolean;
  branches?: ('true' | 'false')[];
  run: (ctx: NodeContext) => Promise<NodeResult>;
}
