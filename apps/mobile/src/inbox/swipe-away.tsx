import {
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Animated, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { Haptic } from "@/ui/haptic";
import { useReduceMotion } from "@/ui/reduce-motion";
import { themedStyles } from "@/ui/theme";

/** Letting go past this clears it. */
const FAR = 96;
/** So does a flick this fast, in points per second. */
const FLICK = 600;

/**
 * Swipe it either way to clear it. A short drag springs back. A screen reader
 * can't swipe, so what's inside needs a "clear" action of its own.
 *
 * On the web, letting go of a mouse also clicks what's inside. `swiped` is true
 * then, so check it before you act on a press.
 */
export function SwipeAway({
  testID,
  swiped,
  onGone,
  children,
}: {
  testID: string;
  swiped: RefObject<boolean>;
  onGone: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const x = useRef(new Animated.Value(0)).current;
  const width = useRef(400);
  const still = useReduceMotion() !== false;
  const latest = useRef({ onGone, still });
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    latest.current = { onGone, still };
  }, [onGone, still]);
  const config = useMemo(
    () => ({
      testID,
      enabled: !leaving,
      maxPointers: 1,
      activeOffsetX: [-12, 12] as [number, number],
      failOffsetY: [-10, 10] as [number, number],
      onActivate: () => {
        swiped.current = true;
      },
      onUpdate: (e: { translationX: number }) => x.setValue(e.translationX),
      onDeactivate: (e: {
        canceled: boolean;
        translationX: number;
        velocityX: number;
      }) => {
        // The click comes right after this.
        setTimeout(() => {
          swiped.current = false;
        }, 50);
        /** How fast it goes the way it already went. Back is a change of mind. */
        const speed = Math.sign(e.translationX) * e.velocityX;
        const far = Math.abs(e.translationX) > FAR && speed > -FLICK;
        if (e.canceled || !(far || speed > FLICK)) {
          Animated.spring(x, {
            toValue: 0,
            bounciness: 0,
            useNativeDriver: false,
          }).start();
          if (latest.current.still) x.setValue(0);
          return;
        }
        Haptic.tick();
        // What you swiped, also if something newer lands while it slides out.
        const { onGone, still } = latest.current;
        if (still) return onGone();
        setLeaving(true);
        // Also when leaving the page cuts it short: you let go, so it counts.
        Animated.timing(x, {
          toValue: Math.sign(e.translationX) * width.current,
          duration: 140,
          useNativeDriver: false,
        }).start(() => onGone());
      },
    }),
    [x, testID, leaving, swiped],
  );
  const pan = usePanGesture(config);
  return (
    <View
      style={styles.clip}
      onLayout={(e) => {
        width.current = e.nativeEvent.layout.width;
      }}
    >
      <GestureDetector gesture={pan} touchAction="pan-y">
        <Animated.View
          collapsable={false}
          style={{
            transform: [{ translateX: x }],
            opacity: x.interpolate({
              inputRange: [-240, 0, 240],
              outputRange: [0.2, 1, 0.2],
              extrapolate: "clamp",
            }),
          }}
        >
          {children}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const useStyles = themedStyles(() => ({
  clip: { overflow: "hidden" },
}));
