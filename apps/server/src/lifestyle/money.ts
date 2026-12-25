// JSONB numbers are PostgreSQL numeric values, which can exceed both JS and
// numeric aggregate limits. Keep malformed records out of the known subtotal.
const amount = "CASE WHEN jsonb_typeof(data->'amount')='number' THEN CASE WHEN (data->>'amount')::numeric >= 0 THEN (data->>'amount')::numeric END END";
export const moneyAggregate = `sum(CASE WHEN (${amount}) <= 1e309::numeric THEN (${amount}) END)::text AS amount,
  count(*) FILTER (WHERE (${amount}) IS NULL)::int AS invalid,
  (count(*) FILTER (WHERE (${amount}) > 1e309::numeric))::text AS too_large`;

export interface MoneyAggregate { amount: string | null; invalid: number; too_large: string }
export function moneyTotal(row: MoneyAggregate | undefined): number | null {
  if (!row) return 0;
  if (Number(row.too_large) > 0 || (row.amount === null && row.invalid > 0)) return null;
  if (row.amount === null) return 0;
  const n = Number(row.amount);
  return Number.isFinite(n) && (n !== 0 || !/[1-9]/.test(row.amount)) ? n : null;
}
