// Pure rules for a timed set's stopwatch and typed time (docs/UI.md, "Timed sets"). Free of React Native so vitest runs them in Node.
import type { Uuid } from "@lite/core";
import { clockLabel } from "../friends/logic";
import { type PadState, padPress } from "../ui/stepper-logic";

/** The one running stopwatch. It holds a start time, never a counter, so it's right however long the app was away. */
export interface Stopwatch {
  workoutId: Uuid;
  setId: Uuid;
  /** Epoch ms when the time starts, after the countdown. */
  startedAt: number;
  /** Seconds the set was planned for, to vibrate at. Null without a plan. */
  targetS: number | null;
}

/** Seconds to get into position before the time starts. */
export const COUNTDOWN_S = 5;

/** The longest time a set can hold (data-model.md caps durationS at a day). */
export const MAX_TIME_S = 86_400;

export const startStopwatch = (
  workoutId: Uuid,
  setId: Uuid,
  nowMs: number,
  targetS: number | null,
): Stopwatch => ({
  workoutId,
  setId,
  startedAt: nowMs + COUNTDOWN_S * 1000,
  targetS,
});

export interface StopwatchState {
  /** 5 to 1 while getting into position, null once the time runs. */
  countdown: number | null;
  /** Whole seconds since the countdown ended. */
  seconds: number;
}

export function stopwatchState(
  { startedAt }: Stopwatch,
  nowMs: number,
): StopwatchState {
  if (nowMs < startedAt)
    return { countdown: Math.ceil((startedAt - nowMs) / 1000), seconds: 0 };
  const seconds = Math.floor((nowMs - startedAt) / 1000);
  return { countdown: null, seconds: Math.min(MAX_TIME_S, seconds) };
}

/** "0:42", "1:12", "1:02:05". Unlike `clockLabel`, it keeps its shape under a minute, so a running time doesn't jump. */
export const timeLabel = (seconds: number): string =>
  seconds < 60 ? `0:${String(seconds).padStart(2, "0")}` : clockLabel(seconds);

/** "1 minute 12 seconds", for screen readers. */
export function spokenTime(seconds: number): string {
  const parts = [
    [Math.floor(seconds / 3600), "hour"],
    [Math.floor((seconds % 3600) / 60), "minute"],
    [seconds % 60, "second"],
  ] as const;
  const said = parts
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${n} ${unit}${n === 1 ? "" : "s"}`);
  return said.join(" ") || "0 seconds";
}

/** "12 s longer" or "5 s shorter" than last time. Null when they match. */
export function timeDifference(seconds: number, last: number): string | null {
  if (seconds === last) return null;
  const by = clockLabel(Math.abs(seconds - last));
  return `${by} ${seconds > last ? "longer" : "shorter"}`;
}

/** One key on the pad while typing a time. The draft holds digits only, six at most ("10205" is 1:02:05). */
export function pressTimeKey(pad: PadState, key: string): PadState {
  const next = padPress(pad, key);
  return next.draft.length > 6 ? pad : next;
}

/** Typed digits as seconds, filled from the right: "110" is 1:10. "90" is 90 seconds. */
export function digitsToSeconds(digits: string): number {
  const n = Number(digits);
  return (
    Math.floor(n / 10_000) * 3600 + (Math.floor(n / 100) % 100) * 60 + (n % 100)
  );
}

/** The digits that type `seconds`: 72 is "112". */
export const secondsToDigits = (seconds: number): string =>
  String(Number(timeLabel(seconds).replaceAll(":", "")));

/** Digits as they're typed: "1" is "0:01", "90" is "0:90". */
export function digitsLabel(digits: string): string {
  const d = String(Number(digits)).padStart(3, "0");
  const hours = d.slice(0, -4);
  const minutes = d.slice(-4, -2);
  return `${hours ? `${hours}:` : ""}${minutes}:${d.slice(-2)}`;
}
