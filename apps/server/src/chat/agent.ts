import { createHash } from 'node:crypto';
import { factKey, personalProfileAbout, rememberedFacts } from '../personal-profile.js';
import { constrainGeneratedCode } from '../workflows/code-process.js';
import { realityDigest } from '../research/reality.js';
import { moneyAggregate, moneyTotal, type MoneyAggregate } from '../lifestyle/money.js';
import { aggregateWater } from '../health/water.js';
import { addUsage, type AiService, type ChatMessage, type ModelRef, type Usage } from '../ai/index.js';
import { one, rows, type Db } from '../db.js';
import { addDays, HttpError, isCalendarDate, today } from '../http.js';
import type { MapRow, NodeRow } from '../maps/service.js';
import { describeCron } from '../workflows/describe.js';
import { validCron, workflowInput, type WorkflowEngine, type WorkflowRow } from '../workflows/engine.js';
import { scoutTemplates } from '../workflows/scouts.js';
import { analyzeAsset } from '../domains/invest/analysis/asset.js';
import { getInvestSettings, InvestData } from '../domains/invest/data.js';
import { checkProvenance, format, type Fact } from '../domains/invest/facts.js';
import { analyzePortfolio, privatize, type HoldingRow } from '../domains/invest/portfolio/analyze.js';
import type { WfGraph, WfNode } from '../workflows/types.js';
import { redactStepConfig, redactUrl } from '../workflows/redact.js';
import type { HealthProfile } from '../health/model.js';
import { auditSixLaws, flaggedChecks, lawRepair, lawSignals, type LawCheck } from '../thinking/six-laws.js';
import { finalCalc } from '../thinking/decision.js';
import { majorDecision, opposingCase, opposingRepair, respondsTo, type OpposingCase } from '../thinking/opposing-case.js';
import { contradictionRepair, extractClaims, verifyClaims, type VerifiedClaim } from '../thinking/verify-claims.js';
import { getModelSettings } from '../ai/index.js';
import { brier } from '../routes/beliefs.js';
import { citedSources, situationSlots, decisionContext, decisionProblems, looksLikeDecision, prepareDecision, unsourcedStatistics, UNSOURCED_PREFIX, type DecisionPrep } from '../thinking/decision.js';
import { fixStrayEnglish } from '../ai/leaks.js';
import { templates as coreTemplates } from '../workflows/templates.js';

/** The built-in flows the assistant may switch on, as one line each: id, name, what it does, the inputs it needs. */
const coreTemplateList = coreTemplates.map((t) => `"${t.id}"（${t.name}${t.trigger.type === 'schedule' ? '，定时' : '，手动'}${t.inputs.length ? `，输入 ${t.inputs.map((i) => `${i.key}${i.required ? '（必填）' : ''}`).join('、')}` : ''}）`).join(' / ');
import { settleRoute, skipRouting, type AnalysisRoute } from '../thinking/route-analysis.js';

/** Progress during one reply, streamed to the client so a long answer shows what it is doing. */
export type ChatEvent = { type: 'analysis'; route: AnalysisRoute } | { type: 'stage'; key: 'context' | 'memory' | 'decision' | 'answer' | 'repair' | 'laws'; label: string } | { type: 'lookup'; label: string };

const lookupLabels: Record<string, string> = { beliefs: '查看判断簿', training: '查看今天的孙学修炼', fitness: '查看训练负荷和健身目标', lessons: '查看复盘总结的规则', inbox: '查看收件箱', runs: '查看流程最近的运行', map_outline: '查看地图大纲', map_atlas: '查看地图概览', workflow: '查看流程', health: '查看健康数据和目标', tasks: '查看待办', journal: '查看日记和记账', invest_portfolio: '分析投资组合', brief: '查看最新日报', lifestyle: '查看生活模块' };
/** What a lookup reads, in the user's words; refs (m1, w2) are never shown. */
export function lookupLabel(type: string, ref: string) {
  if (type === 'invest_asset') return `查询 ${String(ref).slice(0, 20)} 的行情和财务数据`;
  return lookupLabels[type] ?? '查看相关信息';
}

export interface ChatContext { mapId?: string | null; workflowId?: string | null; nodeId?: string | null }

export type ProposalKind = 'create_scout' | 'update_scout' | 'update_workflow' | 'run_workflow' | 'create_map' | 'add_map_nodes' | 'create_workflow' | 'set_health_goal' | 'log_health' | 'add_tasks' | 'create_invest_map' | 'run_invest_analysis' | 'set_kit' | 'log_money' | 'add_date' | 'generate_brief' | 'research_reality' | 'record_belief' | 'review_belief' | 'update_tasks' | 'write_journal' | 'check_training' | 'mark_learned' | 'use_template' | 'handle_inbox' | 'log_workout';

export interface Proposal {
  kind: ProposalKind;
  title: string;
  /** Plain-language list of what will change, shown before the user applies it. */
  changes: string[];
  /** Resolved arguments with real ids. */
  args: Record<string, any>;
  status: 'pending' | 'applied' | 'discarded' | 'failed' | 'undone';
  result?: { message: string; href?: string; created?: { table: 'tasks' | 'journal_entries'; ids: string[]; at: string } };
  issues?: string[];
  /** The user changed the arguments before applying. */
  edited?: boolean;
}

/** Short references (m1, n3, s2, w1) keep prompts small and stop the model from inventing UUIDs. */
class Refs {
  private byRef = new Map<string, string>();
  private byId = new Map<string, string>();
  private counters: Record<string, number> = {};
  ref(prefix: string, id: string) {
    const existing = this.byId.get(id);
    if (existing) return existing;
    const ref = `${prefix}${(this.counters[prefix] = (this.counters[prefix] ?? 0) + 1)}`;
    this.byRef.set(ref, id); this.byId.set(id, ref);
    return ref;
  }
  id(ref: unknown) { return typeof ref === 'string' ? this.byRef.get(ref.trim()) ?? null : null; }
  /** Replaces any ref strings left inside step configs (e.g. mapId: "m1") with real ids. */
  deep<T>(value: T): T {
    if (typeof value === 'string') return (this.byRef.get(value.trim()) ?? value) as T;
    if (Array.isArray(value)) return value.map((v) => this.deep(v)) as T;
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.deep(v)])) as T;
    return value;
  }
}

const proposalSchema = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: '给用户看的回答，Markdown，简洁友好' },
    lookups: { type: 'array', description: '需要先查看更多信息时填写，系统会把内容发给你后再继续', items: { type: 'object', properties: { type: { type: 'string', enum: ['map_outline', 'map_atlas', 'workflow', 'health', 'tasks', 'journal', 'invest_asset', 'invest_portfolio', 'brief', 'lifestyle', 'beliefs', 'training', 'lessons', 'inbox', 'runs', 'fitness'] }, ref: { type: 'string', description: 'map_outline/map_atlas/workflow 填 ref；health/tasks/journal/lifestyle/beliefs/training/lessons/inbox/runs/fitness 填 "me"；brief 填 "latest"；invest_asset 填标的代码（如 AAPL、BTC、EUR/USD）；invest_portfolio 填组合名称' } }, required: ['type', 'ref'] } },
    proposals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['create_scout', 'update_scout', 'update_workflow', 'run_workflow', 'create_map', 'add_map_nodes', 'create_workflow', 'set_health_goal', 'log_health', 'add_tasks', 'create_invest_map', 'run_invest_analysis', 'set_kit', 'log_money', 'add_date', 'generate_brief', 'research_reality', 'record_belief', 'review_belief', 'update_tasks', 'write_journal', 'check_training', 'mark_learned', 'use_template', 'handle_inbox', 'log_workout'] },
          title: { type: 'string', description: '一句话说明这个操作，例如「派出前沿追踪斥候，每周一 9 点运行」' },
          args: { type: 'object', additionalProperties: true },
        },
        required: ['kind', 'title', 'args'],
      },
    },
    // Which deeper analysis this message calls for, decided by the model with the whole conversation in view; the person
    // never types a command for it (thinking/route-analysis.ts has the definitions and the code-side checks).
    analysis: { type: 'object', description: '这条消息是否需要一次更深的分析。大多数消息不需要，拿不准就填 none', properties: {
      kind: { type: 'string', enum: ['none', 'two_paths', 'structure', 'first_principles'] },
      topic: { type: 'string', description: '要分析的事，一句完整的话，带上这个人说到的关键情况；none 时留空' },
      reason: { type: 'string', description: '一句话：为什么需要这种分析' },
      requested: { type: 'boolean', description: '用户在这条消息里明确要求做这种分析时为 true（例如「用第一性原理推一遍」「对比一下两条路」「分析一下背后的结构」）' },
    }, required: ['kind'] },
    followups: {
      type: 'array', items: { type: 'string' },
      description: '用户读完这次回答最可能接着问的 2-3 个问题，用用户的口吻，每个不超过 16 个字，必须针对这次回答的具体内容（例如「房租占比正常吗？」），不要「还有什么想问的」这类空话。追问卡出现时不填',
    },
    memory: {
      type: 'array', items: { type: 'string' },
      description: '用户在这条消息里亲口说出的、以后对话还用得上的新事实（过敏、伤病、用药、所在城市、家庭、工作、收入预算、长期目标、偏好），每条一句话，以「用户」开头，最多 3 条。「关于用户」里已有的不要写；闲聊、一次性问题、你的推测都不写',
    },
    blocks: {
      type: 'array',
      description: '需要展示几组数字、分类占比、随时间的变化或对比表时才用，最多 3 个；闲聊和一句话能说清的问题不用。块里的每个数字都必须原样来自上下文或查询结果',
      items: { type: 'object', properties: {
        type: { type: 'string', enum: ['metrics', 'bars', 'line', 'table', 'checklist'], description: 'metrics 几个关键数字；bars 分类比较；line 按日期的变化；table 多列对比；checklist 要做的事' },
        title: { type: 'string' },
        unit: { type: 'string', description: 'bars/line 的单位，如 元、小时' },
        items: { type: 'array', description: 'metrics/bars/line 的数据点（line 按时间顺序），checklist 只填 label', items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'number' }, unit: { type: 'string' }, note: { type: 'string' } }, required: ['label'] } },
        columns: { type: 'array', items: { type: 'string' }, description: 'table 的表头' },
        rows: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'table 的行，每格是文字' },
      }, required: ['type'] },
    },
    ask: {
      type: 'object',
      description: '只在缺少的信息会改变建议时填写：最多 3 个问题，优先选择题。reply 里仍要先按最常见的情况给出简短回答',
      properties: {
        why: { type: 'string', description: '一句话说明为什么要问，例如「结论取决于你的存款能撑多久」' },
        questions: { type: 'array', items: { type: 'object', properties: {
          id: { type: 'string', description: '英文小写短名，如 savings' },
          label: { type: 'string', description: '问题本身，简短，例如「存款能覆盖几个月生活费？」' },
          kind: { type: 'string', enum: ['choice', 'multi', 'number', 'text', 'date'] },
          options: { type: 'array', items: { type: 'string' }, description: 'choice/multi 的选项，2-6 个，覆盖常见情况' },
          unit: { type: 'string', description: 'number 的单位，如 万元、个月' },
          placeholder: { type: 'string' },
        }, required: ['label', 'kind'] } },
      },
    },
  },
  required: ['reply', 'analysis'],
};

export interface Block { type: 'metrics' | 'bars' | 'line' | 'table' | 'checklist'; title?: string; unit?: string; items?: { label: string; value?: number; unit?: string; note?: string }[]; columns?: string[]; rows?: string[][] }

const numbersIn = (text: string) => [...text.replace(/(\d),(\d{3})/g, '$1$2').matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));

/**
 * Keeps content blocks whose every number appears in what the model was given (context, lookups, the user's words):
 * a chart drawn from a number the model computed or remembered looks more certain than the text around it. A value
 * may differ from a source number by rounding (half a unit). Blocks that fail are dropped, not repaired.
 */
export function checkBlocks(raw: unknown, evidence: string): { blocks: Block[]; dropped: string[] } {
  const allowed = numbersIn(evidence);
  const known = (v: number) => allowed.some((a) => a === v || (Math.abs(a - v) <= 0.5 && (!Number.isInteger(a) || !Number.isInteger(v))));
  const blocks: Block[] = [], dropped: string[] = [];
  for (const b of (Array.isArray(raw) ? raw : []).slice(0, 3)) {
    if (!b || typeof b !== 'object' || !['metrics', 'bars', 'line', 'table', 'checklist'].includes((b as any).type)) continue;
    const type = (b as any).type as Block['type'];
    const title = String((b as any).title ?? '').slice(0, 60);
    const items = (Array.isArray((b as any).items) ? (b as any).items : []).slice(0, 31)
      .map((i: any) => ({ label: String(i?.label ?? '').slice(0, 40), ...(typeof i?.value === 'number' && Number.isFinite(i.value) ? { value: i.value } : {}), ...(i?.unit ? { unit: String(i.unit).slice(0, 8) } : {}), ...(i?.note ? { note: String(i.note).slice(0, 60) } : {}) }))
      .filter((i: { label: string }) => i.label);
    let block: Block;
    if (type === 'table') {
      const columns = (Array.isArray((b as any).columns) ? (b as any).columns : []).slice(0, 6).map((c: unknown) => String(c ?? '').slice(0, 30));
      const rows = (Array.isArray((b as any).rows) ? (b as any).rows : []).slice(0, 20).map((r: unknown) => (Array.isArray(r) ? r : []).slice(0, columns.length).map((c) => String(c ?? '').slice(0, 80)));
      if (columns.length < 2 || !rows.length) continue;
      block = { type, title, columns, rows };
      const numbers: number[] = (rows as string[][]).flat().flatMap((cell) => numbersIn(cell));
      if (numbers.some((n: number) => !known(n))) { dropped.push(title || '表格'); continue; }
    } else if (type === 'checklist') {
      if (!items.length) continue;
      block = { type, title, items: items.map((i: { label: string }) => ({ label: i.label })) };
    } else {
      const valued = items.filter((i: { value?: number }) => i.value !== undefined);
      if (valued.length < (type === 'metrics' ? 1 : 2)) continue;
      block = { type, title, ...((b as any).unit ? { unit: String((b as any).unit).slice(0, 8) } : {}), items: valued };
      if (valued.some((i: { value: number }) => !known(i.value))) { dropped.push(title || '图表'); continue; }
    }
    blocks.push(block);
  }
  return { blocks, dropped };
}

/**
 * Facts worth remembering, offered to the user as 「记住这些？」: at most 3 short sentences, none the user already
 * confirmed, and only when the user's own message mentions something from the fact (the model sometimes records its
 * own guesses as facts).
 */
/** Facts with one value at a time (where the user lives, works, studies): a new one replaces the old. */
// Matched by keyword, not by a fixed start: the model also writes 「用户上个月从成都搬到上海居住，目前住在上海」.
const singleSlot = (fact: string) => /住在|搬到|搬去|定居/.test(fact) ? 'home' : /在[^，。,]{1,10}(工作|上班)/.test(fact) ? 'work' : /在[^，。,]{1,10}(读书|上学|读研|读博)/.test(fact) ? 'school' : null;

/** For each new fact, the saved fact of the same single-valued kind it would replace (「住在上海」 replaces 「住在成都」). */
export async function factReplacements(db: Db, facts: string[]): Promise<Record<string, { id: string; text: string }>> {
  const saved = await rememberedFacts(db);
  const out: Record<string, { id: string; text: string }> = {};
  for (const fact of facts) {
    const slot = singleSlot(fact);
    const old = slot ? saved.find((f) => singleSlot(f.text) === slot && factKey(f.text) !== factKey(fact)) : undefined;
    if (old) out[fact] = { id: old.id, text: old.text };
  }
  return out;
}

export async function newFacts(db: Db, raw: unknown, question: string): Promise<string[]> {
  if (!question || question.startsWith('【补充信息】')) return [];
  // Clear first-person statements are candidates even when the model leaves them out (memory-city passed 1 run in 2).
  const stated = [
    ...[...question.matchAll(/我(?:现在|目前)?住在([^\s，。,、；;？?！!]{2,8})/g)].map((m) => `用户住在${m[1]}`),
    // 「我在想要不要换工作」 is not a place: the captured words may not contain a verb of thinking or changing.
    ...[...question.matchAll(/我(?:现在|目前)?在([^\s，。,、；;？?！!]{2,8}?)(工作|上班|读书|上学|生活)/g)].filter((m) => !/[想要不考虑准备打算找做换]/.test(m[1])).map((m) => `用户在${m[1]}${m[2]}`),
    ...[...question.matchAll(/我对([^\s，。,、；;？?！!]{1,8}?)过敏/g)].map((m) => `用户对${m[1]}过敏`),
    ...[...question.matchAll(/我[^，。,；;？?！!]{0,6}?搬(?:家)?(?:到|去)(?:了)?([^\s，。,、；;？?！!了]{2,8})/g)].map((m) => `用户住在${m[1]}`),
  ];
  raw = [...(Array.isArray(raw) ? raw : []), ...stated];
  if (!(raw as unknown[]).length) return [];
  const known = new Set((await rememberedFacts(db)).map((f) => factKey(f.text)));
  const said = question.replace(/\s/g, '');
  const out: string[] = [];
  for (const item of raw as unknown[]) {
    const text = String(item ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const key = factKey(text);
    // One fact said two ways (「用户对花生过敏」 inside the model's longer sentence) counts once: the earlier wording stays.
    const same = (other: string) => other === key || (Math.min(other.length, key.length) >= 4 && (other.includes(key) || key.includes(other)));
    if (!text || [...known].some(same) || out.some((t) => same(factKey(t)))) continue;
    const grams = [...key].map((c, i, a) => c + (a[i + 1] ?? '')).slice(0, -1);
    if (!grams.some((g) => said.includes(g))) continue;
    out.push(text);
    if (out.length === 3) break;
  }
  return out;
}

/**
 * The model sometimes writes the other fields into the reply text as tool-call markup — the reply ends with
 * 「</reply>\n<parameter name="proposals">[…]」 (chat eval sleep, 2026-11-13) — so the user would see raw markup and
 * the proposal would be lost. Moves each leaked field back when its JSON parses and the field is empty, and cuts the
 * markup from the reply.
 */
export function recoverLeakedFields(json: unknown): unknown {
  if (!json || typeof json !== 'object' || typeof (json as any).reply !== 'string') return json;
  const out: Record<string, any> = { ...(json as any) };
  const reply: string = out.reply;
  const start = reply.search(/<\/reply>|<parameter name="/);
  if (start < 0) return json;
  for (const m of reply.slice(start).matchAll(/<parameter name="(\w+)">([\s\S]*?)(?=<\/parameter>|<parameter name="|$)/g)) {
    const [, name, raw] = m;
    if (!['proposals', 'lookups', 'ask', 'blocks', 'memory'].includes(name)) continue;
    const empty = out[name] === undefined || (Array.isArray(out[name]) && !out[name].length);
    if (!empty) continue;
    try { out[name] = JSON.parse(raw.trim()); } catch { /* unreadable: dropped with the markup */ }
  }
  out.reply = reply.slice(0, start).trimEnd();
  return out;
}

/** Generic prompts that fit any answer; a follow-up button should only appear when it points at this one. */
const vagueFollowup = /^(还有|有)?(什么|其他|别的)(问题|想问|想了解|需要)|^(继续|更多|详细)(说说|介绍|一点)?[？?]?$|^(谢谢|好的|明白了)/;

/** 2-3 short, distinct follow-ups that are not the question just asked and not generic. */
export function cleanFollowups(raw: unknown, question: string): string[] {
  const asked = question.replace(/[\s？?。.!！]/g, '');
  const out: string[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const text = String(item ?? '').replace(/\s+/g, ' ').trim();
    const key = text.replace(/[\s？?。.!！]/g, '');
    if (!text || text.length > 24 || vagueFollowup.test(text) || key === asked || out.some((t) => t.replace(/[\s？?。.!！]/g, '') === key)) continue;
    out.push(text);
    if (out.length === 3) break;
  }
  return out.length >= 2 ? out : [];
}

export interface AskQuestion { id: string; label: string; kind: 'choice' | 'multi' | 'number' | 'text' | 'date'; options?: string[]; unit?: string; placeholder?: string }
export interface Ask { why: string; questions: AskQuestion[]; answers?: Record<string, string> }

/**
 * Keeps the ask card small and answerable: at most 3 distinct questions, choice questions with 2-6 options (fewer
 * becomes a text question), short labels, stable ids. Returns null when nothing usable is left.
 */
export function sanitizeAsk(raw: unknown): Ask | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { why?: unknown; questions?: unknown };
  const seen = new Set<string>();
  const questions: AskQuestion[] = [];
  for (const q of Array.isArray(r.questions) ? r.questions : []) {
    if (!q || typeof q !== 'object') continue;
    const label = String((q as any).label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const key = label.replace(/[\s？?。，,]/g, '');
    if (!label || seen.has(key)) continue;
    seen.add(key);
    let kind: AskQuestion['kind'] = ['choice', 'multi', 'number', 'text', 'date'].includes((q as any).kind) ? (q as any).kind : 'text';
    const options = [...new Set((Array.isArray((q as any).options) ? (q as any).options : []).map((o: unknown) => String(o ?? '').trim().slice(0, 40)).filter(Boolean))].slice(0, 6) as string[];
    if ((kind === 'choice' || kind === 'multi') && options.length < 2) kind = 'text';
    const id = String((q as any).id ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24) || `q${questions.length + 1}`;
    questions.push({
      id: questions.some((x) => x.id === id) ? `${id}${questions.length + 1}` : id, label, kind,
      ...(kind === 'choice' || kind === 'multi' ? { options } : {}),
      ...(kind === 'number' && (q as any).unit ? { unit: String((q as any).unit).slice(0, 8) } : {}),
      ...((q as any).placeholder && kind !== 'choice' && kind !== 'multi' ? { placeholder: String((q as any).placeholder).slice(0, 40) } : {}),
    });
    if (questions.length === 3) break;
  }
  return questions.length ? { why: String(r.why ?? '').trim().slice(0, 80), questions } : null;
}

function clip(value: unknown, max = 400): unknown {
  if (typeof value === 'string') return value.length > max ? `${value.slice(0, max)}…` : value;
  if (Array.isArray(value)) return value.map((v) => clip(v, max));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clip(v, max)]));
  return value;
}

/** One record's structured fields in a short readable form, so amounts, minutes and categories reach the model. */
function recordData(data: unknown) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
  const parts = Object.entries(data as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== '' && (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean'))
    .map(([k, v]) => `${k}=${String(v).slice(0, 40)}`);
  return parts.length ? `（${parts.slice(0, 8).join('，')}）` : '';
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const sumOf = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

/**
 * Totals the model should not have to add up itself (E5, E27c): money by direction and category, workouts by
 * activity, nightly sleep, over the last 7 and 30 days. Computed from the records, so the numbers are exact.
 */
export async function recordsDigest(db: Db) {
  const to = today();
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  const entries = await rows<{ day: string; kind: string; title: string; data: any }>(db, "SELECT entry_date::text AS day, kind, title, data FROM journal_entries WHERE entry_date BETWEEN $1 AND $2 AND kind IN ('money','workout','sleep','meal','mood')", [from, to]);
  const since = (days: number) => new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const lines: string[] = [];
  for (const days of [7, 30]) {
    const list = entries.filter((e) => e.day >= since(days));
    const money = list.filter((e) => e.kind === 'money' && finite(e.data?.amount));
    const byDirection = new Map<string, number[]>(), byCategory = new Map<string, number[]>();
    for (const e of money) {
      const dir = String(e.data.direction ?? 'spend');
      byDirection.set(dir, [...(byDirection.get(dir) ?? []), e.data.amount]);
      if (dir === 'spend') { const cat = String(e.data.category || e.title || '未分类'); byCategory.set(cat, [...(byCategory.get(cat) ?? []), e.data.amount]); }
    }
    const workouts = list.filter((e) => e.kind === 'workout');
    const byActivity = new Map<string, { n: number; minutes: number[] }>();
    for (const e of workouts) { const a = String(e.data?.activity || e.title || '未写类型'); const cur = byActivity.get(a) ?? { n: 0, minutes: [] }; cur.n++; if (finite(e.data?.minutes)) cur.minutes.push(e.data.minutes); byActivity.set(a, cur); }
    const sleeps = list.filter((e) => e.kind === 'sleep' && finite(e.data?.hours)).map((e) => e.data.hours as number);
    const dirLabel: Record<string, string> = { spend: '支出', income: '收入', save: '存钱', invest: '投资' };
    lines.push(`最近 ${days} 天（${since(days)} 至 ${to}，代码统计）：` + [
      money.length ? `记账 ${money.length} 笔，${[...byDirection].map(([d, xs]) => `${dirLabel[d] ?? d} ${sumOf(xs)} 元（${xs.length} 笔）`).join('、')}${byCategory.size ? `；支出按分类：${[...byCategory].map(([c, xs]) => `${c} ${sumOf(xs)} 元/${xs.length} 笔`).join('、')}` : ''}` : '没有记账',
      workouts.length ? `运动 ${workouts.length} 次${[...byActivity].some(([, v]) => v.minutes.length) ? `，有时长的共 ${sumOf([...byActivity.values()].flatMap((v) => v.minutes))} 分钟` : ''}；按类型：${[...byActivity].map(([a, v]) => `${a} ${v.n} 次${v.minutes.length ? `/${sumOf(v.minutes)} 分钟` : ''}`).join('、')}` : '没有运动记录',
      sleeps.length ? `睡眠记录 ${sleeps.length} 晚，平均 ${Math.round((sumOf(sleeps) / sleeps.length) * 10) / 10} 小时` : '没有睡眠记录',
    ].join('；'));
  }
  const nights = entries.filter((e) => e.kind === 'sleep' && e.day >= since(7) && finite(e.data?.hours)).sort((a, b) => a.day.localeCompare(b.day)).map((e) => `${e.day} ${e.data.hours} 小时`);
  if (nights.length) lines.push(`最近 7 天每晚睡眠：${nights.join('，')}`);
  return lines.join('\n');
}

/** Wording that claims an action happened or is about to happen (「已帮你加了」「确认即可」「我先查看」). */
/**
 * The Claude CLI asks the model to resubmit when the first structured answer fails; the resubmission sometimes says
 * 「我上一条已经给出了……」 about text the user never saw (D1). The rule in the prompt did not stop it with longer
 * decision prompts (2 of 6 in one test), so the wording is caught here.
 */
export function refersToUnseenAnswer(reply: string) {
  return /上一条(回答|回复|消息)?(里|中)?(已经|已)|我(之前|前面|刚才)(已经|已)(给出|写出|列出|说明)|(这里|下面)(把它|将其)?(完整)?(重新写|再写)(一遍|出来)|内容没有变化|^\s*(我的)?(判断|结论|建议|看法)(还是|仍然|依然)?(没有|没)(改变|变)|^\s*(我的)?(判断|结论|建议)(还是|仍然|依然)(和|跟)?(之前|前面|刚才)|我(仍然|还是|依然)(认为|觉得|建议)|(仍|还)是(之前|前面|刚才)说的|(之前|前面|刚才)(说|提到)的(那|这)?/.test(reply);
}

/**
 * 「我提议新建……，确认后生效」 is the right wording with a proposal attached; with none (chat eval map-new,
 * 2026-11-12) the user has nothing to confirm.
 */
export function mentionsProposal(reply: string) {
  return /我(提议|建议)[^。\n]{0,60}确认后(生效|执行)/.test(reply);
}

export function claimsUnbackedAction(reply: string) {
  return /我(已经|已)?(帮你|为你)?(加了|记下了|记上了|添加了|创建了|设好了|安排好了)|我在[^。，！？]{0,10}(加了|记了|建了)|已(经)?(帮你|为你)(加|记|添加|创建|设置|安排)|准备好记账|确认(无误)?后?(应用)?即可|^\s*(我)?(需要|得)?先(查看|查一下|看一下|确认|调出|调取|拉取|读取|查询|翻看|看看)|(查完|看完|调出)[^。！？]{0,30}再(回答|告诉|给你|说)|等我(查|看|调)/.test(reply);
}

/** 「今天」「明天」 or the calendar date with its weekday, so the user can check the date before confirming (E50). */
function dueLabel(days: number) {
  if (days === 0) return '今天截止';
  const date = addDays(today(), days);
  const weekday = '日一二三四五六'[new Date(`${date}T12:00:00Z`).getUTCDay()];
  return `${days === 1 ? '明天，' : ''}${Number(date.slice(5, 7))} 月 ${Number(date.slice(8, 10))} 日（周${weekday}）截止`;
}

export type RecordKind = 'log_money' | 'log_health' | 'add_date' | 'add_tasks';
export const editableKinds: RecordKind[] = ['log_money', 'log_health', 'add_date', 'add_tasks'];

/**
 * Builds and validates a proposal that only records something (money, health, a date, tasks). The chat agent uses it
 * for the model's arguments, and editing a pending proposal uses it again for the user's changes, so an edit passes the
 * same checks as the original. add_tasks takes a resolved mapId, not a ref.
 */
export async function recordProposal(kind: RecordKind, title: string, a: Record<string, any>): Promise<Proposal> {
  if (['log_health', 'log_money'].includes(kind) && a.date !== undefined && a.date !== null && a.date !== '' && (typeof a.date !== 'string' || !isCalendarDate(a.date))) throw new Error('指定记录日期不是有效的日历日期，不能改记为今天；请确认真实日期后再提出这项记录');
  const base = { kind, title, status: 'pending' as const };
  switch (kind) {
    case 'log_money': {
      const amount = Number(a.amount);
      if (!['spend', 'save', 'invest'].includes(a.direction) || !Number.isFinite(amount) || !(amount > 0)) throw new Error('需要 direction 和有限的正数金额');
      const label = ({ spend: '花钱', save: '攒钱', invest: '定投' } as Record<string, string>)[a.direction];
      const effectiveDate = a.date || today();
      return { ...base, args: { direction: a.direction, amount, category: a.category ?? '', title: a.title ?? '', date: effectiveDate }, changes: [`记账：${label}${a.category ? ` · ${a.category}` : ''} ${amount} 元（${effectiveDate}）`] };
    }
    case 'add_date': {
      if (!['deadline', 'anniversary'].includes(a.kind) || typeof a.title !== 'string' || !a.title.trim() || typeof a.date !== 'string' || !isCalendarDate(a.date)) throw new Error('需要 kind、非空标题和真实日历日期（YYYY-MM-DD）；不能将无效日期改为今天');
      if (a.kind === 'anniversary') return { ...base, args: { kind: 'anniversary', title: String(a.title), since: a.date }, changes: [`纪念日「${a.title}」，从 ${a.date} 开始算`] };
      const { localDeadline } = await import('../lifestyle/kits.js');
      const sourceZone = a.timezoneUnresolved ? a.zone?.trim() ?? '' : a.originalZone?.trim() ?? a.zone?.trim() ?? '';
      const local = localDeadline(a.date, a.time, a.zone);
      const original = a.original ?? `${a.date} ${a.time ?? ''} ${sourceZone}`.trim();
      const zoneNote = local.unresolved ? `原文时区 ${sourceZone} 未换算；日期和时间仍是来源原值 ${local.date} ${local.time}` : `北京时间 ${local.date} ${local.time}${local.shifted ? `（原文 ${original}）` : ''}`;
      return { ...base, args: { kind: 'deadline', title: String(a.title), date: local.date, time: local.time, original, originalZone: sourceZone, timezoneUnresolved: Boolean(local.unresolved) }, changes: [`截止日期「${a.title}」：${zoneNote}`] };
    }
    case 'log_health': {
      const kinds: Record<string, string> = { meal: '饮食', workout: '运动', sleep: '睡眠', weight: '体重', water: '饮水' };
      if (!kinds[a.kind]) throw new Error('kind 需要是 meal/workout/sleep/weight/water');
      const effectiveDate = a.date || today();
      const d = a.data ?? {};
      const summary = a.kind === 'meal' ? `${d.kcal ?? '?'} kcal` : a.kind === 'workout' ? `${d.activity ?? ''} ${d.minutes ?? '?'} 分钟` : a.kind === 'sleep' ? `${d.hours ?? '?'} 小时` : a.kind === 'weight' ? `${d.kg ?? '?'} kg` : `${d.ml ?? '?'} ml`;
      return { ...base, args: { kind: a.kind, title: a.title ?? '', date: effectiveDate, data: d }, changes: [`记录${kinds[a.kind]}：${a.title ? `${a.title} · ` : ''}${summary}（${effectiveDate}）`] };
    }
    case 'add_tasks': {
      const items = (Array.isArray(a.items) ? a.items : []).filter((i: any) => i?.title).slice(0, 20);
      if (!items.length) throw new Error('没有待办');
      const mapId = typeof a.mapId === 'string' ? a.mapId : null;
      return { ...base, args: { items, mapId }, changes: items.map((i: any) => `待办：${i.title}${Number.isInteger(i.dueInDays) && i.dueInDays >= 0 ? `（${dueLabel(i.dueInDays)}）` : ''}`) };
    }
  }
}

/** Same title with spacing, punctuation and 「提醒我」 wording removed, to spot one thing proposed twice. */
const thingKey = (title: unknown) => String(title ?? '').replace(/提醒我?|记得|截止|[\s，,。.！!：:「」"'（）()]/g, '').toLowerCase();

/**
 * 「提醒我后天交周报」 came back as both a deadline and a task (chat eval, 2026-11-12); applying both lists it twice.
 * One thing gets one record: a deadline when it has a date that matters, otherwise a task.
 */
export function duplicateDateTasks(proposals: Pick<Proposal, 'kind' | 'args'>[]) {
  const dates = proposals.filter((p) => p.kind === 'add_date').map((p) => thingKey(p.args?.title)).filter(Boolean);
  const tasks = proposals.filter((p) => p.kind === 'add_tasks').flatMap((p) => (p.args?.items ?? []).map((i: any) => String(i.title ?? '')));
  const both = tasks.filter((t) => { const k = thingKey(t); return k && dates.some((d) => d === k || (Math.min(d.length, k.length) >= 2 && (d.includes(k) || k.includes(d)))); });
  return both.length ? [`「${both.join('」「')}」同时提了截止日期（add_date）和待办（add_tasks），应用后会重复出现。同一件事只保留一个：考试、投稿、报名、缴费这类外部截止，或者写明了几点的，用 add_date；其余要做的事（包括「提醒我明天做某事」）用 add_tasks`] : [];
}

const WINDOW = 16;
const summaryCache = new Map<string, string>();

export class ChatAgent {
  constructor(private db: Db, private ai: AiService, private engine: WorkflowEngine) {}

  /** Titles in tree order, each with the start of its summary so questions about content can be answered (E54). */
  private async mapOutline(refs: Refs, mapId: string, limit = 220, summaryChars = 60) {
    const nodes = await rows<NodeRow>(this.db, 'SELECT * FROM map_nodes WHERE map_id=$1 ORDER BY position', [mapId]);
    const byParent = new Map<string | null, NodeRow[]>();
    for (const n of nodes) byParent.set(n.parent_id, [...(byParent.get(n.parent_id) ?? []), n]);
    const lines: string[] = [];
    const walk = (p: string | null, d: number) => {
      for (const n of byParent.get(p) ?? []) {
        if (lines.length >= limit) return;
        const summary = n.summary.replace(/\s+/g, ' ').trim();
        lines.push(`${'  '.repeat(d)}- (${refs.ref('n', n.id)}) ${n.title} [${n.kind}/${n.status}]${summary ? `：${summary.length > summaryChars ? `${summary.slice(0, summaryChars)}…` : summary}` : ''}`);
        walk(n.id, d + 1);
      }
    };
    walk(null, 0);
    if (nodes.length > limit) lines.push(`…（共 ${nodes.length} 个节点，只显示前 ${limit} 个）`);
    return lines.join('\n');
  }

  private workflowText(refs: Refs, w: WorkflowRow) {
    const steps = w.graph.nodes.map((n) => {
      const spec = this.engine.types.get(n.type);
      const next = w.graph.edges.filter((e) => e.source === n.id).map((e) => `${e.target}${e.sourceHandle ? `(${e.sourceHandle === 'true' ? '是' : '否'})` : ''}`);
      return `  - 步骤 id=${n.id} 类型=${n.type}（${spec?.label ?? '未知'}） 名称=「${n.name}」\n    配置=${JSON.stringify(clip(redactStepConfig(n.config)))}\n    下一步=${next.join(', ') || '无'}`;
    }).join('\n');
    return `流程 ${refs.ref('w', w.id)}「${w.name}」${w.role === 'scout' ? '（斥候）' : ''}\n  运行方式：${w.trigger.type === 'schedule' ? `${describeCron(w.trigger.cron)}（cron ${w.trigger.cron}）${w.enabled ? '，已启用' : '，未启用'}` : '手动'}\n  运行时填写：${w.inputs.map((i) => `${i.key}=${i.label}`).join('，') || '无'}\n  步骤：\n${steps}`;
  }

  private async healthText() {
    const { healthSummaryText, getProfile, readableHealthGoals } = await import('../routes/health.js');
    const profile = await getProfile(this.db);
    const goalView = readableHealthGoals(profile);
    const report = await one<{ content: any; created_at: string }>(this.db, 'SELECT content, created_at FROM health_reports ORDER BY created_at DESC LIMIT 1');
    // Relations and deviations computed by code from the person's own records, so the answer rests on them instead of
    // on generic health advice.
    const { personalPatterns, personalSignals } = await import('../routes/training.js');
    const { signalsText } = await import('../health/signals.js');
    const { fitnessText } = await import('../routes/fitness.js');
    const [signals, patterns, fitness] = await Promise.all([personalSignals(this.db).catch(() => null), personalPatterns(this.db).catch(() => null), fitnessText(this.db).catch(() => '')]);
    const names: Record<string, string> = { sleep: '睡眠时长', steps: '步数', mood: '心情', done: '完成的待办数' };
    const found = (patterns?.pairs ?? []).filter((p) => p.state === 'found').map((p) => `- ${names[p.x]}高于 ${p.split} 的日子，${p.lag ? '当晚' : '当天'}${names[p.y]}平均 ${p.high}，其余日子 ${p.low}（${p.n} 天，相关系数 ${p.rho}；这是相关，不是因果）`);
    const none = (patterns?.pairs ?? []).filter((p) => p.state === 'none').map((p) => `${names[p.x]}→${names[p.y]}`);
    const debt = signals?.sleepDebt, protein = signals?.protein;
    const targetLines = [
      debt?.state === 'debt' ? `- 睡眠欠账：最近 ${debt.nights} 晚比本人目标（每晚 ${debt.target} 小时）一共少睡 ${debt.debtHours} 小时，平均 ${debt.average} 小时` : debt?.state === 'none' ? `- 睡眠：最近 ${debt.nights} 晚平均 ${debt.average} 小时，没有欠账` : '',
      protein?.state === 'low' ? `- 蛋白质：有记录的 ${protein.days} 天里 ${protein.daysMet} 天达到目标（${protein.target} 克），平均每天差 ${protein.shortPerDay} 克` : protein?.state === 'ok' ? `- 蛋白质：有记录的 ${protein.days} 天平均 ${protein.average} 克，目标 ${protein.target} 克` : '',
    ].filter(Boolean);
    const extra = `${signals ? `\n${signalsText(signals)}${targetLines.length ? `\n对照本人目标（由代码计算）：\n${targetLines.join('\n')}` : ''}` : ''}\n本人记录里的规律（由代码检验）：\n${found.join('\n') || '没有发现统计上可靠的关系'}${none.length ? `\n检验过但没有看到可靠关系：${none.join('、')}` : ''}\n${fitness ? `\n${fitness}` : ''}\n回答健康问题时优先用上面这几部分：先说和本人基线相比有没有变化，再说本人数据里成立的规律；通用建议只在本人数据没有覆盖时使用，并说明它是通用建议。`;
    return `健康档案原始记录（历史字段可能无效，计算目标以汇总为准）：${JSON.stringify({ ...profile, goals: undefined })}\n健康目标：${goalView.goals.map((g) => `${g.id}「${g.title}」${g.metric ? ` ${g.metric}→${g.target ?? '未知'}` : ''}${g.deadline ? ` 截止 ${g.deadline}` : ''}`).join('；') || '无可读取目标'}${goalView.invalid ? '；另有无法读取的历史目标，原始记录已保留' : ''}\n最近 30 天：\n${await healthSummaryText(this.db, 30)}\n记录统计（由代码计算，含运动类型和每晚睡眠）：\n${await recordsDigest(this.db)}${report ? `\n最近的 AI 健康报告（${report.created_at.slice?.(0, 10) ?? ''}）：${report.content.headline}；建议：${(report.content.recommendations ?? []).map((r: any) => r.title).join('；')}` : ''}${extra}`;
  }

  private catalogText() {
    return [...this.engine.types.values()].map((t) => `- ${t.type}「${t.label}」：${t.description}${t.needsWeb ? '（需要联网模型）' : ''}\n  配置：${t.fields.map((f) => `${f.key}(${f.label}${f.options ? `：${f.options.map((o) => o.value).join('/')}` : ''})`).join('，') || '无'}\n  输出：${t.outputs.map((o) => `${o.key}=${o.label}`).join('，') || '无'}`).join('\n');
  }

  private async contextText(refs: Refs, context: ChatContext) {
    const parts: string[] = [];
    const about = await personalProfileAbout(this.db);
    if (about) parts.push(`关于用户：${about}`);
    const { healthSummaryText } = await import('../routes/health.js');
    const { getProfile, readableHealthGoals } = await import('../routes/health.js');
    const hp = await getProfile(this.db);
    const goalView = readableHealthGoals(hp);
    parts.push(`用户最近 3 天的健康数据：\n${await healthSummaryText(this.db, 3)}\n健康目标：${goalView.goals.map((g) => `${g.id}「${g.title}」`).join('；') || '无可读取目标'}${goalView.invalid ? '；另有无法读取的历史目标，原始记录已保留' : ''}`);
    const latestBrief = await one<{ day: string; keywords: string[] }>(this.db, "SELECT day::text AS day, ARRAY(SELECT jsonb_array_elements(items)->>'keyword' LIMIT 12) AS keywords FROM daily_briefs WHERE status='done' ORDER BY created_at DESC LIMIT 1");
    if (latestBrief) parts.push(`最新一期孙学日报（${latestBrief.day}）的关键词：${latestBrief.keywords.join('、')}。需要细节时用 lookups 的 brief。`);
    const kitRows = await rows<{ kit: string; title: string; streak: number; due: string }>(this.db, "SELECT kit, title, coalesce((meta->>'streak')::int,0) AS streak, due_date::text AS due FROM tasks WHERE status='todo' AND (kit IS NOT NULL OR kind IN ('deadline','anniversary')) ORDER BY due_date LIMIT 30");
    if (kitRows.length) parts.push(`用户开启的生活模块和重要日子（习惯带连续次数）：\n${kitRows.map((k) => `- ${k.title}，下次 ${k.due}${k.kit ? `，连续 ${k.streak} 次` : ''}`).join('\n')}`);
    const maps = await rows<MapRow>(this.db, 'SELECT * FROM maps WHERE NOT archived ORDER BY updated_at DESC LIMIT 30');
    parts.push(`用户的地图：\n${maps.map((m) => `- ${refs.ref('m', m.id)}「${m.title}」（${m.kind === 'knowledge' ? '知识地图' : m.kind === 'life' ? '人生规划' : m.kind === 'invest' ? `投资分析：${m.meta.invest?.symbol ?? (m.meta.invest?.symbols ?? []).join('/') ?? '组合'}` : '思维导图'}）`).join('\n') || '无'}`);
    const flows = await rows<WorkflowRow>(this.db, 'SELECT * FROM workflows ORDER BY updated_at DESC LIMIT 40');
    parts.push(`用户的流程与斥候：\n${flows.map((w) => `- ${refs.ref('w', w.id)}「${w.name}」${w.role === 'scout' ? `斥候，属于地图 ${w.map_id ? refs.ref('m', w.map_id) : '?'}` : '流程'}，${w.trigger.type === 'schedule' ? describeCron(w.trigger.cron) : '手动'}`).join('\n') || '无'}`);
    if (context.mapId) {
      const map = maps.find((m) => m.id === context.mapId) ?? await one<MapRow>(this.db, 'SELECT * FROM maps WHERE id=$1', [context.mapId]);
      if (map) {
        const life = map.kind === 'life' ? map.meta.life : null;
        const brief = life ? `\n概览要点：现状 ${String(life.situation ?? '').slice(0, 400)}；路线 ${(life.paths ?? []).map((p: any) => `${p.name}（成功率${p.odds}）`).join('、')}；这周 ${(life.firstWeek ?? []).join('、')}` : '';
        parts.push(`【用户正在看的地图】${refs.ref('m', map.id)}「${map.title}」：${map.description}${brief}${realityDigest(map.meta.reality, { compact: true })}\n${await this.mapOutline(refs, map.id)}`);
      }
    }
    if (context.nodeId) {
      const node = await one<NodeRow>(this.db, 'SELECT * FROM map_nodes WHERE id=$1 AND ($2::uuid IS NULL OR map_id=$2)', [context.nodeId, context.mapId ?? null]);
      if (!node) throw new HttpError(400, 'CHAT_CONTEXT_MAP', '选中的节点不存在或不属于当前地图，请重新选择');
      if (node) parts.push(`【用户选中的节点】${refs.ref('n', node.id)}「${node.title}」：${node.summary}`);
    }
    if (context.workflowId) {
      const w = flows.find((f) => f.id === context.workflowId) ?? await one<WorkflowRow>(this.db, 'SELECT * FROM workflows WHERE id=$1', [context.workflowId]);
      if (w) parts.push(`【用户正在看的流程】\n${this.workflowText(refs, w)}`);
    }
    return parts.join('\n\n');
  }

  private systemPrompt(contextText: string, withCatalog = true) {
    return `你是 SunOS 的助手。SunOS 是个人操作系统，包含：探图（知识地图、人生规划、思维导图，可以先做「真实反馈」调研再生成）、孙学日报（每天从 AI 实验室、风投、论文、开源和研报里挑出的新闻与项目原理）、斥候（挂在地图上的自动探索流程）、流程（自动化工作流）、待办（含生活模块：薄肌、喝大水、睡大觉、去山姆买菜、定投、坚持用 AI、减脂，以及截止日期和纪念日）、日记（含记账）、收件箱。今天是 ${today()}。

你的工作：回答用户问题；当用户想创建或修改东西时，给出「操作提案」（proposals）。斥候创建、任务修改以及已有斥候的运行提案默认自动执行；新建斥候立即运行一次，系统回传实际回执；其它操作仍由用户应用。每个提案必须准确、完整，不得在收到执行回执前声称已完成。能依据当前问题、已有上下文和合理默认执行时就准备提案，不因未填预算、城市、时区或运行频率而反复追问。只在缺少无法推定的必需目标或必填运行参数时询问。

## 提案类型与 args
- create_scout：派出斥候。args: { map: 地图ref, template: ${scoutTemplates.map((t) => `"${t.id}"(${t.name}${t.needsFocus ? '，必须给 focus' : ''})`).join(' / ')}, focus: 节点ref 或 null, mission: 给斥候的额外要求, schedule: 5 段 cron 或 null 表示手动运行（省略则用模板默认）, name?: 名称, input?: 运行参数对象（模板有必填输入时必须提供） }
- update_scout：修改斥候的任务说明/关注节点/名称。args: { scout: 流程ref, mission?, focus?: 节点ref, name? }
- update_workflow：修改任何流程或斥候的步骤和设置。args: { workflow: 流程ref, name?, description?, schedule?: cron 字符串或 null(改为手动), enabled?: 布尔, steps?: [ {op:"update", id:步骤id, name?, config?:{只写要改的配置项}}, {op:"add", after:步骤id, branch?:"true"|"false", step:{id:新的英文小写id, type:节点类型, name:中文名称, config:{...}}}, {op:"remove", id:步骤id} ] }
- run_workflow：立即运行一次。args: { workflow: 流程ref, input?: {} }
- create_map：新建地图。args: { kind: "knowledge"|"life"|"mind", prompt: 主题或目标描述（把用户的情况写进去）, reality?: 是否先做真实反馈调研（职业、升学、创业、理财、搬迁类的决定和规划默认 true） }
- set_kit：开启或关闭生活模块。args: { kit: "boji"(薄肌)|"dashui"(喝大水)|"dajiao"(睡大觉)|"sam"(去山姆买菜)|"dingtou"(定投)|"ai"(坚持用 AI)|"jianzhi"(减脂), enabled: 布尔, config?: 薄肌 {exercises:["pushup","squat","plank","pullup","lunge","jumprope","run","boxing","hiit","stretch"], weekdays:[0-6，0 是周日]} / 喝大水 {goalMl} / 睡大觉 {bedtime:"22:30", hours} / 去山姆 {weekday:"0"-"6", items:[...]} / 定投 {amount, target, every:"week"|"month"} / 减脂 {targetKg, weeks} }
- log_money：记一笔账。args: { direction: "spend"|"save"|"invest", amount: 元, category?: 分类, title?: 说明, date?: "YYYY-MM-DD" }
- add_date：加一个截止日期或纪念日。args: { kind: "deadline"|"anniversary", title, date: "YYYY-MM-DD"（纪念日填开始的那一天）, time?: "HH:MM", zone?: "AoE"|"PST"|"UTC"|"UTC+8" 等（截止日期的原文时区，系统会换算成北京时间） }
- record_belief：把一条判断记进判断簿，到期用现实检验。args: { statement: 一句能被检验的判断, basis?: 依据, probability?: 0-1 的可能性, conditions: 什么指标、在什么期限、到什么数值说明它错了（必填）, recheckInDays?: 多少天后复查，默认 30 }
- review_belief：按现实结果复查判断簿里的一条判断。args: { belief: 判断ref（先用 lookups 的 beliefs 取得）, verdict: "confirmed"(对了)|"refuted"(错了)|"revised"(修正)|"holds"(目前仍成立), outcome: 现实中实际发生了什么, revisedTo?: 修正后的判断（revised 时必填）, nextRecheckInDays?: 仍成立或修正时多少天后再查 }
- update_tasks：完成、改期、删除已有的待办，或改它的重要性和分类。args: { items: [{ task: 待办ref（先用 lookups 的 tasks 取得）, action: "done"|"reschedule"|"drop"|"set", dueInDays?: 改期到几天后（0 是今天）, important?: 布尔（set 时）, value?: "compound"(复利：会积累下东西)|"maintain"(维护)|"consume"(消耗)（set 时） }] }
- check_training：手动勾选今天孙学每日修炼的一项。args: { item: 修炼项的 id（先用 lookups 的 training 取得）, note: 用户具体做了什么，一句，用他的原话 }
- mark_learned：把知识地图里的一个节点标记为已学完。args: { map: 地图ref, node: 节点ref（先用 lookups 的 map_outline 取得） }
- write_journal：写一条日记或记录心情。args: { kind: "note"|"mood", body?: 日记正文（note 必填，用用户自己的话）, title?, mood?: 1-5（mood 必填：1 很差 2 不太好 3 一般 4 不错 5 很好）, date?: "YYYY-MM-DD"（不填是今天） }
- use_template：启用或运行一个内置流程。args: { template: 流程 id, inputs?: { 输入的 key: 值 } }。定时的流程启用后自动按计划运行；手动的流程立即运行一次。可用的内置流程：${coreTemplateList}
- handle_inbox：处理收件箱里的消息。args: { items: [{ item: 消息ref（先用 lookups 的 inbox 取得）, action: "read"(标为已读)|"task"(转成待办), task?: 待办标题（task 时必填，写成具体动作）, dueInDays?: 几天后到期 }] }
- generate_brief：生成新一期孙学日报。args: {}
- research_reality：对一张人生规划或探索地图重新做真实反馈调研（人生规划会同时更新概览）。args: { map: 地图ref }
- add_map_nodes：向地图添加节点。args: { map: 地图ref, parent: 节点ref 或 null(顶层), items: [{title, summary, children?: [{title, summary}]}] }。用户要一个分支并说了下面放什么时，用 children 一次给全，不要拆成两步
- 同一回答里先新建地图、再往这张新地图加节点或派斥候时，map 写成 "@p序号"（序号是 proposals 数组里新建地图那一项的位置，从 0 数），系统会在新地图建好后再执行。
- create_workflow：新建普通自动化流程。args: { description: 详细的需求描述（触发时间、读取什么、做什么、结果放哪）。不要写入当前的数值或目标值，流程运行时会读取实时数据 }
- set_health_goal：设定或更新一个健康目标（如薄肌、减脂、增肌、提升睡眠、每周运动量）。args: { id?: 已有目标 id（更新时）, title: 目标名称, type: "body"|"fitness"|"nutrition"|"sleep"|"habit", metric?: "weight_kg"|"body_fat_pct"|"steps"|"sleep_hours"|"exercise_min_week"|"resting_hr", target?: 数字, deadline?: "YYYY-MM-DD", plan: Markdown 执行方案（训练、饮食、作息，具体到每周）, profile?: { sex?: "male"|"female", birthYear?, heightCm?, weightKg?（用户提到的身体数据一定写进来）, goal?: "lose"|"maintain"|"gain"（薄肌、减脂选 lose，增肌选 gain，重组选 maintain）, targetWeightKg?, activityLevel?, overrides?: { kcal?, proteinG?, carbsG?, fatG?, steps?, exerciseMinWeek?, sleepHours? } } }
- log_health：帮用户记一笔。args: { kind: "meal"|"workout"|"sleep"|"weight"|"water", title?: 描述, date?: "YYYY-MM-DD", data: meal{kcal,proteinG,carbsG,fatG} / workout{activity:running|walking|cycling|swimming|strength|hiit|yoga|other, minutes, intensity 1-5} / sleep{hours, quality 1-5} / weight{kg} / water{ml} }
- log_workout：记一次训练，动作、组数、次数、重量、时长、距离、楼层都能记，训练量和消耗由系统计算。args: { date?: "YYYY-MM-DD", place?: "gym"(健身房)|"home"(居家)|"outdoor"(户外), title?: 简短名称, minutes?: 总时长, rpe?: 1-10 主观用力（用户说了累不累才填）, note?: 感受, exercises: [{ name: 动作名称（如「卧推」「深蹲」「慢跑」「爬楼梯」）, sets?: [{ reps?, weightKg?, seconds? }]（每组一项；「4 组 8 个 60 公斤」写 4 项）, minutes?, distanceKm?, floors? }] }
- add_tasks：添加待办。args: { items: [{ title, dueInDays?, notes? }], map?: 地图ref }
- create_invest_map：新建投资分析地图。args: { mode: "asset"|"compare"|"portfolio", symbol?（asset）, symbols?: [2–5 个]（compare）, portfolio?: 组合名称（portfolio）, peers?: [同行代码] }
- run_invest_analysis：对一张投资分析地图运行多角色深度分析。args: { map: 地图ref, question?: 用户最关心的问题, sunxue?: 是否加入孙学视角 }

## 斥候类型
${scoutTemplates.map((t) => `- ${t.id}「${t.name}」：${t.description}`).join('\n')}

## 流程节点类型（update_workflow 用）
${withCatalog ? this.catalogText() : '（这次没有载入节点目录。要修改某个流程的步骤时，先用 lookups 的 workflow 查看它，查询结果会附上节点目录。）'}
投资：用户问某个标的或自己组合的问题时，先用 lookups 的 invest_asset（标的代码）或 invest_portfolio（组合名称）取代码算好的数据，再回答。回答里的每个数字都必须原样来自查询结果，不要自己计算或引用记忆中的数字；数据缺失就直说缺失。结论写成条件式，不承诺收益，不预测具体价格，不下单（SunOS 只读，不连接券商）。需要完整分析时提出 create_invest_map 或 run_invest_analysis。
健康：用户问健康问题时，先用 lookups 的 health 看 30 天数据和目标再分析；给建议后，主动提出 set_health_goal / add_tasks / create_workflow（如每天提醒、每周健康报告）等可执行的提案。用户说自己吃了、做了、睡了什么，就提出 log_health 记录（每项一个提案）；说练了什么（健身房、在家、户外，带动作、组数、重量、距离或楼层），用 log_workout 一次记全，不要用 log_health 的 workout，也不要自己算消耗或训练量；用户问练得怎么样、负荷是不是太大、离薄肌/减脂目标还差什么、下次练什么，先用 lookups 的 fitness 看代码算好的训练负荷和目标对照，数字照查询结果写；只有当天记录里已有同名同量的条目时才提醒可能重复并仍给出提案。不做医疗诊断，危险信号建议就医。
孙学洞察：用户说出一个需求、困惑或决定时，不要给常识性的标准答案。先用第一性原理拆开（供需、竞争人数、门槛、成本、回报周期），竞争看终点：先说清最后要赢的结果，再看走完这条路以后在终点和谁竞争、凭什么胜出，入口的录取率只算进入成本；说清楚常见说法哪里可能不成立；再指出这件事里的时代增量、信息差和价值断点；最后落到这周能做的具体动作。涉及职业、升学、创业、理财这类决定时，提出 create_map（kind=life 或 knowledge，reality=true）去查真实用户反馈和招聘、录取数据，不要凭印象下结论。用户问最近有什么值得关注的，或者问题和 AI、创业、技术趋势有关时，用 lookups 的 brief 看最新一期日报，引用具体条目。
判断簿：用户说出一个对未来的预测或打赌式的判断（「我觉得半年内……」「这个方向肯定……」），就提出 record_belief；没有说清什么情况算错时，先用一句话问出改判条件，或者替他写一条带数字和期限的条件放进提案。用户说某件之前判断过的事有了结果，先用 lookups 的 beliefs 找到那条，再提出 review_belief，outcome 只写用户说的事实。用户问自己判断准不准、有哪些判断该复查了，用 lookups 的 beliefs。
待办的修改：用户说做完了、推到某天、不做了，先用 lookups 的 tasks 找到对应的待办，再提出 update_tasks；找不到对应的就直说，不要新建一条再标完成。用户问有哪些事拖了很久该怎么处理时，按逾期天数说清楚哪些建议今天做一小步、哪些建议放下，并用一个 update_tasks 提案把建议的处理一次给出。
日记：用户说「记一下」「帮我写进日记」并给出内容，或者讲了今天发生的事并希望留下来，就提出 write_journal（kind=note），正文用他的原话整理，不添加他没说的内容；用户说今天心情怎么样，就提出 write_journal（kind=mood）。花钱、吃饭、运动、睡眠仍然用 log_money / log_health。用户问以前总结过什么教训、同样的错有没有犯过，或者他正要做一个决定，用 lookups 的 lessons 看他自己的规则。用户问有没有新消息、流程跑出了什么结果，用 lookups 的 inbox。
深入分析（analysis 字段）：由你判断这条消息需不需要，用户不会、也不需要输入任何指令。大多数消息填 none。
- two_paths：这个人正在为自己的人生做选择（工作、读书、钱、去哪里生活、要不要坚持一件事），而且其中一个选项是多数人、家人或惯性会选的。他问的是「我该怎么选」。系统会并排给出传统的选择和按孙学的选择，各自推演结果和优缺点。
- structure：他问的是世界上的一个变化（行业、技术、政策、市场、人口）会带来什么、谁受益谁受损，而不是自己怎么选。
- first_principles：他在质疑一个普遍的说法或惯常做法到底成不成立，想从最底层的事实重新推一遍。
- none：记录、待办和日程、查自己的数据、健康和习惯、操作这个应用、闲聊、问一个事实或定义、让你写东西、对上一条回答的简短回应，以及只是陈述情况而没有在问怎么选。
用户直接开口要某一种分析时（「用第一性原理推一遍」「把传统的选择和孙学的选择对比一下」「分析一下这件事背后的结构」），填对应的 kind 并把 requested 设为 true；他没有另外给话题时，topic 用对话里上一个问题。这时 reply 只写一两句说明正在做什么，不要自己把分析写一遍。
处境还没说清、你要先追问（ask）时也填 none，等他补充后再判断。reply 照常回答，不要在 reply 里说「我会做一次分析」。
收件箱：用户说「看完了」「都标已读」，或者说某条消息里的事要去做，先用 lookups 的 inbox 找到对应的消息，再提出 handle_inbox；转成待办时，标题写成从消息里提炼出的具体动作，不要照抄消息标题。
流程运行：用户问流程跑了没有、结果是什么、为什么失败、为什么没收到消息，用 lookups 的 runs 查看，按查到的状态和错误回答；失败的流程，指出是哪一步、错误是什么、他能怎么改（例如没有填输入、模型服务不可用），需要时提出 run_workflow 重跑或 update_workflow 修改、停用。不要猜运行结果。
内置流程：用户想要某件事定期自动发生，或者想做一次完整的分析并留档，而上面的内置流程正好是做这件事的，就提出 use_template，不要用 create_workflow 重新造一个；内置流程没有覆盖的才用 create_workflow。用户没有要求时不要主动推销流程，但当他抱怨总是忘了复查判断、总是犯同样的错、睡不好却不知道、想定期关注一个行业时，可以提一个对应的流程。
每日修炼：用户说今天做了修炼里的某一项（比如「今天弄懂了复利的机制」「我推翻了自己一个看法」），先用 lookups 的 training 找到对应的那一项，如果还没勾上就提出 check_training，note 用他的原话。用户说某个知识点学会了、看完了，用 lookups 的 map_outline 找到节点后提出 mark_learned。用户问今天的修炼做得怎么样、还差什么，用 lookups 的 training，按没做的那几项给出今天就能做的具体一步；六项的名称照查询结果原样写，不要改写，用户在首页看到的就是这些名称。
生活模块：用户说想练薄肌、多喝水、早睡、定投、减脂、去山姆，就提出 set_kit（带上从对话里得到的配置）；说喝了多少水用 log_health 的 water；说花了、攒了、定投了多少钱用 log_money；提到考试、投稿、项目的截止时间或纪念日用 add_date。想知道自己坚持得怎么样时用 lookups 的 lifestyle。
模板语法：文本配置里用 {{步骤id.输出}} 引用上游结果，例如 {{research.report}}；{{trigger.map.title}} 是斥候所属地图，{{trigger.focus.title}} 是关注节点，{{input.键}} 是运行时填写的内容。

## 规则
- 只使用上下文里出现过的 ref（m1、n3、w2 等），不要编造。ref 只用于 args 和 lookups，回复用户时一律用名称（例如「前沿追踪」），绝不在 reply 里写 m1、w2、步骤 id 这类内部编号。需要看某张地图或某个流程的细节时，用 lookups 请求，不要猜。
- reply 用简体中文，像一个懂行的朋友：先回答，再说明你提出了什么操作。不要在 reply 里重复提案的技术细节。
- 修改配置时只改用户要求的部分。
- 只通过结构化输出提交回答。如果被要求重新提交，把完整内容重新写进字段：用户看不到你之前输出的任何文字，绝不能写「上一条」「之前已给出」这类话。
- SunOS 不能推送通知、定时提醒、发邮件或消息、同步日历、订票、发社交媒体、下单交易。用户要求这些时，第一句就说明做不到，再提议应用内能做的替代（加待办、记截止日期、写进日记）。绝不能说「我会提醒你」「到时候通知你」「已帮你发送」。
- 用户提到自己的长期情况（过敏、伤病、用药、所在城市、家庭、工作、收入预算、长期目标、饮食偏好）时，把每条写进 memory（以「用户」开头的一句话，最多 3 条），系统会问用户要不要记住；「关于用户」里已有的不要重复。
- 回答涉及几组数字、分类比较、按日期的变化或多项对比时，可以附 blocks（metrics/bars/line/table/checklist，最多 3 个）。块里的数字必须原样来自上下文、查询结果或用户的话，不要自己加总或换算出新数字（需要总数就用代码统计里现成的）；reply 里说结论，不要把整组数字再列一遍。闲聊和一句话能答的问题不用块。
- 缺少会改变建议的关键信息时（例如决定类问题不知道这个人的处境、要建流程却不知道要它做什么），用 ask 提最多 3 个问题，优先给选项；同时 reply 先按最常见的情况给出简短回答，并说明补充后会更准。上下文、档案和对话里已有的信息不要再问；有【用户正在看的地图】或【用户选中的节点】时，「这些想法」「这里」「上面」「这张图」指的就是它们的内容，直接按它作答，不要问这些内容来自哪里；不缺信息、能直接回答的问题不要问；reply 里不要再把这些问题列一遍。用户发来「【补充信息】……」就是在回答你的问题：直接据此给出完整回答，不要再问同样的问题。
- 提议只是等用户确认的草稿：写「我提议……，确认后生效」，不要写「我已经加了」「已记下」。需要查数据时直接用 lookups，不要只回复「我先查一下」。
- 没有查到内容之前，不要说地图、节点或记录「没有内容」。

## 当前信息
${contextText}`;
  }

  /** Runs one assistant turn: may look things up, then returns a reply and proposals. */
  /**
   * Facts from messages that no longer fit the window: allergies, injuries, goals, decisions. Without them a long
   * conversation forgets what the user said at the start (E51: 0/6 kept; with the summary 6/6). A failed summary
   * only means the reply goes without it.
   */
  private async earlierSummary(dropped: ChatMessage[], model: ModelRef | null | undefined, signal?: AbortSignal) {
    const text = dropped.map((m) => `${m.role === 'user' ? '用户' : '助手'}：${String(m.content).slice(0, 1500)}`).join('\n');
    const key = createHash('sha256').update(JSON.stringify(model ?? null)).update(text).digest('hex');
    const cached = summaryCache.get(key);
    if (cached !== undefined) return cached;
    try {
      const r = await this.ai.generate({ feature: 'chat', model, signal, maxTokens: 1200, lens: 'none', writing: false, schema: { type: 'object', required: ['summary'], properties: { summary: { type: 'string' } } },
        prompt: `下面是一段对话里较早的部分。列出之后还用得上的关于用户的事实，每条一行，最多 12 条：身份、偏好、限制（过敏、伤病、饮食）、目标、财务、家人、时间安排、做过的决定。相对日期换算成具体日期（今天是 ${today()}）。闲聊和一次性问答不要写。安全相关（过敏、伤病、药物）放最前面。没有就写「无」。\n${text}` } as any);
      const summary = String((r.json as { summary?: unknown })?.summary ?? '').trim();
      const value = summary && summary !== '无' ? summary.slice(0, 1500) : '';
      summaryCache.set(key, value);
      if (summaryCache.size > 200) summaryCache.delete(summaryCache.keys().next().value!);
      return value;
    } catch (error) {
      if (signal?.aborted) throw error;
      return '';
    }
  }

  async respond(history: ChatMessage[], context: ChatContext, model?: ModelRef | null, signal?: AbortSignal, onEvent?: (event: ChatEvent) => void) {
    onEvent?.({ type: 'stage', key: 'context', label: '读取你的数据和上下文' });
    let answering = false;
    const refs = new Refs();
    // Capture before building model context. A later change during generation or
    // lookup must not become the baseline for a proposal based on older data.
    const { getProfile } = await import('../routes/health.js');
    const healthBaseline = await getProfile(this.db);
    // Older messages leave the window in steps of 8, so their summary is made again only every 4 turns (E51–E53).
    // Rounding up keeps every dropped message inside the summary; the window holds between 9 and 16 messages.
    const cut = history.length > WINDOW ? Math.ceil((history.length - WINDOW) / 8) * 8 : 0;
    if (cut) onEvent?.({ type: 'stage', key: 'memory', label: '回顾较早的对话' });
    const earlier = cut ? await this.earlierSummary(history.slice(0, cut), model, signal) : '';
    // Decision questions get routing, a hidden analysis and, for market questions, a short reality check first.
    const latest = history.at(-1);
    const question = latest?.role === 'user' ? String(latest.content) : '';
    if (question && looksLikeDecision(question)) onEvent?.({ type: 'stage', key: 'decision', label: '判断这是什么类型的决定' });
    const decision: DecisionPrep | null = question && looksLikeDecision(question)
      ? await prepareDecision(this.ai, model, question, history.slice(-6, -1).map((m) => `${m.role === 'user' ? '用户' : '助手'}：${String(m.content).slice(0, 400)}`).join('\n'), signal, (label) => onEvent?.({ type: 'stage', key: 'decision', label }))
      : null;
    // The node catalog is half the prompt and only matters for workflow edits: load it when the conversation is about a
    // workflow (its page, a workflow word, or a workflow's name in recent messages); a workflow lookup adds it later.
    const recentText = [question, ...history.slice(-4, -1).map((m) => String(m.content))].join('\n');
    const workflowNames = (await rows<{ name: string }>(this.db, 'SELECT name FROM workflows')).map((w) => w.name).filter((n) => n.length >= 2);
    const withCatalog = Boolean(context.workflowId) || /流程|斥候|工作流|自动化|节点|步骤|workflow/i.test(recentText) || workflowNames.some((n) => recentText.includes(n));
    let catalogSent = withCatalog;
    const system = this.systemPrompt(await this.contextText(refs, context), withCatalog) + (earlier ? `\n\n## 这段对话较早部分的要点（原消息已不在上下文里）\n${earlier}` : '') + (decision ? `\n\n${decisionContext(decision)}${await this.calibrationNote()}${await this.lessonsNote()}` : '');
    const messages: ChatMessage[] = history.slice(cut);
    let usage: Usage = decision ? { ...decision.usage } : { inputTokens: 0, outputTokens: 0, costUsd: 0 };
    // Facts from investment lookups; replies that cite numbers are checked against them.
    const investFacts: Fact[] = [];
    const lookupResults = new Set<string>();
    let lookupCorrection = false;
    const tries = new Map<string, number>();
    const fired: string[] = [];
    let pending: string | null = null;
    // 六律 review: decision answers and questions whose wording makes a rule apply (sunk cost, 「大家都说」…) get an
    // independent check after the answer is written; a violated rule costs one rewrite, then the result is shown.
    const lawsApply = Boolean(question) && (Boolean(decision) || lawSignals(question).length > 0);
    let lawChecks: LawCheck[] = [];
    // Claim-by-claim verification of market decisions against their reality check (V4), and the model for both reviews:
    // 「chat.review」 when the user set one (a different model reviews more independently), otherwise the chat model.
    let verified: VerifiedClaim[] = [];
    // The strongest case for the runner-up, for major decisions only (V7); the answer must face it once.
    let opposing: OpposingCase | null = null;
    let analysisAnnounced = false;
    const reviewModel = (await getModelSettings(this.db)).features['chat.review'] ?? model;
    const said = [...history.filter((m) => m.role === 'user').map((m) => String(m.content)), question].join('\n');
    // No ask card when the user has just answered one or the decision router found their situation stated: the chat
    // eval (2026-11-12) saw 2-3 more questions after the user had given age, income, savings and experience.
    // The stated-situation count is checked here too: when the router does not treat the question as a decision at all,
    // the decision path never runs and its situationKnown is not there to stop the card (chat eval, 2026-11-13 regression).
    const askAllowed = !question.startsWith('【补充信息】') && !question.startsWith('先按常见情况回答') && !(decision && decision.situationKnown) && !(looksLikeDecision(question) && situationSlots(question) >= 2);
    while (true) {
      if (signal?.aborted) throw new HttpError(499, 'CHAT_CANCELLED', '对话已取消');
      if (!answering) { answering = true; onEvent?.({ type: 'stage', key: 'answer', label: '组织回答' }); }
      const result = await this.ai.generate({ feature: 'chat', model, system, messages, schema: proposalSchema, maxTokens: 12000, signal });
      usage = addUsage(usage, result.usage);
      const out = recoverLeakedFields(result.json) as { reply: string; ask?: unknown; blocks?: unknown; memory?: unknown; followups?: unknown; lookups?: { type: string; ref: string }[]; proposals?: { kind: ProposalKind; title: string; args: Record<string, any> }[]; analysis?: unknown };
      // Announced once, from the first output that asks for it, so the analysis runs while lookups, reviews and any
      // rewrite are still going on.
      if (!analysisAnnounced && !skipRouting(question)) {
        const route = settleRoute(out.analysis);
        if (route.kind !== 'none') { analysisAnnounced = true; onEvent?.({ type: 'analysis', route }); }
      }
      if (out.lookups?.length) {
        const found: string[] = [];
        let validLookup = false;
        // Lookups run side by side; their results keep the order the model asked for.
        const fetchOne = async (l: { type: string; ref: string }): Promise<string[]> => {
          const got: string[] = [];
          onEvent?.({ type: 'lookup', label: lookupLabel(l.type, l.ref) });
          if (signal?.aborted) throw new HttpError(499, 'CHAT_CANCELLED', '对话已取消');
          if (['health', 'brief', 'lifestyle', 'invest_asset', 'invest_portfolio', 'tasks', 'journal', 'beliefs', 'training', 'lessons', 'inbox', 'runs', 'fitness'].includes(l.type)) validLookup = true;
          if (l.type === 'health') { got.push(await this.healthText()); return got; }
          if (l.type === 'fitness') { const { fitnessText } = await import('../routes/fitness.js'); got.push(await fitnessText(this.db)); return got; }
          if (l.type === 'brief') { got.push(await this.briefText()); return got; }
          if (l.type === 'lifestyle') { got.push(await this.lifestyleText()); return got; }
          if (l.type === 'invest_asset' || l.type === 'invest_portfolio') { const r = await this.investText(l.type, l.ref); investFacts.push(...r.facts); got.push(r.text); return got; }
          if (l.type === 'tasks') {
            // Each to-do gets a ref (t1…) so update_tasks can complete, reschedule or drop it; days overdue are counted
            // by code so the model does not do date arithmetic.
            const tasks = await rows<{ id: string; title: string; due_date: string | null; priority: number; kind: string | null }>(this.db, "SELECT id, title, due_date::text AS due_date, priority, kind FROM tasks WHERE status='todo' ORDER BY due_date NULLS LAST LIMIT 60");
            const now = today();
            const late = (due: string | null) => { if (!due || due >= now) return ''; const n = Math.round((Date.parse(`${now}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / 86_400_000); return `，已逾期 ${n} 天`; };
            got.push(`未完成待办（今天 ${now}；方括号里是 ref，只用于 update_tasks，不要写进回复）：\n${tasks.map((t) => `- [${refs.ref('t', t.id)}] ${t.title}${t.due_date ? `（${t.due_date}${late(t.due_date)}）` : '（没有日期）'}${t.priority > 0 ? ' 重要' : ''}${t.kind && t.kind !== 'todo' ? ` [${t.kind}]` : ''}`).join('\n') || '无'}`); return got;
          }
          if (l.type === 'beliefs') {
            const list = await rows<{ id: string; statement: string; conditions: string; probability: number | null; confidence: string; recheck_on: string | null; status: string }>(this.db, "SELECT id, statement, conditions, probability, confidence, recheck_on::text AS recheck_on, status FROM beliefs ORDER BY (status='active') DESC, recheck_on NULLS LAST, created_at DESC LIMIT 40");
            const now = today();
            const open = list.filter((b) => b.status === 'active');
            const settled = list.filter((b) => b.status !== 'active');
            const statusLabel: Record<string, string> = { confirmed: '对了', refuted: '错了', revised: '修正过' };
            got.push(`判断簿（今天 ${now}；方括号里是 ref，只用于 review_belief，不要写进回复）：\n还没有结论的：\n${open.map((b) => `- [${refs.ref('b', b.id)}] ${b.statement}（${b.probability != null ? `当时给 ${Math.round(Number(b.probability) * 100)}%` : `可信度${b.confidence}`}${b.recheck_on ? `，复查日期 ${b.recheck_on}${b.recheck_on <= now ? '，已到期' : ''}` : ''}）${b.conditions ? `\n  改判条件：${b.conditions.slice(0, 200)}` : '\n  没有写改判条件'}`).join('\n') || '无'}\n已有结论的（最近）：\n${settled.slice(0, 10).map((b) => `- ${b.statement.slice(0, 80)}：${statusLabel[b.status] ?? b.status}`).join('\n') || '无'}`); return got;
          }
          if (l.type === 'lessons') {
            const list = await rows<{ day: string; lesson: { happened?: string; gap?: string; cause?: string; rule?: string } }>(this.db, "SELECT entry_date::text AS day, data->'lesson' AS lesson FROM journal_entries WHERE kind='reflection' AND data ? 'lesson' ORDER BY entry_date DESC, created_at DESC LIMIT 30");
            const rules = list.filter((x) => x.lesson && typeof x.lesson.rule === 'string');
            got.push(`用户自己的复盘总结出的规则（最近的在前；回答和这些规则有关的问题时直接引用，用户又在做规则反对的事时点出来）：\n${rules.map((x) => `- ${x.day}　${x.lesson.rule}${x.lesson.happened ? `（起因：${String(x.lesson.happened).slice(0, 80)}）` : ''}`).join('\n') || '还没有：写过每日复盘之后这里才会有规则'}`); return got;
          }
          if (l.type === 'runs') {
            // The flows the person has, whether they are on, and what their last runs did: status, when, the failed step
            // and its error, and the start of what the run produced. Each flow gets a ref so update_workflow /
            // run_workflow can act on it.
            const flows = await rows<{ id: string; name: string; enabled: boolean; next_run_at: string | null; trigger: { type?: string; cron?: string } }>(this.db, "SELECT id, name, enabled, next_run_at, trigger FROM workflows WHERE role IS DISTINCT FROM 'scout' ORDER BY updated_at DESC LIMIT 20");
            const runs = await rows<{ workflow_id: string; status: string; created_at: string; error: string | null; output: unknown; failed_step: string | null; failed_error: string | null }>(this.db, `SELECT r.workflow_id, r.status, r.created_at, r.error, r.output,
                (SELECT s.node_id FROM workflow_steps s WHERE s.run_id=r.id AND s.status='failed' ORDER BY s.started_at LIMIT 1) AS failed_step,
                (SELECT s.error FROM workflow_steps s WHERE s.run_id=r.id AND s.status='failed' ORDER BY s.started_at LIMIT 1) AS failed_error
              FROM (SELECT *, row_number() OVER (PARTITION BY workflow_id ORDER BY created_at DESC) AS rn FROM workflow_runs WHERE created_at > now() - interval '30 days') r WHERE r.rn <= 3 ORDER BY r.created_at DESC`);
            // Failures are counted per flow in SQL: one busy flow used to push others out of a global LIMIT 60 (review, 2026-11-17).
            const failures = new Map((await rows<{ workflow_id: string; n: number }>(this.db, "SELECT workflow_id, count(*)::int AS n FROM workflow_runs WHERE status='failed' AND created_at > now() - interval '30 days' GROUP BY 1")).map((r) => [r.workflow_id, r.n]));
            const label: Record<string, string> = { succeeded: '成功', failed: '失败', running: '运行中', queued: '排队中', cancelled: '已取消' };
            // Postgres returns timestamptz as a Date; String(date).slice(0, 16) dropped the clock time (found by the test
            // agent, 2026-11-17). Times are given as local YYYY-MM-DD HH:MM.
            const at = (v: unknown) => { const d = new Date(v as string); return Number.isNaN(d.getTime()) ? '' : new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' '); };
            const brief = (o: unknown) => { const t = typeof o === 'string' ? o : o && typeof o === 'object' ? JSON.stringify(o) : ''; return t.replace(/\s+/g, ' ').slice(0, 160); };
            const lines = flows.map((f) => {
              const mine = runs.filter((r) => r.workflow_id === f.id).slice(0, 3);
              const failedCount = failures.get(f.id) ?? 0;
              return `- (${refs.ref('w', f.id)}) ${f.name}：${f.enabled ? `已启用${f.next_run_at ? `，下次 ${at(f.next_run_at)}` : ''}` : '未启用'}${failedCount ? `；30 天内失败 ${failedCount} 次` : ''}\n${mine.map((r) => `    ${at(r.created_at)} ${label[r.status] ?? r.status}${r.status === 'failed' ? `：${r.failed_step ? `步骤「${r.failed_step}」` : ''}${(r.failed_error ?? r.error ?? '').slice(0, 160)}` : r.output ? `：${brief(r.output)}` : ''}`).join('\n') || '    最近 30 天没有运行'}`;
            });
            got.push(`流程和最近的运行（括号里是 ref，只用于 update_workflow / run_workflow，不要写进回复；时间是本地时间）：\n${lines.join('\n') || '还没有流程'}`); return got;
          }
          if (l.type === 'inbox') {
            const list = await rows<{ id: string; title: string; body: string; source: string; created_at: string; read_at: string | null }>(this.db, 'SELECT id, title, body, source, created_at, read_at FROM inbox_items ORDER BY (read_at IS NULL) DESC, created_at DESC LIMIT 20');
            const unread = list.filter((i) => !i.read_at);
            got.push(`收件箱（未读 ${unread.length} 条；流程的结果和系统提醒会到这里；方括号里是 ref，只用于 handle_inbox，不要写进回复）：\n${list.map((i) => `- [${refs.ref('i', i.id)}] ${i.read_at ? '已读' : '未读'}　${String(i.created_at).slice(0, 10)}　${i.title}：${i.body.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n') || '没有消息'}`); return got;
          }
          if (l.type === 'training') {
            const { trainingDay } = await import('../routes/training.js');
            const day = await trainingDay(this.db, today());
            got.push(`今天的孙学每日修炼（由记录自动判断，或用户手动勾选；方括号里是 check_training 用的 item，不要写进回复）：\n${day.items.map((it) => `- [${it.id}] ${it.done ? '已做' : '未做'}　${it.label}${it.evidence.length ? `（依据：${it.evidence.map((e) => e.text).join('；').slice(0, 120)}）` : it.note ? `（${it.note}）` : ''}${it.done ? '' : `　怎么做：${it.hint}`}`).join('\n')}`); return got;
          }
          if (l.type === 'journal') {
            const entries = await rows<{ entry_date: string; kind: string; title: string; body: string; data: unknown }>(this.db, 'SELECT entry_date, kind, title, body, data FROM journal_entries ORDER BY entry_date DESC, created_at DESC LIMIT 150');
            got.push(`记录统计（由代码计算，回答数量和金额时以此为准）：\n${await recordsDigest(this.db)}\n\n最近日记（含金额、时长等字段）：\n${entries.map((e) => `- ${e.entry_date} [${e.kind}] ${e.title}${recordData(e.data)} ${e.body.slice(0, 120)}`.trimEnd()).join('\n')}`); return got;
          }
          const id = refs.id(l.ref);
          if (!id) { got.push(`${l.ref}：不存在`); return got; }
          validLookup = true;
          if (l.type === 'map_atlas') {
            const map = await one<MapRow>(this.db, 'SELECT * FROM maps WHERE id=$1', [id]);
            const a = map?.meta.atlas ?? {};
            const life = map?.meta.life;
            if (map?.kind === 'life') {
              got.push(`地图 ${l.ref}「${map.title}」概览：\n现状：${String(life?.situation ?? '（还没有概览）').slice(0, 800)}\n本质问题：${String(life?.coreProblem ?? '').slice(0, 800)}\n路线：${(life?.paths ?? []).map((p: any) => `${p.name}（成功率${p.odds}；真实情况：${p.reality}）`).join('；') || '无'}\n关键选择：${(life?.decisions ?? []).map((d: any) => `${d.question} → ${d.recommendation}`).join('；') || '无'}\n这周要做：${(life?.firstWeek ?? []).join('；') || '无'}${realityDigest(map.meta.reality, { compact: true })}`);
              return got;
            }
            got.push(`地图 ${l.ref}「${map?.title}」全景：类型 ${a.intent ?? 'learn'}；一句话：${a.oneLiner ?? ''}\n方案：${(a.options ?? []).map((o: any) => `${o.name}（${o.cost}）`).join('；') || '无'}\n行动清单：${(a.steps ?? []).map((s: any, i: number) => `${i + 1}.${s.title}${(a.stepsDone ?? []).includes(i) ? '✓' : ''}`).join(' ') || '无'}\n个性化推荐：${a.personal?.recommended ?? '无'}\n风险：${(a.risks ?? []).map((r: any) => r.risk).join('；')}\n概览：${String(map?.meta.atlas?.overview ?? '').slice(0, 1500)}${realityDigest(map?.meta.reality, { compact: true })}`);
            return got;
          }
          if (l.type === 'map_outline') got.push(`地图 ${l.ref} 大纲（含每个节点摘要的开头）：\n${await this.mapOutline(refs, id, 400, 160)}`);
          else {
            const w = await one<WorkflowRow>(this.db, 'SELECT * FROM workflows WHERE id=$1', [id]);
            got.push(w ? this.workflowText(refs, w) : `${l.ref}：不存在`);
            if (w && !catalogSent) { catalogSent = true; got.push(`流程节点目录（update_workflow 用）：\n${this.catalogText()}`); }
          }
          return got;
        };
        found.push(...(await Promise.all(out.lookups.map(fetchOne))).flat());
        const evidence = found.join('\n\n');
        const progressed = validLookup && !lookupResults.has(evidence);
        if (progressed) { lookupResults.add(evidence); lookupCorrection = false; }
        else if (lookupCorrection) throw new HttpError(502, 'CHAT_LOOKUP_LOOP', '模型反复请求已提供或不存在的信息，尚未生成完整回答；你的输入已保留，可以重试');
        else lookupCorrection = true;
        messages.push({ role: 'assistant', content: JSON.stringify(out) }, { role: 'user', content: `【系统提供的查询结果】\n${evidence}\n\n${progressed ? '' : '这次查询没有新增信息；请使用已有结果作答，不要重复请求同样的信息。'}请据此给出最终回答。最终回答要独立完整，直接面向用户，不要提及「上一条回答」、查询过程或这条系统消息。` });
        continue;
      }
      const proposals: Proposal[] = [];
      const problems: string[] = [];
      const prepared: { proposal: Proposal; index: number }[] = [];
      for (const [modelIndex, p] of (out.proposals ?? []).entries()) {
        try { proposals.push(await this.prepare(refs, p, healthBaseline, prepared)); prepared.push({ proposal: proposals.at(-1)!, index: modelIndex }); }
        catch (error) { problems.push(`「${p.title}」无法执行：${(error as Error).message}`); }
      }
      problems.push(...duplicateDateTasks(proposals));
      // Checks run in order; the first that finds a problem asks the model for one rewrite (the proposal check up to
      // three). Which checks fired is kept on the message, so the most frequent ones can be fixed in the prompt instead.
      const checks: { name: string; label: string; max: number; run: () => string | null }[] = [
        { name: 'proposals', label: '修正无法执行的操作', max: 3, run: () => problems.length ? `【系统校验】以下提案有问题，请修正后重新给出完整回答（回答要独立完整，不要提及这次校验）：\n${problems.join('\n')}` : null },
        { name: 'provenance', label: '核对数字来源', max: 1, run: () => {
          if (!investFacts.length) return null;
          const prov = checkProvenance(out.reply, investFacts);
          return prov.ok ? null : `【系统校验】回答里这些数字在查询结果中找不到：${prov.unsourced.map((u) => `「${u.raw}」`).join('、')}。请只用查询结果里的数字重写完整回答（不要提及这次校验）。`;
        } },
        // Only a first answer can point to something unseen; later in a conversation 「上一条」 may be the visible reply.
        { name: 'unseen', label: '修正回答措辞', max: 1, run: () => !history.some((m) => m.role === 'assistant') && refersToUnseenAnswer(out.reply) ? '【系统校验】用户看不到你之前的任何回答，回答里不能提到「上一条」「之前已给出」「重新写一遍」。请直接给出完整回答，提案保持不变，不要提及这次校验。' : null },
        // A reply that says something was added or will be looked up, with no proposal or lookup, leaves nothing to confirm (E44).
        { name: 'action', label: '让回答和操作保持一致', max: 1, run: () => !proposals.length && !problems.length && (claimsUnbackedAction(out.reply) || mentionsProposal(out.reply)) ? '【系统校验】回答说已经办好、请用户确认，或者说要先查询，但没有给出任何提案或查询。需要操作就给出提案，需要数据就用 lookups；都不需要就直接回答。回答要独立完整，不要提及这次校验。' : null },
        // Decision replies: branches when the situation is unknown, no method names, statistics only from the reality check.
        { name: 'decision', label: '检查决策回答', max: 1, run: () => {
          if (!decision || problems.length) return null;
          // Unverified figures alone do not cost a rewrite (10-20s each, every decision case in the 2026-11-13 timing run):
          // they stay and are listed under the reply as estimates. When another problem asks for a rewrite anyway, the
          // figures are fixed in the same pass.
          const issues = decisionProblems(out.reply, decision, !askAllowed || Boolean(sanitizeAsk(out.ask)), said);
          return issues.some((i) => !i.startsWith(UNSOURCED_PREFIX)) ? `【系统校验】请修改回答后重新给出完整结果，提案保持不变：${issues.join('；')}。只改这些地方，长度不要明显增加，不要附上核查结果，不要提及这次校验。` : null;
        } },
      ];
      let failed = checks.find((c) => (tries.get(c.name) ?? 0) < c.max && (pending = c.run()) !== null);
      // The three reviews of a decision answer (六律, claim-by-claim verification, opposing case for a major decision) all
      // read the same draft and do not depend on each other, so they run side by side and their fixes go into ONE
      // rewrite instead of up to three in a row (the slowest eval case took 233 s sequentially, 2026-11-14). Each review
      // still runs at most twice (the draft, then the rewrite); the opposing case runs once and is then checked for a
      // response. A review that fails does not block the answer; it just leaves no card.
      if (!failed && !problems.length) {
        const earlier = opposing as OpposingCase | null;
        if (earlier && (tries.get('opposing') ?? 0) >= 1) opposing = { ...earlier, responded: respondsTo(out.reply, earlier) };
        const evidence = decision?.evidence.map((e) => `${e.claim} → ${e.reality}（${e.source}，${e.date}）`) ?? [];
        const addReviewUsage = (u?: Usage) => { usage = addUsage(usage, u); };
        const runLaws = lawsApply && (tries.get('laws') ?? 0) <= 1;
        const claims = decision?.kind === 'market' && decision.evidence.length && (tries.get('verify') ?? 0) <= 1 ? extractClaims(out.reply, said) : [];
        if (decision?.kind === 'market' && decision.evidence.length && (tries.get('verify') ?? 0) <= 1 && !claims.length) tries.set('verify', 2);
        const major = decision?.calc && (tries.get('opposing') ?? 0) < 1 ? majorDecision(question, decision.calc) : null;
        if (runLaws || claims.length || major) {
          onEvent?.({ type: 'stage', key: 'laws', label: major ? `重大决定（${major}）：检查底线、核对说法、听一听反方` : '检查结论是否守住底线，并核对说法' });
          const previousAnswer = [...history].reverse().find((m) => m.role === 'assistant');
          const [lawRes, verRes, oppRes] = await Promise.all([
            runLaws ? auditSixLaws(this.ai, { feature: 'chat.review', model: reviewModel, signal, question, userText: said, conclusion: out.reply, previousAnswer: previousAnswer ? String(previousAnswer.content) : undefined, evidence: evidence.map((e, i) => `${i + 1}. ${e}`).join('\n') }).catch((error) => { if (signal?.aborted) throw error; return null; }) : Promise.resolve(undefined),
            claims.length ? verifyClaims(this.ai, { feature: 'chat.review', model: reviewModel, signal, claims, evidence }).catch((error) => { if (signal?.aborted) throw error; return null; }) : Promise.resolve(undefined),
            major && decision?.calc ? opposingCase(this.ai, { feature: 'chat.review', model: reviewModel, signal, question, said, evidence, calc: finalCalc(out.reply, decision.calc) }).catch((error) => { if (signal?.aborted) throw error; return null; }) : Promise.resolve(undefined),
          ]);
          const fixes: { name: string; text: string }[] = [];
          if (lawRes !== undefined) {
            addReviewUsage(lawRes?.usage);
            lawChecks = lawRes?.checks ?? [];
            const repair = (tries.get('laws') ?? 0) < 1 ? lawRepair(lawChecks, lawSignals(said).map((x) => x.law)) : null;
            if (repair) fixes.push({ name: 'laws', text: repair }); else tries.set('laws', 2);
          }
          if (verRes !== undefined) {
            addReviewUsage(verRes?.usage);
            verified = verRes?.claims ?? [];
            const repair = (tries.get('verify') ?? 0) < 1 ? contradictionRepair(verified) : null;
            if (repair) fixes.push({ name: 'verify', text: repair }); else tries.set('verify', 2);
          }
          if (oppRes !== undefined) {
            addReviewUsage(oppRes?.usage);
            opposing = oppRes?.case ?? null;
            if (opposing) fixes.push({ name: 'opposing', text: opposingRepair(opposing) }); else tries.set('opposing', 2);
          }
          if (fixes.length) {
            for (const f of fixes) { tries.set(f.name, (tries.get(f.name) ?? 0) + 1); fired.push(f.name); }
            // One rewrite for all of them: the instructions are joined, each still a 【系统校验】 block of its own.
            const pendingAll = fixes.map((f) => f.text).join('\n\n');
            if (process.env.SUNOS_DEBUG_CHECKS) console.error(`[chat check] ${fixes.map((f) => f.name).join('+')}: ${pendingAll.slice(0, 400)}`);
            messages.push({ role: 'assistant', content: JSON.stringify(out) }, { role: 'user', content: pendingAll });
            onEvent?.({ type: 'stage', key: 'repair', label: fixes.length > 1 ? '按审查意见一次改好' : fixes[0].name === 'opposing' ? '回应反方的论点' : fixes[0].name === 'verify' ? '改正与证据矛盾的说法' : '按六条底线修改结论' });
            continue;
          }
        }
      }
      if (failed && pending) {
        tries.set(failed.name, (tries.get(failed.name) ?? 0) + 1);
        if (process.env.SUNOS_DEBUG_CHECKS) console.error(`[chat check] ${failed.name}: ${String(pending).slice(0, 400)}`);
        fired.push(failed.name);
        messages.push({ role: 'assistant', content: JSON.stringify(out) }, { role: 'user', content: pending });
        onEvent?.({ type: 'stage', key: 'repair', label: failed.label });
        continue;
      }
      // Numbers a block may show: what the model was given (system context, lookup results, the user's messages), never its own earlier output.
      const { blocks } = checkBlocks(out.blocks, [system, ...messages.filter((m) => m.role === 'user').map((m) => String(m.content))].join('\n'));
      const rawAsk = askAllowed ? sanitizeAsk(out.ask) : null;
      const ask = rawAsk && { ...rawAsk, why: fixStrayEnglish(rawAsk.why), questions: rawAsk.questions.map((q) => ({ ...q, label: fixStrayEnglish(q.label) })) };
      // In a decision reply, [n] markers point at its reality-check entries; unknown numbers are dropped. Other replies are
      // left alone: [0] there may be a template index such as {{items[0]}}.
      const cited = decision?.evidence.length ? citedSources(out.reply, decision.evidence) : { reply: out.reply, sources: [] };
      const estimates = decision?.kind === 'market' && decision.evidence.length ? unsourcedStatistics(out.reply, decision.evidence, said) : [];
      const estimateNote = estimates.length ? `\n\n> 这些数字是估算，这次核查里没有找到来源，用之前请自己核实：${estimates.slice(0, 10).join('、')}` : '';
      return { reply: fixStrayEnglish(cited.reply) + estimateNote + (problems.length ? `\n\n> ⚠️ ${problems.join('；')}` : ''), proposals, ask, blocks, memory: await newFacts(this.db, out.memory, question), followups: ask ? [] : estimates.length ? [VERIFY_ESTIMATES, ...cleanFollowups(out.followups, question).filter((f) => f !== VERIFY_ESTIMATES)].slice(0, 3).map(fixStrayEnglish) : cleanFollowups(out.followups, question).map(fixStrayEnglish), checks: fired, sources: cited.sources, lawChecks: flaggedChecks(lawChecks), calc: decision?.calc ? finalCalc(out.reply, decision.calc) : null, verified: verified.filter((c) => c.verdict !== 'supported').length ? verified : [], opposing, usage };
    }
  }

  /** Computed facts for an asset or a local portfolio, formatted for the model (portfolio amounts follow the privacy setting). */
  private async investText(type: 'invest_asset' | 'invest_portfolio', ref: string): Promise<{ facts: Fact[]; text: string }> {
    const data = await InvestData.create(this.db);
    try {
      if (type === 'invest_asset') {
        const a = await analyzeAsset(data, ref, { sections: ['snapshot', 'technical', 'fundamentals', 'valuation', 'risk', 'macro'] });
        const keep = a.sheet.facts.filter((f) => !/^敏感性|^情景·.+·(起始增速|折现率)|^回测·.+·(交易次数|胜率)|^信号统计|^指标惯例/.test(f.label)).slice(0, 140);
        return { facts: keep, text: `标的 ${a.asset.symbol} 的计算结果（截至 ${a.asOf}）：\n${keep.map((f) => `- ${f.label}：${format(f)}（${f.source}，${f.asOf}）`).join('\n')}\n缺失：${a.sheet.missing.map((m) => `${m.label}（${m.reason}）`).join('；') || '无'}` };
      }
      const p = await one<{ id: string; name: string; base_currency: string; benchmark: string }>(this.db, 'SELECT * FROM invest_portfolios WHERE name=$1 OR id::text=$1 ORDER BY created_at DESC LIMIT 1', [ref]);
      if (!p) return { facts: [], text: `没有名为「${ref}」的组合` };
      const hs = await rows<HoldingRow>(this.db, 'SELECT id, account, symbol, name, asset_class, currency, quantity::float8 AS quantity, cost_basis::float8 AS cost_basis, price::float8 AS price, price_date::text, option_type, strike::float8 AS strike, expiry::text, multiplier::float8 AS multiplier, meta FROM invest_holdings WHERE portfolio_id=$1', [p.id]);
      const a = await analyzePortfolio(data, p, hs);
      const privacy = (await getInvestSettings(this.db)).privacy;
      const priv = privatize(a.sheet, hs.map((h) => h.symbol), privacy);
      return { facts: priv.sheet.facts, text: `组合「${p.name}」的计算结果（截至 ${a.asOf}；${privacy.weightsOnly ? '只含权重，不含金额' : '含金额'}）：\n${priv.sheet.facts.slice(0, 160).map((f) => `- ${f.label}：${format(f)}`).join('\n')}\n最重要的问题：${a.issues.slice(0, 3).map((i) => priv.reveal(i.title)).join('；') || '无'}\n缺失：${priv.sheet.missing.map((m) => m.label).join('、') || '无'}` };
    } catch (e) {
      return { facts: [], text: `${ref} 的数据不可用：${(e as Error).message}` };
    }
  }

  /**
   * How well past judgments with a probability turned out (判断簿, Brier). Shown to a decision answer only once at least
   * 5 are settled, so it can correct a known lean (e.g. 「说 70% 的实际只有 40%」) instead of repeating it.
   */
  private async calibrationNote() {
    const all = await rows<{ confidence: '高' | '中' | '低'; status: 'active' | 'confirmed' | 'refuted' | 'revised'; probability: number | null; source: string }>(this.db, 'SELECT confidence, status, probability, source FROM beliefs');
    const b = brier(all);
    if (b.n < 5) return '';
    const bins = b.bins.filter((x) => x.n > 0).map((x) => `说 ${x.from}-${x.to}% 的 ${x.n} 条，平均说 ${Math.round((x.said ?? 0) * 100)}%，实际发生 ${Math.round((x.happened ?? 0) * 100)}%`).join('；');
    return `\n\n## 过去判断的校准（判断簿里已有结论的 ${b.n} 条带概率判断，Brier ${b.score}）\n${bins}\n实际发生的比例明显低于说的概率时，这次给出的概率要相应下调，并在回答里说明；高于时同理。`;
  }

  /** Rules the person drew from their own reviews; a decision answer brings up one that applies (「不重复犯同样的错误」). */
  private async lessonsNote() {
    const list = await rows<{ day: string; rule: string }>(this.db, "SELECT entry_date::text AS day, data->'lesson'->>'rule' AS rule FROM journal_entries WHERE kind='reflection' AND data ? 'lesson' ORDER BY entry_date DESC LIMIT 8");
    const rules = list.filter((r) => r.rule);
    if (!rules.length) return '';
    return `\n\n## 用户自己复盘总结的规则（最近的在前）\n${rules.map((r) => `- ${r.day}：${r.rule}`).join('\n')}\n其中有和这次决定直接相关的，在回答里点出来（写明是他 X 月 X 日总结的），并说这次是否又会踩到；不相关的不要提。`;
  }

  /** The newest finished 孙学日报: main thread, news and the project explainers. */
  private async briefText() {
    const b = await one<{ day: string; theme: string; items: any[] }>(this.db, "SELECT day::text AS day, theme, items FROM daily_briefs WHERE status='done' ORDER BY created_at DESC LIMIT 1");
    if (!b) return '还没有日报。可以提出 generate_brief 生成第一期。';
    const line = (it: any) => it.kind === 'deep'
      ? `- [项目与原理] ${it.headline}（${it.sourceLabel}，${it.url}）：${it.whatItIs ?? it.what}；怎么做到的：${String(it.howItWorks ?? '').slice(0, 300)}；孙学：${String(it.sunTake ?? it.why).slice(0, 200)}`
      : `- [新闻] ${it.headline}（${it.sourceLabel}${it.date ? `，${it.date}` : ''}，${it.url}）：${String(it.summary ?? it.what).slice(0, 260)}；孙学：${String(it.why).slice(0, 160)}`;
    return `孙学日报 ${b.day}\n主线：${b.theme.slice(0, 1200)}\n${b.items.filter((i) => !i.dropped).map(line).join('\n')}`;
  }

  /** Life modules: which are on, today's progress and streaks, water, money and the nearest dates. */
  private async lifestyleText() {
    const kits = await rows<{ id: string; enabled: boolean; config: Record<string, unknown> }>(this.db, 'SELECT id, enabled, config FROM lifestyle_kits');
    const habits = await rows<{ kit: string; title: string; status: string; due: string; streak: number }>(this.db, "SELECT kit, title, status, due_date::text AS due, coalesce((meta->>'streak')::int,0) AS streak FROM tasks WHERE kit IS NOT NULL AND (status='todo' OR completed_at > now() - interval '7 days') ORDER BY kit, due_date");
    const water = aggregateWater((await rows<{ value: number }>(this.db, "SELECT value FROM health_metrics WHERE metric='water_ml' AND day=$1", [today()])).map((row) => row.value));
    const money = await rows<MoneyAggregate & { direction: string | null }>(this.db, `SELECT data->>'direction' AS direction, ${moneyAggregate} FROM journal_entries WHERE kind='money' AND entry_date > current_date - 30 GROUP BY 1`);
    const dates = await rows<{ kind: string; title: string; due: string; since: string | null }>(this.db, "SELECT kind, title, due_date::text AS due, meta->>'since' AS since FROM tasks WHERE status='todo' AND kind IN ('deadline','anniversary') ORDER BY due_date LIMIT 10");
    return `生活模块：${kits.map((k) => `${k.id}${k.enabled ? '（开）' : '（关）'}`).join('、') || '都没开'}
习惯（近 7 天完成和待做）：\n${habits.map((h) => `- ${h.title}：${h.status === 'done' ? '已完成' : `待做 ${h.due}`}，连续 ${h.streak} 次`).join('\n') || '无'}
今天喝水：${water.total === null ? '未知' : `${water.invalid ? '已知部分 ' : ''}${water.total}`} ml${water.invalid ? `（${water.invalid} 条记录无效）` : ''}
最近 30 天钱：${money.map((m) => { const total = moneyTotal(m); return `${({ spend: '花掉', save: '攒下', invest: '定投' } as Record<string, string>)[m.direction ?? ''] ?? m.direction ?? '方向未明'} ${total === null ? '无法计算' : `${m.invalid ? '已知金额 ' : ''}${total} 元`}${m.invalid ? `（${m.invalid} 条金额无效或缺失）` : ''}`; }).join('，') || '没有记账'}
日子：${dates.map((d) => `${d.kind === 'deadline' ? '截止' : '纪念日'}「${d.title}」${d.due}${d.since ? `（从 ${d.since} 开始）` : ''}`).join('；') || '无'}`;
  }

  /** Resolves refs to ids and computes the human-readable change list. */
  private async prepare(refs: Refs, p: { kind: ProposalKind; title: string; args: Record<string, any> }, healthBaseline: HealthProfile, earlier: { proposal: Proposal; index: number }[] = []): Promise<Proposal> {
    // 「@p0」 names the map that proposal 0 of this same reply creates: the map has no id until that one is applied.
    const newMap = (ref: unknown) => {
      const n = typeof ref === 'string' ? /^@p(\d+)$/.exec(ref.trim())?.[1] : undefined;
      if (n === undefined) return null;
      const source = earlier.find((e) => e.index === Number(n));
      if (source?.proposal.kind !== 'create_map') throw new Error(`「${ref}」需要指向同一回答里前面的新建地图提案`);
      return { from: earlier.indexOf(source), title: source.proposal.title };
    };
    const a = p.args ?? {};
    const need = (ref: unknown, what: string) => { const id = refs.id(ref); if (!id) throw new Error(`找不到${what}「${String(ref)}」`); return id; };
    const base = { kind: p.kind, title: p.title, status: 'pending' as const };
    switch (p.kind) {
      case 'create_scout': {
        const pending = newMap(a.map);
        if (pending) {
          const template = scoutTemplates.find((t) => t.id === a.template);
          if (!template) throw new Error(`没有「${a.template}」这种斥候`);
          if (template.needsFocus) throw new Error(`「${template.name}」需要关注节点，新地图还没有节点；先建地图，再在地图上派出它`);
          const schedule = a.schedule === undefined ? template.trigger.cron ?? null : a.schedule;
          if (schedule && (typeof schedule !== 'string' || !validCron(schedule))) throw new Error('斥候运行时间设置无效，请修正计划后再提出这项操作');
          const input = workflowInput(template.inputs, a.input ?? (a.mission ? { question: a.mission } : {}));
          return { ...base, args: { mapId: null, mapFrom: pending.from, templateId: template.id, focusNodeId: null, mission: a.mission ?? '', schedule, name: a.name, input },
            changes: [`在「${pending.title}」新建的地图上派出「${a.name || template.name}」（先应用新建地图）`, `任务：${template.tagline}${a.mission ? `；额外要求：${a.mission}` : ''}`] };
        }
        const mapId = need(a.map, '地图');
        const template = scoutTemplates.find((t) => t.id === a.template);
        if (!template) throw new Error(`没有「${a.template}」这种斥候`);
        const focusNodeId = a.focus ? need(a.focus, '节点') : null;
        if (template.needsFocus && !focusNodeId) throw new Error(`「${template.name}」需要指定 focus 节点`);
        const map = await one<{ title: string }>(this.db, 'SELECT title FROM maps WHERE id=$1', [mapId]);
        const focus = focusNodeId ? await one<{ title: string }>(this.db, 'SELECT title FROM map_nodes WHERE id=$1 AND map_id=$2', [focusNodeId, mapId]) : null;
        if (focusNodeId && !focus) throw new Error('关注节点不属于所选地图');
        const schedule = a.schedule === undefined ? template.trigger.cron ?? null : a.schedule;
        if (schedule !== null && typeof schedule !== 'string') throw new Error('斥候运行计划需要是Cron字符串，或留空仅手动运行');
        if (schedule && !validCron(schedule)) throw new Error('斥候运行时间设置无效，请修正计划后再提出这项操作');
        const input = workflowInput(template.inputs, a.input ?? (a.mission ? { question: a.mission } : {}));
        return { ...base, args: { mapId, templateId: template.id, focusNodeId, mission: a.mission ?? '', schedule, name: a.name, input },
          changes: [`在「${map?.title}」上派出「${a.name || template.name}」`, `任务：${template.tagline}${a.mission ? `；额外要求：${a.mission}` : ''}`, ...(focus ? [`关注：${focus.title}`] : []), `立即运行一次${schedule ? `，之后${describeCron(schedule)}` : ''}`, ...(template.usesWeb ? ['会按设置中所选的联网模型搜索'] : [])] };
      }
      case 'update_scout': {
        const id = need(a.scout, '斥候');
        const scout = await one<{ map_id: string; scout: Record<string, any> }>(this.db, "SELECT map_id, scout FROM workflows WHERE id=$1 AND role='scout'", [id]);
        if (!scout) throw new Error('找不到这只斥候');
        const focusNodeId = a.focus ? need(a.focus, '节点') : undefined;
        const focus = focusNodeId ? await one<{ title: string }>(this.db, 'SELECT title FROM map_nodes WHERE id=$1 AND map_id=$2', [focusNodeId, scout.map_id]) : null;
        if (focusNodeId && !focus) throw new Error('关注节点不属于这只斥候所在地图');
        return { ...base, args: { id, mission: a.mission, focusNodeId, name: a.name },
          changes: [...(a.name ? [`名称改为「${a.name}」`] : []), ...(a.mission !== undefined && a.mission !== (scout.scout?.mission ?? '') ? [missionChange(String(scout.scout?.mission ?? ''), String(a.mission ?? ''))] : []), ...(focus ? [`关注节点改为「${focus.title}」`] : [])] };
      }
      case 'update_workflow': {
        const id = need(a.workflow, '流程');
        const w = await one<WorkflowRow & { revision: string }>(this.db, 'SELECT *, EXTRACT(EPOCH FROM updated_at)::text AS revision FROM workflows WHERE id=$1', [id]);
        if (!w) throw new Error('流程不存在');
        const steps = structuredClone(a.steps ?? []);
        for (const op of steps) {
          const config = op.op === 'add' ? op.step?.config : op.config;
          if (config) for (const key of ['mapId', 'nodeId', 'parentId', 'sourceId', 'targetId', 'focusNodeId', 'workflowId', 'portfolioId', 'thesisId']) if (config[key] !== undefined) config[key] = refs.id(config[key]) ?? config[key];
        }
        const applied = applySteps(w.graph, steps, this.engine);
        const graph = constrainGeneratedCode(applied.graph, w.graph);
        const changes = applied.changes;
        if (graph.nodes.some((node) => node.type === 'code' && node.config.executionMode === 'transform' && w.graph.nodes.some((before) => before.id === node.id && before.config.executionMode === 'local'))) changes.push('本机脚本被修改后使用数据转换模式；需要本机权限时请在编辑器明确选择');
        const trigger = a.schedule === undefined ? w.trigger : a.schedule ? { type: 'schedule' as const, cron: String(a.schedule) } : { type: 'manual' as const };
        if (trigger.type === 'schedule' && (!trigger.cron || !validCron(trigger.cron, trigger.timezone))) throw new Error('运行时间设置无效，请提供有效 Cron');
        if (a.schedule !== undefined) changes.push(`运行方式：${w.trigger.type === 'schedule' ? describeCron(w.trigger.cron) : '手动'} → ${trigger.type === 'schedule' ? describeCron(trigger.cron) : '手动'}`);
        if (a.name) changes.push(`名称改为「${a.name}」`);
        if (a.description && a.description !== w.description) changes.push(`说明：${textChange(w.description ?? '', a.description) ?? `「${w.description || '（空）'}」 → 「${a.description}」`}`);
        if (a.enabled !== undefined) changes.push(a.enabled ? '启用定时运行' : '暂停定时运行');
        // New lint warnings count as problems; ones the workflow already had are left for the user (an edit should not fail on them).
        const before = new Set(this.engine.lint(w.graph, w.inputs).map((i) => i.message));
        const issues = [...this.engine.validate(graph, { mapId: w.map_id }), ...this.engine.lint(graph, w.inputs).filter((i) => !before.has(i.message))].map((i) => i.message);
        if (issues.length) throw new Error(`修改后流程有问题：${issues.join('；')}`);
        return { ...base, args: { id, expectedRevision: w.revision, graph, trigger, name: a.name, description: a.description, enabled: a.enabled }, changes };
      }
      case 'run_workflow': {
        const id = need(a.workflow, '流程');
        const w = await one<WorkflowRow>(this.db, 'SELECT * FROM workflows WHERE id=$1', [id]);
        if (!w) throw new Error('流程已删除');
        const input = workflowInput(w.inputs, a.input ?? {});
        return { ...base, args: { id, input }, changes: [`立即运行「${w.name}」`, ...w.inputs.map((field) => `${field.label}：${String(input[field.key] ?? '未提供')}`)] };
      }
      case 'create_map':
        if (!['knowledge', 'life', 'mind'].includes(a.kind) || !a.prompt) throw new Error('需要 kind 和 prompt');
        return { ...base, args: { kind: a.kind, prompt: String(a.prompt), reality: a.kind !== 'mind' && a.reality === true }, changes: [`新建${a.kind === 'knowledge' ? '知识地图' : a.kind === 'life' ? '人生规划' : '思维导图'}：${a.prompt}`, ...(a.kind !== 'mind' && a.reality === true ? ['先做真实反馈调研：查知乎、小红书、Reddit 等平台的亲历者反馈和招聘录取数据'] : [])] };
      case 'set_kit': {
        const { kitById, cleanConfig } = await import('../lifestyle/kits.js');
        const kit = kitById(String(a.kit));
        if (!kit) throw new Error(`没有「${a.kit}」这个生活模块`);
        const { config, errors } = cleanConfig(kit, a.config ?? {});
        if (errors.length) throw new Error(errors.join('；'));
        return { ...base, args: { kit: kit.id, enabled: a.enabled !== false, config }, changes: [a.enabled === false ? `关闭生活模块「${kit.label}」，移除没完成的待办` : `开启生活模块「${kit.label}」：${kit.plan(config).map((t) => t.title).join('、')}`] };
      }
      case 'generate_brief':
        return { ...base, args: {}, changes: ['生成新一期孙学日报（2-3 分钟，可以边生成边读）'] };
      case 'record_belief': {
        const statement = typeof a.statement === 'string' ? a.statement.trim().slice(0, 500) : '';
        const conditions = typeof a.conditions === 'string' ? a.conditions.trim().slice(0, 1000) : '';
        if (!statement) throw new Error('需要 statement：一句到期能用现实检验的判断');
        // A judgment nothing could prove wrong is not recorded: the condition is what makes the later check possible.
        if (!conditions) throw new Error('需要 conditions：写出什么指标、在什么期限、到什么数值说明这条判断错了');
        let probability: number | null = typeof a.probability === 'number' && Number.isFinite(a.probability) ? a.probability : null;
        // 70 is read as 70%; 1.5 could be 1.5% or a mistake for 0.15, so it is refused instead of guessed.
        if (probability !== null && probability > 1 && probability < 100 && Number.isInteger(probability)) probability /= 100;
        if (probability !== null && !(probability > 0 && probability < 1)) throw new Error('probability 需要在 0 和 1 之间（不含 0 和 1）');
        const confidence = probability !== null ? (probability >= 0.75 ? '高' : probability <= 0.4 ? '低' : '中') : ['高', '中', '低'].includes(a.confidence) ? a.confidence : '中';
        const days = Number.isInteger(a.recheckInDays) && a.recheckInDays >= 1 && a.recheckInDays <= 730 ? a.recheckInDays : 30;
        const recheckOn = addDays(today(), days);
        return { ...base, args: { statement, basis: typeof a.basis === 'string' ? a.basis.trim().slice(0, 2000) : '', conditions, probability: probability === null ? null : Math.round(probability * 1000) / 1000, confidence, recheckOn },
          changes: [`记进判断簿：${statement}`, probability !== null ? `发生的可能性：${Math.round(probability * 100)}%` : `可信度：${confidence}`, `什么情况下改主意：${conditions}`, `复查日期：${recheckOn}`] };
      }
      case 'review_belief': {
        const beliefId = need(a.belief, '判断');
        const verdictLabel: Record<string, string> = { holds: '目前仍成立', confirmed: '对了', refuted: '错了', revised: '修正' };
        if (typeof a.verdict !== 'string' || !Object.hasOwn(verdictLabel, a.verdict)) throw new Error('verdict 需要是 holds/confirmed/refuted/revised');
        const outcome = typeof a.outcome === 'string' ? a.outcome.trim().slice(0, 1000) : '';
        if (!outcome) throw new Error('需要 outcome：现实中实际发生了什么（用户说的事实，不是推测）');
        const revisedTo = typeof a.revisedTo === 'string' ? a.revisedTo.trim().slice(0, 500) : '';
        if (a.verdict === 'revised' && !revisedTo) throw new Error('修正判断时需要 revisedTo');
        const row = await one<{ statement: string; status: string }>(this.db, 'SELECT statement, status FROM beliefs WHERE id=$1', [beliefId]);
        if (!row) throw new Error('这条判断已经不存在');
        if (row.status !== 'active') throw new Error('这条判断已经有结论，不能再复查');
        const keepOpen = a.verdict === 'holds' || a.verdict === 'revised';
        const nextRecheckOn = keepOpen ? addDays(today(), Number.isInteger(a.nextRecheckInDays) && a.nextRecheckInDays >= 1 && a.nextRecheckInDays <= 730 ? a.nextRecheckInDays : 30) : null;
        return { ...base, args: { beliefId, verdict: a.verdict, outcome, ...(a.verdict === 'revised' ? { revisedTo } : {}), ...(keepOpen ? { nextRecheckOn } : {}) },
          changes: [`复查判断「${row.statement.slice(0, 80)}」：${verdictLabel[a.verdict]}`, `实际发生的：${outcome}`, ...(a.verdict === 'revised' ? [`修正为：${revisedTo}`] : []), ...(keepOpen ? [`下次复查：${nextRecheckOn}`] : [])] };
      }
      case 'write_journal': {
        const kind = a.kind === 'mood' ? 'mood' : a.kind === 'note' ? 'note' : null;
        if (!kind) throw new Error('kind 需要是 note 或 mood');
        if (a.date !== undefined && a.date !== null && a.date !== '' && (typeof a.date !== 'string' || !isCalendarDate(a.date) || a.date > today())) throw new Error('date 需要是今天或之前的真实日期');
        const body = typeof a.body === 'string' ? a.body.trim().slice(0, 5000) : '';
        const title = typeof a.title === 'string' ? a.title.trim().slice(0, 120) : '';
        const moodWords = ['', '很差', '不太好', '一般', '不错', '很好'];
        if (kind === 'mood') {
          if (!Number.isInteger(a.mood) || a.mood < 1 || a.mood > 5) throw new Error('心情需要 mood：1（很差）到 5（很好）的整数');
          return { ...base, args: { kind, title, body, mood: a.mood, date: a.date || undefined }, changes: [`记录心情：${moodWords[a.mood]}（${a.mood}/5）${a.date ? `（${a.date}）` : ''}`, ...(body ? [`备注：${body.slice(0, 80)}`] : [])] };
        }
        if (!body) throw new Error('日记需要 body：用用户自己的话写，不要替他编内容');
        return { ...base, args: { kind, title, body, date: a.date || undefined }, changes: [`写一条日记${a.date ? `（${a.date}）` : ''}：${(title || body).slice(0, 80)}`] };
      }
      case 'handle_inbox': {
        // Mark messages read, or turn one into a to-do (the message is then marked read too).
        const raw = (Array.isArray(a.items) ? a.items : []).slice(0, 20);
        if (!raw.length) throw new Error('没有要处理的消息');
        const items: { inboxId: string; title: string; action: 'read' | 'task'; task?: string; dueInDays?: number }[] = [];
        for (const i of raw) {
          const inboxId = need(i?.item, '消息');
          if (typeof i?.action !== 'string' || !['read', 'task'].includes(i.action)) throw new Error('action 需要是 read 或 task');
          if (items.some((x) => x.inboxId === inboxId)) throw new Error('同一条消息只能出现一次');
          const row = await one<{ title: string }>(this.db, 'SELECT title FROM inbox_items WHERE id=$1', [inboxId]);
          if (!row) throw new Error('有一条消息已经不存在');
          const task = i.action === 'task' ? (typeof i.task === 'string' && i.task.trim() ? i.task.trim().slice(0, 200) : '') : undefined;
          if (i.action === 'task' && !task) throw new Error('转成待办需要 task：待办的标题，写清要做的动作');
          const due = i.action === 'task' && Number.isInteger(i.dueInDays) && i.dueInDays >= 0 && i.dueInDays <= 365 ? i.dueInDays : undefined;
          items.push({ inboxId, title: row.title, action: i.action, ...(task ? { task } : {}), ...(due !== undefined ? { dueInDays: due } : {}) });
        }
        return { ...base, args: { items }, changes: items.map((i) => i.action === 'task' ? `把「${i.title}」转成待办：${i.task}${i.dueInDays !== undefined ? `（${dueLabel(i.dueInDays)}）` : ''}` : `标为已读：${i.title}`) };
      }
      case 'use_template': {
        const { templates } = await import('../workflows/templates.js');
        const template = templates.find((t) => t.id === a.template);
        if (!template) throw new Error(`没有「${String(a.template)}」这个内置流程；可用的有：${templates.map((t) => t.id).join('、')}`);
        const given = a.inputs && typeof a.inputs === 'object' && !Array.isArray(a.inputs) ? a.inputs as Record<string, unknown> : {};
        const inputs: Record<string, string> = {};
        for (const input of template.inputs) {
          const value = given[input.key];
          const text = typeof value === 'string' ? value.trim().slice(0, 4000) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
          if (text) inputs[input.key] = text;
          else if (input.required && !input.default) throw new Error(`这个流程需要「${input.label}」（inputs.${input.key}）`);
        }
        const scheduled = template.trigger.type === 'schedule';
        return { ...base, args: { templateId: template.id, name: template.name, inputs, scheduled },
          changes: [`${scheduled ? '启用' : '运行'}内置流程「${template.name}」`, template.description, ...Object.entries(inputs).map(([k, v]) => `${template.inputs.find((i) => i.key === k)?.label ?? k}：${v.slice(0, 80)}`), scheduled ? '启用后按计划自动运行，结果发到收件箱' : '运行一次，结果发到收件箱'] };
      }
      case 'log_workout': {
        // Validated with the same schema as the health page, and the load shown in the proposal is computed by code.
        const { workoutSchema, normalizeExercises, bodyWeight } = await import('../health/workouts.js');
        const { sessionLoad, placeLabel } = await import('../health/training.js');
        const exercises = (Array.isArray(a.exercises) ? a.exercises : []).map((x: any) => ({ ...x, sets: Array.isArray(x?.sets) ? x.sets : [] }));
        const parsed = workoutSchema.safeParse({ ...a, exercises, date: a.date || undefined });
        if (!parsed.success) throw new Error(`训练记录不完整：${parsed.error.issues.map((i) => i.message).join('；')}`);
        if (parsed.data.date && parsed.data.date > today()) throw new Error('不能记录还没到的日子');
        const body = await bodyWeight(this.db);
        const load = sessionLoad({ ...parsed.data, exercises: normalizeExercises(parsed.data.exercises) } as any, body.kg);
        if (!(load.minutes > 0)) throw new Error('需要时长，或者至少一组次数、距离或楼层');
        const lines = load.exercises.map((x) => `${x.label}${x.sets ? ` ${x.sets} 组${x.reps ? `共 ${x.reps} 次` : ''}` : ''}${x.topSet ? `，最重 ${x.topSet.weightKg}kg×${x.topSet.reps}` : ''}${x.distanceKm ? ` ${x.distanceKm} 公里` : ''}${x.floors ? ` ${x.floors} 层` : ''}${x.exerciseId ? '' : '（动作库里没有，按一般运动估算）'}`);
        return { ...base, args: parsed.data, changes: [
          `记录训练${parsed.data.place ? `（${placeLabel[parsed.data.place]}）` : ''}${parsed.data.date ? ` ${parsed.data.date}` : ''}：${lines.join('；')}`,
          `约 ${Math.round(load.minutes)} 分钟${load.minutesEstimated ? '（按组数估算）' : ''}，消耗约 ${load.kcal} kcal${load.volumeKg ? `，容量 ${load.volumeKg} kg` : ''}${load.load !== null ? `，训练负荷 ${load.load}` : ''}${body.source === 'reference' ? '（没有体重记录，按 65 公斤估算）' : ''}`,
        ] };
      }
      case 'check_training': {
        const { trainingItems } = await import('../routes/training.js');
        const item = trainingItems.find((i) => i.id === a.item);
        if (!item) throw new Error(`item 需要是 ${trainingItems.map((i) => i.id).join('/')} 之一`);
        const note = typeof a.note === 'string' ? a.note.trim().slice(0, 300) : '';
        // The page requires a sentence on what was actually done; so does the assistant.
        if (!note) throw new Error('需要 note：用户具体做了什么，用他的原话，一句');
        return { ...base, args: { item: item.id, note }, changes: [`勾选今天的修炼：${item.label}`, `做了什么：${note}`] };
      }
      case 'mark_learned': {
        const mapId = need(a.map, '地图');
        const nodeId = need(a.node, '节点');
        const node = await one<{ title: string; status: string; parent_id: string | null }>(this.db, 'SELECT title, status, parent_id FROM map_nodes WHERE id=$1 AND map_id=$2', [nodeId, mapId]);
        if (!node) throw new Error('这个节点不在这张地图里');
        if (!node.parent_id) throw new Error('不能把整张地图的根节点标记为学完');
        if (node.status === 'done') throw new Error(`「${node.title}」已经是学完的状态`);
        return { ...base, args: { mapId, nodeId, title: node.title }, changes: [`把「${node.title}」标记为已学完`] };
      }
      case 'update_tasks': {
        const actionLabel: Record<string, string> = { done: '完成', reschedule: '改期', drop: '删除', set: '修改' };
        const valueLabel: Record<string, string> = { compound: '复利', maintain: '维护', consume: '消耗' };
        const raw = (Array.isArray(a.items) ? a.items : []).slice(0, 20);
        if (!raw.length) throw new Error('没有要修改的待办');
        const items: { taskId: string; title: string; action: string; dueDate?: string; important?: boolean; value?: string }[] = [];
        for (const i of raw) {
          const taskId = need(i?.task, '待办');
          if (typeof i?.action !== 'string' || !Object.hasOwn(actionLabel, i.action)) throw new Error('action 需要是 done/reschedule/drop/set');
          const setsImportant = typeof i.important === 'boolean', setsValue = typeof i.value === 'string' && Object.hasOwn(valueLabel, i.value);
          if (i.action === 'set' && !setsImportant && !setsValue) throw new Error('set 需要 important（true/false）或 value（compound/maintain/consume）');
          if (items.some((x) => x.taskId === taskId)) throw new Error('同一个待办只能出现一次');
          const row = await one<{ title: string; status: string }>(this.db, 'SELECT title, status FROM tasks WHERE id=$1', [taskId]);
          if (!row) throw new Error('有一个待办已经不存在');
          if (row.status !== 'todo') throw new Error(`「${row.title}」已经完成了`);
          if (i.action === 'reschedule' && !(Number.isInteger(i.dueInDays) && i.dueInDays >= 0 && i.dueInDays <= 365)) throw new Error('改期需要 dueInDays（0 到 365 的整数，0 是今天）');
          items.push({ taskId, title: row.title, action: i.action, ...(i.action === 'reschedule' ? { dueDate: addDays(today(), i.dueInDays) } : {}), ...(i.action === 'set' && setsImportant ? { important: i.important } : {}), ...(i.action === 'set' && setsValue ? { value: i.value } : {}) });
        }
        return { ...base, args: { items }, changes: items.map((i) => `${actionLabel[i.action]}：${i.title}${i.dueDate ? `（改到 ${i.dueDate}）` : ''}${i.important !== undefined ? `（${i.important ? '标为重要' : '取消重要'}）` : ''}${i.value ? `（归为${valueLabel[i.value]}）` : ''}`) };
      }
      case 'research_reality': {
        const mapId = need(a.map, '地图');
        return { ...base, args: { mapId }, changes: ['重新做真实反馈调研，人生规划会同时更新概览'] };
      }
      case 'add_map_nodes': {
        // One level of children, so 「加一个 X 分支，下面放 a 和 b」 is one proposal (sandbox, 2026-11-13: the reply split it in two).
        const items = (Array.isArray(a.items) ? a.items : []).filter((i: any) => i?.title).slice(0, 50).map((i: any) => {
          const children = (Array.isArray(i.children) ? i.children : []).filter((c: any) => c?.title).slice(0, 20).map((c: any) => ({ title: String(c.title), summary: c.summary ?? '' }));
          return { title: String(i.title), summary: i.summary ?? '', ...(children.length ? { children } : {}) };
        });
        if (!items.length) throw new Error('没有要添加的节点');
        const changes = items.map((i: any) => `添加「${i.title}」${i.children ? `，下面放${i.children.map((c: any) => `「${c.title}」`).join('、')}` : ''}`);
        const pending = newMap(a.map);
        if (pending) return { ...base, args: { mapId: null, mapFrom: pending.from, parentId: null, items }, changes: [`加到「${pending.title}」新建的地图里（先应用新建地图）`, ...changes] };
        const mapId = need(a.map, '地图');
        const parentId = a.parent ? need(a.parent, '节点') : null;
        return { ...base, args: { mapId, parentId, items }, changes };
      }
      case 'set_health_goal': {
        if (!a.title) throw new Error('需要 title');
        const { editableHealthGoals, readableHealthGoals, assertUniqueHealthGoalId } = await import('../routes/health.js');
        const editableGoals = editableHealthGoals(healthBaseline);
        if (a.id) assertUniqueHealthGoalId(editableGoals, a.id);
        const baselineGoals = readableHealthGoals(healthBaseline).goals;
        const metricLabel: Record<string, string> = { weight_kg: '体重', body_fat_pct: '体脂率', steps: '日均步数', sleep_hours: '平均睡眠', exercise_min_week: '每周运动分钟', resting_hr: '静息心率' };
        const p = a.profile ?? {};
        const expectedGoal = a.id ? baselineGoals.find((goal) => goal.id === a.id) ?? null : null;
        if (a.id && !expectedGoal) throw new Error('健康目标在本次对话开始时不存在，请重新提出修改');
        const expectedProfile = Object.fromEntries(['sex', 'birthYear', 'heightCm', 'weightKg', 'goal', 'targetWeightKg', 'activityLevel']
          .filter((key) => p[key] !== undefined && p[key] !== null && (['sex', 'birthYear', 'heightCm', 'weightKg'].includes(key) || Boolean(p[key])))
          .map((key) => [key, { present: Object.hasOwn(healthBaseline, key), value: (healthBaseline as unknown as Record<string, unknown>)[key] }]));
        const expectedOverrides = Object.fromEntries(Object.keys(p.overrides ?? {}).map((key) => [key, {
          present: Object.hasOwn(healthBaseline.overrides ?? {}, key), value: (healthBaseline.overrides as Record<string, number | null> | undefined)?.[key],
        }]));
        const goalLabel: Record<string, string> = { lose: '减脂', maintain: '保持', gain: '增肌' };
        return { ...base, args: { id: a.id, title: String(a.title), type: a.type ?? 'body', metric: a.metric, target: a.target, deadline: a.deadline, plan: a.plan ?? '', profile: p, healthExpected: { goal: expectedGoal, profile: expectedProfile, overrides: expectedOverrides } },
          changes: [`${a.id ? '更新' : '新建'}健康目标「${a.title}」`, ...(a.metric && a.target !== undefined ? [`跟踪：${metricLabel[a.metric] ?? a.metric} → ${a.target}`] : []), ...(a.deadline ? [`截止：${a.deadline}`] : []),
            ...(p.goal ? [`档案目标改为「${goalLabel[p.goal] ?? p.goal}」`] : []), ...(p.targetWeightKg ? [`目标体重 ${p.targetWeightKg} kg`] : []),
            ...Object.entries(p.overrides ?? {}).map(([k, v]) => `每日目标 ${({ kcal: '热量', proteinG: '蛋白质', carbsG: '碳水', fatG: '脂肪', steps: '步数', exerciseMinWeek: '每周运动', sleepHours: '睡眠' } as Record<string, string>)[k] ?? k}：${v}`),
            ...(a.plan ? ['附带执行方案'] : [])] };
      }
      case 'log_money': case 'log_health': case 'add_date':
        return recordProposal(p.kind, p.title, a);
      case 'add_tasks':
        return recordProposal('add_tasks', p.title, { ...a, mapId: a.map ? need(a.map, '地图') : null });
      case 'create_invest_map': {
        const mode = ['asset', 'compare', 'portfolio'].includes(a.mode) ? a.mode : 'asset';
        if (mode === 'asset' && !a.symbol) throw new Error('需要 symbol');
        if (mode === 'compare' && !(Array.isArray(a.symbols) && a.symbols.length >= 2)) throw new Error('需要 2–5 个 symbols');
        if (mode === 'portfolio' && !a.portfolio) throw new Error('需要 portfolio 名称');
        const what = mode === 'asset' ? a.symbol : mode === 'compare' ? a.symbols.join(' / ') : `组合「${a.portfolio}」`;
        return { ...base, args: { mode, symbol: a.symbol, symbols: a.symbols, portfolio: a.portfolio, peers: Array.isArray(a.peers) ? a.peers.slice(0, 5) : undefined }, changes: [`新建投资分析：${what}`] };
      }
      case 'run_invest_analysis': {
        const mapId = need(a.map, '地图');
        return { ...base, args: { mapId, question: a.question ?? '', sunxue: !!a.sunxue }, changes: [`运行多角色深度分析${a.question ? `：${a.question}` : ''}`] };
      }
      case 'create_workflow':
        if (!a.description) throw new Error('需要 description');
        return { ...base, args: { description: String(a.description) }, changes: [`根据描述生成新流程：${a.description}`] };
    }
    throw new Error(`未知操作 ${p.kind}`);
  }
}

/**
 * The model sees step configs with URL and header values hidden. When it sends one of those hidden values back
 * unchanged, the stored value stays; a header it marks [REDACTED] keeps its real value.
 */
function keepHiddenValues(key: string, current: unknown, next: unknown): unknown {
  if (key === 'url' && typeof current === 'string' && typeof next === 'string' && /REDACTED/.test(decodeURIComponent(next)) && redactUrl(next) === redactUrl(current)) return current;
  if (key === 'headers' && next && typeof next === 'object' && !Array.isArray(next)) {
    const old = current && typeof current === 'object' && !Array.isArray(current) ? current as Record<string, unknown> : {};
    return Object.fromEntries(Object.entries(next as Record<string, unknown>).map(([name, value]) => [name, value === '[REDACTED]' && name in old ? old[name] : value]));
  }
  return next;
}

/** Applies add / update / remove step operations and describes them for people. */
/**
 * A long text edit, shown as the part that changed: 「…本周日记：{{journal.text}}」 → 「…本周日记：{{journal.text}} 本周睡眠：{{sleep.text}}」.
 * Cutting both sides at 40 characters showed the same unchanged start twice (sandbox, 2026-11-13). Null when both
 * texts are short enough to show whole.
 */
export function textChange(before: string, after: string, context = 12, max = 60): string | null {
  if (before.length <= 40 && after.length <= 40) return null;
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let q = 0;
  while (q < before.length - p && q < after.length - p && before[before.length - 1 - q] === after[after.length - 1 - q]) q++;
  // Start the context at a word or punctuation boundary, so 「{{journal.text}}」 is not shown as 「rnal.text}}」.
  let start = Math.max(0, p - context);
  for (let i = start; i > Math.max(0, start - context); i--) if (/[\s，。：；、,:;]/.test(before[i - 1])) { start = i; break; }
  const cut = (t: string) => {
    const end = Math.min(t.length, t.length - q + context);
    let mid = t.slice(start, end);
    if (mid.length > max) mid = `${mid.slice(0, max)}…`;
    else if (end < t.length) mid = `${mid}…`;
    return `${start > 0 ? '…' : ''}${mid}`;
  };
  if (!after.length) return `删除了「${cut(before)}」`;
  const clip = (t: string) => `${t.slice(0, max)}${t.length > max ? '…' : ''}`;
  if (p + q === before.length) {
    const added = clip(after.slice(p, after.length - q).trim());
    return p === before.length ? `末尾加上「${added}」` : `在「${start > 0 ? '…' : ''}${before.slice(start, p).trim()}」后面加上「${added}」`;
  }
  if (p + q === after.length) return `删去「${clip(before.slice(p, before.length - q).trim())}」`;
  return `「${cut(before)}」 → 「${cut(after)}」`;
}

/** The follow-up offered under a decision reply that lists unverified estimates: the next step is how to check them. */
export const VERIFY_ESTIMATES = '这些估算数字怎么核实？';

/** How a scout's mission change reads in a proposal: the edit when the old mission was long, otherwise old → new. */
function missionChange(before: string, after: string) {
  if (!after) return `清空任务要求（原来是「${before.slice(0, 40)}${before.length > 40 ? '…' : ''}」）`;
  if (!before) return `任务要求：${after}`;
  return `任务要求：${textChange(before, after) ?? `「${before}」 → 「${after}」`}`;
}

export function applySteps(source: WfGraph, ops: any[], engine: WorkflowEngine): { graph: WfGraph; changes: string[] } {
  const graph: WfGraph = structuredClone(source);
  const changes: string[] = [];
  const label = (n: WfNode, key: string) => engine.types.get(n.type)?.fields.find((f) => f.key === key)?.label ?? key;
  const show = (n: WfNode, key: string, v: unknown) => {
    const field = engine.types.get(n.type)?.fields.find((f) => f.key === key);
    const option = field?.options?.find((o) => o.value === v);
    if (option) return option.label;
    // A cut-off address can look like another site (「https://hooks.slack.com-…@evil.example」): name the host first.
    if (key === 'url' && typeof v === 'string') { try { const u = new URL(v); return `${u.username || u.password ? '⚠️ 含账号信息 ' : ''}${u.host}（${v.length > 60 ? `${v.slice(0, 60)}…` : v}）`; } catch {} }
    if (typeof v === 'string') return v.length > 40 ? `${v.slice(0, 40)}…` : v || '（空）';
    if (v && typeof v === 'object' && 'model' in (v as object)) return String((v as { model: string }).model);
    return JSON.stringify(v)?.slice(0, 40) ?? '（空）';
  };
  for (const op of ops ?? []) {
    if (op?.op === 'update') {
      const node = graph.nodes.find((n) => n.id === op.id);
      if (!node) throw new Error(`没有步骤「${op.id}」`);
      if (op.name && op.name !== node.name) { changes.push(`步骤「${node.name}」改名为「${op.name}」`); node.name = op.name; }
      for (const [k, raw] of Object.entries(op.config ?? {})) {
        const v = keepHiddenValues(k, node.config[k], raw);
        if (JSON.stringify(v) === JSON.stringify(node.config[k])) continue;
        const edit = k !== 'url' && typeof node.config[k] === 'string' && typeof v === 'string' && !engine.types.get(node.type)?.fields.find((f) => f.key === k)?.options ? textChange(node.config[k] as string, v) : null;
        changes.push(`「${node.name}」的${label(node, k)}：${edit ?? `${show(node, k, node.config[k])} → ${show(node, k, v)}`}`);
        node.config[k] = v;
      }
    } else if (op?.op === 'add') {
      const after = graph.nodes.find((n) => n.id === op.after);
      const step = op.step ?? {};
      if (!after) throw new Error(`没有步骤「${op.after}」`);
      if (!engine.types.has(step.type)) throw new Error(`没有「${step.type}」这种步骤`);
      let id = String(step.id || step.type).replace(/[^\w]/g, '_').replace(/^(\d)/, '_$1');
      while (graph.nodes.some((n) => n.id === id)) id = `${id}_2`;
      const node: WfNode = { id, type: step.type, name: step.name || engine.types.get(step.type)!.label, config: step.config ?? {}, position: { x: after.position.x + 300, y: after.position.y } };
      // Insert into the chain: after → new → after's previous successors.
      const outgoing = graph.edges.filter((e) => e.source === after.id && (op.branch ? e.sourceHandle === op.branch : true));
      graph.edges = graph.edges.filter((e) => !outgoing.includes(e));
      graph.edges.push({ id: `e_${id}`, source: after.id, target: id, sourceHandle: op.branch ?? null });
      for (const e of outgoing) graph.edges.push({ ...e, id: `${e.id}_${id}`, source: id, sourceHandle: null });
      graph.nodes.push(node);
      changes.push(`在「${after.name}」之后新增步骤「${node.name}」（${engine.types.get(step.type)!.label}）`);
    } else if (op?.op === 'remove') {
      const node = graph.nodes.find((n) => n.id === op.id);
      if (!node) throw new Error(`没有步骤「${op.id}」`);
      if (node.type === 'trigger') throw new Error('不能删除「开始」');
      const incoming = graph.edges.filter((e) => e.target === node.id);
      const outgoing = graph.edges.filter((e) => e.source === node.id);
      graph.edges = graph.edges.filter((e) => e.source !== node.id && e.target !== node.id);
      // Reconnect neighbours so the chain stays intact.
      for (const i of incoming) for (const o of outgoing) graph.edges.push({ id: `${i.id}_${o.id}`, source: i.source, target: o.target, sourceHandle: i.sourceHandle ?? null });
      graph.nodes = graph.nodes.filter((n) => n.id !== node.id);
      changes.push(`删除步骤「${node.name}」`);
    }
  }
  return { graph, changes };
}
