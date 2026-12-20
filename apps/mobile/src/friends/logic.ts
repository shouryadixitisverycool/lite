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

/** A timed set, like "45 s", "2:05" or "1:02:05". */
export function clockLabel(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

const MINUTE_MS = 60_000;
const MAX_CLOCK_SKEW_MS = 5 * MINUTE_MS;

/** Elapsed time for a live workout ("Just started", "12 min", "1 h 5 min"). */
export function elapsedLabel(startedMs: number, nowMs: number): string | null {
  if (!Number.isFinite(startedMs) || !Number.isFinite(nowMs)) return null;
  const diffMs = nowMs - startedMs;
  if (diffMs < -MAX_CLOCK_SKEW_MS) return null;
  if (diffMs < MINUTE_MS) return "Just started";
  const minutes = Math.floor(diffMs / MINUTE_MS);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export interface ReactionSummary {
  count: number;
  reactedByMe: boolean;
  names: string[];
}

/** Active reactions for display: count, whether self reacted, and display names. */
export function reactionSummary(
  reactions: readonly { ownerId: string; removed?: boolean }[],
  selfUserId: string,
  ownerNames: Readonly<Record<string, string>>,
): ReactionSummary {
  let reactedByMe = false;
  const names: string[] = [];
  for (const reaction of reactions) {
    if (reaction.removed === true) continue;
    if (reaction.ownerId === selfUserId) {
      reactedByMe = true;
      names.push("You");
    } else {
      const name = Object.hasOwn(ownerNames, reaction.ownerId)
        ? ownerNames[reaction.ownerId]
        : undefined;
      names.push(name && name.trim().length > 0 ? name : "Friend");
    }
  }
  return { count: names.length, reactedByMe, names };
}

/** A distance set, like "800 m" or "5.25 km". */
export function distanceLabel(meters: number): string {
  if (meters < 1000) return `${meters} m`;
  return `${Math.round(meters / 10) / 100} km`;
}
