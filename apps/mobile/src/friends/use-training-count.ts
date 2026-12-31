import { readFriendsOverview, type SqlDatabase } from "@lite/core";
import { useHiddenFriends } from "./actions";
import { useFocusedRead } from "./use-focused-read";
import { useIsLive } from "./use-is-live";

const readTraining = async (db: SqlDatabase, nowMs: number) =>
  (await readFriendsOverview(db, { nowMs })).friends
    .filter((f) => f.activity.kind === "training_now")
    .map((f) => f.owner.userId);

/** How many friends train now. Null until that's known, and while it may be out of date. */
export function useTrainingCount(): number | null {
  // It's an extra, so a failed read shows nothing and doesn't alert.
  const { data, era } = useFocusedRead(readTraining, {
    errorTitle: "Couldn't load friends",
    failsOnPage: true,
    clockMs: 30_000,
  });
  const hidden = useHiddenFriends();
  const live = useIsLive(era);
  return data && live ? data.filter((id) => !hidden.has(id)).length : null;
}
