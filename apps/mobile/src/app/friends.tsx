import {
  type FriendBodies,
  type FriendOverview,
  type FriendPrSet,
  type FriendsOverview,
  type FriendWorkoutSummary,
  type GroupActivityLeaderboard,
  type IncomingActivity,
  type RecentFriendActivity,
  readFriendBodies,
  readFriendsOverview,
  readGroupActivityLeaderboard,
  readIncomingActivity,
  readRecentFriendActivity,
  resolveExerciseName,
  type SqlDatabase,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  AppState,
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
import { UnpostedComments } from "@/friends/comments";
import {
  Avatar,
  Button,
  Card,
  LinkRow,
  LiveDot,
  Note,
  ReactionChip,
  ReactionPicker,
  SectionTitle,
  TagRow,
} from "@/friends/components";
import { seedFakeFriends } from "@/friends/dev-seed";
import { FriendsFloor } from "@/friends/friends-floor";
import {
  dayLetters,
  durationLabel,
  elapsedLabel,
  reactionSummary,
  setsLabel,
  setValueLabel,
  spokenSetValue,
  trainingNowLabel,
  whenLabel,
} from "@/friends/logic";
import { OnYourWorkouts } from "@/friends/on-your-workouts";
import { PairStage } from "@/friends/pair-stage";
import {
  countLabel,
  filterRankedEntries,
  muscleTags,
  noteText,
  ordinal,
  volumeLabel,
} from "@/friends/stats";
import { useUnposted } from "@/friends/unposted";
import { useIsLive } from "@/friends/use-is-live";
import { currentMonth, groupTitle } from "@/recap/logic";
import { COME_BACK, notifyFailure } from "@/settings/failure";
import { Haptic } from "@/ui/haptic";
import { headerHasGutter } from "@/ui/header-title";
import { Icon } from "@/ui/icon";
import { useLargeText, useTextScale } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { ScreenTitle } from "@/ui/screen-title";
import { Segmented } from "@/ui/segmented";
import { useTabRoom } from "@/ui/tab-room";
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
const LEADERBOARD_DAYS = 30;

type NameOf = (exerciseId: string) => string | undefined;
type Tab = "overview" | "activity";

interface Loaded {
  overview: FriendsOverview;
  bodies: FriendBodies;
  incoming: IncomingActivity;
  activity: RecentFriendActivity;
  board: GroupActivityLeaderboard;
  nowMs: number;
  /** `sync.liveData.era()` when this was read. */
  era: number | null;
}

/** What others left on your workouts, with every new one, since leaving the screen marks them all as seen. */
async function readAllNew(db: SqlDatabase, ownerId: Uuid) {
  const latest = await readIncomingActivity(db, { ownerId });
  return latest.unreadCount > latest.items.length
    ? readIncomingActivity(db, { ownerId, limit: latest.unreadCount })
    : latest;
}

/** The friends screen (docs/ARCHITECTURE.md, "Friends screen (instead of a feed)"). Reads only the local database, which pull fills. */
export default function FriendsScreen() {
  const styles = useStyles();
  const c = useColors();
  const room = useTabRoom();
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
    const era = app.sync.liveData.era();
    const ticket = ++latest.current;
    const readLanded = beginFriendsRead(app.sync);
    // Each read adds the stored server clock offset for its time windows.
    return app.store
      .read(async (db) => ({
        overview: await readFriendsOverview(db, { nowMs }),
        bodies: await readFriendBodies(db, { nowMs }),
        incoming: await readAllNew(db, app.ownerId),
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
          setView({ ...read, nowMs, era });
          // Same tick as the new view, so a caught-up friend is never shown
          // from the read before.
          readLanded();
        },
        (e: unknown) => {
          if (failing.current || !mounted.current || ticket !== latest.current)
            return;
          failing.current = true;
          notifyFailure("Couldn't load friends", e, COME_BACK);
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
  const unposted = useUnposted();
  const isLive = useIsLive(view?.era ?? null);

  const onRefresh = () => {
    Haptic.tick();
    setRefreshing(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .then(refresh)
      .finally(() => {
        if (mounted.current) setRefreshing(false);
      });
  };

  const scale = useTextScale();
  const header = (
    <ScreenTitle
      title="Friends"
      beside={90 * scale}
      headerRight={renderAddFriendButton}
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
  const training = friends.filter((f) => f.activity.kind === "training_now");
  // Friends' timestamps come from server time, so "Today" and elapsed time
  // compare against server time too.
  const serverNowMs = nowMs + overview.serverClockOffsetMs;
  const month = currentMonth(serverNowMs);
  // The pulled name, once it arrives, is newer than the one the accept returned.
  const addedFriendName =
    overview.friends.find((f) => f.owner.userId === added)?.owner.displayName ??
    addedName;
  const openWorkout = (id: string) =>
    router.push({ pathname: "/friend-workout/[id]", params: { id } });
  const openProfile = (userId: string) =>
    router.push({ pathname: "/friend/[userId]", params: { userId } });
  const reactionsFor: Summarize = (list) =>
    reactionSummary(list, app.ownerId, overview.ownerNames);
  const activityItems = view.activity.items.filter(
    (i) => !removedIds.has(i.owner.userId),
  );

  return (
    <ScrollView
      contentContainerStyle={[
        styles.screen,
        room > 0 && { paddingBottom: room },
      ]}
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
          haptic="tap"
          feedback="dim"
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
      {unposted.length > 0 && (
        <View>
          <SectionTitle title="Not posted" />
          <Text role="small">
            These didn't get there. The workout went private, was deleted, or
            you're no longer friends.
          </Text>
          <UnpostedComments items={unposted} />
        </View>
      )}
      {friends.length === 0 ? (
        <EmptyState onAdd={() => router.push("/add-friend")} />
      ) : (
        <>
          <FriendsFloor
            friends={friends}
            bodies={view.bodies}
            selfId={app.ownerId}
            unit={app.weightUnit}
            isLive={isLive}
            onWorkout={openWorkout}
            onProfile={openProfile}
          />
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
                    ? `Activity ${activityItems.length}`
                    : "Activity",
              },
            ]}
          />
          {tab === "overview" ? (
            <>
              <OnYourWorkouts
                activity={view.incoming}
                unit={app.weightUnit}
                nowMs={serverNowMs}
                marksSeen
              />
              {training.length > 0 && (
                <SectionTitle
                  title={isLive ? "Training now" : "Last seen training"}
                />
              )}
              {training.map((f) => (
                <LiveRow
                  key={f.owner.userId}
                  friend={f}
                  isLive={isLive}
                  nowMs={serverNowMs}
                  unit={app.weightUnit}
                  nameOf={nameOf}
                  reactions={reactionsFor}
                  onPress={openWorkout}
                  onReact={react}
                />
              ))}
              <SectionTitle title="This week" />
              <WeekStrip
                letters={dayLetters(overview.dayBoundariesMs)}
                friends={friends}
                onPress={openProfile}
              />
              <View>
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
                <View style={styles.joined}>
                  <LinkRow
                    title={groupTitle(month, serverNowMs)}
                    accessibilityHint="Shows what you and your friends did"
                    onPress={() =>
                      router.push({
                        pathname: "/recap/group",
                        params: { year: month.year, month: month.month },
                      })
                    }
                  />
                </View>
              </View>
              <SectionTitle title="Friends" />
              {friends.map((f) => (
                <FriendRow
                  key={f.owner.userId}
                  friend={f}
                  isLive={isLive}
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
  const router = useRouter();
  return (
    <Button
      label="Add friend"
      kind="plain"
      flush={headerHasGutter}
      onPress={() => router.push("/add-friend")}
    />
  );
}

function EmptyState({ onAdd }: { onAdd: () => void }) {
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      <PairStage them={null} height={280} scrolls />
      <Text role="heading">No friends yet</Text>
      <Text role="small">
        Invite a friend to see when they train, follow their sets live and react
        to their workouts.
      </Text>
      <Button label="Invite a friend" kind="primary" onPress={onAdd} />
    </View>
  );
}

type Summarize = (
  list: Parameters<typeof reactionSummary>[0],
) => ReturnType<typeof reactionSummary>;

/** A friend's PR sets, each with its reactions. */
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
  const [open, setOpen] = useState<Uuid | null>(null);
  const name = friend.owner.displayName;
  return prSets.map(({ set, exerciseId, reactions: list }) => {
    const exercise = exerciseId
      ? (nameOf(exerciseId) ?? "Unknown exercise")
      : null;
    const value = setValueLabel(set, unit);
    const label = [exercise, spokenSetValue(set, unit)]
      .filter(Boolean)
      .join(" ");
    const summary = reactions(list);
    return (
      <View key={set.id}>
        <View style={styles.prRow}>
          {/* The name gives way before the numbers, which are the point. */}
          <Text style={styles.prText} accessibilityLabel={`New best ${label}`}>
            New best {exercise}
            {value ? <Text style={styles.prValue}> {value}</Text> : null}
          </Text>
          <ReactionChip
            label={`${name}'s ${label} PR`}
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
                targetOwnerId: friend.owner.userId,
                workoutId,
                setId: set.id,
                emoji,
              });
            }}
          />
        )}
      </View>
    );
  });
}

function LiveRow({
  friend,
  isLive,
  nowMs,
  unit,
  nameOf,
  reactions,
  onPress,
  onReact,
}: {
  friend: FriendOverview;
  /** False when this may be out of date, so it doesn't say they're training now. */
  isLive: boolean;
  /** Server time, to match the workout's timestamps. */
  nowMs: number;
  unit: WeightUnit;
  nameOf: NameOf;
  reactions: Summarize;
  onPress: (workoutId: string) => void;
  onReact: (target: ReactionTarget) => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const { activity } = friend;
  if (activity.kind !== "training_now") return null;
  const name = friend.owner.displayName;
  const title = friend.liveWorkoutTitle?.trim() || null;
  const elapsed =
    isLive && elapsedLabel(Date.parse(activity.workout.startedAt), nowMs);
  const status = trainingNowLabel(activity, nameOf, isLive);
  return (
    <View style={styles.liveCard}>
      {/* The PR chips sit outside the button, like on the friend rows, so
          screen readers can reach them. */}
      <Pressable
        feedback="dim"
        onPress={() => onPress(activity.workout.id)}
        accessibilityRole="button"
        accessibilityLabel={`${name}${isLive ? " is training now" : ", last seen training"}${title ? `, ${title}` : ""}. ${status}`}
        accessibilityHint={isLive ? "Follow along live" : "Shows every set"}
        style={styles.summaryBlock}
      >
        <View style={styles.headRow}>
          {isLive && <LiveDot />}
          <Text style={styles.name} numberOfLines={large ? undefined : 1}>
            {name}
          </Text>
          {/* Both say "Just started" in a workout's first minute with no sets. */}
          {elapsed && elapsed !== status && (
            <Text style={styles.meta}>{elapsed}</Text>
          )}
        </View>
        <Text role="small">{[title, status].filter(Boolean).join(", ")}</Text>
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
      <View style={styles.followRow}>
        <Button
          haptic="none"
          label="Follow along"
          accessibilityLabel={
            isLive ? `Follow ${name} live` : `Follow along with ${name}`
          }
          onPress={() => onPress(activity.workout.id)}
        />
      </View>
    </View>
  );
}

/** "5,230 kg, 14 sets", with the volume in the viewer's unit. */
function totalsLine(summary: FriendWorkoutSummary, unit: WeightUnit) {
  return [
    volumeLabel(summary.totalVolumeG, unit),
    countLabel(summary.completedSetCount, "set"),
  ]
    .filter(Boolean)
    .join(", ");
}

function FriendRow({
  friend,
  isLive,
  nowMs,
  unit,
  nameOf,
  reactions,
  onPress,
  onProfile,
  onReact,
}: {
  friend: FriendOverview;
  isLive: boolean;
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
  const large = useLargeText();
  const { lastWorkout } = friend;
  const name = friend.owner.displayName;
  const head = (
    <Pressable
      feedback="dim"
      onPress={onProfile}
      accessibilityRole="button"
      accessibilityLabel={`${name}'s profile`}
      accessibilityHint="Shows their streak, records and every workout"
      style={styles.headRow}
    >
      <Avatar name={name} size={36} />
      <View style={styles.nameBlock}>
        <Text style={styles.nameText} numberOfLines={large ? undefined : 1}>
          {name}
        </Text>
        {!lastWorkout &&
          (friend.activity.kind === "training_now" ? (
            <Text style={styles.liveNote}>
              {isLive ? "First workout in progress" : "First workout started"}
            </Text>
          ) : (
            <Text role="small">No workouts yet</Text>
          ))}
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  );
  if (!lastWorkout) return <Card>{head}</Card>;
  const meta = [
    whenLabel(Date.parse(lastWorkout.workout.startedAt), nowMs),
    durationLabel(lastWorkout.durationMs),
  ]
    .filter(Boolean)
    .join(", ");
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
        feedback="dim"
        onPress={() => onPress(lastWorkout.workout.id)}
        accessibilityRole="button"
        accessibilityLabel={`${name}, last workout ${title}, ${meta}`}
        accessibilityHint="Shows every set"
        style={[styles.summaryBlock, styles.lastWorkout]}
      >
        <View style={[styles.titleRow, large && styles.titleRowLarge]}>
          <Text
            style={[styles.workoutTitle, large ? styles.wide : styles.even]}
            numberOfLines={large ? undefined : 1}
          >
            {title}
          </Text>
          {meta ? <Text role="small">{meta}</Text> : null}
        </View>
        <Text role="small">{totalsLine(lastWorkout, unit)}</Text>
        <TagRow labels={muscleTags(lastWorkout.primaryMuscles)} />
        {notes && <Note text={notes} numberOfLines={2} />}
        {shown.map((e) => (
          <Text key={e.entryId} role="small">
            {setsLabel(e.completedSetCount, e.exerciseId, nameOf)}
          </Text>
        ))}
        {hidden > 0 && (
          <Text role="small">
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
  const large = useLargeText();
  if (items.length === 0)
    return (
      <View style={styles.empty}>
        <Text role="heading">Quiet two weeks</Text>
        <Text role="small">
          No friend has finished a workout in the last {ACTIVITY_DAYS} days.
        </Text>
      </View>
    );
  return (
    <>
      {items.map(({ owner, summary }, i) => {
        const title = summary.workout.title.trim() || "Workout";
        const when = whenLabel(Date.parse(summary.workout.startedAt), nowMs);
        const top = summary.exercises
          .slice(0, 2)
          .map((e) => nameOf(e.exerciseId) ?? "Unknown exercise");
        const more = summary.exercises.length - top.length;
        return (
          <Pressable
            feedback="dim"
            key={summary.workout.id}
            onPress={() => onPress(summary.workout.id)}
            accessibilityRole="button"
            accessibilityLabel={`${owner.displayName}, ${title}, ${when ?? ""}, ${totalsLine(summary, unit)}`}
            accessibilityHint="Shows every set"
            style={[styles.activityRow, i > 0 && styles.divider]}
          >
            <Avatar name={owner.displayName} size={36} />
            <View style={styles.activityBody}>
              <View style={[styles.titleRow, large && styles.titleRowLarge]}>
                <Text
                  style={[
                    styles.activityName,
                    large ? styles.wide : styles.even,
                  ]}
                  numberOfLines={large ? undefined : 1}
                >
                  {owner.displayName}
                  <Text style={styles.muted}>, {title}</Text>
                </Text>
                {when ? <Text role="small">{when}</Text> : null}
              </View>
              <Text role="small">
                {[totalsLine(summary, unit), durationLabel(summary.durationMs)]
                  .filter(Boolean)
                  .join(", ")}
              </Text>
              {top.length > 0 && (
                <Text role="small" numberOfLines={large ? undefined : 1}>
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
      <Text role="small" style={styles.footnote}>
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
  const large = useLargeText();
  return (
    <View style={styles.strip}>
      <View
        style={styles.stripRow}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        {!large && <View style={styles.stripName} />}
        {letters.map((l, i) => (
          <Text
            // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
            key={i}
            role="minimum"
            style={[styles.cell, i === today && styles.today]}
          >
            {l}
          </Text>
        ))}
      </View>
      {friends.map((f) => (
        <Pressable
          feedback="dim"
          key={f.owner.userId}
          style={[styles.stripRow, large && styles.stripRowLarge]}
          onPress={() => onPress(f.owner.userId)}
          accessibilityRole="button"
          accessibilityLabel={`${f.owner.displayName} trained ${f.trainedDays.filter(Boolean).length} of the last ${f.trainedDays.length} days`}
          accessibilityHint="Opens their profile"
        >
          <Text
            style={[styles.stripNameText, large && styles.stripNameLarge]}
            numberOfLines={large ? undefined : 1}
          >
            {f.owner.displayName}
          </Text>
          <View style={[styles.stripDays, !large && styles.stripDaysBeside]}>
            {f.trainedDays.map((trained, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
              <View key={i} style={styles.cellBox}>
                {/* Not collapsable, so a day that fills in later keeps its radius (see AppTabBar). */}
                <View
                  collapsable={false}
                  style={[styles.day, trained && styles.dayOn]}
                />
              </View>
            ))}
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { paddingHorizontal: 16, paddingTop: 12, gap: 12, paddingBottom: 32 },
  muted: { color: c.muted, fontSize: 14 },
  banner: {
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: c.surface,
  },
  bannerText: { fontWeight: "600" },
  empty: { gap: 12, paddingVertical: 12, alignItems: "flex-start" },
  headRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  nameBlock: { flex: 1, gap: 2 },
  name: { flex: 1, fontWeight: "600" },
  nameText: { fontWeight: "600" },
  liveNote: { fontSize: 14, fontWeight: "600" },
  meta: { color: c.muted, fontSize: 14 },
  liveCard: {
    paddingBottom: 12,
    gap: 8,
    borderBottomWidth: 1,
    borderColor: c.line,
  },
  followRow: { alignItems: "flex-start" },
  // Large text puts what follows a title on its own line.
  titleRowLarge: { flexWrap: "wrap" },
  wide: { flexGrow: 1, flexShrink: 1 },
  even: { flex: 1 },
  titleRow: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  workoutTitle: { fontWeight: "600" },
  summaryBlock: { gap: 4 },
  lastWorkout: { paddingTop: 4 },
  prRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  prText: { flex: 1, fontSize: 14 },
  prValue: { fontWeight: "600" },
  prCount: { fontSize: 14, fontWeight: "600" },
  divider: { borderTopWidth: 1, borderColor: c.line },
  activityRow: { flexDirection: "row", gap: 12, paddingVertical: 12 },
  activityBody: { flex: 1, gap: 2 },
  activityName: { fontWeight: "600" },
  // Two rows share the line between them.
  joined: { marginTop: -1 },
  footnote: { textAlign: "center", paddingHorizontal: 16, marginTop: 4 },
  strip: { gap: 6 },
  stripRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 32,
    gap: 4,
  },
  stripName: { width: 80 },
  stripNameText: { width: 80, fontSize: 14, paddingRight: 8 },
  // Large text puts the name above its days.
  stripRowLarge: { flexDirection: "column", alignItems: "stretch" },
  stripNameLarge: { width: "auto", paddingRight: 0 },
  stripDays: { flexDirection: "row", gap: 4 },
  stripDaysBeside: { flex: 1 },
  cell: { flex: 1, textAlign: "center" },
  today: { color: c.text, fontWeight: "600" },
  cellBox: { flex: 1 },
  // Rest days stay blank (UI v1 spec, "Friends").
  day: { height: 24, borderRadius: 8 },
  dayOn: { backgroundColor: c.accent },
}));
