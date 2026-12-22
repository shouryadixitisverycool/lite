// Untested: nobody on the Android side can run iOS. Sequences of
// expo-haptics calls that keep each meaning distinct.
import {
  ImpactFeedbackStyle,
  impactAsync,
  NotificationFeedbackType,
  notificationAsync,
  selectionAsync,
} from "expo-haptics";

function play(effect: () => Promise<void>) {
  effect().catch(() => {});
}
const hit = (style: ImpactFeedbackStyle) => play(() => impactAsync(style));
const { Light, Medium, Heavy, Soft, Rigid } = ImpactFeedbackStyle;
const seq = (...steps: [ms: number, style: ImpactFeedbackStyle][]) => {
  for (const [ms, style] of steps)
    if (ms === 0) hit(style);
    else setTimeout(() => hit(style), ms);
};

export const Haptic = {
  tick: () => play(selectionAsync),
  click: () => hit(Medium),
  confirm: () => seq([0, Light], [70, Medium]),
  success: () =>
    play(() => notificationAsync(NotificationFeedbackType.Success)),
  phase: () => seq([0, Soft], [160, Soft]),
  lift: () => hit(Soft),
  land: () => hit(Heavy),
  toss: () => seq([0, Light], [45, Medium], [90, Heavy]),
  zoomIn: () => seq([0, Soft], [50, Rigid]),
  zoomOut: () => seq([0, Rigid], [50, Soft]),
  wall: () => hit(Rigid),
  charge: (t: number) => hit(t < 0.4 ? Light : t < 0.8 ? Medium : Heavy),
  crumble: () => seq([0, Heavy], [70, Medium], [130, Light]),
};
