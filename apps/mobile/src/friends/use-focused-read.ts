import type { SqlDatabase } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAppStore } from "@/data/app-store";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Alert } from "@/ui/alert";

/** Why nothing has been read yet. */
export interface ReadFailure {
  title: string;
  detail: string;
}

export interface FocusedRead<T> {
  /** Undefined until the first read lands. */
  data: T | undefined;
  /** Set while there is nothing to show because the read failed. */
  failure: ReadFailure | null;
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
 * while the app is active, if given. `rowsOnly` skips the cycles that only
 * push, one per logged set. When the first read fails, `failure` says
 * why so the page can offer another try; later failures alert once.
 * Re-runs whenever `read` changes, so keep it in a `useCallback`.
 */
export function useFocusedRead<T>(
  read: (db: SqlDatabase, nowMs: number) => Promise<T>,
  {
    errorTitle,
    clockMs,
    rowsOnly = false,
  }: { errorTitle: string; clockMs?: number; rowsOnly?: boolean },
): FocusedRead<T> {
  const app = useAppStore();
  const [state, setState] = useState<{ data: T; nowMs: number }>();
  const [failure, setFailure] = useState<ReadFailure | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const landed = useRef(false);
  const failing = useRef(false);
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
          landed.current = true;
          setFailure(null);
          setState({ data, nowMs });
        },
        (e: unknown) => {
          if (!mounted.current || ticket !== latest.current) return;
          if (!landed.current)
            return setFailure({ title: errorTitle, detail: String(e) });
          if (failing.current) return;
          failing.current = true;
          Alert.alert(errorTitle, String(e));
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
        if (rowsOnly ? cycleChangedRows(e) : e.type === "cycle_succeeded")
          void refresh();
      });
      return () => {
        stop();
        sub.remove();
        unsubscribe();
      };
    }, [app, refresh, clockMs, rowsOnly]),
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
    failure,
    nowMs: state?.nowMs ?? 0,
    refresh,
    refreshing,
    onRefresh,
  };
}
