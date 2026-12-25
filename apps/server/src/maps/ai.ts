import type { AiService, ModelRef } from '../ai/index.js';
import { today } from '../http.js';
import { repairDraft, type DraftLink, type DraftNode, type MapKind, type NodeRow } from './service.js';

const nodeSchema = {
  type: 'object',
  properties: {
    ref: { type: 'string', description: 'unique short id such as n1' },
    parent: { type: 'string', description: "ref of the parent node, or 'root'" },
    kind: { type: 'string' },
    title: { type: 'string' },
    summary: { type: 'string' },
    dueInDays: { type: ['integer', 'null'] },
    estimate: { type: 'string' },
    resources: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, url: { type: 'string' }, type: { type: 'string' } }, required: ['title'] } },
    keyResults: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, target: { type: 'number' }, unit: { type: 'string' } }, required: ['title'] } },
  },
  required: ['ref', 'parent', 'kind', 'title'],
};

const draftSchema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    description: { type: 'string' },
    nodes: { type: 'array', items: nodeSchema },
    links: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, kind: { type: 'string', enum: ['prerequisite', 'related', 'supports'] } }, required: ['from', 'to'] } },
  },
  required: ['title', 'nodes'],
};

const baseSystem = `你是 SunOS 的规划与学习助手。输出务必具体、可执行、贴合用户情境；不要编造用户没有提供的个人事实，信息不足时做合理假设并在 summary 中说明。
使用与用户输入相同的语言（默认简体中文）。今天是 ${today()}。`;

const kindGuides: Record<MapKind, string> = {
  life: `构建一张「人生规划地图」，方法融合 Wheel of Life（生活平衡轮）、OKR 和 GTD：
- 根节点（ref 为 root，已存在）代表愿景。第一层是 kind=area 的生活领域（3-6 个，只选与用户目标相关的，如 健康/事业/财务/关系/成长/休闲）。
- 每个领域下 1-3 个 kind=goal 的目标，目标要符合 SMART，并给出 1-3 条可量化的 keyResults（含 target 与 unit）。
- 每个目标下 2-4 个 kind=milestone 的里程碑，带 dueInDays（距今天数），时间线要合理递进。
- 每个里程碑下 2-4 个 kind=action 的具体行动（每个 ≤ 2 小时可完成，动词开头），最先的几个行动要能在本周内开始，给出 dueInDays。
- 可选：对需要长期坚持的事项使用 kind=habit。
- summary 用一两句话说明「为什么」和「怎么判断完成」。`,
  knowledge: `构建一张 roadmap.sh 风格的「知识地图 / 学习路线」：
- 根节点（ref 为 root，已存在）是学习主题。第一层是 kind=module 的模块，按学习顺序排列（4-8 个）。
- 每个模块下 3-7 个 kind=concept 的知识点，summary 用 1-2 句话说明它是什么、为什么重要；estimate 给出学习时长（如「2 小时」「3 天」）。
- 每个知识点给 1-3 个高质量 resources（type 取 doc/article/video/book/course）。优先官方文档、经典书籍、知名课程；只有在确信链接真实存在时才填写 url，否则 url 留空。
- 每个模块末尾可加 1 个 kind=project 的实践项目，用于检验掌握程度。
- 用 links 标出跨模块的先修关系（kind=prerequisite，from 为先修知识点）。`,
  invest: `构建或扩展一张「投资分析地图」：节点 kind 取 thesis（论点）、bull（看多理由）、bear（看空理由）、evidence（证据）、risk（风险）、catalyst（催化剂）、valuation（估值）、position（仓位与情景）。
- 只写需要验证的问题、理由和判断框架，不写任何具体数字、价格、比率或日期；数字由投资分析的数据和计算生成。
- 每个节点 summary 写清楚它要回答什么、用什么数据检验、什么结果会改变判断。`,
  mind: `构建一张发散的「思维导图」：根节点（ref 为 root，已存在）是中心主题，展开 4-7 个一级分支，每个分支 2-5 个子节点，必要时第三层。所有节点 kind=idea。标题精炼（≤ 16 字），summary 补充一句解释。`,
};

export interface GenerateContext { prompt: string; details?: Record<string, string | number | undefined>; profile?: string; wheel?: Record<string, number> }

export async function generateMapDraft(ai: AiService, kind: MapKind, ctx: GenerateContext, model?: ModelRef | null) {
  const details = Object.entries(ctx.details ?? {}).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `- ${k}: ${v}`).join('\n');
  const wheel = ctx.wheel && Object.keys(ctx.wheel).length ? `\n用户的生活平衡轮自评（1-10）：${Object.entries(ctx.wheel).map(([k, v]) => `${k} ${v}`).join('，')}。优先改善低分领域。` : '';
  const result = await ai.generate({
    feature: kind === 'life' ? 'maps.plan' : 'maps', model, schema: draftSchema, maxTokens: 16000,
    system: `${baseSystem}\n\n${kindGuides[kind]}\n\n输出 JSON：title（地图标题，≤ 20 字）、description（一句话描述）、nodes（扁平数组，用 parent 引用父节点 ref）、links。`,
    prompt: `用户的目标 / 主题：\n${ctx.prompt}\n${details ? `\n补充信息：\n${details}` : ''}${ctx.profile ? `\n\n关于用户：${ctx.profile}` : ''}${wheel}`,
  });
  const json = (result.json ?? {}) as { title: string; description?: string; nodes: DraftNode[]; links?: DraftLink[] };
  const fixed = repairDraft(json.nodes, json.links);
  return { draft: { ...json, nodes: fixed.nodes, links: fixed.links }, repaired: fixed.repaired, usage: result.usage };
}

function pathText(path: NodeRow[]) {
  return path.map((n, i) => `${'  '.repeat(i)}- [${n.kind}] ${n.title}${n.summary ? `：${n.summary}` : ''}`).join('\n');
}

export async function expandNodeDraft(ai: AiService, kind: MapKind, path: NodeRow[], siblings: string[], existingChildren: string[], instruction: string, model?: ModelRef | null) {
  const node = path.at(-1)!;
  const result = await ai.generate({
    feature: kind === 'life' ? 'maps.plan' : 'maps', model, schema: draftSchema, maxTokens: 12000,
    system: `${baseSystem}\n\n${kindGuides[kind]}\n\n现在只需要展开一个节点。新节点的 parent 用 'root' 表示被展开的节点；如果需要更深层级，用你自己定义的 ref 作为 parent。避免与已有子节点重复。输出 JSON，title 填被展开节点的标题即可。`,
    prompt: `地图中从根到当前节点的路径：\n${pathText(path)}\n\n当前节点：「${node.title}」（${node.kind}）\n同级节点：${siblings.join('、') || '无'}\n已有子节点：${existingChildren.join('、') || '无'}\n\n${instruction ? `用户要求：${instruction}` : '请把它拆解为下一层的具体内容。'}`,
  });
  const json = (result.json ?? {}) as { nodes: DraftNode[]; links?: DraftLink[] };
  const fixed = repairDraft(json.nodes, json.links);
  return { draft: { ...json, nodes: fixed.nodes, links: fixed.links }, repaired: fixed.repaired, usage: result.usage };
}

export async function explainNode(ai: AiService, kind: MapKind, path: NodeRow[], question: string, model?: ModelRef | null) {
  const node = path.at(-1)!;
  const guide = kind === 'knowledge'
    ? '用费曼学习法讲解这个知识点：先用一句话给出直觉解释，再分点讲清核心概念，给一个具体例子（如适用给代码或公式），列出常见误区，最后给 3 个自测问题。'
    : kind === 'life'
      ? '作为教练，帮助用户推进这个事项：说明它为什么重要，给出分步执行方案（含第一步具体动作），常见阻碍与应对，以及如何衡量完成。'
      : '围绕这个想法展开分析：关键要点、可能的方向、风险与下一步。';
  const result = await ai.generate({
    feature: kind === 'life' ? 'maps.coach' : 'maps.lesson', model, maxTokens: 6000,
    system: `${baseSystem}\n${guide}\n用 Markdown 输出，结构清晰，避免空话。`,
    prompt: `上下文路径：\n${pathText(path)}\n\n节点：「${node.title}」${node.notes ? `\n用户已有笔记：\n${node.notes.slice(0, 3000)}` : ''}${question ? `\n\n用户的问题：${question}` : ''}`,
  });
  return { markdown: result.text, usage: result.usage };
}

const quizSchema = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } }, answer: { type: 'string' }, explanation: { type: 'string' } },
        required: ['question', 'answer', 'explanation'],
      },
    },
  },
  required: ['questions'],
};

export async function quizNode(ai: AiService, path: NodeRow[], model?: ModelRef | null) {
  const node = path.at(-1)!;
  const result = await ai.generate({
    feature: 'maps', lens: 'none', model, schema: quizSchema, maxTokens: 6000,
    system: `${baseSystem}\n为知识点出 4 道检验理解的题目：至少 2 道单选题（options 4 个，answer 为正确选项的完整文本），其余为简答题（无 options）。题目考察理解与应用而不是死记硬背；explanation 解释为什么。`,
    prompt: `上下文路径：\n${pathText(path)}\n\n知识点：「${node.title}」${node.summary ? `：${node.summary}` : ''}${node.notes ? `\n笔记：\n${node.notes.slice(0, 3000)}` : ''}`,
  });
  return { questions: shuffleOptions((result.json as { questions: unknown[] }).questions), usage: result.usage };
}

/**
 * Models put the correct choice early (E61: never in D over 12 questions). The answer is the option's full text,
 * so reordering the options keeps it correct.
 */
export function shuffleOptions(questions: unknown[], random: () => number = Math.random) {
  return (questions ?? []).map((q) => {
    if (!q || typeof q !== 'object' || !Array.isArray((q as any).options) || (q as any).options.length < 2) return q;
    const options = [...(q as any).options];
    for (let i = options.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [options[i], options[j]] = [options[j], options[i]]; }
    return { ...(q as any), options };
  });
}

const coachSchema = {
  type: 'object',
  properties: {
    assessment: { type: 'string', description: 'markdown, 3-6 sentences' },
    nextActions: {
      type: 'array',
      items: { type: 'object', properties: { title: { type: 'string' }, reason: { type: 'string' }, nodeId: { type: 'string' }, dueInDays: { type: 'integer' } }, required: ['title', 'reason'] },
    },
    risks: { type: 'array', items: { type: 'string' } },
    sunView: { type: 'string', description: '孙学判断（Markdown，80-200 字）：当前最大的增量机会或价值断点在哪里、哪一步赢面最高、有没有过早锁死选择权的风险' },
  },
  required: ['assessment', 'nextActions', 'sunView'],
};

export async function coachMap(ai: AiService, kind: MapKind, title: string, nodes: (NodeRow & { progress?: { done: number; total: number } })[], model?: ModelRef | null) {
  const byParent = new Map<string | null, NodeRow[]>();
  for (const n of nodes) byParent.set(n.parent_id, [...(byParent.get(n.parent_id) ?? []), n]);
  const lines: string[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const n of (byParent.get(parent) ?? []).sort((a, b) => a.position - b.position)) {
      if (lines.length > 400) return;
      lines.push(`${'  '.repeat(depth)}- (${n.id}) [${n.kind}|${n.status}${n.due_date ? `|截止 ${n.due_date}` : ''}] ${n.title}`);
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  const result = await ai.generate({
    feature: kind === 'life' ? 'maps.plan' : 'maps.coach', model, schema: coachSchema, maxTokens: 6000,
    system: `${baseSystem}\n你是${kind === 'knowledge' ? '学习教练' : '人生教练'}。根据地图当前状态评估进度，指出卡点，并给出 3-5 个「下一步最该做的事」：每个动作具体、可在 1-2 小时内完成；若对应某个已有节点，nodeId 填该节点括号内的 id；dueInDays 为建议完成天数。risks 列出 0-3 个风险。`,
    prompt: `地图：「${title}」\n${lines.join('\n')}`,
  });
  return { ...(result.json as { assessment: string; nextActions: { title: string; reason: string; nodeId?: string; dueInDays?: number }[]; risks?: string[]; sunView?: string }), usage: result.usage };
}

const pathsSchema = {
  type: 'object',
  properties: {
    paths: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          headline: { type: 'string' },
          summary: { type: 'string' },
          milestones: { type: 'array', items: { type: 'object', properties: { year: { type: 'integer' }, title: { type: 'string' } }, required: ['year', 'title'] } },
          questions: { type: 'array', items: { type: 'string' } },
          scores: { type: 'object', properties: { resources: { type: 'integer' }, likability: { type: 'integer' }, confidence: { type: 'integer' }, coherence: { type: 'integer' }, increment: { type: 'integer', description: '顺应时代增量的程度' }, optionality: { type: 'integer', description: '保留自由与选择权的程度' } }, required: ['resources', 'likability', 'confidence', 'coherence', 'increment', 'optionality'] },
          sunView: { type: 'string', description: '孙学评价：这条路的赢面、增量和最坏情况，一两句' },
        },
        required: ['title', 'headline', 'summary', 'milestones', 'scores'],
      },
    },
  },
  required: ['paths'],
};

/** Odyssey Plans from "Designing Your Life": three genuinely different five-year paths. */
export async function odysseyPaths(ai: AiService, vision: string, context: string, model?: ModelRef | null) {
  const result = await ai.generate({
    feature: 'maps.plan', model, schema: pathsSchema, maxTokens: 8000,
    system: `${baseSystem}\n使用《Designing Your Life》的 Odyssey Plan 方法，为用户设计 3 条截然不同的五年路径：
1）延续当前轨迹的版本；2）如果路径 1 突然不可行时的替代版本；3）不考虑金钱与面子时的狂野版本。
每条路径：title（≤ 12 字）、headline（六字左右的标语）、summary（3-4 句）、milestones（第 1-5 年各 1 个关键里程碑）、questions（2-3 个这条路需要验证的问题，按「先探图」思路设计成可低成本验证的）、scores（1-5 分：resources 资源充足度、likability 喜爱程度、confidence 信心、coherence 与价值观一致性、increment 顺应时代增量、optionality 保留自由与选择权）、sunView（孙学评价）。`,
    prompt: `愿景 / 现状：${vision}\n${context}`,
  });
  return { paths: (result.json as { paths: unknown[] }).paths, usage: result.usage };
}
