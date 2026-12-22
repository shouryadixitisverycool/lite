import type { RestDirection, RestTimer } from "@lite/core";

/**
 * Puts the rest timer on the lock screen, without a vibration, and sets the
 * alarm for its next phase. Each call replaces the one before. The alarm moves
 * the notification on by itself, and vibrates when the app isn't in front.
 */
export function showRestNotification(
  timer: RestTimer,
  direction: RestDirection,
  /** "Bench press, set 2", or "" when no set started the rest. */
  label: string,
): void;
/** Takes the rest timer off the lock screen and cancels its alarm. */
export function hideRestNotification(): void;
/** Vibrates once at this time (epoch ms) if the app isn't in front then. Replaces the one before. */
export function setStartAlarm(at: number): void;
export function cancelStartAlarm(): void;
/** What Stop or "+1 min" on the notification did to a rest, all presses since the last one read. */
export interface RestChange {
  id: string;
  startedAt: number;
  /** The end before each press. The change is about a rest with this start and one of these ends. */
  knownEnds: number[];
  /** The new end, or null after Stop. */
  endsAt: number | null;
}
/** The change that isn't acknowledged yet, also one from while the app was closed. */
export function readRestChange(): RestChange | null;
/** Call once the change is saved. Until then it comes back after a restart. */
export function acknowledgeRestChange(change: RestChange): void;
/** Runs when a button is pressed while the app is open. Returns the unsubscribe. */
export function onRestChange(listener: () => void): () => void;
/** Asks for notification permission where the platform needs it. */
export function askNotificationPermission(): void;
