// Whether the screen in front has a bar at the thumb, so the way back to a
// running workout can sit above it instead of on it.
import { useIsFocused } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";

const bars = new Set<object>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const fn of listeners) fn();
};

/** Says a bar is there while this screen is in front. */
export function useDock(on: boolean) {
  const focused = useIsFocused();
  useEffect(() => {
    if (!on || !focused) return;
    const bar = {};
    bars.add(bar);
    tell();
    return () => {
      bars.delete(bar);
      tell();
    };
  }, [on, focused]);
}

export const useDocked = (): boolean =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => bars.size > 0,
  );
