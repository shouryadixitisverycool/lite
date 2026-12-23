import { createContext, useContext } from "react";
import type { Gesture } from "react-native-gesture-handler";
import type { SharedValue } from "react-native-reanimated";

/**
 * The zoom that covers the whole space, or the pinch that closes a page. A
 * drag on something inside would otherwise win against a pinch whose fingers
 * land on two different things, so those drags run beside it and give up once
 * `pinching` turns true.
 */
export const PinchContext = createContext<{
  pinch: ReturnType<typeof Gesture.Pinch>;
  pinching: SharedValue<boolean>;
} | null>(null);

export function usePinch() {
  const value = useContext(PinchContext);
  if (!value) throw new Error("usePinch outside the space or a page");
  return value;
}
