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

// SEGMENT_TICK and the toggles arrived in Android 14.
const tick = android(
  api >= 34 ? AndroidHaptics.Segment_Tick : AndroidHaptics.Clock_Tick,
);
const toggleOn = api >= 34 ? android(AndroidHaptics.Toggle_On) : tick;
const toggleOff = api >= 34 ? android(AndroidHaptics.Toggle_Off) : tick;

export const Haptic = {
  // Lighter than `click`, and there since Android 6.
  tap: android(AndroidHaptics.Context_Click),
  tick,
  toggle: (on: boolean) => (on ? toggleOn() : toggleOff()),
  click: android(AndroidHaptics.Virtual_Key),
  // CONFIRM arrived in Android 11. Before that, the two-pulse vibrator pattern stands in.
  confirm:
    api >= 30
      ? android(AndroidHaptics.Confirm)
      : () => play(() => notificationAsync(NotificationFeedbackType.Success)),
  // REJECT arrived with CONFIRM.
  reject:
    api >= 30
      ? android(AndroidHaptics.Reject)
      : () => play(() => notificationAsync(NotificationFeedbackType.Error)),
  // A PR gets the two-pulse pattern so it feels different from confirm.
  success: () =>
    play(() => notificationAsync(NotificationFeedbackType.Success)),
  phase: android(AndroidHaptics.Long_Press),
  // As long as one pulse of the rest alert.
  start: () => Vibration.vibrate(300),
};
