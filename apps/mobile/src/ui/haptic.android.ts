import { requireOptionalNativeModule } from "expo";
import {
  AndroidHaptics,
  NotificationFeedbackType,
  notificationAsync,
  performAndroidHapticsAsync,
} from "expo-haptics";
import { PATTERNS, type Pattern, type PatternName } from "./haptic-patterns";

// The local module in modules/iron-haptics. Optional, so Expo Go still works, with fixed system effects instead.
const native = requireOptionalNativeModule<{
  play(parts: string, wave: string): boolean;
}>("IronHaptics");

// The nearest system effect, for a phone or build that can't play the pattern.
const FALLBACK: Record<PatternName, AndroidHaptics | "double"> = {
  tick: AndroidHaptics.Clock_Tick,
  click: AndroidHaptics.Virtual_Key,
  plateOn: AndroidHaptics.Virtual_Key,
  plateOff: AndroidHaptics.Clock_Tick,
  rack: AndroidHaptics.Long_Press,
  lift: AndroidHaptics.Virtual_Key,
  drop: AndroidHaptics.Long_Press,
  bell: "double",
  ready: AndroidHaptics.Long_Press,
  over: "double",
  stop: AndroidHaptics.Clock_Tick,
};

function play(name: PatternName, heft = 0.4) {
  const { parts, wave }: Pattern = PATTERNS[name](heft);
  if (native?.play(parts, wave)) return;
  const effect = FALLBACK[name];
  // Feedback only. A device without the effect stays quiet.
  (effect === "double"
    ? notificationAsync(NotificationFeedbackType.Success)
    : performAndroidHapticsAsync(effect)
  ).catch(() => {});
}

export const Haptic = {
  tick: () => play("tick"),
  click: () => play("click"),
  plateOn: (heft: number) => play("plateOn", heft),
  plateOff: (heft: number) => play("plateOff", heft),
  rack: (heft: number) => play("rack", heft),
  lift: (heft: number) => play("lift", heft),
  drop: (heft = 0.4) => play("drop", heft),
  bell: () => play("bell"),
  ready: () => play("ready"),
  over: () => play("over"),
  stop: () => play("stop"),
  confirm: () => play("rack", 0.15),
};
