/**
 * 动态发展观: a map's conclusions are a snapshot. Decision, plan and problem maps (and any map with a 真实反馈 check) rest
 * on current conditions such as prices, jobs and rules, so they go stale in 90 days; learning maps describe knowledge
 * that changes slowly and go stale in a year. Age counts from the last finished generation or reality check, else from
 * creation.
 */
export interface Freshness { ageDays: number; since: string; limitDays: number; stale: boolean; reason: string }

export const MARKET_DAYS = 90;
export const KNOWLEDGE_DAYS = 365;

export function mapFreshness(map: { created_at?: string; createdAt?: string; kind: string; meta: Record<string, any> }, now = new Date()): Freshness | null {
  if (map.kind !== 'knowledge' && map.kind !== 'life') return null;
  const atlas = map.meta?.atlas ?? {};
  const generated = map.meta?.generation?.finishedAt;
  const since = typeof generated === 'string' && !Number.isNaN(Date.parse(generated)) ? generated : String(map.created_at ?? map.createdAt ?? '');
  if (Number.isNaN(Date.parse(since))) return null;
  const ageDays = Math.floor((now.getTime() - Date.parse(since)) / 86_400_000);
  const market = map.kind === 'life' || (atlas.intent && atlas.intent !== 'learn') || Boolean(atlas.reality);
  const limitDays = market ? MARKET_DAYS : KNOWLEDGE_DAYS;
  return {
    ageDays, since, limitDays, stale: ageDays > limitDays,
    reason: market ? '它依赖当下的价格、岗位、政策和真实反馈，这些都会变' : '知识变得慢，但工具和前沿每年都会更新',
  };
}
