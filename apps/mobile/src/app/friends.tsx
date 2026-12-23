import {
  type FriendOverview,
  type FriendsOverview,
  type GroupActivityLeaderboard,
  type RecentFriendActivity,
  readFriendsOverview,
  readGroupActivityLeaderboard,
  readRecentFriendActivity,
  resolveExerciseName,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, RefreshControl, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import {
  beginFriendsRead,
  type ReactionTarget,
  useHiddenFriends,
  useToggleReaction,
} from "@/friends/actions";
import { LiveDot } from "@/friends/components";
import {
  dayLetters,
  elapsedLabel,
  reactionSummary,
  trainingNowLabel,
  whenLabel,
} from "@/friends/logic";
import { Record } from "@/friends/record";
import {
  countLabel,
  filterRankedEntries,
  ordinal,
  volumeLabel,
} from "@/friends/stats";
import { Glyph } from "@/iron/glyph";
import { Detents, IconButton, Screen } from "@/iron/kit";
import { bare } from "@/iron/load";
import { Missing, Reading } from "@/iron/missing";
import { Pucks, WorkoutRow } from "@/iron/parts";
import { BarSide, type PegSet, Pegs } from "@/iron/pegs";
import { readPegs } from "@/iron/read-pegs";
import { useStage } from "@/iron/use-stage";
import { notify } from "@/settings/confirm";
import { Text, themedStyles, useColors } from "@/ui/theme";

// "Training now" ends 3 hours after a friend's last activity, elapsed time
// counts minutes, and day labels change at midnight, so the screen re-reads
// this often while it's visible.
const CLOCK_REFRESH_MS = 30_000;
// The activity list looks back this far and stops at this many workouts, so
// it stays a short catch-up, not a feed to scroll forever.
const ACTIVITY_DAYS = 14;
const ACTIVITY_LIMIT = 20;
const LEADERBOARD_DAYS = 30;

type NameOf = (exerciseId: string) => string | undefined;
type Tab = "lifters" | "workouts";

interface Loaded {
  overview: FriendsOverview;
  activity: RecentFriendActivity;
  board: GroupActivityLeaderboard;
  pegs: { [id: Uuid]: PegSet[][] };
  nowMs: number;
}

/**
 * Who's lifting, and what's on their bar. (docs/ARCHITECTURE.md, "Friends screen (instead of a feed)"). Reads only the local database, which pull fills.
 */
export default function FriendsScreen() {
  const styles = useStyles();
  useStage();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  // Set by the invite screen after accepting, so the confirmation shows here.
  const { added } = useLocalSearchParams<{ added?: string }>();
  const [view, setView] = useState<Loaded | null>(null);
  const [tab, setTab] = useState<Tab>("lifters");
  const [refreshing, setRefreshing] = useState(false);

  // Reads repeat on a timer, so a read that keeps failing alerts once, not every tick.
  const failing = useRef(false);
  const loaded = useRef(false);
  const [error, setError] = useState<string | null>(null);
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
      .read(async (db) => {
        const overview = await readFriendsOverview(db, { nowMs });
        const activity = await readRecentFriendActivity(db, {
          nowMs,
          days: ACTIVITY_DAYS,
          limit: ACTIVITY_LIMIT,
        });
        return {
          overview,
          activity,
          pegs: await readPegs(db, [
            ...new Set([
              ...overview.friends.flatMap((f) => [
                ...(f.activity.kind === "training_now"
                  ? [f.activity.workout.id]
                  : []),
                ...(f.lastWorkout ? [f.lastWorkout.workout.id] : []),
              ]),
              ...activity.items.map((i) => i.summary.workout.id),
            ]),
          ]),
          board: await readGroupActivityLeaderboard(db, {
            nowMs,
            days: LEADERBOARD_DAYS,
          }),
        };
      })
      .then(
        (read) => {
          if (!mounted.current || ticket !== latest.current) return;
          failing.current = false;
          loaded.current = true;
          setError(null);
          setView({ ...read, nowMs });
          // Same tick as the new view, so a caught-up friend is never shown
          // from the read before.
          readLanded();
        },
        (e: unknown) => {
          if (failing.current || !mounted.current || ticket !== latest.current)
            return;
          failing.current = true;
          setError(String(e));
          if (loaded.current) notify("Couldn't load friends", String(e));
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

  const add = (
    <>
      <IconButton
        glyph="podium"
        label={
          view
            ? boardLabel(view.board, removedIds, app.ownerId)
            : "Leaderboards"
        }
        onPress={() => router.push("/leaderboards")}
      />
      <IconButton
        glyph="plus"
        label="Add friend"
        onPress={() => router.push("/add-friend")}
      />
    </>
  );
  if (!view)
    return (
      <Screen title="Friends" right={add}>
        <Reading what="friends" error={error} onRetry={() => void refresh()} />
      </Screen>
    );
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
  const live = (f: FriendOverview) => f.activity.kind === "training_now";
  const sorted = [...friends.filter(live), ...friends.filter((f) => !live(f))];
  // Friends' timestamps come from server time, so "Today" and elapsed time
  // compare against server time too.
  const serverNowMs = nowMs + overview.serverClockOffsetMs;
  const openWorkout = (id: string) =>
    router.push({ pathname: "/friend-workout/[id]", params: { id } });
  const items = view.activity.items.filter(
    (i) => !removedIds.has(i.owner.userId),
  );
  if (friends.length === 0)
    return (
      <Screen title="Friends" right={add}>
        <Missing
          bare="tag"
          title="Nobody here yet"
          action="Add friend"
          onAction={() => router.push("/add-friend")}
        />
      </Screen>
    );
  return (
    <Screen
      title="Friends"
      right={add}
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
      {added ? (
        <Pressable
          style={styles.added}
          accessibilityRole="button"
          accessibilityLabel={`You and ${added} are now friends`}
          accessibilityHint="Dismisses this message"
          onPress={() => router.setParams({ added: undefined })}
        >
          <Glyph name="link" size={26} color={c.onPrimary} />
          <Text style={styles.addedText}>{added}</Text>
        </Pressable>
      ) : null}
      <Detents
        label="Show"
        value={tab}
        onChange={setTab}
        options={[
          { value: "lifters", label: "Lifters", glyph: "people" },
          { value: "workouts", label: "Workouts", glyph: "history" },
        ]}
      />
      {tab === "lifters"
        ? sorted.map((f) => (
            <Lifter
              key={f.owner.userId}
              friend={f}
              pegs={view.pegs}
              letters={dayLetters(overview.dayBoundariesMs)}
              nowMs={serverNowMs}
              unit={app.weightUnit}
              nameOf={nameOf}
              summarize={(list) =>
                reactionSummary(list, app.ownerId, overview.ownerNames)
              }
              onWorkout={openWorkout}
              onProfile={() =>
                router.push({
                  pathname: "/friend/[userId]",
                  params: { userId: f.owner.userId },
                })
              }
              onReact={react}
            />
          ))
        : items.map(({ owner, summary }) => {
            const title = summary.workout.title.trim() || "Workout";
            const when = whenLabel(
              Date.parse(summary.workout.startedAt),
              serverNowMs,
            );
            return (
              <WorkoutRow
                key={summary.workout.id}
                pegs={view.pegs[summary.workout.id] ?? []}
                who={owner.displayName}
                title={title}
                when={when}
                value={null}
                prCount={summary.prSets.length}
                unit={app.weightUnit}
                onPress={() => openWorkout(summary.workout.id)}
                accessibilityLabel={[
                  owner.displayName,
                  title,
                  when,
                  countLabel(summary.completedSetCount, "set"),
                  volumeLabel(summary.totalVolumeG, app.weightUnit),
                  summary.prSets.length > 0 &&
                    countLabel(summary.prSets.length, "PR"),
                ]
                  .filter(Boolean)
                  .join(", ")}
              />
            );
          })}
      {tab === "workouts" && items.length === 0 && (
        <Text style={styles.quiet}>Quiet for {ACTIVITY_DAYS} days</Text>
      )}
    </Screen>
  );
}

function boardLabel(
  board: GroupActivityLeaderboard,
  hidden: ReadonlySet<Uuid>,
  selfId: Uuid,
): string {
  const entries = filterRankedEntries(board.entries, hidden);
  const me = entries.find((e) => e.owner.userId === selfId);
  if (!me || me.workoutCount === 0) return "Leaderboards";
  return `Leaderboards. You're ${ordinal(me.rank)} of ${entries.length}`;
}

/** One friend: the bar they're under now, or the pile they left last time. */
function Lifter({
  friend,
  pegs,
  letters,
  nowMs,
  unit,
  nameOf,
  summarize,
  onWorkout,
  onProfile,
  onReact,
}: {
  friend: FriendOverview;
  pegs: { [id: Uuid]: PegSet[][] };
  letters: string[];
  nowMs: number;
  unit: WeightUnit;
  nameOf: NameOf;
  summarize: (
    list: readonly { ownerId: string }[],
  ) => ReturnType<typeof reactionSummary>;
  onWorkout: (workoutId: string) => void;
  onProfile: () => void;
  onReact: (target: ReactionTarget) => void;
}) {
  const styles = useStyles();
  const { activity, lastWorkout } = friend;
  const name = friend.owner.displayName;
  const now = activity.kind === "training_now" ? activity : null;
  const workoutId = now?.workout.id ?? lastWorkout?.workout.id;
  const mine = workoutId ? (pegs[workoutId] ?? []) : [];
  const latest = now ? mine.at(-1)?.at(-1) : undefined;
  const title = now
    ? friend.liveWorkoutTitle?.trim() || "Workout"
    : lastWorkout?.workout.title.trim() || "Workout";
  const when = now
    ? elapsedLabel(Date.parse(now.workout.startedAt), nowMs)
    : lastWorkout
      ? whenLabel(Date.parse(lastWorkout.workout.startedAt), nowMs)
      : null;
  const status = now ? trainingNowLabel(now, nameOf) : null;
  const prs = now ? friend.livePrSets : (lastWorkout?.prSets ?? []);
  return (
    <View style={styles.lifter}>
      <Pressable
        onPress={onProfile}
        accessibilityRole="button"
        accessibilityLabel={`${name}'s profile`}
        accessibilityValue={{
          text: `Trained ${friend.trainedDays.filter(Boolean).length} of the last ${friend.trainedDays.length} days`,
        }}
        style={styles.nameRow}
      >
        <Text style={styles.name} numberOfLines={1}>
          {name}
        </Text>
        <View style={styles.days}>
          <Pucks
            size={15}
            days={friend.trainedDays.map((on, i) => ({
              key: `${i}${letters[i]}`,
              on,
              today: i === friend.trainedDays.length - 1,
            }))}
            label={`Trained ${friend.trainedDays.filter(Boolean).length} of the last ${friend.trainedDays.length} days`}
          />
        </View>
      </Pressable>
      {workoutId ? (
        <Pressable
          onPress={() => onWorkout(workoutId)}
          accessibilityRole="button"
          accessibilityLabel={
            now
              ? `${name} is training now, ${title}. ${status}`
              : `${name}, last workout ${title}, ${when ?? ""}`
          }
          accessibilityHint={now ? "Follow along live" : "Shows every set"}
          style={({ pressed }) => [styles.scene, pressed && styles.sunk]}
        >
          {latest?.weightG ? (
            <BarSide
              grams={latest.weightG}
              unit={unit}
              height={92}
              width={176}
            />
          ) : (
            <Pegs pegs={mine} height={92} unit={unit} max={6} fit={176} />
          )}
          <View style={styles.flex}>
            {latest ? (
              <Text style={styles.load} numberOfLines={1}>
                {latest.weightG ? bare(latest.weightG, unit) : ""}×
                {latest.reps ?? 0}
              </Text>
            ) : null}
            <Text style={styles.title} numberOfLines={1}>
              {now ? (status?.split(",")[0] ?? title) : title}
            </Text>
            <View style={styles.when}>
              {now && <LiveDot />}
              {/* In the first minute the title says it already. */}
              {when !== status && <Text style={styles.meta}>{when}</Text>}
            </View>
          </View>
        </Pressable>
      ) : (
        <Text style={styles.meta} accessibilityLabel="No workouts yet">
          –
        </Text>
      )}
      {workoutId &&
        prs.map((pr) => (
          <Record
            key={pr.set.id}
            pr={pr}
            owner={name}
            unit={unit}
            nameOf={nameOf}
            summary={summarize(pr.reactions)}
            onPress={() =>
              onReact({
                targetOwnerId: friend.owner.userId,
                workoutId,
                setId: pr.set.id,
              })
            }
          />
        ))}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  added: {
    minHeight: 60,
    borderRadius: 10,
    paddingHorizontal: 18,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: c.primary,
  },
  addedText: { fontSize: 24, fontWeight: "800", color: c.onPrimary },
  quiet: { fontSize: 22, color: c.muted, textAlign: "center", padding: 32 },
  lifter: { gap: 10, paddingBottom: 14 },
  nameRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  name: { flex: 1, fontSize: 36, lineHeight: 40, fontWeight: "800" },
  days: { width: 136 },
  scene: { flexDirection: "row", alignItems: "center", gap: 18 },
  sunk: { opacity: 0.75 },
  load: { fontSize: 40, lineHeight: 42, fontWeight: "800" },
  title: { fontSize: 21, lineHeight: 24 },
  when: { flexDirection: "row", alignItems: "center", gap: 10 },
  meta: { fontSize: 18, color: c.muted },
}));
