import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { PrMark } from "./pr-mark";

/** A flick in points a second takes it away, like the sheets' (ui/bottom-sheet.tsx). */
const FLICK = 500;
/** So does letting go past this part of its width or height. */
const FAR = { x: 0.35, y: 0.5 };
/** How far a finger goes before it drags. */
const STARTS = 7;
const LEAVE_MS = 160;

interface Finger {
  absoluteX: number;
  absoluteY: number;
}
interface Drag {
  translationX: number;
  translationY: number;
}

/**
 * The PR moment (docs/UI.md, "The PR moment"): a banner that drops in over
 * the workout. The screen shows it only after a live tap on this device
 * earned a PR, never after a pull or a recompute. You swipe it away up, left
 * or right.
 */
export function PrBanner({
  title,
  name,
  detail,
  onHold,
  onDismiss,
}: {
  title: string;
  /** The exercise. A long one is cut short, so the numbers under it always show. */
  name: string;
  detail: string;
  /** A finger came down on it, or let go. */
  onHold: (held: boolean) => void;
  onDismiss: () => void;
}) {
  const styles = useStyles();
  const reduce = useReduceMotion() !== false;
  const enter = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) {
      enter.setValue(1);
      return;
    }
    const anim = Animated.spring(enter, {
      toValue: 1,
      stiffness: 220,
      damping: 16,
      mass: 1,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [reduce, enter]);
  const [size, setSize] = useState({ width: 360, height: 88 });
  const swipe = useSwipeAway({ size, reduce, onHold, onDismiss });
  const style = useMemo(
    () => ({
      opacity: Animated.multiply(
        enter,
        // Up is over the header, so it's gone by the time it would cover that.
        swipe.y.interpolate({
          inputRange: [-size.height, 0],
          outputRange: [0, 1],
          extrapolate: "clamp",
        }),
      ),
      transform: [
        { translateX: swipe.x },
        {
          translateY: Animated.add(
            swipe.y,
            enter.interpolate({ inputRange: [0, 1], outputRange: [-24, 0] }),
          ),
        },
        {
          scale: enter.interpolate({
            inputRange: [0, 1],
            outputRange: [0.96, 1],
          }),
        },
      ],
    }),
    [enter, swipe.x, swipe.y, size.height],
  );
  return (
    <GestureDetector gesture={swipe.pan}>
      <Animated.View
        testID="pr-banner"
        collapsable={false}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          setSize({ width, height });
        }}
        style={[styles.banner, style]}
        accessible
        accessibilityRole="alert"
        accessibilityLiveRegion="assertive"
        accessibilityLabel={[title, name, detail].filter(Boolean).join(", ")}
        // A screen reader takes the swipes for itself, so there a double tap does it.
        accessibilityActions={[{ name: "activate", label: "Dismiss" }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === "activate") onDismiss();
        }}
        onAccessibilityTap={onDismiss}
        onAccessibilityEscape={onDismiss}
      >
        <PrMark />
        <View style={styles.words}>
          <Text style={styles.title}>{title}</Text>
          <Text role="small" numberOfLines={1}>
            {name}
          </Text>
          {detail ? <Text role="small">{detail}</Text> : null}
        </View>
      </Animated.View>
    </GestureDetector>
  );
}

/** It follows a finger along the way the drag began, and springs back if it wasn't far enough. */
function useSwipeAway(now: {
  size: { width: number; height: number };
  reduce: boolean;
  onHold: (held: boolean) => void;
  onDismiss: () => void;
}) {
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const latest = useRef(now);
  latest.current = now;
  const [leaving, setLeaving] = useState(false);
  // Zen can take the banner away under a finger, and then no letting go comes.
  useEffect(() => () => latest.current.onHold(false), []);
  const config = useMemo(() => {
    let down: Finger = { absoluteX: 0, absoluteY: 0 };
    let axis: "x" | "y" = "x";
    /** Along the way it began. Nothing is under it to pull down to, so it stays. */
    const along = (dx: number, dy: number) =>
      axis === "x" ? dx : Math.min(0, dy);
    return {
      testID: "pr-drag",
      enabled: !leaving,
      maxPointers: 1,
      activeOffsetX: [-STARTS, STARTS] as [number, number],
      activeOffsetY: -STARTS,
      onBegin: (e: Finger) => {
        down = { absoluteX: e.absoluteX, absoluteY: e.absoluteY };
        latest.current.onHold(true);
      },
      // The translation starts over at 0 here, so it can't say which way the finger went.
      onActivate: (e: Finger) => {
        const across = Math.abs(e.absoluteX - down.absoluteX);
        axis = across > Math.abs(e.absoluteY - down.absoluteY) ? "x" : "y";
      },
      onUpdate: (e: Drag) =>
        (axis === "x" ? x : y).setValue(along(e.translationX, e.translationY)),
      onDeactivate: (
        e: Finger & {
          canceled: boolean;
          velocityX: number;
          velocityY: number;
        },
      ) => {
        const { size, reduce, onDismiss } = latest.current;
        const value = axis === "x" ? x : y;
        const length = axis === "x" ? size.width : size.height;
        // From where the finger came down. A quick flick can do most of its way
        // before the drag begins, and the translation leaves that out.
        const moved = along(
          e.absoluteX - down.absoluteX,
          e.absoluteY - down.absoluteY,
        );
        const way = Math.sign(moved);
        /** How fast it goes the way it already went. */
        const speed = way * (axis === "x" ? e.velocityX : e.velocityY);
        const far = Math.abs(moved) > length * FAR[axis] && speed > -FLICK;
        if (e.canceled || way === 0 || !(far || speed > FLICK)) {
          if (reduce) value.setValue(0);
          else
            Animated.spring(value, {
              toValue: 0,
              bounciness: 0,
              useNativeDriver: true,
            }).start();
          return;
        }
        if (reduce) return onDismiss();
        setLeaving(true);
        Animated.timing(value, {
          // Past the edge of the screen, with the room beside it.
          toValue: way * (axis === "x" ? length + 32 : length),
          duration: LEAVE_MS,
          useNativeDriver: true,
        }).start(({ finished }) => {
          if (finished) onDismiss();
        });
      },
      onFinalize: () => latest.current.onHold(false),
    };
  }, [leaving, x, y]);
  return { x, y, pan: usePanGesture(config) };
}

const useStyles = themedStyles((c, dark) => ({
  banner: {
    position: "absolute",
    top: 8,
    left: 16,
    right: 16,
    zIndex: 10,
    elevation: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 8,
    padding: 12,
    backgroundColor: c.surface,
    // Light mode outlines the banner, since its surface is white on a near-white list.
    ...(dark ? {} : { borderWidth: 1, borderColor: c.line }),
  },
  words: { flex: 1 },
  title: { fontSize: 16, fontWeight: "600" },
}));
