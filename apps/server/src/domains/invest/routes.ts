/** HTTP routes for the investment analysis section of 探图. */
import { z } from 'zod';
import { readCsvRows } from '../../csv.js';
import { one, rows, tx, type Queryable } from '../../db.js';
import { dateString, isCalendarDate, HttpError, idParam, modelRef, notFound, parse, uuid, type Route } from '../../http.js';
import { getMap, insertDraft, type MapRow, type NodeRow } from '../../maps/service.js';
import { analyzeAsset, isValidScenarioProbabilities, sectionLabels, sectionsFor, type SectionId } from './analysis/asset.js';
import { displayText, runRole, type RoleId } from './analysis/roles.js';
import { strategyAnalysis } from './analysis/strategy.js';
import { parseFilters, screen } from './analysis/screen.js';
import { classify, decimalKey, getInvestSettings, getShareRatios, isValidUserPriceHistory, parseUserPriceHistory, saveShareRatio, InvestData, publicSettings, saveInvestSettings } from './data.js';
import { FactSheet } from './facts.js';
import { analyzePortfolio, privatize, type HoldingRow } from './portfolio/analyze.js';
import { mergeLots, normalizedNumericText, num, parseHoldingsCsv, splitLine } from './portfolio/csv.js';
import { checkThesis, listTheses, toThesis, type ThesisRow } from './theses.js';
import { investTemplates } from './workflow.js';
import { setWorkflowEnabled } from '../../workflows/enable.js';

export const scopeNotice = {
  title: '关于投资分析',
  body: '这里提供的是基于所示数据的信息整理和情景分析，不是针对你个人情况的投资建议；历史数据不能预测未来收益。所有数字由代码根据标注的数据源计算，AI 只负责解释。本模块只读：不会下单，也不会连接券商账户。',
  privacy: '发送给 AI 模型的内容：单个标的分析时是计算好的指标和日期；组合分析时，默认只发送权重和比例，不发送金额，你也可以把代码换成代号。持仓数据保存在本机数据库，不会写入日志。数据源的密钥只保存在本机，只用于读取行情。',
  fred: 'This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.',
};

const symbol = z.string().trim().min(1).max(40);
const sectionId = z.enum(['snapshot', 'technical', 'fundamentals', 'valuation', 'options', 'events', 'macro', 'risk']);

async function holdingsOf(db: Parameters<Route>[1]['db'], portfolioId: string) {
  return rows<HoldingRow>(db, 'SELECT id, account, symbol, name, asset_class, currency, quantity::float8 AS quantity, cost_basis::float8 AS cost_basis, price::float8 AS price, price_date::text, option_type, strike::float8 AS strike, expiry::text, multiplier::float8 AS multiplier, meta, lots FROM invest_holdings WHERE portfolio_id=$1 ORDER BY symbol', [portfolioId]);
}

const holdingInput = z.object({
  account: z.string().max(80).default(''), symbol, name: z.string().max(120).default(''),
  assetClass: z.enum(['stock', 'etf', 'fund', 'bond', 'reit', 'crypto', 'commodity', 'fx', 'cash', 'option']).default('stock'),
  currency: z.string().regex(/^[A-Z]{3}$/).default('USD'), quantity: z.number().refine((x) => x !== 0, '数量不能为 0'),
  costBasis: z.number().nullable().optional(), price: z.number().positive().nullable().optional(),
  optionType: z.enum(['call', 'put']).nullable().optional(), strike: z.number().positive().nullable().optional(), expiry: dateString.nullable().optional(), multiplier: z.number().positive().nullable().optional(),
  meta: z.record(z.string(), z.unknown()).default({}),
});
const holdingPatch = z.object({
  ...holdingInput.shape,
  account: holdingInput.shape.account.removeDefault(), name: holdingInput.shape.name.removeDefault(),
  assetClass: holdingInput.shape.assetClass.removeDefault(), currency: holdingInput.shape.currency.removeDefault(),
  meta: holdingInput.shape.meta.removeDefault(),
}).partial();
const probabilities = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()])
  .refine(isValidScenarioProbabilities, '三个情景的概率须在0到1之间，且合计为1（100%）');

async function insertHolding(db: Parameters<Route>[1]['db'], portfolioId: string, h: z.infer<typeof holdingInput> & { lots?: unknown[] }) {
  return one<{ id: string }>(db, `INSERT INTO invest_holdings(portfolio_id,account,symbol,name,asset_class,currency,quantity,cost_basis,price,option_type,strike,expiry,multiplier,meta,lots)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
  [portfolioId, h.account, h.symbol.toUpperCase(), h.name, h.optionType ? 'option' : h.assetClass, h.currency, h.quantity, h.costBasis ?? null, h.price ?? null, h.optionType ?? null, h.strike ?? null, h.expiry ?? null, h.multiplier ?? (h.optionType ? 100 : null), JSON.stringify(h.meta ?? {}), JSON.stringify(h.lots ?? [])]);
}

/** Price history CSV: Date, Open, High, Low, Close, Volume (any order; Close required). */
export function parsePriceCsv(text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim());
  if (!lines.length) throw new HttpError(400, 'CSV_INVALID', '价格文件是空的');
  const d = lines[0].includes(';') && !lines[0].includes(',') ? ';' : lines[0].includes('\t') ? '\t' : ',';
  const records = readCsvRows(text, d).map((record) => record.map((cell) => cell.trim()));
  const head = records[0].map((h) => h.replace(/^\uFEFF/, '').trim().toLowerCase());
  const col = (...names: string[]) => { for (const name of names) { const index = head.findIndex((h) => h === name || h.startsWith(name)); if (index >= 0) return index; } return -1; };
  const priceNum = (value: string | undefined, row: number) => {
    const parsed = num(value);
    const original = normalizedNumericText(value);
    const underflow = parsed === 0 && original !== null && /[1-9]/.test(original.split(/[eE]/)[0]);
    if (parsed !== null && original !== null && (underflow || decimalKey(original) !== decimalKey(String(parsed)))) {
      throw new HttpError(400, 'CSV_PRECISION', `第 ${row} 条价格记录的数值超出分析精度，未写入价格；请保留原文件并检查该数值`);
    }
    return parsed;
  };
  const di = col('date', '日期', 'time'), ci = col('adj close', 'adjclose', 'close', '收盘'), oi = col('open', '开盘'), hi = col('high', '最高'), li = col('low', '最低'), vi = col('volume', '成交量');
  if (di < 0 || ci < 0) throw new HttpError(400, 'CSV_INVALID', '价格文件需要「Date/日期」和「Close/收盘」两列');
  const diagnostics: { row: number; message: string }[] = [];
  const parsedRows = records.slice(1).map((c, index) => {
    try {
    const raw = c[di] ?? '';
    // Do not silently turn a malformed date into a valid date by truncation:
    // a matching day may replace an existing observation during import.
    const iso = raw.match(/^(\d{4}-\d{2}-\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i);
    const us = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    const slashIso = raw.match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
    const inputDate = iso ? iso[1] : us ? `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}` : slashIso ? `${slashIso[1]}-${slashIso[2]}-${slashIso[3]}` : '';
    const close = priceNum(c[ci], index + 2);
    const timestamp = Date.parse(`${inputDate}T00:00:00Z`);
    const endOfDay = iso && /^[\d-]{10}[T ]24:00(?::00(?:\.0+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(raw);
    const isDateTime = iso && raw !== inputDate;
    // IMPLEMENTED_UNVERIFIED: ISO 24:00 is the start of the next calendar day.
    const date = endOfDay && Number.isFinite(timestamp) ? new Date(timestamp + 86_400_000).toISOString().slice(0, 10) : inputDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inputDate) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || inputDate.startsWith('0000-') || !Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== inputDate || (isDateTime && !Number.isFinite(Date.parse(raw))) || (!!iso && /[T ]24:/i.test(raw) && !endOfDay) || close === null) {
      throw new HttpError(400, 'CSV_INVALID', `第 ${index + 2} 行价格记录的日期或收盘价无效，没有写入价格`);
    }
    const rawColumn = col('close', '收盘');
    const rawCloseText = rawColumn < 0 ? '' : c[rawColumn]?.trim() ?? '';
    const hasRawOhlc = [oi, hi, li].some((column) => column >= 0 && !!c[column]?.trim());
    if (ci !== rawColumn && rawColumn >= 0 && !rawCloseText && hasRawOhlc) throw new HttpError(400, 'CSV_INVALID', `第 ${index + 2} 行价格记录缺少原始收盘价，无法将开高低价转换到复权收盘价口径；请补全 Close 或移除该行 OHLC，没有写入价格`);
    const rawClose = rawColumn < 0 || !rawCloseText ? close : priceNum(rawCloseText, index + 2) ?? NaN;
    // Zero/negative raw prices are valid, but a zero raw close cannot define a
    // nonzero adjusted/raw scale. Never invent a mixed-basis OHLC bar.
    if (rawClose === 0 && close !== 0) throw new HttpError(400, 'CSV_INVALID', `第 ${index + 2} 行价格记录的原始收盘价为零、复权收盘价非零，无法确定开高低收的复权比例；请提供同一价格口径后重试，没有写入价格`);
    const ratio = rawClose !== 0 ? close / rawClose : 1;
    if (!Number.isFinite(ratio) || (close !== 0 && ratio === 0)) throw new HttpError(400, 'CSV_INVALID', `第 ${index + 2} 行价格记录的复权比例无法表示，没有写入价格`);
    const scaled = (value: number) => {
      const result = value * ratio;
      return value !== 0 && ratio !== 0 && result === 0 ? NaN : result;
    };
    const open = scaled(oi < 0 || !c[oi]?.trim() ? rawClose : priceNum(c[oi], index + 2) ?? NaN);
    const high = hi < 0 || !c[hi]?.trim() ? Math.max(open, close) : scaled(priceNum(c[hi], index + 2) ?? NaN);
    const low = li < 0 || !c[li]?.trim() ? Math.min(open, close) : scaled(priceNum(c[li], index + 2) ?? NaN);
    const volume = priceNum(c[vi], index + 2) ?? (vi < 0 || !c[vi]?.trim() ? 0 : NaN);
    if (![rawClose, open, high, low, close].every(Number.isFinite) || high < Math.max(open, close) || low > Math.min(open, close) || !Number.isFinite(volume) || volume < 0) throw new HttpError(400, 'CSV_INVALID', `第 ${index + 2} 行价格记录的开高低收或成交量无效或不一致，没有写入价格`);
    return { bar: { date, open, high, low, close, volume }, row: index + 2 };
    } catch (error) {
      diagnostics.push({ row: index + 2, message: error instanceof Error ? error.message : '价格记录无效，没有写入价格' });
      return null;
    }
  });
  const validRows = parsedRows.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const rowsByDate = new Map<string, number[]>();
  for (const { bar, row } of validRows) rowsByDate.set(bar.date, [...(rowsByDate.get(bar.date) ?? []), row]);
  for (const [date, rows] of rowsByDate) if (rows.length > 1) {
    for (const row of rows) diagnostics.push({ row, message: `价格文件日期 ${date} 重复，请保留每天一条价格` });
  }
  if (diagnostics.length) {
    const detail = diagnostics.sort((a, b) => a.row - b.row).map(({ row, message }) => `第 ${row} 行：${message}`).join('；');
    throw new HttpError(400, 'CSV_INVALID', `价格文件有 ${diagnostics.length} 项错误，没有写入价格。${detail}`);
  }
  const bars = validRows.map(({ bar }) => bar).sort((a, b) => a.date.localeCompare(b.date));
  if (!bars.length) throw new HttpError(400, 'CSV_INVALID', '没有识别到有效价格');
  return bars;
}

/** Option chain CSV: type, strike, expiry, bid, ask, last, iv, volume, open interest. */
export function parseChainCsv(text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim());
  if (!lines.length) throw new HttpError(400, 'CSV_INVALID', '期权链文件是空的');
  const head = splitLine(lines[0], ',').map((h) => h.toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.some((n) => h.includes(n)));
  const ti = col('type', 'side', 'call/put', 'put/call', '类型'), ki = col('strike', '行权'), ei = col('expir', '到期'), bi = col('bid', '买价'), ai = col('ask', '卖价'), la = col('last', '最新'), ivi = col('iv', 'implied', '隐含'), vo = col('volume', '成交'), oi = col('open int', 'oi', '持仓');
  if (ti < 0 || ki < 0 || ei < 0) throw new HttpError(400, 'CSV_INVALID', '期权链文件需要类型、行权价、到期日三列');
  const contracts = lines.slice(1).map((l) => splitLine(l, ',')).map((c, index) => {
    const t = (c[ti] ?? '').trim().toLowerCase();
    const type = /^(c|calls?|call option|看涨|认购|看涨期权|认购期权)$/.test(t) ? 'call' : /^(p|puts?|put option|看跌|认沽|看跌期权|认沽期权)$/.test(t) ? 'put' : null;
    if (!type) throw new HttpError(400, 'CSV_OPTION_TYPE', `第 ${index + 2} 行期权类型无效，需要 call/put`);
    if ([bi, ai, la, ivi, vo, oi].some((column) => column >= 0 && c[column]?.trim() && num(c[column]) === null)) throw new HttpError(400, 'CSV_OPTION_INVALID', `第 ${index + 2} 行合约含无效数值`);
    const iv = num(c[ivi]);
    const contract = { type: type as 'call' | 'put', strike: num(c[ki])!, expiry: (c[ei] ?? '').slice(0, 10), bid: num(c[bi]), ask: num(c[ai]), last: num(c[la]), iv: iv === null ? null : iv > 3 ? iv / 100 : iv, volume: num(c[vo]), openInterest: num(c[oi]) };
    if (!(contract.strike > 0) || !isCalendarDate(contract.expiry) || [contract.bid, contract.ask, contract.last, contract.iv, contract.volume, contract.openInterest].some((value) => value !== null && (!Number.isFinite(value) || value < 0)) || (contract.bid !== null && contract.ask !== null && contract.ask < contract.bid)) throw new HttpError(400, 'CSV_OPTION_INVALID', `第 ${index + 2} 行合约日期、价格或数量无效，没有替换已有期权链`);
    return contract;
  });
  if (!contracts.length) throw new HttpError(400, 'CSV_INVALID', '没有识别到有效的期权合约');
  return { underlying: null, contracts, expirations: [...new Set(contracts.map((c) => c.expiry))].sort() };
}

/** Creates the map and its portfolio association inside the caller's transaction. */
export async function createInvestmentMapInTransaction(c: Queryable, payload: unknown) {
  const b = parse(z.object({ mode: z.enum(['asset', 'portfolio', 'compare']), symbol: symbol.optional(), symbols: z.array(symbol).min(2).max(5).optional(), portfolioId: uuid.optional(), peers: z.array(symbol).max(5).optional(), title: z.string().max(80).optional() }), payload);
  let title: string, meta: Record<string, unknown>, rootKind: string, branches: { title: string; kind: string; section?: string; summary: string }[];
  if (b.mode === 'asset') {
    if (!b.symbol) throw new HttpError(400, 'SYMBOL_REQUIRED', '请填写标的代码');
    const a = classify(b.symbol);
    title = b.title ?? `${a.symbol}${a.name ? ` · ${a.name}` : ''}`;
    meta = { invest: { mode: 'asset', symbol: a.symbol, assetType: a.type, peers: b.peers ?? [] } };
    rootKind = 'asset';
    branches = [...sectionsFor[a.type].map((s) => ({ title: sectionLabels[s], kind: s === 'valuation' ? 'valuation' : s === 'events' ? 'catalyst' : s === 'risk' ? 'risk' : 'section', section: s, summary: '' })),
      { title: '看多理由', kind: 'bull', summary: '运行深度分析后由看多研究员填写；也可以手动添加你的理由。' }, { title: '看空理由', kind: 'bear', summary: '运行深度分析后由看空研究员填写。' }, { title: '我的论点', kind: 'thesis', summary: '写下你的论点、证据和会证明它错误的条件，之后每次打开都会自动检查。' }];
  } else if (b.mode === 'portfolio') {
    const p = b.portfolioId ? await one<{ id: string; name: string }>(c, 'SELECT id, name FROM invest_portfolios WHERE id=$1', [b.portfolioId]) : null;
    if (!p) throw notFound('组合');
    title = b.title ?? `组合 · ${p.name}`;
    meta = { invest: { mode: 'portfolio', portfolioId: p.id } };
    rootKind = 'portfolio';
    branches = [['构成与集中度', 'section', 'composition'], ['风险', 'risk', 'risk'], ['压力测试', 'risk', 'stress'], ['收益与费用', 'section', 'performance'], ['期权持仓', 'position', 'options'], ['假设分析', 'position', 'whatif']].map(([t, k, s]) => ({ title: t, kind: k, section: s, summary: '' }));
  } else {
    if (!b.symbols) throw new HttpError(400, 'SYMBOLS_REQUIRED', '请填写 2–5 个标的');
    const symbols = [...new Set(b.symbols.map((s) => classify(s).symbol))];
    if (symbols.length < 2) throw new HttpError(400, 'SYMBOLS_DISTINCT', '对比需要至少两个不同的标的，代码大小写视为同一标的');
    title = b.title ?? `对比 · ${symbols.join(' / ')}`;
    meta = { invest: { mode: 'compare', symbols } };
    rootKind = 'asset';
    branches = symbols.map((symbol) => ({ title: symbol, kind: 'asset', summary: '' }));
  }
  const map = await (async () => {
    const m = await one<MapRow>(c, "INSERT INTO maps(kind,title,description,icon,color,meta) VALUES ('invest',$1,$2,'candlestick-chart','green',$3) RETURNING *", [title, '', JSON.stringify(meta)]);
    const root = await one<{ id: string }>(c, "INSERT INTO map_nodes(map_id,kind,title,position) VALUES ($1,$2,$3,0) RETURNING id", [m!.id, rootKind, title]);
    for (const [i, br] of branches.entries()) await c.query('INSERT INTO map_nodes(map_id,parent_id,kind,title,summary,position,data) VALUES ($1,$2,$3,$4,$5,$6,$7)', [m!.id, root!.id, br.kind, br.title, br.summary, i, JSON.stringify(br.section ? { section: br.section } : {})]);
    return m!;
  })();
  if (b.mode === 'portfolio') await c.query('UPDATE invest_portfolios SET map_id=$2 WHERE id=$1', [b.portfolioId, map.id]);
  return map;
}

export const investRoutes: Route = (app, { db, ai, engine }) => {
  // ---------- settings & notice ----------
  app.get('/api/invest/settings', async () => ({ settings: publicSettings(await getInvestSettings(db)), notice: scopeNotice }));
  app.put('/api/invest/settings', async (req) => {
    const body = parse(z.object({
      keys: z.record(z.string(), z.string().nullable()).optional(), secUserAgent: z.string().max(200).nullable().optional(), baseCurrency: z.string().regex(/^[A-Z]{3}$/).optional(),
      privacy: z.object({ weightsOnly: z.boolean(), hideTickers: z.boolean() }).partial().optional(), noticeSeen: z.boolean().optional(),
    }), req.body);
    const cur = await getInvestSettings(db);
    const keys = { ...cur.keys };
    // Masked values sent back unchanged are ignored; null or '' removes a key.
    for (const [k, v] of Object.entries(body.keys ?? {})) { if (v === null || v === '') delete (keys as any)[k]; else if (!v.startsWith('••••')) (keys as any)[k] = v.trim(); }
    const next = { ...cur, ...body, keys, privacy: { ...cur.privacy, ...(body.privacy ?? {}) }, secUserAgent: body.secUserAgent === undefined ? cur.secUserAgent : body.secUserAgent };
    await saveInvestSettings(db, next);
    return { settings: publicSettings(next) };
  });

  app.get('/api/invest/classify', async (req) => {
    const { q } = parse(z.object({ q: symbol }), req.query);
    const a = classify(q);
    return { asset: a, sections: sectionsFor[a.type].map((id) => ({ id, label: sectionLabels[id] })) };
  });

  // ---------- deterministic analysis ----------
  app.get('/api/invest/share-ratios', async () => getShareRatios(db));
  app.put('/api/invest/share-ratios', async (req) => {
    const b = parse(z.object({ symbol, sharesPerUnit: z.number().positive() }), req.body);
    return saveShareRatio(db, b.symbol, b.sharesPerUnit);
  });

  app.post('/api/invest/asset', async (req) => {
    const b = parse(z.object({ symbol, sections: z.array(sectionId).optional(), peers: z.array(symbol).max(5).optional(), benchmark: symbol.optional(), years: z.number().min(1).max(20).optional(), probs: probabilities.optional(), expiry: z.string().optional(), sharesPerUnit: z.number().positive().optional(), shareRatios: z.record(z.string(), z.number().positive()).optional() }), req.body);
    const data = await InvestData.create(db);
    const a = await analyzeAsset(data, b.symbol, { sections: b.sections, peers: b.peers, benchmark: b.benchmark, years: b.years, expiry: b.expiry, sharesPerUnit: b.sharesPerUnit, shareRatios: b.shareRatios, scenario: b.probs ? { probs: b.probs } : undefined });
    const { sheet: _s, ...rest } = a;
    return rest;
  });

  app.post('/api/invest/screen', async (req) => {
    const b = parse(z.object({ symbols: z.array(symbol).min(1).max(25), filters: z.string().min(1).max(2000), shareRatios: z.record(z.string(), z.number().positive()).optional() }), req.body);
    let filters;
    try { filters = parseFilters(b.filters); } catch (e) { throw new HttpError(400, 'FILTER_INVALID', (e as Error).message); }
    const { results } = await screen(await InvestData.create(db), b.symbols, filters, b.shareRatios);
    return { results };
  });

  /** Fixed-rate bond calculator: price or yield, durations, convexity, DV01 and a rate-shock table (exact repricing vs approximation). */
  app.post('/api/invest/bond', async (req) => {
    const b = parse(z.object({ face: z.number().positive().default(100), couponRate: z.number().min(0).max(0.5), years: z.number().positive().max(100), frequency: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(12)]).default(2), ytm: z.number().min(-0.05).max(1).optional(), price: z.number().positive().optional() }), req.body);
    const { bondPrice, bondRisk, bondYield, shockEstimate } = await import('./quant/bonds.js');
    const bond = { face: b.face, couponRate: b.couponRate, years: b.years, frequency: b.frequency };
    const ytm = b.ytm ?? (b.price ? bondYield(bond, b.price) : NaN);
    if (!Number.isFinite(ytm)) throw new HttpError(400, 'BOND_INPUT', '需要收益率或价格（价格须在合理范围内）');
    const risk = bondRisk(bond, ytm);
    const shocks = [-0.02, -0.01, -0.005, 0.005, 0.01, 0.02].map((dy) => { const exact = bondPrice(bond, ytm + dy) / risk.price - 1; return { dy, exact, approx: shockEstimate(risk.modified, risk.convexity, dy), durationOnly: -risk.modified * dy }; });
    return { ytm, ...risk, shocks, pricingConvention: '按实际剩余期限与到期日倒排付息，全价口径，未扣除应计利息' };
  });

  app.post('/api/invest/strategy', async (req) => {
    const leg = z.object({ kind: z.enum(['call', 'put', 'stock']), side: z.union([z.literal(1), z.literal(-1)]), qty: z.number().positive(), strike: z.number().optional(), T: z.number().min(0).optional(), price: z.number().min(0), iv: z.number().nonnegative().optional(), multiplier: z.number().positive().optional() }).superRefine((value, ctx) => {
      if (value.kind !== 'stock' && (!Number.isFinite(value.strike) || !(value.strike! > 0))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['strike'], message: '自定义看涨/看跌期权腿必须填写有限且大于 0 的行权价；请修正该腿的 strike' });
      }
    });
    const b = parse(z.object({ symbol, strategy: z.string().optional(), legs: z.array(leg).max(8).optional(), strikes: z.array(z.number().positive()).max(4).optional(), expiry: z.string().optional(), qty: z.number().positive().optional(), iv: z.number().nonnegative().max(5).nullable().optional(), volShift: z.number().min(-0.5).max(1).optional() }), req.body);
    const data = await InvestData.create(db);
    try {
      const { sheet: _s, ...rest } = await strategyAnalysis(data, b);
      return rest;
    } catch (e) { throw new HttpError(400, 'STRATEGY_FAILED', (e as Error).message); }
  });

  // ---------- maps ----------
  app.post('/api/invest/maps', async (req) => {
    const map = await tx(db, (c) => createInvestmentMapInTransaction(c, req.body));
    return getMap(db, map.id);
  });

  /** Start the AI deep analysis for an investment map as a workflow run bound to the map. */
  app.post('/api/invest/maps/:id/analysis', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ question: z.string().max(1000).optional(), peers: z.array(symbol).max(5).optional(), template: z.string().optional(), model: modelRef.nullable().optional(), sunxue: z.boolean().optional(), sharesPerUnit: z.number().positive().optional(), shareRatios: z.record(z.string(), z.number().positive()).optional() }), req.body ?? {});
    const map = await one<MapRow>(db, "SELECT * FROM maps WHERE id=$1 AND kind='invest'", [id]);
    if (!map) throw notFound('投资地图');
    const inv = map.meta.invest ?? {};
    const templateId = b.template ?? (inv.mode === 'portfolio' ? 'invest-portfolio-health' : inv.mode === 'compare' ? 'invest-compare' : 'invest-deep-dive');
    if (inv.mode === 'portfolio' && !await one(db, 'SELECT id FROM invest_portfolios WHERE id=$1', [inv.portfolioId])) throw new HttpError(410, 'PORTFOLIO_DELETED', '关联投资组合已删除，历史分析仍保留；请为现有组合新建分析地图');
    const t = investTemplates.find((x) => x.id === templateId);
    if (!t) throw new HttpError(400, 'TEMPLATE_UNKNOWN', '未知的分析流程');
    const wf = await tx(db, async (c) => {
      if (!await one(c, 'SELECT id FROM maps WHERE id=$1 FOR UPDATE', [id])) throw notFound('投资地图');
      const existing = await one<{ id: string; graph: typeof t.graph }>(c, 'SELECT id,graph FROM workflows WHERE map_id=$1 AND template_id=$2 ORDER BY created_at LIMIT 1', [id, templateId]);
      if (existing) return existing;
      return (await one<{ id: string; graph: typeof t.graph }>(c, "INSERT INTO workflows(name,description,icon,graph,trigger,inputs,template_id,map_id,role,enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'automation',false) RETURNING id,graph",
        [`${t.name} · ${map.title}`.slice(0, 80), t.description, t.icon, JSON.stringify(t.graph), JSON.stringify({ type: 'manual' }), JSON.stringify(t.inputs), t.id, id]))!;
    });
    const graph = structuredClone(wf.graph);
    if (b.sunxue !== undefined && templateId === 'invest-deep-dive') {
      const old = new Set(graph.nodes.filter((node) => node.type === 'invest_analyst' && node.config.role === 'sunxue').map((node) => node.id));
      if (!b.sunxue) {
        graph.nodes = graph.nodes.filter((node) => !old.has(node.id));
        graph.edges = graph.edges.filter((edge) => !old.has(edge.source) && !old.has(edge.target));
        for (const node of graph.nodes) for (const key of ['after', 'reports']) {
          if (typeof node.config[key] === 'string') node.config[key] = node.config[key].split(',').filter((ref: string) => !old.has(ref.trim())).join(',');
        }
      } else if (!old.size) {
        let sunId = 'sun';
        while (graph.nodes.some((node) => node.id === sunId)) sunId += '_';
        graph.nodes.push({ id: sunId, type: 'invest_analyst', name: '孙学视角', position: { x: 600, y: 755 }, config: { role: 'sunxue', from: 'asset', question: '{{input.question}}' } });
        for (const [source, target] of [['asset', sunId], [sunId, 'bull'], [sunId, 'bear']]) graph.edges.push({ id: `${source}_${target}`, source, target, sourceHandle: null });
        for (const node of graph.nodes) {
          if (node.id === 'bull' || node.id === 'bear') node.config.after = [node.config.after, sunId].filter(Boolean).join(',');
          if (node.id === 'report') node.config.reports = [node.config.reports, sunId].filter(Boolean).join(',');
        }
      }
    }
    if (b.model !== undefined) for (const node of graph.nodes) if (node.type === 'invest_analyst' || node.type === 'invest_report') node.config.model = b.model;
    if (b.sharesPerUnit !== undefined) for (const node of graph.nodes) if (node.type === 'invest_asset') node.config.sharesPerUnit = b.sharesPerUnit;
    if (b.shareRatios !== undefined) for (const node of graph.nodes) if (node.type === 'invest_asset' || node.type === 'invest_compare') node.config.shareRatios = b.shareRatios;
    const input: Record<string, unknown> = { question: b.question ?? '' };
    if (inv.mode === 'asset') Object.assign(input, { symbol: inv.symbol, peers: (b.peers ?? inv.peers ?? []).join(',') });
    if (inv.mode === 'compare') input.symbols = (inv.symbols ?? []).join(',');
    if (inv.mode === 'portfolio') input.portfolio = inv.portfolioId;
    const requestKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() || undefined : undefined;
    const runId = await engine.start(wf.id, { input, graph, trigger: 'invest', dedupe: true, requestKey });
    return { runId, workflowId: wf!.id, template: templateId };
  });

  /** Push any node deeper: run the matching analyst on that node's section with the node's question. */
  app.post('/api/invest/maps/:id/nodes/:nodeId/deepen', async (req) => {
    const { id, nodeId } = parse(z.object({ id: uuid, nodeId: uuid }), req.params);
    const b = parse(z.object({ question: z.string().max(1000).optional(), model: modelRef.nullable().optional(), shareRatios: z.record(z.string(), z.number().positive()).optional() }), req.body ?? {});
    const map = await one<MapRow>(db, "SELECT * FROM maps WHERE id=$1 AND kind='invest'", [id]);
    const node = await one<NodeRow>(db, 'SELECT * FROM map_nodes WHERE id=$1 AND map_id=$2', [nodeId, id]);
    if (!map || !node) throw notFound('节点');
    const inv = map.meta.invest ?? {};
    const data = await InvestData.create(db);
    let sheet: FactSheet;
    let reveal = (t: string) => t;
    if (inv.mode === 'portfolio') {
      const p = await one<any>(db, 'SELECT * FROM invest_portfolios WHERE id=$1', [inv.portfolioId]);
      if (!p) throw new HttpError(410, 'PORTFOLIO_DELETED', '关联投资组合已删除，历史分析仍保留；请为现有组合新建分析地图');
      const hs = await holdingsOf(db, inv.portfolioId);
      const a = await analyzePortfolio(data, p, hs);
      const priv = privatize(a.sheet, hs.map((h) => h.symbol), (await getInvestSettings(db)).privacy);
      sheet = priv.sheet; reveal = priv.reveal;
    } else {
      const symbolForNode = node.kind === 'asset' && inv.mode === 'compare' ? node.title : inv.symbol ?? (inv.symbols ?? [])[0];
      sheet = (await analyzeAsset(data, symbolForNode, { peers: inv.peers, shareRatios: b.shareRatios })).sheet;
    }
    const section = node.data?.section as string | undefined;
    const role: RoleId = ({ snapshot: 'technical', technical: 'technical', fundamentals: 'fundamental', valuation: 'valuation', options: 'options', events: 'macro', macro: 'macro', risk: 'risk', composition: 'portfolio', stress: 'stress', performance: 'portfolio', whatif: 'portfolio' } as Record<string, RoleId>)[section ?? ''] ??
      ({ bull: 'bull', bear: 'bear', risk: 'review', catalyst: 'macro', valuation: 'valuation', thesis: 'review', position: inv.mode === 'portfolio' ? 'portfolio' : 'risk', evidence: 'review' } as Record<string, RoleId>)[node.kind] ?? 'review';
    const question = [b.question, `聚焦这个节点：「${node.title}」${node.summary ? `——${node.summary.slice(0, 300)}` : ''}`].filter(Boolean).join('\n');
    const r = await runRole(ai, sheet, role, { model: b.model, question });
    if (r.error) throw new HttpError(502, 'ANALYSIS_FAILED', r.error);
    const body = reveal(displayText(r.text));
    const kind = role === 'bull' ? 'bull' : role === 'bear' ? 'bear' : role === 'review' || role === 'risk' ? 'risk' : 'evidence';
    await insertDraft(db, id, 'invest', nodeId, [{ ref: 'n', parent: 'root', kind, title: `${r.label}${b.question ? ` · ${b.question.slice(0, 24)}` : ''}`, summary: body.slice(0, 2000), data: { markdown: body, ok: r.ok, removed: r.removed } } as any]);
    return { ...(await getMap(db, id)), result: { label: r.label, text: body, ok: r.ok, removed: r.removed, provenance: r.provenance, writingScore: r.writingScore } };
  });

  // ---------- portfolios ----------
  app.get('/api/invest/portfolios', async () => ({ items: await rows(db, `SELECT p.id, p.name, p.base_currency AS "baseCurrency", p.benchmark, p.map_id AS "mapId", p.created_at AS "createdAt", count(h.id)::int AS holdings
    FROM invest_portfolios p LEFT JOIN invest_holdings h ON h.portfolio_id=p.id GROUP BY p.id ORDER BY p.created_at DESC`) }));
  app.post('/api/invest/portfolios', async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80), baseCurrency: z.string().regex(/^[A-Z]{3}$/).default('USD'), benchmark: symbol.default('SPY') }), req.body);
    return one(db, 'INSERT INTO invest_portfolios(name,base_currency,benchmark) VALUES ($1,$2,$3) RETURNING id, name, base_currency AS "baseCurrency", benchmark', [b.name, b.baseCurrency, b.benchmark.toUpperCase()]);
  });
  app.get('/api/invest/portfolios/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const p = await one(db, 'SELECT id, name, base_currency AS "baseCurrency", benchmark, map_id AS "mapId" FROM invest_portfolios WHERE id=$1', [id]);
    if (!p) throw notFound('组合');
    return { portfolio: p, holdings: await holdingsOf(db, id) };
  });
  app.patch('/api/invest/portfolios/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ name: z.string().trim().min(1).max(80), baseCurrency: z.string().regex(/^[A-Z]{3}$/), benchmark: symbol }).partial(), req.body);
    const p = await one(db, 'UPDATE invest_portfolios SET name=COALESCE($2,name), base_currency=COALESCE($3,base_currency), benchmark=COALESCE($4,benchmark), updated_at=now() WHERE id=$1 RETURNING id', [id, b.name ?? null, b.baseCurrency ?? null, b.benchmark?.toUpperCase() ?? null]);
    if (!p) throw notFound('组合');
    return { ok: true };
  });
  app.delete('/api/invest/portfolios/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await tx(db, async (c) => {
      const portfolio = await one<{ name: string }>(c, 'SELECT name FROM invest_portfolios WHERE id=$1 FOR UPDATE', [id]);
      if (!portfolio) return;
      await c.query("UPDATE maps SET meta=jsonb_set(meta,'{invest}',meta->'invest' || jsonb_build_object('portfolioDeletedAt',now(),'portfolioName',$2::text)),updated_at=now() WHERE meta->'invest'->>'portfolioId'=$1", [id, portfolio.name]);
      await c.query('DELETE FROM invest_portfolios WHERE id=$1', [id]);
    });
    return { ok: true };
  });
  app.post('/api/invest/portfolios/:id/holdings', async (req) => {
    const { id } = parse(idParam, req.params);
    const h = parse(holdingInput, req.body);
    // An unknown portfolio was a foreign-key violation → 500 (body fuzz probe, 2026-11-14); answer like the other portfolio routes.
    if (!(await one(db, 'SELECT 1 FROM invest_portfolios WHERE id=$1', [id]))) throw notFound('组合');
    return insertHolding(db, id, h);
  });
  app.patch('/api/invest/holdings/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const h = parse(holdingPatch, req.body);
    const map: Record<string, unknown> = { account: h.account, symbol: h.symbol?.toUpperCase(), name: h.name, asset_class: h.assetClass, currency: h.currency, quantity: h.quantity, cost_basis: h.costBasis, price: h.price, option_type: h.optionType, strike: h.strike, expiry: h.expiry, multiplier: h.multiplier, meta: h.meta ? JSON.stringify(h.meta) : undefined };
    const sets = Object.entries(map).filter(([, v]) => v !== undefined);
    if (!sets.length) { if (!await one(db, 'SELECT id FROM invest_holdings WHERE id=$1', [id])) throw notFound('持仓'); return { ok: true }; }
    const updated = await db.query(`UPDATE invest_holdings SET ${sets.map(([k], i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [id, ...sets.map(([, v]) => v)]);
    if (!updated.rowCount) throw notFound('持仓');
    return { ok: true };
  });
  app.delete('/api/invest/holdings/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await db.query('DELETE FROM invest_holdings WHERE id=$1', [id]);
    return { ok: true };
  });

  /** CSV import: preview returns the parse report; commit writes holdings (optionally replacing). */
  app.post('/api/invest/portfolios/:id/import', { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ csv: z.string().min(1), account: z.string().max(80).optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional(), commit: z.boolean().default(false), replace: z.boolean().default(false) }), req.body);
    const r = parseHoldingsCsv(b.csv, { account: b.account, currency: b.currency });
    const merged = mergeLots(r.holdings);
    if (!b.commit) return { ...r, merged: merged.length };
    const firstError = r.issues.find((i) => i.level === 'error' && (b.replace || i.blocksCommit === 'option-contract' || r.holdings.length === 0));
    if (firstError) {
      const location = firstError.row > 0 ? `第 ${firstError.row} 行：` : '';
      throw new HttpError(400, 'CSV_INVALID', `${location}${firstError.message}`);
    }
    await tx(db, async (c) => {
      if (b.replace) await c.query('DELETE FROM invest_holdings WHERE portfolio_id=$1', [id]);
      for (const h of merged) await insertHolding(c as any, id, { account: h.account, symbol: h.symbol, name: h.name, assetClass: h.assetClass as any, currency: h.currency, quantity: h.quantity, costBasis: h.costBasis, price: h.price, optionType: h.optionType ?? null, strike: h.strike ?? null, expiry: h.expiry ?? null, multiplier: h.multiplier ?? null, meta: h.underlying ? { underlying: h.underlying } : {}, lots: h.lots });
    });
    return { ...r, imported: merged.length };
  });

  app.post('/api/invest/portfolios/:id/analyze', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ target: z.record(z.string(), z.number().min(0)).optional(), shocks: z.array(z.object({ equity: z.number(), rates: z.number(), fx: z.number(), crypto: z.number(), commodities: z.number() }).partial()).max(8).optional(), benchmark: symbol.optional(), benchmarkCurrency: z.string().regex(/^[A-Z]{3}$/).optional(), years: z.number().min(1).max(20).optional() }), req.body ?? {});
    const p = await one<{ id: string; name: string; base_currency: string; benchmark: string }>(db, 'SELECT * FROM invest_portfolios WHERE id=$1', [id]);
    if (!p) throw notFound('组合');
    const hs = await holdingsOf(db, id);
    if (!hs.length) throw new HttpError(400, 'EMPTY_PORTFOLIO', '组合里还没有持仓');
    const data = await InvestData.create(db);
    const { sheet: _s, ...rest } = await analyzePortfolio(data, p, hs, b);
    return rest;
  });

  // ---------- user-provided data ----------
  app.post('/api/invest/user-data', { bodyLimit: 10 * 1024 * 1024 }, async (req) => {
    const b = parse(z.object({ kind: z.enum(['prices', 'chain']), symbol, csv: z.string().min(1), label: z.string().max(80).default('') }), req.body);
    const s = b.kind === 'prices' ? classify(b.symbol).priceSymbol : b.symbol.toUpperCase();
    const parsed = b.kind === 'prices' ? parsePriceCsv(b.csv) : parseChainCsv(b.csv);
    const asOf = b.kind === 'prices' ? (parsed as { date: string }[]).at(-1)!.date : new Date().toISOString().slice(0, 10);
    let savedAsOf = asOf;
    let warning: string | undefined;
    if (b.kind === 'prices') {
      // Merge inside the upsert so simultaneous incremental imports cannot
      // overwrite each other's dates. The new file wins on matching dates.
      const saved = await tx(db, async (c) => {
        // Serialize only imports of this symbol; keep the previous payload before
        // replacing overlapping dates, including malformed historical entries.
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sunos:price-import:${s}`]);
        await c.query(`INSERT INTO invest_price_history_revisions(source_id,symbol,label,as_of,data_text)
          SELECT id,symbol,label,as_of,data::text FROM invest_user_data WHERE kind='prices' AND symbol=$1 FOR UPDATE`, [s]);
        const result = await c.query(`INSERT INTO invest_user_data(kind,symbol,label,as_of,data) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (kind,symbol) DO UPDATE SET label=EXCLUDED.label,
          as_of=(SELECT max((bar->>'date')::date) FROM (
            SELECT old.value AS bar FROM jsonb_array_elements(invest_user_data.data) AS old(value)
            WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(EXCLUDED.data) AS incoming(value)
              WHERE jsonb_typeof(old.value) = 'object' AND old.value->>'date' = incoming.value->>'date')
            UNION ALL SELECT value FROM jsonb_array_elements(EXCLUDED.data)
          ) AS observations WHERE CASE WHEN jsonb_typeof(bar) = 'object' AND (bar->>'date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
              substring(bar->>'date',1,4)::int BETWEEN 1 AND 9999 AND substring(bar->>'date',6,2)::int BETWEEN 1 AND 12
              AND substring(bar->>'date',9,2)::int BETWEEN 1 AND CASE substring(bar->>'date',6,2)::int
                WHEN 2 THEN CASE WHEN substring(bar->>'date',1,4)::int % 400 = 0 OR (substring(bar->>'date',1,4)::int % 4 = 0 AND substring(bar->>'date',1,4)::int % 100 <> 0) THEN 29 ELSE 28 END
                WHEN 4 THEN 30 WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30 ELSE 31 END
              ELSE false END),
          data=(SELECT jsonb_agg(observation.bar ORDER BY observation.bar->>'date', observation.ordinality) FROM (
            SELECT old.value AS bar, old.ordinality FROM jsonb_array_elements(invest_user_data.data) WITH ORDINALITY AS old(value, ordinality)
            WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(EXCLUDED.data) AS incoming(value)
              WHERE jsonb_typeof(old.value) = 'object' AND old.value->>'date' = incoming.value->>'date')
            UNION ALL
            SELECT incoming.value AS bar, incoming.ordinality FROM jsonb_array_elements(EXCLUDED.data) WITH ORDINALITY AS incoming(value, ordinality)
          ) AS observation), created_at=now()
        WHERE jsonb_typeof(invest_user_data.data) = 'array'
        RETURNING as_of::text AS "asOf", data::text AS raw`, [b.kind, s, b.label, asOf, JSON.stringify(parsed)]);
        if (!result.rows.length) throw new HttpError(409, 'PRICE_HISTORY_INVALID', '已有价格历史格式无效，未写入新文件；请先备份并检查已有数据');
        return result;
      });
      savedAsOf = saved.rows[0].asOf;
      const savedHistory = parseUserPriceHistory(saved.rows[0].raw);
      if (savedHistory.precisionLoss || !isValidUserPriceHistory(savedHistory.data)) warning = '新文件已合并，但已有历史仍包含无效、重复或超出分析精度的记录，暂不能用于分析；请检查历史数据';
    } else {
      await db.query("INSERT INTO invest_user_data(kind,symbol,label,as_of,data) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (kind,symbol) DO UPDATE SET label=EXCLUDED.label, as_of=EXCLUDED.as_of, data=EXCLUDED.data, created_at=now()", [b.kind, s, b.label, asOf, JSON.stringify(parsed)]);
    }
    return { symbol: s, kind: b.kind, rows: Array.isArray(parsed) ? parsed.length : parsed.contracts.length, asOf: savedAsOf, ...(warning ? { warning } : {}) };
  });
  app.get('/api/invest/user-data', async () => ({ items: await rows(db, `SELECT id, kind, symbol, label, as_of::text AS "asOf", created_at AS "createdAt",
    CASE WHEN kind='prices' AND jsonb_typeof(data)='array' THEN jsonb_array_length(data)
      WHEN kind='chain' AND jsonb_typeof(data->'contracts')='array' THEN jsonb_array_length(data->'contracts')
      ELSE NULL END AS rows FROM invest_user_data ORDER BY created_at DESC`) }));
  // Return the original JSON as text so unusual historical numbers are not
  // rounded by JavaScript merely by opening or exporting the record.
  app.get('/api/invest/user-data/:id/history', async (req) => {
    const { id } = parse(idParam, req.params);
    const current = await one<{ raw: string; version: string; asOf: string | null }>(db, `SELECT data::text AS raw,
      md5(jsonb_build_array(data, as_of, label)::text) AS version, as_of::text AS "asOf"
      FROM invest_user_data WHERE id=$1 AND kind='prices'`, [id]);
    if (!current) throw notFound('价格历史');
    const revisions = await rows(db, `SELECT id, created_at AS "createdAt", as_of::text AS "asOf"
      FROM invest_price_history_revisions WHERE symbol=(SELECT symbol FROM invest_user_data WHERE id=$1 AND kind='prices') ORDER BY created_at DESC`, [id]);
    const parsedHistory = parseUserPriceHistory(current.raw);
    const parsed = parsedHistory.data;
    const seen = new Set<string>();
    const issues: { row: number; message: string }[] = [];
    for (const row of parsedHistory.precisionRows) issues.push({ row, message: '价格或成交量超出分析精度，原始数据已保留，不能可靠用于计算' });
    if (!Array.isArray(parsed)) issues.push({ row: 0, message: '历史数据不是数组' });
    else parsed.forEach((item: unknown, index: number) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) { issues.push({ row: index + 1, message: '记录不是对象' }); return; }
      const bar = item as Record<string, unknown>;
      if (typeof bar.date !== 'string' || !isCalendarDate(bar.date) || bar.date.startsWith('0000-')) issues.push({ row: index + 1, message: '日期无效' });
      else if (seen.has(bar.date)) issues.push({ row: index + 1, message: `日期 ${bar.date} 重复` });
      else seen.add(bar.date);
      if (![bar.open, bar.high, bar.low, bar.close, bar.volume].every((v) => typeof v === 'number' && Number.isFinite(v))) issues.push({ row: index + 1, message: '开高低收或成交量不是有限数字' });
      else if ((bar.high as number) < Math.max(bar.open as number, bar.close as number) || (bar.low as number) > Math.min(bar.open as number, bar.close as number) || (bar.volume as number) < 0) issues.push({ row: index + 1, message: '开高低收不一致或成交量为负' });
    });
    if (Array.isArray(parsed)) {
      const latest = [...seen].sort().at(-1) ?? null;
      if (latest !== current.asOf) issues.push({ row: 0, message: `保存的截至日期 ${current.asOf ?? '未知'} 与记录中的最新有效日期 ${latest ?? '未知'} 不一致` });
      if (!parsed.length) issues.push({ row: 0, message: '历史数组为空' });
    }
    return { ...current, revisions, issues };
  });
  app.get('/api/invest/user-data/:id/history/:revisionId', async (req) => {
    const params = parse(z.object({ id: uuid, revisionId: uuid }), req.params);
    const revision = await one<{ raw: string }>(db, `SELECT data_text AS raw FROM invest_price_history_revisions
      WHERE symbol=(SELECT symbol FROM invest_user_data WHERE id=$1 AND kind='prices') AND id=$2`, [params.id, params.revisionId]);
    if (!revision) throw notFound('历史版本');
    return revision;
  });
  app.post('/api/invest/user-data/:id/history', { bodyLimit: Number.MAX_SAFE_INTEGER }, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ version: z.string(), raw: z.string().optional(), revisionId: uuid.optional() })
      .refine((v) => (v.raw !== undefined) !== (v.revisionId !== undefined), '请选择修正数据或历史版本'), req.body);
    return tx(db, async (c) => {
      const identity = await one<{ symbol: string }>(c, "SELECT symbol FROM invest_user_data WHERE id=$1 AND kind='prices'", [id]);
      if (!identity) throw notFound('价格历史');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`sunos:price-import:${identity.symbol}`]);
      const current = await one<{ version: string }>(c, `SELECT md5(jsonb_build_array(data, as_of, label)::text) AS version
        FROM invest_user_data WHERE id=$1 AND kind='prices' AND symbol=$2 FOR UPDATE`, [id, identity.symbol]);
      if (!current) throw notFound('价格历史');
      if (current.version !== body.version) throw new HttpError(409, 'PRICE_HISTORY_CHANGED', '价格历史已被其他操作修改，请重新打开检查后再保存');
      let raw = body.raw;
      if (body.revisionId) {
        const revision = await one<{ raw: string }>(c, "SELECT data_text AS raw FROM invest_price_history_revisions WHERE symbol=(SELECT symbol FROM invest_user_data WHERE id=$1 AND kind='prices') AND id=$2", [id, body.revisionId]);
        if (!revision) throw notFound('历史版本');
        raw = revision.raw;
      } else {
        let parsed: unknown;
        try { parsed = JSON.parse(raw!); } catch { throw new HttpError(400, 'PRICE_HISTORY_INVALID', 'JSON 格式无效，未保存'); }
        if (!isValidUserPriceHistory(parsed) || !parsed.length) throw new HttpError(400, 'PRICE_HISTORY_INVALID', '修正后的历史必须是非空数组，日期不能重复，开高低收和成交量须有效；未保存');
      }
      await c.query(`INSERT INTO invest_price_history_revisions(source_id,symbol,label,as_of,data_text)
        SELECT id,symbol,label,as_of,data::text FROM invest_user_data WHERE id=$1`, [id]);
      // Restoring a revision keeps even an invalid historical payload intact.
      // A correction derives as_of from its validated observations.
      if (body.revisionId) {
        await c.query(`UPDATE invest_user_data SET data=$2::jsonb, as_of=(SELECT as_of FROM invest_price_history_revisions WHERE id=$3),
          label=(SELECT label FROM invest_price_history_revisions WHERE id=$3), created_at=now() WHERE id=$1`, [id, raw, body.revisionId]);
      } else {
        const parsed = JSON.parse(raw!) as { date: string }[];
        const latest = parsed.reduce((a, b) => a > b.date ? a : b.date, '');
        await c.query('UPDATE invest_user_data SET data=$2::jsonb, as_of=$3, created_at=now() WHERE id=$1', [id, raw, latest]);
      }
      return { ok: true };
    });
  });
  app.delete('/api/invest/user-data/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await tx(db, async (c) => {
      const identity = await one<{ kind: string; symbol: string }>(c, 'SELECT kind,symbol FROM invest_user_data WHERE id=$1', [id]);
      if (!identity) return;
      if (identity.kind === 'prices') await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`sunos:price-import:${identity.symbol}`]);
      await c.query('DELETE FROM invest_user_data WHERE id=$1 AND kind=$2 AND symbol=$3', [id, identity.kind, identity.symbol]);
    });
    return { ok: true };
  });

  // ---------- theses ----------
  const condition = z.object({ id: z.string().max(20), text: z.string().min(1).max(300), factLabel: z.string().max(200).optional(), op: z.enum(['<', '>', '<=', '>=']).optional(), value: z.number().optional() });
  app.get('/api/invest/theses', async (req) => ({ items: await listTheses(db, parse(z.object({ mapId: uuid.optional(), symbol: symbol.optional() }), req.query)) }));
  app.post('/api/invest/theses', async (req) => {
    const b = parse(z.object({ mapId: uuid.nullable().optional(), symbol, title: z.string().min(1).max(200), thesis: z.string().max(5000).default(''), evidence: z.array(z.string().max(500)).max(20).default([]), conditions: z.array(condition).max(12).default([]) }), req.body);
    const t = await one<ThesisRow>(db, 'INSERT INTO invest_theses(map_id,symbol,title,thesis,evidence,conditions) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [b.mapId ?? null, classify(b.symbol).symbol, b.title, b.thesis, JSON.stringify(b.evidence), JSON.stringify(b.conditions)]);
    return toThesis(t!);
  });
  app.patch('/api/invest/theses/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ title: z.string().min(1).max(200), thesis: z.string().max(5000), evidence: z.array(z.string().max(500)).max(20), conditions: z.array(condition).max(12), status: z.enum(['active', 'broken', 'closed']) }).partial(), req.body);
    const t = await one<ThesisRow>(db, `UPDATE invest_theses SET title=COALESCE($2,title), thesis=COALESCE($3,thesis), evidence=COALESCE($4,evidence), conditions=COALESCE($5,conditions), status=COALESCE($6,status), updated_at=now() WHERE id=$1 RETURNING *`,
      [id, b.title ?? null, b.thesis ?? null, b.evidence ? JSON.stringify(b.evidence) : null, b.conditions ? JSON.stringify(b.conditions) : null, b.status ?? null]);
    if (!t) throw notFound('论点');
    return toThesis(t);
  });
  app.delete('/api/invest/theses/:id', async (req) => { await db.query('DELETE FROM invest_theses WHERE id=$1', [parse(idParam, req.params).id]); return { ok: true }; });
  /** Daily automatic thesis checks: the thesis-review workflow, created from its template on first use. */
  app.get('/api/invest/theses/schedule', async () => {
    const wf = await one<{ id: string; enabled: boolean; next_run_at: string | null }>(db, "SELECT id, enabled, next_run_at FROM workflows WHERE template_id='invest-thesis-review' ORDER BY created_at LIMIT 1");
    return { workflowId: wf?.id ?? null, enabled: wf?.enabled ?? false, nextRunAt: wf?.next_run_at ?? null };
  });
  app.put('/api/invest/theses/schedule', async (req) => {
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    const wf = await tx(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:invest-thesis-review'))");
      let wf = await one<any>(c, "SELECT * FROM workflows WHERE template_id='invest-thesis-review' ORDER BY created_at LIMIT 1");
      if (!wf) {
        const t = investTemplates.find((x) => x.id === 'invest-thesis-review')!;
        wf = await one<any>(c, 'INSERT INTO workflows(name,description,icon,graph,trigger,inputs,template_id,enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,false) RETURNING *', [t.name, t.description, t.icon, JSON.stringify(t.graph), JSON.stringify(t.trigger), JSON.stringify(t.inputs), t.id]);
      }
      return wf as { id: string };
    });
    const row = await setWorkflowEnabled(db, engine, wf.id, enabled, true);
    return { workflowId: row.id, enabled: row.enabled, nextRunAt: row.next_run_at };
  });

  app.post('/api/invest/theses/:id/check', async (req) => {
    const data = await InvestData.create(db);
    const r = await checkThesis(db, data, parse(idParam, req.params).id);
    if (!r) throw notFound('论点');
    return r;
  });
};

export const sectionIdList = Object.keys(sectionLabels) as SectionId[];
