import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Pressable as NativePressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTurn } from "./bottom-sheet";
import { floatingCard } from "./floating-card";
import { useQuestion } from "./question";
import { useReduceMotion } from "./reduce-motion";
import { themedStyles } from "./theme";

/** Free on every side of the card. */
const EDGE = 8;
/** How far the card reaches over its button's touch area, so it sits close to the icon. */
const OVERLAP = 4;

/** Where a popover's top right corner goes, in the window. */
export interface Spot {
  top: number;
  right: number;
}

/** A popover's place under the button that opens it. `button` is that button's ref. */
export function usePopover() {
  const button = useRef<ViewInstance>(null);
  const { width } = useWindowDimensions();
  const [spot, setSpot] = useState<Spot | null>(null);
  return {
    button,
    spot,
    open: () =>
      button.current?.measureInWindow((x, y, w, h) =>
        setSpot({
          top: y + h - OVERLAP,
          right: Math.max(EDGE, width - x - w),
        }),
      ),
    close: () => setSpot(null),
  };
}

/**
 * A small menu that grows out of the button that opens it, for one at the
 * screen's top right. A tap outside or back closes it, and a screen reader
 * finds "Close" on the dim. Like a `BottomSheet`, it steps aside while
 * `confirmAction` asks something.
 */
export function Popover({
  spot,
  onClose,
  children,
}: {
  /** From `usePopover`. Null while it's closed. */
  spot: Spot | null;
  onClose: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const asking = useQuestion() !== null;
  const shown = useTurn(spot !== null && !asking);
  // iOS still draws it on its way out.
  const last = useRef<Spot>({ top: 0, right: EDGE });
  if (spot) last.current = spot;
  return (
    <Modal
      visible={shown}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      {/* A modal doesn't resize for the keyboard, which could cover a text field in the card. */}
      <KeyboardAvoidingView style={styles.root} behavior="padding">
        <NativePressable
          testID="popover-scrim"
          style={styles.scrim}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <Card spot={last.current}>{children}</Card>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** It's only there while the modal is up, so it grows each time. */
function Card({ spot, children }: { spot: Spot; children: ReactNode }) {
  const styles = useStyles();
  const { height: windowHeight, width } = useWindowDimensions();
  const { bottom, top } = useSafeAreaInsets();
  /** What the keyboard leaves. */
  const [room, setRoom] = useState(windowHeight);
  const [height, setHeight] = useState(0);
  const still = useReduceMotion() !== false;
  const [grow] = useState(() => new Animated.Value(still ? 1 : 0));
  useEffect(() => {
    if (still) return grow.setValue(1);
    const run = Animated.spring(grow, {
      toValue: 1,
      stiffness: 420,
      damping: 30,
      mass: 1,
      useNativeDriver: true,
    });
    run.start();
    return () => run.stop();
  }, [still, grow]);
  const highest = top + EDGE;
  const lowest = room - bottom - EDGE - height;
  return (
    <View
      style={styles.room}
      onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
    >
      <Animated.View
        testID="popover"
        onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
        style={[
          styles.card,
          {
            top: Math.max(highest, Math.min(spot.top, lowest)),
            right: spot.right,
            maxHeight: room - highest - bottom - EDGE,
            maxWidth: width - spot.right - EDGE,
            opacity: grow,
            transform: [
              {
                scale: grow.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.85, 1],
                }),
              },
            ],
          },
        ]}
      >
        <ScrollView
          bounces={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.content}
        >
          {children}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  root: { flex: 1 },
  // Lighter than a sheet's: the menu is small, and what it's about stays in sight.
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.25)" },
  room: { flex: 1, pointerEvents: "box-none" },
  card: {
    ...floatingCard(c, dark),
    position: "absolute",
    width: 320,
    // 12 inside, so the corners follow the pills' 20.
    borderRadius: 24,
    overflow: "hidden",
    transformOrigin: "top right",
  },
  content: { padding: 12, gap: 8 },
}));
