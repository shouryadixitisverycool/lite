// A: today first. The week on one line, then the lifts you're about to do, one
// at a time on the bar. Swipe through them and the plates change to match.
import { useRouter } from "expo-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  ScrollView,
  type ScrollViewInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import { OnYourWorkouts } from "@/friends/on-your-workouts";
import { localDateKey } from "@/friends/stats";
import { type WeekDay, weekStrip } from "@/history/logic";
import { currentMonth, periodName } from "@/recap/logic";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { useOpenWorkout } from "@/workout/active-workout";
import { PrMark } from "@/workout/pr-mark";
import { LiftBox } from "./lift-box";
import type { LiftView } from "./lifts";
import {
  dayName,
  FirstSteps,
  Head,
  More,
  NextPlate,
  Page,
  Recent,
  useOpenMonth,
  weightText,
} from "./parts";
import { WeekStrip } from "./strip";
import {
  type HomeData,
  type Session,
  useHome,
  useLateAchievements,
} from "./use-home";

/** The bar's room, and the part of it that words may cover. */
const STAGE = 292;
const WORDS = 68;
const nothing = () => null;

const lineOf = (s: Session, nowMs: number): string => {
  if (s.kind === "done") return "Done today";
  if (s.kind === "running") {
    const min = Math.max(
      0,
      Math.round((nowMs - (s.startedMs ?? nowMs)) / 60_000),
    );
    return `Training now, ${min} min in`;
  }
  if (s.kind === "today") return "Today";
  return s.weekday ? `Next, on ${dayName(s.weekday)}` : "Next";
};

export default function HomeA() {
  return (
    <TodayFirst
      last={(data, _, nowMs) => <Recent data={data} nowMs={nowMs} />}
    />
  );
}

type Part = (
  data: HomeData,
  days: readonly WeekDay[],
  nowMs: number,
) => ReactNode;

/** A and D. `under` goes below the lifts, and `last` at the end of the page. */
export function TodayFirst({ under, last }: { under?: Part; last: Part }) {
  const styles = useStyles();
  const router = useRouter();
  const { weightUnit } = useAppStore();
  const { data, failure, serverNow } = useHome(nothing);
  const achievements = useLateAchievements(data);
  const openMonth = useOpenMonth(serverNow);
  const [picked, setPicked] = useState<string | null>(null);
  const sessions = data?.sessions ?? [];
  const session = sessions.find((s) => s.id === picked) ?? sessions[0];
  const streak = data?.home.streak.currentStreakWeeks ?? 0;
  const started = (data?.home.stats.totalWorkouts ?? 0) > 0;
  const days = weekStrip(data?.home.trainedDays ?? [], serverNow);
  // The strip has the day's number and the link has the month.
  const weekday = days.find((d) => d.isToday)?.name ?? "";

  return (
    <Page data={data} failure={failure}>
      <View style={styles.week}>
        <Head
          title={streak >= 2 ? `${streak} weeks in a row` : weekday}
          action={
            started ? periodName(currentMonth(serverNow), serverNow) : undefined
          }
          onAction={() => openMonth()}
          hint="Shows your month"
        />
      </View>
      <WeekStrip
        days={days}
        routines={data?.list.routines ?? []}
        onDay={(d) => {
          const w = data?.recent.find(
            (r) => localDateKey(Date.parse(r.startedAt)) === d.date,
          );
          if (w)
            router.push({ pathname: "/history/[id]", params: { id: w.id } });
        }}
      />
      <View style={styles.top}>
        {session ? (
          <>
            <View style={styles.names}>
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
            <Text>{lineOf(session, serverNow)}</Text>
          </>
        ) : (
          <Text role="timer" style={styles.name} maxFontSizeMultiplier={1.3}>
            {started ? "Nothing planned" : "Load your first bar"}
          </Text>
        )}
      </View>
      {session && session.lifts.length > 0 ? (
        <Lifts key={session.id} session={session} />
      ) : (
        <Empty />
      )}
      {data && !session && <FirstSteps data={data} />}
      {data && started && (
        <>
          {under?.(data, days, serverNow)}
          <View style={styles.section}>
            <NextPlate list={achievements} />
          </View>
          <View style={styles.cheers}>
            <OnYourWorkouts
              activity={data.incoming}
              unit={weightUnit}
              nowMs={serverNow}
            />
          </View>
          {last(data, days, serverNow)}
        </>
      )}
    </Page>
  );
}

/** A routine's name, as large as it goes. With two today, a tap swaps them. */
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
    <Text
      role="timer"
      style={[styles.name, !on && styles.off]}
      maxFontSizeMultiplier={1.3}
      accessibilityRole={alone ? "header" : undefined}
    >
      {name}
    </Text>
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

function Lifts({ session }: { session: Session }) {
  const styles = useStyles();
  const router = useRouter();
  const openWorkout = useOpenWorkout();
  const { weightUnit } = useAppStore();
  const { width } = useWindowDimensions();
  const still = useReduceMotion() !== false;
  const large = useLargeText();
  const { lifts, kind } = session;
  const running = kind === "running";
  // A workout that runs opens on the lift you're on.
  const first = Math.max(
    0,
    kind === "running" ? lifts.findIndex((l) => !l.done) : 0,
  );
  const [at, setAt] = useState(first);
  const pager = useRef<ScrollViewInstance>(null);
  const box = useMemo(() => ({ width, height: STAGE }), [width]);
  const index = Math.min(at, lifts.length - 1);
  const lift = lifts[index] as LiftView;

  const go = (i: number, animated = !still) =>
    pager.current?.scrollTo({ x: i * width, animated });
  // biome-ignore lint/correctness/useExhaustiveDependencies: only where it starts, and again when the phone turns
  useEffect(() => go(index, false), [width]);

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
        onScroll={scrolled}
        testID="sideways-lifts"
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
                <Text
                  role="timer"
                  style={styles.weight}
                  maxFontSizeMultiplier={1.3}
                >
                  {weight ?? l.sets}
                </Text>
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
              onPress={() => go(i)}
              accessibilityRole="button"
              accessibilityLabel={`${l.name}, ${i + 1} of ${lifts.length}${l.done ? ", done" : ""}`}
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
      <View style={styles.under}>
        {running ? null : kind === "done" ? (
          <More
            label="See the workout"
            onPress={() =>
              router.push({
                pathname: "/history/[id]",
                params: { id: session.id },
              })
            }
          />
        ) : (
          <More
            label={`Edit ${session.name}`}
            onPress={() =>
              router.push({
                pathname: "/routines/edit",
                params: { id: session.id },
              })
            }
          />
        )}
        <More label="All exercises" onPress={() => router.push("/exercises")} />
      </View>
    </View>
  );
}

function Empty() {
  const { width } = useWindowDimensions();
  const { weightUnit } = useAppStore();
  const box = useMemo(() => ({ width, height: 190 }), [width]);
  return <LiftBox lift={null} unit={weightUnit} box={box} words={24} />;
}

const useStyles = themedStyles((c) => ({
  week: { paddingHorizontal: 16 },
  top: { paddingHorizontal: 16, paddingTop: 12 },
  names: { flexDirection: "row", flexWrap: "wrap", columnGap: 20 },
  name: { lineHeight: 68, letterSpacing: -0.5 },
  off: { color: c.faint },
  stage: { position: "absolute", top: 0, left: 0, right: 0 },
  page: { paddingTop: STAGE - WORDS, paddingHorizontal: 16 },
  weightRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  weight: { lineHeight: 66 },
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
  under: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    paddingHorizontal: 16,
  },
  section: { paddingHorizontal: 16, marginTop: 16 },
  cheers: { paddingHorizontal: 16 },
}));
