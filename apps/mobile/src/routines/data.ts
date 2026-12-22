import { type ReadRoutinesResult, readRoutines } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import type { PegSet } from "@/iron/pegs";
import { readRoutinePegs } from "@/iron/read-pegs";
import { notify } from "@/settings/confirm";
import { cycleChangedRows } from "@/sync/sync-loop";

export interface RoutineRows extends ReadRoutinesResult {
  /** Each routine's planned sets, for drawing it. */
  pegs: Record<string, PegSet[][]>;
}

export interface RoutineList {
  /** Undefined until the first read lands. */
  data: RoutineRows | undefined;
  /** The latest read's failure, until the next read starts. */
  error: string | null;
  refresh: () => Promise<void>;
}

/**
 * The user's folders and routines. Re-reads on focus (the editor may have
 * saved) and after a sync cycle that changed rows (another device edited a
 * routine). A failed first read is the screen's to show, with a retry; a
 * failed refresh after that alerts once until a read succeeds.
 */
export function useRoutineList(): RoutineList {
  const app = useAppStore();
  const [data, setData] = useState<RoutineRows>();
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const latest = useRef(0);
  const failing = useRef(false);
  const hasData = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const refresh = useCallback(() => {
    // A slow read must not overwrite a newer one.
    const ticket = ++latest.current;
    // A retry shows the spinner again, so the tap visibly does something.
    setError(null);
    return app.store
      .read(async (db) => ({
        ...(await readRoutines(db, { ownerId: app.ownerId })),
        pegs: await readRoutinePegs(db, app.ownerId),
      }))
      .then(
        (r) => {
          if (!live.current || ticket !== latest.current) return;
          failing.current = false;
          hasData.current = true;
          setData(r);
        },
        (e: unknown) => {
          if (!live.current || ticket !== latest.current) return;
          setError(String(e));
          // Before anything has loaded, the screen shows the error with a
          // retry. After, a failed refresh alerts once per failing streak.
          if (failing.current || !hasData.current) return;
          failing.current = true;
          notify("Couldn't refresh routines", String(e));
        },
      );
  }, [app]);
  useFocusEffect(
    useCallback(() => {
      void refresh();
      return app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) void refresh();
      });
    }, [app, refresh]),
  );
  return { data, error, refresh };
}
