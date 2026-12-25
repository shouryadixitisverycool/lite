// Help used to be typed as a plain weight, so old sets on an assisted exercise may say added weight.
// Only the person knows which ones were help, so these change just the sets they pick.
import type { Timestamp, Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import { selectSql, setCodec } from "../sqlite/rows.ts";
import type {
  LocalWriter,
  StoredWorkoutSet,
  SyncStoreTx,
} from "../sync/store.ts";
import { recomputeExercisePrs } from "./pr-detection.ts";
import { createPrLoaders } from "./recount.ts";

/** The most help a set can hold. */
const MAX_HELP_G = 500_000;

/** An added weight that could be help typed as a plain number. */
export const canBeHelp = (weightG: number | null): weightG is number =>
  weightG !== null && weightG > 0 && weightG <= MAX_HELP_G;

type Weights = Pick<StoredWorkoutSet, "weightG" | "otherWeightG">;

/** What changes when `set`'s added weight was help. A side with none, or not logged, stays as it is. */
export function asHelp(
  set: Weights & Pick<StoredWorkoutSet, "completedAt" | "otherCompletedAt">,
): Partial<Weights> {
  return {
    ...(set.completedAt !== null && canBeHelp(set.weightG)
      ? { weightG: -set.weightG }
      : {}),
    ...(set.otherCompletedAt !== null && canBeHelp(set.otherWeightG)
      ? { otherWeightG: -set.otherWeightG }
      : {}),
  };
}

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
