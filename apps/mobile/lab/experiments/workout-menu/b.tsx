import { useRouter } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";
import { themedStyles } from "@/ui/theme";
import { BinButton } from "../../menus/bin";
import { WorkoutPage } from "../../menus/page";
import { Popover, useSpot } from "../../menus/sheet";
import { addLift, discard, workout } from "../../menus/store";
import { WhoSees } from "./parts";
import { AddRow, FriendsPill } from "./pills";

/** Everything is in the menu, so the page is only your exercises. */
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
    <WorkoutPage onMenu={menu.open} menuRef={menu.button} onLiftMenu={() => {}}>
      <Popover spot={menu.spot} onClose={menu.close}>
        <View style={styles.box}>
          <AddRow
            onExercise={() => {
              menu.close();
              addLift();
            }}
          />
          <FriendsPill
            training={friends.length}
            onPress={() => {
              menu.close();
              router.push("/friends");
            }}
          />
          <View style={styles.who}>
            <View style={styles.sees}>
              <WhoSees />
            </View>
            <BinButton
              small
              spoken="Discard workout"
              onPress={() => {
                menu.close();
                void discard();
              }}
            />
          </View>
        </View>
      </Popover>
    </WorkoutPage>
  );
}

const useStyles = themedStyles(() => ({
  // With the 8 the popover adds above and below, it's 12 all around.
  box: {
    width: 320,
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingVertical: 4,
    gap: 8,
  },
  who: { flexDirection: "row", alignItems: "center", gap: 8 },
  sees: { flex: 1, minWidth: 0 },
}));
