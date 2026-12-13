/** Public catalogs give either a month or an exact UTC calendar day. */
export function modelDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}(?:-\d{2})?$/u.test(value)) return undefined;
  const day = value.length === 7 ? value + "-01" : value;
  const time = Date.parse(day);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? value : undefined;
}

export function recentRelease(value: unknown, now = Date.now()): boolean {
  const date = modelDate(value);
  // A month alone cannot tell whether a particular day is in the last four weeks.
  if (!date || date.length !== 10) return false;
  const age = now - Date.parse(date);
  return age >= 0 && age < 28 * 86_400_000;
}

/** A runtime may list a new id before any directory has published its date. */
export function recentModel(model: { releasedAt?: string; availableSince?: number }, now = Date.now()): boolean {
  if (model.releasedAt) return recentRelease(model.releasedAt, now);
  const age = now - (model.availableSince ?? -Infinity);
  return age >= 0 && age < 28 * 86_400_000;
}
