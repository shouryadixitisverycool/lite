import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import type { PushCategory, PushSettings } from "@/account/client";
import { useAppStore } from "@/data/app-store";
import { accountApi } from "@/settings/account-api";
import { notify } from "@/settings/confirm";
import { useMounted } from "@/settings/hooks";
import { PushNative } from "./native";

/** Keeps alerts about this workout quiet, and clears shown ones, while its screen is in front. */
export function useVisibleWorkout(id: string) {
  useFocusEffect(
    useCallback(() => {
      const update = (state: unknown) =>
        PushNative.setVisibleWorkout(state === "active" ? id : null);
      update(AppState.currentState);
      const sub = AppState.addEventListener("change", update);
      return () => {
        sub.remove();
        PushNative.setVisibleWorkout(null);
      };
    }, [id]),
  );
}

// Long enough for a slow connection, short enough that "gone" still shows up.
const ARRIVAL_TIMEOUT_MS = 10_000;

/**
 * A tapped alert can open a workout this phone hasn't pulled yet. While
 * `missing`, asks for a sync and returns true until one succeeds, so the screen
 * can wait before saying the workout is gone. Offline it gives up after a while.
 */
export function useAwaitingWorkout(
  missing: boolean,
  refresh: () => Promise<void>,
): boolean {
  const { engine } = useAppStore().sync;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!missing || waited) return;
    let active = true;
    const done = () => {
      if (active) setWaited(true);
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
  | { kind: "loading" }
  /** This phone, or this server, has no push. */
  | { kind: "unavailable"; reason: "platform" | "server" }
  | { kind: "error"; message: string }
  | { kind: "ready"; allowed: boolean; categories: PushSettings["categories"] };

/** What the notification settings show and do. */
export function usePushSettings() {
  const app = useAppStore();
  const mounted = useMounted();
  const [state, setState] = useState<PushState>(() =>
    PushNative.supported
      ? { kind: "loading" }
      : { kind: "unavailable", reason: "platform" },
  );

  const load = useCallback(() => {
    if (!PushNative.supported) return;
    void accountApi(app.session)
      .getPushSettings()
      .then((r) => {
        if (!mounted.current) return;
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
          p.kind === "ready" ? { ...p, allowed: PushNative.isAllowed() } : p,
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

  /** Switches at once and goes back if the server refuses. */
  const setCategory = async (category: PushCategory, on: boolean) => {
    const show = (value: boolean) =>
      setState((p) =>
        p.kind === "ready"
          ? { ...p, categories: { ...p.categories, [category]: value } }
          : p,
      );
    show(on);
    const r = await accountApi(app.session).setPushCategory(category, on);
    if (r.ok || !mounted.current) return;
    show(!on);
    notify("Couldn't change notifications", r.message);
  };

  return { state, reload: load, allow, setCategory };
}
