import type { Uuid } from "./protocol/types.ts";
import { hasTwoSides, type SplitFields } from "./workout/split-sets.ts";

// The rest timer from docs/UI.md, "Rest timer". It keeps wall-clock times, never a running
// counter, so it stays right across backgrounding, and the watch gets `endsAt` as `restEndsAt`.
//
// LiftLog (AGPL-3.0, github.com/LiamMorrow/LiftLog at 2689afe) has a minimum and a maximum rest, with
// a "ready" phase in between. Lite has one `restSeconds` per entry, so a rest is running or over.

export type RestPhase = "resting" | "over";

/** Which way the time of a running rest goes on screen. It changes only the label, never the phases. */
export type RestDirection = "down" | "up";

export interface RestTimer {
  /** Epoch ms when the set was logged. Moving `endsAt` leaves it alone. */
  startedAt: number;
  /** Epoch ms when the rest is over. */
  endsAt: number;
  /** How long the rest was set for, in ms. Saved rests have it under this name, from when a "ready" phase lasted as long. */
  readyMs: number;
}

/** The rest when an entry has no `restSeconds` and the phone has no other default. LiftLog's default `Rest.medium` starts ready at 90 s. */
export const DEFAULT_REST_SECONDS = 90;

/**
 * How long to rest after completing the set at `index` among an entry's set types, or null for
 * no rest: after a warm-up, or before a drop set (docs/UI.md, from Hevy and Flexify). While the
 * set has a side left to do (`sideOpen`), that side comes before the drop, so the logged one rests.
 */
export function restSecondsAfter(
  setTypes: readonly string[],
  index: number,
  restSeconds: number | null,
  defaultSeconds = DEFAULT_REST_SECONDS,
  sideOpen = false,
): number | null {
  if (setTypes[index] === "warmup") return null;
  if (setTypes[index + 1] === "drop" && !sideOpen) return null;
  return restSeconds === 0 ? null : (restSeconds ?? defaultSeconds);
}

export function startRest(nowMs: number, restSeconds: number): RestTimer {
  return {
    startedAt: nowMs,
    endsAt: nowMs + restSeconds * 1000,
    readyMs: restSeconds * 1000,
  };
}

/**
 * The phase at `nowMs` and the text to show. While resting that's the time left, or counting up the
 * time since `startedAt`. Once over it's "+m:ss" since the rest ended, whichever way it counted.
 */
export function restState(
  timer: RestTimer,
  nowMs: number,
  direction: RestDirection = "down",
): { phase: RestPhase; label: string } {
  const { startedAt, endsAt } = timer;
  if (nowMs >= endsAt)
    return { phase: "over", label: `+${clock(nowMs - endsAt, Math.floor)}` };
  return {
    phase: "resting",
    label:
      direction === "up"
        ? clock(Math.max(0, nowMs - startedAt), Math.floor)
        : clock(endsAt - nowMs, Math.ceil),
  };
}

// Countdowns round up so "0:00" never shows while time is left. The count-up rounds down.
function clock(ms: number, round: (n: number) => number): string {
  const s = round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Phone-local rest preferences: the "Start after each set" switch, the default rest, and the
 * per-exercise picks remembered on this phone. `apps/mobile`'s `RestSettings` extends this.
 */
export interface RestPreferences {
  /** Off ("Start after each set" in Settings): no set starts a rest. */
  on: boolean;
  /** The rest of an exercise without its own. */
  defaultSeconds: number;
  /** The rest remembered per exercise on this phone. 0 is off. An entry's own rest wins over it. */
  exercises: Readonly<Record<Uuid, number>>;
}

export const DEFAULT_REST_PREFERENCES: RestPreferences = {
  on: true,
  defaultSeconds: DEFAULT_REST_SECONDS,
  exercises: {},
};

/**
 * The configured rest for an exercise entry before falling back to the default: the entry's own
 * rest (from a routine or edited for this workout), else the rest remembered for that exercise on
 * this phone, else null (use default). 0 means off.
 */
export function restForEntry(
  entry: { exerciseId: Uuid; restSeconds: number | null },
  exercises: Readonly<Record<Uuid, number>>,
): number | null {
  if (entry.restSeconds !== null) return entry.restSeconds;
  return Object.hasOwn(exercises, entry.exerciseId)
    ? (exercises[entry.exerciseId] ?? null)
    : null;
}

/** What the rest rules read of a set. One without `side` is even. */
type RestSet = Pick<SplitFields, "completedAt"> &
  Partial<Pick<SplitFields, "side" | "otherCompletedAt">> & { type: string };

function isDone({ completedAt, side = null, otherCompletedAt }: RestSet) {
  return (
    completedAt !== null && (!hasTwoSides({ side }) || otherCompletedAt != null)
  );
}

/**
 * How long to rest after completing the set at `index` of `entry`, using the phone's rest
 * preferences: the entry's own rest, else the remembered pick, else the default. A set and its
 * drops rest once all of them are done (in any order), never after a warm-up or its drops, and
 * never when "Start after each set" or the exercise's rest is off.
 *
 * Pass `{ assumePriorDone: true }` when precomputing lookahead values for sets worked in order
 * (such as the watch's `upcoming` list), so earlier sets in the group count as done.
 *
 * Pass `{ sideOpen: true }` after one side of a split set while its other side is still to do.
 * That side comes before the drops, so the logged one rests now.
 */
export function effectiveRestSecondsAfter(
  entry: { exerciseId: Uuid; restSeconds: number | null },
  sets: readonly RestSet[],
  index: number,
  preferences: RestPreferences = DEFAULT_REST_PREFERENCES,
  options?: { assumePriorDone?: boolean; sideOpen?: boolean },
): number | null {
  if (!preferences.on || index < 0 || index >= sets.length) return null;
  let groupStart = index;
  while (groupStart > 0 && sets[groupStart]?.type === "drop") groupStart--;
  let groupEnd = index;
  while (groupEnd + 1 < sets.length && sets[groupEnd + 1]?.type === "drop") {
    groupEnd++;
  }
  if (sets[groupStart]?.type === "warmup") return null;
  const sideOpen = options?.sideOpen ?? false;
  if (!sideOpen) {
    const start = options?.assumePriorDone ? index + 1 : groupStart;
    for (let i = start; i <= groupEnd; i++) {
      const set = sets[i];
      if (i !== index && set && !isDone(set)) return null;
    }
  }
  const seconds = restSecondsAfter(
    sets.map((s) => s.type),
    sideOpen ? index : groupEnd,
    restForEntry(entry, preferences.exercises),
    preferences.defaultSeconds,
    sideOpen,
  );
  return seconds !== null && Number.isFinite(seconds) && seconds > 0
    ? seconds
    : null;
}
