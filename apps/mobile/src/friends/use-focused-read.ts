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
   * A read has failed that `data` doesn't answer, going by `answers`. Stays
   * true until that changes, so data that was dropped doesn't come back in between.
   */
  outdated: boolean;
  /** A failed read left nothing to show. Only with `failsOnPage`. */
  failure: ReadFailure | null;
  /** The device clock when `data` was read. */
  nowMs: number;
  /** `sync.liveData.era()` when `data` was read, for `useIsLive`. */
  era: number | null;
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
 * One that also hides `outdated` data passes `answers`, which says whether data
 * is for what's picked now, so that failure goes on the page too.
 * Re-runs whenever `read` changes, so keep it in a `useCallback`.
 */
export function useFocusedRead<T>(
  read: (db: SqlDatabase, nowMs: number) => Promise<T>,
  {
    errorTitle,
    clockMs,
    failsOnPage = false,
    answers,
  }: {
    errorTitle: string;
    clockMs?: number;
    failsOnPage?: boolean;
    answers?: (data: T) => boolean;
  },
): FocusedRead<T> {
  const app = useAppStore();
  const [state, setState] = useState<{
    data: T;
    nowMs: number;
    era: number | null;
  }>();
  const [refreshing, setRefreshing] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const held = useRef<{ data: T } | null>(null);
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const { failureFor, onSuccess, onFailure } = useReadFailure(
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
    const era = app.sync.liveData.era();
    const ticket = ++latest.current;
    return app.store
      .read((db) => read(db, nowMs))
      .then(
        (data) => {
          if (!mounted.current || ticket !== latest.current) return;
          onSuccess();
          held.current = { data };
          setOutdated(false);
          setState({ data, nowMs, era });
        },
        (e: unknown) => {
          if (!mounted.current || ticket !== latest.current) return;
          const old =
            held.current !== null &&
            answersRef.current?.(held.current.data) === false;
          setOutdated(old);
          onFailure(e, old);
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

  return {
    data: state?.data,
    outdated,
    failure: failureFor(refresh),
    nowMs: state?.nowMs ?? 0,
    era: state?.era ?? null,
    refresh,
    refreshing,
    onRefresh,
  };
}
