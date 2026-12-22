import type { RestDirection, RestTimer } from "@lite/core";

/**
 * Puts the rest timer on the lock screen, without a vibration, and sets the
 * alarm for its next phase. Each call replaces the one before. The alarm moves
 * the notification on by itself, and vibrates when the app isn't in front.
 */
export function showRestNotification(
  timer: RestTimer,
  direction: RestDirection,
): void;
/** Takes the rest timer off the lock screen and cancels its alarm. */
export function hideRestNotification(): void;
/** Vibrates once at this time (epoch ms) if the app isn't in front then. Replaces the one before. */
export function setStartAlarm(at: number): void;
export function cancelStartAlarm(): void;
/** Asks for notification permission where the platform needs it. */
export function askNotificationPermission(): void;
