import { one, type Queryable } from './db.js';

/** Read only usable profile context; preserve any restored historical value as-is. */
export async function personalProfileAbout(db: Queryable): Promise<string> {
  const row = await one<{ value: unknown }>(db, "SELECT value FROM settings WHERE key='profile'");
  const value = row?.value;
  const facts = (await rememberedFacts(db)).map((f) => f.text);
  const remembered = facts.length ? `用户确认过的事实：${facts.join('；')}` : '';
  if (!value || typeof value !== 'object' || Array.isArray(value)) return remembered;
  const about = (value as Record<string, unknown>).about;
  return [typeof about === 'string' ? about : '', remembered].filter(Boolean).join('\n');
}

export interface RememberedFact { id: string; text: string; at: string; source: 'chat' }

/** Facts the user confirmed from a conversation (「记住这些？」), kept apart from the hand-written profile. */
export async function rememberedFacts(db: Queryable): Promise<RememberedFact[]> {
  const row = await one<{ value: unknown }>(db, "SELECT value FROM settings WHERE key='memory'");
  const facts = (row?.value as { facts?: unknown } | undefined)?.facts;
  return Array.isArray(facts) ? facts.filter((f): f is RememberedFact => Boolean(f) && typeof f.text === 'string' && typeof f.id === 'string') : [];
}

/** Same fact in other words is not new: compare without spaces, punctuation and the 「用户」 prefix. */
export const factKey = (text: string) => text.replace(/^用户/, '').replace(/[\s，,。.；;：:「」"'（）()]/g, '').toLowerCase();
