// Untested: nobody on the Android side can run iOS. A thin expo-haptics mapping.
import {
  ImpactFeedbackStyle,
  impactAsync,
  NotificationFeedbackType,
  notificationAsync,
  selectionAsync,
} from "expo-haptics";
import { Vibration } from "react-native";

function play(effect: () => Promise<void>) {
  effect().catch(() => {});
}

export const Haptic = {
  tick: () => play(selectionAsync),
  click: () => play(() => impactAsync(ImpactFeedbackStyle.Medium)),
  confirm: () => play(() => impactAsync(ImpactFeedbackStyle.Heavy)),
  success: () =>
    play(() => notificationAsync(NotificationFeedbackType.Success)),
  phase: () => play(() => notificationAsync(NotificationFeedbackType.Warning)),
  start: () => Vibration.vibrate(),
};
