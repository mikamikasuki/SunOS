import { personalProfileAbout } from '../personal-profile.js';
import { randomUUID } from 'node:crypto';
/**
 * Life-plan maps built in the background, like the knowledge atlas: optional 真实反馈 research first, then the goal
 * tree (with the findings in the prompt), then a 全景 overview that reasons from fundamentals: the core problem, what
 * really happens to people on each path, the decisions that matter, priorities and the first week.
 */
import { getThinking, type AiService, type ModelRef } from '../ai/index.js';
import { one, rows, tx, type Db, type Queryable } from '../db.js';
import { HttpError, notFound, today } from '../http.js';
import { groundingRules, realityDigest, usableRealityReport, type RealityReport } from '../research/reality.js';
import { reviewWithReality } from '../research/reality-review.js';
import { generateMapDraft } from './ai.js';
import { needExtras, needProps, optionExtras, runReality, sunLensSchema } from './atlas.js';
import { entryOnly } from '../thinking/six-laws.js';
import { checkMilestones, type MilestoneCheck } from '../thinking/milestones.js';
import { insertDraft, rootKind, type MapRow } from './service.js';
import { launchMapJob, setGeneration } from './generation.js';
import { generationLaborMindset } from './labor-mindset.js';

export interface LifeRequest { prompt: string; details?: Record<string, string | number>; wheel?: Record<string, number>; profile?: string; model?: ModelRef | null; reality?: boolean }

const lifeSchema = {
  type: 'object',
  required: ['situation', 'coreProblem', 'paths', 'recommended', 'decisions', 'priorities', 'firstWeek', 'risks', 'signals'],
  properties: {
    situation: { type: 'string', description: 'Markdown，150-300 字：用户现在处在什么位置，手里有什么筹码，最紧的约束是什么' },
    coreProblem: { type: 'string', description: 'Markdown，200-400 字：第一性原理拆解——这个目标本质上要解决什么，受哪些基本量约束（时间、钱、市场供需、竞争人数、技能门槛），哪些流行说法在这里不成立' },
    paths: {
      type: 'array', description: '3-5 条可选路线，按真实成功率和供需排序（不是按技能是否相近）',
      items: { type: 'object', properties: {
        name: { type: 'string' }, summary: { type: 'string', description: '怎么走，2-3 句' },
        reality: { type: 'string', description: '真实世界里走这条路的人结果怎样，引用调研里的供需数据或反馈；没有数据时直接说没有' },
        fits: { type: 'string', description: '适合什么条件的人' }, cost: { type: 'string', description: '时间和金钱投入' },
        odds: { type: 'string', enum: ['高', '中', '低'], description: '以用户的条件，成功的可能性' },
        // The same decision fields an 探索 option carries, so the 六律 tags and the 收益结构 table work on life paths.
        ...optionExtras,
      }, required: ['name', 'summary', 'reality', 'fits', 'cost', 'odds', 'reversibility', 'trend', 'crowding', 'accrues', 'mainstream', 'payoff'] },
    },
    recommended: { type: 'object', required: ['path', 'why'], description: '按用户的条件最推荐先走的一条路',
      properties: { path: { type: 'string', description: '必须与 paths 里某条路线的 name 完全一致' }, why: { type: 'string', description: '1-2 句：为什么是它，引用用户的条件或调研的数据' } } },
    decisions: { type: 'array', description: '2-4 个真正决定结果的选择点', items: { type: 'object', required: ['question', 'recommendation', 'why'], properties: { question: { type: 'string' }, recommendation: { type: 'string' }, why: { type: 'string' } } } },
    priorities: { type: 'array', description: '先做什么后做什么，3-6 条，每条写明为什么排在这里', items: { type: 'object', required: ['title', 'why'], properties: { title: { type: 'string' }, why: { type: 'string' } } } },
    firstWeek: { type: 'array', description: '这周就能做的 3-5 件事，动词开头，具体到产出物', items: { type: 'string' } },
    risks: { type: 'array', items: { type: 'object', required: ['risk', 'signal', 'response'], properties: { risk: { type: 'string' }, signal: { type: 'string', description: '提前发现它的信号' }, response: { type: 'string' } } } },
    signals: { type: 'array', description: '3-5 个判断自己走对了的可衡量信号，带时间点', items: { type: 'string' } },
  },
};

/** 须知: the practical facts before starting, as on an 探索 map's 须知 tab. Written by its own call, beside the overview. */
const essentialsSchema = {
  type: 'object', required: ['prerequisites', 'timeline', 'askWho', 'costs', 'faq', 'redFlags', 'resources'],
  properties: { ...needExtras, costs: needProps.costs, faq: needProps.faq, redFlags: needProps.redFlags, resources: needProps.resources },
};

type Obj = Record<string, any>;
const text = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
const amount = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
const trends = ['增长', '平稳', '萎缩', '不确定'];
const crowds = ['拥挤', '一般', '空白'];

/**
 * Code checks on a drafted overview, so the page never shows what the prompt alone cannot guarantee:
 * - a recommended path that is not one of the listed paths is dropped;
 * - money in 收益结构 is a non-negative number or unknown (null), never a string or a negative;
 * - a crowding verdict that rests only on entry figures (录取率、报录比) is removed: crowding is judged where people
 *   compete after finishing the path (six-laws.ts `entryOnly`);
 * - a trend or crowding level outside the allowed values is removed rather than guessed.
 */
export function settleLifeOverview(raw: unknown) {
  const r: Obj = raw && typeof raw === 'object' ? { ...(raw as Obj) } : {};
  const paths = (Array.isArray(r.paths) ? r.paths : []).filter((p: any) => p && text(p.name)).map((p: Obj) => {
    const out: Obj = { ...p, name: text(p.name) };
    if (!out.trend || !trends.includes(out.trend.direction)) delete out.trend;
    if (out.crowding && (!crowds.includes(out.crowding.level) || entryOnly(`${text(out.crowding.figure)} ${text(out.crowding.edge)}`))) delete out.crowding;
    if (out.payoff && typeof out.payoff === 'object') {
      out.payoff = { maxLoss: amount(out.payoff.maxLoss), upside: amount(out.payoff.upside), upsideBasis: text(out.payoff.upsideBasis), smallestTest: text(out.payoff.smallestTest), testCost: amount(out.payoff.testCost) };
    } else delete out.payoff;
    if (typeof out.mainstream !== 'boolean') delete out.mainstream;
    if (out.accrues !== undefined && typeof out.accrues !== 'string') delete out.accrues;
    return out;
  });
  r.paths = paths;
  const pick = text(r.recommended?.path);
  if (pick && paths.some((p: Obj) => p.name === pick)) r.recommended = { path: pick, why: text(r.recommended.why) };
  else delete r.recommended;
  return r;
}

/** Keeps the well-formed entries of each 须知 list; a resource link that is not http(s) keeps its title only. */
export function settleLifeEssentials(raw: unknown) {
  const r: Obj = raw && typeof raw === 'object' ? (raw as Obj) : {};
  const list = (x: unknown, ok: (v: any) => unknown) => (Array.isArray(x) ? x.filter((v) => v && ok(v)) : []);
  return {
    prerequisites: list(r.prerequisites, (v) => text(v.item) && text(v.detail)),
    timeline: list(r.timeline, (v) => text(v.when) && text(v.what)),
    askWho: list(r.askWho, (v) => text(v.who) && Array.isArray(v.ask) && v.ask.some((q: unknown) => text(q))).map((v: Obj) => ({ who: text(v.who), ask: v.ask.map(text).filter(Boolean) })),
    costs: list(r.costs, (v) => text(v.item) && text(v.range)),
    faq: list(r.faq, (v) => text(v.q) && text(v.a)),
    redFlags: (Array.isArray(r.redFlags) ? r.redFlags : []).map(text).filter(Boolean),
    resources: list(r.resources, (v) => text(v.title)).map((v: Obj) => ({ title: text(v.title), kind: text(v.kind) || '渠道', ...(/^https?:\/\//.test(text(v.url)) ? { url: text(v.url) } : {}) })),
  };
}


/** Creates the life map right away and fills it in the background. */
export async function startLife(db: Db, ai: AiService, request: LifeRequest, onCreated?: (client: Queryable, map: MapRow) => Promise<void>) {
  const title = request.prompt.slice(0, 60);
  const attempt = randomUUID();
  const meta = { prompt: request.prompt, details: request.details ?? {}, ...(request.wheel ? { wheel: request.wheel } : {}), realityRequested: Boolean(request.reality), generation: { attempt, status: 'running', stage: request.reality ? 'reality' : 'draft', errors: [] } };
  const m = await tx(db, async (c) => {
    const map = await one<MapRow>(c, "INSERT INTO maps(kind,title,description,meta) VALUES ('life',$1,'',$2) RETURNING *", [title, JSON.stringify(meta)]);
    await c.query('INSERT INTO map_nodes(map_id,kind,title,summary) VALUES ($1,$2,$3,$4)', [map!.id, rootKind.life, title, request.prompt]);
    await onCreated?.(c, map!);
    return map!;
  });
  launchMapJob(db, m.id, () => buildLife(db, ai, m.id, request), undefined, attempt);
  return m!.id;
}

export async function buildLife(db: Db, ai: AiService, mapId: string, request: LifeRequest) {
  const details = Object.entries(request.details ?? {}).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => `- ${k}：${v}`).join('\n');
  let digest = '';
  if (request.reality) {
    const report = await runReality(db, ai, mapId, request.prompt, details, request.model);
    digest = realityDigest(report);
  }

  // The goal tree, with the field research in front of the model.
  await setGeneration(db, mapId, { stage: 'draft' });
  const existing = await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM map_nodes WHERE map_id=$1', [mapId]);
  if ((existing?.n ?? 0) <= 1) {
    const before = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
    const beforeRoot = await one<{ id: string; title: string; summary: string }>(db, 'SELECT id,title,summary FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [mapId]);
    if (!before || !beforeRoot) throw notFound('地图或根节点');
    const { draft } = await generateMapDraft(ai, 'life', { prompt: `${request.prompt}${digest}\n\n${groundingRules}`, details: request.details, wheel: request.wheel, profile: request.profile }, request.model);
    if (!draft?.nodes?.length) throw new Error('模型没有生成任何节点，请换个描述或模型再试');
    await tx(db, async (c) => {
      const current = await one<MapRow>(c, 'SELECT * FROM maps WHERE id=$1 FOR UPDATE', [mapId]);
      const root = await one<{ id: string; title: string; summary: string }>(c, 'SELECT id,title,summary FROM map_nodes WHERE id=$1 AND map_id=$2 AND parent_id IS NULL FOR UPDATE', [beforeRoot.id, mapId]);
      if (!current || !root) throw notFound('地图或根节点');
      // Preserve edits made while the model was generating the draft.
      const title = current.title !== before.title ? current.title : root.title !== beforeRoot.title ? root.title : (draft.title || request.prompt).slice(0, 120);
      const description = current.description !== before.description ? current.description : draft.description ?? '';
      const summary = root.summary !== beforeRoot.summary ? root.summary : draft.description ?? request.prompt;
      await c.query('UPDATE maps SET title=$2, description=$3 WHERE id=$1', [mapId, title, description]);
      await c.query('UPDATE map_nodes SET title=$2, summary=$3 WHERE id=$1', [root.id, title, summary]);
      await insertDraft(db, mapId, 'life', root.id, draft.nodes, draft.links ?? [], c);
      await c.query(`UPDATE map_nodes p SET collapsed = true WHERE p.map_id=$1 AND p.parent_id=$2 AND p.position > 0
        AND (SELECT count(*) FROM map_nodes WHERE map_id=$1) > 30 AND EXISTS (SELECT 1 FROM map_nodes c WHERE c.parent_id=p.id)`, [mapId, root.id]);
    });
  }

  // The drafted paths and steps are checked against the field research and rewritten with the evidence worked in.
  if (request.reality) {
    const saved = await one<{ reality: unknown }>(db, "SELECT meta->'reality' AS reality FROM maps WHERE id=$1", [mapId]);
    if (usableRealityReport(saved?.reality) && !(await one(db, "SELECT 1 FROM maps WHERE id=$1 AND meta->'generation' ? 'realityReview'", [mapId]))) {
      await setGeneration(db, mapId, { stage: 'reality-review' });
      try { const r = await reviewWithReality(db, ai, mapId, saved!.reality as RealityReport, `用户的目标：${request.prompt}${details ? `\n${details}` : ''}`, request.model); await setGeneration(db, mapId, { realityReview: { reviewed: r.reviewed, revised: r.revised } }); }
      catch (error) { await setGeneration(db, mapId, { realityReview: { error: (error as Error).message } }); }
    }
  }

  await setGeneration(db, mapId, { stage: 'overview' });
  // 须知 is written beside the overview; it never fails the map (a failure is kept on the tab, with a retry).
  const essentials = lifeEssentials(db, ai, mapId, request.model).catch(() => undefined);
  try { await lifeOverview(db, ai, mapId, request.model); await essentials; }
  catch (error) {
    const earlier = await one<{ errors: string[] | null }>(db, "SELECT meta->'generation'->'errors' AS errors FROM maps WHERE id=$1", [mapId]);
    await setGeneration(db, mapId, { status: 'failed', stage: 'overview', error: `全景概览：${(error as Error).message}`, errors: [...(earlier?.errors ?? []), `全景概览：${(error as Error).message}`] });
    return;
  }
  // The red 反面教材 card: how 力工思维 would decide here. It never fails the map; a failure is kept on the card.
  await setGeneration(db, mapId, { stage: 'labor' });
  await generationLaborMindset(db, ai, mapId, request.model);
  await setGeneration(db, mapId, { status: 'done', stage: 'done', error: null, finishedAt: new Date().toISOString() });
}

/** The 全景 page of a life map; also used to refresh it after new field research. */
export async function lifeOverview(db: Db, ai: AiService, mapId: string, model?: ModelRef | null) {
  const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
  if (!map) return;
  const nodes = (await db.query<{ id: string; parent_id: string | null; title: string; kind: string }>('SELECT id, parent_id, title, kind FROM map_nodes WHERE map_id=$1 ORDER BY position', [mapId])).rows;
  const byParent = new Map<string | null, typeof nodes>();
  for (const n of nodes) byParent.set(n.parent_id, [...(byParent.get(n.parent_id) ?? []), n]);
  const lines: string[] = [];
  const walk = (p: string | null, d: number) => { for (const n of byParent.get(p) ?? []) { if (lines.length < 150) lines.push(`${'  '.repeat(d)}- [${n.kind}] ${n.title}`); walk(n.id, d + 1); } };
  walk(null, 0);
  const details = Object.entries(map.meta.details ?? {}).map(([k, v]) => `- ${k}：${v}`).join('\n');
  const about = await personalProfileAbout(db);
  const wheel = map.meta.wheel ? `\n平衡轮自评：${Object.entries(map.meta.wheel as Record<string, number>).map(([k, v]) => `${k} ${v}`).join('，')}` : '';
  const lens = (await getThinking(db)).mode === 'sunxue';
  const schema = lens ? { ...lifeSchema, properties: { ...lifeSchema.properties, sunLens: sunLensSchema }, required: [...lifeSchema.required, 'sunLens'] } : lifeSchema;
  const r = await ai.generate({ feature: 'maps.plan', model, schema, maxTokens: 14000,
    system: `你是一位务实的人生规划顾问，今天是 ${today()}。你给的建议要经得起真实世界检验，不讲正确的废话。\n${groundingRules}`,
    prompt: `用户的目标：${map.meta.prompt ?? map.title}${details ? `\n${details}` : ''}${about ? `\n关于用户：${about}` : ''}${wheel}${realityDigest(map.meta.reality)}

已经拆好的目标地图：
${lines.join('\n')}

写这张人生规划的全景页：现状、本质问题、可选路线（每条写清真实世界里的结果）、最推荐先走的一条、关键选择、优先顺序、这周做什么、风险和信号。路线和建议要以用户的条件为前提；调研说某条常见路线并不好走时，要直接说出来并给出替代。
每条路线还要写：能否回头（reversibility）；所在方向的趋势和依据；走完这条路以后在终点和多少同类的人竞争、凭什么胜出（crowding，不写入口的录取竞争）；会积累下什么（accrues）；是不是大多数人默认的路（mainstream）；收益结构（payoff：最坏情况最多损失多少元、做成时按一般成功者有依据的收益多少元及依据、花最少的钱和时间验证它的一步及花费；不知道的金额填 null，不要编）。路线里至少要有一条不随大流、但有依据的路。` });
  await db.query("UPDATE maps SET meta = meta || jsonb_build_object('life', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify({ ...settleLifeOverview(r.json), generatedAt: today() })]);
}

/** The goal, the person and the drafted tree, as the essentials and milestone calls read them. */
async function lifeBrief(db: Db, map: MapRow) {
  const nodes = (await db.query<{ title: string; kind: string }>('SELECT title, kind FROM map_nodes WHERE map_id=$1 ORDER BY position LIMIT 120', [map.id])).rows;
  const details = Object.entries(map.meta.details ?? {}).map(([k, v]) => `- ${k}：${v}`).join('\n');
  const about = await personalProfileAbout(db);
  return `用户的目标：${map.meta.prompt ?? map.title}${details ? `\n${details}` : ''}${about ? `\n关于用户：${about}` : ''}${realityDigest(map.meta.reality)}\n\n目标地图里的节点：\n${nodes.map((n) => `- [${n.kind}] ${n.title}`).join('\n')}`;
}

/** 须知 for a life map: prerequisites, deadlines, whom to ask, costs, FAQ, when to see a professional, channels. */
export async function lifeEssentials(db: Db, ai: AiService, mapId: string, model?: ModelRef | null) {
  const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
  if (!map) throw notFound('地图');
  try {
    const r = await ai.generate({ feature: 'maps.plan', model, schema: essentialsSchema, maxTokens: 8000,
      system: `你是一位务实的人生规划顾问，今天是 ${today()}。你只写真实存在、能核实的事实；不确定的时间节点、费用和渠道不写，不要编。\n${groundingRules}`,
      prompt: `${await lifeBrief(db, map)}

为这个目标写「须知」：开始之前必须具备或确认的条件（并说怎么自查、不够时怎么补）；真实存在的关键时间节点（申请截止、考试窗口、政策生效、黄金期），按先后排；做决定前最值得请教的 2-4 类人和要问的具体问题（先找真正走过这条路的人）；主要费用项和区间；5-8 个最常见的问题；必须找医生、律师、持牌顾问等专业人士的情况；权威渠道和实用工具（只在确信链接存在时填 url）。不涉及的项留空数组。` });
    const value = { ...settleLifeEssentials(r.json), generatedAt: today() };
    await db.query("UPDATE maps SET meta = meta || jsonb_build_object('lifeEssentials', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify(value)]);
    return value;
  } catch (error) {
    await db.query("UPDATE maps SET meta = meta || jsonb_build_object('lifeEssentials', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify({ status: 'failed', error: (error as Error).message.slice(0, 300), at: new Date().toISOString() })]);
    throw error;
  }
}

/**
 * 里程碑对照 on the map itself: the plan's 「怎么知道走对了」 and risk signals against the last 30 days of this map's
 * to-dos and the journal (thinking/milestones.ts quotes the records or says 没有记录). Saved on the map.
 */
export async function lifeMilestones(db: Db, ai: AiService, mapId: string, model?: ModelRef | null): Promise<MilestoneCheck & { at: string; records: number }> {
  const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
  if (!map) throw notFound('地图');
  const life = (map.meta as Obj)?.life;
  const signals: string[] = Array.isArray(life?.signals) ? life.signals.map(text).filter(Boolean).slice(0, 8) : [];
  if (!signals.length) throw new HttpError(400, 'NO_SIGNALS', '这张地图还没有「怎么知道走对了」，等概览生成后再对照');
  const risks = (Array.isArray(life?.risks) ? life.risks : []).filter((r: Obj) => text(r?.risk) && text(r?.signal)).slice(0, 8).map((r: Obj) => ({ risk: text(r.risk), signal: text(r.signal), response: text(r.response) }));
  const tasks = await rows<{ title: string; status: string; notes: string }>(db, "SELECT title, status, notes FROM tasks WHERE map_id=$1 AND (completed_at > now() - interval '30 days' OR status='todo') ORDER BY completed_at DESC NULLS LAST LIMIT 60", [mapId]);
  const journal = await rows<{ entry_date: string; title: string; body: string }>(db, "SELECT entry_date::text AS entry_date, title, body FROM journal_entries WHERE entry_date > ($1::date - 30) AND kind IN ('note','reflection','workout','money') ORDER BY entry_date DESC LIMIT 80", [today()]);
  const records = [
    ...tasks.map((t) => `${t.status === 'done' ? '完成' : '未完成'}：${t.title}${t.notes ? `（${t.notes.slice(0, 120)}）` : ''}`),
    ...journal.map((j) => `${j.entry_date} ${j.title}：${j.body.replace(/\s+/g, ' ').slice(0, 300)}`),
  ];
  const result = await checkMilestones(ai, { goal: map.title, signals, risks, records: records.join('\n'), feature: 'maps.plan', model });
  const { usage: _usage, ...saved } = result;
  const value = { ...saved, at: new Date().toISOString(), records: records.length };
  await db.query("UPDATE maps SET meta = meta || jsonb_build_object('milestones', $2::jsonb) WHERE id=$1", [mapId, JSON.stringify(value)]);
  return value;
}
