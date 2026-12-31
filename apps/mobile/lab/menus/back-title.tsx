import { View } from "react-native";
import { IconButton } from "@/ui/icon-button";
import { useTextScale } from "@/ui/large-text";
import { Text, themedStyles } from "@/ui/theme";

/** The top of a sheet you came to from another one, with the way back to it. */
export function BackTitle({
  title,
  subtitle,
  back,
  onBack,
}: {
  title: string;
  subtitle?: string;
  /** What a screen reader calls the sheet it goes back to. */
  back: string;
  onBack: () => void;
}) {
  const styles = useStyles();
  const scale = useTextScale();
  return (
    <View style={styles.row}>
      <View
        // Level with the title's first line, also when large text wraps it.
        style={[styles.arrow, { marginTop: Math.min(0, 13 * scale - 24) }]}
      >
        <IconButton
          icon="arrow_back"
          color="text"
          label={`Back to ${back}`}
          onPress={onBack}
        />
      </View>
      <View style={styles.words}>
        <Text role="title" accessibilityRole="header">
          {title}
        </Text>
        {subtitle && <Text role="small">{subtitle}</Text>}
      </View>
    </View>
  );
}

const useStyles = themedStyles(() => ({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  // So the arrow itself lines up with what's under it.
  arrow: { marginLeft: -12, marginBottom: -12 },
  words: { flex: 1, minWidth: 0, gap: 2 },
}));
