import type { RestPhase, RestTimer } from "@lite/core";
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

export function showRestNotification(timer: RestTimer, phase: RestPhase) {
  const overAt = timer.endsAt + timer.readyMs;
  native?.show(
    TITLES[phase],
    phase === "resting" ? timer.endsAt : overAt,
    phase !== "over",
    // At least a minute, so a repost after JS slept past the stale point still expires.
    Math.max(overAt + STALE_MS - Date.now(), 60_000),
  );
}

export function hideRestNotification() {
  native?.hide();
}

// TODO(item 8): onboarding asks for notification permission (docs/UI.md, "Onboarding"). Drop this ask then.
// After two denials Android stops showing the dialog, so asking at each workout start doesn't nag.
export function askNotificationPermission() {
  if (typeof Platform.Version === "number" && Platform.Version >= 33)
    void PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    ).catch(() => {});
}
