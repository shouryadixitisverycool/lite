import type { RestDirection, RestTimer } from "@lite/core";
import { requireOptionalNativeModule } from "expo";
import { PermissionsAndroid, Platform } from "react-native";
import { REST_STALE_MS } from "@/workout/saved-rest";

// The local module in modules/rest-notification. Optional, so Expo Go and an unbuilt module just show no notification.
const native = requireOptionalNativeModule<{
  show(
    startedAt: number,
    endsAt: number,
    overAt: number,
    goneAt: number,
    countUp: boolean,
  ): void;
  hide(): void;
  setStartAlarm(at: number): void;
  cancelStartAlarm(): void;
}>("RestNotification");

export function showRestNotification(
  timer: RestTimer,
  direction: RestDirection,
) {
  const overAt = timer.endsAt + timer.readyMs;
  native?.show(
    timer.startedAt,
    timer.endsAt,
    overAt,
    overAt + REST_STALE_MS,
    direction === "up",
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

// Onboarding asks once, on "Get started" (docs/UI.md, "Onboarding"), not mid-set.
export function askNotificationPermission() {
  if (typeof Platform.Version === "number" && Platform.Version >= 33)
    void PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    ).catch(() => {});
}
