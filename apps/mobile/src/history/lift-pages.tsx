import {
  betterLift,
  type SelfWorkoutDetail,
  type WeightUnit,
} from "@lite/core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  Animated,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  ScrollView,
  type ScrollViewInstance,
  type StyleProp,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import {
  clockLabel,
  durationLabel,
  groupByEmoji,
  reactedLabel,
} from "@/friends/logic";
import { countLabel, muscleTags, noteText, rpeLabel } from "@/friends/stats";
import { weightText } from "@/home/lifts";
import { useGlWorks } from "@/stage/gl-support";
import { BigText } from "@/ui/big-text";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { Ticks } from "@/ui/ticks";
import { tie } from "@/ui/tie";
import { setLabels } from "@/workout/logic";
import { PrMark } from "@/workout/pr-mark";
import { SetCell } from "@/workout/set-cell";
import { SetValue } from "@/workout/set-value";
import { type Lift, recordLine } from "./finished-lifts";
import { longDateLabel } from "./logic";
import { You } from "./you";

const STAGE = 330;
/** Words cover this much of its bottom. */
const WORDS = 50;

export interface Finished {
  data: SelfWorkoutDetail;
  unit: WeightUnit;
  startMs: number;
  /** "1:14" and "hours". */
  time: { value: string; unit: string };
  /** "18:05 to 19:19" */
  range: string;
  lifts: Lift[];
  volume: string | null;
  /** Edits in place. */
  title: ReactNode;
  cheers: ReactNode;
  /** The private note and the plates you reached, when there are any. */
  news: ReactNode;
  lastTime: ReactNode;
  notes: ReactNode;
  comments: ReactNode;
  sidesPill: (lift: Lift) => ReactNode;
  openLift: (lift: Lift) => void;
}

/** The page you're on, 0 for the whole workout, and how to turn to another. */
export function useLiftPager() {
  const [at, setAt] = useState(0);
  const pager = useRef<ScrollViewInstance>(null);
  // Where a tap is taking you. The pages it passes on the way don't count.
  const going = useRef<number | null>(null);
  const { width } = useWindowDimensions();
  const still = useReduceMotion() !== false;
  return {
    at,
    pager,
    go: (i: number) => {
      if (i !== at) going.current = i;
      setAt(i);
      pager.current?.scrollTo({ x: i * width, animated: !still });
    },
    /** The same page again when the phone turns. Its old place would count as another page. */
    stay: () => {
      if (at > 0) going.current = at;
      pager.current?.scrollTo({ x: at * width, animated: false });
    },
    /** Your finger takes over. */
    grab: () => {
      going.current = null;
    },
    passed: (i: number) => {
      if (going.current !== null && i !== going.current) return;
      going.current = null;
      if (i === at) return;
      setAt(i);
      Haptic.tick();
    },
  };
}

/** Your workout one lift at a time, as on Home. The first page is the whole workout. */
export function LiftPages({
  w,
  turn: { at, go, stay, pager, grab, passed },
  toTop,
}: {
  w: Finished;
  turn: ReturnType<typeof useLiftPager>;
  /** Scrolls the screen up, for a tap on a line far down. */
  toTop: () => void;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const works = useGlWorks();
  const large = useLargeText();
  const index = Math.min(at, w.lifts.length);
  const lift = w.lifts[index - 1] ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the phone turns
  useEffect(stay, [width]);
  const scrolled = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / width);
    if (i >= 0 && i <= w.lifts.length) passed(i);
  };
  const page = [
    styles.page,
    { width },
    works ? styles.underStage : styles.noStage,
  ];
  const sets = tie(
    `${countLabel(w.data.completedSetCount, "set")} in ${w.time.value} ${w.time.unit}`,
  );
  const spoken = `${countLabel(w.data.completedSetCount, "set")} in ${durationLabel(w.data.durationMs ?? 0)}`;
  const first = w.lifts[0];
  return (
    <>
      <View style={styles.head}>
        {w.title}
        <Text role="small">{longDateLabel(w.startMs)}</Text>
      </View>
      <View>
        {works && (
          <You
            lift={lift}
            muscles={w.data.primaryMuscles}
            unit={w.unit}
            covered={WORDS}
            style={styles.stage}
          />
        )}
        <ScrollView
          ref={pager}
          testID="lift-pager"
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
          onScrollBeginDrag={grab}
          onScroll={scrolled}
          // A finger can stop it right on a page, and then nothing scrolls anymore.
          onScrollEndDrag={scrolled}
          onMomentumScrollEnd={(e) => {
            grab();
            scrolled(e);
          }}
          // It can't scroll further than its old size until it has the new one.
          onLayout={stay}
        >
          <View style={page} aria-hidden={index !== 0}>
            <BigText
              width={width - 32}
              accessibilityLabel={w.volume ? undefined : spoken}
            >
              {w.volume ?? sets}
            </BigText>
            <Text
              role="heading"
              numberOfLines={large ? undefined : 1}
              accessibilityLabel={w.volume ? spoken : undefined}
            >
              {w.volume
                ? sets
                : muscleTags(w.data.primaryMuscles, 4).join(", ")}
            </Text>
            <View style={styles.underWords}>
              <Text
                role="small"
                style={!first || large ? styles.shrink : styles.allOfIt}
              >
                {w.range}
              </Text>
              {first && !large && <Next name={first.name} go={() => go(1)} />}
            </View>
          </View>
          {w.lifts.map((l, i) => (
            <LiftWords
              key={l.entry.id}
              w={w}
              lift={l}
              hidden={index !== i + 1}
              next={w.lifts[i + 1]}
              go={() => go(i + 2)}
              style={page}
            />
          ))}
        </ScrollView>
      </View>
      {w.lifts.length > 0 && (
        <Ticks
          items={[
            { key: "all", name: "the whole workout" },
            ...w.lifts.map((l) => ({
              key: l.entry.id,
              name: l.name,
              done: l.records.length > 0,
            })),
          ]}
          index={index}
          onPick={go}
          doneWord="new best"
        />
      )}
      <Appear key={index}>
        {lift ? (
          <OneLift w={w} lift={lift} />
        ) : (
          <Whole
            w={w}
            go={(i) => {
              go(i);
              toTop();
            }}
          />
        )}
      </Appear>
    </>
  );
}

function LiftWords({
  w,
  lift,
  hidden,
  next,
  go,
  style,
}: {
  w: Finished;
  lift: Lift;
  /** Another page shows, so a screen reader skips it. */
  hidden: boolean;
  next: Lift | undefined;
  /** To the next one. */
  go: () => void;
  style: StyleProp<ViewStyle>;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const { width } = useWindowDimensions();
  const weight = lift.view && weightText(lift.view, w.unit);
  const sets = lift.view?.sets ?? "Not done";
  // Without a weight, the best set's reps or time.
  const big = weight ?? bestOf(lift) ?? sets;
  const beaten = lift.records.length > 0;
  return (
    <View style={style} aria-hidden={hidden}>
      <Pressable
        feedback="dim"
        onPress={() => w.openLift(lift)}
        accessibilityRole="button"
        accessibilityLabel={[
          lift.name,
          big,
          big !== sets && sets,
          beaten && "new best",
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityHint="Shows this exercise's progress"
      >
        <View style={styles.bigRow}>
          <BigText style={styles.shrink} width={width - (beaten ? 64 : 32)}>
            {big}
          </BigText>
          {beaten && <PrMark />}
        </View>
        <View style={styles.nameRow}>
          <Text
            role="heading"
            style={styles.shrink}
            numberOfLines={large ? undefined : 1}
          >
            {lift.name}
          </Text>
          <Icon name="chevron_right" size="small" color="muted" />
        </View>
      </Pressable>
      <View style={styles.underWords}>
        <Text role="small" style={styles.shrink}>
          {big === sets ? " " : tie(sets)}
        </Text>
        {next && !large && <Next name={next.name} go={go} />}
      </View>
    </View>
  );
}

function bestOf({ top }: Lift): string | null {
  if (!top) return null;
  const best = betterLift(top);
  if (top.durationS) return clockLabel(top.durationS);
  return best.reps ? countLabel(best.reps, "rep") : null;
}

/** What a swipe brings. A tap brings it too. */
function Next({ name, go }: { name: string; go: () => void }) {
  const styles = useStyles();
  return (
    <Pressable
      feedback="dim"
      style={styles.shrink}
      hitSlop={{ top: 8, bottom: 20, left: 12, right: 16 }}
      onPress={go}
      accessibilityRole="button"
      accessibilityLabel={`Next, ${name}`}
    >
      <Text role="small" numberOfLines={1}>
        {name}
      </Text>
    </Pressable>
  );
}

/** What you beat on it, then its sets. */
function OneLift({ w, lift }: { w: Finished; lift: Lift }) {
  const styles = useStyles();
  const [top, ...more] = lift.records;
  const note = noteText(lift.entry.notes);
  const pill = w.sidesPill(lift);
  return (
    <View style={styles.body}>
      {(top || pill) && (
        <View style={styles.recordRow}>
          <View style={styles.grow}>
            {top && (
              <Text style={styles.strong}>
                {/* The big number already says it. */}
                {top.kind === "weight" && top.was
                  ? `${top.label}, was ${top.was}`
                  : recordLine(top)}
              </Text>
            )}
            {more.map((r) => (
              <Text key={r.kind} role="small">
                {recordLine(r)}
              </Text>
            ))}
          </View>
          {pill}
        </View>
      )}
      {lift.with.length > 0 && (
        <Text role="small">Superset with {lift.with.join(", ")}</Text>
      )}
      {note && <Text>{note}</Text>}
      <SetRows lift={lift} unit={w.unit} />
    </View>
  );
}

/** Every lift in one line, then what others said and how it compares. */
function Whole({ w, go }: { w: Finished; go: (i: number) => void }) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <View style={styles.whole}>
      {/* What's lit up, in words. Without a volume they're beside the sets. */}
      {w.volume && w.data.primaryMuscles.length > 0 && (
        <Text role="small" style={styles.pad}>
          {muscleTags(w.data.primaryMuscles, 6).join(", ")}
        </Text>
      )}
      {w.cheers}
      <View>
        {w.lifts.map((l, i) => {
          const weight = l.view && weightText(l.view, w.unit);
          const top = l.records[0];
          const beat =
            top && (top.was ? `${top.label}, was ${top.was}` : top.label);
          const value = tie(top?.now ?? weight ?? l.view?.sets ?? "Not done");
          return (
            <Pressable
              key={l.entry.id}
              feedback="dim"
              style={[styles.line, large && styles.lineLarge]}
              onPress={() => go(i + 1)}
              accessibilityRole="button"
              accessibilityLabel={[l.name, value, beat]
                .filter(Boolean)
                .join(", ")}
            >
              <View style={!large && styles.lineName}>
                <Text style={styles.strong}>{l.name}</Text>
                {beat && <Text role="small">{beat}</Text>}
              </View>
              <View style={styles.lineValue}>
                {top && <PrMark />}
                <Text role={top ? "date" : "body"} style={!top && styles.quiet}>
                  {value}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      {w.lastTime}
      {w.news}
      <View style={styles.pad}>{w.notes}</View>
      {w.comments}
    </View>
  );
}

/** Every set of one exercise: its number, what you lifted, how hard it was and who cheered. */
function SetRows({ lift, unit }: { lift: Lift; unit: WeightUnit }) {
  const styles = useStyles();
  const { sets } = lift.entry;
  const labels = setLabels(sets.map((s) => s.type));
  return (
    <View style={styles.sets}>
      {sets.map((set, i) => {
        const rpe = rpeLabel(set.rpe);
        const reactions = groupByEmoji(set.reactions);
        const pr = set.prKinds.length > 0;
        const label = labels[i] ?? "Set";
        return (
          <View key={set.id} style={styles.setRow}>
            <SetCell label={label} pr={pr} />
            <View style={styles.setBody}>
              <SetValue set={set} unit={unit} />
              {rpe && <Text role="small">{rpe}</Text>}
              {reactions.length > 0 && (
                <Text
                  role="small"
                  style={styles.setCheers}
                  accessibilityLabel={reactedLabel(reactions)}
                >
                  {reactions
                    .map((g) => `${g.emoji} ${g.names.join(", ")}`)
                    .join("   ")}
                </Text>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** What belongs to another page comes in softly, as the figure changes. */
function Appear({ children }: { children: ReactNode }) {
  const still = useReduceMotion() !== false;
  const shown = useRef(new Animated.Value(still ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(shown, {
      toValue: 1,
      duration: 160,
      useNativeDriver: true,
    }).start();
  }, [shown]);
  return <Animated.View style={{ opacity: shown }}>{children}</Animated.View>;
}

const useStyles = themedStyles((c) => ({
  head: { paddingHorizontal: 16, paddingTop: 8, zIndex: 1 },
  stage: { position: "absolute", top: 0, left: 0, right: 0, height: STAGE },
  page: { paddingHorizontal: 16 },
  noStage: { paddingTop: 16 },
  underStage: { paddingTop: STAGE - WORDS },
  bigRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  underWords: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 24,
  },
  shrink: { flexShrink: 1 },
  // The next one's name gives way, not the time.
  allOfIt: { flexShrink: 0 },
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  quiet: { color: c.muted },
  pad: { paddingHorizontal: 16 },
  body: { paddingHorizontal: 16, paddingTop: 8, gap: 16 },
  recordRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  whole: { paddingTop: 8, gap: 24 },
  line: {
    flexDirection: "row",
    alignItems: "center",
    columnGap: 12,
    minHeight: 56,
    paddingVertical: 6,
    paddingHorizontal: 16,
  },
  lineLarge: {
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "center",
  },
  lineName: { flexGrow: 1, flexShrink: 1, flexBasis: 120 },
  lineValue: { flexDirection: "row", alignItems: "center", gap: 8 },
  sets: { gap: 6 },
  setRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  setBody: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
  },
  setCheers: { flexGrow: 1, flexShrink: 1, textAlign: "right" },
}));
