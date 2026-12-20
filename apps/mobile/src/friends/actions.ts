import { toggleReaction, type Uuid } from "@lite/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { type AppStore, useAppStore } from "@/data/app-store";
import { Haptic } from "@/ui/haptic";
import { acceptFriendInvite, unfriendUser } from "./client";

export interface ReactionTarget {
  targetOwnerId: Uuid;
  workoutId: Uuid;
  setId: Uuid;
}

/**
 * Returns a function that toggles your reaction on a friend's set in one
 * local transaction, then marks sync dirty and calls `onChanged` to re-read.
 * A second tap on the same set while the first is saving is dropped.
 */
export function useToggleReaction(onChanged: () => unknown) {
  const app = useAppStore();
  const saving = useRef(new Set<Uuid>());
  return useCallback(
    (target: ReactionTarget) => {
      if (saving.current.has(target.setId)) return;
      saving.current.add(target.setId);
      void app.store
        .transaction((tx) =>
          toggleReaction(tx, app.writer, { ownerId: app.ownerId, ...target }),
        )
        .then(
          ({ reacted }) => {
            if (reacted) Haptic.confirm();
            else Haptic.tick();
            app.sync.trigger("local_write");
            return onChanged();
          },
          (e: unknown) => Alert.alert("Couldn't save reaction", String(e)),
        )
        .finally(() => saving.current.delete(target.setId));
    },
    [app, onChanged],
  );
}

/**
 * Returns `remove(owner)`, which asks for confirmation, unfriends on the
 * server, starts a sync so the local owners list drops them, then calls
 * `onRemoved` if the screen is still open. `removing` holds the user ids with
 * a request in flight, for busy states.
 *
 * `waitForSync` (default true) holds the busy state and `onRemoved` until that
 * sync finishes, for a list that would otherwise redraw the friend with an
 * enabled Remove button. A screen that leaves on removal passes false: waiting
 * would let it repaint as "no longer available" first.
 */
export function useRemoveFriend(
  onRemoved: () => unknown,
  { waitForSync = true }: { waitForSync?: boolean } = {},
) {
  const app = useAppStore();
  const [removing, setRemoving] = useState<ReadonlySet<Uuid>>(new Set());
  // Removed on the server but maybe still in the local owners list: the pull
  // that drops them can fail or wait out a backoff. Lists hide these.
  const [removed, setRemoved] = useState<ReadonlySet<Uuid>>(new Set());
  const inFlight = useRef(new Set<Uuid>());
  // The request outlives the screen if you leave mid-way. Navigating then
  // would act on whatever screen you're on now.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const settle = useCallback((userId: Uuid) => {
    inFlight.current.delete(userId);
    setRemoving(new Set(inFlight.current));
  }, []);
  const remove = useCallback(
    (owner: { userId: Uuid; displayName: string }) =>
      Alert.alert(
        `Remove ${owner.displayName}?`,
        "You'll stop seeing each other's workouts. To be friends again, one of you sends a new invite.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Remove",
            style: "destructive",
            onPress: () => {
              if (inFlight.current.has(owner.userId)) return;
              inFlight.current.add(owner.userId);
              setRemoving(new Set(inFlight.current));
              void (async () => {
                const r = await unfriendUser({
                  session: app.session,
                  userId: owner.userId,
                });
                // not_friends: an earlier request already did it.
                if (!r.ok && r.kind !== "not_friends") {
                  settle(owner.userId);
                  if (mounted.current)
                    Alert.alert("Couldn't remove friend", r.message);
                  return;
                }
                // Until a pull drops them from owners, they'd still be listed.
                setRemoved((prev) => new Set(prev).add(owner.userId));
                const synced = app.sync.engine.requestCycle("manual_refresh");
                if (waitForSync) await synced;
                settle(owner.userId);
                if (mounted.current) await onRemoved();
              })();
            },
          },
        ],
      ),
    [app, onRemoved, settle, waitForSync],
  );
  /** Call with the friends a read found. Ids it no longer has stop being hidden. */
  const syncRemoved = useCallback((present: readonly Uuid[]) => {
    setRemoved((prev) => {
      const still = [...prev].filter((id) => present.includes(id));
      return still.length === prev.size ? prev : new Set(still);
    });
  }, []);
  return { remove, removing, removed, syncRemoved };
}

/** Accepts a friend invite token and starts a sync, so the new friend's rows arrive right away. */
export async function acceptInvite(app: AppStore, token: string) {
  const result = await acceptFriendInvite({ session: app.session, token });
  if (result.ok) {
    app.sync.trigger("foreground");
    void app.sync.engine.requestCycle("manual_refresh");
  }
  return result;
}

/** "lite.example.com" from "https://lite.example.com". */
export function serverHost(serverUrl: string): string {
  return serverUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}
