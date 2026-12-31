import type { Uuid, WeightUnit } from "@lite/core";
import { View } from "react-native";
import { barFor, useKit } from "@/iron/gym";
import { loadBar, USUAL } from "@/iron/load";
import { PLATES } from "@/iron/plates";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";

// Plate height by weight (UI v1 spec, call 11), in the order of `PLATES`.
const HEIGHTS: Record<WeightUnit, readonly number[]> = {
  kg: [56, 52, 46, 40, 32, 26, 22],
  lb: [56, 50, 44, 36, 30, 24],
};
/** A size you added is as tall as the nearest one listed. */
const heightOf = (value: number, unit: WeightUnit): number => {
  const off = PLATES[unit].map((p) => Math.abs(p.value - value));
  return HEIGHTS[unit][off.indexOf(Math.min(...off))] ?? 22;
};
const BIG: Record<WeightUnit, number> = { kg: 10, lb: 25 };

/** The bar with each plate drawn and labelled on both sides, heaviest next to the collar. */
export function Barbell(props: {
  exerciseId: Uuid;
  weight: number;
  unit: WeightUnit;
  /** The colour behind it. The words on the bar are filled with it. */
  on?: "surface" | "background";
}) {
  const styles = useStyles();
  const c = useColors();
  const { unit, on = "surface" } = props;
  // Its own fill, or the bar runs through the words.
  const words = { paddingHorizontal: 4, backgroundColor: c[on] };
  const kit = useKit(unit);
  const { bar, plates, odd } = loadBar(
    props.weight,
    { bars: kit.barbell, plates: kit.plates },
    barFor(props.exerciseId, unit, props.weight, kit.barbell),
  );
  const rest = Math.max(0, odd / 2);
  // The usual bar goes without saying.
  const name = bar === USUAL[unit].barbell[0] ? null : `${bar} ${unit} bar`;
  const side = (flip: boolean) => {
    const drawn = plates.map((p, i) => (
      <View
        // biome-ignore lint/suspicious/noArrayIndexKey: plates repeat and never reorder
        key={i}
        style={[
          styles.plate,
          { height: heightOf(p, unit), minWidth: p >= BIG[unit] ? 26 : 18 },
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
    (plates.length === 0 ? "Empty bar" : `${plates.join(", ")} a side`) +
    (rest > 0 ? `, plus ${rest}` : "") +
    (name ? `, ${name}` : "");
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
        <View style={styles.middle}>
          {name && (
            <Text role="small" style={words} maxFontSizeMultiplier={1}>
              {name}
            </Text>
          )}
        </View>
        <View style={styles.collar} />
        <View style={[styles.sleeve, styles.right]}>
          {side(false)}
          {rest > 0 && (
            <Text role="small" style={words} maxFontSizeMultiplier={1}>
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
  middle: { flex: 1, alignItems: "center" },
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
  label: {
    fontFamily: fonts.condensed,
    fontSize: 14,
    color: c.background,
  },
}));
