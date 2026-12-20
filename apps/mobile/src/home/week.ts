// Pure rules for home's week strip, weekly bars and streak (spec, "Home"). Free of React Native so vitest runs them in Node.
import { weekStart } from "../workout/summary-logic";

type Started = { startedAtMs: number };

/** Local midnight of the Monday `n` weeks before `ms`'s week. The Date constructor keeps it right across DST. */
function weeksBack(ms: number, n: number): number {
  const d = new Date(weekStart(ms));
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 7 * n).getTime();
}

/** Sets per day of `nowMs`'s week, Monday first. Null on a day with no workout. */
export function weekDays(
  rows: readonly (Started & { sets: number })[],
  nowMs: number,
): (number | null)[] {
  const start = weekStart(nowMs);
  const days: (number | null)[] = Array(7).fill(null);
  for (const r of rows) {
    if (weekStart(r.startedAtMs) !== start) continue;
    const i = (new Date(r.startedAtMs).getDay() + 6) % 7;
    days[i] = (days[i] ?? 0) + r.sets;
  }
  return days;
}

/** Workouts in each of the last `weeks` weeks, oldest first, this week last. */
export function perWeek(
  rows: readonly Started[],
  nowMs: number,
  weeks = 8,
): { startMs: number; count: number }[] {
  const counts = new Map<number, number>();
  for (const r of rows) {
    const s = weekStart(r.startedAtMs);
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  return Array.from({ length: weeks }, (_, i) => {
    const startMs = weeksBack(nowMs, weeks - 1 - i);
    return { startMs, count: counts.get(startMs) ?? 0 };
  });
}

/** Weeks in a row with a workout, up to this week. An empty week so far doesn't break it. */
export function weekStreak(rows: readonly Started[], nowMs: number): number {
  const trained = new Set(rows.map((r) => weekStart(r.startedAtMs)));
  let n = trained.has(weekStart(nowMs)) ? 0 : 1;
  let count = 0;
  while (trained.has(weeksBack(nowMs, n))) {
    count++;
    n++;
  }
  return count;
}

const MON = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** "26 Oct". */
export function shortDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MON[d.getMonth()]}`;
}
