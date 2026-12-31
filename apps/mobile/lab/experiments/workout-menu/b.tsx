import { useRouter } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";
import { themedStyles } from "@/ui/theme";
import { WorkoutPage } from "../../menus/page";
import { Popover, PopoverLine, useSpot } from "../../menus/sheet";
import { addLift, discard, workout } from "../../menus/store";
import { AddRow } from "./add-row";
import { WhoSees } from "./parts";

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
        <AddRow
          onExercise={() => {
            menu.close();
            addLift();
          }}
        />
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

const useStyles = themedStyles(() => ({
  who: {
    width: 288,
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
}));
