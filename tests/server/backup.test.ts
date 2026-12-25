import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestApp, type TestApp } from './helpers.js';

// Two isolated databases: one to export from, one to restore into.
let a: TestApp, b: TestApp;
const originalObjectStoreDir = process.env.OBJECT_STORE_DIR;
let sourceDir: string, destinationDir: string;
const decodedRows = (entries: Array<{ __sunos_row_json: string }>) => entries.map((entry) => JSON.parse(entry.__sunos_row_json));
beforeAll(async () => {
  sourceDir = await mkdtemp(join(tmpdir(), 'sunos-backup-source-'));
  destinationDir = await mkdtemp(join(tmpdir(), 'sunos-backup-destination-'));
  process.env.OBJECT_STORE_DIR = sourceDir;
  [a, b] = await Promise.all([setupTestApp(), setupTestApp()]);
}, 120_000);
afterAll(async () => {
  try { await Promise.all([a?.close(), b?.close()]); }
  finally {
    if (originalObjectStoreDir === undefined) delete process.env.OBJECT_STORE_DIR;
    else process.env.OBJECT_STORE_DIR = originalObjectStoreDir;
    await Promise.all([sourceDir && rm(sourceDir, { recursive: true, force: true }), destinationDir && rm(destinationDir, { recursive: true, force: true })]);
  }
});

describe('backup and restore', () => {
  it('exports user data without secrets and restores additively', async () => {
    const prov = await a.call('POST', '/api/providers', { kind: 'anthropic', name: 'A', location: 'remote', apiKey: 'sk-test-not-real', models: [] });
    expect(prov.status).toBe(200);
    await a.ctx.db.query("INSERT INTO settings(key,value) VALUES ('invest',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ keys: { tiingo: 'test-key-123' }, secUserAgent: 'probe', baseCurrency: 'CNY' })]);
    const map = (await a.call('POST', '/api/maps/import', { kind: 'knowledge', markdown: '# 备份测试\n- 第一节\n  - 子节点\n' })).body;
    await a.call('POST', '/api/tasks', { title: '备份里的待办' });

    const res = await a.call('GET', '/api/backup');
    expect(res.status).toBe(200);
    expect(res.raw).not.toContain('sk-test-not-real');
    expect(res.raw).not.toContain('test-key-123');
    const backup = res.body;
    expect(backup.format).toBe('sunos-backup');
    const saved = decodedRows(backup.tables.providers).find((p: any) => p.name === 'A');
    expect(saved).toBeTruthy();
    expect(saved.api_key).toBeNull();
    expect(decodedRows(backup.tables.settings).find((s: any) => s.key === 'invest').value.baseCurrency).toBe('CNY');
    expect(backup.counts.map_nodes).toBeGreaterThanOrEqual(3);

    const first = await b.call('POST', '/api/backup/restore', backup);
    expect(first.status).toBe(200);
    expect(first.body.tables.maps.inserted).toBe(1);
    expect(first.body.tables.map_nodes.inserted).toBe(backup.counts.map_nodes);
    const restored = (await b.call('GET', `/api/maps/${map.map?.id ?? map.id}`)).body;
    expect(restored.nodes.map((n: any) => n.title)).toEqual(expect.arrayContaining(['第一节', '子节点']));
    expect((await b.call('GET', '/api/tasks?view=all')).raw).toContain('备份里的待办');

    // A second restore changes nothing; existing rows are never overwritten.
    await b.call('PATCH', `/api/maps/${map.map?.id ?? map.id}`, { title: '改过的标题' });
    const second = await b.call('POST', '/api/backup/restore', backup);
    expect(second.body.inserted).toBe(0);
    expect((await b.call('GET', `/api/maps/${map.map?.id ?? map.id}`)).body.map.title).toBe('改过的标题');
  });

  it('exports maps and map nodes from one snapshot during concurrent map creation', async () => {
    const mapId = '00000000-0000-4000-8000-000000000031';
    const nodeId = '00000000-0000-4000-8000-000000000032';
    const lock = await a.db.connect();
    const originalConnect = a.db.connect;
    let transactionOpen = false;
    let backupRequest: ReturnType<typeof a.call> | undefined;
    let signalQueryStarted!: () => void;
    const mapNodesQueryStarted = new Promise<void>((resolve) => { signalQueryStarted = resolve; });
    try {
      await lock.query('BEGIN');
      transactionOpen = true;
      await lock.query('LOCK TABLE map_nodes IN ACCESS EXCLUSIVE MODE');

      a.db.connect = (function (...args: Parameters<typeof a.db.connect>) {
        if (args.some((arg) => typeof arg === 'function')) return originalConnect.apply(a.db, args);
        return (async () => {
          const client = await originalConnect.apply(a.db, args);
          const originalQuery = client.query.bind(client);
          client.query = ((...queryArgs: Parameters<typeof client.query>) => {
            const sql = typeof queryArgs[0] === 'string' ? queryArgs[0] : queryArgs[0]?.text;
            if (sql && /^\s*SELECT\b/i.test(sql) && /\bmap_nodes\b/i.test(sql)) signalQueryStarted();
            return originalQuery(...queryArgs);
          }) as typeof client.query;
          return client;
        })();
      }) as typeof a.db.connect;
      backupRequest = a.call('GET', '/api/backup');
      await mapNodesQueryStarted;

      await lock.query("INSERT INTO maps(id,kind,title) VALUES ($1,'knowledge','并发合成地图')", [mapId]);
      await lock.query("INSERT INTO map_nodes(id,map_id,kind,title) VALUES ($1,$2,'idea','并发合成节点')", [nodeId, mapId]);
      await lock.query('COMMIT');
      transactionOpen = false;

      const exported = await backupRequest;
      expect(exported.status).toBe(200);
      expect(decodedRows(exported.body.tables.maps).some((row) => row.id === mapId)).toBe(false);
      expect(decodedRows(exported.body.tables.map_nodes).some((row) => row.id === nodeId)).toBe(false);
    } finally {
      try {
        if (transactionOpen) await lock.query('ROLLBACK');
      } finally {
        a.db.connect = originalConnect;
        lock.release();
        if (backupRequest) await backupRequest;
        await a.db.query('DELETE FROM maps WHERE id=$1', [mapId]);
      }
    }
  });

  it('rejects files that are not backups, and rolls back a broken restore completely', async () => {
    expect((await b.call('POST', '/api/backup/restore', { hello: 1 })).body.error.code).toBe('BACKUP_FORMAT');
    expect((await b.call('POST', '/api/backup/restore', { format: 'sunos-backup', version: 99, tables: {} })).body.error.code).toBe('BACKUP_VERSION');
    const before = (await b.call('GET', '/api/maps')).body.items.length;
    const broken = { format: 'sunos-backup', version: 1, tables: {
      maps: [{ id: '00000000-0000-4000-8000-000000000001', kind: 'knowledge', title: '会被回滚', description: '', meta: {} }],
      map_nodes: [{ id: '00000000-0000-4000-8000-000000000002', map_id: '00000000-0000-4000-8000-0000000000ff', kind: 'topic', title: '孤儿节点' }],
    } };
    const res = await b.call('POST', '/api/backup/restore', broken);
    expect(res.body.error.code).toBe('BACKUP_RESTORE_FAILED');
    expect((await b.call('GET', '/api/maps')).body.items.length).toBe(before);
  });

  it('exports image bytes without a machine path and restores the retained journal photo', async () => {
    const id = '00000000-0000-4000-8000-000000000011';
    const bytes = Buffer.from('photo bytes for backup');
    const sourcePath = join(sourceDir, 'source-photo.asset');
    await writeFile(sourcePath, bytes);
    await a.db.query('INSERT INTO assets(id,mime,size,path) VALUES ($1,$2,$3,$4)', [id, 'image/png', bytes.length, sourcePath]);
    await a.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES (CURRENT_DATE,'meal','含照片',$1)", [JSON.stringify({ photoId: id })]);
    const exported = await a.call('GET', '/api/backup');
    expect(exported.status).toBe(200);
    expect(decodedRows(exported.body.tables.assets)).toEqual([expect.objectContaining({ id, size: bytes.length, path: '' })]);
    expect(exported.body.files[id]).toBe(bytes.toString('base64'));
    expect(exported.raw).not.toContain(sourcePath);

    await mkdir(destinationDir, { recursive: true });
    process.env.OBJECT_STORE_DIR = destinationDir;
    const restored = await b.call('POST', '/api/backup/restore', exported.body);
    expect(restored.status).toBe(200);
    const asset = await b.db.query('SELECT path FROM assets WHERE id=$1', [id]);
    expect(asset.rows[0].path).not.toBe(sourcePath);
    expect(asset.rows[0].path.startsWith(destinationDir)).toBe(true);
    const served = await b.call('GET', `/api/assets/${id}`);
    expect(served.status).toBe(200);
    expect(Buffer.from(served.raw)).toEqual(bytes);
    const entry = await b.db.query("SELECT data FROM journal_entries WHERE title='含照片'");
    expect(entry.rows[0].data.photoId).toBe(id);
  });

  it('keeps an existing image on repeated additive restores and removes unused files', async () => {
    const id = '00000000-0000-4000-8000-000000000012';
    const backup = { format: 'sunos-backup', version: 1, tables: { assets: [{ id, mime: 'image/png', size: 8, path: '/must/not/be/read/or/used' }] }, files: { [id]: Buffer.from('imported').toString('base64') } };
    const retainedPath = join(destinationDir, 'retained.asset');
    const retainedBytes = Buffer.from('original');
    await writeFile(retainedPath, retainedBytes);
    await b.db.query('INSERT INTO assets(id,mime,size,path) VALUES ($1,$2,$3,$4)', [id, 'image/png', retainedBytes.length, retainedPath]);
    process.env.OBJECT_STORE_DIR = destinationDir;
    const before = await readdir(destinationDir);
    expect((await b.call('POST', '/api/backup/restore', backup)).body.tables.assets).toEqual({ inserted: 0, skipped: 1 });
    expect((await b.call('POST', '/api/backup/restore', backup)).body.tables.assets).toEqual({ inserted: 0, skipped: 1 });
    expect(await readdir(destinationDir)).toEqual(before);
    expect(Buffer.from((await b.call('GET', `/api/assets/${id}`)).raw)).toEqual(retainedBytes);
  });

  it('cleans asset files and database rows after invalid payloads or a later constraint failure', async () => {
    process.env.OBJECT_STORE_DIR = destinationDir;
    const id = '00000000-0000-4000-8000-000000000013';
    const asset = { id, mime: 'image/png', size: 4, path: '/attacker/path' };
    const before = new Set(await readdir(destinationDir));
    for (const files of [{}, { [id]: 'not valid base64!' }]) {
      const failed = await b.call('POST', '/api/backup/restore', { format: 'sunos-backup', version: 1, tables: { assets: [asset] }, files });
      expect(failed.status).toBe(400);
      expect(failed.body.error.code).toMatch(/^BACKUP_ASSET/);
      expect((await b.db.query('SELECT id FROM assets WHERE id=$1', [id])).rowCount).toBe(0);
      expect(await readdir(destinationDir)).toEqual([...before]);
    }

    const laterId = '00000000-0000-4000-8000-000000000014';
    const broken = await b.call('POST', '/api/backup/restore', {
      format: 'sunos-backup', version: 1,
      tables: { assets: [{ ...asset, id: laterId }], maps: [{ id: '00000000-0000-4000-8000-000000000015', kind: 'impossible', title: 'invalid', description: '', meta: {} }] },
      files: { [laterId]: Buffer.from('data').toString('base64') },
    });
    expect(broken.status).toBe(400);
    expect(broken.body.error.code).toBe('BACKUP_RESTORE_FAILED');
    expect((await b.db.query('SELECT id FROM assets WHERE id=$1', [laterId])).rowCount).toBe(0);
    expect(await readdir(destinationDir)).toEqual([...before]);
  });

  it('restores legacy backups and synthetic health and AI history', async () => {
    const legacy = { format: 'sunos-backup', version: 1, tables: { maps: [{ id: '00000000-0000-4000-8000-000000000021', kind: 'knowledge', title: '旧备份', description: '', icon: '', color: 'blue', meta: {}, archived: false, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }] } };
    expect((await b.call('POST', '/api/backup/restore', legacy)).status).toBe(200);
    await a.db.query("INSERT INTO health_imports(id,source,filename,status,stats) VALUES ('00000000-0000-4000-8000-000000000022','csv','synthetic.csv','done','{\"points\":2}')");
    await a.db.query("INSERT INTO ai_calls(feature,model,input_tokens,output_tokens,cost_usd,duration_ms,ok) VALUES ('backup.synthetic','test-model',3,4,0,12,true)");
    const backup = (await a.call('GET', '/api/backup')).body;
    expect(backup.tables.health_imports).toHaveLength(1);
    expect(backup.tables.ai_calls).toHaveLength(1);
    expect((await b.call('POST', '/api/backup/restore', backup)).status).toBe(200);
    expect((await b.db.query("SELECT filename,status FROM health_imports WHERE filename='synthetic.csv'")).rows).toEqual([{ filename: 'synthetic.csv', status: 'done' }]);
    expect((await b.db.query("SELECT feature,input_tokens,output_tokens FROM ai_calls WHERE feature='backup.synthetic'")).rows).toEqual([{ feature: 'backup.synthetic', input_tokens: 3, output_tokens: 4 }]);
  });

  it('hides header and query values in shareable exports, including recorded step inputs', async () => {
    const graph = { nodes: [
      { id: 'trigger', type: 'trigger', name: '开始', position: { x: 0, y: 0 }, config: {} },
      { id: 'h', type: 'http', name: '拉数据', position: { x: 0, y: 100 }, config: { url: 'https://api.example.com/x?token=SECRET-query', method: 'GET', headers: { Authorization: 'Bearer SECRET-header' } } },
    ], edges: [{ id: 'e1', source: 'trigger', target: 'h' }] };
    const w = await a.call('POST', '/api/workflows', { name: '分享导出遮盖', description: '', icon: 'x', graph, trigger: { type: 'manual' } });
    expect(w.status).toBe(200);
    const run = (await a.db.query('INSERT INTO workflow_runs(workflow_id,trigger,input,graph,status) VALUES ($1,$2,$3,$4,$5) RETURNING id', [w.body.id, 'manual', '{}', JSON.stringify(graph), 'failed'])).rows[0].id;
    await a.db.query("INSERT INTO workflow_steps(run_id,node_id,node_type,status,input) VALUES ($1,'h','http','failed',$2)", [run, JSON.stringify(graph.nodes[1].config)]);
    const shareable = await a.call('GET', '/api/backup?mode=shareable');
    expect(shareable.status).toBe(200);
    const text = JSON.stringify(shareable.body.tables.workflows) + JSON.stringify(shareable.body.tables.workflow_runs) + JSON.stringify(shareable.body.tables.workflow_steps);
    expect(text).not.toContain('SECRET-');
    expect(decodedRows(shareable.body.tables.workflow_steps).find((row) => row.run_id === run).input.headers).toEqual({ Authorization: '[REDACTED]' });
    // The private backup keeps them, as the settings page says, so a restore can still run the workflow.
    expect(JSON.stringify((await a.call('GET', '/api/backup')).body.tables.workflow_steps)).toContain('SECRET-header');
  });
});
