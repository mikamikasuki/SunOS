import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;

describe('POST /api/brief/:id/retry enrichment failure', () => {
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_brief_enrich_retry' }); }, 120_000);
  afterAll(async () => { await t?.close(); });
  afterEach(() => vi.restoreAllMocks());

  it('finishes as partial and retains the failed item and its existing content', async () => {
    const generate = vi.spyOn(t.ctx.ai, 'generate').mockRejectedValue(Object.assign(new Error('Provider temporarily unavailable'), { code: 'PROVIDER_FAILURE' }));

    const originalItem = {
      kind: 'news', keyword: 'example', category: 'tech', headline: 'Example headline',
      title: 'Example article', url: 'https://news.ycombinator.com/item?id=1', source: "hn", sourceLabel: 'Hacker News',
      date: null, what: 'Existing summary', why: 'Existing reason', action: 'Existing action', level: '值得看',
      enrichState: 'failed', enrichErrorCategory: 'other', enrichError: '扩写未能完成',
    };
    const result = await t.db.query(
      `INSERT INTO daily_briefs(status, stage, theme, items, stats, finished_at)
       VALUES ('failed', 'done', 'Existing theme', $1::jsonb, $2::jsonb, now()) RETURNING id`,
      [JSON.stringify([originalItem]), JSON.stringify({ retainedStat: 'keep-me' })],
    );
    const id = (result.rows[0] as { id: string }).id;

    const started = await t.call('POST', `/api/brief/${id}/retry`);
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ started: true, retrying: 1 });

    let brief: any;
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await t.call('GET', `/api/brief/${id}`);
      expect(response.status).toBe(200);
      brief = response.body;
      if (brief.status !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(brief.status).toBe('done');
    expect(brief.stats).toMatchObject({ partial: true, enrichmentFailures: 1, retainedStat: 'keep-me' });
    expect(brief.theme).toBe('Existing theme');
    expect(brief.items).toHaveLength(1);
    expect(brief.items[0]).toMatchObject({
      ...originalItem,
      enrichState: 'failed',
      enrichErrorCategory: 'provider',
      enrichError: expect.stringMatching(/服务|暂不可用|重试|检查/),
    });
    expect(brief.items[0].enrichError).toBeTruthy();
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
