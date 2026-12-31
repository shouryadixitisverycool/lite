// What the two sliders share: the reps they hold, the thumb that springs back, and what a screen reader gets.
import {
  type ComponentType,
  createContext,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Animated, Platform, View } from "react-native";
import { countLabel } from "@/friends/stats";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { buzz } from "./buzz";
import { createRepsController, type RepsController } from "./reps-controller";

export interface RepPickerProps {
  ref?: Ref<{ flush(): void }>;
  /** What the deck shows, also while a finger moves it. Null when there's nothing to go by. */
  reps: number | null;
  /** The same without what isn't saved yet: the set's own reps, or the preset. */
  saved: number | null;
  /** Reaching these feels different. */
  lastTime: number | null;
  /** Every step, before it's saved. */
  onChange(reps: number): void;
  /** Once, as the finger lifts or a row of taps ends. */
  onCommit(reps: number): void;
  onOpenPad(): void;
  /** A finger started or stopped pulling, so the deck stays open. */
  onDrag(on: boolean): void;
}

/** Which slider the deck draws. */
export const RepPicker = createContext<ComponentType<RepPickerProps> | null>(
  null,
);

/** A finger that moves less than this tapped. */
export const TAP_SLOP = 10;

export function useReps(props: RepPickerProps): RepsController {
  const latest = useRef(props);
  latest.current = props;
  const [ctl] = useState(() =>
    createRepsController({
      reps: props.saved,
      lastTime: () => latest.current.lastTime,
      buzz,
      onChange: (n) => latest.current.onChange(n),
      onCommit: (n) => latest.current.onCommit(n),
    }),
  );
  const { saved } = props;
  useEffect(() => ctl.sync(saved), [ctl, saved]);
  useEffect(() => () => ctl.dispose(), [ctl]);
  useImperativeHandle(props.ref, () => ({ flush: ctl.flush }), [ctl]);
  return ctl;
}

/** The thumb's place from the middle, and its way back. With "Remove animations" it's back at once. */
export function useThumb() {
  const still = useReduceMotion() !== false;
  const latest = useRef(still);
  latest.current = still;
  const [thumb] = useState(() => {
    const x = new Animated.Value(0);
    return {
      x,
      home: () => {
        if (latest.current) return x.setValue(0);
        Animated.spring(x, {
          toValue: 0,
          speed: 24,
          bounciness: 9,
          useNativeDriver: Platform.OS !== "web",
        }).start();
      },
    };
  });
  return thumb;
}

/** One slider to a screen reader: up and down go by one, and a double tap opens the number pad. */
export function ReaderSlider({
  ctl,
  reps,
  onOpenPad,
  children,
}: {
  ctl: RepsController;
  reps: number | null;
  onOpenPad(): void;
  children: ReactNode;
}) {
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Reps"
      accessibilityValue={{
        text: reps === null ? "No reps yet" : countLabel(reps, "rep"),
      }}
      accessibilityActions={[
        { name: "increment" },
        { name: "decrement" },
        { name: "activate", label: "Type the reps" },
      ]}
      onAccessibilityAction={(e) => {
        const { actionName } = e.nativeEvent;
        if (actionName === "activate") return onOpenPad();
        ctl.tap(actionName === "increment" ? 1 : -1);
        ctl.flush();
      }}
    >
      {children}
    </View>
  );
}

/** "+2" on the thumb while it does something, and a dot at rest. */
export function Thumb({
  x,
  width,
  says,
}: {
  x: Animated.Value;
  width: number;
  says: string | null;
}) {
  const styles = useStyles();
  return (
    <Animated.View
      pointerEvents="none"
      testID="rep-thumb"
      style={[
        styles.thumb,
        { width, marginLeft: -width / 2, transform: [{ translateX: x }] },
      ]}
    >
      {says === null ? (
        <View style={styles.dot} />
      ) : (
        <Text style={styles.says} maxFontSizeMultiplier={1.5} numberOfLines={1}>
          {says}
        </Text>
      )}
    </Animated.View>
  );
}

export const signedStep = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);

const useStyles = themedStyles((c) => ({
  thumb: {
    position: "absolute",
    left: "50%",
    top: 0,
    bottom: 0,
    borderRadius: 8,
    backgroundColor: c.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.onPrimary },
  says: { fontSize: 18, fontWeight: "600", color: c.onPrimary },
}));
