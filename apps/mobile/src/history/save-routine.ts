import {
  EmptySourceWorkoutError,
  SourceWorkoutNotFoundError,
  saveFriendWorkoutAsRoutine,
  type Uuid,
} from "@lite/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { routineSavedMessage } from "@/friends/stats";
import { notify } from "@/settings/confirm";
import { notifyFailure } from "@/settings/failure";
import { Haptic } from "@/ui/haptic";

/**
 * "Save as routine" for one of your own workouts. Core's
 * `saveFriendWorkoutAsRoutine` takes any local workout: it copies the done
 * sets, keeps your own custom exercises as they are, and trims to the routine
 * limits. A second tap while it saves is ignored.
 */
export function useSaveAsRoutine(workoutId: Uuid) {
  const app = useAppStore();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const save = useCallback(
    (name: string) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setSaving(true);
      void writeLocal(app, (tx) =>
        saveFriendWorkoutAsRoutine(tx, app.writer, app.db, {
          ownerId: app.ownerId,
          sourceWorkoutId: workoutId,
          routineId: app.newId(),
          name,
          nextId: app.newId,
        }),
      )
        .then(
          (result) => {
            if (!mounted.current) return;
            Haptic.confirm();
            notify("Saved as routine", routineSavedMessage(name, result));
          },
          (e: unknown) => {
            if (!mounted.current) return;
            if (e instanceof EmptySourceWorkoutError)
              notify(
                "Nothing to save",
                "This workout has no done sets to turn into a routine.",
              );
            else if (e instanceof SourceWorkoutNotFoundError)
              notify("Workout not found", "It was deleted.");
            else notifyFailure("Couldn't save routine", e);
          },
        )
        .finally(() => {
          inFlight.current = false;
          if (mounted.current) setSaving(false);
        });
    },
    [app, workoutId],
  );

  return { save, saving };
}
