import {
  type FriendOverview,
  type FriendsOverview,
  readFriendsOverview,
  resolveExerciseName,
  type WeightUnit,
} from "@lite/core";
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  AppState,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import { useRemoveFriend, useToggleReaction } from "@/friends/actions";
import {
  Button,
  Card,
  LiveDot,
  ReactionChip,
  SectionTitle,
} from "@/friends/components";
import { seedFakeFriends } from "@/friends/dev-seed";
import {
  dayLetters,
  durationLabel,
  elapsedLabel,
  reactionSummary,
  setsLabel,
  setValueLabel,
  trainingNowLabel,
  whenLabel,
} from "@/friends/logic";
import { Text, themedStyles, useColors } from "@/ui/theme";

// "Training now" ends 3 hours after a friend's last activity, elapsed time
// counts minutes, and day labels change at midnight, so the screen re-reads
// this often while it's visible.
const CLOCK_REFRESH_MS = 30_000;
// A finished workout lists this many exercises, then "and N more".
const SUMMARY_LINES = 4;

type NameOf = (exerciseId: string) => string | undefined;

/** The friends screen (docs/ARCHITECTURE.md, "Friends screen (instead of a feed)"). Reads only the local database, which pull fills. */
export default function FriendsScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  // Set by the invite screen after accepting, so the confirmation shows here.
  const { added } = useLocalSearchParams<{ added?: string }>();
  const [view, setView] = useState<{
    overview: FriendsOverview;
    nowMs: number;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Reads repeat on a timer, so a read that keeps failing alerts once, not every tick.
  const failing = useRef(false);
  const refresh = useCallback(() => {
    const nowMs = Date.now();
    // readFriendsOverview adds the stored server clock offset for the 3-hour training-now check.
    return app.store
      .read((db) => readFriendsOverview(db, { nowMs }))
      .then(
        (overview) => {
          failing.current = false;
          setView({ overview, nowMs });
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
  const {
    remove: removeFriend,
    removing: removingIds,
    removed: removedIds,
    syncRemoved,
  } = useRemoveFriend(refresh);
  // Once a read no longer lists a removed friend, stop hiding them, so a
  // later re-add shows up.
  useEffect(() => {
    if (view) syncRemoved(view.overview.friends.map((f) => f.owner.userId));
  }, [view, syncRemoved]);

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
  const { overview, nowMs } = view;
  // The seeded library first, then the custom exercises the pull brought.
  const nameOf: NameOf = (id) =>
    resolveExerciseName(id, overview.customExerciseNames) ?? undefined;
  // Hide friends removed here whose drop hasn't reached the local owners list.
  const friends = overview.friends.filter(
    (f) => !removedIds.has(f.owner.userId),
  );
  const live = friends.filter((f) => f.activity.kind === "training_now");
  const others = friends.filter((f) => f.activity.kind !== "training_now");
  // Friends' timestamps come from server time, so "Today" and elapsed time
  // compare against server time too.
  const serverNowMs = nowMs + overview.serverClockOffsetMs;
  const openWorkout = (id: string) =>
    router.push({ pathname: "/friend-workout/[id]", params: { id } });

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
      {added ? (
        <Pressable
          style={styles.banner}
          accessibilityRole="button"
          accessibilityHint="Dismisses this message"
          onPress={() => router.setParams({ added: undefined })}
        >
          <Text style={styles.bannerText}>You and {added} are now friends</Text>
        </Pressable>
      ) : null}
      {friends.length === 0 ? (
        <EmptyState onAdd={() => router.push("/add-friend")} />
      ) : (
        <>
          {live.length > 0 && <SectionTitle title="Training now" />}
          {live.map((f) => (
            <LiveRow
              key={f.owner.userId}
              friend={f}
              nowMs={serverNowMs}
              nameOf={nameOf}
              onPress={openWorkout}
            />
          ))}
          <SectionTitle title="This week" />
          <WeekStrip
            letters={dayLetters(overview.dayBoundariesMs)}
            friends={friends}
          />
          {others.length > 0 && <SectionTitle title="Recent" />}
          {others.map((f) => (
            <FriendRow
              key={f.owner.userId}
              friend={f}
              nowMs={serverNowMs}
              unit={app.weightUnit}
              nameOf={nameOf}
              reactions={(set) =>
                reactionSummary(set, app.ownerId, overview.ownerNames)
              }
              onPress={openWorkout}
              onReact={react}
              onRemove={() => removeFriend(f.owner)}
              removing={removingIds.has(f.owner.userId)}
            />
          ))}
        </>
      )}
      {__DEV__ && (
        <Button
          label="Seed fake friends (dev)"
          kind="plain"
          onPress={() =>
            void app.store
              .transaction((tx) => seedFakeFriends(tx, app.ownerId, Date.now()))
              .then(refresh, (e: unknown) =>
                Alert.alert("Couldn't seed", String(e)),
              )
          }
        />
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
  const styles = useStyles();
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.push("/add-friend")}
      accessibilityRole="button"
      accessibilityLabel="Add friend"
      hitSlop={8}
    >
      <Text style={styles.headerAction}>Add</Text>
    </Pressable>
  );
}

function EmptyState({ onAdd }: { onAdd: () => void }) {
  const styles = useStyles();
  return (
    <Card>
      <Text style={styles.emptyTitle}>No friends yet</Text>
      <Text style={styles.muted}>
        Invite a friend to see when they train, follow their sets live and react
        to their PRs.
      </Text>
      <View style={styles.emptyAction}>
        <Button label="Add friend" kind="primary" onPress={onAdd} />
      </View>
    </Card>
  );
}

function LiveRow({
  friend,
  nowMs,
  nameOf,
  onPress,
}: {
  friend: FriendOverview;
  /** Server time, to match the workout's timestamps. */
  nowMs: number;
  nameOf: NameOf;
  onPress: (workoutId: string) => void;
}) {
  const styles = useStyles();
  const { activity } = friend;
  if (activity.kind !== "training_now") return null;
  const name = friend.owner.displayName;
  const elapsed = elapsedLabel(Date.parse(activity.workout.startedAt), nowMs);
  const status = trainingNowLabel(activity, nameOf);
  return (
    <Card
      onPress={() => onPress(activity.workout.id)}
      accessibilityLabel={`${name} is training now. ${status}`}
      accessibilityHint="Follow along live"
    >
      <View style={styles.headRow}>
        <LiveDot />
        <Text style={styles.name} numberOfLines={1}>
          {name}
        </Text>
        {/* Both say "Just started" in a workout's first minute with no sets. */}
        {elapsed && elapsed !== status && (
          <Text style={styles.meta}>{elapsed}</Text>
        )}
      </View>
      <Text style={styles.liveStatus}>{status}</Text>
      <Text style={styles.follow}>Follow along ›</Text>
    </Card>
  );
}

function FriendRow({
  friend,
  nowMs,
  unit,
  nameOf,
  reactions,
  onPress,
  onReact,
  onRemove,
  removing,
}: {
  friend: FriendOverview;
  nowMs: number;
  /** The viewer's unit, so a friend's PR reads in the weights you think in. */
  unit: WeightUnit;
  nameOf: NameOf;
  reactions: (
    list: readonly { ownerId: string }[],
  ) => ReturnType<typeof reactionSummary>;
  onPress: (workoutId: string) => void;
  onReact: ReturnType<typeof useToggleReaction>;
  onRemove: () => void;
  removing: boolean;
}) {
  const styles = useStyles();
  const { lastWorkout } = friend;
  const name = friend.owner.displayName;
  // No workout screen to open yet, so removing happens here.
  if (!lastWorkout)
    return (
      <Card>
        <View style={styles.headRow}>
          <View style={styles.newFriend}>
            <Text style={styles.name} numberOfLines={1}>
              {name}
            </Text>
            <Text style={styles.muted}>No workouts yet</Text>
          </View>
          <Button
            label="Remove"
            kind="danger"
            busy={removing}
            accessibilityLabel={`Remove ${name}`}
            onPress={onRemove}
          />
        </View>
      </Card>
    );
  const meta = [
    whenLabel(Date.parse(lastWorkout.workout.startedAt), nowMs),
    durationLabel(lastWorkout.durationMs),
  ]
    .filter(Boolean)
    .join(" · ");
  const shown = lastWorkout.exercises.slice(0, SUMMARY_LINES);
  const hidden = lastWorkout.exercises.length - shown.length;
  return (
    <Card>
      {/* Only the summary opens the workout. The PR rows sit beside it, not
          inside it: an accessible Pressable merges its children into one
          screen-reader element, which would hide the reaction chips. */}
      <Pressable
        onPress={() => onPress(lastWorkout.workout.id)}
        accessibilityRole="button"
        accessibilityLabel={`${name}, last workout ${meta}`}
        accessibilityHint="Shows every set"
        style={({ pressed }) => [
          styles.summaryBlock,
          pressed && styles.pressed,
        ]}
      >
        <View style={styles.headRow}>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          {meta ? <Text style={styles.meta}>{meta}</Text> : null}
        </View>
        {shown.map((e) => (
          <Text key={e.entryId} style={styles.summary}>
            {setsLabel(e.completedSetCount, e.exerciseId, nameOf)}
          </Text>
        ))}
        {hidden > 0 && (
          <Text style={styles.muted}>
            and {hidden} more {hidden === 1 ? "exercise" : "exercises"}
          </Text>
        )}
      </Pressable>
      {lastWorkout.prSets.map(({ set, exerciseId, reactions: list }) => {
        const label = [
          exerciseId && (nameOf(exerciseId) ?? "Unknown exercise"),
          setValueLabel(set, unit),
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <View key={set.id} style={styles.prRow}>
            <View style={styles.prPill}>
              <Text style={styles.prTag}>PR</Text>
              <Text style={styles.prText} numberOfLines={1}>
                {label}
              </Text>
            </View>
            <ReactionChip
              label={`${name}'s ${label} PR`}
              summary={reactions(list)}
              onPress={() =>
                onReact({
                  targetOwnerId: friend.owner.userId,
                  workoutId: lastWorkout.workout.id,
                  setId: set.id,
                })
              }
            />
          </View>
        );
      })}
    </Card>
  );
}

/** Who trained on which day, oldest day first (`localDayBoundaries`, today last). */
function WeekStrip({
  letters,
  friends,
}: {
  letters: string[];
  friends: FriendOverview[];
}) {
  const styles = useStyles();
  const today = letters.length - 1;
  return (
    <Card>
      <View
        style={styles.stripRow}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        <View style={styles.stripName} />
        {letters.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
          <Text key={i} style={[styles.cell, i === today && styles.today]}>
            {l}
          </Text>
        ))}
      </View>
      {friends.map((f) => (
        <View
          key={f.owner.userId}
          style={styles.stripRow}
          accessible
          accessibilityLabel={`${f.owner.displayName} trained ${f.trainedDays.filter(Boolean).length} of the last ${f.trainedDays.length} days`}
        >
          <Text style={styles.stripNameText} numberOfLines={1}>
            {f.owner.displayName}
          </Text>
          {f.trainedDays.map((trained, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
            <View key={i} style={styles.cellBox}>
              <View style={[styles.day, trained && styles.dayOn]} />
            </View>
          ))}
        </View>
      ))}
    </Card>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 12, paddingBottom: 32 },
  headerAction: { color: c.primary, fontSize: 17, fontWeight: "600" },
  muted: { color: c.muted, fontSize: 14 },
  banner: {
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: c.surface,
  },
  bannerText: { fontSize: 15, fontWeight: "600", color: c.success },
  emptyTitle: { fontSize: 20, fontWeight: "700" },
  emptyAction: { marginTop: 8, alignItems: "flex-start" },
  headRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: { flex: 1, fontSize: 18, fontWeight: "600" },
  newFriend: { flex: 1, gap: 4 },
  meta: { color: c.muted, fontSize: 14, fontVariant: ["tabular-nums"] },
  liveStatus: { fontSize: 16 },
  follow: { color: c.primary, fontSize: 15, fontWeight: "600" },
  summary: { fontSize: 15 },
  summaryBlock: { gap: 8 },
  pressed: { opacity: 0.7 },
  prRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  prPill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 32,
    borderRadius: 10,
    paddingHorizontal: 10,
    backgroundColor: c.pr,
  },
  prTag: { fontSize: 12, fontWeight: "800" },
  prText: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  stripRow: { flexDirection: "row", alignItems: "center", minHeight: 24 },
  stripName: { width: 76 },
  stripNameText: { width: 76, fontSize: 14, paddingRight: 8 },
  cell: {
    flex: 1,
    textAlign: "center",
    fontSize: 12,
    fontWeight: "600",
    color: c.muted,
  },
  today: { color: c.primary },
  cellBox: { flex: 1, alignItems: "center" },
  day: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: c.secondary,
  },
  dayOn: { backgroundColor: c.success },
}));
