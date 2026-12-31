import { useState } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { workout } from "../../menus/store";
import { WorkoutNotes } from "./parts";

/** Two small buttons. Note shows what you wrote, and opens the box under them. */
export function AddRow({ onExercise }: { onExercise: () => void }) {
  const styles = useStyles();
  const large = useLargeText();
  const { notes } = workout.use();
  const [writing, setWriting] = useState(false);
  const note = notes.trim();
  return (
    <View style={styles.box}>
      <View style={[styles.row, large && styles.stacked]}>
        <Pressable
          onPress={onExercise}
          accessibilityRole="button"
          accessibilityLabel="Add exercise"
          style={[styles.button, large && styles.whole]}
        >
          <Icon name="add" size="small" />
          <Text style={styles.text}>Exercise</Text>
        </Pressable>
        <Pressable
          haptic="tap"
          onPress={() => setWriting(!writing)}
          accessibilityRole="button"
          accessibilityLabel={note ? `Note, ${note}` : "Add note"}
          accessibilityState={{ expanded: writing }}
          style={[styles.button, large && styles.whole]}
        >
          {!note && <Icon name="add" size="small" />}
          <Text style={styles.text} numberOfLines={1}>
            {note || "Note"}
          </Text>
        </Pressable>
      </View>
      {writing && <WorkoutNotes autoFocus />}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  box: {
    width: 320,
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingVertical: 4,
    gap: 8,
  },
  row: { flexDirection: "row", gap: 8 },
  stacked: { flexDirection: "column" },
  whole: { flex: 0 },
  button: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    borderRadius: 24,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    backgroundColor: c.secondary,
  },
  text: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
}));
