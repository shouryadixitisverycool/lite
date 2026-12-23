import { useRef } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { usePan } from "@/iron/use-pan";
import { Pressable } from "@/ui/pressable";
import { people } from "./engine";

/** Radians a point of drag turns someone. */
const TURN = 0.0125;

/** A finger's hold on a figure: drag to turn them, tap to see the other side. */
export function TurnArea({
  id,
  label,
  style,
}: {
  /** The figure's. */
  id: string;
  /** What a tap does, for a screen reader. */
  label: string;
  style?: StyleProp<ViewStyle>;
}) {
  const last = useRef(0);
  const drag = usePan({
    // Only the distance matters here, not where the finger is.
    origin: useRef({ x: 0, y: 0 }),
    axis: "x",
    onStart: ({ dx }) => {
      last.current = dx;
    },
    onMove: ({ dx }) => {
      people.spinBy(id, (dx - last.current) * TURN);
      last.current = dx;
    },
    onEnd: ({ vx }, cancelled) => {
      people.release(id, cancelled ? 0 : vx * 1000 * TURN);
    },
  });
  return (
    <View {...drag} style={style}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => people.flip(id)}
        accessibilityRole="button"
        accessibilityLabel={label}
      />
    </View>
  );
}
