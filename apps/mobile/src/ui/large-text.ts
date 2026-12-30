import { useWindowDimensions } from "react-native";

/** Android's 1.3x setting arrives as 1.2999999, so this sits just under it. */
const LARGE = 1.29;

/** Android's 1.3x text size or bigger, where a row stacks or wraps to keep all its words. */
export const useLargeText = (): boolean =>
  useWindowDimensions().fontScale > LARGE;

/** How much bigger than normal text is, for a box that has to grow with it. Never under 1. */
export const useTextScale = (): number =>
  Math.max(1, useWindowDimensions().fontScale);
