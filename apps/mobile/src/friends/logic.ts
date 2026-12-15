type NameOf = (exerciseId: string) => string | undefined;

const DAY_MS = 24 * 3_600_000;
const midnight = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** "Today", "Yesterday" or "N days ago", by local calendar day. Null when the start time didn't parse. */
export function whenLabel(startedMs: number, nowMs: number): string | null {
  if (Number.isNaN(startedMs)) return null;
  // Round, because a day across a DST change is 23 or 25 hours long.
  const days = Math.round((midnight(nowMs) - midnight(startedMs)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${days} days ago`;
}

export function durationLabel(ms: number | null): string | null {
  if (ms === null || ms < 0) return null;
  const minutes = Math.round(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** The summary block line, like "3 sets Bench press" (docs/UI.md, "Friends screen"). */
export function setsLabel(
  count: number,
  exerciseId: string,
  nameOf: NameOf,
): string {
  const name = nameOf(exerciseId) ?? "Unknown exercise";
  return `${count} ${count === 1 ? "set" : "sets"} ${name}`;
}

export function trainingNowLabel(
  activity: { completedSetCount: number; currentExerciseId: string | null },
  nameOf: NameOf,
): string {
  if (activity.completedSetCount === 0 || activity.currentExerciseId === null)
    return "Just started";
  const name = nameOf(activity.currentExerciseId) ?? "Unknown exercise";
  const n = activity.completedSetCount;
  return `${name}, ${n} ${n === 1 ? "set" : "sets"} done`;
}

/** One weekday letter per week-strip day, from `localDayBoundaries`. */
export function dayLetters(boundariesMs: readonly number[]): string[] {
  return boundariesMs
    .slice(0, -1)
    .map((ms) => "SMTWTFS"[new Date(ms).getDay()] ?? "");
}
