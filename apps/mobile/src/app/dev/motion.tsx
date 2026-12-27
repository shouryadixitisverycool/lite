import { Stack } from "expo-router";
import { useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { Figure } from "@/stage/body";
import type { FigureLoad, Scene } from "@/stage/engine";
import { figureLoad } from "@/stage/figure-load";
import { MOTION_LICENSE, type MotionName } from "@/stage/motion";
import { type MoveName, moveOf, type Tool } from "@/stage/moves";
import { castCrew } from "@/stage/people";
import { StageBox } from "@/stage/stage-box";
import { useRoom } from "@/stage/use-room";
import { Chip } from "@/ui/chip";
import { Text } from "@/ui/theme";

interface Lift {
  label: string;
  /** Today's move, which also says what equipment there is. */
  move: MoveName;
  tool?: Tool;
  /** Metres to fit, and the height of their middle. */
  tall: number;
  middle: number;
  apart: number;
  forms: Record<string, string>;
}

const LIFTS: Record<MotionName, Lift> = {
  squat: {
    label: "Squat",
    move: "squat",
    tall: 2.1,
    middle: 0.92,
    apart: 1.05,
    forms: {
      good: "Good",
      knees: "Knees in",
      lean: "Leaning",
      half: "Too high",
    },
  },
  bench: {
    label: "Bench press",
    move: "bench",
    tall: 1.75,
    middle: 0.55,
    apart: 1.15,
    forms: {
      good: "Good",
      flare: "Elbows out",
      half: "Half rep",
      hips: "Hips up",
    },
  },
  deadlift: {
    label: "Deadlift",
    move: "deadlift",
    tall: 2.3,
    middle: 0.88,
    apart: 1.05,
    forms: {
      good: "Good",
      back: "Round back",
      squat: "Hips low",
      over: "Leaning back",
    },
  },
  pullup: {
    label: "Pull-up",
    move: "pullup",
    tall: 2.7,
    middle: 1.25,
    apart: 0.95,
    forms: {
      good: "Good",
      half: "Half rep",
      kick: "Kicking",
      neck: "Neck out",
    },
  },
  curl: {
    label: "Curl",
    move: "curl",
    tool: "dumbbells",
    tall: 2.1,
    middle: 0.92,
    apart: 0.7,
    forms: {
      good: "Good",
      swing: "Swinging",
      drift: "Elbows drift",
      wrists: "Bent wrists",
    },
  },
};
const NAMES = Object.keys(LIFTS) as MotionName[];
const FIGURES: Record<Figure, string> = { male: "Male", female: "Female" };

const BAR = figureLoad({ plates: [20], unit: "kg", ez: false, grams: 60_000 });
const DUMBBELL = figureLoad({
  plates: [],
  unit: "kg",
  ez: false,
  grams: 10_000,
});

/** Dev screen for the trial: today's drawn lift on the left, the recorded one on the right. */
export default function MotionDev() {
  const [name, setName] = useState<MotionName>("squat");
  const [form, setForm] = useState("good");
  const [figure, setFigure] = useState<Figure>("male");
  const room = useRoom();
  const lift = LIFTS[name];
  const scene = useMemo((): Scene => {
    const person = castCrew("me", [], new Map([["me", { figure }]])).get("me");
    if (!person) throw new Error("nobody");
    const load: FigureLoad = lift.tool === "dumbbells" ? DUMBBELL : BAR;
    const both = {
      person,
      move: lift.move,
      motion: "reps",
      yaw: moveOf(lift.move).yaw,
      tool: lift.tool,
      load,
    } as const;
    return {
      figures: [
        { ...both, id: "today", at: [-lift.apart, 0] },
        {
          ...both,
          id: "new",
          at: [lift.apart, 0],
          recorded: { name, form },
        },
      ],
      camera: {
        at: [0, lift.middle, 0],
        height: lift.tall,
        width: lift.apart * 2 + 1.9,
        pitch: moveOf(lift.move).pitch,
      },
      floor: { radius: lift.apart + 1.2 },
      room,
    };
  }, [name, form, figure, lift, room]);
  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: "Movements" }} />
      <StageBox nodes={NONE} scene={scene} style={styles.stage}>
        <View style={styles.names}>
          <Text style={styles.name}>Today</Text>
          <Text style={styles.name}>New</Text>
        </View>
      </StageBox>
      <ScrollView style={styles.controls} contentContainerStyle={styles.rows}>
        <View style={styles.row}>
          {NAMES.map((n) => (
            <Chip
              key={n}
              label={LIFTS[n].label}
              selected={n === name}
              onPress={() => {
                setName(n);
                setForm("good");
              }}
            />
          ))}
        </View>
        <View style={styles.row}>
          {Object.entries(lift.forms).map(([id, label]) => (
            <Chip
              key={id}
              label={label}
              selected={id === form}
              onPress={() => setForm(id)}
            />
          ))}
        </View>
        <View style={styles.row}>
          {(Object.keys(FIGURES) as Figure[]).map((f) => (
            <Chip
              key={f}
              label={FIGURES[f]}
              selected={f === figure}
              onPress={() => setFigure(f)}
            />
          ))}
        </View>
        <Text style={styles.notice}>{MOTION_LICENSE}</Text>
      </ScrollView>
    </View>
  );
}

const NONE = [] as const;
const styles = StyleSheet.create({
  screen: { flex: 1 },
  stage: { flex: 1 },
  names: { flexDirection: "row", paddingTop: 12 },
  name: { flex: 1, textAlign: "center" },
  controls: { flexGrow: 0, maxHeight: 210 },
  rows: { padding: 12, gap: 10 },
  notice: { fontSize: 12 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
