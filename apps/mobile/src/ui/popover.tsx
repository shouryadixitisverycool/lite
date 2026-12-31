import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import {
  Animated,
  I18nManager,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Pressable as NativePressable,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTurn, WindowBottomInset } from "./bottom-sheet";
import { floatingCard } from "./floating-card";
import { useQuestion } from "./question";
import { useReduceMotion } from "./reduce-motion";
import { themedStyles } from "./theme";

/** Free on every side of the card. */
const EDGE = 8;
/** How far the card reaches over its button's touch area, so it sits close to the icon. */
const OVERLAP = 4;
/** Between the card and the row its button is in. */
const GAP = 4;

/** Where a popover's top right corner goes, in the window. Right to left it's the top left one, and React Native swaps `right` itself. */
export interface Spot {
  top: number;
  right: number;
}

/**
 * A popover's place under the button that opens it. `button` is that button's
 * ref. Give `row` to the row it's in when something beside it is taller, so the
 * card doesn't cut through that. Another row right under that one needs a `gap`
 * of 0, or its top edge shows. `page` goes on the root of a screen whose button
 * is in the stack's own header.
 */
export function usePopover(gap = GAP) {
  const button = useRef<ViewInstance>(null);
  const row = useRef<ViewInstance>(null);
  const page = useRef<ViewInstance>(null);
  const { width } = useWindowDimensions();
  const [spot, setSpot] = useState<Spot | null>(null);
  return {
    button,
    row,
    page,
    spot,
    open: () => {
      // The modal's window only hears of a keyboard that opens after it.
      Keyboard.dismiss();
      button.current?.measureInWindow((x, y, w, h) => {
        const right = Math.max(EDGE, I18nManager.isRTL ? x : width - x - w);
        const top = y + h - OVERLAP;
        if (!row.current) return setSpot({ top, right });
        row.current.measureInWindow((_x, rowY, _w, rowH) =>
          setSpot({ top: Math.max(top, rowY + rowH + gap), right }),
        );
      });
    },
    /** For a button at the right end of the stack's own header, which can't say for sure where its buttons are. `y` is where the header ends. */
    openUnderHeader: (y: number) => {
      Keyboard.dismiss();
      const under = (top: number) => setSpot({ top: top + gap, right: EDGE });
      if (Platform.OS !== "web") return under(y);
      // The demo has a bar of its own over the header, so the page says where it starts.
      page.current?.measureInWindow((_x, top) => under(top));
    },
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
  const { bottom: own, top } = useSafeAreaInsets();
  const inset = useContext(WindowBottomInset) ?? own;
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
  // The keyboard covers the system bar, so its room isn't kept free twice.
  const bottom = Math.max(0, inset - Math.max(0, windowHeight - room));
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
            maxHeight: Math.max(0, room - highest - bottom - EDGE),
            maxWidth: width - spot.right - EDGE,
            transformOrigin: I18nManager.isRTL ? "top left" : "top right",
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
  },
  content: { padding: 12, gap: 8 },
}));
