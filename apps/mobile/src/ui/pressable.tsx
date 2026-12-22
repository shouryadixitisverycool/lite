import { type ComponentProps, useEffect, useRef } from "react";
import {
  Animated,
  Pressable as NativePressable,
  type StyleProp,
  StyleSheet,
  type ViewStyle,
} from "react-native";
import { Haptic } from "./haptic";
import { useReduceMotion } from "./reduce-motion";

const AnimatedPressable = Animated.createAnimatedComponent(NativePressable);

const PRESSED_OPACITY = 0.7;
const PRESSED_SCALE = 0.97;

/**
 * What a tap plays: `tap` for a button, `tick` for a choice. `none` when the
 * tap only opens another screen, or when its result plays its own haptic, so
 * one tap never plays two (docs/UI.md, "Haptics").
 */
export type PressHaptic = "tap" | "tick" | "none";

/**
 * The app's pressable. It dims and shrinks as the finger lands, on the native
 * driver, so a busy JS thread can't hold the feedback up. The haptic waits for
 * the tap itself, so starting a scroll on a button stays silent.
 */
export function Pressable({
  haptic = "none",
  feedback = "shrink",
  style,
  onPress,
  onPressIn,
  onPressOut,
  ...props
}: Omit<ComponentProps<typeof NativePressable>, "style" | "children"> & {
  children?: ComponentProps<typeof Animated.View>["children"];
  style?: StyleProp<ViewStyle>;
  haptic?: PressHaptic;
  /** `dim` for a full-width row, which looks loose when it shrinks. */
  feedback?: "shrink" | "dim";
}) {
  const shrinks = useReduceMotion() === false && feedback === "shrink";
  const press = useRef(new Animated.Value(0)).current;
  const opacity = StyleSheet.flatten(style)?.opacity;
  const rest = typeof opacity === "number" ? opacity : 1;
  const between = (from: number, to: number) =>
    press.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  return (
    <AnimatedPressable
      {...props}
      onPress={
        onPress &&
        ((e) => {
          if (haptic !== "none") Haptic[haptic]();
          onPress(e);
        })
      }
      onPressIn={(e) => {
        // Without a tap to answer, like a running time, it's plain text.
        if (onPress)
          Animated.timing(press, {
            toValue: 1,
            duration: 60,
            useNativeDriver: true,
          }).start();
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        Animated.spring(press, {
          toValue: 0,
          stiffness: 400,
          damping: 22,
          mass: 1,
          useNativeDriver: true,
        }).start();
        onPressOut?.(e);
      }}
      style={[
        style,
        {
          opacity: between(rest, rest * PRESSED_OPACITY),
          transform: shrinks ? [{ scale: between(1, PRESSED_SCALE) }] : [],
        },
      ]}
    />
  );
}

/** Pops its child when `when` turns true. One that mounts already true stays still. */
export function Pop({
  when,
  children,
}: {
  when: boolean;
  children: ComponentProps<typeof Animated.View>["children"];
}) {
  const reduce = useReduceMotion() !== false;
  const pop = useRef(new Animated.Value(0)).current;
  const was = useRef(when);
  useEffect(() => {
    const starts = when && !was.current;
    was.current = when;
    if (!starts || reduce) return;
    Animated.sequence([
      Animated.timing(pop, {
        toValue: 1,
        duration: 80,
        useNativeDriver: true,
      }),
      Animated.spring(pop, {
        toValue: 0,
        stiffness: 300,
        damping: 12,
        mass: 1,
        useNativeDriver: true,
      }),
    ]).start();
  }, [when, reduce, pop]);
  return (
    <Animated.View
      style={{
        transform: [
          {
            scale: pop.interpolate({
              inputRange: [0, 1],
              outputRange: [1, 1.15],
            }),
          },
        ],
      }}
    >
      {children}
    </Animated.View>
  );
}
