import { mkdir, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { rows, tx, type Db, type Queryable } from './db.js';

/** Create missing asset-path components privately without changing existing parents. */
export async function ensurePrivateAssetDirectory(directory: string) {
  const absolute = resolve(directory);
  const root = parse(absolute).root;
  let current = root;
  for (const component of absolute.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, component);
    try { await mkdir(current, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

// Restore touches journal rows and assets in bulk. Take this before any row
// locks so it cannot invert the journal-row -> asset-row order of edits.
export async function lockAssetReferences(c: Queryable, restore = false) {
  await c.query(`SELECT pg_advisory_xact_lock${restore ? '' : '_shared'}(hashtextextended('sunos:asset-references', 0))`);
}

/** Resolve only files registered by a restore before it created them. */
export async function cleanupRestoreAssetFiles(db: Db, paths?: string[]) {
  try { await tx(db, async (c) => {
    await lockAssetReferences(c, true);
    const pending = await rows<{ path: string }>(c, `SELECT path FROM restore_asset_files${paths ? ' WHERE path=ANY($1::text[])' : ''}`, paths ? [paths] : []);
    for (const file of pending) {
      const referenced = (await c.query('SELECT 1 FROM assets WHERE path=$1 LIMIT 1', [file.path])).rowCount;
      if (!referenced) {
        try { await rm(file.path, { force: true }); }
        catch (error) {
          console.error('恢复图片的文件清理待重试', { code: (error as { code?: string } | null)?.code });
          continue;
        }
      }
      await c.query('DELETE FROM restore_asset_files WHERE path=$1', [file.path]);
    }
    // Restore files live in a private per-request directory. Remove it once its
    // files have been reconciled; rmdir naturally preserves any non-empty dir.
    const assetRoot = resolve(process.env.OBJECT_STORE_DIR || '.local/assets');
    for (const directory of new Set(pending.map((file) => dirname(file.path)))) {
      if (dirname(directory) !== assetRoot || !basename(directory).startsWith('.restore-')) continue;
      try { await rmdir(directory); } catch { /* referenced or failed-cleanup files keep the directory in place */ }
    }
  }); } catch (error) {
    console.error('恢复图片的文件清理待重试', { code: (error as { code?: string } | null)?.code });
  }
}

/**
 * A meal photo is stored when it is analysed, before the user saves the entry; an abandoned form left that photo on
 * disk for good (asset probe, 2026-11-13). Photos that no journal entry references and that are older than `days` are
 * retired and their files removed. Journal entries are the only records that reference assets.
 */
export async function retireUnattachedDrafts(db: Db, days = 7) {
  try {
    const ids = await tx(db, async (c) => {
      await lockAssetReferences(c, true);
      return (await rows<{ id: string }>(c, `UPDATE assets a SET deleted_at=now() WHERE a.deleted_at IS NULL AND a.created_at < now() - make_interval(days => $1)
        AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE lower(j.data->>'assetId')=a.id::text OR lower(j.data->>'photoId')=a.id::text)
        RETURNING a.id`, [days])).map((r) => r.id);
    });
    // All pending deletions, not only these: a sweep started by another upload may have retired a draft whose file
    // is still being removed; this waits for it under the same lock and retries any earlier failures.
    await cleanupDeletedAssets(db);
    return ids;
  } catch (error) {
    console.error('未使用图片的清理待重试', { code: (error as { code?: string } | null)?.code });
    return [];
  }
}

/** Retry only files whose owner explicitly deleted them; unattached drafts are handled by retireUnattachedDrafts. */
export async function cleanupDeletedAssets(db: Db, ids?: string[]) {
  try { await tx(db, async (c) => {
    // Serialize the filesystem deletion with restore and backup snapshots.
    await lockAssetReferences(c, true);
    const pending = await rows<{ id: string; path: string }>(c, `SELECT id,path FROM assets WHERE deleted_at IS NOT NULL${ids ? ' AND id=ANY($1::uuid[])' : ''}`, ids ? [ids] : []);
    for (const asset of pending) {
      const shared = asset.path && (await c.query('SELECT 1 FROM assets WHERE path=$1 AND id<>$2 LIMIT 1', [asset.path, asset.id])).rowCount;
      try {
        if (asset.path && !shared) await rm(asset.path, { force: true });
      } catch (error) {
        console.error('已删除图片的文件清理待重试', { assetId: asset.id, code: (error as { code?: string }).code });
        continue;
      }
      await c.query('DELETE FROM assets WHERE id=$1 AND deleted_at IS NOT NULL', [asset.id]);
    }
  }); } catch (error) {
    // The reference deletion has already committed; cleanup can be retried.
    console.error('已删除图片的文件清理待重试', { code: (error as { code?: string } | null)?.code });
  }
}

