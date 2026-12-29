import { createContext, type ReactNode, useContext } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { themedStyles } from "./theme";

/** The window's bottom inset, which the in-progress bar's frame hides from screens. A sheet covers that bar, so it needs the real one. */
export const WindowBottomInset = createContext<number | null>(null);

/**
 * The frame of every bottom sheet: it slides up over a dimmed screen, and a tap
 * outside or back closes it. A plain RN Modal, so it looks the same on Android,
 * iOS and web.
 */
export function BottomSheet({
  visible = true,
  closeLabel = "Close",
  avoidsKeyboard = false,
  testID,
  style,
  onClose,
  children,
}: {
  visible?: boolean;
  /** What a screen reader says for the dim. Null hides it, for a sheet whose own button closes it. */
  closeLabel?: string | null;
  /** For a sheet with a text field. A modal doesn't resize for the keyboard, which would cover it. */
  avoidsKeyboard?: boolean;
  /** The dim's is this with "-scrim" after it. */
  testID?: string;
  /** Give a sheet that scrolls a `maxHeight`. */
  style?: ViewStyle;
  onClose(): void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const own = useSafeAreaInsets().bottom;
  const bottom = useContext(WindowBottomInset) ?? own;
  const hidden = closeLabel === null;
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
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
        <View
          testID={testID}
          style={[styles.sheet, { paddingBottom: 16 + bottom }, style]}
          // It would hide a labelled dim too.
          accessibilityViewIsModal={hidden}
        >
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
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
