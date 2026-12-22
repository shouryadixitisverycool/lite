import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

// One listener for the whole app, since every pressable asks.
let reduceMotion: boolean | null = null;
const listeners = new Set<() => void>();
let stop = () => {};

function update(next: boolean) {
  reduceMotion = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    AccessibilityInfo.isReduceMotionEnabled().then(update, () => update(true));
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      update,
    );
    stop = () => sub.remove();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

/** Whether the system asks for less motion: null until it answers, then its last known answer. */
export const useReduceMotion = (): boolean | null =>
  useSyncExternalStore(
    subscribe,
    () => reduceMotion,
    () => reduceMotion,
  );
