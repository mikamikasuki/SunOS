import { constrainGeneratedCode } from './code-process.js';
import { sanitizeAsk, type Ask } from '../chat/agent.js';
import type { AiService, ModelRef } from '../ai/index.js';
import { HttpError } from '../http.js';
import { validCron, type WorkflowEngine } from './engine.js';
import type { WfGraph, WfInput, WfTrigger } from './types.js';

const composeSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    description: { type: 'string' },
    trigger: { type: 'object', properties: { type: { type: 'string', enum: ['manual', 'schedule'] }, cron: { type: 'string' } }, required: ['type'] },
    inputs: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, label: { type: 'string' }, type: { type: 'string', enum: ['text', 'textarea', 'url', 'number', 'map'] }, required: { type: 'boolean' } }, required: ['key', 'label', 'type'] } },
    nodes: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, type: { type: 'string' }, name: { type: 'string' }, config: { type: 'object', additionalProperties: true } }, required: ['id', 'type', 'name', 'config'] } },
    edges: { type: 'array', items: { type: 'object', properties: { source: { type: 'string' }, target: { type: 'string' }, branch: { type: 'string', enum: ['true', 'false', ''] } }, required: ['source', 'target'] } },
  },
  required: ['name', 'description', 'trigger', 'nodes', 'edges'],
};

/** Places nodes on columns by longest path from the trigger. */
export function autoLayout(graph: Omit<WfGraph, 'nodes'> & { nodes: (Omit<WfGraph['nodes'][number], 'position'> & { position?: { x: number; y: number } })[] }): WfGraph {
  const depth = new Map<string, number>();
  const visit = (id: string, d: number) => {
    if ((depth.get(id) ?? -1) >= d || d > 50) return;
    depth.set(id, d);
    for (const e of graph.edges.filter((edge) => edge.source === id)) visit(e.target, d + 1);
  };
  for (const n of graph.nodes.filter((node) => node.type === 'trigger')) visit(n.id, 0);
  const columns = new Map<number, number>();
  return {
    edges: graph.edges,
    nodes: graph.nodes.map((n) => {
      const col = depth.get(n.id) ?? 0;
      const row = columns.get(col) ?? 0;
      columns.set(col, row + 1);
      return { ...n, position: { x: col * 300, y: 80 + row * 170 } };
    }),
  };
}

const clarifySchema = {
  type: 'object',
  properties: {
    ready: { type: 'boolean', description: '信息够不够直接生成' },
    why: { type: 'string', description: '不够时一句话说明缺什么' },
    questions: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, kind: { type: 'string', enum: ['choice', 'multi', 'text'] }, options: { type: 'array', items: { type: 'string' } } }, required: ['label', 'kind'] } },
  },
  required: ['ready'],
};

/**
 * Before composing from the workflows page: asks 1-3 questions when the description leaves out what the workflow
 * should do, what it reads, or where the result goes, instead of guessing them. A run time is never asked for (manual
 * is a fine default). Returns null when the description is enough, or when the check itself fails.
 */
export async function clarifyWorkflow(ai: AiService, description: string, model?: ModelRef | null): Promise<Ask | null> {
  try {
    const r = await ai.generate({ feature: 'workflows.compose', model, schema: clarifySchema, maxTokens: 800, lens: 'none', writing: false,
      system: '你在帮用户把一个自动化需求说清楚，不生成流程。只有缺少「要做什么」「读什么数据或网页」「结果放到哪里」中、无法合理默认的信息时才问；运行时间默认手动，不要问；能合理默认的不要问。问题 1-3 个，优先选择题（每题 2-5 个常见选项）。选项只能是 SunOS 做得到的：结果可以发到收件箱、写进日记、建成待办、加到地图、通过 Webhook 发到飞书或 Slack 群；不能发邮件、不能存成本地文件、不能推送手机通知。数据可以来自 RSS 订阅、网页、联网研究、以及 SunOS 自己的待办、日记、记账、运动、睡眠和地图。使用简体中文。',
      prompt: `需求：${description}` });
    const out = (r.json ?? {}) as { ready?: boolean; why?: unknown; questions?: unknown };
    return out.ready === false ? sanitizeAsk({ why: out.why, questions: out.questions }) : null;
  } catch {
    return null;
  }
}

/** The description with the user's answers, as the composer reads it. */
export function withAnswers(description: string, answers: { label: string; value: string }[]) {
  const given = answers.filter((a) => a.value.trim());
  return given.length ? `${description}\n补充说明：${given.map((a) => `${a.label.replace(/[？?]$/, '')}：${a.value.trim()}`).join('；')}` : description;
}

export async function composeWorkflow(ai: AiService, engine: WorkflowEngine, description: string, model?: ModelRef | null) {
  const catalog = engine.catalog().map((t) => `- ${t.type}（${t.label}）：${t.description}\n  配置字段：${t.fields.map((f) => `${f.key}${f.options ? `=${f.options.map((o) => o.value).join('|')}` : ''}`).join(', ') || '无'}\n  输出：${t.outputs.map((o) => `${o.key}(${o.label})`).join(', ')}${t.branches ? '；分支 true/false' : ''}`).join('\n');
  let feedback = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await ai.generate({
      feature: 'workflows.compose', model, schema: composeSchema, maxTokens: 12000,
      system: `你是 SunOS 的工作流设计师，把用户的自然语言需求转换为可运行的工作流 JSON。
可用节点：
${catalog}

规则：
- 必须有且只有一个 type=trigger 的节点，id 固定为 "trigger"；其余节点 id 用简短英文 snake_case（如 fetch_page）。
- 文本字段支持模板：{{input.<key>}} 引用运行输入，{{<节点id>.<输出>}} 引用上游输出（如 {{summary.text}}、{{extract.data.items}}），过滤器 | json、| join:"\\n"。只能引用上游节点。
- llm / research / foreach 节点：output=text 或 json；output=json 时给出 fields：[{name, label, type: text|number|boolean|list|objects, description, itemFields?:[{name,type}]}]，下游用 {{id.data.<name>}}。research 节点会联网搜索，适合需要最新信息或事实核查的任务。
- foreach 节点对列表逐项处理，prompt 里用 {{item}} 表示当前项（对象可用 {{item.title}}）。
- condition 节点的出边 branch 填 true 或 false。
- 不要把用户当前的数值、目标或日期写死在提示词里；需要时用 data 节点读取实时数据并用 {{...}} 引用。
- 记账、运动、饮食、睡眠都在 SunOS 的日记里：用 data 节点 source=journal，kinds 填 money（记账）、workout（运动）等，days 填天数；不要用 http 去读用户自己的数据。
- 需要定时就用 trigger.type=schedule 并给出 5 段 cron（分 时 日 月 周）。
- 需要用户每次提供的值放在 inputs 里。
- 结果通常要落地：发到收件箱(inbox)、写日记(journal)、建待办(tasks)、写入地图(map_nodes)。
- 需要用户每次补充内容（如复盘时写感想）用 ask_user 节点（questions 每行一个问题，选择题写成「问题|选项1/选项2」），下游用 {{节点id.text}}；向外部发送（webhook、http POST）之前放一个 approve 节点，出边 branch=true 接发送步骤，让用户先确认。
- 名称和提示词用中文，提示词要具体、可直接使用。`,
      prompt: `需求：${description}${feedback}`,
    });
    const draft = result.json as { name: string; description: string; trigger: WfTrigger; inputs?: WfInput[]; nodes: any[]; edges: { source: string; target: string; branch?: string }[] };
    const graph = constrainGeneratedCode(autoLayout({
      nodes: (draft.nodes ?? []).map((n) => { const { model: _model, ...config } = n.config ?? {}; return { id: String(n.id), type: String(n.type), name: String(n.name ?? n.id), config }; }),
      edges: (draft.edges ?? []).map((e, i) => ({ id: `e${i}`, source: e.source, target: e.target, sourceHandle: e.branch === 'true' || e.branch === 'false' ? e.branch : null })),
    }));
    const issues = engine.validate(graph, { mapId: null }).map((issue) => issue.message);
    // Lint warnings (an output or input name that does not exist) get one retry; they never make composing fail, the
    // editor shows any that remain.
    const warnings = attempt === 0 ? engine.lint(graph, Array.isArray(draft.inputs) ? draft.inputs : []).map((issue) => issue.message) : [];
    // A scheduled run has nobody to fill in run inputs (chat preview, 2026-11-13: a weekly summary asked for a ledger URL).
    if (attempt === 0 && draft.trigger?.type === 'schedule') {
      const used = new Set(graph.nodes.flatMap((n) => Object.values(n.config ?? {}).flatMap((v) => typeof v === 'string' ? [...v.matchAll(/\{\{\s*input\.(\w+)/g)].map((m) => m[1]) : [])));
      if (used.size) warnings.push(`定时运行没有人填写运行输入，不要引用 ${[...used].map((k) => `{{input.${k}}}`).join('、')}；SunOS 自己的数据（待办、日记、记账、运动、睡眠、地图）用 data 节点读取，记账用 source=journal、kinds=money`);
    }
    const trigger: WfTrigger = draft.trigger?.type === 'schedule'
      ? { type: 'schedule', cron: draft.trigger.cron ?? '' }
      : { type: 'manual' };
    if (trigger.type === 'schedule' && (!trigger.cron || !validCron(trigger.cron))) {
      issues.push('定时 Cron 表达式无效，请提供有效的五段 Cron；如需手动运行，请将 trigger.type 设为 manual');
    }
    if (!issues.length && !warnings.length) {
      return { name: draft.name, description: draft.description, trigger, inputs: (draft.inputs ?? []).map((i) => ({ ...i, required: i.required ?? false })), graph };
    }
    feedback = `\n\n上一次生成的工作流有这些问题，请修正后重新输出完整 JSON：\n${[...issues, ...warnings].map((issue) => `- ${issue}`).join('\n')}`;
  }
  throw new HttpError(502, 'COMPOSE_FAILED', '模型生成的工作流两次都未通过校验，请把需求描述得更具体，或换一个更强的模型');
}
