import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';
import { seedDefaultModels } from '../../apps/server/src/model-defaults.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { await t?.close(); });

describe('startup model defaults', () => {
  it('seeds only an absent setting and preserves selected, feature-specific, and explicit null values', async () => {
    await t.ctx.db.query("DELETE FROM settings WHERE key='models'");
    await seedDefaultModels(t.ctx.db, true, 'codex-cli', 'gpt-6.1-sol');
    const seeded = (await t.ctx.db.query("SELECT value FROM settings WHERE key='models'")).rows[0].value;
    expect(seeded).toEqual({ default: { providerId: 'codex-cli', model: 'gpt-6.1-sol', effort: 'low' }, features: {} });

    const chosen = { default: { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' }, features: { chat: { providerId: 'ollama', model: 'local', effort: 'medium' } } };
    await t.ctx.db.query("UPDATE settings SET value=$1 WHERE key='models'", [JSON.stringify(chosen)]);
    await seedDefaultModels(t.ctx.db, true, 'codex-cli', 'gpt-6.1-sol');
    expect((await t.ctx.db.query("SELECT value FROM settings WHERE key='models'")).rows[0].value).toEqual(chosen);

    await t.ctx.db.query("UPDATE settings SET value='null'::jsonb WHERE key='models'");
    await seedDefaultModels(t.ctx.db, true, 'codex-cli', 'gpt-6.1-sol');
    expect((await t.ctx.db.query("SELECT value FROM settings WHERE key='models'")).rows[0].value).toBeNull();
  });
});

describe('investment CSV replacement safeguards', () => {
  it('rejects a mixed holdings replacement and preserves prior holdings while append and preview remain available', async () => {
    const portfolio = (await t.call('POST', '/api/invest/portfolios', { name: 'CSV regression' })).body;
    await t.call('POST', `/api/invest/portfolios/${portfolio.id}/holdings`, { symbol: 'OLD', name: 'Existing', assetClass: 'stock', currency: 'USD', quantity: 2, price: 10 });
    const csv = 'Symbol,Description,Quantity,Price\nNEW,New holding,3,20\nBAD,Bad quantity,abc,\n';
    const preview = await t.call('POST', `/api/invest/portfolios/${portfolio.id}/import`, { csv });
    expect(preview.status).toBe(200);
    expect(preview.body.issues.some((issue: any) => issue.level === 'error')).toBe(true);
    const append = await t.call('POST', `/api/invest/portfolios/${portfolio.id}/import`, { csv, commit: true });
    expect(append.status).toBe(200);
    expect((await t.call('GET', `/api/invest/portfolios/${portfolio.id}`)).body.holdings.map((h: any) => h.symbol)).toEqual(expect.arrayContaining(['OLD', 'NEW']));

    const rejectedReplace = await t.call('POST', `/api/invest/portfolios/${portfolio.id}/import`, { csv, commit: true, replace: true });
    expect(rejectedReplace.status).toBe(400);
    expect(rejectedReplace.body.error.code).toBe('CSV_INVALID');
    expect((await t.call('GET', `/api/invest/portfolios/${portfolio.id}`)).body.holdings.map((h: any) => h.symbol)).toEqual(expect.arrayContaining(['OLD', 'NEW']));

    const validReplace = await t.call('POST', `/api/invest/portfolios/${portfolio.id}/import`, { csv: 'Symbol,Description,Quantity,Price\nREPLACEMENT,Valid holding,1,25\n', commit: true, replace: true });
    expect(validReplace.status).toBe(200);
    expect((await t.call('GET', `/api/invest/portfolios/${portfolio.id}`)).body.holdings.map((h: any) => h.symbol)).toEqual(['REPLACEMENT']);
  });

  it('rejects an invalid price row without replacing stored history and accepts valid zero and negative closes', async () => {
    const url = '/api/invest/user-data';
    const valid = 'Date,Close\n2026-01-02,0\n2026-01-05,-1\n';
    const first = await t.call('POST', url, { kind: 'prices', symbol: 'TEST', csv: valid });
    expect(first.status).toBe(200);
    const before = (await t.ctx.db.query("SELECT data FROM invest_user_data WHERE kind='prices' AND symbol='TEST'")).rows[0].data;
    const bad = await t.call('POST', url, { kind: 'prices', symbol: 'TEST', csv: 'Date,Close\n2026-02-02,10\n2026-02-03,11\nnot-a-date,12\n' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('CSV_INVALID');
    expect((await t.ctx.db.query("SELECT data FROM invest_user_data WHERE kind='prices' AND symbol='TEST'")).rows[0].data).toEqual(before);
    const replacement = await t.call('POST', url, { kind: 'prices', symbol: 'TEST', csv: 'Date,Close\n2026-02-02,10\n2026-02-03,11\n' });
    expect(replacement.status).toBe(200);
    expect(replacement.body.rows).toBe(2);
    const invalidDate = await t.call('POST', url, { kind: 'prices', symbol: 'DATE', csv: 'Date,Close\n2026-02-30,1\n2026-03-01,2\n' });
    expect(invalidDate.status).toBe(400);
  });
});
