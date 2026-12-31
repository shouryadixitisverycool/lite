import {
  type Achievement,
  readAchievements,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "@/data/app-store";
import type { ReadFailure } from "@/data/use-read-failure";
import { useHiddenFriends } from "@/friends/actions";
import { useFocusedRead } from "@/friends/use-focused-read";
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
  failure: ReadFailure | null;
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
  // Not useSelfRead: a friend who removes you arrives without any changed rows.
  const { data, failure, nowMs } = useFocusedRead(read, {
    errorTitle: "Couldn't load achievements",
    failsOnPage: true,
  });
  return {
    data: friendId && removedIds.has(friendId) ? null : data,
    failure,
    nowMs,
  };
}

/**
 * What an older workout reached. Read after its page has drawn, since it goes
 * through your whole history, and again each time the page reads. `readKey` is
 * new each time it does, and null for no read. Empty before the first sync is
 * done.
 */
export function useReachedBefore(workoutId: Uuid, readKey: unknown): Reached[] {
  const { store, ownerId } = useAppStore();
  const [reached, setReached] = useState<Reached[]>([]);
  useEffect(() => {
    if (!readKey) return;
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
  }, [readKey, store, ownerId, workoutId]);
  return reached;
}

/** Long enough for Home to draw, and for a run of syncs to end in one read. */
const READ_AFTER_MS = 500;

/**
 * Your achievements, read after Home has drawn since they go through your whole
 * history. `readKey` is new each time Home reads. Null until the first read
 * lands, and before the first sync is done.
 */
export function useLateAchievements(
  readKey: unknown,
): readonly Achievement[] | null {
  const { store, ownerId } = useAppStore();
  const [list, setList] = useState<readonly Achievement[] | null>(null);
  useEffect(() => {
    if (!readKey) return;
    let current = true;
    const timer = setTimeout(() => {
      store
        .read(async (db) =>
          (await firstSyncDone(db))
            ? readAchievements(db, { ownerId, nowMs: Date.now() })
            : null,
        )
        .then(
          (l) => current && setList(l),
          // Home is fine without them, and an old count may no longer be true.
          () => current && setList(null),
        );
    }, READ_AFTER_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [store, ownerId, readKey]);
  return list;
}
