// The running workout, as the rest of the app sees it. The rest timer lives
// here instead of on the workout screen, so you can walk away from the bar,
// look at a friend's lift, and still feel the knock when rest is up.
import { type RestPhase, type RestTimer, restState } from "@lite/core";
import { useEffect, useReducer, useRef, useSyncExternalStore } from "react";
import { Haptic } from "@/ui/haptic";
import {
  hideRestNotification,
  showRestNotification,
} from "@/ui/rest-notification";

export interface Running {
  workoutId: string;
  exercise: string;
  equipment: string | null;
  grams: number;
  reps: number;
  done: number;
  total: number;
}

export interface Session {
  /** You stepped away from the workout. It hangs on the rail until you pull it back. */
  parked: boolean;
  // shortcut: in memory, so restarting the app drops the rest timer. Persist endsAt if that matters on a phone.
  rest: RestTimer | null;
  running: Running | null;
}

let session: Session = { parked: false, rest: null, running: null };
const listeners = new Set<() => void>();

export function setSession(patch: Partial<Session>): void {
  const next = { ...session, ...patch };
  if (
    next.parked === session.parked &&
    next.rest === session.rest &&
    JSON.stringify(next.running) === JSON.stringify(session.running)
  )
    return;
  session = next;
  for (const l of listeners) l();
}

export const getSession = () => session;

export function useSession(): Session {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSession,
    getSession,
  );
}

/** Re-renders four times a second while a rest runs. */
export function useRest(timer: RestTimer | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!timer) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [timer]);
  return timer ? restState(timer, Date.now()) : null;
}

/**
 * Plays one haptic per phase change of the same timer and keeps the
 * lock-screen notification on the current phase. Mounted once, at the root,
 * so it works from every screen. A new or adjusted timer only reposts.
 */
export function RestKeeper(): null {
  const { rest } = useSession();
  const phase = useRest(rest)?.phase;
  const shown = useRef<{ timer: RestTimer; phase: RestPhase } | null>(null);
  useEffect(() => {
    if (!rest || !phase) {
      if (shown.current) hideRestNotification();
      shown.current = null;
      return;
    }
    const prev = shown.current;
    if (prev?.timer === rest && prev.phase === phase) return;
    if (prev?.timer === rest) phase === "over" ? Haptic.over() : Haptic.ready();
    shown.current = { timer: rest, phase };
    showRestNotification(rest, phase);
  }, [rest, phase]);
  // The timer lives in memory, so a notification still up at mount was left by a killed app.
  useEffect(() => {
    hideRestNotification();
    return hideRestNotification;
  }, []);
  return null;
}
