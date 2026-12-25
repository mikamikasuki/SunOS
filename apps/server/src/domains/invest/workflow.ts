/** Investment workflow steps and templates for the shared workflow engine. */
import { addUsage, type AiService, type Usage } from '../../ai/index.js';
import { one, rows, tx, type Db, type Queryable } from '../../db.js';
import { insertDraft, type MapRow } from '../../maps/service.js';
import { renderText } from '../../workflows/template.js';
import { chain, type WorkflowTemplate } from '../../workflows/templates.js';
import type { NodeContext, NodeType } from '../../workflows/types.js';
import { analyzeAsset, sectionLabels, type SectionId } from './analysis/asset.js';
import { displayText, roles, runRole, synthesize, type RoleId, type RoleOutput } from './analysis/roles.js';
import { strategyAnalysis } from './analysis/strategy.js';
import { parseFilters, screen } from './analysis/screen.js';
import { strategyNames } from './quant/options.js';
import { getInvestSettings, InvestData } from './data.js';
import { FactSheet } from './facts.js';
import { analyzePortfolio, privatize, type HoldingRow } from './portfolio/analyze.js';
import { prepareThesisCheck, findFact, type ThesisCheckResult } from './theses.js';
import { localAction, localActionResult } from '../../workflows/local-effects.js';

const o = (key: string, label: string, kind: 'text' | 'list' | 'number' | 'object' | 'boolean' = 'text') => ({ key, label, kind });
const modelField = { key: 'model', label: '使用的模型', type: 'model' as const, help: '不选则使用「设置 → 默认模型」' };
const sumUsage = (us: Usage[]) => us.reduce<Usage>((a, u) => addUsage(a, u), { inputTokens: 0, outputTokens: 0, costUsd: 0 });
const ids = (v: unknown) => String(v ?? '').split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
const text = (ctx: NodeContext, key: string) => renderText(String(ctx.node.config[key] ?? ''), ctx.scope).trim();
const shareRatiosFor = (ctx: NodeContext): Record<string, number> => {
  const raw = ctx.node.config.shareRatios;
  if (raw == null || raw === '') return {};
  const value: unknown = typeof raw === 'string' ? JSON.parse(renderText(raw, ctx.scope)) : raw;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('股本换算需要按标的代码填写比例');
  return Object.fromEntries(Object.entries(value).map(([symbol, ratio]) => [symbol, typeof ratio === 'string' ? Number(renderText(ratio, ctx.scope)) : typeof ratio === 'number' ? ratio : NaN]));
};


/** Facts carried between steps: any upstream step output with a `facts` sheet. */
function sheetFrom(ctx: NodeContext, from: string) {
  const out = ctx.scope[from];
  if (!out?.facts) throw new Error(`上游步骤「${from}」没有事实表输出`);
  return FactSheet.fromJSON(out.facts);
}

function summaryText(sheet: FactSheet, sections: { label: string; available: boolean; reason?: string }[]) {
  return [`${sheet.subject}：${sheet.facts.length} 项数据`, ...sections.map((s) => `- ${s.label}：${s.available ? '可用' : `不可用（${s.reason}）`}`), sheet.missing.length ? `缺失：${sheet.missing.slice(0, 12).map((m) => m.label).join('、')}` : ''].filter(Boolean).join('\n');
}

const roleOptions = (Object.entries(roles) as [RoleId, { label: string }][]).map(([value, r]) => ({ value, label: r.label }));

export function investNodeTypes(db: Db, ai: AiService): NodeType[] {
  return [
    {
      type: 'invest_asset', label: '投资：标的数据', description: '取一个标的的行情、财报、期权、事件和宏观数据，用代码算出各项指标，生成带来源和日期的事实表。', category: 'data', icon: 'candlestick-chart',
      fields: [
        { key: 'shareRatios', label: '各标的股本换算', type: 'keyvalue', advanced: true, help: '标的代码 → 每份上市证券对应普通股数量；ADR/ADS按实际比例。' },
        { key: 'symbol', label: '标的代码', type: 'template', placeholder: '{{input.symbol}}，例如 AAPL、SPY、BTC、EUR/USD、黄金' },
        { key: 'sections', label: '要分析的板块', type: 'text', placeholder: '留空 = 该资产适用的全部板块；或填 snapshot,technical,fundamentals,valuation,options,events,macro,risk', advanced: true },
        { key: 'peers', label: '同行代码', type: 'template', placeholder: '{{input.peers}}，逗号分隔，最多 5 个', advanced: true },
        { key: 'benchmark', label: '基准', type: 'text', placeholder: '默认 SPY（加密默认 BTC）', advanced: true },
        { key: 'sharesPerUnit', label: '每份上市证券对应普通股数量', type: 'number', advanced: true, help: '普通股为1；ADR/ADS按发行文件中的实际比例。用于报表股本与上市报价换算。' },
      ],
      outputs: [o('text', '数据概览'), o('subject', '标的'), o('facts', '事实表', 'object'), o('missing', '缺失的数据', 'list')],
      run: async (ctx) => {
        const symbol = text(ctx, 'symbol');
        if (!symbol) throw new Error('没有填写标的代码');
        const data = await InvestData.create(db);
        const secs = ids(ctx.node.config.sections) as SectionId[];
        const a = await analyzeAsset(data, symbol, { sections: secs.length ? secs : undefined, peers: ids(text(ctx, 'peers')), benchmark: ctx.node.config.benchmark || undefined, sharesPerUnit: text(ctx, 'sharesPerUnit') ? Number(text(ctx, 'sharesPerUnit')) : undefined, shareRatios: shareRatiosFor(ctx) });
        const sections = a.sections.map((s) => ({ id: s.id, label: s.label, available: s.available, reason: s.reason }));
        return { output: { text: summaryText(a.sheet, sections), subject: a.asset.symbol, asset: a.asset, asOf: a.asOf, facts: a.facts, missing: a.facts.missing, sections, sources: a.sources } };
      },
    },
    {
      type: 'invest_compare', label: '投资：多标的对比', description: '对 2–5 个标的用同一口径计算收益、风险、估值和财务指标，生成并排的事实表。', category: 'data', icon: 'columns-3',
      fields: [{ key: 'symbols', label: '标的代码', type: 'template', placeholder: '{{input.symbols}}，逗号分隔' }, { key: 'shareRatios', label: '各标的股本换算', type: 'keyvalue', advanced: true }],
      outputs: [o('text', '数据概览'), o('facts', '事实表', 'object'), o('table', '对比表', 'object')],
      run: async (ctx) => {
        const symbols = ids(text(ctx, 'symbols')).slice(0, 5);
        if (symbols.length < 2) throw new Error('至少需要 2 个标的');
        const data = await InvestData.create(db);
        const merged = new FactSheet(symbols.join(' vs '));
        const table: Record<string, Record<string, string>> = {};
        const sections: { label: string; available: boolean; reason?: string }[] = [];
        for (const s of symbols) {
          const a = await analyzeAsset(data, s, { sections: ['snapshot', 'fundamentals', 'valuation', 'risk'], shareRatios: shareRatiosFor(ctx) });
          merged.merge(a.sheet.prefixed(a.asset.symbol));
          a.sections.forEach((x) => sections.push({ label: `${a.asset.symbol} ${x.label}`, available: x.available, reason: x.reason }));
          table[a.asset.symbol] = Object.fromEntries(a.facts.facts.filter((f) => /^(1Y 收益|近一年年化波动率|历史最大回撤|市盈率（最新财年）|市销率|最新财年净利率|近 3 年营收年复合增速|1 日 95% 历史 VaR)$/.test(f.label) || /^相对 .+ 的 beta$/.test(f.label)).map((f) => [f.label, f.display]));
        }
        return { output: { text: summaryText(merged, sections), subject: merged.subject, facts: merged.toJSON(), table } };
      },
    },
    {
      type: 'invest_portfolio', label: '投资：持仓数据', description: '读取一个本地组合，计算构成、集中度、风险、压力测试、收益和假设分析。发送给模型前按隐私设置换成权重和代号。', category: 'data', icon: 'briefcase',
      fields: [
        { key: 'portfolio', label: '组合', type: 'template', placeholder: '{{input.portfolio}}（组合 ID）' },
        { key: 'privacy', label: '发送给模型的内容', type: 'select', default: 'settings', options: [{ value: 'settings', label: '跟随投资设置' }, { value: 'weights', label: '只发权重' }, { value: 'weights_labels', label: '只发权重，代码换成代号' }, { value: 'full', label: '包含金额' }] },
      ],
      outputs: [o('text', '数据概览'), o('facts', '事实表（已按隐私处理）', 'object'), o('issues', '最重要的问题', 'list')],
      run: async (ctx) => {
        const id = text(ctx, 'portfolio');
        const p = await one<{ id: string; name: string; base_currency: string; benchmark: string }>(db, 'SELECT * FROM invest_portfolios WHERE id::text=$1 OR name=$1', [id]);
        if (!p) throw new Error('找不到这个组合');
        const holdings = await rows<HoldingRow>(db, 'SELECT * FROM invest_holdings WHERE portfolio_id=$1', [p.id]);
        if (!holdings.length) throw new Error('组合里还没有持仓');
        const data = await InvestData.create(db);
        const a = await analyzePortfolio(data, p, holdings);
        const settings = await getInvestSettings(db);
        const mode = ctx.node.config.privacy ?? 'settings';
        const privacy = mode === 'settings' ? settings.privacy : { weightsOnly: mode !== 'full', hideTickers: mode === 'weights_labels' };
        const priv = privatize(a.sheet, holdings.map((h) => h.symbol), privacy);
        return { output: { text: summaryText(priv.sheet, []), subject: priv.sheet.subject, facts: priv.sheet.toJSON(), issues: a.issues.map((i) => priv.reveal(i.title)), labels: priv.labels, privacy } };
      },
    },
    {
      type: 'invest_options', label: '投资：期权策略', description: '按策略名称或自定义腿构建期权组合，用期权链中间价（没有时用 BSM 模型价）计算盈亏平衡、最大盈亏、盈利概率、希腊值和情景表。', category: 'data', icon: 'sigma',
      fields: [
        { key: 'symbol', label: '标的代码', type: 'template', placeholder: '{{input.symbol}}' },
        { key: 'strategy', label: '策略', type: 'select', default: 'iron_condor', options: Object.entries(strategyNames).map(([value, label]) => ({ value, label })) },
        { key: 'strikes', label: '行权价', type: 'template', placeholder: '逗号分隔，留空按标的价格自动选', advanced: true },
        { key: 'expiry', label: '到期日', type: 'template', placeholder: 'YYYY-MM-DD，留空取最近一个 20 天以上的到期日', advanced: true },
      ],
      outputs: [o('text', '策略概览'), o('facts', '事实表', 'object')],
      run: async (ctx) => {
        const data = await InvestData.create(db);
        const r = await strategyAnalysis(data, { symbol: text(ctx, 'symbol'), strategy: ctx.node.config.strategy, strikes: ids(text(ctx, 'strikes')).map(Number).filter(Number.isFinite), expiry: text(ctx, 'expiry') || undefined });
        return { output: { text: `${r.strategyName}，${r.legs.length} 条腿，到期 ${r.expiry ?? '假设 30 天'}`, subject: r.sheet.subject, facts: r.facts, legs: r.legs } };
      },
    },
    {
      type: 'invest_screen', label: '投资：观察列表筛选', description: '对观察列表里的每个标的计算指标，按你写的条件筛选（例如「RSI(14) < 35；价格相对 200 日均线 > 0」）。', category: 'data', icon: 'filter',
      fields: [
        { key: 'symbols', label: '观察列表', type: 'template', placeholder: '{{input.symbols}}，逗号分隔' },
        { key: 'shareRatios', label: '各标的股本换算', type: 'keyvalue', advanced: true },
        { key: 'filters', label: '筛选条件', type: 'textarea', placeholder: '每行或用分号分隔一条：指标名 运算符 数值。指标名与事实表一致，例如：\nRSI(14) < 35\n价格相对 200 日均线 > 0\n市盈率（最新财年） < 25' },
      ],
      outputs: [o('text', '筛选结果'), o('matches', '符合条件的标的', 'list'), o('count', '符合条件的数量', 'number'), o('facts', '事实表', 'object')],
      run: async (ctx) => {
        const symbols = ids(text(ctx, 'symbols')).slice(0, 25);
        const { results, sheet } = await screen(await InvestData.create(db), symbols, parseFilters(String(ctx.node.config.filters ?? '')), shareRatiosFor(ctx));
        const matches = results.filter((r) => r.pass).map((r) => r.symbol);
        return { output: { text: results.map((r) => `${r.pass ? '✅' : '·'} ${r.symbol}：${r.error ? `数据不可用：${r.error}` : r.checks.map((c) => `${c.label} ${c.display ?? '缺失'}${c.ok === null ? '' : c.ok ? ' ✓' : ' ✗'}`).join('；')}`).join('\n'), matches, count: matches.length, results, facts: sheet.toJSON(), subject: sheet.subject } };
      },
    },
    {
      type: 'invest_analyst', label: '投资：AI 分析员', description: '一个分析角色（技术、基本面、估值、期权、宏观、风险、看多、看空、风险审查、事前验证、组合体检等）只用上游事实表写分析，自动检查每个数字的来源。', category: 'ai', icon: 'user-search',
      fields: [
        { key: 'role', label: '角色', type: 'select', default: 'fundamental', options: roleOptions },
        { key: 'from', label: '事实表来自', type: 'text', placeholder: '上游数据步骤的 ID，例如 asset' },
        { key: 'after', label: '参考这些角色的报告', type: 'text', placeholder: '上游分析步骤的 ID，逗号分隔（看多/看空/审查时填写）', advanced: true },
        { key: 'question', label: '用户关心的问题', type: 'template', placeholder: '{{input.question}}', advanced: true },
        modelField,
      ],
      outputs: [o('text', '分析'), o('ok', '是否通过来源检查', 'boolean')],
      run: async (ctx) => {
        const sheet = sheetFrom(ctx, (text(ctx, 'from') || 'asset'));
        const context = ids(text(ctx, 'after')).map((id) => ctx.scope[id]).filter((x) => x?.raw).map((x) => `## ${x.label}\n${x.raw}`).join('\n\n');
        const r = await runRole(ai, sheet, ctx.node.config.role as RoleId, { model: ctx.node.config.model ?? ctx.defaultModel, context: context || undefined, question: text(ctx, 'question') || undefined, signal: ctx.signal });
        if (r.error) throw new Error(r.error);
        const reveal = ctx.scope[(text(ctx, 'from') || 'asset')]?.labels ? (t: string) => Object.entries(ctx.scope[String(ctx.node.config.from)].labels as Record<string, string>).reduce((s, [sym, l]) => s.split(l).join(sym), t) : (t: string) => t;
        return { output: { role: r.role, label: r.label, raw: r.text, text: reveal(displayText(r.text)), ok: r.ok, provenance: r.provenance, writingScore: r.writingScore, removed: r.removed, attempts: r.attempts }, usage: r.usage, model: r.model };
      },
    },
    {
      type: 'invest_report', label: '投资：综合结论', description: '整合各分析角色的报告，写出条件式的综合判断、最关键的假设、会推翻结论的条件和跟踪清单；可写回投资地图并建立论点追踪。', category: 'ai', icon: 'file-check',
      fields: [
        { key: 'from', label: '事实表来自', type: 'text', placeholder: 'asset' },
        { key: 'reports', label: '要整合的分析步骤', type: 'text', placeholder: '逗号分隔的步骤 ID' },
        { key: 'question', label: '用户关心的问题', type: 'template', placeholder: '{{input.question}}', advanced: true },
        { key: 'saveToMap', label: '写回投资地图', type: 'boolean', default: true },
        { key: 'trackThesis', label: '建立论点追踪', type: 'boolean', default: true },
        modelField,
      ],
      outputs: [o('text', '完整报告'), o('headline', '一句话结论'), o('ok', '是否通过来源检查', 'boolean')],
      run: async (ctx) => {
        const saved = await localActionResult(db, ctx);
        if (saved) return saved;
        const from = (text(ctx, 'from') || 'asset');
        const sheet = sheetFrom(ctx, from);
        const reports: RoleOutput[] = ids(text(ctx, 'reports')).map((id) => ctx.scope[id]).filter((x) => x?.raw).map((x) => ({ role: x.role, label: x.label, text: x.raw } as RoleOutput));
        const s = await synthesize(ai, sheet, reports, { model: ctx.node.config.model ?? ctx.defaultModel, question: text(ctx, 'question') || undefined, signal: ctx.signal });
        const labels = ctx.scope[from]?.labels as Record<string, string> | undefined;
        const reveal = (t: string) => (labels ? Object.entries(labels).reduce((acc, [sym, l]) => acc.split(l).join(sym), t) : t);
        const syn = s.synthesis;
        const md = reveal(displayText([
          `## ${syn.headline}`, syn.summary, `### 最关键的假设\n${syn.keyAssumption}`,
          `### 条件式结论\n${syn.conditions.map((c) => `- 如果${c.if.replace(/^如果/, '')}，${c.then}`).join('\n')}`,
          `### 什么会推翻结论\n${syn.invalidation.map((i) => `- ${i.text}`).join('\n')}`,
          `### 跟踪清单\n${syn.watch.map((w) => `- ${w}`).join('\n')}`,
          ...reports.map((r) => `---\n\n## ${r.label}\n\n${r.text}`),
          sheet.missing.length ? `---\n\n### 缺失的数据\n${sheet.missing.map((m) => `- ${m.label}：${m.reason}`).join('\n')}` : '',
        ].filter(Boolean).join('\n\n')));
        return localAction(db, ctx, async (c) => {
          const mapId = ctx.workflow.mapId;
          let thesisId: string | null = null;
          if (mapId && ctx.node.config.saveToMap !== false) await writeAnalysisToMap(db, mapId, { headline: reveal(syn.headline), synthesis: syn, reports, reveal, markdown: md, facts: sheet.toJSON(), ok: s.ok }, c);
          if (ctx.node.config.trackThesis !== false && !labels && ctx.scope[from]?.asset) {
            const conditions = syn.invalidation.filter((i) => i.factLabel && i.op && i.value !== undefined && findFact(sheet.facts, i.factLabel)).map((i, k) => ({ id: `c${k + 1}`, ...i }));
            const t = await one<{ id: string }>(c, 'INSERT INTO invest_theses(map_id,symbol,title,thesis,evidence,conditions) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [mapId, ctx.scope[from].subject, reveal(syn.headline).slice(0, 200), reveal(displayText(syn.summary)), JSON.stringify(syn.conditions.map((c) => `如果${c.if}，${c.then}`)), JSON.stringify([...conditions, ...syn.invalidation.filter((i) => !conditions.some((c) => c.text === i.text)).map((i, k) => ({ id: `m${k + 1}`, text: i.text }))])]);
            thesisId = t!.id;
          }
          return { output: { text: md, headline: reveal(syn.headline), synthesis: syn, ok: s.ok, provenance: s.provenance, thesisId }, usage: s.usage };
        });
      },
    },
    {
      type: 'invest_thesis_check', label: '投资：检查论点', description: '重新计算指标，检查论点的证伪条件是否被触发；触发时发到收件箱。', category: 'data', icon: 'shield-check',
      fields: [{ key: 'thesis', label: '论点', type: 'template', placeholder: '论点 ID；留空检查全部进行中的论点' }],
      outputs: [o('text', '检查结果'), o('broken', '被触发的论点数', 'number')],
      run: async (ctx) => {
        const saved = await localActionResult(db, ctx);
        if (saved) return saved;
        const id = text(ctx, 'thesis');
        const list = id ? [{ id }] : await rows<{ id: string }>(db, "SELECT id FROM invest_theses WHERE status <> 'closed'");
        const data = await InvestData.create(db);
        const lines: string[] = [];
        let broken = 0;
        for (const t of list) {
          const itemContext = { ...ctx, node: { ...ctx.node, id: `${ctx.node.id}:thesis:${t.id}` } };
          let completed = await localActionResult(db, itemContext);
          if (!completed) {
            const prepared = await prepareThesisCheck(db, data, t.id);
            if (!prepared) continue;
            completed = await localAction(db, itemContext, async (c) => ({ output: await prepared.commit(c) }));
          }
          const r = completed.output as ThesisCheckResult;
          if (!r) continue;
          if (r.thesis.status === 'broken') broken++;
          lines.push(`${r.thesis.status === 'broken' ? '⚠️' : '✅'} ${r.thesis.symbol} · ${r.thesis.title}\n${r.check.results.map((x) => `  - ${x.text}：${x.detail}`).join('\n')}`);
        }
        return localAction(db, ctx, async () => ({ output: { text: lines.join('\n\n') || '没有进行中的论点', broken } }));
      },
    },
  ];
}

const kindFor: Partial<Record<RoleId, string>> = { bull: 'bull', bear: 'bear', review: 'risk', premortem: 'risk', risk: 'risk', valuation: 'valuation', macro: 'catalyst', earnings: 'catalyst', technical: 'evidence', fundamental: 'evidence', options: 'evidence', sunxue: 'evidence', compare: 'evidence', strategy: 'position', portfolio: 'position', stress: 'risk' };

/** Replace the map's latest-analysis branch with a thesis node and one node per role. */
export async function writeAnalysisToMap(db: Db, mapId: string, a: { headline: string; synthesis: any; reports: RoleOutput[]; reveal: (t: string) => string; markdown: string; facts: unknown; ok: boolean }, client?: Queryable) {
  const apply = async (c: Queryable) => {
    const map = await one<MapRow>(c, 'SELECT * FROM maps WHERE id=$1 FOR UPDATE', [mapId]);
    if (!map || map.kind !== 'invest') return;
    const root = await one<{ id: string }>(c, 'SELECT id FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [mapId]);
    if (!root) return;
    await c.query("DELETE FROM map_nodes WHERE map_id=$1 AND parent_id=$2 AND data->>'analysis'='latest'", [mapId, root.id]);
    const date = new Date().toISOString().slice(0, 10);
    const draft = [
      { ref: 'a', parent: 'root', kind: 'thesis', title: `AI 深度分析 · ${date}`, summary: a.headline, data: { analysis: 'latest', markdown: a.markdown, ok: a.ok } },
      { ref: 'k', parent: 'a', kind: 'thesis', title: '综合结论', summary: a.reveal(displayText(a.synthesis.summary)).slice(0, 2000) },
      ...a.reports.map((r, i) => ({ ref: `r${i}`, parent: 'a', kind: kindFor[r.role] ?? 'evidence', title: r.label, summary: a.reveal(displayText(r.text)).slice(0, 2000) })),
      ...a.synthesis.invalidation.slice(0, 6).map((x: any, i: number) => ({ ref: `x${i}`, parent: 'k', kind: 'risk', title: a.reveal(x.text).slice(0, 120), summary: '' })),
    ];
    await insertDraft(db, mapId, 'invest', root.id, draft as any, [], c);
    await c.query("UPDATE maps SET meta = jsonb_set(meta, '{invest,lastAnalysis}', $2::jsonb, true), updated_at=now() WHERE id=$1", [mapId, JSON.stringify({ at: new Date().toISOString(), headline: a.headline, markdown: a.markdown, ok: a.ok })]);
  };
  return client ? apply(client) : tx(db, apply);
}

// ---------- templates ----------

const trigger = { id: 'trigger', type: 'trigger', name: '开始', config: {}, col: 0 };
const analyst = (id: string, role: RoleId, col: number, row: number, extra: Record<string, unknown> = {}) => ({ id, type: 'invest_analyst', name: roles[role].label, col, row, config: { role, from: 'asset', question: '{{input.question}}', ...extra } });
const report = (col: number, reports: string[], from = 'asset', extra: Record<string, unknown> = {}) => ({ id: 'report', type: 'invest_report', name: '综合结论', col, config: { from, reports: reports.join(','), question: '{{input.question}}', saveToMap: true, trackThesis: true, ...extra } });
// `peers` only for templates that declare a peers input: it was hard-coded, and in 财报前瞻 and 事前验证 (no such input)
// it always rendered empty (run-time data-path audit, 2026-11-14).
const assetStep = (col = 1, sections?: string, withPeers = false) => ({ id: 'asset', type: 'invest_asset', name: '取数并计算', col, config: { symbol: '{{input.symbol}}', ...(withPeers ? { peers: '{{input.peers}}' } : {}), ...(sections ? { sections } : {}) } });
const symbolInput = { key: 'symbol', label: '标的代码', type: 'text' as const, required: true, default: 'AAPL' };
const question = { key: 'question', label: '你最关心的问题（可空）', type: 'textarea' as const };

export const investTemplates: WorkflowTemplate[] = [
  {
    id: 'invest-deep-dive', name: '单标的深度分析', icon: 'microscope', category: '投资',
    description: '取数并用代码计算八个板块，六位分析员并行解读，再由看多、看空研究员辩论、风险审查把关，最后写出条件式结论、证伪条件和跟踪清单。',
    trigger: { type: 'manual' }, inputs: [symbolInput, { key: 'peers', label: '同行代码（可空，逗号分隔）', type: 'text' }, question],
    graph: chain([
      trigger, assetStep(1, undefined, true),
      analyst('tech', 'technical', 2, -2.5), analyst('fund', 'fundamental', 2, -1.5), analyst('val', 'valuation', 2, -0.5), analyst('opt', 'options', 2, 0.5), analyst('macro', 'macro', 2, 1.5), analyst('risk', 'risk', 2, 2.5),
      analyst('bull', 'bull', 3, -0.5, { after: 'tech,fund,val,opt,macro,risk' }), analyst('bear', 'bear', 3, 0.5, { after: 'tech,fund,val,opt,macro,risk' }),
      analyst('review', 'review', 4, 0, { after: 'bull,bear' }),
      report(5, ['tech', 'fund', 'val', 'opt', 'macro', 'risk', 'bull', 'bear', 'review']),
    ], [['trigger', 'asset'], ...['tech', 'fund', 'val', 'opt', 'macro', 'risk'].flatMap((a) => [['asset', a], [a, 'bull'], [a, 'bear']] as [string, string][]), ['bull', 'review'], ['bear', 'review'], ['review', 'report']]),
  },
  {
    id: 'invest-compare', name: '多标的对比', icon: 'columns-3', category: '投资',
    description: '2–5 个标的放在同一口径下比较收益、风险、估值和财务质量，写出各自优势、风险和在什么条件下哪个更合适。',
    trigger: { type: 'manual' }, inputs: [{ key: 'symbols', label: '标的代码（逗号分隔）', type: 'text', required: true, default: 'AAPL,MSFT' }, question],
    graph: chain([trigger, { id: 'cmp', type: 'invest_compare', name: '同口径取数', col: 1, config: { symbols: '{{input.symbols}}' } }, analyst('compare', 'compare', 2, 0, { from: 'cmp' }), report(3, ['compare'], 'cmp', { trackThesis: false })],
      [['trigger', 'cmp'], ['cmp', 'compare'], ['compare', 'report']]),
  },
  {
    id: 'invest-earnings-preview', name: '财报前瞻', icon: 'calendar-clock', category: '投资',
    description: '对比期权隐含的波动区间和历史财报反应，梳理决定市场反应的关键指标，列出财报公布后要核对的数字。',
    trigger: { type: 'manual' }, inputs: [symbolInput, question],
    graph: chain([trigger, assetStep(1, 'snapshot,fundamentals,options,events,risk'), analyst('fund', 'fundamental', 2, -1), analyst('opt', 'options', 2, 0), analyst('earn', 'earnings', 3, 0, { after: 'fund,opt' }), report(4, ['fund', 'opt', 'earn'])],
      [['trigger', 'asset'], ['asset', 'fund'], ['asset', 'opt'], ['fund', 'earn'], ['opt', 'earn'], ['earn', 'report']]),
  },
  {
    id: 'invest-options-strategy', name: '期权策略分析', icon: 'sigma', category: '投资',
    description: '构建一个期权策略，计算盈亏平衡、最大盈亏、盈利概率、希腊值、价格 × 时间与波动率情景，并解释它赚什么钱、最怕什么。',
    trigger: { type: 'manual' }, inputs: [symbolInput, { key: 'strategy', label: '策略（如 iron_condor、bull_call_spread、covered_call）', type: 'text', default: 'iron_condor' }, { key: 'strikes', label: '行权价（可空）', type: 'text' }, { key: 'expiry', label: '到期日（可空）', type: 'text' }],
    graph: chain([trigger, { id: 'strat', type: 'invest_options', name: '构建策略', col: 1, config: { symbol: '{{input.symbol}}', strategy: 'iron_condor', strikes: '{{input.strikes}}', expiry: '{{input.expiry}}' } }, analyst('explain', 'strategy', 2, 0, { from: 'strat' }), report(3, ['explain'], 'strat', { trackThesis: false })],
      [['trigger', 'strat'], ['strat', 'explain'], ['explain', 'report']]),
  },
  {
    id: 'invest-screener', name: '观察列表筛选', icon: 'filter', category: '投资',
    description: '按你写的条件（RSI、均线位置、估值等）筛选观察列表，把符合的标的发到收件箱。可以设成每天收盘后运行。',
    trigger: { type: 'manual' }, inputs: [{ key: 'symbols', label: '观察列表', type: 'text', required: true, default: 'AAPL,MSFT,NVDA,AMZN,GOOGL' }],
    graph: chain([trigger, { id: 'screen', type: 'invest_screen', name: '筛选', col: 1, config: { symbols: '{{input.symbols}}', filters: 'RSI(14) < 40\n价格相对 200 日均线 > 0' } }, { id: 'send', type: 'inbox', name: '发到收件箱', col: 2, config: { title: '观察列表筛选 · {{screen.count}} 个符合', body: '{{screen.text}}' } }],
      [['trigger', 'screen'], ['screen', 'send']]),
  },
  {
    id: 'invest-portfolio-health', name: '组合体检', icon: 'briefcase', category: '投资',
    description: '计算组合的构成、集中度、相关性、风险贡献、压力测试和假设分析，点名最重要的两到三个问题并附上数字。发送给模型的内容按隐私设置处理。',
    trigger: { type: 'manual' }, inputs: [{ key: 'portfolio', label: '组合 ID', type: 'text', required: true }],
    graph: chain([trigger, { id: 'pf', type: 'invest_portfolio', name: '持仓数据', col: 1, config: { portfolio: '{{input.portfolio}}', privacy: 'settings' } }, analyst('health', 'portfolio', 2, -0.5, { from: 'pf' }), analyst('stress', 'stress', 2, 0.5, { from: 'pf' }), report(3, ['health', 'stress'], 'pf', { trackThesis: false })],
      [['trigger', 'pf'], ['pf', 'health'], ['pf', 'stress'], ['health', 'report'], ['stress', 'report']]),
  },
  {
    id: 'invest-stress', name: '情景与压力分析', icon: 'activity', category: '投资',
    description: '用历史危机区间和自定义冲击（股市、利率、汇率、加密）测试组合，找出主要弱点和降低它的取舍。',
    trigger: { type: 'manual' }, inputs: [{ key: 'portfolio', label: '组合 ID', type: 'text', required: true }],
    graph: chain([trigger, { id: 'pf', type: 'invest_portfolio', name: '持仓数据', col: 1, config: { portfolio: '{{input.portfolio}}', privacy: 'settings' } }, analyst('stress', 'stress', 2, 0, { from: 'pf' }), report(3, ['stress'], 'pf', { trackThesis: false })],
      [['trigger', 'pf'], ['pf', 'stress'], ['stress', 'report']]),
  },
  {
    id: 'invest-thesis-review', name: '论点复盘', icon: 'shield-check', category: '投资',
    description: '每个交易日收盘后重新计算指标，检查所有论点的证伪条件，有触发就发到收件箱。',
    trigger: { type: 'schedule', cron: '30 17 * * 1-5' }, inputs: [],
    graph: chain([trigger, { id: 'check', type: 'invest_thesis_check', name: '检查论点', col: 1, config: { thesis: '' } }, { id: 'any', type: 'condition', name: '有被触发的吗', col: 2, config: { left: '{{check.broken}}', operator: 'gt', right: '0' } }, { id: 'send', type: 'inbox', name: '提醒我', col: 3, config: { title: '{{check.broken}} 个论点的证伪条件被触发', body: '{{check.text}}' } }],
      [['trigger', 'check'], ['check', 'any'], ['any', 'send', 'true']]),
  },
  {
    id: 'invest-premortem', name: '事前验证', icon: 'skull', category: '投资',
    description: '假设一年后这笔持有亏损严重，找出最可能的原因、今天就能看到的早期信号，以及该设置的检查条件。',
    trigger: { type: 'manual' }, inputs: [symbolInput, question],
    graph: chain([trigger, assetStep(), analyst('bear', 'bear', 2, -0.5), analyst('risk', 'risk', 2, 0.5), analyst('pm', 'premortem', 3, 0, { after: 'bear,risk' }), report(4, ['bear', 'risk', 'pm'])],
      [['trigger', 'asset'], ['asset', 'bear'], ['asset', 'risk'], ['bear', 'pm'], ['risk', 'pm'], ['pm', 'report']]),
  },
];

export { sectionLabels };
