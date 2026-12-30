// B: progress first. Your weeks as bars. Drag across them and everything above
// and below is about the week under your finger.
import {
  formatWeight,
  type SelfWorkoutSummary,
  type SqlDatabase,
} from "@lite/core";
import { useRouter } from "expo-router";
import { type ComponentRef, useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { OnYourWorkouts } from "@/friends/on-your-workouts";
import { WorkoutSummaryRow } from "@/history/components";
import {
  compactVolume,
  dayMonthLabel,
  MONTHS_SHORT,
  spaceUnit,
  weekStrip,
} from "@/history/logic";
import { usePan } from "@/iron/use-pan";
import { currentMonth, periodName } from "@/recap/logic";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { useOpenWorkout } from "@/workout/active-workout";
import { PrMark } from "@/workout/pr-mark";
import {
  FirstSteps,
  Head,
  More,
  Page,
  Shelf,
  useOpenMonth,
  Week as WeekDays,
} from "./parts";
import { type HomeData, useHome, useLateAchievements } from "./use-home";
import {
  exerciseName,
  readRecords,
  readWeeks,
  type Week,
  weekName,
} from "./weeks";

const BARS = 200;
const BLOCK_GAP = 2;
const RECORDS = 4;

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export default function HomeB() {
  const styles = useStyles();
  const router = useRouter();
  const { ownerId, weightUnit } = useAppStore();
  const extra = useCallback(
    async (db: SqlDatabase, nowMs: number) => {
      const weeks = await readWeeks(db, ownerId, nowMs);
      return { weeks, records: await readRecords(db, weeks, RECORDS) };
    },
    [ownerId],
  );
  const { data, failure, serverNow } = useHome(extra);
  const achievements = useLateAchievements(data);
  const openMonth = useOpenMonth(serverNow);
  /** Weeks ago. */
  const [back, setBack] = useState(0);
  const weeks = data?.extra.weeks ?? [];
  const week = weeks[weeks.length - 1 - back];
  const started = (data?.home.stats.totalWorkouts ?? 0) > 0;
  if (!data || !week) return <Page data={data} failure={failure} />;

  const byVolume = weeks.some((w) => w.volumeG > 0);
  const blockOf = (w: SelfWorkoutSummary) =>
    byVolume ? w.totalVolumeG : w.totalSets;
  const thisWeek = back === 0;
  // The month a week ends in, so this week is always this month.
  const monthMs = thisWeek ? serverNow : week.startMs + 6 * 86_400_000;
  const none = week.workouts.length === 0;
  const headline = !started
    ? "Week one"
    : none
      ? thisWeek
        ? "A new week"
        : "Rest week"
      : byVolume
        ? spaceUnit(compactVolume(week.volumeG, weightUnit))
        : count(week.sets, "set");
  const line = !started
    ? "Every week you train adds a bar."
    : none
      ? null
      : [
          count(week.workouts.length, "workout"),
          week.records > 0 && count(week.records, "record"),
        ]
          .filter(Boolean)
          .join(", ");

  return (
    <Page data={data} failure={failure}>
      <View style={styles.top}>
        <Head
          title={weekName(week.startMs, back)}
          {...(started && {
            action: periodName(currentMonth(monthMs), serverNow),
            onAction: () => openMonth(monthMs),
            hint: "Shows that month",
          })}
        />
        <Text role="timer" style={styles.big} maxFontSizeMultiplier={1.3}>
          {headline}
        </Text>
        {/* Keeps its line when there's nothing to say, so the bars don't jump. */}
        <View style={styles.line}>
          <Text>
            {none ? (line ?? " ") : count(week.workouts.length, "workout")}
          </Text>
          {week.records > 0 && (
            <View style={styles.records}>
              <PrMark />
              <Text>{count(week.records, "record")}</Text>
            </View>
          )}
        </View>
        <Bars
          weeks={weeks}
          blockOf={blockOf}
          tall={started ? BARS : 40}
          back={back}
          onBack={setBack}
          streak={data.home.streak.currentStreakWeeks}
          label={`${weekName(week.startMs, back)}, ${headline}${line ? `, ${line}` : ""}`}
        />
      </View>
      {!started && (
        <View style={styles.steps}>
          <FirstSteps data={data} />
        </View>
      )}
      {started && (
        <>
          <View style={styles.section}>
            <WeekDays
              days={daysOf(week, thisWeek, serverNow)}
              routines={thisWeek ? data.list.routines : []}
              onDay={(d) => {
                const w = week.workouts.find(
                  (x) => new Date(x.startedAt).getDate() === d.dayOfMonth,
                );
                if (w)
                  router.push({
                    pathname: "/history/[id]",
                    params: { id: w.id },
                  });
              }}
            />
            <View style={styles.list}>
              {week.workouts.map((w, i) => (
                <WorkoutSummaryRow
                  key={w.id}
                  workout={w}
                  unit={weightUnit}
                  maxExercises={2}
                  divider={i > 0}
                  nowMs={serverNow}
                  onPress={() =>
                    router.push({
                      pathname: "/history/[id]",
                      params: { id: w.id },
                    })
                  }
                />
              ))}
              {thisWeek && <Coming data={data} divider={!none} />}
            </View>
            <View style={styles.right}>
              <More
                label="All workouts"
                onPress={() => router.push("/history")}
              />
            </View>
          </View>
          <Shelf list={achievements} />
          <View style={styles.section}>
            <Head
              title={data.extra.records.length > 0 ? "Latest records" : "Lifts"}
              action="All exercises"
              onAction={() => router.push("/exercises")}
            />
            {data.extra.records.map((r, i) => (
              <Pressable
                key={r.id}
                feedback="dim"
                style={[styles.record, i > 0 && styles.divider]}
                onPress={() =>
                  router.push({
                    pathname: "/exercises/[id]",
                    params: { id: r.exerciseId },
                  })
                }
                accessibilityRole="button"
              >
                <View style={styles.grow}>
                  <Text style={styles.strong}>
                    {exerciseName(r.exerciseId, data.customs)}
                  </Text>
                  <Text role="small">{dayMonthLabel(r.atMs, serverNow)}</Text>
                </View>
                <Text role="value">
                  {[
                    r.weightG ? formatWeight(r.weightG, weightUnit) : null,
                    r.reps && (r.weightG ? `${r.reps}` : count(r.reps, "rep")),
                  ]
                    .filter(Boolean)
                    .join(" × ")}
                </Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.section}>
            <OnYourWorkouts
              activity={data.incoming}
              unit={weightUnit}
              nowMs={serverNow}
            />
          </View>
        </>
      )}
    </Page>
  );
}

/** The seven days of a week. In one that's over, no day is today or still to come. */
function daysOf(week: Week, thisWeek: boolean, nowMs: number) {
  const trained = weekStrip([], week.startMs).map((d) => ({
    ...d,
    trained: week.workouts.some(
      (w) => new Date(w.startedAt).getDate() === d.dayOfMonth,
    ),
    isToday: false,
    isFuture: false,
  }));
  if (!thisWeek) return trained;
  return weekStrip([], nowMs).map((d, i) => ({
    ...d,
    trained: trained[i]?.trained ?? false,
  }));
}

/** What's left of this week. Without days on your routines, that's the next one. */
function Coming({ data, divider }: { data: HomeData; divider: boolean }) {
  const styles = useStyles();
  const router = useRouter();
  const openWorkout = useOpenWorkout();
  const rows = data.sessions
    .filter((s) => s.kind !== "done")
    .map((s) => ({
      id: s.id,
      running: s.kind === "running",
      name: s.name,
      when:
        s.kind === "running" ? "Now" : s.kind === "today" ? "Today" : "Next",
      line: count(s.lifts.length, "exercise"),
    }));
  return rows.map((r, i) => (
    <Pressable
      key={r.id}
      feedback="dim"
      style={[styles.coming, (divider || i > 0) && styles.divider]}
      onPress={() =>
        r.running
          ? openWorkout()
          : router.push({ pathname: "/routines/edit", params: { id: r.id } })
      }
      accessibilityRole="button"
      accessibilityLabel={`${r.when}, ${r.name}, ${r.line}`}
      accessibilityHint={r.running ? "Opens the workout" : "Opens the routine"}
    >
      <Text style={styles.when}>{r.when}</Text>
      <View style={styles.grow}>
        <Text style={styles.strong}>{r.name}</Text>
        <Text role="small">{r.line}</Text>
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  ));
}

function Bars({
  weeks,
  blockOf,
  tall,
  back,
  onBack,
  streak,
  label,
}: {
  weeks: readonly Week[];
  /** How much a workout adds to its week. */
  blockOf: (w: SelfWorkoutSummary) => number;
  tall: number;
  back: number;
  onBack: (back: number) => void;
  streak: number;
  label: string;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const box = useRef<ComponentRef<typeof View>>(null);
  const origin = useRef({ x: 0, y: 0 });
  const width = useRef(1);
  const now = useRef(back);
  now.current = back;
  const most = Math.max(
    1,
    ...weeks.map((w) => w.workouts.reduce((n, x) => n + blockOf(x), 0)),
  );
  const pick = (next: number) => {
    const to = Math.max(0, Math.min(weeks.length - 1, next));
    if (to === now.current) return;
    now.current = to;
    onBack(to);
    Haptic.tick();
  };
  const at = (x: number) =>
    pick(weeks.length - 1 - Math.floor((x / width.current) * weeks.length));
  const measure = () =>
    box.current?.measureInWindow((x, y, w) => {
      origin.current = { x, y };
      if (w > 0) width.current = w;
    });
  const drag = usePan({
    origin,
    axis: "x",
    onStart: (m) => at(m.x),
    onMove: (m) => at(m.x),
    onTap: at,
  });
  // A streak lives until its week is over, so it can end last week.
  const end = weeks.at(-1)?.workouts.length ? 0 : 1;
  const run = Math.min(streak, weeks.length - end);
  return (
    <View>
      <View
        ref={box}
        onLayout={measure}
        {...drag}
        style={[styles.bars, { height: tall }]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Your weeks"
        accessibilityValue={{ text: label }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) =>
          pick(back + (e.nativeEvent.actionName === "increment" ? -1 : 1))
        }
      >
        {weeks.map((w, i) => {
          const on = weeks.length - 1 - i === back;
          return (
            <View key={w.startMs} style={styles.slot} pointerEvents="none">
              {w.workouts.length === 0 && (
                <View style={[styles.none, on && styles.blockOn]} />
              )}
              {/* One block for each workout, the first at the bottom. */}
              {w.workouts.map((x) => {
                const height = Math.max(
                  6,
                  (blockOf(x) / most) * tall - BLOCK_GAP,
                );
                return (
                  <View
                    key={x.id}
                    style={[styles.block, { height }, on && styles.blockOn]}
                  >
                    {x.prCount > 0 && height >= 16 && (
                      <Icon
                        name="arrow_upward"
                        size="tiny"
                        color={on ? "onAccent" : "text"}
                      />
                    )}
                  </View>
                );
              })}
            </View>
          );
        })}
      </View>
      {run >= 2 && (
        <View style={styles.streakRow}>
          <View style={{ flex: weeks.length - end - run }} />
          <View style={[styles.streak, { flex: run }]} />
          <View style={{ flex: end }} />
        </View>
      )}
      <View style={styles.under}>
        <Text role="small">{monthsOf(weeks)[0]}</Text>
        {run >= 2 && <Text style={styles.strong}>{streak} weeks in a row</Text>}
        {!large && <Text role="small">Now</Text>}
      </View>
    </View>
  );
}

const monthsOf = (weeks: readonly Week[]): string[] =>
  weeks.map((w) => {
    const d = new Date(w.startMs);
    return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  });

const useStyles = themedStyles((c) => ({
  top: { paddingHorizontal: 16, paddingTop: 8 },
  big: { lineHeight: 68, letterSpacing: -0.5 },
  records: { flexDirection: "row", alignItems: "center", gap: 6 },
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
    minHeight: 24,
  },
  section: { paddingHorizontal: 16, marginTop: 24 },
  bars: {
    flexDirection: "row",
    marginTop: 16,
    alignItems: "flex-end",
  },
  slot: {
    flex: 1,
    flexDirection: "column-reverse",
    gap: BLOCK_GAP,
    paddingHorizontal: 2,
  },
  block: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 4,
    backgroundColor: c.secondary,
  },
  blockOn: { backgroundColor: c.accent },
  none: { height: 4, borderRadius: 2, backgroundColor: c.secondary },
  streakRow: { flexDirection: "row", marginTop: 6 },
  streak: {
    height: 3,
    borderRadius: 2,
    marginHorizontal: 2,
    backgroundColor: c.text,
  },
  under: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginTop: 6,
  },
  steps: { marginTop: 32 },
  list: { marginTop: 8 },
  right: { alignItems: "flex-end" },
  coming: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 64,
    paddingVertical: 8,
  },
  when: { minWidth: 40, color: c.muted },
  divider: { borderTopWidth: 1, borderColor: c.line },
  record: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
    minHeight: 60,
    paddingVertical: 8,
  },
  grow: { flexGrow: 1, flexShrink: 1 },
  strong: { fontWeight: "600" },
}));
