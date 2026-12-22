import { MUSCLES, muscleLabel } from "@lite/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COLD, muscleIndex } from "@/crew/heat";
import { TurnHint } from "@/crew/turn-hint";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { useRoomColors } from "@/stage/people";
import { BodyTouch, Follow, stage, useSceneNow } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Bar, InRoom, T } from "@/ui/kit";
import { NEWCOMER, NEWCOMER_ID } from "./newcomer";

/** Warm up on their own, one after another, until someone touches. */
const SHOW = [
  "quadriceps",
  "chest",
  "shoulders",
  "abdominals",
  "biceps",
  "calves",
];
const EVERY_MS = 620;
const CAMERA: CameraSpec = {
  at: [0, 0.93, 0],
  height: 1.94,
  width: 1.2,
  pitch: 0.1,
};

/**
 * The whole app in one picture: a body that warms up where you work it. Touch
 * it and it does. Nothing here waits for the show to end.
 */
export function Splash({ onGetStarted }: { onGetStarted: () => void }) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const room = useRoomColors(NEWCOMER);
  const [heat, setHeat] = useState<readonly number[]>(COLD);
  const touched = useRef(false);
  const warm = useCallback(
    (m: number, by: number) =>
      setHeat((h) => h.map((x, i) => (i === m ? Math.min(1, x + by) : x))),
    [],
  );
  useEffect(() => {
    let n = 0;
    const timer = setInterval(() => {
      const m = muscleIndex(SHOW[n++] ?? "");
      if (m < 0 || touched.current) return clearInterval(timer);
      stage.pump(NEWCOMER_ID, [m], 1);
      warm(m, 0.7);
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, [warm]);
  const figures = useMemo<FigureSpec[]>(
    () => [{ id: NEWCOMER_ID, person: NEWCOMER, at: [0, 0], heat, map: true }],
    [heat],
  );
  useSceneNow(
    useMemo(
      () => ({
        figures,
        camera: CAMERA,
        room,
        inset: { top: insets.top + 118, bottom: insets.bottom + 150 },
      }),
      [figures, room, insets.top, insets.bottom],
    ),
  );
  const touch = (m: number) => {
    touched.current = true;
    Haptic.touch();
    stage.pump(NEWCOMER_ID, [m], 1);
    warm(m, 0.35);
  };
  const at = useRef(-1);
  return (
    <InRoom person={NEWCOMER}>
      <View
        style={[
          styles.screen,
          {
            minHeight: height,
            paddingTop: insets.top + 22,
            paddingBottom: insets.bottom + 22,
          },
        ]}
      >
        <View
          accessible
          accessibilityRole="header"
          accessibilityLabel="lite. Log your sets next to your friends."
        >
          <T as="huge" style={styles.name}>
            lite
          </T>
          <T style={styles.line}>Lift with your friends.</T>
        </View>
        <BodyTouch
          id={NEWCOMER_ID}
          style={styles.fill}
          label="A body that warms up where you work it"
          valueText={
            MUSCLES.filter((_, i) => (heat[i] ?? 0) > 0)
              .map(muscleLabel)
              .join(", ") || "Cold"
          }
          onMuscle={touch}
          onStep={(d) => {
            at.current = (at.current + d + MUSCLES.length) % MUSCLES.length;
            touch(at.current);
          }}
        />
        <Follow id={NEWCOMER_ID} point="feet" dy={-4} width={60}>
          <TurnHint />
        </Follow>
        <Bar
          tall
          icon="next"
          label="Start"
          spoken="Get started"
          haptic="arrive"
          onPress={onGetStarted}
        />
      </View>
    </InRoom>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  screen: { flex: 1, paddingHorizontal: 18 },
  name: { textAlign: "center", fontSize: 72, lineHeight: 74 },
  line: { textAlign: "center" },
});
