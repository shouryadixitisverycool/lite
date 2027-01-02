import {
  type FriendBodies,
  type FriendWorkoutDetail,
  type FriendWorkoutDetailEntry,
  type ReactionEmoji,
  readFriendBodies,
  readFriendWorkoutDetail,
  readWorkoutSocial,
  resolveExerciseName,
  type WeightUnit,
  type WorkoutSocialView,
} from "@lite/core";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  KeyboardAvoidingView,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import { useReadFailure } from "@/data/use-read-failure";
import { useHiddenFriends, useToggleReaction } from "@/friends/actions";
import {
  CommentBar,
  Comments,
  canComment,
  UnpostedComments,
  useRevealPosted,
} from "@/friends/comments";
import {
  Button,
  Card,
  FadeIn,
  LiveDot,
  Note,
  ReactionChip,
  ReactionPicker,
  StatRow,
  Tag,
  TagRow,
  WorkoutReactions,
} from "@/friends/components";
import { useCopyFriendWorkout } from "@/friends/copy";
import { friendLifting } from "@/friends/figure";
import { FriendPanel } from "@/friends/friend-panel";
import {
  durationLabel,
  elapsedLabel,
  type ReactionSummary,
  reactionSummary,
  setValueLabel,
  spokenSetValue,
  whenLabel,
} from "@/friends/logic";
import {
  countLabel,
  groupDigits,
  groupSupersets,
  muscleTags,
  noteText,
  rpeLabel,
  volumeLabel,
} from "@/friends/stats";
import { useUnposted } from "@/friends/unposted";
import { useIsLive } from "@/friends/use-is-live";
import { useAwaitingSync, useVisibleWorkout } from "@/push/hooks";
import { useGlWorks } from "@/stage/gl-support";
import { useFriendsSafe } from "@/sync/connection-sheet";
import { ConnectionTitle } from "@/sync/connection-title";
import { NotHereYet } from "@/sync/not-here-yet";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { FailedRead, MessagePage } from "@/ui/message-page";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { setLabels } from "@/workout/logic";
import { PrMark } from "@/workout/pr-mark";
import { SetValue } from "@/workout/set-value";

// Keeps elapsed time current while the friend trains. Sets arrive through sync, not this clock.
const LIVE_CLOCK_MS = 30_000;

interface Loaded {
  detail: FriendWorkoutDetail | null;
  /** Only while they're training. */
  bodies: FriendBodies | null;
  /** Reactions and comments, with everyone's name. */
  social: WorkoutSocialView | null;
  nowMs: number;
  /** `sync.liveData.era()` when this was read. */
  era: number | null;
  /** Sets that weren't there on the previous read. They fade in. */
  fresh: ReadonlySet<string>;
}

const setIds = (detail: FriendWorkoutDetail | null) =>
  detail?.entries.flatMap((e) => e.sets.map((s) => s.set.id)) ?? [];

/**
 * One friend's workout, live or finished (docs/sync/live-and-watch.md,
 * "Friend is training now from start to end"). Re-reads after every sync
 * cycle, so each set the friend logs shows up while you watch.
 */
export default function FriendWorkoutScreen() {
  const styles = useStyles();
  const end = useListEnd(32);
  const large = useLargeText();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  // KeyboardAvoidingView only knows its place under the header, so it would come up short by that much.
  const headerHeight = useHeaderHeight();
  const [view, setView] = useState<Loaded | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);

  const { failureFor, onSuccess, onFailure } = useReadFailure(
    "Couldn't load workout",
    true,
  );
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
    return app.store
      .read(async (db) => {
        const detail = await readFriendWorkoutDetail(db, {
          workoutId: id,
          nowMs,
        });
        return {
          detail,
          bodies: detail?.isTrainingNow
            ? await readFriendBodies(db, {
                nowMs,
                friendId: detail.owner.userId,
              })
            : null,
          social: await readWorkoutSocial(db, {
            workoutId: id,
            viewerId: app.ownerId,
          }),
        };
      })
      .then(
        ({ detail, bodies, social }) => {
          if (!mounted.current || ticket !== latest.current) return;
          onSuccess();
          setView((prev) => {
            const before = prev ? new Set(setIds(prev.detail)) : null;
            const fresh = new Set(
              before ? setIds(detail).filter((s) => !before.has(s)) : [],
            );
            return { detail, bodies, social, nowMs, era, fresh };
          });
        },
        (e: unknown) => {
          if (!mounted.current || ticket !== latest.current) return;
          onFailure(e);
        },
      );
  }, [app, id, onSuccess, onFailure]);

  const isLive = useIsLive(view?.era ?? null);
  const live = view?.detail?.isTrainingNow === true;
  useFocusEffect(
    useCallback(() => {
      let timer: ReturnType<typeof setInterval> | null = null;
      const start = () => {
        void refresh();
        if (live && AppState.currentState === "active")
          timer ??= setInterval(() => void refresh(), LIVE_CLOCK_MS);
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
        // Every cycle, so an unfriend (owners change, no rows) also shows.
        if (e.type === "cycle_succeeded") void refresh();
      });
      return () => {
        stop();
        sub.remove();
        unsubscribe();
      };
    }, [app, refresh, live]),
  );

  useVisibleWorkout(id);
  const awaiting = useAwaitingSync(view?.detail === null, refresh);

  const react = useToggleReaction(refresh);
  const removedIds = useHiddenFriends();
  const works = useGlWorks();
  const { scroll, onPost, onRow } = useRevealPosted();
  const unposted = useUnposted().filter((c) => c.workoutId === id);

  const safe = useFriendsSafe();
  const onRefresh = () => {
    Haptic.tick();
    setRefreshing(true);
    void app.sync
      .refresh()
      .then(refresh)
      .finally(() => {
        if (mounted.current) setRefreshing(false);
      });
  };

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/friends");
  const { copy, saveRoutine, busy } = useCopyFriendWorkout(id);

  const hidden =
    view?.detail != null && removedIds.has(view.detail.owner.userId);
  const title =
    !hidden && view?.detail ? view.detail.owner.displayName : "Workout";
  const header = <ConnectionTitle title={title} shows="asked" safe={safe} />;
  const failure = failureFor(refresh);
  if (view === undefined)
    return failure ? (
      <>
        {header}
        <FailedRead {...failure} />
      </>
    ) : (
      header
    );
  const { detail, bodies, social, nowMs, fresh } = view;
  const reactions = social?.reactions ?? [];
  if (awaiting && awaiting !== "loading")
    return (
      <>
        {header}
        <NotHereYet
          what="workout"
          trouble={awaiting}
          back={{ label: "Back", onPress: goBack }}
        />
      </>
    );
  if (awaiting)
    return (
      <View style={styles.screen}>
        {header}
        <Text style={styles.waiting}>Loading workout…</Text>
      </View>
    );

  if (detail === null || hidden) {
    return (
      <>
        {header}
        <MessagePage
          title="This workout is no longer available"
          text="It was deleted or made private, or you're no longer friends."
          button="Back"
          onPress={goBack}
        >
          <UnpostedComments items={unposted} />
        </MessagePage>
      </>
    );
  }

  const names = Object.fromEntries(
    reactions.map((r) => [r.authorId, r.displayName ?? ""]),
  );
  // Null is the whole workout.
  const summarize = (setId: string | null) =>
    reactionSummary(
      reactions
        .filter((r) => r.setId === setId)
        .map((r) => ({ ownerId: r.authorId, emoji: r.emoji })),
      app.ownerId,
      names,
    );
  const reactTo = (setId: string | null, emoji: ReactionEmoji) =>
    react({
      targetOwnerId: detail.owner.userId,
      workoutId: detail.workout.id,
      setId,
      emoji,
    });

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      {header}
      <ScrollView
        ref={scroll}
        contentContainerStyle={[styles.screen, !canComment(social) && end]}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={c.primary}
            colors={[c.primary]}
          />
        }
      >
        {works && bodies && (
          <LatestSet
            detail={detail}
            bodies={bodies}
            isLive={isLive}
            selfId={app.ownerId}
            unit={app.weightUnit}
          />
        )}
        <StatusCard
          detail={detail}
          isLive={isLive}
          nowMs={nowMs}
          unit={app.weightUnit}
        />
        <WorkoutReactions
          summary={summarize(null)}
          onReact={(emoji) => reactTo(null, emoji)}
        />
        {detail.completedSetCount > 0 && (
          <View style={[styles.actions, large && styles.stacked]}>
            <View style={!large && styles.action}>
              <Button
                haptic="none"
                fill
                label="Copy workout"
                kind="primary"
                busy={busy === "copy"}
                disabled={busy !== null}
                accessibilityLabel={`Copy ${title}'s workout and start it`}
                onPress={copy}
              />
            </View>
            <View style={!large && styles.action}>
              <Button
                haptic="none"
                fill
                label="Save as routine"
                busy={busy === "routine"}
                disabled={busy !== null}
                onPress={() =>
                  saveRoutine(detail.workout.title.trim() || "Workout")
                }
              />
            </View>
          </View>
        )}
        {detail.isTrainingNow && detail.entries.length === 0 && (
          <Text role="small" style={styles.waiting}>
            {isLive
              ? "Just started. Sets will appear here as they log them."
              : "No sets yet"}
          </Text>
        )}
        {groupSupersets(detail.entries, (e) => e.entry.supersetGroup).map(
          (group) => {
            const cards = group.items.map((entry) => (
              <EntryCard
                key={entry.entry.id}
                entry={entry}
                grouped={group.supersetGroup !== null}
                unit={app.weightUnit}
                isNew={(setId) => fresh.has(setId)}
                summarize={summarize}
                onReact={reactTo}
              />
            ));
            if (group.supersetGroup === null) return cards;
            return (
              // One card, so the only line is the one after the last exercise.
              <Card key={`superset-${group.items[0]?.entry.id}`}>
                <View style={styles.supersetHead}>
                  <Tag label="Superset" tone="ink" />
                  <Text role="small">
                    {countLabel(group.items.length, "exercise")}, back to back
                  </Text>
                </View>
                {cards}
              </Card>
            );
          },
        )}
        {social && (
          <Comments
            social={social}
            nowMs={nowMs + detail.serverClockOffsetMs}
            onChanged={refresh}
            onRow={onRow}
          />
        )}
        <View style={styles.footer}>
          <Button
            haptic="none"
            label={`See ${title}'s profile`}
            kind="plain"
            onPress={() =>
              router.push({
                pathname: "/friend/[userId]",
                params: { userId: detail.owner.userId },
              })
            }
          />
        </View>
      </ScrollView>
      {social && (
        <CommentBar social={social} onChanged={refresh} onPost={onPost} />
      )}
    </KeyboardAvoidingView>
  );
}

/** The friend, doing the lift of their latest set. Nothing until they log one. */
function LatestSet({
  detail,
  bodies,
  isLive,
  selfId,
  unit,
}: {
  detail: FriendWorkoutDetail;
  bodies: FriendBodies;
  /** False when this may be out of date. The ring goes, like the dot. */
  isLive: boolean;
  selfId: string;
  unit: WeightUnit;
}) {
  const body = bodies.bodies[detail.owner.userId];
  const lift = body?.lift;
  // Two phones can each have a workout open. The figure is in the newest.
  if (!lift || lift.workoutId !== detail.workout.id) return null;
  const value = setValueLabel(lift.set, unit);
  return (
    <FriendPanel
      owner={detail.owner}
      bodies={bodies}
      selfId={selfId}
      figure={friendLifting(body, unit)}
      training={isLive}
    >
      <Text role="small">Latest set</Text>
      <Text role="heading">{lift.exercise.name}</Text>
      {value ? (
        <Text accessibilityLabel={spokenSetValue(lift.set, unit)}>{value}</Text>
      ) : null}
    </FriendPanel>
  );
}

function StatusCard({
  detail,
  isLive,
  nowMs,
  unit,
}: {
  detail: FriendWorkoutDetail;
  /** False when this may be out of date, so it doesn't say they're training now. */
  isLive: boolean;
  nowMs: number;
  unit: WeightUnit;
}) {
  const styles = useStyles();
  const sets = countLabel(detail.completedSetCount, "set");
  const muscles = muscleTags(detail.primaryMuscles, 4);
  const notes = noteText(detail.workout.notes);
  const exercises = detail.entries.filter((e) =>
    e.sets.some((s) => s.set.completedAt !== null),
  ).length;
  const stats = (
    <StatRow
      stats={[
        { label: "Volume", value: volumeLabel(detail.totalVolumeG, unit) },
        { label: "Sets", value: groupDigits(detail.completedSetCount) },
        { label: "Exercises", value: String(exercises) },
      ]}
    />
  );
  if (detail.isTrainingNow) {
    // A running clock says it's still going, so it needs a connection. The workout's times are server time.
    const when = isLive
      ? elapsedLabel(
          Date.parse(detail.workout.startedAt),
          nowMs + detail.serverClockOffsetMs,
        )
      : "Last seen training";
    const title = detail.workout.title.trim();
    return (
      <View style={styles.status}>
        {/* The live dot stands for "Training now" (spec call 36). */}
        <View
          style={styles.statusRow}
          accessible
          accessibilityLabel={`${title || "Workout"}${isLive ? ", training now" : ""}`}
        >
          <Text role="title" style={styles.grow}>
            {title || "Workout"}
          </Text>
          {isLive && <LiveDot size={10} />}
        </View>
        <View style={styles.metaRow}>
          {when && (
            <>
              <Text role="small">{when}</Text>
              {/* Visual only, so the two lines read as one sentence. */}
              <Text
                role="small"
                accessibilityElementsHidden
                importantForAccessibility="no"
              >
                {", "}
              </Text>
            </>
          )}
          {/* Only the set count is live: elapsed time changes every minute
              and would be read out each time. */}
          <Text role="small" accessibilityLiveRegion="polite">
            {sets}
          </Text>
        </View>
        {detail.completedSetCount > 0 && stats}
        <TagRow labels={muscles} />
        {notes && (
          <View style={styles.notes}>
            <Note text={notes} />
          </View>
        )}
      </View>
    );
  }
  const meta = [
    // Server time, like the workout's own timestamps.
    whenLabel(
      Date.parse(detail.workout.startedAt),
      nowMs + detail.serverClockOffsetMs,
    ),
    // Not live and no finishedAt: the friend's phone went quiet for 3 hours
    // mid-workout. Say so rather than looking like a finished workout.
    detail.workout.finishedAt === null
      ? "Not finished"
      : durationLabel(detail.durationMs),
    sets,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <View style={styles.status}>
      <Text role="title">{detail.workout.title.trim() || "Workout"}</Text>
      <Text role="small">{meta}</Text>
      {detail.completedSetCount > 0 && stats}
      <TagRow labels={muscles} />
      {notes && (
        <View style={styles.notes}>
          <Note text={notes} />
        </View>
      )}
    </View>
  );
}

function EntryCard({
  entry,
  grouped,
  unit,
  isNew,
  summarize,
  onReact,
}: {
  entry: FriendWorkoutDetailEntry;
  /** In a superset, whose card holds all its exercises. */
  grouped: boolean;
  unit: WeightUnit;
  isNew: (setId: string) => boolean;
  summarize: (setId: string) => ReactionSummary;
  onReact: (setId: string, emoji: ReactionEmoji) => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState<string | null>(null);
  const name =
    resolveExerciseName(entry.entry.exerciseId) ??
    entry.customExerciseName ??
    "Unknown exercise";
  const labels = setLabels(entry.sets.map((s) => s.set.type));
  const notes = noteText(entry.entry.notes);
  const body = (
    <>
      <Text role="heading" style={styles.exercise}>
        {name}
      </Text>
      {notes && <Note text={notes} />}
      {entry.sets.map(({ set }, i) => {
        const label = labels[i] ?? "Set";
        const rpe = rpeLabel(set.rpe);
        const pr = set.prKinds.length > 0;
        const summary = summarize(set.id);
        return (
          <FadeIn key={set.id} animate={isNew(set.id)}>
            <View style={styles.setRow}>
              <View style={styles.setLabel}>
                <Text role="small" numberOfLines={1}>
                  {label}
                </Text>
              </View>
              <View style={styles.setBody}>
                <SetValue set={set} unit={unit} />
                {pr && <PrMark />}
                {rpe && <Text role="small">{rpe}</Text>}
              </View>
              {(pr || summary.count > 0) && (
                <ReactionChip
                  label={[name, spokenSetValue(set, unit), pr && "PR"]
                    .filter(Boolean)
                    .join(" ")}
                  summary={summary}
                  open={open === set.id}
                  onPress={() => setOpen(open === set.id ? null : set.id)}
                />
              )}
            </View>
            {open === set.id && (
              <ReactionPicker
                summary={summary}
                onPick={(emoji) => {
                  setOpen(null);
                  onReact(set.id, emoji);
                }}
              />
            )}
          </FadeIn>
        );
      })}
    </>
  );
  return grouped ? (
    <View style={styles.grouped}>{body}</View>
  ) : (
    <Card>{body}</Card>
  );
}

const useStyles = themedStyles(() => ({
  // 24 between groups, and 8 to 16 inside one, so what belongs together reads that way.
  screen: { paddingHorizontal: 16, paddingTop: 16, gap: 24, paddingBottom: 32 },
  flex: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  status: { gap: 8 },
  // With the 8 above, as far from the numbers as from the reactions.
  notes: { marginTop: 16 },
  metaRow: { flexDirection: "row", flexWrap: "wrap" },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  waiting: { textAlign: "center", padding: 24 },
  exercise: { marginBottom: 2 },
  setRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
  },
  setLabel: { minWidth: 28, alignItems: "center" },
  setBody: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  footer: { alignItems: "center", marginTop: 4 },
  actions: { flexDirection: "row", gap: 10 },
  stacked: { flexDirection: "column" },
  action: { flex: 1 },
  // The same gap `Card` has, and room between one exercise and the next.
  grouped: { gap: 8, paddingTop: 8 },
  supersetHead: { flexDirection: "row", alignItems: "center", gap: 8 },
}));
