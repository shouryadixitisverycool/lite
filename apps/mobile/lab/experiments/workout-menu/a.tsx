import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { WorkoutPage } from "../../menus/page";
import { MenuSheet, QuietButton } from "../../menus/sheet";
import { addLift, discard, workout } from "../../menus/store";
import { Faces, WhoSees, WorkoutNotes } from "./parts";

/** Adding an exercise is why you open this mid-workout, so it's a button and the rest is smaller. */
export default function WorkoutMenuA() {
  const styles = useStyles();
  const router = useRouter();
  const large = useLargeText();
  const { notes, friends } = workout.use();
  const [open, setOpen] = useState(true);
  const [writing, setWriting] = useState(false);
  const close = () => {
    setOpen(false);
    setWriting(false);
  };
  return (
    <WorkoutPage onMenu={() => setOpen(true)} onLiftMenu={() => {}}>
      <MenuSheet visible={open} onClose={close}>
        <Pressable
          onPress={() => {
            close();
            addLift();
          }}
          accessibilityRole="button"
          accessibilityLabel="Add exercise"
          style={styles.add}
        >
          <Icon name="add" size="large" color="onAccent" />
          <Text role="title" style={styles.addText}>
            Add exercise
          </Text>
        </Pressable>
        {writing ? (
          <WorkoutNotes autoFocus />
        ) : (
          <View style={[styles.tiles, large && styles.tilesLarge]}>
            <Pressable
              onPress={() => {
                close();
                router.push("/friends");
              }}
              accessibilityRole="button"
              accessibilityLabel={`Friends. ${friends.join(" and ")} training now`}
              style={[styles.tile, large ? styles.tileLarge : styles.half]}
            >
              <Faces names={friends} />
              <View>
                <Text style={styles.strong}>Friends</Text>
                <Text role="small">{friends.length} training now</Text>
              </View>
            </Pressable>
            <Pressable
              haptic="tap"
              onPress={() => setWriting(true)}
              accessibilityRole="button"
              accessibilityLabel={notes ? `Notes, ${notes}` : "Add notes"}
              style={[styles.tile, large ? styles.tileLarge : styles.half]}
            >
              <Text role="small" numberOfLines={2} style={styles.preview}>
                {notes || "How's it going?"}
              </Text>
              <Text style={styles.strong}>Notes</Text>
            </Pressable>
          </View>
        )}
        <WhoSees />
        <View style={styles.discard}>
          <QuietButton
            label="Discard workout"
            onPress={() => {
              close();
              void discard();
            }}
          />
        </View>
      </MenuSheet>
    </WorkoutPage>
  );
}

const useStyles = themedStyles((c) => ({
  strong: { fontWeight: "600" },
  add: {
    minHeight: 80,
    marginTop: 4,
    borderRadius: 24,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: c.accent,
  },
  addText: { flexShrink: 1, color: c.onAccent },
  tiles: { flexDirection: "row", gap: 8 },
  tilesLarge: { flexDirection: "column" },
  half: { flex: 1 },
  tile: {
    minHeight: 112,
    borderRadius: 24,
    padding: 16,
    justifyContent: "space-between",
    gap: 12,
    backgroundColor: c.background,
  },
  tileLarge: { minHeight: 0 },
  preview: { fontStyle: "normal" },
  discard: { alignItems: "center", marginTop: 8 },
}));
