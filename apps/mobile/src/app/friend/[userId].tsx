import {
  type FriendProfile,
  type FriendWorkoutCursor,
  type FriendWorkoutSummary,
  muscleLabel,
  readFriendBodies,
  readFriendProfile,
  readFriendWorkouts,
  resolveExerciseName,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import {
  type ReactionTarget,
  useHiddenFriends,
  useRemoveFriend,
  useToggleReaction,
} from "@/friends/actions";
import {
  Avatar,
  Button,
  Card,
  LinkRow,
  LiveDot,
  ReactionChip,
  ReactionPicker,
  SectionTitle,
  StatRow,
  TagRow,
} from "@/friends/components";
import { friendAtRest, mostWorked } from "@/friends/figure";
import { FriendPanel } from "@/friends/friend-panel";
import {
  clockLabel,
  durationLabel,
  elapsedLabel,
  reactionSummary,
  setValueLabel,
  spokenSetValue,
  trainingNowLabel,
  whenLabel,
} from "@/friends/logic";
import {
  type CalendarCell,
  calendarWeeks,
  countLabel,
  groupDigits,
  monthLabel,
  muscleTags,
  oneRmLabel,
  streakLabel,
  volumeLabel,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { useIsLive } from "@/friends/use-is-live";
import { compactVolume } from "@/history/logic";
import { useAwaitingSync } from "@/push/hooks";
import { notifyFailure } from "@/settings/failure";
import { useGlWorks } from "@/stage/gl-support";
import { useFriendsSafe } from "@/sync/connection-sheet";
import { ConnectionTitle } from "@/sync/connection-title";
import { NotHereYet } from "@/sync/not-here-yet";
import { Icon } from "@/ui/icon";
import { useLargeText, useTextScale } from "@/ui/large-text";
import { FailedRead, MessagePage } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { ActionSheet } from "@/workout/components";

const PAGE = 20;
const CALENDAR_DAYS = 90;
const PRS_SHOWN = 5;
// Elapsed time on the live card counts minutes.
const CLOCK_MS = 30_000;

/**
 * A friend's private profile: live status, weekly streak, a 90-day calendar,
 * totals, best lifts and times, and every finished workout, a page at a time. Only you
 * and your friends can see it, since it reads rows the server only sends to
 * friends.
 */
export default function FriendProfileScreen() {
  const styles = useStyles();
  const end = useListEnd(32);
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const { userId } = useLocalSearchParams<{ userId: string }>();
  // Pages loaded past the first. A re-read (sync, clock) reloads the first
  // page with the profile, and these stay as long as the first page's last
  // workout still matches where they started.
  const [older, setOlder] = useState<{
    workouts: FriendWorkoutSummary[];
    next: FriendWorkoutCursor | null;
    names: Record<string, string>;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // Remove friend lives in the overflow sheet, then a confirm, so no single tap removes anyone.
  const [menu, setMenu] = useState(false);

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
          bodies: await readFriendBodies(db, { nowMs, friendId: userId }),
        }
      );
    },
    [userId],
  );
  const { data, failure, nowMs, era, refresh, refreshing, onRefresh } =
    useFocusedRead(read, {
      errorTitle: "Couldn't load profile",
      clockMs: CLOCK_MS,
      failsOnPage: true,
    });
  const awaiting = useAwaitingSync(data === null, refresh);
  const isLive = useIsLive(era);
  const react = useToggleReaction(refresh);
  const removedIds = useHiddenFriends();
  const works = useGlWorks();
  const large = useLargeText();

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
          notifyFailure("Couldn't load workouts", e);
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
  // Stable, so the header isn't reset on every render.
  const headerRight = useCallback(
    () => (
      <MenuButton label={`More for ${name}`} onPress={() => setMenu(true)} />
    ),
    [name],
  );
  const safe = useFriendsSafe();
  const header = <ConnectionTitle title={name} shows="asked" safe={safe} />;
  if (!hidden && data === undefined)
    return failure ? (
      <>
        {header}
        <FailedRead {...failure} />
      </>
    ) : (
      header
    );
  const menuHeader = (
    <ConnectionTitle
      title={name}
      beside={48}
      headerRight={headerRight}
      shows="asked"
      safe={safe}
    />
  );
  // They may have just accepted your invite, and an alert brought you here.
  if (awaiting && !hidden)
    return (
      <>
        {header}
        {awaiting === "loading" ? (
          <Text style={styles.waiting}>Loading friend…</Text>
        ) : (
          <NotHereYet
            what="friend"
            trouble={awaiting}
            back={{ label: "Back to friends", onPress: goToFriends }}
          />
        )}
      </>
    );
  if (hidden || data === null || data === undefined)
    return (
      <>
        {header}
        <MessagePage
          title="You're no longer friends"
          text="To see their workouts again, one of you sends a new invite."
          button="Back to friends"
          onPress={goToFriends}
        />
      </>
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
  const figure = friendAtRest(data.bodies.bodies[userId]);
  const worked = mostWorked(figure.heat).map(muscleLabel).join(", ");
  // Beside the figure, large text would split a long name inside a word.
  const nameAbove = works && large;
  const title = (
    <Text role="title" numberOfLines={large ? undefined : 2}>
      {name}
    </Text>
  );
  const about = (
    <>
      {!nameAbove && title}
      <Text role="small">
        {countLabel(data.stats.totalWorkouts, "workout")}
        {since ? `, friends since ${since}` : ""}
      </Text>
    </>
  );

  return (
    <ScrollView
      contentContainerStyle={[styles.screen, end]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={c.primary}
          colors={[c.primary]}
        />
      }
    >
      {menuHeader}
      <ActionSheet
        visible={menu}
        title={name}
        onClose={() => setMenu(false)}
        actions={[
          {
            label: "Remove friend",
            danger: true,
            disabled: removing.has(data.owner.userId),
            onPress: () => remove(data.owner),
          },
        ]}
      />
      {nameAbove && title}
      {works ? (
        <FriendPanel
          owner={data.owner}
          bodies={data.bodies}
          selfId={app.ownerId}
          figure={figure}
          training={isLive && data.activity.kind === "training_now"}
        >
          {about}
          {worked !== "" && (
            <View style={styles.worked}>
              <Text role="small">Trained lately</Text>
              <Text>{worked}</Text>
            </View>
          )}
        </FriendPanel>
      ) : (
        <View style={styles.hero}>
          <Avatar name={name} size={56} />
          <View style={styles.heroText}>{about}</View>
        </View>
      )}

      <LiveCard
        profile={data}
        isLive={isLive}
        nowMs={serverNowMs}
        unit={app.weightUnit}
        nameOf={nameOf}
        selfId={app.ownerId}
        onOpen={openWorkout}
        onReact={(target) =>
          react({ targetOwnerId: data.owner.userId, ...target })
        }
      />

      <View style={styles.streakRow}>
        <View
          style={styles.streak}
          accessible
          accessibilityLabel={`Current streak: ${streakLabel(data.streak.currentStreakWeeks)} in a row`}
        >
          <Text role="date">{data.streak.currentStreakWeeks}</Text>
          <Text role="small">
            {data.streak.currentStreakWeeks === 1 ? "week" : "weeks"} in a row
          </Text>
        </View>
        <View
          style={styles.streak}
          accessible
          accessibilityLabel={`Longest streak: ${streakLabel(data.streak.longestStreakWeeks)}`}
        >
          <Text role="date">{data.streak.longestStreakWeeks}</Text>
          <Text role="small">best streak</Text>
        </View>
        <View
          style={styles.streak}
          accessible
          accessibilityLabel={`${countLabel(data.stats.workoutsLast30Days, "workout")} in the last 30 days`}
        >
          <Text role="date">{data.stats.workoutsLast30Days}</Text>
          <Text role="small">last 30 days</Text>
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
            { label: "Workouts", value: groupDigits(data.stats.totalWorkouts) },
            {
              label: "Volume",
              // Compact, so six figures fit a third of the width.
              value: compactVolume(data.stats.totalVolumeG, app.weightUnit),
            },
            {
              label: "Sets",
              value: groupDigits(data.stats.totalCompletedSets),
            },
          ]}
        />
      </Card>
      <Button
        haptic="none"
        label={`Compare with ${name}`}
        kind="primary"
        onPress={() =>
          router.push({
            pathname: "/compare/[userId]",
            params: { userId: data.owner.userId },
          })
        }
      />
      <LinkRow
        title="Achievements"
        onPress={() =>
          router.push({
            pathname: "/achievements",
            params: { userId: data.owner.userId },
          })
        }
      />

      <BestList
        title="Best lifts"
        nowMs={serverNowMs}
        rows={data.topExercisePrs.map((pr) => ({
          ...pr,
          value: setValueLabel(
            { ...pr, durationS: null, distanceM: null },
            app.weightUnit,
          ),
          note: oneRmLabel(pr.estimated1RmG, app.weightUnit),
        }))}
      />
      <BestList
        title="Best times"
        nowMs={serverNowMs}
        rows={data.topExerciseTimes.map((t) => ({
          ...t,
          value: clockLabel(t.durationS),
        }))}
      />

      <SectionTitle title="Workouts" />
      {workouts.length === 0 ? (
        <Text role="small">No finished workouts yet.</Text>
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
    </ScrollView>
  );
}

interface BestRow {
  exerciseId: string;
  exerciseName: string | null;
  achievedAt: string;
  value: string;
  /** A second number under the value, like the estimated max. */
  note?: string;
}

/** The friend's best set per exercise, best first. Nothing when there are none. */
function BestList({
  title,
  rows,
  nowMs,
}: {
  title: string;
  rows: readonly BestRow[];
  nowMs: number;
}) {
  const styles = useStyles();
  const [all, setAll] = useState(false);
  // Large text leaves no room beside the name, so the numbers go under it.
  const stacked = useLargeText();
  if (rows.length === 0) return null;
  return (
    <>
      <SectionTitle title={title} />
      <Card>
        {(all ? rows : rows.slice(0, PRS_SHOWN)).map((row, i) => {
          const name = row.exerciseName ?? "Unknown exercise";
          return (
            <View
              key={row.exerciseId}
              style={[
                styles.prRow,
                stacked && styles.wrap,
                i > 0 && styles.divider,
              ]}
              accessible
              accessibilityLabel={[name, row.value, row.note]
                .filter(Boolean)
                .join(", ")}
            >
              <Text role="date" style={styles.prRank}>
                {i + 1}
              </Text>
              <View style={styles.prBody}>
                <Text
                  style={styles.prName}
                  numberOfLines={stacked ? undefined : 1}
                >
                  {name}
                </Text>
                <Text role="small">
                  {whenLabel(Date.parse(row.achievedAt), nowMs)}
                </Text>
              </View>
              <View style={stacked ? styles.under : styles.prNumbers}>
                <Text style={[styles.prValue, !stacked && styles.right]}>
                  {row.value}
                </Text>
                {row.note && (
                  <Text role="small" style={!stacked && styles.right}>
                    {row.note}
                  </Text>
                )}
              </View>
            </View>
          );
        })}
        {rows.length > PRS_SHOWN && (
          <Button
            kind="plain"
            label={all ? "Show fewer" : `Show all ${rows.length}`}
            onPress={() => setAll((a) => !a)}
          />
        )}
      </Card>
    </>
  );
}

/** The overflow button in the stack header. Its own component, since React Navigation calls `headerRight` as a plain function. */
function MenuButton({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.menu}
    >
      <Icon name="more_horiz" />
    </Pressable>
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
  isLive,
  nowMs,
  unit,
  nameOf,
  selfId,
  onOpen,
  onReact,
}: {
  profile: FriendProfile;
  /** False when this may be out of date, so it doesn't say they're training now. */
  isLive: boolean;
  nowMs: number;
  unit: WeightUnit;
  nameOf: (id: string) => string | undefined;
  selfId: string;
  onOpen: (workoutId: string) => void;
  onReact: (target: Omit<ReactionTarget, "targetOwnerId">) => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState<string | null>(null);
  const { activity } = profile;
  if (activity.kind !== "training_now") return null;
  const status = trainingNowLabel(activity, nameOf, isLive);
  const elapsed =
    isLive && elapsedLabel(Date.parse(activity.workout.startedAt), nowMs);
  const heading = isLive ? "Training now" : "Last seen training";
  const title = profile.liveWorkoutTitle?.trim() || null;
  return (
    <View style={styles.live}>
      <Pressable
        feedback="dim"
        onPress={() => onOpen(activity.workout.id)}
        accessibilityRole="button"
        accessibilityLabel={`${heading}${title ? `, ${title}` : ""}. ${status}`}
        accessibilityHint={isLive ? "Follow along live" : "Shows every set"}
        style={styles.liveBody}
      >
        <View style={styles.liveHead}>
          {isLive && <LiveDot />}
          <Text style={styles.liveTitle}>{heading}</Text>
          {elapsed && elapsed !== status && <Text role="small">{elapsed}</Text>}
        </View>
        <Text role="small">{[title, status].filter(Boolean).join(", ")}</Text>
      </Pressable>
      {profile.livePrSets.map(({ set, exerciseId, reactions }) => {
        const exercise = exerciseId
          ? (nameOf(exerciseId) ?? "Unknown exercise")
          : null;
        const value = setValueLabel(set, unit);
        const label = [exercise, spokenSetValue(set, unit)]
          .filter(Boolean)
          .join(" ");
        const summary = reactionSummary(reactions, selfId, profile.ownerNames);
        return (
          <View key={set.id}>
            <View style={styles.livePr}>
              <Text
                style={styles.livePrText}
                accessibilityLabel={`New best ${label}`}
              >
                New best {exercise}
                {value ? (
                  <Text style={styles.livePrValue}> {value}</Text>
                ) : null}
              </Text>
              <ReactionChip
                label={`${profile.owner.displayName}'s ${label} PR`}
                summary={summary}
                open={open === set.id}
                onPress={() => setOpen(open === set.id ? null : set.id)}
              />
            </View>
            {open === set.id && (
              <ReactionPicker
                summary={summary}
                onPick={(emoji) => {
                  setOpen(null);
                  onReact({
                    workoutId: activity.workout.id,
                    setId: set.id,
                    emoji,
                  });
                }}
              />
            )}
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
  const large = useLargeText();
  const scale = useTextScale();
  // The month labels grow with the text, so their row does too.
  const slot = { height: 16 * scale };
  // Out of the flow, or Android cuts a letter off at its day's height.
  const letter = { height: 16 * scale, top: 8 - 8 * scale };
  const monthOf = (week: CalendarCell[] | undefined) =>
    (week?.find((d) => d.inRange) ?? week?.[0])?.date.slice(0, 7) ?? "";
  // A large label is wider than two weeks, so a short month's would cover the next one's.
  const hasRoom = (i: number) =>
    !large ||
    weeks.slice(i, i + 3).every((week) => monthOf(week) === monthOf(weeks[i]));
  // In the last weeks it would run off the edge, so it ends there instead.
  const atEdge = (i: number) => large && i + 2 >= weeks.length;
  let lastMonth = "";
  return (
    <View
      accessible
      accessibilityLabel={`Trained on ${countLabel(trainedCount, "day")} of the last ${days}`}
    >
      <View style={styles.calendar}>
        <View style={styles.calColumn}>
          <View style={[styles.calMonthSlot, slot]} />
          {WEEKDAYS.map((d, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: weekdays are positional
            <View key={i} style={[styles.calWeekday, { width: 14 * scale }]}>
              <Text style={[styles.calWeekdayText, letter]}>{d}</Text>
            </View>
          ))}
        </View>
        {weeks.map((week, i) => {
          const first = week.find((d) => d.inRange) ?? week[0];
          const month = first ? first.date.slice(0, 7) : "";
          const showMonth = month !== lastMonth;
          lastMonth = month;
          return (
            <View
              key={week[0]?.date}
              style={[styles.calColumn, styles.calWeek]}
            >
              <View style={[styles.calMonthSlot, slot]}>
                {showMonth && first && hasRoom(i) ? (
                  <Text
                    style={[
                      styles.calMonth,
                      { width: 44 * scale },
                      atEdge(i) && styles.calMonthEnd,
                    ]}
                  >
                    {monthLabel(first.date)}
                  </Text>
                ) : null}
              </View>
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
      <Text role="small" style={styles.calSummary}>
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
  const large = useLargeText();
  const title = summary.workout.title.trim() || "Workout";
  const when = whenLabel(Date.parse(summary.workout.startedAt), nowMs);
  const totals = [
    durationLabel(summary.durationMs),
    volumeLabel(summary.totalVolumeG, unit),
    countLabel(summary.completedSetCount, "set"),
  ]
    .filter(Boolean)
    .join(", ");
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
      <View style={[styles.rowHead, large && styles.rowHeadLarge]}>
        <Text
          style={[
            styles.rowTitle,
            large ? styles.rowTitleLarge : styles.rowTitleEven,
          ]}
          numberOfLines={large ? undefined : 1}
        >
          {title}
        </Text>
        {when ? <Text role="small">{when}</Text> : null}
      </View>
      <Text role="small">{totals}</Text>
      <TagRow labels={muscleTags(summary.primaryMuscles)} />
      {top.length > 0 && (
        <Text role="small" numberOfLines={large ? undefined : 2}>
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
  waiting: { textAlign: "center", padding: 24 },
  screen: { paddingHorizontal: 16, paddingTop: 16, gap: 12 },
  menu: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  hero: { flexDirection: "row", alignItems: "center", gap: 16 },
  heroText: { flex: 1, gap: 2 },
  worked: { marginTop: 8, gap: 2 },
  live: {
    paddingVertical: 12,
    gap: 8,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: c.line,
  },
  liveBody: { gap: 4 },
  liveHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  liveTitle: { flex: 1, fontWeight: "600" },
  livePr: { flexDirection: "row", alignItems: "center", gap: 12 },
  livePrText: { flex: 1, fontSize: 14 },
  livePrValue: { fontWeight: "600" },
  streakRow: { flexDirection: "row", gap: 16 },
  streak: { flex: 1 },
  calendar: { flexDirection: "row", gap: 3, justifyContent: "center" },
  calColumn: { gap: 3, alignItems: "center" },
  calWeek: { flex: 1, maxWidth: 22 },
  // As high as a day. A bigger letter reaches over the empty slots around it.
  calWeekday: { height: 16 },
  calWeekdayText: {
    position: "absolute",
    left: 0,
    right: 0,
    fontSize: 13,
    lineHeight: 16,
    color: c.muted,
  },
  calMonthSlot: { alignSelf: "stretch" },
  // Out of the flow and wider than its week column, so "Oct" isn't cut to "O…"; the next label is a month away.
  calMonth: {
    position: "absolute",
    left: 0,
    fontSize: 13,
    lineHeight: 16,
    color: c.muted,
  },
  calMonthEnd: { left: undefined, right: 0, textAlign: "right" },
  calDay: {
    width: "100%",
    aspectRatio: 1,
    maxHeight: 16,
    maxWidth: 16,
    minWidth: 10,
    // Small cells take the set marks' radius (spec call 10); 8 would make them dots.
    borderRadius: 3,
    backgroundColor: c.secondary,
  },
  calOut: { backgroundColor: "transparent" },
  calOn: { backgroundColor: c.accent },
  calToday: { borderWidth: 1.5, borderColor: c.text },
  calSummary: { marginTop: 10, textAlign: "center" },
  rowHeadLarge: { flexWrap: "wrap" },
  rowTitleLarge: { flexGrow: 1, flexShrink: 1 },
  rowTitleEven: { flex: 1 },
  prRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 8,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  prRank: { minWidth: 24, color: c.muted, textAlign: "center" },
  prBody: { flex: 1, gap: 2 },
  prName: { fontWeight: "600" },
  prNumbers: { alignItems: "flex-end", gap: 2, maxWidth: "45%" },
  wrap: { flexWrap: "wrap" },
  under: { width: "100%", gap: 2 },
  right: { textAlign: "right" },
  prValue: { fontWeight: "600" },
  prCount: { fontSize: 14, fontWeight: "600" },
  rowHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  rowTitle: { fontWeight: "600" },
}));
