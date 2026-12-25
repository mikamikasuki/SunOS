import { personalProfileAbout } from '../personal-profile.js';
import { randomUUID } from 'node:crypto';
import { getThinking, type AiService, type ModelRef } from '../ai/index.js';
import { one, rows, tx, type Db, type Queryable } from '../db.js';
import { HttpError, today } from '../http.js';
import { checkPrerequisite, insertDraft, repairDraft, type DraftLink, type DraftNode, type MapRow, type NodeRow } from './service.js';
import { guessPack, packById, packs, SECTIONS_SETTING, sectionLabels, sectionsSchema, type ExplorePack, type SectionSettings } from '../domains/explore/packs.js';
import { capDraftDepth, filterChildren, normTitle, similarity } from './dedupe.js';
import { groundingRules, realityDigest, researchReality, usableRealityReport, type RealityReport } from '../research/reality.js';
import { reviewWithReality } from '../research/reality-review.js';
import { launchMapJob, mapJobRunning, setGeneration, withMapGenerationStart } from './generation.js';
import { generationLaborMindset } from './labor-mindset.js';

/**
 * Knowledge maps are built for someone who knows nothing about the field:
 * first the whole landscape (what it is, history, branches, people, myths,
 * vocabulary, open questions), then every branch is explored in depth in
 * parallel, then learning paths and cross-branch prerequisites are drawn.
 */

const system = `你是一位擅长把复杂领域讲给零基础的人听的老师兼课程设计师。内容要准确、具体、有信息量，避免空话和套话；不要编造人物、机构、论文或链接，不确定时宁可不写。使用简体中文：专有名词、缩写和代码可以用英文，其余不要中英混写（不写「officially 设定」「momentum」这类词）。今天是 ${today()}。\n${groundingRules}`;

const atlasSchema = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '地图标题，≤ 16 字' },
    oneLiner: { type: 'string', description: '一句话讲清这个领域是什么，零基础也能懂' },
    overview: { type: 'string', description: 'Markdown，400-700 字：它研究/解决什么问题、核心思想、和日常生活的联系、学完能做什么' },
    whyLearn: { type: 'string', description: '为什么值得学，2-3 句' },
    history: { type: 'array', items: { type: 'object', properties: { when: { type: 'string' }, event: { type: 'string' } }, required: ['when', 'event'] }, description: '5-8 个关键节点，按时间顺序' },
    branches: {
      type: 'array', description: '6-10 个主要分支/板块，覆盖整个领域的广度，按推荐学习顺序排列',
      items: { type: 'object', properties: { title: { type: 'string' }, summary: { type: 'string', description: '这个分支研究什么，2 句' }, why: { type: 'string', description: '为什么要学它' }, level: { type: 'string', enum: ['入门', '进阶', '高级'] } }, required: ['title', 'summary', 'why', 'level'] },
    },
    people: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, contribution: { type: 'string' } }, required: ['name', 'contribution'] }, description: '4-8 位关键人物或机构' },
    misconceptions: { type: 'array', items: { type: 'object', properties: { myth: { type: 'string' }, truth: { type: 'string' } }, required: ['myth', 'truth'] }, description: '4-6 个初学者常见误解' },
    adjacent: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, relation: { type: 'string' } }, required: ['field', 'relation'] }, description: '3-6 个相邻领域及关系' },
    glossary: { type: 'array', items: { type: 'object', properties: { term: { type: 'string' }, definition: { type: 'string', description: '一句大白话解释' } }, required: ['term', 'definition'] }, description: '15-25 个入门必须认识的术语' },
    frontier: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, note: { type: 'string' } }, required: ['question', 'note'] }, description: '3-6 个前沿方向或尚未解决的问题' },
    starterQuestions: { type: 'array', items: { type: 'string' }, description: '5 个能激发好奇心的入门问题' },
  },
  required: ['title', 'oneLiner', 'overview', 'whyLearn', 'history', 'branches', 'people', 'misconceptions', 'adjacent', 'glossary', 'frontier', 'starterQuestions'],
};

/** Practical sections for needs that are not about learning a field. */
export const needProps = {
  intent: { type: 'string', enum: ['learn', 'decide', 'plan', 'solve'], description: 'learn=想系统了解一个领域；decide=要在几个选项中做选择；plan=主动追求的目标（转行、留学申请、健身计划）；solve=正在困扰用户的问题、症状或故障（失眠、焦虑、电脑卡顿、纠纷）' },
  situationQuestions: { type: 'array', items: { type: 'string' }, description: '3-6 个会显著改变建议的个人情况问题（如预算、年龄、所在城市），learn 时可为空' },
  criteria: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, weight: { type: 'integer', description: '1-5 重要程度' }, why: { type: 'string' } }, required: ['name', 'weight', 'why'] }, description: 'decide 时 4-7 个评估维度，其它可为空' },
  options: {
    type: 'array', description: 'decide/plan/solve 时列出 3-6 个可选方案（具体到类型或做法，必要时给出代表性产品/机构/国家），learn 时为空',
    items: { type: 'object', properties: {
      name: { type: 'string' }, summary: { type: 'string' }, pros: { type: 'array', items: { type: 'string' } }, cons: { type: 'array', items: { type: 'string' } },
      cost: { type: 'string', description: '费用或投入，给出区间' }, bestFor: { type: 'string', description: '适合什么样的人' },
      scores: { type: 'array', items: { type: 'object', properties: { criterion: { type: 'string' }, score: { type: 'integer', description: '1-5' }, note: { type: 'string' } }, required: ['criterion', 'score'] } },
    }, required: ['name', 'summary', 'pros', 'cons', 'cost', 'bestFor', 'scores'] },
  },
  steps: { type: 'array', description: 'plan/decide/solve 时按顺序的行动清单 5-12 步，learn 时可为空', items: { type: 'object', properties: { title: { type: 'string', description: '动词开头' }, detail: { type: 'string' }, when: { type: 'string', description: '什么时候做 / 需要多久' } }, required: ['title', 'detail', 'when'] } },
  costs: { type: 'array', items: { type: 'object', properties: { item: { type: 'string' }, range: { type: 'string' }, note: { type: 'string' } }, required: ['item', 'range'] }, description: '主要费用项和区间，不涉及时为空' },
  risks: { type: 'array', items: { type: 'object', properties: { risk: { type: 'string' }, mitigation: { type: 'string' } }, required: ['risk', 'mitigation'] }, description: '常见的坑、风险和规避方法' },
  resources: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, url: { type: 'string' }, kind: { type: 'string', description: '官方 / 机构 / 工具 / 社区 / 书籍' } }, required: ['title', 'kind'] }, description: '权威渠道和实用工具，只在确信链接存在时填 url' },
  faq: { type: 'array', items: { type: 'object', properties: { q: { type: 'string' }, a: { type: 'string' } }, required: ['q', 'a'] }, description: '5-8 个最常见的问题' },
  redFlags: { type: 'array', items: { type: 'string' }, description: '必须找专业人士（医生、律师、持牌顾问等）的情况，不涉及时为空' },
  sources: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, url: { type: 'string' }, date: { type: 'string' } }, required: ['title', 'url'] }, description: '联网查到的来源，没联网时为空' },
};

/**
 * Optional practical facts for the 须知 tab (2026-11-13: users found it thin). Not required, so maps made before them
 * and models that cannot fill them still validate; the page shows only what is present.
 */
export const needExtras = {
  prerequisites: { type: 'array', items: { type: 'object', properties: { item: { type: 'string' }, detail: { type: 'string', description: '怎么自查、达不到时怎么补' } }, required: ['item', 'detail'] }, description: '开始之前必须具备或确认的条件（资格、技能、资金、时间、证件、身体条件），3-6 条；没有门槛时为空' },
  timeline: { type: 'array', items: { type: 'object', properties: { when: { type: 'string', description: '具体时间点或相对时间，如「每年 12 月」「入学前 6 个月」' }, what: { type: 'string' } }, required: ['when', 'what'] }, description: '申请截止、考试窗口、政策生效、黄金期等关键时间节点，按先后排列；没有明确时间点时为空，不要编造日期' },
  askWho: { type: 'array', items: { type: 'object', properties: { who: { type: 'string', description: '哪一类人，如「目标课题组的在读博士」' }, ask: { type: 'array', items: { type: 'string' }, description: '2-4 个具体问题，问出决定性的事实' } }, required: ['who', 'ask'] }, description: '做决定前最值得请教的 2-4 类人和要问的具体问题：先找真正走过这条路的人，问可验证的事实（真实去向、时间、花费、失败率），不问泛泛的看法' },
};
export const optionExtras = {
  reversibility: { type: 'string', description: '选了之后能否回头：退出要付出什么（时间、钱、机会），哪些决定一旦做了很难撤回' },
  // 六律 fields: each option states its trend, how crowded it is, what it builds up and whether it is the default path,
  // so the page can flag a declining, crowded, non-compounding or consensus-only set of options (option-laws.ts).
  trend: { type: 'object', description: '这条路所在方向的趋势', properties: { direction: { type: 'string', enum: ['增长', '平稳', '萎缩', '不确定'] }, why: { type: 'string', description: '依据：规模、成本曲线、技术替代、政策或人口的具体变化，能写数字就写数字' } }, required: ['direction', 'why'] },
  crowding: { type: 'object', description: '走完这条路以后，在终点（岗位、客户、市场）和同类的人竞争有多挤；不是入口的录取竞争', properties: { level: { type: 'string', enum: ['拥挤', '一般', '空白'] }, figure: { type: 'string', description: '终点的拥挤数字：同期毕业或持证人数对比对口岗位数、每岗投递数、同类店数对比客流；报录比、录取率是入口数字，不填在这里；没有就留空' }, edge: { type: 'string', description: '走完以后在终点凭什么能和同类的人不一样；说不出就留空' } }, required: ['level', 'figure', 'edge'] },
  accrues: { type: 'string', description: '走这条路会积累下什么（技能、作品、资产、信誉、关系、健康）；只是消耗、什么也不积累就留空' },
  mainstream: { type: 'boolean', description: '是不是大多数人默认会选的那条路' },
  // 非对称机会 (P5): numbers code can rank by limited downside and large upside, plus the cheapest test of the option.
  payoff: { type: 'object', description: '收益结构：金额统一用「元」；不知道就填 null，不要编',
    properties: {
      maxLoss: { type: ['number', 'null'], description: '最坏情况下最多损失多少元（含时间折算）' },
      upside: { type: ['number', 'null'], description: '做成时有依据的收益（元），按一般成功者而不是最好的个例' },
      upsideBasis: { type: 'string', description: '上行收益的依据（数据、来源或同类结果）；没有依据就留空' },
      smallestTest: { type: 'string', description: '花最少的钱和时间验证它是否可行的一步' },
      testCost: { type: ['number', 'null'], description: '这个最小验证要花多少元' },
    },
    required: ['maxLoss', 'upside', 'upsideBasis', 'smallestTest', 'testCost'] },
};

const optionsWithExtras = { ...needProps.options, items: { ...needProps.options.items, properties: { ...needProps.options.items.properties, ...optionExtras } } };

/** Extra atlas section when the 孙学 lens is on. */
export const sunLensSchema = {
  type: 'object', description: '用孙学思维审视这个领域',
  properties: {
    era: { type: 'string', description: '这个时代这个领域正在发生的关键变化（时代 × 处境）' },
    increments: { type: 'array', items: { type: 'string' }, description: '3-5 个正在长出来的增量方向' },
    breakpoints: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, detail: { type: 'string' } }, required: ['title', 'detail'] }, description: '3-5 个价值断点：供需未连接、知识未产品化、旧流程又贵又慢的地方' },
    narrative: { type: 'string', description: '这个领域当下最有传播力的叙事或概念，以及谁在占据它' },
    global: { type: 'string', description: '全球格局：哪些地区领先、有哪些信息差或价格差' },
    firstMoves: { type: 'array', items: { type: 'string' }, description: '3 个零基础的人也能马上做、成本低、赢面高的第一步' },
    risks: { type: 'array', items: { type: 'string' }, description: '需要警惕的炒作、幸存者偏差和下行风险' },
  },
  required: ['era', 'increments', 'breakpoints', 'narrative', 'global', 'firstMoves', 'risks'],
};

const branchSchema = {
  type: 'object',
  properties: {
    concepts: {
      type: 'array', description: '8-14 个知识点，按学习顺序；重要知识点可以有 2-4 个子知识点（parent 填父知识点 ref）',
      items: {
        type: 'object',
        properties: {
          ref: { type: 'string' }, parent: { type: 'string', description: "'root' 表示直接属于这个分支" }, title: { type: 'string' },
          summary: { type: 'string', description: '1-2 句：是什么、为什么重要' }, level: { type: 'string', enum: ['入门', '进阶', '高级'] },
          estimate: { type: 'string', description: '学习时长，如「30 分钟」「2 小时」' },
          resources: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, url: { type: 'string' }, type: { type: 'string' } }, required: ['title'] }, description: '0-2 个，只有确信链接存在时才填 url' },
        },
        required: ['ref', 'parent', 'title', 'summary', 'level'],
      },
    },
    project: { type: 'object', properties: { title: { type: 'string' }, summary: { type: 'string' } }, required: ['title', 'summary'], description: '一个能检验这个分支掌握程度的小实践' },
    links: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] }, description: '分支内的先修关系（from 要先学），from 和 to 填知识点的 ref' },
  },
  required: ['concepts', 'project'],
};

const pathsSchema = {
  type: 'object',
  properties: {
    paths: {
      type: 'array', description: '4 条学习路径：快速了解（1-2 小时建立全局认识）、系统入门、动手实践、深入研究',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' }, audience: { type: 'string', description: '适合谁' }, duration: { type: 'string' }, description: { type: 'string' },
          steps: { type: 'array', items: { type: 'object', properties: { title: { type: 'string', description: '必须是大纲里出现过的知识点标题，原样照抄' }, why: { type: 'string' } }, required: ['title', 'why'] } },
        },
        required: ['name', 'audience', 'duration', 'description', 'steps'],
      },
    },
    prerequisites: { type: 'array', description: '跨分支的重要先修关系，最多 20 条', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } },
  },
  required: ['paths', 'prerequisites'],
};

export type AtlasDepth = 'standard' | 'deep' | 'deepest';
export interface AtlasRequest { prompt: string; details?: Record<string, string | number>; profile?: string; model?: ModelRef | null; intent?: 'auto' | 'learn' | 'decide' | 'plan' | 'solve'; web?: boolean; depth?: AtlasDepth; domain?: string; reality?: boolean }

/** Recursive deepening budget per depth setting: extra expansion calls and the deepest level allowed (root = 0). */
export const depthBudget: Record<AtlasDepth, { calls: number; maxLevel: number }> = { standard: { calls: 0, maxLevel: 3 }, deep: { calls: 6, maxLevel: 4 }, deepest: { calls: 14, maxLevel: 5 } };


const norm = (t: string) => t.replace(/[\s，,、。.:：（）()「」"']/g, '').toLowerCase();

/** Creates the map immediately and fills it in the background. */
export async function startAtlas(db: Db, ai: AiService, request: AtlasRequest, onCreated?: (client: Queryable, map: MapRow) => Promise<void>): Promise<string> {
  const placeholder = request.prompt.slice(0, 40);
  const attempt = randomUUID();
  const mapId = await tx(db, async (c) => {
    const m = await one<MapRow>(c, "INSERT INTO maps(kind,title,description,meta) VALUES ('knowledge',$1,'',$2) RETURNING *",
      [placeholder, JSON.stringify({ prompt: request.prompt, details: request.details ?? {}, intent: request.intent ?? 'auto', web: Boolean(request.web), depth: request.depth ?? 'deep', domain: request.domain ?? null, realityRequested: Boolean(request.reality), generation: { attempt, status: 'running', stage: 'overview', branchesDone: 0, branchesTotal: 0, errors: [] } })]);
    await c.query("INSERT INTO map_nodes(map_id,kind,title,summary) VALUES ($1,'topic',$2,'')", [m!.id, placeholder]);
    await onCreated?.(c, m!);
    return m!.id;
  });
  launchMapJob(db, mapId, () => buildAtlas(db, ai, mapId, request), 'atlas', attempt);
  return mapId;
}

/** Runs the 真实反馈 agent and stores the report on the map; a failure is recorded and the build continues. */
export async function runReality(db: Db, ai: AiService, mapId: string, question: string, context: string, model?: ModelRef | null): Promise<RealityReport | null> {
  await setGeneration(db, mapId, { stage: 'reality' });
  try {
    const report = await researchReality(ai, { question, context, model });
    await db.query("UPDATE maps SET meta = meta || jsonb_build_object('reality', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify(report)]);
    if (report.missingOptions?.length) {
      const earlier = await one<{ errors: string[] | null }>(db, "SELECT meta->'generation'->'errors' AS errors FROM maps WHERE id=$1", [mapId]);
      await setGeneration(db, mapId, { errors: [...(earlier?.errors ?? []), `真实反馈调研比较未完成，缺少：${report.missingOptions.join('、')}；已保留现有证据`] });
    }
    return report;
  } catch (error) {
    const earlier = await one<{ errors: string[] | null }>(db, "SELECT meta->'generation'->'errors' AS errors FROM maps WHERE id=$1", [mapId]);
    await setGeneration(db, mapId, { errors: [...(earlier?.errors ?? []), `真实反馈调研没有完成（${(error as Error).message}），内容来自模型已有知识`] });
    return null;
  }
}

async function buildAtlas(db: Db, ai: AiService, mapId: string, request: AtlasRequest) {
  const details = Object.entries(request.details ?? {}).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => `- ${k}：${v}`).join('\n');
  let brief = `用户的需求：${request.prompt}${details ? `\n${details}` : ''}${request.profile ? `\n关于用户：${request.profile}` : ''}`;

  let report: RealityReport | null = null;
  // 0. What people in this situation actually report, before anything is written from received wisdom.
  if (request.reality) {
    report = await runReality(db, ai, mapId, request.prompt, details, request.model);
    if (report) brief += realityDigest(report);
    await setGeneration(db, mapId, { stage: 'overview' });
  } else {
    const saved = await one<{ reality: RealityReport | null }>(db, "SELECT meta->'reality' AS reality FROM maps WHERE id=$1", [mapId]);
    report = saved?.reality ?? null;
    brief += realityDigest(report);
  }

  // 1. The whole landscape (with live web research for time-sensitive needs).
  const lens = (await getThinking(db)).mode === 'sunxue';
  const guessed = request.domain ? packById(request.domain) : guessPack(`${request.prompt} ${details}`);
  const domainProp = { domain: { type: 'string', enum: [...packs.map((p) => p.id), 'general'], description: `所属领域：${packs.map((p) => `${p.id}=${p.label}`).join('，')}，都不是时填 general` } };
  // Options get an optional reversibility note; the extra 须知 facts are optional too (not added to required).
  const properties: Record<string, unknown> = { ...atlasSchema.properties, ...needProps, options: optionsWithExtras, ...needExtras, ...domainProp, ...(lens ? { sunLens: sunLensSchema } : {}) };
  const schema = { ...atlasSchema, properties, required: [...atlasSchema.required, ...Object.keys(needProps), 'domain', ...(lens ? ['sunLens'] : [])] };
  const domainHint = request.domain ? `领域已确定为 ${request.domain}。` : guessed.id !== 'general' ? `从关键词看可能属于「${guessed.label}」（${guessed.id}），请自行判断 domain。` : '';
  const intentHint = (request.intent && request.intent !== 'auto' ? `用户明确这是「${{ learn: '系统了解一个领域', decide: '做选择', plan: '达成目标', solve: '解决问题' }[request.intent]}」类需求，intent 填 ${request.intent}。` : '先判断 intent。') + domainHint;
  const generate = (web: boolean) => ai.generate({ feature: 'maps', model: request.model, system, schema, maxTokens: 16000, ...(web ? { web: { maxTurns: 12 } } : {}),
    prompt: `${brief}\n\n${intentHint}
请为一个对此完全没有概念的人画出「全景」，并让他真的能据此行动：
- intent=learn：重点是领域知识的广度与深度，分支覆盖理论、方法、工具、应用、历史与前沿；options/steps 等可为空。
- intent=decide：重点是把选项讲清楚——评估维度（criteria）、每个方案的优缺点、费用、适合人群和按维度打分（options.scores 的 criterion 必须与 criteria 的 name 一致）；分支是需要了解的各个方面（如条款、费用、流程）。
- intent=plan：重点是可执行的路径——行动清单（steps，带时间）、可选路线（options）、费用和风险；分支是要完成的各个部分。
- intent=solve：重点是原因排查、解决方案（options）、行动步骤和必须求助专业人士的信号（redFlags）。
- intent 为 decide、plan、solve 时，尽量填写 prerequisites（门槛与前提，并说怎么自查）、timeline（真实存在的关键时间节点）、askWho（该去问谁、问哪些能问出事实的问题），每个方案写 reversibility（能否回头、退出代价），以及 trend（方向在增长还是萎缩，写依据）、crowding（多挤、凭什么不同）、accrues（会积累下什么）、mainstream（是不是大多数人默认的路）、payoff（最大损失、有依据的上行、最小验证及其成本，金额用元）；options 里至少放一条不是大多数人默认、但有依据的路径；查不到可靠信息的项留空，不要编造。
- intent 为 decide、plan、solve 时，overview 开头先写「**现在先做的三件事**」：三条按先后排列、今天或本周就能做的具体动作，再写其余内容。
- 时间敏感的数字（利率、价格、版本、政策）在第一次出现时写明年份或「以当前公告为准」，之后不要每段重复同一句提醒。
- 需要测算（成本、单量、回本、收益、剂量换算）时，overview 里给一张「基准假设」表：每个参数只取一个值，并给出由它算出的结果（例如保本单量、回收期）。地图其他部分都用这组数；需要别的情景时写明「相对基准改了哪个参数」。
- 地图里有会被多处引用的阈值或关键数字（报警线、剂量、时效、温度、年份）时，overview 里给一张「关键阈值」表，每项只写一个值和出处，其他部分照用。没有可靠出处的数不要放进表里。
- 急救信号（胸痛、呼吸困难加重、意识改变、单侧无力、大出血等）写「立即联系当地急救服务」，不设等待时长或观察窗口。只有用户明确所在地且号码有可靠当地来源时才补充具体号码；所在地不明时不猜号码，也不因缺少城市而停止其它探索。
history/people/glossary 在非 learn 时可以简短，但不要编造。${web ? '\n请联网搜索最新、权威的信息（官方政策、价格、条款、时间节点），在 sources 里列出来源，并在 overview 开头注明信息日期。' : ''}` });
  // Reuse completed research instead of searching the same question again. A failed
  // overview is surfaced immediately; timeout retries used to hide up to four calls.
  const atlas = (await generate(Boolean(request.web))).json as Record<string, any>;
  const root = await one<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [mapId]);
  const title = String(atlas.title || request.prompt).slice(0, 120);
  await db.query('UPDATE maps SET title=$2, description=$3 WHERE id=$1', [mapId, title, atlas.oneLiner ?? '']);
  await db.query('UPDATE map_nodes SET title=$2, summary=$3, notes=$4 WHERE id=$1', [root!.id, title, atlas.oneLiner ?? '', atlas.overview ?? '']);
  brief += baselineOf(String(atlas.overview ?? ''));
  // The overview sometimes lists a branch twice; each title appears once, or the branch would be built twice.
  const branches: { title: string; summary: string; why: string; level: string }[] = (atlas.branches ?? []).filter((b: any, i: number, all: any[]) => b?.title && all.findIndex((x) => norm(x?.title ?? '') === norm(b.title)) === i).slice(0, 10);
  if (!branches.length) throw new Error('领域全景没有生成可用分支，已保留概览，请继续生成');
  const { branches: _b, title: _t, ...rest } = atlas;
  const pack = request.domain ? packById(request.domain) : packById(atlas.domain && atlas.domain !== 'general' ? atlas.domain : guessed.id);
  await db.query("UPDATE maps SET meta = meta || jsonb_build_object('atlas', $2::jsonb, 'domain', $3::text) WHERE id=$1", [mapId, JSON.stringify({ ...rest, domain: pack.id }), pack.id]);
  await insertDraft(db, mapId, 'knowledge', root!.id, branches.map((b, i) => ({ ref: `b${i}`, parent: 'root', kind: 'module', title: b.title, summary: `${b.summary}${b.why ? `\n\n为什么要学：${b.why}` : ''}`, level: b.level })));
  const created = await rows<{ id: string; title: string }>(db, 'SELECT id, title FROM map_nodes WHERE parent_id=$1', [root!.id]);
  const branchIds = branches.map((b) => created.find((c) => norm(c.title) === norm(b.title))?.id ?? root!.id);

  await setGeneration(db, mapId, { stage: 'branches', branchesTotal: branches.length });
  await finishAtlas(db, ai, mapId, brief, request.model, branches.map((b, i) => ({ ...b, id: branchIds[i] })), request.intent && request.intent !== 'auto' ? request.intent : atlas.intent ?? 'learn', pack, request.depth ?? 'deep');
}

const sectionsSystemHint = (pack: ExplorePack) => `领域：${pack.label}。每一项都要具体：写出名称、数字、时间、机构或例子；不确定的事实不写。`;

/** The pack's information sections, generated alongside branch expansion. */
async function buildSections(db: Db, ai: AiService, mapId: string, brief: string, model: ModelRef | null | undefined, pack: ExplorePack, outline: string) {
  const setting = await one<{ value: SectionSettings }>(db, 'SELECT value FROM settings WHERE key=$1', [SECTIONS_SETTING]);
  const disabled = setting?.value?.disabled?.[pack.id] ?? [];
  const result = await ai.generate({ feature: 'maps', model, system: `${system}\n${sectionsSystemHint(pack)}`, schema: sectionsSchema(pack, disabled), maxTokens: 24000,
    prompt: `${brief}\n\n地图的分支：\n${outline}\n\n请填写下面这些深入板块。它们补充分支没有覆盖的角度：机制、证据、争议、案例、关键数字，以及这个领域特有的板块。每个板块按描述给出指定数量的条目。` });
  const sections = result.json as Record<string, { title: string; detail: string; tag?: string; source?: string }[]>;
  const labeled = sectionLabels(pack, disabled).map((l) => ({ ...l, items: (sections?.[l.id] ?? []).filter((x) => x?.title && x?.detail) })).filter((l) => l.items.length);
  await db.query("UPDATE maps SET meta = jsonb_set(meta, '{atlas,sections}', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify(labeled)]);
}

/**
 * Sections are written alongside the branches and cannot see their concepts, so an item can restate a node. Items
 * whose title nearly equals a node title are dropped afterwards (an item that elaborates a node stays); a section keeps at least one item.
 */
async function dedupeSections(db: Db, mapId: string) {
  const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
  const sections = map?.meta.atlas?.sections as { id: string; items: { title: string }[] }[] | undefined;
  if (!sections?.length) return;
  const titles = (await rows<{ title: string }>(db, 'SELECT title FROM map_nodes WHERE map_id=$1', [mapId])).map((r) => r.title);
  let removed = 0;
  const cleaned = sections.map((sec) => {
    const kept = sec.items.filter((it) => !titles.some((t) => normTitle(t) === normTitle(it.title) || similarity(t, it.title) >= 0.8));
    const items = kept.length ? kept : sec.items.slice(0, 1);
    removed += sec.items.length - items.length;
    return { ...sec, items };
  });
  if (!removed) return;
  await db.query("UPDATE maps SET meta = jsonb_set(meta, '{atlas,sections}', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify(cleaned)]);
  await setGeneration(db, mapId, { sectionDuplicates: removed });
}

const reconcileSchema = {
  type: 'object',
  properties: {
    conflicts: {
      type: 'array', description: '同一件事（阈值、数字、时间、条款号、术语）在不同位置说法不一致的地方；没有就返回空数组',
      items: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: '冲突的是什么，例如「咖啡因截止时间」' },
          resolution: { type: 'string', description: '统一成哪个说法，以及为什么（依据哪个更权威的来源或更常见的标准）' },
          edits: { type: 'array', items: { type: 'object', properties: {
            ref: { type: 'string', description: '要改的条目编号，原样照抄，如 n12 或 s3' },
            find: { type: 'string', description: '条目里要替换的原文片段，从列表里一字不差地照抄，5-80 字，只包含冲突的那部分' },
            replace: { type: 'string', description: '替换后的片段，不带编号' },
          }, required: ['ref', 'find', 'replace'] } },
        },
        required: ['topic', 'resolution', 'edits'],
      },
    },
  },
  required: ['conflicts'],
};

const coverageSchema = {
  type: 'object', required: ['questions'],
  properties: { questions: { type: 'array', description: '用户需求里每一个明确提出的问题或要求', items: { type: 'object', required: ['question', 'covered', 'answeredBy', 'title', 'answer'], properties: {
    question: { type: 'string', description: '用户的原问题，尽量照抄' },
    answeredBy: { type: 'string', description: '回答它的分支标题，照抄；没有就留空' },
    covered: { type: 'boolean', description: '是否已经展开回答：有分支给出至少三条具体做法或判断依据才算；概览里提一句、某个分支里只有一行，都算没有回答' },
    title: { type: 'string', description: '如果要为它新开一个分支，分支的标题（无论是否已覆盖都写）' },
    answer: { type: 'string', description: '6-10 句，具体、可操作地回答，像懂行的朋友；涉及说服家人、沟通、谈判这类问题时，给出可以直接说的话和分工（无论是否已覆盖都写，备用）' },
  } } } },
};

/**
 * The overview's 「基准假设」 table, for every later stage: branches, sections and deepening are separate calls and
 * otherwise each invent their own fixed cost and margin. Returns '' when the overview has none.
 */
export function baselineOf(overview: string) {
  const i = overview.search(/基准假设|关键阈值/);
  if (i < 0) return '';
  const rest = overview.slice(i);
  const end = rest.slice(4).search(/\n#{1,6}\s|\n\*\*[^*\n]{2,20}\*\*\s*\n/);
  const block = (end >= 0 ? rest.slice(0, end + 4) : rest).trim().slice(0, 1500);
  return `\n\n全图统一使用的基准假设与关键阈值（来自概览；所有测算和阈值都用这组数，需要别的情景时写明相对基准改了哪个参数）：\n${block}`;
}

/** Removes the listing's internal ids from rewritten text: 「具体测算见 n12」 → 「具体测算」. */
export function stripRefs(text: string) {
  // Only spaces and tabs collapse: newlines carry the Markdown paragraphs, lists and code.
  return text.replace(/[ \t]*\b(?:[nsc]\d{1,3}|o0)\b[ \t]*的/g, '').replace(/[（(]?[ \t]*(?:见|参见|详见|按)?[ \t]*\b(?:[nsc]\d{1,3}|o0)\b[ \t]*[）)]?/g, '').replace(/[ \t]{2,}/g, ' ').trim();
}

/** The listing shows entries as 「[n3] （板块）标题：正文」; a rewrite that echoes that prefix keeps only the body. */
export function stripEcho(text: string, title: string) {
  let t = text.trim().replace(/^\[[nso]\d+\]\s*/, '').replace(/^（[^）]{1,20}）\s*/, '');
  const norm = (x: string) => x.replace(/\s+/g, '');
  for (let i = 0; i < 3 && title && norm(t).startsWith(`${norm(title)}：`); i++) t = t.slice(t.indexOf('：') + 1).trim();
  return t;
}

/** A fenced block that is the model's own structured output (title/summary/children keys), not content. */
const schemaDump = /```(?:ya?ml|json)?[^\n]*\n(?:(?!```)[\s\S])*?\b(?:title|summary|children|ref|parent)["']?\s*:(?:(?!```)[\s\S])*?```/g;

/** 「孙学认为，」 cites the lens as if it were a source; the judgement stands without it. */
const lensCitation = /(?:(?:按照?|根据|依照?)孙学的?(?:观点|说法|理论|思路|逻辑|框架)?(?:来看|看来|认为|指出)?|孙学的?(?:观点|说法|理论|思路)?(?:认为|指出|告诉我们))[，,：:]?\s*/g;

/**
 * Cleans a generated summary: drops an unclosed code fence and what follows it, fenced dumps of the model's own
 * structured output, a leading copy of the node's own title (「离职后法定配套：离职证明…」), sentences repeated word
 * for word, citations of 孙学 as a source, and a last sentence cut off mid-way.
 */
export function cleanSummary(text: string, title = '') {
  const fences = (text.match(/```/g) ?? []).length;
  let t = fences % 2 ? text.slice(0, text.lastIndexOf('```')).trim() : text;
  t = t.replace(schemaDump, '').replace(/```[^\n`]*\n?\s*```/g, '').trim();
  // A heading left with nothing under it, usually where generation stopped.
  t = t.replace(/(?:\n+\s*#{1,6}[^\n]*)+\s*$/, '').trim();
  if (title) t = stripEcho(t, title);
  // Draft refs (c11) leak from branch generation into the text readers see.
  t = stripRefs(t).replace(lensCitation, '');
  const seen = new Set<string>();
  const parts = t.split(/(?<=[。！？!?])/);
  const kept = parts.filter((p) => { const k = p.replace(/\s+/g, ''); if (k.length > 6 && seen.has(k)) return false; seen.add(k); return true; });
  if (kept.length < parts.length) t = kept.join('').trim();
  return dropCutTail(fixArithmetic(t));
}

const num = String.raw`\d[\d,]*(?:\.\d+)?`;
// The equation must start the clause: after a space, a Chinese character, punctuation or 「=」. Anything else
// (「25万÷(…」, 「…)^12 − 1」, 「√40 × 0.5」) means the visible numbers are only part of the expression. It must not
// follow an operator either (「4490.45 × 5.25% ÷ 360 × 10 ≈ 6.5」 would be read from 「360」), and a result followed by a
// scale unit (「≈ 61.66 万元」) is in a different unit from the plain expression.
const arithmetic = new RegExp(String.raw`(?<=^|[\s\u4e00-\u9fff，。；：、！？,;:=（「“])(?<![\d.%×÷*/+\-−^)][ \t]*)((?:\(\s*)*${num}(?:\s*\))*(?:\s*[+\-−×*/÷]\s*(?:\(\s*)*${num}(?:\s*\))*)+)(\s*[=≈]\s*(?:约\s*)?)(${num})(%?)(?![\d.]|\s*[万亿千kK])`, 'g');

/**
 * Recomputes equations written with plain numbers, 「12000/(6−3.5)=8000」, and corrects a result that is off by
 * more than 2%. Expressions with units inside (「3.47 万 − 3.45 万」) are not touched.
 */
export function fixArithmetic(text: string) {
  return text.replace(arithmetic, (all, expr: string, eq: string, rhs: string, pct: string) => {
    const js = expr.replace(/,/g, '').replace(/[−]/g, '-').replace(/[×]/g, '*').replace(/[÷]/g, '/');
    if (!/^[\d.+\-*/()\s]+$/.test(js)) return all;
    let depth = 0;
    for (const ch of js) { if (ch === '(') depth++; if (ch === ')' && --depth < 0) return all; }
    if (depth) return all;
    let value: number;
    try { value = Function(`"use strict"; return (${js});`)() as number; } catch { return all; }
    if (pct) value *= 100;
    const stated = Number(rhs.replace(/,/g, ''));
    if (!Number.isFinite(value) || !value || Math.abs(value - stated) / Math.abs(value) <= 0.02) return all;
    const decimals = rhs.includes('.') ? rhs.split('.')[1].length : Math.abs(value) >= 10 ? 0 : 2;
    let out = Number(value.toFixed(decimals)).toString();
    if (rhs.includes(',')) out = Number(out).toLocaleString('en-US', { maximumFractionDigits: decimals });
    return `${expr}${eq}${out}${pct}`;
  });
}

/**
 * A prose paragraph whose last sentence stops without punctuation was cut off by the token limit: 「…每次都要记录」.
 * Lists, headings, tables and code end without punctuation legitimately, so only a plain last line with at least
 * one complete sentence before the fragment is trimmed.
 */
export function dropCutTail(text: string) {
  const t = text.trimEnd();
  const lines = t.split('\n');
  const last = lines[lines.length - 1];
  if (/^\s*(?:[-*+>#|]|\d+[.、)]|```)/.test(last) || t.includes('```')) return t;
  if (/[。！？!?.…）)」』”"：:；;~～\]】*`]$/.test(last) || /[\d%]$/.test(last)) return t;
  const end = Math.max(last.lastIndexOf('。'), last.lastIndexOf('！'), last.lastIndexOf('？'));
  if (end < 0 || last.length - end - 1 > 60) return t;
  return [...lines.slice(0, -1), last.slice(0, end + 1)].join('\n');
}

/**
 * Siblings with the same title (one from the overview, one from a later stage) become one node: the later one's
 * children move to the first, its summary is kept when it adds text, and the later one is removed.
 */
export async function mergeTwins(db: Db, mapId: string) {
  const all = await rows<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1 ORDER BY position', [mapId]);
  const groups = new Map<string, NodeRow[]>();
  for (const n of all) if (n.parent_id) { const k = `${n.parent_id}|${normTitle(n.title)}`; groups.set(k, [...(groups.get(k) ?? []), n]); }
  let merged = 0;
  for (const g of groups.values()) {
    const [keep, ...rest] = g;
    for (const dup of rest) {
      await db.query('UPDATE map_nodes SET parent_id=$2 WHERE parent_id=$1', [dup.id, keep.id]);
      const extra = (dup.summary ?? '').trim();
      if (extra && !(keep.summary ?? '').includes(extra.slice(0, 40))) { keep.summary = `${(keep.summary ?? '').trim()}\n\n${extra}`.trim(); await db.query('UPDATE map_nodes SET summary=$2 WHERE id=$1', [keep.id, keep.summary]); }
      await db.query('DELETE FROM map_nodes WHERE id=$1', [dup.id]);
      merged++;
    }
  }
  return merged;
}

/** Runs cleanSummary over every summary, section item and the overview of a map. */
async function cleanAtlas(db: Db, mapId: string) {
  await mergeTwins(db, mapId);
  const nodes = await rows<NodeRow>(db, "SELECT * FROM map_nodes WHERE map_id=$1 AND coalesce(summary,'') <> ''", [mapId]);
  for (const n of nodes) { const c = cleanSummary(n.summary, n.title); if (c !== n.summary) await db.query('UPDATE map_nodes SET summary=$2 WHERE id=$1', [n.id, c]); }
  const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
  const sections = (map?.meta.atlas?.sections ?? []) as { items: { title: string; detail: string }[] }[];
  let changed = false;
  for (const sec of sections) for (const it of sec.items ?? []) { const c = cleanSummary(String(it.detail ?? ''), it.title); if (c !== it.detail && c.length >= 4) { it.detail = c; changed = true; } }
  if (changed) await db.query("UPDATE maps SET meta = jsonb_set(meta, '{atlas,sections}', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify(sections)]);
  const overview = String(map?.meta.atlas?.overview ?? '');
  const o = overview && cleanSummary(overview);
  if (o && o !== overview) {
    await db.query("UPDATE maps SET meta = jsonb_set(meta, '{atlas,overview}', to_jsonb($2::text)) WHERE id=$1", [mapId, o]);
    await db.query('UPDATE map_nodes SET notes=$2 WHERE map_id=$1 AND parent_id IS NULL', [mapId, o]);
  }
}

/**
 * The listing shows a long entry's opening plus its sentences with figures, so the model can see every number
 * without the whole text; 「…」 marks the cut.
 */
export function excerpt(text: string, cut: number) {
  const t = text.replace(/\s+/g, ' ');
  if (t.length <= cut) return t;
  const head = t.slice(0, cut);
  const rest = t.slice(cut).split(/(?<=[。！？!?；;])/).filter((x) => /\d/.test(x));
  let extra = '';
  for (const x of rest) { if (extra.length + x.length > cut) break; extra += x; }
  return extra ? `${head}…${extra.trim()}…` : `${head}…`;
}

/**
 * Applies one find-and-replace edit to the full text. The listing collapsed whitespace, so a space in the copied
 * snippet matches any whitespace in the original. Returns null when the snippet is not in the text.
 */
export function applyEdit(text: string, find: string, replace: string) {
  const f = find.trim().replace(/^…|…$/g, '').trim();
  if (f.length < 2) return null;
  const pattern = new RegExp(f.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'));
  const m = text.match(pattern);
  if (!m || m.index === undefined) return null;
  return text.slice(0, m.index) + replace.trim() + text.slice(m.index + m[0].length);
}

/**
 * Sections and branches are written by separate calls, so a threshold can come out as "下午 2 点" in one place and
 * "入睡前 8 小时" in another. One call reads every summary and section item and rewrites the conflicting ones.
 */
async function reconcileAtlas(db: Db, ai: AiService, mapId: string, brief: string, model: ModelRef | null | undefined, compact = false) {
  await cleanAtlas(db, mapId);
  const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
  const nodes = await rows<NodeRow>(db, "SELECT * FROM map_nodes WHERE map_id=$1 AND coalesce(summary,'') <> '' ORDER BY position", [mapId]);
  const sections = (map?.meta.atlas?.sections ?? []) as { id: string; label: string; items: { title: string; detail: string }[] }[];
  const refs = new Map<string, { node?: NodeRow; section?: [number, number] }>();
  const lines: string[] = [];
  // The overview is part of the check: its figures must match the branches and sections too.
  const overview = String(map?.meta.atlas?.overview ?? '');
  if (overview) lines.push(`[o0] （概览）${excerpt(overview, 2000)}`);
  const cut = compact ? 150 : 300;
  nodes.forEach((n, i) => { refs.set(`n${i}`, { node: n }); lines.push(`[n${i}] ${n.title}：${excerpt(n.summary, cut)}`); });
  let k = 0;
  sections.forEach((sec, si) => sec.items.forEach((it, ii) => { const ref = `s${k++}`; refs.set(ref, { section: [si, ii] }); lines.push(`[${ref}] （${sec.label}）${it.title}：${excerpt(it.detail, cut)}`); }));
  if (lines.length < 4) return { conflicts: 0, edits: 0 };
  const r = await ai.generate({ feature: 'maps', model, system, schema: reconcileSchema, maxTokens: 8000,
    prompt: `${brief}\n\n下面是一张知识地图里所有条目的摘要，带编号：\n${lines.join('\n').slice(0, compact ? 30000 : 60000)}\n\n找出同一件事在不同条目里说法不一致的地方：数值阈值、时间、剂量、比例、法条编号、术语名称、前后矛盾的结论。特别检查两类常见错误：同一个量用不同单位写时（克与毫克、月与天、万元与元），换算后必须相等；引用法律条款时，条款号和它规定的内容必须对得上，拿不准的条款号改成只写法律名称。每处冲突选定一个正确的说法（按权威来源或通行标准），对每个与之不一致的条目给出替换：从列表里一字不差地抄出冲突的原文片段，写出替换后的片段。只报告真正的冲突，不要改写本来一致的内容，不要借机扩写。改写后的正文里不要出现 n12、s3 这类编号。
如果地图里在做测算（成本、单量、回本、收益、预算），先选定一组基准假设（例如月固定成本、单价、毛利率），把所有用到这些数的条目统一到这组基准；需要不同情景时，明确写「乐观 / 基准 / 保守」并给出各自的数。` });
  const out = (r.json ?? {}) as { conflicts?: { topic: string; resolution: string; edits: { ref: string; find: string; replace: string }[] }[] };
  let edits = 0;
  let newOverview: string | null = null;
  const changedSections = sections.map((sec) => ({ ...sec, items: sec.items.map((it) => ({ ...it })) }));
  // Edits are replacements inside the full text: the model saw only an excerpt, so it cannot rewrite a whole entry.
  for (const c of (out.conflicts ?? []).slice(0, 25)) for (const e of (c.edits ?? []).slice(0, 10)) {
    const ref = String(e.ref).trim();
    const replace = stripRefs(String(e.replace ?? ''));
    if (ref === 'o0') {
      const t = applyEdit(newOverview ?? overview, String(e.find ?? ''), replace);
      if (t) { newOverview = t; edits++; }
      continue;
    }
    const target = refs.get(ref);
    if (!target) continue;
    if (target.node) {
      const t = applyEdit(target.node.summary, String(e.find ?? ''), replace);
      if (!t) continue;
      target.node.summary = t;
      await db.query('UPDATE map_nodes SET summary=$2 WHERE id=$1', [target.node.id, t]);
    } else if (target.section) {
      const item = changedSections[target.section[0]].items[target.section[1]];
      const t = applyEdit(item.detail, String(e.find ?? ''), replace);
      if (!t) continue;
      item.detail = t;
    }
    edits++;
  }
  if (sections.length) await db.query("UPDATE maps SET meta = jsonb_set(meta, '{atlas,sections}', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify(changedSections)]);
  if (newOverview) {
    await db.query("UPDATE maps SET meta = jsonb_set(meta, '{atlas,overview}', to_jsonb($2::text)) WHERE id=$1", [mapId, newOverview]);
    await db.query('UPDATE map_nodes SET notes=$2 WHERE map_id=$1 AND parent_id IS NULL', [mapId, newOverview]);
  }
  // Coverage, as its own focused call: every question the user asked needs a branch that answers it.
  const root = await one<{ id: string }>(db, 'SELECT id FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [mapId]);
  const branches = root ? (await rows<{ title: string; summary: string }>(db, 'SELECT title, summary FROM map_nodes WHERE parent_id=$1 ORDER BY position', [root.id])) : [];
  let uncovered: { question: string; title: string; answer: string }[] = [];
  try {
    const cov = await ai.generate({ feature: 'maps', model, system, schema: coverageSchema, maxTokens: 4000,
      prompt: `${brief}\n\n地图现有的分支：\n${branches.map((b) => `- ${b.title}：${b.summary.split('\n')[0].slice(0, 120)}`).join('\n')}\n\n把用户需求里每一个明确的问题或要求列出来，判断是否有分支专门回答。没有的，写一个新分支的标题和回答。` });
    // The model names the branch that answers each question; code checks that branch exists and has substance
    // (three or more sub-items, or a 200-character summary). A one-line mention does not count.
    const all = await rows<{ id: string; title: string; summary: string; parent_id: string | null }>(db, 'SELECT id, title, summary, parent_id FROM map_nodes WHERE map_id=$1', [mapId]);
    const kids = new Map<string, number>();
    for (const n of all) if (n.parent_id) kids.set(n.parent_id, (kids.get(n.parent_id) ?? 0) + 1);
    const substantial = (title: string) => {
      const n = all.find((x) => normTitle(x.title) === normTitle(title) || (title.length >= 4 && similarity(x.title, title) >= 0.6));
      return Boolean(n && ((kids.get(n.id) ?? 0) >= 3 || (n.summary ?? '').length >= 200));
    };
    uncovered = (((cov.json ?? {}) as { questions?: { question: string; covered: boolean; answeredBy?: string; title?: string; answer?: string }[] }).questions ?? [])
      .filter((q) => q.title && q.answer && !(q.covered && q.answeredBy && substantial(q.answeredBy))).slice(0, 3) as { question: string; title: string; answer: string }[];
  } catch { /* coverage is best effort */ }
  // A new answer whose title matches an existing node goes under that node, so the outline does not show
  // 「日常管理」 twice.
  const head = (x: string) => normTitle(x.split(/[：:]/)[0]);
  const everyNode = uncovered.length ? await rows<{ id: string; title: string; parent_id: string | null }>(db, 'SELECT id, title, parent_id FROM map_nodes WHERE map_id=$1 ORDER BY position', [mapId]) : [];
  if (uncovered.length && root) for (const [i, u] of uncovered.entries()) {
    // Exact or near-exact titles anywhere in the map; a looser overlap (「提前还款的两种模式」 vs 「提前还款：缩期还是减供」)
    // with a top-level branch, so the answer deepens that branch instead of repeating it.
    const twin = everyNode.find((b) => b.id !== root.id && (normTitle(b.title) === normTitle(u.title) || similarity(b.title, u.title) >= 0.6 || (head(u.title).length >= 3 && head(b.title) === head(u.title))))
      ?? everyNode.find((b) => b.parent_id === root.id && (similarity(b.title, u.title) >= 0.3 || similarity(head(b.title), head(u.title)) >= 0.5));
    const parent = twin?.id ?? root.id;
    await insertDraft(db, mapId, 'knowledge', parent, [{ ref: `u${i}`, parent: 'root', kind: parent === root.id ? 'module' : 'concept', title: twin ? u.question.slice(0, 40) : u.title, summary: `${u.answer}\n\n回答的问题：${u.question}` }]);
  }
  // Rewrites and new branches get the same cleanup as the first drafts.
  await cleanAtlas(db, mapId);
  return { conflicts: out.conflicts?.length ?? 0, edits, topics: (out.conflicts ?? []).slice(0, 25).map((c) => c.topic), added: uncovered.map((u) => u.title) };
}

const deepenSchema = {
  type: 'object',
  properties: {
    items: { type: 'array', description: '2-6 个更深一层的子要点；如果没有值得展开的新内容，返回空数组', items: { type: 'object', properties: { title: { type: 'string', description: '具体、不与已有节点重复' }, summary: { type: 'string', description: '2-3 句：具体内容、机制或做法，带例子或数字' } }, required: ['title', 'summary'] } },
    noNewInfo: { type: 'boolean', description: '这一层已经讲透、再展开只会重复时为 true' },
    fix: { type: 'object', description: '只在这个要点本身的说法有错时填：从要点原文里一字不差地抄出错的片段，写出改正后的片段。有错就在这里改，不要另开一个「修正」子要点', properties: { find: { type: 'string' }, replace: { type: 'string' } } },
  },
  required: ['items', 'noNewInfo'],
};

/**
 * Recursive deepening with explicit stop rules: a call budget, a maximum level, duplicate filtering against every
 * title already in the map, and diminishing returns (a node yielding fewer than two new items is marked saturated;
 * three saturations in a row stop the stage).
 */
async function deepenAtlas(db: Db, ai: AiService, mapId: string, brief: string, model: ModelRef | null | undefined, pack: ExplorePack, depth: AtlasDepth, options: { budget?: { calls: number; maxLevel: number }; within?: string | null } = {}) {
  const budget = options.budget ?? depthBudget[depth];
  const stats = { calls: 0, added: 0, duplicates: 0, saturated: 0, fixed: 0, stoppedBy: '' as string };
  if (!budget.calls) return { ...stats, stoppedBy: 'standard' };
  let streak = 0;
  while (stats.calls < budget.calls) {
    const nodes = await rows<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1 ORDER BY position', [mapId]);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const level = (n: NodeRow) => { let d = 0, p = n.parent_id; while (p) { d++; p = byId.get(p)?.parent_id ?? null; } return d; };
    const hasKids = new Set(nodes.map((n) => n.parent_id).filter(Boolean));
    // Leaves that are concepts, not yet saturated, within the level cap; harder material and earlier branches first.
    const order = (n: NodeRow) => (n.data.level === '高级' ? 0 : n.data.level === '进阶' ? 1 : 2) * 1000 + level(n) * 100 + n.position;
    const inside = (n: NodeRow) => { if (!options.within) return true; for (let p: string | null = n.id; p; p = byId.get(p)?.parent_id ?? null) if (p === options.within) return true; return false; };
    const candidates = nodes.filter((n) => n.kind === 'concept' && !hasKids.has(n.id) && !n.data.saturated && !n.data.deepened && level(n) < budget.maxLevel && inside(n)).sort((a, b) => order(a) - order(b));
    if (!candidates.length) { stats.stoppedBy = 'no-candidates'; break; }
    // Spread the budget across branches: take the best candidate from a branch not used in this round.
    const branchOf = (n: NodeRow) => { let cur = n; while (cur.parent_id && byId.get(cur.parent_id)?.parent_id) cur = byId.get(cur.parent_id)!; return cur.id; };
    const used = new Set<string>(nodes.filter((n) => n.data.deepened).map(branchOf));
    const node = candidates.find((n) => !used.has(branchOf(n))) ?? candidates[0];
    const path: NodeRow[] = []; let cur: NodeRow | undefined = node;
    while (cur) { path.unshift(cur); cur = cur.parent_id ? byId.get(cur.parent_id) : undefined; }
    const siblings = nodes.filter((n) => n.parent_id === node.parent_id && n.id !== node.id).map((n) => n.title);
    stats.calls++;
    let items: { title: string; summary: string }[] = [], noNew = false;
    try {
      const r = await ai.generate({ feature: 'maps', model, system, schema: deepenSchema, maxTokens: 4000,
        prompt: `${brief}\n\n位置：${path.map((n) => n.title).join(' › ')}\n要点：「${node.title}」${node.summary ? `——${node.summary.slice(0, 1200)}` : ''}\n同一层的其他要点：${siblings.join('、') || '无'}\n\n请把这个要点再深入一层。${pack.deepenFocus}只写这个要点下面新的内容，不要重复同层或上层已有的要点。` });
      const out = r.json as { items?: { title: string; summary: string }[]; noNewInfo?: boolean; fix?: { find?: string; replace?: string } };
      items = (out.items ?? []).filter((x) => x?.title); noNew = Boolean(out.noNewInfo);
      // A correction lands in the node itself, so the outline does not keep the wrong sentence next to a 「修正」 child.
      const fixed = out.fix?.find && out.fix.replace ? applyEdit(node.summary ?? '', out.fix.find, stripRefs(out.fix.replace)) : null;
      if (fixed) { await db.query('UPDATE map_nodes SET summary=$2 WHERE id=$1', [node.id, fixed]); node.summary = fixed; stats.fixed++; }
    } catch { /* a failed call counts against the budget and saturates this node */ }
    const { kept, dropped } = filterChildren(items, nodes.map((n) => n.title), path.map((n) => n.title));
    stats.duplicates += dropped.length;
    const saturated = noNew || kept.length < 2;
    if (kept.length) {
      await insertDraft(db, mapId, 'knowledge', node.id, kept.slice(0, 6).map((k, i) => ({ ref: `d${i}`, parent: 'root', kind: 'concept', title: k.title, summary: k.summary })));
      stats.added += Math.min(6, kept.length);
    }
    await db.query("UPDATE map_nodes SET data = data || $2::jsonb WHERE id=$1", [node.id, JSON.stringify({ deepened: true, ...(saturated ? { saturated: true } : {}) })]);
    if (saturated) { stats.saturated++; streak++; } else streak = 0;
    await setGeneration(db, mapId, { deepen: { ...stats, budget: budget.calls } });
    if (streak >= 3) { stats.stoppedBy = 'diminishing'; break; }
  }
  if (!stats.stoppedBy) stats.stoppedBy = 'budget';
  return stats;
}

/** Stages 2 and 3, shared by the first build and by 「继续生成」 after an interruption. */
async function finishAtlas(db: Db, ai: AiService, mapId: string, brief: string, model: ModelRef | null | undefined, branches: { id: string; title: string; summary: string }[], intent = 'learn', pack: ExplorePack = packById(null), depth: AtlasDepth = 'deep') {
  const root = await one<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [mapId]);
  // 2. Every branch in depth, three at a time.
  const outlineOf = branches.map((b, i) => `${i + 1}. ${b.title}：${b.summary.split('\n')[0]}`).join('\n');
  const pending: number[] = [];
  for (const [i, b] of branches.entries()) if (!(await one(db, 'SELECT 1 FROM map_nodes WHERE parent_id=$1 LIMIT 1', [b.id]))) pending.push(i);
  let next = 0;
  let done = branches.length - pending.length;
  // Keep notices recorded by earlier stages (e.g. the web-research fallback).
  const earlier = await one<{ errors: string[] | null }>(db, "SELECT meta->'generation'->'errors' AS errors FROM maps WHERE id=$1", [mapId]);
  const errors: string[] = [...(earlier?.errors ?? [])];
  await setGeneration(db, mapId, { stage: 'branches', branchesTotal: branches.length, branchesDone: done });
  // The information sections run alongside the branches (skipped when an earlier run already produced them).
  const hasSections = await one<{ n: number }>(db, "SELECT jsonb_array_length(coalesce(meta->'atlas'->'sections','[]'::jsonb))::int AS n FROM maps WHERE id=$1", [mapId]);
  const sectionsTask = hasSections?.n ? Promise.resolve() : buildSections(db, ai, mapId, brief, model, pack, outlineOf).catch((error) => { errors.push(`深入板块：${(error as Error).message}`); });
  const worker = async () => {
    while (next < pending.length) {
      const i = pending[next++];
      const branch = branches[i];
      try {
        const result = await ai.generate({ feature: 'maps', model, system, schema: branchSchema, maxTokens: 12000,
          prompt: `${brief}\n\n领域全景（各分支）：\n${outlineOf}\n\n现在请深入展开第 ${i + 1} 个分支「${branch.title}」：${branch.summary.split('\n')[0]}\n${intent === 'learn' ? '要求：从入门到进阶，覆盖理解这个分支所需的全部关键知识点；知识点要具体（例如「梯度下降」而不是「优化方法」）；不要与其他分支重复。' : '要求：列出在这个方面需要弄清楚的要点、决策点和注意事项，每条要具体可操作（例如「核对等待期和免责条款」而不是「了解条款」）；project 设计成一个能帮用户落地的小任务；不要与其他分支重复。'}\n领域要求（${pack.label}）：${pack.branchFocus}` });
        const r = result.json as { concepts: (DraftNode & { level?: string })[]; project?: { title: string; summary: string }; links?: DraftLink[] };
        // Concepts with sub-concepts, two levels under the branch; deeper chains are flattened.
        const fixed = repairDraft((r.concepts ?? []).map((c) => ({ ...c, kind: 'concept', parent: c.parent && c.parent !== 'root' ? c.parent : 'root' })), r.links ?? []);
        const draft: DraftNode[] = capDraftDepth(fixed.nodes, 2);
        if (r.project?.title) draft.push({ ref: draft.some((d) => d.ref === 'project') ? 'project-practice' : 'project', parent: 'root', kind: 'project', title: r.project.title, summary: r.project.summary });
        await insertDraft(db, mapId, 'knowledge', branch.id, draft, fixed.links.filter((l) => draft.some((d) => d.ref === l.from) && draft.some((d) => d.ref === l.to)).map((l) => ({ ...l, kind: 'prerequisite' })));
      } catch (error) {
        errors.push(`「${branch.title}」：${(error as Error).message}`);
      }
      done++;
      await setGeneration(db, mapId, { branchesDone: done, errors });
    }
  };
  // The red 反面教材 card (力工思维推演) needs only the overview, so it runs alongside the branches; it never throws.
  const laborTask = generationLaborMindset(db, ai, mapId, model);
  await Promise.all([worker(), worker(), worker(), sectionsTask, laborTask]);
  await dedupeSections(db, mapId);

  // 2b. Recursive deepening under the depth budget.
  await setGeneration(db, mapId, { stage: 'deepen' });
  const priorDeepen = await one<{ calls: number }>(db, "SELECT (meta->'generation'->'deepen'->>'calls')::int AS calls FROM maps WHERE id=$1", [mapId]);
  if ((priorDeepen?.calls ?? 0) < depthBudget[depth].calls) {
    try { const stats = await deepenAtlas(db, ai, mapId, brief, model, pack, depth); await setGeneration(db, mapId, { deepen: { ...stats, budget: depthBudget[depth].calls } }); }
    catch (error) { errors.push(`逐层深入：${(error as Error).message}`); }
  }

  // 2c. One consistency pass: the same threshold or figure stated differently in two places is unified.
  if (!(await one(db, "SELECT 1 FROM maps WHERE id=$1 AND meta->'generation' ? 'reconcile'", [mapId]))) {
    await setGeneration(db, mapId, { stage: 'reconcile' });
    try { await setGeneration(db, mapId, { reconcile: await reconcileAtlas(db, ai, mapId, brief, model) }); }
    catch (error) {
      // A large map can time out; one retry with a compact listing, and the failure is recorded either way.
      try { await setGeneration(db, mapId, { reconcile: { ...(await reconcileAtlas(db, ai, mapId, brief, model, true)), retried: (error as Error).message } }); }
      catch (again) { errors.push(`一致性核对：${(again as Error).message}`); await setGeneration(db, mapId, { reconcile: { error: (again as Error).message } }); }
    }
  }

  // 2d. Reality review: the outline's own assumptions are checked against the field research and the affected nodes are
  // rewritten with the evidence, background and conditions worked in (not one line pointing at the research).
  const savedReport = await one<{ reality: unknown }>(db, "SELECT meta->'reality' AS reality FROM maps WHERE id=$1", [mapId]);
  if (usableRealityReport(savedReport?.reality) && !(await one(db, "SELECT 1 FROM maps WHERE id=$1 AND meta->'generation' ? 'realityReview'", [mapId]))) {
    await setGeneration(db, mapId, { stage: 'reality-review' });
    try { const r = await reviewWithReality(db, ai, mapId, savedReport!.reality as RealityReport, brief, model); await setGeneration(db, mapId, { realityReview: { reviewed: r.reviewed, revised: r.revised } }); }
    catch (error) { errors.push(`现实校正：${(error as Error).message}`); await setGeneration(db, mapId, { realityReview: { error: (error as Error).message } }); }
  }

  // 3. Learning paths and cross-branch prerequisites over the finished outline.
  const existing = await one<{ paths: unknown }>(db, "SELECT meta->'atlas'->'paths' AS paths FROM maps WHERE id=$1", [mapId]);
  if (intent === 'learn' && (!Array.isArray(existing?.paths) || !existing.paths.length)) {
    await setGeneration(db, mapId, { stage: 'paths' });
    const nodes = await rows<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1 ORDER BY position', [mapId]);
    const byParent = new Map<string | null, NodeRow[]>();
    for (const n of nodes) byParent.set(n.parent_id, [...(byParent.get(n.parent_id) ?? []), n]);
    const lines: string[] = [];
    const walk = (p: string | null, d: number) => { for (const n of byParent.get(p) ?? []) { lines.push(`${'  '.repeat(d)}- ${n.title}${n.data.level ? `（${n.data.level}）` : ''}`); walk(n.id, d + 1); } };
    walk(root!.id, 0);
    try {
      const result = await ai.generate({ feature: 'maps', model, system, schema: pathsSchema, maxTokens: 10000,
        prompt: `${brief}\n\n完整大纲：\n${lines.join('\n')}\n\n请设计学习路径，并标出跨分支的先修关系。步骤和先修关系里的标题必须与大纲中的知识点标题完全一致。` });
      const r = result.json as { paths: { name: string; audience: string; duration: string; description: string; steps: { title: string; why: string }[] }[]; prerequisites: { from: string; to: string }[] };
      const byTitle = new Map(nodes.map((n) => [norm(n.title), n.id]));
      const paths = (r.paths ?? []).map((p) => ({ ...p, steps: p.steps.map((s) => ({ ...s, nodeId: byTitle.get(norm(s.title)) ?? null })).filter((s) => s.nodeId) }));
      await db.query("UPDATE maps SET meta = jsonb_set(meta, '{atlas,paths}', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify(paths)]);
      for (const l of (r.prerequisites ?? []).slice(0, 20)) {
        const from = byTitle.get(norm(l.from)), to = byTitle.get(norm(l.to));
        if (from && to && from !== to) {
          try {
            await tx(db, async (c) => {
              await c.query('SELECT id FROM maps WHERE id=$1 FOR UPDATE', [mapId]);
              await checkPrerequisite(c, mapId, from, to);
              await c.query("INSERT INTO map_links(map_id,source_id,target_id,kind) VALUES ($1,$2,$3,'prerequisite') ON CONFLICT DO NOTHING", [mapId, from, to]);
            });
          } catch (error) {
            if (!(error instanceof HttpError) || error.code !== 'PREREQUISITE_CYCLE') throw error;
            errors.push(`学习路径：先修关系「${l.from} → ${l.to}」会形成循环，已跳过这条关系`);
          }
        }
      }
    } catch (error) {
      errors.push(`学习路径：${(error as Error).message}`);
    }
  }
  // Big maps open progressively: the first branch expanded, the rest collapsed.
  await db.query('UPDATE map_nodes SET collapsed = (position > 0) WHERE parent_id=$1 AND EXISTS (SELECT 1 FROM map_nodes c WHERE c.parent_id = map_nodes.id)', [root!.id]);
  const branchErrors = errors.filter((e) => e.startsWith('「'));
  await setGeneration(db, mapId, { status: branchErrors.length && branchErrors.length >= branches.length ? 'failed' : 'done', stage: 'done', errors, error: null, finishedAt: new Date().toISOString() });
}

/**
 * On demand: one more round of deepening over the whole map or one branch, with a fresh budget and the level cap one
 * past the deepest node so far. Saturated nodes stay skipped, so repeated presses stop once nothing new comes back.
 */
export async function deepenMore(db: Db, ai: AiService, mapId: string, options: { nodeId?: string | null; calls?: number; model?: ModelRef | null } = {}) {
  return withMapGenerationStart(db, mapId, async () => {
    const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
    if (!map) return null;
    if (map.meta.generation?.status === 'running') return 'running' as const;
    const depthRow = await one<{ d: number }>(db, `WITH RECURSIVE t AS (SELECT id, 0 AS d FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL UNION ALL SELECT n.id, t.d + 1 FROM map_nodes n JOIN t ON n.parent_id = t.id) SELECT max(d)::int AS d FROM t`, [mapId]);
    const budget = { calls: Math.min(Math.max(options.calls ?? 6, 1), 20), maxLevel: Math.min((depthRow?.d ?? 3) + 1, 7) };
    const about = await personalProfileAbout(db);
    const details = Object.entries(map.meta.details ?? {}).map(([k, v]) => `- ${k}：${v}`).join('\n');
    const brief = `用户的需求：${map.meta.prompt ?? map.title}${details ? `\n${details}` : ''}${about ? `\n关于用户：${about}` : ''}${realityDigest(map.meta.reality)}${baselineOf(String(map.meta.atlas?.overview ?? ''))}`;
    const attempt = await setGeneration(db, mapId, { status: 'running', stage: 'deepen', error: null, deepen: { calls: 0, added: 0, duplicates: 0, saturated: 0, budget: budget.calls } });
    launchMapJob(db, mapId, async () => {
      const stats = await deepenAtlas(db, ai, mapId, brief, options.model, packById(map.meta.domain), (map.meta.depth as AtlasDepth) ?? 'deep', { budget, within: options.nodeId ?? null });
      await setGeneration(db, mapId, { status: 'done', stage: 'done', deepen: { ...stats, budget: budget.calls }, finishedAt: new Date().toISOString() });
    }, undefined, attempt);
    return { budget };
  });
}

/** Continues an atlas whose build was interrupted (server restart) or partly failed. */
const preparingResumes = new WeakMap<Db, Set<string>>();
export async function resumeAtlas(db: Db, ai: AiService, mapId: string, model?: ModelRef | null) {
  let preparing = preparingResumes.get(db);
  if (!preparing) { preparing = new Set(); preparingResumes.set(db, preparing); }
  if (preparing.has(mapId) || mapJobRunning(db, mapId, 'atlas')) {
    if (model) throw new HttpError(409, 'MAP_GENERATION_RUNNING', '当前地图正在探索；如需切换模型，请停止当前探索后继续');
    return true;
  }
  preparing.add(mapId);
  try { return await withMapGenerationStart(db, mapId, () => resumeAtlasWork(db, ai, mapId, model)); }
  finally { preparing.delete(mapId); }
}

async function resumeAtlasWork(db: Db, ai: AiService, mapId: string, model?: ModelRef | null) {
  const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
  if (!map) return false;
  if (map.meta.reality != null && !usableRealityReport(map.meta.reality)) {
    await db.query("UPDATE maps SET meta = meta - 'reality' WHERE id=$1", [mapId]);
    delete map.meta.reality;
  }
  const root = await one<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [mapId]);
  const branches = await rows<NodeRow>(db, "SELECT * FROM map_nodes WHERE parent_id=$1 AND kind='module' ORDER BY position", [root!.id]);
  const about = await personalProfileAbout(db);
  if (!map.meta.atlas || !branches.length) {
    // Nothing usable yet: start the whole build again in place.
    const attempt = await setGeneration(db, mapId, { status: 'running', stage: 'overview', errors: [], error: null });
    launchMapJob(db, mapId, () => buildAtlas(db, ai, mapId, { prompt: map.meta.prompt ?? map.title, details: map.meta.details, profile: about, model, intent: map.meta.intent, web: map.meta.web, depth: map.meta.depth, domain: map.meta.domain ?? undefined, reality: Boolean(map.meta.realityRequested && !usableRealityReport(map.meta.reality)) }), 'atlas', attempt);
    return true;
  }
  const details = Object.entries(map.meta.details ?? {}).map(([k, v]) => `- ${k}：${v}`).join('\n');
  let brief = `用户的需求：${map.meta.prompt ?? map.title}${details ? `\n${details}` : ''}${about ? `\n关于用户：${about}` : ''}${realityDigest(map.meta.reality)}`;
  brief += baselineOf(String(map.meta.atlas?.overview ?? ''));
  const attempt = await setGeneration(db, mapId, { status: 'running', errors: [], error: null });
  launchMapJob(db, mapId, async () => {
    if (map.meta.realityRequested && !usableRealityReport(map.meta.reality)) {
      const report = await runReality(db, ai, mapId, map.meta.prompt ?? map.title, details, model);
      if (report) brief += realityDigest(report);
    }
    await finishAtlas(db, ai, mapId, brief, model, branches.map((b) => ({ id: b.id, title: b.title, summary: b.summary })), map.meta.atlas?.intent ?? 'learn', packById(map.meta.domain), (map.meta.depth as AtlasDepth) ?? 'deep');
  }, 'atlas', attempt);
  return true;
}

const lessonSchema = {
  type: 'object',
  properties: {
    oneLiner: { type: 'string', description: '一句话说清它是什么' },
    intuition: { type: 'string', description: '用生活中的类比或画面建立直觉，Markdown，100-200 字' },
    explanation: { type: 'string', description: '系统讲解：核心概念、它如何运作、关键细节，Markdown，可含公式或代码，300-600 字' },
    example: { type: 'string', description: '一个具体、完整的例子，Markdown' },
    misconceptions: { type: 'array', items: { type: 'string' }, description: '2-4 个常见误解及纠正' },
    connections: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, relation: { type: 'string' } }, required: ['title', 'relation'] }, description: '与其他知识点的关系' },
    checkQuestions: { type: 'array', items: { type: 'string' }, description: '3 个自测问题' },
    deeperTopics: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, summary: { type: 'string' } }, required: ['title', 'summary'] }, description: '想再深入时可以研究的 2-4 个子主题' },
  },
  required: ['oneLiner', 'intuition', 'explanation', 'example', 'misconceptions', 'connections', 'checkQuestions', 'deeperTopics'],
};

const layers = ['入门讲解：假设读者完全零基础，重直觉和例子。', '深入一层：读者已经理解了基础讲解，现在讲背后的原理、机制、推导或实现细节，以及适用边界。', '专家视角：讲进阶细节、与相关理论的联系、真实世界中的复杂情况、前沿进展与争议，并推荐进一步阅读的方向。'];

/** Layered lesson for one concept; each call adds the next layer of depth. */
export async function lessonLayer(ai: AiService, map: MapRow, path: NodeRow[], previous: { oneLiner: string; explanation: string }[], model?: ModelRef | null, lens = false) {
  const node = path.at(-1)!;
  const layer = Math.min(previous.length, layers.length - 1);
  const schema = lens
    ? { ...lessonSchema, properties: { ...lessonSchema.properties, sunTake: { type: 'string', description: '孙学视角，Markdown 80-200 字：这个知识点对应的价值断点或增量机会，懂了它能抓住什么、做出什么' } }, required: [...lessonSchema.required, 'sunTake'] }
    : lessonSchema;
  const result = await ai.generate({ feature: 'maps.lesson', model, system, schema, maxTokens: 10000,
    prompt: `领域：「${map.title}」\n位置：${path.map((n) => n.title).join(' › ')}\n知识点：「${node.title}」${node.summary ? `——${node.summary}` : ''}\n\n这一层的要求：${layers[layer]}${previous.length ? `\n\n读者已经读过的内容（不要重复）：\n${previous.map((p, i) => `第 ${i + 1} 层：${p.oneLiner}\n${p.explanation.slice(0, 1500)}`).join('\n\n')}` : ''}` });
  return { lesson: { ...(result.json as Record<string, unknown>), layer: layer + 1, title: ['入门', '深入', '专家'][layer], createdAt: new Date().toISOString() }, usage: result.usage };
}

const personalizeSchema = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Markdown：结合用户情况的结论和推荐，150-300 字' },
    recommended: { type: 'string', description: '最推荐的方案名称（与 options 中一致），没有则为空' },
    options: optionsWithExtras, steps: needProps.steps, risks: needProps.risks,
  },
  required: ['summary', 'recommended', 'options', 'steps', 'risks'],
};

/** Re-tailors options, steps and risks to the answers the user gave about their situation. */
export async function personalizeAtlas(db: Db, ai: AiService, map: MapRow, answers: Record<string, string>, model?: ModelRef | null) {
  const atlas = map.meta.atlas ?? {};
  const result = await ai.generate({ feature: 'maps', model, system, schema: personalizeSchema, maxTokens: 12000, ...(map.meta.web ? { web: { maxTurns: 8 } } : {}),
    prompt: `用户的需求：${map.meta.prompt ?? map.title}\n\n用户补充的个人情况：\n${Object.entries(answers).filter(([, a]) => a?.trim()).map(([q, a]) => `- ${q}：${a}`).join('\n')}\n\n原来的通用方案：\n${JSON.stringify({ criteria: atlas.criteria, options: atlas.options, steps: atlas.steps }).slice(0, 12000)}\n\n请根据用户的具体情况重新评估：调整方案打分、排除不适合的方案、给出推荐，并把行动清单改成适合他的版本（criteria 维度保持不变）。` });
  const r = result.json as Record<string, unknown>;
  const personal = { answers, summary: r.summary, recommended: r.recommended, at: new Date().toISOString() };
  await db.query("UPDATE maps SET meta = jsonb_set(jsonb_set(jsonb_set(jsonb_set(meta, '{atlas,options}', $2::jsonb), '{atlas,steps}', $3::jsonb), '{atlas,risks}', $4::jsonb), '{atlas,personal}', $5::jsonb), updated_at=now() WHERE id=$1",
    [map.id, JSON.stringify(r.options ?? atlas.options ?? []), JSON.stringify(r.steps ?? atlas.steps ?? []), JSON.stringify(r.risks ?? atlas.risks ?? []), JSON.stringify(personal)]);
}
