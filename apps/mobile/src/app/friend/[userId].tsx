import {
  type FriendWorkoutCursor,
  type FriendWorkoutSummary,
  readFriendProfile,
  readFriendWorkouts,
  resolveExerciseName,
  type SqlDatabase,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import {
  useHiddenFriends,
  useRemoveFriend,
  useToggleReaction,
} from "@/friends/actions";
import { LiveDot } from "@/friends/components";
import {
  elapsedLabel,
  reactionSummary,
  setValueLabel,
  trainingNowLabel,
  whenLabel,
} from "@/friends/logic";
import { Record as PrRecord } from "@/friends/record";
import {
  type CalendarCell,
  calendarWeeks,
  countLabel,
  groupDigits,
  monthLabel,
  oneRmLabel,
  streakLabel,
  volumeLabel,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { compactVolume } from "@/history/logic";
import { IconButton, Pad, Screen } from "@/iron/kit";
import { bare } from "@/iron/load";
import { Missing, Reading } from "@/iron/missing";
import { Num, WorkoutRow } from "@/iron/parts";
import { BarSide, type PegSet } from "@/iron/pegs";
import { readPegs } from "@/iron/read-pegs";
import { useStage } from "@/iron/use-stage";
import { notify } from "@/settings/confirm";
import { Text, themedStyles, useColors } from "@/ui/theme";

const PAGE = 20;
const CALENDAR_DAYS = 90;
const PRS_SHOWN = 4;
// Elapsed time on the live row counts minutes.
const CLOCK_MS = 30_000;

/**
 * A friend's private profile: live status, weekly streak, a 90-day calendar,
 * totals, best lifts and every finished workout, a page at a time. Only you
 * and your friends can see it, since it reads rows the server only sends to
 * friends.
 */
export default function FriendProfileScreen() {
  const styles = useStyles();
  useStage();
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
    pegs: Record<string, PegSet[][]>;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [allPrs, setAllPrs] = useState(false);

  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => {
      const profile = await readFriendProfile(db, {
        friendId: userId,
        nowMs,
        limit: PAGE,
        calendarDays: CALENDAR_DAYS,
      });
      return (
        profile && {
          ...profile,
          pegs: await readPegs(db, [
            ...profile.workouts.map((w) => w.workout.id),
            ...(profile.activity.kind === "training_now"
              ? [profile.activity.workout.id]
              : []),
          ]),
        }
      );
    },
    [userId],
  );
  const { data, error, nowMs, refresh, refreshing, onRefresh } = useFocusedRead(
    read,
    {
      errorTitle: "Couldn't load profile",
      clockMs: CLOCK_MS,
    },
  );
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
      .read(async (db) => {
        const page = await readFriendWorkouts(db, {
          friendId: userId,
          cursor,
          limit: PAGE,
        });
        return {
          ...page,
          pegs: await readPegs(
            db,
            page.workouts.map((w) => w.workout.id),
          ),
        };
      })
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
            pegs: { ...o?.pegs, ...page.pegs },
          }));
        },
        (e: unknown) => {
          if (
            !mounted.current ||
            ticket !== loadTicket.current ||
            cursorKeyRef.current !== startKey
          )
            return;
          notify("Couldn't load workouts", String(e));
        },
      )
      .finally(() => {
        if (ticket !== loadTicket.current) return;
        loading.current = false;
        if (mounted.current) setLoadingMore(false);
      });
  };

  const hidden = removedIds.has(userId);
  if (!hidden && data === undefined)
    return (
      <Screen onBack="auto">
        <Reading what="profile" error={error} onRetry={() => void refresh()} />
      </Screen>
    );
  if (hidden || data === null || data === undefined)
    return (
      <Screen onBack="auto">
        <Missing
          bare="tag"
          title="You're no longer friends"
          action="Friends"
          onAction={goToFriends}
        />
      </Screen>
    );

  const name = data.owner.displayName;
  const unit = app.weightUnit;
  const serverNowMs = nowMs + data.serverClockOffsetMs;
  const names = { ...data.customExerciseNames, ...older?.names };
  const pegs = { ...data.pegs, ...older?.pegs };
  const nameOf = (id: string) => resolveExerciseName(id, names) ?? undefined;
  const workouts = [...data.workouts, ...(older?.workouts ?? [])];
  const next = older ? older.next : data.nextCursor;
  const openWorkout = (id: string) =>
    router.push({ pathname: "/friend-workout/[id]", params: { id } });
  const prs = allPrs
    ? data.topExercisePrs
    : data.topExercisePrs.slice(0, PRS_SHOWN);
  const live = data.activity.kind === "training_now" ? data.activity : null;
  const lastSet = live ? pegs[live.workout.id]?.at(-1)?.at(-1) : undefined;

  return (
    <Screen
      title={name}
      onBack="auto"
      right={
        <>
          <IconButton
            glyph="scale"
            label={`Compare with ${name}`}
            onPress={() =>
              router.push({ pathname: "/compare/[userId]", params: { userId } })
            }
          />
          <IconButton
            glyph="trash"
            tone="muted"
            label="Remove friend"
            disabled={removing.has(userId)}
            onPress={() => remove(data.owner)}
          />
        </>
      }
      scroll={{
        refreshControl: (
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={c.text}
            colors={[c.text]}
          />
        ),
      }}
    >
      {live && (
        <Pressable
          onPress={() => openWorkout(live.workout.id)}
          accessibilityRole="button"
          accessibilityLabel={`Training now. ${trainingNowLabel(live, nameOf)}`}
          accessibilityHint="Follow along live"
          style={styles.live}
        >
          <BarSide
            grams={lastSet?.weightG ?? 0}
            unit={unit}
            height={92}
            width={176}
          />
          <View style={styles.flex}>
            {lastSet?.weightG ? (
              <Text style={styles.load}>
                {bare(lastSet.weightG, unit)}×{lastSet.reps ?? 0}
              </Text>
            ) : null}
            <View style={styles.row}>
              <LiveDot />
              <Text style={styles.muted}>
                {elapsedLabel(Date.parse(live.workout.startedAt), serverNowMs)}
              </Text>
            </View>
          </View>
        </Pressable>
      )}
      {live &&
        data.livePrSets.map((pr) => (
          <PrRecord
            key={pr.set.id}
            pr={pr}
            owner={name}
            unit={unit}
            nameOf={nameOf}
            summary={reactionSummary(
              pr.reactions,
              app.ownerId,
              data.ownerNames,
            )}
            onPress={() =>
              react({
                targetOwnerId: userId,
                workoutId: live.workout.id,
                setId: pr.set.id,
              })
            }
          />
        ))}

      <View style={styles.nums}>
        <View
          accessible
          accessibilityLabel={`Current streak: ${streakLabel(data.streak.currentStreakWeeks)}. Longest: ${streakLabel(data.streak.longestStreakWeeks)}`}
        >
          <Text style={styles.streak}>{data.streak.currentStreakWeeks}</Text>
          <Text style={styles.muted}>
            {data.streak.currentStreakWeeks === 1 ? "week" : "weeks"} /{" "}
            {data.streak.longestStreakWeeks}
          </Text>
        </View>
        <View style={styles.totals}>
          <Num
            size={30}
            value={compactVolume(data.stats.totalVolumeG, unit)}
            label="lifted"
          />
          <View style={styles.row}>
            <Num
              size={30}
              value={groupDigits(data.stats.totalWorkouts)}
              label="workouts"
            />
            <Num
              size={30}
              value={groupDigits(data.stats.totalCompletedSets)}
              label="sets"
            />
            <Num
              size={30}
              value={groupDigits(data.stats.workoutsLast30Days)}
              label="30 days"
            />
          </View>
        </View>
      </View>

      <Calendar
        weeks={calendarWeeks(data.trainedDays, data.calendarDays, serverNowMs)}
        label={`Trained on ${countLabel(data.trainedDays.length, "day")} of the last ${data.calendarDays}`}
      />

      {prs.map((pr) => {
        const exercise = pr.exerciseName ?? "Unknown exercise";
        const value = setValueLabel(
          { ...pr, durationS: null, distanceM: null },
          unit,
        );
        return (
          <View
            key={pr.exerciseId}
            style={styles.best}
            accessible
            accessibilityLabel={`${exercise}, ${value}, ${oneRmLabel(pr.estimated1RmG, unit)}`}
          >
            <BarSide grams={pr.weightG} unit={unit} height={56} width={128} />
            <View style={styles.flex}>
              <Text style={styles.bestName} numberOfLines={1}>
                {exercise}
              </Text>
              <Text style={styles.muted}>
                {whenLabel(Date.parse(pr.achievedAt), serverNowMs)}
              </Text>
            </View>
            <Text style={styles.bestValue}>
              {bare(pr.weightG, unit)}×{pr.reps}
            </Text>
          </View>
        );
      })}
      {data.topExercisePrs.length > PRS_SHOWN && (
        <Pad
          kind="bare"
          glyph={allPrs ? "up" : "down"}
          accessibilityLabel={
            allPrs ? "Show fewer" : `Show all ${data.topExercisePrs.length}`
          }
          onPress={() => setAllPrs((a) => !a)}
        />
      )}

      {workouts.map((w) => {
        const title = w.workout.title.trim() || "Workout";
        const when = whenLabel(Date.parse(w.workout.startedAt), serverNowMs);
        return (
          <WorkoutRow
            key={w.workout.id}
            pegs={pegs[w.workout.id] ?? []}
            title={title}
            when={when}
            value={
              w.totalVolumeG > 0 ? compactVolume(w.totalVolumeG, unit) : null
            }
            prCount={w.prSets.length}
            unit={unit}
            onPress={() => openWorkout(w.workout.id)}
            accessibilityLabel={[
              title,
              when,
              countLabel(w.completedSetCount, "set"),
              volumeLabel(w.totalVolumeG, unit),
              w.prSets.length > 0 && countLabel(w.prSets.length, "PR"),
            ]
              .filter(Boolean)
              .join(", ")}
          />
        );
      })}
      {next && (
        <Pad
          glyph="down"
          accessibilityLabel="Show older workouts"
          busy={loadingMore}
          onPress={() => loadMore(next)}
        />
      )}
    </Screen>
  );
}

/** Ninety days as holes in a pegboard. The filled ones were trained. */
function Calendar({
  weeks,
  label,
}: {
  weeks: CalendarCell[][];
  label: string;
}) {
  const styles = useStyles();
  let last = "";
  return (
    <View style={styles.calendar} accessible accessibilityLabel={label}>
      {weeks.map((week) => {
        const first = week.find((d) => d.inRange) ?? week[0];
        const month = first?.date.slice(0, 7) ?? "";
        const show = month !== last;
        last = month;
        return (
          <View key={week[0]?.date} style={styles.week}>
            <Text style={styles.month} numberOfLines={1}>
              {show && first ? monthLabel(first.date) : " "}
            </Text>
            {week.map((d) => (
              <View
                key={d.date}
                style={[
                  styles.day,
                  !d.inRange && styles.dayOut,
                  d.trained && styles.dayOn,
                  d.isToday && styles.today,
                ]}
              />
            ))}
          </View>
        );
      })}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 18 },
  muted: { fontSize: 18, color: c.muted },
  live: { flexDirection: "row", alignItems: "center", gap: 18 },
  load: { fontSize: 40, lineHeight: 42, fontWeight: "800" },
  nums: { flexDirection: "row", alignItems: "center", gap: 24 },
  streak: { fontSize: 104, lineHeight: 100, fontWeight: "800" },
  totals: { flex: 1, gap: 6 },
  calendar: { flexDirection: "row", gap: 4 },
  week: { flex: 1, gap: 4, alignItems: "center" },
  month: { fontSize: 14, height: 18, color: c.muted, width: 32 },
  day: {
    width: "78%",
    aspectRatio: 1,
    borderRadius: 99,
    backgroundColor: c.well,
  },
  dayOut: { backgroundColor: "transparent" },
  dayOn: { backgroundColor: c.text },
  today: { borderWidth: 2, borderColor: c.text },
  best: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 60 },
  bestName: { fontSize: 20, lineHeight: 23 },
  bestValue: { fontSize: 28, fontWeight: "800" },
}));
