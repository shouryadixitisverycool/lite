import { type ReactNode, useEffect } from "react";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
} from "react-native-reanimated";
import { useStill } from "./reduce-motion";

/**
 * Comes up out of the ground until `h` of it shows. Its child is drawn `tall`
 * high once and only slides, so growing never redraws it. The parent clips
 * what's still under.
 */
export function Rise({
  h,
  tall,
  order = 0,
  children,
}: {
  h: number;
  tall: number;
  /** Its place in a row. Each starts a moment after the one before. */
  order?: number;
  children: ReactNode;
}) {
  const still = useStill();
  const sunk = useSharedValue(still ? tall - h : tall);
  useEffect(() => {
    sunk.value = still
      ? tall - h
      : withDelay(
          order * 45,
          withSpring(tall - h, { stiffness: 170, damping: 20 }),
        );
  }, [h, tall, still, order, sunk]);
  const style = useAnimatedStyle(() => ({
    transform: [{ translateY: sunk.value }],
  }));
  return <Animated.View style={style}>{children}</Animated.View>;
}
