import {
  type FriendOverview,
  type FriendsOverview,
  readFriendsOverview,
  resolveExerciseName,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { type ReactNode, useCallback, useRef, useState } from "react";
import {
  Alert,
  AppState,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import {
  beginFriendsRead,
  useHiddenFriends,
  useRemoveFriend,
  useToggleReaction,
} from "@/friends/actions";
import { ClapButton, LiveDot } from "@/friends/components";
import { seedFakeFriends } from "@/friends/dev-seed";
import {
  countLabel,
  latestLine,
  personWeek,
  reactionSummary,
  setValueLabel,
  type WeekWorkout,
} from "@/friends/logic";
import { Button } from "@/ui/button";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { type HistoryRow, readHistory } from "@/workout/read-history";
import { clockTime, weekStart } from "@/workout/summary-logic";

// "Training now" ends 3 hours after a friend's last activity and the week
// turns over at midnight, so the screen re-reads this often while it's visible.
const CLOCK_REFRESH_MS = 30_000;
const LETTERS = "MTWTFSS".split("");
const DAY_NAMES =
  "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" ");

type NameOf = (exerciseId: string) => string | undefined;

/** Everyone's workouts from a week before this week's Monday, so a server clock a day off still finds the whole week. Run it inside `store.read()`. */
async function readWeekWorkouts(
  db: SqlDatabase,
  nowMs: number,
): Promise<(WeekWorkout & { open: number })[]> {
  const rows = await db.all<
    WeekWorkout & { open: number; startedAtMs: number | null }
  >(
    `SELECT w.id, w.owner_id AS ownerId, w.title, w.started_at_ms AS startedAtMs,
       w.finished_at IS NULL AS open, COUNT(s.id) AS sets
     FROM workouts w LEFT JOIN sets s ON s.workout_id = w.id AND s.completed_at IS NOT NULL
     WHERE w.owner_id IN (SELECT user_id FROM owners) AND w.started_at_ms >= ?
     GROUP BY w.id`,
    [weekStart(nowMs) - 7 * 86_400_000],
  );
  return rows.filter(
    (r): r is WeekWorkout & { open: number } => r.startedAtMs !== null,
  );
}

/** The friends screen (spec, "Friends"). Reads only the local database, which pull fills. */
export default function FriendsScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  // Set by the invite screen after accepting, so the confirmation shows here.
  const { added } = useLocalSearchParams<{ added?: string }>();
  const [view, setView] = useState<{
    overview: FriendsOverview;
    week: (WeekWorkout & { open: number })[];
    /** Your newest finished workout, for your line when this week is empty. */
    mine: HistoryRow | null;
    nowMs: number;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Reads repeat on a timer, so a read that keeps failing alerts once, not every tick.
  const failing = useRef(false);
  const refresh = useCallback(() => {
    const nowMs = Date.now();
    const readLanded = beginFriendsRead(app.sync);
    // readFriendsOverview adds the stored server clock offset for the 3-hour training-now check.
    return app.store
      .read(async (db) => ({
        overview: await readFriendsOverview(db, { nowMs }),
        week: await readWeekWorkouts(db, nowMs),
        mine: (await readHistory(db, app.ownerId))[0] ?? null,
      }))
      .then(
        (read) => {
          failing.current = false;
          setView({ ...read, nowMs });
          // Same tick as the new view, so a caught-up friend is never shown
          // from the read before.
          readLanded();
        },
        (e: unknown) => {
          if (failing.current) return;
          failing.current = true;
          Alert.alert("Couldn't load friends", String(e));
        },
      );
  }, [app]);
  // Read now, on a clock while the app is active, and after every sync cycle while the screen is open, so a friend's set shows without leaving it.
  useFocusEffect(
    useCallback(() => {
      let timer: ReturnType<typeof setInterval> | null = null;
      const start = () => {
        void refresh();
        // Focus can arrive with the app in the background, e.g. when the
        // store changes. The clock waits for the "active" event then.
        if (AppState.currentState === "active")
          timer ??= setInterval(() => void refresh(), CLOCK_REFRESH_MS);
      };
      const stop = () => {
        if (timer !== null) clearInterval(timer);
        timer = null;
      };
      start();
      const sub = AppState.addEventListener("change", (state) =>
        state === "active" ? start() : stop(),
      );
      const unsubscribe = app.sync.engine.subscribe((e) => {
        // Every cycle: an owners-list change (a new friend, an unfriend, a
        // rename) counts no pulled rows.
        if (e.type === "cycle_succeeded") void refresh();
      });
      return () => {
        stop();
        sub.remove();
        unsubscribe();
      };
    }, [app, refresh]),
  );

  const react = useToggleReaction(refresh);
  const { remove: removeFriend, removing: removingIds } =
    useRemoveFriend(refresh);
  const removedIds = useHiddenFriends();

  const onRefresh = () => {
    setRefreshing(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .then(refresh)
      .finally(() => setRefreshing(false));
  };

  const header = (
    <Stack.Screen
      options={{ title: "Friends", headerRight: renderAddFriendButton }}
    />
  );
  if (!view) return header;
  const { overview, week, mine, nowMs } = view;
  // The seeded library first, then the custom exercises the pull brought.
  const nameOf: NameOf = (id) =>
    resolveExerciseName(id, overview.customExerciseNames) ?? undefined;
  // Hide friends removed here whose drop hasn't reached the local owners list.
  const friends = overview.friends.filter(
    (f) => !removedIds.has(f.owner.userId),
  );
  const live = friends.filter((f) => f.activity.kind === "training_now");
  // Friends' timestamps come from server time, so "Today" and the week
  // compare against server time too.
  const serverNowMs = nowMs + overview.serverClockOffsetMs;
  const today = (new Date(serverNowMs).getDay() + 6) % 7;
  const openWorkout = (id: string) =>
    router.push({ pathname: "/friend-workout/[id]", params: { id } });
  const myLive = week.find((w) => w.ownerId === app.ownerId && w.open === 1);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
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
      {added ? (
        <Pressable
          style={styles.banner}
          accessibilityRole="button"
          accessibilityHint="Dismisses this message"
          onPress={() => router.setParams({ added: undefined })}
        >
          <Text style={styles.strong}>You and {added} are now friends</Text>
        </Pressable>
      ) : null}
      {friends.length === 0 ? (
        <View style={styles.empty}>
          <Text role="heading">No friends yet</Text>
          <Button
            label="Invite a friend"
            kind="primary"
            onPress={() => router.push("/add-friend")}
          />
        </View>
      ) : (
        <>
          {live.length > 0 && (
            <View style={styles.section}>
              <Text role="heading" accessibilityRole="header">
                Training now
              </Text>
            </View>
          )}
          {live.map((f, i) => (
            <LiveRow
              key={f.owner.userId}
              friend={f}
              divider={i > 0}
              onFollow={openWorkout}
            />
          ))}
          <View style={styles.section}>
            <Text role="heading" accessibilityRole="header" style={styles.grow}>
              This week
            </Text>
            <Text role="small">sets</Text>
          </View>
          <View
            style={styles.week}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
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
          <PersonRow
            name="You"
            {...personWeek(week, app.ownerId, myLive?.id ?? null, nowMs)}
            line={
              myLive
                ? `${myLive.title.trim() || "Workout"}, ${countLabel(myLive.sets, "set")} so far`
                : mine
                  ? latestLine(mine, nowMs)
                  : "Your workouts show up here"
            }
          />
          {friends.map((f) => (
            <FriendRow
              key={f.owner.userId}
              friend={f}
              week={week}
              nowMs={serverNowMs}
              unit={app.weightUnit}
              nameOf={nameOf}
              reactions={(list) =>
                reactionSummary(list, app.ownerId, overview.ownerNames)
              }
              onOpen={openWorkout}
              onReact={react}
              onRemove={() => removeFriend(f.owner)}
              removing={removingIds.has(f.owner.userId)}
            />
          ))}
        </>
      )}
      {__DEV__ && (
        <View style={styles.dev}>
          <Button
            label="Seed fake friends (dev)"
            kind="plain"
            onPress={() =>
              void app.store
                .transaction((tx) =>
                  seedFakeFriends(tx, app.ownerId, Date.now()),
                )
                .then(refresh, (e: unknown) =>
                  Alert.alert("Couldn't seed", String(e)),
                )
            }
          />
        </View>
      )}
    </ScrollView>
  );
}

/**
 * React Navigation calls `headerRight` as a plain function, not as a
 * component, so the button's hooks must run inside its own element (see
 * renderFriendsLink in index.tsx).
 */
const renderAddFriendButton = () => <AddFriendButton />;

function AddFriendButton() {
  const router = useRouter();
  return (
    <Button label="Add friend" onPress={() => router.push("/add-friend")} />
  );
}

/** A friend training now: the live dot, their workout so far and Follow along. */
function LiveRow({
  friend,
  divider,
  onFollow,
}: {
  friend: FriendOverview;
  divider: boolean;
  onFollow: (workoutId: string) => void;
}) {
  const styles = useStyles();
  const { activity } = friend;
  if (activity.kind !== "training_now") return null;
  const name = friend.owner.displayName;
  const n = activity.completedSetCount;
  const title = activity.workout.title.trim() || "Workout";
  const started = Date.parse(activity.workout.startedAt);
  const since = Number.isNaN(started) ? "" : ` ${clockTime(started)}`;
  const status =
    n === 0
      ? `${title}, started${since}`
      : `${title}, ${countLabel(n, "set")} since${since}`;
  return (
    <View style={[styles.item, divider && styles.divider]}>
      <LiveDot />
      <View style={styles.grow} accessible>
        <Text style={styles.strong}>{name}</Text>
        <Text role="small">{status}</Text>
      </View>
      <Button
        label="Follow along"
        accessibilityLabel={`Follow along with ${name}. ${status}`}
        onPress={() => onFollow(activity.workout.id)}
      />
    </View>
  );
}

/**
 * One person's week: name and set total, the seven days (filled with the set
 * count, outlined while a workout is going, blank on rest days), and one line
 * about their latest workout. A week with no workout has no strip.
 */
function PersonRow({
  name,
  days,
  liveDay,
  total,
  line,
  onOpen,
  action,
}: {
  name: string;
  days: (number | null)[];
  liveDay: number | null;
  total: number;
  line: string;
  /** Opens their workout from the name and line. */
  onOpen?: () => void;
  /** Clap or Remove, beside the line and outside the button around it: an accessible Pressable merges its children into one screen-reader element. */
  action?: ReactNode;
}) {
  const styles = useStyles();
  const trained = days.some((d) => d !== null);
  const body = (
    <>
      <View style={styles.nameRow}>
        <Text style={[styles.strong, styles.grow]}>{name}</Text>
        {trained && <Text style={styles.strong}>{total}</Text>}
      </View>
      {trained && (
        <View style={styles.strip}>
          {days.map((sets, i) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: the seven days never reorder
              key={i}
              accessible
              accessibilityLabel={`${DAY_NAMES[i]}, ${sets === null ? "rest" : countLabel(sets, "set")}${i === liveDay ? ", still going" : ""}`}
              style={[
                styles.day,
                sets !== null && styles.trained,
                i === liveDay && styles.going,
              ]}
            >
              {sets !== null && (
                <Text
                  role="small"
                  style={[styles.dayText, i === liveDay && styles.goingText]}
                >
                  {sets}
                </Text>
              )}
            </View>
          ))}
        </View>
      )}
    </>
  );
  const lineText = (
    <Text role="small" style={styles.grow}>
      {line}
    </Text>
  );
  return (
    <View style={styles.person}>
      {onOpen ? (
        <Pressable
          onPress={onOpen}
          accessibilityRole="button"
          accessibilityLabel={`${name}, ${line}`}
          accessibilityHint="Shows every set"
          style={({ pressed }) => [
            styles.personBody,
            pressed && styles.pressed,
          ]}
        >
          {body}
          {!action && lineText}
        </Pressable>
      ) : (
        <View style={styles.personBody}>
          {body}
          {!action && lineText}
        </View>
      )}
      {action && (
        <View style={styles.lineRow}>
          {lineText}
          {action}
        </View>
      )}
    </View>
  );
}

function FriendRow({
  friend,
  week,
  nowMs,
  unit,
  nameOf,
  reactions,
  onOpen,
  onReact,
  onRemove,
  removing,
}: {
  friend: FriendOverview;
  week: readonly WeekWorkout[];
  /** Server time, to match the friend's timestamps. */
  nowMs: number;
  /** The viewer's unit, so a friend's record reads in the weights you think in. */
  unit: WeightUnit;
  nameOf: NameOf;
  reactions: (
    list: readonly { ownerId: string }[],
  ) => ReturnType<typeof reactionSummary>;
  onOpen: (workoutId: string) => void;
  onReact: ReturnType<typeof useToggleReaction>;
  onRemove: () => void;
  removing: boolean;
}) {
  const { activity, lastWorkout, owner } = friend;
  const name = owner.displayName;
  const liveWorkout = activity.kind === "training_now" ? activity : null;
  const stats = personWeek(
    week,
    owner.userId,
    liveWorkout?.workout.id ?? null,
    nowMs,
  );
  if (liveWorkout)
    return (
      <PersonRow
        name={name}
        {...stats}
        line={`${liveWorkout.workout.title.trim() || "Workout"}, ${countLabel(liveWorkout.completedSetCount, "set")} so far`}
        onOpen={() => onOpen(liveWorkout.workout.id)}
      />
    );
  // No workout screen to open yet, so removing happens here.
  if (!lastWorkout)
    return (
      <PersonRow
        name={name}
        {...stats}
        line="No workouts yet"
        action={
          <Button
            label="Remove"
            kind="danger"
            busy={removing}
            accessibilityLabel={`Remove ${name}`}
            onPress={onRemove}
          />
        }
      />
    );
  // The first record of the workout gets the line and the clap. The rest are on its workout screen.
  const pr = lastWorkout.prSets[0];
  const best = pr
    ? [
        pr.exerciseId && (nameOf(pr.exerciseId) ?? "Unknown exercise"),
        setValueLabel(pr.set, unit),
      ]
        .filter(Boolean)
        .join(" ")
    : undefined;
  const w = lastWorkout.workout;
  return (
    <PersonRow
      name={name}
      {...stats}
      line={latestLine(
        {
          title: w.title,
          startedAtMs: Date.parse(w.startedAt),
          sets: lastWorkout.completedSetCount,
        },
        nowMs,
        best,
      )}
      onOpen={() => onOpen(w.id)}
      action={
        pr &&
        best && (
          <ClapButton
            label={`${name}'s ${best}`}
            summary={reactions(pr.reactions)}
            onPress={() =>
              onReact({
                targetOwnerId: owner.userId,
                workoutId: w.id,
                setId: pr.set.id,
              })
            }
          />
        )
      }
    />
  );
}

const useStyles = themedStyles((c) => ({
  screen: { backgroundColor: c.background },
  content: { paddingBottom: 32 },
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  pressed: { opacity: 0.7 },
  banner: {
    margin: 16,
    marginBottom: 0,
    borderRadius: 8,
    padding: 16,
    backgroundColor: c.surface,
  },
  empty: { padding: 16, paddingTop: 24, gap: 16, alignItems: "flex-start" },
  section: {
    flexDirection: "row",
    alignItems: "baseline",
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 8,
  },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  divider: { borderTopWidth: 1, borderColor: c.line },
  week: {
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  letter: { flex: 1, textAlign: "center" },
  today: { color: c.text, fontWeight: "600" },
  person: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 8,
    borderTopWidth: 1,
    borderColor: c.line,
  },
  personBody: { gap: 8 },
  nameRow: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  strip: { flexDirection: "row", gap: 6 },
  day: {
    flex: 1,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  trained: { backgroundColor: c.text },
  going: {
    backgroundColor: "transparent",
    borderWidth: 2,
    borderColor: c.text,
  },
  dayText: { color: c.background, fontWeight: "600" },
  goingText: { color: c.text },
  lineRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  dev: { padding: 8, alignItems: "flex-start" },
}));
