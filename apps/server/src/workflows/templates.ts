import type { WfEdge, WfGraph, WfInput, WfNode, WfTrigger } from './types.js';

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: '规划' | '学习' | '资讯' | '健康' | '投资' | '探索';
  trigger: WfTrigger;
  inputs: WfInput[];
  graph: WfGraph;
}

/** Lays nodes out left-to-right in the order given; `row` offsets parallel branches. */
export function chain(nodes: (Omit<WfNode, 'position'> & { col: number; row?: number })[], edges: [string, string, string?][]): WfGraph {
  return {
    nodes: nodes.map(({ col, row = 0, ...n }) => ({ ...n, position: { x: col * 300, y: 160 + row * 170 } })),
    edges: edges.map(([source, target, sourceHandle], i): WfEdge => ({ id: `e${i}`, source, target, sourceHandle: sourceHandle ?? null })),
  };
}

const trigger = (col = 0): Omit<WfNode, 'position'> & { col: number } => ({ id: 'trigger', type: 'trigger', name: '开始', config: {}, col });

export const templates: WorkflowTemplate[] = [
  {
    id: 'daily-brief', name: '每日简报', icon: 'sunrise', category: '规划',
    description: '每天早上汇总今天的待办、逾期事项、待复习的知识点和最近的状态，生成一份「今天怎么过」的计划发到收件箱。',
    trigger: { type: 'schedule', cron: '0 8 * * *' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'tasks', type: 'data', name: '今日待办', config: { source: 'tasks_due' }, col: 1, row: -1 },
      { id: 'reviews', type: 'data', name: '待复习', config: { source: 'reviews_due' }, col: 1, row: 0 },
      { id: 'recent', type: 'data', name: '近 3 天记录', config: { source: 'journal', days: 3 }, col: 1, row: 1 },
      { id: 'plan', type: 'llm', name: '制定今日计划', col: 2, config: {
        system: '你是高效而体贴的个人助理，擅长用「最重要的三件事」方法规划一天。',
        prompt: '今天是 {{trigger.date}}（星期{{trigger.weekday}}）。\n\n今天及逾期的待办：\n{{tasks.text}}\n\n待复习知识点：\n{{reviews.text}}\n\n最近 3 天的记录：\n{{recent.text}}\n\n请输出 Markdown：\n1. **今天最重要的 3 件事**（说明理由）\n2. 建议的时间安排（上午/下午/晚上）\n3. 可以推迟或删掉的事项\n4. 一句根据最近状态的提醒（睡眠、情绪、运动等，没有数据就略过）',
        output: 'text' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '每日简报 · {{trigger.date}}', body: '{{plan.text}}' } },
    ], [['trigger', 'tasks'], ['trigger', 'reviews'], ['trigger', 'recent'], ['tasks', 'plan'], ['reviews', 'plan'], ['recent', 'plan'], ['plan', 'send']]),
  },
  {
    id: 'weekly-review', name: '每周复盘', icon: 'calendar-check', category: '规划',
    description: '每周日晚上回顾本周完成的事、日记和所有地图的进度，写入复盘日记，并把下周优先事项自动创建为待办。',
    trigger: { type: 'schedule', cron: '0 20 * * 0' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'done', type: 'data', name: '本周完成', config: { source: 'tasks_completed', days: 7 }, col: 1, row: -1 },
      { id: 'journal', type: 'data', name: '本周日记', config: { source: 'journal', days: 7 }, col: 1, row: 0 },
      { id: 'maps', type: 'data', name: '地图进度', config: { source: 'maps_progress' }, col: 1, row: 1 },
      { id: 'stalled', type: 'data', name: '拖着没进展的事', config: { source: 'stalled' }, col: 1, row: 2 },
      { id: 'review', type: 'llm', name: '生成复盘', col: 2, config: {
        system: '你是一位人生教练，帮助用户做每周复盘（GTD Weekly Review + 敏捷回顾）。基于事实，不编造。复盘要成为下一轮的训练数据：写出和预期差在哪、背后的原因、一条下次可以照做的规则。对拖着没进展的事逐条判断：只看从今天起的代价和收益，已经花掉的时间不能作为继续的理由，给出「继续 / 缩小 / 停止」之一和一句理由；继续的写清下周的最小一步。',
        prompt: '本周完成：\n{{done.text}}\n\n本周日记：\n{{journal.text}}\n\n各地图进度：\n{{maps.text}}\n\n拖着没进展的事：\n{{stalled.text}}\n\n请给出复盘，并在最后写一节「止损清单」。',
        output: 'json',
        fields: [
          { name: 'markdown', label: '复盘', type: 'text', description: '完整复盘：本周亮点、遇到的问题、和预期差在哪及原因、学到的一条规则、各目标进展评价，最后一节「止损清单」（每件拖着的事：继续 / 缩小 / 停止 + 理由）' },
          { name: 'priorities', label: '下周优先事项', type: 'list', description: '3-5 个可执行的待办标题' },
        ] } },
      { id: 'save', type: 'journal', name: '写入复盘', col: 3, row: -1, config: { kind: 'reflection', title: '每周复盘 · {{trigger.date}}', body: '{{review.data.markdown}}' } },
      { id: 'todo', type: 'tasks', name: '创建下周待办', col: 3, row: 0, config: { items: '{{review.data.priorities}}', dueInDays: 7 } },
      { id: 'notify', type: 'inbox', name: '通知', col: 3, row: 1, config: { title: '每周复盘已生成', body: '{{review.data.markdown}}\n\n---\n已为下周创建 {{todo.count}} 个待办。' } },
    ], [['trigger', 'done'], ['trigger', 'journal'], ['trigger', 'maps'], ['trigger', 'stalled'], ['done', 'review'], ['journal', 'review'], ['maps', 'review'], ['stalled', 'review'], ['review', 'save'], ['review', 'todo'], ['todo', 'notify']]),
  },
  {
    id: 'review-cards', name: '每日知识复习', icon: 'brain', category: '学习',
    description: '基于间隔重复（SM-2），把今天到期的知识点生成为主动回忆的问答卡片发到收件箱；没有到期内容时什么也不做。',
    trigger: { type: 'schedule', cron: '30 7 * * *' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'due', type: 'data', name: '到期知识点', config: { source: 'reviews_due' }, col: 1 },
      { id: 'has', type: 'condition', name: '有需要复习的吗', config: { left: '{{due.count}}', operator: 'gt', right: '0' }, col: 2 },
      { id: 'cards', type: 'llm', name: '生成回忆卡片', col: 3, config: {
        system: '你是学习科学专家，擅长主动回忆（active recall）。',
        prompt: '为下面每个知识点各出 1-2 个主动回忆问题，问题在前，答案折叠在 <details> 中：\n{{due.text}}',
        output: 'text' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 4, config: { title: '今日复习 · {{due.count}} 个知识点', body: '{{cards.text}}\n\n> 复习完到对应知识地图里给自己打分，系统会安排下一次复习。' } },
    ], [['trigger', 'due'], ['due', 'has'], ['has', 'cards', 'true'], ['cards', 'send']]),
  },
  {
    id: 'rss-digest', name: '订阅资讯摘要', icon: 'rss', category: '资讯',
    description: '读取一个或多个 RSS 源，结合你的知识地图筛出真正相关的内容，生成精选摘要。',
    trigger: { type: 'manual' },
    inputs: [{ key: 'feeds', label: '订阅地址（每行一个）', type: 'textarea', default: 'https://hnrss.org/frontpage', required: true }],
    graph: chain([
      trigger(),
      { id: 'feed', type: 'rss', name: '读取订阅', config: { url: '{{input.feeds}}', limit: 15 }, col: 1, row: 0 },
      { id: 'interests', type: 'data', name: '我在学什么', config: { source: 'maps_progress' }, col: 1, row: 1 },
      { id: 'digest', type: 'llm', name: '精选摘要', col: 2, config: {
        system: '你是信息策展人，帮助用户对抗信息过载。只挑最值得读的。',
        prompt: '我的学习与目标地图：\n{{interests.text}}\n\n最新条目：\n{{feed.text}}\n\n挑出最值得读的 5 条，每条：标题（带链接）、一句话说明它讲了什么、为什么和我相关。最后用一句话概括今天的趋势。',
        output: 'text' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '资讯精选 · {{trigger.date}}', body: '{{digest.text}}' } },
    ], [['trigger', 'feed'], ['trigger', 'interests'], ['feed', 'digest'], ['interests', 'digest'], ['digest', 'send']]),
  },
  {
    id: 'page-to-map', name: '网页 → 知识地图', icon: 'file-input', category: '学习',
    description: '读取一篇文章或文档，提炼出核心概念并追加到你选择的知识地图里，再生成一份阅读笔记。',
    trigger: { type: 'manual' },
    inputs: [
      { key: 'url', label: '文章地址', type: 'url', required: true },
      { key: 'map', label: '写入哪张地图', type: 'map', required: true },
    ],
    graph: chain([
      trigger(),
      { id: 'page', type: 'http', name: '读取网页', config: { method: 'GET', url: '{{input.url}}' }, col: 1 },
      { id: 'extract', type: 'llm', name: '提炼概念', col: 2, config: {
        system: '你擅长把文章拆解为可学习的知识点。',
        prompt: '文章标题：{{page.title}}\n\n正文：\n{{page.text}}\n\n提炼 3-8 个核心概念，并写一份阅读笔记。',
        output: 'json',
        fields: [
          { name: 'concepts', label: '核心概念', type: 'objects', itemFields: [{ name: 'title', type: 'text' }, { name: 'summary', type: 'text' }] },
          { name: 'notes', label: '阅读笔记', type: 'text', description: '要点、金句、疑问' },
        ] } },
      { id: 'write', type: 'map_nodes', name: '写入地图', col: 3, row: 0, config: { mapId: '{{input.map}}', items: '{{extract.data.concepts}}' } },
      { id: 'note', type: 'journal', name: '保存笔记', col: 3, row: 1, config: { kind: 'note', title: '阅读：{{page.title}}', body: '来源：{{input.url}}\n\n{{extract.data.notes}}' } },
    ], [['trigger', 'page'], ['page', 'extract'], ['extract', 'write'], ['extract', 'note']]),
  },
  {
    // 结构性思维 + 动态发展观: a monthly look at what is shifting in one field, from fresh research, so the person stays
    // on the side of the structure that gains instead of noticing too late.
    id: 'structure-scan', name: '每月结构扫描', icon: 'network', category: '资讯',
    description: '每月联网查一次你关心的行业或方向，画出参与者、规则、成本曲线、资本和人群的变化，推出谁受益、谁受损和下一步，发到收件箱。',
    trigger: { type: 'schedule', cron: '0 9 1 * *' },
    inputs: [{ key: 'topic', label: '关心的行业或方向（例如：AI 编程工具对初级程序员岗位的影响）', type: 'text', required: true }],
    graph: chain([
      trigger(),
      { id: 'research', type: 'research', name: '联网研究', col: 1, config: { depth: 'standard', question: '{{input.topic}}：最近一个月有哪些新的数据、政策、产品、融资和人群变化？写出关键数字和来源，标明哪些是推断。' } },
      { id: 'structure', type: 'structure_analysis', name: '结构分析', col: 2, config: { topic: '{{input.topic}}', context: '{{research.report}}' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '结构扫描 · {{input.topic}} · {{trigger.date}}', body: '{{structure.text}}' } },
    ], [['trigger', 'research'], ['research', 'structure'], ['structure', 'send']]),
  },
  {
    // 实践检验论: judgments are checked against reality on their date; a weekly nudge lists what is due with the conditions
    // that were set for changing one's mind. Without anything due the run stops at the condition and sends nothing.
    id: 'beliefs-recheck', name: '判断簿复查提醒', icon: 'scale', category: '规划',
    description: '每周日晚上列出未来 7 天要复查的判断，以及当初定下的改主意条件，发到收件箱；没有到期的判断时什么也不发。',
    trigger: { type: 'schedule', cron: '0 20 * * 0' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'due', type: 'data', name: '要复查的判断', col: 1, config: { source: 'beliefs_due' } },
      { id: 'has', type: 'condition', name: '有要复查的吗', col: 2, config: { left: '{{due.count}}', operator: 'gt', right: '0' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '这周要复查 {{due.count}} 条判断', body: '{{due.text}}\n\n> 到判断簿里按现实结果标记：仍成立、被证实、被推翻或要修正。' } },
    ], [['trigger', 'due'], ['due', 'has'], ['has', 'send', 'true']]),
  },
  {
    id: 'goal-breakdown', name: '目标拆解为待办', icon: 'target', category: '规划',
    description: '输入一个目标，自动拆成本周就能开始的具体待办，并给出完成标准。',
    trigger: { type: 'manual' },
    inputs: [{ key: 'goal', label: '目标', type: 'textarea', required: true }, { key: 'days', label: '计划天数', type: 'number', default: '14' }],
    graph: chain([
      trigger(),
      { id: 'plan', type: 'llm', name: '拆解目标', col: 1, config: {
        system: '你是项目管理专家，擅长 WBS 拆解与 SMART 原则。',
        prompt: '目标：{{input.goal}}\n计划周期：{{input.days}} 天\n\n拆成 5-10 个具体可执行的待办（动词开头，每个 ≤ 2 小时），按执行顺序排列，并在周期内合理分配截止时间（dueInDays 为距今天数，0 表示今天）。最后写出完成标准。',
        output: 'json',
        fields: [
          { name: 'tasks', label: '待办', type: 'objects', description: 'dueInDays 为距今天数', itemFields: [{ name: 'title', type: 'text' }, { name: 'dueInDays', type: 'number' }] },
          { name: 'criteria', label: '完成标准', type: 'text' },
        ] } },
      { id: 'create', type: 'tasks', name: '创建待办', col: 2, config: { items: '{{plan.data.tasks}}' } },
      { id: 'send', type: 'inbox', name: '通知', col: 3, config: { title: '已拆解：{{input.goal}}', body: '已创建 {{create.count}} 个待办：\n\n- {{create.created | join:"\\n- "}}\n\n**完成标准**：{{plan.data.criteria}}' } },
    ], [['trigger', 'plan'], ['plan', 'create'], ['create', 'send']]),
  },
  {
    id: 'health-insight', name: '每周健康报告', icon: 'heart-pulse', category: '健康',
    description: '每周六晚上读取最近 14 天的饮食、运动、睡眠、心率和体重数据，找出彼此的关联，给出下周一个可衡量的小实验，并把它加入待办。',
    trigger: { type: 'schedule', cron: '0 21 * * 6' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'records', type: 'data', name: '健康数据', config: { source: 'health', days: 14 }, col: 1 },
      { id: 'insight', type: 'llm', name: '分析模式', col: 2, config: {
        system: '你是谨慎的健康教练，只基于数据给出观察，不做医疗诊断；出现明显异常时建议就医。',
        prompt: '最近 14 天的健康数据：\n{{records.text}}\n\n请写一份每周健康报告：1）这周做得好的地方；2）观察到的模式和彼此的关联（引用具体日期和数字）；3）一个为期 7 天、可衡量的小实验。数据不足的方面直接说明需要补充什么记录。',
        output: 'json', fields: [{ name: 'report', label: '报告', type: 'text' }, { name: 'experiment', label: '小实验', type: 'list', description: '1-2 条，写成可执行的待办' }] } },
      { id: 'todo', type: 'tasks', name: '加入待办', col: 3, row: 0.5, config: { items: '{{insight.data.experiment}}', dueInDays: 7 } },
      { id: 'send', type: 'inbox', name: '发送报告', col: 3, row: -0.5, config: { title: '每周健康报告', body: '{{insight.data.report}}' } },
    ], [['trigger', 'records'], ['records', 'insight'], ['insight', 'send'], ['insight', 'todo']]),
  },
  {
    id: 'morning-health', name: '晨间身体状态', icon: 'sunrise', category: '健康',
    description: '每天早上根据昨晚睡眠、静息心率和 HRV 判断今天的身体状态，建议今天适合高强度训练、轻松活动还是休息。',
    trigger: { type: 'schedule', cron: '30 7 * * *' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'records', type: 'data', name: '最近健康数据', config: { source: 'health', days: 7 }, col: 1, row: -0.5 },
      // The comparison with the person's own baseline is computed by code; the model explains it instead of estimating it.
      { id: 'signals', type: 'data', name: '身体信号', config: { source: 'body_signals' }, col: 1, row: 0.5 },
      { id: 'readiness', type: 'llm', name: '判断今天的状态', col: 2, config: {
        system: '你是运动恢复教练，参考 WHOOP / Oura 的准备度思路，只依据数据，不做诊断。',
        prompt: '由代码对照本人基线和目标算出的身体信号（数字和「是否偏离」以此为准，不要自己重新判断）：\n{{signals.text}}\n\n最近 7 天数据（最后一行是今天）：\n{{records.text}}\n\n用 3-5 句话判断今天的身体准备度（高 / 中 / 低），说明依据（睡眠、静息心率、HRV 与个人基线的对比），并给出今天的训练与作息建议。数据不足时说明需要佩戴设备或手动记录哪些数据。',
        output: 'text' } },
      { id: 'send', type: 'inbox', name: '发给我', col: 3, config: { title: '今日身体状态 · {{trigger.date}}', body: '{{readiness.text}}' } },
    ], [['trigger', 'records'], ['trigger', 'signals'], ['records', 'readiness'], ['signals', 'readiness'], ['readiness', 'send']]),
  },
  {
    // No model call: the comparison with the person's own baseline and targets is done by code, and a normal day
    // sends nothing.
    id: 'body-signal-alert', name: '身体信号提醒', icon: 'heart-pulse', category: '健康',
    description: '每天早上拿最近几天和你自己的基线、自己的目标比：静息心率、心率变异性、睡眠、步数明显偏离，或者有睡眠欠账、蛋白质长期不够时，发一条到收件箱；一切正常就不打扰。',
    trigger: { type: 'schedule', cron: '20 7 * * *' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'signals', type: 'data', name: '身体信号', col: 1, config: { source: 'body_signals' } },
      { id: 'has', type: 'condition', name: '有需要注意的吗', col: 2, config: { left: '{{signals.count}}', operator: 'gt', right: '0' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '身体信号 · {{trigger.date}} · {{signals.count}} 项需要注意', body: '{{signals.text}}\n\n> 这是和你自己平时的对比，不是诊断。连续几天不回落或身体不舒服，去看医生。' } },
    ], [['trigger', 'signals'], ['signals', 'has'], ['has', 'send', 'true']]),
  },
  {
    // 实践检验论 and 不为面子拒绝事实: evidence is looked for on purpose, the kind against one's own judgment first.
    id: 'beliefs-evidence', name: '为我的判断找证据', icon: 'scale', category: '规划',
    description: '每周六联网查一次判断簿里还没有结论的判断：最近有没有新的数据或事件支持或反对它，优先找反面证据，写明来源和日期，发到收件箱；判断簿是空的就什么也不做。',
    trigger: { type: 'schedule', cron: '0 9 * * 6' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'open', type: 'data', name: '还没有结论的判断', col: 1, config: { source: 'beliefs_open' } },
      { id: 'has', type: 'condition', name: '有判断吗', col: 2, config: { left: '{{open.count}}', operator: 'gt', right: '0' } },
      { id: 'research', type: 'research', name: '找证据', col: 3, config: { depth: 'standard', question: '下面是我记录下来、还没有结论的判断。对每一条，查最近三个月有没有新的数据、事件或研究能检验它。优先找反对它的证据；话题相关但证明不了对错的不算。每条写：支持 / 反对 / 没有找到，证据是什么、来源和日期，以及它有没有触及我写的改主意条件。不要为了平衡硬凑。\n\n{{open.text}}' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 4, config: { title: '判断簿的新证据 · {{trigger.date}}', body: '{{research.report}}\n\n> 有反面证据的判断，到判断簿里复查：推翻、修正，或者写明为什么仍然成立。' } },
    ], [['trigger', 'open'], ['open', 'has'], ['has', 'research', 'true'], ['research', 'send']]),
  },
  {
    // 自我革命: a rule that keeps being broken is a wrong rule, not a weak person.
    id: 'rules-review', name: '反复违反的规则', icon: 'list-checks', category: '规划',
    description: '每月 1 号晚上看一遍复盘里总结的规则：哪些被违反了两次以上，把它们改成更小、触发条件更明确的版本，发到收件箱；没有这样的规则就不打扰。',
    trigger: { type: 'schedule', cron: '0 20 1 * *' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'broken', type: 'data', name: '被反复违反的规则', col: 1, config: { source: 'lessons_broken' } },
      { id: 'has', type: 'condition', name: '有这样的规则吗', col: 2, config: { left: '{{broken.count}}', operator: 'gt', right: '0' } },
      { id: 'rewrite', type: 'llm', name: '把规则改小', col: 3, config: {
        system: '你帮一个人修改他自己定下却反复做不到的规则。规则做不到，问题在规则，不在人。不评判。',
        prompt: '下面是被违反了两次以上的规则，以及每次违反时他自己记录的原话：\n{{broken.text}}\n\n对每一条：1）根据违反时的原话，说出它为什么做不到（触发条件太模糊、动作太大，还是时机不对）；2）给出一条改小的规则，写成「当……就……」，触发条件要是能看见的具体时刻，动作要在两分钟内能开始；3）说明怎样算做到了。不要增加规则的数量。',
        output: 'text' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 4, config: { title: '{{broken.count}} 条规则需要改小', body: '{{rewrite.text}}' } },
    ], [['trigger', 'broken'], ['broken', 'has'], ['has', 'rewrite', 'true'], ['rewrite', 'send']]),
  },
  {
    id: 'decision-two-paths', name: '做决定前看两条路', icon: 'network', category: '规划',
    description: '写下一个要做的选择和你的情况：先联网查同类人的实际结果和成本，再并排给出多数人的选择和按孙学原则的选择，各自推演到哪里、好处和代价、什么时候常规选择反而更好，以及怎么用现实检验。',
    trigger: { type: 'manual' },
    inputs: [
      { key: 'question', label: '要做的选择（例如：工作三年，要不要辞职读全日制 MBA）', type: 'text', required: true },
      { key: 'situation', label: '你的情况（年龄、收入、存款、限制，越具体越好）', type: 'textarea' },
    ],
    graph: chain([
      trigger(),
      { id: 'research', type: 'research', name: '查真实结果', col: 1, config: { depth: 'standard', question: '{{input.question}}。查处在类似情况的人实际的结果：成功和失败的比例、花费、回报周期、常见的失败原因。写出关键数字、来源和日期，标明哪些是推断。' } },
      { id: 'paths', type: 'two_paths', name: '两条路对比', col: 2, config: { question: '{{input.question}}', context: '我的情况：{{input.situation}}\n\n查到的事实：\n{{research.report}}' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '两条路 · {{input.question}}', body: '{{paths.text}}' } },
    ], [['trigger', 'research'], ['research', 'paths'], ['paths', 'send']]),
  },
  {
    // 长期复利主义: where the week's finished work went. No model call; silent in a week with nothing finished.
    id: 'compound-weekly', name: '复利周报', icon: 'calendar-check', category: '规划',
    description: '每周日晚上统计这一周完成的事里，复利（会积累下技能、作品、资产、健康）、维护、消耗各占多少，和上一周比；消耗多于复利时点出可以不做的几件。全部由代码统计，不调用模型。',
    trigger: { type: 'schedule', cron: '30 21 * * 0' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'week', type: 'data', name: '这一周完成的事', col: 1, config: { source: 'value_week' } },
      { id: 'has', type: 'condition', name: '这周完成过事吗', col: 2, config: { left: '{{week.count}}', operator: 'gt', right: '0' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '复利周报 · {{trigger.date}}', body: '{{week.text}}\n\n> 复利的事会越做越值钱；消耗的事做完就没了。' } },
    ], [['trigger', 'week'], ['week', 'has'], ['has', 'send', 'true']]),
  },
  {
    // 现实主义: money in numbers against last month, by category. No model call.
    id: 'money-monthly', name: '每月钱的体检', icon: 'calendar-check', category: '生活',
    description: '每月 1 号把最近 30 天花掉、攒下、定投的钱和上个月比，列出比上个月多花最多的分类，以及留下来的钱占多少。全部由代码统计，没有记账就不打扰。',
    trigger: { type: 'schedule', cron: '0 10 1 * *' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'money', type: 'data', name: '最近两个月的钱', col: 1, config: { source: 'money_month' } },
      { id: 'has', type: 'condition', name: '有记账吗', col: 2, config: { left: '{{money.count}}', operator: 'gt', right: '0' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '每月钱的体检 · {{trigger.date}}', body: '{{money.text}}\n\n> 多花最多的那一类，下个月先给它定一个上限。' } },
    ], [['trigger', 'money'], ['money', 'has'], ['has', 'send', 'true']]),
  },
  {
    // 动态发展观: conclusions about prices, jobs and rules expire. No model call.
    id: 'stale-maps-monthly', name: '过期结论提醒', icon: 'calendar-check', category: '规划',
    description: '每月 15 号列出结论已经过期的地图：做决定、做计划类超过 90 天，学习类超过一年，附上原因和链接，提醒你重新核实后再用它做决定。没有过期的就不打扰。',
    trigger: { type: 'schedule', cron: '0 10 15 * *' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'stale', type: 'data', name: '过期的地图', col: 1, config: { source: 'maps_stale' } },
      { id: 'has', type: 'condition', name: '有过期的吗', col: 2, config: { left: '{{stale.count}}', operator: 'gt', right: '0' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '{{stale.count}} 张地图的结论过期了', body: '{{stale.text}}' } },
    ], [['trigger', 'stale'], ['stale', 'has'], ['has', 'send', 'true']]),
  },
  {
    // 非对称竞争: low cost, bounded loss, upside with evidence, few competitors.
    id: 'asymmetric-radar', name: '非对称机会雷达', icon: 'network', category: '资讯',
    description: '每周一联网扫一遍你关心的领域，只找下行有限、上行有依据、竞争还不充分的机会：每个写出最大损失、上行的依据和来源、有多少人在做，以及花多少钱多少天能做一次最小验证。找不到就直说。',
    trigger: { type: 'schedule', cron: '0 9 * * 1' },
    inputs: [{ key: 'field', label: '关心的领域（例如：AI 工具出海、小红书知识付费、二手奢侈品）', type: 'text', required: true }],
    graph: chain([
      trigger(),
      { id: 'scan', type: 'research', name: '找非对称机会', col: 1, config: { depth: 'standard', question: '在「{{input.field}}」里，找最近三个月出现的、普通人能参与的非对称机会：下行有限（最坏损失可以说清并且承受得起）、上行有依据（有真实的收入、增长或需求数据）、竞争还不充分（做的人少，或者有明确的差异点）。每个机会写：1）是什么；2）最大损失（钱和时间）；3）上行的依据，带数字、来源和日期；4）现在大概有多少人在做、凭什么还能进；5）一次最小验证：花多少钱、多少天、看什么结果算成立。最多 3 个，宁缺毋滥；没有找到符合条件的就直说，不要把热门赛道当成机会。区分事实和推断。' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 2, config: { title: '非对称机会雷达 · {{input.field}} · {{trigger.date}}', body: '{{scan.report}}\n\n> 先做最小验证，拿到自己的数据再加码。' } },
    ], [['trigger', 'scan'], ['scan', 'send']]),
  },
  {
    // 不把共识当唯一答案: a popular claim checked against evidence on both sides.
    id: 'consensus-check', name: '检验一个流行说法', icon: 'scale', category: '规划',
    description: '写下一个大家都这么说的说法（例如「学历越高越好找工作」），联网找支持和反对它的证据，判断它成立、部分成立还是不成立，在什么条件下成立，以及它对你意味着什么。',
    trigger: { type: 'manual' },
    inputs: [
      { key: 'claim', label: '要检验的说法', type: 'text', required: true },
      { key: 'situation', label: '你的情况（可选，写了会说明它对你意味着什么）', type: 'textarea' },
    ],
    graph: chain([
      trigger(),
      { id: 'check', type: 'research', name: '找两边的证据', col: 1, config: { depth: 'standard', question: '检验这个流行说法：「{{input.claim}}」。分别找支持它和反对它的证据，优先用大样本数据、官方统计和研究，其次是亲历者；每条写来源和日期。然后给出判断：成立 / 部分成立 / 不成立，说清在什么条件下成立、什么条件下不成立，以及多数人为什么相信它。最后结合这个人的情况说明它对他意味着什么：{{input.situation}}。区分事实、推断和观点。' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 2, config: { title: '流行说法检验 · {{input.claim}}', body: '{{check.report}}' } },
    ], [['trigger', 'check'], ['check', 'send']]),
  },
  {
    // 实践检验论: learning counts when something is built; three next concepts each with a small practice.
    id: 'weekly-learning-plan', name: '每周学习计划', icon: 'brain', category: '学习',
    description: '每周一从一张知识地图里挑出接下来最该学的 3 个知识点，每个配一个能做出来的小练习，直接加进待办；地图学完了就不打扰。',
    trigger: { type: 'schedule', cron: '0 8 * * 1' },
    inputs: [{ key: 'map', label: '哪张知识地图', type: 'map', required: true }],
    graph: chain([
      trigger(),
      { id: 'left', type: 'data', name: '还没掌握的知识点', col: 1, config: { source: 'map_unlearned', mapId: '{{input.map}}' } },
      { id: 'has', type: 'condition', name: '还有没学的吗', col: 2, config: { left: '{{left.count}}', operator: 'gt', right: '0' } },
      { id: 'pick', type: 'llm', name: '挑 3 个并配练习', col: 3, config: {
        system: '你是学习教练。学会的标准是做出来，不是看过。',
        prompt: '这张地图里还没掌握的知识点：\n{{left.text}}\n\n挑出接下来最该学的 3 个：先学别的知识点依赖的基础，再学能马上用上的。每个配一个本周能完成、能做出东西的小练习（30-90 分钟，写清做出什么算完成）。待办标题写成「学 X：做出 Y」，dueInDays 分别为 1、3、5。',
        output: 'json',
        fields: [
          { name: 'tasks', label: '待办', type: 'objects', description: 'dueInDays 为距今天数', itemFields: [{ name: 'title', type: 'text' }, { name: 'dueInDays', type: 'number' }] },
          { name: 'why', label: '为什么先学这 3 个', type: 'text' },
        ] } },
      { id: 'create', type: 'tasks', name: '加进待办', col: 4, config: { items: '{{pick.data.tasks}}' } },
      { id: 'send', type: 'inbox', name: '通知', col: 5, config: { title: '本周学习计划 · {{trigger.date}}', body: '已加入 {{create.count}} 个待办：\n\n- {{create.created | join:"\\n- "}}\n\n{{pick.data.why}}' } },
    ], [['trigger', 'left'], ['left', 'has'], ['has', 'pick', 'true'], ['pick', 'create'], ['create', 'send']]),
  },
  {
    // 第一性原理 and 自我革命: the variable a judgment or plan has not accounted for.
    id: 'blindspot-scan', name: '盲区扫描', icon: 'scale', category: '规划',
    description: '每月 28 号晚上，对照你判断簿里没有结论的判断和正在做的地图，找出每件事里还没考虑到、却可能改变结论的关键变量，以及一个能尽快弄清它的问题。没有判断和地图就不打扰。',
    trigger: { type: 'schedule', cron: '0 20 28 * *' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'beliefs', type: 'data', name: '没有结论的判断', col: 1, config: { source: 'beliefs_open' } },
      { id: 'has', type: 'condition', name: '有判断吗', col: 2, config: { left: '{{beliefs.count}}', operator: 'gt', right: '0' } },
      { id: 'maps', type: 'data', name: '正在做的地图', col: 3, config: { source: 'maps_progress' } },
      { id: 'scan', type: 'llm', name: '找漏掉的变量', col: 4, config: {
        system: '你是一个专找漏洞的审稿人：不评价判断对不对，只找它没考虑的东西。区分事实、假设和推测，不编造数据。',
        prompt: '这个人记录下来、还没有结论的判断：\n{{beliefs.text}}\n\n他正在做的地图：\n{{maps.text}}\n\n挑最重要的 3 条判断，每条写：1）它依赖但没有说出来的假设；2）一个还没考虑到、却可能让结论反过来的变量（比如成本结构、政策、竞争者的反应、时间、自己的约束），说明它为什么重要；3）一个这周就能弄清这个变量的问题或动作。如果某条判断已经考虑得很周全，直说，不要硬找。',
        output: 'text' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 5, config: { title: '盲区扫描 · {{trigger.date}}', body: '{{scan.text}}' } },
    ], [['trigger', 'beliefs'], ['beliefs', 'has'], ['has', 'maps', 'true'], ['maps', 'scan'], ['scan', 'send']]),
  },
  {
    // 实践检验论: a plan checked against the signals it set for itself, with the person's own records as evidence.
    id: 'life-milestones', name: '人生规划月度对照', icon: 'list-checks', category: '规划',
    description: '每月 1 号晚上，拿人生规划地图里定下的「怎么知道走对了」和风险的早期信号，对照这个月的待办和日记：哪些达到、哪些落后、哪些根本没有记录，每个判定都引用记录原文；落后的给出这个月能做的一步。',
    trigger: { type: 'schedule', cron: '30 20 1 * *' },
    inputs: [{ key: 'map', label: '哪张人生规划地图', type: 'map', required: true }],
    graph: chain([
      trigger(),
      { id: 'check', type: 'milestone_check', name: '里程碑对照', col: 1, config: { mapId: '{{input.map}}' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 2, config: { title: '人生规划月度对照 · {{trigger.date}}', body: '{{check.text}}' } },
    ], [['trigger', 'check'], ['check', 'send']]),
  },
  {
    // 结构性思维: the same bottleneck behind several plans.
    id: 'common-factors-monthly', name: '地图之间的共同点', icon: 'network', category: '规划',
    description: '每月 20 号读你正在做的几张地图，找出在两张以上地图里都出现的约束、假设、资源或风险：一个共同的瓶颈，改善它能同时推进几件事。每个共同点都引用每张地图的原话；找不到就直说。',
    trigger: { type: 'schedule', cron: '0 20 20 * *' }, inputs: [],
    graph: chain([
      trigger(),
      { id: 'common', type: 'common_factors', name: '找共同点', col: 1, config: {} },
      { id: 'has', type: 'condition', name: '找到了吗', col: 2, config: { left: '{{common.count}}', operator: 'gt', right: '0' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', col: 3, config: { title: '你的地图之间的共同点 · {{trigger.date}}', body: '{{common.text}}' } },
    ], [['trigger', 'common'], ['common', 'has'], ['has', 'send', 'true']]),
  },
];
