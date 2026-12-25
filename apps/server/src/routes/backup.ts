import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { one, rows } from '../db.js';
import type { WorkflowRow } from '../workflows/engine.js';
import { HttpError, type Route } from '../http.js';
import { profileSchema } from './health.js';
import { personalProfileSchema } from './settings.js';
import { cleanupDeletedAssets, cleanupRestoreAssetFiles, ensurePrivateAssetDirectory, lockAssetReferences } from '../assets.js';
import { assetReferences } from './journal.js';
import { redactStepConfig, redactWorkflowGraph } from '../workflows/redact.js';

/**
 * Private whole-app backup as one JSON file, and an additive restore. Provider API keys and investment data-provider
 * keys are removed; user-authored workflow URLs/headers remain intact for migration. Restore inserts missing rows and leaves every existing
 * row untouched, so restoring onto a live install cannot delete or overwrite anything.
 */

// Dependency order: parents before children.
const TABLES = ['settings', 'providers', 'assets', 'maps', 'map_nodes', 'map_links', 'tasks', 'journal_entries', 'workflows', 'workflow_runs', 'workflow_steps', 'inbox_items',
  'conversations', 'chat_messages', 'health_metrics', 'health_reports', 'health_imports', 'ai_calls', 'invest_portfolios', 'invest_holdings', 'invest_theses', 'invest_user_data', 'invest_price_history_revisions', 'invest_iv_history', 'lifestyle_kits', 'daily_briefs', 'beliefs', 'training_days', 'fitness_goals', 'workflow_local_effects', 'task_batch_receipts', 'workflow_external_effects', 'client_operations'] as const;
/**
 * Tables deliberately left out of backups: migration bookkeeping (the restoring app has its own) and the market-data
 * cache, which is refetched on demand. Every other table must be in TABLES; tests/server/probe-files-saving.test.ts
 * fails when a new table is in neither list, so user data cannot silently drop out of backups.
 */
export const BACKUP_EXCLUDED = ['schema_migrations', 'invest_cache'] as const;
export const BACKUP_TABLES: readonly string[] = TABLES;
const FORMAT = 'sunos-backup';
const SHAREABLE_FORMAT = 'sunos-shareable-export';
// V4 also distinguishes a JSONB null value from a SQL NULL column.
const VERSION = 4;

// Restore accepts shapes previously saved by the application, independently of
// the stricter rules used when editing a profile today. Keep the original JSON.
const historicalHealthProfileSchema = profileSchema.extend({
  birthYear: z.number().optional(), heightCm: z.number().optional(), weightKg: z.number().optional(),
  targetWeightKg: z.number().optional(),
  sex: z.string().optional(), activityLevel: z.string().optional(), goal: z.string().optional(),
  // Preserve legacy values even when an old writer stored a malformed map.
  // The calculation and editing paths handle those values separately.
  overrides: z.unknown().optional(),
  // Older chat writes did not enforce the goal schema. Preserve their JSON;
  // consumers identify unreadable entries and edits retain them.
  goals: z.unknown().optional(),
});
// Older backups may omit fields, but any restored editable fields must still
// fit the current settings save contract so the restored profile can be saved.
const historicalPersonalProfileSchema = z.object({ name: z.string().max(40).optional(), about: z.string().max(2000).optional() });

type BackupRecord = Record<string, unknown>;
function isBackupRecord(value: unknown): value is BackupRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function redactShareableWorkflowRow(row: unknown): unknown {
  if (!isBackupRecord(row) || !isBackupRecord(row.graph)) return row;
  return { ...row, graph: redactWorkflowGraph(row.graph) };
}

/** A step's recorded input is its rendered configuration, so it carries the same URLs and header values. */
function redactShareableStepRow(row: unknown): unknown {
  if (!isBackupRecord(row) || !isBackupRecord(row.input)) return row;
  return { ...row, input: redactStepConfig(row.input) };
}

// A snapshot has no guaranteed row order, but map_nodes has an immediate
// self-referencing foreign key. Insert available parents before their children.
function parentFirst(entries: unknown[]): unknown[] {
  const byId = new Map<string, number>();
  entries.forEach((value, index) => {
    const id = isBackupRecord(value) ? value.id : undefined;
    if (typeof id === 'string' && !byId.has(id.toLowerCase())) byId.set(id.toLowerCase(), index);
  });
  const children = entries.map(() => [] as number[]);
  const waiting = entries.map(() => false);
  entries.forEach((value, index) => {
    const parentId = isBackupRecord(value) ? value.parent_id : undefined;
    const parent = typeof parentId === 'string' ? byId.get(parentId.toLowerCase()) : undefined;
    if (parent !== undefined) { children[parent].push(index); waiting[index] = true; }
  });
  const queue = entries.flatMap((_, index) => waiting[index] ? [] : [index]);
  const ordered: unknown[] = [];
  for (let i = 0; i < queue.length; i++) {
    const index = queue[i];
    ordered.push(entries[index]);
    for (const child of children[index]) { waiting[child] = false; queue.push(child); }
  }
  // Preserve unresolved cycles for the existing FK/cycle checks; some parents
  // may already exist in the destination and be skipped by additive restore.
  entries.forEach((row, index) => { if (waiting[index]) ordered.push(row); });
  return ordered;
}

export const backupRoutes: Route = (app, { db, engine, ai }) => {
  app.get('/api/backup', async (req, reply) => {
    const shareable = (req.query as { mode?: string } | undefined)?.mode === 'shareable';
    await ai.flushRecords();
    const pendingUsage = ai.pendingUsageRecords();
    const accounting = ai.accounting();
    const tables: Record<string, unknown[]> = {};
    const counts: Record<string, number> = {};
    const files: Record<string, string> = {};
    const c = await db.connect();
    let locked = false;
    let discard = true;
    try {
      // Acquire before starting the snapshot: a lock query inside a repeatable
      // read transaction could establish its snapshot before waiting for cleanup.
      await c.query("SELECT pg_advisory_lock_shared(hashtextextended('sunos:asset-references', 0))");
      locked = true;
      discard = false;
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      for (const t of TABLES) {
        const jsonbColumns = (await c.query("SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND atttypid='jsonb'::regtype", [t])).rows.map((column) => column.attname as string);
        const nullFields = jsonbColumns.length ? `array_remove(ARRAY[${jsonbColumns.map((name) => `CASE WHEN backup_snapshot."${name.replaceAll('"', '""')}" = 'null'::jsonb THEN '${name.replaceAll("'", "''")}'::text END`).join(',')}], NULL)` : 'ARRAY[]::text[]';
        // Scrub inside PostgreSQL before producing the authoritative text. Parsing
        // JSONB in node-postgres would already round numbers and timestamps.
        const safeRow = t === 'providers'
          ? "to_jsonb(backup_snapshot) || '{\"api_key\":null}'::jsonb"
          : t === 'settings'
            ? "CASE WHEN backup_snapshot.key='invest' AND jsonb_typeof(backup_snapshot.value)='object' THEN jsonb_set(to_jsonb(backup_snapshot), '{value}', (backup_snapshot.value - 'keys' - 'secUserAgent') || '{\"keys\":{},\"secUserAgent\":null}'::jsonb) ELSE to_jsonb(backup_snapshot) END"
            : t === 'assets' ? "jsonb_set(to_jsonb(backup_snapshot), '{path}', to_jsonb(''::text))" : 'to_jsonb(backup_snapshot)';
        const res = await c.query(`SELECT *, (${safeRow})::text AS __sunos_row_json, ${nullFields} AS __sunos_jsonb_nulls FROM ${t} AS backup_snapshot${t === 'assets' ? ' WHERE deleted_at IS NULL' : ''}`);
        tables[t] = res.rows.map((r) => {
          if (shareable && (t === 'workflows' || t === 'workflow_runs' || t === 'workflow_steps')) {
            const parsed = JSON.parse(r.__sunos_row_json);
            const row = t === 'workflow_steps' ? redactShareableStepRow(parsed) : redactShareableWorkflowRow(parsed);
            return { __sunos_row_json: JSON.stringify(row), __sunos_jsonb_nulls: r.__sunos_jsonb_nulls };
          }
          return { __sunos_row_json: r.__sunos_row_json, __sunos_jsonb_nulls: r.__sunos_jsonb_nulls };
        });
        if (t === 'ai_calls') {
          const existing = new Set(res.rows.map((row) => row.id));
          tables[t].push(...pendingUsage.filter((row) => !existing.has(row.id)).map((row) => ({ __sunos_row_json: JSON.stringify(row), __sunos_jsonb_nulls: [] })));
        }
        if (t === 'assets') {
          tables.assets = [];
          for (const asset of res.rows) {
            let contents: Buffer;
            try { contents = await readFile(asset.path); }
            catch { throw new HttpError(409, 'BACKUP_ASSET_MISSING', `图片 ${asset.id} 的原文件缺失，未生成不完整备份`); }
            files[asset.id] = contents.toString('base64');
            tables.assets.push({ __sunos_row_json: asset.__sunos_row_json, __sunos_jsonb_nulls: asset.__sunos_jsonb_nulls });
          }
        }
        counts[t] = tables[t].length;
      }
      await c.query('COMMIT');
    } catch (error) {
      try { await c.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally {
      if (locked) {
        try { await c.query("SELECT pg_advisory_unlock_shared(hashtextextended('sunos:asset-references', 0))"); }
        catch { discard = true; }
      }
      c.release(discard);
    }
    const stamp = new Date().toISOString().slice(0, 10);
    reply.header('content-type', 'application/json; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="sunos-${shareable ? 'shareable-export' : 'backup'}-${stamp}.json"`);
    return { format: shareable ? SHAREABLE_FORMAT : FORMAT, version: VERSION, exportedAt: new Date().toISOString(), counts, tables, files, warnings: accounting.warning ? [accounting.warning] : [] };
  });

  /**
   * What is stored, for the backup section: record counts and the photos kept on disk (count and bytes), so the user
   * can see what a backup will contain and roughly how large it will be before downloading it.
   */
  app.get('/api/backup/summary', async () => {
    const labelled = ['maps', 'map_nodes', 'conversations', 'chat_messages', 'journal_entries', 'tasks', 'workflows', 'workflow_runs', 'inbox_items', 'health_metrics', 'daily_briefs'] as const;
    const counts: Record<string, number> = {};
    for (const table of labelled) counts[table] = (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM ${table}`))?.n ?? 0;
    const files = await one<{ n: number; bytes: string }>(db, 'SELECT count(*)::int AS n, coalesce(sum(size), 0)::bigint::text AS bytes FROM assets WHERE deleted_at IS NULL');
    return { counts, files: { count: files?.n ?? 0, bytes: Number(files?.bytes ?? 0) } };
  });

  // Export size grows with the user's assets. Do not reject an otherwise valid
  // backup solely because it exceeds a fixed restore-only byte limit.
  app.post('/api/backup/restore', { bodyLimit: Number.MAX_SAFE_INTEGER }, async (req) => {
    const body = req.body as { format?: string; version?: number; tables?: Record<string, unknown>; files?: Record<string, unknown> } | undefined;
    if (body?.format !== FORMAT) throw new HttpError(400, 'BACKUP_FORMAT', '这不是 SunOS 备份文件：缺少 format: "sunos-backup"');
    if (body.version !== 1 && body.version !== 2 && body.version !== 3 && body.version !== VERSION) throw new HttpError(400, 'BACKUP_VERSION', `备份文件版本是 ${body.version}，当前只能恢复版本 1、2、3 或 ${VERSION}`);
    if (!body.tables || typeof body.tables !== 'object' || Array.isArray(body.tables) || !TABLES.some((table) => Object.hasOwn(body.tables!, table))) throw new HttpError(400, 'BACKUP_EMPTY', '备份文件里没有可识别的数据表');
    // Unwrap text rows only for routing and validation. The original text remains
    // authoritative for database insertion; JSON.parse is never used to rewrite it.
    const textRows = body.version === 3 || body.version === VERSION;
    if (textRows) {
      for (const t of TABLES) {
        const entries = body.tables[t];
        if (entries === undefined) continue;
        if (!Array.isArray(entries)) throw new HttpError(400, 'BACKUP_TABLE', `数据表 ${t} 的内容不是列表`);
        body.tables[t] = entries.map((entry) => {
          if (!entry || typeof entry !== 'object' || typeof entry.__sunos_row_json !== 'string') throw new HttpError(400, 'BACKUP_ROW', `数据表 ${t} 缺少记录原文`);
          if (body.version === VERSION && t !== 'settings' && (!Array.isArray(entry.__sunos_jsonb_nulls) || entry.__sunos_jsonb_nulls.some((name: unknown) => typeof name !== 'string'))) throw new HttpError(400, 'BACKUP_ROW', `数据表 ${t} 缺少 JSON 空值信息`);
          let row: unknown;
          try { row = JSON.parse(entry.__sunos_row_json); } catch { throw new HttpError(400, 'BACKUP_ROW', `数据表 ${t} 的记录原文无效`); }
          if (!row || typeof row !== 'object' || Array.isArray(row)) throw new HttpError(400, 'BACKUP_ROW', `数据表 ${t} 的记录原文无效`);
          return { ...row, __sunos_row_json: entry.__sunos_row_json, __sunos_jsonb_nulls: entry.__sunos_jsonb_nulls };
        });
      }
    }
    if (Array.isArray(body.tables.workflows)) {
      for (const row of body.tables.workflows) {
        if (!isBackupRecord(row)) continue;
        const graph = row.graph as { nodes?: unknown } | undefined;
        if (Array.isArray(graph?.nodes) && graph.nodes.some((node: any) => node?.id === 'input')) {
          throw new HttpError(400, 'BACKUP_WORKFLOW_RESERVED_ID', '备份中的工作流使用了保留节点 ID「input」，本次恢复未写入数据');
        }
      }
    }
    // Validate the brief payload before opening the restore transaction or
    // preparing any asset files. Older backups may omit items and use the
    // database default, but an explicitly supplied value must match the shape
    // consumed by the brief history query.
    if (Array.isArray(body.tables.daily_briefs)) {
      for (const row of body.tables.daily_briefs) {
        if (isBackupRecord(row) && row.items !== undefined && !Array.isArray(row.items)) {
          throw new HttpError(400, 'BACKUP_BRIEF_ITEMS', '备份中的日报 items 需要是列表，本次恢复未写入数据');
        }
      }
    }
    const ignored = Object.keys(body.tables).filter((t) => !(TABLES as readonly string[]).includes(t));
    const result: Record<string, { inserted: number; skipped: number }> = {};
    const writtenFiles: string[] = [];
    const assetDir = resolve(process.env.OBJECT_STORE_DIR || '.local/assets');
    let assetPaths: string[] = [];
    const retiredIds: string[] = [];
    const outcome = { commitStarted: false, committed: false };
    let missingPhotos = 0;
    let malformedPhotoEntries = 0;
    let savedPriceHistories = 0;
    let skippedPriceHistories = 0;
    let legacyPriceHistories = 0;
    let historicalProfiles = 0;
    try {
      // Hold a session lock across intent registration and the restore itself.
      // Using one connection also avoids exhausting the pool with concurrent restores.
      const c = await db.connect();
      let locked = false;
      let inTransaction = false;
      // A lost lock response must not return a possibly locked session to the pool.
      let discard = true;
      try {
        await c.query("SELECT pg_advisory_lock(hashtextextended('sunos:asset-references', 0))");
        locked = true;
        discard = false;
        if (Array.isArray(body.tables.assets) && body.tables.assets.length) {
          await ensurePrivateAssetDirectory(assetDir);
          const restoreDir = await mkdtemp(join(assetDir, '.restore-'));
          assetPaths = body.tables.assets.map(() => join(restoreDir, `${randomUUID()}.asset`));
        }
        if (assetPaths.length) {
          await c.query('INSERT INTO restore_asset_files(path) SELECT unnest($1::text[])', [assetPaths]);
          writtenFiles.push(...assetPaths);
        }
        await c.query('BEGIN');
        inTransaction = true;
        await lockAssetReferences(c, true);
        // Serialize with imports before looking for conflicts. Sort the keys so
        // concurrent multi-symbol restores cannot acquire them in opposite order.
        const priceRows = body.tables.invest_user_data;
        if (Array.isArray(priceRows)) {
          const symbols = [...new Set(priceRows.filter((row): row is BackupRecord => isBackupRecord(row) && row.kind === 'prices' && typeof row.symbol === 'string').map((row) => row.symbol as string))].sort();
          for (const symbol of symbols) await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`sunos:price-import:${symbol}`]);
        }
        // Health edits lock even when the settings row does not exist. Acquire
        // the same lock before reserving that key so a concurrent edit cannot
        // read an empty profile and later overwrite the restored archive.
        if (Array.isArray(body.tables.settings) && body.tables.settings.some((row) => isBackupRecord(row) && row.key === 'health_profile')) {
          await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:health-profile'))");
        }
        const insertedNodes: string[] = [];
        const restoredPhotoIds = new Set<string>();
        for (const t of TABLES) {
          const value = body.tables[t];
          if (value === undefined) continue;
          if (!Array.isArray(value)) throw new HttpError(400, 'BACKUP_TABLE', `数据表 ${t} 的内容不是列表`);
          const rows: unknown[] = value;
          const orderedRows: unknown[] = t === 'map_nodes' ? parentFirst(rows) : rows;
          if (!orderedRows.length) { result[t] = { inserted: 0, skipped: 0 }; continue; }
          if (t === 'health_metrics') await c.query('LOCK TABLE health_metrics IN SHARE ROW EXCLUSIVE MODE');
          if (t === 'assets') {
            let inserted = 0;
            const columns = new Set((await c.query("SELECT attname FROM pg_attribute WHERE attrelid='assets'::regclass AND attnum>0 AND NOT attisdropped AND attgenerated='' ")).rows.map((column) => column.attname as string));
            for (const [index, candidate] of orderedRows.entries()) {
              if (!isBackupRecord(candidate)) {
                throw new HttpError(400, 'BACKUP_ASSET', '备份包含无效图片记录');
              }
              const id = candidate.id;
              if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
                throw new HttpError(400, 'BACKUP_ASSET', '备份包含无效图片记录');
              }
              const asset = candidate;
              // Active assets are untouched; a deleted asset may be restored from the backup.
              const existing = (await c.query('SELECT id, path, deleted_at FROM assets WHERE id=$1 FOR UPDATE', [id])).rows[0];
              if (existing && existing.deleted_at === null) continue;
              const data = body.files?.[id];
              if (typeof data !== 'string') throw new HttpError(400, 'BACKUP_ASSET_MISSING', `备份缺少图片 ${id} 的文件内容`);
              const buffer = Buffer.from(data, 'base64');
              if (buffer.toString('base64') !== data.replace(/\s/g, '')) throw new HttpError(400, 'BACKUP_ASSET', `图片 ${id} 的文件内容损坏`);
              const path = assetPaths[index];
              await writeFile(path, buffer, { flag: 'wx', mode: 0o600 });
              const restored = { ...asset, path, size: buffer.length, deleted_at: null };
              // Preserve defaults for columns absent from older v1 backups.
              const fields = Object.keys(restored).filter((name) => columns.has(name)).map((name) => `"${name.replaceAll('"', '""')}"`).join(',');
              const saved = existing
                ? await c.query('UPDATE assets SET mime=CASE WHEN $5 THEN $2 ELSE mime END,size=$3,path=$4,deleted_at=NULL WHERE id=$1 AND deleted_at IS NOT NULL RETURNING id', [id, asset.mime, buffer.length, path, Object.hasOwn(asset, 'mime')])
                : await c.query(`INSERT INTO assets (${fields}) SELECT ${fields} FROM jsonb_populate_record(NULL::assets, jsonb_set(jsonb_set(jsonb_set($1::jsonb, '{path}', to_jsonb($2::text)), '{size}', to_jsonb($3::bigint)), '{deleted_at}', 'null'::jsonb)) ON CONFLICT DO NOTHING RETURNING id`, [textRows ? asset.__sunos_row_json : JSON.stringify(restored), path, buffer.length]);
              if (saved.rowCount) {
                inserted++;
                if (existing?.path && existing.path !== path) {
                  // Keep a durable cleanup record if the process exits after commit.
                  const retiredId = randomUUID();
                  await c.query('INSERT INTO assets(id,mime,size,path,deleted_at) SELECT $2,mime,size,$3,now() FROM assets WHERE id=$1', [id, retiredId, existing.path]);
                  retiredIds.push(retiredId);
                }
              }
            }
            result[t] = { inserted, skipped: orderedRows.length - inserted };
            continue;
          }
          // Omitted columns must retain their current database defaults in older v1 files.
          const columns = new Set((await c.query('SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND attgenerated=\'\'', [t])).rows.map((column) => column.attname as string));
          const jsonbColumns = new Set((await c.query("SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND atttypid='jsonb'::regtype", [t])).rows.map((column) => column.attname as string));
          let inserted = 0;
          for (const candidate of orderedRows) {
            if (!isBackupRecord(candidate)) throw new HttpError(400, 'BACKUP_ROW', `数据表 ${t} 包含无效记录`);
            const row = candidate;
            // Reserve the key with valid values first. This waits for a concurrent
            // insert before examining the archived row, including its NOT NULL
            // fields. The reservation is private to this transaction.
            if (t === 'settings' && (row.key === 'profile' || row.key === 'health_profile')) {
              const reservation = await c.query("INSERT INTO settings(key,value) VALUES ($1,'{}'::jsonb) ON CONFLICT DO NOTHING RETURNING key", [row.key]);
              if (!reservation.rowCount) continue;
              await c.query('DELETE FROM settings WHERE key=$1', [row.key]);
            }
            // An existing profile wins in additive restore even if its archived
            // envelope is malformed. Validate metadata before inserting any row.
            if (body.version === VERSION && (!Array.isArray(row.__sunos_jsonb_nulls) || row.__sunos_jsonb_nulls.some((name: unknown) => typeof name !== 'string'))) throw new HttpError(400, 'BACKUP_ROW', `数据表 ${t} 缺少 JSON 空值信息`);
            const names = Object.keys(row).filter((name) => columns.has(name));
            if (!names.length) throw new HttpError(400, 'BACKUP_ROW', `数据表 ${t} 的记录没有可恢复字段`);
            const fields = names.map((name) => `"${name.replaceAll('"', '""')}"`).join(',');
            const nullMetadata = body.version === VERSION ? row.__sunos_jsonb_nulls : [];
            const nulls = new Set<string>(Array.isArray(nullMetadata) ? nullMetadata.filter((name): name is string => typeof name === 'string') : []);
            if ([...nulls].some((name) => !jsonbColumns.has(name) || !names.includes(name) || row[name] !== null)) throw new HttpError(400, 'BACKUP_ROW', `数据表 ${t} 的 JSON 空值信息无效`);
            const values = names.map((name) => nulls.has(name) ? "'null'::jsonb" : `"${name.replaceAll('"', '""')}"`).join(',');
            const returning = t === 'map_nodes' ? ' RETURNING id' : t === 'journal_entries' ? ' RETURNING data' : '';
            const priceRaw = !textRows && t === 'invest_user_data' && row.kind === 'prices' ? row.__sunos_price_data_json : undefined;
            if (body.version === 1 && t === 'invest_user_data' && row.kind === 'prices' && priceRaw === undefined) legacyPriceHistories++;
            if (body.version === 2 && t === 'invest_user_data' && row.kind === 'prices' && typeof priceRaw !== 'string') throw new HttpError(400, 'BACKUP_PRICE_HISTORY', '备份缺少价格历史原文，本次恢复未写入数据');
            if (priceRaw !== undefined && typeof priceRaw !== 'string') throw new HttpError(400, 'BACKUP_PRICE_HISTORY', '备份中的价格历史原文无效，本次恢复未写入数据');
            const rowJson = textRows ? row.__sunos_row_json : JSON.stringify(row);
            const record = priceRaw === undefined ? '$1::jsonb' : "jsonb_set($1::jsonb, '{data}', $2::jsonb, true)";
            let res = await c.query(`INSERT INTO ${t} (${fields}) SELECT ${values} FROM jsonb_populate_record(NULL::${t}, ${record}) ON CONFLICT DO NOTHING${returning}`, priceRaw === undefined ? [rowJson] : [rowJson, priceRaw]);
            // Validate only rows actually inserted. A conflicting setting remains
            // untouched, including when another transaction won the insert race.
            // A bad newly inserted profile still rolls the whole restore back.
            if (res.rowCount && t === 'settings' && row.key === 'health_profile' && !historicalHealthProfileSchema.safeParse(row.value).success) throw new HttpError(400, 'BACKUP_HEALTH_PROFILE', '备份中的健康档案字段格式或数值无效，本次恢复未写入数据');
            if (res.rowCount && t === 'settings' && row.key === 'profile' && !historicalPersonalProfileSchema.safeParse(row.value).success) throw new HttpError(400, 'BACKUP_PROFILE', '备份中的个人档案字段格式无效，本次恢复未写入数据');
            if (res.rowCount && t === 'settings' && ((row.key === 'health_profile' && !profileSchema.safeParse(row.value).success) || (row.key === 'profile' && !personalProfileSchema.safeParse(row.value).success))) historicalProfiles++;
            if (t === 'invest_user_data' && row.kind === 'prices' && !res.rowCount) {
              const live = await c.query("SELECT id FROM invest_user_data WHERE kind='prices' AND symbol=$1", [row.symbol]);
              if (!live.rowCount && names.includes('id')) {
                // A different record owns the backed-up UUID. Give this series
                // a fresh identity rather than dropping it with the conflict.
                const remapped = { ...row, id: randomUUID() };
                const remappedRecord = textRows ? "jsonb_set($1::jsonb, '{id}', to_jsonb($2::text))" : record;
                const params = textRows ? [rowJson, remapped.id] : priceRaw === undefined ? [JSON.stringify(remapped)] : [JSON.stringify(remapped), priceRaw];
                res = await c.query(`INSERT INTO ${t} (${fields}) SELECT ${values} FROM jsonb_populate_record(NULL::${t}, ${remappedRecord}) ON CONFLICT DO NOTHING${returning}`, params);
              }
            }
            if (t === 'invest_user_data' && row.kind === 'prices' && !res.rowCount) {
              // A different live series can own the same symbol. Keep the
              // backup as a revision rather than silently discarding it.
              const raw = priceRaw ?? (textRows ? (await c.query("SELECT ($1::jsonb->'data')::text AS raw", [rowJson])).rows[0].raw : JSON.stringify(row.data));
              const retained = await c.query(`INSERT INTO invest_price_history_revisions(source_id,symbol,label,as_of,data_text)
                SELECT $1::uuid,$2,COALESCE($3,''),$4::date,$5
                WHERE EXISTS (SELECT 1 FROM invest_user_data WHERE kind='prices' AND symbol=$2)
                  AND NOT EXISTS (SELECT 1 FROM invest_user_data WHERE kind='prices' AND symbol=$2 AND data=$5::jsonb AND label=COALESCE($3,'') AND as_of IS NOT DISTINCT FROM $4::date)
                  AND NOT EXISTS (SELECT 1 FROM invest_price_history_revisions WHERE source_id=$1::uuid AND symbol=$2 AND label=COALESCE($3,'') AND as_of IS NOT DISTINCT FROM $4::date AND data_text=$5)`,
              [row.id, row.symbol, row.label ?? '', row.as_of ?? null, raw]);
              savedPriceHistories += retained.rowCount ?? 0;
              if (!retained.rowCount) skippedPriceHistories++;
            }
            if (t === 'map_nodes') insertedNodes.push(...res.rows.map((node) => node.id as string));
            if (t === 'journal_entries') for (const entry of res.rows) {
              for (const id of assetReferences(entry.data)) restoredPhotoIds.add(id);
              // Historical backups may contain malformed references. Keep the
              // record intact, but do not silently claim its images were restored.
              const data = entry.data;
              if (isBackupRecord(data) &&
                  ['assetId', 'photoId'].some((key) => data[key] != null && assetReferences({ [key]: data[key] }).length === 0)) malformedPhotoEntries++;
            }
            inserted += res.rowCount ?? 0;
          }
          if (t === 'health_metrics' && orderedRows.length) {
            // Re-restores also repair a stale sequence; nextval ensures an active sequence is never moved backwards by an additive restore.
            await c.query("SELECT setval(pg_get_serial_sequence('health_metrics','id'), greatest(coalesce((SELECT max(id) FROM health_metrics),1), nextval(pg_get_serial_sequence('health_metrics','id'))), true)");
          }
          result[t] = { inserted, skipped: orderedRows.length - inserted };
        }
        if (restoredPhotoIds.size) {
          const present = await c.query('SELECT id,path FROM assets WHERE id=ANY($1::uuid[]) AND deleted_at IS NULL', [[...restoredPhotoIds]]);
          missingPhotos = restoredPhotoIds.size - (present.rowCount ?? 0);
          for (const asset of present.rows) {
            try { if (!(await stat(asset.path)).isFile()) missingPhotos++; }
            catch { missingPhotos++; }
          }
        }
        if (insertedNodes.length) {
          const crossed = await c.query('SELECT n.id FROM map_nodes n JOIN map_nodes p ON p.id=n.parent_id WHERE n.id=ANY($1::uuid[]) AND n.map_id<>p.map_id LIMIT 1', [insertedNodes]);
          if (crossed.rowCount) throw new HttpError(400, 'BACKUP_MAP_PARENT', '备份中有跨地图父节点引用，本次恢复没有写入数据');
          const cycles = await c.query(`WITH RECURSIVE lineage AS (
            SELECT id,parent_id,ARRAY[id] AS visited,false AS cycle FROM map_nodes WHERE id=ANY($1::uuid[])
            UNION ALL SELECT p.id,p.parent_id,l.visited || p.id,p.id=ANY(l.visited)
            FROM lineage l JOIN map_nodes p ON p.id=l.parent_id WHERE NOT l.cycle
          ) SELECT id FROM lineage WHERE cycle LIMIT 1`, [insertedNodes]);
          if (cycles.rowCount) throw new HttpError(400, 'BACKUP_MAP_CYCLE', '备份中有循环父子关系，本次恢复没有写入数据');
        }
        outcome.commitStarted = true;
        await c.query('COMMIT');
        outcome.committed = true;
        inTransaction = false;
      } catch (error) {
        if (inTransaction) try { await c.query('ROLLBACK'); } catch { discard = true; }
        throw error;
      } finally {
        if (locked) try { await c.query("SELECT pg_advisory_unlock(hashtextextended('sunos:asset-references', 0))"); } catch { discard = true; }
        c.release(discard);
      }
    } catch (error) {
      // Reconciliation takes the same lock as restore and checks committed
      // references, including when the COMMIT response was lost.
      if (writtenFiles.length) await cleanupRestoreAssetFiles(db, writtenFiles);
      if (outcome.commitStarted) throw new HttpError(503, 'BACKUP_RESTORE_UNCONFIRMED', '恢复的提交结果未能完整确认，可能已经写入；请刷新核对或重新导入，已有记录不会被覆盖');
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, 'BACKUP_RESTORE_FAILED', `恢复失败，没有写入任何数据：${error instanceof Error ? error.message : String(error)}`);
    }
    if (writtenFiles.length) await cleanupRestoreAssetFiles(db, writtenFiles);
    if (retiredIds.length) await cleanupDeletedAssets(db, retiredIds);
    const inserted = Object.values(result).reduce((a, r) => a + r.inserted, 0) + savedPriceHistories;
    const schedulingErrors: string[] = [];
    if (Array.isArray(body.tables.workflows)) {
      const ids = (body.tables.workflows as { id?: string }[]).map((workflow) => workflow.id).filter(Boolean);
      for (const workflow of await rows<WorkflowRow>(db, 'SELECT * FROM workflows WHERE id=ANY($1::uuid[])', [ids])) {
        try { await engine.ensureScheduled(workflow); }
        catch { schedulingErrors.push(`「${workflow.name}」已恢复，但定时启动失败，请重新启用该流程`); }
      }
    }
    const warnings: string[] = [];
    if (missingPhotos) warnings.push(`有 ${missingPhotos} 张被恢复记录引用的图片不可用；记录已保留，请检查原文件和备份。`);
    if (malformedPhotoEntries) warnings.push(`有 ${malformedPhotoEntries} 条恢复的记录包含格式异常的图片引用；记录已保留，请检查图片。`);
    if (historicalProfiles) warnings.push(`有 ${historicalProfiles} 份历史档案不符合当前编辑规则，已保留原始内容；编辑保存前请检查相关字段。`);
    if (savedPriceHistories) warnings.push(`有 ${savedPriceHistories} 份已有标的的备份价格历史保存为历史版本，可在投资页检查或恢复。`);
    if (skippedPriceHistories) warnings.push(`有 ${skippedPriceHistories} 份价格历史未新增：可能与现有内容相同或记录 ID 冲突，请在投资页核对。`);
    if (body.version === 1 || body.version === 2) warnings.push('旧版备份的部分数值或时间精度可能已在导出时丢失，无法从备份确认或恢复。');
    if (body.version !== VERSION) warnings.push('旧版备份未区分 JSON 空值与数据库空值，无法确认原来的空值类型。');
    if (legacyPriceHistories) warnings.push(`有 ${legacyPriceHistories} 份价格历史来自旧版备份，未包含数字原文，无法确认备份过程中是否发生舍入。`);
    return { inserted, tables: result, ignored, schedulingErrors, warnings };
  });
};
