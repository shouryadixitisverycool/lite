// Both notes of an exercise in one box. You write first, and the picker under it says how long it stays.
import { useState } from "react";
import { View } from "react-native";
import { Segmented } from "@/ui/segmented";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { editLift, type Lift } from "./store";

type Kind = "always" | "today";

const HELP: Record<Kind, string> = {
  always: "Shows every time you do it. Only you see it.",
  today: "Stays with this workout. Friends see it.",
};

export function NoteBox({
  lift,
  autoFocus = false,
  start,
}: {
  lift: Lift;
  autoFocus?: boolean;
  start?: Kind;
}) {
  const styles = useStyles();
  const [kind, setKind] = useState<Kind>(
    start ?? (lift.today && !lift.always ? "today" : "always"),
  );
  return (
    <View style={styles.box}>
      <TextField
        value={lift[kind]}
        onChangeText={(text) => editLift(lift.id, { [kind]: text })}
        placeholder={kind === "always" ? "Seat height, grip" : "How did it go?"}
        accessibilityLabel={
          kind === "always" ? "Note for every time" : "Note for today"
        }
        multiline
        autoFocus={autoFocus}
      />
      <Segmented
        label="How long the note stays"
        value={kind}
        onChange={setKind}
        options={[
          {
            value: "always",
            label: "Every time",
            ...(lift.always && { icon: "check" as const }),
          },
          {
            value: "today",
            label: "Today only",
            ...(lift.today && { icon: "check" as const }),
          },
        ]}
      />
      <Text role="small">{HELP[kind]}</Text>
    </View>
  );
}

/** What the notes say in one line. Empty when there are none. */
export const notesLine = (l: Lift) =>
  [l.always, l.today].filter((t) => t.trim()).join(" · ");

const useStyles = themedStyles(() => ({
  box: { gap: 12 },
}));
