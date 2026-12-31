import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { WorkoutPage } from "../../menus/page";
import { LiftList } from "../../menus/reorder";
import { MenuSheet, QuietButton } from "../../menus/sheet";
import { addLift, countSets, discard, workout } from "../../menus/store";
import { Faces, WhoSees, WorkoutNotes } from "./parts";

/** The menu is the workout itself: how far you are, what's next, and its order. */
export default function WorkoutMenuC() {
  const styles = useStyles();
  const router = useRouter();
  const { lifts, open: here, friends } = workout.use();
  const { done, total } = countSets(lifts);
  const [open, setOpen] = useState(true);
  const close = () => setOpen(false);
  return (
    <WorkoutPage onMenu={() => setOpen(true)} onLiftMenu={() => {}}>
      <MenuSheet visible={open} onClose={close}>
        <View style={styles.head}>
          <View
            accessible
            accessibilityRole="header"
            accessibilityLabel={`${done} of ${total} sets done`}
            style={styles.count}
          >
            <Text role="timer">{done}</Text>
            <Text role="value" style={styles.of}>
              of {total} sets
            </Text>
          </View>
          <Pressable
            onPress={() => {
              close();
              router.push("/friends");
            }}
            accessibilityRole="button"
            accessibilityLabel={`Friends. ${friends.join(" and ")} training now`}
            style={styles.friends}
          >
            <Faces names={friends} />
            <Icon name="chevron_right" color="muted" />
          </Pressable>
        </View>
        <View>
          <LiftList
            lifts={lifts}
            render={(l) => {
              const { done: did, total: all } = countSets([l]);
              return (
                <Pressable
                  haptic="tick"
                  feedback="dim"
                  onPress={() => {
                    workout.set({ open: l.id });
                    close();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`${l.name}, ${did} of ${all} sets`}
                  accessibilityHint="Goes to it"
                  style={styles.lift}
                >
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.name,
                      did === all && styles.past,
                      l.id === here && styles.here,
                    ]}
                  >
                    {l.name}
                  </Text>
                  <View style={styles.dots}>
                    {l.sets.map((s, i) => (
                      <View
                        // biome-ignore lint/suspicious/noArrayIndexKey: a set is its place.
                        key={i}
                        style={[styles.dot, s.done && styles.dotDone]}
                      />
                    ))}
                  </View>
                </Pressable>
              );
            }}
          />
          <Pressable
            onPress={addLift}
            accessibilityRole="button"
            accessibilityLabel="Add exercise"
            style={styles.add}
          >
            <Icon name="add" color="onAccent" />
            <Text role="heading" style={styles.addText}>
              Add exercise
            </Text>
          </Pressable>
        </View>
        <WorkoutNotes />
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
  head: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
  },
  count: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  of: { color: c.muted },
  friends: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  lift: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 4,
  },
  name: { flex: 1 },
  past: { color: c.muted },
  here: { fontSize: 18, fontWeight: "600", color: c.text },
  dots: { flexDirection: "row", gap: 4 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.line },
  dotDone: { backgroundColor: c.accent },
  add: {
    minHeight: 56,
    marginTop: 8,
    borderRadius: 24,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: c.accent,
  },
  addText: { flexShrink: 1, color: c.onAccent },
  discard: { alignItems: "center" },
}));
