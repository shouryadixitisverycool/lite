import {
  type ExerciseItem,
  mergeExerciseCatalog,
  type StoredCustomExercise,
  type Uuid,
} from "@lite/core";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import type { ReadFailure } from "@/friends/use-focused-read";
import { cycleChangedRows } from "@/sync/sync-loop";
import { type ExerciseCatalogRows, readExerciseCatalog } from "./data";

export interface ExerciseCatalog {
  /** False until the first read finishes. */
  ready: boolean;
  /** Set while nothing has been read because the read failed. */
  failure: ReadFailure | null;
  /** Library plus custom exercises, archived ones included, A to Z. */
  items: readonly ExerciseItem[];
  custom: readonly StoredCustomExercise[];
  customById: ReadonlyMap<Uuid, StoredCustomExercise>;
  recentIds: readonly Uuid[];
  refresh(): Promise<void>;
}

const EMPTY: ExerciseCatalogRows = { custom: [], recentIds: [] };

/**
 * The seeded library merged with the user's custom exercises and recent
 * exercise ids. Re-reads when the screen gains focus (another screen may have
 * written) and after a sync cycle that brought rows.
 */
export function useExerciseCatalog(): ExerciseCatalog {
  const app = useAppStore();
  const [rows, setRows] = useState<ExerciseCatalogRows | null>(null);
  const [failure, setFailure] = useState<ReadFailure | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const refresh = useCallback(
    () =>
      app.store
        .read((db) => readExerciseCatalog(db, app.ownerId))
        .then(
          (r) => {
            if (!live.current) return;
            setFailure(null);
            setRows(r);
          },
          // Rows already on screen stay; the next focus or sync reads again.
          (e: unknown) => {
            if (live.current)
              setFailure({
                title: "Couldn't load exercises",
                detail: String(e),
              });
          },
        ),
    [app],
  );
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  useEffect(
    () =>
      app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) void refresh();
      }),
    [app, refresh],
  );
  const data = rows ?? EMPTY;
  const items = useMemo(
    () => mergeExerciseCatalog(data.custom, { includeArchived: true }),
    [data.custom],
  );
  const customById = useMemo(
    () => new Map(data.custom.map((e) => [e.id, e])),
    [data.custom],
  );
  return {
    ready: rows !== null,
    failure: rows === null ? failure : null,
    items,
    custom: data.custom,
    customById,
    recentIds: data.recentIds,
    refresh,
  };
}
