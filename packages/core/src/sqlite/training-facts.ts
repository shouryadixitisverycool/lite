import type {
  AchievementFacts,
  Cheer,
  SocialFacts,
  TrainingExercise,
  TrainingWorkout,
} from "../achievements/index.ts";
import { getLibraryExercise } from "../library/catalog.ts";
import { epley1RM } from "../one-rep-max.ts";
import type { PullOwner, Timestamp, Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "./driver.ts";
import {
  type CustomExerciseInfo,
  readAllOwners,
  readCustomExerciseInfo,
} from "./friends-internal.ts";
import {
  BEST_LIFT_KEY_SQL,
  betterSideSql,
  type DefaultSidesOf,
  groupVolumeG,
  readDefaultSides,
  SET_GROUP_SQL,
  VOLUME_COLUMNS_SQL,
} from "./volume.ts";

// Shared reads behind achievements, recaps and boosts. Not exported from the
// package.

/** Outside every timestamp `Date` can hold, so a range can mean "all of it". */
const MIN_MS = -8.64e15;
const MAX_MS = 8.64e15 + 1;

const FINISHED_IN_RANGE = `w.owner_id = ?
  AND w.finished_at IS NOT NULL
  AND w.started_at_ms >= ?
  AND w.started_at_ms < ?`;

/** For a query over `workouts w`: the same workouts `readTrainingWorkouts` keeps. */
export const HAS_COMPLETED_SET_SQL = `EXISTS (
  SELECT 1
  FROM exercise_entries e INDEXED BY exercise_entries_workout
  JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
  WHERE e.workout_id = w.id
    AND +e.owner_id = w.owner_id
    AND +s.owner_id = w.owner_id
    AND +s.workout_id = w.id
    AND s.completed_at IS NOT NULL
)`;

const SPANS_SQL = `
SELECT w.started_at_ms, w.finished_at
FROM workouts w INDEXED BY workouts_owner_finished
WHERE ${FINISHED_IN_RANGE}
  AND ${HAS_COMPLETED_SET_SQL}`;

const IS_WORKING = "s.type != 'warmup'";
// SQL splits the key again, because the whole of it can pass 2^53.
const BEST_SET_KEY = `MAX(CASE WHEN ${IS_WORKING} THEN ${BEST_LIFT_KEY_SQL} END)`;
const HEAVIEST_G = `MAX(CASE WHEN ${IS_WORKING} THEN ${betterSideSql(
  (weightG, reps) => `CASE WHEN ${reps} > 0 THEN ${weightG} END`,
)} END)`;
const MOST_REPS = `MAX(CASE WHEN ${IS_WORKING} THEN ${betterSideSql(
  (weightG, reps) => `CASE WHEN IFNULL(${weightG}, 0) >= 0 THEN ${reps} END`,
)} END)`;

// One row per workout with its exercises as JSON. Correlated subqueries walk
// the indexes in order, where GROUP BY would sort every set by UUID first.
const workoutsSql = (sharedOnly: boolean) => `
SELECT w.id, w.started_at, w.started_at_ms, w.finished_at, (
  SELECT json_group_array(json_array(e.exercise_id, json((
    SELECT json_array(
      entry_totals.sets, entry_totals.working_sets, entry_totals.default_sides_volume_g, entry_totals.override_volume_g,
      entry_totals.record_sets, entry_totals.distance_m, entry_totals.best_key / 10000000, entry_totals.best_key % 10000000,
      entry_totals.heaviest_g, entry_totals.most_reps
    )
    FROM (
      SELECT
        COUNT(DISTINCT ${SET_GROUP_SQL}) AS sets,
        SUM(${IS_WORKING}) AS working_sets,
        ${VOLUME_COLUMNS_SQL},
        SUM(s.pr_kinds_json != '[]') AS record_sets,
        SUM(CASE WHEN s.distance_m > 0 THEN s.distance_m ELSE 0 END) AS distance_m,
        ${BEST_SET_KEY} AS best_key,
        ${HEAVIEST_G} AS heaviest_g,
        ${MOST_REPS} AS most_reps
      FROM sets s INDEXED BY sets_entry
      WHERE s.entry_id = e.id
        AND +s.owner_id = w.owner_id
        AND +s.workout_id = w.id
        AND s.completed_at IS NOT NULL
    ) entry_totals
  ))))
  FROM exercise_entries e INDEXED BY exercise_entries_workout
  WHERE e.workout_id = w.id
    AND +e.owner_id = w.owner_id
) AS exercises_json
FROM workouts w INDEXED BY workouts_owner_finished
WHERE ${FINISHED_IN_RANGE}${sharedOnly ? "\n  AND w.private = 0" : ""}
ORDER BY w.started_at_ms, w.id`;

type EntryJson = [
  exerciseId: Uuid,
  totals: [
    sets: number,
    workingSets: number | null,
    defaultSidesVolumeG: number,
    overrideVolumeG: number,
    recordSets: number | null,
    distanceM: number | null,
    bestScaledOneRm: number | null,
    bestWeightG: number | null,
    heaviestG: number | null,
    mostReps: number | null,
  ],
];

// A reaction counts while its workout is finished and, if it's to a set, that
// set is still done (data-model.md, "reaction"). `side` picks the index and the owner column.
function cheersSql(side: "received" | "given"): string {
  return `
SELECT r.workout_id, r.owner_id AS from_id, r.updated_at, r.updated_at_ms, w.started_at, w.started_at_ms
FROM reactions r INDEXED BY ${side === "received" ? "reactions_target_active" : "reactions_owner"}
JOIN workouts w ON w.id = r.workout_id
LEFT JOIN sets s ON s.id = r.set_id AND +s.workout_id = r.workout_id
WHERE ${side === "received" ? "r.target_owner_id" : "r.owner_id"} = ?
  AND r.removed = 0
  AND LOWER(r.owner_id) != LOWER(w.owner_id)
  AND ${side === "received" ? "+w.owner_id = ?" : "+w.owner_id != ?"}
  AND w.finished_at IS NOT NULL
  AND (r.set_id IS NULL OR s.completed_at IS NOT NULL)
ORDER BY r.updated_at_ms, r.id`;
}
const CHEERS_RECEIVED_SQL = cheersSql("received");
const CHEERS_GIVEN_SQL = cheersSql("given");

function sumExercises(
  entries: readonly EntryJson[],
  defaultSidesOf: DefaultSidesOf,
): TrainingExercise[] {
  const byId = new Map<Uuid, TrainingExercise & { bestScaled: number }>();
  for (const [exerciseId, totals] of entries) {
    const [sets, working, defaultVolume, overrideVolume, records, ...rest] =
      totals;
    const [distance, scaled, weight, heaviest, mostReps] = rest;
    if (sets === 0) continue;
    let exercise = byId.get(exerciseId);
    if (!exercise) {
      exercise = {
        exerciseId,
        sets: 0,
        workingSets: 0,
        volumeG: 0,
        recordSets: 0,
        distanceM: 0,
        bestSet: null,
        heaviestG: null,
        mostReps: null,
        bestScaled: 0,
      };
      byId.set(exerciseId, exercise);
    }
    // The same exercise can be in a workout twice.
    exercise.sets += sets;
    exercise.workingSets += working ?? 0;
    exercise.volumeG += groupVolumeG(
      {
        default_sides_volume_g: defaultVolume,
        override_volume_g: overrideVolume,
      },
      defaultSidesOf(exerciseId),
    );
    exercise.recordSets += records ?? 0;
    exercise.distanceM += distance ?? 0;
    exercise.heaviestG = maxOrNull(exercise.heaviestG, heaviest);
    exercise.mostReps = maxOrNull(exercise.mostReps, mostReps);
    if (scaled === null || weight === null) continue;
    if (
      scaled > exercise.bestScaled ||
      (scaled === exercise.bestScaled &&
        weight > (exercise.bestSet?.weightG ?? 0))
    ) {
      const factor = scaled / weight;
      exercise.bestScaled = scaled;
      exercise.bestSet = {
        weightG: weight,
        reps: factor === 30 ? 1 : factor - 30,
      };
    }
  }
  return Array.from(
    byId.values(),
    ({ bestScaled: _, ...exercise }) => exercise,
  );
}

function maxOrNull(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return a ?? b;
  return Math.max(a, b);
}

/**
 * Finished workouts that started in `[startMs, endMs)`, oldest first. Leaves
 * out workouts with no completed set: an empty workout earns nothing and
 * isn't training. Also leaves out any whose `startedAt` doesn't parse, and with
 * `sharedOnly` the private ones, which only your own phone has.
 */
export async function readTrainingWorkouts(
  db: SqlDatabase,
  ownerId: Uuid,
  range: { startMs: number; endMs: number; sharedOnly?: boolean } = {
    startMs: MIN_MS,
    endMs: MAX_MS,
  },
): Promise<TrainingWorkout[]> {
  const rows = await db.all(workoutsSql(range.sharedOnly ?? false), [
    ownerId,
    range.startMs,
    range.endMs,
  ]);
  const entriesByRow = rows.map(
    (row) => JSON.parse(String(row.exercises_json)) as EntryJson[],
  );
  const defaultSidesOf = await readDefaultSides(
    db,
    entriesByRow.flatMap((entries) => entries.map(([id]) => id)),
  );
  const workouts: TrainingWorkout[] = [];
  for (const [i, row] of rows.entries()) {
    const exercises = sumExercises(entriesByRow[i] ?? [], defaultSidesOf);
    if (exercises.length === 0) continue;
    const finishedAtMs = Date.parse(String(row.finished_at));
    workouts.push({
      id: String(row.id),
      startedAt: String(row.started_at),
      startedAtMs: Number(row.started_at_ms),
      finishedAtMs: Number.isFinite(finishedAtMs) ? finishedAtMs : null,
      exercises,
    });
  }
  return workouts;
}

/** Reactions on `ownerId`'s own workouts, oldest first. Only complete for the signed-in user. */
export async function readCheersReceived(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<Cheer[]> {
  return decodeCheers(await db.all(CHEERS_RECEIVED_SQL, [ownerId, ownerId]));
}

/** What only the signed-in user's own phone knows. */
export async function readSocialFacts(
  db: SqlDatabase,
  ownerId: Uuid,
  friends: readonly PullOwner[],
): Promise<SocialFacts> {
  const cheersReceived = await readCheersReceived(db, ownerId);
  const cheersGiven = decodeCheers(
    await db.all(CHEERS_GIVEN_SQL, [ownerId, ownerId]),
  );
  const friendSpans: SocialFacts["friendSpans"][number][] = [];
  for (const friend of friends) {
    for (const row of await db.all(SPANS_SQL, [
      friend.userId,
      MIN_MS,
      MAX_MS,
    ])) {
      friendSpans.push({
        startedAtMs: Number(row.started_at_ms),
        finishedAtMs: Date.parse(String(row.finished_at)),
      });
    }
  }
  friendSpans.sort((a, b) => a.startedAtMs - b.startedAtMs);
  return { cheersReceived, cheersGiven, friendSpans };
}

function decodeCheers(rows: readonly Record<string, unknown>[]): Cheer[] {
  const cheers = rows.map((row): Cheer => {
    // A reaction made offline has no server time yet. The workout's start
    // stands in until the push is confirmed.
    const at = row.updated_at_ms === null ? row.started_at : row.updated_at;
    const atMs = row.updated_at_ms ?? row.started_at_ms;
    return {
      workoutId: String(row.workout_id),
      fromId: String(row.from_id),
      at: String(at) as Timestamp,
      atMs: atMs === null ? 0 : Number(atMs),
    };
  });
  return cheers.sort((a, b) => a.atMs - b.atMs);
}

/** Anyone who isn't a friend is you: `owners` is empty until the first pull. */
export async function readOwner(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<{
  isSelf: boolean;
  friends: PullOwner[];
  ownerNames: Record<Uuid, string>;
}> {
  const { friends, ownerNames } = await readAllOwners(db);
  return {
    isSelf: !friends.some((f) => f.userId === ownerId),
    friends,
    ownerNames,
  };
}

/** False until the whole history is here, when a "first" or a "best" may not be one. */
export async function readFirstSyncDone(db: SqlDatabase): Promise<boolean> {
  const row = await db.get<{ first_sync_done: number }>(
    "SELECT first_sync_done FROM sync_meta WHERE id = 1",
  );
  return Number(row?.first_sync_done ?? 0) === 1;
}

/** Custom exercise names and muscles for everything in `workouts`. */
export function readExerciseInfo(
  db: SqlDatabase,
  workouts: readonly TrainingWorkout[],
): Promise<CustomExerciseInfo> {
  const ids = new Set<Uuid>();
  for (const workout of workouts) {
    for (const { exerciseId } of workout.exercises) {
      if (getLibraryExercise(exerciseId) === null) ids.add(exerciseId);
    }
  }
  return readCustomExerciseInfo(db, ids);
}

export function primaryMusclesFrom(
  info: CustomExerciseInfo,
): (exerciseId: Uuid) => readonly string[] {
  return (exerciseId) =>
    getLibraryExercise(exerciseId)?.primaryMuscles ??
    info.primaryMuscles.get(exerciseId) ??
    [];
}

export function oneRmG(set: { weightG: number; reps: number }): number {
  return Math.round(epley1RM(set.weightG, set.reps));
}

export async function readAchievementFacts(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<AchievementFacts> {
  const { isSelf, friends } = await readOwner(db, ownerId);
  const workouts = await readTrainingWorkouts(db, ownerId);
  const info = await readExerciseInfo(db, workouts);
  return {
    workouts,
    primaryMuscles: primaryMusclesFrom(info),
    social: isSelf ? await readSocialFacts(db, ownerId, friends) : null,
  };
}
