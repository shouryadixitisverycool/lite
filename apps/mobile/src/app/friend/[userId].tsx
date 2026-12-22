import {
  type FriendProfile,
  type FriendWorkoutCursor,
  type FriendWorkoutSummary,
  readFriendProfile,
  readFriendWorkouts,
  resolveExerciseName,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import {
  useHiddenFriends,
  useRemoveFriend,
  useToggleReaction,
} from "@/friends/actions";
import {
  Avatar,
  Button,
  Card,
  LiveDot,
  ReactionChip,
  SectionTitle,
  StatRow,
  TagRow,
} from "@/friends/components";
import {
  durationLabel,
  elapsedLabel,
  reactionSummary,
  setValueLabel,
  trainingNowLabel,
  whenLabel,
} from "@/friends/logic";
import {
  type CalendarCell,
  calendarWeeks,
  countLabel,
  monthLabel,
  muscleTags,
  oneRmLabel,
  streakLabel,
  volumeLabel,
  volumeOrZero,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { Alert } from "@/ui/alert";
import { Text, themedStyles, useColors } from "@/ui/theme";

const PAGE = 20;
const CALENDAR_DAYS = 90;
const PRS_SHOWN = 5;
// Elapsed time on the live card counts minutes.
const CLOCK_MS = 30_000;

/**
 * A friend's private profile: live status, weekly streak, a 90-day calendar,
 * totals, best lifts and every finished workout, a page at a time. Only you
 * and your friends can see it, since it reads rows the server only sends to
 * friends.
 */
export default function FriendProfileScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const { userId } = useLocalSearchParams<{ userId: string }>();
  // Pages loaded past the first. A re-read (sync, clock) reloads the first
  // page with the profile, and these stay as long as the first page's last
  // workout still matches where they started.
  const [older, setOlder] = useState<{
    after: FriendWorkoutCursor;
    workouts: FriendWorkoutSummary[];
    next: FriendWorkoutCursor | null;
    names: Record<string, string>;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [allPrs, setAllPrs] = useState(false);

  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readFriendProfile(db, {
        friendId: userId,
        nowMs,
        limit: PAGE,
        calendarDays: CALENDAR_DAYS,
      }),
    [userId],
  );
  const { data, nowMs, refresh, refreshing, onRefresh } = useFocusedRead(read, {
    errorTitle: "Couldn't load profile",
    clockMs: CLOCK_MS,
  });
  const react = useToggleReaction(refresh);
  const removedIds = useHiddenFriends();

  const goToFriends = () => router.dismissTo("/friends");
  // Leave as soon as the server agrees. The sync that follows would turn this
  // screen into "no longer friends" before going back.
  const { remove, removing } = useRemoveFriend(goToFriends, {
    waitForSync: false,
  });

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Drop loaded pages (and discard any in-flight loadMore) whenever the first
  // page's tail cursor or target friend changes, like after a boundary delete.
  const firstCursor = data?.nextCursor ?? null;
  const cursorKey = firstCursor
    ? `${userId}:${firstCursor.startedAtMs}:${firstCursor.id}`
    : `${userId}:none`;
  const cursorKeyRef = useRef(cursorKey);
  cursorKeyRef.current = cursorKey;
  const loading = useRef(false);
  const loadTicket = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset pagination whenever cursorKey changes
  useEffect(() => {
    loadTicket.current += 1;
    loading.current = false;
    setLoadingMore(false);
    setOlder(null);
  }, [cursorKey]);

  const loadMore = (cursor: FriendWorkoutCursor) => {
    if (loading.current) return;
    const startKey = cursorKeyRef.current;
    const ticket = ++loadTicket.current;
    loading.current = true;
    setLoadingMore(true);
    void app.store
      .read((db) =>
        readFriendWorkouts(db, { friendId: userId, cursor, limit: PAGE }),
      )
      .then(
        (page) => {
          if (
            !mounted.current ||
            ticket !== loadTicket.current ||
            cursorKeyRef.current !== startKey
          )
            return;
          setOlder((o) => ({
            after: o?.after ?? cursor,
            workouts: [...(o?.workouts ?? []), ...page.workouts],
            next: page.nextCursor,
            names: { ...o?.names, ...page.customExerciseNames },
          }));
        },
        (e: unknown) => {
          if (
            !mounted.current ||
            ticket !== loadTicket.current ||
            cursorKeyRef.current !== startKey
          )
            return;
          Alert.alert("Couldn't load workouts", String(e));
        },
      )
      .finally(() => {
        if (ticket !== loadTicket.current) return;
        loading.current = false;
        if (mounted.current) setLoadingMore(false);
      });
  };

  const hidden = removedIds.has(userId);
  const name = hidden ? "Friend" : (data?.owner.displayName ?? "Friend");
  const header = <Stack.Screen options={{ title: name }} />;
  if (!hidden && data === undefined) return header;
  if (hidden || data === null || data === undefined)
    return (
      <View style={styles.screen}>
        {header}
        <Card>
          <Text style={styles.goneTitle}>You're no longer friends.</Text>
          <Text style={styles.muted}>
            To see their workouts again, one of you sends a new invite.
          </Text>
          <View style={styles.goneAction}>
            <Button
              label="Back to friends"
              kind="primary"
              onPress={goToFriends}
            />
          </View>
        </Card>
      </View>
    );

  const serverNowMs = nowMs + data.serverClockOffsetMs;
  const names = { ...data.customExerciseNames, ...older?.names };
  const nameOf = (id: string) => resolveExerciseName(id, names) ?? undefined;
  const workouts = [...data.workouts, ...(older?.workouts ?? [])];
  const next = older ? older.next : data.nextCursor;
  const openWorkout = (id: string) =>
    router.push({ pathname: "/friend-workout/[id]", params: { id } });
  const since = data.owner.friendsSince
    ? monthYear(data.owner.friendsSince)
    : "";
  const prs = allPrs
    ? data.topExercisePrs
    : data.topExercisePrs.slice(0, PRS_SHOWN);

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={c.primary}
          colors={[c.primary]}
        />
      }
    >
      {header}
      <View style={styles.hero}>
        <Avatar name={name} size={64} />
        <View style={styles.heroText}>
          <Text style={styles.heroName} numberOfLines={1}>
            {name}
          </Text>
          <Text style={styles.muted}>
            {countLabel(data.stats.totalWorkouts, "workout")}
            {since ? ` · friends since ${since}` : ""}
          </Text>
        </View>
      </View>

      <LiveCard
        profile={data}
        nowMs={serverNowMs}
        unit={app.weightUnit}
        nameOf={nameOf}
        selfId={app.ownerId}
        onOpen={openWorkout}
        onReact={(workoutId, setId) =>
          react({ targetOwnerId: data.owner.userId, workoutId, setId })
        }
      />

      <View style={styles.streakRow}>
        <View
          style={[styles.streak, styles.streakMain]}
          accessible
          accessibilityLabel={`Current streak: ${streakLabel(data.streak.currentStreakWeeks)} in a row`}
        >
          <Text style={styles.streakValue}>
            {data.streak.currentStreakWeeks}
          </Text>
          <Text style={styles.streakLabel}>
            {data.streak.currentStreakWeeks === 1 ? "week" : "weeks"} in a row
          </Text>
        </View>
        <View
          style={styles.streak}
          accessible
          accessibilityLabel={`Longest streak: ${streakLabel(data.streak.longestStreakWeeks)}`}
        >
          <Text style={styles.streakValue}>
            {data.streak.longestStreakWeeks}
          </Text>
          <Text style={styles.streakLabel}>best streak</Text>
        </View>
        <View
          style={styles.streak}
          accessible
          accessibilityLabel={`${countLabel(data.stats.workoutsLast30Days, "workout")} in the last 30 days`}
        >
          <Text style={styles.streakValue}>
            {data.stats.workoutsLast30Days}
          </Text>
          <Text style={styles.streakLabel}>last 30 days</Text>
        </View>
      </View>

      <SectionTitle title={`Last ${data.calendarDays} days`} />
      <Card>
        <ConsistencyCalendar
          weeks={calendarWeeks(
            data.trainedDays,
            data.calendarDays,
            serverNowMs,
          )}
          trainedCount={data.trainedDays.length}
          days={data.calendarDays}
        />
      </Card>

      <SectionTitle title="All time" />
      <Card>
        <StatRow
          stats={[
            { label: "Workouts", value: String(data.stats.totalWorkouts) },
            {
              label: "Volume",
              value: volumeOrZero(data.stats.totalVolumeG, app.weightUnit),
            },
            { label: "Sets", value: String(data.stats.totalCompletedSets) },
          ]}
        />
      </Card>
      <Button
        label={`Compare with ${name}`}
        kind="primary"
        onPress={() =>
          router.push({
            pathname: "/compare/[userId]",
            params: { userId: data.owner.userId },
          })
        }
      />

      {data.topExercisePrs.length > 0 && (
        <>
          <SectionTitle title="Best lifts" />
          <Card>
            {prs.map((pr, i) => (
              <View
                key={pr.exerciseId}
                style={[styles.prRow, i > 0 && styles.divider]}
                accessible
                accessibilityLabel={`${pr.exerciseName ?? "Unknown exercise"}, ${setValueLabel({ ...pr, durationS: null, distanceM: null }, app.weightUnit)}, ${oneRmLabel(pr.estimated1RmG, app.weightUnit)}`}
              >
                <Text style={styles.prRank}>{i + 1}</Text>
                <View style={styles.prBody}>
                  <Text style={styles.prName} numberOfLines={1}>
                    {pr.exerciseName ?? "Unknown exercise"}
                  </Text>
                  <Text style={styles.muted}>
                    {whenLabel(Date.parse(pr.achievedAt), serverNowMs)}
                  </Text>
                </View>
                <View style={styles.prNumbers}>
                  <Text style={styles.prValue}>
                    {setValueLabel(
                      { ...pr, durationS: null, distanceM: null },
                      app.weightUnit,
                    )}
                  </Text>
                  <Text style={styles.muted}>
                    {oneRmLabel(pr.estimated1RmG, app.weightUnit)}
                  </Text>
                </View>
              </View>
            ))}
            {data.topExercisePrs.length > PRS_SHOWN && (
              <Button
                kind="plain"
                label={
                  allPrs
                    ? "Show fewer"
                    : `Show all ${data.topExercisePrs.length}`
                }
                onPress={() => setAllPrs((a) => !a)}
              />
            )}
          </Card>
        </>
      )}

      <SectionTitle title="Workouts" />
      {workouts.length === 0 ? (
        <Card>
          <Text style={styles.muted}>No finished workouts yet.</Text>
        </Card>
      ) : (
        workouts.map((w) => (
          <WorkoutRow
            key={w.workout.id}
            summary={w}
            nowMs={serverNowMs}
            unit={app.weightUnit}
            nameOf={nameOf}
            onPress={openWorkout}
          />
        ))
      )}
      {next && (
        <Button
          label="Show older workouts"
          busy={loadingMore}
          onPress={() => loadMore(next)}
        />
      )}

      <View style={styles.footer}>
        <Button
          label="Remove friend"
          kind="danger"
          busy={removing.has(data.owner.userId)}
          onPress={() => remove(data.owner)}
        />
      </View>
    </ScrollView>
  );
}

/** "Mar 2026" from a timestamp. Empty when it didn't parse. */
function monthYear(ts: string): string {
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) return "";
  const d = new Date(ms);
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  return `${monthLabel(key)} ${d.getFullYear()}`;
}

function LiveCard({
  profile,
  nowMs,
  unit,
  nameOf,
  selfId,
  onOpen,
  onReact,
}: {
  profile: FriendProfile;
  nowMs: number;
  unit: WeightUnit;
  nameOf: (id: string) => string | undefined;
  selfId: string;
  onOpen: (workoutId: string) => void;
  onReact: (workoutId: string, setId: string) => void;
}) {
  const styles = useStyles();
  const { activity } = profile;
  if (activity.kind !== "training_now") return null;
  const status = trainingNowLabel(activity, nameOf);
  const elapsed = elapsedLabel(Date.parse(activity.workout.startedAt), nowMs);
  const title = profile.liveWorkoutTitle?.trim() || null;
  return (
    <View style={styles.live}>
      <Pressable
        onPress={() => onOpen(activity.workout.id)}
        accessibilityRole="button"
        accessibilityLabel={`Training now${title ? `, ${title}` : ""}. ${status}`}
        accessibilityHint="Follow along live"
        style={({ pressed }) => [styles.liveBody, pressed && styles.pressed]}
      >
        <View style={styles.liveHead}>
          <LiveDot />
          <Text style={styles.liveTitle}>Training now</Text>
          {elapsed && elapsed !== status && (
            <Text style={styles.muted}>{elapsed}</Text>
          )}
        </View>
        {title && <Text style={styles.liveWorkout}>{title}</Text>}
        <Text>{status}</Text>
      </Pressable>
      {profile.livePrSets.map(({ set, exerciseId, reactions }) => {
        const exercise = exerciseId
          ? (nameOf(exerciseId) ?? "Unknown exercise")
          : null;
        const value = setValueLabel(set, unit);
        const label = [exercise, value].filter(Boolean).join(" ");
        return (
          <View key={set.id} style={styles.livePr}>
            <View style={styles.livePrPill}>
              <Text style={styles.livePrTag}>PR</Text>
              {exercise && (
                <Text style={styles.livePrText} numberOfLines={1}>
                  {exercise}
                </Text>
              )}
              {value ? <Text style={styles.livePrValue}>{value}</Text> : null}
            </View>
            <ReactionChip
              label={`${profile.owner.displayName}'s ${label} PR`}
              summary={reactionSummary(reactions, selfId, profile.ownerNames)}
              onPress={() => onReact(activity.workout.id, set.id)}
            />
          </View>
        );
      })}
    </View>
  );
}

const WEEKDAYS = ["M", "", "W", "", "F", "", "S"];

/** Week columns, Monday at the top, with a month label over each month's first week. */
function ConsistencyCalendar({
  weeks,
  trainedCount,
  days,
}: {
  weeks: CalendarCell[][];
  trainedCount: number;
  days: number;
}) {
  const styles = useStyles();
  let lastMonth = "";
  return (
    <View
      accessible
      accessibilityLabel={`Trained on ${countLabel(trainedCount, "day")} of the last ${days}`}
    >
      <View style={styles.calendar}>
        <View style={styles.calColumn}>
          <Text style={styles.calMonth}> </Text>
          {WEEKDAYS.map((d, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: weekdays are positional
            <Text key={i} style={styles.calWeekday}>
              {d}
            </Text>
          ))}
        </View>
        {weeks.map((week) => {
          const first = week.find((d) => d.inRange) ?? week[0];
          const month = first ? first.date.slice(0, 7) : "";
          const showMonth = month !== lastMonth;
          lastMonth = month;
          return (
            <View
              key={week[0]?.date}
              style={[styles.calColumn, styles.calWeek]}
            >
              <Text style={styles.calMonth} numberOfLines={1}>
                {showMonth && first ? monthLabel(first.date) : " "}
              </Text>
              {week.map((d) => (
                <View
                  key={d.date}
                  style={[
                    styles.calDay,
                    !d.inRange && styles.calOut,
                    d.trained && styles.calOn,
                    d.isToday && styles.calToday,
                  ]}
                />
              ))}
            </View>
          );
        })}
      </View>
      <Text style={styles.calSummary}>
        {countLabel(trainedCount, "training day")} in the last {days} days
      </Text>
    </View>
  );
}

function WorkoutRow({
  summary,
  nowMs,
  unit,
  nameOf,
  onPress,
}: {
  summary: FriendWorkoutSummary;
  nowMs: number;
  unit: WeightUnit;
  nameOf: (id: string) => string | undefined;
  onPress: (id: string) => void;
}) {
  const styles = useStyles();
  const title = summary.workout.title.trim() || "Workout";
  const when = whenLabel(Date.parse(summary.workout.startedAt), nowMs);
  const totals = [
    durationLabel(summary.durationMs),
    volumeLabel(summary.totalVolumeG, unit),
    countLabel(summary.completedSetCount, "set"),
  ]
    .filter(Boolean)
    .join(" · ");
  const top = summary.exercises
    .slice(0, 3)
    .map((e) => nameOf(e.exerciseId) ?? "Unknown exercise");
  const more = summary.exercises.length - top.length;
  return (
    <Card
      onPress={() => onPress(summary.workout.id)}
      accessibilityLabel={`${title}, ${when ?? ""}, ${totals}`}
      accessibilityHint="Shows every set"
    >
      <View style={styles.rowHead}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        {when ? <Text style={styles.muted}>{when}</Text> : null}
      </View>
      <Text style={styles.rowTotals}>{totals}</Text>
      <TagRow labels={muscleTags(summary.primaryMuscles)} />
      {top.length > 0 && (
        <Text style={styles.muted} numberOfLines={2}>
          {top.join(", ")}
          {more > 0 ? ` and ${more} more` : ""}
        </Text>
      )}
      {summary.prSets.length > 0 && (
        <Text style={styles.prCount}>
          {countLabel(summary.prSets.length, "PR")}
        </Text>
      )}
    </Card>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 12, paddingBottom: 32 },
  muted: { color: c.muted, fontSize: 14 },
  pressed: { opacity: 0.7 },
  goneTitle: { fontSize: 18, fontWeight: "600" },
  goneAction: { marginTop: 8, alignItems: "flex-start" },
  hero: { flexDirection: "row", alignItems: "center", gap: 16, padding: 4 },
  heroText: { flex: 1, gap: 2 },
  heroName: { fontSize: 26, fontWeight: "700" },
  live: {
    borderRadius: 16,
    padding: 16,
    gap: 10,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.success,
  },
  liveBody: { gap: 6 },
  liveHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  liveTitle: { flex: 1, fontSize: 17, fontWeight: "700", color: c.success },
  liveWorkout: { fontSize: 16, fontWeight: "600" },
  livePr: { flexDirection: "row", alignItems: "center", gap: 8 },
  livePrPill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 32,
    borderRadius: 10,
    paddingHorizontal: 10,
    backgroundColor: c.pr,
  },
  livePrTag: { fontSize: 12, fontWeight: "800" },
  livePrText: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  livePrValue: {
    fontSize: 14,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  streakRow: { flexDirection: "row", gap: 8 },
  streak: {
    flex: 1,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 8,
    alignItems: "center",
    backgroundColor: c.surface,
    gap: 2,
  },
  streakMain: { backgroundColor: c.secondary },
  streakValue: {
    fontSize: 28,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  streakLabel: { fontSize: 12, color: c.muted, textAlign: "center" },
  calendar: { flexDirection: "row", gap: 3, justifyContent: "center" },
  calColumn: { gap: 3, alignItems: "center" },
  calWeek: { flex: 1, maxWidth: 22 },
  calWeekday: {
    height: 16,
    fontSize: 10,
    lineHeight: 16,
    color: c.muted,
    width: 14,
  },
  calMonth: { height: 14, fontSize: 10, color: c.muted, lineHeight: 14 },
  calDay: {
    width: "100%",
    aspectRatio: 1,
    maxHeight: 16,
    maxWidth: 16,
    minWidth: 10,
    borderRadius: 4,
    backgroundColor: c.secondary,
  },
  calOut: { backgroundColor: "transparent" },
  calOn: { backgroundColor: c.success },
  calToday: { borderWidth: 1.5, borderColor: c.primary },
  calSummary: {
    fontSize: 13,
    color: c.muted,
    marginTop: 10,
    textAlign: "center",
  },
  prRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 6,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.secondary, paddingTop: 10 },
  prRank: {
    width: 22,
    fontSize: 15,
    fontWeight: "700",
    color: c.muted,
    textAlign: "center",
  },
  prBody: { flex: 1, gap: 2 },
  prName: { fontSize: 15, fontWeight: "600" },
  prNumbers: { alignItems: "flex-end", gap: 2 },
  prValue: { fontSize: 15, fontWeight: "700", fontVariant: ["tabular-nums"] },
  prCount: { fontSize: 13, fontWeight: "700", color: c.primary },
  rowHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  rowTitle: { flex: 1, fontSize: 17, fontWeight: "700" },
  rowTotals: { fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  footer: { alignItems: "center", marginTop: 12 },
}));
