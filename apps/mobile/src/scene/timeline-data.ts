import {
  type RoutineFolderView,
  readRoutine,
  readRoutines,
  resolveExercise,
  type SqlDatabase,
  type StoredCustomExercise,
  type Uuid,
} from "@lite/core";
import { GROUPS, type MuscleGroup, muscleGroup } from "../space/muscles";

/** A run of slabs in a tower: one exercise's done sets. */
export interface Segment {
  /** Index into `GROUPS`, which picks the hue. */
  group: number;
  /** Done sets, one slab each. */
  sets: number;
  /** How many of them hold a record. They get a white cap. */
  prs: number;
  /** Sets still to do, on the open workout. Drawn hollow. */
  open?: number;
}

/** One workout, stacked: a slab for every set. */
export interface Tower {
  id: Uuid;
  title: string;
  startedMs: number;
  durationMs: number | null;
  /** Local calendar day, plus the time of day as a fraction. */
  day: number;
  sets: number;
  prs: number;
  volumeG: number;
  /** Friends' claps on it. */
  claps: number;
  live: boolean;
  segments: Segment[];
}

/** A routine: the same tower, hollow, standing past today. */
export interface Plan {
  id: Uuid;
  name: string;
  folderId: Uuid | null;
  sets: number;
  exerciseIds: Uuid[];
  segments: Segment[];
}

export interface Plans {
  folders: RoutineFolderView[];
  plans: Plan[];
}

const DAY_MS = 86_400_000;

/** Days since the epoch on the phone's calendar, so midnight here is a whole number. */
export function localDay(ms: number): number {
  const offset = new Date(ms).getTimezoneOffset() * 60_000;
  return (ms - offset) / DAY_MS;
}

/** The start of local day `day`, near enough for labels: noon, so DST never tips it over. */
export function dayToMs(day: number): number {
  const noon = Math.floor(day) * DAY_MS + DAY_MS / 2;
  return noon + new Date(noon).getTimezoneOffset() * 60_000;
}

function groupIndex(muscles: readonly string[] | null | undefined): number {
  return GROUPS.indexOf(muscleGroup(muscles));
}

function parseList(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Every custom exercise's hue, yours and your friends'. */
export async function readCustomGroups(
  db: SqlDatabase,
): Promise<Map<Uuid, number>> {
  const rows = await db.all<{ id: Uuid; muscles: unknown }>(
    "SELECT id, primary_muscles_json AS muscles FROM custom_exercises",
  );
  return new Map(rows.map((r) => [r.id, groupIndex(parseList(r.muscles))]));
}

const groupOf = (id: Uuid, custom: ReadonlyMap<Uuid, number>) =>
  custom.get(id) ??
  groupIndex(resolveExercise(id, NO_CUSTOM)?.primaryMuscles ?? null);
const NO_CUSTOM: readonly StoredCustomExercise[] = [];

/**
 * One owner's whole training as towers, oldest first. SQLite adds up the sets,
 * so years of history come back as a few rows per workout. A workout still
 * going is there from its first minute, with what isn't logged yet hollow.
 */
export async function readTowers(
  db: SqlDatabase,
  ownerId: Uuid,
  custom: ReadonlyMap<Uuid, number>,
  { sinceMs = 0 }: { sinceMs?: number } = {},
): Promise<Tower[]> {
  const rows = await db.all<{
    id: Uuid;
    title: string;
    startedMs: number;
    startedAt: string;
    finishedAt: string | null;
    exerciseId: Uuid | null;
    sets: number;
    open: number;
    prs: number;
    volumeG: number;
  }>(
    `SELECT w.id, w.title, w.started_at_ms AS startedMs, w.started_at AS startedAt,
       w.finished_at AS finishedAt, e.exercise_id AS exerciseId,
       COUNT(s.completed_at) AS sets,
       COUNT(s.id) - COUNT(s.completed_at) AS open,
       SUM(CASE WHEN s.completed_at IS NOT NULL AND s.pr_kinds_json IS NOT NULL AND s.pr_kinds_json NOT IN ('[]', '') THEN 1 ELSE 0 END) AS prs,
       SUM(CASE WHEN s.completed_at IS NOT NULL AND s.weight_g > 0 AND s.reps > 0 THEN s.weight_g * s.reps ELSE 0 END) AS volumeG
     FROM workouts w
     LEFT JOIN exercise_entries e ON e.workout_id = w.id
     LEFT JOIN sets s ON s.entry_id = e.id
       AND (s.completed_at IS NOT NULL OR w.finished_at IS NULL)
     WHERE w.owner_id = ? AND w.started_at_ms IS NOT NULL AND w.started_at_ms >= ?
     GROUP BY w.id, e.id
     HAVING COUNT(s.id) > 0 OR w.finished_at IS NULL
     ORDER BY w.started_at_ms, w.id, e.position, e.id`,
    [ownerId, sinceMs],
  );
  const claps = new Map(
    (
      await db.all<{ workoutId: Uuid; n: number }>(
        `SELECT r.workout_id AS workoutId, COUNT(*) AS n FROM reactions r
         JOIN workouts w ON w.id = r.workout_id
         WHERE r.removed = 0 AND w.owner_id = ? AND r.owner_id <> ?
         GROUP BY r.workout_id`,
        [ownerId, ownerId],
      )
    ).map((r) => [r.workoutId, r.n]),
  );
  const towers: Tower[] = [];
  for (const r of rows) {
    let t = towers.at(-1);
    if (t?.id !== r.id) {
      const finishedMs =
        r.finishedAt === null ? null : Date.parse(r.finishedAt);
      t = {
        id: r.id,
        title: r.title.trim(),
        startedMs: r.startedMs,
        durationMs:
          finishedMs === null || !Number.isFinite(finishedMs)
            ? null
            : Math.max(0, finishedMs - r.startedMs),
        day: localDay(r.startedMs),
        sets: 0,
        prs: 0,
        volumeG: 0,
        claps: claps.get(r.id) ?? 0,
        live: r.finishedAt === null,
        segments: [],
      };
      towers.push(t);
    }
    t.sets += r.sets;
    t.prs += r.prs;
    t.volumeG += r.volumeG;
    if (r.exerciseId === null) continue;
    t.segments.push({
      group: groupOf(r.exerciseId, custom),
      sets: r.sets,
      prs: r.prs,
      ...(r.open > 0 ? { open: r.open } : {}),
    });
  }
  return towers;
}

/**
 * The open workout as a tower: solid for what's logged, hollow for what isn't
 * yet. Built from what's on screen, so a logged set lands without a read.
 */
export function liveTower(
  view: { id: Uuid; title: string; startedAt: string },
  entries: readonly {
    group: MuscleGroup;
    sets: readonly { done: boolean; prKinds: readonly unknown[] }[];
  }[],
  volumeG: number,
  claps: number,
): Tower {
  const startedMs = Date.parse(view.startedAt);
  const segments = entries.map((e) => {
    const done = e.sets.filter((s) => s.done);
    return {
      group: GROUPS.indexOf(e.group),
      sets: done.length,
      prs: done.filter((s) => s.prKinds.length > 0).length,
      open: e.sets.length - done.length,
    };
  });
  return {
    id: view.id,
    title: view.title.trim(),
    startedMs,
    durationMs: null,
    day: localDay(startedMs),
    sets: segments.reduce((n, s) => n + s.sets, 0),
    prs: segments.reduce((n, s) => n + s.prs, 0),
    volumeG,
    claps,
    live: true,
    segments,
  };
}

/** Every slab of a tower, hollow ones too. */
export const tallness = (t: Pile): number =>
  t.segments.reduce((n, s) => n + s.sets + (s.open ?? 0), 0);

/** Routines in folder order, each as a hollow tower. */
export async function readPlans(
  db: SqlDatabase,
  ownerId: Uuid,
  custom: ReadonlyMap<Uuid, number>,
): Promise<Plans> {
  const { folders, routines } = await readRoutines(db, { ownerId });
  const plans: Plan[] = [];
  for (const r of routines) {
    const detail = await readRoutine(db, { ownerId, routineId: r.id });
    plans.push({
      id: r.id,
      name: r.name,
      folderId: r.folderId,
      sets: r.setCount,
      exerciseIds: r.exerciseIds,
      segments: (detail?.exercises ?? []).map((e) => ({
        group: groupOf(e.exerciseId, custom),
        sets: e.sets.length,
        prs: 0,
      })),
    });
  }
  return { folders, plans };
}

/**
 * Trained weeks, as Monday day numbers, joined into runs. The ground line
 * under the towers is unbroken for as long as the streak was.
 */
export function weekRuns(
  days: readonly number[],
): [from: number, to: number][] {
  const mondays = [...new Set(days.map(mondayOf))].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const m of mondays) {
    const last = runs.at(-1);
    if (last && last[1] === m) last[1] = m + 7;
    else runs.push([m, m + 7]);
  }
  return runs;
}

/** The Monday on or before `day`. Day 0 of the epoch was a Thursday. */
export function mondayOf(day: number): number {
  const d = Math.floor(day);
  return d - ((((d + 3) % 7) + 7) % 7);
}

/** A week, or a day, as something the timeline can stand on the ground. */
export type Pile = Pick<Tower, "day" | "segments" | "sets"> & {
  /** Still being lifted, so it may have nothing in it yet. */
  live?: boolean;
};

/**
 * Towers fused into weeks for the far zooms, with the same muscle always at
 * the same depth, so the colours run across the year in layers and a month
 * without legs is a layer that stops.
 */
export function toWeeks(towers: readonly Tower[]): Pile[] {
  const weeks: { monday: number; sets: number[]; prs: number[] }[] = [];
  for (const t of towers) {
    const monday = mondayOf(t.day);
    let w = weeks.at(-1);
    if (w?.monday !== monday) {
      w = { monday, sets: [], prs: [] };
      weeks.push(w);
    }
    for (const s of t.segments) {
      w.sets[s.group] = (w.sets[s.group] ?? 0) + s.sets;
      w.prs[s.group] = (w.prs[s.group] ?? 0) + s.prs;
    }
  }
  return weeks.map((w) => ({
    day: w.monday + 3.5,
    sets: w.sets.reduce((a, b) => a + (b ?? 0), 0),
    segments: w.sets.flatMap((sets, group) =>
      sets ? [{ group, sets, prs: w.prs[group] ?? 0 }] : [],
    ),
  }));
}
