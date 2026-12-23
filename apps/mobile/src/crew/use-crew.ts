import { type PullOwner, readFriendsOverview, type Uuid } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { castCrew, type Person } from "@/stage/people";
import { COLD, type Heat, readCrewHeat } from "./heat";

interface Read {
  owners: PullOwner[];
  heat: Map<Uuid, Heat>;
  /** The weight of the last set in each live workout. */
  lifting: Map<Uuid, number>;
}

/** How everyone looks: their colour, their head, and how warm their muscles are this week. */
export function useCrew() {
  const app = useAppStore();
  const [read, setRead] = useState<Read | null>(null);
  const latest = useRef(0);
  useFocusEffect(
    useCallback(() => {
      const load = () => {
        const ticket = ++latest.current;
        const nowMs = Date.now();
        void app.store
          .read(async (db) => {
            const { friends } = await readFriendsOverview(db, { nowMs });
            const live = friends.flatMap(({ activity: a }) =>
              a.kind === "training_now" ? [a.workout.id] : [],
            );
            const lifting = new Map<Uuid, number>();
            for (const id of live) {
              const [set] = await db.all<{ g: number | null }>(
                `SELECT s.weight_g AS g FROM sets s
                 JOIN exercise_entries e ON e.id = s.entry_id
                 JOIN workouts w ON w.id = e.workout_id
                 WHERE e.workout_id = ? AND s.completed_at IS NOT NULL
                   AND w.private = 0
                 ORDER BY s.completed_at_ms DESC LIMIT 1`,
                [id],
              );
              if (set?.g) lifting.set(id, set.g);
            }
            return {
              lifting,
              owners: friends.map((f) => f.owner),
              heat: await readCrewHeat(db, {
                nowMs,
                selfId: app.ownerId,
                liveWorkoutIds: new Set(live),
              }),
            };
          })
          .then(
            (r) => ticket === latest.current && setRead(r),
            // The figures are extra. The screen around them reports its own failed read.
            () => {},
          );
      };
      load();
      const stop = app.sync.engine.subscribe((e) => {
        if (e.type === "cycle_succeeded") load();
      });
      return () => {
        latest.current++;
        stop();
      };
    }, [app]),
  );
  return useMemo(() => {
    const cast = castCrew(
      app.ownerId,
      (read?.owners ?? []).map((o) => o.userId),
    );
    return {
      ready: read !== null,
      me: cast.get(app.ownerId) as Person,
      /** Someone who isn't a friend yet gets the look they'd have as one. */
      personOf: (id: Uuid): Person =>
        cast.get(id) ??
        (castCrew(app.ownerId, [...cast.keys(), id]).get(id) as Person),
      liftingOf: (workoutId: Uuid): number | null =>
        read?.lifting.get(workoutId) ?? null,
      heatOf: (id: Uuid): Heat => read?.heat.get(id) ?? COLD,
    };
  }, [app.ownerId, read]);
}
