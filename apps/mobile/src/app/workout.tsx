import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { cycleChangedRows } from "@/sync/sync-loop";
import { useActiveWorkout } from "@/workout/active-workout";
import { readActiveWorkout, type WorkoutView } from "@/workout/read-workout";
import { WorkoutScreen } from "@/workout/workout-screen";

/** The open workout. Back leaves it running; the in-progress bar brings you back. */
export default function WorkoutRoute() {
  const app = useAppStore();
  const router = useRouter();
  const catalog = useExerciseCatalog();
  const { screenOnStack } = useActiveWorkout();
  useEffect(() => {
    screenOnStack.current = true;
    return () => {
      screenOnStack.current = false;
    };
  }, [screenOnStack]);
  const [view, setView] = useState<WorkoutView | null | undefined>(undefined);
  // Set when Finish or Discard starts here, so the read that finds no workout doesn't navigate too.
  const ending = useRef(false);

  const read = useCallback(
    () => app.store.read((db) => readActiveWorkout(db, app.ownerId)),
    [app],
  );
  const leave = useCallback(
    () => (router.canGoBack() ? router.back() : router.replace("/")),
    [router],
  );
  // The screen's own writes re-read here. Keep the last view while Finish navigates away.
  const refresh = useCallback(
    () =>
      read().then((v) => {
        if (v) setView(v);
      }),
    [read],
  );
  // Focus and sync re-read too. No workout means it ended elsewhere, so go back.
  const check = useCallback(
    () =>
      read().then((v) => {
        if (v) setView(v);
        else if (!ending.current) leave();
      }),
    [read, leave],
  );
  useFocusEffect(
    useCallback(() => {
      void check();
    }, [check]),
  );
  useEffect(
    () =>
      app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) void check();
      }),
    [app, check],
  );

  // Wait for the catalog too, or a custom exercise would show as
  // "Unknown exercise" with barbell steps until its read lands.
  if (!view || !catalog.ready) return null;
  return (
    // Keyed by workout, so a workout swapped in by sync gets fresh fields and a
    // draft typed into the old one can't be saved onto the new one.
    <WorkoutScreen
      key={view.id}
      view={view}
      refresh={refresh}
      catalog={catalog}
      onEnd={() => {
        ending.current = true;
      }}
      onLeave={leave}
    />
  );
}
