import type { RestDirection, RestTimer } from "@lite/core";
import { requireOptionalNativeModule } from "expo";
import { DeviceEventEmitter, PermissionsAndroid, Platform } from "react-native";
import type { RestSettings } from "@/workout/rest-settings";
import type { RestChange, RestSide } from "./rest-notification";

// The local module in modules/rest-notification. Optional, so Expo Go and an unbuilt module just show no notification.
const native = requireOptionalNativeModule<{
  show(
    startedAt: number,
    endsAt: number,
    countUp: boolean,
    label: string,
    ended: boolean,
    side: string,
  ): boolean;
  setAlerts(
    sound: boolean,
    vibration: boolean,
    longVibration: boolean,
    keepRinging: boolean,
  ): void;
  endAlerts(): void;
  exactAlarmsOff(): boolean;
  openExactAlarmSettings(): void;
  hide(side: string): void;
  setStartAlarm(at: number): void;
  cancelStartAlarm(): void;
  setQuiet(on: boolean): void;
  quietSupported(): boolean;
  quietAllowed(): boolean;
  openQuietSettings(): void;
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
  ended: boolean,
  side: RestSide = null,
): boolean {
  const handled = native?.show(
    timer.startedAt,
    timer.endsAt,
    direction === "up",
    label,
    ended,
    nativeSide(side),
  );
  return handled ?? false;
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

export function endRestAlerts() {
  native?.endAlerts();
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

export function setQuiet(on: boolean) {
  native?.setQuiet(on);
}

export const quietSupported = () => native?.quietSupported() ?? false;
export const quietAllowed = () => native?.quietAllowed() ?? false;

export function openQuietSettings() {
  native?.openQuietSettings();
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
