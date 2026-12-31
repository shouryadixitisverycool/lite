import { readSelfHome, type SqlDatabase } from "@lite/core";
import { useCallback } from "react";
import { useAppStore } from "@/data/app-store";
import { useSelfRead } from "@/history/use-self-read";

/** What both versions show. A file with a longer name than one letter isn't a version. */
export function useHome() {
  const { ownerId } = useAppStore();
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readSelfHome(db, { ownerId, nowMs, calendarDays: 7 }),
    [ownerId],
  );
  return useSelfRead(read, "Couldn't load the week");
}
