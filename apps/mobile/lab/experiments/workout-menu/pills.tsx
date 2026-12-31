import { type ReactNode, useState } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { workout } from "../../menus/store";
import { WorkoutNotes } from "./parts";

/** As tall as `Segmented`: 40 to see and 48 to touch. The extra 8 takes no room. */
function Pill(props: {
  spoken: string;
  expanded?: boolean;
  /** Its words sit at the two ends, not in the middle. */
  apart?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const { expanded } = props;
  return (
    <Pressable
      haptic="tap"
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.spoken}
      {...(expanded !== undefined && { accessibilityState: { expanded } })}
      style={[styles.touch, !large && !props.apart && styles.half]}
    >
      <View style={[styles.pill, props.apart && styles.apart]}>
        {props.children}
      </View>
    </Pressable>
  );
}

/** Two small buttons. Note shows what you wrote, and opens the box under them. */
export function AddRow({ onExercise }: { onExercise: () => void }) {
  const styles = useStyles();
  const large = useLargeText();
  const { notes } = workout.use();
  const [writing, setWriting] = useState(false);
  const note = notes.trim();
  return (
    <>
      <View style={[styles.row, large && styles.stacked]}>
        <Pill spoken="Add exercise" onPress={onExercise}>
          <Icon name="add" size="small" />
          <Text style={styles.text}>Exercise</Text>
        </Pill>
        <Pill
          spoken={note ? `Note, ${note}` : "Add note"}
          expanded={writing}
          onPress={() => setWriting(!writing)}
        >
          {!note && <Icon name="add" size="small" />}
          <Text style={styles.text} numberOfLines={1}>
            {note || "Note"}
          </Text>
        </Pill>
      </View>
      {writing && <WorkoutNotes autoFocus />}
    </>
  );
}

export function FriendsPill(props: { training: number; onPress: () => void }) {
  const styles = useStyles();
  const value = `${props.training} training`;
  return (
    <Pill apart spoken={`Friends, ${value}`} onPress={props.onPress}>
      <Text style={styles.text}>Friends</Text>
      <Text role="small">{value}</Text>
    </Pill>
  );
}

const useStyles = themedStyles((c) => ({
  row: { flexDirection: "row", gap: 8 },
  stacked: { flexDirection: "column" },
  touch: { minHeight: 48, marginVertical: -4, paddingVertical: 4 },
  half: { flex: 1, minWidth: 0 },
  pill: {
    flexGrow: 1,
    minHeight: 40,
    borderRadius: 20,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    backgroundColor: c.secondary,
  },
  apart: { justifyContent: "space-between", paddingHorizontal: 16 },
  text: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
}));
