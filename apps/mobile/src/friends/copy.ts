import {
  ActiveWorkoutExistsError,
  copyFriendWorkoutToActiveWorkout,
  EmptySourceWorkoutError,
  SourceWorkoutNotFoundError,
  saveFriendWorkoutAsRoutine,
  type Uuid,
} from "@lite/core";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { toWorkout } from "@/scene/to-workout";
import { useOnTop } from "@/space/use-on-top";
import { Alert } from "@/ui/alert";
import { Haptic } from "@/ui/haptic";
import { routineSavedMessage } from "./stats";

type Busy = "copy" | "routine" | null;

/** The alert for a copy or save that core refused, or null for anything unexpected. */
export function refusalAlert(
  e: unknown,
): { title: string; message: string; toWorkout: boolean } | null {
  if (e instanceof ActiveWorkoutExistsError)
    return {
      title: "You're already in a workout",
      message:
        "Finish your current workout before copying this one, so nothing you've logged gets mixed in.",
      toWorkout: true,
    };
  if (e instanceof EmptySourceWorkoutError)
    return {
      title: "Nothing to copy yet",
      message: "This workout has no finished sets.",
      toWorkout: false,
    };
  if (e instanceof SourceWorkoutNotFoundError)
    return {
      title: "Workout not found",
      message: "It was deleted, or you're no longer friends.",
      toWorkout: false,
    };
  return null;
}

/**
 * Copy Workout and Save as Routine for a friend's workout. Each runs in one
 * store transaction, with the app's RN-safe uuidv7 generator for new rows,
 * then marks sync dirty so the copy and any cloned custom exercises push.
 * A second tap while one is saving is ignored.
 */
export function useCopyFriendWorkout(workoutId: Uuid) {
  const app = useAppStore();
  const router = useRouter();
  const [busy, setBusy] = useState<Busy>(null);
  const inFlight = useRef(false);
  const onTop = useOnTop();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(
    async <T>(kind: Exclude<Busy, null>, fn: () => Promise<T>) => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setBusy(kind);
      try {
        return { value: await fn() };
      } catch (e) {
        if (!mounted.current) return null;
        const refusal = refusalAlert(e);
        if (refusal === null)
          Alert.alert(
            kind === "copy" ? "Couldn't copy workout" : "Couldn't save routine",
            String(e),
          );
        else
          Alert.alert(
            refusal.title,
            refusal.message,
            refusal.toWorkout
              ? [
                  { text: "Not now", style: "cancel" },
                  {
                    text: "Go to workout",
                    onPress: () => router.dismissTo(toWorkout()),
                  },
                ]
              : undefined,
          );
        return null;
      } finally {
        inFlight.current = false;
        if (mounted.current) setBusy(null);
      }
    },
    [router],
  );

  const copy = useCallback(
    () =>
      void run("copy", () =>
        writeLocal(app, (tx) =>
          copyFriendWorkoutToActiveWorkout(tx, app.writer, app.db, {
            ownerId: app.ownerId,
            sourceWorkoutId: workoutId,
            workoutId: app.newId(),
            startedAt: new Date().toISOString(),
            nextId: app.newId,
          }),
        ),
      ).then((r) => {
        if (!r) return;
        Haptic.confirm();
        // The workout screen is home. Pop back to it rather than stacking a second one.
        if (onTop()) router.dismissTo("/");
      }),
    [app, onTop, router, run, workoutId],
  );

  const saveRoutine = useCallback(
    (name: string) =>
      void run("routine", () =>
        writeLocal(app, (tx) =>
          saveFriendWorkoutAsRoutine(tx, app.writer, app.db, {
            ownerId: app.ownerId,
            sourceWorkoutId: workoutId,
            routineId: app.newId(),
            name,
            nextId: app.newId,
          }),
        ),
      ).then((r) => {
        if (!r || !mounted.current) return;
        Haptic.confirm();
        Alert.alert("Saved as routine", routineSavedMessage(name, r.value));
      }),
    [app, run, workoutId],
  );

  return { copy, saveRoutine, busy };
}
