import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { useTextScale } from "@/ui/large-text";
import { Text, themedStyles } from "@/ui/theme";

const CELL = 36;
/** How much of that is the number. */
const CELL_TEXT = 24;

/** A logged set's number on accent, with an arrow when it set a record. For a finished workout and a friend's. */
export function SetCell({ label, pr }: { label: string; pr: boolean }) {
  const styles = useStyles();
  // As wide as two digits need, which grow with the text.
  const size = CELL - CELL_TEXT + CELL_TEXT * useTextScale();
  return (
    <View
      style={[styles.cell, { width: size, height: size }]}
      accessible
      accessibilityLabel={`Set ${label}${pr ? ", new best" : ""}`}
    >
      {pr && (
        <View style={styles.arrow}>
          <Icon name="arrow_upward" size="tiny" color="onAccent" />
        </View>
      )}
      <Text style={styles.text}>{label}</Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  cell: {
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.accent,
  },
  arrow: { position: "absolute", top: 1, right: 0 },
  text: { fontSize: 16, fontWeight: "600", color: c.onAccent },
}));
