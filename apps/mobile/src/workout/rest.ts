import {
  type RestPhase,
  type RestTimer,
  restState,
  startRest,
} from "@lite/core";
import { useEffect, useReducer, useRef } from "react";
import { Haptic } from "@/ui/haptic";
import {
  hideRestNotification,
  showRestNotification,
} from "@/ui/rest-notification";

/** Rest detents under a drag, in seconds. */
export const REST_STEP_S = 15;

/** Moves the end of a rest by `seconds`. Moving it to now or earlier ends it. */
export function shiftRest(
  timer: RestTimer,
  seconds: number,
  nowMs: number,
): RestTimer {
  return { ...timer, endsAt: Math.max(nowMs, timer.endsAt + seconds * 1000) };
}

/** Seconds of rest left. 0 once the block is down. */
export function restLeft(timer: RestTimer | null, nowMs: number): number {
  return timer ? Math.max(0, (timer.endsAt - nowMs) / 1000) : 0;
}

/**
 * Plays the phase changes and keeps the lock-screen notification on the
 * current one. Runs once, above the router, so a rest keeps going wherever
 * you are in the app.
 */
export function useRestSignals(timer: RestTimer | null): void {
  const shown = useRef<{ timer: RestTimer; phase: RestPhase } | null>(null);
  useEffect(() => {
    if (!timer) {
      if (shown.current) hideRestNotification();
      shown.current = null;
      return;
    }
    let next: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const now = Date.now();
      const { phase } = restState(timer, now);
      const prev = shown.current;
      if (prev?.timer !== timer || prev.phase !== phase) {
        // The block landing, then two dull knocks once you've waited too long.
        if (prev?.timer === timer)
          phase === "ready" ? Haptic.land() : Haptic.phase();
        shown.current = { timer, phase };
        showRestNotification(timer, phase);
      }
      // One wake-up per phase, not a tick.
      const at =
        phase === "resting"
          ? timer.endsAt
          : phase === "ready"
            ? timer.endsAt + timer.readyMs
            : null;
      if (at !== null) next = setTimeout(check, Math.max(20, at - now));
    };
    check();
    return () => clearTimeout(next);
  }, [timer]);
  // The timer lives in memory, so a notification still up at mount was left by a killed app.
  useEffect(() => {
    hideRestNotification();
    return hideRestNotification;
  }, []);
}

/** The rest's state, re-rendering once a second, on the second, while it runs. */
export function useRestClock(timer: RestTimer | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!timer) return;
    let next: ReturnType<typeof setTimeout>;
    const run = () => {
      tick();
      const past = (((Date.now() - timer.endsAt) % 1000) + 1000) % 1000;
      next = setTimeout(run, 1000 - past + 5);
    };
    run();
    return () => clearTimeout(next);
  }, [timer]);
  if (!timer) return null;
  const now = Date.now();
  return { ...restState(timer, now), left: restLeft(timer, now) };
}

export { type RestTimer, startRest };
