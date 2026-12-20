import { localDateKey } from '../../core/utils/dates';

/** The first instant (UTC ISO) whose Cairo date is `${y}-${mm}-01`. Egypt's UTC offset is +2 or +3 (DST), so we test both. */
/** The UTC instant at which the Cairo calendar day `day` (YYYY-MM-DD) starts. */
export function cairoDayStart(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  for (const offset of [2, 3]) {
    const t = Date.UTC(y, m - 1, d, -offset);
    if (localDateKey(new Date(t).toISOString()) === day && localDateKey(new Date(t - 1).toISOString()) !== day) return new Date(t).toISOString();
  }
  return new Date(Date.UTC(y, m - 1, d, -2)).toISOString();
}

function cairoMonthStart(year: number, month1: number): string {
  return cairoDayStart(`${year}-${String(month1).padStart(2, '0')}-01`);
}

/** [start, end) of the month that contains `now`, in the shop's local (Cairo) calendar. */
export function cairoMonthRange(now: Date = new Date()): { from: string; to: string } {
  const [y, m] = localDateKey(now.toISOString()).split('-').map(Number) as [number, number];
  return { from: cairoMonthStart(y, m), to: cairoMonthStart(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1) };
}
