// The effect choices and API-level fallbacks follow Ischys's haptics.ts (MIT, see the README credits).
// expo-haptics' impact and notification calls are fixed vibrator buzzes on Android, so where the
// system has a tuned effect for the meaning, play that instead.
import {
  AndroidHaptics,
  NotificationFeedbackType,
  notificationAsync,
  performAndroidHapticsAsync,
} from "expo-haptics";
import { Platform, Vibration } from "react-native";

const api = typeof Platform.Version === "number" ? Platform.Version : 0;

function play(effect: () => Promise<void>) {
  // Feedback only. A device without the effect stays quiet.
  effect().catch(() => {});
}

const android = (type: AndroidHaptics) => () =>
  play(() => performAndroidHapticsAsync(type));

export const Haptic = {
  // SEGMENT_TICK arrived in Android 14.
  tick: android(
    api >= 34 ? AndroidHaptics.Segment_Tick : AndroidHaptics.Clock_Tick,
  ),
  click: android(AndroidHaptics.Virtual_Key),
  // CONFIRM arrived in Android 11. Before that, the two-pulse vibrator pattern stands in.
  confirm:
    api >= 30
      ? android(AndroidHaptics.Confirm)
      : () => play(() => notificationAsync(NotificationFeedbackType.Success)),
  // A PR gets the two-pulse pattern so it feels different from confirm.
  success: () =>
    play(() => notificationAsync(NotificationFeedbackType.Success)),
  phase: android(AndroidHaptics.Long_Press),
  // As long as one pulse of the rest alert.
  start: () => Vibration.vibrate(300),
};
