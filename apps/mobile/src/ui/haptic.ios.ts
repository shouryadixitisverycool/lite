// Untested: nobody on the Android side can run iOS. A thin expo-haptics mapping.
import {
  ImpactFeedbackStyle,
  impactAsync,
  NotificationFeedbackType,
  notificationAsync,
  selectionAsync,
} from "expo-haptics";

type Beat = () => Promise<void>;
const play = (effect: Beat) => {
  effect().catch(() => {});
};
const rhythm =
  (...beats: [number, Beat][]) =>
  () => {
    for (const [at, beat] of beats)
      if (at === 0) play(beat);
      else setTimeout(() => play(beat), at);
  };
const impact =
  (style: ImpactFeedbackStyle): Beat =>
  () =>
    impactAsync(style);
const soft = impact(ImpactFeedbackStyle.Soft);
const light = impact(ImpactFeedbackStyle.Light);
const medium = impact(ImpactFeedbackStyle.Medium);
const heavy = impact(ImpactFeedbackStyle.Heavy);
const rigid = impact(ImpactFeedbackStyle.Rigid);

export const Haptic = {
  tick: rhythm([0, selectionAsync]),
  click: rhythm([0, medium]),
  confirm: rhythm([0, heavy]),
  log: rhythm([0, soft], [95, heavy]),
  undo: rhythm([0, heavy], [95, soft]),
  success: rhythm(
    [0, light],
    [70, light],
    [140, medium],
    [230, heavy],
    [330, heavy],
  ),
  slap: rhythm([0, rigid], [60, selectionAsync]),
  touch: rhythm([0, soft]),
  arrive: rhythm([0, medium]),
  turn: rhythm([0, selectionAsync], [45, selectionAsync]),
  phase: rhythm([0, () => notificationAsync(NotificationFeedbackType.Warning)]),
  refuse: rhythm([0, () => notificationAsync(NotificationFeedbackType.Error)]),
};
