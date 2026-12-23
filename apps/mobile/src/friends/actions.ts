import { type ReactionEmoji, toggleReaction, type Uuid } from "@lite/core";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Alert } from "react-native";
import { type AppStore, useAppStore } from "@/data/app-store";
import type { SyncLoop } from "@/sync/sync-loop";
import { Haptic } from "@/ui/haptic";
import { acceptFriendInvite, getFriendInvite, unfriendUser } from "./client";

export interface ReactionTarget {
  targetOwnerId: Uuid;
  workoutId: Uuid;
  /** Null for the whole workout. */
  setId: Uuid | null;
  /** Your own emoji again takes it back, another one replaces it. */
  emoji: ReactionEmoji;
}

/**
 * Returns a function that toggles your reaction on a friend's workout or set
 * in one local transaction, then marks sync dirty and calls `onChanged` to
 * re-read. A second tap on the same one while the first is saving is dropped.
 */
export function useToggleReaction(onChanged: () => unknown) {
  const app = useAppStore();
  const saving = useRef(new Set<Uuid>());
  return useCallback(
    (target: ReactionTarget) => {
      const key = target.setId ?? target.workoutId;
      if (saving.current.has(key)) return;
      saving.current.add(key);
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
        .finally(() => saving.current.delete(key));
    },
    [app, onChanged],
  );
}

/**
 * Friends removed on the server whose drop may not have reached the local
 * owners list yet: the pull after the DELETE can fail or wait out a backoff.
 * One set per sync session, shared by every screen, so a removal on the
 * workout screen also hides the friend on the friends list underneath.
 *
 * An id stops being hidden in two steps. A sync cycle that started after its
 * removal succeeds: that pull's owners list is the server's, so the local
 * data has caught up (if they're in it, they added you back). Then a list
 * read that started after that cycle lands, so the screen never shows the
 * friend from a read older than the pull. Accepting their invite on this
 * device ends the hide at once.
 */
interface HiddenFriends {
  /** For each hidden id, how many cycles had started when its DELETE worked. */
  removedAt: Map<Uuid, number>;
  /** Hidden ids a successful pull has caught up with, until a list re-reads. */
  caughtUp: Set<Uuid>;
  cyclesStarted: number;
  snapshot: ReadonlySet<Uuid>;
  listeners: Set<() => void>;
}

const hiddenBySync = new WeakMap<SyncLoop, HiddenFriends>();

function publish(h: HiddenFriends) {
  h.snapshot = new Set([...h.removedAt.keys(), ...h.caughtUp]);
  for (const listener of h.listeners) listener();
}

function hiddenFriends(sync: SyncLoop): HiddenFriends {
  const existing = hiddenBySync.get(sync);
  if (existing) return existing;
  const h: HiddenFriends = {
    removedAt: new Map(),
    caughtUp: new Set(),
    cyclesStarted: 0,
    snapshot: new Set(),
    listeners: new Set(),
  };
  // Lives as long as the session's engine. Cycles run one at a time, so the
  // one that succeeds is the latest started. Moving an id to caughtUp leaves
  // the snapshot's contents the same, so nothing needs to re-render.
  sync.engine.subscribe((e) => {
    if (e.type === "cycle_started") h.cyclesStarted += 1;
    if (e.type !== "cycle_succeeded") return;
    for (const [id, at] of h.removedAt) {
      if (at < h.cyclesStarted) {
        h.removedAt.delete(id);
        h.caughtUp.add(id);
      }
    }
  });
  hiddenBySync.set(sync, h);
  return h;
}

function hideRemovedFriend(sync: SyncLoop, userId: Uuid) {
  const h = hiddenFriends(sync);
  h.caughtUp.delete(userId);
  h.removedAt.set(userId, h.cyclesStarted);
  publish(h);
}

function unhideFriend(sync: SyncLoop, userId: Uuid) {
  const h = hiddenFriends(sync);
  const had = h.removedAt.delete(userId);
  if (h.caughtUp.delete(userId) || had) publish(h);
}

/**
 * For a list about to read friends: returns a function to call once that read
 * has landed in state. It ends the hide for friends a pull had caught up with
 * before the read started, since the read reflects that pull.
 */
export function beginFriendsRead(sync: SyncLoop): () => void {
  const h = hiddenFriends(sync);
  const caughtUp = [...h.caughtUp];
  return () => {
    let changed = false;
    for (const id of caughtUp) changed = h.caughtUp.delete(id) || changed;
    if (changed) publish(h);
  };
}

/** Friends removed on the server that lists should hide for now. */
export function useHiddenFriends(): ReadonlySet<Uuid> {
  const app = useAppStore();
  const h = hiddenFriends(app.sync);
  return useSyncExternalStore(
    useCallback(
      (onChange: () => void) => {
        h.listeners.add(onChange);
        return () => h.listeners.delete(onChange);
      },
      [h],
    ),
    () => h.snapshot,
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
                hideRemovedFriend(app.sync, owner.userId);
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
  return { remove, removing };
}

/** Accepts a friend invite token and starts a sync, so the new friend's rows arrive right away. */
export async function acceptInvite(app: AppStore, token: string) {
  const result = await acceptFriendInvite({ session: app.session, token });
  if (result.ok) {
    // Friends again: don't keep hiding them while a pull catches up.
    unhideFriend(app.sync, result.friend.userId);
    app.sync.trigger("foreground");
    void app.sync.engine.requestCycle("manual_refresh");
  }
  return result;
}

/** Every friend invite token is 32 random bytes in base64url (docs/sync/push-pull.md). */
const INVITE_TOKEN_LENGTH = 43;

/**
 * Whoever made the invite, or null while loading or if
 * the lookup fails. Accepting never waits on it. A token of the wrong length
 * is never looked up, so typing a code by hand makes one request, not one per key.
 */
export function useInviter(
  token: string | null,
): { userId: Uuid; displayName: string } | null {
  const app = useAppStore();
  const [inviter, setInviter] = useState<{
    userId: Uuid;
    displayName: string;
  } | null>(null);
  useEffect(() => {
    setInviter(null);
    if (token?.length !== INVITE_TOKEN_LENGTH) return;
    let live = true;
    void getFriendInvite({ session: app.session, token }).then((r) => {
      // Your own link keeps the plain title; accepting it explains why it fails.
      if (
        live &&
        r.ok &&
        r.inviter.displayName &&
        r.inviter.userId !== app.session.user.id
      )
        setInviter(r.inviter);
    });
    return () => {
      live = false;
    };
  }, [app.session, token]);
  return inviter;
}

/** "lite.example.com" from "https://lite.example.com". */
export function serverHost(serverUrl: string): string {
  return serverUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}
