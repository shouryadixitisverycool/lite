import { MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from "../protocol/constants.ts";
import {
  hevyCustomExerciseId,
  hevyExerciseEntryId,
  hevySetId,
  hevyWorkoutId,
} from "../protocol/ids.ts";
import type { ExerciseKind, SetType, Uuid } from "../protocol/types.ts";
import {
  cleanText,
  customKindFor,
  kindFromRow,
  mapDistanceM,
  mapDurationS,
  mapReps,
  mapRpe,
  mapSetType,
  mapWeightG,
} from "./fields.ts";
import { parseHevyTimestamp } from "./time.ts";
import type { HevyCsvRow } from "./types.ts";

export const DEFAULT_WORKOUT_TITLE = "Workout";
export const DEFAULT_EXERCISE_NAME = "Exercise";

export interface HevySetPlan {
  id: Uuid;
  /** Raw `set_index`, plus `#k` when it repeats in the entry. Only used for the ID. */
  idName: string;
  /** Index in the entry, from 0, in file order. */
  position: number;
  type: SetType;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
  rpe: number | null;
}

export interface HevyEntryPlan {
  id: Uuid;
  /** `n`, the entry's index in the workout. Also its `position`. */
  index: number;
  rawExerciseTitle: string;
  rawSupersetId: string;
  supersetGroup: number | null;
  notes: string | null;
  sets: HevySetPlan[];
}

export interface HevyWorkoutPlan {
  /** `null` when `start_time` doesn't parse or the ID collides; such workouts are never written. */
  id: Uuid | null;
  rawTitle: string;
  rawStartTime: string;
  occurrence: number;
  /** Position of the workout's first row among workouts in the file. */
  fileOrder: number;
  startedAtMs: number | null;
  finishedAtMs: number | null;
  title: string;
  notes: string | null;
  entries: HevyEntryPlan[];
}

export interface GroupedHevyFile {
  workouts: HevyWorkoutPlan[];
  /** Custom exercise kind per raw `exercise_title`, from the oldest workout with a numbered row for it. */
  kindByExerciseTitle: Map<string, ExerciseKind>;
  rowCount: number;
}

export interface GroupHevyRowsOptions {
  userId: Uuid;
  timeZone: string;
  /** Awaited every `GROUP_YIELD_EVERY_ROWS` rows so a big file doesn't hold the JS thread. */
  yieldToUi?: () => Promise<void>;
}

/** Hashing IDs costs about 25 us per row on a dev box, so 250 rows is ~6 ms. */
export const GROUP_YIELD_EVERY_ROWS = 250;

interface OpenWorkout {
  plan: HevyWorkoutPlan;
  key: string;
  firstRow: HevyCsvRow;
  supersetGroups: Map<string, number>;
  entry: OpenEntry | null;
}

interface OpenEntry {
  plan: HevyEntryPlan;
  usedSetNames: Set<string>;
}

/** Workout key: the raw (`title`, `start_time`) pair, unambiguous for any strings. */
function workoutKey(row: HevyCsvRow): string {
  return JSON.stringify([row.title, row.start_time]);
}

/**
 * Groups rows into workouts, entries and sets (docs/sync/import.md,
 * "Grouping rows") and assigns the deterministic IDs. Pure: reads no store.
 *
 * - A workout is a run of rows with the same raw (`title`, `start_time`).
 *   When the pair comes back after another workout's rows, it's a new
 *   workout with the next occurrence number (0, 1, 2, ...).
 * - An entry is a run of rows in one workout with the same raw
 *   `exercise_title` and `superset_id`.
 * - A set is one row. Its ID name is the raw `set_index`; when that's
 *   already taken in the entry, `<set_index>#<k>` with the smallest k >= 1
 *   that isn't.
 */
export async function groupHevyRows(
  rows: Iterable<HevyCsvRow> | AsyncIterable<HevyCsvRow>,
  options: GroupHevyRowsOptions,
): Promise<GroupedHevyFile> {
  const userId = options.userId.toLowerCase();
  const workouts: HevyWorkoutPlan[] = [];
  const occurrences = new Map<string, number>();
  // Per title, the kind from the first numbered row of each workout that has one.
  const kindCandidates = new Map<string, Map<HevyWorkoutPlan, ExerciseKind>>();
  let current: OpenWorkout | null = null;
  let rowCount = 0;

  const closeWorkout = (open: OpenWorkout): void => {
    const row = open.firstRow;
    const startedAtMs = parseHevyTimestamp(row.start_time, options.timeZone);
    let finishedAtMs: number | null = null;
    if (startedAtMs !== null) {
      let end = parseHevyTimestamp(row.end_time, options.timeZone);
      if (end !== null && end < startedAtMs) {
        // A workout that crosses the repeated hour when clocks go back ends
        // in the second pass through that hour.
        end = parseHevyTimestamp(row.end_time, options.timeZone, "second");
      }
      // A missing or unreadable end, or one before the start, becomes the start.
      finishedAtMs = end !== null && end >= startedAtMs ? end : startedAtMs;
    }
    open.plan.startedAtMs = startedAtMs;
    open.plan.finishedAtMs = finishedAtMs;
    if (startedAtMs === null) open.plan.id = null;
  };

  for await (const row of rows) {
    rowCount += 1;
    if (options.yieldToUi && rowCount % GROUP_YIELD_EVERY_ROWS === 0) {
      await options.yieldToUi();
    }
    const key = workoutKey(row);
    if (current === null || current.key !== key) {
      if (current) closeWorkout(current);
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      const plan: HevyWorkoutPlan = {
        id: hevyWorkoutId(userId, row.start_time, row.title, occurrence),
        rawTitle: row.title,
        rawStartTime: row.start_time,
        occurrence,
        fileOrder: workouts.length,
        startedAtMs: null,
        finishedAtMs: null,
        title: cleanText(row.title, MAX_TITLE_LENGTH) ?? DEFAULT_WORKOUT_TITLE,
        notes: cleanText(row.description, MAX_NOTES_LENGTH),
        entries: [],
      };
      workouts.push(plan);
      current = {
        plan,
        key,
        firstRow: row,
        supersetGroups: new Map(),
        entry: null,
      };
    }

    const workout = current;
    const workoutId = workout.plan.id as Uuid;
    let entry = workout.entry;
    if (
      entry === null ||
      entry.plan.rawExerciseTitle !== row.exercise_title ||
      entry.plan.rawSupersetId !== row.superset_id
    ) {
      const index = workout.plan.entries.length;
      let supersetGroup: number | null = null;
      if (row.superset_id.trim() !== "") {
        supersetGroup = workout.supersetGroups.get(row.superset_id) ?? null;
        if (supersetGroup === null) {
          supersetGroup = workout.supersetGroups.size;
          workout.supersetGroups.set(row.superset_id, supersetGroup);
        }
      }
      entry = {
        plan: {
          id: hevyExerciseEntryId(workoutId, index),
          index,
          rawExerciseTitle: row.exercise_title,
          rawSupersetId: row.superset_id,
          supersetGroup,
          notes: cleanText(row.exercise_notes, MAX_NOTES_LENGTH),
          sets: [],
        },
        usedSetNames: new Set(),
      };
      workout.plan.entries.push(entry.plan);
      workout.entry = entry;
    }

    let idName = row.set_index;
    let k = 0;
    while (entry.usedSetNames.has(idName)) {
      k += 1;
      idName = `${row.set_index}#${k}`;
    }
    entry.usedSetNames.add(idName);
    entry.plan.sets.push({
      id:
        k === 0
          ? hevySetId(entry.plan.id, row.set_index)
          : hevySetId(entry.plan.id, row.set_index, k),
      idName,
      position: entry.plan.sets.length,
      type: mapSetType(row.set_type),
      weightG: mapWeightG(row),
      reps: mapReps(row),
      durationS: mapDurationS(row),
      distanceM: mapDistanceM(row),
      rpe: mapRpe(row),
    });

    const title = row.exercise_title;
    let perWorkout = kindCandidates.get(title);
    if (!perWorkout) {
      perWorkout = new Map();
      kindCandidates.set(title, perWorkout);
    }
    if (!perWorkout.has(workout.plan)) {
      const kind = kindFromRow(row);
      if (kind !== null) perWorkout.set(workout.plan, kind);
    }
  }
  if (current) closeWorkout(current);

  // The kind comes from the oldest workout that has a numbered row for the
  // title (unreadable starts last, ties in file order), so exports of the
  // same history in any row order, or with newer workouts added, agree.
  // `kind` can't change once the server has it.
  const kindByExerciseTitle = new Map<string, ExerciseKind>();
  const age = (w: HevyWorkoutPlan) => w.startedAtMs ?? Number.POSITIVE_INFINITY;
  for (const [title, perWorkout] of kindCandidates) {
    let best: HevyWorkoutPlan | null = null;
    for (const w of perWorkout.keys()) {
      if (
        best === null ||
        age(w) < age(best) ||
        (age(w) === age(best) && w.fileOrder < best.fileOrder)
      ) {
        best = w;
      }
    }
    kindByExerciseTitle.set(
      title,
      customKindFor(
        title,
        best === null ? "weightReps" : (perWorkout.get(best) as ExerciseKind),
      ),
    );
  }

  // The name joins fields with colons, and timestamps contain colons, so two
  // parseable workouts can hash the same name: start "2024-01-15 07:30" with
  // title "00:Push" and start "2024-01-15 07:30:00" with title "Push". The
  // name format is fixed by the spec, so keep the first and mark the rest
  // unreadable; the writer never sees one ID twice.
  const seen = new Set<Uuid>();
  for (const w of workouts) {
    if (w.id === null) continue;
    if (seen.has(w.id)) {
      w.id = null;
    } else {
      seen.add(w.id);
    }
  }

  return { workouts, kindByExerciseTitle, rowCount };
}

export function customExerciseName(rawExerciseTitle: string): string {
  return cleanText(rawExerciseTitle, MAX_TITLE_LENGTH) ?? DEFAULT_EXERCISE_NAME;
}

export function customExerciseIdFor(userId: Uuid, rawTitle: string): Uuid {
  return hevyCustomExerciseId(userId.toLowerCase(), rawTitle);
}
