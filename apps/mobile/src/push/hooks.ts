import { useFocusEffect } from "expo-router";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import type { PushCategory, PushSettings } from "@/account/client";
import { useAppStore } from "@/data/app-store";
import { accountApi } from "@/settings/account-api";
import { notify } from "@/settings/confirm";
import { useMounted } from "@/settings/hooks";
import {
  alwaysConnected,
  type ConnectionId,
  type ConnectionState,
} from "@/sync/connection";
import { PushNative } from "./native";

// Marks the screen in front. A screen opened on top mounts before the one below
// loses focus, so only the current owner may clear the visible workout.
let owner: symbol | null = null;

/** Keeps alerts about this workout quiet, and clears shown ones, while its screen is in front. */
export function useVisibleWorkout(id: string | null) {
  useFocusEffect(
    useCallback(() => {
      if (id === null) return;
      const mine = Symbol(id);
      owner = mine;
      const update = (state: unknown) => {
        if (owner === mine)
          PushNative.setVisibleWorkout(state === "active" ? id : null);
      };
      update(AppState.currentState);
      const sub = AppState.addEventListener("change", update);
      return () => {
        sub.remove();
        if (owner !== mine) return;
        owner = null;
        PushNative.setVisibleWorkout(null);
      };
    }, [id]),
  );
}

/**
 * While the notification list is in front it keeps alerts about you quiet,
 * since the list shows the same things as they come. It clears the ones from
 * before once a sync has brought what they're about. While syncing fails the
 * list can't show them, so then alerts come as usual. Returns whether the list
 * is the screen in front.
 */
export function useListInFront() {
  const { engine } = useAppStore().sync;
  const inFront = useRef(false);
  useFocusEffect(
    useCallback(() => {
      inFront.current = true;
      const { status } = engine.getState();
      let syncs = status !== "backoff" && status !== "blocked";
      const update = () =>
        PushNative.setListVisible(syncs && AppState.currentState === "active");
      update();
      const sub = AppState.addEventListener("change", update);
      const unsubscribe = engine.subscribe((e) => {
        if (e.type === "cycle_backoff" || e.type === "blocked") syncs = false;
        else if (e.type === "cycle_succeeded") syncs = true;
        else return;
        update();
        if (syncs && AppState.currentState === "active")
          PushNative.clearListed();
      });
      engine.trigger("online");
      return () => {
        sub.remove();
        unsubscribe();
        inFront.current = false;
        PushNative.setListVisible(false);
      };
    }, [engine]),
  );
  return inFront;
}

/** What a page waits behind. Anything else says nothing about why it isn't here. */
const KEEPS_IT_AWAY: ReadonlySet<ConnectionId> = new Set([
  "offline",
  "notfound",
  "silent",
  "error",
  "local",
  "appold",
  "serverold",
  "refused",
]);

/**
 * A tapped alert can open a workout or a friend this phone hasn't pulled yet.
 * While `missing`, asks for a sync, and only says it's really gone by returning
 * null once one has succeeded. Until then it returns why sync can't bring it,
 * or "loading".
 */
export function useAwaitingSync(
  missing: boolean,
  refresh: () => Promise<void>,
): "loading" | ConnectionState | null {
  const { engine, connection } = useAppStore().sync;
  const state = useSyncExternalStore(connection.subscribe, connection.get);
  // Which read was waited for, so another one on the same screen waits too.
  const [waitedFor, setWaitedFor] = useState<unknown>(null);
  // The web preview never syncs, so there is nothing to wait for.
  const waited = waitedFor === refresh || connection === alwaysConnected;
  useEffect(() => {
    if (!missing || waited) return;
    let active = true;
    const unsubscribe = engine.subscribe((e) => {
      if (e.type === "cycle_succeeded")
        void refresh().then(() => {
          if (active) setWaitedFor(() => refresh);
        });
    });
    // Not "manual_refresh": that also repeats what the server refused, which is for a person to ask.
    engine.trigger("online");
    return () => {
      active = false;
      unsubscribe();
    };
  }, [engine, missing, waited, refresh]);
  if (!missing || waited) return null;
  return state && KEEPS_IT_AWAY.has(state.id) ? state : "loading";
}

export type PushState =
  | { kind: "loading"; allowed: boolean }
  /** This phone, or this server, has no push. */
  | { kind: "unavailable"; reason: "platform" | "server" }
  | { kind: "error"; message: string }
  | { kind: "ready"; allowed: boolean; categories: PushSettings["categories"] };

// Settings and its Friends page each have the hook, so they share this: a page that
// reads the server right after a switch on the other waits for that save.
let saving: Promise<void> = Promise.resolve();

/** What the notification settings show and do. */
export function usePushSettings() {
  const app = useAppStore();
  const mounted = useMounted();
  const [state, setState] = useState<PushState>(() =>
    PushNative.supported
      ? { kind: "loading", allowed: PushNative.isAllowed() }
      : { kind: "unavailable", reason: "platform" },
  );

  const lastLoad = useRef(0);
  const load = useCallback(() => {
    if (!PushNative.supported) return;
    const mine = ++lastLoad.current;
    void saving
      .then(() => accountApi(app.session).getPushSettings())
      .then((r) => {
        // A slow reply must not replace a newer one.
        if (!mounted.current || mine !== lastLoad.current) return;
        if (!r.ok) {
          return setState(
            r.kind === "not_found"
              ? { kind: "unavailable", reason: "server" }
              : { kind: "error", message: r.message },
          );
        }
        setState(
          r.settings.enabled
            ? {
                kind: "ready",
                allowed: PushNative.isAllowed(),
                categories: r.settings.categories,
              }
            : { kind: "unavailable", reason: "server" },
        );
      });
  }, [app.session, mounted]);

  // Coming back from Android's settings may have changed the permission.
  useEffect(() => {
    load();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active")
        setState((p) =>
          p.kind === "ready" || p.kind === "loading"
            ? { ...p, allowed: PushNative.isAllowed() }
            : p,
        );
    });
    return () => sub.remove();
  }, [load]);

  const allow = async () => {
    const allowed = await PushNative.ask();
    if (mounted.current)
      setState((p) => (p.kind === "ready" ? { ...p, allowed } : p));
    if (allowed) await app.push.refresh(true);
  };

  /** Switches at once, and shows what the server has if it refuses. */
  const setCategory = (category: PushCategory, on: boolean) => {
    setState((p) =>
      p.kind === "ready"
        ? { ...p, categories: { ...p.categories, [category]: on } }
        : p,
    );
    // One at a time, so the last tap is also the last one saved.
    saving = saving.then(async () => {
      const r = await accountApi(app.session).setPushCategory(category, on);
      if (r.ok) return;
      // It waits for the saves after this one.
      if (mounted.current) load();
      // Also after you leave the page, or the switch would be back without a word.
      // Not after you sign out, when it's no longer about your account.
      if (mounted.current || r.kind !== "unauthorized")
        notify("Couldn't change notifications", r.message);
    });
    return saving;
  };

  return { state, reload: load, allow, setCategory };
}
