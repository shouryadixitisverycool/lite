import type { RestPhase, RestTimer } from "@lite/core";

/** Posts the lock-screen rest timer for `phase`. Call it again at each phase change. */
export function showRestNotification(timer: RestTimer, phase: RestPhase): void;
export function hideRestNotification(): void;
/** Asks for notification permission where the platform needs it. */
export function askNotificationPermission(): void;
