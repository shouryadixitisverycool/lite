import type { SqlDatabase } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAppStore } from "@/data/app-store";
import { notify } from "@/settings/confirm";

export interface FocusedRead<T> {
  /** Undefined until the first read lands. */
  data: T | undefined;
  /** Why the last read failed, or null. Show it when there's no `data`. */
  error: string | null;
  /** The device clock when `data` was read. */
  nowMs: number;
  refresh: () => Promise<void>;
  /** Pull to refresh: runs a sync cycle, then re-reads. */
  refreshing: boolean;
  onRefresh: () => void;
}

/**
 * Reads local rows while the screen is focused: on focus, after every sync
 * cycle (so a friend's pulled sets or an unfriend show), and every `clockMs`
 * while the app is active, if given. A first read that fails sets
 * `error`; later ones alert once.
 * Re-runs whenever `read` changes, so keep it in a `useCallback`.
 */
export function useFocusedRead<T>(
  read: (db: SqlDatabase, nowMs: number) => Promise<T>,
  { errorTitle, clockMs }: { errorTitle: string; clockMs?: number },
): FocusedRead<T> {
  const app = useAppStore();
  const [state, setState] = useState<{ data: T; nowMs: number }>();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failing = useRef(false);
  const loaded = useRef(false);
  // A slow read from an older `read` (a range the user already left) must
  // not overwrite a newer one.
  const latest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(() => {
    const nowMs = Date.now();
    const ticket = ++latest.current;
    return app.store
      .read((db) => read(db, nowMs))
      .then(
        (data) => {
          if (!mounted.current || ticket !== latest.current) return;
          failing.current = false;
          loaded.current = true;
          setError(null);
          setState({ data, nowMs });
        },
        (e: unknown) => {
          if (failing.current || !mounted.current || ticket !== latest.current)
            return;
          failing.current = true;
          setError(String(e));
          // With nothing to show yet, the screen says it instead.
          if (loaded.current) notify(errorTitle, String(e));
        },
      );
  }, [app, read, errorTitle]);

  useFocusEffect(
    useCallback(() => {
      let timer: ReturnType<typeof setInterval> | null = null;
      const start = () => {
        void refresh();
        if (clockMs !== undefined && AppState.currentState === "active")
          timer ??= setInterval(() => void refresh(), clockMs);
      };
      const stop = () => {
        if (timer !== null) clearInterval(timer);
        timer = null;
      };
      start();
      const sub = AppState.addEventListener("change", (s) =>
        s === "active" ? start() : stop(),
      );
      const unsubscribe = app.sync.engine.subscribe((e) => {
        if (e.type === "cycle_succeeded") void refresh();
      });
      return () => {
        stop();
        sub.remove();
        unsubscribe();
      };
    }, [app, refresh, clockMs]),
  );

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const onRefresh = () => {
    setRefreshing(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .then(() => {
        if (mounted.current) return refreshRef.current();
      })
      .finally(() => {
        if (mounted.current) setRefreshing(false);
      });
  };

  return {
    data: state?.data,
    nowMs: state?.nowMs ?? 0,
    error,
    refresh,
    refreshing,
    onRefresh,
  };
}
