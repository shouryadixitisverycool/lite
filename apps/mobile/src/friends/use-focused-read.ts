import type { SqlDatabase } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAppStore } from "@/data/app-store";
import { type ReadFailure, useReadFailure } from "@/data/use-read-failure";
import { Haptic } from "@/ui/haptic";

export interface FocusedRead<T> {
  /** Undefined until the first read lands. */
  data: T | undefined;
  /**
   * A newer `read` than the one `data` came from has failed. Stays true until
   * a read succeeds, so data that was dropped doesn't come back in between.
   */
  outdated: boolean;
  /** The first read failed. Only with `failsOnPage`. */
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
 * while the app is active, if given. A read that keeps failing alerts once. A
 * full page sets `failsOnPage` and shows `failure` when the first read fails.
 * Re-runs whenever `read` changes, so keep it in a `useCallback`.
 */
export function useFocusedRead<T>(
  read: (db: SqlDatabase, nowMs: number) => Promise<T>,
  {
    errorTitle,
    clockMs,
    failsOnPage = false,
  }: { errorTitle: string; clockMs?: number; failsOnPage?: boolean },
): FocusedRead<T> {
  const app = useAppStore();
  const [state, setState] = useState<{ data: T; nowMs: number }>();
  const [refreshing, setRefreshing] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const dataFrom = useRef<unknown>(null);
  const { failed, onSuccess, onFailure, reset } = useReadFailure(
    errorTitle,
    failsOnPage,
  );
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
          onSuccess();
          dataFrom.current = read;
          setOutdated(false);
          setState({ data, nowMs });
        },
        (e: unknown) => {
          if (!mounted.current || ticket !== latest.current) return;
          setOutdated(dataFrom.current !== read);
          onFailure(e);
        },
      );
  }, [app, read, onSuccess, onFailure]);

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
    Haptic.tick();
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

  const retry = () => {
    reset();
    void refresh();
  };

  return {
    data: state?.data,
    outdated,
    failure: failed ? { title: errorTitle, retry } : null,
    nowMs: state?.nowMs ?? 0,
    refresh,
    refreshing,
    onRefresh,
  };
}
