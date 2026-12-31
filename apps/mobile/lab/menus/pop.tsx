// The app's `Popover`, for a button anywhere on the screen. It opens beside what you tapped last, so the copied screens need no refs.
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
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTurn } from "@/ui/bottom-sheet";
import { floatingCard } from "@/ui/floating-card";
import { useQuestion } from "@/ui/question";
import { useReduceMotion } from "@/ui/reduce-motion";
import { themedStyles } from "@/ui/theme";

const EDGE = 8;
const OVERLAP = 4;
const WIDTH = 320;

type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
let tapped: Box = { left: 0, right: 0, top: 0, bottom: 0 };
for (const type of ["pointerdown", "click"])
  document.addEventListener(
    type,
    (e) => {
      const button = (e.target as Element | null)?.closest?.("[role=button]");
      if (button) tapped = button.getBoundingClientRect();
    },
    true,
  );

export function Pop({
  visible,
  onClose,
  width = WIDTH,
  children,
}: {
  visible: boolean;
  /** Less for a card with little in it. */
  width?: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const asking = useQuestion() !== null;
  const shown = useTurn(visible && !asking);
  const from = useRef<Box | null>(null);
  if (!visible) from.current = null;
  else from.current ??= tapped;
  return (
    <Modal
      visible={shown}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView style={styles.root} behavior="padding">
        <NativePressable
          style={styles.scrim}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        {from.current && (
          <Card from={from.current} most={width}>
            {children}
          </Card>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Card({
  from,
  most,
  children,
}: {
  from: Box;
  most: number;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { height, width } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const [tall, setTall] = useState(0);
  // Picked once, so a card that gets taller doesn't jump to the other side of its button.
  const [side, setSide] = useState<"under" | "over" | null>(null);
  const still = useReduceMotion() !== false;
  const [grow] = useState(() => new Animated.Value(still ? 1 : 0));
  useEffect(() => {
    if (!side) return;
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
  }, [side, still, grow]);
  const wide = Math.min(most, width - 2 * EDGE);
  const atLeft = (from.left + from.right) / 2 < width / 2;
  const left = Math.max(
    EDGE,
    Math.min(atLeft ? from.left : from.right - wide, width - EDGE - wide),
  );
  const highest = top + EDGE;
  const lowest = height - bottom - EDGE;
  const under = from.bottom - OVERLAP;
  const over = Math.min(from.top + OVERLAP, lowest);
  return (
    <Animated.View
      onLayout={(e) => {
        const h = e.nativeEvent.layout.height;
        setTall(h);
        setSide(
          (now) =>
            now ??
            (under + h > lowest && over - h >= highest ? "over" : "under"),
        );
      }}
      style={[
        styles.card,
        {
          left,
          width: wide,
          ...(side === "over"
            ? { bottom: height - over, maxHeight: over - highest }
            : {
                top: Math.max(highest, Math.min(under, lowest - tall)),
                maxHeight: lowest - highest,
              }),
          transformOrigin: `${atLeft ? "left" : "right"} ${side === "over" ? "bottom" : "top"}`,
          opacity: side ? grow : 0,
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
  );
}

/** Buttons side by side. */
export function PopRow({ children }: { children: ReactNode }) {
  return <View style={rowStyle}>{children}</View>;
}
const rowStyle = {
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
} as const;

const useStyles = themedStyles((c, dark) => ({
  root: { flex: 1 },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.25)" },
  card: {
    ...floatingCard(c, dark),
    position: "absolute",
    borderRadius: 24,
    overflow: "hidden",
  },
  content: { padding: 12, gap: 8 },
}));
