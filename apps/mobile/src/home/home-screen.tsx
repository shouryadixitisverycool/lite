import type { SqlDatabase } from "@lite/core";
import { Stack, useRouter } from "expo-router";
import { useCallback, useEffect } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLateAchievements } from "@/achievements/use-achievements";
import { useAppStore } from "@/data/app-store";
import { WorkoutSummaryRow } from "@/history/components";
import { weekStrip } from "@/history/logic";
import { useSelfRead } from "@/history/use-self-read";
import { Bell } from "@/inbox/bell";
import { currentMonth, periodName } from "@/recap/logic";
import { useNowToday } from "@/routines/use-today";
import { useConnectionStatus, useLogSafe } from "@/sync/connection-sheet";
import { ConnectionStatus, FitStatus } from "@/sync/connection-status";
import { useAppearance } from "@/ui/appearance";
import { Button } from "@/ui/button";
import { FailedRead } from "@/ui/message-page";
import { useTabBottom } from "@/ui/tab-room";
import { themedStyles } from "@/ui/theme";
import { useStartButton } from "@/workout/start-button";
import { NextPlate } from "./next-plate";
import { type HomeData, readHome } from "./read-home";
import { Head } from "./section-head";
import { ThisWeek } from "./this-week";
import { Today } from "./today";
import { homeWeek } from "./week";
import { WeekStrip } from "./week-strip";

/** Enough to say what came before, since "All workouts" has the rest. */
const EARLIER_SHOWN = 2;

/**
 * Home (docs/UI.md, "Home"): the week on one line, the lifts of today's routine
 * on the bar, this week as a list, the next achievement and the last two from
 * before this week. The bell opens what others left for you.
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
  const streak = data?.home.streak.currentStreakWeeks ?? 0;
  const month = currentMonth(serverNow);
  const days = weekStrip(data?.home.trainedDays ?? [], serverNow);
  const week = data && homeWeek(data, days);
  const { said, open, sheet } = useConnectionStatus(useLogSafe());

  return (
    <View style={[styles.screen, { paddingTop: top }]}>
      {sheet}
      <Stack.Screen options={{ headerShown: false }} />
      {!data && failure && <FailedRead {...failure} />}
      {data && week && (
        <>
          <ScrollView
            contentContainerStyle={{ paddingBottom: floating ? bottom : 24 }}
          >
            <View style={styles.top}>
              <Head
                // "1 week in a row" says nothing. The strip has the day's number.
                title={
                  streak >= 2
                    ? `${streak} weeks in a row`
                    : days.find((d) => d.isToday)?.name
                }
                action={started ? periodName(month, serverNow) : undefined}
                hint="Shows your month"
                onAction={() =>
                  router.push({
                    pathname: "/recap",
                    params: { year: month.year, month: month.month },
                  })
                }
              >
                {said?.words && (
                  <FitStatus
                    text={said.text}
                    tries={[
                      { words: said.text.short, role: "heading" },
                      { words: said.text.short, role: "small" },
                    ]}
                    onPress={open}
                  />
                )}
              </Head>
              {said && !said.words && (
                <View style={styles.connection}>
                  <ConnectionStatus
                    text={said.text}
                    words={null}
                    role="heading"
                    onPress={open}
                  />
                </View>
              )}
              <Bell count={data.unread} />
            </View>
            <WeekStrip days={days} rows={week.rows} />
            <Today sessions={data.sessions} started={started} />
            {data.sessions.length === 0 && (
              <FirstSteps data={data} started={started} />
            )}
            {started && (
              <>
                <ThisWeek {...week} />
                <View style={styles.plate}>
                  <NextPlate list={achievements} />
                </View>
                <View style={styles.section}>
                  <Head
                    title={week.earlier.length > 0 ? "Earlier" : undefined}
                    action="All workouts"
                    onAction={() => router.push("/history")}
                  />
                  {week.earlier.slice(0, EARLIER_SHOWN).map((w, i) => (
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
  // The bell's picture ends at the edge, not its touch target.
  top: { flexDirection: "row", paddingLeft: 16, paddingRight: 4, gap: 8 },
  connection: {
    // Level with the bell where the head has two lines.
    alignSelf: "flex-start",
    minHeight: 48,
    justifyContent: "center",
    paddingLeft: 4,
  },
  section: { paddingHorizontal: 16, marginTop: 24 },
  plate: { paddingHorizontal: 16, marginTop: 16 },
  steps: { paddingHorizontal: 16, gap: 8 },
  stepRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center" },
  pinned: { paddingHorizontal: 16, paddingTop: 8 },
}));
