// The Zen screen (docs/UI.md, "Zen"): the set you're on and nothing else. It only draws. What's
// next, logging, undo, rests and the stopwatch come from the workout screen, which shows this in
// place of itself.
import {
  type ExerciseItem,
  formatWeight,
  gramsToUnit,
  type RestDirection,
  type RestTimer,
  restState,
  type SideName,
  stepSizes,
  type WeightUnit,
} from "@lite/core";
import { useKeepAwake } from "expo-keep-awake";
import { useIsFocused } from "expo-router";
import { StatusBar } from "expo-status-bar";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  Animated,
  AppState,
  Easing,
  Pressable as NativePressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { barFor } from "@/iron/gym";
import type { Kit } from "@/iron/load";
import { inkOn } from "@/ui/color-math";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { ScreenNavigationBar } from "@/ui/navigation-bar";
import { Pressable, type PressHaptic } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { setQuiet } from "@/ui/rest-notification";
import { useScreenReader } from "@/ui/screen-reader";
import {
  createStepperController,
  type StepperController,
} from "@/ui/stepper-controller";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { useAndroidBack } from "@/ui/use-android-back";
import { useOnLeave } from "@/ui/use-on-leave";
import { signed, sizeAs, spokenSize } from "./help";
import { helpWords } from "./help-pill";
import { groupSets, type Hint, hintReps, lastLogged, progress } from "./logic";
import { isDone, isLogged, partKey } from "./parts";
import type { EntryView, SetRow, WorkoutView } from "./read-workout";
import { SIDE_NAMES, shiftRest } from "./rest-bar";
import {
  type Stopwatch,
  spokenTime,
  stopwatchState,
  timeLabel,
} from "./stopwatch";
import type { Help } from "./use-help";
import {
  canLogInZen,
  holdLevel,
  type Level,
  levelAt,
  loadChange,
  numberSize,
  restLevel,
  steppedLevelAt,
} from "./zen-logic";
import { useZen } from "./zen-store";

/** How long the rest's buttons stay after the last tap. */
const TOOLS_MS = 5000;
/** Done shows up under a thumb that's on the rest's buttons, so it waits this long before it logs. */
const SETTLE_MS = 500;
/** The longest piece of the level's animation. The driver gets every frame of a piece up front. */
const PIECE_MS = 30_000;
/** Text here is large already, so the phone's text size grows it only this much. */
const GROWS = 1.3;
/** How much of its size a weight keeps beside the help pill. */
const BESIDE_PILL = 0.78;

export interface ZenProps {
  view: WorkoutView;
  /** What to do next, with one side's numbers for a split set. Null once every set is logged. */
  next: { entry: EntryView; set: SetRow; side: SideName | null } | null;
  exercise: ExerciseItem | null;
  hint: Hint | null;
  /** The hint for a timed set. */
  hintS: number | null;
  /** The set's time came from the stopwatch, so it's there to log. */
  timedBefore: boolean;
  rest: RestTimer | null;
  restDirection: RestDirection;
  /** Its alert repeats until you stop it. */
  keepRinging: boolean;
  stopwatch: Stopwatch | null;
  unit: WeightUnit;
  /** Whether the weight is help. Both copies of the screen show this one. */
  help: Help | null;
  kit: Kit;
  onLog(): void;
  /** Null once it's done, until you log again. */
  onUndo: (() => void) | null;
  onRest(timer: RestTimer | null): void;
  onStart(): void;
  onCancel(): void;
  onWeight(grams: number): Promise<boolean>;
  onReps(reps: number): Promise<boolean>;
  onFinish(): void;
  /** To the normal screen, which has the same set open. */
  onLeave(): void;
}

const keyOf = ({ set, side }: NonNullable<ZenProps["next"]>) =>
  partKey({ setId: set.id, side });

export function ZenScreen(props: ZenProps) {
  const styles = useStyles();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { stopwatch, rest, next } = props;
  const { keepScreenOn, quiet } = useZen();
  const { height: windowHeight } = useWindowDimensions();
  const [height, setHeight] = useState(windowHeight);
  const reduce = useReduceMotion() !== false;
  const screenReader = useScreenReader();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const runs = rest !== null || stopwatch !== null;
  useEffect(() => {
    if (!runs) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [runs]);
  useAndroidBack(props.onLeave);

  const now = Date.now();
  const state = rest && restState(rest, now, props.restDirection);
  const resting =
    next && !stopwatch && state?.phase === "resting" ? rest : null;
  const over = state?.phase === "over" ? state.label : null;
  const level = stopwatch
    ? holdLevel(stopwatch)
    : resting && restLevel(resting);
  // With the accent over everything there is only one copy, and that's the one you use.
  const full = level === null || levelAt(level, now) >= 1;
  const stepped = reduce && level ? steppedLevelAt(level, now) : null;
  // The accent is behind the status bar's icons a little before it's all the way up.
  const behindIcons =
    full ||
    (!screenReader &&
      (1 - (stepped ?? levelAt(level, now))) * height < insets.top / 2);
  const icons =
    inkOn(behindIcons ? c.accent : c.background) === "#000000"
      ? "dark"
      : "light";
  // It rises from the bottom, so it's behind Android's own buttons from early in a rest.
  const behindButtons =
    full ||
    (!screenReader &&
      (stepped ?? levelAt(level, now)) * height > insets.bottom / 2);
  const focused = useIsFocused();

  const [tools, setTools] = useState(false);
  const hideTools = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(hideTools.current), []);
  const isResting = resting !== null;
  useEffect(() => {
    if (!isResting) setTools(false);
  }, [isResting]);
  /** Shows the rest's buttons and starts their time again. With a screen reader they stay. */
  const showTools = () => {
    setTools(true);
    clearTimeout(hideTools.current);
    if (!screenReader)
      hideTools.current = setTimeout(() => setTools(false), TOOLS_MS);
  };
  // The number that has its buttons open.
  const [editing, setEditing] = useState<string | null>(null);
  const turn = resting || !next ? null : keyOf(next);
  const turnAt = useRef({ turn, at: 0 });
  useEffect(() => {
    if (turnAt.current.turn !== turn) turnAt.current = { turn, at: Date.now() };
  }, [turn]);
  const face = {
    ...props,
    onLog: () => {
      if (Date.now() - turnAt.current.at >= SETTLE_MS) props.onLog();
    },
    resting,
    over,
    tools,
    onTools: () => (tools ? setTools(false) : showTools()),
    onRest: (timer: RestTimer | null) => {
      if (timer) showTools();
      props.onRest(timer);
    },
    editing,
    onEdit: setEditing,
  };
  return (
    <View
      style={styles.screen}
      onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
    >
      {/* A screen opened over this one, by a link for example, has its own background. */}
      {focused && <StatusBar style={icons} />}
      <ScreenNavigationBar color={behindButtons ? c.accent : c.background} />
      {keepScreenOn && <ScreenOn />}
      {quiet && <QuietPhone />}
      {!full && <Face {...face} filled={false} />}
      {/* The copy on top would take a finger that explores the screen, so a screen reader gets one. */}
      {(full || !screenReader) && (
        <Rising level={level} stepped={stepped} height={height} hidden={!full}>
          <Face {...face} filled />
        </Rising>
      )}
    </View>
  );
}

function ScreenOn() {
  // Browsers without a wake lock can't release one either.
  useKeepAwake("zen", { suppressDeactivateWarnings: true });
  return null;
}

/** Quiets other apps for as long as Zen shows, also in the background. */
function QuietPhone() {
  useEffect(() => {
    setQuiet(true);
    // Coming back turns it on again, after an hour away or once Android's settings allow it. Leaving
    // starts that hour.
    const sub = AppState.addEventListener("change", () => setQuiet(true));
    return () => {
      sub.remove();
      setQuiet(false);
    };
  }, []);
  return null;
}

/**
 * Shows its child up to the level, from the bottom. The box slides down and its content slides up
 * by as much, so the content stays put and the native driver moves only the edge.
 */
function Rising(props: {
  /** Null: full. */
  level: Level | null;
  /** Where it is with Remove animations on. Null animates. */
  stepped: number | null;
  height: number;
  /** From screen readers, while the other copy shows too. */
  hidden: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { level, stepped, height, hidden } = props;
  const value = useRef(new Animated.Value(1)).current;
  const { startsAt = 0, endsAt = 0, fills = true } = level ?? {};
  // Before the frame shows, or the screen would flash the accent after Done.
  useLayoutEffect(() => {
    if (stepped !== null) return value.setValue(stepped);
    const line = { startsAt, endsAt, fills };
    const run = () => {
      const from = Date.now();
      value.setValue(endsAt === 0 ? 1 : levelAt(line, from));
      // The countdown before a timed set stays full.
      const to = Math.min(from < startsAt ? startsAt : endsAt, from + PIECE_MS);
      if (to <= from) return;
      Animated.timing(value, {
        toValue: levelAt(line, to),
        duration: to - from,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }).start(({ finished }) => finished && run());
    };
    run();
    return () => value.stopAnimation();
  }, [value, startsAt, endsAt, fills, stepped]);
  const slide = (from: number) => ({
    transform: [
      {
        translateY: value.interpolate({
          inputRange: [0, 1],
          outputRange: [from, 0],
        }),
      },
    ],
  });
  return (
    <Animated.View
      testID="zen-accent"
      aria-hidden={hidden}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      style={[styles.rising, slide(height)]}
    >
      <Animated.View style={[StyleSheet.absoluteFill, slide(-height)]}>
        {props.children}
      </Animated.View>
    </Animated.View>
  );
}

interface FaceProps extends ZenProps {
  /** On the accent, or on the background. */
  filled: boolean;
  /** The rest while you wait for it, not once it's over. */
  resting: RestTimer | null;
  /** "+0:12" once the rest is over. */
  over: string | null;
  tools: boolean;
  onTools(): void;
  editing: string | null;
  onEdit(field: string | null): void;
}

/** A hundredth of the screen's width, which every size here counts in. Less on a short screen. */
function useSize() {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return Math.min(width / 100, (height - insets.top - insets.bottom) / 170);
}

/** Everything on the screen, in one of its two colours. */
function Face(props: FaceProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const u = useSize();
  const { next, filled, resting, exercise } = props;
  const ink = filled && styles.onAccent;
  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        filled ? styles.accent : styles.background,
        {
          paddingTop: insets.top + 5 * u,
          paddingBottom: insets.bottom + 6 * u,
          paddingHorizontal: 6 * u,
        },
      ]}
    >
      {resting && (
        <NativePressable
          style={StyleSheet.absoluteFill}
          onPress={() => {
            Haptic.tap();
            props.onTools();
          }}
          accessibilityRole="button"
          accessibilityLabel={
            props.tools ? "Hide the rest buttons" : "Show the rest buttons"
          }
        />
      )}
      <View style={styles.top}>
        <View style={styles.head}>
          {next && (
            <Text
              accessibilityRole="header"
              maxFontSizeMultiplier={GROWS}
              numberOfLines={2}
              style={[styles.strong, { fontSize: 8 * u }, ink]}
            >
              {exercise?.name ?? "Unknown exercise"}
            </Text>
          )}
          {next?.entry.lastingNote && (
            <Text
              maxFontSizeMultiplier={GROWS}
              numberOfLines={3}
              style={[styles.note, { fontSize: 5 * u, marginTop: u }, ink]}
            >
              {next.entry.lastingNote}
            </Text>
          )}
        </View>
        <Pressable
          haptic="tap"
          onPress={props.onLeave}
          accessibilityRole="button"
          accessibilityLabel="Leave Zen"
          accessibilityHint="Goes to the normal workout screen"
          style={styles.leave}
        >
          <Icon name="close" color={filled ? "onAccent" : "muted"} />
        </Pressable>
      </View>
      {next && <Marks {...next} filled={filled} />}
      {next?.side && (
        <Text
          maxFontSizeMultiplier={GROWS}
          style={[styles.strong, styles.side, { fontSize: 8 * u }, ink]}
        >
          {SIDE_NAMES[next.side]} side
        </Text>
      )}
      {next && props.over && (
        <Text
          maxFontSizeMultiplier={GROWS}
          style={[styles.over, { fontSize: 5.8 * u, marginTop: 3 * u }, ink]}
        >
          Rest over {props.over}
        </Text>
      )}
      {/* Without this only Done or leaving would end it, and Done logs a set you haven't done yet. */}
      {props.over && props.keepRinging && (
        <Pressable
          haptic="tap"
          onPress={() => props.onRest(null)}
          accessibilityRole="button"
          style={[
            styles.button,
            styles.stop,
            filled ? styles.outlineOnAccent : styles.outline,
            {
              height: 14 * u,
              borderRadius: 2.4 * u,
              paddingHorizontal: 5 * u,
              marginTop: 4 * u,
            },
          ]}
        >
          <Text
            maxFontSizeMultiplier={GROWS}
            style={[styles.strong, { fontSize: 5.4 * u }, ink]}
          >
            Stop ringing
          </Text>
        </Pressable>
      )}
      {!next ? (
        <AllDone {...props} />
      ) : resting ? (
        <Resting {...props} next={next} rest={resting} />
      ) : !canLogInZen(exercise?.kind) ? (
        <Body
          filled={filled}
          label="Zen can't log this set."
          action={{
            label: "Normal screen",
            haptic: "tap",
            onPress: props.onLeave,
          }}
        />
      ) : exercise?.kind === "duration" ? (
        <Timed {...props} set={next.set} />
      ) : (
        <Lift {...props} set={next.set} id={keyOf(next)} key={keyOf(next)} />
      )}
    </View>
  );
}

/** A mark per set of the exercise, with a short one for each drop, like the deck's. */
function Marks(props: { entry: EntryView; set: SetRow; filled: boolean }) {
  const styles = useStyles();
  const u = useSize();
  const { filled } = props;
  const groups = groupSets(props.entry.sets);
  const at = groups.findIndex((g) => g.some((s) => s.id === props.set.id));
  const drop = groups[at]?.findIndex((s) => s.id === props.set.id) ?? 0;
  return (
    <View
      style={[styles.marks, { gap: 1.6 * u, marginTop: 4 * u }]}
      accessible
      accessibilityLabel={`Set ${at + 1} of ${groups.length}${drop > 0 ? `, drop ${drop}` : ""}`}
    >
      {props.entry.sets.map((s) => {
        const here = s.id === props.set.id;
        const width = s.type === "drop" ? 3 * u : 7 * u;
        return (
          <View
            key={s.id}
            style={[
              { height: 1.6 * u, borderRadius: u, width },
              here
                ? [
                    filled ? styles.outlineOnAccent : styles.here,
                    { width: width * 2, borderWidth: 0.6 * u },
                  ]
                : filled
                  ? styles.onAccentFill
                  : isDone(s)
                    ? styles.done
                    : styles.todo,
              filled && !here && !isDone(s) && styles.faint,
            ]}
          />
        );
      })}
    </View>
  );
}

/** The big number with its lines under it, and the one button. */
function Body(props: {
  filled: boolean;
  number?: string;
  /** What a screen reader says for a number that's a time. */
  spoken?: string;
  label?: string | null;
  quiet?: string | null;
  action?: { label: string; haptic: PressHaptic; onPress(): void };
  /** In place of the number. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const u = useSize();
  const { number, action, filled } = props;
  const ink = filled && styles.onAccent;
  // What doesn't fit between the marks and the button is drawn smaller, never cut off.
  const [room, setRoom] = useState(0);
  const [needs, setNeeds] = useState(0);
  const scale = room > 0 && needs > room ? room / needs : 1;
  return (
    <>
      <View
        style={styles.middle}
        onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
      >
        <View
          onLayout={(e) => setNeeds(e.nativeEvent.layout.height)}
          style={[styles.content, { transform: [{ scale }] }]}
        >
          {number !== undefined && (
            <BigNumber
              text={number}
              spoken={props.spoken}
              // One digit is as big as two would be.
              size={numberSize(number.padStart(2, "0")) * u}
              filled={filled}
            />
          )}
          {props.children}
          {props.label && (
            <Text
              maxFontSizeMultiplier={GROWS}
              style={[
                styles.strong,
                { fontSize: 8.4 * u, marginTop: 3 * u },
                ink,
              ]}
            >
              {props.label}
            </Text>
          )}
          {props.quiet && (
            <Text
              maxFontSizeMultiplier={GROWS}
              style={[{ fontSize: 5.8 * u, marginTop: u }, ink]}
            >
              {props.quiet}
            </Text>
          )}
        </View>
      </View>
      {action && (
        <Pressable
          haptic={action.haptic}
          onPress={action.onPress}
          accessibilityRole="button"
          style={[
            styles.button,
            { height: 24 * u, borderRadius: 3 * u },
            filled ? styles.onAccentFill : styles.accent,
          ]}
        >
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={GROWS}
            style={[
              styles.strong,
              { fontSize: 8 * u },
              filled ? styles.accentText : styles.onAccent,
            ]}
          >
            {action.label}
          </Text>
        </Pressable>
      )}
    </>
  );
}

function BigNumber(props: {
  text: string;
  spoken?: string | undefined;
  size: number;
  filled: boolean;
}) {
  const styles = useStyles();
  return (
    <Text
      accessibilityRole={props.spoken ? "timer" : undefined}
      accessibilityLabel={props.spoken}
      numberOfLines={1}
      adjustsFontSizeToFit
      maxFontSizeMultiplier={1}
      style={[
        styles.number,
        { fontSize: props.size, lineHeight: props.size },
        props.filled && styles.onAccent,
      ]}
    >
      {props.text}
    </Text>
  );
}

function AllDone({ view, filled, onFinish }: FaceProps) {
  const { done } = progress(view.entries);
  const records = view.entries
    .flatMap((e) => e.sets)
    .filter((s) => isLogged(s) && s.prKinds.length > 0).length;
  return (
    <Body
      filled={filled}
      number={String(done)}
      label={done === 1 ? "set done" : "sets done"}
      quiet={
        records === 0
          ? null
          : records === 1
            ? "1 new record"
            : `${records} new records`
      }
      action={{ label: "Finish", haptic: "none", onPress: onFinish }}
    />
  );
}

/** "65 kg × 6", "× 12" without a weight, or "1:00". Null when nothing is planned. */
function planText({ next, exercise, hint, hintS, unit }: ZenProps) {
  if (!next || !canLogInZen(exercise?.kind)) return null;
  if (exercise?.kind === "duration") {
    const seconds = next.set.durationS || hintS;
    return seconds ? timeLabel(seconds) : null;
  }
  const weightG = next.set.weightG ?? hint?.weightG ?? null;
  const reps = next.set.reps ?? hintReps(hint, next.set.weightG);
  return (
    [
      weightG !== null && formatWeight(weightG, unit),
      reps !== null && `× ${reps}`,
    ]
      .filter(Boolean)
      .join(" ") || null
  );
}

function Resting(
  props: FaceProps & {
    next: NonNullable<ZenProps["next"]>;
    rest: RestTimer;
  },
) {
  const styles = useStyles();
  const u = useSize();
  const { rest, next, filled, unit, kit, onRest } = props;
  const { label } = restState(rest, Date.now(), props.restDirection);
  // Only from the weight that's still on the bar.
  const last = lastLogged(props.view.entries);
  const load =
    props.exercise?.equipment === "barbell" &&
    last?.entry.id === next.entry.id &&
    // One side's weight doesn't say what's on the bar.
    last.set.side === null &&
    next.side === null &&
    canLogInZen(props.exercise.kind)
      ? loadChange(
          last.set.weightG,
          next.set.weightG ?? props.hint?.weightG ?? null,
          unit,
          kit,
          (total) => barFor(next.entry.exerciseId, unit, total, kit.barbell),
        )
      : null;
  const outline = filled ? styles.outlineOnAccent : styles.outline;
  const tool = (
    text: string,
    spoken: string,
    haptic: PressHaptic,
    onPress: () => void,
  ) => (
    <Pressable
      haptic={haptic}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      style={[
        styles.button,
        styles.tool,
        outline,
        { height: 16 * u, borderRadius: 2.4 * u },
      ]}
    >
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        maxFontSizeMultiplier={GROWS}
        style={[
          styles.strong,
          { fontSize: 5.4 * u },
          filled && styles.onAccent,
        ]}
      >
        {text}
      </Text>
    </Pressable>
  );
  return (
    <>
      {/* Lets taps through to the screen behind it. */}
      <View pointerEvents="none" style={styles.grow}>
        <Body
          filled={filled}
          number={label}
          spoken={`Resting ${props.restDirection === "up" ? "for " : ""}${label}`}
          label={planText(props)}
          quiet={load}
        />
      </View>
      {/* Its room is there from the start, so nothing moves on a tap. */}
      <View pointerEvents="box-none" style={{ height: 31 * u }}>
        {props.tools && (
          <>
            <View style={[styles.tools, { gap: 2.4 * u }]}>
              {tool("−15 s", "15 seconds less", "tick", () =>
                onRest(shiftRest(rest, -15)),
              )}
              {tool("+15 s", "15 seconds more", "tick", () =>
                onRest(shiftRest(rest, 15)),
              )}
              {tool("Skip", "Skip rest", "tap", () => onRest(null))}
            </View>
            {/* Unticking plays its own haptic. */}
            {props.onUndo && (
              <Pressable
                onPress={props.onUndo}
                accessibilityRole="button"
                style={[styles.button, { height: 14 * u, marginTop: u }]}
              >
                <Text
                  maxFontSizeMultiplier={GROWS}
                  style={[
                    styles.strong,
                    { fontSize: 5 * u },
                    filled && styles.onAccent,
                  ]}
                >
                  Undo last set
                </Text>
              </Pressable>
            )}
          </>
        )}
      </View>
    </>
  );
}

function Timed(props: FaceProps & { set: SetRow }) {
  const { filled, stopwatch } = props;
  const log = {
    label: "Done",
    haptic: "none" as const,
    onPress: props.onLog,
  };
  if (!stopwatch) {
    const seconds = props.set.durationS || props.hintS || 0;
    return (
      <Body
        filled={filled}
        number={timeLabel(seconds)}
        spoken={`Time ${spokenTime(seconds)}`}
        action={
          props.timedBefore
            ? log
            : { label: "Start", haptic: "tap", onPress: props.onStart }
        }
      />
    );
  }
  const { countdown, seconds } = stopwatchState(stopwatch, Date.now());
  if (countdown !== null)
    return (
      <Body
        filled={filled}
        number={String(countdown)}
        spoken={`Starts in ${countdown}`}
        label="Get in place"
        action={{ label: "Cancel", haptic: "tap", onPress: props.onCancel }}
      />
    );
  const { targetS } = stopwatch;
  return (
    <Body
      filled={filled}
      number={timeLabel(seconds)}
      spoken={`Time ${spokenTime(seconds)}`}
      label={
        targetS === null
          ? null
          : `${seconds < targetS ? "of" : "Past"} ${timeLabel(targetS)}`
      }
      action={log}
    />
  );
}

function Lift(props: FaceProps & { set: SetRow; id: string }) {
  const u = useSize();
  const { set, hint, unit, help, exercise, filled, editing, onEdit } = props;
  const weightG = set.weightG ?? hint?.weightG ?? null;
  const sizeG = weightG === null || !help ? weightG : Math.abs(weightG);
  // What the weight shows while you step it, before it's saved.
  const [stepped, setStepped] = useState<number | null>(null);
  const reps =
    set.reps ??
    hintReps(
      hint,
      stepped === null || stepped === (sizeG ?? 0)
        ? set.weightG
        : signed(stepped, help?.on ?? false),
    );
  // Push-ups have no weight to show, so the reps are the big number.
  const repsOnly = exercise?.kind === "repsOnly" && weightG === null;
  const field = (name: "weight" | "reps") => {
    const id = `${props.id} ${name}`;
    return {
      name,
      filled,
      editing: editing === id,
      onEdit: () => onEdit(editing === id ? null : id),
    };
  };
  return (
    <Body
      filled={filled}
      action={{ label: "Done", haptic: "none", onPress: props.onLog }}
    >
      {!repsOnly && (
        <Amount
          {...field("weight")}
          grams={sizeG}
          onStep={setStepped}
          unit={unit}
          help={help}
          equipment={exercise?.equipment ?? null}
          lastTimeGrams={
            help
              ? sizeAs(hint?.weightG ?? null, help.on)
              : (hint?.weightG ?? null)
          }
          step={stepSizes(exercise?.equipment ?? null, unit).small}
          onSave={(g) => props.onWeight(signed(g, help?.on ?? false))}
        />
      )}
      <Amount
        {...field("reps")}
        // The stepper counts in grams up to 1000 kg, and reps go up to 1000 too.
        grams={reps === null ? null : reps * 1000}
        unit="kg"
        equipment={null}
        lastTimeGrams={null}
        step={1}
        size={repsOnly ? undefined : 30 * u}
        onSave={(g) => props.onReps(g / 1000)}
      />
    </Body>
  );
}

/** The weight or the reps. A tap shows minus and plus for it, which step and repeat like the deck's stepper. */
function Amount(props: {
  name: "weight" | "reps";
  grams: number | null;
  unit: WeightUnit;
  help?: Help | null;
  equipment: string | null;
  lastTimeGrams: number | null;
  step: number;
  /** Left out, it's as large as it fits. */
  size?: number | undefined;
  filled: boolean;
  editing: boolean;
  onEdit(): void;
  /** Each change on screen, before it's saved. */
  onStep?(grams: number): void;
  onSave(grams: number): Promise<boolean>;
}) {
  const styles = useStyles();
  const u = useSize();
  const { name, unit, help, step, filled } = props;
  const stored = props.grams ?? 0;
  const [grams, setGrams] = useState(stored);
  const latest = useRef(props);
  latest.current = props;
  const ref = useRef<StepperController | null>(null);
  ref.current ??= createStepperController({
    initialGrams: stored,
    inputs: () => ({
      ...latest.current,
      onCommit: (g) =>
        void latest.current.onSave(g).then((saved) => {
          if (!saved) ref.current?.sync(latest.current.grams ?? 0);
        }),
    }),
    haptic: (kind) => Haptic[kind](),
    onChange: (g) => {
      setGrams(g);
      latest.current.onStep?.(g);
    },
  });
  const steps = ref.current;
  useEffect(() => steps.sync(stored), [steps, stored]);
  useEffect(() => () => steps.dispose(), [steps]);
  // React Native holds back the end of a short press, up to 130 ms after it began.
  useOnLeave(steps.release);
  // A screen reader's tap comes without a finger down.
  const held = useRef(false);

  const weight = name === "weight";
  const empty = props.grams === null && grams === 0;
  const value = empty ? "–" : String(gramsToUnit(grams, unit));
  const text = weight ? value : `× ${value}`;
  const size =
    props.size ??
    numberSize(weight ? value.padStart(2, "0") : text, weight) *
      u *
      (help ? BESIDE_PILL : 1);
  const ink = filled && styles.onAccent;
  const none = !empty && grams === 0;
  const words = help && helpWords(help.on, none);
  const solid = help?.on === true && !none;
  const unitText = weight && (
    <Text
      maxFontSizeMultiplier={1}
      style={[
        styles.strong,
        help
          ? { fontSize: 7 * u }
          : { fontSize: 7 * u, marginLeft: 2 * u, marginBottom: size * 0.1 },
        ink,
      ]}
    >
      {unit}
    </Text>
  );
  const button = (by: number) => (
    <Pressable
      onPressIn={() => {
        held.current = true;
        steps.hold(by);
      }}
      onPressOut={() => steps.release()}
      onPress={() => {
        if (!held.current) steps.nudge(by);
        held.current = false;
      }}
      accessibilityRole="button"
      accessibilityLabel={`${step} ${weight ? unit : step === 1 ? "rep" : "reps"} ${by > 0 ? "more" : "less"}`}
      style={[
        styles.button,
        filled ? styles.outlineOnAccent : styles.outline,
        { width: 20 * u, height: 14 * u, borderRadius: 2.4 * u },
      ]}
    >
      <Text
        maxFontSizeMultiplier={GROWS}
        style={[styles.strong, { fontSize: 5.4 * u }, ink]}
      >
        {by > 0 ? "+" : "−"}
        {step}
      </Text>
    </Pressable>
  );
  return (
    <View>
      <View style={styles.amount}>
        <Pressable
          haptic="tick"
          feedback="dim"
          onPress={props.onEdit}
          accessibilityRole="button"
          accessibilityState={{ expanded: props.editing }}
          accessibilityLabel={
            empty
              ? `No ${name} yet`
              : weight
                ? `Weight ${solid ? spokenSize(value, unit, true) : `${value} ${unit}`}`
                : `Reps ${value}`
          }
          accessibilityHint={`Shows minus and plus for the ${name}`}
          style={[styles.amount, styles.shrinks]}
        >
          <BigNumber text={text} size={size} filled={filled} />
          {!help && unitText}
        </Pressable>
        {help && words && (
          <Pressable
            onPress={() => help.flip(empty ? null : signed(grams, help.on))}
            accessibilityRole="button"
            accessibilityLabel={words.accessibilityLabel}
            accessibilityHint={words.accessibilityHint}
            style={[
              styles.help,
              { gap: u, paddingLeft: 2 * u, paddingBottom: size * 0.08 },
            ]}
          >
            <View
              style={[
                { borderRadius: 2 * u, paddingHorizontal: 2.2 * u },
                filled ? styles.outlineOnAccent : styles.outline,
                solid && (filled ? styles.helpOnAccent : styles.helpOn),
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1}
                style={[
                  styles.strong,
                  { fontSize: 5 * u },
                  solid ? (filled ? styles.accentText : styles.onPrimary) : ink,
                ]}
              >
                {words.text}
              </Text>
            </View>
            {unitText}
          </Pressable>
        )}
      </View>
      {props.editing && (
        <View style={[styles.tools, { gap: 2.4 * u, marginVertical: 2 * u }]}>
          {button(-step)}
          {button(step)}
        </View>
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  rising: { ...StyleSheet.absoluteFill, overflow: "hidden" },
  background: { backgroundColor: c.background },
  accent: { backgroundColor: c.accent },
  onAccent: { color: c.onAccent },
  onAccentFill: { backgroundColor: c.onAccent },
  // Only on the filled button's `onAccent`, never on the background (docs/UI.md, "Accent and ink").
  accentText: { color: c.accent },
  strong: { fontWeight: "600" },
  number: { fontFamily: fonts.condensed },
  grow: { flex: 1 },
  // Lets taps through to the rest's buttons, except on the X.
  top: { flexDirection: "row", gap: 8, pointerEvents: "box-none" },
  head: { flex: 1, minWidth: 0, pointerEvents: "none" },
  note: { color: c.muted },
  leave: {
    width: 48,
    height: 48,
    marginTop: -8,
    marginRight: -12,
    alignItems: "center",
    justifyContent: "center",
  },
  marks: { flexDirection: "row", flexWrap: "wrap", pointerEvents: "none" },
  here: { borderColor: c.text },
  done: { backgroundColor: c.text },
  todo: { backgroundColor: c.line },
  faint: { opacity: 0.28 },
  middle: { flex: 1, justifyContent: "center" },
  // Keeps its own height when there's less room, so it can be measured.
  content: { flexShrink: 0, transformOrigin: "left center" },
  button: { alignItems: "center", justifyContent: "center" },
  side: { marginTop: 12, pointerEvents: "none" },
  over: { fontVariant: ["tabular-nums"], pointerEvents: "none" },
  stop: { alignSelf: "flex-start" },
  tools: { flexDirection: "row" },
  tool: { flex: 1 },
  outline: { borderWidth: 1.5, borderColor: c.line },
  outlineOnAccent: { borderWidth: 1.5, borderColor: c.onAccent },
  help: { minWidth: 48, minHeight: 48, justifyContent: "flex-end" },
  helpOn: { backgroundColor: c.primary, borderColor: c.primary },
  helpOnAccent: { backgroundColor: c.onAccent },
  onPrimary: { color: c.onPrimary },
  shrinks: { flexShrink: 1 },
  amount: {
    flexDirection: "row",
    alignItems: "flex-end",
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
}));
