import type { FriendPrSet, WeightUnit } from "@lite/core";
import { View } from "react-native";
import { Bell } from "@/iron/parts";
import { Text, themedStyles } from "@/ui/theme";
import { type ReactionSummary, setValueLabel } from "./logic";

/** A friend's record in brass, with a bell to ring. */
export function Record({
  pr,
  owner,
  unit,
  nameOf,
  summary,
  onPress,
}: {
  pr: FriendPrSet;
  owner: string;
  unit: WeightUnit;
  nameOf: (exerciseId: string) => string | undefined;
  summary: ReactionSummary;
  onPress: () => void;
}) {
  const styles = useStyles();
  const exercise = pr.exerciseId
    ? (nameOf(pr.exerciseId) ?? "Unknown exercise")
    : "";
  const value = setValueLabel(pr.set, unit);
  return (
    <View style={styles.record}>
      <View
        style={styles.recordText}
        accessible
        accessibilityLabel={`PR: ${exercise} ${value}`}
      >
        <Text style={styles.recordName} numberOfLines={1}>
          {exercise}
        </Text>
        <Text style={styles.recordValue} numberOfLines={1}>
          {value}
        </Text>
      </View>
      <Bell
        on
        summary={summary}
        label={`${owner}'s ${exercise} ${value}`}
        onPress={onPress}
      />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  record: {
    minHeight: 50,
    borderRadius: 8,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: c.pr,
  },
  recordText: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 14,
  },
  recordName: { flexShrink: 1, fontSize: 20, color: c.onBrass },
  recordValue: {
    flexShrink: 0,
    fontSize: 22,
    fontWeight: "800",
    color: c.onBrass,
  },
}));
