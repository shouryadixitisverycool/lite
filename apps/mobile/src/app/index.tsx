import { resolveExercise } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { HomeScreen } from "@/history/home-screen";
import { Reading } from "@/iron/missing";
import { notify } from "@/settings/confirm";
import { cycleChangedRows } from "@/sync/sync-loop";
import { hintFor, progress } from "@/workout/logic";
import { readActiveWorkout, type WorkoutView } from "@/workout/read-workout";
import { setSession, useSession } from "@/workout/session";
import { WorkoutScreen } from "@/workout/workout-screen";

/** Home, or the workout while you're under the bar. Stepping away from a running one shows home again. */
export default function IndexScreen() {
  const app = useAppStore();
  const catalog = useExerciseCatalog();
  const [view, setView] = useState<WorkoutView | null | undefined>(undefined);
  const starting = useRef(false);
  const loaded = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const { parked, running } = useSession();

  const refresh = useCallback(
    () =>
      app.store
        .read((db) => readActiveWorkout(db, app.ownerId))
        .then(
          (v) => {
            loaded.current = true;
            setError(null);
            setView(v);
          },
          (e: unknown) => {
            setError(String(e));
            if (loaded.current) notify("Couldn't load your workout", String(e));
          },
        ),
    [app],
  );
  // Read on focus, since the picker adds exercises from its own screen.
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  // And after every sync cycle that changed rows, so a workout pulled from another device shows.
  useEffect(
    () =>
      app.sync.engine.subscribe((e) => {
        // The write path already re-read its own change.
        if (cycleChangedRows(e)) void refresh();
      }),
    [app, refresh],
  );

  // The rail shows the running workout from every screen, so it follows each read.
  const { customById } = catalog;
  useEffect(() => {
    if (view === undefined) return;
    if (view === null)
      return setSession({ running: null, parked: false, rest: null });
    const p = progress(view.entries);
    const entry =
      view.entries.find((e) => e.sets.some((s) => s.id === p.currentSetId)) ??
      view.entries.at(-1);
    const i = entry ? entry.sets.findIndex((s) => s.id === p.currentSetId) : -1;
    const set = entry?.sets[i] ?? entry?.sets.at(-1);
    const hint = entry ? hintFor(i, entry.lastTime) : null;
    const item = entry ? resolveExercise(entry.exerciseId, customById) : null;
    setSession({
      running: {
        workoutId: view.id,
        exercise: item?.name ?? (view.title.trim() || "Workout"),
        equipment: item?.equipment ?? null,
        grams: set?.weightG ?? hint?.weightG ?? 0,
        reps: set?.reps ?? hint?.reps ?? 0,
        done: p.done,
        total: p.total,
      },
    });
  }, [view, customById]);

  const start = () => {
    // A second tap before the re-read must not start a second write.
    if (starting.current) return;
    starting.current = true;
    void writeLocal(app, (tx) =>
      app.actions.startWorkout(
        tx,
        app.ownerId,
        app.newId(),
        new Date().toISOString(),
      ),
    )
      .then(() => setSession({ parked: false }))
      .then(refresh)
      .catch((e: unknown) => notify("Couldn't start workout", String(e)))
      .finally(() => {
        starting.current = false;
      });
  };

  // Wait for the catalog too, or a custom exercise would show as
  // "Unknown exercise" with barbell steps until its read lands.
  if (view === undefined || !catalog.ready)
    return (
      <Reading
        what="your workout"
        error={error}
        onRetry={() => void refresh()}
      />
    );
  if (view === null || parked)
    return (
      <HomeScreen
        onStart={start}
        onReturn={() => setSession({ parked: false })}
        parked={view === null ? null : running}
      />
    );
  // Keyed by workout, so a workout swapped in by sync gets fresh fields and a
  // draft typed into the old one can't be saved onto the new one.
  return (
    <WorkoutScreen
      key={view.id}
      view={view}
      refresh={refresh}
      catalog={catalog}
    />
  );
}
