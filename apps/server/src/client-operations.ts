import { one, tx, type Db, type Queryable } from './db.js';
import { isDeepStrictEqual } from 'node:util';
import { HttpError } from './http.js';

/** Commit an explicitly identified client write and its replay result in the same transaction. */
export async function clientOperation<T>(db: Db, id: string | undefined, scope: string, input: unknown, write: (c: Queryable) => Promise<T>, before?: (c: Queryable) => Promise<void>): Promise<T> {
  return tx(db, async (c) => {
    if (before) await before(c);
    if (!id) return write(c);
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`client-operation:${id}`]);
    const previous = await one<{ scope: string; matches: boolean; result: T }>(c, 'SELECT scope, request=$2::jsonb AS matches, result FROM client_operations WHERE id=$1', [id, JSON.stringify(input)]);
    if (previous) {
      if (previous.scope !== scope || !previous.matches) throw new HttpError(409, 'OPERATION_ID_CONFLICT', '此操作编号已用于不同内容，请核对原操作');
      return previous.result;
    }
    const result = await write(c);
    await c.query('INSERT INTO client_operations(id,scope,request,result) VALUES ($1,$2,$3,$4)', [id, scope, JSON.stringify(input), JSON.stringify(result)]);
    return result;
  });
}

/** Compare the actual fields being replaced, while holding their owning row lock. */
export function checkClientBase(current: Record<string, unknown>, base: Record<string, unknown> | undefined, required: boolean, fields: string[] = []) {
  if (!base) { if (required) throw new HttpError(409, 'BASE_REQUIRED', '缺少编辑前版本，请先读取当前记录并核对待提交内容'); return; }
  if (required && fields.some((field) => !Object.hasOwn(base, field))) throw new HttpError(409, 'BASE_REQUIRED', '缺少待修改字段的原始版本，请读取当前记录后重新编辑');
  for (const [field, value] of Object.entries(base).filter(([field]) => !fields.length || fields.includes(field))) if (!isDeepStrictEqual(current[field], value)) throw new HttpError(409, 'REVISION_CONFLICT', '记录已在别处修改，本机待提交内容已保留，请对比后重新编辑');
}
