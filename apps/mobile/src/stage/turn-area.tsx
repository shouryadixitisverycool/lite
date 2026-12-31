import { useMemo, useRef } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { stage as iron } from "@/iron/stage";
import { usePan } from "@/iron/use-pan";
import { Pressable } from "@/ui/pressable";
import { people } from "./engine";
import { useDoubleTap, useTurnActions, useTurnDrag } from "./use-turning";

/**
 * A finger's hold on what's in 3D. A drag turns it any way and it stays there.
 * A double tap takes it back to the angle it started at.
 */
export function TurnArea({
  of = "people",
  label,
  scrolls = false,
  style,
}: {
  of?: "people" | "equipment";
  /** What it shows, for a screen reader. */
  label: string;
  /** The page scrolls, so a drag has to start sideways to turn it. */
  scrolls?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const hold = useMemo(
    () => (of === "people" ? people.hold() : iron.turning),
    [of],
  );
  const turn = useTurnDrag(hold);
  const drag = usePan({
    // Only the distance matters here, not where the finger is.
    origin: useRef({ x: 0, y: 0 }),
    axis: scrolls ? "x" : "any",
    ...turn,
  });
  const tapped = useDoubleTap(() => hold.home());
  const { actions, seen, act } = useTurnActions(hold);
  return (
    <View {...drag} style={style}>
      <Pressable
        style={StyleSheet.absoluteFill}
        // A finger on it stops a glide.
        onPressIn={() => hold.stop()}
        onPress={(e) => tapped(e.nativeEvent.pageX, e.nativeEvent.pageY)}
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ text: seen }}
        accessibilityActions={[
          { name: "increment" },
          { name: "decrement" },
          ...actions,
        ]}
        onAccessibilityAction={(e) => {
          const { actionName } = e.nativeEvent;
          const name =
            actionName === "increment"
              ? "turnRight"
              : actionName === "decrement"
                ? "turnLeft"
                : actionName;
          act({ ...e, nativeEvent: { ...e.nativeEvent, actionName: name } });
        }}
      />
    </View>
  );
}
