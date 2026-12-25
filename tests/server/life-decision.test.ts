import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { settleLifeEssentials, settleLifeOverview } from '../../apps/server/src/maps/life.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Life plans carry the decision engine of 探索 maps: per-path 六律 fields and 收益结构, a recommended path, the
// structured 孙学 lens, a 须知 tab written by its own call, and 里程碑对照 against the map's records. Model stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_life_decision' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

const path = (name: string, extra: Record<string, unknown> = {}) => ({
  name, summary: '怎么走', reality: '真实情况', fits: '适合谁', cost: '半年', odds: '中',
  reversibility: '随时可以回到原岗位', trend: { direction: '增长', why: '岗位数一年涨 30%' },
  crowding: { level: '一般', figure: '毕业后同类硕士约 2 万人争 1.5 万个对口岗位', edge: '有现场电工经验' },
  accrues: '控制系统作品', mainstream: false,
  payoff: { maxLoss: 20000, upside: 150000, upsideBasis: '招聘平台同岗中位年薪差', smallestTest: '做一个 PLC 小项目', testCost: 500 },
  ...extra,
});

const OVERVIEW = () => ({
  situation: '工作三年', coreProblem: '本质是终点岗位供需', paths: [path('转具身智能'), path('留在现场电工', { mainstream: true })],
  recommended: { path: '转具身智能', why: '已有现场经验' }, decisions: [], priorities: [], firstWeek: ['做一个小项目'],
  risks: [{ risk: '找不到岗', signal: '投 30 份没有面试', response: '回到电工' }], signals: ['3 个月内拿到 2 个面试', '完成一个 PLC 项目'],
});
const ESSENTIALS = () => ({
  prerequisites: [{ item: '电工证', detail: '查证书有效期' }], timeline: [{ when: '每年 3 月', what: '春招开始' }],
  askWho: [{ who: '在做具身智能的工程师', ask: ['团队招什么背景'] }], costs: [{ item: '课程', range: '0-3000 元' }],
  faq: [{ q: '要读研吗', a: '不一定' }], redFlags: [], resources: [{ title: '官方', kind: '官方', url: 'https://example.org' }],
});
const isEssentials = (req: any) => 'askWho' in (req.schema?.properties ?? {});
const isOverview = (req: any) => 'coreProblem' in (req.schema?.properties ?? {});
const isMilestones = (req: any) => 'warnings' in (req.schema?.properties ?? {}) && 'signals' in (req.schema?.properties ?? {}) && !isOverview(req);

const poll = async (id: string) => {
  for (let i = 0; i < 400; i++) {
    const d = (await t.call('GET', `/api/maps/${id}`)).body;
    if (['done', 'failed'].includes(d.map.meta.generation?.status)) return d;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('generation did not finish');
};

function stub(over: { essentials?: () => unknown; milestones?: (req: any) => unknown } = {}) {
  const calls: any[] = [];
  vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    calls.push(req);
    if (req.schema?.properties?.nodes) return wrap({ title: '转具身智能', nodes: [{ ref: 'a', parent: 'root', kind: 'goal', title: '拿到岗位' }] }) as any;
    if (isEssentials(req)) return wrap((over.essentials ?? ESSENTIALS)()) as any;
    if (isMilestones(req)) return wrap(over.milestones?.(req) ?? { signals: [], warnings: [] }) as any;
    if (isOverview(req)) return wrap(OVERVIEW()) as any;
    return wrap({ choice: '' }) as any; // the labor card fails validation; it never fails the map
  });
  return calls;
}

describe('settleLifeOverview', () => {
  it('drops a recommended path that is not listed, and keeps one that is', () => {
    expect(settleLifeOverview({ paths: [path('A')], recommended: { path: 'B', why: '' } }).recommended).toBeUndefined();
    expect(settleLifeOverview({ paths: [path('A')], recommended: { path: ' A ', why: '因为' } }).recommended).toEqual({ path: 'A', why: '因为' });
  });

  it('keeps money as non-negative numbers or null', () => {
    const p = settleLifeOverview({ paths: [path('A', { payoff: { maxLoss: '两万', upside: -5, upsideBasis: '', smallestTest: '试', testCost: Number.NaN } })] }).paths[0];
    expect(p.payoff).toEqual({ maxLoss: null, upside: null, upsideBasis: '', smallestTest: '试', testCost: null });
  });

  it('removes a crowding verdict that rests only on entry figures, and keeps one about the end', () => {
    const entry = settleLifeOverview({ paths: [path('A', { crowding: { level: '拥挤', figure: '报录比 20:1，录取率 5%', edge: '' } })] }).paths[0];
    expect(entry.crowding).toBeUndefined();
    expect(settleLifeOverview({ paths: [path('A')] }).paths[0].crowding.level).toBe('一般');
  });

  it('removes a trend or crowding level outside the allowed values instead of guessing', () => {
    const p = settleLifeOverview({ paths: [path('A', { trend: { direction: '大涨', why: '' }, crowding: { level: '很挤', figure: '毕业后', edge: '' } })] }).paths[0];
    expect(p.trend).toBeUndefined();
    expect(p.crowding).toBeUndefined();
  });

  it('drops paths without a name', () => {
    expect(settleLifeOverview({ paths: [path(''), path('A')] }).paths.map((p: any) => p.name)).toEqual(['A']);
  });
});

describe('settleLifeEssentials', () => {
  it('keeps well-formed entries and a link only when it is http(s)', () => {
    const e = settleLifeEssentials({ prerequisites: [{ item: '', detail: 'x' }, { item: '证', detail: '查' }], askWho: [{ who: '工程师', ask: ['', '招什么人'] }, { who: '空', ask: [] }],
      resources: [{ title: '坏链接', kind: '工具', url: 'javascript:alert(1)' }, { title: '好链接', kind: '官方', url: 'https://example.org' }], redFlags: ['', '胸痛'] });
    expect(e.prerequisites).toEqual([{ item: '证', detail: '查' }]);
    expect(e.askWho).toEqual([{ who: '工程师', ask: ['招什么人'] }]);
    expect(e.resources).toEqual([{ title: '坏链接', kind: '工具' }, { title: '好链接', kind: '官方', url: 'https://example.org' }]);
    expect(e.redFlags).toEqual(['胸痛']);
    expect(e.timeline).toEqual([]);
  });
});

describe('a generated life map', () => {
  it('asks for the decision fields on every path, judged at the end, and saves the overview and 须知', async () => {
    const calls = stub();
    const d = await poll((await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: '转行做具身智能', reality: false })).body.map.id);
    expect(d.map.meta.generation.status).toBe('done');
    const overview = calls.find(isOverview);
    expect(overview.schema.properties.paths.items.required).toEqual(expect.arrayContaining(['trend', 'crowding', 'accrues', 'mainstream', 'payoff', 'reversibility']));
    expect(overview.schema.required).toContain('recommended');
    expect(overview.prompt).toContain('不写入口的录取竞争');
    expect(d.map.meta.life.recommended).toEqual({ path: '转具身智能', why: '已有现场经验' });
    expect(d.map.meta.life.paths[0].payoff.upside).toBe(150000);
    expect(d.map.meta.lifeEssentials).toMatchObject({ prerequisites: [{ item: '电工证' }], askWho: [{ who: '在做具身智能的工程师' }] });
    expect(calls.filter(isEssentials)).toHaveLength(1);
  });

  it('a failed 须知 call is kept on the map, the map still finishes, and the retry fills it', async () => {
    stub({ essentials: () => { throw new Error('模型不可用'); } });
    const d = await poll((await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: '今年减重 8kg', reality: false })).body.map.id);
    expect(d.map.meta.generation.status).toBe('done');
    expect(d.map.meta.lifeEssentials).toMatchObject({ status: 'failed', error: '模型不可用' });
    vi.restoreAllMocks();
    stub();
    const retry = await t.call('POST', `/api/maps/${d.map.id}/life/essentials`, {});
    expect(retry.status).toBe(200);
    expect((await t.call('GET', `/api/maps/${d.map.id}`)).body.map.meta.lifeEssentials.timeline).toEqual([{ when: '每年 3 月', what: '春招开始' }]);
  });

  it('里程碑对照 quotes this map\'s to-dos, says 没有记录 without a quote, and is saved on the map', async () => {
    stub({ milestones: (req) => {
      expect(req.prompt).toContain('完成：做完 PLC 小项目');
      return { signals: [{ index: 2, status: 'reached', evidence: '做完 PLC 小项目', next: '' }, { index: 1, status: 'reached', evidence: '拿到了 offer', next: '' }], warnings: [] };
    } });
    const d = await poll((await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: '转行做具身智能（对照）', reality: false })).body.map.id);
    const task = await t.call('POST', '/api/tasks', { title: '做完 PLC 小项目', mapId: d.map.id });
    expect(task.status).toBe(200);
    expect((await t.call('PATCH', `/api/tasks/${task.body.id ?? task.body.task?.id}`, { status: 'done' })).status).toBe(200);
    const res = await t.call('POST', `/api/maps/${d.map.id}/life/milestones`, {});
    expect(res.status).toBe(200);
    const byText = Object.fromEntries(res.body.milestones.signals.map((s: any) => [s.signal, s.status]));
    expect(byText['完成一个 PLC 项目']).toBe('reached');
    // 「拿到了 offer」 is not in the records, so it cannot count as reached.
    expect(byText['3 个月内拿到 2 个面试']).toBe('no_record');
    expect((await t.call('GET', `/api/maps/${d.map.id}`)).body.map.meta.milestones.records).toBeGreaterThan(0);
  });

  it('里程碑对照 is refused for other map kinds and for a life map without signals', async () => {
    const k = (await t.call('POST', '/api/maps', { kind: 'knowledge', title: '学摄影' })).body.map.id;
    expect((await t.call('POST', `/api/maps/${k}/life/milestones`, {})).status).toBe(400);
    const blank = (await t.call('POST', '/api/maps', { kind: 'life', title: '空白规划' })).body.map.id;
    const res = await t.call('POST', `/api/maps/${blank}/life/milestones`, {});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('NO_SIGNALS');
  });

  it('a path with a backed upside at least 3 times its loss checks 「非对称机会」 in 每日修炼', async () => {
    stub();
    const d = await poll((await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: '非对称测试', reality: false })).body.map.id);
    const training = (await t.call('GET', '/api/training')).body.today;
    const item = training.items.find((x: any) => x.id === 'asymmetric');
    expect(item.auto).toBe(true);
    // Every life map in this file has the same qualifying path, and the card lists at most three; any of them shows it.
    const lifeIds = new Set((await t.call('GET', '/api/maps')).body.items.filter((m: any) => m.kind === 'life').map((m: any) => `/maps/${m.id}`));
    expect(lifeIds.has(`/maps/${d.map.id}`)).toBe(true);
    expect(item.evidence.some((e: any) => lifeIds.has(e.href) && e.text.includes('「转具身智能」') && e.text.includes('7.5 倍'))).toBe(true);
  });
});
