import type { RestDirection, RestTimer } from "@lite/core";
import { requireOptionalNativeModule } from "expo";
import { DeviceEventEmitter, PermissionsAndroid, Platform } from "react-native";
import { REST_STALE_MS } from "@/workout/saved-rest";
import type { RestChange } from "./rest-notification";

// The local module in modules/rest-notification. Optional, so Expo Go and an unbuilt module just show no notification.
const native = requireOptionalNativeModule<{
  show(
    startedAt: number,
    endsAt: number,
    overAt: number,
    goneAt: number,
    countUp: boolean,
    label: string,
  ): void;
  hide(): void;
  setStartAlarm(at: number): void;
  cancelStartAlarm(): void;
  pendingChange(): string;
  acknowledge(change: string): void;
}>("RestNotification");

export function showRestNotification(
  timer: RestTimer,
  direction: RestDirection,
  label: string,
) {
  const overAt = timer.endsAt + timer.readyMs;
  native?.show(
    timer.startedAt,
    timer.endsAt,
    overAt,
    overAt + REST_STALE_MS,
    direction === "up",
    label,
  );
}

export function hideRestNotification() {
  native?.hide();
}

export function setStartAlarm(at: number) {
  native?.setStartAlarm(at);
}

export function cancelStartAlarm() {
  native?.cancelStartAlarm();
}

export function readRestChange(): RestChange | null {
  const id = native?.pendingChange();
  return id ? { ...JSON.parse(id), id } : null;
}

export function acknowledgeRestChange(change: RestChange) {
  native?.acknowledge(change.id);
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
