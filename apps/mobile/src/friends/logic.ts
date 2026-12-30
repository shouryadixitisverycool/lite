import {
  displayReactionEmoji,
  EVEN_SET,
  formatWeight,
  type IncomingActivityItem,
  loggedSides,
  readSide,
  type SideName,
  type SplitFields,
  sidesOf,
  type WeightUnit,
} from "@lite/core";
import { DAYS_SHORT, dayMonthLabel } from "../history/logic";

type NameOf = (exerciseId: string) => string | undefined;

const DAY_MS = 24 * 3_600_000;
const midnight = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** "Today", "Yesterday", "N days ago" up to 6, then "9 Dec", by local calendar day. Null when the start time didn't parse. */
export function whenLabel(startedMs: number, nowMs: number): string | null {
  if (Number.isNaN(startedMs)) return null;
  // Round, because a day across a DST change is 23 or 25 hours long.
  const days = Math.round((midnight(nowMs) - midnight(startedMs)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return days < 7 ? `${days} days ago` : dayMonthLabel(startedMs, nowMs);
}

/** When someone reacted or commented, short: "now", "5 min", "2 h", "Sun", "14 Dec". */
export function agoShort(ms: number, nowMs: number): string {
  if (Number.isNaN(ms)) return "";
  const minutes = Math.floor((nowMs - ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  const days = Math.round((midnight(nowMs) - midnight(ms)) / DAY_MS);
  if (days < 7) return DAYS_SHORT[new Date(ms).getDay()] ?? "";
  return dayMonthLabel(ms, nowMs);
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
  /** False when this may be out of date (`useIsLive`). */
  isLive: boolean,
): string {
  if (activity.completedSetCount === 0 || activity.currentExerciseId === null)
    return isLive ? "Just started" : "No sets yet";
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

/** One emoji and everyone who picked it. */
export interface EmojiGroup {
  emoji: string;
  names: string[];
}

/** One group per emoji, in the order each was first used. A name that hasn't arrived shows as "Someone". */
export function groupByEmoji(
  reactions: readonly { emoji: string; displayName: string | null }[],
): EmojiGroup[] {
  const byEmoji = new Map<string, EmojiGroup>();
  for (const r of reactions) {
    const name = r.displayName?.trim() || "Someone";
    const group = byEmoji.get(r.emoji);
    if (group) group.names.push(name);
    else byEmoji.set(r.emoji, { emoji: r.emoji, names: [name] });
  }
  return [...byEmoji.values()];
}

export interface ReactionSummary {
  count: number;
  /** Your emoji, or null. */
  mine: string | null;
  groups: EmojiGroup[];
}

/** Active reactions for display. The people may not be your friends, so they're names only. */
export function reactionSummary(
  reactions: readonly { ownerId: string; emoji: string; removed?: boolean }[],
  selfUserId: string,
  ownerNames: Readonly<Record<string, string>>,
): ReactionSummary {
  const active = reactions
    .filter((r) => r.removed !== true)
    .map((r) => ({
      self: r.ownerId === selfUserId,
      emoji: displayReactionEmoji(r.emoji),
      displayName:
        r.ownerId === selfUserId
          ? "You"
          : Object.hasOwn(ownerNames, r.ownerId)
            ? (ownerNames[r.ownerId] ?? null)
            : null,
    }));
  return {
    count: active.length,
    mine: active.find((r) => r.self)?.emoji ?? null,
    groups: groupByEmoji(active),
  };
}

/** Who reacted, for screen readers: "Mira and You reacted 🔥, Jun reacted 👏". */
export function reactedLabel(groups: readonly EmojiGroup[]): string {
  return groups
    .map((g) => `${namesLabel(g.names)} reacted ${g.emoji}`)
    .join(", ");
}

/** A distance set, like "800 m" or "5.25 km". */
export function distanceLabel(meters: number): string {
  if (meters < 1000) return `${meters} m`;
  return `${Math.round(meters / 10) / 100} km`;
}

/** "Expires today", "Expires tomorrow" or "Expires in N days". Null when the time didn't parse. */
export function expiresLabel(expiresAt: string, nowMs: number): string | null {
  const ms = Date.parse(expiresAt);
  if (Number.isNaN(ms)) return null;
  if (ms <= nowMs) return "Expired";
  const days = Math.round((midnight(ms) - midnight(nowMs)) / DAY_MS);
  if (days <= 0) return "Expires today";
  if (days === 1) return "Expires tomorrow";
  return `Expires in ${days} days`;
}

/** "Mira and You", "Mira, Jun and You". */
export function namesLabel(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What a set's numbers are shown from. Without `side` it's an even set. */
export type LoggedSet = Pick<SplitFields, "weightG" | "reps"> &
  Partial<SplitFields> & {
    durationS: number | null;
    distanceM: number | null;
  };

/** The logged sides of a split set, left first, each with its numbers. Empty for an even set. */
export function sideValues(
  set: LoggedSet,
  unit: WeightUnit,
): { side: SideName; letter: "L" | "R"; value: string }[] {
  if (set.side == null) return [];
  const full: SplitFields = { ...EVEN_SET, completedAt: null, ...set };
  const logged = loggedSides(full);
  return (logged.length > 0 ? logged : sidesOf(full)).map((side) => ({
    side,
    letter: side === "left" ? "L" : "R",
    value:
      evenLabel(
        { ...(readSide(full, side) ?? full), durationS: null, distanceM: null },
        unit,
      ) || "Done",
  }));
}

/** A set's numbers in the viewer's unit: "65 kg × 5", "12 reps", "2:05", "20 kg, 1:00", "L 20 kg × 8, R 18 kg × 7". A time or distance of 0 is none. */
export function setValueLabel(set: LoggedSet, unit: WeightUnit): string {
  const sides = sideValues(set, unit);
  return sides.length > 0
    ? sides.map((s) => `${s.letter} ${s.value}`).join(", ")
    : evenLabel(set, unit);
}

/** The same for a screen reader: "left 20 kg × 8, right 18 kg × 7". */
export function spokenSetValue(set: LoggedSet, unit: WeightUnit): string {
  const sides = sideValues(set, unit);
  return sides.length > 0
    ? sides.map((s) => `${s.side} ${s.value}`).join(", ")
    : evenLabel(set, unit);
}

function evenLabel(set: LoggedSet, unit: WeightUnit): string {
  const weight = set.weightG !== null ? formatWeight(set.weightG, unit) : null;
  const load =
    weight !== null && set.reps !== null
      ? `${weight} × ${set.reps}`
      : (weight ??
        (set.reps !== null
          ? `${set.reps} ${set.reps === 1 ? "rep" : "reps"}`
          : null));
  return [
    load,
    set.durationS ? clockLabel(set.durationS) : null,
    set.distanceM ? distanceLabel(set.distanceM) : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** What a reaction or comment is on: "Upper, Yesterday", or "Barbell Squat 99 kg × 5, Lower" for a set. */
export function activityDetail(
  item: IncomingActivityItem,
  unit: WeightUnit,
  nowMs: number,
): string {
  const workout = item.workoutTitle.trim() || "Workout";
  if (item.kind === "reaction" && item.set) {
    const set = [
      item.set.exerciseName ?? "Unknown exercise",
      setValueLabel(item.set, unit),
    ];
    return `${set.filter(Boolean).join(" ")}, ${workout}`;
  }
  return [workout, whenLabel(Date.parse(item.workoutStartedAt), nowMs)]
    .filter(Boolean)
    .join(", ");
}
