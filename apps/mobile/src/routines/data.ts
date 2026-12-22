import { type ReadRoutinesResult, readRoutines } from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Alert } from "@/ui/alert";

export interface RoutineList {
  /** Undefined until the first read lands. */
  data: ReadRoutinesResult | undefined;
  refresh: () => Promise<void>;
}

/**
 * The user's folders and routines. Re-reads on focus (the editor may have
 * saved) and after a sync cycle that changed rows (another device edited a
 * routine). A failed refresh alerts once until a read succeeds.
 */
export function useRoutineList(): RoutineList {
  const app = useAppStore();
  const [data, setData] = useState<ReadRoutinesResult>();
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
    return app.store
      .read((db) => readRoutines(db, { ownerId: app.ownerId }))
      .then(
        (r) => {
          if (!live.current || ticket !== latest.current) return;
          failing.current = false;
          hasData.current = true;
          setData(r);
        },
        (e: unknown) => {
          if (!live.current || ticket !== latest.current) return;
          // Folders only fill the editor's menu, so a first read that fails
          // stays quiet. After that, one alert per failing streak.
          if (failing.current || !hasData.current) return;
          failing.current = true;
          Alert.alert("Couldn't refresh routines", String(e));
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
  return { data, refresh };
}
