import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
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
const WIDTH = 320;
/** Between the card and the row its button is in. */
const GAP = 4;

/** Where a popover's top right corner goes, in the window. Right to left it's the top left one, and React Native swaps `right` itself. */
export interface Spot {
  top: number;
  right: number;
}

/** A button's edges in the window, for a card that opens beside it. */
export interface Beside {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * A popover's place beside any button on the page. The card goes under it, or
 * over it when there's no room under it, and lines up with its side of the
 * screen.
 */
export function useBeside() {
  const [spot, setSpot] = useState<Beside | null>(null);
  /** Forgets a place that's still on its way. */
  const cancel = useRef(() => {});
  const close = useCallback(() => {
    cancel.current();
    setSpot(null);
  }, []);
  useEffect(() => () => cancel.current(), []);
  const open = useCallback(
    (button: ViewInstance | null) => {
      close();
      let wanted = true;
      cancel.current = () => {
        wanted = false;
      };
      const measure = () =>
        button?.measureInWindow((x, y, w, h) => {
          if (wanted) setSpot({ left: x, right: x + w, top: y, bottom: y + h });
        });
      // The browser never says it's up, so it's told to go either way.
      if (!Keyboard.isVisible()) {
        Keyboard.dismiss();
        return measure();
      }
      // The page can move as the keyboard goes.
      const look = () => {
        stop();
        requestAnimationFrame(measure);
      };
      const hidden = Keyboard.addListener("keyboardDidHide", look);
      // In case it never says it went.
      const late = setTimeout(look, 600);
      const stop = () => {
        hidden.remove();
        clearTimeout(late);
      };
      cancel.current = () => {
        wanted = false;
        stop();
      };
      Keyboard.dismiss();
    },
    [close],
  );
  return { spot, open, close };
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
 * A small menu that grows out of the button that opens it. A tap outside or
 * back closes it, and a screen reader finds "Close" on the dim. Like a `BottomSheet`, it steps aside while
 * `confirmAction` asks something.
 */
export function Popover({
  spot,
  width,
  onClose,
  children,
}: {
  /** From `usePopover` or `useBeside`. Null while it's closed. */
  spot: Spot | Beside | null;
  /** Less for a small card from `useBeside`. */
  width?: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const asking = useQuestion() !== null;
  const shown = useTurn(spot !== null && !asking);
  // iOS still draws it on its way out.
  const last = useRef<Spot | Beside>({ top: 0, right: EDGE });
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
        <Card
          // Another button's card picks its own side, also in the browser, where the last one is still fading.
          key={
            "left" in last.current
              ? `${last.current.left},${last.current.top}`
              : "top"
          }
          spot={last.current}
          most={width}
        >
          {children}
        </Card>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** It's only there while the modal is up, so it grows each time. */
function Card({
  spot,
  most = WIDTH,
  children,
}: {
  spot: Spot | Beside;
  most?: number | undefined;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { height: windowHeight, width } = useWindowDimensions();
  const { bottom: own, top } = useSafeAreaInsets();
  const inset = useContext(WindowBottomInset) ?? own;
  /** What the keyboard leaves. */
  const [room, setRoom] = useState(windowHeight);
  const [height, setHeight] = useState(0);
  // Picked once, so a card that gets taller stays on its side of the button.
  const [over, setOver] = useState<boolean | null>(null);
  const still = useReduceMotion() !== false;
  const [grow] = useState(() => new Animated.Value(still ? 1 : 0));
  // A card beside its button has to know its height before it can pick a side.
  const placed = !("left" in spot) || over !== null;
  useEffect(() => {
    if (!placed) return;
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
  }, [placed, still, grow]);
  // The keyboard covers the system bar, so its room isn't kept free twice.
  const bottom = Math.max(0, inset - Math.max(0, windowHeight - room));
  const highest = top + EDGE;
  const lowest = room - bottom - EDGE - height;
  const place = () => {
    if (!("left" in spot))
      return {
        top: Math.max(highest, Math.min(spot.top, lowest)),
        right: spot.right,
        maxHeight: Math.max(0, room - highest - bottom - EDGE),
        maxWidth: width - spot.right - EDGE,
        transformOrigin: I18nManager.isRTL ? "top left" : "top right",
      };
    const wide = Math.min(most, width - 2 * EDGE);
    const atLeft = spot.left <= width - spot.right;
    const left = Math.max(
      EDGE,
      Math.min(atLeft ? spot.left : spot.right - wide, width - EDGE - wide),
    );
    // How far its lower edge is from the window's, when it's over the button.
    const under = Math.max(bottom + EDGE, room - spot.top - OVERLAP);
    return {
      // React Native swaps the two sides right to left, and these are the window's.
      ...(I18nManager.isRTL ? { right: left } : { left }),
      width: wide,
      transformOrigin: `${over ? "bottom" : "top"} ${atLeft ? "left" : "right"}`,
      ...(over
        ? { bottom: under, maxHeight: Math.max(0, room - highest - under) }
        : {
            top: Math.max(highest, Math.min(spot.bottom - OVERLAP, lowest)),
            maxHeight: Math.max(0, room - highest - bottom - EDGE),
          }),
    };
  };
  return (
    <View
      style={styles.room}
      onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
    >
      <Animated.View
        testID="popover"
        onLayout={(e) => {
          const tall = e.nativeEvent.layout.height;
          setHeight(tall);
          if ("left" in spot)
            setOver(
              (now) =>
                now ??
                (spot.bottom - OVERLAP + tall > room - bottom - EDGE &&
                  spot.top + OVERLAP - tall >= highest),
            );
        }}
        style={[
          styles.card,
          {
            ...place(),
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
    width: WIDTH,
    // 12 inside, so the corners follow the pills' 20.
    borderRadius: 24,
    overflow: "hidden",
  },
  content: { padding: 12, gap: 8 },
}));
