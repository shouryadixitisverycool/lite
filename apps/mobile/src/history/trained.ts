// What the list of all workouts says about each one: its best lift, and the lift that went up most each month.
// Free of React Native so vitest runs it in Node.
import {
  type ExerciseItem,
  resolveExercise,
  type SelfWorkoutSummary,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { clockLabel } from "../friends/logic";
import { weightText } from "../home/lifts";
import { tie } from "../ui/tie";
import { groupByMonth } from "./logic";

export interface Best {
  setId: string;
  name: string;
  item: ExerciseItem | null;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  /** A record: more weight than ever, or without weight more reps or time. */
  record: boolean;
  /** To compare lifts of one workout or one month. */
  score: number;
}

/** A lift that went up in a month: its heaviest set there, and the heaviest from before that month. */
export interface Gain {
  best: Best;
  wasG: number;
}

export interface Trained {
  workout: SelfWorkoutSummary;
  title: string;
  startMs: number;
  best: Best | null;
  /** The ones whose set is in this workout. */
  gains: readonly Gain[];
}

/** One side of a logged set. An even set is one. */
export interface SetRow {
  [column: string]: unknown;
  id: string;
  started_at_ms: number;
  workout_id: string;
  exercise_id: string;
  weight_g: number | null;
  reps: number | null;
  duration_s: number | null;
  pr_kinds_json: string;
}

/** Less than any plate adds. An import can round the same weight two ways. */
const SAME_G = 100;
const RECORD = 1e7;

/** To compare sets. A record says more than a heavier lift that isn't one. Less help says more than reps with more help. */
const scoreOf = (s: SetRow, grams: number, record: boolean): number => {
  const reps = s.reps ?? 0;
  const own =
    grams < 0
      ? Math.max(0, 1 + grams / 1e6) + reps / 1e8
      : grams + reps + (s.duration_s ?? 0) / 60;
  return (record ? RECORD : 0) + own;
};

/** Each workout with its best lift. `sets` has every set there is, the oldest workout first. */
export function trainedOf(
  workouts: readonly SelfWorkoutSummary[],
  sets: readonly SetRow[],
  customs: Parameters<typeof resolveExercise>[1],
): Trained[] {
  const bestSet = new Map<Uuid, [number, SetRow, boolean]>();
  /** By exercise: its heaviest ever, and its heaviest in the month we're at. */
  const heaviest = new Map<
    string,
    { month: number; wasG: number; top: SetRow }
  >();
  const gains = new Map<Uuid, Gain[]>();
  const toBest = (s: SetRow, record: boolean, score: number): Best => {
    const item = resolveExercise(s.exercise_id, customs) ?? null;
    return {
      setId: s.id,
      name: item?.name ?? "Unknown exercise",
      item,
      weightG: s.weight_g,
      reps: s.reps,
      durationS: s.duration_s,
      record,
      score,
    };
  };
  const close = (h: { wasG: number; top: SetRow }) => {
    const grams = h.top.weight_g ?? 0;
    if (h.wasG <= 0 || grams < h.wasG + SAME_G) return;
    const there = gains.get(h.top.workout_id) ?? [];
    there.push({ best: toBest(h.top, true, grams), wasG: h.wasG });
    gains.set(h.top.workout_id, there);
  };
  for (const s of sets) {
    const grams = s.weight_g ?? 0;
    const kinds = s.pr_kinds_json;
    const record =
      kinds.includes('"weight"') ||
      (grams <= 0 &&
        (kinds.includes('"reps"') || kinds.includes('"duration"')));
    const score = scoreOf(s, grams, record);
    // Only a distance, which has no words here.
    if (score === 0) continue;
    const old = bestSet.get(s.workout_id);
    if (!old || score > old[0]) bestSet.set(s.workout_id, [score, s, record]);
    if (grams <= 0) continue;
    const day = new Date(s.started_at_ms);
    const month = day.getFullYear() * 12 + day.getMonth();
    const h = heaviest.get(s.exercise_id);
    if (!h) heaviest.set(s.exercise_id, { month, wasG: 0, top: s });
    else {
      const topG = h.top.weight_g ?? 0;
      if (h.month !== month) {
        close(h);
        heaviest.set(s.exercise_id, {
          month,
          wasG: Math.max(h.wasG, topG),
          top: s,
        });
      } else if (grams > topG) h.top = s;
    }
  }
  for (const h of heaviest.values()) close(h);
  return workouts.map((workout) => {
    const top = bestSet.get(workout.id);
    return {
      workout,
      title: workout.title.trim() || "Workout",
      startMs: Date.parse(workout.startedAt),
      best: top ? toBest(top[1], top[2], top[0]) : null,
      gains: gains.get(workout.id) ?? [],
    };
  });
}

/** "87.5 kg", "12 reps" or "1:30". */
export function bestText(best: Best, unit: WeightUnit): string {
  return tie(
    weightText(best, unit) ??
      (best.durationS
        ? clockLabel(best.durationS)
        : `${best.reps ?? 0} ${best.reps === 1 ? "rep" : "reps"}`),
  );
}

export interface Month {
  key: string;
  startMs: number;
  items: Trained[];
}

/** The newest first. A workout without a date isn't in any month. */
export const byMonth = (workouts: readonly Trained[]): Month[] =>
  groupByMonth(
    workouts.filter((w) => Number.isFinite(w.startMs)),
    (w) => w.startMs,
  ).map(({ title, items }) => ({
    key: title,
    startMs: items[0]?.startMs ?? 0,
    items,
  }));

/** That month, or the closest one there is. */
export function nearestMonth(
  months: readonly Pick<Month, "key" | "startMs">[],
  to: Pick<Month, "key" | "startMs"> | null,
): number {
  if (!to) return 0;
  const same = months.findIndex((m) => m.key === to.key);
  if (same >= 0) return same;
  const far = (m: Pick<Month, "startMs"> | undefined) =>
    Math.abs((m?.startMs ?? 0) - to.startMs);
  return months.reduce(
    (best, m, i) => (far(m) < far(months[best]) ? i : best),
    0,
  );
}

/** The lift that went up most in a month, or the month's heaviest when none did. */
export function topOfMonth(
  items: readonly Trained[],
): { w: Trained; best: Best; wasG: number } | null {
  let top: { w: Trained; best: Best; wasG: number } | null = null;
  const gain = (t: { best: Best; wasG: number }) =>
    (t.best.weightG ?? 0) - t.wasG;
  for (const w of items)
    for (const g of w.gains) if (!top || gain(g) > gain(top)) top = { w, ...g };
  if (top) return top;
  const w = items.reduce<Trained | null>(
    (best, one) =>
      (one.best?.score ?? 0) > (best?.best?.score ?? 0) ? one : best,
    null,
  );
  return w?.best ? { w, best: w.best, wasG: 0 } : null;
}
