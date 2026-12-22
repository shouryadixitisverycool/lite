import { platesPerSide, type WeightUnit } from "@lite/core";
import { View } from "react-native";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { platesFor } from "./logic";

// Plate height by weight (UI v1 spec, call 11). Unknown sizes fall back to the smallest.
const HEIGHT: Record<WeightUnit, Record<number, number>> = {
  kg: { 25: 56, 20: 52, 15: 46, 10: 40, 5: 32, 2.5: 26, 1.25: 22 },
  lb: { 45: 56, 35: 50, 25: 44, 10: 36, 5: 30, 2.5: 24 },
};
const BIG: Record<WeightUnit, number> = { kg: 10, lb: 25 };

/** The bar with each plate drawn and labelled on both sides, heaviest next to the collar. */
export function Barbell(props: { weight: number; unit: WeightUnit }) {
  const styles = useStyles();
  const c = useColors();
  const { unit } = props;
  const { plates, rest } = platesFor(platesPerSide(props.weight, unit), unit);
  const side = (flip: boolean) => {
    const drawn = plates.map((p, i) => (
      <View
        // biome-ignore lint/suspicious/noArrayIndexKey: plates repeat and never reorder
        key={i}
        style={[
          styles.plate,
          { height: HEIGHT[unit][p] ?? 22, minWidth: p >= BIG[unit] ? 26 : 18 },
        ]}
      >
        <Text style={styles.label} maxFontSizeMultiplier={1}>
          {p}
        </Text>
      </View>
    ));
    return <View style={styles.side}>{flip ? drawn.reverse() : drawn}</View>;
  };
  const label =
    plates.length === 0
      ? "Empty bar"
      : `${plates.join(", ")} a side${rest > 0 ? `, plus ${rest}` : ""}`;
  return (
    <View
      style={styles.root}
      accessible
      accessibilityLabel={label}
      accessibilityRole="image"
    >
      <View style={[styles.bar, { backgroundColor: c.faint }]} />
      <View style={styles.row}>
        <View style={styles.sleeve}>{side(true)}</View>
        <View style={styles.collar} />
        <View style={styles.middle} />
        <View style={styles.collar} />
        <View style={[styles.sleeve, styles.right]}>
          {side(false)}
          {rest > 0 && (
            <Text role="small" style={styles.rest} maxFontSizeMultiplier={1}>
              +{rest}
            </Text>
          )}
        </View>
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  root: { height: 56, marginHorizontal: 16, marginTop: 8 },
  bar: { position: "absolute", left: 0, right: 0, top: 26, height: 4 },
  row: { flex: 1, flexDirection: "row", alignItems: "center" },
  // Each sleeve holds a side's plates and clips a load too wide to draw.
  sleeve: {
    width: "34%",
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    overflow: "hidden",
  },
  right: { justifyContent: "flex-start" },
  side: { flexDirection: "row", alignItems: "center", gap: 2 },
  middle: { flex: 1 },
  collar: {
    width: 4,
    height: 14,
    marginHorizontal: 4,
    backgroundColor: c.muted,
  },
  // Wider than its minimum when the number needs it ("1.25").
  plate: {
    paddingHorizontal: 2,
    borderRadius: 3,
    backgroundColor: c.text,
    alignItems: "center",
    justifyContent: "center",
  },
  // Its own fill, or the bar runs through the number.
  rest: { paddingHorizontal: 4, backgroundColor: c.surface },
  label: {
    fontFamily: fonts.condensed,
    fontSize: 14,
    color: c.background,
  },
}));
