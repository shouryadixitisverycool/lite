import type { ComponentProps, ComponentRef, ReactNode, Ref } from "react";
import type { ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "@/ui/appearance";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { themedStyles } from "@/ui/theme";

/** The sheet of the exercise and rest menus. It floats with One UI and docks with Material. */
export function MenuSheet({
  visible = true,
  testID,
  scrollRef,
  onLayout,
  onClose,
  onBack,
  children,
}: {
  visible?: boolean;
  testID?: string;
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>;
  /** Of what scrolls. */
  onLayout?: ComponentProps<typeof SheetScroll>["onLayout"];
  onClose: () => void;
  /** The system's back, for a sheet you came to from another one. */
  onBack?: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  const floats = useAppearance().nav === "one-ui";
  return (
    <BottomSheet
      visible={visible}
      avoidsKeyboard
      {...(testID && { testID })}
      onClose={onClose}
      {...(onBack && { onBack })}
      style={{
        ...styles.sheet,
        ...(floats && { ...styles.floating, marginBottom: 8 + bottom }),
      }}
    >
      <SheetScroll
        ref={scrollRef}
        onLayout={onLayout}
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        {children}
      </SheetScroll>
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
  floating: { marginHorizontal: 8, borderRadius: 16, paddingBottom: 16 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 16 },
}));
