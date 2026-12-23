import {
  type FriendWorkoutDetail,
  type FriendWorkoutDetailEntry,
  muscleLabel,
  type ReactionEmoji,
  readFriendWorkoutDetail,
  readWorkoutSocial,
  resolveExercise,
  resolveExerciseName,
  type WeightUnit,
  type WorkoutSocialView,
} from "@lite/core";
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  KeyboardAvoidingView,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { BodyPanel } from "@/crew/body-panel";
import { figureLoad } from "@/crew/figure-load";
import { heatOf } from "@/crew/heat";
import { useCrew } from "@/crew/use-crew";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends, useToggleReaction } from "@/friends/actions";
import { CommentBar, Comments, UnpostedComments } from "@/friends/comments";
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
import {
  durationLabel,
  elapsedLabel,
  type ReactionSummary,
  reactionSummary,
  setValueLabel,
  whenLabel,
} from "@/friends/logic";
import {
  countLabel,
  groupSupersets,
  muscleTags,
  noteText,
  rpeLabel,
  volumeLabel,
} from "@/friends/stats";
import { useUnposted } from "@/friends/unposted";
import { useAwaitingWorkout, useVisibleWorkout } from "@/push/hooks";
import { moveFor } from "@/stage/moves";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { setLabels } from "@/workout/logic";
import { PrMark } from "@/workout/pr-mark";

// Keeps elapsed time current while the friend trains. Sets arrive through sync, not this clock.
const LIVE_CLOCK_MS = 30_000;

interface Loaded {
  detail: FriendWorkoutDetail | null;
  /** Reactions and comments, with everyone's name. */
  social: WorkoutSocialView | null;
  nowMs: number;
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
  const c = useColors();
  const crew = useCrew();
  const app = useAppStore();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  // KeyboardAvoidingView only knows its place under the header, so it would come up short by that much.
  const headerHeight = useHeaderHeight();
  const [view, setView] = useState<Loaded | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);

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
    return app.store
      .read(async (db) => ({
        detail: await readFriendWorkoutDetail(db, { workoutId: id, nowMs }),
        social: await readWorkoutSocial(db, {
          workoutId: id,
          viewerId: app.ownerId,
        }),
      }))
      .then(
        ({ detail, social }) => {
          if (!mounted.current || ticket !== latest.current) return;
          failing.current = false;
          setView((prev) => {
            const before = prev ? new Set(setIds(prev.detail)) : null;
            const fresh = new Set(
              before ? setIds(detail).filter((s) => !before.has(s)) : [],
            );
            return { detail, social, nowMs, fresh };
          });
        },
        (e: unknown) => {
          if (failing.current || !mounted.current || ticket !== latest.current)
            return;
          failing.current = true;
          Alert.alert("Couldn't load workout", String(e));
        },
      );
  }, [app, id]);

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
  const awaiting = useAwaitingWorkout(view?.detail === null, refresh);

  const react = useToggleReaction(refresh);
  const removedIds = useHiddenFriends();
  const unposted = useUnposted().filter((c) => c.workoutId === id);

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

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/friends");
  const { copy, saveRoutine, busy } = useCopyFriendWorkout(id);

  const hidden =
    view?.detail != null && removedIds.has(view.detail.owner.userId);
  const title =
    !hidden && view?.detail ? view.detail.owner.displayName : "Workout";
  const header = <Stack.Screen options={{ title }} />;
  if (view === undefined) return header;
  const { detail, social, nowMs, fresh } = view;
  const reactions = social?.reactions ?? [];
  if (awaiting)
    return (
      <View style={styles.screen}>
        {header}
        <Text style={styles.waiting}>Loading workout…</Text>
      </View>
    );

  if (detail === null || hidden) {
    return (
      <View style={styles.screen}>
        {header}
        <Text role="heading">This workout is no longer available.</Text>
        <Text role="small">
          It was deleted or made private, or you're no longer friends.
        </Text>
        <UnpostedComments items={unposted} />
        <Button haptic="none" label="Back" kind="primary" onPress={goBack} />
      </View>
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
        contentContainerStyle={styles.screen}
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
        <FriendBody
          detail={detail}
          unit={app.weightUnit}
          name={title}
          crew={crew}
        />
        <StatusCard detail={detail} nowMs={nowMs} unit={app.weightUnit} />
        <WorkoutReactions
          summary={summarize(null)}
          onReact={(emoji) => reactTo(null, emoji)}
        />
        {detail.completedSetCount > 0 && (
          <View style={styles.actions}>
            <View style={styles.action}>
              <Button
                haptic="none"
                label="Copy workout"
                kind="primary"
                busy={busy === "copy"}
                disabled={busy !== null}
                accessibilityLabel={`Copy ${title}'s workout and start it`}
                onPress={copy}
              />
            </View>
            <View style={styles.action}>
              <Button
                haptic="none"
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
            Just started. Sets will appear here as they log them.
          </Text>
        )}
        {groupSupersets(detail.entries, (e) => e.entry.supersetGroup).map(
          (group) => {
            const cards = group.items.map((entry) => (
              <EntryCard
                key={entry.entry.id}
                entry={entry}
                unit={app.weightUnit}
                isNew={(setId) => fresh.has(setId)}
                summarize={summarize}
                onReact={reactTo}
              />
            ));
            if (group.supersetGroup === null) return cards;
            return (
              <View
                key={`superset-${group.items[0]?.entry.id}`}
                style={styles.superset}
              >
                <View style={styles.supersetHead}>
                  <Tag label="Superset" tone="ink" />
                  <Text role="small">
                    {countLabel(group.items.length, "exercise")}, back to back
                  </Text>
                </View>
                {cards}
              </View>
            );
          },
        )}
        {social && (
          <Comments
            social={social}
            nowMs={nowMs + detail.serverClockOffsetMs}
            onChanged={refresh}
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
      {social && <CommentBar social={social} onChanged={refresh} />}
    </KeyboardAvoidingView>
  );
}

/** The friend, on the lift they last logged a set of, with everything this workout has hit. */
function FriendBody({
  detail,
  unit,
  name,
  crew,
}: {
  detail: FriendWorkoutDetail;
  unit: WeightUnit;
  name: string;
  crew: ReturnType<typeof useCrew>;
}) {
  const styles = useStyles();
  const done = useMemo(
    () =>
      detail.entries.map((e) => ({
        e,
        info: resolveExercise(e.entry.exerciseId) ?? null,
        sets: e.sets.filter((s) => s.set.completedAt !== null),
      })),
    [detail],
  );
  const heat = useMemo(
    () =>
      heatOf(
        done.map((d) => ({
          primary: d.info?.primaryMuscles ?? [],
          secondary: d.info?.secondaryMuscles ?? [],
          // Three sets read as worked, so a short workout isn't all grey.
          sets: d.sets.length * 2.5,
        })),
      ),
    [done],
  );
  const last = done
    .flatMap((d) => d.sets.map((s) => ({ d, set: s.set })))
    .sort((a, b) =>
      (a.set.completedAt ?? "").localeCompare(b.set.completedAt ?? ""),
    )
    .at(-1);
  const grams = last?.set.weightG ?? 0;
  const equipment = last?.d.info?.equipment ?? null;
  const load = useMemo(
    () => figureLoad(grams, equipment, unit),
    [grams, equipment, unit],
  );
  if (!last) return null;
  const live = detail.isTrainingNow;
  const exercise =
    resolveExerciseName(last.d.e.entry.exerciseId) ??
    last.d.e.customExerciseName ??
    "Unknown exercise";
  const value = setValueLabel(last.set, unit);
  return (
    <BodyPanel
      person={crew.personOf(detail.owner.userId)}
      heat={heat}
      move={moveFor(last.d.info)}
      training={live}
      live={live}
      load={load}
      label={live ? `${name} is doing ${exercise}` : `What ${name} worked`}
      style={styles.body}
    >
      {live ? (
        <>
          <Text role="small">Latest set</Text>
          <Text role="heading">{exercise}</Text>
          <Text>{value}</Text>
        </>
      ) : (
        <>
          <Text role="small">Worked</Text>
          <Text role="heading">
            {detail.primaryMuscles.slice(0, 4).map(muscleLabel).join(", ")}
          </Text>
        </>
      )}
    </BodyPanel>
  );
}

function StatusCard({
  detail,
  nowMs,
  unit,
}: {
  detail: FriendWorkoutDetail;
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
        { label: "Sets", value: String(detail.completedSetCount) },
        { label: "Exercises", value: String(exercises) },
      ]}
    />
  );
  if (detail.isTrainingNow) {
    // The workout's times are server time.
    const elapsed = elapsedLabel(
      Date.parse(detail.workout.startedAt),
      nowMs + detail.serverClockOffsetMs,
    );
    const title = detail.workout.title.trim();
    return (
      <View style={styles.status}>
        {/* The live dot stands for "Training now" (spec call 36). */}
        <View
          style={styles.statusRow}
          accessible
          accessibilityLabel={`${title || "Workout"}, training now`}
        >
          <Text role="title" style={styles.grow}>
            {title || "Workout"}
          </Text>
          <LiveDot size={10} />
        </View>
        <View style={styles.metaRow}>
          {elapsed && (
            <>
              <Text role="small">{elapsed}</Text>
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
        {notes && <Note text={notes} />}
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
      {notes && <Note text={notes} />}
    </View>
  );
}

function EntryCard({
  entry,
  unit,
  isNew,
  summarize,
  onReact,
}: {
  entry: FriendWorkoutDetailEntry;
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
  return (
    <Card>
      <Text role="heading" style={styles.exercise}>
        {name}
      </Text>
      {notes && <Note text={notes} />}
      {entry.sets.map(({ set }, i) => {
        const value = setValueLabel(set, unit);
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
                <Text role="value">{value || "Done"}</Text>
                {pr && <PrMark />}
                {rpe && <Text role="small">{rpe}</Text>}
              </View>
              {(pr || summary.count > 0) && (
                <ReactionChip
                  label={[name, value, pr && "PR"].filter(Boolean).join(" ")}
                  summary={summary}
                  open={open === set.id}
                  onPress={() => setOpen(open === set.id ? null : set.id)}
                />
              )}
              {/* Every set a friend shares is logged, so the check only shows it. */}
              <View
                style={styles.check}
                importantForAccessibility="no"
                accessibilityElementsHidden
              >
                <Icon name="check" color="onAccent" />
              </View>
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
    </Card>
  );
}

const useStyles = themedStyles((c) => ({
  body: { marginHorizontal: -16, marginTop: -16 },
  screen: { paddingHorizontal: 16, paddingTop: 16, gap: 12, paddingBottom: 32 },
  flex: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  status: { gap: 8 },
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
  setLabel: { width: 28, alignItems: "center" },
  setBody: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  check: {
    width: 48,
    height: 48,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.accent,
  },
  footer: { alignItems: "center", marginTop: 4 },
  // Primary is 56 high and secondary 48, so center them on one line.
  actions: { flexDirection: "row", alignItems: "center", gap: 10 },
  action: { flex: 1 },
  superset: {
    gap: 8,
    borderLeftWidth: 2,
    borderLeftColor: c.text,
    paddingLeft: 10,
  },
  supersetHead: { flexDirection: "row", alignItems: "center", gap: 8 },
}));
