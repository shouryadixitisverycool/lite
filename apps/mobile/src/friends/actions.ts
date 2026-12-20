import { toggleReaction, type Uuid } from "@lite/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { type AppStore, useAppStore } from "@/data/app-store";
import { Haptic } from "@/ui/haptic";
import { acceptFriendInvite, getFriendInvite, unfriendUser } from "./client";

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
 * server, starts a sync so their rows go, then calls `onRemoved`. `removing`
 * is the user id being removed, for a busy state.
 */
export function useRemoveFriend(onRemoved: () => unknown) {
  const app = useAppStore();
  const [removing, setRemoving] = useState<Uuid | null>(null);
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
              setRemoving(owner.userId);
              void unfriendUser({
                session: app.session,
                userId: owner.userId,
              }).then((r) => {
                setRemoving(null);
                if (!r.ok)
                  return Alert.alert("Couldn't remove friend", r.message);
                app.sync.trigger("foreground");
                return onRemoved();
              });
            },
          },
        ],
      ),
    [app, onRemoved],
  );
  return { remove, removing };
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

/**
 * The display name of whoever made the invite, or null while loading or if
 * the lookup fails. Accepting never waits on it.
 */
export function useInviterName(token: string | null): string | null {
  const app = useAppStore();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    setName(null);
    if (!token) return;
    let live = true;
    void getFriendInvite({ session: app.session, token }).then((r) => {
      // Your own link keeps the plain title; accepting it explains why it fails.
      if (
        live &&
        r.ok &&
        r.inviter.displayName &&
        r.inviter.userId !== app.session.user.id
      )
        setName(r.inviter.displayName);
    });
    return () => {
      live = false;
    };
  }, [app.session, token]);
  return name;
}

/** "lite.example.com" from "https://lite.example.com". */
export function serverHost(serverUrl: string): string {
  return serverUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}
