import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { PushSettings } from "@/account/client";
import { useAppStore } from "@/data/app-store";
import { accountApi } from "@/settings/account-api";
import { notify } from "@/settings/confirm";
import { useMounted } from "@/settings/hooks";
import { foundMix, keepMix, tryMix } from "./levels";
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
      engine.trigger("manual_refresh");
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

// Long enough for a slow connection, short enough that "gone" still shows up.
const ARRIVAL_TIMEOUT_MS = 10_000;

/**
 * A tapped alert can open a workout or a friend this phone hasn't pulled yet.
 * While `missing`, asks for a sync and returns true until one succeeds, so the
 * screen can wait before saying it's gone. Offline it gives up after a while.
 */
export function useAwaitingSync(
  missing: boolean,
  refresh: () => Promise<void>,
): boolean {
  const { engine } = useAppStore().sync;
  // Which read was waited for, so another one on the same screen waits too.
  const [waitedFor, setWaitedFor] = useState<unknown>(null);
  const waited = waitedFor === refresh;
  useEffect(() => {
    if (!missing || waited) return;
    let active = true;
    const done = () => {
      if (active) setWaitedFor(() => refresh);
    };
    const timer = setTimeout(done, ARRIVAL_TIMEOUT_MS);
    const unsubscribe = engine.subscribe((e) => {
      if (e.type === "cycle_succeeded") void refresh().then(done);
    });
    engine.trigger("manual_refresh");
    return () => {
      active = false;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [engine, missing, waited, refresh]);
  return missing && !waited;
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

  // With the taps the server hasn't answered yet.
  const shown = useRef<PushSettings["categories"]>({});
  const lastLoad = useRef(0);
  const loading = useRef(false);
  const load = useCallback(
    async (again = false) => {
      if (!PushNative.supported) return;
      const mine = ++lastLoad.current;
      const stale = () => !mounted.current || mine !== lastLoad.current;
      loading.current = true;
      let before: Promise<void>;
      let r: Awaited<
        ReturnType<ReturnType<typeof accountApi>["getPushSettings"]>
      >;
      do {
        before = saving;
        await before;
        r = await accountApi(app.session).getPushSettings();
        // A slow reply must not replace a newer one.
        if (stale()) return;
        // After a tap in the meantime, on any page, it may be the old answer.
      } while (before !== saving);
      loading.current = false;
      if (!r.ok) {
        if (again) return;
        return setState(
          r.kind === "not_found"
            ? { kind: "unavailable", reason: "server" }
            : { kind: "error", message: r.message },
        );
      }
      const { enabled, categories } = r.settings;
      if (enabled) {
        shown.current = categories;
        foundMix(app.ownerId, categories);
      }
      setState(
        enabled
          ? { kind: "ready", allowed: PushNative.isAllowed(), categories }
          : { kind: "unavailable", reason: "server" },
      );
    },
    [app.session, app.ownerId, mounted],
  );

  // Settings loads again when this changes, so it must stay the same one.
  const reload = useCallback(() => void load(), [load]);

  // While you were away Android's settings may have changed the permission, and
  // another phone the choices. If the server can't say, the ones here stay.
  useEffect(() => {
    void load();
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") return;
      setState((p) =>
        p.kind === "ready" || p.kind === "loading"
          ? { ...p, allowed: PushNative.isAllowed() }
          : p,
      );
      if (!loading.current) void load(true);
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
  const setCategories = (changes: PushSettings["categories"]) => {
    const show = (categories: PushSettings["categories"]) => {
      shown.current = categories;
      if (mounted.current)
        setState((p) => (p.kind === "ready" ? { ...p, categories } : p));
    };
    show({ ...shown.current, ...changes });
    const answered = tryMix(app.ownerId, shown.current);
    // One at a time, so the last tap is also the last one saved.
    const mine = saving.then(async () => {
      const r = await accountApi(app.session).setPushCategories(changes);
      if (r.ok) {
        // What the server has, as another phone may have changed something too.
        // And only now, so a mix it refused can't replace yours.
        keepMix(app.ownerId, r.settings.categories);
        answered();
        if (saving === mine) show(r.settings.categories);
        return;
      }
      answered();
      // It waits for the saves after this one.
      if (mounted.current) void load();
      // Also after you leave the page, or the switch would be back without a word.
      // Not after you sign out, when it's no longer about your account.
      if (mounted.current || r.kind !== "unauthorized")
        notify("Couldn't change notifications", r.message);
    });
    saving = mine;
    return mine;
  };

  return { state, reload, allow, setCategories };
}
