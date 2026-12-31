import { View } from "react-native";
import { Segmented } from "@/ui/segmented";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { workout } from "../../menus/store";

/** Says who sees it now, where "Make private" said what a tap would do. */
export function WhoSees() {
  const { isPrivate } = workout.use();
  return (
    <Segmented
      label="Who can see this workout"
      value={isPrivate ? "me" : "friends"}
      onChange={(v) => workout.set({ isPrivate: v === "me" })}
      options={[
        { value: "friends", label: "Friends see it" },
        { value: "me", label: "Only me", icon: "lock" },
      ]}
    />
  );
}

export function WorkoutNotes({ autoFocus = false }: { autoFocus?: boolean }) {
  const { notes } = workout.use();
  return (
    <TextField
      value={notes}
      onChangeText={(text) => workout.set({ notes: text })}
      placeholder="How's it going?"
      accessibilityLabel="Workout notes"
      multiline
      autoFocus={autoFocus}
    />
  );
}

/** Friends who train now, as the letters of their names. */
export function Faces({ names }: { names: string[] }) {
  const styles = useStyles();
  return (
    <View
      style={styles.faces}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {names.map((name) => (
        <View key={name} style={styles.face}>
          <Text allowFontScaling={false} style={styles.letter}>
            {name[0]}
          </Text>
        </View>
      ))}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  faces: { flexDirection: "row", gap: 4 },
  face: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.accent,
  },
  letter: { fontWeight: "600", color: c.onAccent },
}));
