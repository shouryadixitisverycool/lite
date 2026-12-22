import type { SqlDatabase } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAppStore } from "@/data/app-store";
import type { ReadFailure } from "@/friends/use-focused-read";
import { notify } from "@/settings/confirm";
import { cycleChangedRows } from "@/sync/sync-loop";

export interface SelfRead<T> {
  /** Undefined until the first read lands. */
  data: T | undefined;
  /** Set while there is nothing to show because the read failed. */
  failure: ReadFailure | null;
  /** The device clock when `data` was read. */
  nowMs: number;
  refresh: () => Promise<void>;
}

/**
 * Reads your own rows while the screen is focused: on focus, when the app
 * comes back to the foreground, and after a sync cycle that changed rows
 * (`cycleChangedRows`), so a workout finished on another phone or a friend's
 * new 👏 shows. When the first read fails, `failure` says why so the page can
 * offer another try; later failures alert once until one succeeds. Keep `read` in a `useCallback`; a new one re-reads.
 */
export function useSelfRead<T>(
  read: (db: SqlDatabase, nowMs: number) => Promise<T>,
  errorTitle: string,
): SelfRead<T> {
  const app = useAppStore();
  const [state, setState] = useState<{ data: T; nowMs: number }>();
  const [failure, setFailure] = useState<ReadFailure | null>(null);
  const landed = useRef(false);
  const failing = useRef(false);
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
          notify(errorTitle, String(e));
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

  return { data: state?.data, failure, nowMs: state?.nowMs ?? 0, refresh };
}
