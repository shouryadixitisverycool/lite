import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  type PanResponderGestureState,
  Platform,
  Pressable,
  StyleSheet,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuestion } from "./question";
import { themedStyles } from "./theme";

/** The window's bottom inset, which the in-progress bar's frame hides from screens. A sheet covers that bar, so it needs the real one. */
export const WindowBottomInset = createContext<number | null>(null);

/**
 * The frame of every bottom sheet: it slides up over a dimmed screen, and a tap
 * outside or back closes it. A plain RN Modal, so it looks the same on Android,
 * iOS and web. Only one shows at a time: it steps aside while `confirmAction`
 * asks something, and then comes back. State you want to keep through that
 * lives outside it.
 */
export function BottomSheet({
  visible = true,
  closeLabel = "Close",
  avoidsKeyboard = false,
  question = false,
  scrolls = false,
  testID,
  style,
  onShow,
  onClose,
  children,
}: {
  visible?: boolean;
  /** What a screen reader says for the dim. Null hides it, for a sheet whose own button closes it. */
  closeLabel?: string | null;
  /** For a sheet with a text field. A modal doesn't resize for the keyboard, which would cover it. */
  avoidsKeyboard?: boolean;
  /** The one `confirmAction` asks with. Dragging it down closes it too. */
  question?: boolean;
  /** Its content is too tall and scrolls. A drag would take the touch from it, so there is none. */
  scrolls?: boolean;
  /** The dim's is this with "-scrim" after it. */
  testID?: string;
  /** Give a sheet that scrolls a `maxHeight`. */
  style?: ViewStyle;
  /** Once it's on screen. */
  onShow?: () => void;
  onClose(): void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const own = useSafeAreaInsets().bottom;
  const bottom = useContext(WindowBottomInset) ?? own;
  const hidden = closeLabel === null;
  const asking = useQuestion() !== null;
  const shown = useTurn(visible && (question || !asking));
  const drag = useDragDown(onClose);
  return (
    <Modal
      visible={shown}
      transparent
      animationType="slide"
      onShow={onShow}
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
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
            : { accessibilityRole: "button", accessibilityLabel: closeLabel })}
        />
        <Animated.View
          testID={testID}
          {...(question && !scrolls && drag.handlers)}
          style={[
            styles.sheet,
            { paddingBottom: 16 + bottom },
            style,
            question && { transform: [{ translateY: drag.y }] },
          ]}
          // It would hide a labelled dim too.
          accessibilityViewIsModal={hidden}
        >
          {children}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** How long iOS takes to slide a modal away. */
const LEAVE_MS = 500;
let leftAt = 0;

/** iOS drops a modal that opens while another one leaves, so there it waits. */
function useTurn(wanted: boolean): boolean {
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

/** Past this far down, or a flick, letting go closes the sheet. */
const DRAG_CLOSES = 80;
const FLICK = 0.5;

/** The sheet follows a finger down, and springs back if it wasn't far enough. */
function useDragDown(onClose: () => void) {
  const y = useRef(new Animated.Value(0)).current;
  const close = useRef(onClose);
  close.current = onClose;
  const pan = useRef<ReturnType<typeof PanResponder.create>>(null);
  if (!pan.current) {
    const back = () =>
      Animated.spring(y, {
        toValue: 0,
        bounciness: 0,
        useNativeDriver: true,
      }).start();
    const isDown = (g: PanResponderGestureState) =>
      g.dy > 8 && g.dy > Math.abs(g.dx) * 1.5;
    let dragging = false;
    pan.current = PanResponder.create({
      // RN's Modal takes any touch nobody else does, and then the sheet would never hear of the drag.
      onStartShouldSetPanResponder: () => {
        dragging = false;
        return true;
      },
      // A button has the touch until it turns into a drag. The distance starts again from there.
      onMoveShouldSetPanResponder: (_, g) => {
        dragging = isDown(g);
        return dragging;
      },
      onPanResponderMove: (_, g) => {
        dragging ||= isDown(g);
        if (dragging) y.setValue(Math.max(0, g.dy));
      },
      onPanResponderRelease: (_, g) => {
        if (!dragging) return;
        if (g.dy > DRAG_CLOSES || g.vy > FLICK) close.current();
        else back();
      },
      onPanResponderTerminate: back,
    });
  }
  return { y, handlers: pan.current.panHandlers };
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
}));
