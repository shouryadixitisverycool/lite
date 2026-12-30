// What the three versions share: the page around them, the week, and the lists at the end.
import {
  type Achievement,
  formatWeight,
  type RoutineSummary,
  type WeightUnit,
} from "@lite/core";
import { Stack, useRouter } from "expo-router";
import type { ReactNode, Ref } from "react";
import { ScrollView, type ScrollViewInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Plate } from "@/achievements/components";
import { collection, plateOf, tierTitle, toGo } from "@/achievements/logic";
import { useAppStore } from "@/data/app-store";
import type { ReadFailure } from "@/data/use-read-failure";
import { WorkoutSummaryRow } from "@/history/components";
import { DAYS_LONG, type WeekDay } from "@/history/logic";
import { currentMonth } from "@/recap/logic";
import { useRoutineActions } from "@/routines/actions";
import { useAppearance } from "@/ui/appearance";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { FailedRead } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { useTabBottom } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";
import { useActiveWorkout } from "@/workout/active-workout";
import { useStartWorkout } from "@/workout/use-start-workout";
import type { LiftView } from "./lifts";
import { type HomeData, useLatestReached } from "./use-home";

export const useFloating = () => useAppearance().nav === "one-ui";

/**
 * The page. On the Material bar, Start is pinned under the list. The One UI
 * bar has its own button for that, so there it isn't repeated.
 */
export function Page({
  data,
  failure,
  scroller,
  children,
}: {
  data: HomeData | undefined;
  failure: ReadFailure | null;
  scroller?: Ref<ScrollViewInstance>;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const { top } = useSafeAreaInsets();
  const bottom = useTabBottom();
  const floating = useFloating();
  const running = data?.sessions[0]?.kind === "running";
  return (
    <View style={[styles.screen, { paddingTop: top }]}>
      <Stack.Screen options={{ headerShown: false }} />
      {!data && failure && <FailedRead {...failure} />}
      {data && (
        <ScrollView
          ref={scroller}
          contentContainerStyle={{
            paddingBottom: floating ? bottom + 8 : 24,
          }}
        >
          {children}
        </ScrollView>
      )}
      {data && !floating && !running && <PinnedStart data={data} />}
      {data && !floating && running && <View style={{ height: bottom }} />}
    </View>
  );
}

function PinnedStart({ data }: { data: HomeData }) {
  const styles = useStyles();
  const bottom = useTabBottom();
  const router = useRouter();
  const empty = useStartWorkout();
  const { refresh } = useActiveWorkout();
  const actions = useRoutineActions(refresh, async () => {
    await refresh();
    router.push("/workout");
  });
  const today = data.sessions.filter((s) => s.kind === "today");
  const [one] = today;
  const single = today.length === 1 ? one : undefined;
  return (
    <View style={[styles.pinned, { paddingBottom: 16 + bottom }]}>
      <Button
        kind="primary"
        haptic="none"
        busy={actions.busy !== null}
        label={single ? `Start ${single.name}` : "Start a workout"}
        onPress={() => {
          if (single) void actions.start(single);
          // Stands in for the drawer of feat/start-today-button.
          else if (data.list.routines.length > 0) router.push("/routines");
          else void empty();
        }}
      />
    </View>
  );
}

/** A heading with one thing to open on its right. */
export function Head({
  title,
  action,
  onAction,
  hint,
}: {
  title: string;
  action?: string | undefined;
  onAction?: () => void;
  hint?: string;
}) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <View style={[styles.head, large && styles.headLarge]}>
      <Text role="heading" style={styles.grow} accessibilityRole="header">
        {title}
      </Text>
      {action && onAction && (
        <More label={action} onPress={onAction} hint={hint} />
      )}
    </View>
  );
}

/** Quiet words with an arrow, for the way to a whole page. */
export function More({
  label,
  onPress,
  hint,
}: {
  label: string;
  onPress: () => void;
  hint?: string | undefined;
}) {
  const styles = useStyles();
  return (
    <Pressable
      feedback="dim"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={styles.more}
    >
      <Text style={styles.moreText}>{label}</Text>
      <Icon name="chevron_right" size="small" color="muted" />
    </Pressable>
  );
}

/** This month's recap. */
export function useOpenMonth(nowMs: number) {
  const router = useRouter();
  return (at = nowMs) => {
    const { year, month } = currentMonth(at);
    router.push({ pathname: "/recap", params: { year, month } });
  };
}

/**
 * The week. Days you trained are filled and days to come with something
 * planned are outlined. A planned day that went by looks like any other.
 */
export function Week({
  days,
  routines,
  onDay,
}: {
  days: readonly WeekDay[];
  routines: readonly RoutineSummary[];
  /** Opens what you did on a day. */
  onDay?: (day: WeekDay) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.week}>
      {days.map((d, i) => {
        const names = routines
          .filter((r) => r.weekdays.some((w) => w === i + 1))
          .map((r) => r.name);
        const ahead = !d.trained && (d.isToday || d.isFuture);
        const planned = ahead && names.length > 0;
        const label = [
          `${d.name} ${d.dayOfMonth}`,
          d.isToday && "today",
          d.trained && "trained",
          planned && `${names.join(" and ")} planned`,
        ]
          .filter(Boolean)
          .join(", ");
        const cell = (
          <>
            <Text
              role="minimum"
              style={[styles.letter, d.isToday && styles.today]}
              maxFontSizeMultiplier={1.4}
            >
              {d.letter}
            </Text>
            <View
              // So a day that fills in later keeps its radius on Android.
              collapsable={false}
              style={[
                styles.day,
                planned && styles.dayPlanned,
                d.trained && styles.dayOn,
              ]}
            >
              <Text
                style={[
                  styles.number,
                  d.isFuture && !planned && styles.quiet,
                  d.trained && styles.onAccent,
                ]}
                maxFontSizeMultiplier={1.4}
              >
                {d.dayOfMonth}
              </Text>
            </View>
          </>
        );
        return d.trained && onDay ? (
          <Pressable
            key={d.date}
            style={styles.dayBox}
            onPress={() => onDay(d)}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint="Shows the workout"
          >
            {cell}
          </Pressable>
        ) : (
          <View
            key={d.date}
            style={styles.dayBox}
            accessible
            accessibilityLabel={label}
          >
            {cell}
          </View>
        );
      })}
    </View>
  );
}

/** The next plate, filling up, and what's left for it. */
export function NextPlate({ list }: { list: readonly Achievement[] | null }) {
  const styles = useStyles();
  const router = useRouter();
  const { nextUp } = collection(list ?? []);
  const tier =
    nextUp?.next && nextUp.tiers.find((t) => t.id === nextUp.next?.tierId);
  const title = nextUp && tier ? tierTitle(nextUp, tier) : null;
  const left = nextUp && toGo(nextUp);
  return (
    <Pressable
      feedback="dim"
      style={styles.next}
      onPress={() => router.push("/achievements")}
      accessibilityRole="button"
      accessibilityLabel={
        title ? `Achievements. ${left}, for ${title}` : "Achievements"
      }
    >
      {nextUp && tier ? (
        <Plate
          size={64}
          amount={plateOf(nextUp, tier)}
          look="ahead"
          fraction={nextUp.next?.fraction ?? 0}
        />
      ) : (
        // Holds its place until the read lands, so nothing under it moves.
        <View style={styles.plateRoom} />
      )}
      <View style={styles.grow}>
        <Text style={styles.strong}>{left ?? "Achievements"}</Text>
        {title && <Text role="small">{title}</Text>}
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  );
}

const SHELF = 7;

/** Your plates on a shelf to push along. The next one is first, then the latest. */
export function Shelf({ list }: { list: readonly Achievement[] | null }) {
  const styles = useStyles();
  const router = useRouter();
  const large = useLargeText();
  const reached = useLatestReached(list);
  const { nextUp } = collection(list ?? []);
  const ahead = nextUp?.next;
  const next = ahead && nextUp.tiers.find((t) => t.id === ahead.tierId);
  const plates = [
    ...(nextUp && next
      ? [
          {
            a: nextUp,
            tier: next,
            fraction: ahead.fraction,
            line: toGo(nextUp),
          },
        ]
      : []),
    ...reached
      .slice(0, SHELF)
      .map(({ a, tier }) => ({ a, tier, fraction: null, line: null })),
  ];
  return (
    <View style={styles.shelfBox}>
      <View style={styles.sides}>
        <Head
          title="Achievements"
          action="See all"
          onAction={() => router.push("/achievements")}
        />
      </View>
      <ScrollView
        horizontal
        testID="sideways-plates"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.shelf}
      >
        {plates.map(({ a, tier, fraction, line }) => {
          const title = tierTitle(a, tier);
          return (
            <Pressable
              key={`${a.id}-${tier.id}`}
              feedback="dim"
              style={[styles.onShelf, large && styles.onShelfLarge]}
              onPress={() =>
                router.push({
                  pathname: "/achievements/[id]",
                  params: { id: a.id },
                })
              }
              accessibilityRole="button"
              accessibilityLabel={line ? `Next, ${title}. ${line}` : title}
            >
              <Plate
                size={80}
                amount={plateOf(a, tier)}
                look={fraction === null ? "reached" : "ahead"}
                fraction={fraction ?? 0}
              />
              <Text role="small" style={styles.shelfText} numberOfLines={3}>
                {line ?? title}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Your last workouts, with the way to all of them. */
export function Recent({
  data,
  nowMs,
  count = 3,
}: {
  data: HomeData;
  nowMs: number;
  count?: number;
}) {
  const router = useRouter();
  const styles = useStyles();
  const { weightUnit } = useAppStore();
  if (data.home.stats.totalWorkouts === 0) return null;
  return (
    <View style={styles.section}>
      <Head
        title="Recent"
        action="All workouts"
        onAction={() => router.push("/history")}
      />
      {data.recent.slice(0, count).map((w, i) => (
        <WorkoutSummaryRow
          key={w.id}
          workout={w}
          unit={weightUnit}
          maxExercises={2}
          divider={i > 0}
          nowMs={nowMs}
          onPress={() =>
            router.push({ pathname: "/history/[id]", params: { id: w.id } })
          }
        />
      ))}
    </View>
  );
}

/** Where someone without a single workout starts. */
export function FirstSteps({ data }: { data: HomeData }) {
  const router = useRouter();
  const styles = useStyles();
  return (
    <View style={styles.steps}>
      <Button
        tall
        label="Make a routine"
        haptic="none"
        onPress={() => router.push("/routines/edit")}
      />
      <View style={styles.stepRow}>
        <Button
          kind="plain"
          label="Import from Hevy"
          haptic="none"
          onPress={() => router.push("/settings/import-hevy")}
        />
        <Button
          kind="plain"
          label="Exercises"
          haptic="none"
          onPress={() => router.push("/exercises")}
        />
        {data.friends === 0 && (
          <Button
            kind="plain"
            label="Invite a friend"
            haptic="none"
            onPress={() => router.push("/add-friend")}
          />
        )}
      </View>
    </View>
  );
}

/** "115 kg", "20 kg help", or null for a lift without a weight. */
export function weightText(lift: LiftView, unit: WeightUnit): string | null {
  if (lift.weightG === null || lift.weightG === 0) return null;
  const size = formatWeight(Math.abs(lift.weightG), unit);
  return lift.weightG < 0 ? `${size} help` : size;
}

export const dayName = (weekday: number): string =>
  DAYS_LONG[weekday % 7] ?? "";

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  pinned: { paddingHorizontal: 16, paddingTop: 8 },
  section: { paddingHorizontal: 16, marginTop: 24 },
  head: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 48 },
  headLarge: { flexWrap: "wrap" },
  grow: { flexGrow: 1, flexShrink: 1 },
  strong: { fontWeight: "600" },
  more: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minHeight: 48,
    marginRight: -4,
  },
  moreText: { color: c.muted, flexShrink: 1 },
  week: { flexDirection: "row", gap: 6 },
  dayBox: { flex: 1, gap: 4, alignItems: "stretch" },
  day: {
    height: 44,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  dayPlanned: {
    backgroundColor: c.background,
    borderWidth: 1.5,
    borderColor: c.text,
  },
  dayOn: { backgroundColor: c.accent },
  number: { fontWeight: "600" },
  quiet: { color: c.muted },
  onAccent: { color: c.onAccent },
  letter: { textAlign: "center" },
  today: { color: c.text, fontWeight: "600" },
  next: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 80,
  },
  plateRoom: { width: 64, height: 64 },
  shelfBox: { marginTop: 24 },
  sides: { paddingHorizontal: 16 },
  // Holds its place until the read lands.
  shelf: { paddingHorizontal: 16, gap: 12, minHeight: 128 },
  onShelf: { width: 88, alignItems: "center", gap: 6 },
  onShelfLarge: { width: 132 },
  shelfText: { textAlign: "center" },
  steps: { paddingHorizontal: 16, gap: 8 },
  stepRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center" },
}));
