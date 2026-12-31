// The sheet the menus share. It floats with One UI and docks with Material.
import type { ReactNode } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "@/ui/appearance";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { themedStyles } from "@/ui/theme";

/** No Cancel: a drag, a tap outside and back close it, and a screen reader finds "Close" on the dim. */
export function MenuSheet({
  visible,
  onClose,
  onBack,
  children,
  footer,
}: {
  visible: boolean;
  onClose: () => void;
  /** For one you came to from another. The system's back does it too. */
  onBack?: () => void;
  children: ReactNode;
  /** Stays under what scrolls. */
  footer?: ReactNode;
}) {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  const floats = useAppearance().nav === "one-ui";
  return (
    <BottomSheet
      visible={visible}
      avoidsKeyboard
      onClose={onClose}
      onBack={onBack ?? onClose}
      style={{
        ...styles.sheet,
        ...(floats && { ...styles.floating, marginBottom: 8 + bottom }),
      }}
    >
      <SheetScroll
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        {children}
      </SheetScroll>
      {footer}
    </BottomSheet>
  );
}

const useStyles = themedStyles(() => ({
  sheet: {
    maxHeight: "88%",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 20,
  },
  floating: {
    marginHorizontal: 8,
    borderRadius: 16,
    paddingBottom: 16,
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 16 },
}));
