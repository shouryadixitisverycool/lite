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
import {
  DEFAULT_REST_PREFERENCES,
  effectiveRestSecondsAfter,
  type RestPreferences,
} from "../rest-timer.ts";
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
  hasTwoSides,
  isAnySideLogged,
  isSetDone,
  isSplit,
  lastLoggedAt,
  loggedSides,
  nextPart,
  openSides,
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

interface SideLog {
  set: StoredWorkoutSet;
  /** Epoch ms. */
  at: number;
  /** The set's other side was still to do then. */
  sideOpen: boolean;
}

/** The set is split, or a drop under a split one. `sets` are its entry's sets in order. */
function inSplitGroup(
  sets: readonly StoredWorkoutSet[],
  set: StoredWorkoutSet,
): boolean {
  let index = sets.indexOf(set);
  while (index > 0 && sets[index]?.type === "drop") index--;
  return isSplit(sets[index] ?? set);
}

/** Both sides of the set at `index` are done and a drop under it isn't. */
function dropIsNext(sets: readonly StoredWorkoutSet[], index: number): boolean {
  if (!isSetDone(sets[index] as StoredWorkoutSet)) return false;
  for (let i = index + 1; sets[i]?.type === "drop"; i++)
    if (!isSetDone(sets[i] as StoredWorkoutSet)) return true;
  return false;
}

/**
 * The last log of each side of an entry, for the rests that still run. Logging an even set or
 * another exercise ends both, and so does finishing a set that has a drop to do. Sides from before
 * that don't count. `entrySets` are the entry's sets in order.
 */
function restingSides(
  sets: readonly StoredWorkoutSet[],
  entrySets: readonly StoredWorkoutSet[],
): Record<SideName, SideLog | null> {
  const last: Record<SideName, SideLog | null> = { left: null, right: null };
  let ended = Number.NEGATIVE_INFINITY;
  for (const set of sets) {
    if (!isAnySideLogged(set)) continue;
    const index = entrySets.indexOf(set);
    if (index < 0 || !isSplit(set) || dropIsNext(entrySets, index)) {
      ended = Math.max(ended, timeOf(lastLoggedAt(set)));
      continue;
    }
    for (const side of loggedSides(set)) {
      const at = timeOf(readSide(set, side)?.completedAt ?? null);
      if (at <= (last[side]?.at ?? Number.NEGATIVE_INFINITY)) continue;
      const other = readSide(set, oppositeSide(side));
      const sideOpen =
        hasTwoSides(set) &&
        (other?.completedAt == null || timeOf(other.completedAt) > at);
      last[side] = { set, at, sideOpen };
    }
  }
  const running = (log: SideLog | null) =>
    log !== null && log.at > ended ? log : null;
  return { left: running(last.left), right: running(last.right) };
}

/** A set with something left to do. */
interface OpenSet {
  entry: StoredExerciseEntry;
  entrySets: readonly StoredWorkoutSet[];
  index: number;
  set: StoredWorkoutSet;
  side: SideName | null;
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
 * - A split set stays in `upcoming` while a side is open, with the side that's up next. After a
 *   side or a drop under a split set, what follows it comes first (`nextPart`), as in the phone's
 *   deck.
 * - `restEndsAt` is when the most recently logged set was logged, plus its effective rest seconds
 *   (entry's own rest, else remembered pick, else default; null when rests are off, while any set
 *   in its drop group is still open, or after a warm-up group). Null when nothing is done, that
 *   set has no rest, or no set is left. When the next set is a side of the same entry, it's that
 *   side's own rest, and `otherRestEndsAt` is the other side's.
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
  restPreferences: RestPreferences = DEFAULT_REST_PREFERENCES,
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
  const open: OpenSet[] = [];
  let workoutId: Uuid | null = null;
  const names = new Map<Uuid, string>();
  let lastDone: StoredWorkoutSet | null = null;
  let lastPrSet: StoredWorkoutSet | null = null;

  for (const entry of sortedEntries) {
    entryById.set(entry.id, entry);
    const entrySets = (setsByEntry.get(entry.id) ?? []).sort(compareByPosition);
    setsByEntry.set(entry.id, entrySets);
    const shown = sidesToShow(entrySets);
    for (const [index, set] of entrySets.entries()) {
      if (isAnySideLogged(set)) {
        if (loggedLater(set, lastDone)) lastDone = set;
        if (set.prKinds.length > 0 && loggedLater(set, lastPrSet))
          lastPrSet = set;
      }
      if (!isSetDone(set))
        open.push({ entry, entrySets, index, set, side: shown[index] ?? null });
    }
  }

  const lastSets = lastDone ? (setsByEntry.get(lastDone.entryId) ?? []) : [];
  if (lastDone !== null && inSplitGroup(lastSets, lastDone)) {
    const next = nextPart(lastSets);
    const at = open.findIndex((o) => o.set === next?.set);
    if (next && at >= 0) {
      const [first] = open.splice(at, 1) as [OpenSet];
      open.unshift({ ...first, side: next.side });
    }
  }

  for (const o of open.slice(0, WATCH_UPCOMING_LIMIT)) {
    const { entry, entrySets, index, set, side } = o;
    let name = names.get(entry.exerciseId);
    if (name === undefined) {
      name = (await resolveName(tx, entry.exerciseId)) ?? UNKNOWN_EXERCISE_NAME;
      names.set(entry.exerciseId, name);
    }
    const lift = (side === null ? null : readSide(set, side)) ?? set;
    upcoming.push({
      setId: set.id,
      entryId: entry.id,
      exerciseName: name,
      setNumber: index + 1,
      setCount: entrySets.length,
      type: set.type,
      weightG: lift.weightG,
      reps: lift.reps,
      weightFromPrevious: false,
      repsFromPrevious: false,
      durationS: set.durationS,
      durationFromPrevious: false,
      distanceM: set.distanceM,
      restSeconds: effectiveRestSecondsAfter(
        entry,
        entrySets,
        index,
        restPreferences,
        { assumePriorDone: true, sideOpen: openSides(set).length === 2 },
      ),
      ...(side === null ? {} : { side }),
    });
    targets.push({
      set,
      side,
      exerciseId: entry.exerciseId,
      setNumber: index + 1,
    });
    workoutId ??= set.workoutId;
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
  const lastEntry =
    lastDone === null ? undefined : entryById.get(lastDone.entryId);
  if (lastDone !== null && lastEntry !== undefined && next !== undefined) {
    const lastSets = setsByEntry.get(lastEntry.id) ?? [];
    const restFrom = (log: SideLog | null): Timestamp | null => {
      if (log === null || !Number.isFinite(log.at)) return null;
      const rest = effectiveRestSecondsAfter(
        lastEntry,
        lastSets,
        lastSets.indexOf(log.set),
        restPreferences,
        { sideOpen: log.sideOpen },
      );
      return rest === null
        ? null
        : new Date(log.at + rest * 1000).toISOString();
    };
    if (
      next.side === undefined ||
      next.entryId !== lastDone.entryId ||
      !isSplit(lastDone)
    ) {
      restEndsAt = restFrom({
        set: lastDone,
        at: timeOf(lastLoggedAt(lastDone)),
        sideOpen: openSides(lastDone).length > 0,
      });
    } else {
      const resting = restingSides(sets, lastSets);
      restEndsAt = restFrom(resting[next.side]);
      otherRestEndsAt = restFrom(resting[oppositeSide(next.side)]);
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
  /** Phone-local rest preferences (Settings -> Rest timer and per-exercise picks). */
  restPreferences?: RestPreferences;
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
    options.restPreferences,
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
