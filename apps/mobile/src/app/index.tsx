import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { HomeScreen } from "@/history/home-screen";
import { cycleChangedRows } from "@/sync/sync-loop";
import { readActiveWorkout, type WorkoutView } from "@/workout/read-workout";
import { WorkoutScreen } from "@/workout/workout-screen";

/** Home while you're not training, the workout screen while you are. */
export default function IndexScreen() {
  const app = useAppStore();
  const catalog = useExerciseCatalog();
  const [view, setView] = useState<WorkoutView | null | undefined>(undefined);
  const starting = useRef(false);

  const refresh = useCallback(
    () =>
      app.store
        .read((db) => readActiveWorkout(db, app.ownerId))
        .then(setView, (e: unknown) =>
          Alert.alert("Couldn't load your workout", String(e)),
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
      .then(refresh)
      .catch((e: unknown) => Alert.alert("Couldn't start workout", String(e)))
      .finally(() => {
        starting.current = false;
      });
  };

  // Wait for the catalog too, or a custom exercise would show as
  // "Unknown exercise" with barbell steps until its read lands.
  if (view === undefined || !catalog.ready) return null;
  if (view === null) return <HomeScreen onStart={start} />;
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
