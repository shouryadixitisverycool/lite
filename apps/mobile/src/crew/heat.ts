// How warm each muscle is. A logged set warms its muscles, and the warmth
// halves every two days. It depends only on the work itself, never on another
// person or on weight moved, so a body is only ever "worked" or "rested".
import {
  MUSCLES,
  resolveExercise,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { type MoveName, moveOf } from "@/stage/moves";

const DAY_MS = 86_400_000;
const HALF_LIFE_DAYS = 2;
/** Older sets have cooled off completely. */
export const HEAT_DAYS = 9;
/** Sets that take a muscle about two thirds of the way. */
const SCALE = 5;
const SLOTS = 18;

const INDEX = new Map<string, number>(MUSCLES.map((m, i) => [m, i]));
export const muscleIndex = (muscle: string): number => INDEX.get(muscle) ?? -1;

export type Heat = readonly number[];
export const COLD: Heat = new Array<number>(SLOTS).fill(0);

export interface Worked {
  primary: readonly string[];
  secondary: readonly string[];
  sets: number;
  ageDays?: number;
}

/** Raw set counts per muscle to warmth, 0 to 1. */
function warm(load: number[]): Heat {
  return load.map((x) => (x > 0 ? 1 - Math.exp(-x / SCALE) : 0));
}

/** The body after some work. Secondary muscles count half. */
export function heatOf(work: Iterable<Worked>): Heat {
  const load = new Array<number>(SLOTS).fill(0);
  for (const w of work) {
    const k = w.sets * 0.5 ** (Math.max(0, w.ageDays ?? 0) / HALF_LIFE_DAYS);
    for (const [muscles, share] of [
      [w.primary, 1],
      [w.secondary, 0.5],
    ] as const)
      for (const m of muscles) {
        const i = muscleIndex(m);
        if (i >= 0) load[i] = (load[i] as number) + k * share;
      }
  }
  return warm(load);
}

/** The body after one workout. Fresh work shows strongly, so a short one isn't all grey. */
export function heatOfWorkout(
  entries: readonly { exerciseId: Uuid; sets: number }[],
): Heat {
  return heatOf(
    entries.map(({ exerciseId, sets }) => {
      const e = resolveExercise(exerciseId);
      return {
        primary: e?.primaryMuscles ?? [],
        secondary: e?.secondaryMuscles ?? [],
        sets: sets * 2.5,
      };
    }),
  );
}

/** Full for the muscles a lift is for, a small dot for the ones that help. */
export function heatForExercise(
  e: {
    primaryMuscles: readonly string[];
    secondaryMuscles: readonly string[];
  } | null,
): Heat {
  if (!e) return COLD;
  const out = [...COLD];
  for (const m of e.secondaryMuscles) {
    const i = muscleIndex(m);
    if (i >= 0) out[i] = 0.2;
  }
  for (const m of e.primaryMuscles) {
    const i = muscleIndex(m);
    if (i >= 0) out[i] = 0.85;
  }
  return out;
}

/** Shares of a whole (a compare, a workout's muscles) to petal sizes. The biggest share fills its petal. */
export function heatOfShares(shares: Readonly<Record<string, number>>): Heat {
  const max = Math.max(0, ...Object.values(shares));
  const out = [...COLD];
  if (max <= 0) return out;
  for (const [m, n] of Object.entries(shares)) {
    const i = muscleIndex(m);
    if (i >= 0 && n > 0) out[i] = 0.12 + 0.88 * (n / max);
  }
  return out;
}

export interface MuscleInfo {
  primary: readonly string[];
  secondary: readonly string[];
}

/** A lookup for exercises' muscles that also knows everyone's custom ones. */
export async function readMuscles(
  db: SqlDatabase,
  ids: Iterable<Uuid>,
): Promise<Map<Uuid, MuscleInfo>> {
  const out = new Map<Uuid, MuscleInfo>();
  const custom: Uuid[] = [];
  for (const id of new Set(ids)) {
    const e = resolveExercise(id);
    if (e)
      out.set(id, { primary: e.primaryMuscles, secondary: e.secondaryMuscles });
    else custom.push(id);
  }
  if (custom.length > 0) {
    const rows = await db.all<{ id: Uuid; p: string; s: string }>(
      `SELECT id, primary_muscles_json AS p, secondary_muscles_json AS s
       FROM custom_exercises WHERE id IN (${custom.map(() => "?").join(",")})`,
      custom,
    );
    for (const r of rows)
      out.set(r.id, { primary: list(r.p), secondary: list(r.s) });
  }
  return out;
}

function list(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Everyone's warmth right now. A friend's open workout counts only while the
 * friends screen would show it too ("training now"), so nothing appears here
 * that isn't visible elsewhere.
 */
export async function readCrewHeat(
  db: SqlDatabase,
  o: { nowMs: number; selfId: Uuid; liveWorkoutIds: ReadonlySet<Uuid> },
): Promise<Map<Uuid, Heat>> {
  const rows = await db.all<{
    owner: Uuid;
    workout: Uuid;
    finished: string | null;
    exercise: Uuid;
    at: number;
    n: number;
  }>(
    `SELECT w.owner_id AS owner, w.id AS workout, w.finished_at AS finished,
            e.exercise_id AS exercise,
            MAX(COALESCE(s.completed_at_ms, w.started_at_ms)) AS at, COUNT(*) AS n
     FROM workouts w
     JOIN exercise_entries e ON e.workout_id = w.id
     JOIN sets s ON s.entry_id = e.id
     WHERE w.started_at_ms >= ? AND s.completed_at IS NOT NULL
       -- The server never sends a friend's private workout. This holds even if one got here.
       AND (w.private = 0 OR w.owner_id = ?)
     GROUP BY w.id, e.id`,
    [o.nowMs - HEAT_DAYS * DAY_MS, o.selfId],
  );
  const muscles = await readMuscles(
    db,
    rows.map((r) => r.exercise),
  );
  const work = new Map<Uuid, Worked[]>();
  for (const r of rows) {
    if (
      r.finished === null &&
      r.owner !== o.selfId &&
      !o.liveWorkoutIds.has(r.workout)
    )
      continue;
    const m = muscles.get(r.exercise);
    if (!m) continue;
    const mine = work.get(r.owner) ?? [];
    mine.push({
      ...m,
      sets: Number(r.n),
      ageDays: (o.nowMs - Number(r.at)) / DAY_MS,
    });
    work.set(r.owner, mine);
  }
  return new Map([...work].map(([id, w]) => [id, heatOf(w)]));
}

/** The warmest muscles first, for words where a body can't be seen. */
export function warmest(heat: Heat, max = 3): string[] {
  return heat
    .map((h, i) => ({ h, m: MUSCLES[i] }))
    .filter(
      (x): x is { h: number; m: (typeof MUSCLES)[number] } =>
        x.h > 0.05 && x.m !== undefined,
    )
    .sort((a, b) => b.h - a.h)
    .slice(0, max)
    .map((x) => x.m);
}

/** How far to turn someone doing a lift so the muscles it's for face you. Lying down, there's only one good angle. */
export function yawFor(move: MoveName, heat: Heat): number {
  const m = moveOf(move);
  // From behind, the body would hide a kettlebell swung in front of it.
  if (move === "swing") return bestSide(heat) === "back" ? -2.5 : m.yaw;
  // Raised arms cover the shoulders from the front.
  if (move === "press") return 2.4;
  const stands = (m.tall ?? 2) >= 1.3;
  return stands && bestSide(heat) === "back" ? m.yaw + Math.PI : m.yaw;
}

/** Which side of the body shows this heat best. */
export function bestSide(heat: Heat): "front" | "back" {
  const back = new Set([
    "glutes",
    "hamstrings",
    "lats",
    "lower_back",
    "middle_back",
    "traps",
    "triceps",
    "calves",
  ]);
  const front = new Set([
    "abdominals",
    "biceps",
    "chest",
    "quadriceps",
    "adductors",
  ]);
  let score = 0;
  heat.forEach((warmth, i) => {
    const m = MUSCLES[i];
    if (!m) return;
    // The muscles worked most decide, not a crowd of ones that helped.
    const h = warmth ** 3;
    if (back.has(m)) score += h;
    if (front.has(m)) score -= h;
  });
  return score > 0.05 ? "back" : "front";
}
