// One exercise of a finished workout in one line, with its weight or the record it set and what that beat.
import type { WeightUnit } from "@lite/core";
import { View } from "react-native";
import { weightText } from "@/home/lifts";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { tie } from "@/ui/tie";
import { PrMark } from "@/workout/pr-mark";
import type { Lift } from "./finished-lifts";

export function LiftLine({
  lift: l,
  unit,
  showSets,
  hint,
  onPress,
}: {
  lift: Lift;
  unit: WeightUnit;
  /** Its sets under the name, when it has no record. */
  showSets?: boolean;
  hint?: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const weight = l.view && weightText(l.view, unit);
  const top = l.records[0];
  const under = top
    ? top.was
      ? `${top.label}, was ${top.was}`
      : top.label
    : showSets && weight && l.view?.sets;
  const value = tie(top?.now ?? weight ?? l.view?.sets ?? "Not done");
  return (
    <Pressable
      feedback="dim"
      style={[styles.line, large && styles.large]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[l.name, value, under].filter(Boolean).join(", ")}
      accessibilityHint={hint}
    >
      <View style={!large && styles.name}>
        <Text style={styles.strong}>{l.name}</Text>
        {under && <Text role="small">{under}</Text>}
      </View>
      <View style={styles.value}>
        {top && <PrMark />}
        <Text role={top ? "date" : "body"} style={!top && styles.quiet}>
          {value}
        </Text>
      </View>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  line: {
    flexDirection: "row",
    alignItems: "center",
    columnGap: 12,
    minHeight: 56,
    paddingVertical: 6,
    paddingHorizontal: 16,
  },
  large: {
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "center",
  },
  name: { flexGrow: 1, flexShrink: 1, flexBasis: 120 },
  value: { flexDirection: "row", alignItems: "center", gap: 8 },
  strong: { fontWeight: "600" },
  quiet: { color: c.muted },
}));
