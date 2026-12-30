import type { SqlDatabase } from "@lite/core";
import { Stack, useRouter } from "expo-router";
import { type ReactNode, useCallback, useEffect } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLateAchievements } from "@/achievements/use-achievements";
import { useAppStore } from "@/data/app-store";
import { OnYourWorkouts } from "@/friends/on-your-workouts";
import { localDateKey } from "@/friends/stats";
import { WorkoutSummaryRow } from "@/history/components";
import { todayTitle, weekStrip } from "@/history/logic";
import { useSelfRead } from "@/history/use-self-read";
import { currentMonth, periodName } from "@/recap/logic";
import { useNowToday } from "@/routines/use-today";
import { useAppearance } from "@/ui/appearance";
import { Button } from "@/ui/button";
import { FailedRead } from "@/ui/message-page";
import { useTabBottom } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";
import { useStartButton } from "@/workout/start-button";
import { type HomeData, readHome } from "./read-home";
import { Head } from "./section-head";
import { Today } from "./today";
import { NextPlate, Week } from "./week";

const RECENT_SHOWN = 3;

/**
 * Home (docs/UI.md, "Home"): the lifts of today's routine on the bar, then this
 * week with the next achievement, what others left on your workouts, and your
 * last three workouts.
 */
export function HomeScreen({ running }: { running: boolean }) {
  const styles = useStyles();
  const router = useRouter();
  const { ownerId, weightUnit } = useAppStore();
  const { top } = useSafeAreaInsets();
  // The docked tab bar under home keeps clear of the home indicator. It hides under the add-friend sheet.
  const bottom = useTabBottom();
  // The One UI bar floats over the list, with the start button beside it.
  const floating = useAppearance().nav === "one-ui";
  // A plan follows the phone's own day, unlike the week and the streak below.
  const day = new Date(useNowToday()).toDateString();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new day, and a workout that starts or ends, mean a new read
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) => readHome(db, ownerId, nowMs),
    [ownerId, running, day],
  );
  const { data, failure, nowMs, refresh } = useSelfRead(
    read,
    "Couldn't load home",
    { failsOnPage: true },
  );
  const achievements = useLateAchievements(data);
  // Server time, the same clock core used for the streak and trained days.
  const serverNow = nowMs + (data?.home.serverClockOffsetMs ?? 0);
  // The date, the week and the streak move on when the day does.
  useEffect(() => {
    const midnight = new Date(serverNow).setHours(24, 0, 0, 0);
    const t = setTimeout(refresh, midnight - serverNow);
    return () => clearTimeout(t);
  }, [serverNow, refresh]);
  const started = (data?.home.stats.totalWorkouts ?? 0) > 0;

  return (
    <View style={[styles.screen, { paddingTop: top }]}>
      <Stack.Screen options={{ headerShown: false }} />
      {!data && failure && <FailedRead {...failure} />}
      {data && (
        <>
          <ScrollView
            contentContainerStyle={{ paddingBottom: floating ? bottom : 24 }}
          >
            <Today
              date={todayTitle(serverNow)}
              sessions={data.sessions}
              started={started}
            />
            {data.sessions.length === 0 && (
              <FirstSteps data={data} started={started} />
            )}
            {started && (
              <>
                <ThisWeek
                  data={data}
                  nowMs={serverNow}
                  plate={<NextPlate list={achievements} />}
                />
                <View style={styles.sides}>
                  <OnYourWorkouts
                    activity={data.incoming}
                    unit={weightUnit}
                    nowMs={serverNow}
                  />
                </View>
                <View style={styles.section}>
                  <Head
                    title="Recent"
                    action="All workouts"
                    onAction={() => router.push("/history")}
                  />
                  {data.recent.length === 0 && (
                    <Text role="small">
                      Nothing logged in your latest workouts
                    </Text>
                  )}
                  {data.recent.slice(0, RECENT_SHOWN).map((w, i) => (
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
                </View>
              </>
            )}
          </ScrollView>
          {floating ? null : running ? (
            // The in-progress bar sits under home instead of the start button.
            <View style={{ height: bottom }} />
          ) : (
            <PinnedStart bottom={bottom} />
          )}
        </>
      )}
    </View>
  );
}

/** The streak, the days, the way to your month and the next achievement. */
function ThisWeek({
  data,
  nowMs,
  plate,
}: {
  data: HomeData;
  nowMs: number;
  plate: ReactNode;
}) {
  const styles = useStyles();
  const router = useRouter();
  const streak = data.home.streak.currentStreakWeeks;
  const month = currentMonth(nowMs);
  return (
    <View style={styles.week}>
      <Head
        // "1 week in a row" says nothing.
        title={streak >= 2 ? `${streak} weeks in a row` : "This week"}
        action={periodName(month, nowMs)}
        hint="Shows your month"
        onAction={() =>
          router.push({
            pathname: "/recap",
            params: { year: month.year, month: month.month },
          })
        }
      />
      <Week
        days={weekStrip(data.home.trainedDays, nowMs)}
        routines={data.routines}
        workoutOn={(date) =>
          data.recent.find(
            (w) => localDateKey(Date.parse(w.startedAt)) === date,
          )?.id
        }
      />
      <View style={styles.plate}>{plate}</View>
    </View>
  );
}

/** Where to begin with nothing to train. */
function FirstSteps({ data, started }: { data: HomeData; started: boolean }) {
  const router = useRouter();
  const styles = useStyles();
  return (
    <View style={styles.steps}>
      {data.routines.length === 0 && (
        <Button
          tall
          label="Make a routine"
          haptic="none"
          onPress={() => router.push("/routines/edit")}
        />
      )}
      <View style={styles.stepRow}>
        {!started && (
          <Button
            kind="plain"
            label="Import from Hevy"
            haptic="none"
            onPress={() => router.push("/settings/import-hevy")}
          />
        )}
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

/** What the One UI bar's button does, with the Material bar. */
function PinnedStart({ bottom }: { bottom: number }) {
  const styles = useStyles();
  const start = useStartButton();
  return (
    <View style={[styles.pinned, { paddingBottom: 16 + bottom }]}>
      <Button
        label={start.label}
        accessibilityLabel={start.spoken}
        kind="primary"
        numberOfLines={2}
        haptic={start.haptic}
        busy={start.busy}
        onPress={start.onPress}
        onLongPress={start.onLongPress}
        onPressIn={start.onPressIn}
        onPressOut={start.onPressOut}
        longPressLabel={start.longPressLabel}
      />
      {start.sheet}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  sides: { paddingHorizontal: 16 },
  week: { paddingHorizontal: 16, marginTop: 16 },
  section: { paddingHorizontal: 16, marginTop: 24 },
  plate: { marginTop: 12 },
  steps: { paddingHorizontal: 16, gap: 8 },
  stepRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center" },
  pinned: { paddingHorizontal: 16, paddingTop: 8 },
}));
