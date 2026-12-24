import type { ComponentProps } from "react";
import { Modal, Pressable, View } from "react-native";
import { NumberPad } from "./number-pad";
import { Text, themedStyles } from "./theme";

/** A sheet to type one number on lite's own pad. Mount it to open it. */
export function PadSheet({
  title,
  readout,
  readoutLabel,
  onClose,
  ...pad
}: ComponentProps<typeof NumberPad> & {
  title: string;
  /** What's typed so far, and how a screen reader says it. */
  readout: string;
  readoutLabel?: string;
  onClose(): void;
}) {
  const styles = useStyles();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <View style={styles.sheet}>
          <View style={styles.head}>
            <Text role="heading">{title}</Text>
            <Text
              role="readout"
              accessibilityLabel={readoutLabel}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {readout}
            </Text>
          </View>
          <NumberPad {...pad} />
        </View>
      </View>
    </Modal>
  );
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.3)",
  },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 16,
    paddingBottom: 20,
    gap: 16,
  },
  head: { paddingHorizontal: 16, gap: 8 },
}));
