import { type ReactNode, useEffect, useRef } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { stage } from "@/stage/stage";
import { useRoom } from "@/ui/kit";

/** The panel. Same colour as the ground, so it's one surface. */
export function Floor({
  children,
  bottom = 28,
}: {
  children?: ReactNode | undefined;
  bottom?: number;
}) {
  const room = useRoom();
  return (
    <View
      style={[
        styles.floor,
        { backgroundColor: room.floor, paddingBottom: bottom },
      ]}
    >
      <Rise>{children}</Rise>
    </View>
  );
}

/**
 * Comes up out of the floor as the body arrives. Give it a key to do it again
 * for someone else. It only moves, so everything in it works from the first
 * frame.
 */
export function Rise({ children }: { children?: ReactNode | undefined }) {
  const up = useRef(new Animated.Value(stage.calm ? 1 : 0)).current;
  useEffect(() => {
    const spring = Animated.spring(up, {
      toValue: 1,
      stiffness: 210,
      damping: 21,
      mass: 1,
      useNativeDriver: true,
    });
    spring.start();
    return () => spring.stop();
  }, [up]);
  return (
    <Animated.View
      style={[
        styles.rise,
        {
          opacity: up.interpolate({
            inputRange: [0, 0.6],
            outputRange: [0, 1],
            extrapolate: "clamp",
          }),
          transform: [
            {
              translateY: up.interpolate({
                inputRange: [0, 1],
                outputRange: [44, 0],
              }),
            },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  floor: { flexGrow: 1, paddingHorizontal: 18, paddingTop: 18 },
  rise: { flexGrow: 1, gap: 14 },
});
