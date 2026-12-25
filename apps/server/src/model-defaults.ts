import type { Db } from './db.js';

/** Seed the default model route only when the user has no models setting. */
export async function seedDefaultModels(db: Pick<Db, 'query'>, enabled: boolean, providerId: string, model: string) {
  if (!enabled) return;
  const value = { default: { providerId, model, effort: 'low' }, features: {} };
  await db.query("INSERT INTO settings(key,value) VALUES ('models',$1) ON CONFLICT DO NOTHING", [JSON.stringify(value)]);
}
