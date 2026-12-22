import type { RestDirection, RestPhase, RestTimer } from "@lite/core";
import { requireOptionalNativeModule } from "expo";
import { PermissionsAndroid, Platform } from "react-native";

// The local module in modules/rest-notification. Optional, so Expo Go and an unbuilt module just show no notification.
const native = requireOptionalNativeModule<{
  show(
    title: string,
    whenMs: number,
    countDown: boolean,
    timeoutMs: number,
  ): void;
  hide(): void;
}>("RestNotification");

// A notification left by a killed app goes away this long after its rest is over.
const STALE_MS = 30 * 60 * 1000;

const TITLES: Record<RestPhase, string> = {
  resting: "Resting",
  ready: "Ready",
  over: "Rest over",
};

export function showRestNotification(
  timer: RestTimer,
  phase: RestPhase,
  direction: RestDirection,
) {
  const overAt = timer.endsAt + timer.readyMs;
  native?.show(
    TITLES[phase],
    direction === "up"
      ? timer.startedAt
      : phase === "resting"
        ? timer.endsAt
        : overAt,
    direction === "down" && phase !== "over",
    // At least a minute, so a repost after JS slept past the stale point still expires.
    Math.max(overAt + STALE_MS - Date.now(), 60_000),
  );
}

export function hideRestNotification() {
  native?.hide();
}

// Onboarding asks once, on "Get started" (docs/UI.md, "Onboarding"), not mid-set.
export function askNotificationPermission() {
  if (typeof Platform.Version === "number" && Platform.Version >= 33)
    void PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    ).catch(() => {});
}
