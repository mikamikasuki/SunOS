import type { WfEdge, WfGraph, WfInput, WfNode, WfTrigger } from './types.js';

/**
 * Scouts are workflows attached to a map. Each template is a ready-made
 * exploration mission; users can edit every step afterwards or ask the
 * assistant to change it.
 */
export interface ScoutTemplate {
  id: string;
  name: string;
  tagline: string;
  description: string;
  icon: string;
  /** The mission needs a node to focus on (e.g. dig into one branch). */
  needsFocus: boolean;
  usesWeb: boolean;
  trigger: WfTrigger;
  inputs: WfInput[];
  graph: WfGraph;
}

function flow(nodes: (Omit<WfNode, 'position'> & { row?: number })[], edges: [string, string, string?][]): WfGraph {
  const depth = new Map<string, number>([['trigger', 0]]);
  for (let pass = 0; pass < nodes.length; pass++) for (const [s, t] of edges) depth.set(t, Math.max(depth.get(t) ?? 0, (depth.get(s) ?? 0) + 1));
  return {
    nodes: nodes.map(({ row = 0, ...n }) => ({ ...n, position: { x: (depth.get(n.id) ?? 0) * 300, y: 160 + row * 170 } })),
    edges: edges.map(([source, target, sourceHandle], i): WfEdge => ({ id: `e${i}`, source, target, sourceHandle: sourceHandle ?? null })),
  };
}

const start: Omit<WfNode, 'position'> = { id: 'trigger', type: 'trigger', name: '开始', config: {} };
const findingFields = [{ name: 'findings', label: '新发现', type: 'objects', description: '每条一个新知识点或新进展，title 简短，summary 用两三句话向初学者解释', itemFields: [{ name: 'title', type: 'text' }, { name: 'summary', type: 'text' }] }];

export const scoutTemplates: ScoutTemplate[] = [
  {
    id: 'frontier', name: '前沿追踪', icon: 'radar', needsFocus: false, usesWeb: true,
    tagline: '定期上网查看这个领域的新进展',
    description: '每周联网搜索这个领域（或你关注的分支）最近的重要进展、新研究和新工具，只挑地图里还没有的内容，加入「前沿动态」分组，并把带出处的周报发到收件箱。',
    trigger: { type: 'schedule', cron: '0 9 * * 1' }, inputs: [],
    graph: flow([
      start,
      { id: 'research', type: 'research', name: '搜索最新进展', config: {
        question: '请调查「{{trigger.focus.title}}」（属于「{{trigger.map.title}}」领域）最近 30 天内的重要进展：新研究、新产品或工具、重要事件、行业讨论。\n\n我的地图里已经有这些内容，请只报告其中没有的新东西：\n{{trigger.focus.outline}}\n\n额外要求：{{trigger.mission | default:"无"}}',
        depth: 'standard', output: 'json', fields: findingFields } },
      { id: 'add', type: 'map_nodes', name: '加入地图', config: { items: '{{research.data.findings}}', group: '前沿动态' } },
      { id: 'report', type: 'inbox', name: '发送周报', config: { title: '前沿追踪 · {{trigger.map.title}}', body: '{{research.report}}\n\n**参考来源**\n{{research.sources | links}}\n\n---\n已把 {{add.count}} 条新发现加入地图的「前沿动态」。' } },
    ], [['trigger', 'research'], ['research', 'add'], ['add', 'report']]),
  },
  {
    id: 'deep-dive', name: '深挖分支', icon: 'pickaxe', needsFocus: true, usesWeb: true,
    tagline: '把一个分支研究透，补齐缺失的子主题',
    description: '围绕你选的节点深入调研：找出初学者需要但地图里还缺的子主题、核心原理和经典案例，作为子节点补进去，并把完整的研究报告写进这个节点的笔记。',
    trigger: { type: 'manual' }, inputs: [],
    graph: flow([
      start,
      { id: 'research', type: 'research', name: '深入调研', config: {
        question: '我是初学者，正在系统学习「{{trigger.map.title}}」，现在要把「{{trigger.focus.title}}」这个分支研究透。\n\n它目前包含：\n{{trigger.focus.outline}}\n\n请深入调研并找出：1）理解它必须掌握、但上面还缺少的子主题；2）背后的核心原理；3）一两个经典案例或应用；4）初学者最容易误解的地方。\n\n额外要求：{{trigger.mission | default:"无"}}',
        depth: 'deep', output: 'json', fields: [{ ...findingFields[0], label: '缺少的子主题', description: '地图中还没有的子主题，title 简短，summary 用两三句话解释它是什么、为什么重要' }] } },
      { id: 'add', type: 'map_nodes', name: '补充子主题', config: { items: '{{research.data.findings}}', parentId: '{{trigger.focus.id}}' } },
      { id: 'note', type: 'map_update', name: '写进节点笔记', config: { mode: 'note', content: '## 斥候调研：{{trigger.focus.title}}\n\n{{research.report}}\n\n**参考来源**\n{{research.sources | links}}' } },
      { id: 'report', type: 'inbox', name: '通知我', config: { title: '深挖完成 · {{trigger.focus.title}}', body: '补充了 {{add.count}} 个子主题，完整报告已写进「{{trigger.focus.title}}」的笔记。\n\n{{research.report}}' } },
    ], [['trigger', 'research'], ['research', 'add'], ['research', 'note'], ['add', 'report']]),
  },
  {
    id: 'resources', name: '资源猎手', icon: 'book-marked', needsFocus: false, usesWeb: true,
    tagline: '给还没掌握的知识点找好的学习资料',
    description: '找出地图里还没掌握的知识点，联网为每个找 1-2 个优质、适合初学者的资源（官方文档、口碑课程、经典文章或视频），保留候选链接并标注尚未核验后加到对应节点上。',
    trigger: { type: 'manual' }, inputs: [],
    graph: flow([
      start,
      { id: 'todo', type: 'data', name: '还没掌握的知识点', config: { source: 'map_unlearned' } },
      { id: 'has', type: 'condition', name: '有需要找资料的吗', config: { left: '{{todo.count}}', operator: 'gt', right: '0' } },
      { id: 'research', type: 'research', name: '寻找学习资源', config: {
        question: '为下面每个知识点找 1-2 个优质、适合初学者的学习资源（优先免费的官方文档、知名课程、经典文章或视频），每个链接保留真实来源地址；没有实际读取回执时不得声称可访问性已验证。只处理前 12 个。\n\n{{todo.text}}',
        depth: 'standard', output: 'json', fields: [{ name: 'items', label: '资源', type: 'objects', description: '每个资源一条：nodeId 为知识点方括号里的原始ID（必须逐字保留），title 为原标题，resource 为资源名称，url 为链接', itemFields: [{ name: 'nodeId', type: 'text' }, { name: 'title', type: 'text' }, { name: 'resource', type: 'text' }, { name: 'url', type: 'text' }] }] } },
      { id: 'save', type: 'map_update', name: '加到对应节点', config: { mode: 'bulk', items: '{{research.data.items}}' } },
      { id: 'report', type: 'inbox', name: '通知我', config: { title: '资源猎手 · {{trigger.map.title}}', body: '为 {{save.count}} 个知识点补充了候选学习资源，链接可访问性尚未逐项核验。\n\n{{research.report}}' } },
    ], [['trigger', 'todo'], ['todo', 'has'], ['has', 'research', 'true'], ['research', 'save'], ['save', 'report']]),
  },
  {
    id: 'questions', name: '答疑', icon: 'message-circle-question', needsFocus: false, usesWeb: true,
    tagline: '带着你的问题去查证，答案写回地图',
    description: '你提一个问题，斥候结合地图内容联网查证，用通俗的语言回答并给出出处。问题会作为节点加入地图的「答疑」分组，答案写在它的笔记里。',
    trigger: { type: 'manual' }, inputs: [{ key: 'question', label: '你的问题', type: 'textarea', required: true }],
    graph: flow([
      start,
      { id: 'research', type: 'research', name: '查证并回答', config: {
        question: '我在学习「{{trigger.map.title}}」，当前关注「{{trigger.focus.title}}」。我的问题是：\n\n{{input.question}}\n\n请查证后用通俗的语言回答：先给结论，再解释原因，举一个例子，最后指出常见误解。',
        depth: 'quick', output: 'text' } },
      { id: 'add', type: 'map_nodes', name: '把问题加到地图', config: { items: '{{input.question}}', parentId: '{{trigger.focus.id}}', group: '答疑' } },
      { id: 'note', type: 'map_update', name: '答案写进这个问题', config: { mode: 'note', nodeId: '{{add.created | first}}', content: '{{research.report}}\n\n**参考来源**\n{{research.sources | links}}' } },
      { id: 'report', type: 'inbox', name: '发给我', config: { title: '{{input.question}}', body: '{{research.report}}\n\n**参考来源**\n{{research.sources | links}}' } },
    ], [['trigger', 'research'], ['research', 'add'], ['add', 'note'], ['research', 'report']]),
  },
  {
    id: 'debates', name: '流派与争议', icon: 'scale', needsFocus: false, usesWeb: true,
    tagline: '梳理不同观点、流派和尚无定论的问题',
    description: '调查这个领域（或分支）里主要的流派、方法之争和尚未解决的问题，说明各方依据，帮你建立全局判断，结果加入「争议与开放问题」分组。',
    trigger: { type: 'manual' }, inputs: [],
    graph: flow([
      start,
      { id: 'research', type: 'research', name: '梳理不同观点', config: {
        question: '梳理「{{trigger.focus.title}}」（「{{trigger.map.title}}」领域）中主要的流派、方法路线之争和尚未解决的开放问题。对每个争议说明：各方观点、依据、目前的共识程度。面向初学者，避免术语堆砌。\n\n额外要求：{{trigger.mission | default:"无"}}',
        depth: 'standard', output: 'json', fields: [{ ...findingFields[0], label: '争议与开放问题', description: '每条一个争议或开放问题，title 简短，summary 说明各方观点和现状' }] } },
      { id: 'add', type: 'map_nodes', name: '加入地图', config: { items: '{{research.data.findings}}', group: '争议与开放问题' } },
      { id: 'report', type: 'inbox', name: '发给我', config: { title: '流派与争议 · {{trigger.focus.title}}', body: '{{research.report}}\n\n**参考来源**\n{{research.sources | links}}' } },
    ], [['trigger', 'research'], ['research', 'add'], ['add', 'report']]),
  },
  {
    id: 'sunxue', name: '孙学透视', icon: 'target', needsFocus: false, usesWeb: true,
    tagline: '用孙学的眼光找增量、价值断点和第一步',
    description: '联网调研这个领域（或分支）正在长出来的增量、供需没接上的价值断点、最有传播力的叙事和全球格局，给出零基础也能马上做的低成本第一步，并标出炒作与下行风险。结果加入「孙学机会」分组，报告写进关注节点的笔记。',
    trigger: { type: 'manual' }, inputs: [],
    graph: flow([
      start,
      { id: 'research', type: 'research', name: '孙学视角调研', config: {
        question: '用孙学的思维方式审视「{{trigger.focus.title}}」（属于「{{trigger.map.title}}」领域）：\n1）时代正在发生什么变化，存量与增量各在哪里；\n2）价值断点：哪里供需没接上、哪些数据或专业知识还没被产品化、哪个旧流程又贵又慢；\n3）当下最有传播力的叙事和新概念，谁在占据它；\n4）全球格局：哪些地区领先，有哪些信息差、价格差；\n5）一个零基础的人现在就能做的 3 个低成本、高赢面的第一步；\n6）需要警惕的炒作、幸存者偏差和下行风险。\n\n地图现有内容：\n{{trigger.focus.outline}}\n\n额外要求：{{trigger.mission | default:"无"}}',
        depth: 'standard', output: 'json', fields: [{ name: 'findings', label: '机会', type: 'objects', description: '每条一个增量方向或价值断点，title 简短，summary 说明机会在哪、怎么切入、风险是什么', itemFields: [{ name: 'title', type: 'text' }, { name: 'summary', type: 'text' }] }, { name: 'firstMoves', label: '第一步', type: 'list', description: '3 个马上能做的低成本行动，写成待办' }] } },
      { id: 'add', type: 'map_nodes', name: '加入地图', config: { items: '{{research.data.findings}}', group: '孙学机会' } },
      { id: 'note', type: 'map_update', name: '写进笔记', config: { mode: 'note', content: '## 孙学透视：{{trigger.focus.title}}\n\n{{research.report}}\n\n**参考来源**\n{{research.sources | links}}' } },
      { id: 'todo', type: 'tasks', name: '第一步加入待办', config: { items: '{{research.data.firstMoves}}', dueInDays: 3 } },
      { id: 'report', type: 'inbox', name: '发给我', config: { title: '孙学透视 · {{trigger.focus.title}}', body: '{{research.report}}\n\n已加入 {{add.count}} 个机会到地图，{{todo.count}} 个第一步到待办。\n\n**参考来源**\n{{research.sources | links}}' } },
    ], [['trigger', 'research'], ['research', 'add'], ['research', 'note'], ['research', 'todo'], ['add', 'report'], ['todo', 'report']]),
  },
  {
    id: 'options', name: '方案调研', icon: 'scale', needsFocus: false, usesWeb: true,
    tagline: '联网核实各方案的最新价格、政策和变化',
    description: '适合「做选择」「达成目标」类地图：联网核实地图里各个方案的最新价格、政策、条款和口碑，找出新出现的选项和已经过时的信息，结果加入「方案调研」分组并发送报告。',
    trigger: { type: 'schedule', cron: '0 9 * * 1' }, inputs: [],
    graph: flow([
      start,
      { id: 'research', type: 'research', name: '核实最新信息', config: {
        question: '我在研究「{{trigger.map.title}}」，关注「{{trigger.focus.title}}」。地图现有内容：\n{{trigger.focus.outline}}\n\n请联网核实：1）各主要方案最新的价格、费用、政策、条款或门槛，指出与常见说法不同或最近变化的地方（注明日期）；2）新出现的值得考虑的选项；3）真实用户的口碑和常见投诉；4）近期截止日期或时间节点。\n\n额外要求：{{trigger.mission | default:"无"}}',
        depth: 'standard', output: 'json', fields: [{ name: 'findings', label: '调研结果', type: 'objects', description: '每条一个变化、新选项或要注意的点，title 简短，summary 写清楚事实、日期和影响', itemFields: [{ name: 'title', type: 'text' }, { name: 'summary', type: 'text' }] }] } },
      { id: 'add', type: 'map_nodes', name: '加入地图', config: { items: '{{research.data.findings}}', group: '方案调研' } },
      { id: 'report', type: 'inbox', name: '发送报告', config: { title: '方案调研 · {{trigger.map.title}}', body: '{{research.report}}\n\n**参考来源**\n{{research.sources | links}}' } },
    ], [['trigger', 'research'], ['research', 'add'], ['add', 'report']]),
  },
  {
    id: 'progress', name: '学习周报', icon: 'line-chart', needsFocus: false, usesWeb: false,
    tagline: '每周总结学习进度，建议下周学什么',
    description: '每周读取地图的掌握情况和最近完成的待办，总结进展、指出薄弱环节，并把下周建议学习的 3 个知识点加入待办。不联网。',
    trigger: { type: 'schedule', cron: '0 20 * * 0' }, inputs: [],
    graph: flow([
      start,
      { id: 'done', type: 'data', name: '本周完成的待办', config: { source: 'tasks_completed', days: 7 }, row: -0.5 },
      { id: 'todo', type: 'data', name: '还没掌握的知识点', config: { source: 'map_unlearned' }, row: 0.5 },
      { id: 'plan', type: 'llm', name: '总结与建议', config: {
        prompt: '我在学习「{{trigger.map.title}}」。\n\n地图全貌（括号表示状态）：\n{{trigger.map.outline}}\n\n本周完成：\n{{done.text}}\n\n还没掌握：\n{{todo.text}}\n\n请写一份简短的学习周报：本周进展、薄弱环节、学习建议；并选出下周最该学的 3 个知识点（考虑先修顺序）。',
        output: 'json', fields: [{ name: 'report', label: '周报', type: 'text' }, { name: 'next', label: '下周学什么', type: 'list', description: '3 个知识点标题，每个写成可执行的待办，如「学习：xxx」' }] } },
      { id: 'tasks', type: 'tasks', name: '加入下周待办', config: { items: '{{plan.data.next}}', dueInDays: 7 } },
      { id: 'report', type: 'inbox', name: '发送周报', config: { title: '学习周报 · {{trigger.map.title}}', body: '{{plan.data.report}}\n\n已加入下周待办：\n{{tasks.created | join:"\\n"}}' } },
    ], [['trigger', 'done'], ['trigger', 'todo'], ['done', 'plan'], ['todo', 'plan'], ['plan', 'tasks'], ['tasks', 'report']]),
  },
];
