import { useEffect, useState } from "react";
import { Keyboard, TextInput } from "react-native";
import { Icon } from "@/ui/icon";
import { useTextScale } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { NotesInput } from "@/workout/components";

/** Your note on the exercise's page. Until you write one it's only a quiet button. */
export function ExerciseNote({
  name,
  value,
  onCommit,
}: {
  name: string;
  value: string;
  /** False when it couldn't save. */
  onCommit: (text: string) => Promise<boolean>;
}) {
  const styles = useStyles();
  const [writing, setWriting] = useState(false);
  const scale = useTextScale();
  // Android's back only hides the keyboard, and the empty field would stay.
  useEffect(() => {
    if (!writing) return;
    const hidden = Keyboard.addListener("keyboardDidHide", () =>
      TextInput.State.currentlyFocusedInput()?.blur(),
    );
    return () => hidden.remove();
  }, [writing]);
  if (writing || value.trim() !== "")
    return (
      <NotesInput
        value={value}
        placeholder="Add a note, like seat height"
        label={`${name} note`}
        // An empty one is only here because you tapped.
        autoFocus={value.trim() === ""}
        onWriting={setWriting}
        onCommit={onCommit}
      />
    );
  return (
    <Pressable
      haptic="tap"
      onPress={() => setWriting(true)}
      accessibilityRole="button"
      accessibilityLabel={`Add a note for ${name}`}
      style={styles.add}
    >
      <Icon name="add" size="small" color="muted" scale={scale} />
      <Text role="small">Note</Text>
    </Pressable>
  );
}

const useStyles = themedStyles(() => ({
  add: {
    minHeight: 48,
    // The page's gaps already keep it apart, and it should look small.
    marginVertical: -16,
    paddingRight: 16,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
  },
}));
