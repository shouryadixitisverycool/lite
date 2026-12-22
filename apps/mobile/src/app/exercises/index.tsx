import type { ExerciseItem } from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useRef } from "react";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import { Library } from "@/exercises/library";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { Alert } from "@/ui/alert";
import { Haptic } from "@/ui/haptic";

/**
 * The library. With `workoutId` a tap adds the exercise to that workout and
 * goes back to it. Without, a tap opens its details.
 */
export default function ExercisesScreen() {
  const app = useAppStore();
  const router = useRouter();
  const { workoutId } = useLocalSearchParams<{ workoutId?: string }>();
  const catalog = useExerciseCatalog();
  const adding = useRef(false);

  const openDetails = useCallback(
    (item: ExerciseItem) =>
      router.push({
        pathname: "/exercises/[id]",
        params: workoutId ? { id: item.id, workoutId } : { id: item.id },
      }),
    [router, workoutId],
  );
  const pick = useCallback(
    (item: ExerciseItem) => {
      // Archived ones can't go in a workout until they're unarchived, which the details screen offers.
      if (!workoutId || item.archived) return openDetails(item);
      if (adding.current) return;
      adding.current = true;
      writeLocal(app, (tx) =>
        app.actions.addExercise(tx, workoutId, item.id, {
          entryId: app.newId(),
          setId: app.newId(),
        }),
      ).then(
        (added) => {
          if (!added) {
            alertWorkoutFinished();
            router.dismissTo("/");
            return;
          }
          Haptic.land();
          router.back();
        },
        (e: unknown) => {
          adding.current = false;
          Alert.alert("Couldn't add the exercise", String(e));
        },
      );
    },
    [app, router, workoutId, openDetails],
  );
  return (
    <Library
      catalog={catalog}
      onPick={pick}
      onInfo={workoutId ? openDetails : undefined}
      hint={workoutId ? "Adds it to the workout" : "Shows details"}
      onCreate={(name) =>
        router.push({
          pathname: "/exercises/edit",
          params: { ...(workoutId && { workoutId }), ...(name && { name }) },
        })
      }
    />
  );
}
