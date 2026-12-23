import { readAchievementsEarnedByWorkout } from "@lite/core";
import { useEffect, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { biggestFirst, type Reached } from "./logic";

/** How long the summary waits for the answer. Then it shows, and the plates join it when they come. */
const WAIT_MS = 600;

// In memory only, so the moment can't come back when the app or the workout is opened again.
let finishedId: string | null = null;

/** Called once a finish is saved. The summary that opens next asks what it reached. */
export function justFinished(workoutId: string) {
  finishedId = workoutId;
}

function takeFinished(workoutId: string): boolean {
  const fresh = finishedId === workoutId;
  if (fresh) finishedId = null;
  return fresh;
}

/**
 * What the workout you just finished reached. The summary stays hidden while
 * `phase` is `waiting` or `moment`. The read starts once the summary has its
 * own data (`ready`), because reads run one at a time. A slow or failed one
 * leaves the summary as it is.
 */
export function useMoment(workoutId: string, ready: boolean) {
  const { store, ownerId } = useAppStore();
  const [fresh] = useState(() => takeFinished(workoutId));
  const [phase, setPhase] = useState<"waiting" | "moment" | "summary">(
    fresh ? "waiting" : "summary",
  );
  const [reached, setReached] = useState<Reached[]>([]);
  useEffect(() => {
    if (!fresh || !ready) return;
    let current = true;
    const showSummary = () => current && setPhase("summary");
    const timer = setTimeout(showSummary, WAIT_MS);
    store
      .read((db) =>
        readAchievementsEarnedByWorkout(db, {
          ownerId,
          workoutId,
          nowMs: Date.now(),
        }),
      )
      .then((added) => {
        if (!current) return;
        clearTimeout(timer);
        setReached(biggestFirst(added));
        setPhase((p) =>
          p === "waiting" && added.length > 0 ? "moment" : "summary",
        );
      }, showSummary);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [fresh, ready, store, ownerId, workoutId]);
  return { fresh, phase, reached, close: () => setPhase("summary") };
}
