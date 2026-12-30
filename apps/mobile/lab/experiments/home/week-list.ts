// The rows of "This week": what you did since Monday, and what's planned from today on.
import {
  type ExerciseItem,
  type RoutineSummary,
  resolveExercise,
  type SelfWorkoutSummary,
  type Uuid,
} from "@lite/core";
import { localDateKey } from "@/friends/stats";
import type { WeekDay } from "@/history/logic";
import type { HomeData } from "./use-home";

export interface WeekRow {
  key: string;
  /** The workout's id, or the routine's for one still to come. */
  id: string;
  kind: "done" | "running" | "planned";
  name: string;
  /** "Monday". */
  day: string;
  lifts: number;
  /** What the picture shows: you doing the first lift, with the muscles of all of them. */
  show: ExerciseItem | null;
  muscles: readonly string[];
}

export interface WeekList {
  rows: WeekRow[];
  done: number;
  /** Null when no routine has a weekday, since then there's nothing to count towards. */
  of: number | null;
  /** The latest workouts from before Monday. */
  earlier: SelfWorkoutSummary[];
}

export function weekList(data: HomeData, days: readonly WeekDay[]): WeekList {
  const { customs, recent, list, sessions } = data;
  const items = (ids: readonly Uuid[]) =>
    ids.flatMap((id) => resolveExercise(id, customs) ?? []);
  const picture = (all: readonly ExerciseItem[]) => ({
    show: all[0] ?? null,
    muscles: [...new Set(all.flatMap((e) => e.primaryMuscles))].sort(),
  });
  const dayOf = (w: SelfWorkoutSummary) =>
    localDateKey(Date.parse(w.startedAt));
  const monday = days[0]?.date ?? "";
  const running = sessions.find((s) => s.kind === "running");

  const rows = days.flatMap((d, i): WeekRow[] => {
    const did = recent.filter((w) => dayOf(w) === d.date).reverse();
    const now = d.isToday && running ? [running] : [];
    const names = new Set(now.map((s) => s.name));
    const ids = new Set(did.map((w) => w.routineId));
    const ahead = (r: RoutineSummary) =>
      (d.isToday || d.isFuture) &&
      r.weekdays.some((w) => w === i + 1) &&
      !ids.has(r.id) &&
      // The running one stands for its routine.
      !names.has(r.name);
    return [
      ...did.map((w) => ({
        key: w.id,
        id: w.id,
        kind: "done" as const,
        name: w.title.trim() || "Workout",
        day: d.name,
        lifts: w.exercisesPreview.length,
        ...picture(items(w.exercisesPreview.map((e) => e.exerciseId))),
      })),
      ...now.map((s) => ({
        key: s.id,
        id: s.id,
        kind: "running" as const,
        name: s.name,
        day: d.name,
        lifts: s.lifts.length,
        ...picture(s.lifts.flatMap((l) => l.item ?? [])),
      })),
      ...list.routines.filter(ahead).map((r) => ({
        key: `${r.id}-${d.date}`,
        id: r.id,
        kind: "planned" as const,
        name: r.name,
        day: d.name,
        lifts: r.exerciseCount,
        ...picture(items(r.exerciseIds)),
      })),
    ];
  });
  const plans = list.routines.some((r) => r.weekdays.length > 0);
  return {
    rows,
    done: rows.filter((r) => r.kind === "done").length,
    of: plans ? rows.length : null,
    earlier: recent.filter((w) => dayOf(w) < monday),
  };
}
