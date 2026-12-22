import { ReduceMotion, useReducedMotion } from "react-native-reanimated";

/** Springs shared by every move in the app, so the whole space has one weight. */
export const SPRING = {
  mass: 1,
  stiffness: 230,
  damping: 27,
  reduceMotion: ReduceMotion.System,
} as const;

/** Something with weight landing: one small bounce. */
export const LAND = {
  mass: 1.1,
  stiffness: 320,
  damping: 20,
  reduceMotion: ReduceMotion.System,
} as const;

export const useStill = useReducedMotion;
