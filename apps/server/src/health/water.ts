/** Sum the per-source daily values without treating corrupt readings as zero. */
export function aggregateWater(values: unknown[]) {
  let total = 0, known = 0, invalid = 0;
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) { invalid++; continue; }
    total += value;
    known++;
  }
  return { total: known && Number.isFinite(total) ? total : null, invalid };
}

/** Legacy settings can be missing or malformed; a fractional goal remains valid. */
export function parseWaterGoal(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const goal = Number(value);
  return Number.isFinite(goal) && goal >= 0 ? goal : null;
}
