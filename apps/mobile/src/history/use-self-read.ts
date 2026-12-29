import type { SqlDatabase } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAppStore } from "@/data/app-store";
import { type ReadFailure, useReadFailure } from "@/data/use-read-failure";
import { cycleChangedRows } from "@/sync/sync-loop";

export interface SelfRead<T> {
  /** Undefined until the first read lands. */
  data: T | undefined;
  /** The first read failed. Only with `failsOnPage`. */
  failure: ReadFailure | null;
  /** The device clock when `data` was read. */
  nowMs: number;
  refresh: () => Promise<void>;
}

/**
 * Reads your own rows while the screen is focused: on focus, when the app
 * comes back to the foreground, and after a sync cycle that changed rows
 * (`cycleChangedRows`), so a workout finished on another phone or a friend's
 * new 👏 shows. A failing read alerts once until
 * one succeeds. A full page sets `failsOnPage` and shows `failure` when the
 * first read fails. Keep `read` in a `useCallback`; a new one re-reads.
 */
export function useSelfRead<T>(
  read: (db: SqlDatabase, nowMs: number) => Promise<T>,
  errorTitle: string,
  { failsOnPage = false }: { failsOnPage?: boolean } = {},
): SelfRead<T> {
  const app = useAppStore();
  const [state, setState] = useState<{ data: T; nowMs: number }>();
  const { failed, onSuccess, onFailure, reset } = useReadFailure(
    errorTitle,
    failsOnPage,
  );
  // A slow read from an older `read` must not overwrite a newer one.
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
          setState({ data, nowMs });
        },
        (e: unknown) => {
          if (!mounted.current || ticket !== latest.current) return;
          onFailure(e);
        },
      );
  }, [app, read, onSuccess, onFailure]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      const unsubscribe = app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) void refresh();
      });
      // Back from the background, possibly on a new day: "today" moves.
      const sub = AppState.addEventListener("change", (s) => {
        if (s === "active") void refresh();
      });
      return () => {
        unsubscribe();
        sub.remove();
      };
    }, [app, refresh]),
  );

  const retry = () => {
    reset();
    void refresh();
  };

  return {
    data: state?.data,
    failure: failed ? { title: errorTitle, retry } : null,
    nowMs: state?.nowMs ?? 0,
    refresh,
  };
}
