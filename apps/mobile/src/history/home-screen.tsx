import {
  type IncomingReaction,
  readRoutines,
  readSelfHome,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import { type Href, Stack, usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { StatRow } from "@/friends/components";
import { prKindLabel, setValueLabel, whenLabel } from "@/friends/logic";
import { countLabel, groupDigits } from "@/friends/stats";
import { useRoutineActions } from "@/routines/actions";
import { useToday } from "@/routines/use-today";
import { routinesOn } from "@/routines/weekdays";
import { Button } from "@/ui/button";
import { Pressable } from "@/ui/pressable";
import { tabForPath } from "@/ui/tab-paths";
import { Text, themedStyles } from "@/ui/theme";
import { useActiveWorkout } from "@/workout/active-workout";
import { StreakLine, WeekStrip, WorkoutSummaryRow } from "./components";
import {
  compactVolume,
  groupReactionsBySet,
  todayTitle,
  weekStrip,
} from "./logic";
import { useSelfRead } from "./use-self-read";

const REACTION_GROUPS_SHOWN = 3;
const RECENT_SHOWN = 3;
/** Read a few extra, since Recent skips workouts finished with no sets. */
const RECENT_READ = 10;
/** Pushed like the tab bar does from home, so back returns here. Cast like the tab bar's paths. */
const ROUTINES_HREF = "/routines" as Href;

/**
 * Home when no workout is open (docs/UI.md, "Home"; UI v1 spec, "Home"): the
 * date, the routines planned for today, this week's days and streak, totals,
 * friends' reactions to your PRs, your last three workouts, and Start pinned at the
 * bottom. With no `onStart` a workout is running, so the planned routines go
 * too, and the in-progress bar under home replaces Start.
 */
export function HomeScreen({
  onStart,
}: {
  onStart: (() => Promise<void>) | undefined;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // The tab bar under home keeps clear of the home indicator. It hides under the add-friend sheet.
  const bottom = tabForPath(usePathname()) === null ? insets.bottom : 0;
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => ({
      home: await readSelfHome(db, {
        ownerId: app.ownerId,
        nowMs,
        // Monday is at most six days back, so a week of days covers the strip.
        calendarDays: 7,
        recentWorkoutsLimit: RECENT_READ,
        incomingReactionsLimit: 20,
      }),
      routines: await readRoutines(db, { ownerId: app.ownerId }),
      // First run offers an invite only to someone with no friends yet.
      friends:
        (
          await db.get<{ n: number }>(
            "SELECT COUNT(*) AS n FROM owners WHERE self = 0",
          )
        )?.n ?? 0,
    }),
    [app.ownerId],
  );
  const { data, nowMs, refresh } = useSelfRead(read, "Couldn't load home");
  const { refresh: refreshWorkout } = useActiveWorkout();
  const actions = useRoutineActions(refresh, async () => {
    // Home's Start buttons are gone before the workout covers them.
    await refreshWorkout();
    router.push("/workout");
  });
  // One guard for every Start here: a second tap, on any of them, must not start or open another workout.
  const starting = useRef(false);
  const startOnce = (start: () => Promise<void>) => {
    if (starting.current) return;
    starting.current = true;
    void start().finally(() => {
      starting.current = false;
    });
  };
  // A plan follows the phone's own day, unlike the streak below.
  const today = useToday();
  // Server time, the same clock core used for the streak and trained days.
  const serverNow = nowMs + (data?.home.serverClockOffsetMs ?? 0);
  // The date, the week and the streak move on when the day does.
  useEffect(() => {
    const midnight = new Date(serverNow).setHours(24, 0, 0, 0);
    const t = setTimeout(refresh, midnight - serverNow);
    return () => clearTimeout(t);
  }, [serverNow, refresh]);
  const header = <Stack.Screen options={{ headerShown: false }} />;
  if (!data) return header;
  const { home } = data;
  const days = weekStrip(home.trainedDays, serverNow);
  const trainedThisWeek = days.filter((d) => d.trained).length;
  // A workout finished with nothing logged says nothing here.
  const recent = home.recentWorkouts
    .filter((w) => w.totalSets > 0)
    .slice(0, RECENT_SHOWN);
  const planned = onStart ? routinesOn(data.routines, today) : [];
  const openWorkout = (id: string) =>
    router.push({ pathname: "/history/[id]", params: { id } });

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      {header}
      <View style={styles.header}>
        <Text role="title" style={styles.flex} accessibilityRole="header">
          {todayTitle(serverNow)}
        </Text>
        <Button
          haptic="none"
          label="Friends"
          kind="plain"
          onPress={() => router.push("/friends")}
        />
      </View>
      <ScrollView contentContainerStyle={styles.scroll}>
        {planned.length > 0 && (
          <View style={styles.plan}>
            {planned.map((r) => (
              <View key={r.id} style={styles.planned}>
                <Text role="heading" style={styles.flex} numberOfLines={2}>
                  {r.name}
                </Text>
                <Button
                  haptic="none"
                  label="Start"
                  accessibilityLabel={`Start ${r.name}`}
                  busy={actions.busy?.id === r.id}
                  onPress={() => startOnce(() => actions.start(r))}
                />
              </View>
            ))}
          </View>
        )}
        <View style={styles.sectionHead}>
          <Text role="heading" style={styles.flex} accessibilityRole="header">
            This week
          </Text>
          <Text role="small">
            {trainedThisWeek === 0
              ? "Nothing logged yet"
              : `${countLabel(trainedThisWeek, "day")} trained`}
          </Text>
        </View>
        <WeekStrip days={days} />
        <StreakLine
          current={home.streak.currentStreakWeeks}
          longest={home.streak.longestStreakWeeks}
        />

        <View style={styles.stats}>
          <StatRow
            stats={[
              {
                label: "Workouts",
                value: groupDigits(home.stats.totalWorkouts),
              },
              {
                label: "Last 30 days",
                value: groupDigits(home.stats.workoutsLast30Days),
              },
              {
                label: "Total volume",
                value: compactVolume(home.stats.totalVolumeG, app.weightUnit),
              },
            ]}
          />
        </View>

        <View style={styles.actionRow}>
          <View style={styles.flex}>
            <Button
              haptic="none"
              label="Routines"
              onPress={() => router.push(ROUTINES_HREF)}
            />
          </View>
          <View style={styles.flex}>
            <Button
              haptic="none"
              label="Exercises"
              onPress={() => router.push("/exercises")}
            />
          </View>
        </View>

        {home.incomingReactions.length > 0 && (
          <>
            <Text
              role="heading"
              style={styles.section}
              accessibilityRole="header"
            >
              Reactions
            </Text>
            <Reactions
              reactions={home.incomingReactions}
              unit={app.weightUnit}
              nowMs={serverNow}
              onPress={openWorkout}
            />
          </>
        )}

        <View style={[styles.sectionHead, styles.recentHead]}>
          <Text role="heading" style={styles.flex} accessibilityRole="header">
            Recent
          </Text>
          {home.stats.totalWorkouts > 0 && (
            <View style={styles.flush}>
              <Button
                haptic="none"
                label="All workouts"
                kind="plain"
                onPress={() => router.push("/history")}
              />
            </View>
          )}
        </View>
        {recent.length === 0 ? (
          <View style={styles.firstRun}>
            <Text role="small">
              {home.stats.totalWorkouts > 0
                ? "Nothing logged in your latest workouts"
                : "Your workouts show up here"}
            </Text>
            {data.friends === 0 && (
              <Button
                label="Invite a friend"
                onPress={() => router.push("/add-friend")}
              />
            )}
          </View>
        ) : (
          recent.map((w, i) => (
            <WorkoutSummaryRow
              key={w.id}
              workout={w}
              unit={app.weightUnit}
              maxExercises={2}
              divider={i > 0}
              nowMs={serverNow}
              onPress={() => openWorkout(w.id)}
            />
          ))
        )}
      </ScrollView>
      {onStart ? (
        <View style={[styles.pinned, { paddingBottom: 16 + bottom }]}>
          <Button
            label="Start empty workout"
            kind="primary"
            onPress={() => startOnce(onStart)}
          />
        </View>
      ) : (
        // The in-progress bar sits under home instead of Start.
        <View style={{ height: bottom }} />
      )}
    </View>
  );
}

/** Friends' reactions to your PR sets, one row per set. Tapping opens that workout. */
function Reactions({
  reactions,
  unit,
  nowMs,
  onPress,
}: {
  reactions: readonly IncomingReaction[];
  unit: WeightUnit;
  nowMs: number;
  onPress: (workoutId: string) => void;
}) {
  const styles = useStyles();
  const groups = groupReactionsBySet(reactions).slice(0, REACTION_GROUPS_SHOWN);
  return groups.map(({ setId, first, names }, i) => {
    const exercise = first.exerciseName ?? "Unknown exercise";
    const value = setValueLabel(first, unit);
    const kind = first.prKinds[0];
    const who =
      names.length <= 2
        ? names.join(" and ")
        : `${names[0]} and ${names.length - 1} others`;
    const when = whenLabel(
      Date.parse(first.updatedAt ?? first.workoutStartedAt),
      nowMs,
    );
    return (
      <Pressable
        feedback="dim"
        key={setId}
        onPress={() => onPress(first.workoutId)}
        accessibilityRole="button"
        accessibilityLabel={`${who} reacted to your ${exercise} ${value}`}
        accessibilityHint="Opens the workout"
        style={[styles.reaction, i > 0 && styles.divider]}
      >
        <Text>
          <Text style={styles.bold}>{who}</Text> reacted to your {exercise}
        </Text>
        <Text role="small">
          {[
            [kind ? prKindLabel(kind) : null, value].filter(Boolean).join(" "),
            first.workoutTitle.trim() || "Workout",
            when,
          ]
            .filter(Boolean)
            .join(", ")}
        </Text>
      </Pressable>
    );
  });
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  flex: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 16,
    paddingRight: 4,
    paddingTop: 12,
    paddingBottom: 12,
  },
  scroll: { paddingHorizontal: 16, paddingBottom: 24, gap: 10 },
  sectionHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  plan: { gap: 10, marginBottom: 14 },
  planned: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 16,
    paddingRight: 10,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: c.surface,
  },
  recentHead: { alignItems: "center", marginTop: 14, marginBottom: -6 },
  section: { marginTop: 14 },
  stats: { marginTop: 14 },
  actionRow: { flexDirection: "row", gap: 8, marginTop: 6 },
  reaction: { paddingVertical: 10, gap: 2 },
  divider: { borderTopWidth: 1, borderColor: c.line },
  firstRun: { gap: 16, alignItems: "flex-start", paddingTop: 4 },
  pinned: { paddingHorizontal: 16, paddingTop: 8 },
  // Lines the text button's label up with the gutter.
  flush: { marginRight: -12 },
}));
