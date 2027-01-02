import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useVisibleWorkout } from "@/push/hooks";
import { cycleChangedRows } from "@/sync/sync-loop";
import { notifyLoadError, useActiveWorkout } from "@/workout/active-workout";
import {
  type ActiveWorkoutHistoryCache,
  createActiveWorkoutHistoryCache,
  readActiveWorkout,
  type WorkoutView,
} from "@/workout/read-workout";
import { workoutScreen } from "@/workout/workout-on-stack";
import { WorkoutScreen } from "@/workout/workout-screen";

/** The open workout. Back leaves it running; the in-progress bar brings you back. */
export default function WorkoutRoute() {
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const catalog = useExerciseCatalog();
  const { refresh: refreshActive } = useActiveWorkout();
  useEffect(() => {
    workoutScreen.onStack = true;
    return () => {
      workoutScreen.onStack = false;
    };
  }, []);
  const [view, setView] = useState<WorkoutView | null | undefined>(undefined);
  useVisibleWorkout(view?.id ?? null);
  // True while Finish or Discard saves, and once this screen is leaving, so
  // another read that finds no workout doesn't navigate too.
  const ending = useRef(false);
  const historyCacheRef = useRef<{
    store: typeof app.store;
    ownerId: typeof app.ownerId;
    cache: ActiveWorkoutHistoryCache;
  } | null>(null);
  if (
    !historyCacheRef.current ||
    historyCacheRef.current.store !== app.store ||
    historyCacheRef.current.ownerId !== app.ownerId
  ) {
    historyCacheRef.current = {
      store: app.store,
      ownerId: app.ownerId,
      cache: createActiveWorkoutHistoryCache(),
    };
  }
  const historyCache = historyCacheRef.current.cache;

  const read = useCallback(
    () =>
      app.store.read((db) =>
        readActiveWorkout(db, app.ownerId, { historyCache }),
      ),
    [app, historyCache],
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
      }, notifyLoadError),
    [read],
  );
  // Focus and sync re-read too. No workout means it ended, so go back. Under
  // another screen this waits for focus, since back would close that screen.
  const check = useCallback(
    () =>
      read().then((v) => {
        if (v) return setView(v);
        void refreshActive();
        if (ending.current || !navigation.isFocused()) return;
        ending.current = true;
        leave();
      }, notifyLoadError),
    [read, leave, navigation, refreshActive],
  );
  useFocusEffect(
    useCallback(() => {
      // Another screen may have edited or deleted past workouts while this route was unfocused.
      historyCache.invalidate();
      void check();
    }, [check, historyCache]),
  );
  useEffect(
    () =>
      app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) {
          historyCache.invalidate();
          void check();
        }
      }),
    [app, check, historyCache],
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
      onEnding={(on) => {
        ending.current = on;
        if (!on) void check();
      }}
      onLeave={leave}
    />
  );
}
