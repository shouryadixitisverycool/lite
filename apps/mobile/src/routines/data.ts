import {
  type ReadRoutinesResult,
  readRoutines,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { notifyFailure } from "@/settings/failure";
import { cycleChangedRows } from "@/sync/sync-loop";
import { type RoutinePage, readRoutinePage } from "./page";

export interface RoutineRead<T> {
  /** Undefined until the first read lands. */
  data: T | undefined;
  /** The latest read failed. False again once the next one starts. */
  failed: boolean;
  refresh: () => Promise<void>;
}

const readList = (db: SqlDatabase, ownerId: Uuid) =>
  readRoutines(db, { ownerId });

/** The user's folders and routines. */
export const useRoutineList = (): RoutineRead<ReadRoutinesResult> =>
  useRoutineRead(readList);

/** The same with every routine's lifts and when you last did it, for the Routines page. */
export const useRoutinePage = (): RoutineRead<RoutinePage> =>
  useRoutineRead(readRoutinePage);

/**
 * Re-reads on focus (the editor may have
 * saved) and after a sync cycle that changed rows (another device edited a
 * routine). A failed first read is the screen's to show, with a retry; a
 * failed refresh after that alerts once until a read succeeds.
 */
function useRoutineRead<T>(
  /** Has to stay the same function. */
  read: (db: SqlDatabase, ownerId: Uuid) => Promise<T>,
): RoutineRead<T> {
  const app = useAppStore();
  const [data, setData] = useState<T>();
  const [failed, setFailed] = useState(false);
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
    setFailed(false);
    return app.store
      .read((db) => read(db, app.ownerId))
      .then(
        (r) => {
          if (!live.current || ticket !== latest.current) return;
          failing.current = false;
          hasData.current = true;
          setData(r);
        },
        (e: unknown) => {
          if (!live.current || ticket !== latest.current) return;
          setFailed(true);
          // Before anything has loaded, the screen shows the error with a
          // retry. After, a failed refresh alerts once per failing streak.
          if (!hasData.current)
            return console.warn("Couldn't load routines", e);
          if (failing.current) return;
          failing.current = true;
          notifyFailure(
            "Couldn't refresh routines",
            e,
            "What you see may be out of date.",
          );
        },
      );
  }, [app, read]);
  useFocusEffect(
    useCallback(() => {
      void refresh();
      return app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) void refresh();
      });
    }, [app, refresh]),
  );
  return { data, failed, refresh };
}
