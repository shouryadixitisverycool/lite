// Whether this phone can draw 3D. Screens ask, and show their flat controls
// when it can't.
import { useSyncExternalStore } from "react";

let works = true;
const listeners = new Set<() => void>();

/** 3D failed. It stays off until the app restarts, so a screen doesn't flip back and forth. */
export function glFailed(error: unknown): void {
  if (!works) return;
  console.warn("3D is off", error);
  works = false;
  for (const l of listeners) l();
}

/** For tests, which share one app. */
export function forgetGlFailure(): void {
  works = true;
  for (const l of listeners) l();
}

/** For right now, when an answer comes in. To draw, use the hook. */
export const glWorks = (): boolean => works;

export const useGlWorks = (): boolean =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    glWorks,
    glWorks,
  );
