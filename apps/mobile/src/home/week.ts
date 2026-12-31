// The rows of "This week": what you did since Monday, and what's planned from
// today on. Free of React Native so vitest runs it in Node.
import {
  type ExerciseItem,
  resolveExercise,
  type SelfWorkoutSummary,
  type Uuid,
} from "@lite/core";
import { localDateKey } from "../friends/stats";
import type { WeekDay } from "../history/logic";
import type { HomeData } from "./read-home";

export interface WeekRow {
  key: string;
  /** The workout's id, or the routine's for one still to come. */
  id: Uuid;
  kind: "done" | "running" | "planned";
  routineId: Uuid | null;
  name: string;
  day: WeekDay;
  lifts: number;
  /** What the picture shows: you doing the first lift, with the muscles of all of them. */
  show: ExerciseItem | null;
  muscles: readonly string[];
}

export interface Week {
  rows: WeekRow[];
  done: number;
  /** Null when no routine has a day, since then there's nothing to count towards. */
  of: number | null;
  /** The latest workouts from before Monday. */
  earlier: SelfWorkoutSummary[];
}

/** `days` is `weekStrip`'s. A planned day that went by isn't in it, so it's never held against you. */
export function homeWeek(
  { customs, recent, routines, sessions }: HomeData,
  days: readonly WeekDay[],
): Week {
  const picture = (ids: readonly Uuid[]) => {
    // The same lift twice is one lift.
    const lifts = [...new Set(ids)];
    const known = lifts.flatMap((id) => resolveExercise(id, customs) ?? []);
    return {
      lifts: lifts.length,
      show: known[0] ?? null,
      muscles: [...new Set(known.flatMap((e) => e.primaryMuscles))].sort(),
    };
  };
  const on = (iso: string) => localDateKey(Date.parse(iso));
  const running = sessions.find((s) => s.kind === "running");

  const rows = days.flatMap((day, i): WeekRow[] => {
    const now = day.isToday && running ? [running] : [];
    // One that went past midnight counts for the day it ended too, as for the start button.
    const taken = new Set([
      ...now.map((s) => s.routineId),
      ...recent
        .filter((w) => [w.startedAt, w.finishedAt].map(on).includes(day.date))
        .map((w) => w.routineId),
    ]);
    const ahead = day.isToday || day.isFuture;
    return [
      ...recent
        .filter((w) => on(w.startedAt) === day.date)
        .reverse()
        .map((w) => ({
          key: w.id,
          id: w.id,
          kind: "done" as const,
          routineId: w.routineId,
          name: w.title.trim() || "Workout",
          day,
          ...picture(w.exercisesPreview.map((e) => e.exerciseId)),
        })),
      ...now.map((s) => ({
        key: s.id,
        id: s.id,
        kind: "running" as const,
        routineId: s.routineId,
        name: s.name,
        day,
        ...picture(s.lifts.map((l) => l.exerciseId)),
      })),
      ...(ahead ? routines : [])
        .filter((r) => r.weekdays.some((w) => w === i + 1) && !taken.has(r.id))
        .map((r) => ({
          key: `${r.id}-${day.date}`,
          id: r.id,
          kind: "planned" as const,
          routineId: r.id,
          name: r.name,
          day,
          ...picture(r.exerciseIds),
        })),
    ];
  });
  const monday = days[0]?.date ?? "";
  const done = rows.filter((r) => r.kind === "done");
  const hasPlan = routines.some((r) => r.weekdays.length > 0);
  // Towards a plan, a routine counts once a day, however often you did it.
  const count = (some: readonly WeekRow[]) =>
    new Set(some.map((r) => `${r.day.date} ${r.routineId ?? r.id}`)).size;
  return {
    rows,
    done: hasPlan ? count(done) : done.length,
    of: hasPlan ? count(rows) : null,
    earlier: recent.filter((w) => on(w.startedAt) < monday),
  };
}
