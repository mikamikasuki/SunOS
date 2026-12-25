import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KNOWLEDGE_DAYS, MARKET_DAYS, mapFreshness } from '../../apps/server/src/maps/freshness.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Map freshness (apps/server/src/maps/freshness.ts) and its use in GET /api/maps/:id and the dashboard 'stale'
// attention item. No model calls; maps are inserted directly with SQL.

const NOW = new Date('2026-11-14T00:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY).toISOString();
// The API and dashboard compare against the server's real clock, so their fixtures count back from the real now:
// with the fixed NOW they read one day older once the real date passed it (failed after midnight UTC, 2026-11-14).
const realDaysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

describe('mapFreshness (pure)', () => {
  it('returns null for mind maps', () => {
    expect(mapFreshness({ kind: 'mind', created_at: daysAgo(999), meta: {} }, NOW)).toBeNull();
  });

  it('gives knowledge maps with intent learn the 365-day limit', () => {
    const f = mapFreshness({ kind: 'knowledge', created_at: daysAgo(10), meta: { atlas: { intent: 'learn' } } }, NOW);
    expect(f?.limitDays).toBe(KNOWLEDGE_DAYS);
    expect(f?.limitDays).toBe(365);
  });

  it.each(['decide', 'plan', 'solve'])('gives knowledge maps with intent %s the 90-day limit', (intent) => {
    const f = mapFreshness({ kind: 'knowledge', created_at: daysAgo(10), meta: { atlas: { intent } } }, NOW);
    expect(f?.limitDays).toBe(MARKET_DAYS);
    expect(f?.limitDays).toBe(90);
  });

  it('gives any knowledge map with atlas.reality the 90-day limit', () => {
    const f = mapFreshness({ kind: 'knowledge', created_at: daysAgo(10), meta: { atlas: { intent: 'learn', reality: { checks: [] } } } }, NOW);
    expect(f?.limitDays).toBe(90);
  });

  it('gives life maps the 90-day limit', () => {
    const f = mapFreshness({ kind: 'life', created_at: daysAgo(10), meta: {} }, NOW);
    expect(f?.limitDays).toBe(90);
  });

  it('counts age from meta.generation.finishedAt when it is a valid date', () => {
    const finishedAt = daysAgo(30);
    const f = mapFreshness({ kind: 'life', created_at: daysAgo(500), meta: { generation: { finishedAt } } }, NOW);
    expect(f?.since).toBe(finishedAt);
    expect(f?.ageDays).toBe(30);
  });

  it('falls back to created_at, or createdAt, when finishedAt is missing or invalid', () => {
    const fromSnake = mapFreshness({ kind: 'life', created_at: daysAgo(40), meta: { generation: { finishedAt: 'not-a-date' } } }, NOW);
    expect(fromSnake?.since).toBe(daysAgo(40));
    expect(fromSnake?.ageDays).toBe(40);
    const fromCamel = mapFreshness({ kind: 'life', createdAt: daysAgo(12), meta: {} }, NOW);
    expect(fromCamel?.ageDays).toBe(12);
  });

  it('returns null when neither finishedAt nor created_at/createdAt is a valid date', () => {
    expect(mapFreshness({ kind: 'life', created_at: 'garbage', meta: { generation: { finishedAt: 'nope' } } }, NOW)).toBeNull();
    expect(mapFreshness({ kind: 'knowledge', meta: {} }, NOW)).toBeNull();
  });

  it('is stale only when ageDays is strictly greater than the limit', () => {
    const atLimit = mapFreshness({ kind: 'life', created_at: daysAgo(90), meta: {} }, NOW);
    expect(atLimit?.ageDays).toBe(90);
    expect(atLimit?.stale).toBe(false);

    const overLimit = mapFreshness({ kind: 'life', created_at: daysAgo(91), meta: {} }, NOW);
    expect(overLimit?.ageDays).toBe(91);
    expect(overLimit?.stale).toBe(true);

    const learnAtLimit = mapFreshness({ kind: 'knowledge', created_at: daysAgo(365), meta: { atlas: { intent: 'learn' } } }, NOW);
    expect(learnAtLimit?.stale).toBe(false);
    const learnOver = mapFreshness({ kind: 'knowledge', created_at: daysAgo(366), meta: { atlas: { intent: 'learn' } } }, NOW);
    expect(learnOver?.stale).toBe(true);
  });

  it('gives different reason text for market-dependent and knowledge maps', () => {
    const market = mapFreshness({ kind: 'life', created_at: daysAgo(1), meta: {} }, NOW);
    const knowledge = mapFreshness({ kind: 'knowledge', created_at: daysAgo(1), meta: { atlas: { intent: 'learn' } } }, NOW);
    expect(market?.reason).toBeTruthy();
    expect(knowledge?.reason).toBeTruthy();
    expect(market?.reason).not.toBe(knowledge?.reason);
  });
});

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_freshness' }); }, 120_000);
afterAll(async () => { await t?.close(); });

async function insertMap(kind: string, title: string, meta: Record<string, unknown>, opts: { createdAt?: string; updatedAt?: string } = {}) {
  const r = await t.db.query(
    'INSERT INTO maps(kind, title, meta, created_at, updated_at) VALUES ($1, $2, $3::jsonb, COALESCE($4::timestamptz, now()), COALESCE($5::timestamptz, now())) RETURNING id',
    [kind, title, JSON.stringify(meta), opts.createdAt ?? null, opts.updatedAt ?? null],
  );
  return r.rows[0].id as string;
}

describe('GET /api/maps/:id freshness', () => {
  it('reports stale false for a fresh knowledge map', async () => {
    const id = await insertMap('knowledge', '新鲜的知识地图', { atlas: { intent: 'decide' }, generation: { finishedAt: realDaysAgo(5) } });
    const res = await t.call('GET', `/api/maps/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.freshness).toBeTruthy();
    expect(res.body.freshness.stale).toBe(false);
    expect(res.body.freshness.limitDays).toBe(MARKET_DAYS);
  });

  it('reports stale true after finishedAt is 120 days ago with intent decide', async () => {
    const id = await insertMap('knowledge', '过期的决策地图', { atlas: { intent: 'decide' }, generation: { finishedAt: realDaysAgo(120) } });
    const res = await t.call('GET', `/api/maps/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.freshness.stale).toBe(true);
    expect(res.body.freshness.ageDays).toBe(120);
    expect(res.body.freshness.limitDays).toBe(MARKET_DAYS);
  });

  it('returns freshness null for a mind map', async () => {
    const id = await insertMap('mind', '思维导图', {});
    const res = await t.call('GET', `/api/maps/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.freshness).toBeNull();
  });
});

describe('GET /api/dashboard stale attention item', () => {
  async function clean() {
    await t.db.query('DELETE FROM maps');
  }

  async function staleItems() {
    const res = await t.call('GET', '/api/dashboard');
    expect(res.status).toBe(200);
    return (res.body.attention as any[]).filter((a) => a.kind === 'stale');
  }

  it('shows a recently updated decision map whose finishedAt is 120 days ago', async () => {
    await clean();
    const id = await insertMap('knowledge', '买房决策', { atlas: { intent: 'decide' }, generation: { finishedAt: realDaysAgo(120) } }, { updatedAt: realDaysAgo(2) });
    const items = await staleItems();
    expect(items).toHaveLength(1);
    expect(items[0].href).toBe(`/maps/${id}`);
  });

  it('does not show a learning map 120 days old (limit 365)', async () => {
    await clean();
    await insertMap('knowledge', '学习地图', { atlas: { intent: 'learn' }, generation: { finishedAt: realDaysAgo(120) } }, { updatedAt: realDaysAgo(2) });
    expect(await staleItems()).toHaveLength(0);
  });

  it('does not show a decision map not updated in the last 30 days', async () => {
    await clean();
    await insertMap('knowledge', '旧的决策地图', { atlas: { intent: 'decide' }, generation: { finishedAt: realDaysAgo(120) } }, { updatedAt: realDaysAgo(40) });
    expect(await staleItems()).toHaveLength(0);
  });

  it('shows at most 2 stale items', async () => {
    await clean();
    for (let i = 0; i < 3; i++) {
      await insertMap('knowledge', `过期决策 ${i}`, { atlas: { intent: 'plan' }, generation: { finishedAt: realDaysAgo(120 + i) } }, { updatedAt: realDaysAgo(1) });
    }
    expect(await staleItems()).toHaveLength(2);
  });
});
