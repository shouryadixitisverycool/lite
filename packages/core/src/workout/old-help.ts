// Help used to be typed as a plain weight, so old sets on an assisted exercise may say added weight.
// Only the person knows which ones were help, so these change just the sets they pick.
import type { RoutineSetTemplate, Timestamp, Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import { routineCodec, selectSql, setCodec } from "../sqlite/rows.ts";
import type {
  LocalWriter,
  StoredRoutine,
  StoredWorkoutSet,
  SyncStoreTx,
} from "../sync/store.ts";
import { compareByPosition } from "./order.ts";
import { createRightSideReader, plannedSplit } from "./planned-sides.ts";
import { recomputeExercisePrs } from "./pr-detection.ts";
import { createPrLoaders } from "./recount.ts";
import type { SideLift, SplitFields } from "./split-sets.ts";

/** The most help a set can hold. */
const MAX_HELP_G = 500_000;

/** An added weight that could be help typed as a plain number. */
export const canBeHelp = (weightG: number | null): weightG is number =>
  weightG !== null && weightG > 0 && weightG <= MAX_HELP_G;

type Weights = Pick<StoredWorkoutSet, "weightG" | "otherWeightG">;

const flipAdded = ({ weightG, otherWeightG }: Weights): Partial<Weights> => ({
  ...(canBeHelp(weightG) ? { weightG: -weightG } : {}),
  ...(canBeHelp(otherWeightG) ? { otherWeightG: -otherWeightG } : {}),
});

/** What changes when `set`'s added weight was help. A side with none, or not logged, stays as it is. */
export const asHelp = (
  set: Weights & Pick<StoredWorkoutSet, "completedAt" | "otherCompletedAt">,
): Partial<Weights> =>
  flipAdded({
    weightG: set.completedAt !== null ? set.weightG : null,
    otherWeightG: set.otherCompletedAt !== null ? set.otherWeightG : null,
  });

export interface AddedWeightSet {
  startedAt: Timestamp;
  set: StoredWorkoutSet;
}

/** `ownerId`'s logged sets of an exercise with added weight, in finished workouts, newest workout first. */
export async function readAddedWeightSets(
  db: SqlDatabase,
  { ownerId, exerciseId }: { ownerId: Uuid; exerciseId: Uuid },
): Promise<AddedWeightSet[]> {
  const places = await db.all<{
    entry_id: string;
    started_at: string;
    [column: string]: unknown;
  }>(
    `SELECT e.id AS entry_id, w.started_at AS started_at
     FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
     JOIN workouts w ON w.id = e.workout_id
     WHERE e.owner_id = ? AND e.exercise_id = ?
       AND +w.owner_id = ? AND w.finished_at IS NOT NULL
     ORDER BY w.started_at_ms DESC, w.id DESC, e.position, e.id`,
    [ownerId, exerciseId, ownerId],
  );
  const found: AddedWeightSet[] = [];
  for (const place of places) {
    const rows = await db.all(
      `${selectSql(setCodec)} WHERE entry_id = ? AND owner_id = ?
         AND (weight_g > 0 OR other_weight_g > 0)
       ORDER BY position, id`,
      [place.entry_id, ownerId],
    );
    for (const row of rows) {
      const set = setCodec.decode(row);
      if (Object.keys(asHelp(set)).length > 0)
        found.push({ startedAt: String(place.started_at), set });
    }
  }
  return found;
}

/** Whether `readAddedWeightSets` would find any, without reading them all. */
export async function hasAddedWeightSets(
  db: SqlDatabase,
  { ownerId, exerciseId }: { ownerId: Uuid; exerciseId: Uuid },
): Promise<boolean> {
  const found = await db.all(
    `SELECT 1
     FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
     JOIN workouts w ON w.id = e.workout_id
     JOIN sets s ON s.entry_id = e.id
     WHERE e.owner_id = ? AND e.exercise_id = ?
       AND +w.owner_id = ? AND w.finished_at IS NOT NULL
       AND +s.owner_id = ?
       AND ((s.completed_at IS NOT NULL AND s.weight_g > 0 AND s.weight_g <= ?)
         OR (s.other_completed_at IS NOT NULL
           AND s.other_weight_g > 0 AND s.other_weight_g <= ?))
     LIMIT 1`,
    [ownerId, exerciseId, ownerId, ownerId, MAX_HELP_G, MAX_HELP_G],
  );
  return found.length > 0;
}

/** The weights of one changed set, to change them back. */
export interface HelpChange {
  setId: Uuid;
  before: Partial<Weights>;
  after: Partial<Weights>;
}

interface HelpTarget {
  ownerId: Uuid;
  exerciseId: Uuid;
}

async function recount(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  { ownerId, exerciseId }: HelpTarget,
) {
  const { loadExerciseWorkoutsFrom } = createPrLoaders(db);
  await recomputeExercisePrs(tx, writer, {
    ownerId,
    exerciseId,
    ...(loadExerciseWorkoutsFrom ? { loadExerciseWorkoutsFrom } : {}),
  });
}

/** A set of this owner and exercise, or null when it's gone or is another's. */
async function ownSet(
  tx: SyncStoreTx,
  { ownerId, exerciseId }: HelpTarget,
  setId: Uuid,
): Promise<StoredWorkoutSet | null> {
  const set = await tx.getSet(setId);
  if (!set || set.ownerId !== ownerId) return null;
  const entry = await tx.getEntry(set.entryId);
  return entry?.exerciseId === exerciseId ? set : null;
}

/**
 * Turns the added weight of `setIds` into help and recounts the exercise's
 * records. Everything goes out as normal set edits. Pass the same connection
 * that backs `tx`, or null for an in-memory store.
 */
export async function changeAddedToHelp(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: HelpTarget & { setIds: readonly Uuid[] },
): Promise<HelpChange[]> {
  const changes: HelpChange[] = [];
  for (const setId of new Set(options.setIds)) {
    const set = await ownSet(tx, options, setId);
    if (!set) continue;
    const after = asHelp(set);
    if (Object.keys(after).length === 0) continue;
    const before: Partial<Weights> = {
      ...("weightG" in after ? { weightG: set.weightG } : {}),
      ...("otherWeightG" in after ? { otherWeightG: set.otherWeightG } : {}),
    };
    await writer.patchSet(tx, setId, after);
    changes.push({ setId, before, after });
  }
  if (changes.length > 0) await recount(tx, writer, db, options);
  return changes;
}

/** Undoes `changeAddedToHelp`. A set edited or deleted since then stays as it is. Returns how many went back. */
export async function undoAddedToHelp(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: HelpTarget & { changes: readonly HelpChange[] },
): Promise<number> {
  let undone = 0;
  for (const { setId, before, after } of options.changes) {
    const set = await ownSet(tx, options, setId);
    if (!set) continue;
    const untouched = (Object.keys(after) as (keyof Weights)[]).every(
      (column) => set[column] === after[column],
    );
    if (!untouched) continue;
    await writer.patchSet(tx, setId, before);
    undone += 1;
  }
  if (undone > 0) await recount(tx, writer, db, options);
  return undone;
}

/** The weights of one planned set, to change them, or to change them back. */
export interface PlannedHelpChange {
  routineId: Uuid;
  /** From 1, across all the routine's sets of the exercise. */
  setNumber: number;
  /** The routine's plan for the exercise when it was read, as `planKey` writes it. */
  plan: string;
  before: Weights;
  after: Weights;
}

export interface PlannedAddedWeight extends PlannedHelpChange {
  routineName: string;
  set: Omit<RoutineSetTemplate, "type"> & Partial<SplitFields>;
}

interface PlannedSet {
  set: RoutineSetTemplate;
  right: SideLift | null;
}

function plannedSetsOf(
  { exercises, rightSides }: StoredRoutine,
  exerciseId: Uuid,
): PlannedSet[] {
  const rightSideOf = createRightSideReader(rightSides);
  return exercises
    .filter((e) => e.exerciseId === exerciseId)
    .flatMap((e) => e.sets)
    .map((set) => {
      const right = rightSideOf(exerciseId, set);
      // A drop is always even.
      return { set, right: set.type === "drop" ? null : right };
    });
}

const weightsOf = ({ set, right }: PlannedSet): Weights => ({
  weightG: set.weightG,
  otherWeightG: right?.weightG ?? null,
});

/**
 * Tells whether a set's number still means the same set, since a planned set
 * has no ID. Help and added read the same, so changing one keeps the key.
 */
const planKey = (sets: readonly PlannedSet[]): string => {
  const size = (g: number | null | undefined) =>
    g == null ? null : Math.abs(g);
  return JSON.stringify(
    sets.map(({ set, right }) => [
      set.type,
      size(set.weightG),
      set.reps,
      set.durationS,
      set.distanceM,
      right && [size(right.weightG), right.reps],
    ]),
  );
};

/** The sets with added weight that `ownerId`'s routines plan for an exercise, in the routines' order. */
export async function readPlannedAddedWeight(
  db: SqlDatabase,
  { ownerId, exerciseId }: HelpTarget,
): Promise<PlannedAddedWeight[]> {
  const rows = await db.all(
    `${selectSql(routineCodec)} INDEXED BY routines_owner WHERE owner_id = ?`,
    [ownerId],
  );
  return rows
    .map(routineCodec.decode)
    .sort(compareByPosition)
    .flatMap((routine) => {
      const sets = plannedSetsOf(routine, exerciseId);
      const plan = planKey(sets);
      return sets.flatMap((planned, i) => {
        const before = weightsOf(planned);
        const help = flipAdded(before);
        if (Object.keys(help).length === 0) return [];
        const { set, right } = planned;
        return [
          {
            routineId: routine.id,
            routineName: routine.name,
            setNumber: i + 1,
            plan,
            before,
            after: { ...before, ...help },
            set: right ? { ...set, ...plannedSplit(set, right) } : set,
          },
        ];
      });
    });
}

/**
 * Turns the added weight of planned sets into help, as normal routine edits.
 * Leaves out the sets of a routine that's gone, or that plans the exercise
 * differently since `changes` was read. Returns what it changed.
 */
export async function changePlannedToHelp(
  tx: SyncStoreTx,
  writer: LocalWriter,
  { ownerId, exerciseId }: HelpTarget,
  changes: readonly PlannedHelpChange[],
): Promise<PlannedHelpChange[]> {
  const done: PlannedHelpChange[] = [];
  for (const routineId of new Set(changes.map((c) => c.routineId))) {
    const routine = await tx.getRoutine(routineId);
    if (!routine || routine.ownerId !== ownerId) continue;
    const sets = plannedSetsOf(routine, exerciseId);
    const plan = planKey(sets);
    const bySet = new Map<RoutineSetTemplate, RoutineSetTemplate>();
    let { rightSides } = routine;
    for (const change of changes) {
      const { setNumber, before, after } = change;
      if (change.routineId !== routineId || change.plan !== plan) continue;
      const planned = sets[setNumber - 1];
      if (!planned || bySet.has(planned.set)) continue;
      const { set, right } = planned;
      const now = weightsOf(planned);
      if (
        now.weightG !== before.weightG ||
        now.otherWeightG !== before.otherWeightG
      )
        continue;
      bySet.set(set, { ...set, weightG: after.weightG });
      rightSides = rightSides.flatMap((item) => {
        if (
          item.exerciseId !== exerciseId ||
          item.setNumber !== setNumber ||
          item.reps !== set.reps
        )
          return [item];
        if (right && item.weightG === before.weightG)
          return [
            {
              ...item,
              weightG: after.weightG,
              rightWeightG: after.otherWeightG,
            },
          ];
        // An older app left this one behind. The new weight would make it count again.
        return item.weightG === after.weightG ? [] : [item];
      });
      done.push(change);
    }
    if (bySet.size === 0) continue;
    // Not `updateRoutine`, which refuses a set type from a newer app.
    if ([...bySet].some(([before, after]) => before.weightG !== after.weightG))
      await writer.patchRoutine(tx, routineId, {
        exercises: routine.exercises.map((e) => ({
          ...e,
          sets: e.sets.map((set) => bySet.get(set) ?? set),
        })),
      });
    // On its own, since an older server rejects an op with this field.
    if (JSON.stringify(rightSides) !== JSON.stringify(routine.rightSides))
      await writer.patchRoutine(tx, routineId, { rightSides });
  }
  return done;
}

/** Undoes `changePlannedToHelp`, by the same rule. */
export const undoPlannedToHelp = (
  tx: SyncStoreTx,
  writer: LocalWriter,
  target: HelpTarget,
  changes: readonly PlannedHelpChange[],
): Promise<PlannedHelpChange[]> =>
  changePlannedToHelp(
    tx,
    writer,
    target,
    changes.map((c) => ({ ...c, before: c.after, after: c.before })),
  );
