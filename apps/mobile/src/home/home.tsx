import { Link, Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Button } from "@/ui/button";
import { Text, themedStyles } from "@/ui/theme";
import { HistoryItem } from "@/workout/history-item";
import { type HistoryRow, readHistory } from "@/workout/read-history";
import { dateLabel, weekStart } from "@/workout/summary-logic";
import { perWeek, shortDate, weekDays, weekStreak } from "./week";

const LETTERS = "MTWTFSS".split("");
const DAY_NAMES =
  "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" ");
/** The tallest bar's height. Scaled to the busiest of the eight weeks, but at least 4 workouts, so one workout isn't a full bar. */
const BAR_MAX = 64;

/** Home with no workout running (spec, "Home"). */
export function Home({ onStart }: { onStart: () => void }) {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<{
    rows: HistoryRow[];
    friends: number;
  } | null>(null);
  const refresh = useCallback(
    () =>
      app.store
        .read(async (db) => ({
          rows: await readHistory(db, app.ownerId),
          friends:
            (
              await db.get<{ n: number }>(
                "SELECT COUNT(*) AS n FROM owners WHERE self = 0",
              )
            )?.n ?? 0,
        }))
        .then(setData),
    [app],
  );
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  // A workout finished on another device shows without leaving home.
  useEffect(
    () =>
      app.sync.engine.subscribe((e) => {
        if (e.type === "cycle_succeeded" && cycleChangedRows(e)) void refresh();
      }),
    [app, refresh],
  );
  if (!data) return null;

  const nowMs = Date.now();
  const { rows } = data;
  const firstRun = rows.length === 0;
  const days = weekDays(rows, nowMs);
  const today = (new Date(nowMs).getDay() + 6) % 7;
  const thisWeek = rows.filter(
    (r) => weekStart(r.startedAtMs) === weekStart(nowMs),
  );
  const weekSets = thisWeek.reduce((a, r) => a + r.sets, 0);
  const streak = weekStreak(rows, nowMs);
  const weeks = perWeek(rows, nowMs);
  const scale = BAR_MAX / Math.max(4, ...weeks.map((w) => w.count));

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <Text role="title" style={styles.grow}>
          {dateLabel(nowMs)}
        </Text>
        <Button
          label="Friends"
          kind="plain"
          onPress={() => router.push("/friends")}
        />
      </View>
      <ScrollView style={styles.grow}>
        <View style={[styles.section, styles.first]}>
          <Text role="heading" style={styles.grow}>
            This week
          </Text>
          {thisWeek.length > 0 && (
            <Text role="small">
              {thisWeek.length} {thisWeek.length === 1 ? "workout" : "workouts"}
              , {weekSets} {weekSets === 1 ? "set" : "sets"}
            </Text>
          )}
        </View>
        <View style={styles.week}>
          {LETTERS.map((l, i) => (
            <Text
              // biome-ignore lint/suspicious/noArrayIndexKey: the seven days never reorder
              key={i}
              role="minimum"
              style={[styles.letter, i === today && styles.today]}
            >
              {l}
            </Text>
          ))}
        </View>
        <View style={[styles.week, styles.strip]}>
          {days.map((sets, i) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: the seven days never reorder
              key={i}
              accessible
              accessibilityLabel={`${DAY_NAMES[i]}, ${sets === null ? "rest" : `${sets} ${sets === 1 ? "set" : "sets"}`}`}
              style={[
                styles.day,
                sets !== null && styles.trained,
                firstRun && i === today && styles.now,
              ]}
            >
              {sets !== null && <Text style={styles.dayText}>{sets}</Text>}
            </View>
          ))}
        </View>
        {streak >= 2 && (
          <Text role="small" style={styles.streak}>
            {streak} weeks in a row
          </Text>
        )}

        {firstRun ? (
          <View style={styles.firstRun}>
            <Text role="small">Your workouts show up here</Text>
            {data.friends === 0 && (
              <Button
                label="Invite a friend"
                onPress={() => router.push("/add-friend")}
              />
            )}
          </View>
        ) : (
          <>
            <View style={[styles.section, styles.spaced]}>
              <Text role="heading">Workouts per week</Text>
            </View>
            <View style={styles.bars}>
              {weeks.map((w, i) => {
                const cur = i === weeks.length - 1;
                return (
                  <View
                    key={w.startMs}
                    style={styles.bar}
                    accessible
                    accessibilityLabel={`${cur ? "This week" : `Week of ${shortDate(w.startMs)}`}, ${w.count} ${w.count === 1 ? "workout" : "workouts"}`}
                  >
                    <Text
                      role="small"
                      style={[styles.count, cur && styles.curCount]}
                    >
                      {w.count}
                    </Text>
                    <View
                      style={[
                        styles.barFill,
                        cur && styles.curFill,
                        { height: w.count * scale },
                      ]}
                    />
                  </View>
                );
              })}
            </View>
            <View style={styles.barLabels}>
              <Text role="small" style={styles.grow}>
                {shortDate(weeks[0]?.startMs ?? nowMs)}
              </Text>
              <Text role="small">This week</Text>
            </View>
            <View style={[styles.section, styles.spaced, styles.center]}>
              <Text role="heading" style={styles.grow}>
                Recent
              </Text>
              <Button
                label="All workouts"
                kind="plain"
                onPress={() => router.push("/history")}
              />
            </View>
            {rows.slice(0, 3).map((r, i) => (
              <HistoryItem
                key={r.id}
                item={r}
                unit={app.weightUnit}
                divider={i > 0}
              />
            ))}
          </>
        )}
        {/* The library and custom exercises, outside a workout. */}
        <View style={styles.exercises}>
          <Button
            label="Exercises"
            kind="plain"
            onPress={() => router.push("/exercises")}
          />
        </View>
        {__DEV__ && (
          <Link href="/dev/stepper" style={styles.dev}>
            <Text role="small">Try the NumberStepper (dev)</Text>
          </Link>
        )}
      </ScrollView>
      <View style={[styles.pinned, { paddingBottom: 16 + insets.bottom }]}>
        <Button label="Start workout" kind="primary" onPress={onStart} />
      </View>
    </View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  screen: { flex: 1, backgroundColor: c.background },
  grow: { flex: 1, minWidth: 0 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
  },
  section: {
    flexDirection: "row",
    alignItems: "baseline",
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 8,
  },
  first: { paddingTop: 4 },
  spaced: { paddingTop: 28 },
  center: { alignItems: "center", paddingBottom: 0 },
  week: { flexDirection: "row", gap: 6, paddingHorizontal: 16 },
  strip: { marginTop: 6 },
  letter: { flex: 1, textAlign: "center" },
  today: { color: c.text, fontWeight: "600" },
  day: {
    flex: 1,
    height: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  trained: { backgroundColor: c.text },
  now: { borderWidth: 2, borderColor: c.text },
  dayText: { color: c.background, fontWeight: "600" },
  streak: { paddingHorizontal: 16, marginTop: 10 },
  firstRun: { padding: 16, paddingTop: 28, gap: 16, alignItems: "flex-start" },
  bars: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    height: BAR_MAX + 26,
    paddingHorizontal: 16,
  },
  bar: { flex: 1, alignItems: "stretch" },
  count: { textAlign: "center" },
  curCount: { color: c.text, fontWeight: "600" },
  barFill: {
    marginTop: 4,
    // Light's `secondary` is too close to the ground for a bar (spec, "Home").
    backgroundColor: dark ? c.secondary : "#CDCDCD",
  },
  curFill: { backgroundColor: c.text },
  barLabels: { flexDirection: "row", paddingHorizontal: 16, marginTop: 6 },
  exercises: { paddingHorizontal: 4, paddingTop: 16, alignItems: "flex-start" },
  dev: { padding: 16 },
  pinned: { paddingHorizontal: 16, paddingTop: 8 },
}));
