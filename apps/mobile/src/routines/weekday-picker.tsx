import type { Weekday } from "@lite/core";
import { View } from "react-native";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { WEEKDAYS } from "./weekdays";

/** The days a routine is planned for: seven toggles in one row, none on by default. */
export function WeekdayPicker({
  days,
  onToggle,
}: {
  days: readonly Weekday[];
  /** One day, so two quick taps can both count. */
  onToggle: (day: Weekday) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      {WEEKDAYS.map(({ day, letter, name }) => {
        const on = days.includes(day);
        return (
          <Pressable
            key={day}
            haptic="tick"
            onPress={() => onToggle(day)}
            // 48 high to touch, like Chip. The width is what a seventh of the screen leaves.
            hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
            accessibilityRole="checkbox"
            accessibilityLabel={name}
            accessibilityState={{ checked: on }}
            style={[styles.day, on && styles.on]}
          >
            <Text style={[styles.letter, on && styles.onLetter]}>{letter}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  row: { flexDirection: "row", gap: 4 },
  // Chip's look, sized to fit seven across.
  day: {
    flex: 1,
    maxWidth: 56,
    minHeight: 36,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: dark ? c.secondary : c.text,
    backgroundColor: dark ? c.secondary : undefined,
    alignItems: "center",
    justifyContent: "center",
  },
  on: { backgroundColor: c.primary, borderColor: c.primary },
  letter: { fontSize: 14, fontWeight: "600" },
  onLetter: { color: c.onPrimary },
}));
