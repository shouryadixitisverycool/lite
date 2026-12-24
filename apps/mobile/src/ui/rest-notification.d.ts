import type { RestDirection, RestTimer } from "@lite/core";
import type { RestSettings } from "@/workout/rest-settings";

/** The side of a split set a rest belongs to, or null for an even set. Each has its own notification and alarm. */
export type RestSide = "left" | "right" | null;

/**
 * Puts the rest timer on the lock screen and sets the alarm for its next phase.
 * Each call replaces the one before for that side, and silences every side's alert. The alarm moves the
 * notification on by itself, and alerts when the app isn't in front. Returns true
 * when the notification vibrates for a phase that `began`, so the app needn't.
 */
export function showRestNotification(
  timer: RestTimer,
  direction: RestDirection,
  /** "Bench press, set 2", or "" when no set started the rest. */
  label: string,
  /** A phase just began with the app in front. A sound or a ring that goes on then comes from the notification. */
  began: boolean,
  side?: RestSide,
  /** Whether this side is lifted next. The other one doesn't alert when its rest is over. */
  upNext?: boolean,
): boolean;
/** How the notification alerts from now on, also while the app is closed. */
export function setRestAlerts(
  settings: Pick<
    RestSettings,
    "sound" | "vibration" | "longVibration" | "keepRinging"
  >,
): void;
/** True when Android 12 or 12L has exact alarms off for lite, so alerts can be late. */
export function exactAlarmsOff(): boolean;
/** Opens the system screen that allows them. */
export function openExactAlarmSettings(): void;
/** Takes this side's rest off the lock screen and cancels its alarm. */
export function hideRestNotification(side?: RestSide): void;
/** The same for every side. */
export function hideRestNotifications(): void;
/** Vibrates once at this time (epoch ms) if the app isn't in front then. Replaces the one before. */
export function setStartAlarm(at: number): void;
export function cancelStartAlarm(): void;
/**
 * Quiets other apps with lite's own Do Not Disturb. Calls, alarms and lite's own alerts get through.
 * Does nothing until the user allowed it. Call it again when the app comes to the front or leaves
 * it: it ends by itself an hour after the last call away from the front.
 */
export function setQuiet(on: boolean): void;
/** Only Android 11 and later can. */
export function quietSupported(): boolean;
/** The user allowed lite to use Do Not Disturb. */
export function quietAllowed(): boolean;
/** Opens the system screen that allows it. */
export function openQuietSettings(): void;
/** What Stop or "+1 min" on the notification did to a rest, all presses since the last one read. */
export interface RestChange {
  id: string;
  side: RestSide;
  startedAt: number;
  /** The end before each press. The change is about a rest with this start and one of these ends. */
  knownEnds: number[];
  /** The new end, or null after Stop. */
  endsAt: number | null;
}
/** The change that isn't acknowledged yet, also one from while the app was closed. */
export function readRestChange(side?: RestSide): RestChange | null;
/** Call once the change is saved. Until then it comes back after a restart. */
export function acknowledgeRestChange(change: RestChange): void;
/** Runs when a button is pressed while the app is open. Returns the unsubscribe. */
export function onRestChange(listener: () => void): () => void;
/** Asks for notification permission where the platform needs it. */
export function askNotificationPermission(): void;
