// The running workout, as the rest of the app sees it. The rest timer lives
// here instead of on the workout screen, so you can walk away from the bar,
// look at a friend's lift, and still feel the knock when rest is up.
import { type RestPhase, type RestTimer, restState } from "@lite/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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
  /** The exercise and set you picked, so you come back to the same bar. Without a set it means that exercise's next one, and null follows the workout. */
  at: { entryId: string; setId: string | null } | null;
}

let session: Session = { parked: false, rest: null, running: null, at: null };
const listeners = new Set<() => void>();

export function setSession(patch: Partial<Session>): void {
  const next = { ...session, ...patch };
  if (
    next.parked === session.parked &&
    next.rest === session.rest &&
    next.at === session.at &&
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

/** What a screen reader calls each phase. The digits flip to dark on light, or back, once rest is up. */
export const REST_NAMES: Record<RestPhase, string> = {
  resting: "Resting",
  ready: "Ready",
  over: "Rest over",
};

/** Looks four times a second while a rest runs, and re-renders when the clock shows something new. */
export function useRest(timer: RestTimer | null) {
  const [, show] = useState("");
  useEffect(() => {
    if (!timer) return;
    const id = setInterval(() => {
      const { phase, label } = restState(timer, Date.now());
      show(`${phase} ${label}`);
    }, 250);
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
