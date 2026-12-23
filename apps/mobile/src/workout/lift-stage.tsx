// The 3D area of the deck: the weight you load, and you doing the lift with the
// muscles it hits. It stays mounted from set to set, so there's one GL view for
// the whole workout and the bar isn't rebuilt between sets.
import { type ExerciseItem, muscleLabel, type WeightUnit } from "@lite/core";
import {
  type ComponentRef,
  type Ref,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import { bestSide, heatForExercise, yawFor } from "@/crew/heat";
import { kettleColor, plateSpec } from "@/iron/load";
import { useLoader } from "@/iron/loader";
import type { FigureLoad, Scene } from "@/stage/engine";
import { moveFor, moveOf, toolFor } from "@/stage/moves";
import { castCrew, useRoom } from "@/stage/people";
import { BodyTouch, people, StageBox } from "@/stage/stage";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { STAGE_LAYOUT } from "./mock";

const HEIGHT = 236;
const TRAY = 68;
/** The figure's column next to the weight. */
const COLUMN = 128;
/** A 20 kg plate, in metres, against the model's 1. */
const PLATE_R = 0.225;

export interface StageHandle {
  /** Saves plates that are still settling. False if they can't be saved. */
  save(): Promise<boolean>;
}

export function LiftStage({
  ref,
  setId,
  exercise,
  unit,
  grams,
  reps,
  lastGrams,
  resting,
  selfId,
  onLive,
  onWeight,
}: {
  ref: Ref<StageHandle>;
  setId: string;
  exercise: ExerciseItem | null;
  unit: WeightUnit;
  grams: number;
  reps: number;
  lastGrams: number | null;
  resting: boolean;
  selfId: string;
  /** The weight on the bar while plates still move. */
  onLive: (grams: number) => void;
  onWeight: (grams: number) => Promise<boolean>;
}) {
  const styles = useStyles();
  const c = useColors();
  const room = useRoom(c.surface);
  const me = castCrew(selfId, []).get(selfId);
  const [width, setWidth] = useState(360);
  const box = useRef<ComponentRef<typeof View>>(null);
  const origin = useRef({ x: 0, y: 0 });
  // The deck grows and shrinks with the strip under it, so this follows every render.
  useEffect(() => {
    box.current?.measureInWindow((x, y) => {
      origin.current = { x, y };
    });
  });

  const turns = STAGE_LAYOUT === "turns";
  // The figure has the whole area: by itself while you rest, or after a tap on it.
  const [showBody, setBody] = useState(turns && resting);
  const rested = useRef(resting);
  useEffect(() => {
    if (rested.current === resting) return;
    rested.current = resting;
    if (turns) setBody(resting);
  }, [resting, turns]);

  const loader = useLoader({
    id: setId,
    equipment: exercise?.equipment ?? null,
    unit,
    grams,
    reps,
    lastGrams,
    hidden: showBody,
    box: useMemo(
      () => ({ width, height: HEIGHT, gear: turns ? width : width - COLUMN }),
      [width, turns],
    ),
    origin,
    onLive,
    onWeight,
  });

  const { flush } = loader;
  useImperativeHandle(
    ref,
    () => ({ save: async () => (await flush()) !== false }),
    [flush],
  );

  const heat = useMemo(() => heatForExercise(exercise ?? null), [exercise]);
  const name = moveFor(exercise);
  const load = useMemo((): FigureLoad => {
    const kg = loader.grams / 1000;
    return {
      plates: loader.plates.map((v) => {
        const p = plateSpec(v, unit);
        return { r: p.r * PLATE_R, t: p.t * 0.16, color: p.color };
      }),
      tool: toolFor(exercise?.equipment ?? null),
      heavy: Math.min(1, kg / 40),
      color: kettleColor(kg),
    };
  }, [loader.grams, loader.plates, unit, exercise]);

  const scene = useMemo((): Scene | null => {
    if (!me) return null;
    const move = moveOf(name);
    const tall = move.tall ?? 1.95;
    return {
      room,
      figures:
        turns && !showBody
          ? []
          : [
              {
                id: me.id,
                person: me,
                at: [0, 0],
                yaw: resting ? move.yaw : yawFor(name, heat),
                move: resting ? "idle" : name,
                motion: resting ? "still" : "reps",
                heat,
                load,
              },
            ],
      camera: resting
        ? { at: [0, 0.93, 0], height: 2.05, width: 1, pitch: 0.08 }
        : {
            at: [0, tall / 2, 0],
            height: tall + 0.12,
            // A bar over someone lying down is as wide as they are long.
            width: showBody ? 1.8 : tall < 1.3 ? 2.1 : 1.35,
            pitch: 0.12,
          },
      inset: showBody
        ? { top: 6, bottom: 20, left: width * 0.42, right: 8 }
        : { top: 8, bottom: TRAY + 2, left: width - COLUMN, right: 4 },
      floor: { radius: turns && !showBody ? 0 : 0.6 },
    };
  }, [me, room, name, resting, heat, load, turns, showBody, width]);

  // At rest you face whichever way shows the muscles just worked.
  useEffect(() => {
    if (!me || (turns && !showBody)) return;
    if (resting && bestSide(heat) === "back") people.face(me.id, "back");
    else people.straighten();
  }, [me, resting, heat, turns, showBody]);

  const label = (list: readonly string[] | undefined) =>
    (list ?? []).map(muscleLabel).join(", ");
  const spoken = `Works ${label(exercise?.primaryMuscles)}`;

  return (
    <View
      ref={box}
      collapsable={false}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      <StageBox
        scene={scene}
        nodes={loader.nodes}
        ground={c.surface}
        style={styles.box}
      >
        {loader.controls}
        {me && (!turns || showBody) && (
          <BodyTouch
            id={me.id}
            label={spoken}
            onPerson={showBody ? undefined : () => setBody(true)}
            style={showBody ? styles.bodyWide : styles.bodyColumn}
          />
        )}
        {showBody && (
          <View style={styles.names} accessible accessibilityLabel={spoken}>
            <Text role="heading">{label(exercise?.primaryMuscles)}</Text>
            <Text role="small">{label(exercise?.secondaryMuscles)}</Text>
          </View>
        )}
        {(turns || showBody) && (
          <Pressable
            haptic="tick"
            onPress={() => setBody(!showBody)}
            accessibilityRole="button"
            style={[styles.swap, showBody ? styles.swapLow : styles.swapHigh]}
          >
            <Text style={styles.swapText}>
              {showBody ? "Weight" : "Muscles"}
            </Text>
          </Pressable>
        )}
      </StageBox>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  box: { height: HEIGHT },
  bodyWide: { position: "absolute", top: 0, bottom: 0, left: "42%", right: 0 },
  bodyColumn: {
    position: "absolute",
    top: 0,
    bottom: TRAY,
    width: COLUMN,
    right: 0,
  },
  names: { position: "absolute", left: 16, top: 16, width: "40%", gap: 4 },
  swap: {
    position: "absolute",
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: c.secondary,
  },
  swapLow: { left: 16, bottom: 8 },
  swapHigh: { right: 16, top: 8 },
  swapText: { fontSize: 16, fontWeight: "600" },
}));
