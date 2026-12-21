import {
  type FriendOverview,
  type FriendPrSet,
  type FriendsOverview,
  type FriendWorkoutSummary,
  type GroupActivityLeaderboard,
  type IncomingReaction,
  type RecentFriendActivity,
  readFriendsOverview,
  readGroupActivityLeaderboard,
  readIncomingReactions,
  readRecentFriendActivity,
  resolveExerciseName,
  type Uuid,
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
import {
  beginFriendsRead,
  type ReactionTarget,
  useHiddenFriends,
  useToggleReaction,
} from "@/friends/actions";
import {
  Avatar,
  Button,
  Card,
  LinkRow,
  LiveDot,
  Note,
  ReactionChip,
  SectionTitle,
  Segmented,
  TagRow,
} from "@/friends/components";
import { seedFakeFriends } from "@/friends/dev-seed";
import {
  dayLetters,
  durationLabel,
  elapsedLabel,
  namesLabel,
  prKindLabel,
  reactionSummary,
  setsLabel,
  setValueLabel,
  trainingNowLabel,
  whenLabel,
} from "@/friends/logic";
import {
  countLabel,
  filterRankedEntries,
  muscleTags,
  noteText,
  ordinal,
  volumeLabel,
} from "@/friends/stats";
import { Text, themedStyles, useColors } from "@/ui/theme";

// "Training now" ends 3 hours after a friend's last activity, elapsed time
// counts minutes, and day labels change at midnight, so the screen re-reads
// this often while it's visible.
const CLOCK_REFRESH_MS = 30_000;
// A finished workout lists this many exercises, then "and N more".
const SUMMARY_LINES = 4;
// The activity tab looks back this far and stops at this many workouts, so it
// stays a short catch-up list, not a feed to scroll forever.
const ACTIVITY_DAYS = 14;
const ACTIVITY_LIMIT = 20;
// The reactions card shows this many PRs until you ask for the rest.
const REACTIONS_SHOWN = 3;
const LEADERBOARD_DAYS = 30;

type NameOf = (exerciseId: string) => string | undefined;
type Tab = "overview" | "activity";

interface Loaded {
  overview: FriendsOverview;
  reactions: IncomingReaction[];
  activity: RecentFriendActivity;
  board: GroupActivityLeaderboard;
  nowMs: number;
}

/** The friends screen (docs/ARCHITECTURE.md, "Friends screen (instead of a feed)"). Reads only the local database, which pull fills. */
export default function FriendsScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  // Set by the invite screen after accepting, so the confirmation shows here.
  const { added, addedName } = useLocalSearchParams<{
    added?: string;
    addedName?: string;
  }>();
  const [view, setView] = useState<Loaded | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [refreshing, setRefreshing] = useState(false);

  // Reads repeat on a timer, so a read that keeps failing alerts once, not every tick.
  const failing = useRef(false);
  const latest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const refresh = useCallback(() => {
    const nowMs = Date.now();
    const ticket = ++latest.current;
    const readLanded = beginFriendsRead(app.sync);
    // Each read adds the stored server clock offset for its time windows.
    return app.store
      .read(async (db) => ({
        overview: await readFriendsOverview(db, { nowMs }),
        reactions: await readIncomingReactions(db, { ownerId: app.ownerId }),
        activity: await readRecentFriendActivity(db, {
          nowMs,
          days: ACTIVITY_DAYS,
          limit: ACTIVITY_LIMIT,
        }),
        board: await readGroupActivityLeaderboard(db, {
          nowMs,
          days: LEADERBOARD_DAYS,
        }),
      }))
      .then(
        (read) => {
          if (!mounted.current || ticket !== latest.current) return;
          failing.current = false;
          setView({ ...read, nowMs });
          // Same tick as the new view, so a caught-up friend is never shown
          // from the read before.
          readLanded();
        },
        (e: unknown) => {
          if (failing.current || !mounted.current || ticket !== latest.current)
            return;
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
  const removedIds = useHiddenFriends();

  const onRefresh = () => {
    setRefreshing(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .then(refresh)
      .finally(() => {
        if (mounted.current) setRefreshing(false);
      });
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
    resolveExerciseName(id, overview.customExerciseNames) ??
    resolveExerciseName(id, view.activity.customExerciseNames) ??
    undefined;
  // Hide friends removed here whose drop hasn't reached the local owners list.
  const friends = overview.friends.filter(
    (f) => !removedIds.has(f.owner.userId),
  );
  const live = friends.filter((f) => f.activity.kind === "training_now");
  // Friends' timestamps come from server time, so "Today" and elapsed time
  // compare against server time too.
  const serverNowMs = nowMs + overview.serverClockOffsetMs;
  // The pulled name, once it arrives, is newer than the one the accept returned.
  const addedFriendName =
    overview.friends.find((f) => f.owner.userId === added)?.owner.displayName ??
    addedName;
  const openWorkout = (id: string) =>
    router.push({ pathname: "/friend-workout/[id]", params: { id } });
  const openProfile = (userId: string) =>
    router.push({ pathname: "/friend/[userId]", params: { userId } });
  const reactionsFor = (list: readonly { ownerId: string }[]) =>
    reactionSummary(list, app.ownerId, overview.ownerNames);
  const reactions = view.reactions.filter((r) => !removedIds.has(r.reactorId));
  const activityItems = view.activity.items.filter(
    (i) => !removedIds.has(i.owner.userId),
  );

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
          onPress={() =>
            router.setParams({ added: undefined, addedName: undefined })
          }
        >
          <Text style={styles.bannerText}>
            You and {addedFriendName} are now friends
          </Text>
        </Pressable>
      ) : null}
      {friends.length === 0 ? (
        <EmptyState onAdd={() => router.push("/add-friend")} />
      ) : (
        <>
          <Segmented
            label="Friends view"
            value={tab}
            onChange={setTab}
            options={[
              { value: "overview", label: "Overview" },
              {
                value: "activity",
                label:
                  activityItems.length > 0
                    ? `Activity · ${activityItems.length}`
                    : "Activity",
              },
            ]}
          />
          {tab === "overview" ? (
            <>
              {live.length > 0 && <SectionTitle title="Training now" />}
              {live.map((f) => (
                <LiveRow
                  key={f.owner.userId}
                  friend={f}
                  nowMs={serverNowMs}
                  unit={app.weightUnit}
                  nameOf={nameOf}
                  reactions={reactionsFor}
                  onPress={openWorkout}
                  onReact={react}
                />
              ))}
              {reactions.length > 0 && (
                <>
                  <SectionTitle title="Reactions to your PRs" />
                  <IncomingReactions
                    reactions={reactions}
                    unit={app.weightUnit}
                    nowMs={serverNowMs}
                  />
                </>
              )}
              <SectionTitle title="This week" />
              <WeekStrip
                letters={dayLetters(overview.dayBoundariesMs)}
                friends={friends}
                onPress={openProfile}
              />
              <LinkRow
                title="Leaderboards"
                subtitle={boardSubtitle(
                  {
                    ...view.board,
                    entries: filterRankedEntries(
                      view.board.entries,
                      removedIds,
                    ),
                  },
                  app.ownerId,
                )}
                accessibilityHint="Ranks you and your friends"
                onPress={() => router.push("/leaderboards")}
              />
              <SectionTitle title="Friends" />
              {friends.map((f) => (
                <FriendRow
                  key={f.owner.userId}
                  friend={f}
                  nowMs={serverNowMs}
                  unit={app.weightUnit}
                  nameOf={nameOf}
                  reactions={reactionsFor}
                  onPress={openWorkout}
                  onProfile={() => openProfile(f.owner.userId)}
                  onReact={react}
                />
              ))}
            </>
          ) : (
            <ActivityList
              items={activityItems}
              nowMs={serverNowMs}
              unit={app.weightUnit}
              nameOf={nameOf}
              onPress={openWorkout}
            />
          )}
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

/** "You're 2nd of 3 this month", or a nudge when you haven't trained. */
function boardSubtitle(board: GroupActivityLeaderboard, selfId: Uuid) {
  const me = board.entries.find((e) => e.owner.userId === selfId);
  if (!me || me.workoutCount === 0)
    return `No workouts from you in the last ${board.days} days`;
  return `You're ${ordinal(me.rank)} of ${board.entries.length} in the last ${board.days} days`;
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

type Summarize = (
  list: readonly { ownerId: string }[],
) => ReturnType<typeof reactionSummary>;

/** A friend's PR sets, each with a one-tap reaction. */
function PrRows({
  friend,
  workoutId,
  prSets,
  unit,
  nameOf,
  reactions,
  onReact,
}: {
  friend: FriendOverview;
  workoutId: Uuid;
  prSets: readonly FriendPrSet[];
  unit: WeightUnit;
  nameOf: NameOf;
  reactions: Summarize;
  onReact: (target: ReactionTarget) => void;
}) {
  const styles = useStyles();
  const name = friend.owner.displayName;
  return prSets.map(({ set, exerciseId, reactions: list }) => {
    const exercise = exerciseId
      ? (nameOf(exerciseId) ?? "Unknown exercise")
      : null;
    const value = setValueLabel(set, unit);
    const label = [exercise, value].filter(Boolean).join(" ");
    return (
      <View key={set.id} style={styles.prRow}>
        {/* The name gives way before the numbers, which are the point. */}
        <View style={styles.prPill}>
          <Text style={styles.prTag}>PR</Text>
          {exercise && (
            <Text style={styles.prText} numberOfLines={1}>
              {exercise}
            </Text>
          )}
          {value ? <Text style={styles.prValue}>{value}</Text> : null}
        </View>
        <ReactionChip
          label={`${name}'s ${label} PR`}
          summary={reactions(list)}
          onPress={() =>
            onReact({
              targetOwnerId: friend.owner.userId,
              workoutId,
              setId: set.id,
            })
          }
        />
      </View>
    );
  });
}

function LiveRow({
  friend,
  nowMs,
  unit,
  nameOf,
  reactions,
  onPress,
  onReact,
}: {
  friend: FriendOverview;
  /** Server time, to match the workout's timestamps. */
  nowMs: number;
  unit: WeightUnit;
  nameOf: NameOf;
  reactions: Summarize;
  onPress: (workoutId: string) => void;
  onReact: (target: ReactionTarget) => void;
}) {
  const styles = useStyles();
  const { activity } = friend;
  if (activity.kind !== "training_now") return null;
  const name = friend.owner.displayName;
  const title = friend.liveWorkoutTitle?.trim() || null;
  const elapsed = elapsedLabel(Date.parse(activity.workout.startedAt), nowMs);
  const status = trainingNowLabel(activity, nameOf);
  return (
    <View style={styles.liveCard}>
      {/* The PR chips sit outside the button, like on the friend rows, so
          screen readers can reach them. */}
      <Pressable
        onPress={() => onPress(activity.workout.id)}
        accessibilityRole="button"
        accessibilityLabel={`${name} is training now${title ? `, ${title}` : ""}. ${status}`}
        accessibilityHint="Follow along live"
        style={({ pressed }) => [
          styles.summaryBlock,
          pressed && styles.pressed,
        ]}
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
        {title && (
          <Text style={styles.workoutTitle} numberOfLines={1}>
            {title}
          </Text>
        )}
        <Text style={styles.liveStatus}>{status}</Text>
      </Pressable>
      <PrRows
        friend={friend}
        workoutId={activity.workout.id}
        prSets={friend.livePrSets}
        unit={unit}
        nameOf={nameOf}
        reactions={reactions}
        onReact={onReact}
      />
      <Pressable
        onPress={() => onPress(activity.workout.id)}
        accessibilityRole="button"
        accessibilityLabel={`Follow ${name} live`}
        hitSlop={6}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Text style={styles.follow}>Follow along ›</Text>
      </Pressable>
    </View>
  );
}

/** "5,230 kg · 14 sets", with the volume in the viewer's unit. */
function totalsLine(summary: FriendWorkoutSummary, unit: WeightUnit) {
  return [
    volumeLabel(summary.totalVolumeG, unit),
    countLabel(summary.completedSetCount, "set"),
  ]
    .filter(Boolean)
    .join(" · ");
}

function FriendRow({
  friend,
  nowMs,
  unit,
  nameOf,
  reactions,
  onPress,
  onProfile,
  onReact,
}: {
  friend: FriendOverview;
  nowMs: number;
  /** The viewer's unit, so a friend's PR reads in the weights you think in. */
  unit: WeightUnit;
  nameOf: NameOf;
  reactions: Summarize;
  onPress: (workoutId: string) => void;
  onProfile: () => void;
  onReact: (target: ReactionTarget) => void;
}) {
  const styles = useStyles();
  const { lastWorkout } = friend;
  const name = friend.owner.displayName;
  const head = (
    <Pressable
      onPress={onProfile}
      accessibilityRole="button"
      accessibilityLabel={`${name}'s profile`}
      accessibilityHint="Shows their streak, records and every workout"
      style={({ pressed }) => [styles.headRow, pressed && styles.pressed]}
    >
      <Avatar name={name} size={36} />
      <View style={styles.nameBlock}>
        <Text style={styles.nameText} numberOfLines={1}>
          {name}
        </Text>
        {!lastWorkout &&
          (friend.activity.kind === "training_now" ? (
            <Text style={styles.liveNote}>First workout in progress</Text>
          ) : (
            <Text style={styles.muted}>No workouts yet</Text>
          ))}
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
  if (!lastWorkout) return <Card>{head}</Card>;
  const meta = [
    whenLabel(Date.parse(lastWorkout.workout.startedAt), nowMs),
    durationLabel(lastWorkout.durationMs),
  ]
    .filter(Boolean)
    .join(" · ");
  const title = lastWorkout.workout.title.trim() || "Workout";
  const notes = noteText(lastWorkout.workout.notes);
  const shown = lastWorkout.exercises.slice(0, SUMMARY_LINES);
  const hidden = lastWorkout.exercises.length - shown.length;
  return (
    <Card>
      {head}
      {/* Only the summary opens the workout. The PR rows sit beside it, not
          inside it: an accessible Pressable merges its children into one
          screen-reader element, which would hide the reaction chips. */}
      <Pressable
        onPress={() => onPress(lastWorkout.workout.id)}
        accessibilityRole="button"
        accessibilityLabel={`${name}, last workout ${title}, ${meta}`}
        accessibilityHint="Shows every set"
        style={({ pressed }) => [
          styles.summaryBlock,
          styles.lastWorkout,
          pressed && styles.pressed,
        ]}
      >
        <View style={styles.titleRow}>
          <Text style={styles.workoutTitle} numberOfLines={1}>
            {title}
          </Text>
          {meta ? <Text style={styles.meta}>{meta}</Text> : null}
        </View>
        <Text style={styles.totals}>{totalsLine(lastWorkout, unit)}</Text>
        <TagRow labels={muscleTags(lastWorkout.primaryMuscles)} />
        {notes && <Note text={notes} numberOfLines={2} />}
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
      <PrRows
        friend={friend}
        workoutId={lastWorkout.workout.id}
        prSets={lastWorkout.prSets}
        unit={unit}
        nameOf={nameOf}
        reactions={reactions}
        onReact={onReact}
      />
    </Card>
  );
}

interface ReactionGroup {
  setId: Uuid;
  first: IncomingReaction;
  names: string[];
}

/** Reactions on the same set, newest set first, so three claps make one row. */
function groupReactions(list: readonly IncomingReaction[]): ReactionGroup[] {
  const bySet = new Map<Uuid, ReactionGroup>();
  for (const r of list) {
    const name = r.displayName?.trim() || "Friend";
    const g = bySet.get(r.setId);
    if (g) g.names.push(name);
    else bySet.set(r.setId, { setId: r.setId, first: r, names: [name] });
  }
  return [...bySet.values()];
}

/** Friends' 👏 on your own PR sets, newest first (readIncomingReactions). */
function IncomingReactions({
  reactions,
  unit,
  nowMs,
}: {
  reactions: readonly IncomingReaction[];
  unit: WeightUnit;
  nowMs: number;
}) {
  const styles = useStyles();
  const [all, setAll] = useState(false);
  const groups = groupReactions(reactions);
  const shown = all ? groups : groups.slice(0, REACTIONS_SHOWN);
  return (
    <Card>
      {shown.map(({ setId, first, names }) => {
        const value = setValueLabel(
          {
            weightG: first.weightG,
            reps: first.reps,
            durationS: null,
            distanceM: null,
          },
          unit,
        );
        const exercise = first.exerciseName ?? "Unknown exercise";
        const what = [exercise, value].filter(Boolean).join(" ");
        const kind = first.prKinds[0];
        const when = whenLabel(
          Date.parse(first.updatedAt ?? first.workoutStartedAt),
          nowMs,
        );
        const who = namesLabel(names);
        return (
          <View
            key={setId}
            style={styles.reactionRow}
            accessible
            accessibilityLabel={`${who} reacted to your ${what}${kind ? ` ${prKindLabel(kind)}` : ""}`}
          >
            <Text style={styles.reactionIcon}>👏</Text>
            <View style={styles.reactionBody}>
              <Text style={styles.reactionText} numberOfLines={2}>
                <Text style={styles.reactionWho}>{who}</Text> reacted to your{" "}
                {exercise}
              </Text>
              <Text style={styles.meta} numberOfLines={1}>
                {[
                  [kind ? prKindLabel(kind) : null, value]
                    .filter(Boolean)
                    .join(" "),
                  first.workoutTitle.trim() || "Workout",
                  when,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
          </View>
        );
      })}
      {groups.length > REACTIONS_SHOWN && (
        <Button
          kind="plain"
          label={all ? "Show fewer" : `Show all ${groups.length}`}
          onPress={() => setAll((a) => !a)}
        />
      )}
    </Card>
  );
}

/** Finished workouts across friends, newest first, from the last two weeks only. */
function ActivityList({
  items,
  nowMs,
  unit,
  nameOf,
  onPress,
}: {
  items: RecentFriendActivity["items"];
  nowMs: number;
  unit: WeightUnit;
  nameOf: NameOf;
  onPress: (workoutId: string) => void;
}) {
  const styles = useStyles();
  if (items.length === 0)
    return (
      <Card>
        <Text style={styles.emptyTitle}>Quiet two weeks</Text>
        <Text style={styles.muted}>
          No friend has finished a workout in the last {ACTIVITY_DAYS} days.
        </Text>
      </Card>
    );
  return (
    <>
      {items.map(({ owner, summary }) => {
        const title = summary.workout.title.trim() || "Workout";
        const when = whenLabel(Date.parse(summary.workout.startedAt), nowMs);
        const top = summary.exercises
          .slice(0, 2)
          .map((e) => nameOf(e.exerciseId) ?? "Unknown exercise");
        const more = summary.exercises.length - top.length;
        return (
          <Pressable
            key={summary.workout.id}
            onPress={() => onPress(summary.workout.id)}
            accessibilityRole="button"
            accessibilityLabel={`${owner.displayName}, ${title}, ${when ?? ""}, ${totalsLine(summary, unit)}`}
            accessibilityHint="Shows every set"
            style={({ pressed }) => [
              styles.activityRow,
              pressed && styles.pressed,
            ]}
          >
            <Avatar name={owner.displayName} size={36} />
            <View style={styles.activityBody}>
              <View style={styles.titleRow}>
                <Text style={styles.activityName} numberOfLines={1}>
                  {owner.displayName}
                  <Text style={styles.muted}> · {title}</Text>
                </Text>
                {when ? <Text style={styles.meta}>{when}</Text> : null}
              </View>
              <Text style={styles.totals}>
                {[totalsLine(summary, unit), durationLabel(summary.durationMs)]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {top.length > 0 && (
                <Text style={styles.muted} numberOfLines={1}>
                  {top.join(", ")}
                  {more > 0 ? ` and ${more} more` : ""}
                </Text>
              )}
              {summary.prSets.length > 0 && (
                <Text style={styles.prCount}>
                  {countLabel(summary.prSets.length, "PR")}
                </Text>
              )}
            </View>
          </Pressable>
        );
      })}
      <Text style={styles.footnote}>
        Workouts from the last {ACTIVITY_DAYS} days. Open a friend's profile for
        their full history.
      </Text>
    </>
  );
}

/** Who trained on which day, oldest day first (`localDayBoundaries`, today last). */
function WeekStrip({
  letters,
  friends,
  onPress,
}: {
  letters: string[];
  friends: FriendOverview[];
  onPress: (userId: string) => void;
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
        <Pressable
          key={f.owner.userId}
          style={({ pressed }) => [styles.stripRow, pressed && styles.pressed]}
          onPress={() => onPress(f.owner.userId)}
          accessibilityRole="button"
          accessibilityLabel={`${f.owner.displayName} trained ${f.trainedDays.filter(Boolean).length} of the last ${f.trainedDays.length} days`}
          accessibilityHint="Opens their profile"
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
        </Pressable>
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
  nameBlock: { flex: 1, gap: 2 },
  name: { flex: 1, fontSize: 18, fontWeight: "600" },
  nameText: { fontSize: 18, fontWeight: "600" },
  liveNote: { color: c.success, fontSize: 14, fontWeight: "600" },
  chevron: { fontSize: 24, color: c.muted, marginTop: -2 },
  meta: { color: c.muted, fontSize: 14, fontVariant: ["tabular-nums"] },
  liveCard: {
    borderRadius: 16,
    padding: 16,
    gap: 8,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.success,
  },
  liveStatus: { fontSize: 16 },
  follow: { color: c.primary, fontSize: 15, fontWeight: "600" },
  titleRow: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  workoutTitle: { flex: 1, fontSize: 17, fontWeight: "700" },
  totals: { fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  summary: { fontSize: 15 },
  summaryBlock: { gap: 8 },
  lastWorkout: {
    borderTopWidth: 1,
    borderTopColor: c.secondary,
    paddingTop: 12,
    marginTop: 4,
  },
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
  prValue: { fontSize: 14, fontWeight: "800", fontVariant: ["tabular-nums"] },
  prCount: { fontSize: 13, fontWeight: "700", color: c.primary },
  reactionRow: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  reactionIcon: { fontSize: 22, lineHeight: 28 },
  reactionBody: { flex: 1, gap: 2 },
  reactionText: { fontSize: 15 },
  reactionWho: { fontWeight: "700" },
  activityRow: {
    flexDirection: "row",
    gap: 12,
    borderRadius: 16,
    padding: 14,
    backgroundColor: c.surface,
  },
  activityBody: { flex: 1, gap: 4 },
  activityName: { flex: 1, fontSize: 16, fontWeight: "600" },
  footnote: {
    color: c.muted,
    fontSize: 13,
    textAlign: "center",
    paddingHorizontal: 16,
    marginTop: 4,
  },
  stripRow: { flexDirection: "row", alignItems: "center", minHeight: 28 },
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
