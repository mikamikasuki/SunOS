import type { LawCheck } from '../thinking/six-laws.js';
import { analyzeStructure, structureMarkdown } from '../thinking/structure.js';
import type { CalcResult } from '../thinking/decision-calc.js';
import type { VerifiedClaim } from '../thinking/verify-claims.js';
import type { OpposingCase } from '../thinking/opposing-case.js';
import { constrainGeneratedCode } from '../workflows/code-process.js';
import type { HealthGoal } from '../health/model.js';
import { z } from 'zod';
import { ChatAgent, editableKinds, factReplacements, recordProposal, type Ask, type Block, type ChatContext, type Proposal, type RecordKind } from '../chat/agent.js';
import { one, rows, tx, type Queryable } from '../db.js';
import { randomUUID } from 'node:crypto';
import { addDays, HttpError, idParam, isCalendarDate, modelRef, notFound, parse, today, uuid, type Route } from '../http.js';
import { insertDraft, type MapKind, type MapRow } from '../maps/service.js';
import { factKey, personalProfileAbout, rememberedFacts } from '../personal-profile.js';
import { analyzeFirstPrinciples, firstPrinciplesMarkdown, type FirstPrinciples } from '../thinking/first-principles.js';
import { compareTwoPaths, twoPathsMarkdown, type TwoPaths } from '../thinking/two-paths.js';
import { NO_ANALYSIS, type AnalysisRoute } from '../thinking/route-analysis.js';
import { composeWorkflow } from '../workflows/composer.js';
import { quickCommand, quickCommands } from '../chat/quick.js';
import type { CitedSource } from '../thinking/decision.js';
import { describeCron } from '../workflows/describe.js';
import { checkWorkflowBudget, validCron, type WorkflowRow } from '../workflows/engine.js';
import { templates as coreTemplates } from '../workflows/templates.js';
import { exploreTemplates } from '../workflows/explore-templates.js';
import { packTemplates } from '../domains/registry.js';
import { createScout } from './scouts.js';
import { assetReferences, releaseAssets, retainAsset, validateJournalData } from './journal.js';
import { cleanupDeletedAssets, lockAssetReferences } from '../assets.js';
import { createTask } from './tasks.js';
import { configureKitInTransaction } from './lifestyle.js';
import { createInvestmentMapInTransaction } from '../domains/invest/routes.js';
import { generateMap, startMapReality } from './maps.js';

const workflowTemplates = [...coreTemplates, ...exploreTemplates, ...packTemplates()];

interface MessageRow { id: string; conversation_id: string; role: 'user' | 'assistant'; content: string; proposals: Proposal[]; meta?: { ask?: Ask; answers?: Record<string, string>; blocks?: Block[]; memory?: { facts: string[]; saved?: string[]; replaces?: Record<string, { id: string; text: string }> }; followups?: string[]; error?: { code: string }; checks?: string[]; feedback?: { rating: 'up' | 'down'; reason?: string; at: string }; sources?: CitedSource[]; firstPrinciples?: FirstPrinciples; lawChecks?: LawCheck[]; calc?: CalcResult; verified?: VerifiedClaim[]; opposing?: OpposingCase; twoPaths?: TwoPaths; structure?: string; suggest?: { kind: 'first_principles'; topic: string; reason: string }; routed?: { kind: string; attached: boolean; error?: string } }; created_at: string }
const toMessage = (m: MessageRow) => ({ id: m.id, role: m.role, content: m.content, proposals: m.proposals, ...(m.meta?.ask ? { ask: m.meta.ask } : {}), ...(m.meta?.blocks?.length ? { blocks: m.meta.blocks } : {}), ...(m.meta?.memory?.facts?.length ? { memory: m.meta.memory } : {}), ...(m.meta?.followups?.length ? { followups: m.meta.followups } : {}), ...(m.meta?.error ? { error: m.meta.error } : {}), ...(m.meta?.checks?.length ? { checks: m.meta.checks } : {}), ...(m.meta?.feedback ? { feedback: m.meta.feedback } : {}), ...(m.meta?.sources?.length ? { sources: m.meta.sources } : {}), ...(m.meta?.firstPrinciples ? { firstPrinciples: m.meta.firstPrinciples } : {}), ...(m.meta?.lawChecks?.length ? { lawChecks: m.meta.lawChecks } : {}), ...(m.meta?.calc ? { calc: m.meta.calc } : {}), ...(m.meta?.verified?.length ? { verified: m.meta.verified } : {}), ...(m.meta?.opposing ? { opposing: m.meta.opposing } : {}), ...(m.meta?.twoPaths ? { twoPaths: m.meta.twoPaths } : {}), ...(m.meta?.structure ? { structure: m.meta.structure } : {}), ...(m.meta?.suggest ? { suggest: m.meta.suggest } : {}), ...(m.meta?.routed ? { routed: m.meta.routed } : {}), createdAt: m.created_at });

const contextSchema = z.object({ mapId: uuid.nullable().optional(), workflowId: uuid.nullable().optional(), nodeId: uuid.nullable().optional() });

export const chatRoutes: Route = (app, ctx) => {
  const { db, ai, engine } = ctx;
  const agent = new ChatAgent(db, ai, engine);
  const activeProposals = new Set<string>();
  const conversationWork = new Map<string, number>();
  const deletingConversations = new Set<string>();
  /** Conversations whose user message and history are being prepared for a reply. */
  const preparingReplies = new Set<string>();
  /** Replies being written, by conversation, so the user can stop one. */
  const activeReplies = new Map<string, AbortController>();
  /** Replies the user stopped, so the saved message says so instead of reporting a timeout. */
  const stoppedByUser = new WeakSet<AbortController>();
  // The progress steps of each reply being written, so a page opened mid-answer shows where it is, not just a spinner.
  const replyProgress = new Map<string, { label: string; at: number }[]>();

  app.get('/api/chat/commands', async () => ({ items: quickCommands }));

  app.get('/api/chat/conversations', async (req) => {
    const { mapId, workflowId, cursor, q: rawQ } = req.query as { mapId?: string; workflowId?: string; cursor?: string; q?: string };
    // Search over titles and message text; LIKE wildcards typed by the user are matched literally.
    const q = typeof rawQ === 'string' ? rawQ.trim().slice(0, 100) : '';
    const pageSize = 50;
    let boundary: { updatedAt: string; id: string } | undefined;
    if (cursor) {
      try {
        const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
        const parsed = z.object({ updatedAt: z.string().min(1).max(64).refine((value) => Number.isFinite(Date.parse(value))), id: uuid }).safeParse(decoded);
        if (!parsed.success) throw new Error('invalid cursor');
        boundary = parsed.data;
      } catch { throw new HttpError(400, 'INVALID_CURSOR', '对话历史游标无效，请重新加载'); }
    }
    const filter = mapId ? "WHERE c.context->>'mapId' = $1" : workflowId ? "WHERE c.context->>'workflowId' = $1" : '';
    const conditions = [filter.replace(/^WHERE\s+/i, '')];
    const values: unknown[] = [];
    if (mapId || workflowId) values.push(mapId || workflowId);
    if (q) {
      values.push(`%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
      conditions.push(`(c.title ILIKE $${values.length} OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id=c.id AND m.content ILIKE $${values.length}))`);
    }
    if (boundary) {
      values.push(boundary.updatedAt, boundary.id);
      conditions.push(`(c.updated_at, c.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`);
    }
    values.push(pageSize + 1);
    const items = await rows<any>(db, `SELECT c.*, c.updated_at::text AS cursor_updated_at, (SELECT content FROM chat_messages m WHERE m.conversation_id=c.id ORDER BY created_at DESC LIMIT 1) AS last
      FROM conversations c ${conditions.some(Boolean) ? `WHERE ${conditions.filter(Boolean).join(' AND ')}` : ''}
      ORDER BY c.updated_at DESC, c.id DESC LIMIT $${values.length}`, values);
    const hasMore = items.length > pageSize;
    const page = hasMore ? items.slice(0, pageSize) : items;
    const last = page.at(-1);
    const nextCursor = hasMore && last ? Buffer.from(JSON.stringify({ updatedAt: last.cursor_updated_at, id: last.id })).toString('base64url') : null;
    return { items: page.map((c) => ({ id: c.id, title: c.title, context: c.context, last: (c.last ?? '').slice(0, 120), updatedAt: c.updated_at, ...(activeReplies.has(c.id) ? { replying: true } : {}) })), nextCursor };
  });

  // Renaming keeps the conversation's place in the list: updated_at is about activity, not titles.
  app.patch('/api/chat/conversations/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const { title } = parse(z.object({ title: z.string().trim().min(1, '标题不能为空').max(80, '标题最多 80 个字') }), req.body ?? {});
    const row = await one<{ id: string; title: string }>(db, 'UPDATE conversations SET title=$2 WHERE id=$1 RETURNING id, title', [id, title]);
    if (!row) throw new HttpError(404, 'NOT_FOUND', '对话不存在或已删除');
    return row;
  });

  app.post('/api/chat/conversations', async (req) => {
    const input = parse(z.object({ context: contextSchema.default({}), title: z.string().max(80).optional() }), req.body ?? {});
    const context: ChatContext = { ...input.context };
    const row = await tx(db, async (c) => {
      if (context.nodeId) {
        const node = await one<{ map_id: string }>(c, 'SELECT map_id FROM map_nodes WHERE id=$1 FOR KEY SHARE', [context.nodeId]);
        if (!node) throw notFound('选中的节点');
        if (context.mapId && context.mapId !== node.map_id) throw new HttpError(400, 'CHAT_CONTEXT_MAP', '选中的节点不属于当前地图，请重新选择');
        context.mapId = node.map_id;
      }
      return one<any>(c, 'INSERT INTO conversations(title,context) VALUES ($1,$2) RETURNING *', [input.title ?? '新对话', JSON.stringify(context)]);
    });
    return { id: row.id, title: row.title, context: row.context, messages: [] };
  });

  app.get('/api/chat/conversations/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const conv = await one<any>(db, 'SELECT * FROM conversations WHERE id=$1', [id]);
    if (!conv) throw notFound('对话');
    const messages = await rows<MessageRow>(db, 'SELECT * FROM chat_messages WHERE conversation_id=$1 ORDER BY created_at', [id]);
    return { id: conv.id, title: conv.title, context: conv.context, messages: messages.map(toMessage), replying: activeReplies.has(id), ...(activeReplies.has(id) ? { progress: replyProgress.get(id) ?? [] } : {}) };
  });

  // A conversation as a Markdown file to keep or share: the questions, the answers, what each proposal was and
  // whether it was applied, and the sources a reply cited. Maps could be exported; conversations could not.
  app.get('/api/chat/conversations/:id/export', async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const conv = await one<any>(db, 'SELECT * FROM conversations WHERE id=$1', [id]);
    if (!conv) throw notFound('对话');
    const messages = await rows<MessageRow>(db, 'SELECT * FROM chat_messages WHERE conversation_id=$1 ORDER BY created_at', [id]);
    const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false });
    const status: Record<string, string> = { pending: '未处理', applied: '已应用', discarded: '不用了', undone: '已撤销', failed: '失败' };
    const lines = [`# ${conv.title}`, '', `> 导出于 ${when(new Date().toISOString())}，共 ${messages.length} 条消息`, ''];
    for (const m of messages) {
      lines.push(`## ${m.role === 'user' ? '我' : '助手'} · ${when(m.created_at)}`, '', m.content.trim(), '');
      const proposals = (Array.isArray(m.proposals) ? m.proposals : []) as { title?: string; status?: string }[];
      if (proposals.length) lines.push('操作：', ...proposals.map((p) => `- ${p.title ?? '操作'}（${status[p.status ?? ''] ?? p.status ?? ''}）`), '');
      const sources = (m.meta?.sources ?? []) as { n: number; source: string; date?: string }[];
      if (sources.length) lines.push('来源：', ...sources.map((s) => `- [${s.n}] ${s.source}${s.date ? `，${s.date}` : ''}`), '');
    }
    const name = `${String(conv.title).replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim().slice(0, 60) || '对话'}.md`;
    reply.header('content-type', 'text/markdown; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="conversation.md"; filename*=UTF-8''${encodeURIComponent(name)}`);
    return lines.join('\n');
  });

  app.delete('/api/chat/conversations/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    if (conversationWork.has(id) || deletingConversations.has(id)) throw new HttpError(409, 'CONVERSATION_BUSY', '对话中的操作正在保存结果，请稍后删除');
    deletingConversations.add(id);
    try {
      await tx(db, async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`sunos:chat-conversation:${id}`]);
        await c.query('DELETE FROM conversations WHERE id=$1', [id]);
      });
      return { ok: true };
    }
    finally { deletingConversations.delete(id); }
  });

  app.get('/api/chat/messages/:id', async (req) => {
    const message = await one<MessageRow>(db, 'SELECT * FROM chat_messages WHERE id=$1', [parse(idParam, req.params).id]);
    if (!message) throw notFound('对话消息');
    return toMessage(message);
  });

  app.post('/api/chat/conversations/:id/messages', async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ content: z.string().min(1, '消息不能为空').max(8000, '消息最多 8000 个字，请分几次发送'), context: contextSchema.optional(), model: modelRef.nullable().optional(), execution: z.enum(['auto', 'review']).default('auto'),
      // Answers to an ask card: saved on the asking message so the card shows them; the content already states them.
      answers: z.object({ messageId: uuid, values: z.record(z.string().max(40), z.string().max(500)) }).optional() }), req.body);
    // Reserve synchronously after parsing, before any await, so only one POST can prepare
    // a turn or enter generation for this conversation at a time.
    if (preparingReplies.has(id) || activeReplies.has(id)) throw new HttpError(409, 'CHAT_BUSY', '回答还在生成，请先停止');
    preparingReplies.add(id);
    let prepared: { conv: any; context: ChatContext; user: MessageRow | null; history: MessageRow[] };
    try {
      prepared = await tx(db, async (c) => {
        const conv = await one<any>(c, 'SELECT * FROM conversations WHERE id=$1 FOR UPDATE', [id]);
        if (!conv) throw notFound('对话');
        const context: ChatContext = { ...conv.context, ...(input.context ?? {}) };
        if (context.nodeId) {
          const node = await one<{ map_id: string }>(c, 'SELECT map_id FROM map_nodes WHERE id=$1', [context.nodeId]);
          if (!node) throw notFound('选中的节点');
          if (context.mapId && context.mapId !== node.map_id) throw new HttpError(400, 'CHAT_CONTEXT_MAP', '选中的节点不属于当前地图，请重新选择');
          context.mapId = node.map_id;
        }
        if (input.context) await c.query('UPDATE conversations SET context=$2 WHERE id=$1', [id, JSON.stringify(context)]);
        if (input.answers) await c.query("UPDATE chat_messages SET meta=jsonb_set(meta, '{ask,answers}', $3::jsonb) WHERE id=$1 AND conversation_id=$2 AND role='assistant' AND meta ? 'ask'", [input.answers.messageId, id, JSON.stringify(input.answers.values)]);
        const history = await rows<MessageRow>(c, 'SELECT * FROM chat_messages WHERE conversation_id=$1 ORDER BY created_at, id', [id]);
        const user = await one<MessageRow>(c, "INSERT INTO chat_messages(conversation_id,role,content,created_at) VALUES ($1,'user',$2,clock_timestamp()) RETURNING *", [id, input.content]);
        // Named from the question at once, so a conversation left mid-answer is findable in the history by what was asked.
        if (conv.title === '新对话') await c.query('UPDATE conversations SET title=$2, updated_at=now() WHERE id=$1', [id, Array.from(input.content.replace(/\s+/g, ' ').trim()).slice(0, 40).join('')]);
        else await c.query('UPDATE conversations SET updated_at=now() WHERE id=$1', [id]);
        return { conv, context, user, history: [...history, user!] };
      });
    } catch (error) {
      preparingReplies.delete(id);
      throw error;
    }
    const { conv, context, user, history } = prepared;
    const controller = new AbortController();
    // Install activeReplies before releasing the reservation. No request can slip between
    // message preparation and generation, and cancel remains available for the full reply.
    activeReplies.set(id, controller);
    preparingReplies.delete(id);
    const messages = history.map((m) => ({
      role: m.role,
      content: m.content
        + (m.role === 'assistant' && m.proposals.length ? `\n\n[已提出的操作：${m.proposals.map((p) => `${p.title}（${p.status === 'applied' ? '已执行' : p.status === 'discarded' ? '用户未采用' : p.status === 'failed' ? '失败' : p.status === 'undone' ? '执行后被用户撤销' : '等待用户确认'}）`).join('；')}]` : '')
        + (m.role === 'assistant' && m.meta?.blocks?.length ? `\n\n[附带了图表：${m.meta.blocks.map((b) => b.title || b.type).join('；')}]` : '')
        + (m.role === 'assistant' && m.meta?.ask ? `\n\n[向用户提了问题：${m.meta.ask.questions.map((q) => q.label).join('；')}${m.meta.ask.answers ? '（用户已回答）' : '（用户还没回答）'}]` : ''),
    }));
    let answer: string, proposals: Proposal[], ask: Ask | null = null, blocks: Block[] = [], memory: string[] = [], followups: string[] = [], errorCode = '', checks: string[] = [], sources: CitedSource[] = [], firstPrinciples: FirstPrinciples | null = null, lawChecks: LawCheck[] = [], calc: CalcResult | null = null, verified: VerifiedClaim[] = [], opposing: OpposingCase | null = null;
    let twoPaths: TwoPaths | null = null;
    let structureText: string | null = null;
    let routed: { kind: string; attached: boolean; error?: string } | null = null;
    let suggest: { kind: 'first_principles'; topic: string; reason: string } | null = null;
    let failed = false;
    // With Accept: text/event-stream the reply streams progress (stage, lookup) and ends with a final event holding
    // the same body the JSON path returns. Without it nothing changes. no-transform stops the web server's gzip from
    // buffering the stream until the reply ends.
    const stream = String(req.headers.accept ?? '').includes('text/event-stream');
    let heartbeat: NodeJS.Timeout | undefined;
    const progress: { label: string; at: number }[] = [];
    const send = (event: string, data: unknown) => {
      const label = (data as { label?: unknown } | null)?.label;
      if ((event === 'stage' || event === 'lookup') && typeof label === 'string' && progress.at(-1)?.label !== label) progress.push({ label, at: Date.now() });
      if (stream && !reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    if (stream) {
      reply.hijack();
      reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-content-type-options': 'nosniff', 'x-accel-buffering': 'no' });
      send('user', toMessage(user!));
      heartbeat = setInterval(() => { if (!reply.raw.writableEnded) reply.raw.write(': ping\n\n'); }, 15_000);
    }
    replyProgress.set(id, progress);
    try {
      // A closed tab or a dropped connection does not stop the reply: it is finished and saved, and the conversation
      // shows it on return (GET reports `replying` meanwhile). Only 停止 (POST …/cancel) aborts it.
      try {
        // 「/记账 35 午饭」 and similar parse without a model; anything else (or a command that does not parse) goes to the assistant.
        // 「/第一性原理 问题」 runs the first-principles agent (decompose → rebuild → review) instead of the regular reply,
        // with the conversation and the user's profile as known facts. Without a question it takes the previous one.
        const fpCommand = /^[/／]\s*第一性原理(?:分析)?(?:\s+([\s\S]*))?$/.exec(input.content.trim());
        // 「/结构分析 话题」 runs the structure agent (elements → shifts → six-law review) the same way.
        const structureCommand = fpCommand ? null : /^[/／]\s*结构分析(?:\s+([\s\S]*))?$/.exec(input.content.trim());
        // 「/两条路 问题」 compares the conventional choice with the 孙学 choice (thinking/two-paths.ts) the same way.
        const pathsCommand = fpCommand || structureCommand ? null : /^[/／]\s*两条路(?:\s+([\s\S]*))?$/.exec(input.content.trim());
        const quick = fpCommand || structureCommand || pathsCommand ? null : await quickCommand(input.content);
        if (pathsCommand) {
          const earlier = [...messages].slice(0, -1).reverse().find((m) => m.role === 'user' && !/^[/／]/.test(String(m.content).trim()));
          const question = (pathsCommand[1] ?? '').trim() || String(earlier?.content ?? '').trim();
          if (!question) answer = '请在命令后面写上要做的决定，例如「/两条路 毕业后进大厂还是去创业公司」。';
          else {
            if (stream) send('stage', { type: 'stage', key: 'principles', label: '对比多数人的选择和按你的原则的选择' });
            const recent = messages.slice(-7, -1).map((m) => `${m.role === 'user' ? '用户' : '助手'}：${String(m.content).replace(/\s+/g, ' ').slice(0, 700)}`).join('\n');
            const profile = await personalProfileAbout(db);
            const result = await compareTwoPaths(ai, { question, context: [profile && `关于用户：${profile}`, recent && `最近的对话：\n${recent}`].filter(Boolean).join('\n\n'), feature: 'chat.firstPrinciples', model: input.model, signal: controller.signal });
            answer = twoPathsMarkdown(result);
            twoPaths = result;
          }
          proposals = [];
        } else
if (structureCommand) {
          const earlier = [...messages].slice(0, -1).reverse().find((m) => m.role === 'user' && !/^[/／]/.test(String(m.content).trim()));
          const topic = (structureCommand[1] ?? '').trim() || String(earlier?.content ?? '').trim();
          if (!topic) answer = '请在命令后面写上要分析的话题，例如「/结构分析 AI 编程工具对初级程序员岗位的影响」。';
          else {
            const recent = messages.slice(-7, -1).map((m) => `${m.role === 'user' ? '用户' : '助手'}：${String(m.content).replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
            const profile = await personalProfileAbout(db);
            const result = await analyzeStructure(ai, { topic, context: [profile && `关于用户：${profile}`, recent && `最近的对话：\n${recent}`].filter(Boolean).join('\n\n'), feature: 'chat.structure', model: input.model, signal: controller.signal, onStage: stream ? (label) => send('stage', { type: 'stage', key: 'principles', label }) : undefined });
            answer = structureMarkdown(result);
            if (result.lawChecks?.length) lawChecks = result.lawChecks;
          }
          proposals = [];
        } else if (fpCommand) {
          const earlier = [...messages].slice(0, -1).reverse().find((m) => m.role === 'user' && !/^[/／]/.test(String(m.content).trim()));
          const question = (fpCommand[1] ?? '').trim() || String(earlier?.content ?? '').trim();
          if (!question) answer = '请在命令后面写上要分析的问题，例如「/第一性原理 要不要辞职读全日制 MBA」。';
          else {
            const recent = messages.slice(-7, -1).map((m) => `${m.role === 'user' ? '用户' : '助手'}：${String(m.content).replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
            const profile = await personalProfileAbout(db);
            const result = await analyzeFirstPrinciples(ai, { topic: question, context: [profile && `关于用户：${profile}`, recent && `最近的对话：\n${recent}`].filter(Boolean).join('\n\n'), feature: 'chat.firstPrinciples', model: input.model, signal: controller.signal, onStage: stream ? (label) => send('stage', { type: 'stage', key: 'principles', label }) : undefined });
            answer = firstPrinciplesMarkdown(result);
            firstPrinciples = result;
          }
          proposals = [];
        } else if (quick) ({ reply: answer, proposals } = quick);
        else {
          // The chat model decides whether this message calls for a deeper analysis and says so in its first output
          // (thinking/route-analysis.ts); the person never types a command for it. The analysis starts at that moment
          // and runs while lookups, reviews and any rewrite continue; the result is attached as a card. First principles
          // takes minutes, so it is offered with its reason instead of making the reply wait.
          const recentText = messages.slice(-7, -1).map((m) => `${m.role === 'user' ? '用户' : '助手'}：${String(m.content).replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
          type Extra = { route: AnalysisRoute; twoPaths: TwoPaths | null; structure: string | null; firstPrinciples?: FirstPrinciples | null; error?: string };
          let analysis: Promise<Extra> = Promise.resolve({ route: NO_ANALYSIS, twoPaths: null, structure: null });
          const startAnalysis = (route: AnalysisRoute) => {
            // First principles takes minutes: it runs only when the person asked for it in words; otherwise it is offered.
            if (route.kind === 'first_principles' && !route.requested) { analysis = Promise.resolve({ route, twoPaths: null, structure: null }); return; }
            if (route.kind === 'first_principles') {
              if (stream) send('stage', { type: 'stage', key: 'principles', label: '从最底层的事实重新推一遍，大约两分钟' });
              analysis = (async (): Promise<Extra> => {
                const profile = await personalProfileAbout(db);
                try {
                  return { route, twoPaths: null, structure: null, firstPrinciples: await analyzeFirstPrinciples(ai, { topic: route.topic, context: [profile && `关于用户：${profile}`, recentText && `最近的对话：\n${recentText}`].filter(Boolean).join('\n\n'), feature: 'chat.firstPrinciples', model: input.model, signal: controller.signal, onStage: stream ? (label) => send('stage', { type: 'stage', key: 'principles', label }) : undefined }) };
                } catch (error) {
                  if (controller.signal.aborted) throw error;
                  return { route, twoPaths: null, structure: null, error: `${(error as { code?: string }).code ?? 'ERROR'}: ${(error as Error).message}`.slice(0, 200) };
                }
              })();
              analysis.catch(() => undefined);
              return;
            }
            if (stream) send('stage', { type: 'stage', key: 'principles', label: route.kind === 'two_paths' ? '同时对比多数人的选择和按你的原则的选择' : '同时分析这件事背后的结构：谁受益、谁受损' });
            analysis = (async (): Promise<Extra> => {
              const profile = await personalProfileAbout(db);
              const known = [profile && `关于用户：${profile}`, recentText && `最近的对话：\n${recentText}`, `用户的原话：${input.content.slice(0, 1500)}`].filter(Boolean).join('\n\n');
              try {
                if (route.kind === 'two_paths') return { route, twoPaths: await compareTwoPaths(ai, { question: route.topic, context: known, feature: 'chat.firstPrinciples', model: input.model, signal: controller.signal }), structure: null };
                return { route, twoPaths: null, structure: structureMarkdown(await analyzeStructure(ai, { topic: route.topic, context: known, feature: 'chat.structure', model: input.model, signal: controller.signal })) };
              } catch (error) {
                // The answer itself does not depend on the extra analysis; a stop by the user still stops everything.
                if (controller.signal.aborted) throw error;
                return { route, twoPaths: null, structure: null, error: `${(error as { code?: string }).code ?? 'ERROR'}: ${(error as Error).message}`.slice(0, 200) };
              }
            })();
            analysis.catch(() => undefined);
          };
          ({ reply: answer, proposals, ask, blocks, memory, followups, checks, sources, lawChecks, calc, verified, opposing } = await agent.respond(messages, context, input.model, controller.signal, (event) => { if (event.type === 'analysis') startAnalysis(event.route); else if (stream) send(event.type, event); }));
          const extra = await analysis;
          // When the answer is a clarifying question, an analysis of a half-stated situation would mislead: drop it.
          // What was decided and whether it produced a result, kept so a missing card can be told apart from a failed run.
          if (extra.route.kind !== 'none') routed = { kind: extra.route.kind, attached: !ask && ((extra.route.kind === 'first_principles' && !extra.route.requested) || Boolean(extra.twoPaths || extra.structure || extra.firstPrinciples)), ...(extra.error ? { error: extra.error } : {}) };
          if (!ask) {
            twoPaths = extra.twoPaths;
            structureText = extra.structure;
            if (extra.firstPrinciples) {
              // Asked for in words: the analysis is the answer, as with the command.
              firstPrinciples = extra.firstPrinciples;
              answer = firstPrinciplesMarkdown(extra.firstPrinciples);
              proposals = [];
            } else if (extra.route.kind === 'first_principles' && !extra.route.requested) suggest = { kind: 'first_principles', topic: extra.route.topic, reason: extra.route.reason };
          }
        }
      } catch (error) {
        failed = true;
        errorCode = String((error as { code?: unknown }).code ?? '');
        answer = stoppedByUser.has(controller) ? '已按你的要求停止回答。问题已保存，可以修改后重新发送。' : `这次没能完成：${(error as Error).message}`;
        proposals = [];
        // A failed reply discards its extra analysis, so the analysis is stopped too instead of finishing a paid call
        // nobody will see (review, 2026-11-17).
        if (!controller.signal.aborted) controller.abort();
      }
      const replaces = memory.length ? await factReplacements(db, memory) : {};
    const assistant = await one<MessageRow>(db, "INSERT INTO chat_messages(conversation_id,role,content,proposals,meta) VALUES ($1,'assistant',$2,$3,$4) RETURNING *", [id, answer, JSON.stringify(proposals), JSON.stringify({ ...(ask ? { ask } : {}), ...(blocks.length ? { blocks } : {}), ...(memory.length ? { memory: { facts: memory, ...(Object.keys(replaces).length ? { replaces } : {}) } } : {}), ...(followups.length ? { followups } : {}), ...(errorCode && !stoppedByUser.has(controller) ? { error: { code: errorCode } } : {}), ...(checks.length ? { checks } : {}), ...(sources.length ? { sources } : {}), ...(firstPrinciples ? { firstPrinciples } : {}), ...(lawChecks.length ? { lawChecks } : {}), ...(calc ? { calc } : {}), ...(verified.length ? { verified } : {}), ...(opposing ? { opposing } : {}), ...(twoPaths ? { twoPaths } : {}), ...(structureText ? { structure: structureText } : {}), ...(suggest ? { suggest } : {}), ...(routed ? { routed } : {}) })]);
      await db.query('UPDATE conversations SET updated_at=now() WHERE id=$1', [id]);
      let finalAssistant = assistant!;
      if (!failed && !controller.signal.aborted && input.execution === 'auto') {
        for (const [index, proposal] of proposals.entries()) {
          let automatic = proposal.kind === 'create_scout' || proposal.kind === 'update_scout';
          // A scout on a map this reply only proposes waits until the user applies the map.
          if (proposal.args?.mapFrom !== undefined && proposal.args?.mapFrom !== null) automatic = false;
          if (proposal.kind === 'run_workflow') automatic = Boolean(await one(db, "SELECT id FROM workflows WHERE id=$1 AND role='scout'", [proposal.args.id]));
          if (!automatic || controller.signal.aborted) continue;
          try { await executeProposal({ id: assistant!.id, index }); }
          catch (error) { await db.query("UPDATE chat_messages SET content=content || $2 WHERE id=$1", [assistant!.id, `\n\n操作结果尚未确认，可在下方继续处理：${(error as Error).message}`]); }
        }
        finalAssistant = await one<MessageRow>(db, 'SELECT * FROM chat_messages WHERE id=$1', [assistant!.id]) ?? assistant!;
      }
      const body = { user: toMessage(user!), assistant: toMessage(finalAssistant), failed };
      if (!stream) return body;
      send('final', body);
      reply.raw.end();
      return reply;
    } catch (error) {
      if (!stream) throw error;
      // Headers are already sent: report the failure as an event; the user message is saved and can be reloaded.
      send('error', { code: (error as HttpError).code ?? 'CHAT_FAILED', message: (error as Error).message });
      reply.raw.end();
      return reply;
    } finally {
      clearInterval(heartbeat);
      if (activeReplies.get(id) === controller) { activeReplies.delete(id); replyProgress.delete(id); }
    }
  });

  /** Stops the reply being written for this conversation; the user message stays and the reply records the stop. */
  app.post('/api/chat/conversations/:id/cancel', async (req) => {
    const { id } = parse(idParam, req.params);
    const controller = activeReplies.get(id);
    if (!controller) return { ok: true, cancelled: false };
    stoppedByUser.add(controller);
    controller.abort();
    return { ok: true, cancelled: true };
  });

  const loadProposal = async (params: unknown, client: Queryable = db, lock = false) => {
    const { id, index } = parse(z.object({ id: uuid, index: z.coerce.number().int().min(0) }), params);
    const message = await one<MessageRow>(client, `SELECT * FROM chat_messages WHERE id=$1 AND role='assistant'${lock ? ' FOR UPDATE' : ''}`, [id]);
    const proposal = message?.proposals[index];
    if (!message || !proposal) throw notFound('操作');
    return { message, proposal, index };
  };
  const saveProposal = async (message: MessageRow, index: number, proposal: Proposal, client: Queryable = db) => {
    const row = await one<MessageRow>(client, 'UPDATE chat_messages SET proposals=jsonb_set(proposals,ARRAY[$2::text],$3::jsonb) WHERE id=$1 RETURNING *', [message.id, String(index), JSON.stringify(proposal)]);
    if (!row) throw notFound('对话消息');
    return toMessage(row!);
  };

  /**
   * Changes a pending record proposal (amount, date, title, tasks) before it is applied. The new arguments go through
   * the same checks the model's arguments did; other kinds are changed by asking in the conversation.
   */
  app.patch('/api/chat/messages/:id/proposals/:index', async (req) => {
    const input = parse(z.object({ args: z.record(z.string(), z.unknown()) }), req.body);
    return withProposalWork(req.params, () => tx(db, async (c) => {
      const { message, proposal, index } = await loadProposal(req.params, c, true);
      if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
      if (!editableKinds.includes(proposal.kind as RecordKind)) throw new HttpError(400, 'PROPOSAL_NOT_EDITABLE', '这类操作不能直接改参数，请在对话里说明要怎么改');
      const kind = proposal.kind as RecordKind;
      let revised: Proposal;
      try { revised = await recordProposal(kind, proposal.title, kind === 'add_tasks' ? { ...input.args, mapId: proposal.args.mapId ?? null } : input.args); }
      catch (error) { throw new HttpError(400, 'PROPOSAL_INVALID', `修改后的内容无法执行：${(error as Error).message}`); }
      // The model's title may quote the old amount or date; after an edit the title restates what will happen.
      const title = kind === 'add_tasks' ? `添加 ${revised.args.items.length} 个待办` : revised.changes[0]?.slice(0, 80) || proposal.title;
      return saveProposal(message, index, { ...revised, title, edited: true }, c);
    }));
  });

  /**
   * Withdraws an applied record proposal within 24 hours: deletes exactly the rows it created (tasks or journal entries,
   * releasing any attached files) and marks the proposal undone. Rows the user already deleted are skipped.
   */
  app.post('/api/chat/messages/:id/proposals/:index/undo', async (req) => {
    const removedAssets: string[] = [];
    const message = await withProposalWork(req.params, () => tx(db, async (c) => {
      await lockAssetReferences(c);
      const { message, proposal, index } = await loadProposal(req.params, c, true);
      if (proposal.status === 'undone') return toMessage(message);
      const created = (proposal.result as { created?: { table: 'tasks' | 'journal_entries'; ids: string[]; at: string } } | undefined)?.created;
      if (proposal.status !== 'applied' || !created?.ids?.length) throw new HttpError(400, 'UNDO_UNAVAILABLE', '这个操作不能撤销');
      if (Date.now() - Date.parse(created.at) > 24 * 3_600_000) throw new HttpError(409, 'UNDO_EXPIRED', '超过 24 小时的操作不能在这里撤销，请到对应页面删除');
      let removed = 0;
      if (created.table === 'tasks') removed = (await c.query('DELETE FROM tasks WHERE id = ANY($1::uuid[])', [created.ids])).rowCount ?? 0;
      else {
        const entries = await rows<{ data: Record<string, unknown> }>(c, 'DELETE FROM journal_entries WHERE id = ANY($1::uuid[]) RETURNING data', [created.ids]);
        removed = entries.length;
        const ids = entries.flatMap((e) => assetReferences(e.data));
        for (const assetId of ids) await c.query('SELECT id FROM assets WHERE id=$1 FOR UPDATE', [assetId]);
        removedAssets.push(...await releaseAssets(c, ids));
      }
      return saveProposal(message, index, { ...proposal, status: 'undone', result: { ...proposal.result!, message: removed ? `已撤销（删除 ${removed} 条）` : '已撤销（记录已被删除过）' } }, c);
    }));
    if (removedAssets.length) await cleanupDeletedAssets(db, removedAssets);
    return message;
  });

  /**
   * Generates a pending create_workflow proposal's workflow without saving it, so the steps, schedule and any warnings
   * can be read before applying. The draft is kept on the proposal and applying uses it unchanged.
   */
  app.post('/api/chat/messages/:id/proposals/:index/preview', async (req) => {
    const { proposal: current } = await loadProposal(req.params);
    if (current.kind !== 'create_workflow') throw new HttpError(400, 'PREVIEW_UNAVAILABLE', '只有新建流程可以预览');
    if (current.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
    if (current.args.draft) return toMessage((await loadProposal(req.params)).message);
    const draft = await composeWorkflow(ai, engine, current.args.description);
    const notes = [...engine.validate(draft.graph, { mapId: null }), ...engine.lint(draft.graph, draft.inputs)].map((issue) => issue.message);
    return withProposalWork(req.params, () => tx(db, async (c) => {
      const { message, proposal, index } = await loadProposal(req.params, c, true);
      if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
      if (proposal.args.draft) return toMessage(message);
      const steps = draft.graph.nodes.filter((n) => n.type !== 'trigger').map((n, i) => `${i + 1}. ${n.name}（${engine.types.get(n.type)?.label ?? n.type}）`);
      const when = draft.trigger.type === 'schedule' && draft.trigger.cron ? `运行：${describeCron(draft.trigger.cron)}（应用后启用）` : '运行：手动';
      return saveProposal(message, index, { ...proposal, args: { ...proposal.args, draft, notes }, changes: [`流程「${draft.name}」`, when, ...steps, ...notes.map((n) => `注意：${n}`)] }, c);
    }));
  });

  /**
   * Saves the facts the user kept from a 「记住这些？」 card (possibly reworded; an empty list dismisses the card).
   * Saved facts join the profile context for later conversations and maps.
   */
  app.post('/api/chat/messages/:id/memory', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ facts: z.array(z.string().trim().min(1).max(80)).max(5), replace: z.array(uuid).max(5).optional() }), req.body);
    return tx(db, async (c) => {
      const message = await one<MessageRow>(c, "SELECT * FROM chat_messages WHERE id=$1 AND role='assistant' FOR UPDATE", [id]);
      if (!message?.meta?.memory?.facts?.length) throw notFound('待确认的记忆');
      if (message.meta.memory.saved) return toMessage(message);
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:memory'))");
      // Only facts this card offered to replace may be removed here.
      const offered = new Set(Object.values(message.meta.memory.replaces ?? {}).map((r) => r.id));
      const removing = new Set((input.replace ?? []).filter((id) => offered.has(id)));
      const existing = (await rememberedFacts(c)).filter((f) => !removing.has(f.id));
      const known = new Set(existing.map((f) => factKey(f.text)));
      const added = input.facts.filter((text, i, all) => !known.has(factKey(text)) && all.findIndex((t) => factKey(t) === factKey(text)) === i)
        .map((text) => ({ id: randomUUID(), text, at: new Date().toISOString(), source: 'chat' as const }));
      if (existing.length + added.length > 200) throw new HttpError(409, 'MEMORY_FULL', '已记住的事实超过 200 条，请先在设置里删掉一些');
      await c.query("INSERT INTO settings(key,value) VALUES ('memory',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [JSON.stringify({ facts: [...existing, ...added] })]);
      const row = await one<MessageRow>(c, "UPDATE chat_messages SET meta=jsonb_set(meta, '{memory,saved}', $2::jsonb) WHERE id=$1 RETURNING *", [id, JSON.stringify(input.facts)]);
      return toMessage(row!);
    });
  });

  /** 👍 / 👎 on an assistant reply, with an optional reason; null clears it. Kept for turning bad replies into eval cases. */
  app.post('/api/chat/messages/:id/feedback', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ rating: z.enum(['up', 'down']).nullable(), reason: z.string().trim().max(500).optional() }), req.body);
    const value = input.rating ? { rating: input.rating, ...(input.reason ? { reason: input.reason } : {}), at: new Date().toISOString() } : null;
    const row = await one<MessageRow>(db, "UPDATE chat_messages SET meta = CASE WHEN $2::jsonb IS NULL THEN meta - 'feedback' ELSE jsonb_set(meta, '{feedback}', $2::jsonb) END WHERE id=$1 AND role='assistant' RETURNING *", [id, value ? JSON.stringify(value) : null]);
    if (!row) throw notFound('助手回复');
    return toMessage(row);
  });

  /**
   * Takes back the latest question and its reply so it can be asked again (regenerate) or edited first. Refused while
   * a reply is being written or when the reply has an applied proposal: its effects would stay without the message.
   */
  app.delete('/api/chat/conversations/:id/last-turn', async (req) => {
    const { id } = parse(idParam, req.params);
    if (activeReplies.has(id)) throw new HttpError(409, 'CHAT_BUSY', '回答还在生成，请先停止');
    return tx(db, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`sunos:chat-conversation:${id}`]);
      const last = await rows<MessageRow>(c, 'SELECT * FROM chat_messages WHERE conversation_id=$1 ORDER BY created_at DESC, id DESC LIMIT 2', [id]);
      const [assistant, user] = last;
      if (assistant?.role !== 'assistant' || user?.role !== 'user') throw new HttpError(409, 'NO_LAST_TURN', '没有可以重新生成的回答');
      if (assistant.proposals.some((p) => p.status === 'applied' || p.status === 'undone')) throw new HttpError(409, 'TURN_APPLIED', '这条回答里的操作已经执行，先撤销或保留它，再重新提问');
      // A rated reply is about to go away; keep its question, text and rating so 👎 replies can still become eval cases.
      if (assistant.meta?.feedback) {
        const entry = { question: user.content, reply: assistant.content.slice(0, 4000), feedback: assistant.meta.feedback, at: new Date().toISOString() };
        await c.query(`INSERT INTO settings(key,value) VALUES ('chat_feedback_archive', jsonb_build_object('items', jsonb_build_array($1::jsonb)))
          ON CONFLICT (key) DO UPDATE SET value=jsonb_build_object('items', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (SELECT x FROM jsonb_array_elements(coalesce(settings.value->'items', '[]'::jsonb) || jsonb_build_array($1::jsonb)) WITH ORDINALITY AS t(x, n) ORDER BY n DESC LIMIT 500) kept)), updated_at=now()`, [JSON.stringify(entry)]);
      }
      await c.query('DELETE FROM chat_messages WHERE id = ANY($1::uuid[])', [[assistant.id, user.id]]);
      return { content: user.content };
    });
  });

  app.post('/api/chat/messages/:id/proposals/:index/discard', async (req) => {
    return withProposalWork(req.params, () => tx(db, async (c) => {
      const { message, proposal, index } = await loadProposal(req.params, c, true);
      if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
      if (proposal.kind === 'create_scout' && proposal.result?.href?.match(/^\/workflows\/[0-9a-f-]{36}$/i)) {
        // Creation already committed. Retaining it ends this proposal without pretending nothing happened.
        return saveProposal(message, index, { ...proposal, status: 'applied', result: { ...proposal.result, message: '已保留斥候，运行和定时设置可在流程页面查看；不再重试这次启动' } }, c);
      }
      return saveProposal(message, index, { ...proposal, status: 'discarded' }, c);
    }));
  });

  const applyWorkflow = async (c: Queryable, a: any) => {
    const current = await one<WorkflowRow & { revision: string }>(c, 'SELECT *, EXTRACT(EPOCH FROM updated_at)::text AS revision FROM workflows WHERE id=$1 FOR UPDATE', [a.id]);
    if (!current) throw notFound('流程');
    if (!a.expectedRevision || current.revision !== a.expectedRevision) throw new HttpError(409, 'WORKFLOW_CONFLICT', '流程在这项提案后已修改，请重新生成修改提案');
    a.graph = constrainGeneratedCode(a.graph, current.graph);
    const issues = engine.validate(a.graph, { mapId: current.map_id });
    if (issues.length) throw new HttpError(400, 'WORKFLOW_INVALID', issues.map((issue) => issue.message).join('；'));
    if (a.trigger.type === 'schedule' && (!a.trigger.cron || !validCron(a.trigger.cron, a.trigger.timezone))) throw new HttpError(400, 'INVALID_CRON', '运行时间设置无效');
    const enabled = (a.enabled ?? current.enabled) && a.trigger.type === 'schedule';
    const row = await one<WorkflowRow>(c, 'UPDATE workflows SET graph=$2, trigger=$3, name=$4, description=$5, enabled=$6, updated_at=clock_timestamp() WHERE id=$1 RETURNING *', [a.id, JSON.stringify(a.graph), JSON.stringify(a.trigger), a.name ?? current.name, a.description ?? current.description, enabled]);
    return { message: `已修改「${row!.name}」`, href: `/workflows/${a.id}` };
  };

  const applyHealthGoal = async (c: Queryable, a: any) => {
          const { getWritableProfile, aggregateDays, goalProgress, profileSchema, HEALTH_PROFILE_GOAL_LIMIT, editableHealthGoals, readableHealthGoals, assertUniqueHealthGoalId } = await import('./health.js');
          await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:health-profile'))");
          await c.query("INSERT INTO settings(key,value) VALUES ('health_profile','{}'::jsonb) ON CONFLICT DO NOTHING");
          await c.query("SELECT key FROM settings WHERE key='health_profile' FOR UPDATE");
          const profile = await getWritableProfile(c);
          const goals = [...editableHealthGoals(profile)];
          if (a.id) assertUniqueHealthGoalId(goals, a.id);
          const p = a.profile ?? {};
          const profileKeys = ['sex', 'birthYear', 'heightCm', 'weightKg', 'goal', 'targetWeightKg', 'activityLevel']
            .filter((key) => p[key] !== undefined && p[key] !== null && (['sex', 'birthYear', 'heightCm', 'weightKg'].includes(key) || Boolean(p[key])));
          const overrideKeys = Object.keys(p.overrides ?? {});
          // A legacy value may not be a map. Do not coerce it through object
          // spread when applying an unrelated goal, or overwrite it while
          // attempting a partial override update.
          if (overrideKeys.length && profile.overrides !== undefined && (profile.overrides === null || typeof profile.overrides !== 'object' || Array.isArray(profile.overrides))) {
            throw new HttpError(409, 'HEALTH_OVERRIDES_INVALID', '历史健康目标设置格式异常，无法安全修改指标目标；原始档案仍然保留');
          }
          const expected = a.healthExpected;
          if (!expected && (a.id || profileKeys.length || overrideKeys.length)) {
            throw new HttpError(409, 'HEALTH_GOAL_CHANGED', '这项旧提案没有保存修改前的健康数据，请重新生成提案');
          }
          if (expected) {
            const sameField = (object: Record<string, unknown>, key: string, saved: any) => saved && typeof saved.present === 'boolean'
              && Object.hasOwn(object, key) === saved.present
              && (!saved.present || JSON.stringify(object[key]) === JSON.stringify(saved.value));
            if (a.id && JSON.stringify(readableHealthGoals(profile).goals.find((goal) => goal.id === a.id) ?? null) !== JSON.stringify(expected.goal)) {
              throw new HttpError(409, 'HEALTH_GOAL_CHANGED', '这个目标在提案后已修改或删除，请重新生成提案');
            }
            if (profileKeys.some((key) => !sameField(profile as unknown as Record<string, unknown>, key, expected.profile?.[key]))
              || overrideKeys.some((key) => !sameField(profile.overrides ?? {}, key, expected.overrides?.[key]))) {
              throw new HttpError(409, 'HEALTH_PROFILE_CONFLICT', '提案涉及的健康档案字段已修改，请重新生成提案');
            }
          }
          const days = await aggregateDays(c, addDays(today(), -29), today());
          const stats = Object.fromEntries((['sex', 'birthYear', 'heightCm', 'weightKg'] as const).filter((k) => p[k] !== undefined && p[k] !== null).map((k) => [k, p[k]]));
          const profileWeight = typeof profile.weightKg === 'number' && Number.isFinite(profile.weightKg) && profile.weightKg > 0 ? profile.weightKg : null;
          const latest = (m?: HealthGoal['metric']) => m ? goalProgress({ id: '', title: '', type: 'body', metric: m, createdAt: '' }, days).current ?? (m === 'weight_kg' ? stats.weightKg ?? profileWeight : null) : null;
          const existing = a.id ? goals.findIndex((g) => g?.id === a.id && readableHealthGoals({ goals: [g] }).invalid === 0) : -1;
          if (a.id && existing < 0) throw new HttpError(409, 'HEALTH_GOAL_CHANGED', '这个目标已被删除，请重新创建提案');
          if (existing < 0 && goals.length >= HEALTH_PROFILE_GOAL_LIMIT) {
            throw new HttpError(409, 'HEALTH_GOAL_LIMIT', `健康目标最多保留 ${HEALTH_PROFILE_GOAL_LIMIT} 项，请先删除一项再添加`);
          }
          let newId = randomUUID();
          while (goals.some((g) => g?.id === newId)) newId = randomUUID();
          const goal = { ...(existing >= 0 ? goals[existing] : { id: newId, createdAt: new Date().toISOString(), start: latest(a.metric) }), title: a.title, type: a.type, metric: a.metric, target: a.target, deadline: a.deadline, plan: a.plan };
          const profileChanges = { ...stats, ...(p.goal ? { goal: p.goal } : {}), ...(p.targetWeightKg ? { targetWeightKg: p.targetWeightKg } : {}), ...(p.activityLevel ? { activityLevel: p.activityLevel } : {}) };
          // Validate the new goal and submitted profile fields, without rejecting
          // unrelated legacy fields that this proposal did not change.
          parse(profileSchema.shape.goals.unwrap().element, goal);
          parse(profileSchema.omit({ goals: true }).partial(), { ...stats, ...(p.goal ? { goal: p.goal } : {}), ...(p.targetWeightKg ? { targetWeightKg: p.targetWeightKg } : {}), ...(p.activityLevel ? { activityLevel: p.activityLevel } : {}), ...(p.overrides ? { overrides: p.overrides } : {}) });
          // Keep unrelated profile fields, overrides and goal entries in JSONB;
          // passing the whole historic document through JS can round numbers.
          const goalChanges = existing >= 0
            ? { title: a.title, type: a.type, metric: a.metric, target: a.target, deadline: a.deadline, plan: a.plan }
            : goal;
          await c.query(`UPDATE settings SET value=jsonb_set(
            CASE WHEN $4::boolean THEN jsonb_set(value || $1::jsonb, '{overrides}', COALESCE(value->'overrides', '{}'::jsonb) || $5::jsonb)
              ELSE value || $1::jsonb END,
            '{goals}', CASE WHEN $3::int >= 0 THEN jsonb_set(value->'goals', ARRAY[$3::text],
              ((value->'goals'->$3::int) - ARRAY['title','type','metric','target','deadline','plan']::text[]) || $2::jsonb)
              ELSE COALESCE(value->'goals', '[]'::jsonb) || jsonb_build_array($2::jsonb) END), updated_at=now()
            WHERE key='health_profile'`, [JSON.stringify(profileChanges), JSON.stringify(goalChanges), existing, overrideKeys.length > 0, JSON.stringify(p.overrides ?? {})]);
          if (stats.weightKg && stats.weightKg !== profile.weightKg) {
            const { saveMetrics } = await import('../health/imports.js');
            await saveMetrics(db, [{ metric: 'weight_kg', value: Number(stats.weightKg), day: today(), source: 'manual' }], c);
          }
    return { message: `已设定健康目标「${a.title}」`, href: '/health' };
  };

  /**
   * A proposal that targets a map created by an earlier proposal of the same reply (「@p0」) gets that map's id once the
   * earlier one is applied; before that it cannot run.
   */
  const resolveMapFrom = (message: MessageRow, args: Record<string, any>) => {
    if (args.mapFrom === undefined || args.mapFrom === null) return args;
    const source = message.proposals[args.mapFrom];
    const mapId = source?.status === 'applied' ? source.result?.href?.match(/^\/maps\/([0-9a-f-]{36})/i)?.[1] : undefined;
    if (!mapId) throw new HttpError(409, 'DEPENDS_ON_PROPOSAL', `请先应用「${source?.title ?? '新建地图'}」，这一步要用到那张新地图`);
    return { ...args, mapId };
  };

  const applyProposal = async (params: unknown) => {
    const { message, proposal, index } = await loadProposal(params);
    if (['add_tasks', 'add_map_nodes', 'log_health', 'log_money', 'set_health_goal', 'update_workflow', 'update_scout', 'add_date', 'set_kit', 'create_invest_map'].includes(proposal.kind)) {
      const requestedKind = proposal.kind;
      const applied = await tx(db, async (c) => {
        if (requestedKind === 'log_health') await lockAssetReferences(c);
        // Restore takes the health-profile lock before inserting chat messages.
        // Take it before the message row here too, so the two operations cannot
        // wait on each other in opposite order.
        if (requestedKind === 'set_health_goal') await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:health-profile'))");
        const { message, proposal, index } = await loadProposal(params, c, true);
        if (proposal.status === 'applied') return toMessage(message);
        if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
        const a = resolveMapFrom(message, proposal.args);
        let result: { message: string; href: string; created?: { table: 'tasks' | 'journal_entries'; ids: string[]; at: string } };
        const created: string[] = [];
        if (proposal.kind === 'add_tasks') {
          for (const i of a.items) created.push((await one<{ id: string }>(c, "INSERT INTO tasks(title,notes,due_date,map_id,source) VALUES ($1,$2,$3,$4,'chat') RETURNING id", [String(i.title).slice(0, 200), i.notes ?? '', i.dueInDays !== undefined ? addDays(today(), Number(i.dueInDays)) : null, a.mapId ?? null]))!.id);
          result = { message: `已添加 ${a.items.length} 个待办`, href: '/tasks', created: { table: 'tasks', ids: created, at: new Date().toISOString() } };
        } else if (proposal.kind === 'add_map_nodes') {
          const map = await one<MapRow>(c, 'SELECT * FROM maps WHERE id=$1', [a.mapId]);
          if (!map) throw notFound('地图');
          const parent = a.parentId ?? (await one<{ id: string }>(c, 'SELECT id FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [map.id]))?.id;
          if (!parent) throw notFound('地图节点');
          const created = await insertDraft(db, map.id, map.kind as MapKind, parent, a.items.flatMap((i: any, n: number) => [{ ref: `c${n}`, parent: 'root', kind: '', title: String(i.title), summary: i.summary ?? '' }, ...(Array.isArray(i.children) ? i.children : []).map((ch: any, k: number) => ({ ref: `c${n}_${k}`, parent: `c${n}`, kind: '', title: String(ch.title), summary: ch.summary ?? '' }))]), [], c);
          result = { message: `已添加 ${created.length} 个节点`, href: `/maps/${map.id}` };
        } else if (proposal.kind === 'update_workflow') {
          result = await applyWorkflow(c, a);
        } else if (proposal.kind === 'update_scout') {
          const current = await one<WorkflowRow>(c, "SELECT * FROM workflows WHERE id=$1 AND role='scout' FOR UPDATE", [a.id]);
          if (!current) throw notFound('斥候');
          if (a.focusNodeId && !(await one(c, 'SELECT 1 FROM map_nodes WHERE id=$1 AND map_id=$2', [a.focusNodeId, current.map_id]))) throw notFound('关注的节点');
          const scout = { ...current.scout, ...(a.mission !== undefined ? { mission: a.mission } : {}), ...(a.focusNodeId ? { focusNodeId: a.focusNodeId } : {}) };
          await c.query('UPDATE workflows SET scout=$2, name=$3, updated_at=clock_timestamp() WHERE id=$1', [a.id, JSON.stringify(scout), a.name ?? current.name]);
          result = { message: `已更新斥候「${a.name ?? current.name}」`, href: `/workflows/${a.id}` };
        } else if (proposal.kind === 'add_date') {
          const payload = a.kind === 'anniversary'
            ? { title: a.title, kind: 'anniversary', meta: { since: a.since } }
            : { title: a.title, kind: 'deadline', dueDate: a.date, notes: a.timezoneUnresolved ? `原文：${a.original}；时区 ${a.originalZone} 未换算，日期和时间仍是来源原值 ${a.date} ${a.time}` : a.original ? `原文：${a.original}，北京时间 ${a.date} ${a.time}` : '', meta: { time: a.time, ...(a.timezoneUnresolved ? { timezoneUnresolved: true, originalZone: a.originalZone, timezoneSourceNote: `来源时区 ${a.originalZone} 未识别，未换算；日期和时间按来源原值保存` } : {}) } };
          const task = await createTask(c, payload);
          result = { message: '已添加', href: '/tasks?view=dates', created: { table: 'tasks', ids: [task.id], at: new Date().toISOString() } };
        } else if (proposal.kind === 'set_kit') {
          await configureKitInTransaction(c, a.kit, { enabled: a.enabled, config: a.config });
          result = { message: a.enabled ? '已开启，待办已经排好' : '已关闭', href: '/tasks?view=kits' };
        } else if (proposal.kind === 'create_invest_map') {
          let portfolioId: string | undefined;
          if (a.mode === 'portfolio') {
            const p = await one<{ id: string }>(c, 'SELECT id FROM invest_portfolios WHERE name=$1 ORDER BY created_at DESC LIMIT 1', [a.portfolio]);
            portfolioId = p?.id ?? (await one<{ id: string }>(c, 'INSERT INTO invest_portfolios(name) VALUES ($1) RETURNING id', [a.portfolio]))!.id;
          }
          const map = await createInvestmentMapInTransaction(c, { mode: a.mode, symbol: a.symbol, symbols: a.symbols, peers: a.peers, portfolioId });
          result = { message: `已创建投资分析「${map.title}」`, href: `/maps/${map.id}` };
        } else if (proposal.kind === 'set_health_goal') {
          result = await applyHealthGoal(c, a);
        } else {
          const day = a.date === undefined || a.date === null || a.date === '' ? today() : a.date;
          if (typeof day !== 'string' || !isCalendarDate(day)) throw new HttpError(400, 'INVALID_DATE', '指定日期无效，请修改日期后重新应用');
          if (proposal.kind === 'log_money') {
            if (!Number.isFinite(a.amount) || !(a.amount > 0)) throw new HttpError(400, 'INVALID_AMOUNT', '记账金额必须是有限的正数');
            validateJournalData('money', { amount: a.amount, direction: a.direction });
            const label = ({ spend: '花钱', save: '攒钱', invest: '定投' } as Record<string, string>)[a.direction];
            created.push((await one<{ id: string }>(c, "INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'money',$2,'',$3) RETURNING id", [day, a.title || `${label}${a.category ? ` · ${a.category}` : ''} ${a.amount} 元`, JSON.stringify({ direction: a.direction, amount: a.amount, category: a.category ?? '', source: 'chat' })]))!.id);
            result = { message: '已记账', href: '/journal', created: { table: 'journal_entries', ids: created, at: new Date().toISOString() } };
          } else {
            const d = a.data ?? {};
            if (a.kind === 'weight' || a.kind === 'water') {
              const { saveMetrics } = await import('../health/imports.js');
              await saveMetrics(db, [{ metric: a.kind === 'weight' ? 'weight_kg' : 'water_ml', value: Number(a.kind === 'weight' ? d.kg : d.ml), day, source: 'manual', recordedAt: new Date().toISOString(), add: a.kind === 'water' }], c);
            } else {
              let data = d;
              validateJournalData(a.kind, data);
              if (a.kind === 'workout' && d.minutes && d.kcal == null) {
                const { workoutKcal } = await import('../health/model.js');
                const { getProfile } = await import('./health.js');
                const profile = await getProfile(c);
                const weightKg = profile.weightKg ?? 65;
                if (Number.isFinite(weightKg) && weightKg > 0) {
                  const kcal = workoutKcal(d.activity ?? 'other', Number(d.minutes), Number(d.intensity ?? 3), weightKg);
                  if (Number.isFinite(kcal) && kcal >= 0) data = { ...d, kcal, kcalEstimate: { method: 'MET', weightKg, weightSource: profile.weightKg == null ? 'reference' : 'profile' } };
                }
              }
              validateJournalData(a.kind, data);
              await retainAsset(c, data);
              created.push((await one<{ id: string }>(c, 'INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,$2,$3,$4) RETURNING id', [day, a.kind, a.title ?? '', JSON.stringify(data)]))!.id);
            }
            // Weight and water go into daily metrics (water adds to the day's total), which cannot be withdrawn one entry at a time.
            result = { message: '已记录', href: '/health', ...(created.length ? { created: { table: 'journal_entries' as const, ids: created, at: new Date().toISOString() } } : {}) };
          }
        }
        return saveProposal(message, index, { ...proposal, status: 'applied', result }, c);
      });
      if (proposal.kind === 'update_workflow') {
        const current = await one<WorkflowRow>(db, 'SELECT * FROM workflows WHERE id=$1', [proposal.args.id]);
        if (current) {
          try { await engine.schedule(current); }
          catch { throw new HttpError(503, 'SCHEDULE_PENDING', '流程修改已保存，但定时计划未能启动，请重试应用以重新连接计划'); }
        }
      }
      return applied;
    }
    if (proposal.kind === 'create_workflow') {
      if (proposal.status !== 'pending' && proposal.status !== 'applied') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
      // Model generation does not hold a database lock. Creation and its receipt commit together.
      // A previewed draft is what the user looked at; apply exactly that one instead of generating again.
      const draft = proposal.status === 'pending' ? proposal.args.draft ?? await composeWorkflow(ai, engine, proposal.args.description) : null;
      if (draft?.graph.nodes.some((node) => node.id === 'input')) {
        throw new HttpError(400, 'WORKFLOW_INVALID', '节点 ID「input」是输入作用域的保留名称，请更换');
      }
      const applied = await tx(db, async (c) => {
        const { message, proposal, index } = await loadProposal(params, c, true);
        if (proposal.status === 'applied') return toMessage(message);
        if (proposal.status !== 'pending' || !draft) throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
        const enabled = draft.trigger.type === 'schedule' && !engine.validate(draft.graph, { mapId: null }).length;
        const row = await one<WorkflowRow>(c, "INSERT INTO workflows(name,description,icon,graph,trigger,inputs,enabled) VALUES ($1,$2,'sparkles',$3,$4,$5,$6) RETURNING *",
          [draft.name.slice(0, 80), draft.description, JSON.stringify(draft.graph), JSON.stringify(draft.trigger), JSON.stringify(draft.inputs), enabled]);
        const result = { message: `已创建流程「${row!.name}」${enabled ? '，已按计划启用' : draft.trigger.type === 'schedule' ? '，有问题需修复后才能启用' : ''}`, href: `/workflows/${row!.id}` };
        return saveProposal(message, index, { ...proposal, status: 'applied', result }, c);
      });
      const href = applied.proposals[index]?.result?.href;
      const workflowId = href?.match(/^\/workflows\/([0-9a-f-]{36})$/i)?.[1];
      if (workflowId) {
        const current = await one<WorkflowRow>(db, 'SELECT * FROM workflows WHERE id=$1', [workflowId]);
        if (current) {
          try { await engine.schedule(current); }
          catch { throw new HttpError(503, 'SCHEDULE_PENDING', '流程已创建，但定时计划未能连接，请重试应用以重新连接计划'); }
        }
      }
      return applied;
    }
    if (proposal.status === 'applied') return toMessage(message);
    if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
    const a = proposal.args;
    if (proposal.kind === 'create_map') {
      await generateMap(db, ai, { kind: a.kind, prompt: a.prompt, ...(a.kind === 'mind' ? {} : { reality: Boolean(a.reality), ...(a.kind === 'knowledge' && a.reality ? { web: true } : {}) }) }, async (c, map) => {
        const { message, proposal, index } = await loadProposal(params, c, true);
        if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
        await saveProposal(message, index, { ...proposal, status: 'applied', result: { message: `已创建地图「${map.title}」${a.kind !== 'mind' ? '，生成进度可以在地图中查看' : ''}`, href: `/maps/${map.id}` } }, c);
      });
      return toMessage((await loadProposal(params)).message);
    }
    if (proposal.kind === 'research_reality') {
      await startMapReality(db, ai, a.mapId, {}, async (c, map) => {
        const { message, proposal, index } = await loadProposal(params, c, true);
        if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
        await saveProposal(message, index, { ...proposal, status: 'applied', result: { message: '调研请求已登记，进度和结果可以在地图中查看', href: `/maps/${map.id}` } }, c);
      });
      return toMessage((await loadProposal(params)).message);
    }
    if (proposal.kind === 'run_workflow') {
      const runId = await engine.start(a.id, { input: a.input, trigger: 'manual', requestKey: `chat:${message.id}:${index}` });
      return tx(db, async (c) => {
        const { message, proposal, index } = await loadProposal(params, c, true);
        if (proposal.status === 'applied') return toMessage(message);
        if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
        return saveProposal(message, index, { ...proposal, status: 'applied', result: { message: '运行已登记，完成后结果会出现在收件箱', href: `/workflows/${a.id}?run=${runId}` } }, c);
      });
    }
    if (proposal.kind === 'create_scout') {
      // Keep the created identity even if schedule registration or the first run must be retried.
      const prepared = await tx(db, async (c) => {
        const { message, proposal, index } = await loadProposal(params, c, true);
        if (proposal.status === 'applied') return toMessage(message);
        if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
        if (proposal.result?.href?.match(/^\/workflows\/[0-9a-f-]{36}$/i)) return toMessage(message);
        const a = resolveMapFrom(message, proposal.args);
        const row = await createScout(c, engine, a.mapId, { templateId: a.templateId, focusNodeId: a.focusNodeId, mission: a.mission, schedule: a.schedule, name: a.name }, false);
        return saveProposal(message, index, { ...proposal, result: { message: `已创建斥候「${row.name}」，可继续处理首次运行结果`, href: `/workflows/${row.id}` } }, c);
      });
      if (prepared.proposals[index]?.status === 'applied') return prepared;
      const workflowId = prepared.proposals[index]?.result?.href?.match(/^\/workflows\/([0-9a-f-]{36})$/i)?.[1];
      if (!workflowId) throw new HttpError(409, 'SCOUT_CREATION_PENDING', '斥候创建结果尚未登记，请重试');
      const row = await one<WorkflowRow>(db, "SELECT * FROM workflows WHERE id=$1 AND role='scout'", [workflowId]);
      if (!row) throw notFound('斥候');
      await engine.schedule(row);
      const runId = await engine.start(row.id, { input: a.input ?? {}, trigger: 'chat-scout', requestKey: `chat:${message.id}:${index}` });
      return tx(db, async (c) => {
        const { message, proposal, index } = await loadProposal(params, c, true);
        if (proposal.status === 'applied') return toMessage(message);
        if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
        return saveProposal(message, index, { ...proposal, status: 'applied', result: { message: `已派出并启动斥候「${row.name}」`, href: `/workflows/${row.id}?run=${runId}` } }, c);
      });
    }
    if (proposal.kind === 'use_template') {
      // Persist the created identity before enabling or starting it. A retry can
      // then resume the follow-up without creating a second workflow.
      let workflowId = proposal.result?.href?.match(/^\/workflows\/([0-9a-f-]{36})$/i)?.[1];
      let workflowName: string | undefined;
      try {
        if (!workflowId) {
          checkWorkflowBudget({ templateId: a.templateId });
          const template = workflowTemplates.find((item) => item.id === a.templateId);
          if (!template) throw notFound('模板');
          const staged = await tx(db, async (c) => {
            const { message, proposal, index } = await loadProposal(params, c, true);
            if (proposal.status === 'applied') return { message: toMessage(message), workflowId: null, workflowName: null };
            if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
            const stagedId = proposal.result?.href?.match(/^\/workflows\/([0-9a-f-]{36})$/i)?.[1];
            if (stagedId) return { message: toMessage(message), workflowId: stagedId, workflowName: undefined };
            const wf = await one<WorkflowRow>(c, 'INSERT INTO workflows(name,description,icon,graph,trigger,inputs,template_id,enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,false) RETURNING *',
              [template.name, template.description, template.icon, JSON.stringify(template.graph), JSON.stringify(template.trigger), JSON.stringify(template.inputs), template.id]);
            if (!wf) throw notFound('工作流');
            const stagedMessage = await saveProposal(message, index, { ...proposal, result: { message: `已创建「${wf.name}」，正在完成后续设置`, href: `/workflows/${wf.id}` } }, c);
            return { message: stagedMessage, workflowId: wf.id, workflowName: wf.name };
          });
          if (!staged.workflowId) return staged.message;
          workflowId = staged.workflowId;
          workflowName = staged.workflowName ?? undefined;
        }
        const wf = await one<WorkflowRow>(db, 'SELECT * FROM workflows WHERE id=$1', [workflowId]);
        if (!wf) throw notFound('流程');
        workflowName = wf.name;
        let result: { message: string; href: string };
        if (a.scheduled) {
          const inputs = (Array.isArray(wf.inputs) ? wf.inputs : []).map((i: { key: string; default?: string }) => (a.inputs?.[i.key] ? { ...i, default: a.inputs[i.key] } : i));
          const saved = await app.inject({ method: 'PUT', url: `/api/workflows/${wf.id}`, payload: { name: wf.name, description: wf.description, icon: wf.icon, graph: wf.graph, trigger: wf.trigger, inputs, enabled: true }, remoteAddress: '127.0.0.1' });
          if (saved.statusCode >= 400) throw new HttpError(saved.statusCode, saved.json().error?.code ?? 'FAILED', saved.json().error?.message ?? '流程已创建，但没有启用成功');
          result = { message: saved.json().enabled ? `已启用「${wf.name}」，会按计划自动运行` : `已创建「${wf.name}」，但还有问题需要修复后才能启用`, href: `/workflows/${wf.id}` };
        } else {
          const runId = await engine.start(wf.id, { input: a.inputs ?? {}, trigger: 'manual', requestKey: `chat:${message.id}:${index}` });
          result = { message: `已开始运行「${wf.name}」，结果会发到收件箱`, href: `/workflows/${wf.id}?run=${runId}` };
        }
        return tx(db, async (c) => {
          const { message, proposal, index } = await loadProposal(params, c, true);
          if (proposal.status === 'applied') return toMessage(message);
          if (proposal.status !== 'pending') throw new HttpError(409, 'ALREADY_HANDLED', '这个操作已经处理过了');
          return saveProposal(message, index, { ...proposal, status: 'applied', result }, c);
        });
      } catch (error) {
        // Keep the staged receipt and pending status so the same follow-up can be retried.
        const { message: currentMessage, proposal: currentProposal, index: currentIndex } = await loadProposal(params);
        if (currentProposal.status === 'applied') return toMessage(currentMessage);
        if (currentProposal.status !== 'pending') throw error;
        const savedHref = currentProposal.result?.href;
        const retryWorkflowId = savedHref?.match(/^\/workflows\/([0-9a-f-]{36})$/i)?.[1] ?? workflowId;
        const retryHref = savedHref?.match(/^\/workflows\/[0-9a-f-]{36}$/i) ? savedHref : retryWorkflowId ? `/workflows/${retryWorkflowId}` : undefined;
        const savedResult = { ...currentProposal.result };
        delete savedResult.href;
        return saveProposal(currentMessage, currentIndex, {
          ...currentProposal,
          result: {
            ...savedResult,
            message: retryWorkflowId ? `已创建「${workflowName ?? '流程'}」，后续设置未完成：${(error as Error).message}。请重试应用。` : (error as Error).message,
            ...(retryHref ? { href: retryHref } : {}),
          },
        });
      }
    }
    let result: { message: string; href?: string };
    try {
      switch (proposal.kind) {
        case 'run_invest_analysis': {
          const res = await app.inject({ method: 'POST', url: `/api/invest/maps/${a.mapId}/analysis`, headers: { 'idempotency-key': `chat:${message.id}:${index}` }, payload: { question: a.question || undefined, sunxue: a.sunxue }, remoteAddress: '127.0.0.1' });
          const body = res.json();
          if (res.statusCode >= 400) throw new HttpError(res.statusCode, body.error?.code ?? 'FAILED', body.error?.message ?? '启动失败');
          result = { message: '深度分析请求已登记，运行状态和结论会写回地图', href: `/maps/${a.mapId}` };
          break;
        }
        // These three go through the same routes the pages use, so validation, repeat handling and locking are the same.
        case 'record_belief': {
          const res = await app.inject({ method: 'POST', url: '/api/beliefs', payload: { statement: a.statement, basis: a.basis ?? '', conditions: a.conditions, confidence: a.confidence, probability: a.probability ?? null, recheckOn: a.recheckOn ?? null, source: 'chat', sourceRef: { messageId: message.id, conversationId: message.conversation_id } }, remoteAddress: '127.0.0.1' });
          if (res.statusCode >= 400) throw new HttpError(res.statusCode, res.json().error?.code ?? 'FAILED', res.json().error?.message ?? '没有记上');
          result = { message: '已记进判断簿，到期会提醒你复查', href: '/beliefs' };
          break;
        }
        case 'review_belief': {
          const res = await app.inject({ method: 'POST', url: `/api/beliefs/${a.beliefId}/review`, payload: { verdict: a.verdict, outcome: a.outcome, ...(a.revisedTo ? { revisedTo: a.revisedTo } : {}), ...(a.nextRecheckOn ? { nextRecheckOn: a.nextRecheckOn } : {}) }, remoteAddress: '127.0.0.1' });
          if (res.statusCode >= 400) throw new HttpError(res.statusCode, res.json().error?.code ?? 'FAILED', res.json().error?.message ?? '没有复查成功');
          result = { message: a.verdict === 'refuted' ? '记下了：这条判断被推翻' : a.verdict === 'revised' ? '已修正，旧判断保留在记录里' : a.verdict === 'confirmed' ? '记下了：这条判断对了' : '已复查，仍然成立', href: '/beliefs' };
          break;
        }
        case 'handle_inbox': {
          const done: string[] = [], failed: string[] = [];
          let created = 0;
          for (const i of Array.isArray(a.items) ? a.items : []) {
            if (i.action === 'task') {
              const t = await app.inject({ method: 'POST', url: '/api/tasks', payload: { title: i.task, ...(i.dueInDays !== undefined ? { dueDate: addDays(today(), i.dueInDays) } : {}) }, remoteAddress: '127.0.0.1' });
              if (t.statusCode >= 400) { failed.push(String(i.title)); continue; }
              created++;
            }
            const r = await app.inject({ method: 'PATCH', url: `/api/inbox/${i.inboxId}`, payload: { read: true }, remoteAddress: '127.0.0.1' });
            (r.statusCode >= 400 ? failed : done).push(String(i.title));
          }
          if (!done.length) throw new HttpError(409, 'INBOX_UNCHANGED', `没有处理成：${failed.join('、') || '没有消息'}（可能已经被删除）`);
          result = { message: `已处理 ${done.length} 条消息${created ? `，新建 ${created} 个待办` : ''}${failed.length ? `；${failed.length} 条没有处理成：${failed.join('、')}` : ''}`, href: created ? '/tasks' : '/inbox' };
          break;
        }
        case 'log_workout': {
          const res = await app.inject({ method: 'POST', url: '/api/health/workouts', payload: a, remoteAddress: '127.0.0.1' });
          if (res.statusCode >= 400) throw new HttpError(res.statusCode, res.json().error?.code ?? 'FAILED', res.json().error?.message ?? '没有记上');
          result = { message: `已记录训练「${res.json().title}」`, href: '/health?tab=training' };
          break;
        }
        case 'check_training': {
          const res = await app.inject({ method: 'PUT', url: `/api/training/${today()}/${a.item}`, payload: { done: true, note: a.note }, remoteAddress: '127.0.0.1' });
          if (res.statusCode >= 400) throw new HttpError(res.statusCode, res.json().error?.code ?? 'FAILED', res.json().error?.message ?? '没有勾上');
          result = { message: '已勾选今天的这一项', href: '/' };
          break;
        }
        case 'mark_learned': {
          const res = await app.inject({ method: 'PATCH', url: `/api/maps/${a.mapId}/nodes/${a.nodeId}`, payload: { status: 'done' }, remoteAddress: '127.0.0.1' });
          if (res.statusCode >= 400) throw new HttpError(res.statusCode, res.json().error?.code ?? 'FAILED', res.json().error?.message ?? '没有标记成功');
          result = { message: `已把「${a.title}」标记为学完`, href: `/maps/${a.mapId}?node=${a.nodeId}` };
          break;
        }
        case 'write_journal': {
          // One mood per day, as on the journal page: a second one for the same day replaces the first instead of
          // leaving two entries of which only one would be read.
          if (a.kind === 'mood') {
            const day = a.date || today();
            const moodTitle = `心情：${['', '很差', '不太好', '一般', '不错', '很好'][a.mood]}`;
            const existing = await one<{ id: string; data: Record<string, unknown>; body: string }>(db, "SELECT id, data, body FROM journal_entries WHERE entry_date=$1 AND kind='mood' ORDER BY created_at LIMIT 1", [day]);
            if (existing) {
              const res = await app.inject({ method: 'PATCH', url: `/api/journal/${existing.id}`, payload: { title: moodTitle, data: { ...existing.data, mood: a.mood }, ...(a.body ? { body: existing.body ? `${existing.body}\n${a.body}` : a.body } : {}) }, remoteAddress: '127.0.0.1' });
              if (res.statusCode >= 400) throw new HttpError(res.statusCode, res.json().error?.code ?? 'FAILED', res.json().error?.message ?? '没有记上');
              // The earlier note is kept and the new one added after it: replacing it could not be undone (review, 2026-11-17).
              result = { message: '已更新这一天的心情', href: '/journal' };
              break;
            }
            a.title = a.title || moodTitle;
          }
          const res = await app.inject({ method: 'POST', url: '/api/journal', payload: { kind: a.kind, title: a.title ?? '', body: a.body ?? '', data: a.kind === 'mood' ? { mood: a.mood } : {}, ...(a.date ? { date: a.date } : {}) }, remoteAddress: '127.0.0.1' });
          if (res.statusCode >= 400) throw new HttpError(res.statusCode, res.json().error?.code ?? 'FAILED', res.json().error?.message ?? '没有记上');
          // The receipt lets 「撤销」 remove exactly this entry.
          result = { message: a.kind === 'mood' ? '已记录心情' : '已写进日记', href: '/journal', created: { table: 'journal_entries', ids: [res.json().id], at: new Date().toISOString() } } as typeof result;
          break;
        }
        case 'update_tasks': {
          const done: string[] = [], failed: string[] = [];
          for (const i of Array.isArray(a.items) ? a.items : []) {
            // Deleting a missing to-do and completing a finished one both answer 200; neither is a change this
            // proposal made, so the current state is checked first and such items are reported as not changed.
            const current = await one<{ status: string }>(db, 'SELECT status FROM tasks WHERE id=$1', [i.taskId]);
            if (!current || current.status !== 'todo') { failed.push(String(i.title)); continue; }
            const res = i.action === 'drop'
              ? await app.inject({ method: 'DELETE', url: `/api/tasks/${i.taskId}`, remoteAddress: '127.0.0.1' })
              : await app.inject({ method: 'PATCH', url: `/api/tasks/${i.taskId}`, payload: i.action === 'done' ? { status: 'done' } : i.action === 'set' ? { ...(i.important !== undefined ? { priority: i.important ? 1 : 0 } : {}), ...(i.value ? { meta: { value: i.value } } : {}) } : { dueDate: i.dueDate }, remoteAddress: '127.0.0.1' });
            (res.statusCode >= 400 ? failed : done).push(String(i.title));
          }
          if (!done.length) throw new HttpError(409, 'TASKS_UNCHANGED', `没有改成：${failed.join('、') || '没有待办'}（可能已经被删除或完成）`);
          result = { message: `已处理 ${done.length} 个待办${failed.length ? `；${failed.length} 个没有改成：${failed.join('、')}` : ''}`, href: '/tasks' };
          break;
        }
        case 'generate_brief': {
          const res = await app.inject({ method: 'POST', url: '/api/brief/generate', headers: { 'idempotency-key': `chat:${message.id}:${index}` }, payload: {}, remoteAddress: '127.0.0.1' });
          if (res.statusCode >= 400) throw new HttpError(res.statusCode, 'BRIEF_FAILED', res.json().error?.message ?? '生成失败');
          result = { message: '日报生成请求已登记，可以查看这一期的内容和状态', href: '/maps/brief' };
          break;
        }
        default:
          throw new HttpError(400, 'UNKNOWN', '未知操作');
      }
    } catch (error) {
      // Durable operation identities make retry safe even when response/receipt delivery failed.
      if (proposal.kind === 'generate_brief' || proposal.kind === 'run_invest_analysis') throw error;
      return saveProposal(message, index, { ...proposal, status: 'failed', result: { message: (error as Error).message } });
    }
    return saveProposal(message, index, { ...proposal, status: 'applied', result });
  };

  const withProposalWork = async (params: unknown, work: () => Promise<unknown>) => {
    const { message: initial } = await loadProposal(params);
    const conversationId = initial.conversation_id;
    const lockKey = `sunos:chat-conversation:${conversationId}`;
    const client = await db.connect();
    let locked = false;
    let discard = false;
    try {
      // Hold a shared session lock across the entire apply, including
      // non-transactional side effects. Delete takes the exclusive transaction lock.
      await client.query('SELECT pg_advisory_lock_shared(hashtextextended($1, 0))', [lockKey]);
      locked = true;
      // The first read only discovers the lock key. Re-read after acquiring it:
      // delete may have committed between that read and lock acquisition.
      const { message, index } = await loadProposal(params, client);
      if (message.conversation_id !== conversationId) throw notFound('操作');
      const key = `${message.id}:${index}`;
      if (deletingConversations.has(conversationId) || activeProposals.has(key)) throw new HttpError(409, 'PROPOSAL_BUSY', '这项操作正在处理，请稍后查看结果');
      activeProposals.add(key);
      conversationWork.set(conversationId, (conversationWork.get(conversationId) ?? 0) + 1);
      try { return await work(); }
      finally {
        activeProposals.delete(key);
        const remaining = (conversationWork.get(conversationId) ?? 1) - 1;
        if (remaining) conversationWork.set(conversationId, remaining); else conversationWork.delete(conversationId);
      }
    } finally {
      if (locked) {
        try { await client.query('SELECT pg_advisory_unlock_shared(hashtextextended($1, 0))', [lockKey]); }
        catch { discard = true; }
      }
      client.release(discard);
    }
  };
  const executeProposal = (params: unknown) => withProposalWork(params, () => applyProposal(params));
  app.post('/api/chat/messages/:id/proposals/:index/apply', async (req) => executeProposal(req.params));
};
