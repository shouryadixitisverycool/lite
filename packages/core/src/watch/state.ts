import { getLibraryExerciseName } from "../library/catalog.ts";
import {
  WATCH_HANDLED_LIMIT,
  WATCH_PROTOCOL_VERSION,
  WATCH_STATE_MAX_BYTES,
  WATCH_UPCOMING_LIMIT,
} from "../protocol/constants.ts";
import type {
  Timestamp,
  Uuid,
  WatchHandledCommand,
  WatchLastPr,
  WatchStatePayload,
  WatchUpcomingSet,
  WeightUnit,
} from "../protocol/types.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import type {
  StoredExerciseEntry,
  StoredWorkout,
  StoredWorkoutSet,
  SyncStoreTx,
  WatchInboxEntry,
} from "../sync/store.ts";
import { compareByPosition } from "../workout/order.ts";
import type {
  CompletionTarget,
  PlannedSetValues,
} from "../workout/previous-performance.ts";
import {
  isAnySideLogged,
  isSetDone,
  isSplit,
  lastLoggedAt,
  loggedSides,
  oppositeSide,
  readSide,
  type SideName,
  sidesToShow,
} from "../workout/split-sets.ts";

export { compareByPosition };

/**
 * `SetActions.planCompletions`: what a tap would log for each set. Passing the set actions' own
 * method keeps `upcoming` and `completeSet` on one source.
 */
export type PlanCompletionsFn = (
  tx: SyncStoreTx,
  workoutId: Uuid,
  targets: readonly CompletionTarget[],
) => Promise<ReadonlyMap<Uuid, PlannedSetValues>>;

/**
 * Resolves an exercise name for the watch. Library exercises ship inside the app, so the app
 * passes its own lookup. Return null when unknown.
 */
export type ExerciseNameResolver = (
  tx: SyncStoreTx,
  exerciseId: Uuid,
) => Promise<string | null>;

export const UNKNOWN_EXERCISE_NAME = "Exercise";

/** Looks up custom exercises in the store. */
export const customExerciseNameResolver: ExerciseNameResolver = async (
  tx,
  exerciseId,
) => (await tx.getCustomExercise(exerciseId))?.name ?? null;

/**
 * Resolves seeded library exercise names first (in O(1) without touching the
 * store), then falls back to custom exercises in `tx`.
 */
export const defaultExerciseNameResolver: ExerciseNameResolver = async (
  tx,
  exerciseId,
) =>
  getLibraryExerciseName(exerciseId) ??
  (await customExerciseNameResolver(tx, exerciseId));

/** Lowercase string order. For UUIDv7 that is creation order. */
export function compareMsgIds(a: Uuid, b: Uuid): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A time as epoch ms. An unparsable one sorts before every real one. */
function timeOf(t: Timestamp | null): number {
  const ms = Date.parse(t ?? "");
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

function loggedLater(a: StoredWorkoutSet, b: StoredWorkoutSet | null): boolean {
  if (b === null) return true;
  const ta = timeOf(lastLoggedAt(a));
  const tb = timeOf(lastLoggedAt(b));
  if (ta !== tb) return ta > tb;
  return a.id > b.id;
}

/**
 * When each side of an entry was last logged, for the rests that still run. Logging an even set or
 * another exercise ends both, so sides from before that don't count.
 */
function restingSides(
  sets: readonly StoredWorkoutSet[],
  entryId: Uuid,
): Record<SideName, number> {
  const last = {
    left: Number.NEGATIVE_INFINITY,
    right: Number.NEGATIVE_INFINITY,
  };
  let ended = Number.NEGATIVE_INFINITY;
  for (const set of sets) {
    if (!isAnySideLogged(set)) continue;
    if (set.entryId !== entryId || !isSplit(set)) {
      ended = Math.max(ended, timeOf(lastLoggedAt(set)));
      continue;
    }
    for (const side of loggedSides(set)) {
      const at = timeOf(readSide(set, side)?.completedAt ?? null);
      last[side] = Math.max(last[side], at);
    }
  }
  const running = (at: number) => (at > ended ? at : Number.NEGATIVE_INFINITY);
  return { left: running(last.left), right: running(last.right) };
}

export interface WorkoutWatchView {
  upcoming: WatchUpcomingSet[];
  restEndsAt: Timestamp | null;
  otherRestEndsAt?: Timestamp;
  lastPr: WatchLastPr | null;
}

/**
 * The workout part of the state message, from rows already loaded. Reads through `tx` only
 * for exercise names and the `plan` lookup.
 *
 * - Workout order is entry `position`, then set `position` within the entry (ties by ID).
 * - `setNumber` is the set's 1-based index among all sets of its entry, warm-ups included.
 *   `setCount` is the number of sets in the entry, done or not.
 * - A split set stays in `upcoming` while a side is open, with the side that's up next.
 * - `restEndsAt` is when the most recently logged set was logged, plus its entry's `restSeconds`.
 *   Null when nothing is done, the entry has no rest, or no set is left. When the next set is a
 *   side of the same entry, it's that side's own rest, and `otherRestEndsAt` is the other side's.
 * - `lastPr` is the most recently logged set with non-empty `prKinds`.
 * - `weightG`, `reps` and `durationS` are what a tap logs: the set's own values, filled by `plan`
 *   (one call for all upcoming sets). Without `plan`, the set's own values.
 */
export async function buildWorkoutView(
  tx: SyncStoreTx,
  entries: readonly StoredExerciseEntry[],
  sets: readonly StoredWorkoutSet[],
  resolveName: ExerciseNameResolver,
  plan?: PlanCompletionsFn,
): Promise<WorkoutWatchView> {
  const sortedEntries = [...entries].sort(compareByPosition);
  const setsByEntry = new Map<Uuid, StoredWorkoutSet[]>();
  for (const set of sets) {
    let list = setsByEntry.get(set.entryId);
    if (!list) {
      list = [];
      setsByEntry.set(set.entryId, list);
    }
    list.push(set);
  }

  const entryById = new Map<Uuid, StoredExerciseEntry>();
  const upcoming: WatchUpcomingSet[] = [];
  const targets: CompletionTarget[] = [];
  let workoutId: Uuid | null = null;
  const names = new Map<Uuid, string>();
  let lastDone: StoredWorkoutSet | null = null;
  let lastPrSet: StoredWorkoutSet | null = null;

  for (const entry of sortedEntries) {
    entryById.set(entry.id, entry);
    const entrySets = (setsByEntry.get(entry.id) ?? []).sort(compareByPosition);
    const shown = sidesToShow(entrySets);
    for (let i = 0; i < entrySets.length; i++) {
      const set = entrySets[i] as StoredWorkoutSet;
      if (isAnySideLogged(set)) {
        if (loggedLater(set, lastDone)) lastDone = set;
        if (set.prKinds.length > 0 && loggedLater(set, lastPrSet)) {
          lastPrSet = set;
        }
      }
      if (isSetDone(set)) continue;
      if (upcoming.length >= WATCH_UPCOMING_LIMIT) continue;
      let name = names.get(entry.exerciseId);
      if (name === undefined) {
        name =
          (await resolveName(tx, entry.exerciseId)) ?? UNKNOWN_EXERCISE_NAME;
        names.set(entry.exerciseId, name);
      }
      const side = shown[i] ?? null;
      const lift = (side === null ? null : readSide(set, side)) ?? set;
      upcoming.push({
        setId: set.id,
        entryId: entry.id,
        exerciseName: name,
        setNumber: i + 1,
        setCount: entrySets.length,
        type: set.type,
        weightG: lift.weightG,
        reps: lift.reps,
        weightFromPrevious: false,
        repsFromPrevious: false,
        durationS: set.durationS,
        durationFromPrevious: false,
        distanceM: set.distanceM,
        restSeconds: entry.restSeconds,
        ...(side === null ? {} : { side }),
      });
      targets.push({
        set,
        side,
        exerciseId: entry.exerciseId,
        setNumber: i + 1,
      });
      workoutId ??= set.workoutId;
    }
  }

  if (plan !== undefined && workoutId !== null) {
    const planned = await plan(tx, workoutId, targets);
    for (const u of upcoming) {
      const p = planned.get(u.setId);
      if (p === undefined) continue;
      u.weightG = p.weightG;
      u.reps = p.reps;
      u.weightFromPrevious = p.weightFromPrevious;
      u.repsFromPrevious = p.repsFromPrevious;
      u.durationS = p.durationS;
      u.durationFromPrevious = p.durationFromPrevious;
    }
  }

  let restEndsAt: Timestamp | null = null;
  let otherRestEndsAt: Timestamp | null = null;
  const next = upcoming[0];
  if (lastDone !== null && next !== undefined) {
    const rest = entryById.get(lastDone.entryId)?.restSeconds ?? null;
    const restFrom = (ms: number) =>
      rest !== null && rest > 0 && Number.isFinite(ms)
        ? new Date(ms + rest * 1000).toISOString()
        : null;
    if (
      next.side !== undefined &&
      next.entryId === lastDone.entryId &&
      isSplit(lastDone)
    ) {
      const resting = restingSides(sets, next.entryId);
      restEndsAt = restFrom(resting[next.side]);
      otherRestEndsAt = restFrom(resting[oppositeSide(next.side)]);
    } else {
      restEndsAt = restFrom(timeOf(lastLoggedAt(lastDone)));
    }
  }

  return {
    upcoming,
    restEndsAt,
    ...(otherRestEndsAt === null ? {} : { otherRestEndsAt }),
    lastPr:
      lastPrSet === null
        ? null
        : { setId: lastPrSet.id, kinds: [...lastPrSet.prKinds] },
  };
}

/**
 * The `handled` list: the newest `WATCH_HANDLED_LIMIT` results, newest last.
 *
 * `recent` is the inbox tail in insertion order. `sessionAcks` lists every result the relay
 * acknowledged since it started, in acknowledgement order, including duplicates it acknowledged
 * again. Those go last, so a re-delivered command whose inbox row is older than the window still
 * appears and the watch can clear it.
 */
export function buildHandled(
  recent: readonly WatchInboxEntry[],
  sessionAcks: readonly WatchInboxEntry[],
  limit: number = WATCH_HANDLED_LIMIT,
  unsent: ReadonlySet<Uuid> = new Set(),
): WatchHandledCommand[] {
  const acked = new Set(sessionAcks.map((e) => e.msgId));
  // Results the relay is holding back (pacing, or the watch is away) must not slip in through
  // the inbox tail. They enter `handled` only when the relay sends them.
  const merged = [
    ...recent.filter((e) => !acked.has(e.msgId) && !unsent.has(e.msgId)),
    ...sessionAcks,
  ];
  return merged.slice(Math.max(0, merged.length - limit)).map(toHandled);
}

export function toHandled(entry: WatchInboxEntry): WatchHandledCommand {
  return entry.ok
    ? { msgId: entry.msgId, ok: true }
    : { msgId: entry.msgId, ok: false, reason: entry.reason ?? "invalid" };
}

export interface BuildWatchStateOptions {
  selfUserId: Uuid;
  workout: StoredWorkout | null;
  resolveExerciseName: ExerciseNameResolver;
  /** Fills `upcoming` weight, reps and time the way a tap would. Pass `SetActions.planCompletions`. */
  planCompletions?: PlanCompletionsFn;
  sessionAcks: readonly WatchInboxEntry[];
  /** msgIds of applied commands whose result the relay hasn't sent yet. */
  unsent?: ReadonlySet<Uuid>;
  phoneMaxV?: number;
}

export async function buildWatchState(
  tx: SyncStoreTx,
  options: BuildWatchStateOptions,
): Promise<WatchStatePayload> {
  const profile = await tx.getProfile(options.selfUserId);
  const weightUnit: WeightUnit = profile?.weightUnit === "lb" ? "lb" : "kg";
  // Held results are filtered out below, so read enough rows to still fill the window.
  const recent = await tx.listRecentWatchInbox(
    WATCH_HANDLED_LIMIT + (options.unsent?.size ?? 0),
  );
  const handled = buildHandled(
    recent,
    options.sessionAcks,
    WATCH_HANDLED_LIMIT,
    options.unsent,
  );
  const phoneMaxV = options.phoneMaxV ?? WATCH_PROTOCOL_VERSION;
  const workout = options.workout;

  if (workout === null) {
    return {
      v: WATCH_PROTOCOL_VERSION,
      phoneMaxV,
      workoutId: null,
      title: null,
      startedAt: null,
      weightUnit,
      upcoming: [],
      restEndsAt: null,
      lastPr: null,
      handled,
    };
  }

  const [entries, sets] = await Promise.all([
    tx.listEntriesByWorkout(workout.id),
    tx.listSetsByWorkout(workout.id),
  ]);
  const view = await buildWorkoutView(
    tx,
    entries,
    sets,
    options.resolveExerciseName,
    options.planCompletions,
  );
  return {
    v: WATCH_PROTOCOL_VERSION,
    phoneMaxV,
    workoutId: workout.id,
    title: workout.title,
    startedAt: workout.startedAt,
    weightUnit,
    ...view,
    handled,
  };
}

/**
 * Serializes the state. If it would exceed the Data Layer's item limit, drops the oldest
 * `handled` results until it fits. With the field limits in sync-protocol.md the worst case is
 * about 19 KiB, so this only guards against a bug.
 */
export function encodeWatchState(
  state: WatchStatePayload,
  maxBytes: number = WATCH_STATE_MAX_BYTES,
): string {
  return encodeWatchStatePayload(state, maxBytes).json;
}

/** Like `encodeWatchState`, and also returns the state that was actually encoded. */
export function encodeWatchStatePayload(
  state: WatchStatePayload,
  maxBytes: number = WATCH_STATE_MAX_BYTES,
): { json: string; state: WatchStatePayload } {
  let current = state;
  let json = JSON.stringify(current);
  while (utf8ByteLength(json) > maxBytes && current.handled.length > 0) {
    current = { ...current, handled: current.handled.slice(1) };
    json = JSON.stringify(current);
  }
  if (utf8ByteLength(json) > maxBytes) {
    throw new Error(
      `Watch state is ${utf8ByteLength(json)} bytes, over the ${maxBytes}-byte limit`,
    );
  }
  return { json, state: current };
}
