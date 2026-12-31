import {
  resolveDefaultSides,
  resolveEffectiveSides,
} from "../library/sides.ts";
import type { DoneAs, Sides, Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import { readExerciseSetting } from "../sqlite/exercise-settings.ts";
import { readLastEntrySides, readLastSetWasSplit } from "../sqlite/volume.ts";
import type { LocalWriter, SyncStoreTx } from "../sync/store.ts";
import { plannedSplit } from "./planned-sides.ts";
import { recomputeExercisePrsFromWorkout } from "./pr-detection.ts";
import { createPrLoaders, recountAfterUnsplit } from "./recount.ts";
import { canHaveSides, hasVolume } from "./set-actions.ts";
import {
  chooseSides,
  isAnySideLogged,
  type SideChoice,
  type SideLift,
  type SplitFields,
} from "./split-sets.ts";
import { updateExerciseEntryMeta } from "./workout-edits.ts";

// How you do an exercise ("exerciseSetting" in docs/sync/data-model.md). It only
// decides how new sets and entries start. What was logged is on the rows
// themselves, so friends, the server and older apps never need the setting.

const COUNTS: Readonly<Record<DoneAs, Sides>> = {
  once: 1,
  each: 2,
  leftRight: 2,
  left: 1,
  right: 1,
};
const LAYOUTS: Readonly<Record<DoneAs, SideChoice>> = {
  once: "even",
  each: "even",
  leftRight: "both",
  left: "leftOnly",
  right: "rightOnly",
};

/** How many times an even set counts toward volume when the exercise is done this way. */
export function sidesOfDoneAs(doneAs: DoneAs): Sides {
  return COUNTS[doneAs];
}

export interface StartingSides {
  /** The user chose this on the exercise. Otherwise it's what they did last. */
  saved: boolean;
  /** The new entry's `sides`. Null leaves it on the exercise's default. */
  sides: Sides | null;
  /** How its sets start, drops aside. */
  layout: SideChoice;
}

/**
 * How a new entry of an exercise starts. Call it inside the transaction that
 * creates the entry, before creating it. `db` is the connection behind `tx`.
 */
export async function readStartingSides(
  tx: SyncStoreTx,
  db: SqlDatabase,
  query: { ownerId: Uuid; exerciseId: Uuid },
): Promise<StartingSides> {
  const splittable = await canHaveSides(tx, query.exerciseId);
  const doneAs = await readExerciseSetting(db, query);
  if (doneAs === null) {
    const split = splittable && (await readLastSetWasSplit(db, query));
    return {
      saved: false,
      sides: await readLastEntrySides(db, query),
      layout: split ? "both" : "even",
    };
  }
  return {
    saved: true,
    sides: await overrideFor(tx, query.exerciseId, sidesOfDoneAs(doneAs)),
    layout: splittable ? LAYOUTS[doneAs] : "even",
  };
}

/** `sides` as an entry stores it: null when it's the exercise's default anyway. */
async function overrideFor(
  tx: SyncStoreTx,
  exerciseId: Uuid,
  sides: Sides,
): Promise<Sides | null> {
  const custom = await tx.getCustomExercise(exerciseId);
  const byDefault = resolveDefaultSides(exerciseId, custom ? [custom] : []);
  return sides === byDefault ? null : sides;
}

/** The side fields of an open set laid out this way, with the same numbers for both sides. */
export function startOn(
  layout: SideChoice,
  lift: SideLift,
): Partial<SplitFields> {
  if (layout === "even") return {};
  return layout === "both" ? plannedSplit(lift, lift) : { side: layout };
}

export interface SetExerciseDoneAsOptions {
  ownerId: Uuid;
  exerciseId: Uuid;
  doneAs: DoneAs;
}

export interface SetExerciseDoneAsResult {
  /**
   * True when even sets still to do in the running workout count the old way,
   * because one is already logged and `sides` is for the whole entry. Split and
   * one-sided sets count what's logged on each side, so only an open drop
   * sets it when the exercise becomes one of those.
   */
  keptCount: boolean;
}

/**
 * Saves how the user does an exercise, and changes the sets they haven't logged
 * yet in a running workout to match. A set with anything logged stays as it is,
 * and so do finished workouts.
 */
export async function setExerciseDoneAs(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: SetExerciseDoneAsOptions,
): Promise<SetExerciseDoneAsResult> {
  const { ownerId, exerciseId, doneAs } = options;
  if ((await readExerciseSetting(db, { ownerId, exerciseId })) !== doneAs)
    await writer.setExerciseSetting(tx, exerciseId, doneAs);

  const count = sidesOfDoneAs(doneAs);
  const sides = await overrideFor(tx, exerciseId, count);
  const custom = await tx.getCustomExercise(exerciseId);
  const layout = (await canHaveSides(tx, exerciseId))
    ? LAYOUTS[doneAs]
    : "even";
  const counts = await hasVolume(tx, exerciseId);
  const running = await db.all<{ id: string }>(
    `SELECT e.id
     FROM workouts w INDEXED BY workouts_owner_in_progress
     JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
     WHERE w.owner_id = ? AND w.finished_at IS NULL AND e.exercise_id = ?`,
    [ownerId, exerciseId],
  );

  let keptCount = false;
  for (const { id } of running) {
    const entry = await tx.getEntry(id);
    if (!entry) continue;
    const sets = await tx.listSetsByEntry(id);
    if (sets.some(isAnySideLogged)) {
      const before = resolveEffectiveSides(entry, custom ? [custom] : []);
      const evenToDo =
        layout === "even" ||
        sets.some((set) => set.type === "drop" && !isAnySideLogged(set));
      keptCount ||= counts && evenToDo && before !== count;
    } else {
      await updateExerciseEntryMeta(tx, writer, {
        ownerId,
        entryId: id,
        sides,
        db,
      });
    }

    let changed = false;
    for (const set of sets) {
      if (set.type === "drop" || isAnySideLogged(set)) continue;
      const patch = chooseSides(set, layout);
      if (Object.keys(patch).length === 0) continue;
      await writer.patchSet(tx, set.id, patch);
      changed = true;
    }
    if (!changed) continue;
    // An open split set changes how the logged ones compare for records.
    if (layout === "even") await recountAfterUnsplit(tx, writer, db, entry);
    else
      await recomputeExercisePrsFromWorkout(tx, writer, {
        ownerId,
        workoutId: entry.workoutId,
        exerciseId,
        ...createPrLoaders(db),
      });
  }
  return { keptCount };
}
