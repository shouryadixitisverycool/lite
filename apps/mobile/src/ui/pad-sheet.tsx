import type { ComponentProps } from "react";
import { View } from "react-native";
import { BottomSheet } from "./bottom-sheet";
import { NumberPad } from "./number-pad";
import { Text, themedStyles } from "./theme";

/** A sheet to type one number on lite's own pad. Mount it to open it. */
export function PadSheet({
  title,
  readout,
  readoutLabel,
  typed,
  onClose,
  ...pad
}: ComponentProps<typeof NumberPad> & {
  title: string;
  /** What's typed so far, and how a screen reader says it. */
  readout: string;
  readoutLabel?: string;
  /** Something is typed, so a drag no longer closes it. */
  typed: boolean;
  onClose(): void;
}) {
  const styles = useStyles();
  return (
    <BottomSheet style={styles.sheet} drags={!typed} onClose={onClose}>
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
      <View style={styles.pad}>
        <NumberPad {...pad} />
      </View>
    </BottomSheet>
  );
}

const useStyles = themedStyles(() => ({
  sheet: { gap: 16 },
  head: { gap: 8 },
  // The pad brings its own space at the sides and the bottom.
  pad: { marginHorizontal: -16, marginBottom: -12 },
}));
