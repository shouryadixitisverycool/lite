import type { FriendOverview } from "@lite/core";
import { View } from "react-native";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** Who trained on which day, oldest day first (`localDayBoundaries`, today last). */
export function WeekStrip({
  letters,
  friends,
  onPress,
}: {
  letters: string[];
  friends: readonly FriendOverview[];
  onPress: (userId: string) => void;
}) {
  const styles = useStyles();
  const today = letters.length - 1;
  const large = useLargeText();
  return (
    <View style={styles.strip}>
      <View
        style={styles.stripRow}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        {!large && <View style={styles.stripName} />}
        {letters.map((l, i) => (
          <Text
            // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
            key={i}
            role="minimum"
            style={[styles.cell, i === today && styles.today]}
          >
            {l}
          </Text>
        ))}
      </View>
      {friends.map((f) => (
        <Pressable
          feedback="dim"
          key={f.owner.userId}
          style={[styles.stripRow, large && styles.stripRowLarge]}
          onPress={() => onPress(f.owner.userId)}
          accessibilityRole="button"
          accessibilityLabel={`${f.owner.displayName} trained ${f.trainedDays.filter(Boolean).length} of the last ${f.trainedDays.length} days`}
          accessibilityHint="Opens their profile"
        >
          <Text
            style={[styles.stripNameText, large && styles.stripNameLarge]}
            numberOfLines={large ? undefined : 1}
          >
            {f.owner.displayName}
          </Text>
          <View style={[styles.stripDays, !large && styles.stripDaysBeside]}>
            {f.trainedDays.map((trained, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
              <View key={i} style={styles.cellBox}>
                {/* Not collapsable, so a day that fills in later keeps its radius (see AppTabBar). */}
                <View
                  collapsable={false}
                  style={[styles.day, trained && styles.dayOn]}
                />
              </View>
            ))}
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  strip: {},
  stripRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    gap: 4,
  },
  stripName: { width: 80 },
  stripNameText: { width: 80, fontSize: 14, paddingRight: 8 },
  // Large text puts the name above its days.
  stripRowLarge: { flexDirection: "column", alignItems: "stretch" },
  stripNameLarge: { width: "auto", paddingRight: 0 },
  stripDays: { flexDirection: "row", gap: 4 },
  stripDaysBeside: { flex: 1 },
  cell: { flex: 1, textAlign: "center" },
  today: { color: c.text, fontWeight: "600" },
  cellBox: { flex: 1 },
  // Rest days stay blank (UI v1 spec, "Friends").
  day: { height: 24, borderRadius: 8 },
  dayOn: { backgroundColor: c.accent },
}));
