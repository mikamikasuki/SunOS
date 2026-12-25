/**
 * End-to-end 探图 workflows: research, compare, decide, plan, learn and write-up. Each run is resumable from the
 * last failed step (the engine reuses succeeded steps), and every number is produced by a deterministic tool node.
 */
import type { WfNode } from './types.js';
import { chain, type WorkflowTemplate } from './templates.js';

const trigger = (): Omit<WfNode, 'position'> & { col: number } => ({ id: 'trigger', type: 'trigger', name: '开始', config: {}, col: 0 });

const criteriaSchema = {
  type: 'object',
  required: ['criteria', 'options', 'reasoning'],
  properties: {
    criteria: { type: 'array', items: { type: 'object', required: ['name', 'weight', 'higherIsBetter'], properties: { name: { type: 'string' }, weight: { type: 'number', description: '1-5，越重要越高' }, higherIsBetter: { type: 'boolean', description: '分数越高越好时为 true；成本、风险、耗时类为 false' } } } },
    options: { type: 'array', items: { type: 'object', required: ['name', 'scores'], properties: { name: { type: 'string' }, scores: { type: 'object', additionalProperties: { type: 'number' }, description: '每个维度名 → 1-10 分，维度名与 criteria 完全一致' }, note: { type: 'string' } } } },
    reasoning: { type: 'string', description: '每个方案在各维度上打这个分的依据，一段一个方案' },
    unknowns: { type: 'array', items: { type: 'string' }, description: '会改变打分、但现在不知道的信息' },
  },
};

export const exploreTemplates: WorkflowTemplate[] = [
  {
    id: 'explore-research', name: '深度研究报告', icon: 'telescope', category: '探索',
    description: '联网查资料，提取关键数字和日期，整理引用，写成一份先讲结论、再讲证据和分歧的报告，保存到日记并发到收件箱。',
    trigger: { type: 'manual' },
    inputs: [{ key: 'question', label: '研究什么', type: 'textarea', required: true }, { key: 'context', label: '我的情况（可选）', type: 'textarea' }],
    graph: chain([
      trigger(),
      { id: 'research', type: 'research', name: '联网研究', col: 1, config: { depth: 'deep', question: '{{input.question}}\n\n用户的情况：{{input.context}}\n\n请分别查清：现状与关键数字、背后的机制、支持和反对的证据（注明证据强弱）、仍有争议的地方、对这位用户意味着什么。每个关键结论后标注来源编号。' } },
      { id: 'facts', type: 'extract', name: '提取数字和日期', col: 2, row: -0.5, config: { text: '{{research.report}}' } },
      { id: 'refs', type: 'cite', name: '整理引用', col: 2, row: 0.5, config: { sources: '{{research.sources}}' } },
      { id: 'write', type: 'llm', name: '写成报告', col: 3, config: {
        system: '你是一名研究编辑，把材料改写成读者能读进去的报告。',
        prompt: '研究材料：\n{{research.report}}\n\n材料中出现的数字和日期（核对用，报告里的数字必须来自这里）：\n{{facts.text}}\n\n参考文献：\n{{refs.markdown}}\n\n写一份报告：开头一段直接回答问题；然后按「现状、机制、证据、分歧、对你意味着什么、下一步」展开，每节是完整的段落；引用用 [n] 标注，编号与参考文献一致；最后附上参考文献原文。材料不足的地方直接说缺什么。',
        output: 'text' } },
      { id: 'save', type: 'journal', name: '保存到日记', col: 4, row: -0.5, config: { kind: 'note', title: '研究：{{input.question}}', body: '{{write.text}}' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 4, row: 0.5, config: { title: '研究报告：{{input.question}}', body: '{{write.text}}{{refs.problems | join:"\\n"}}' } },
    ], [['trigger', 'research'], ['research', 'facts'], ['research', 'refs'], ['facts', 'write'], ['refs', 'write'], ['write', 'save'], ['write', 'send']]),
  },
  {
    id: 'explore-compare', name: '方案对比', icon: 'scale', category: '探索',
    description: 'AI 列出评估维度和打分依据，加权比较由计算步骤完成，并告诉你哪个维度的权重变化会改变结论。',
    trigger: { type: 'manual' },
    inputs: [{ key: 'question', label: '要比较什么', type: 'textarea', required: true }, { key: 'options', label: '候选方案（每行一个）', type: 'textarea', required: true }, { key: 'priorities', label: '我最看重什么（可选）', type: 'textarea' }],
    graph: chain([
      trigger(),
      { id: 'score', type: 'llm', name: '定维度并打分', col: 1, config: {
        system: '你是一名决策分析师，打分要有依据，不确定时给中间分并写进 unknowns。',
        prompt: '要比较的问题：{{input.question}}\n候选方案：\n{{input.options}}\n用户最看重：{{input.priorities}}\n\n列出 4-7 个评估维度（含权重 1-5，成本和风险类维度 higherIsBetter=false），给每个方案在每个维度打 1-10 分，写出打分依据。',
        output: 'json', schema: criteriaSchema } },
      { id: 'rank', type: 'compare', name: '加权比较', col: 2, config: { criteria: '{{score.data.criteria}}', options: '{{score.data.options}}' } },
      { id: 'write', type: 'llm', name: '写对比结论', col: 3, config: {
        prompt: '问题：{{input.question}}\n\n计算结果：\n{{rank.text}}\n\n打分依据：\n{{score.data.reasoning}}\n\n未知信息：{{score.data.unknowns | join:"；"}}\n\n写一份对比结论：先说在当前权重下哪个方案领先、领先多少；再逐个方案说明它赢在哪、输在哪；然后说明结论对哪个维度最敏感，以及要补哪些信息才能更确定。不要改动计算结果里的分数。',
        output: 'text' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 4, config: { title: '方案对比：{{input.question}}', body: '{{write.text}}\n\n---\n{{rank.text}}' } },
    ], [['trigger', 'score'], ['score', 'rank'], ['rank', 'write'], ['write', 'send']]),
  },
  {
    id: 'explore-decide', name: '帮我做决定', icon: 'split', category: '探索',
    description: '在方案对比的基础上做事前验证和可逆性判断；领先不明显时列出要补的信息并建成待办，领先明显时把决定记进日记。',
    trigger: { type: 'manual' },
    inputs: [{ key: 'decision', label: '要做什么决定', type: 'textarea', required: true }, { key: 'options', label: '选项（每行一个）', type: 'textarea', required: true }, { key: 'constraints', label: '限制条件（预算、时间、家人意见等）', type: 'textarea' }],
    graph: chain([
      trigger(),
      { id: 'score', type: 'llm', name: '定维度并打分', col: 1, config: {
        system: '你是一名决策分析师，打分要有依据，不确定时给中间分并写进 unknowns。',
        prompt: '决定：{{input.decision}}\n选项：\n{{input.options}}\n限制条件：{{input.constraints}}\n\n列出 4-7 个评估维度（含权重 1-5，成本和风险类 higherIsBetter=false），给每个选项打 1-10 分并写出依据。',
        output: 'json', schema: criteriaSchema } },
      { id: 'rank', type: 'compare', name: '加权比较', col: 2, config: { criteria: '{{score.data.criteria}}', options: '{{score.data.options}}' } },
      { id: 'premortem', type: 'llm', name: '事前验证', col: 3, config: {
        prompt: '决定：{{input.decision}}\n当前领先：{{rank.winner}}\n比较结果：\n{{rank.text}}\n\n假设一年后回头看，选择「{{rank.winner}}」被证明是错的。写出最可能的三个原因、每个原因的早期信号，以及这个决定有多容易反悔（反悔的代价和时间窗口）。',
        output: 'json', fields: [{ name: 'analysis', label: '分析', type: 'text' }, { name: 'checks', label: '要补的信息', type: 'list', description: '3-5 条可执行的核实动作，动词开头' }] } },
      { id: 'close', type: 'condition', name: '领先明显吗', col: 4, config: { left: '{{rank.margin}}', operator: 'gt', right: '15' } },
      { id: 'record', type: 'journal', name: '记录决定', col: 5, row: -0.5, config: { kind: 'reflection', title: '决定：{{input.decision}}', body: '选择：{{rank.winner}}\n\n{{rank.text}}\n\n{{premortem.data.analysis}}' } },
      { id: 'todo', type: 'tasks', name: '建成待办', col: 5, row: 0.5, config: { items: '{{premortem.data.checks}}', dueInDays: 7 } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 6, config: { title: '决定分析：{{input.decision}}', body: '{{rank.text}}\n\n{{premortem.data.analysis}}' } },
    ], [['trigger', 'score'], ['score', 'rank'], ['rank', 'premortem'], ['premortem', 'close'], ['close', 'record', 'true'], ['close', 'todo', 'false'], ['premortem', 'send']]),
  },
  {
    id: 'explore-plan', name: '行动计划', icon: 'target', category: '探索',
    description: '把目标拆成里程碑和本周待办，算出总工时和缓冲，列出风险与应对，并把待办建好。',
    trigger: { type: 'manual' },
    inputs: [{ key: 'goal', label: '目标', type: 'textarea', required: true }, { key: 'days', label: '期限（天）', type: 'number', default: '60' }, { key: 'hours', label: '每周能投入的小时数', type: 'number', default: '6' }, { key: 'constraints', label: '已有基础和限制（可选）', type: 'textarea' }],
    graph: chain([
      trigger(),
      { id: 'plan', type: 'llm', name: '拆解计划', col: 1, config: {
        system: '你是一名项目教练，计划要具体到第一周就能开始。',
        prompt: '目标：{{input.goal}}\n期限：{{input.days}} 天\n每周可投入：{{input.hours}} 小时\n基础和限制：{{input.constraints}}\n\n拆成 3-6 个里程碑（每个带完成标准和预计小时数；总工时由后面的计算步骤加总，正文不要自己写总数），再给出前两周的具体待办（动词开头，每个不超过 2 小时，dueInDays 为距今天数），最后列出 3 个最可能的风险和应对。',
        output: 'json', fields: [
          { name: 'milestones', label: '里程碑', type: 'objects', itemFields: [{ name: 'title', type: 'text' }, { name: 'done', type: 'text' }, { name: 'hours', type: 'number' }] },
          { name: 'tasks', label: '前两周待办', type: 'objects', itemFields: [{ name: 'title', type: 'text' }, { name: 'dueInDays', type: 'number' }] },
          { name: 'risks', label: '风险与应对', type: 'list' },
          { name: 'markdown', label: '计划正文', type: 'text' },
        ] } },
      { id: 'budget', type: 'calc', name: '算时间够不够', col: 2, config: { vars: '里程碑工时=[{{plan.data.milestones | pluck:"hours" | join:", "}}]\n每周={{input.hours}}\n天数={{input.days}}', expressions: '总工时=sum(里程碑工时)\n可用工时=每周*天数/7\n缓冲=可用工时-总工时\n缓冲比例=round(缓冲/总工时*100, 1)\n需要周数=ceil(总工时/每周)' } },
      { id: 'create', type: 'tasks', name: '创建待办', col: 3, row: -0.5, config: { items: '{{plan.data.tasks}}' } },
      { id: 'save', type: 'journal', name: '保存计划', col: 3, row: 0.5, config: { kind: 'note', title: '计划：{{input.goal}}', body: '{{plan.data.markdown}}\n\n时间预算：\n{{budget.text}}\n\n风险与应对：\n- {{plan.data.risks | join:"\\n- "}}' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 4, config: { title: '计划已建好：{{input.goal}}', body: '时间预算：\n{{budget.text}}\n\n已创建 {{create.count}} 个待办，完整计划在日记里。' } },
    ], [['trigger', 'plan'], ['plan', 'budget'], ['plan', 'create'], ['budget', 'save'], ['create', 'send'], ['save', 'send']]),
  },
  {
    id: 'explore-learn', name: '学习路线', icon: 'brain', category: '探索',
    description: '为一个主题排出从入门到进阶的模块，按你每周的时间算出周数，给每个模块写讲解、练习和自测题，并把模块建成待办。',
    trigger: { type: 'manual' },
    inputs: [{ key: 'topic', label: '想学什么', type: 'textarea', required: true }, { key: 'level', label: '现在的基础', type: 'text', default: '零基础' }, { key: 'hours', label: '每周能学几小时', type: 'number', default: '5' }],
    graph: chain([
      trigger(),
      { id: 'syllabus', type: 'llm', name: '排模块', col: 1, config: {
        system: '你是一名课程设计师，模块之间有清楚的先后依赖。',
        prompt: '主题：{{input.topic}}\n基础：{{input.level}}\n\n排出 5-8 个学习模块，从入门到进阶，每个模块写清学完能做什么、预计小时数和前置模块。',
        output: 'json', fields: [
          { name: 'modules', label: '模块', type: 'objects', itemFields: [{ name: 'title', type: 'text' }, { name: 'outcome', type: 'text' }, { name: 'hours', type: 'number' }] },
        ] } },
      { id: 'weeks', type: 'calc', name: '算周数', col: 2, row: -0.5, config: { vars: '模块工时=[{{syllabus.data.modules | pluck:"hours" | join:", "}}]\n每周={{input.hours}}', expressions: '总时长=sum(模块工时)\n周数=ceil(总时长/每周)' } },
      { id: 'lessons', type: 'foreach', name: '逐个模块讲解', col: 2, row: 0.5, config: { list: '{{syllabus.data.modules}}', limit: 8,
        prompt: '主题：{{input.topic}}，学习者基础：{{input.level}}。\n模块：{{item.title}}（学完能：{{item.outcome}}）\n\n写这个模块的讲解：核心概念用一个具体例子讲清楚；常见误解；一个 30 分钟内能做完的练习；三道自测题（附答案）。' } },
      { id: 'todo', type: 'tasks', name: '建成待办', col: 3, row: 0.5, config: { items: '{{syllabus.data.modules}}', dueInDays: 7 } },
      { id: 'save', type: 'journal', name: '保存讲义', col: 3, row: -0.5, config: { kind: 'note', title: '学习路线：{{input.topic}}', body: '预计 {{weeks.values.周数}} 周（共 {{weeks.values.总时长}} 小时，每周 {{input.hours}} 小时）。\n\n{{lessons.text}}' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 4, config: { title: '学习路线：{{input.topic}}', body: '共 {{lessons.count}} 个模块，按每周 {{input.hours}} 小时大约 {{weeks.values.周数}} 周学完。讲义已保存到日记，模块已建成待办。' } },
    ], [['trigger', 'syllabus'], ['syllabus', 'weeks'], ['syllabus', 'lessons'], ['syllabus', 'todo'], ['weeks', 'save'], ['lessons', 'save'], ['save', 'send'], ['todo', 'send']]),
  },
  {
    id: 'explore-writeup', name: '地图整理成文', icon: 'file-pen', category: '探索',
    description: '读取一张探图的大纲，按你指定的读者写成一篇连贯的长文，保存到日记。适合把探索结果分享给家人或同事。',
    trigger: { type: 'manual' },
    inputs: [{ key: 'map', label: '哪张地图', type: 'map', required: true }, { key: 'audience', label: '写给谁看', type: 'text', default: '对这个主题不熟悉的家人' }, { key: 'length', label: '大约多少字', type: 'number', default: '2500' }],
    graph: chain([
      trigger(),
      { id: 'outline', type: 'data', name: '读取地图', col: 1, config: { source: 'map_outline', mapId: '{{input.map}}' } },
      { id: 'write', type: 'llm', name: '写成长文', col: 2, config: {
        system: '你是一名科普作者，写给具体的读者，用完整的段落和具体的例子。',
        prompt: '读者：{{input.audience}}\n篇幅：约 {{input.length}} 字\n\n地图大纲：\n{{outline.text}}\n\n把这张地图写成一篇连贯的文章：开头一段说清这件事是什么、为什么值得了解；中间按逻辑顺序展开，挑最重要的分支讲透，不必面面俱到；每个小节是几段完整的话，不要写成提纲；结尾给出读者可以做的下一步。大纲里没有的事实不要补。',
        output: 'text' } },
      { id: 'save', type: 'journal', name: '保存到日记', col: 3, config: { kind: 'note', title: '整理成文：{{outline.items.0}}', body: '{{write.text}}' } },
    ], [['trigger', 'outline'], ['outline', 'write'], ['write', 'save']]),
  },
];
