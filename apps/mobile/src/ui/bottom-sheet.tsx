import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
  usePanGesture,
} from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuestion } from "./question";
import { useReduceMotion } from "./reduce-motion";
import { themedStyles } from "./theme";

/** The window's bottom inset, which the in-progress bar's frame hides from screens. A sheet covers that bar, so it needs the real one. */
export const WindowBottomInset = createContext<number | null>(null);

/**
 * The frame of every bottom sheet: it slides up over a dimmed screen, and a tap
 * outside, back or dragging it down closes it. What scrolls in it is a
 * `SheetScroll`, so the two share the drag. A plain RN Modal, so it looks the same on Android,
 * iOS and web. Only one shows at a time: it steps aside while `confirmAction`
 * asks something, and then comes back. State you want to keep through that
 * lives outside it.
 */
export function BottomSheet({
  visible = true,
  closeLabel = "Close",
  avoidsKeyboard = false,
  question = false,
  drags = true,
  testID,
  style,
  onShow,
  onClose,
  onBack = onClose,
  children,
}: {
  visible?: boolean;
  /** What a screen reader says for the dim. Null hides it, for a sheet whose own button closes it. */
  closeLabel?: string | null;
  /** For a sheet with a text field. A modal doesn't resize for the keyboard, which would cover it. */
  avoidsKeyboard?: boolean;
  /** The one `confirmAction` asks with. */
  question?: boolean;
  /** False while a slip would lose something typed, or when it needs an answer. */
  drags?: boolean;
  /** The dim's is this with "-scrim" after it. */
  testID?: string;
  /** Give a sheet that scrolls a `maxHeight`. */
  style?: ViewStyle;
  /** Once it's on screen. */
  onShow?: () => void;
  onClose(): void;
  /** The system's back, for a sheet you came to from another one. */
  onBack?: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const own = useSafeAreaInsets().bottom;
  const bottom = useContext(WindowBottomInset) ?? own;
  const hidden = closeLabel === null;
  const asking = useQuestion() !== null;
  const shown = useTurn(visible && (question || !asking));
  return (
    <Modal
      visible={shown}
      transparent
      animationType="slide"
      onShow={onShow}
      onRequestClose={onBack}
      statusBarTranslucent
      navigationBarTranslucent
    >
      {/* A modal is a window of its own on Android, and gestures need a root in each. */}
      <GestureHandlerRootView style={styles.window}>
        <KeyboardAvoidingView
          style={styles.root}
          behavior="padding"
          enabled={avoidsKeyboard}
        >
          <Pressable
            testID={testID && `${testID}-scrim`}
            style={styles.scrim}
            onPress={onClose}
            {...(hidden
              ? { accessible: false, importantForAccessibility: "no" }
              : {
                  accessibilityRole: "button",
                  accessibilityLabel: closeLabel,
                })}
          />
          <Panel
            testID={testID}
            drags={drags}
            style={[styles.sheet, { paddingBottom: 16 + bottom }, style]}
            // It would hide a labelled dim too.
            accessibilityViewIsModal={hidden}
            onClose={onClose}
          >
            {children}
          </Panel>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

/** The sheet itself. It's only there while the modal is up, so each time it starts in its place. */
function Panel({
  drags,
  style,
  onClose,
  children,
  ...props
}: {
  testID: string | undefined;
  drags: boolean;
  style: StyleProp<ViewStyle>;
  accessibilityViewIsModal: boolean;
  onClose(): void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const [scrolled, setScrolled] = useState(0);
  const addScrolled = useCallback(() => {
    setScrolled((n) => n + 1);
    return () => setScrolled((n) => n - 1);
  }, []);
  const canDrag = drags && scrolled === 0;
  const drag = useDragDown(canDrag, onClose);
  return (
    <GestureDetector gesture={drag.pan}>
      <Animated.View
        {...props}
        collapsable={false}
        style={[style, { transform: [{ translateY: drag.y }] }]}
      >
        <ScrolledContext.Provider value={addScrolled}>
          {children}
        </ScrolledContext.Provider>
        {canDrag && (
          <View
            testID="sheet-grabber"
            style={styles.grabber}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          />
        )}
      </Animated.View>
    </GestureDetector>
  );
}

/** How long iOS takes to slide a modal away. */
const LEAVE_MS = 500;
let leftAt = 0;

/** iOS drops a modal that opens while another one leaves, so there it waits. Every modal that can follow another uses it. */
export function useTurn(wanted: boolean): boolean {
  const waits = Platform.OS === "ios";
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!waits || !wanted) return;
    const wait = Math.max(0, leftAt + LEAVE_MS - Date.now());
    let opened = false;
    const timer = setTimeout(() => {
      opened = true;
      setReady(true);
    }, wait);
    return () => {
      clearTimeout(timer);
      setReady(false);
      if (opened) leftAt = Date.now();
    };
  }, [waits, wanted]);
  return wanted && (ready || !waits);
}

/** Past this far down, or a flick in points a second, letting go closes the sheet. */
const DRAG_CLOSES = 80;
const FLICK = 500;
/** Just under how far Android lets a finger go before a list scrolls, so at the top of one the sheet gets the drag. */
const DRAG_STARTS = 7;
/** Further than that, because a fast flick is already some way sideways the first time it's seen. */
const DRAG_FAILS_X = 16;

/** The sheet follows a finger down, and springs back if it wasn't far enough. */
function useDragDown(enabled: boolean, onClose: () => void) {
  const y = useRef(new Animated.Value(0)).current;
  const reduce = useReduceMotion() !== false;
  const latest = useRef({ onClose, reduce });
  latest.current = { onClose, reduce };
  const config = useMemo(
    () => ({
      testID: "sheet-drag",
      enabled,
      maxPointers: 1,
      activeOffsetY: DRAG_STARTS,
      // Up is a scroll, and sideways belongs to what's in the sheet.
      failOffsetY: -DRAG_STARTS,
      failOffsetX: [-DRAG_FAILS_X, DRAG_FAILS_X] as [number, number],
      onUpdate: (e: { translationY: number }) =>
        y.setValue(Math.max(0, e.translationY)),
      onDeactivate: (e: {
        canceled: boolean;
        translationY: number;
        velocityY: number;
      }) => {
        const far = e.translationY > DRAG_CLOSES && e.velocityY > -FLICK;
        if (!e.canceled && (far || e.velocityY > FLICK))
          latest.current.onClose();
        else if (latest.current.reduce) y.setValue(0);
        else
          Animated.spring(y, {
            toValue: 0,
            bounciness: 0,
            useNativeDriver: true,
          }).start();
      },
    }),
    [enabled, y],
  );
  return { y, pan: usePanGesture(config) };
}

/** Tells the sheet that a list in it isn't at its top. Returns how to take that back. */
const ScrolledContext = createContext<() => () => void>(() => () => {});

/**
 * The `ScrollView` for inside a sheet. Dragging down closes the sheet only
 * while this is at its top. It takes no touch when everything fits.
 */
export function SheetScroll({
  onLayout,
  onContentSizeChange,
  ...props
}: Omit<
  ComponentProps<typeof ScrollView>,
  "onScroll" | "scrollEnabled" | "bounces"
>) {
  const addScrolled = useContext(ScrolledContext);
  const [room, setRoom] = useState(0);
  const [height, setHeight] = useState(0);
  const [below, setBelow] = useState(false);
  const scrolls = height > room + 1;
  const scrolled = scrolls && below;
  // Once it all fits it's at its top, and Android may not say so with a scroll.
  if (below && !scrolls) setBelow(false);
  useLayoutEffect(
    () => (scrolled ? addScrolled() : undefined),
    [scrolled, addScrolled],
  );
  return (
    <ScrollView
      {...props}
      bounces={false}
      scrollEnabled={scrolls}
      scrollEventThrottle={16}
      onScroll={(e) => setBelow(e.nativeEvent.contentOffset.y > 1)}
      onLayout={(e) => {
        setRoom(e.nativeEvent.layout.height);
        onLayout?.(e);
      }}
      onContentSizeChange={(w, h) => {
        setHeight(h);
        onContentSizeChange?.(w, h);
      }}
    />
  );
}

const useStyles = themedStyles((c) => ({
  window: { flex: 1 },
  root: { flex: 1, justifyContent: "flex-end" },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  // In the padding every sheet has above its content, so it takes no room.
  grabber: {
    position: "absolute",
    top: 6,
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.faint,
    pointerEvents: "none",
  },
}));
