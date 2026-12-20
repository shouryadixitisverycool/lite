import { toggleReaction, type Uuid } from "@lite/core";
import { useCallback, useRef } from "react";
import { Alert } from "react-native";
import { type AppStore, useAppStore } from "@/data/app-store";
import { Haptic } from "@/ui/haptic";
import { acceptFriendInvite } from "./client";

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
