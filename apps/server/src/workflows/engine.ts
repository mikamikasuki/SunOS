import { Cron } from 'croner';
import { addUsage, getModelSettings, type AiService, type ModelRef, type Usage } from '../ai/index.js';
import { one, rows, tx, type Db } from '../db.js';
import { HttpError, modelRef, notFound } from '../http.js';
import { createNodeTypes, outputSchema, parseQuestions, waitingTypes, type WaitQuestion } from './nodes.js';
import { referencePaths, references, render } from './template.js';
import type { NodeResult, NodeType, WfGraph, WfInput, WfNode, WfTrigger, WorkflowContext } from './types.js';

export function workflowContext(w: Pick<WorkflowRow, 'id' | 'name' | 'role' | 'map_id' | 'scout' | 'template_id'>): WorkflowContext {
  const scout = w.scout ?? {};
  const templateId = scout.templateId || w.template_id?.replace(/^scout:/, '');
  return { id: w.id, name: w.name, role: w.role ?? 'automation', mapId: w.map_id ?? null, scout: { ...scout, ...(templateId ? { templateId } : {}) } };
}

export interface WorkflowRow {
  id: string; name: string; description: string; icon: string; graph: WfGraph; trigger: WfTrigger; inputs: WfInput[];
  enabled: boolean; template_id: string | null; map_id: string | null; role: 'automation' | 'scout'; scout: Record<string, any>; last_run_at: string | null; next_run_at: string | null; created_at: string; updated_at: string;
}


export function workflowInput(fields: WfInput[], provided?: Record<string, unknown>) {
  if (provided !== undefined && (!provided || typeof provided !== 'object' || Array.isArray(provided))) throw new HttpError(400, 'INPUT_OBJECT', '流程输入必须是对象');
  // Undeclared keys pass through so API callers can feed {{input.*}} directly.
  const input: Record<string, unknown> = { ...(provided ?? {}) };
  const inputKeys = new Set<string>();
  for (const field of fields) {
    if (inputKeys.has(field.key)) throw new HttpError(400, 'INPUT_DUPLICATE', `输入引用名「${field.key}」重复，请先修改流程输入`);
    inputKeys.add(field.key);
    const value = provided?.[field.key] ?? field.default ?? '';
    if (field.required && (value === '' || value === undefined || (typeof value === 'string' && !value.trim()))) throw new HttpError(400, 'INPUT_REQUIRED', `请填写「${field.label}」`);
    if (field.type === 'number') {
      if (value !== '') {
        const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
        if (!Number.isFinite(number)) throw new HttpError(400, 'INPUT_NUMBER', `「${field.label}」需要填写有效数字`);
        input[field.key] = number;
      } else input[field.key] = value;
    } else {
      if (typeof value !== 'string') throw new HttpError(400, 'INPUT_TYPE', `「${field.label}」需要填写文字`);
      input[field.key] = value;
    }
  }
  return input;
}

export function checkWorkflowBudget(body: unknown) {
  if (!body || typeof body !== 'object' || !Object.hasOwn(body, 'budget')) return;
  const budget = (body as Record<string, unknown>).budget;
  if (budget !== undefined && budget !== null && (typeof budget !== 'object' || Array.isArray(budget) || Object.keys(budget).length)) throw new HttpError(400, 'WORKFLOW_BUDGET_UNSUPPORTED', '当前流程引擎尚不支持执行预算约束，没有启动或保存本次请求；如希望不限制运行，请移除budget后重新提交');
}

export interface ValidationIssue { nodeId?: string; message: string }

export class WorkflowEngine {
  readonly types: Map<string, NodeType>;
  private running = new Map<string, AbortController>();
  private executions = new Map<string, Promise<void>>();
  private pendingFailures = new Map<string, { status: 'failed' | 'cancelled'; error: string; usage: Usage; finishedAt: string }>();
  private closing = false;
  private jobs = new Map<string, Cron>();
  private scheduling = new Map<string, Promise<void>>();
  private removing = new Set<string>();
  private schedulerEpoch = 0;
  private scheduleRecoveries = new Map<string, { timer: ReturnType<typeof setTimeout> | null; delay: number }>();

  constructor(private db: Db, ai: AiService) {
    this.types = new Map(createNodeTypes(db, ai).map((t) => [t.type, t]));
    const required: Record<string, string[]> = {
      llm: ['prompt'], research: ['question'], ask_user: ['questions'], approve: ['content'], foreach: ['list', 'prompt'], http: ['url'], rss: ['url'], webhook: ['url'],
      calc: ['expressions'], compare: ['criteria', 'options'], invest_asset: ['symbol'], invest_compare: ['symbols'],
      invest_portfolio: ['portfolio'], invest_options: ['symbol'],
    };
    for (const type of this.types.values()) for (const field of type.fields) if (required[type.type]?.includes(field.key)) field.required = true;
  }

  catalog() {
    return [...this.types.values()].map(({ run: _run, ...spec }) => spec);
  }

  /**
   * Warnings that never block a run: {{step.output}} naming an output the step does not produce, and {{input.key}}
   * naming a run input the workflow does not declare. Both render as empty text at run time, so the step quietly gets
   * nothing. Kept apart from validate() so a workflow that runs today is never stopped by a new check; the editor shows
   * them and the composer and chat edits are asked to fix them.
   */
  lint(graph: WfGraph, inputs?: WfInput[]): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
    for (const node of graph.nodes) {
      const values: unknown[] = Object.values(node.config ?? {});
      const seen = new Set<string>();
      for (let i = 0; i < values.length; i++) {
        const value = values[i];
        if (value && typeof value === 'object') { values.push(...Object.values(value)); continue; }
        for (const path of referencePaths(value)) {
          const [sourceId, output] = path.split('.').map((part) => part.replace(/\[\d+\]$/, ''));
          if (!output || seen.has(`${sourceId}.${output}`)) continue;
          seen.add(`${sourceId}.${output}`);
          if (sourceId === 'input') {
            if (!inputs) continue;
            const keys = inputs.map((field) => field.key);
            if (!keys.includes(output)) issues.push({ nodeId: node.id, message: `「${node.name}」引用的「{{${path}}}」不是这个流程的运行输入${keys.length ? `，可用的有：${keys.join('、')}${hint(output, keys)}` : '，请先在流程设置里添加这个输入'}` });
            continue;
          }
          const source = nodes.get(sourceId);
          const spec = source && this.types.get(source.type);
          if (!source || !spec || source.type === 'code' || !spec.outputs.length) continue;
          const keys = [...new Set(spec.outputs.map((o) => o.key.split('.')[0]))];
          if (!keys.includes(output)) issues.push({ nodeId: node.id, message: `「${node.name}」引用的「{{${path}}}」取不到值：「${source.name}」没有「${output}」这个输出，可用的有：${keys.join('、')}${hint(output, keys)}` });
        }
      }
    }
    return issues;
  }

  validate(graph: WfGraph, context?: { mapId: string | null }): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const ids = new Set<string>();
    for (const node of graph.nodes) {
      if (ids.has(node.id)) issues.push({ nodeId: node.id, message: `节点 ID「${node.id}」重复` });
      ids.add(node.id);
      const requiresMap = ['map_nodes', 'map_update'].includes(node.type) || (node.type === 'data' && ['map_outline', 'map_unlearned'].includes(node.config?.source));
      if (requiresMap && context?.mapId === null && !String(node.config?.mapId ?? '').trim()) issues.push({ nodeId: node.id, message: `「${node.name}」需要选择地图，或引用运行输入中的地图` });
      if (['input', 'item', 'index'].includes(node.id)) issues.push({ nodeId: node.id, message: `节点 ID「${node.id}」是输入作用域的保留名称，请更换` });
      for (const field of this.types.get(node.type)?.fields ?? []) {
        const value = node.config?.[field.key] ?? field.default;
        // "" is a model field left empty (「不选则用默认」), the same as null: not an incomplete choice.
        if (field.type === 'model' && value !== undefined && value !== null && value !== '') {
          const selected = modelRef.safeParse(value);
          if (!selected.success || !selected.data.providerId.trim() || !selected.data.model.trim()) issues.push({ nodeId: node.id, message: `「${node.name}」的模型配置不完整或推理强度无效，请重新选择；不会改用默认模型` });
        }
        if (field.required && (value === undefined || value === null || (typeof value === 'string' && !value.trim()))) issues.push({ nodeId: node.id, message: `「${node.name}」请填写「${field.label}」` });
        const strictSelect = ['condition.operator', 'invest_analyst.role', 'invest_options.strategy', 'invest_portfolio.privacy', 'code.executionMode'].includes(`${node.type}.${field.key}`);
        if (strictSelect && value !== undefined && !field.options?.some((option) => option.value === value)) {
          const choices = node.type === 'condition' && field.key === 'operator'
            ? `，请从以下条件中重新选择：${field.options?.map((option) => option.label).join('、')}`
            : '，请重新选择';
          issues.push({ nodeId: node.id, message: `「${node.name}」的「${field.label}」选项无效${choices}` });
        }
        if (node.type !== 'rss' && field.required && field.key === 'url' && typeof value === 'string' && value.trim() && !value.includes('{{')) {
          try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); }
          catch { issues.push({ nodeId: node.id, message: `「${node.name}」的「${field.label}」需要有效的HTTP或HTTPS网址` }); }
        }
      }
      if (['llm', 'foreach'].includes(node.type)) {
        try { outputSchema(node.config ?? {}); }
        catch (error) { issues.push({ nodeId: node.id, message: `「${node.name}」${(error as Error).message}` }); }
      }
      if (!this.types.has(node.type)) issues.push({ nodeId: node.id, message: `未知节点类型「${node.type}」` });
      if (!/^[a-zA-Z_][\w]*$/.test(node.id)) issues.push({ nodeId: node.id, message: `节点 ID「${node.id}」只能包含字母、数字和下划线，且不能以数字开头` });
    }
    const triggers = graph.nodes.filter((n) => n.type === 'trigger');
    if (triggers.length !== 1) issues.push({ message: '工作流需要且只能有一个「开始」节点' });
    const edgeIds = new Set<string>();
    for (const edge of graph.edges) {
      if (edgeIds.has(edge.id)) issues.push({ message: `连线 ID「${edge.id}」重复` });
      edgeIds.add(edge.id);
      if (!ids.has(edge.source) || !ids.has(edge.target)) issues.push({ message: '存在指向不存在节点的连线' });
      const source = graph.nodes.find((node) => node.id === edge.source);
      const branches = source && this.types.get(source.type)?.branches;
      if (branches && (!edge.sourceHandle || !branches.includes(edge.sourceHandle as 'true' | 'false'))) issues.push({ nodeId: edge.source, message: edge.sourceHandle ? `条件连线的输出「${edge.sourceHandle}」不存在，请选择是/否分支` : '条件连线缺少分支输出，请选择是/否分支' });
    }
    const order = topoOrder(graph);
    if (!order) issues.push({ message: '连线形成了循环，工作流必须是有向无环图' });
    const upstream = order ? ancestorsOf(graph) : new Map<string, Set<string>>();
    for (const node of graph.nodes) {
      if (node.type !== 'trigger' && !graph.edges.some((e) => e.target === node.id)) issues.push({ nodeId: node.id, message: `「${node.name}」没有上游连线，不会被执行` });
      if (['invest_analyst', 'invest_report'].includes(node.type)) {
        const fields = node.type === 'invest_analyst' ? ['from', 'after'] : ['from', 'reports'];
        for (const field of fields) {
          const raw = String(node.config?.[field] ?? (field === 'from' ? 'asset' : '')).trim();
          if (raw.includes('{{')) continue;
          const references = (raw || (field === 'from' ? 'asset' : '')).split(/[,，\s]+/).filter(Boolean);
          for (const reference of references) {
            const source = graph.nodes.find((item) => item.id === reference);
            if (!source || (order && !upstream.get(node.id)?.has(reference))) issues.push({ nodeId: node.id, message: `「${node.name}」的「${field}」需要上游步骤ID，「${reference}」不可用` });
            else if (field === 'from' && source.type !== 'code' && !this.types.get(source.type)?.outputs.some((output) => output.key === 'facts')) issues.push({ nodeId: node.id, message: `「${node.name}」需要事实表，但「${source.name}」没有声明事实表输出` });
          }
        }
      }
      if (node.type === 'invest_compare' && typeof node.config?.symbols === 'string' && !node.config.symbols.includes('{{') && node.config.symbols.split(/[,，\s]+/).filter(Boolean).length < 2) issues.push({ nodeId: node.id, message: `「${node.name}」至少需要两个标的代码` });
      const values: unknown[] = Object.values(node.config ?? {});
      for (let i = 0; i < values.length; i++) {
        const value = values[i];
        if (value && typeof value === 'object') { values.push(...Object.values(value)); continue; }
        for (const path of referencePaths(value)) {
          const parts = path.split('.').flatMap((part) => part.split(/\[(\d+)\]/).filter(Boolean));
          const [sourceId, output, field, ...nested] = parts;
          if (output !== 'data' || !field) continue;
          const source = graph.nodes.find((candidate) => candidate.id === sourceId);
          if (!source || !['llm', 'research', 'foreach'].includes(source.type) || !Array.isArray(source.config?.fields) || !source.config.fields.length) continue;
          const declared = source.config.fields.find((item: { name?: string }) => item?.name === field);
          let valid = Boolean(declared);
          if (valid && nested.length) {
            const itemIndex = nested[0];
            const child = nested[1];
            const hasIndex = /^\d+$/.test(itemIndex ?? '');
            if (declared.type === 'list') valid = hasIndex && nested.length === 1;
            else if (declared.type === 'objects') {
              const itemFields = declared.itemFields?.length
                ? declared.itemFields
                : [{ name: 'title' }, { name: 'summary' }];
              valid = hasIndex && (nested.length === 1
                || (nested.length === 2 && typeof child === 'string' && itemFields.some((item: { name?: string }) => item?.name === child)));
            } else valid = false;
          }
          if (!valid) issues.push({ nodeId: node.id, message: `「${node.name}」引用的「${path}」不在「${source.name}」的输出字段中，请重新选择` });
        }
      }
      const refs = Object.values(node.config ?? {}).flatMap((v) => (typeof v === 'string' ? references(v) : typeof v === 'object' && v ? Object.values(v).flatMap(references) : []));
      for (const ref of refs) {
        // `item` / `index` are the current element inside a 逐项处理 step.
        if (ref === 'input' || ref === 'item' || ref === 'index' || ref.startsWith('"')) continue;
        if (!ids.has(ref)) issues.push({ nodeId: node.id, message: `「${node.name}」引用了不存在的节点「${ref}」` });
        else if (order && !upstream.get(node.id)?.has(ref)) issues.push({ nodeId: node.id, message: `「${node.name}」引用的「${ref}」不在它的上游，运行时取不到值` });
      }
    }
    return issues;
  }

  async start(workflowId: string, options: { input?: Record<string, unknown>; trigger?: string; graph?: WfGraph; dedupe?: boolean; requestKey?: string; budget?: unknown } = {}) {
    checkWorkflowBudget(options);
    if (this.removing.has(workflowId)) throw notFound('工作流');
    if (this.closing) throw new HttpError(503, 'SERVICE_SHUTDOWN', '服务正在关闭，请稍后再运行');
    const savedWorkflow = await one<WorkflowRow>(this.db, 'SELECT * FROM workflows WHERE id=$1', [workflowId]);
    if (!savedWorkflow) throw notFound('工作流');
    // A cron callback can already be queued when its workflow is disabled or
    // edited. Treat the persisted schedule state as authoritative at dispatch.
    if (options.trigger === 'schedule' && (!savedWorkflow.enabled || savedWorkflow.trigger.type !== 'schedule')) {
      throw notFound('定时工作流');
    }
    if (options.requestKey) {
      const existing = await one<{ id: string }>(this.db, 'SELECT id FROM workflow_runs WHERE workflow_id=$1 AND request_key=$2', [workflowId, options.requestKey]);
      if (existing) return existing.id;
    }
    const workflow = options.graph ? { ...savedWorkflow, graph: options.graph } : savedWorkflow;
    const issues = this.validate(workflow.graph, { mapId: workflow.map_id });
    if (issues.length) throw new HttpError(400, 'WORKFLOW_INVALID', issues.map((i) => i.message).join('；'));
    const input = workflowInput(workflow.inputs, options.input);
    const run = await tx(this.db, async (c) => {
      if (!await one(c, 'SELECT id FROM workflows WHERE id=$1 FOR UPDATE', [workflowId])) throw notFound('工作流');
      if (this.removing.has(workflowId)) throw notFound('工作流');
      if (options.requestKey) {
        const existing = await one<{ id: string }>(c, 'SELECT id FROM workflow_runs WHERE workflow_id=$1 AND request_key=$2', [workflowId, options.requestKey]);
        if (existing) return { ...existing, existing: true };
      }
      if (options.dedupe && !options.requestKey) {
        const existing = await one<{ id: string }>(c, "SELECT id FROM workflow_runs WHERE workflow_id=$1 AND status IN ('queued','running') AND input=$2::jsonb AND graph=$3::jsonb AND trigger=$4 ORDER BY created_at LIMIT 1", [workflowId, JSON.stringify(input), JSON.stringify(workflow.graph), options.trigger ?? 'manual']);
        if (existing) return { ...existing, existing: true };
      }
      const created = await one<{ id: string }>(c, 'INSERT INTO workflow_runs(workflow_id,workflow_name,trigger,input,graph,request_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [workflowId, workflow.name, options.trigger ?? 'manual', JSON.stringify(input), JSON.stringify(workflow.graph), options.requestKey ?? null]);
      await c.query('UPDATE workflows SET last_run_at=now() WHERE id=$1', [workflowId]);
      return created!;
    });
    if ('existing' in run) return run.id;
    const controller = new AbortController();
    if (this.closing || this.removing.has(workflowId)) controller.abort();
    this.launch(run!.id, workflow, input, controller);
    return run!.id;
  }

  /**
   * The person's answer to a waiting ask_user / approve step: saved as that step's output, then the run continues
   * from it in a new run that reuses every finished step. Expired or already answered requests are refused.
   */
  async answer(runId: string, nodeId: string, reply: { values?: Record<string, string>; approved?: boolean; comment?: string }) {
    await tx(this.db, async (c) => {
      const run = await one<{ status: string }>(c, 'SELECT status FROM workflow_runs WHERE id=$1 FOR UPDATE', [runId]);
      if (!run) throw notFound('运行记录');
      if (run.status !== 'waiting') throw new HttpError(409, 'RUN_NOT_WAITING', '这次运行已经不在等待回答了');
      const step = await one<{ id: string; node_type: string; output: { questions?: WaitQuestion[]; expiresAt?: string } }>(c, "SELECT id, node_type, output FROM workflow_steps WHERE run_id=$1 AND node_id=$2 AND status='waiting'", [runId, nodeId]);
      if (!step) throw new HttpError(409, 'STEP_NOT_WAITING', '这一步没有在等待回答');
      if (step.output?.expiresAt && Date.parse(step.output.expiresAt) < Date.now()) throw new HttpError(409, 'WAIT_EXPIRED', '已经超过等待时间，不能再回答；可以重新运行流程');
      let output: Record<string, unknown>;
      if (step.node_type === 'approve') {
        if (typeof reply.approved !== 'boolean') throw new HttpError(400, 'APPROVAL_REQUIRED', '请选择确认或拒绝');
        output = { result: reply.approved, comment: String(reply.comment ?? '').slice(0, 2000) };
      } else {
        const questions = step.output?.questions ?? [];
        const values = Object.fromEntries(questions.map((q) => [q.id, String(reply.values?.[q.id] ?? '').trim().slice(0, 2000)]));
        if (!Object.values(values).some(Boolean)) throw new HttpError(400, 'ANSWER_REQUIRED', '请至少回答一个问题');
        output = { answers: Object.fromEntries(questions.map((q) => [q.label, values[q.id]])), text: questions.filter((q) => values[q.id]).map((q) => `${q.label.replace(/[？?]$/, '')}：${values[q.id]}`).join('\n') };
      }
      await c.query("UPDATE workflow_steps SET status='succeeded', output=$2, finished_at=now() WHERE id=$1", [step.id, JSON.stringify(output)]);
      await c.query('UPDATE inbox_items SET read_at=coalesce(read_at, now()) WHERE run_id=$1', [runId]);
    });
    return this.resume(runId, { fromWaiting: true });
  }

  /**
   * Resume a failed or cancelled run: reuse successful step outputs, including the
   * original trigger snapshot and branch decisions, then execute unfinished steps.
   */
  async resume(runId: string, options: { fromWaiting?: boolean } = {}) {
    await this.reconcileFailures(runId);
    if (this.closing) throw new HttpError(503, 'SERVICE_SHUTDOWN', '服务正在关闭，请稍后再继续');
    const continuation = await tx(this.db, async (c) => {
      const prev = await one<{ id: string; workflow_id: string; graph: WfGraph; input: Record<string, unknown>; status: string }>(c, 'SELECT id, workflow_id, graph, input, status FROM workflow_runs WHERE id=$1 FOR UPDATE', [runId]);
      if (!prev) throw notFound('运行记录');
      if (prev.status === 'running' || prev.status === 'queued') throw new HttpError(409, 'RUN_ACTIVE', '这次运行还没有结束');
      if (prev.status === 'waiting' && !options.fromWaiting) throw new HttpError(409, 'RUN_WAITING', '这次运行在等你回答，请在收件箱里回答后继续');
      if (prev.status !== 'failed' && prev.status !== 'cancelled' && prev.status !== 'waiting') throw new HttpError(409, 'RUN_FINISHED', '成功的运行不能继续，请使用「运行」开始新的一次');
      const existing = await one<{ id: string }>(c, 'SELECT id FROM workflow_runs WHERE resumed_from=$1', [runId]);
      if (existing) return { existing: existing.id };
      const workflow = await one<WorkflowRow>(c, 'SELECT * FROM workflows WHERE id=$1', [prev.workflow_id]);
      if (!workflow || this.removing.has(workflow.id)) throw notFound('工作流');
      const issues = this.validate(prev.graph, { mapId: workflow.map_id });
      if (issues.length) throw new HttpError(400, 'WORKFLOW_INVALID', issues.map((issue) => issue.message).join('；'));
      const done = await rows<{ node_id: string; node_type: string; output: unknown }>(c, "SELECT node_id, node_type, output FROM workflow_steps WHERE run_id=$1 AND status='succeeded'", [runId]);
      const resumed = { ...workflow, graph: prev.graph };
      // Reuse the original trigger snapshot and condition result so a continuation
      // cannot combine old step outputs with a newly evaluated date or branch.
      const prior = new Map(done.filter((s) => resumed.graph.nodes.some((n) => n.id === s.node_id && n.type === s.node_type)).map((s) => [s.node_id, s.output]));
      const run = await one<{ id: string }>(c, "INSERT INTO workflow_runs(workflow_id,workflow_name,trigger,input,graph,resumed_from) VALUES ($1,$2,'resume',$3,$4,$5) RETURNING id", [workflow.id, workflow.name, JSON.stringify(prev.input), JSON.stringify(resumed.graph), runId]);
      await c.query('UPDATE workflows SET last_run_at=now() WHERE id=$1', [workflow.id]);
      // The waiting run's part is done; the rest happens in the continuation (resumed_from links them).
      if (prev.status === 'waiting') await c.query("UPDATE workflow_runs SET status='succeeded', finished_at=now() WHERE id=$1", [runId]);
      return { runId: run!.id, workflow: resumed, input: prev.input, prior };
    });
    if ('existing' in continuation) return { runId: continuation.existing!, reused: 0 };
    const controller = new AbortController();
    if (this.closing || this.removing.has(continuation.workflow.id)) controller.abort();
    this.launch(continuation.runId, continuation.workflow, continuation.input, controller, continuation.prior);
    return { runId: continuation.runId, reused: continuation.prior.size };
  }

  /** Retry terminal writes only for workers this instance knows have exited. */
  async reconcileFailures(runId?: string) {
    for (const id of runId ? [runId] : [...this.pendingFailures.keys()]) {
      if (!this.executions.has(id) && this.pendingFailures.has(id)) await this.persistFailure(id);
    }
  }

  private async persistFailure(runId: string) {
    const failure = this.pendingFailures.get(runId);
    if (!failure) return;
    await tx(this.db, async (c) => {
      await c.query("UPDATE workflow_steps SET status='failed', error=$2, finished_at=$3 WHERE run_id=$1 AND status='running'", [runId, failure.error, failure.finishedAt]);
      // A lost reply may already have committed a terminal result; never overwrite it.
      await c.query("UPDATE workflow_runs SET status=$2, error=$3, usage=$4, finished_at=$5 WHERE id=$1 AND status IN ('queued','running')", [runId, failure.status, failure.error, JSON.stringify(failure.usage), failure.finishedAt]);
    });
    if (this.pendingFailures.get(runId) === failure) this.pendingFailures.delete(runId);
  }

  cancel(runId: string) {
    const controller = this.running.get(runId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  private launch(runId: string, workflow: WorkflowRow, input: Record<string, unknown>, controller: AbortController, prior?: Map<string, unknown>) {
    this.running.set(runId, controller);
    const execution = this.execute(runId, workflow, input, controller.signal, prior).catch((error) => {
      console.error('工作流状态保存失败', { runId, code: (error as { code?: string } | null)?.code });
    }).finally(() => {
      this.running.delete(runId);
      this.executions.delete(runId);
    });
    this.executions.set(runId, execution);
  }

  async shutdown() {
    this.closing = true;
    this.stopScheduler();
    for (const controller of this.running.values()) controller.abort();
    await Promise.allSettled(this.executions.values());
  }

  /** Retry only plans whose deletion failed; always reload their current saved settings. */
  private async restoreScheduleAfterDelete(workflowId: string) {
    if (this.closing || this.scheduleRecoveries.has(workflowId)) return;
    const recovery = { timer: null as ReturnType<typeof setTimeout> | null, delay: 1000 };
    this.scheduleRecoveries.set(workflowId, recovery);
    const retry = async (): Promise<void> => {
      if (this.closing || this.scheduleRecoveries.get(workflowId) !== recovery) return;
      try {
        if (this.removing.has(workflowId)) throw new Error('WORKFLOW_DELETE_IN_PROGRESS');
        await this.schedule({ id: workflowId });
        if (this.scheduleRecoveries.get(workflowId) !== recovery) return;
        if (this.removing.has(workflowId)) throw new Error('WORKFLOW_DELETE_IN_PROGRESS');
        this.scheduleRecoveries.delete(workflowId);
      } catch (error) {
        if (this.closing || this.scheduleRecoveries.get(workflowId) !== recovery) return;
        console.error('删除失败后的定时计划恢复待重试', { workflowId, code: (error as { code?: string } | null)?.code });
        recovery.timer = setTimeout(() => {
          recovery.timer = null;
          void retry().catch((error) => {
            console.error('定时计划恢复异常', { workflowId, code: (error as { code?: string } | null)?.code });
          });
        }, recovery.delay);
        recovery.timer.unref();
        recovery.delay = Math.min(recovery.delay * 2, 30_000);
      }
    };
    await retry();
  }

  async removeWorkflow(workflowId: string) {
    this.removing.add(workflowId);
    this.unschedule(workflowId);
    try {
      const active = await tx(this.db, async (c) => {
        if (!await one(c, 'SELECT id FROM workflows WHERE id=$1 FOR UPDATE', [workflowId])) throw notFound('工作流');
        return rows<{ id: string }>(c, "SELECT id FROM workflow_runs WHERE workflow_id=$1 AND status IN ('queued','running')", [workflowId]);
      });
      for (const run of active) this.running.get(run.id)?.abort();
      await Promise.allSettled(active.flatMap((run) => this.executions.get(run.id) ? [this.executions.get(run.id)!] : []));
      await this.db.query("UPDATE workflow_runs SET status='cancelled', error='工作流删除期间运行已停止；已派发到外部服务的操作可能仍在处理中，请检查目标服务后确认结果。', finished_at=now() WHERE workflow_id=$1 AND status IN ('queued','running','waiting')", [workflowId]);
      await this.db.query('DELETE FROM workflows WHERE id=$1', [workflowId]);
      this.removing.delete(workflowId);
    } catch (error) {
      this.removing.delete(workflowId);
      await this.restoreScheduleAfterDelete(workflowId);
      throw error;
    }
  }

  async removeMap(mapId: string) {
    const workflows = await rows<WorkflowRow>(this.db, 'SELECT * FROM workflows WHERE map_id=$1', [mapId]);
    for (const workflow of workflows) { this.removing.add(workflow.id); this.unschedule(workflow.id); }
    try {
      const active = await rows<{ id: string }>(this.db, "SELECT r.id FROM workflow_runs r JOIN workflows w ON w.id=r.workflow_id WHERE w.map_id=$1 AND r.status IN ('queued','running')", [mapId]);
      for (const run of active) this.running.get(run.id)?.abort();
      await Promise.allSettled(active.flatMap((run) => this.executions.get(run.id) ? [this.executions.get(run.id)!] : []));
      await this.db.query('DELETE FROM maps WHERE id=$1', [mapId]);
    } catch (error) {
      // scheduleCurrent refuses workflows still marked as being removed.
      for (const workflow of workflows) this.removing.delete(workflow.id);
      for (const workflow of workflows) {
        await this.restoreScheduleAfterDelete(workflow.id);
      }
      throw error;
    } finally {
      for (const workflow of workflows) this.removing.delete(workflow.id);
    }
  }

  private async defaultModel(): Promise<ModelRef | null> {
    const settings = await getModelSettings(this.db);
    return settings.features.workflows ?? settings.default;
  }

  private async execute(runId: string, workflow: WorkflowRow, input: Record<string, unknown>, signal: AbortSignal, prior: Map<string, unknown> = new Map()) {
    const graph = workflow.graph;
    const scope: Record<string, any> = Object.assign(Object.create(null), { input });
    const usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
    const state = new Map<string, 'done' | 'skipped' | 'failed' | 'waiting'>();
    const activeEdges = new Set<WfGraph['edges'][number]>();
    let failure: string | null = null;
    let waiting: WfNode | null = null;
    try {
      if (signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
      const defaultModel = await this.defaultModel();
      const started = await this.db.query("UPDATE workflow_runs SET status='running', started_at=now() WHERE id=$1", [runId]);
      if (!started.rowCount) throw notFound('运行记录');
      const order = topoOrder(graph)!;
      while (state.size < graph.nodes.length) {
        if (signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
        // A wave is every node whose upstream nodes have all settled.
        const wave = order.filter((id) => !state.has(id) && graph.edges.filter((e) => e.target === id).every((e) => state.has(e.source)));
        if (!wave.length) break;
        const settled = await Promise.allSettled(wave.map(async (id) => {
          const node = graph.nodes.find((n) => n.id === id)!;
          const incoming = graph.edges.filter((e) => e.target === id);
          if (node.type !== 'trigger' && (!incoming.length || !incoming.some((e) => activeEdges.has(e)))) {
            state.set(id, 'skipped');
            await this.db.query("INSERT INTO workflow_steps(run_id,node_id,node_type,status,finished_at) VALUES ($1,$2,$3,'skipped',now())", [runId, id, node.type]);
            return;
          }
          const reusable = prior.get(id) as { result?: unknown } | null | undefined;
          const branching = Boolean(this.types.get(node.type)?.branches);
          if (prior.has(id) && (!branching || typeof reusable?.result === 'boolean')) {
            scope[id] = prior.get(id);
            state.set(id, 'done');
            await this.db.query("INSERT INTO workflow_steps(run_id,node_id,node_type,status,output,usage,finished_at) VALUES ($1,$2,$3,'succeeded',$4,$5,now())", [runId, id, node.type, JSON.stringify(scope[id] ?? null), JSON.stringify({ reused: true })]);
            const branch = branching ? reusable!.result ? 'true' : 'false' : null;
            for (const edge of graph.edges.filter((e) => e.source === id)) if (!branch || !edge.sourceHandle || edge.sourceHandle === branch) activeEdges.add(edge);
            return;
          }
          if (waitingTypes.has(node.type)) {
            // Stop here for the person: record what they are asked, and continue from it once they answer.
            const hours = Math.min(Math.max(Number(node.config?.timeoutHours ?? 72) || 72, 1), 24 * 30);
            const request = node.type === 'ask_user'
              ? { kind: 'ask_user', prompt: String(render(node.config?.prompt ?? '', scope) ?? '').slice(0, 4000), questions: parseQuestions(node.config?.questions), expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString() }
              : { kind: 'approve', content: String(render(node.config?.content ?? '', scope) ?? '').slice(0, 4000), expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString() };
            await this.db.query("INSERT INTO workflow_steps(run_id,node_id,node_type,status,input,output) VALUES ($1,$2,$3,'waiting',$4,$5)", [runId, id, node.type, JSON.stringify(node.config ?? {}), JSON.stringify(request)]);
            state.set(id, 'waiting');
            waiting ??= node;
            return;
          }
          const result = await this.runNode(runId, workflowContext(workflow), node, scope, signal, defaultModel);
          if (result.ok) {
            scope[id] = result.output;
            Object.assign(usage, addUsage(usage, result.usage));
            state.set(id, 'done');
            for (const edge of graph.edges.filter((e) => e.source === id)) {
              if (!result.branch || !edge.sourceHandle || edge.sourceHandle === result.branch) activeEdges.add(edge);
            }
          } else {
            state.set(id, 'failed');
            if (node.onError === 'continue') {
              scope[id] = { error: result.error };
              // A failed condition has selected neither mutually exclusive branch.
              if (node.type !== 'condition') for (const edge of graph.edges.filter((e) => e.source === id)) activeEdges.add(edge);
            } else {
              failure = `「${node.name}」失败：${result.error}`;
            }
          }
        }));
        const rejected = settled.find((result) => result.status === 'rejected');
        if (rejected?.status === 'rejected') throw rejected.reason;
        if (failure || waiting) break;
      }
      if (signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
      const terminal = order.filter((id) => state.get(id) === 'done' && !graph.edges.some((edge) => edge.source === id && activeEdges.has(edge) && state.get(edge.target) !== 'skipped'));
      const lastOutput = terminal.length === 1 ? scope[terminal[0]] : terminal.length ? Object.fromEntries(terminal.map((id) => [id, scope[id]])) : null;
      await this.db.query("UPDATE workflow_runs SET status=$2, error=$3, output=$4, usage=$5, finished_at=now() WHERE id=$1",
        [runId, failure ? 'failed' : waiting ? 'waiting' : 'succeeded', failure, JSON.stringify(lastOutput ?? null), JSON.stringify(usage)]);
      if (!failure && waiting) {
        const node: WfNode = waiting;
        await this.db.query("INSERT INTO inbox_items(title,body,source,workflow_id,run_id) VALUES ($1,$2,'workflow',$3,$4)", [
          `「${workflow.name}」等你${node.type === 'approve' ? '确认' : '回答'}：${node.name}`,
          `${node.type === 'approve' ? '确认或拒绝后' : '回答后'}，流程会从这一步接着运行。`, workflow.id, runId]);
      }
      if (failure) await this.notifyScheduledFailure(runId, workflow, failure).catch(() => {});
    } catch (error) {
      const cancelled = signal.aborted;
      this.pendingFailures.set(runId, {
        status: cancelled ? 'cancelled' : 'failed',
        error: cancelled ? '运行已取消' : failure ?? (error instanceof Error ? error.message : String(error)),
        usage: { ...usage }, finishedAt: new Date().toISOString(),
      });
      await this.persistFailure(runId);
      if (!cancelled) await this.notifyScheduledFailure(runId, workflow, this.pendingFailures.get(runId)?.error ?? (error instanceof Error ? error.message : String(error))).catch(() => {});
    }
  }

  private async runNode(runId: string | null, workflow: WorkflowContext, node: WfNode, scope: Record<string, any>, signal: AbortSignal, defaultModel: ModelRef | null) {
    const type = this.types.get(node.type)!;
    const step = runId ? await one<{ id: string }>(this.db, "INSERT INTO workflow_steps(run_id,node_id,node_type,status,input) VALUES ($1,$2,$3,'running',$4) RETURNING id", [runId, node.id, node.type, JSON.stringify(node.config ?? {})]) : null;
    const attempts = Math.min(Math.max(node.retries ?? 0, 0), 3) + 1;
    let lastError = '';
    let completed: NodeResult | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        if (signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
        const result = completed ?? await type.run({ scope, node: { ...node, config: node.config ?? {} }, signal, runId, workflowId: workflow.id, workflow, defaultModel });
        completed = result;
        // Preserve the known result before the run observes cancellation, preventing a repeat on continuation.
        if (step) await this.db.query("UPDATE workflow_steps SET status='succeeded', output=$2, usage=$3, finished_at=now() WHERE id=$1", [step.id, JSON.stringify(result.output ?? null), JSON.stringify(result.usage ? { ...result.usage, model: result.model, attempts: attempt } : { attempts: attempt })]);
        return { ok: true as const, ...result };
      } catch (error) {
        lastError = error instanceof Error ? error.message : error == null ? '步骤执行失败，未返回错误详情' : String(error);
        if (error instanceof HttpError && ['EXTERNAL_RESULT_UNKNOWN', 'EXTERNAL_REQUEST_CHANGED'].includes(error.code)) break;
        if (signal.aborted) break;
        if (attempt < attempts) await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
    if (step) await this.db.query("UPDATE workflow_steps SET status='failed', error=$2, finished_at=now() WHERE id=$1", [step.id, lastError]);
    return { ok: false as const, error: lastError };
  }

  /** Runs one node against upstream outputs from the latest run, without persisting a step. */
  async testNode(workflowId: string, graph: WfGraph, nodeId: string, input: Record<string, unknown>) {
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) throw notFound('节点');
    // A step that waits for the person has nothing to run on its own; say so with a code the editor can tell apart.
    if (waitingTypes.has(node.type)) return { ok: false as const, code: 'NEEDS_PERSON', error: '这一步要在运行时由你回答，不能单独测试', durationMs: 0, upstream: [] as string[] };
    const row = await one<WorkflowRow>(this.db, 'SELECT * FROM workflows WHERE id=$1', [workflowId]);
    if (!row) throw notFound('工作流');
    const workflow = workflowContext(row);
    const scope: Record<string, any> = { input };
    const last = await one<{ id: string }>(this.db, 'SELECT id FROM workflow_runs WHERE workflow_id=$1 ORDER BY created_at DESC LIMIT 1', [workflowId]);
    if (last) for (const step of await rows<{ node_id: string; output: unknown }>(this.db, "SELECT node_id, output FROM workflow_steps WHERE run_id=$1 AND status='succeeded'", [last.id])) scope[step.node_id] = step.output;
    const trigger = graph.nodes.find((n) => n.type === 'trigger');
    if (trigger && trigger.id !== nodeId) scope[trigger.id] = (await this.types.get('trigger')!.run({ scope, node: trigger, signal: AbortSignal.timeout(15000), runId: null, workflowId, workflow, defaultModel: null })).output;
    const started = Date.now();
    const result = await this.runNode(null, workflow, node, scope, AbortSignal.timeout(300_000), await this.defaultModel());
    return { ...result, durationMs: Date.now() - started, upstream: Object.keys(scope) };
  }

  // ---------- scheduling ----------
  /** One unread inbox message per workflow and title: repeated failures do not pile up. */
  private async notifyOnce(workflowId: string, title: string, body: string) {
    await this.db.query("INSERT INTO inbox_items(title,body,source,workflow_id) SELECT $1,$2,'system',$3 WHERE NOT EXISTS (SELECT 1 FROM inbox_items WHERE workflow_id=$3 AND title=$1 AND read_at IS NULL)", [title, body, workflowId]);
  }

  /** A scheduled run that fails tells the user in the inbox; a manual run shows its result where it was started (E59). */
  private async notifyScheduledFailure(runId: string, workflow: WorkflowRow, error: string) {
    const run = await one<{ trigger: string }>(this.db, 'SELECT trigger FROM workflow_runs WHERE id=$1', [runId]);
    if (run?.trigger !== 'schedule') return;
    await this.notifyOnce(workflow.id, `「${workflow.name}」定时运行失败`, `${error}\n\n可以在流程页查看这次运行，修正后点「继续运行」，已成功的步骤不会重跑。[让助手看看原因](/workflows/${workflow.id}?run=${runId}&ask=1)`);
  }

  async startScheduler() {
    const workflows = await rows<WorkflowRow>(this.db, "SELECT * FROM workflows WHERE enabled AND trigger->>'type'='schedule'");
    for (const w of workflows) {
      // A planned time that passed while the server was not running is skipped by the scheduler. Say so instead of
      // leaving the user waiting for a report that never comes (E57). It is not run automatically: it may cost money.
      if (w.next_run_at && Date.parse(w.next_run_at) < Date.now() - 60_000 && (!w.last_run_at || Date.parse(w.last_run_at) < Date.parse(w.next_run_at))) {
        const when = new Date(w.next_run_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
        await this.notifyOnce(w.id, `「${w.name}」错过了一次定时运行`, `计划在 ${when} 运行时 SunOS 没有在运行，这一次已跳过。需要的话可以在流程页手动运行一次。`).catch(() => {});
      }
      try { await this.schedule(w); }
      catch (error) {
        this.unschedule(w.id);
        await this.db.query('UPDATE workflows SET next_run_at=NULL WHERE id=$1', [w.id]).catch(() => {});
        await this.db.query("INSERT INTO inbox_items(title,body,source,workflow_id) VALUES ($1,$2,'system',$3)", [`「${w.name}」定时计划未能启动`, `其它计划不受影响。请修正此流程的时间设置后重新启用：${(error as Error).message}`, w.id]).catch(() => {});
      }
    }
  }

  stopScheduler() {
    this.schedulerEpoch++;
    for (const recovery of this.scheduleRecoveries.values()) if (recovery.timer) clearTimeout(recovery.timer);
    this.scheduleRecoveries.clear();
    for (const job of this.jobs.values()) job.stop();
    this.jobs.clear();
  }

  async ensureScheduled(workflow: WorkflowRow) {
    if (!this.jobs.has(workflow.id)) await this.schedule(workflow);
  }

  // Writes below are guarded by the row's updated_at, so a concurrent edit is not overwritten. pg reads timestamptz as a
  // JS Date (milliseconds) while Postgres keeps microseconds: compare both at millisecond precision, or the guard never
  // matches and every schedule is stopped right after it is created (workflows-api test, found 2026-11-13).
  async schedule(workflow: Pick<WorkflowRow, 'id'>) {
    const epoch = this.schedulerEpoch;
    const previous = this.scheduling.get(workflow.id) ?? Promise.resolve();
    const scheduled = previous.catch(() => {}).then(() => this.scheduleCurrent(workflow.id, epoch));
    this.scheduling.set(workflow.id, scheduled);
    try { await scheduled; }
    finally { if (this.scheduling.get(workflow.id) === scheduled) this.scheduling.delete(workflow.id); }
  }

  private async scheduleCurrent(workflowId: string, epoch: number) {
    if (epoch !== this.schedulerEpoch) return;
    if (this.closing || this.removing.has(workflowId)) { this.unschedule(workflowId); return; }
    const workflow = await one<WorkflowRow>(this.db, 'SELECT * FROM workflows WHERE id=$1', [workflowId]);
    if (epoch !== this.schedulerEpoch) return;
    if (!workflow) { this.unschedule(workflowId); return; }
    this.jobs.get(workflow.id)?.stop();
    this.jobs.delete(workflow.id);
    if (!workflow.enabled || workflow.trigger.type !== 'schedule' || !workflow.trigger.cron) {
      await this.db.query('UPDATE workflows SET next_run_at=NULL WHERE id=$1 AND date_trunc(\'milliseconds\', updated_at)=date_trunc(\'milliseconds\', $2::timestamptz)', [workflow.id, workflow.updated_at]);
      return;
    }
    let issues: ValidationIssue[];
    try { issues = this.validate(workflow.graph, { mapId: workflow.map_id }); }
    catch { issues = [{ message: '流程图的字段结构无效，请打开流程修正后重新启用' }]; }
    if (issues.length) {
      const paused = await this.db.query('UPDATE workflows SET enabled=false,next_run_at=NULL WHERE id=$1 AND enabled AND trigger=$2::jsonb AND graph IS NOT DISTINCT FROM $3::jsonb AND date_trunc(\'milliseconds\', updated_at)=date_trunc(\'milliseconds\', $4::timestamptz)', [workflow.id, JSON.stringify(workflow.trigger), JSON.stringify(workflow.graph ?? null), workflow.updated_at]);
      if (paused.rowCount) await this.db.query("INSERT INTO inbox_items(title,body,source,workflow_id) VALUES ($1,$2,'system',$3)", [`「${workflow.name}」定时计划需要修正`, issues.map((issue) => issue.message).join('；'), workflow.id]);
      return;
    }
    const job = new Cron(workflow.trigger.cron, { timezone: workflow.trigger.timezone || undefined, protect: true, paused: true }, async () => {
      try { await this.start(workflow.id, { trigger: 'schedule' }); }
      catch (error) {
        const current = await one<Pick<WorkflowRow, 'enabled' | 'trigger' | 'graph' | 'updated_at'>>(this.db, 'SELECT enabled,trigger,graph,updated_at FROM workflows WHERE id=$1', [workflow.id]);
        if (!current) { this.unschedule(workflow.id); return; }
        if (!current.enabled || current.trigger.type !== 'schedule' || String(current.updated_at) !== String(workflow.updated_at)) return;
        await this.db.query("INSERT INTO inbox_items(title,body,source,workflow_id) VALUES ($1,$2,'system',$3)", [`「${workflow.name}」定时运行失败`, (error as Error).message, workflow.id]).catch(() => {});
      }
      await this.db.query('UPDATE workflows SET next_run_at=$2 WHERE id=$1 AND enabled AND trigger=$3::jsonb AND graph IS NOT DISTINCT FROM $4::jsonb AND date_trunc(\'milliseconds\', updated_at)=date_trunc(\'milliseconds\', $5::timestamptz)', [workflow.id, job.nextRun()?.toISOString() ?? null, JSON.stringify(workflow.trigger), JSON.stringify(workflow.graph ?? null), workflow.updated_at]).catch(() => {});
    });
    this.jobs.set(workflow.id, job);
    try {
      const saved = await this.db.query('UPDATE workflows SET next_run_at=$2 WHERE id=$1 AND enabled AND trigger=$3::jsonb AND graph IS NOT DISTINCT FROM $4::jsonb AND date_trunc(\'milliseconds\', updated_at)=date_trunc(\'milliseconds\', $5::timestamptz)', [workflow.id, job.nextRun()?.toISOString() ?? null, JSON.stringify(workflow.trigger), JSON.stringify(workflow.graph ?? null), workflow.updated_at]);
      if (!saved.rowCount || epoch !== this.schedulerEpoch || this.closing || this.removing.has(workflow.id) || this.jobs.get(workflow.id) !== job) {
        job.stop();
        if (this.jobs.get(workflow.id) === job) this.jobs.delete(workflow.id);
        return;
      }
      job.resume();
    } catch (error) {
      job.stop();
      if (this.jobs.get(workflow.id) === job) this.jobs.delete(workflow.id);
      throw error;
    }
  }

  unschedule(workflowId: string) {
    this.jobs.get(workflowId)?.stop();
    this.jobs.delete(workflowId);
  }
}

export function validCron(expression: string, timezone?: string): string | null {
  try {
    const job = new Cron(expression, { timezone: timezone || undefined, paused: true });
    const next = job.nextRun();
    job.stop();
    return next ? next.toISOString() : null;
  } catch {
    return null;
  }
}

/** 「是不是想写 x」 when a name is one or two edits from an available one. */
function hint(name: string, options: string[]) {
  const distance = (x: string, y: string) => {
    const row = Array.from({ length: y.length + 1 }, (_, j) => j);
    for (let i = 1; i <= x.length; i++) {
      let previous = row[0]; row[0] = i;
      for (let j = 1; j <= y.length; j++) { const kept = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (x[i - 1] === y[j - 1] ? 0 : 1)); previous = kept; }
    }
    return row[y.length];
  };
  const best = options.map((option) => ({ option, d: distance(name.toLowerCase(), option.toLowerCase()) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= 2 ? `；是不是想写「${best.option}」？` : '';
}

function topoOrder(graph: WfGraph): string[] | null {
  const indegree = new Map(graph.nodes.map((n) => [n.id, 0]));
  for (const e of graph.edges) if (indegree.has(e.target)) indegree.set(e.target, indegree.get(e.target)! + 1);
  const queue = [...indegree].filter(([, d]) => d === 0).map(([id]) => id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of graph.edges.filter((edge) => edge.source === id)) {
      const d = indegree.get(e.target)! - 1;
      indegree.set(e.target, d);
      if (d === 0) queue.push(e.target);
    }
  }
  return order.length === graph.nodes.length ? order : null;
}

function ancestorsOf(graph: WfGraph): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  const visit = (id: string): Set<string> => {
    if (result.has(id)) return result.get(id)!;
    const set = new Set<string>();
    result.set(id, set);
    for (const e of graph.edges.filter((edge) => edge.target === id)) {
      set.add(e.source);
      for (const a of visit(e.source)) set.add(a);
    }
    return set;
  };
  for (const n of graph.nodes) visit(n.id);
  return result;
}
