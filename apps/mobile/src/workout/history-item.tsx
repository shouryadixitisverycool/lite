import { gramsToUnit, type WeightUnit } from "@lite/core";
import { useRouter } from "expo-router";
import { Pressable, View } from "react-native";
import { Text, themedStyles } from "@/ui/theme";
import { PrMark } from "./pr-mark";
import type { HistoryRow } from "./read-history";
import { minutesBetween, shortDay, thousands } from "./summary-logic";

/** One finished workout, as History and home's Recent list it (spec, "History"). Opens its summary. */
export function HistoryItem({
  item,
  unit,
  divider,
}: {
  item: HistoryRow;
  unit: WeightUnit;
  divider: boolean;
}) {
  const styles = useStyles();
  const router = useRouter();
  const meta = `${item.sets} ${item.sets === 1 ? "set" : "sets"}, ${minutesBetween(item.startedAtMs, item.finishedAtMs)} min, ${thousands(gramsToUnit(item.volumeG, unit))} ${unit}`;
  const day = new Date(item.startedAtMs).getDate();
  return (
    <Pressable
      onPress={() =>
        router.push({ pathname: "/summary/[id]", params: { id: item.id } })
      }
      accessibilityRole="button"
      accessibilityLabel={`${item.title}, ${shortDay(item.startedAtMs)} ${day}, ${meta}${item.hasPr ? ", new best" : ""}`}
      style={({ pressed }) => [
        styles.item,
        divider && styles.divider,
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.date}>
        <Text role="date">{day}</Text>
        <Text role="minimum">{shortDay(item.startedAtMs)}</Text>
      </View>
      <View style={styles.grow}>
        <Text style={styles.strong}>{item.title}</Text>
        <Text role="small">{meta}</Text>
      </View>
      {item.hasPr && <PrMark />}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  pressed: { opacity: 0.6 },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 48,
  },
  divider: { borderTopWidth: 1, borderColor: c.line },
  date: { width: 40, alignItems: "center" },
}));
