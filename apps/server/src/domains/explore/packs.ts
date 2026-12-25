/**
 * 探图 domain packs. A pack is data: how to recognise the domain, which extra information sections the landscape
 * needs, what branches must cover, what "going deeper" means there, which tools apply, and evaluation scenarios.
 * Adding a domain means adding an entry here (and scenarios), not writing new pipeline code.
 */

export interface SectionSpec {
  id: string;
  label: string;
  /** Tells the model what each item must contain. */
  description: string;
  min: number;
  max: number;
  /** Optional enumerated tag shown as a badge (e.g. evidence strength). */
  tags?: string[];
}

export interface ExplorePack {
  id: string;
  label: string;
  description: string;
  keywords: RegExp;
  sections: SectionSpec[];
  /** What the branch expansion must cover in this domain. */
  branchFocus: string;
  /** What a deeper level means in this domain (used by recursive deepening and "push deeper"). */
  deepenFocus: string;
  /** Tools the domain's workflows and prompts may use. */
  tools: ('web' | 'calc' | 'compare' | 'cite' | 'extract' | 'timeline')[];
  /** Workflow templates offered on maps of this domain. */
  workflows: string[];
  /** Whether time-sensitive facts make web research the default. */
  webByDefault: boolean;
}

const s = (id: string, label: string, description: string, min = 3, max = 8, tags?: string[]): SectionSpec => ({ id, label, description, min, max, tags });

/** Sections every exploration map gets, whatever the domain: they carry the breadth a newcomer needs. */
export const commonSections: SectionSpec[] = [
  s('mechanisms', '它是怎么运作的', '核心机制或因果链：title 写机制名称，detail 用 2–4 句讲清楚「因为…所以…」，带一个具体例子', 3, 6),
  s('evidence', '证据与依据', '支撑主要结论的证据：title 写结论，detail 写依据（研究、数据、案例、法规原文等，能写出处就写出处），tag 标证据强度', 3, 6, ['强', '中', '弱']),
  s('debates', '争议与反方观点', '这个领域里有分歧的问题：title 写争议点，detail 写两方各自的理由和目前的共识程度', 2, 5),
  s('cases', '案例', '真实或典型的案例：title 写案例名称（不确定是否真实存在时写成「典型情形」），detail 写经过、结果和能学到什么', 2, 5),
  s('keyNumbers', '关键数字', '理解这个领域必须知道的数量级、比例、时间或费用：title 写指标，detail 写数值、口径和出处或年份；不确定的数字不写', 3, 8),
];

export const packs: ExplorePack[] = [
  {
    id: 'health', label: '健康与医学', description: '疾病、症状、治疗、营养、运动、心理健康',
    keywords: /失眠|焦虑|抑郁|疼|痛|病|症|药|医|治疗|手术|血压|血糖|体重|减肥|健身|营养|饮食|睡眠|怀孕|疫苗|体检|过敏|心理/,
    sections: [
      s('treatments', '干预与治疗方法', '每种方法：title 写名称，detail 写适用情况、预期效果和起效时间、主要副作用或代价，tag 标证据等级', 3, 8, ['指南推荐', '有证据', '证据有限', '缺乏证据']),
      s('selfMonitoring', '自我观察与监测', '可以自己记录或测量的指标：title 写指标，detail 写怎么测、正常范围或变化阈值、多久看一次', 3, 6),
      s('warningSigns', '需要就医的信号', '具体症状或数值：title 写信号，detail 写为什么危险、应该多快就医（当天、三天内、预约门诊）', 3, 8, ['立即', '24 小时内', '尽快预约']),
      s('lifestyle', '日常可以做的事', '有依据的生活方式调整：title 写做法，detail 写具体剂量（多少分钟、多少克、几点前），以及依据', 3, 6),
    ],
    branchFocus: '分支覆盖：病因与机制、诊断与检查、治疗选项（药物与非药物）、日常管理、特殊人群（孕期、老人、儿童）、何时就医。知识点要具体到检查名称、药物类别、剂量范围或行为做法。',
    deepenFocus: '深入一层时讲具体机制、检查指标的解读方法、不同方案的证据强度对比和适用边界，不做个人诊断。',
    tools: ['web', 'cite', 'calc'], workflows: ['explore-research', 'explore-learn'], webByDefault: true,
  },
  {
    id: 'law', label: '法律与权益', description: '劳动、租房、合同、消费、婚姻家庭、知识产权',
    keywords: /法律|合同|起诉|仲裁|律师|劳动|辞退|赔偿|租房|押金|房东|离婚|抚养|继承|侵权|版权|商标|专利|维权|欠薪|违约/,
    sections: [
      s('lawBasis', '法律依据', '相关法律法规：title 写法规名称和条款（能写到条就写到条），detail 写这一条规定了什么、对用户意味着什么；不确定条款号时只写法规名称', 3, 8),
      s('procedure', '办理流程与机构', '按顺序的步骤：title 写步骤和负责机构（如劳动仲裁委员会），detail 写怎么做、在哪里办、大致耗时', 3, 8),
      s('documents', '需要准备的材料', '证据和材料：title 写材料名称，detail 写为什么需要、怎么取得、注意事项（原件、公证等）', 3, 10),
      s('deadlines', '时效与期限', '时间限制：title 写期限（如仲裁时效一年），detail 写从什么时候开始计算、过期的后果', 2, 6),
      s('jurisdiction', '地区差异', '不同地区或情形下规则的差别：title 写地区或情形，detail 写差别是什么', 1, 5),
    ],
    branchFocus: '分支覆盖：权利与义务、证据收集、协商与调解、仲裁或诉讼程序、费用与成本、常见误区。知识点要具体到法规名称、程序节点和材料名称。',
    deepenFocus: '深入一层时讲具体条款的适用条件、典型判例的裁判思路、举证责任在谁、程序中每一步可能遇到的问题。',
    tools: ['web', 'cite', 'timeline'], workflows: ['explore-research', 'explore-plan', 'explore-writeup'], webByDefault: true,
  },
  {
    id: 'career', label: '职业与工作', description: '转行、求职、晋升、职业规划、技能提升',
    keywords: /转行|求职|面试|简历|跳槽|晋升|升职|职业|岗位|工作|实习|offer|薪资|涨薪|产品经理|工程师|设计师|运营|创业者/,
    sections: [
      s('roles', '岗位与职级', '相关岗位：title 写岗位名称和常见职级，detail 写日常做什么、产出是什么、和相邻岗位的区别', 3, 8),
      s('skills', '技能与证书', '需要的能力：title 写技能或证书，detail 写为什么需要、怎么证明自己具备（作品、项目、证书）、学到能用要多久', 4, 10),
      s('pay', '薪资与成长', '薪资和晋升情况：title 写城市或职级，detail 写大致区间、口径（税前年薪、是否含股票）和年份；不确定时写区间而不是精确数', 2, 6),
      s('entryRoutes', '入行路径', '不同背景的人怎么进入：title 写路径（如内部转岗、作品集投递），detail 写需要多久、成功率高的条件、常见的坑', 3, 6),
    ],
    branchFocus: '分支覆盖：岗位认知、核心技能、作品或项目积累、求职渠道与面试、薪资谈判、长期发展路线。知识点要具体到技能名称、工具、面试题型和作品形式。',
    deepenFocus: '深入一层时讲具体技能的学习顺序和练习方法、面试中会怎么考、不同公司和行业对同一岗位的要求差别。',
    tools: ['web', 'compare', 'calc'], workflows: ['explore-plan', 'explore-compare', 'explore-decide'], webByDefault: true,
  },
  {
    id: 'education', label: '教育与升学', description: '留学、考研、考证、选校选专业、学习方法',
    keywords: /留学|考研|考证|申请|选校|专业|大学|硕士|博士|雅思|托福|GRE|高考|中考|学校|奖学金|课程|学位/,
    sections: [
      s('programs', '项目与学校类型', '可选的项目或学校类型：title 写类型或代表性项目，detail 写学制、特点、适合什么背景', 3, 8),
      s('admissions', '申请或入学要求', '门槛：title 写要求（成绩、语言、材料），detail 写一般标准和竞争程度，注明年份', 3, 8),
      s('timeline', '时间表', '按月份或阶段的时间节点：title 写时间点，detail 写这时要完成什么', 4, 10),
      s('funding', '费用与资助', '学费、生活费和奖学金：title 写项目，detail 写区间、币种、年份和申请方式', 2, 6),
    ],
    branchFocus: '分支覆盖：方向与项目选择、申请材料、语言与考试、费用与资助、签证与入学、毕业后的出路。知识点要具体到考试名称、材料名称、时间节点。',
    deepenFocus: '深入一层时讲材料怎么写、考试怎么备、不同国家或学校之间的具体差别和取舍。',
    tools: ['web', 'compare', 'timeline', 'calc'], workflows: ['explore-plan', 'explore-compare', 'explore-decide'], webByDefault: true,
  },
  {
    id: 'finance', label: '个人理财与保险', description: '储蓄、贷款、保险、税务、退休规划',
    keywords: /理财|存款|贷款|房贷|车贷|利率|保险|重疾|医疗险|年金|养老|退休|社保|公积金|个税|报税|信用卡|预算|记账|负债/,
    sections: [
      s('products', '产品类型', '相关的金融或保险产品：title 写产品类型，detail 写怎么运作、适合什么人、主要风险', 3, 8),
      s('fees', '费用、利率与税', '成本项：title 写费用名称，detail 写一般水平或计算方式、年份，以及容易被忽略的地方', 3, 8),
      s('rules', '规则与条款要点', '需要看懂的规则：title 写规则（如等待期、免赔额、提前还款），detail 写它怎么影响你', 3, 8),
      s('calculations', '关键计算', '做决定时要算的东西：title 写算什么（如月供、保额缺口），detail 写公式和一个带数字的例子', 2, 5),
    ],
    branchFocus: '分支覆盖：目标与预算、产品选择、条款与费用、税务影响、风险与应急、执行与复盘。知识点要具体到产品名称、条款名称、计算方法。',
    deepenFocus: '深入一层时讲条款的具体触发条件、不同产品的成本对比方法、带数字的计算例子。',
    tools: ['calc', 'compare', 'web'], workflows: ['explore-decide', 'explore-compare', 'explore-plan'], webByDefault: true,
  },
  {
    id: 'tech', label: '技术与工程', description: '编程、软件、硬件、人工智能、系统设计',
    keywords: /编程|代码|开发|软件|前端|后端|数据库|算法|机器学习|深度学习|人工智能|AI|大模型|LLM|服务器|云|架构|Python|JavaScript|Rust|Go|Kubernetes|芯片|硬件/i,
    sections: [
      s('stack', '工具与技术栈', '常用工具和框架：title 写名称，detail 写用来做什么、和替代品比的取舍、上手难度', 4, 10),
      s('architecture', '原理与架构', '核心原理或系统结构：title 写组件或原理，detail 写它解决什么问题、怎么工作', 3, 8),
      s('benchmarks', '指标与基准', '衡量好坏的指标：title 写指标，detail 写怎么测、常见量级和年份', 2, 6),
      s('pitfalls', '常见的坑', '实践中容易出错的地方：title 写问题，detail 写表现、原因和怎么避免', 3, 8),
    ],
    branchFocus: '分支覆盖：基础原理、核心工具、典型架构、工程实践（测试、部署、监控）、性能与安全、实战项目。知识点要具体到 API、算法、命令或配置项。',
    deepenFocus: '深入一层时讲实现细节、关键参数、复杂度或性能特征、出错时如何排查，可以给代码或配置片段。',
    tools: ['web', 'extract', 'compare'], workflows: ['explore-learn', 'explore-research', 'explore-compare'], webByDefault: false,
  },
  {
    id: 'science', label: '自然科学', description: '物理、化学、生物、地球与天文',
    keywords: /物理|化学|生物|基因|细胞|进化|量子|相对论|天文|宇宙|黑洞|地质|气候|生态|分子|原子|数学|统计/,
    sections: [
      s('experiments', '关键实验与观测', '奠定或检验理论的实验：title 写实验名称和年份，detail 写做了什么、发现了什么、为什么重要', 3, 6),
      s('models', '理论与模型', '解释现象的模型：title 写模型名称，detail 写它的核心假设、能解释什么、在哪里失效', 3, 6),
      s('scales', '数量级与常数', '关键的数量级或常数：title 写量，detail 写数值和单位，以及一个帮助理解的类比', 3, 8),
    ],
    branchFocus: '分支覆盖：基本概念、核心定律或理论、实验方法、数学工具、应用、未解问题。知识点要具体到定律名称、方程、实验或仪器。',
    deepenFocus: '深入一层时讲推导思路、实验设计的关键细节、模型的适用条件和局限，可以给公式。',
    tools: ['cite', 'calc'], workflows: ['explore-learn', 'explore-writeup'], webByDefault: false,
  },
  {
    id: 'humanities', label: '历史与人文', description: '历史、哲学、文学、艺术、宗教、社会学',
    keywords: /历史|朝代|王朝|战争|革命|哲学|文学|小说|诗|艺术|绘画|音乐|宗教|神话|文化|社会学|人类学|考古|思想/,
    sections: [
      s('periods', '时期与阶段', '按时间的分期：title 写时期和起止年代，detail 写这一时期的主要特点和转折', 3, 8),
      s('primarySources', '原始文献与作品', '一手史料、经典文本或代表作品：title 写名称和作者或年代，detail 写它是什么、为什么重要、从哪里读', 3, 8),
      s('schools', '学派与解读分歧', '不同的解释框架：title 写学派或观点，detail 写核心主张和代表人物，以及和其他解读的分歧', 2, 6),
    ],
    branchFocus: '分支覆盖：背景与起源、关键时期或流派、代表人物与作品、核心概念、影响与遗产、不同解读。知识点要具体到人名、作品名、年代和事件。',
    deepenFocus: '深入一层时讲具体文本或事件的细节、史料之间的矛盾、不同学派如何解读同一件事。',
    tools: ['cite', 'timeline'], workflows: ['explore-learn', 'explore-writeup'], webByDefault: false,
  },
  {
    id: 'business', label: '商业与创业', description: '创业、市场、商业模式、运营、增长',
    keywords: /创业|公司|商业模式|市场|营销|增长|用户|客户|融资|估值|定价|竞品|运营|电商|品牌|渠道|供应链|SaaS|盈利/,
    sections: [
      s('market', '市场与需求', '市场结构：title 写细分市场或客户群，detail 写规模的口径和来源（不确定时写判断方法）、需求的痛点', 3, 6),
      s('businessModel', '商业模式与单位经济', '怎么赚钱：title 写收入或成本项，detail 写计算方式和行业常见水平（如获客成本、毛利率）', 3, 8),
      s('competitors', '竞争格局', '主要玩家或替代方案：title 写名称或类型，detail 写他们的优势和弱点', 3, 8),
      s('metrics', '关键指标', '经营中要盯的数字：title 写指标，detail 写定义、健康区间和怎么改善', 3, 8),
    ],
    branchFocus: '分支覆盖：需求验证、产品与定价、获客与增长、运营与成本、融资与财务、法律与合规。知识点要具体到方法、指标和工具。',
    deepenFocus: '深入一层时讲具体的验证方法和实验设计、带数字的单位经济测算、真实公司的做法对比。',
    tools: ['web', 'calc', 'compare'], workflows: ['explore-research', 'explore-decide', 'explore-plan'], webByDefault: true,
  },
  {
    id: 'relocation', label: '旅行、移居与搬迁', description: '签证、移民、出国旅行、换城市生活',
    keywords: /签证|移民|绿卡|入籍|护照|出国|旅行|旅游|行程|机票|搬家|搬迁|换城市|定居|租房|城市|国家|落户/,
    sections: [
      s('pathways', '身份或签证类型', '可选的身份或签证：title 写类型，detail 写条件、有效期、能做什么不能做什么', 2, 8),
      s('documents', '需要的材料', '材料清单：title 写材料，detail 写要求（翻译、认证、有效期）和办理地点', 3, 10),
      s('costsTimeline', '费用与时间', '各项费用和办理周期：title 写项目，detail 写金额区间、币种、周期和年份', 3, 8),
      s('localLife', '落地生活要点', '到了以后要处理的事：title 写事项（如银行开户、医保、租房），detail 写怎么办和注意事项', 3, 8),
    ],
    branchFocus: '分支覆盖：路径选择、材料准备、申请流程、费用与时间、落地安排、常见被拒原因。知识点要具体到表格名称、机构名称和时间节点。',
    deepenFocus: '深入一层时讲每个材料的具体要求、审批中常见的问题和应对、不同国家或城市的对比。',
    tools: ['web', 'timeline', 'calc', 'compare'], workflows: ['explore-plan', 'explore-compare', 'explore-research'], webByDefault: true,
  },
];

export const generalPack: ExplorePack = {
  id: 'general', label: '综合', description: '其他主题', keywords: /$^/, sections: [],
  branchFocus: '分支覆盖这个主题的各个主要方面，从基础到进阶，彼此不重复。知识点要具体。',
  deepenFocus: '深入一层时讲具体机制、细节、例子和适用边界。',
  tools: ['web', 'cite'], workflows: ['explore-research', 'explore-learn'], webByDefault: false,
};

export const packById = (id: string | null | undefined) => packs.find((p) => p.id === id) ?? generalPack;

/** Fast keyword guess; the classification call can override it. */
export function guessPack(text: string) {
  let best: ExplorePack = generalPack, hits = 0;
  for (const p of packs) {
    const n = (text.match(new RegExp(p.keywords.source, 'g' + (p.keywords.flags.includes('i') ? 'i' : ''))) ?? []).length;
    if (n > hits) { best = p; hits = n; }
  }
  return best;
}

/** JSON schema for the extra sections of a pack plus the common sections. */
/** Sections a pack generates, minus the ones the user switched off in settings (at least one always stays). */
export function activeSections(pack: ExplorePack, disabled: readonly string[] = []) {
  const all = [...commonSections, ...pack.sections];
  const on = all.filter((sp) => !disabled.includes(sp.id));
  return on.length ? on : all;
}

export function sectionsSchema(pack: ExplorePack, disabled: readonly string[] = []) {
  const specs = activeSections(pack, disabled);
  const item = (spec: SectionSpec) => ({
    type: 'object',
    properties: { title: { type: 'string' }, detail: { type: 'string' }, ...(spec.tags ? { tag: { type: 'string', enum: spec.tags } } : {}), source: { type: 'string', description: '出处（机构、文件、年份），没有就留空' } },
    required: ['title', 'detail'],
  });
  return {
    type: 'object',
    description: '深入板块',
    properties: Object.fromEntries(specs.map((sp) => [sp.id, { type: 'array', description: `${sp.label}：${sp.description}（${sp.min}–${sp.max} 项）`, items: item(sp) }])),
    required: specs.map((sp) => sp.id),
  };
}

export function sectionLabels(pack: ExplorePack, disabled: readonly string[] = []) {
  return activeSections(pack, disabled).map((sp) => ({ id: sp.id, label: sp.label, tags: sp.tags ?? null }));
}

/** The model-facing instruction rewritten for people: its lead phrase plus what each item spells out. */
export function sectionBlurb(description: string) {
  const [lead, rest = ''] = description.split(/：(.*)/s);
  const detail = rest.match(/detail\s?(写|用)\s?(.+?)(?=[，,]\s?tag|；|$)/);
  const body = detail ? `每一项${detail[1] === '写' ? '写清' : '用'}${/^\d/.test(detail[2]) ? ' ' : ''}${detail[2].replace(/[。；]$/, '')}` : '';
  // A lead such as 「每种方法」 only repeats 「每一项」.
  const head = body && (/^每/.test(lead.trim()) || lead.trim().length <= 4) ? '' : lead.trim();
  return `${[head, body].filter(Boolean).join('。')}。`.replace(/用户/g, '你');
}

export const SECTIONS_SETTING = 'explore.sections';
export type SectionSettings = { disabled: Record<string, string[]> };
