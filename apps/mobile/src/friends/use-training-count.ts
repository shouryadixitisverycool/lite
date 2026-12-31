import { readFriendsOverview, type SqlDatabase } from "@lite/core";
import { useHiddenFriends } from "./actions";
import { useFocusedRead } from "./use-focused-read";
import { useIsLive } from "./use-is-live";

const FAILED = "Couldn't load friends";

/** It's an extra in the middle of a workout, so a failed read shows nothing and never alerts. */
const readTraining = async (db: SqlDatabase, nowMs: number) => {
  try {
    const { friends } = await readFriendsOverview(db, { nowMs });
    return friends
      .filter((f) => f.activity.kind === "training_now")
      .map((f) => f.owner.userId);
  } catch (e) {
    console.warn(FAILED, e);
    return null;
  }
};

/** How many friends train now. Null until that's known, and while it may be out of date. */
export function useTrainingCount(): number | null {
  const { data, era } = useFocusedRead(readTraining, {
    errorTitle: FAILED,
    clockMs: 30_000,
  });
  const hidden = useHiddenFriends();
  const live = useIsLive(era);
  return data && live ? data.filter((id) => !hidden.has(id)).length : null;
}
