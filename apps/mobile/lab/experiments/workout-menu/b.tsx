import { useRouter } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { WorkoutPage } from "../../menus/page";
import { Popover, PopoverLine, useSpot } from "../../menus/sheet";
import { addLift, discard } from "../../menus/store";
import { FriendsTraining } from "./friends-training";
import { WhoSees, WorkoutNotes } from "./parts";

/** Everything is in the menu, so the page is only your exercises. Notes sit high, clear of the keyboard. */
export default function WorkoutMenuB() {
  const styles = useStyles();
  const router = useRouter();
  const menu = useSpot();
  // biome-ignore lint/correctness/useExhaustiveDependencies: open once, like the other versions.
  useEffect(() => {
    const timer = setTimeout(menu.open, 250);
    return () => clearTimeout(timer);
  }, []);
  // In the app, a friend's tile opens their workout.
  const toFriends = () => {
    menu.close();
    router.push("/friends");
  };
  return (
    <WorkoutPage onMenu={menu.open} menuRef={menu.button} onLiftMenu={() => {}}>
      <Popover spot={menu.spot} onClose={menu.close}>
        <View style={styles.top}>
          <Pressable
            onPress={() => {
              menu.close();
              addLift();
            }}
            accessibilityRole="button"
            accessibilityLabel="Add exercise"
            style={styles.add}
          >
            <Icon name="add" />
            <Text style={styles.addText}>Add exercise</Text>
          </Pressable>
          <WorkoutNotes />
        </View>
        <View style={styles.friends}>
          <FriendsTraining onAll={toFriends} onFriend={toFriends} />
        </View>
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
  top: {
    width: 288,
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 4,
    gap: 8,
  },
  add: {
    minHeight: 56,
    borderRadius: 20,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: c.secondary,
  },
  addText: { flexShrink: 1, fontWeight: "600" },
  friends: { width: 288, maxWidth: "100%" },
  who: {
    width: 288,
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 4,
  },
}));
