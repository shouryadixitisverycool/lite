import type { RestDirection, RestTimer } from "@lite/core";
import { requireOptionalNativeModule } from "expo";
import { DeviceEventEmitter, PermissionsAndroid, Platform } from "react-native";
import type { RestSettings } from "@/workout/rest-settings";
import { REST_STALE_MS } from "@/workout/saved-rest";
import type { RestChange, RestSide } from "./rest-notification";

// The local module in modules/rest-notification. Optional, so Expo Go and an unbuilt module just show no notification.
const native = requireOptionalNativeModule<{
  show(
    startedAt: number,
    endsAt: number,
    overAt: number,
    goneAt: number,
    countUp: boolean,
    label: string,
    began: boolean,
    side: string,
    upNext: boolean,
  ): boolean;
  setAlerts(
    sound: boolean,
    vibration: boolean,
    longVibration: boolean,
    keepRinging: boolean,
  ): void;
  exactAlarmsOff(): boolean;
  openExactAlarmSettings(): void;
  hide(side: string): void;
  setStartAlarm(at: number): void;
  cancelStartAlarm(): void;
  pendingChange(side: string): string;
  acknowledge(side: string, change: string): void;
}>("RestNotification");

/** Rest.kt names the sides the same, with "" for an even set. */
const nativeSide = (side: RestSide) => side ?? "";
const SIDES: readonly RestSide[] = [null, "left", "right"];

export function showRestNotification(
  timer: RestTimer,
  direction: RestDirection,
  label: string,
  began: boolean,
  side: RestSide = null,
  upNext = true,
): boolean {
  const overAt = timer.endsAt + timer.readyMs;
  const vibrates = native?.show(
    timer.startedAt,
    timer.endsAt,
    overAt,
    overAt + REST_STALE_MS,
    direction === "up",
    label,
    began,
    nativeSide(side),
    upNext,
  );
  return vibrates ?? false;
}

export function setRestAlerts({
  sound,
  vibration,
  longVibration,
  keepRinging,
}: Pick<
  RestSettings,
  "sound" | "vibration" | "longVibration" | "keepRinging"
>) {
  native?.setAlerts(sound, vibration, longVibration, keepRinging);
}

export const exactAlarmsOff = () => native?.exactAlarmsOff() ?? false;

export function openExactAlarmSettings() {
  native?.openExactAlarmSettings();
}

export function hideRestNotification(side: RestSide = null) {
  native?.hide(nativeSide(side));
}

export function hideRestNotifications() {
  for (const side of SIDES) hideRestNotification(side);
}

export function setStartAlarm(at: number) {
  native?.setStartAlarm(at);
}

export function cancelStartAlarm() {
  native?.cancelStartAlarm();
}

export function readRestChange(side: RestSide = null): RestChange | null {
  const id = native?.pendingChange(nativeSide(side));
  return id ? { ...JSON.parse(id), id, side } : null;
}

export function acknowledgeRestChange(change: RestChange) {
  native?.acknowledge(nativeSide(change.side), change.id);
}

export function onRestChange(listener: () => void) {
  // The name is in RestAlerts.kt too.
  const sub = DeviceEventEmitter.addListener(
    "restNotificationChanged",
    listener,
  );
  return () => sub.remove();
}

// Onboarding asks once, on "Get started" (docs/UI.md, "Onboarding"), not mid-set.
export function askNotificationPermission() {
  if (typeof Platform.Version === "number" && Platform.Version >= 33)
    void PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    ).catch(() => {});
}
