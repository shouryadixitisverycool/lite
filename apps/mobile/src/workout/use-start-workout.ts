import { useRouter } from "expo-router";
import { useCallback, useRef } from "react";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { notify } from "@/settings/confirm";
import { useActiveWorkout } from "./active-workout";

/** Starts an empty workout and opens it. A second call while the first runs does nothing, and so does the start itself when a workout is already open. */
export function useStartWorkout(): () => Promise<void> {
  const app = useAppStore();
  const router = useRouter();
  const { refresh } = useActiveWorkout();
  const starting = useRef(false);
  return useCallback(async () => {
    if (starting.current) return;
    starting.current = true;
    try {
      await writeLocal(app, (tx) =>
        app.actions.startWorkout(
          tx,
          app.ownerId,
          app.newId(),
          new Date().toISOString(),
        ),
      );
      await refresh();
      router.push("/workout");
    } catch (e) {
      notify("Couldn't start workout", String(e));
    } finally {
      starting.current = false;
    }
  }, [app, router, refresh]);
}
