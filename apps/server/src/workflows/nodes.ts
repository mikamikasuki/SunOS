import { analyzeStructure, structureMarkdown } from '../thinking/structure.js';
import { compareTwoPaths, twoPathsMarkdown } from '../thinking/two-paths.js';
import { checkMilestones, milestonesMarkdown } from '../thinking/milestones.js';
import { analyzeFirstPrinciples, firstPrinciplesMarkdown } from '../thinking/first-principles.js';
import { adjudicateText, adjudicationText } from '../research/adjudicate.js';
import { localAction } from './local-effects.js';
import { externalAction, externalIdentity } from './external-effects.js';
import { feedBlocks, feedField, feedLink } from '../xml-feed.js';
import { runCode } from './code-process.js';
import { Ajv } from 'ajv';
import { isDirectResponse, redirectFetch } from '../redirect-fetch.js';
import { EffectRejectedError } from '../execution-outcome.js';
import { scoutTemplates } from './scouts.js';
import { addUsage, type AiService, type Usage } from '../ai/index.js';
import { one, rows, type Db } from '../db.js';
import { addDays, HttpError, today } from '../http.js';
import { insertDraft, mapStats, type MapKind, type MapRow, type NodeRow } from '../maps/service.js';
import { render, renderText } from './template.js';
import type { NodeContext, NodeResult, NodeType, OutputField } from './types.js';
import { packNodeTypes } from '../domains/registry.js';
import { toolNodeTypes } from './tool-nodes.js';

const MAX_TEXT = 60_000;

/** Cooperative remote services can deduplicate the same write across retries and continuation runs. */
async function externalHeaders(db: Db, ctx: NodeContext, headers: Record<string, string>) {
  if (!ctx.runId || Object.keys(headers).some((key) => key.toLowerCase() === 'idempotency-key')) return headers;
  const identity = await externalIdentity(db, ctx);
  return { ...headers, 'Idempotency-Key': identity!.key };
}



function htmlToText(html: string): { title: string; text: string } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '';
  const text = html
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
  return { title: decodeEntities(title), text: text.slice(0, MAX_TEXT) };
}

function decodeEntities(s: string) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

async function fetchWithLimit(url: string, init: RequestInit, signal: AbortSignal) {
  if (!/^https?:\/\//i.test(url)) throw new HttpError(400, 'INVALID_URL', `URL 无效：${url || '（空）'}`);
  const response = await redirectFetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), headers: { 'user-agent': 'SunOS/1.0 (+local workflow)', ...(init.headers as Record<string, string> | undefined) } });
  try {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > 5 * 1024 * 1024) throw new HttpError(400, 'RESPONSE_TOO_LARGE', '响应超过 5MB');
    return { response, body: new TextDecoder().decode(buffer) };
  } catch (error) {
    if (isDirectResponse(response) && [401, 403].includes(response.status)) throw new EffectRejectedError(error);
    throw error;
  }
}

function parseFeed(xml: string, limit: number) {
  const blocks = feedBlocks(xml).slice(0, limit);
  const tag = (block: string, name: string) => decodeEntities(feedField(block, name).trim());
  return blocks.map((b) => ({
    title: htmlToText(tag(b, 'title')).text,
    link: tag(b, 'link') || feedLink(b),
    date: tag(b, 'pubDate') || tag(b, 'updated') || tag(b, 'published'),
    summary: htmlToText(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content')).text.slice(0, 800),
  }));
}

function asList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v : v && typeof v === 'object' ? String((v as any).title ?? (v as any).name ?? JSON.stringify(v)) : String(v))).filter(Boolean);
  if (typeof value === 'string') return value.split('\n').map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s*)?/, '').trim()).filter(Boolean);
  return [];
}

const o = (key: string, label: string, kind: 'text' | 'list' | 'number' | 'object' | 'boolean' = 'text') => ({ key, label, kind });

/** Steps that stop the run and wait for the person; the engine handles them instead of calling run(). */
export const waitingTypes = new Set(['ask_user', 'approve']);

export interface WaitQuestion { id: string; label: string; kind: 'choice' | 'text'; options?: string[] }

/** One question per line; 「问题|选项1/选项2」 makes a choice question. At most 5. */
export function parseQuestions(text: unknown): WaitQuestion[] {
  return String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 5).map((line, i) => {
    const [label, choices] = line.split(/[|｜]/);
    const options = (choices ?? '').split(/[/／、]/).map((o) => o.trim()).filter(Boolean).slice(0, 6);
    return { id: `q${i + 1}`, label: label.trim().slice(0, 80), kind: options.length >= 2 ? 'choice' as const : 'text' as const, ...(options.length >= 2 ? { options } : {}) };
  }).filter((q) => q.label);
}

const waitsForPerson = async (): Promise<NodeResult> => { throw new HttpError(400, 'NEEDS_PERSON', '这一步要在运行时由你回答，不能单独测试'); };

/** Builds a JSON Schema from the editor's field list. */
export function schemaFromFields(fields: OutputField[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  const properties: Record<string, unknown> = Object.assign(Object.create(null), extra);
  for (const f of fields) {
    if (!f?.name) continue;
    const description = f.description || f.label || undefined;
    if (f.type === 'number') properties[f.name] = { type: 'number', description };
    else if (f.type === 'boolean') properties[f.name] = { type: 'boolean', description };
    else if (f.type === 'list') properties[f.name] = { type: 'array', items: { type: 'string' }, description };
    else if (f.type === 'objects') {
      const items = (f.itemFields?.length ? f.itemFields : [{ name: 'title', type: 'text' }, { name: 'summary', type: 'text' }]) as { name: string; type: string }[];
      properties[f.name] = {
        type: 'array', description,
        items: { type: 'object', properties: Object.fromEntries(items.map((i) => [i.name, { type: i.type === 'number' ? 'number' : 'string' }])), required: items.map((i) => i.name) },
      };
    } else properties[f.name] = { type: 'string', description };
  }
  return { type: 'object', properties, required: Object.keys(properties) };
}

export function outputSchema(config: Record<string, any>): Record<string, unknown> | undefined {
  if (config.output !== 'json') return undefined;
  if (Array.isArray(config.fields) && config.fields.length) return schemaFromFields(config.fields);
  let schema = config.schema;
  if (schema === undefined || schema === '') return { type: 'object', additionalProperties: true };
  if (typeof schema === 'string') { try { schema = JSON.parse(schema); } catch { throw new HttpError(400, 'INVALID_SCHEMA', '结构化输出的格式定义无效'); } }
  if (schema === true) return {};
  if (schema === false) return { not: {} };
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new HttpError(400, 'INVALID_SCHEMA', '格式定义需要是 JSON Schema 对象或布尔值');
  try { new Ajv({ strict: false, validateFormats: false }).compile(schema); }
  catch (error) { throw new HttpError(400, 'INVALID_SCHEMA', `格式定义无效：${(error as Error).message}`); }
  return schema;
}

// An empty model field ("" from older graphs or a cleared picker) means 「用默认」, like null.
const pickModel = (ctx: NodeContext) => (ctx.node.config.model === '' ? null : ctx.node.config.model) ?? ctx.defaultModel;

/** The map a step acts on: its own setting, else the scout's map. */
function mapIdFor(ctx: NodeContext) {
  return (render(ctx.node.config.mapId, ctx.scope) as string) || ctx.workflow.mapId || null;
}

async function outline(db: Db, mapId: string, rootId?: string | null) {
  const nodes = await rows<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1 ORDER BY position', [mapId]);
  const byParent = new Map<string | null, NodeRow[]>();
  for (const n of nodes) { const siblings = byParent.get(n.parent_id) ?? []; siblings.push(n); byParent.set(n.parent_id, siblings); }
  const label: Record<string, string> = { todo: '', doing: '（进行中）', done: '（已完成）', skipped: '（跳过）' };
  const lines: string[] = [];
  const root = rootId ? nodes.find((n) => n.id === rootId) : null;
  const stack = root ? [{ node: root, depth: 0 }] : (byParent.get(null) ?? []).map((node) => ({ node, depth: 0 })).reverse();
  const visited = new Set<string>();
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    if (visited.has(node.id)) throw new HttpError(400, 'MAP_CYCLE', '地图节点关系存在循环，无法读取大纲');
    visited.add(node.id);
    lines.push(`${'  '.repeat(depth)}- ${node.title}${label[node.status]}${node.due_date ? ` 📅${node.due_date}` : ''}`);
    const children = byParent.get(node.id) ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], depth: depth + 1 });
  }
  return { nodes, text: lines.join('\n') };
}

const modelField = { key: 'model', label: '使用的模型', type: 'model' as const, help: '不选则使用「设置 → 默认模型」' };
const lensField = { key: 'lens', label: '思维模式', type: 'select' as const, default: 'auto', advanced: true, options: [{ value: 'auto', label: '跟随设置（默认孙学）' }, { value: 'none', label: '不使用，普通思考' }], help: '在「设置 → 思维模式」中可以查看孙学的原则与出处' };
const lensOf = (config: Record<string, any>) => (config.lens === 'none' ? 'none' : undefined);
const outputFields = [
  { key: 'output', label: '结果形式', type: 'select' as const, default: 'text', options: [{ value: 'text', label: '一段文字' }, { value: 'json', label: '分成几个字段（方便后面的步骤使用）' }] },
  { key: 'fields', label: '要哪些字段', type: 'fields' as const, showIf: { key: 'output', equals: 'json' } },
];

export function createNodeTypes(db: Db, ai: AiService): NodeType[] {
  return [
    {
      type: 'trigger', label: '开始', description: '流程从这里开始：手动点击运行，或按计划自动运行。', category: 'trigger', icon: 'play',
      fields: [],
      outputs: [o('date', '今天的日期'), o('weekday', '星期几'), o('time', '当前时间'), o('map.title', '所属地图'), o('map.outline', '地图大纲'), o('focus.title', '关注的节点'), o('focus.outline', '关注节点的大纲'), o('mission', '斥候任务')],
      run: async (ctx) => {
        const now = new Date();
        const output: Record<string, unknown> = { date: today(), time: now.toTimeString().slice(0, 5), weekday: ['日', '一', '二', '三', '四', '五', '六'][now.getDay()], input: ctx.scope.input };
        const focusId = typeof ctx.workflow.scout.focusNodeId === 'string' ? ctx.workflow.scout.focusNodeId.trim() : '';
        const needsFocus = ctx.workflow.role === 'scout' && scoutTemplates.find((template) => template.id === ctx.workflow.scout.templateId)?.needsFocus;
        if (!focusId && needsFocus) throw new HttpError(400, 'SCOUT_FOCUS_REQUIRED', '这项斥候需要一个关注节点，请重新选择后运行');
        if (ctx.workflow.mapId) {
          const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [ctx.workflow.mapId]);
          if (map) {
            const full = await outline(db, map.id);
            output.map = { id: map.id, title: map.title, description: map.description, outline: full.text };
            const focus = focusId ? full.nodes.find((n) => n.id === focusId) : null;
            if (focusId && !focus) throw new HttpError(400, 'SCOUT_FOCUS_MISSING', '斥候关注的节点已删除或不属于这张地图，请重新选择节点');
            output.focus = focus
              ? { id: focus.id, title: focus.title, summary: focus.summary, outline: (await outline(db, map.id, focus.id)).text }
              : { id: null, title: map.title, summary: map.description, outline: full.text };
          }
        }
        output.mission = ctx.workflow.scout.mission ?? '';
        return { output };
      },
    },
    {
      type: 'llm', label: 'AI 处理', description: '让 AI 写作、总结、分析或整理信息。', category: 'ai', icon: 'sparkles',
      fields: [
        { key: 'prompt', label: '让 AI 做什么', type: 'template', placeholder: '例如：根据「今日待办」帮我排出今天最重要的三件事' },
        ...outputFields,
        modelField,
        lensField,
        { key: 'system', label: '扮演的角色', type: 'textarea', placeholder: '例如：你是一位严谨的学习教练', advanced: true },
        { key: 'schema', label: '自定义 JSON Schema', type: 'json', advanced: true, showIf: { key: 'output', equals: 'json' }, help: '已添加字段时忽略此项' },
      ],
      outputs: [o('text', 'AI 的回答'), o('data', '各个字段', 'object')],
      run: async (ctx) => {
        const prompt = renderText(ctx.node.config.prompt, ctx.scope);
        if (!prompt.trim()) throw new HttpError(400, 'EMPTY_PROMPT', '还没有告诉 AI 要做什么');
        const schema = outputSchema(ctx.node.config);
        const result = await ai.generate({ feature: 'workflows', lens: lensOf(ctx.node.config), model: pickModel(ctx), system: renderText(ctx.node.config.system, ctx.scope) || undefined, prompt, signal: ctx.signal, ...(schema ? { schema } : {}) });
        return { output: { text: result.text, data: result.json }, usage: result.usage, model: result.model };
      },
    },
    {
      type: 'research', label: '联网研究', description: 'AI 自己上网搜索、阅读多个来源，写出带出处的研究报告。适合了解前沿、核实事实、找资料。', category: 'ai', icon: 'telescope', needsWeb: true,
      fields: [
        { key: 'question', label: '研究什么', type: 'template', placeholder: '例如：{{trigger.map.title}} 领域过去一个月有哪些重要进展？' },
        { key: 'depth', label: '研究深度', type: 'select', default: 'standard', options: [{ value: 'quick', label: '快速（几次搜索）' }, { value: 'standard', label: '标准' }, { value: 'deep', label: '深入（更多来源，更慢）' }] },
        ...outputFields,
        { ...modelField, help: '需要能联网的模型：Claude Code CLI 或 Anthropic API' },
        lensField,
      ],
      outputs: [o('report', '研究报告'), o('sources', '参考来源', 'list'), o('data', '各个字段', 'object')],
      run: async (ctx) => {
        const question = renderText(ctx.node.config.question, ctx.scope);
        if (!question.trim()) throw new HttpError(400, 'EMPTY_PROMPT', '还没有填写要研究什么');
        const turns = { quick: 6, standard: 12, deep: 24 }[ctx.node.config.depth as string] ?? 12;
        const fields: OutputField[] = ctx.node.config.output === 'json' && Array.isArray(ctx.node.config.fields) ? ctx.node.config.fields : [];
        const schema = schemaFromFields(fields, {
          report: { type: 'string', description: 'Markdown 研究报告，关键结论后用 [1][2] 标注来源编号' },
          sources: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, url: { type: 'string' }, date: { type: 'string' } }, required: ['title', 'url'] } },
        });
        const result = await ai.generate({
          feature: 'workflows.research', lens: lensOf(ctx.node.config), model: pickModel(ctx), signal: ctx.signal, web: { maxTurns: turns }, schema, maxTokens: 16000,
          system: `你是一名严谨的研究员。今天是 ${today()}。必须使用网络搜索和阅读网页来回答，优先一手、最新的来源；转述的数字要追到最初是谁测的、怎么测的，有名的媒体或机构也不例外；区分事实与观点，标注不确定之处和信息日期；说某件事「容易、赚钱、前景好」需要离真实结果近、发布方没有利益的证据，并专门搜过反面证据；不要编造来源。用简体中文写作，结构清晰，面向非专业读者先讲结论再讲细节。`,
          prompt: question,
        });
        const json = (result.json ?? {}) as { report?: string; sources?: unknown[] };
        const { report = result.text, sources = [], ...data } = json as Record<string, any>;
        return { output: { report, text: report, sources, data }, usage: result.usage, model: result.model };
      },
    },
    {
      type: 'verify', label: '证据裁决', description: '把一段报告或回答里的关键说法逐条追问：最初是谁测的、什么时候测的、说话人有没有利益、有没有反面证据。乐观说法要求更严。放在「联网研究」和写作之间，后面的步骤只把经得起检验的说法当事实。', category: 'ai', icon: 'scale', needsWeb: true,
      fields: [
        { key: 'text', label: '要检验的内容', type: 'template', placeholder: '例如：{{research.report}}' },
        { key: 'question', label: '它想回答的问题（可选）', type: 'template', placeholder: '例如：{{trigger.question}}' },
        { ...modelField, help: '需要能联网的模型：Claude Code CLI 或 Anthropic API' },
      ],
      outputs: [o('text', '裁决结果（给后面的步骤用）'), o('claims', '逐条结论', 'list'), o('rejected', '经不起检验的说法', 'list'), o('worstCase', '较坏情况'), o('summary', '结论')],
      run: async (ctx) => {
        const text = renderText(ctx.node.config.text, ctx.scope);
        if (!text.trim()) throw new HttpError(400, 'EMPTY_PROMPT', '还没有选择要检验的内容');
        const a = await adjudicateText(ai, { text, question: renderText(ctx.node.config.question, ctx.scope), model: pickModel(ctx), signal: ctx.signal });
        const { usage, model, ...adjudication } = a;
        return {
          output: {
            text: adjudicationText(adjudication, { compact: true }).trim(),
            claims: adjudication.claims.map((c) => ({ claim: c.claim, status: c.status, finding: c.finding, producer: c.producer, measuredAt: c.measuredAt, stake: Boolean(c.stake) })),
            rejected: adjudication.claims.filter((c) => c.status === 'unreliable').map((c) => c.claim),
            worstCase: adjudication.worstCase, summary: adjudication.summary, baseRate: adjudication.baseRate,
          },
          usage: usage as any, model: model as any,
        };
      },
    },
    {
      // The shared first-principles agent (decompose → theory search → lenses → essence → rebuild → review) as a step,
      // e.g. after 联网研究 and 证据裁决.
      type: 'first_principles', label: '第一性原理分析', description: '把一个问题拆到不能再拆的事实和基本量，检验常见说法；在各个学科里检索需要的理论，逐个用到这件事上，把理论串成因果链拆到本质；从本质推出结论、利弊账本和往后几步的影响，再回到原来的需求给出做法，最后由另一轮审查找漏洞。可以把上面步骤的研究结果作为已知信息。', category: 'ai', icon: 'atom',
      fields: [
        { key: 'question', label: '要分析的问题', type: 'template', placeholder: '例如：现在开一家社区咖啡店能不能一年回本' },
        { key: 'context', label: '已知信息（可选）', type: 'template', placeholder: '例如：{{research.report}}', help: '上面步骤查到的事实和数据，分析会引用它们并注明出处' },
        { key: 'web', label: '检索理论时允许联网核对出处（更慢、更贵）', type: 'boolean', default: false, advanced: true },
        modelField,
      ],
      outputs: [o('text', '分析结果（Markdown）'), o('conclusion', '审查后的结论'), o('firstStep', '先做的一步'), o('data', '完整的结构化结果', 'object')],
      run: async (ctx) => {
        const question = renderText(ctx.node.config.question, ctx.scope).trim();
        if (!question) throw new HttpError(400, 'EMPTY_QUESTION', '还没有写要分析的问题');
        const result = await analyzeFirstPrinciples(ai, { topic: question, context: renderText(ctx.node.config.context, ctx.scope), feature: 'workflows.firstPrinciples', model: pickModel(ctx), signal: ctx.signal, web: Boolean(ctx.node.config.web) });
        return { output: { text: firstPrinciplesMarkdown(result), conclusion: result.review.verdict || result.conclusion, firstStep: result.firstStep, data: result }, usage: result.usage };
      },
    },
    {
      type: 'structure_analysis', label: '结构分析', description: '画出一件事背后的参与者和激励、规则、技术成本曲线、资本流向和人群变化，推出谁受益、谁受损，以及顺着结构走的一步。每个推论都要引用它依据的结构要素。', category: 'ai', icon: 'network',
      fields: [
        { key: 'topic', label: '要分析的话题', type: 'template', placeholder: '例如：AI 编程工具对初级程序员岗位的影响' },
        { key: 'context', label: '已知信息（可选）', type: 'template', placeholder: '例如：{{research.report}}', help: '上面步骤查到的事实和数据，会作为结构要素的依据' },
        modelField,
      ],
      outputs: [o('text', '分析结果（Markdown）'), o('shifts', '结构性变化', 'list'), o('forYou', '对你意味着什么'), o('move', '顺着结构走的一步'), o('data', '完整的结构化结果', 'object')],
      run: async (ctx) => {
        const topic = renderText(ctx.node.config.topic, ctx.scope).trim();
        if (!topic) throw new HttpError(400, 'EMPTY_TOPIC', '还没有写要分析的话题');
        const result = await analyzeStructure(ai, { topic, context: renderText(ctx.node.config.context, ctx.scope), feature: 'workflows.structure', model: pickModel(ctx), signal: ctx.signal });
        return { output: { text: structureMarkdown(result), shifts: result.shifts.map((x) => `${x.change}（受益：${x.winners}；受损：${x.losers}）`), forYou: result.forYou, move: result.move, data: result }, usage: result.usage };
      },
    },
    {
      type: 'two_paths', label: '两条路对比', description: '对一个要做的选择，并排给出多数人的选择和按孙学原则的选择：各自为什么这样选、推演到什么结果、好处和代价，以及什么情况下常规选择反而更好。两边都必须有好处和代价，否则不通过。', category: 'ai', icon: 'network',
      fields: [
        { key: 'question', label: '要做的选择', type: 'template', placeholder: '例如：工作三年，要不要辞职读全日制 MBA' },
        { key: 'context', label: '情况和已知信息（可选）', type: 'template', placeholder: '例如：{{research.report}}', help: '这个人的处境，或上面步骤查到的事实' },
        modelField,
      ],
      outputs: [o('text', '对比结果（Markdown）'), o('conventional', '传统路径的选择'), o('sunxue', '孙学路径的选择'), o('difference', '关键分歧'), o('firstStep', '本周的最小一步'), o('data', '完整的结构化结果', 'object')],
      run: async (ctx) => {
        const question = renderText(ctx.node.config.question, ctx.scope).trim();
        if (!question) throw new HttpError(400, 'EMPTY_QUESTION', '还没有写要做的选择');
        const result = await compareTwoPaths(ai, { question, context: renderText(ctx.node.config.context, ctx.scope), feature: 'workflows.structure', model: pickModel(ctx), signal: ctx.signal });
        return { output: { text: twoPathsMarkdown(result), conventional: result.conventional.choice, sunxue: result.sunxue.choice, difference: result.difference, firstStep: result.firstStep, data: result }, usage: result.usage };
      },
    },
    {
      type: 'milestone_check', label: '里程碑对照', description: '拿一张人生规划地图里定下的「怎么知道走对了」和风险的早期信号，对照最近 30 天的待办和日记：哪些达到、哪些落后、哪些没有记录。每个判定都必须引用记录原文，引用不到的一律算「没有记录」。', category: 'ai', icon: 'list-checks',
      fields: [
        { key: 'mapId', label: '哪张人生规划地图', type: 'map' },
        modelField,
      ],
      outputs: [o('text', '对照结果（Markdown）'), o('behind', '落后和没有记录的信号数', 'number'), o('warnings', '已出现的风险信号数', 'number'), o('data', '完整的结构化结果', 'object')],
      run: async (ctx) => {
        const mapId = mapIdFor(ctx);
        if (!mapId) throw new HttpError(400, 'NO_MAP', '还没有选择要对照的人生规划地图');
        const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
        if (!map) throw new HttpError(404, 'MAP_NOT_FOUND', '找不到这张地图');
        const life = (map.meta as any)?.life;
        const signals: string[] = Array.isArray(life?.signals) ? life.signals.filter((x: unknown) => typeof x === 'string' && x.trim()).slice(0, 8) : [];
        if (!signals.length) throw new HttpError(400, 'NO_SIGNALS', '这张地图没有「怎么知道走对了」，只有人生规划地图才能做里程碑对照');
        const risks = (Array.isArray(life?.risks) ? life.risks : []).filter((r: any) => r?.risk && r?.signal).slice(0, 8).map((r: any) => ({ risk: String(r.risk), signal: String(r.signal), response: String(r.response ?? '') }));
        // The month's records: to-dos of this map (finished and open) and journal entries; what the verdicts may quote.
        const tasks = await rows<{ title: string; status: string; completed_at: string | null; notes: string }>(db, "SELECT title, status, completed_at, notes FROM tasks WHERE map_id=$1 AND (completed_at > now() - interval '30 days' OR status='todo') ORDER BY completed_at DESC NULLS LAST LIMIT 60", [mapId]);
        const journal = await rows<{ entry_date: string; kind: string; title: string; body: string }>(db, "SELECT entry_date::text AS entry_date, kind, title, body FROM journal_entries WHERE entry_date > ($1::date - 30) AND kind IN ('note','reflection','workout','money') ORDER BY entry_date DESC LIMIT 80", [today()]);
        const records = [
          ...tasks.map((t) => `${t.status === 'done' ? '完成' : '未完成'}：${t.title}${t.notes ? `（${t.notes.slice(0, 120)}）` : ''}`),
          ...journal.map((j) => `${j.entry_date} ${j.title}：${j.body.replace(/\s+/g, ' ').slice(0, 300)}`),
        ].join('\n');
        const result = await checkMilestones(ai, { goal: map.title, signals, risks, records, feature: 'workflows', model: pickModel(ctx), signal: ctx.signal });
        return { output: { text: milestonesMarkdown(map.title, result), behind: result.signals.filter((x) => x.status !== 'reached').length, warnings: result.warnings.length, data: result }, usage: result.usage };
      },
    },
    {
      type: 'common_factors', label: '地图之间的共同点', description: '读你正在做的几张地图，找出在两张以上地图里都出现的约束、假设、资源或风险：一个共同的瓶颈，改善它能同时推进几件事。每个共同点都必须从每张相关地图里引用原话，否则不算。', category: 'ai', icon: 'network',
      fields: [modelField],
      outputs: [o('text', '共同点（Markdown）'), o('count', '找到几个', 'number'), o('data', '完整的结构化结果', 'object')],
      run: async (ctx) => {
        // The same path as the maps page (lock, duplicate check, storing); with too few maps it returns an empty result
        // and leaves the stored one alone.
        const { runCommonFactors } = await import('../maps/common-factors.js');
        const { commonFactorsMarkdown } = await import('../thinking/common-factors.js');
        const result = await runCommonFactors(db, ai, pickModel(ctx), { feature: 'workflows', signal: ctx.signal, quiet: true });
        return { output: { text: commonFactorsMarkdown(result), count: result.factors.length, data: result }, usage: result.usage };
      },
    },
    {
      type: 'foreach', label: '逐项处理', description: '对一个列表里的每一项分别让 AI 处理一次，例如给每个知识点写一段讲解。', category: 'ai', icon: 'repeat',
      fields: [
        { key: 'list', label: '处理哪个列表', type: 'template', placeholder: '从上面的步骤选择一个列表' },
        { key: 'prompt', label: '对每一项做什么', type: 'template', placeholder: '例如：用三句话解释「{{item}}」，并举一个生活中的例子' },
        ...outputFields,
        { key: 'limit', label: '最多处理几项', type: 'number', default: 10 },
        { key: 'web', label: '允许联网搜索（更慢、更贵）', type: 'boolean', default: false, advanced: true },
        modelField,
        lensField,
      ],
      outputs: [o('results', '每一项的结果', 'list'), o('text', '合并后的文字'), o('count', '处理了几项', 'number')],
      run: async (ctx) => {
        const raw = render(ctx.node.config.list, ctx.scope);
        const list: unknown[] = Array.isArray(raw) ? raw : asList(raw);
        const limit = Math.min(Math.max(Number(ctx.node.config.limit ?? 10), 1), 50);
        const items = list.slice(0, limit);
        const schema = outputSchema(ctx.node.config);
        const results: unknown[] = new Array(items.length);
        const usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
        let model;
        let next = 0;
        const controller = new AbortController();
        const signal = AbortSignal.any([ctx.signal, controller.signal]);
        const worker = async () => {
          while (next < items.length) {
            if (signal.aborted) return;
            const i = next++;
            const scope = { ...ctx.scope, item: items[i], index: i + 1 };
            const result = await ai.generate({
              feature: 'workflows', lens: lensOf(ctx.node.config), model: pickModel(ctx), prompt: renderText(ctx.node.config.prompt, scope), signal,
              ...(schema ? { schema } : {}), ...(ctx.node.config.web ? { web: { maxTurns: 6 } } : {}),
            });
            results[i] = schema ? result.json : result.text;
            Object.assign(usage, addUsage(usage, result.usage));
            model = result.model;
          }
        };
        let failed = false;
        let firstError: unknown;
        await Promise.allSettled(Array.from({ length: Math.min(3, items.length) }, async () => {
          try { await worker(); }
          catch (error) { if (!failed) { failed = true; firstError = error; } controller.abort(); }
        }));
        if (failed) throw firstError;
        if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
        const name = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' ? String((v as any).title ?? (v as any).name ?? '') : String(v));
        const text = items.map((item, i) => `### ${name(item)}\n\n${typeof results[i] === 'string' ? results[i] : JSON.stringify(results[i], null, 2)}`).join('\n\n');
        return { output: { results, text, count: items.length }, usage, model };
      },
    },
    {
      type: 'data', label: '读取我的数据', description: '读取待办、日记、地图或待复习的知识点，交给后面的步骤使用。', category: 'data', icon: 'database',
      fields: [
        {
          key: 'source', label: '读取什么', type: 'select', default: 'tasks_due', options: [
            { value: 'tasks_due', label: '今天及逾期的待办' }, { value: 'tasks_completed', label: '最近完成的待办' }, { value: 'tasks_open', label: '全部未完成待办' },
            { value: 'journal', label: '日记' }, { value: 'maps_progress', label: '所有地图的进度' }, { value: 'map_outline', label: '一张地图的大纲' },
            { value: 'map_unlearned', label: '地图里还没掌握的知识点' }, { value: 'reviews_due', label: '今天该复习的知识点' }, { value: 'inbox', label: '收件箱未读消息' }, { value: 'stalled', label: '拖着没进展的事（待办和地图）' }, { value: 'beliefs_due', label: '判断簿里 7 天内要复查的判断' }, { value: 'health', label: '健康数据汇总（饮食、运动、睡眠、心率、体重）' },
            { value: 'body_signals', label: '身体信号：和我自己的基线、目标相比有没有偏离（由代码计算）' }, { value: 'value_week', label: '这一周完成的事：复利、维护、消耗各多少（由代码计算）' }, { value: 'money_month', label: '最近 30 天的钱和上个月比（由代码计算）' }, { value: 'maps_stale', label: '结论已经过期的地图' }, { value: 'beliefs_open', label: '判断簿里还没有结论的判断' }, { value: 'lessons_broken', label: '被反复违反的复盘规则' },
          ],
        },
        { key: 'days', label: '最近几天', type: 'number', default: 7, showIf: { key: 'source', equals: ['tasks_completed', 'journal', 'health'] } },
        { key: 'kinds', label: '只看这些类型', type: 'select', default: '', showIf: { key: 'source', equals: 'journal' }, options: [
          { value: '', label: '全部' }, { value: 'money', label: '记账（金额、分类）' }, { value: 'workout', label: '运动' }, { value: 'meal,sleep,workout,mood', label: '饮食、睡眠、运动、心情' }, { value: 'note,reflection', label: '笔记和复盘' },
        ] },
        { key: 'mapId', label: '哪张地图', type: 'map', showIf: { key: 'source', equals: ['map_outline', 'map_unlearned'] }, help: '斥候不选则使用自己的地图' },
      ],
      outputs: [o('text', '内容（文字）'), o('items', '内容（列表）', 'list'), o('count', '条数', 'number')],
      run: async (ctx) => {
        const { node } = ctx;
        const source = node.config.source ?? 'tasks_due';
        const days = Math.min(Math.max(Number(node.config.days ?? 7), 1), 365);
        const now = today();
        let items: any[] = [];
        let text = '';
        if (source === 'tasks_due' || source === 'tasks_open') {
          items = await rows(db, `SELECT t.title, t.due_date AS "dueDate", t.priority, m.title AS "map" FROM tasks t LEFT JOIN maps m ON m.id=t.map_id WHERE t.status='todo' ${source === 'tasks_due' ? 'AND t.due_date <= $1' : 'AND $1::date IS NOT NULL'} ORDER BY t.due_date NULLS LAST, t.priority DESC LIMIT 100`, [now]);
          text = items.map((t) => `- ${t.title}${t.dueDate ? `（截止 ${t.dueDate}${t.dueDate < now ? '，已逾期' : ''}）` : ''}${t.map ? ` · ${t.map}` : ''}`).join('\n');
        } else if (source === 'tasks_completed') {
          items = await rows(db, `SELECT title, completed_at::date AS date FROM tasks WHERE status='done' AND completed_at > now() - ($1 || ' days')::interval ORDER BY completed_at DESC LIMIT 200`, [String(days)]);
          text = items.map((t) => `- ${t.date} ${t.title}`).join('\n');
        } else if (source === 'journal') {
          const kinds = String(node.config.kinds ?? '').split(',').map((k) => k.trim()).filter(Boolean);
          items = await rows(db, `SELECT entry_date AS date, kind, title, body, data FROM journal_entries WHERE entry_date BETWEEN $1 AND $2 ${kinds.length ? 'AND kind = ANY($3)' : ''} ORDER BY entry_date DESC, created_at DESC`, kinds.length ? [addDays(now, -(days - 1)), now, kinds] : [addDays(now, -(days - 1)), now]);
          text = items.map((e) => `- ${e.date} [${e.kind}] ${e.title} ${e.body}`.trim() + (Object.keys(e.data ?? {}).length ? ` ${JSON.stringify(e.data)}` : '')).join('\n');
        } else if (source === 'maps_progress') {
          const maps = await rows<MapRow>(db, 'SELECT * FROM maps WHERE NOT archived ORDER BY updated_at DESC LIMIT 20');
          const stats = await mapStats(db, maps.map((m) => m.id));
          items = maps.map((m) => ({ title: m.title, kind: m.kind, ...stats.get(m.id) }));
          text = items.map((m) => `- ${m.title}（${m.kind === 'life' ? '人生规划' : m.kind === 'knowledge' ? '知识地图' : '思维导图'}）进度 ${m.percent}%，进行中 ${m.doing} 项，7 天内到期 ${m.dueSoon} 项`).join('\n');
        } else if (source === 'map_outline' || source === 'map_unlearned') {
          const mapId = mapIdFor(ctx);
          if (!mapId) throw new HttpError(400, 'MAP_REQUIRED', '请选择要读取的地图');
          const result = await outline(db, mapId);
          if (source === 'map_outline') {
            items = result.nodes.map((n) => ({ id: n.id, title: n.title, status: n.status, kind: n.kind }));
            text = result.text;
          } else {
            items = result.nodes.filter((n) => n.parent_id && n.kind === 'concept' && n.status !== 'done' && n.status !== 'skipped').map((n) => ({ id: n.id, title: n.title, summary: n.summary }));
            text = items.map((n) => `- [${n.id}] ${n.title}${n.summary ? `：${n.summary}` : ''}`).join('\n');
          }
        } else if (source === 'stalled') {
          // Candidates for a stop-loss look: open to-dos older than 30 days or overdue by more than 14, and maps with no
          // change for 14 days that are not finished. Age is stated so the review can ask "worth it from today?".
          const tasks = await rows<{ title: string; age: number; overdue: number | null; map: string | null }>(db, `SELECT t.title, (current_date - t.created_at::date) AS age, CASE WHEN t.due_date < current_date THEN current_date - t.due_date END AS overdue, m.title AS map
            FROM tasks t LEFT JOIN maps m ON m.id=t.map_id WHERE t.status='todo' AND t.kind IN ('todo','deadline') AND (t.created_at < now() - interval '30 days' OR t.due_date < current_date - 14) ORDER BY t.created_at LIMIT 30`);
          const maps = await rows<MapRow>(db, "SELECT * FROM maps WHERE NOT archived AND updated_at < now() - interval '14 days' ORDER BY updated_at LIMIT 10");
          const stats = await mapStats(db, maps.map((m) => m.id));
          const idle = maps.map((m) => ({ title: m.title, idle: Math.floor((Date.now() - new Date(m.updated_at).getTime()) / 86_400_000), percent: stats.get(m.id)?.percent ?? 0 })).filter((m) => m.percent < 100);
          items = [...tasks.map((t) => ({ type: 'task', ...t })), ...idle.map((m) => ({ type: 'map', ...m }))];
          text = [...tasks.map((t) => `- 待办「${t.title}」：已经拖了 ${t.age} 天${t.overdue ? `，逾期 ${t.overdue} 天` : ''}${t.map ? ` · ${t.map}` : ''}`), ...idle.map((m) => `- 地图「${m.title}」：${m.idle} 天没有进展，完成 ${m.percent}%`)].join('\n');
        } else if (source === 'body_signals') {
          // Deviations from the person's own baseline and targets, computed by code (health/signals.ts). `count` is the
          // number of things worth a message, so a flow can stay silent on a normal day.
          const { personalSignals } = await import('../routes/training.js');
          const { signalsText } = await import('../health/signals.js');
          const sig = await personalSignals(db);
          const names: Record<string, string> = { restingHr: '静息心率', hrv: '心率变异性', sleep: '睡眠', steps: '步数' };
          items = [
            ...sig.deviations.filter((d) => d.state === 'worse').map((d) => ({ type: 'deviation', name: names[d.metric], recent: d.recent, baseline: d.baseline })),
            ...(sig.sleepDebt.state === 'debt' ? [{ type: 'sleep_debt', hours: sig.sleepDebt.debtHours, nights: sig.sleepDebt.nights, target: sig.sleepDebt.target }] : []),
            ...(sig.protein.state === 'low' ? [{ type: 'protein', average: sig.protein.average, target: sig.protein.target, daysMet: sig.protein.daysMet, days: sig.protein.days }] : []),
          ];
          text = [signalsText(sig),
            sig.sleepDebt.state === 'debt' ? `睡眠欠账：最近 ${sig.sleepDebt.nights} 晚比你的目标（每晚 ${sig.sleepDebt.target} 小时）一共少睡 ${sig.sleepDebt.debtHours} 小时；接下来 ${sig.sleepDebt.repayNights} 晚每晚早睡一小时能补回来。` : '',
            sig.protein.state === 'low' ? `蛋白质：有记录的 ${sig.protein.days} 天里 ${sig.protein.daysMet} 天达到目标（${sig.protein.target} 克），平均每天差 ${sig.protein.shortPerDay} 克。` : '',
          ].filter(Boolean).join('\n');
        } else if (source === 'value_week' || source === 'money_month' || source === 'maps_stale') {
          // Summaries computed by code (insights.ts); `count` is 0 when there is nothing worth a message.
          const insights = await import('./insights.js');
          const summary = source === 'value_week'
            ? insights.valueWeek(await rows<any>(db, "SELECT title, map_id, kind, meta, completed_at FROM tasks WHERE status='done' AND completed_at > now() - interval '14 days'"))
            : source === 'money_month'
              ? insights.moneyMonth(await rows<any>(db, "SELECT entry_date::text AS entry_date, data FROM journal_entries WHERE kind='money' AND entry_date > ($1::date - 60)", [now]), now)
              : insights.staleMaps(await rows<any>(db, "SELECT id, title, kind, meta, created_at FROM maps WHERE NOT archived AND kind IN ('knowledge','life')"));
          return { output: { items: summary.items, text: summary.text, count: summary.count } };
        } else if (source === 'beliefs_open') {
          items = await rows(db, `SELECT id, statement, conditions, confidence, probability, recheck_on::text AS "recheckOn" FROM beliefs WHERE status='active' ORDER BY recheck_on NULLS LAST, created_at DESC LIMIT 15`);
          text = items.map((b, i) => `${i + 1}. 「${b.statement}」（${b.probability != null ? `当时给 ${Math.round(Number(b.probability) * 100)}%` : `可信度${b.confidence}`}）${b.conditions ? `；改主意的条件：${b.conditions}` : '；没有写改主意的条件'}`).join('\n');
        } else if (source === 'lessons_broken') {
          // Rules from daily reviews that later reviews recorded as broken again, twice or more, with the day's own words.
          const repeats = await rows<{ day: string; repeat: { rule?: string; evidence?: string } }>(db, "SELECT entry_date::text AS day, data->'repeat' AS repeat FROM journal_entries WHERE kind='reflection' AND data ? 'repeat' ORDER BY entry_date DESC LIMIT 300");
          const by = new Map<string, { rule: string; broken: number; last: string; evidence: string }>();
          for (const r of repeats) {
            if (!r.repeat || typeof r.repeat.rule !== 'string') continue;
            const cur = by.get(r.repeat.rule);
            if (cur) cur.broken++; else by.set(r.repeat.rule, { rule: r.repeat.rule, broken: 1, last: r.day, evidence: String(r.repeat.evidence ?? '') });
          }
          items = [...by.values()].filter((x) => x.broken >= 2).sort((a, b) => b.broken - a.broken).slice(0, 10);
          text = items.map((x) => `- 「${x.rule}」又犯了 ${x.broken} 次，最近一次 ${x.last}：「${x.evidence}」`).join('\n');
        } else if (source === 'beliefs_due') {
          // Judgments coming due within a week, with what would change them, so the check happens with the condition in view.
          items = await rows(db, `SELECT id, statement, conditions, confidence, recheck_on::text AS "recheckOn" FROM beliefs WHERE status='active' AND recheck_on IS NOT NULL AND recheck_on <= ($1::date + 7) ORDER BY recheck_on LIMIT 30`, [now]);
          text = items.map((b) => `- ${b.recheckOn}${b.recheckOn <= now ? '（已到期）' : ''}「${b.statement}」（可信度${b.confidence}）${b.conditions ? `；改主意的条件：${b.conditions}` : ''}`).join('\n');
        } else if (source === 'reviews_due') {
          items = await rows(db, `SELECT n.id, n.title, n.summary, m.title AS map FROM map_nodes n JOIN maps m ON m.id=n.map_id WHERE m.kind='knowledge' AND n.data ? 'review' AND (n.data->'review'->>'due') <= $1 ORDER BY n.data->'review'->>'due', n.created_at, n.id`, [now]);
          text = items.map((n) => `- ${n.title}（${n.map}）${n.summary ? `：${n.summary}` : ''}`).join('\n');
        } else if (source === 'health') {
          const { healthSummaryText, aggregateDays } = await import('../routes/health.js');
          items = await aggregateDays(db, addDays(now, -(days - 1)), now);
          text = await healthSummaryText(db, days);
        } else if (source === 'inbox') {
          items = await rows(db, 'SELECT title, body, created_at AS "createdAt" FROM inbox_items WHERE read_at IS NULL ORDER BY created_at DESC LIMIT 30');
          text = items.map((i) => `- ${i.title}`).join('\n');
        }
        return { output: { items, text: text || '（无）', count: items.length } };
      },
    },
    {
      type: 'http', label: '读取网页', description: '打开一个网址，取出网页正文；也可以调用其他服务的接口。', category: 'data', icon: 'globe',
      fields: [
        { key: 'url', label: '网址', type: 'template', placeholder: 'https://…' },
        { key: 'method', label: '请求方式', type: 'select', default: 'GET', advanced: true, options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ value: m, label: m })) },
        { key: 'headers', label: '请求头', type: 'keyvalue', advanced: true },
        { key: 'body', label: '请求内容', type: 'template', advanced: true, showIf: { key: 'method', equals: ['POST', 'PUT', 'PATCH'] } },
      ],
      outputs: [o('title', '网页标题'), o('text', '网页正文'), o('data', '接口返回的数据', 'object'), o('status', '状态码', 'number')],
      run: async ({ node, scope, signal, ...rest }) => {
        const url = renderText(node.config.url, scope).trim();
        const method = node.config.method ?? 'GET';
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(node.config.headers ?? {})) if (k) headers[k] = renderText(v, scope);
        const body = ['POST', 'PUT', 'PATCH'].includes(method) ? renderText(node.config.body, scope) : undefined;
        if (body && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['content-type'] = body.trim().startsWith('{') ? 'application/json' : 'text/plain';
        const requestHeaders = ['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase()) ? headers : await externalHeaders(db, { node, scope, signal, ...rest }, headers);
        const perform = async (): Promise<NodeResult> => {
          const { response, body: raw } = await fetchWithLimit(url, { method, headers: requestHeaders, body }, signal);
          const type = response.headers.get('content-type') ?? '';
          let data: unknown = null;
          let title = '';
          let text = raw.slice(0, MAX_TEXT);
          if (type.includes('json')) { try { data = JSON.parse(raw); } catch {} }
          else if (type.includes('html')) ({ title, text } = htmlToText(raw));
          if (!response.ok) {
            const error = new HttpError(502, 'HTTP_FAILED', `打开网址失败（${response.status}）：${text.slice(0, 200)}`);
            if (isDirectResponse(response) && [401, 403].includes(response.status)) throw new EffectRejectedError(error);
            throw error;
          }
          return { output: { status: response.status, title, text, data } };
        };
        return ['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase()) ? perform() : externalAction(db, { node, scope, signal, ...rest }, { url, method, headers: requestHeaders, body }, perform);
      },
    },
    {
      type: 'rss', label: 'RSS 订阅', description: '读取博客、新闻站的 RSS 订阅，拿到最新文章。', category: 'data', icon: 'rss',
      fields: [
        { key: 'url', label: '订阅地址（每行一个）', type: 'template', placeholder: 'https://example.com/feed.xml' },
        { key: 'limit', label: '每个订阅取几篇', type: 'number', default: 10 },
      ],
      outputs: [o('text', '文章列表（文字）'), o('items', '文章列表', 'list'), o('count', '篇数', 'number')],
      run: async ({ node, scope, signal }) => {
        const urls = asList(renderText(node.config.url, scope));
        const limit = Math.min(Math.max(Number(node.config.limit ?? 10), 1), 50);
        const items: ReturnType<typeof parseFeed> = [];
        for (const url of urls.slice(0, 10)) {
          const { response, body } = await fetchWithLimit(url, {}, signal);
          if (!response.ok) throw new HttpError(502, 'FEED_FAILED', `订阅源 ${url} 打不开（${response.status}）`);
          items.push(...parseFeed(body, limit));
        }
        return { output: { items, count: items.length, text: items.map((i, n) => `${n + 1}. ${i.title}\n   ${i.link}\n   ${i.summary.slice(0, 300)}`).join('\n') } };
      },
    },
    {
      type: 'condition', label: '如果…', description: '满足条件时走「是」，否则走「否」。另一边的步骤不会执行。', category: 'logic', icon: 'split',
      fields: [
        { key: 'left', label: '检查', type: 'template', placeholder: '选择上面步骤的一个结果，例如「待复习 · 条数」' },
        { key: 'operator', label: '条件', type: 'select', default: 'not_empty', options: [
          { value: 'not_empty', label: '有内容' }, { value: 'empty', label: '没有内容' }, { value: 'contains', label: '包含' }, { value: 'equals', label: '等于' },
          { value: 'gt', label: '大于' }, { value: 'lt', label: '小于' }, { value: 'matches', label: '符合正则表达式' },
        ] },
        { key: 'right', label: '比较的值', type: 'text', showIf: { key: 'operator', equals: ['contains', 'equals', 'gt', 'lt', 'matches'] } },
      ],
      outputs: [o('result', '是否满足', 'boolean')], branches: ['true', 'false'],
      run: async ({ node, scope }) => {
        const operator = node.config.operator ?? 'not_empty';
        const validOperators = ['not_empty', 'empty', 'contains', 'equals', 'gt', 'lt', 'matches'];
        if (!validOperators.includes(operator)) {
          throw new HttpError(400, 'CONDITION_OPERATOR', `条件运算方式「${String(operator)}」无效，请重新选择：${validOperators.join('、')}`);
        }
        const value = render(node.config.left, scope);
        const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
        const right = String(node.config.right ?? '');
        const empty = value === undefined || value === null || value === '' || value === '（无）' || (Array.isArray(value) && !value.length);
        let result: boolean;
        switch (operator) {
          case 'not_empty': result = !empty; break;
          case 'empty': result = empty; break;
          case 'contains': result = text.includes(right); break;
          case 'equals': result = text.trim() === right.trim(); break;
          case 'gt':
          case 'lt': {
            const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
            const comparison = right.trim() ? Number(right) : NaN;
            if (!Number.isFinite(number) || !Number.isFinite(comparison)) throw new HttpError(400, 'CONDITION_NUMBER', '数字比较缺少有效数值');
            result = operator === 'gt' ? number > comparison : number < comparison;
            break;
          }
          case 'matches':
            try { result = new RegExp(right, 'i').test(text); }
            catch { throw new HttpError(400, 'CONDITION_REGEX', '正则表达式无效'); }
            break;
          // The operator is checked above so an unknown value cannot fall through
          // to a branch; keep this defensive case for future operator changes.
          default: throw new HttpError(400, 'CONDITION_OPERATOR', `条件运算方式「${String(operator)}」无效，请重新选择`);
        }
        return { output: { result, value }, branch: result ? 'true' : 'false' };
      },
    },
    {
      type: 'ask_user', label: '问我', description: '运行到这里先停下，在收件箱里问你几个问题；你回答后流程接着跑，后面的步骤可以用你的回答。', category: 'logic', icon: 'message-circle-question',
      fields: [
        { key: 'prompt', label: '给你看的说明', type: 'template', placeholder: '例如：本周复盘草稿如下，补充几句再发：{{draft.text}}' },
        { key: 'questions', label: '要问的问题', type: 'textarea', placeholder: '每行一个问题；选择题写成「问题|选项1/选项2」，例如：\n这周最大的收获是什么？\n下周重点|工作/学习/健康' },
        { key: 'timeoutHours', label: '最多等几小时', type: 'number', default: 72, advanced: true, help: '超时后不能再回答，流程停在这一步' },
      ],
      outputs: [o('text', '我的回答（文字）'), o('answers', '我的回答（按问题）', 'object')],
      run: waitsForPerson,
    },
    {
      type: 'approve', label: '等我确认', description: '运行到这里先停下，把内容发到收件箱等你确认；确认走「是」，拒绝走「否」。适合放在发消息、写入外部服务之前。', category: 'logic', icon: 'shield-check',
      fields: [
        { key: 'content', label: '要你确认的内容', type: 'template', placeholder: '例如：将发送到飞书的内容：{{summary.text}}' },
        { key: 'timeoutHours', label: '最多等几小时', type: 'number', default: 72, advanced: true, help: '超时后不能再确认，流程停在这一步' },
      ],
      outputs: [o('result', '是否确认', 'boolean'), o('comment', '我的备注')], branches: ['true', 'false'],
      run: waitsForPerson,
    },
    {
      type: 'text', label: '组合文字', description: '把上面几个步骤的结果拼成一段文字，例如一封报告的正文。', category: 'logic', icon: 'text',
      fields: [{ key: 'template', label: '内容', type: 'template', placeholder: '可以直接写字，并插入上面步骤的结果' }],
      outputs: [o('text', '组合后的文字')],
      run: async ({ node, scope }) => ({ output: { text: renderText(node.config.template, scope) } }),
    },
    {
      type: 'code', label: '代码（高级）', description: '用 JavaScript 加工数据，适合会编程的用户。nodes.<步骤ID> 是上面步骤的结果，return 的值就是输出。', category: 'logic', icon: 'code',
      fields: [{ key: 'code', label: 'JavaScript', type: 'code', default: '// nodes.<步骤ID> 是上面步骤的结果\nreturn { value: nodes.trigger.date };' }, { key: 'executionMode', label: '执行环境', type: 'select', default: 'transform', advanced: true, options: [{ value: 'transform', label: '数据转换（独立解释器）' }, { value: 'local', label: '本机脚本（授权 Node 能力）' }], help: '本机脚本可访问当前账号文件、网络与进程；只有你明确选择时启用。自动生成或修改的脚本使用数据转换模式。' }],
      outputs: [o('value', '返回值', 'object'), o('text', '返回值（文字）')],
      run: async ({ node, scope, signal, ...rest }) => {
        const perform = async (): Promise<NodeResult> => {
          const value = await runCode(node.config.code ?? '', scope, signal, node.config.executionMode === 'local' ? 'local' : 'transform') as any;
          const output = value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : { value };
          if (output.text === undefined) output.text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
          return { output };
        };
        return node.config.executionMode === 'local'
          ? externalAction(db, { node, scope, signal, ...rest }, { kind: 'local-code', code: node.config.code ?? '', input: scope.input }, perform)
          : perform();
      },
    },
    {
      type: 'inbox', label: '发到收件箱', description: '把结果作为一条消息发到 SunOS 收件箱，首页会提醒你。', category: 'action', icon: 'inbox',
      fields: [
        { key: 'title', label: '标题', type: 'template', placeholder: '例如：每日简报' },
        { key: 'body', label: '内容', type: 'template', placeholder: '插入上面步骤的结果' },
      ],
      outputs: [],
      run: async (ctx) => localAction(db, ctx, async (c) => {
        const { node, scope, runId, workflowId } = ctx;
        const title = renderText(node.config.title, scope).trim() || '流程消息';
        const row = await one<{ id: string }>(c, "INSERT INTO inbox_items(title,body,source,workflow_id,run_id) VALUES ($1,$2,'workflow',$3,$4) RETURNING id", [title.slice(0, 200), renderText(node.config.body, scope), workflowId, runId]);
        return { output: { id: row!.id } };
      }),
    },
    {
      type: 'journal', label: '写入日记', description: '把结果保存成一条日记或复盘。', category: 'action', icon: 'notebook',
      fields: [
        { key: 'kind', label: '记为', type: 'select', default: 'reflection', options: [{ value: 'reflection', label: '复盘' }, { value: 'note', label: '笔记' }] },
        { key: 'title', label: '标题', type: 'template' },
        { key: 'body', label: '内容', type: 'template' },
      ],
      outputs: [],
      run: async (ctx) => localAction(db, ctx, async (c) => {
        const { node, scope } = ctx;
        const row = await one<{ id: string }>(c, 'INSERT INTO journal_entries(kind,title,body) VALUES ($1,$2,$3) RETURNING id', [node.config.kind === 'note' ? 'note' : 'reflection', renderText(node.config.title, scope).slice(0, 200), renderText(node.config.body, scope)]);
        return { output: { id: row!.id } };
      }),
    },
    {
      type: 'tasks', label: '创建待办', description: '把一个列表里的每一项变成一条待办。', category: 'action', icon: 'list-checks',
      fields: [
        { key: 'items', label: '哪些内容变成待办', type: 'template', placeholder: '选择上面步骤的一个列表' },
        { key: 'dueInDays', label: '几天后到期', type: 'number', help: '不填则没有截止日期；列表里自带日期时以列表为准' },
        { key: 'mapId', label: '关联到地图', type: 'map' },
      ],
      outputs: [o('created', '创建的待办', 'list'), o('count', '创建了几条', 'number')],
      run: async (ctx) => {
        const raw = render(ctx.node.config.items, ctx.scope);
        // Items may be strings or objects carrying their own { title, dueInDays, notes }.
        const items: { title: string; dueInDays?: number; notes?: string }[] = Array.isArray(raw)
          ? raw.map((v: any) => (v && typeof v === 'object' ? { title: String(v.title ?? v.name ?? ''), dueInDays: typeof v.dueInDays === 'number' ? v.dueInDays : undefined, notes: v.notes ?? v.reason ?? '' } : { title: String(v) }))
          : asList(raw).map((title) => ({ title }));
        const fallbackDays = ctx.node.config.dueInDays !== undefined && ctx.node.config.dueInDays !== '' && ctx.node.config.dueInDays !== null ? Number(ctx.node.config.dueInDays) : null;
        const mapId = (render(ctx.node.config.mapId, ctx.scope) as string) || ctx.workflow.mapId || null;
        const created: string[] = [];
        return localAction(db, ctx, async (c) => {
          for (const item of items.filter((i) => i.title.trim()).slice(0, 30)) {
            if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
            const days = item.dueInDays ?? fallbackDays;
            await c.query("INSERT INTO tasks(title,notes,due_date,map_id,source) VALUES ($1,$2,$3,$4,'workflow')", [item.title.slice(0, 200), item.notes ?? '', days !== null && Number.isFinite(days) ? addDays(today(), Math.max(0, Math.round(days))) : null, mapId]);
            created.push(item.title);
          }
          if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
          return { output: { created, count: created.length } };
        });
      },
    },
    {
      type: 'map_nodes', label: '添加到地图', description: '把一个列表添加成地图里的新节点，可以放进一个分组，例如「前沿动态」。', category: 'action', icon: 'network',
      fields: [
        { key: 'items', label: '添加哪些内容', type: 'template', placeholder: '选择上面步骤的一个列表' },
        { key: 'mapId', label: '哪张地图', type: 'map', help: '斥候不选则使用自己的地图' },
        { key: 'parentId', label: '放在哪个节点下面', type: 'node', help: '不选则放在最顶层' },
        { key: 'group', label: '放进分组', type: 'text', placeholder: '例如：斥候发现（不存在会自动创建）' },
      ],
      outputs: [o('created', '新节点', 'list'), o('count', '新增了几个', 'number')],
      run: async (ctx) => localAction(db, ctx, async (c) => {
        const mapId = mapIdFor(ctx);
        const map = mapId ? await one<MapRow>(c, 'SELECT * FROM maps WHERE id=$1', [mapId]) : null;
        if (!map) throw new HttpError(400, 'MAP_REQUIRED', '请选择要添加到哪张地图');
        const parentTitle = renderText(ctx.node.config.parentTitle, ctx.scope).trim();
        const parentId = ctx.node.config.parentId ? render(ctx.node.config.parentId, ctx.scope) : null;
        let parent = parentId
          ? await one<{ id: string }>(c, 'SELECT id FROM map_nodes WHERE map_id=$1 AND id=$2', [map.id, parentId])
          : parentTitle
            ? await one<{ id: string }>(c, 'SELECT id FROM map_nodes WHERE map_id=$1 AND title=$2 LIMIT 1', [map.id, parentTitle])
            : await one<{ id: string }>(c, 'SELECT id FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [map.id]);
        if (!parent) throw new HttpError(400, 'PARENT_NOT_FOUND', parentTitle ? `地图中没有「${parentTitle}」这个节点` : '选择的节点已被删除');
        const group = renderText(ctx.node.config.group, ctx.scope).trim();
        if (group) {
          const [groupId] = await insertDraft(db, map.id, map.kind as MapKind, parent.id, [{ ref: 'g', parent: 'root', kind: map.kind === 'knowledge' ? 'module' : '', title: group }], [], c, false, ctx.signal);
          parent = { id: groupId ?? (await one<{ id: string }>(c, 'SELECT id FROM map_nodes WHERE parent_id=$1 AND title=$2', [parent.id, group]))!.id };
        }
        const raw = render(ctx.node.config.items, ctx.scope);
        const list = Array.isArray(raw) ? raw : asList(raw);
        const source = { scoutId: ctx.workflow.role === 'scout' ? ctx.workflow.id : null, runId: ctx.runId };
        const draft = list.slice(0, 100).map((item: any, i: number) => typeof item === 'string'
          ? { ref: `w${i}`, parent: 'root', kind: '', title: item, source }
          : { ref: `w${i}`, parent: 'root', kind: item.kind ?? '', title: String(item.title ?? item.name ?? ''), summary: item.summary ?? item.description ?? '', resources: item.resources, source });
        const created = await insertDraft(db, map.id, map.kind as MapKind, parent.id, draft, [], c, false, ctx.signal);
        return { output: { created, count: created.length } };
      }),
    },
    {
      type: 'map_update', label: '更新地图节点', description: '把结果写进某个节点的笔记，或按标题批量补充节点的说明和学习资源。', category: 'action', icon: 'file-pen',
      fields: [
        { key: 'mode', label: '怎么更新', type: 'select', default: 'note', options: [{ value: 'note', label: '追加到一个节点的笔记' }, { value: 'bulk', label: '按标题批量补充多个节点' }] },
        { key: 'mapId', label: '哪张地图', type: 'map', help: '斥候不选则使用自己的地图' },
        { key: 'nodeId', label: '哪个节点', type: 'node', showIf: { key: 'mode', equals: 'note' }, help: '斥候不选则使用它关注的节点' },
        { key: 'content', label: '追加的内容', type: 'template', showIf: { key: 'mode', equals: 'note' } },
        { key: 'items', label: '补充的内容列表', type: 'template', showIf: { key: 'mode', equals: 'bulk' }, help: '每项需要 title，可带 summary、notes、resources' },
      ],
      outputs: [o('count', '更新了几个节点', 'number')],
      run: async (ctx) => localAction(db, ctx, async (c) => {
        const mapId = mapIdFor(ctx);
        if (!mapId) throw new HttpError(400, 'MAP_REQUIRED', '请选择地图');
        const stamp = `\n\n---\n*${today()} · ${ctx.workflow.name}*\n\n`;
        if ((ctx.node.config.mode ?? 'note') === 'note') {
          const content = renderText(ctx.node.config.content, ctx.scope).trim();
          if (!content) throw new HttpError(400, 'MAP_UPDATE_EMPTY', '没有可写入的笔记内容，未保存报告');
          let nodeId = (render(ctx.node.config.nodeId, ctx.scope) as string) || ctx.workflow.scout.focusNodeId || null;
          if (!nodeId) {
            // Never append to the map's root (its notes are the overview); file a report node instead.
            const map = await one<MapRow>(c, 'SELECT * FROM maps WHERE id=$1', [mapId]);
            const root = await one<{ id: string }>(c, 'SELECT id FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [mapId]);
            if (!map || !root) throw new HttpError(400, 'MAP_REQUIRED', '地图不存在');
            const [group] = await insertDraft(db, mapId, map.kind as MapKind, root.id, [{ ref: 'g', parent: 'root', kind: map.kind === 'knowledge' ? 'module' : '', title: '斥候报告' }], [], c);
            const [created] = await insertDraft(db, mapId, map.kind as MapKind, group, [{ ref: 'r', parent: 'root', kind: '', title: `${ctx.workflow.name} · ${today()}`, source: { scoutId: ctx.workflow.role === 'scout' ? ctx.workflow.id : null, runId: ctx.runId } }], [], c);
            nodeId = created;
          }
          const updated = await c.query("UPDATE map_nodes SET notes = CASE WHEN notes = '' THEN $3 ELSE notes || $4 || $3 END, updated_at=now() WHERE id=$1 AND map_id=$2", [nodeId, mapId, content, stamp]);
          if ((updated.rowCount ?? 0) < 1) throw new HttpError(400, 'MAP_NODE_MISSING', '报告目标节点已删除或不属于这张地图，未保存报告；请重新选择关注节点后运行');
          return { output: { count: updated.rowCount } };
        }
        const raw = render(ctx.node.config.items, ctx.scope);
        const list = (Array.isArray(raw) ? raw : []) as { nodeId?: string; title?: string; summary?: string; notes?: string; resource?: string; url?: string; resources?: { title: string; url?: string; type?: string }[] }[];
        let count = 0;
        for (const item of list.slice(0, 100)) {
          const hasNodeId = item?.nodeId !== undefined && item.nodeId !== null;
          if (!hasNodeId && !item?.title) continue;
          if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
          const matches = hasNodeId
            ? await rows<NodeRow>(c, 'SELECT * FROM map_nodes WHERE map_id=$1 AND id::text=$2 FOR UPDATE', [mapId, item.nodeId])
            : await rows<NodeRow>(c, 'SELECT * FROM map_nodes WHERE map_id=$1 AND title=$2 FOR UPDATE', [mapId, item.title]);
          if (matches.length > 1) throw new HttpError(409, 'MAP_NODE_AMBIGUOUS', `「${item.title}」有多个同名节点，请使用nodeId指定目标`);
          const node = matches[0];
          if (!node && hasNodeId) throw new HttpError(400, 'MAP_NODE_MISSING', '资源目标不在当前地图中，请重新读取节点后执行');
          if (!node) continue;
          const incoming = [...(item.resources ?? []), ...(item.resource || item.url ? [{ title: item.resource || item.url!, url: item.url }] : [])];
          const currentResources = Array.isArray(node.data.resources) ? node.data.resources : [];
          const known = new Set(currentResources.map((r: { url?: string; title: string }) => r?.url || r?.title));
          const resources = [...currentResources, ...incoming.filter((r) => r?.title && !known.has(r.url || r.title)).map((r) => ({ title: r.title, url: r.url ?? '', type: (r as { type?: string }).type ?? 'article', verification: 'unverified' }))];
          const notes = item.notes ? (node.notes ? node.notes + stamp + item.notes : item.notes) : node.notes;
          await c.query('UPDATE map_nodes SET summary=$2, notes=$3, data=$4, updated_at=now() WHERE id=$1', [node.id, node.summary || item.summary || '', notes, JSON.stringify({ ...node.data, resources })]);
          count++;
        }
        if (count < 1) throw new HttpError(400, 'MAP_UPDATE_NO_WRITES', '没有任何地图节点被更新，未保存报告；请检查目标节点或内容后重试');
        return { output: { count } };
      }),
    },
    {
      type: 'webhook', label: '通知外部服务', description: '把结果发送到飞书、Slack 或其他服务的 Webhook 地址。内容会离开本机。', category: 'action', icon: 'send',
      fields: [
        { key: 'url', label: 'Webhook 地址', type: 'template' },
        { key: 'body', label: '发送的内容（JSON）', type: 'template', default: '{"text": {{plan.text | json}}}' },
      ],
      outputs: [o('status', '状态码', 'number')],
      run: async ({ node, scope, signal, ...rest }) => {
        const url = renderText(node.config.url, scope).trim();
        const body = renderText(node.config.body, scope);
        const headers = await externalHeaders(db, { node, scope, signal, ...rest }, { 'content-type': 'application/json' });
        return externalAction(db, { node, scope, signal, ...rest }, { url, method: 'POST', headers, body }, async () => {
          const { response } = await fetchWithLimit(url, { method: 'POST', headers, body }, signal);
          if (!response.ok) {
            const error = new HttpError(502, 'WEBHOOK_FAILED', `外部服务返回 ${response.status}`);
            if (isDirectResponse(response) && [401, 403].includes(response.status)) throw new EffectRejectedError(error);
            throw error;
          }
          return { output: { status: response.status } };
        });
      },
    },
    ...toolNodeTypes(),
    ...packNodeTypes(db, ai),

  ];
}
