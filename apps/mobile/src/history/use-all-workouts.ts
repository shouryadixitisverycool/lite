// All your workouts, for the list, and the names to find an old one by.
import {
  readCustomExercises,
  readSelfWorkouts,
  type SqlDatabase,
} from "@lite/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { type SetRow, type Trained, trainedOf } from "./trained";
import { useSelfRead } from "./use-self-read";

/** Each side of a split set is a row. */
const sideSql = (other: "" | "other_") =>
  `SELECT s.id AS id, s.workout_id AS workout_id, w.started_at_ms AS started_at_ms, e.exercise_id AS exercise_id, s.${other}weight_g AS weight_g,
     s.${other}reps AS reps, s.duration_s, s.pr_kinds_json
   FROM workouts w
   JOIN sets s ON s.workout_id = w.id
   JOIN exercise_entries e ON e.id = s.entry_id
   WHERE w.owner_id = ? AND w.finished_at IS NOT NULL AND w.started_at_ms IS NOT NULL
     AND s.${other}completed_at IS NOT NULL AND s.type <> 'warmup'`;
const SETS = `${sideSql("")} UNION ALL ${sideSql("other_")} ORDER BY started_at_ms, workout_id`;

/** Enough for the first screens. Summing up years of workouts takes longest, so those come after. */
const FIRST = 24;

/** The newest at once, and all of them a moment later. */
export function useAllWorkouts() {
  const app = useAppStore();
  const [all, setAll] = useState(false);
  const read = useCallback(
    async (db: SqlDatabase) => {
      const page = await readSelfWorkouts(db, {
        ownerId: app.ownerId,
        limit: all ? 100_000 : FIRST,
      });
      const custom = await readCustomExercises(db, app.ownerId, {
        includeArchived: true,
      });
      // One read for all of them, not one each. A month's gain is over everything before it.
      const sets = await db.all<SetRow>(SETS, [app.ownerId, app.ownerId]);
      return {
        complete: page.nextCursor === null,
        // A workout finished with nothing logged says nothing here, as on Home.
        workouts: trainedOf(
          page.workouts.filter((w) => w.totalSets > 0),
          sets,
          custom,
        ),
      };
    },
    [app.ownerId, all],
  );
  const { data, failure, nowMs } = useSelfRead(read, "Couldn't load history", {
    failsOnPage: true,
  });
  const more = data?.complete === false;
  useEffect(() => {
    if (more) setAll(true);
  }, [more]);
  return {
    workouts: data?.workouts,
    complete: data?.complete,
    failure,
    nowMs,
    unit: app.weightUnit,
  };
}

/** No workout has an empty name. */
const EVERY = "";

/** The names you train under most, to find an old one by. */
export function useNames(workouts: readonly Trained[] | undefined) {
  const [picked, setName] = useState(EVERY);
  const options = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of workouts ?? [])
      counts.set(w.title, (counts.get(w.title) ?? 0) + 1);
    const often = [...counts]
      .filter(([, n]) => n > 1)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    return often.length > 1
      ? [
          { value: EVERY, label: "All" },
          ...often.map(([value]) => ({ value, label: value })),
        ]
      : [];
  }, [workouts]);
  // Its last workouts can be renamed or deleted, and then there's no button to leave it.
  const name = options.some((o) => o.value === picked) ? picked : EVERY;
  const shown = useMemo(
    () =>
      name === EVERY ? workouts : workouts?.filter((w) => w.title === name),
    [workouts, name],
  );
  return { name, setName, options, shown, filtered: name !== EVERY };
}
