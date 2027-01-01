import { getLibraryExercise } from "../library/catalog.ts";
import { defaultSidesFrom, setVolumeG } from "../library/sides.ts";
import { normalizeSides } from "../protocol/sides.ts";
import type { PullOwner, Sides, Uuid } from "../protocol/types.ts";
import {
  type FriendWorkoutWithDetails,
  isTrainingNow,
  selectFriendActivity,
} from "../sync/activity.ts";
import type {
  StoredExerciseEntry,
  StoredReaction,
  StoredWorkout,
  StoredWorkoutSet,
} from "../sync/store.ts";
import { countLoggedByEntry, countLoggedSets } from "../workout/drops.ts";
import { betterLift, compareLifts } from "../workout/split-sets.ts";
import type { SqlDatabase } from "./driver.ts";
import type {
  FriendBestSet,
  FriendPrSet,
  FriendWorkoutSummary,
} from "./friends.ts";
import {
  entryCodec,
  reactionCodec,
  selectSql,
  setCodec,
  timestampMs,
  workoutCodec,
} from "./rows.ts";

export const LOOKUP_CHUNK_SIZE = 500;

export interface OwnerRow {
  user_id: string;
  self: number;
  display_name: string;
  friends_since: string | null;
  [column: string]: unknown;
}

export interface CustomExerciseInfo {
  names: Record<Uuid, string>;
  primaryMuscles: Map<Uuid, string[]>;
  sides: Map<Uuid, Sides>;
  kinds: Map<Uuid, string>;
}

/** The `sides` fields every entry shape carries, next to each other. */
export interface EntrySides {
  /** The entry's own override, or null when it uses the exercise's default. */
  sides: Sides | null;
  /** How many times each set counts toward volume: the override, else the default. */
  effectiveSides: Sides;
}

export function entrySides(
  entry: StoredExerciseEntry,
  customInfo: Pick<CustomExerciseInfo, "sides">,
): EntrySides {
  return {
    sides: entry.sides,
    effectiveSides:
      entry.sides ??
      defaultSidesFrom(
        entry.exerciseId,
        customInfo.sides.get(entry.exerciseId),
      ),
  };
}

/**
 * Sum of `weightG * reps * sides` across completed sets with strictly positive
 * weight and reps, as an integer gram-reps total. Sets whose entry isn't in
 * `entries` count once.
 */
export function computeTotalVolumeG(
  entries: readonly StoredExerciseEntry[],
  sets: readonly StoredWorkoutSet[],
  customInfo: Pick<CustomExerciseInfo, "sides">,
): number {
  const sidesByEntry = new Map(
    entries.map((e) => [e.id, entrySides(e, customInfo).effectiveSides]),
  );
  let total = 0;
  for (const set of sets) {
    if (set.completedAt === null) continue;
    total += setVolumeG(set, sidesByEntry.get(set.entryId) ?? 1);
  }
  return total;
}

/**
 * Deduplicates canonical primary muscles across completed entries' exercise IDs,
 * resolving seeded library exercises first and falling back to custom exercises.
 * Ordered by entry frequency descending, tie-breaking by first appearance.
 */
export function computePrimaryMuscles(
  exerciseIds: readonly Uuid[],
  customMusclesById: ReadonlyMap<Uuid, readonly string[]>,
): string[] {
  const counts = new Map<string, number>();
  const firstSeen = new Map<string, number>();
  let order = 0;

  for (const exerciseId of exerciseIds) {
    const library = getLibraryExercise(exerciseId);
    const rawMuscles = library
      ? library.primaryMuscles
      : (customMusclesById.get(exerciseId) ?? []);
    if (rawMuscles.length === 0) continue;

    // Deduplicate within a single entry (case-insensitively, matching canonical
    // lowercase taxonomy names) so duplicate or differently-cased entries in
    // custom JSON cannot double-count one exercise's frequency.
    const seenInEntry = new Set<string>();
    for (const muscle of rawMuscles) {
      const normalized = muscle.trim().toLowerCase();
      if (normalized.length === 0 || seenInEntry.has(normalized)) continue;
      seenInEntry.add(normalized);
      if (!firstSeen.has(normalized)) {
        firstSeen.set(normalized, order++);
      }
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    }
  }

  return Array.from(counts.keys()).sort(
    (a, b) =>
      (counts.get(b) ?? 0) - (counts.get(a) ?? 0) ||
      (firstSeen.get(a) ?? 0) - (firstSeen.get(b) ?? 0),
  );
}

function parsePrimaryMusclesJson(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const muscles: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.trim().length > 0) {
        muscles.push(item.trim());
      }
    }
    return muscles;
  } catch {
    return [];
  }
}

export async function readCustomExerciseInfo(
  db: SqlDatabase,
  exerciseIds: Iterable<Uuid>,
): Promise<CustomExerciseInfo> {
  const uniqueIds = Array.from(new Set(exerciseIds));
  const names: Record<Uuid, string> = {};
  const primaryMuscles = new Map<Uuid, string[]>();
  const sides = new Map<Uuid, Sides>();
  const kinds = new Map<Uuid, string>();
  for (let i = 0; i < uniqueIds.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + LOOKUP_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await db.all<{
      id: string;
      name: string;
      primary_muscles_json: string;
      sides: number;
      kind: string;
    }>(
      `SELECT id, name, primary_muscles_json, sides, kind FROM custom_exercises WHERE id IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) {
      const id = String(row.id);
      names[id] = String(row.name);
      primaryMuscles.set(id, parsePrimaryMusclesJson(row.primary_muscles_json));
      sides.set(id, normalizeSides(Number(row.sides)) ?? 1);
      kinds.set(id, String(row.kind));
    }
  }
  return { names, primaryMuscles, sides, kinds };
}

export async function readServerClockOffsetMs(
  db: SqlDatabase,
): Promise<number> {
  const meta = await db.get<{ server_clock_offset_ms: number }>(
    "SELECT server_clock_offset_ms FROM sync_meta WHERE id = 1",
  );
  return Number(meta?.server_clock_offset_ms ?? 0);
}

export function decodeOwnerRow(row: OwnerRow): PullOwner {
  return {
    userId: String(row.user_id),
    self: Number(row.self) === 1,
    displayName: String(row.display_name),
    friendsSince: row.friends_since === null ? null : String(row.friends_since),
  };
}

export async function readAllOwners(db: SqlDatabase): Promise<{
  /** Only people in `owners`. `addAuthorNames` adds the rest. */
  ownerNames: Record<Uuid, string>;
  friends: PullOwner[];
  allOwners: PullOwner[];
}> {
  const rows = await db.all<OwnerRow>(
    "SELECT user_id, self, display_name, friends_since FROM owners ORDER BY position",
  );
  const ownerNames: Record<Uuid, string> = {};
  const friends: PullOwner[] = [];
  const allOwners: PullOwner[] = [];
  for (const row of rows) {
    const owner = decodeOwnerRow(row);
    ownerNames[owner.userId] = owner.displayName;
    allOwners.push(owner);
    if (!owner.self) {
      friends.push(owner);
    }
  }
  return { ownerNames, friends, allOwners };
}

/**
 * Adds names to `ownerNames` for authors of reactions and comments who aren't
 * in `owners`. Looks up only the authors given.
 */
export async function addAuthorNames(
  db: SqlDatabase,
  ownerNames: Record<Uuid, string>,
  written: Iterable<{ ownerId: Uuid }>,
): Promise<void> {
  const missing = new Set<Uuid>();
  for (const { ownerId } of written) {
    if (!Object.hasOwn(ownerNames, ownerId)) missing.add(ownerId);
  }
  const ids = Array.from(missing);
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + LOOKUP_CHUNK_SIZE);
    const people = await db.all<{ user_id: string; display_name: string }>(
      `SELECT user_id, display_name FROM people WHERE user_id IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    for (const p of people)
      ownerNames[String(p.user_id)] = String(p.display_name);
  }
}

/** Every reaction that friend summaries and PR sets show. */
export function shownReactions(
  summaries: readonly (FriendWorkoutSummary | null)[],
  prSets: readonly Pick<FriendPrSet, "reactions">[] = [],
): StoredReaction[] {
  return [
    ...prSets.flatMap((p) => p.reactions),
    ...summaries.flatMap((s) =>
      s ? [...s.workoutReactions, ...s.prSets.flatMap((p) => p.reactions)] : [],
    ),
  ];
}

export async function loadWorkoutDetails(
  db: SqlDatabase,
  workout: StoredWorkout,
): Promise<FriendWorkoutWithDetails> {
  const entries = await db.all(
    `${selectSql(entryCodec)} WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  const sets = await db.all(
    `${selectSql(setCodec)} WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  return {
    workout,
    entries: entries.map(entryCodec.decode),
    sets: sets.map(setCodec.decode),
  };
}

export async function loadLiveWorkoutDetails(
  db: SqlDatabase,
  ownerId: Uuid,
  nowMs: number,
  serverClockOffsetMs: number,
  windowMs: number,
): Promise<FriendWorkoutWithDetails | null> {
  // INDEXED BY pins the partial index. Left alone, the planner can pick
  // workouts_owner_started and walk the friend's whole history.
  // The updated_at_ms range is the SQL side of isTrainingNow, so abandoned
  // unfinished workouts are never read. isTrainingNow still has the last word.
  const inProgress = (
    await db.all(
      `${selectSql(workoutCodec)} INDEXED BY workouts_owner_in_progress WHERE owner_id = ? AND finished_at IS NULL AND updated_at_ms > ?`,
      [ownerId, nowMs + serverClockOffsetMs - windowMs],
    )
  ).map(workoutCodec.decode);

  const liveCandidates = inProgress.filter((w) =>
    isTrainingNow(w, nowMs, serverClockOffsetMs, windowMs),
  );
  if (liveCandidates.length === 0) return null;

  const picked = selectFriendActivity(
    liveCandidates.map((workout) => ({ workout, entries: [], sets: [] })),
    nowMs,
    serverClockOffsetMs,
    windowMs,
  );
  if (picked.kind !== "training_now") return null;
  return loadWorkoutDetails(db, picked.workout);
}

/**
 * Selects one friend's latest finished workout using the exact same candidate
 * lookup and `selectFriendActivity` tie-breaking rules across overview and
 * profile screens (every workout tied at the newest `started_at_ms`, plus any
 * whose `started_at` did not parse).
 */
export async function readLatestFinishedWorkout(
  db: SqlDatabase,
  ownerId: Uuid,
  nowMs: number,
  serverClockOffsetMs: number,
  windowMs: number,
): Promise<StoredWorkout | null> {
  // Two lookups rather than one OR, so each seeks (owner_id, started_at_ms)
  // via `workouts_owner_finished` instead of scanning the friend's history.
  const finishedSql = `${selectSql(workoutCodec)} INDEXED BY workouts_owner_finished WHERE owner_id = ? AND finished_at IS NOT NULL`;
  const newest = await db.get<{ started_at_ms: number }>(
    "SELECT started_at_ms FROM workouts INDEXED BY workouts_owner_finished WHERE owner_id = ? AND finished_at IS NOT NULL AND started_at_ms IS NOT NULL ORDER BY started_at_ms DESC LIMIT 1",
    [ownerId],
  );
  const finishedRows = [
    ...(newest
      ? await db.all(`${finishedSql} AND started_at_ms = ?`, [
          ownerId,
          Number(newest.started_at_ms),
        ])
      : []),
    ...(await db.all(`${finishedSql} AND started_at_ms IS NULL`, [ownerId])),
  ];
  if (finishedRows.length === 0) return null;
  const result = selectFriendActivity(
    finishedRows.map((row) => ({
      workout: workoutCodec.decode(row),
      entries: [],
      sets: [],
    })),
    nowMs,
    serverClockOffsetMs,
    windowMs,
  );
  return result.kind === "none" ? null : result.workout;
}

/** Active reactions and the comment count of one workout. */
export interface WorkoutSocial {
  /** Oldest first. Reactions the server hasn't confirmed come last. */
  reactionsBySet: Map<Uuid, StoredReaction[]>;
  /** Reactions to the whole workout, in the same order. */
  workoutReactions: StoredReaction[];
  commentCount: number;
}

export function emptyWorkoutSocial(): WorkoutSocial {
  return { reactionsBySet: new Map(), workoutReactions: [], commentCount: 0 };
}

/** Looks workouts up by `reactions_workout` and `comments_workout`. */
export async function readSocialByWorkout(
  db: SqlDatabase,
  workoutIds: readonly Uuid[],
): Promise<Map<Uuid, WorkoutSocial>> {
  const byWorkout = new Map<Uuid, WorkoutSocial>();
  const of = (workoutId: Uuid) => {
    const social = byWorkout.get(workoutId) ?? emptyWorkoutSocial();
    byWorkout.set(workoutId, social);
    return social;
  };
  for (let i = 0; i < workoutIds.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = workoutIds.slice(i, i + LOOKUP_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const reactions = (
      await db.all(
        `${selectSql(reactionCodec)} WHERE workout_id IN (${placeholders}) AND removed = 0`,
        chunk,
      )
    )
      .map(reactionCodec.decode)
      .sort(compareReactionsOldestFirst);
    for (const reaction of reactions) {
      const { reactionsBySet, workoutReactions } = of(reaction.workoutId);
      if (reaction.setId === null) {
        workoutReactions.push(reaction);
        continue;
      }
      const list = reactionsBySet.get(reaction.setId) ?? [];
      list.push(reaction);
      reactionsBySet.set(reaction.setId, list);
    }
    const counts = await db.all<{ workout_id: string; n: number }>(
      `SELECT workout_id, COUNT(*) AS n FROM comments WHERE workout_id IN (${placeholders}) GROUP BY workout_id`,
      chunk,
    );
    for (const row of counts)
      of(String(row.workout_id)).commentCount = Number(row.n);
  }
  return byWorkout;
}

export async function readActiveReactionsBySet(
  db: SqlDatabase,
  workoutId: Uuid,
): Promise<Map<Uuid, StoredReaction[]>> {
  const social = (await readSocialByWorkout(db, [workoutId])).get(workoutId);
  return social?.reactionsBySet ?? new Map();
}

/** Unsent ones last. */
export function compareReactionsOldestFirst(
  a: StoredReaction,
  b: StoredReaction,
): number {
  const aMs = timestampMs(a.updatedAt);
  const bMs = timestampMs(b.updatedAt);
  if (aMs === null && bMs === null) return a.id.localeCompare(b.id);
  if (aMs === null) return 1;
  if (bMs === null) return -1;
  if (aMs !== bMs) return aMs - bMs;
  return a.id.localeCompare(b.id);
}

function sortPrSets(
  entries: readonly StoredExerciseEntry[],
  completedSets: readonly StoredWorkoutSet[],
): StoredWorkoutSet[] {
  // Set positions restart in every entry, so order by entry first.
  const entryIndex = new Map(entries.map((e, i) => [e.id, i]));
  return completedSets
    .filter((s) => s.prKinds.length > 0)
    .sort(
      (a, b) =>
        (entryIndex.get(a.entryId) ?? entries.length) -
          (entryIndex.get(b.entryId) ?? entries.length) ||
        a.position - b.position ||
        a.id.localeCompare(b.id),
    );
}

export async function readPrSetsForDetails(
  db: SqlDatabase,
  details: FriendWorkoutWithDetails,
): Promise<FriendPrSet[]> {
  const { workout, entries, sets } = details;
  const exerciseByEntry = new Map(entries.map((e) => [e.id, e.exerciseId]));
  const completed = sets.filter((s) => s.completedAt !== null);
  const prSets = sortPrSets(entries, completed);
  if (prSets.length === 0) return [];

  const reactionsBySet = await readActiveReactionsBySet(db, workout.id);

  return prSets.map((set) => ({
    set,
    exerciseId: exerciseByEntry.get(set.entryId) ?? null,
    reactions: reactionsBySet.get(set.id) ?? [],
  }));
}

/**
 * A record comes before any other set, and a warm-up never counts. Then the
 * better lift wins, by estimated max, and the longer or farther set without one.
 */
function pickBestSet(
  exerciseByEntry: ReadonlyMap<Uuid, Uuid>,
  completed: readonly StoredWorkoutSet[],
): FriendBestSet | null {
  let best: FriendBestSet | null = null;
  for (const set of completed) {
    const exerciseId = exerciseByEntry.get(set.entryId);
    if (exerciseId === undefined || set.type === "warmup") continue;
    if (!best || compareSets(set, best.set) < 0) best = { set, exerciseId };
  }
  return best;
}

const rankOf = (s: StoredWorkoutSet) => (s.prKinds.length > 0 ? 0 : 1);

const compareSets = (a: StoredWorkoutSet, b: StoredWorkoutSet): number =>
  rankOf(a) - rankOf(b) ||
  compareLifts(betterLift(a), betterLift(b)) ||
  (b.durationS ?? 0) - (a.durationS ?? 0) ||
  (b.distanceM ?? 0) - (a.distanceM ?? 0);

export function buildSummaryFromParts(
  details: FriendWorkoutWithDetails,
  social: WorkoutSocial,
  customInfo: Pick<CustomExerciseInfo, "primaryMuscles" | "sides">,
): FriendWorkoutSummary {
  const { workout, entries, sets } = details;
  const exerciseByEntry = new Map(entries.map((e) => [e.id, e.exerciseId]));
  const completed = sets.filter((s) => s.completedAt !== null);
  const completedCountByEntry = countLoggedByEntry(sets);

  const exercises = entries
    .map((e) => ({
      entryId: e.id,
      exerciseId: e.exerciseId,
      ...entrySides(e, customInfo),
      completedSetCount: completedCountByEntry.get(e.id) ?? 0,
    }))
    .filter((e) => e.completedSetCount > 0);

  const prSets = sortPrSets(entries, completed);
  const startedMs = Date.parse(workout.startedAt);
  const finishedMs =
    workout.finishedAt === null ? Number.NaN : Date.parse(workout.finishedAt);
  const durationMs = finishedMs - startedMs;

  const completedIds = new Set(completed.map((s) => s.id));
  let reactionCount = social.workoutReactions.length;
  for (const [setId, list] of social.reactionsBySet) {
    if (completedIds.has(setId)) reactionCount += list.length;
  }

  return {
    workout,
    bestSet: pickBestSet(exerciseByEntry, completed),
    reactionCount,
    workoutReactions: social.workoutReactions,
    commentCount: social.commentCount,
    durationMs: Number.isNaN(durationMs) ? null : durationMs,
    exerciseIds: entries.map((e) => e.exerciseId),
    exercises,
    completedSetCount: countLoggedSets(sets),
    totalVolumeG: computeTotalVolumeG(entries, completed, customInfo),
    primaryMuscles: computePrimaryMuscles(
      exercises.map((e) => e.exerciseId),
      customInfo.primaryMuscles,
    ),
    prSets: prSets.map((set) => ({
      set,
      exerciseId: exerciseByEntry.get(set.entryId) ?? null,
      reactions: social.reactionsBySet.get(set.id) ?? [],
    })),
  };
}

/**
 * Batch-builds `FriendWorkoutSummary` values for a list of workouts using
 * chunked `IN (...)` indexed lookups on `exercise_entries_workout`,
 * `sets_workout`, `reactions_workout`, `comments_workout`, and
 * `custom_exercises` PK.
 */
export async function summarizeWorkoutsBatch(
  db: SqlDatabase,
  workouts: readonly StoredWorkout[],
): Promise<{
  summaries: FriendWorkoutSummary[];
  customExerciseNames: Record<Uuid, string>;
}> {
  if (workouts.length === 0) {
    return { summaries: [], customExerciseNames: {} };
  }

  const workoutIds = workouts.map((w) => w.id);
  const entriesByWorkout = new Map<Uuid, StoredExerciseEntry[]>();
  const setsByWorkout = new Map<Uuid, StoredWorkoutSet[]>();

  for (let i = 0; i < workoutIds.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = workoutIds.slice(i, i + LOOKUP_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");

    const entryRows = await db.all(
      `${selectSql(entryCodec)} WHERE workout_id IN (${placeholders})`,
      chunk,
    );
    for (const row of entryRows) {
      const entry = entryCodec.decode(row);
      const list = entriesByWorkout.get(entry.workoutId) ?? [];
      list.push(entry);
      entriesByWorkout.set(entry.workoutId, list);
    }

    const setRows = await db.all(
      `${selectSql(setCodec)} WHERE workout_id IN (${placeholders})`,
      chunk,
    );
    for (const row of setRows) {
      const set = setCodec.decode(row);
      const list = setsByWorkout.get(set.workoutId) ?? [];
      list.push(set);
      setsByWorkout.set(set.workoutId, list);
    }
  }

  const referencedExerciseIds = new Set<Uuid>();
  const detailsList: FriendWorkoutWithDetails[] = [];

  for (const workout of workouts) {
    const entries = (entriesByWorkout.get(workout.id) ?? []).sort(
      (a, b) => a.position - b.position || a.id.localeCompare(b.id),
    );
    const sets = (setsByWorkout.get(workout.id) ?? []).sort(
      (a, b) => a.position - b.position || a.id.localeCompare(b.id),
    );
    const entryExercise = new Map(entries.map((e) => [e.id, e.exerciseId]));

    for (const set of sets) {
      if (set.completedAt === null) continue;
      const exId = entryExercise.get(set.entryId);
      if (exId !== undefined) referencedExerciseIds.add(exId);
    }

    detailsList.push({ workout, entries, sets });
  }

  const social = await readSocialByWorkout(db, workoutIds);
  const customInfo = await readCustomExerciseInfo(db, referencedExerciseIds);
  const summaries = detailsList.map((details) =>
    buildSummaryFromParts(
      details,
      social.get(details.workout.id) ?? emptyWorkoutSocial(),
      customInfo,
    ),
  );

  return {
    summaries,
    customExerciseNames: customInfo.names,
  };
}
