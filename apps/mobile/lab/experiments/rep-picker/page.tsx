// The workout route (src/app/workout.tsx) with another picker in its deck.
import { useFocusEffect, useRouter } from "expo-router";
import { type ComponentType, useCallback, useEffect, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { forgetGlFailure, glFailed } from "@/stage/gl-support";
import { notifyLoadError } from "@/workout/active-workout";
import { readActiveWorkout, type WorkoutView } from "@/workout/read-workout";
import { useSwitch } from "../../state";
import { RepPicker, type RepPickerProps } from "./picker";
import { WorkoutScreen } from "./workout-screen";

export function RepPickerPage({
  picker,
}: {
  picker: ComponentType<RepPickerProps>;
}) {
  const app = useAppStore();
  const router = useRouter();
  const catalog = useExerciseCatalog();
  const [view, setView] = useState<WorkoutView | null>(null);
  const flat = useSwitch("weight") === "flat";
  // The app's own way to say that this phone has no 3D.
  useEffect(() => {
    if (flat) glFailed("the lab's switch");
    else forgetGlFailure();
    return forgetGlFailure;
  }, [flat]);

  const refresh = useCallback(
    () =>
      app.store
        .read((db) => readActiveWorkout(db, app.ownerId))
        .then((v) => {
          if (v) setView(v);
        }, notifyLoadError),
    [app],
  );
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  if (!view || !catalog.ready) return null;
  return (
    <RepPicker value={picker}>
      <WorkoutScreen
        key={view.id}
        view={view}
        refresh={refresh}
        catalog={catalog}
        onEnding={() => {}}
        onLeave={() =>
          router.canGoBack() ? router.back() : router.replace("/")
        }
      />
    </RepPicker>
  );
}
