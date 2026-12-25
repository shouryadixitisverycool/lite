import type { WeightUnit } from "@lite/core";
import { View } from "react-native";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** What a pill reads, and what a screen reader says for it. `none` is a weight of 0. */
export const helpWords = (on: boolean, none: boolean) => ({
  text: on ? (none ? "no help" : "help") : "added",
  accessibilityLabel: on ? (none ? "No help" : "Help") : "Added weight",
  accessibilityHint: on ? "Switches to added weight" : "Switches to help",
});

/** Says whether a weight is help or added, and a tap switches it. The unit is under it, in the same 48 dp. */
export function HelpPill(props: {
  on: boolean;
  /** The weight is 0. */
  none: boolean;
  unit?: WeightUnit;
  /** Whose weight it is, for a screen reader. */
  of?: string;
  onFlip(): void;
}) {
  const styles = useStyles();
  const { on, none, unit } = props;
  const { text, accessibilityLabel, ...hint } = helpWords(on, none);
  return (
    <Pressable
      onPress={props.onFlip}
      accessibilityRole="button"
      accessibilityLabel={
        props.of ? `${props.of}, ${accessibilityLabel}` : accessibilityLabel
      }
      {...hint}
      style={styles.touch}
    >
      <View style={[styles.pill, on && !none && styles.on]}>
        <Text
          style={[styles.text, on && !none && styles.textOn]}
          numberOfLines={1}
          maxFontSizeMultiplier={1.3}
        >
          {text}
        </Text>
      </View>
      {unit && (
        <Text style={styles.unit} maxFontSizeMultiplier={1.3}>
          {unit}
        </Text>
      )}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  touch: {
    minWidth: 48,
    minHeight: 48,
    gap: 2,
    alignItems: "flex-start",
    justifyContent: "center",
  },
  pill: {
    minHeight: 26,
    paddingHorizontal: 9,
    borderRadius: 8,
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  on: { backgroundColor: c.primary },
  text: { fontSize: 14, fontWeight: "600" },
  textOn: { color: c.onPrimary },
  unit: { fontSize: 16, color: c.muted },
}));
