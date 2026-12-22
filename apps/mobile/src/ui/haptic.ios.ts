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
  tap: () => play(() => impactAsync(ImpactFeedbackStyle.Light)),
  tick: () => play(selectionAsync),
  // iOS has no pair of toggle effects.
  toggle: (_on: boolean) => play(selectionAsync),
  click: () => play(() => impactAsync(ImpactFeedbackStyle.Medium)),
  confirm: () => play(() => impactAsync(ImpactFeedbackStyle.Heavy)),
  reject: () => play(() => notificationAsync(NotificationFeedbackType.Error)),
  success: () =>
    play(() => notificationAsync(NotificationFeedbackType.Success)),
  phase: () => play(() => notificationAsync(NotificationFeedbackType.Warning)),
  start: () => Vibration.vibrate(),
};
