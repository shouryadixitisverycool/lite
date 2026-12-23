import {
  type Achievement,
  readAchievements,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends } from "@/friends/actions";
import { useSelfRead } from "@/history/use-self-read";
import { type Reached, reachedBy } from "./logic";

/** Until the first sync is done, nothing about your history is final. */
async function firstSyncDone(db: SqlDatabase): Promise<boolean> {
  const meta = await db.get<{ done: number }>(
    "SELECT first_sync_done AS done FROM sync_meta WHERE id = 1",
  );
  return meta?.done === 1;
}

interface AchievementsOf {
  list: Achievement[];
  /** The friend's name, or null when they are yours. */
  friend: string | null;
  synced: boolean;
}

/** Your achievements, or a friend's. `data` is null for someone who isn't a friend. */
export function useAchievements(userId: Uuid | undefined): {
  data: AchievementsOf | null | undefined;
  nowMs: number;
} {
  const { ownerId } = useAppStore();
  const removedIds = useHiddenFriends();
  const friendId = userId === ownerId ? undefined : userId;
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number): Promise<AchievementsOf | null> => {
      const friend = friendId
        ? await db.get<{ name: string }>(
            "SELECT display_name AS name FROM owners WHERE user_id = ? AND self = 0",
            [friendId],
          )
        : null;
      if (friendId && !friend) return null;
      return {
        list: await readAchievements(db, {
          ownerId: friendId ?? ownerId,
          nowMs,
        }),
        friend: friend?.name ?? null,
        synced: await firstSyncDone(db),
      };
    },
    [ownerId, friendId],
  );
  const { data, nowMs } = useSelfRead(read, "Couldn't load achievements");
  return { data: friendId && removedIds.has(friendId) ? null : data, nowMs };
}

/**
 * What an older workout reached. Read once its page has drawn (`ready`), since
 * it goes through your whole history. Empty before the first sync is done, and
 * when the read fails.
 */
export function useReachedBefore(workoutId: Uuid, ready: boolean): Reached[] {
  const { store, ownerId } = useAppStore();
  const [reached, setReached] = useState<Reached[]>([]);
  useEffect(() => {
    if (!ready) return;
    let current = true;
    store
      .read(async (db) =>
        (await firstSyncDone(db))
          ? readAchievements(db, { ownerId, nowMs: Date.now() })
          : [],
      )
      .then(
        (list) => current && setReached(reachedBy(list, workoutId)),
        () => {},
      );
    return () => {
      current = false;
    };
  }, [ready, store, ownerId, workoutId]);
  return reached;
}
