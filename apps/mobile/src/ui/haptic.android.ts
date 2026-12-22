// The effect choices and API-level fallbacks follow Ischys's haptics.ts (MIT, see the README credits).
// expo-haptics' impact and notification calls are fixed vibrator buzzes on Android, so where the
// system has a tuned effect for the meaning, play that instead. Words with a rhythm play several.
import {
  AndroidHaptics,
  ImpactFeedbackStyle,
  impactAsync,
  NotificationFeedbackType,
  notificationAsync,
  performAndroidHapticsAsync,
} from "expo-haptics";
import { Platform } from "react-native";

const api = typeof Platform.Version === "number" ? Platform.Version : 0;

type Beat = () => Promise<void>;
function play(effect: Beat) {
  // Feedback only. A device without the effect stays quiet.
  effect().catch(() => {});
}
/** Beats at millisecond offsets. The first plays at once, so nothing feels late. */
const rhythm =
  (...beats: [number, Beat][]) =>
  () => {
    for (const [at, beat] of beats)
      if (at === 0) play(beat);
      else setTimeout(() => play(beat), at);
  };
const android =
  (type: AndroidHaptics): Beat =>
  () =>
    performAndroidHapticsAsync(type);
const impact =
  (style: ImpactFeedbackStyle): Beat =>
  () =>
    impactAsync(style);

// SEGMENT_TICK arrived in Android 14, CONFIRM and REJECT in Android 11.
const tick = android(
  api >= 34 ? AndroidHaptics.Segment_Tick : AndroidHaptics.Clock_Tick,
);
const confirm =
  api >= 30
    ? android(AndroidHaptics.Confirm)
    : () => notificationAsync(NotificationFeedbackType.Success);
const soft = impact(ImpactFeedbackStyle.Light);
const firm = impact(ImpactFeedbackStyle.Heavy);
const press = android(AndroidHaptics.Long_Press);

export const Haptic = {
  tick: rhythm([0, tick]),
  click: rhythm([0, android(AndroidHaptics.Virtual_Key)]),
  confirm: rhythm([0, confirm]),
  log: rhythm([0, soft], [95, firm]),
  undo: rhythm([0, firm], [95, soft]),
  success: rhythm(
    [0, tick],
    [70, soft],
    [140, press],
    [230, firm],
    [330, firm],
  ),
  slap: rhythm([0, firm], [60, tick]),
  touch: rhythm([0, soft]),
  arrive: rhythm([0, press]),
  turn: rhythm([0, tick], [45, tick]),
  phase: rhythm([0, press], [260, press]),
  refuse: rhythm([
    0,
    api >= 30
      ? android(AndroidHaptics.Reject)
      : () => notificationAsync(NotificationFeedbackType.Error),
  ]),
};
