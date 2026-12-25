import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestApp, type TestApp } from './helpers.js';

// Probe tests: find data-loss and error-handling bugs in upload, import/export, backup/restore and saving.
// Model calls are stubbed. Each probe asserts what a user would expect; failing assertions are real findings.

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const aiStub = (json: unknown) => ({ text: '', json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 }) as any;

let objectDir: string;
const originalObjectStoreDir = process.env.OBJECT_STORE_DIR;
let a: TestApp;

beforeAll(async () => {
  objectDir = await mkdtemp(join(tmpdir(), 'sunos-probe-assets-'));
  process.env.OBJECT_STORE_DIR = objectDir;
  a = await setupTestApp({ prefix: 'sunos_probe_files' });
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  try { await a?.close(); }
  finally {
    if (originalObjectStoreDir === undefined) delete process.env.OBJECT_STORE_DIR;
    else process.env.OBJECT_STORE_DIR = originalObjectStoreDir;
    await rm(objectDir, { recursive: true, force: true });
  }
});

const decoded = (entries: Array<{ __sunos_row_json: string }> = []) => entries.map((e) => JSON.parse(e.__sunos_row_json));

describe('probe 1: backup round trip', () => {
  it('every user record kind survives export then restore into a fresh app', async () => {
    const src = await setupTestApp({ prefix: 'sunos_probe_bk_src' });
    const dst = await setupTestApp({ prefix: 'sunos_probe_bk_dst' });
    try {
      // Seed one record of each kind on the source.
      const map = (await src.call('POST', '/api/maps/import', { kind: 'knowledge', markdown: '# 探针地图\n- 一级A\n  - 二级A1\n- 一级B\n' })).body;
      const mapId: string = map.map.id;
      const journal = (await src.call('POST', '/api/journal', { kind: 'note', title: '探针日记', body: '正文内容' })).body;
      await src.call('POST', '/api/tasks', { title: '探针待办' });
      const conv = (await src.call('POST', '/api/chat/conversations', { title: '探针对话' })).body;
      await src.db.query("INSERT INTO chat_messages(conversation_id,role,content) VALUES ($1,'user','问题一'),($1,'assistant','回答一')", [conv.id]);
      await src.db.query("INSERT INTO settings(key,value) VALUES ('memory',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value",
        [JSON.stringify({ facts: [{ id: '11111111-1111-4111-8111-111111111111', text: '探针事实', at: new Date().toISOString(), source: 'chat' }] })]);
      await src.db.query("INSERT INTO settings(key,value) VALUES ('profile',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ name: '探针', about: '关于我' })]);
      const workflow = (await src.call('GET', '/api/workflows/catalog')).body;
      const wf = await src.call('POST', '/api/workflows', { templateId: workflow.templates[0].id });
      expect(wf.status).toBe(200);
      await src.db.query("INSERT INTO inbox_items(title,body) VALUES ('探针消息','内容')");
      await src.call('POST', '/api/health/metrics', { items: [{ metric: 'steps', value: 1234, date: '2026-10-20' }] });

      const backup = (await src.call('GET', '/api/backup')).body;
      const restore = await dst.call('POST', '/api/backup/restore', backup);
      expect(restore.status).toBe(200);

      // Check each kind on the destination.
      const count = async (table: string) => Number((await dst.db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
      expect(await count('maps')).toBe(1);
      expect(await count('map_nodes')).toBeGreaterThanOrEqual(4);
      expect(await count('journal_entries')).toBe(1);
      expect(await count('tasks')).toBe(1);
      expect(await count('conversations')).toBe(1);
      expect(await count('chat_messages')).toBe(2);
      expect(await count('workflows')).toBeGreaterThanOrEqual(1);
      expect(await count('inbox_items')).toBe(1);
      expect(await count('health_metrics')).toBe(1);
      const memory = (await dst.db.query("SELECT value FROM settings WHERE key='memory'")).rows[0];
      expect(memory?.value.facts?.[0]?.text).toBe('探针事实');
      const profile = (await dst.db.query("SELECT value FROM settings WHERE key='profile'")).rows[0];
      expect(profile?.value.about).toBe('关于我');
      const restoredMap = (await dst.call('GET', `/api/maps/${mapId}`)).body;
      expect(restoredMap.nodes.map((n: any) => n.title)).toEqual(expect.arrayContaining(['一级A', '二级A1', '一级B']));
      expect((await dst.call('GET', `/api/journal/${journal.id}`)).body.body).toBe('正文内容');
      // Expected: a backup should include the chat messages and memory facts (they are in TABLES / settings).
      expect((await dst.call('GET', `/api/chat/conversations/${conv.id}`)).body.messages).toHaveLength(2);
      expect((await dst.call('GET', '/api/settings/memory')).body.facts[0].text).toBe('探针事实');
      // Every table in the app schema is either in the backup or deliberately excluded (BACKUP_EXCLUDED in
      // routes/backup.ts); a new table in neither list would silently drop out of backups.
      const { BACKUP_EXCLUDED } = await import('../../apps/server/src/routes/backup.js');
      const schemaTables = (await src.db.query("SELECT tablename FROM pg_tables WHERE schemaname='app' AND tablename NOT IN ('restore_asset_files')")).rows.map((r) => r.tablename);
      const missingFromBackup = schemaTables.filter((t) => !Object.hasOwn(backup.tables, t) && !(BACKUP_EXCLUDED as readonly string[]).includes(t));
      expect(missingFromBackup).toEqual([]);
      expect([...BACKUP_EXCLUDED].sort()).toEqual(['invest_cache', 'schema_migrations']);
    } finally {
      await Promise.all([src.close(), dst.close()]);
    }
  }, 120_000);
});

describe('probe 2: map export then import', () => {
  it('node titles, hierarchy and links survive export and re-import', async () => {
    const made = (await a.call('POST', '/api/maps/import', { kind: 'knowledge', markdown: '# 往返地图\n- 甲\n  - 甲1\n  - 甲2\n- 乙\n' })).body;
    const mapId = made.map.id;
    const nodes = made.nodes as any[];
    const n1 = nodes.find((n) => n.title === '甲1');
    const n2 = nodes.find((n) => n.title === '乙');
    const link = await a.call('POST', `/api/maps/${mapId}/links`, { sourceId: n1.id, targetId: n2.id, kind: 'related', label: '相关' });
    expect(link.status).toBe(200);

    const exported = await a.call('GET', `/api/maps/${mapId}/export`);
    expect(exported.status).toBe(200);
    const again = await a.call('POST', '/api/maps/import', { kind: 'knowledge', markdown: exported.raw });
    expect(again.status).toBe(200);
    const titles = (again.body.nodes as any[]).map((n) => n.title).sort();
    const original = nodes.map((n) => n.title).sort();
    expect(titles).toEqual(expect.arrayContaining(['甲', '甲1', '甲2', '乙']));
    expect(titles.length).toBe(original.length);
    const byTitle = (list: any[], t: string) => list.find((n) => n.title === t);
    const reParent = byTitle(again.body.nodes, '甲1')?.parentId;
    expect(reParent).toBe(byTitle(again.body.nodes, '甲')?.id);
  });
});

describe('probe 3: journal create, edit, delete', () => {
  it('PATCH persists and deleted entries return 404 on edit', async () => {
    const created = (await a.call('POST', '/api/journal', { kind: 'note', title: '原标题', body: '原内容' })).body;
    const patched = await a.call('PATCH', `/api/journal/${created.id}`, { title: '新标题', body: '新内容' });
    expect(patched.status).toBe(200);
    const got = (await a.call('GET', `/api/journal/${created.id}`)).body;
    expect(got.title).toBe('新标题');
    expect(got.body).toBe('新内容');
    expect((await a.call('DELETE', `/api/journal/${created.id}`)).status).toBe(200);
    expect((await a.call('GET', `/api/journal/${created.id}`)).status).toBe(404);
    const editDeleted = await a.call('PATCH', `/api/journal/${created.id}`, { body: '复活?' });
    expect(editDeleted.status).toBe(404);
  });

  it('an over-limit body is a clear 400, not 500 or silent truncation', async () => {
    const res = await a.call('POST', '/api/journal', { kind: 'note', title: 'x', body: 'a'.repeat(50_001) });
    expect(res.status).toBe(400);
  });
});

describe('probe 4: health CSV import', () => {
  const csv = '日期,体重,静息心率\n2026-10-20,70.5,58\n2026-10-21,71,60\n';
  it('valid CSV imports, and re-importing the same file does not duplicate rows', async () => {
    const first = await a.call('POST', '/api/health/import/csv', { text: csv });
    expect(first.status).toBe(200);
    const countRows = async () => Number((await a.db.query("SELECT count(*)::int n FROM health_metrics WHERE source='csv'")).rows[0].n);
    const before = await countRows();
    expect(before).toBe(4);
    const second = await a.call('POST', '/api/health/import/csv', { text: csv });
    expect(second.status).toBe(200);
    expect(await countRows()).toBe(before);
    const imports = (await a.call('GET', '/api/health/imports')).body.items;
    expect(imports.length).toBeGreaterThanOrEqual(2);
  });

  it('empty and garbled files give a clear 400', async () => {
    expect((await a.call('POST', '/api/health/import/csv', { text: '' })).status).toBe(400);
    const garbled = await a.call('POST', '/api/health/import/csv', { text: 'hello,world\n1,2' });
    expect(garbled.status).toBe(400);
    expect(garbled.body?.error?.code ?? garbled.body?.code).toBe('CSV_INVALID');
  });

  it('an oversized CSV is rejected cleanly', async () => {
    const res = await a.call('POST', '/api/health/import/csv', { text: `日期,步数\n${'2026-10-20,1\n'.repeat(2_000_000)}` });
    expect([400, 413]).toContain(res.status);
  });
});

describe('probe 5: Apple health import', () => {
  it('malformed XML gives a clear 400 (not an accepted import that fails later)', async () => {
    const res = await a.app.inject({ method: 'POST', url: '/api/health/import/apple?name=export.xml', payload: '<not-health>', headers: { 'content-type': 'application/octet-stream' } });
    expect(res.statusCode).toBe(400);
  });

  it('empty upload gives a clear 400', async () => {
    const res = await a.app.inject({ method: 'POST', url: '/api/health/import/apple?name=export.xml', payload: '', headers: { 'content-type': 'application/octet-stream' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('probe 6: meal photo upload', () => {
  it('wrong content type gives a clear 400 before any model call', async () => {
    const spy = vi.spyOn(a.ctx.ai, 'generate');
    const res = await a.call('POST', '/api/health/meals/photo', { image: `data:text/plain;base64,${'A'.repeat(120)}` });
    expect(res.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('empty image gives a clear 400', async () => {
    const res = await a.call('POST', '/api/health/meals/photo', { image: '' });
    expect(res.status).toBe(400);
  });

  it('undecodable image bytes give PHOTO_DECODE_FAILED without calling the model', async () => {
    const spy = vi.spyOn(a.ctx.ai, 'generate');
    const res = await a.call('POST', '/api/health/meals/photo', { image: `data:image/png;base64,${Buffer.from('not an image '.repeat(20)).toString('base64')}` });
    expect(res.status).toBe(400);
    expect(res.body?.error?.code ?? res.body?.code).toBe('PHOTO_DECODE_FAILED');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('oversized image is rejected cleanly (400 or 413, never 500)', async () => {
    const res = await a.call('POST', '/api/health/meals/photo', { image: `data:image/png;base64,${'A'.repeat(13 * 1024 * 1024)}` });
    expect([400, 413]).toContain(res.status);
  });

  it('a valid small PNG stores the asset and returns assetId (model stubbed)', async () => {
    const spy = vi.spyOn(a.ctx.ai, 'generate').mockResolvedValueOnce(aiStub({ items: [{ name: '米饭', kcal: 200 }], kcal: 200, proteinG: 4, carbsG: 45, fatG: 1, confidence: 'medium' }));
    const res = await a.call('POST', '/api/health/meals/photo', { image: `data:image/png;base64,${PNG_1X1}`, note: '午饭' });
    expect(res.status).toBe(200);
    expect(res.body.assetId).toMatch(/^[0-9a-f-]{36}$/);
    const asset = (await a.call('GET', `/api/assets/${res.body.assetId}`));
    expect(asset.status).toBe(200);
    spy.mockRestore();
  });
});

describe('probe 7: inbox', () => {
  it('mark read/unread persists, and deleting twice gives 404', async () => {
    const id = (await a.db.query("INSERT INTO inbox_items(title,body) VALUES ('探针收件','x') RETURNING id")).rows[0].id;
    expect((await a.call('PATCH', `/api/inbox/${id}`, { read: true })).status).toBe(200);
    expect((await a.call('GET', `/api/inbox/${id}`)).body.readAt).not.toBeNull();
    expect((await a.call('PATCH', `/api/inbox/${id}`, { read: false })).status).toBe(200);
    expect((await a.call('GET', `/api/inbox/${id}`)).body.readAt).toBeNull();
    expect((await a.call('DELETE', `/api/inbox/${id}`)).status).toBe(200);
    expect((await a.call('DELETE', `/api/inbox/${id}`)).status).toBe(404);
    expect((await a.call('PATCH', `/api/inbox/${id}`, { read: true })).status).toBe(404);
  });
});

describe('probe 8: brief history', () => {
  it('unknown brief id gives 404, history returns a list', async () => {
    const history = await a.call('GET', '/api/brief/history');
    expect(history.status).toBe(200);
    expect(Array.isArray(history.body.items)).toBe(true);
    const unknown = await a.call('GET', '/api/brief/00000000-0000-4000-8000-000000000000');
    expect(unknown.status).toBe(404);
  });
});

describe('probe 9: backup restore tolerates bad input without partial writes', () => {
  it('a restore with a malformed table row writes nothing', async () => {
    const dst = await setupTestApp({ prefix: 'sunos_probe_partial' });
    try {
      const src = await setupTestApp({ prefix: 'sunos_probe_partial_src' });
      try {
        await src.call('POST', '/api/tasks', { title: '不应半写入' });
        const backup = (await src.call('GET', '/api/backup')).body;
        backup.tables.journal_entries = [{ __sunos_row_json: '{not json', __sunos_jsonb_nulls: [] }];
        const res = await dst.call('POST', '/api/backup/restore', backup);
        expect(res.status).toBe(400);
        expect(Number((await dst.db.query('SELECT count(*)::int n FROM tasks')).rows[0].n)).toBe(0);
      } finally { await src.close(); }
    } finally { await dst.close(); }
  }, 120_000);
});
