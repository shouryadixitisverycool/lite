// Where the vibrator supports composed primitives (Android 11+ on most
// phones), modules/haptic-patterns plays the real pattern. Otherwise the
// system effects below stand in, picked the way Ischys's haptics.ts does
// (MIT, see the README credits).
import { requireOptionalNativeModule } from "expo";
import {
  AndroidHaptics,
  NotificationFeedbackType,
  notificationAsync,
  performAndroidHapticsAsync,
} from "expo-haptics";
import { Platform } from "react-native";

const native = requireOptionalNativeModule<{
  /** False when this phone can't play it, so the caller falls back. */
  play(name: string, amount: number): boolean;
}>("HapticPatterns");

const api = typeof Platform.Version === "number" ? Platform.Version : 0;

function play(effect: () => Promise<void>) {
  // Feedback only. A device without the effect stays quiet.
  effect().catch(() => {});
}

const system = (type: AndroidHaptics) => () =>
  play(() => performAndroidHapticsAsync(type));

const pattern =
  (name: string, fallback: () => void) =>
  (amount = 1) => {
    try {
      if (native?.play(name, amount)) return;
    } catch {
      // Fall through to the system effect.
    }
    fallback();
  };

// SEGMENT_TICK arrived in Android 14.
const tick = system(
  api >= 34 ? AndroidHaptics.Segment_Tick : AndroidHaptics.Clock_Tick,
);
const click = system(AndroidHaptics.Virtual_Key);
// CONFIRM arrived in Android 11. Before that, the two-pulse vibrator pattern stands in.
const confirm =
  api >= 30
    ? system(AndroidHaptics.Confirm)
    : () => play(() => notificationAsync(NotificationFeedbackType.Success));
const heavy = system(AndroidHaptics.Long_Press);

const simple = (name: string, fallback: () => void) => {
  const run = pattern(name, fallback);
  return () => run();
};

export const Haptic = {
  // Ticks come many per second, so they always take the system's own path.
  tick,
  click,
  confirm: simple("confirm", confirm),
  success: simple("success", () =>
    play(() => notificationAsync(NotificationFeedbackType.Success)),
  ),
  phase: simple("phase", heavy),
  lift: simple("lift", click),
  land: simple("land", heavy),
  toss: simple("toss", confirm),
  zoomIn: simple("zoomIn", click),
  zoomOut: simple("zoomOut", click),
  wall: simple("wall", heavy),
  charge: (t: number) => pattern("charge", t < 0.8 ? tick : click)(t),
  crumble: simple("crumble", heavy),
};
