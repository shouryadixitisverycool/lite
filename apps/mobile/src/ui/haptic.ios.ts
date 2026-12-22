// Untested: nobody on the Android side can run iOS. Impacts by strength, timed like the Android patterns.
import {
  ImpactFeedbackStyle,
  impactAsync,
  NotificationFeedbackType,
  notificationAsync,
  selectionAsync,
} from "expo-haptics";

const quiet = (p: Promise<void>) => void p.catch(() => {});
const hit = (style: ImpactFeedbackStyle, after = 0) => {
  if (after === 0) return quiet(impactAsync(style));
  setTimeout(() => quiet(impactAsync(style)), after);
};
const byHeft = (h: number) =>
  h > 0.6
    ? ImpactFeedbackStyle.Heavy
    : h > 0.3
      ? ImpactFeedbackStyle.Medium
      : ImpactFeedbackStyle.Light;

export const Haptic = {
  tick: () => quiet(selectionAsync()),
  click: () => hit(ImpactFeedbackStyle.Rigid),
  plateOn: (heft: number) => {
    hit(ImpactFeedbackStyle.Rigid);
    hit(byHeft(heft), 60);
  },
  plateOff: (heft: number) => hit(byHeft(heft)),
  rack: (heft: number) => {
    hit(byHeft(heft + 0.2));
    hit(byHeft(heft + 0.3), 60);
  },
  lift: (heft: number) => {
    hit(ImpactFeedbackStyle.Soft);
    hit(byHeft(heft), 80);
  },
  drop: (_heft?: number) => hit(ImpactFeedbackStyle.Heavy, 140),
  bell: () => quiet(notificationAsync(NotificationFeedbackType.Success)),
  ready: () => {
    hit(ImpactFeedbackStyle.Medium);
    hit(ImpactFeedbackStyle.Medium, 150);
  },
  over: () => quiet(notificationAsync(NotificationFeedbackType.Warning)),
  stop: () => {
    hit(ImpactFeedbackStyle.Soft);
    hit(ImpactFeedbackStyle.Soft, 60);
  },
  confirm: () => hit(ImpactFeedbackStyle.Medium),
};
