import { useRouter } from "expo-router";
import { useCallback } from "react";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { notifyFailure } from "@/settings/failure";
import { useActiveWorkout } from "./active-workout";
import { startOnce } from "./start-once";

/** Starts an empty workout and opens it. When one is already open, it opens that one. */
export function useStartWorkout(): () => Promise<void> {
  const app = useAppStore();
  const router = useRouter();
  const { refresh } = useActiveWorkout();
  return useCallback(
    () =>
      startOnce(async () => {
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
          notifyFailure("Couldn't start workout", e);
        }
      }),
    [app, router, refresh],
  );
}
