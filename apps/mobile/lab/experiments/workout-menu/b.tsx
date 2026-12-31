import { useRouter } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { WorkoutPage } from "../../menus/page";
import { Popover, PopoverLine, useSpot } from "../../menus/sheet";
import { addLift, discard, workout } from "../../menus/store";
import { WhoSees, WorkoutNotes } from "./parts";

/** Add and notes are part of the workout, so they're at the end of it. The menu is what's left. */
export default function WorkoutMenuB() {
  const styles = useStyles();
  const router = useRouter();
  const { friends } = workout.use();
  const menu = useSpot();
  // biome-ignore lint/correctness/useExhaustiveDependencies: open once, like the other versions.
  useEffect(() => {
    const timer = setTimeout(menu.open, 250);
    return () => clearTimeout(timer);
  }, []);
  return (
    <WorkoutPage
      onMenu={menu.open}
      menuRef={menu.button}
      onLiftMenu={() => {}}
      end={
        <View style={styles.end}>
          <Pressable
            onPress={addLift}
            accessibilityRole="button"
            accessibilityLabel="Add exercise"
            style={styles.add}
          >
            <Icon name="add" />
            <Text role="heading" style={styles.addText}>
              Add exercise
            </Text>
          </Pressable>
          <WorkoutNotes />
        </View>
      }
    >
      <Popover spot={menu.spot} onClose={menu.close}>
        <PopoverLine
          label="Friends"
          value={`${friends.length} training`}
          onPress={() => {
            menu.close();
            router.push("/friends");
          }}
        />
        <View style={styles.who}>
          <WhoSees />
        </View>
        <PopoverLine
          label="Discard workout"
          quiet
          onPress={() => {
            menu.close();
            void discard();
          }}
        />
      </Popover>
    </WorkoutPage>
  );
}

const useStyles = themedStyles((c) => ({
  end: { padding: 16, gap: 12 },
  add: {
    minHeight: 64,
    borderRadius: 24,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: c.secondary,
  },
  addText: { flexShrink: 1 },
  who: {
    width: 288,
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
}));
