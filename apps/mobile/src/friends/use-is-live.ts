import { useSyncExternalStore } from "react";
import { useAppStore } from "@/data/app-store";

/**
 * Whether what a screen read is still what friends are doing. `readIn` is
 * `sync.liveData.era()` from just before the read, so rows from before a lost
 * connection don't count as live again until they've been read again.
 */
export function useIsLive(readIn: number | null): boolean {
  const { liveData } = useAppStore().sync;
  const era = useSyncExternalStore(liveData.subscribe, liveData.era);
  return era !== null && era === readIn;
}
