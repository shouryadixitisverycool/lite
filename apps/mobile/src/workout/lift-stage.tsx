// The 3D area of the deck: the weight you load for the next set, or you doing
// the exercise. You come while you rest, when you ask, or when it takes no
// equipment. It stays mounted from set to set, so there's one GL view for the
// whole workout and the bar isn't rebuilt between sets.
import type { Uuid, WeightUnit } from "@lite/core";
import { useIsFocused } from "expo-router";
import {
  type ComponentRef,
  type Ref,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { type NativeTouchEvent, useWindowDimensions, View } from "react-native";
import { rigFor, usesRack } from "@/iron/load";
import { useLoader } from "@/iron/loader";
import type { NodeSpec } from "@/iron/stage";
import { me } from "@/stage/people";
import { StageBox, warmUp } from "@/stage/stage-box";
import { useReduceMotion } from "@/ui/reduce-motion";
import { themedStyles, useColors } from "@/ui/theme";
import { FigureControls, useLiftScene } from "./lift-figure";
import { RACK_MS, type StageView } from "./stage-view";

/** After this long without a touch or another set, nobody minds a moment spent getting you ready. */
const WARM_MS = 1000;
/** How soon after its tick the deck moves on by itself. Later, it's you picking another exercise. */
const TICKED_MS = 1000;

const NO_EQUIPMENT: readonly NodeSpec[] = [];

/** One set, as the equipment shows it. */
export interface Lift {
  entryId: Uuid;
  setId: Uuid;
  done: boolean;
  exerciseId: Uuid;
  name: string;
  equipment: string | null;
  /** How the exercise is logged. */
  kind: string | null;
  grams: number;
  lastGrams: number | null;
  /** Every weight this person has used for the exercise. */
  ownGrams: readonly number[];
  primaryMuscles: readonly string[];
  secondaryMuscles: readonly string[];
}

export interface StageHandle {
  /** Saves plates that are still settling. False if they can't be saved. */
  save(): Promise<boolean>;
}

export function LiftStage({
  ref,
  lift,
  unit,
  view,
  restingEntryId,
  isDone,
  idle,
  hidden,
  padBusy,
  onClosePad,
  onLive,
  onWeight,
}: {
  ref: Ref<StageHandle>;
  lift: Lift;
  unit: WeightUnit;
  view: StageView;
  /** The exercise whose set started the running rest. */
  restingEntryId: Uuid | null;
  isDone: (setId: Uuid) => boolean;
  /** Every set is done: the weight stays in view, back in its rack, with nothing to load. */
  idle: boolean;
  /** Keeps its state but takes no room, for the number pad on a short screen. */
  hidden: boolean;
  /** From the pad opening until its number is stored, the weight can't be loaded, so there's one place it changes. A touch closes the pad. */
  padBusy: boolean;
  onClosePad: () => void;
  /** The weight on the bar while plates still move. */
  onLive: (setId: Uuid, grams: number | null) => void;
  /** Saves the weight. False if it couldn't. */
  onWeight: (setId: Uuid, grams: number) => Promise<boolean>;
}) {
  const styles = useStyles();
  const c = useColors();
  const still = useReduceMotion() !== false;
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const height = Math.round(Math.min(236, Math.max(184, windowHeight * 0.3)));
  const [width, setWidth] = useState(windowWidth);
  const box = useRef<ComponentRef<typeof View>>(null);
  const origin = useRef({ x: 0, y: 0 });
  // The deck grows and shrinks with the strip under it, so this follows every render.
  useEffect(() => {
    box.current?.measureInWindow((x, y) => {
      origin.current = { x, y };
    });
  });

  // The last set of an exercise is ticked, and the deck is already on the next
  // exercise. First the bar just used goes back in the rack.
  const [shown, setShown] = useState(lift);
  const [ticked, setTicked] = useState<{ setId: Uuid; atMs: number } | null>(
    null,
  );
  const [parting, setParting] = useState<Lift | null>(null);
  if (shown !== lift) {
    setShown(lift);
    // A set you picked stays in the deck for a moment after its tick.
    if (shown.setId === lift.setId) {
      if (!shown.done && lift.done)
        setTicked({ setId: lift.setId, atMs: Date.now() });
    } else
      setParting(
        !still &&
          shown.entryId !== lift.entryId &&
          usesRack(shown.name, shown.equipment) &&
          isDone(shown.setId) &&
          (!shown.done ||
            (ticked?.setId === shown.setId &&
              Date.now() - ticked.atMs < TICKED_MS))
          ? shown
          : null,
      );
  }
  useEffect(() => {
    if (!parting) return;
    const t = setTimeout(() => setParting(null), RACK_MS);
    return () => clearTimeout(t);
  }, [parting]);

  // Bumped when a save fails, which puts the stored weight back on the bar.
  const [tries, setTries] = useState(0);
  const on = parting ?? lift;
  // Your own weight has nothing to load. Added weight is typed on the number.
  const rig = useMemo(
    () => rigFor(on.equipment, unit, on.kind),
    [on.equipment, unit, on.kind],
  );
  const figure = rig.kind === "body" || (view.figure && !parting);
  const loader = useLoader({
    id: `${on.setId} ${tries}`,
    exerciseId: on.exerciseId,
    equipment: on.equipment,
    kind: on.kind,
    unit,
    grams: on.grams,
    lastGrams: on.lastGrams,
    ownGrams: on.ownGrams,
    racked:
      parting !== null ||
      ((idle || restingEntryId === on.entryId) &&
        usesRack(on.name, on.equipment)),
    box: useMemo(() => ({ width, height }), [width, height]),
    origin,
    onLive: (grams) => {
      if (grams !== null) view.moved();
      onLive(on.setId, grams);
    },
    onWeight: async (grams) => {
      const saved = await onWeight(on.setId, grams);
      if (!saved) setTries((n) => n + 1);
      return saved;
    },
  });

  const scene = useLiftScene({
    lift: on,
    on: figure,
    rig,
    unit,
    grams: loader.grams,
    plates: loader.plates,
    resting: idle || view.resting,
    ground: c.surface,
    width,
  });

  // The first rest would start with a hitch otherwise. Back from another
  // screen there's a new GL view, with nothing ready.
  const focused = useIsFocused();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the set changes
  useEffect(() => {
    if (!focused) return;
    let t: ReturnType<typeof setTimeout>;
    let stop: (() => void) | undefined;
    const warm = () => {
      const left = WARM_MS - view.quietMs();
      if (left > 0) t = setTimeout(warm, left);
      else stop = warmUp(me());
    };
    t = setTimeout(warm, WARM_MS);
    return () => {
      clearTimeout(t);
      stop?.();
    };
  }, [lift.setId, focused]);

  // The fingers that came down here. iOS also lists those on the rest of the screen.
  const fingers = useRef<readonly NativeTouchEvent["identifier"][]>([]);
  const touched = (
    { touches, changedTouches }: NativeTouchEvent,
    down: boolean,
  ) => {
    const ours = down
      ? [...fingers.current, ...changedTouches.map((t) => t.identifier)]
      : fingers.current;
    fingers.current = ours.filter((id) =>
      touches.some((t) => t.identifier === id),
    );
    view.touch(fingers.current.length > 0);
  };

  const { flush } = loader;
  useImperativeHandle(ref, () => ({ save: flush }), [flush]);
  // Saved first, so a typed number comes after it.
  useEffect(() => {
    if (padBusy) void flush();
  }, [padBusy, flush]);

  return (
    <View
      ref={box}
      collapsable={false}
      style={hidden && styles.hidden}
      // Hidden, it has no width.
      onLayout={({ nativeEvent: { layout } }) =>
        layout.width > 0 && setWidth(layout.width)
      }
      onTouchStart={(e) => {
        touched(e.nativeEvent, true);
        if (padBusy) onClosePad();
        else if (parting) setParting(null);
      }}
      // One of two fingers can stay.
      onTouchEnd={(e) => touched(e.nativeEvent, false)}
      onTouchCancel={() => {
        fingers.current = [];
        view.touch(false);
      }}
    >
      <StageBox
        testID="lift-stage"
        nodes={figure ? NO_EQUIPMENT : loader.nodes}
        scene={scene}
        ground={c.surface}
        style={{ height }}
      >
        {figure ? (
          <FigureControls
            lift={on}
            locked={padBusy || parting !== null}
            origin={origin}
          />
        ) : (
          !parting && !padBusy && !idle && loader.controls
        )}
      </StageBox>
    </View>
  );
}

const useStyles = themedStyles(() => ({ hidden: { display: "none" } }));
