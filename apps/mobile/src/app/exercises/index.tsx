import type { ExerciseItem } from "@lite/core";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useRef } from "react";
import { Finder } from "@/crew/finder";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { notify } from "@/settings/confirm";
import { Haptic } from "@/ui/haptic";

/** Every exercise. Opened from a workout, a tap adds it; from the leaderboard, a tap ranks it. */
export default function ExercisesScreen() {
  const app = useAppStore();
  const router = useRouter();
  const { workoutId, muscle, board } = useLocalSearchParams<{
    workoutId?: string;
    muscle?: string;
    board?: string;
  }>();
  const catalog = useExerciseCatalog();
  const adding = useRef(false);

  const details = (item: ExerciseItem) =>
    router.push({
      pathname: "/exercises/[id]",
      params: workoutId ? { id: item.id, workoutId } : { id: item.id },
    });
  const pick = (item: ExerciseItem) => {
    if (board)
      return router.dismissTo({
        pathname: "/leaderboards",
        params: { exerciseId: item.id },
      } as unknown as Href);
    if (!workoutId || item.archived) return details(item);
    // The list stays tappable until the workout is back, so guard the write.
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
        Haptic.confirm();
        router.dismissTo("/workout" as Href);
      },
      (e: unknown) => {
        adding.current = false;
        notify("Couldn't add the exercise", String(e));
      },
    );
  };
  return (
    <Finder
      catalog={catalog}
      startMuscle={muscle}
      onPick={pick}
      verb={
        board
          ? "Ranks everyone on it"
          : workoutId
            ? "Adds it to the workout"
            : "Opens it"
      }
      onInfo={workoutId || board ? details : undefined}
      onCreate={
        board
          ? undefined
          : (name) =>
              router.push({
                pathname: "/exercises/edit",
                params: {
                  ...(workoutId && { workoutId }),
                  ...(name && { name }),
                },
              })
      }
    />
  );
}
