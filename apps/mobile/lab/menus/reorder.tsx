// The workout's exercises in a list you can drag. The others make room as it moves.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Animated, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { Haptic } from "@/ui/haptic";
import { useTextScale } from "@/ui/large-text";
import { useReduceMotion } from "@/ui/reduce-motion";
import { themedStyles } from "@/ui/theme";
import { type Lift, moveLift } from "./store";

export function LiftList({
  lifts,
  render,
}: {
  lifts: Lift[];
  render: (lift: Lift, index: number) => ReactNode;
}) {
  const height = Math.round(60 * useTextScale());
  // Drawn in one fixed order, or a row that moves would lose its finger.
  const fixed = [...lifts].sort((a, b) => a.id.localeCompare(b.id));
  return (
    <View style={{ height: height * lifts.length }}>
      {fixed.map((lift) => {
        const index = lifts.indexOf(lift);
        return (
          <Line
            key={lift.id}
            lift={lift}
            index={index}
            count={lifts.length}
            height={height}
          >
            {render(lift, index)}
          </Line>
        );
      })}
    </View>
  );
}

function Line({
  lift,
  index,
  count,
  height,
  children,
}: {
  lift: Lift;
  index: number;
  count: number;
  height: number;
  children: ReactNode;
}) {
  const styles = useStyles();
  const still = useReduceMotion() !== false;
  const [y] = useState(() => new Animated.Value(index * height));
  const [held, setHeld] = useState(false);
  const latest = useRef({ index, count, height, still });
  latest.current = { index, count, height, still };
  const from = useRef<number | null>(null);

  const settle = () => {
    const now = latest.current;
    const toValue = now.index * now.height;
    if (now.still) return y.setValue(toValue);
    Animated.spring(y, {
      toValue,
      stiffness: 380,
      damping: 34,
      mass: 1,
      useNativeDriver: false,
    }).start();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new place moves it, and not while a finger does.
  useEffect(() => {
    if (from.current === null) settle();
  }, [index, height]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `settle` reads refs.
  const config = useMemo(
    () => ({
      maxPointers: 1,
      minDistance: 2,
      onActivate: () => {
        from.current = latest.current.index;
        Haptic.click();
        setHeld(true);
      },
      onUpdate: (e: { translationY: number }) => {
        if (from.current === null) return;
        const now = latest.current;
        const top = Math.max(
          0,
          Math.min(
            (now.count - 1) * now.height,
            from.current * now.height + e.translationY,
          ),
        );
        y.setValue(top);
        const to = Math.round(top / now.height);
        if (to === now.index) return;
        Haptic.tick();
        moveLift(lift.id, to);
      },
      onDeactivate: () => {
        from.current = null;
        setHeld(false);
        Haptic.confirm();
        settle();
      },
    }),
    [lift.id, y],
  );
  const pan = usePanGesture(config);
  const nudge = (by: number) => {
    if (index + by < 0 || index + by >= count) return Haptic.reject();
    Haptic.tick();
    moveLift(lift.id, index + by);
  };
  return (
    <Animated.View
      style={[styles.line, { height, top: y }, held && styles.held]}
    >
      <View style={styles.body}>{children}</View>
      <GestureDetector gesture={pan}>
        <View
          testID={`grip-${lift.id}`}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={`Move ${lift.name}`}
          accessibilityValue={{ text: `${index + 1} of ${count}` }}
          accessibilityActions={[
            { name: "decrement", label: "Move up" },
            { name: "increment", label: "Move down" },
          ]}
          onAccessibilityAction={(e) =>
            nudge(e.nativeEvent.actionName === "increment" ? 1 : -1)
          }
          style={styles.grip}
        >
          <View style={styles.bar} />
          <View style={styles.bar} />
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  line: {
    position: "absolute",
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 16,
  },
  held: {
    zIndex: 1,
    backgroundColor: dark ? c.secondary : c.surface,
    boxShadow: `0 4px 16px rgba(0,0,0,${dark ? 0.5 : 0.2})`,
  },
  body: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    justifyContent: "center",
  },
  grip: {
    width: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  bar: { width: 18, height: 2, borderRadius: 1, backgroundColor: c.muted },
}));
