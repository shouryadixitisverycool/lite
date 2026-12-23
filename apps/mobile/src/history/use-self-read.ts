import type { SqlDatabase } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAppStore } from "@/data/app-store";
import { notify } from "@/settings/confirm";
import { cycleChangedRows } from "@/sync/sync-loop";

export interface SelfRead<T> {
  /** Undefined until the first read lands. */
  data: T | undefined;
  /** Why the last read failed, or null. Show it when there's no `data`. */
  error: string | null;
  /** The device clock when `data` was read. */
  nowMs: number;
  refresh: () => Promise<void>;
}

/**
 * Reads your own rows while the screen is focused: on focus, when the app
 * comes back to the foreground, and after a sync cycle that changed rows
 * (`cycleChangedRows`), so a workout finished on another phone or a friend's
 * new 👏 shows. A first read that
 * fails sets `error`; later ones alert once until one succeeds. Keep `read` in a `useCallback`; a new one re-reads.
 */
export function useSelfRead<T>(
  read: (db: SqlDatabase, nowMs: number) => Promise<T>,
  errorTitle: string,
): SelfRead<T> {
  const app = useAppStore();
  const [state, setState] = useState<{ data: T; nowMs: number }>();
  const [error, setError] = useState<string | null>(null);
  const failing = useRef(false);
  const loaded = useRef(false);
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

  return { data: state?.data, error, nowMs: state?.nowMs ?? 0, refresh };
}
