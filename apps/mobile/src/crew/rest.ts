// The rest timer lives outside every screen, so you can walk out of a workout,
// look at a friend, and it keeps running. It drives the haptics and the lock
// screen by itself; screens only read it.
import {
  type RestPhase,
  type RestTimer,
  restState,
  startRest,
} from "@lite/core";
import { useSyncExternalStore } from "react";
import { Haptic } from "@/ui/haptic";
import {
  hideRestNotification,
  showRestNotification,
} from "@/ui/rest-notification";

export interface Rest {
  phase: RestPhase;
  label: string;
  /** What's left of the rest, 1 to 0. Stays 0 once it's up. */
  left: number;
}

let timer: RestTimer | null = null;
let total = 1;
let now: Rest | null = null;
let clock: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function read(): Rest | null {
  if (!timer) return null;
  const ms = Date.now();
  return {
    ...restState(timer, ms),
    left: Math.max(0, Math.min(1, (timer.endsAt - ms) / total)),
  };
}

function update() {
  const next = read();
  if (next?.phase !== now?.phase) {
    if (next && timer) showRestNotification(timer, next.phase);
    else hideRestNotification();
    if (now && next) Haptic.phase();
  }
  if (next?.label === now?.label && next?.phase === now?.phase) return;
  now = next;
  for (const fn of listeners) fn();
}

function set(next: RestTimer | null) {
  timer = next;
  if (clock !== null) clearInterval(clock);
  clock = next ? setInterval(update, 250) : null;
  // A moved end time needs a new notification, even in the same phase.
  if (next && now)
    showRestNotification(next, restState(next, Date.now()).phase);
  update();
}

export const rest = {
  start(seconds: number) {
    total = seconds * 1000;
    // A new rest isn't a phase change of the old one, so it doesn't buzz.
    now = null;
    set(startRest(Date.now(), seconds));
  },
  /** Moves the end by some seconds. Past zero ends the rest. */
  add(seconds: number) {
    if (!timer) return;
    const ms = Date.now();
    const base = Math.max(timer.endsAt, ms);
    const endsAt = base + seconds * 1000;
    if (endsAt <= ms) return set(null);
    total = Math.max(total, endsAt - ms);
    set({ ...timer, endsAt });
  },
  stop() {
    set(null);
  },
};

export function useRest(): Rest | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => now,
    () => now,
  );
}
