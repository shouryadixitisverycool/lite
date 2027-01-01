import { type ExerciseItem, resolveExercise } from "../library/catalog.ts";
import { TRAINING_NOW_WINDOW_MS } from "../protocol/constants.ts";
import type { Uuid } from "../protocol/types.ts";
import { selectFriendActivity } from "../sync/activity.ts";
import type { StoredCustomExercise, StoredWorkoutSet } from "../sync/store.ts";
import { lastLoggedAt } from "../workout/split-sets.ts";
import type { SqlDatabase } from "./driver.ts";
import {
  LOOKUP_CHUNK_SIZE,
  loadLiveWorkoutDetails,
  readAllOwners,
  readServerClockOffsetMs,
} from "./friends-internal.ts";
import { customExerciseCodec, selectSql } from "./rows.ts";
import { LAST_LOGGED_MS_SQL } from "./volume.ts";

const DAY_MS = 86_400_000;
const DEFAULT_WORK_DAYS = 9;

/** The completed sets of one exercise in one workout. */
export interface FriendWork {
  primaryMuscles: readonly string[];
  secondaryMuscles: readonly string[];
  /** Warm-ups don't count. */
  sets: number;
  /** Since the last of them. */
  ageMs: number;
}

/** What a friend who is training did last. */
export interface FriendLift {
  workoutId: Uuid;
  exercise: ExerciseItem;
  /** Their latest completed set of any type. */
  set: StoredWorkoutSet;
  /** Since that set. */
  ageMs: number;
}

export interface FriendBody {
  /** Work of the last days, for showing which muscles it was. */
  work: FriendWork[];
  /** Null unless the friend is training now and has completed a set. */
  lift: FriendLift | null;
}

export interface FriendBodies {
  /** Everyone, also when only one friend's body was asked for. */
  friendIds: Uuid[];
  bodies: Record<Uuid, FriendBody>;
}

export interface FriendBodiesOptions {
  /** Device clock. The store adds `serverClockOffsetMs`. */
  nowMs: number;
  /** Reads one friend only. */
  friendId?: Uuid | undefined;
  /** How far back `work` goes. Defaults to 9 days. */
  days?: number | undefined;
  /** Training-now window. Defaults to 3 hours. */
  windowMs?: number | undefined;
}

interface WorkRow {
  workout_id: string;
  finished_at: string | null;
  exercise_id: string;
  at: number;
  sets: number;
  [column: string]: unknown;
}

/** The custom exercises among these, in full. */
export async function readCustoms(
  db: SqlDatabase,
  exerciseIds: Iterable<Uuid>,
): Promise<Map<Uuid, StoredCustomExercise>> {
  const ids = [...new Set(exerciseIds)].filter((id) => !resolveExercise(id));
  const out = new Map<Uuid, StoredCustomExercise>();
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + LOOKUP_CHUNK_SIZE);
    const rows = await db.all(
      `${selectSql(customExerciseCodec)} WHERE id IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    for (const row of rows) {
      const custom = customExerciseCodec.decode(row);
      out.set(custom.id, custom);
    }
  }
  return out;
}

/**
 * Which muscles each friend worked lately and what they're lifting now, for
 * drawing them. Follows the friends screen: an unfinished workout counts only
 * while its owner is training now, and a private one never does.
 */
export async function readFriendBodies(
  db: SqlDatabase,
  options: FriendBodiesOptions,
): Promise<FriendBodies> {
  const { nowMs, friendId } = options;
  const windowMs = options.windowMs ?? TRAINING_NOW_WINDOW_MS;
  const offsetMs = await readServerClockOffsetMs(db);
  const serverNowMs = nowMs + offsetMs;
  const sinceMs = serverNowMs - (options.days ?? DEFAULT_WORK_DAYS) * DAY_MS;
  const age = (atMs: number) => Math.max(0, serverNowMs - atMs);
  const friendIds = (await readAllOwners(db)).friends.map((f) => f.userId);

  const reads = [];
  for (const id of friendIds) {
    if (friendId !== undefined && id !== friendId) continue;
    const live = await loadLiveWorkoutDetails(
      db,
      id,
      nowMs,
      offsetMs,
      windowMs,
    );
    const shown = live && !live.workout.private ? live : null;
    const activity = shown
      ? selectFriendActivity([shown], nowMs, offsetMs, windowMs)
      : null;
    const exerciseId =
      activity?.kind === "training_now" ? activity.currentExerciseId : null;
    const rows = await db.all<WorkRow>(
      `SELECT w.id AS workout_id, w.finished_at, e.exercise_id,
              MAX(${LAST_LOGGED_MS_SQL}) AS at,
              COUNT(*) AS sets
       FROM workouts w INDEXED BY workouts_owner_started
       JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
       JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
       WHERE w.owner_id = ? AND w.started_at_ms >= ? AND w.private = 0
         AND s.completed_at IS NOT NULL AND s.type != 'warmup'
       GROUP BY w.id, e.exercise_id`,
      [id, sinceMs],
    );
    const work = rows.filter(
      (r) => r.finished_at !== null || r.workout_id === shown?.workout.id,
    );
    reads.push({ id, live: shown, exerciseId, work });
  }

  const customs = await readCustoms(
    db,
    reads.flatMap((r) => [
      ...r.work.map((w) => w.exercise_id),
      ...(r.exerciseId === null ? [] : [r.exerciseId]),
    ]),
  );
  const bodies: Record<Uuid, FriendBody> = {};
  for (const { id, live, exerciseId, work } of reads) {
    bodies[id] = {
      work: work.flatMap((row) => {
        const exercise = resolveExercise(row.exercise_id, customs);
        if (!exercise) return [];
        const { primaryMuscles, secondaryMuscles } = exercise;
        return {
          primaryMuscles,
          secondaryMuscles,
          sets: Number(row.sets),
          ageMs: age(Number(row.at)),
        };
      }),
      lift: null,
    };
    const exercise =
      exerciseId === null ? null : resolveExercise(exerciseId, customs);
    if (!live || !exercise) continue;
    // The same pick as `selectFriendActivity`: the latest completed set.
    const entries = new Set(
      live.entries.filter((e) => e.exerciseId === exerciseId).map((e) => e.id),
    );
    let set: StoredWorkoutSet | null = null;
    let atMs = Number.NEGATIVE_INFINITY;
    for (const s of live.sets) {
      const loggedAt = lastLoggedAt(s);
      if (loggedAt === null || !entries.has(s.entryId)) continue;
      const ms = Date.parse(loggedAt);
      if (set && !(ms > atMs || (ms === atMs && s.id > set.id))) continue;
      set = s;
      atMs = ms;
    }
    if (set)
      bodies[id].lift = {
        workoutId: live.workout.id,
        exercise,
        set,
        ageMs: age(atMs),
      };
  }
  return { friendIds, bodies };
}
