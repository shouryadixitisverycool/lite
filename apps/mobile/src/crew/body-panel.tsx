// One person and their muscles, with words beside them: a friend's page, a
// friend's live workout, a finished workout and an exercise.
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import type { FigureLoad, Scene } from "@/stage/engine";
import { type MoveName, moveOf } from "@/stage/moves";
import { type Person, useRoom } from "@/stage/people";
import { BodyTouch, people, StageBox } from "@/stage/stage";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { bestSide, type Heat, yawFor } from "./heat";

export function BodyPanel({
  person,
  heat,
  move = "idle",
  training = false,
  live = false,
  load,
  label,
  height = 248,
  style,
  children,
}: {
  person: Person;
  heat: Heat;
  move?: MoveName | undefined;
  /** Repeats the lift. Otherwise they stand. */
  training?: boolean | undefined;
  /** A ring round their feet: this is happening now. */
  live?: boolean | undefined;
  load?: FigureLoad | undefined;
  /** What a screen reader says for the figure. */
  label: string;
  height?: number | undefined;
  style?: StyleProp<ViewStyle>;
  /** The words, on the left. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const room = useRoom();
  const [width, setWidth] = useState(360);
  const [turned, setTurned] = useState(false);
  const back = !training && bestSide(heat) === "back";
  const scene = useMemo((): Scene => {
    const m = moveOf(move);
    const tall = training ? (m.tall ?? 1.95) : 1.92;
    return {
      room,
      figures: [
        {
          id: person.id,
          person,
          at: [0, 0],
          yaw: training ? yawFor(move, heat) : back ? Math.PI - 0.35 : -0.3,
          move: training ? move : "idle",
          motion: training ? "reps" : "still",
          heat,
          load,
          ring: live ? { progress: 1, tone: "heat", pulse: true } : null,
        },
      ],
      camera: {
        at: [0, tall / 2 - 0.02, 0],
        height: tall + (live ? 0.3 : 0.16),
        width: 1.7,
        pitch: 0.12,
      },
      inset: { left: width * 0.44, right: 4, top: 4, bottom: 22 },
      floor: { radius: live ? 0 : 0.62 },
    };
  }, [person, heat, move, training, live, load, room, back, width]);
  useEffect(
    () => () => {
      people.straighten();
    },
    [],
  );
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={style}>
      <StageBox scene={scene} style={{ height }}>
        <BodyTouch id={person.id} label={label} style={styles.touch} />
        <View style={styles.words}>{children}</View>
        <Pressable
          haptic="tick"
          onPress={() => {
            people.flip(person.id);
            setTurned(!turned);
          }}
          accessibilityRole="button"
          accessibilityLabel="Turn the figure around"
          style={styles.turn}
        >
          <Text style={styles.turnText}>Turn</Text>
        </Pressable>
      </StageBox>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  touch: { position: "absolute", left: "40%", right: 0, top: 0, bottom: 0 },
  words: {
    position: "absolute",
    left: 16,
    top: 12,
    bottom: 60,
    width: "44%",
    gap: 4,
    pointerEvents: "box-none",
  },
  turn: {
    position: "absolute",
    left: 16,
    bottom: 8,
    minHeight: 48,
    minWidth: 64,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  turnText: { fontWeight: "600" },
}));
