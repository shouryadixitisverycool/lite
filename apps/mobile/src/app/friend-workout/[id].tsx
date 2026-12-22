import {
  type FriendWorkoutDetail,
  type FriendWorkoutDetailEntry,
  readFriendWorkoutDetail,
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
import { AppState, RefreshControl, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import {
  type ReactionTarget,
  useHiddenFriends,
  useToggleReaction,
} from "@/friends/actions";
import {
  Button,
  Card,
  FadeIn,
  LiveDot,
  Note,
  PrBadge,
  ReactionChip,
  StatRow,
  Tag,
  TagRow,
} from "@/friends/components";
import { useCopyFriendWorkout } from "@/friends/copy";
import {
  durationLabel,
  elapsedLabel,
  prKindLabel,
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
import { Alert } from "@/ui/alert";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { setLabels } from "@/workout/logic";

// Keeps elapsed time current while the friend trains. Sets arrive through sync, not this clock.
const LIVE_CLOCK_MS = 30_000;

interface Loaded {
  detail: FriendWorkoutDetail | null;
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
  const app = useAppStore();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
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
      .read((db) => readFriendWorkoutDetail(db, { workoutId: id, nowMs }))
      .then(
        (detail) => {
          if (!mounted.current || ticket !== latest.current) return;
          failing.current = false;
          setView((prev) => {
            const before = prev ? new Set(setIds(prev.detail)) : null;
            const fresh = new Set(
              before ? setIds(detail).filter((s) => !before.has(s)) : [],
            );
            return { detail, nowMs, fresh };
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

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/friends");
  const { copy, saveRoutine, busy } = useCopyFriendWorkout(id);

  const hidden =
    view?.detail != null && removedIds.has(view.detail.owner.userId);
  const title =
    !hidden && view?.detail ? view.detail.owner.displayName : "Workout";
  const header = <Stack.Screen options={{ title }} />;
  if (view === undefined) return header;
  const { detail, nowMs, fresh } = view;

  if (detail === null || hidden) {
    return (
      <View style={styles.screen}>
        {header}
        <Card>
          <Text style={styles.goneTitle}>
            This workout is no longer available.
          </Text>
          <Text style={styles.muted}>
            It was deleted, or you're no longer friends.
          </Text>
          <View style={styles.goneAction}>
            <Button label="Back" kind="primary" onPress={goBack} />
          </View>
        </Card>
      </View>
    );
  }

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
      <StatusCard detail={detail} nowMs={nowMs} unit={app.weightUnit} />
      {detail.completedSetCount > 0 && (
        <View style={styles.actions}>
          <View style={styles.action}>
            <Button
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
        <Text style={styles.waiting}>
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
              summarize={(list) =>
                reactionSummary(list, app.ownerId, detail.ownerNames)
              }
              onReact={(setId) =>
                react({
                  targetOwnerId: detail.owner.userId,
                  workoutId: detail.workout.id,
                  setId,
                })
              }
            />
          ));
          if (group.supersetGroup === null) return cards;
          return (
            <View
              key={`superset-${group.items[0]?.entry.id}`}
              style={styles.superset}
            >
              <View style={styles.supersetHead}>
                <Tag label="Superset" tone="accent" />
                <Text style={styles.muted}>
                  {countLabel(group.items.length, "exercise")}, back to back
                </Text>
              </View>
              {cards}
            </View>
          );
        },
      )}
      <View style={styles.footer}>
        <Button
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
      <View style={[styles.status, styles.statusLive]}>
        <View style={styles.statusRow}>
          <LiveDot size={12} />
          <Text style={styles.liveTitle}>Training now</Text>
        </View>
        {title ? <Text style={styles.liveWorkout}>{title}</Text> : null}
        <View style={styles.metaRow}>
          {elapsed && (
            <>
              <Text style={styles.statusMeta}>{elapsed}</Text>
              {/* Visual only: screen readers would say "dot". */}
              <Text
                style={styles.statusMeta}
                accessibilityElementsHidden
                importantForAccessibility="no"
              >
                {" · "}
              </Text>
            </>
          )}
          {/* Only the set count is live: elapsed time changes every minute
              and would be read out each time. */}
          <Text style={styles.statusMeta} accessibilityLiveRegion="polite">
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
    .join(" · ");
  return (
    <View style={[styles.status, styles.statusDone]}>
      <Text style={styles.workoutTitle}>
        {detail.workout.title.trim() || "Workout"}
      </Text>
      <Text style={styles.statusMeta}>{meta}</Text>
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
  summarize: (
    list: readonly { ownerId: string }[],
  ) => ReturnType<typeof reactionSummary>;
  onReact: (setId: ReactionTarget["setId"]) => void;
}) {
  const styles = useStyles();
  const name =
    resolveExerciseName(entry.entry.exerciseId) ??
    entry.customExerciseName ??
    "Unknown exercise";
  const labels = setLabels(entry.sets.map((s) => s.set.type));
  const notes = noteText(entry.entry.notes);
  return (
    <Card>
      <Text style={styles.exercise}>{name}</Text>
      {notes && <Note text={notes} />}
      {entry.sets.map(({ set, reactions }, i) => {
        const value = setValueLabel(set, unit);
        const label = labels[i] ?? "Set";
        const rpe = rpeLabel(set.rpe);
        return (
          <FadeIn key={set.id} animate={isNew(set.id)}>
            <View style={styles.setRow}>
              <View style={styles.setLabel}>
                <Text style={styles.setLabelText} numberOfLines={1}>
                  {label}
                </Text>
              </View>
              <View style={styles.setBody}>
                <Text style={styles.setValue}>{value || "Done"}</Text>
                {rpe && <Text style={styles.rpe}>{rpe}</Text>}
                {set.prKinds.length > 0 && (
                  <View style={styles.badges}>
                    {set.prKinds.map((k) => (
                      <PrBadge key={k}>{prKindLabel(k)}</PrBadge>
                    ))}
                  </View>
                )}
              </View>
              {set.prKinds.length > 0 && (
                <ReactionChip
                  label={[name, value, "PR"].filter(Boolean).join(" ")}
                  summary={summarize(reactions)}
                  onPress={() => onReact(set.id)}
                />
              )}
            </View>
          </FadeIn>
        );
      })}
    </Card>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 12, paddingBottom: 32 },
  muted: { color: c.muted, fontSize: 14 },
  goneTitle: { fontSize: 18, fontWeight: "600" },
  goneAction: { marginTop: 8, alignItems: "flex-start" },
  status: { gap: 4, paddingHorizontal: 4, paddingVertical: 4 },
  statusDone: { gap: 10 },
  statusLive: {
    gap: 10,
    borderRadius: 16,
    // Both axes, because `status` sets paddingHorizontal, which beats padding.
    paddingHorizontal: 16,
    paddingVertical: 16,
    backgroundColor: c.surface,
  },
  metaRow: { flexDirection: "row", flexWrap: "wrap" },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  liveTitle: { fontSize: 20, fontWeight: "700" },
  liveWorkout: { fontSize: 17, fontWeight: "600" },
  workoutTitle: { fontSize: 24, fontWeight: "700" },
  statusMeta: { fontSize: 15, color: c.muted, fontVariant: ["tabular-nums"] },
  waiting: { color: c.muted, fontSize: 15, textAlign: "center", padding: 24 },
  exercise: { fontSize: 17, fontWeight: "600", marginBottom: 2 },
  setRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 40,
  },
  setLabel: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  setLabelText: { fontSize: 13, fontWeight: "700" },
  setBody: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  setValue: { fontSize: 16, fontVariant: ["tabular-nums"] },
  badges: { flexDirection: "row", gap: 4 },
  footer: { alignItems: "center", marginTop: 4 },
  actions: { flexDirection: "row", gap: 10 },
  action: { flex: 1 },
  rpe: {
    fontSize: 13,
    fontWeight: "600",
    color: c.muted,
    fontVariant: ["tabular-nums"],
  },
  superset: {
    gap: 8,
    borderLeftWidth: 3,
    borderLeftColor: c.primary,
    paddingLeft: 10,
  },
  supersetHead: { flexDirection: "row", alignItems: "center", gap: 8 },
}));
