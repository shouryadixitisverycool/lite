// One routine as large as the page: its name, its lifts and you, with the
// muscles it works lit up. Another lift tapped shows you doing it. It has no
// TurnArea on purpose: here a sideways drag changes the routine.
import { MUSCLES, type RoutineSummary, type WeightUnit } from "@lite/core";
import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  type LayoutChangeEvent,
  type RefreshControlProps,
  ScrollView,
  type ScrollViewInstance,
  type TextLayoutEvent,
  useWindowDimensions,
  View,
} from "react-native";
import { type LiftView, weightText } from "@/home/lifts";
import { usePan } from "@/iron/use-pan";
import { type Heat, people, type Scene } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { heatForExercise } from "@/stage/heat";
import { isLow, moveOf } from "@/stage/moves";
import { me } from "@/stage/people";
import {
  doingSet,
  figureSpec,
  type PersonFigure,
  showing,
  standing,
} from "@/stage/person-figure";
import { wordsPart } from "@/stage/person-panel";
import { StageBox, whenStageReady } from "@/stage/stage-box";
import { useRoom } from "@/stage/use-room";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { useScreenReader } from "@/ui/screen-reader";
import { Text, themedStyles } from "@/ui/theme";
import { roles } from "@/ui/type";
import { notePreview, routineCounts } from "./logic";
import { cutLine, nameSize } from "./page";

const NO_EQUIPMENT: readonly never[] = [];

interface Box {
  y: number;
  height: number;
}
/** Radians a point of drag turns the body. The width of the page is most of a turn. */
const TURN = 0.014;
/** How far a swipe has to go, or how fast, in points a millisecond. */
const FAR = 70;
const FAST = 0.4;
/** A flick goes at least this far, so a twitch isn't one. */
const FLICK = 12;
/** What a drag past the last routine still moves. */
const STIFF = 0.25;
/** The most of the page a name takes, so the lifts fit below it. */
const NAME = 0.4;

/** What the routine works, each muscle as warm as in the lift that works it most. */
export const heatOf = (lifts: readonly LiftView[]): Heat => {
  const out = new Array<number>(MUSCLES.length).fill(0);
  for (const l of lifts) {
    if (!l.item) continue;
    const h = heatForExercise(l.item);
    for (let i = 0; i < out.length; i++) {
      const v = h[i] ?? 0;
      if (v > (out[i] as number)) out[i] = v;
    }
  }
  return out;
};

const figureFor = (
  lift: LiftView | undefined,
  lifts: readonly LiftView[],
  unit: WeightUnit,
): PersonFigure => {
  if (!lift?.item) return standing(heatOf(lifts));
  return lift.weightG === null
    ? showing(lift.item, unit)
    : doingSet(lift.item, { id: lift.key, weightG: lift.weightG }, unit);
};

/** A lift's key is only its place, and an edit can put another one there. */
const idOf = (l: LiftView) => `${l.key} ${l.exerciseId}`;

/** You, on the right of the words. */
function useYou(
  lift: LiftView | undefined,
  lifts: readonly LiftView[],
  unit: WeightUnit,
  left: number,
): Scene {
  const room = useRoom();
  return useMemo(() => {
    const person = me();
    const figure = figureFor(lift, lifts, unit);
    const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
    return {
      room,
      subject: "routine",
      figures: [
        { id: person.id, person, at: [0, 0], ...figureSpec(figure, false) },
      ],
      camera: {
        at: [0, tall / 2 - 0.05, 0],
        height: tall + 0.2,
        width: isLow(figure.move)
          ? 2
          : lift
            ? Math.max(wide, figure.tool === "bar" ? 1.7 : 0)
            : 0.95,
        pitch: 0.12,
      },
      inset: { top: 8, bottom: 8, left, right: 0 },
      floor: { radius: 0.6 },
    };
  }, [lift, lifts, unit, left, room]);
}

/** The page's middle: the 3D stands still behind words that scroll when they don't fit. */
function Stage({
  scene,
  children,
}: {
  scene: Scene;
  children: (size: { width: number; height: number }) => ReactNode;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const [size, setSize] = useState({ width, height: 430 });
  return (
    <View
      style={styles.stage}
      onLayout={(e) => {
        const { width: w, height } = e.nativeEvent.layout;
        setSize({ width: w, height });
      }}
    >
      <StageBox
        testID="routine-stage"
        nodes={NO_EQUIPMENT}
        scene={scene}
        style={styles.behind}
      />
      {children(size)}
    </View>
  );
}

const NO_LIFTS: readonly LiftView[] = [];

/** Coordinates pending GL-synced switches across RoutinesScreen and RoutineStage. */
export interface SwitchGate {
  schedule: (commit: () => void, onCancel?: () => void) => void;
  /** Commits the pending switch right away instead of dropping it. */
  flush: () => boolean;
  cancel: () => void;
}

export function createSwitchGate(): SwitchGate {
  let active: {
    cancelWait: () => void;
    commit: () => void;
    onCancel?: (() => void) | undefined;
  } | null = null;
  const cancel = () => {
    const prev = active;
    active = null;
    if (!prev) return;
    prev.cancelWait();
    prev.onCancel?.();
  };
  const flush = () => {
    const prev = active;
    active = null;
    if (!prev) return false;
    prev.cancelWait();
    prev.commit();
    return true;
  };
  return {
    cancel,
    flush,
    schedule(commit, onCancel) {
      cancel();
      let done = false;
      const run = () => {
        if (done) return;
        done = true;
        if (active === entry) active = null;
        commit();
      };
      const entry = { cancelWait: () => {}, commit: run, onCancel };
      active = entry;
      const cancelWait = whenStageReady(run);
      if (!done) entry.cancelWait = cancelWait;
    },
  };
}

export function RoutineStage({
  routine,
  lifts,
  previousLifts,
  nextLifts,
  switchGate,
  when,
  spokenWhen,
  unit,
  hasNext,
  hasPrevious,
  canStep,
  refreshControl,
  onStep,
  onEdit,
  onLook,
  onOpenLift,
}: {
  routine: RoutineSummary;
  lifts: readonly LiftView[];
  previousLifts?: readonly LiftView[] | undefined;
  nextLifts?: readonly LiftView[] | undefined;
  switchGate?: SwitchGate | undefined;
  /** "Today", or when it comes next. */
  when: string;
  /** The same for a screen reader. */
  spokenWhen: string;
  unit: WeightUnit;
  hasNext: boolean;
  hasPrevious: boolean;
  /** Live bounds check that stays accurate while rapid swipes flush before React commits. */
  canStep?: ((by: 1 | -1) => boolean) | undefined;
  refreshControl: ReactElement<RefreshControlProps>;
  /** 1 for the next routine, -1 for the one before. */
  onStep: (by: 1 | -1) => void;
  onEdit: () => void;
  /** You do one of its lifts now. */
  onLook: () => void;
  onOpenLift: (lift: LiftView) => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const { width: screen, fontScale } = useWindowDimensions();
  const still = useReduceMotion() !== false;
  const works = useGlWorks();
  // The 3D says nothing to a screen reader, so there a lift opens its own page.
  const shows = !useScreenReader() && works;
  const [shown, setShown] = useState<{ routineId: string; id: string } | null>(
    null,
  );
  if (shown && shown.routineId !== routine.id) setShown(null);
  const lift =
    shown?.routineId === routine.id
      ? lifts.find((l) => idOf(l) === shown.id)
      : undefined;
  const part = works ? wordsPart(fontScale, large, screen) : 1;
  const scene = useYou(lift, lifts, unit, screen * part);
  const routineHeat = useMemo(() => heatOf(lifts), [lifts]);
  const previousHeat = useMemo(
    () => (previousLifts ? heatOf(previousLifts) : null),
    [previousLifts],
  );
  const nextHeat = useMemo(
    () => (nextLifts ? heatOf(nextLifts) : null),
    [nextLifts],
  );
  const list = useRef<ScrollViewInstance>(null);
  const fallbackGate = useMemo(createSwitchGate, []);
  const gate = switchGate ?? fallbackGate;
  // Tracks the intended lift selection across fast double-taps while a GL frame waits.
  // undefined means no pending lift tap; null means a pending tap to deselect.
  const wantedLift = useRef<
    { routineId: string; id: string } | null | undefined
  >(undefined);
  if (wantedLift.current && wantedLift.current.routineId !== routine.id)
    wantedLift.current = undefined;
  const slideInWay = useRef<1 | -1 | 0>(0);
  const [stepSeq, setStepSeq] = useState(0);
  const dragging = useRef(false);
  useEffect(() => () => gate.cancel(), [gate]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every routine starts at its top
  useEffect(() => {
    list.current?.scrollTo({ y: 0, animated: false });
  }, [routine.id]);

  const slide = useRef(new Animated.Value(0)).current;
  const springBack = () => {
    if (still) return slide.setValue(0);
    Animated.spring(slide, {
      toValue: 0,
      stiffness: 260,
      damping: 28,
      mass: 1,
      useNativeDriver: true,
    }).start();
  };
  // Apply the incoming slide offset only once the new routine actually commits.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a swiped routine commits
  useLayoutEffect(() => {
    if (dragging.current) {
      slideInWay.current = 0;
      if (previewWay.current !== 0)
        people.previewHeat(previewWay.current === 1 ? nextHeat : previousHeat);
      return;
    }
    const way = slideInWay.current;
    if (way === 0) return;
    slideInWay.current = 0;
    if (still) return slide.setValue(0);
    slide.setValue(way * screen * 0.6);
    springBack();
  }, [routine.id, stepSeq]);

  const hasNeighbour = useRef({ next: hasNext, prev: hasPrevious });
  hasNeighbour.current = { next: hasNext, prev: hasPrevious };
  const canGo = (by: 1 | -1) =>
    canStep
      ? canStep(by)
      : by === 1
        ? hasNeighbour.current.next
        : hasNeighbour.current.prev;
  const hold = useMemo(() => people.hold(), []);
  const last = useRef(0);
  const previewWay = useRef<1 | -1 | 0>(0);
  const preview = (way: 1 | -1 | 0) => {
    if (previewWay.current === way) return;
    previewWay.current = way;
    people.previewHeat(way === 1 ? nextHeat : way === -1 ? previousHeat : null);
  };
  const pan = usePan({
    origin: useRef({ x: 0, y: 0 }),
    axis: "x",
    onStart: ({ dx }) => {
      dragging.current = true;
      slide.stopAnimation();
      slide.setValue(dx);
      previewWay.current = 0;
      // If a routine switch was waiting on GL, commit it now so rapid swipes are never swallowed.
      // Only a pending lift tap is cancelled when the user starts swiping away.
      if (wantedLift.current !== undefined) {
        gate.cancel();
        people.previewHeat(null);
      } else if (!gate.flush()) {
        people.previewHeat(null);
      }
      hold.stop();
      last.current = dx;
    },
    onMove: ({ dx, vx }) => {
      const end = dx > 0 ? !canGo(-1) : !canGo(1);
      const way: 1 | -1 = dx < 0 ? 1 : -1;
      const fast = Math.abs(vx) >= FAST && vx * dx > 0 && Math.abs(dx) >= FLICK;
      // Preview before hold.by so any frame sent here carries the new heat.
      if (!end && (Math.abs(dx) >= FAR || fast)) preview(way);
      else if (
        end ||
        previewWay.current === -way ||
        (Math.abs(dx) < FAR && (vx * dx < 0 || Math.abs(vx) < FAST * 0.25))
      )
        preview(0);
      slide.setValue(end ? dx * STIFF : dx);
      hold.by((dx - last.current) * TURN, 0);
      last.current = dx;
    },
    onEnd: ({ dx, vx, lead }, cancelled) => {
      dragging.current = false;
      // A fast swipe can arrive as one move while the app is busy, and then all of it is in `lead`.
      const gone = dx + lead;
      // A flick the other way at the end takes it back.
      const flicked = Math.abs(vx) >= FAST && Math.abs(gone) >= FLICK;
      const way = (flicked ? vx : gone) < 0 ? 1 : -1;
      const goes =
        !cancelled &&
        (flicked ? vx * gone > 0 : Math.abs(gone) >= FAR) &&
        canGo(way);
      hold.home();
      preview(goes ? way : 0);
      if (!goes) return springBack();
      // Start sliding the old page out right at release, never backwards from dx.
      if (!still)
        Animated.timing(slide, {
          toValue: -way * Math.max(screen * 0.45, Math.abs(dx) + 40),
          duration: 90,
          useNativeDriver: true,
        }).start();
      gate.schedule(
        () => {
          previewWay.current = 0;
          if (!canGo(way)) {
            people.previewHeat(null);
            if (!dragging.current) springBack();
            return;
          }
          if (!dragging.current) {
            slideInWay.current = way;
            setStepSeq((n) => n + 1);
          }
          onStep(way);
        },
        () => {
          previewWay.current = 0;
          springBack();
        },
      );
    },
  });

  // Where the lifts' words are, so the page doesn't open with a line of them cut off.
  const [boxes, setBoxes] = useState<Readonly<Record<string, Box>>>({});
  const at =
    (key: string) =>
    ({ nativeEvent }: LayoutChangeEvent) => {
      const { y, height } = nativeEvent.layout;
      setBoxes((was) =>
        was[key]?.y === y && was[key].height === height
          ? was
          : { ...was, [key]: { y, height } },
      );
    };
  // Android can make large text smaller than `fontScale` says, and some names
  // need a font with taller lines. So count them where the phone can. The web can't.
  const [counts, setCounts] = useState<Readonly<Record<string, number>>>({});
  const count =
    (key: string) =>
    ({ nativeEvent }: TextLayoutEvent) => {
      const { length } = nativeEvent.lines;
      setCounts((was) =>
        was[key] === length ? was : { ...was, [key]: length },
      );
    };
  const blocks = lifts.flatMap((l) =>
    (["name", "sets"] as const).flatMap((words) => {
      const [all, row, text] = [
        boxes.lifts,
        boxes[l.key],
        boxes[`${l.key} ${words}`],
      ];
      if (!all || !row || !text) return [];
      const { fontSize } = roles[words === "name" ? "body" : "small"];
      return {
        top: all.y + row.y + text.y,
        height: text.height,
        fontSize: fontSize * fontScale,
        lines: counts[`${l.key} ${words}`],
      };
    }),
  );

  const note = notePreview(routine.notes);
  return (
    <Stage scene={scene}>
      {({ width, height }) => {
        const size = nameSize(
          routine.name,
          { width: (width - 32) * part, height: height * NAME },
          // Still larger than the lifts under it when the phone's text is.
          [28 * Math.min(fontScale, 1.6), 112],
        );
        return (
          <View
            testID="routine-page"
            style={[styles.stage, { marginBottom: cutLine(height, blocks) }]}
          >
            <ScrollView
              ref={list}
              testID="routine"
              contentContainerStyle={styles.scroll}
              refreshControl={refreshControl}
            >
              {/* Holds still while the words slide, so a swipe that starts where they just left counts too. */}
              <View {...pan} style={styles.still}>
                <Animated.View
                  style={[styles.words, { transform: [{ translateX: slide }] }]}
                >
                  <Pressable
                    feedback="dim"
                    onPress={() => {
                      gate.cancel();
                      people.previewHeat(null);
                      onEdit();
                    }}
                    accessibilityRole="button"
                    accessibilityLiveRegion="polite"
                    accessibilityLabel={[
                      routine.name,
                      spokenWhen,
                      routineCounts(routine),
                      routine.syncError && "not synced",
                      note,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                    accessibilityHint="Edits the routine"
                    style={{ width: `${part * 100}%` }}
                  >
                    <Text
                      role="readout"
                      // Fitted to the width, so the phone's text size can't make it bigger.
                      allowFontScaling={false}
                      style={{
                        fontSize: size,
                        lineHeight: size * 1.1,
                      }}
                    >
                      {routine.name}
                    </Text>
                    <Text style={styles.quiet}>{when}</Text>
                    {routine.syncError && (
                      <Text style={styles.failed}>Not synced</Text>
                    )}
                    {note !== null && (
                      <Text role="small" numberOfLines={large ? 3 : 2}>
                        {note}
                      </Text>
                    )}
                  </Pressable>
                  <View
                    // The web doesn't say when this only moves, so measure it anew.
                    key={routine.id}
                    style={{ width: `${part * 100}%` }}
                    onLayout={at("lifts")}
                  >
                    {lifts.length === 0 && <Text>No exercises yet</Text>}
                    {lifts.map((l) => {
                      const on = l === lift;
                      const weight = weightText(l, unit);
                      return (
                        <Pressable
                          key={l.key}
                          onLayout={at(l.key)}
                          haptic={shows ? "tick" : "none"}
                          feedback="dim"
                          disabled={shows && !l.item}
                          onPress={() => {
                            onLook();
                            if (!shows) return onOpenLift(l);
                            const current =
                              wantedLift.current !== undefined
                                ? wantedLift.current
                                : shown;
                            const wasOn =
                              current?.routineId === routine.id &&
                              current.id === idOf(l);
                            const next = wasOn
                              ? null
                              : { routineId: routine.id, id: idOf(l) };
                            // Cancel any pending swipe or tick before applying the lift's heat.
                            gate.cancel();
                            wantedLift.current = next;
                            people.previewHeat(
                              next && l.item
                                ? heatForExercise(l.item)
                                : routineHeat,
                            );
                            gate.schedule(
                              () => {
                                wantedLift.current = undefined;
                                setShown(next);
                              },
                              () => {
                                wantedLift.current = undefined;
                              },
                            );
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={[l.name, weight, l.sets]
                            .filter(Boolean)
                            .join(", ")}
                          accessibilityHint={
                            shows
                              ? "Shows you doing it"
                              : "Shows your progress on it"
                          }
                          accessibilityState={shows ? { selected: on } : {}}
                          style={styles.lift}
                        >
                          <Text
                            onLayout={at(`${l.key} name`)}
                            onTextLayout={count(`${l.key} name`)}
                            style={[styles.name, lift && !on && styles.quiet]}
                            numberOfLines={large ? undefined : 2}
                          >
                            {l.name}
                          </Text>
                          <Text
                            role="small"
                            onLayout={at(`${l.key} sets`)}
                            onTextLayout={count(`${l.key} sets`)}
                          >
                            {weight ? `${weight}, ${l.sets}` : l.sets}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </Animated.View>
              </View>
            </ScrollView>
          </View>
        );
      }}
    </Stage>
  );
}

/** Large words on their own with you beside them, for an empty folder or before the first routine. */
export function EmptyStage({
  title,
  refreshControl,
}: {
  title: string;
  refreshControl: ReactElement<RefreshControlProps>;
}) {
  const styles = useStyles();
  const { width, fontScale } = useWindowDimensions();
  const beside = wordsPart(fontScale, useLargeText(), width);
  const part = useGlWorks() ? beside : 1;
  const scene = useYou(undefined, NO_LIFTS, "kg", width * part);
  return (
    <Stage scene={scene}>
      {(box) => {
        const size = nameSize(
          title,
          { width: (box.width - 32) * part, height: box.height * NAME },
          [28 * Math.min(fontScale, 1.6), 64],
        );
        return (
          <ScrollView
            contentContainerStyle={styles.scroll}
            refreshControl={refreshControl}
          >
            <View style={styles.words}>
              <Text
                role="readout"
                // Fitted to the width, as a routine's name is.
                allowFontScaling={false}
                accessibilityRole="header"
                style={{
                  fontSize: size,
                  lineHeight: size * 1.1,
                  width: `${part * 100}%`,
                }}
              >
                {title}
              </Text>
            </View>
          </ScrollView>
        );
      }}
    </Stage>
  );
}

const useStyles = themedStyles((c) => ({
  stage: { flex: 1, overflow: "hidden" },
  behind: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  scroll: { flexGrow: 1 },
  still: { flexGrow: 1 },
  words: {
    flexGrow: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 24,
    justifyContent: "space-between",
  },
  quiet: { color: c.muted },
  failed: { color: c.error, fontWeight: "600" },
  lift: { minHeight: 48, paddingVertical: 4, justifyContent: "center" },
  name: { fontWeight: "600" },
}));
