import { useRouter } from "expo-router";
import {
  type ComponentProps,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  ScrollView,
  type ScrollViewInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { roles } from "@/ui/type";
import { useOpenWorkout } from "@/workout/active-workout";
import { PrMark } from "@/workout/pr-mark";
import { LiftBox } from "./lift-box";
import { type LiftView, weightText } from "./lifts";
import { dayName } from "./plan";
import type { Session } from "./read-home";
import { More } from "./section-head";

/** The bar's room, and the part of it that words may cover. */
const STAGE = 292;
const WORDS = 68;
const EMPTY_STAGE = 190;
const EMPTY_WORDS = 24;

const lineOf = (s: Session): string => {
  if (s.kind === "next") {
    if (s.day) return `Next, on ${dayName(s.day)}`;
    return s.upNext ? "Up next" : "First on your list";
  }
  if (s.kind === "done") return "Done today";
  return s.kind === "running" ? "Training now" : "Today";
};

/** The routine you're about to do, are doing or did today, with its lifts on the bar. */
export function Today({
  sessions,
  started,
}: {
  sessions: readonly Session[];
  /** You've finished a workout before. */
  started: boolean;
}) {
  const styles = useStyles();
  const [picked, setPicked] = useState<string | null>(null);
  const session = sessions.find((s) => s.id === picked) ?? sessions[0];
  return (
    <>
      <View style={styles.top}>
        {session ? (
          <>
            <View
              style={styles.names}
              accessibilityRole={sessions.length > 1 ? "tablist" : undefined}
            >
              {sessions.map((s) => (
                <Name
                  key={s.id}
                  name={s.name}
                  on={s === session}
                  alone={sessions.length === 1}
                  onPress={() => setPicked(s.id)}
                />
              ))}
            </View>
            <Text>{lineOf(session)}</Text>
          </>
        ) : (
          <BigText style={styles.name} accessibilityRole="header">
            {started ? "Nothing planned" : "Load your first bar"}
          </BigText>
        )}
      </View>
      {session && session.lifts.length > 0 ? (
        <Lifts key={`${session.kind}-${session.id}`} session={session} />
      ) : (
        <EmptyBar />
      )}
      {session && <Links session={session} />}
    </>
  );
}

/** The biggest text already fills a narrow phone, so it grows less than the rest. */
const MAX_SCALE = 1.3;

/** Android cuts off what's outside the line, and a "g" or an "Å" needs this much of it. */
const BIG_LINE = 78 / 64;

/**
 * The biggest words on Home. It scales itself, because React Native on Android
 * stops the letters at `maxFontSizeMultiplier` but lets the line grow on.
 */
function BigText({ style, ...props }: ComponentProps<typeof Text>) {
  const { fontScale } = useWindowDimensions();
  const fontSize = roles.timer.fontSize * Math.min(MAX_SCALE, fontScale);
  return (
    <Text
      role="timer"
      allowFontScaling={false}
      {...props}
      style={[{ fontSize, lineHeight: fontSize * BIG_LINE }, style]}
    />
  );
}

/** A routine's name, as large as it goes. With several today, a tap shows that one's lifts. */
function Name({
  name,
  on,
  alone,
  onPress,
}: {
  name: string;
  on: boolean;
  alone: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const text = (
    <BigText
      style={[styles.name, !on && styles.off]}
      accessibilityRole={alone ? "header" : undefined}
    >
      {name}
    </BigText>
  );
  if (alone) return text;
  return (
    <Pressable
      haptic="tick"
      feedback="dim"
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      accessibilityLabel={name}
    >
      {text}
    </Pressable>
  );
}

/** One lift per page. A sideways swipe changes the lift, and the plates with it. */
function Lifts({ session }: { session: Session }) {
  const styles = useStyles();
  const router = useRouter();
  const { weightUnit } = useAppStore();
  const { width } = useWindowDimensions();
  const still = useReduceMotion() !== false;
  const large = useLargeText();
  const { lifts, kind } = session;
  const openWorkout = useOpenWorkout();
  const running = kind === "running";
  // A workout that runs opens on the lift you're on, or the last once all are done.
  const undone = lifts.findIndex((l) => !l.done);
  const current = !running ? 0 : undone < 0 ? lifts.length - 1 : undone;
  // Its place too, since an earlier lift can go.
  const currentKey = `${current} ${lifts[current]?.key}`;
  const [at, setAt] = useState(current);
  const pager = useRef<ScrollViewInstance>(null);
  const box = useMemo(() => ({ width, height: STAGE }), [width]);
  const index = Math.min(at, lifts.length - 1);
  const lift = lifts[index] as LiftView;

  const go = (i: number, animated = !still) =>
    pager.current?.scrollTo({ x: i * width, animated });
  // biome-ignore lint/correctness/useExhaustiveDependencies: only where it starts, and again when the phone turns
  useEffect(() => go(index, false), [width]);
  // Home stays open under the workout, so it moves on when you do.
  const lastKey = useRef(currentKey);
  useEffect(() => {
    if (!running || lastKey.current === currentKey) return;
    lastKey.current = currentKey;
    setAt(current);
    pager.current?.scrollTo({ x: current * width, animated: false });
  }, [running, current, currentKey, width]);

  const scrolled = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / width);
    if (i === at || i < 0 || i >= lifts.length) return;
    setAt(i);
    Haptic.tick();
  };

  return (
    <View>
      <View style={styles.stage}>
        <LiftBox lift={lift} unit={weightUnit} box={box} words={WORDS} />
      </View>
      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16}
        // Under the workout it may have no size yet, and then it can't scroll.
        onLayout={() => go(index, false)}
        onScroll={scrolled}
        testID="home-lifts"
      >
        {lifts.map((l, i) => {
          const next = lifts[i + 1];
          const weight = weightText(l, weightUnit);
          return (
            <Pressable
              key={l.key}
              feedback="dim"
              style={[styles.page, { width }]}
              onPress={() =>
                running
                  ? openWorkout()
                  : router.push({
                      pathname: "/exercises/[id]",
                      params: { id: l.exerciseId },
                    })
              }
              accessibilityRole="button"
              accessibilityLabel={[
                l.name,
                weight,
                l.sets,
                l.record && "new record",
                running && "opens the workout",
              ]
                .filter(Boolean)
                .join(", ")}
              accessibilityHint={
                running ? undefined : "Shows your progress on it"
              }
            >
              <View style={styles.weightRow}>
                <BigText style={styles.weight}>{weight ?? l.sets}</BigText>
                {l.record && <PrMark />}
              </View>
              <Text role="heading" numberOfLines={large ? undefined : 1}>
                {l.name}
              </Text>
              <View style={styles.setsRow}>
                <Text role="small">{weight ? l.sets : " "}</Text>
                {/* What a swipe brings. */}
                {next && !large && (
                  <Text role="small" style={styles.next} numberOfLines={1}>
                    {next.name}
                  </Text>
                )}
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
      {lifts.length > 1 && (
        <View style={styles.ticks}>
          {lifts.map((l, i) => (
            <Pressable
              key={l.key}
              style={styles.tickBox}
              hitSlop={{ top: 8, bottom: 8 }}
              onPress={() => go(i)}
              accessibilityRole="button"
              accessibilityLabel={`Show ${l.name}, ${i + 1} of ${lifts.length}${l.done ? ", done" : ""}`}
              accessibilityState={{ selected: i === index }}
            >
              <View
                style={[
                  styles.tick,
                  l.done && styles.tickDone,
                  i === index && styles.tickOn,
                ]}
              />
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

function Links({ session: { id, kind, name } }: { session: Session }) {
  const styles = useStyles();
  const router = useRouter();
  return (
    <View style={styles.links}>
      {kind === "done" ? (
        <More
          label="See the workout"
          onPress={() =>
            router.push({ pathname: "/history/[id]", params: { id } })
          }
        />
      ) : (
        // The in-progress bar already goes back to one that runs.
        kind !== "running" && (
          <More
            label={`Edit ${name}`}
            onPress={() =>
              router.push({ pathname: "/routines/edit", params: { id } })
            }
          />
        )
      )}
      <More label="All exercises" onPress={() => router.push("/exercises")} />
    </View>
  );
}

function EmptyBar() {
  const { width } = useWindowDimensions();
  const { weightUnit } = useAppStore();
  const box = useMemo(() => ({ width, height: EMPTY_STAGE }), [width]);
  return (
    <LiftBox lift={null} unit={weightUnit} box={box} words={EMPTY_WORDS} />
  );
}

const useStyles = themedStyles((c) => ({
  top: { paddingHorizontal: 16, paddingTop: 8 },
  names: { flexDirection: "row", flexWrap: "wrap", columnGap: 20 },
  name: { letterSpacing: -0.5 },
  off: { color: c.faint },
  stage: { position: "absolute", top: 0, left: 0, right: 0 },
  page: { paddingTop: STAGE - WORDS, paddingHorizontal: 16 },
  weightRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  weight: { flexShrink: 1 },
  setsRow: { flexDirection: "row", justifyContent: "space-between", gap: 24 },
  next: { flexShrink: 1 },
  ticks: { flexDirection: "row", paddingHorizontal: 14, marginTop: 4 },
  tickBox: {
    flex: 1,
    height: 32,
    paddingHorizontal: 2,
    justifyContent: "center",
  },
  tick: { height: 4, borderRadius: 2, backgroundColor: c.secondary },
  tickDone: { backgroundColor: c.accent },
  tickOn: { height: 8, borderRadius: 4, backgroundColor: c.text },
  links: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    paddingHorizontal: 16,
  },
}));
