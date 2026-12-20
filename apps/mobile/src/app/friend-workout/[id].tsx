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
import { useCallback, useRef, useState } from "react";
import {
  Alert,
  AppState,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import {
  type ReactionTarget,
  useRemoveFriend,
  useToggleReaction,
} from "@/friends/actions";
import {
  Button,
  Card,
  FadeIn,
  LiveDot,
  PrBadge,
  ReactionChip,
} from "@/friends/components";
import {
  durationLabel,
  elapsedLabel,
  prKindLabel,
  reactionSummary,
  setValueLabel,
  whenLabel,
} from "@/friends/logic";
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
  const refresh = useCallback(() => {
    const nowMs = Date.now();
    return app.store
      .read((db) => readFriendWorkoutDetail(db, { workoutId: id, nowMs }))
      .then(
        (detail) => {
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
          if (failing.current) return;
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

  const onRefresh = () => {
    setRefreshing(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .then(refresh)
      .finally(() => setRefreshing(false));
  };

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/friends");
  // Leave as soon as the server agrees. The sync that follows would turn this
  // screen into "no longer available" before going back.
  const { remove, removing } = useRemoveFriend(goBack, {
    waitForSync: false,
  });

  const title = view?.detail?.owner.displayName ?? "Workout";
  const header = <Stack.Screen options={{ title }} />;
  if (view === undefined) return header;
  const { detail, nowMs, fresh } = view;

  if (detail === null) {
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
      <StatusCard detail={detail} nowMs={nowMs} />
      {detail.isTrainingNow && detail.entries.length === 0 && (
        <Text style={styles.waiting}>
          Just started. Sets will appear here as they log them.
        </Text>
      )}
      {detail.entries.map((entry) => (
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
      ))}
      <View style={styles.footer}>
        <Button
          label="Remove friend"
          kind="danger"
          busy={removing.has(detail.owner.userId)}
          onPress={() => remove(detail.owner)}
        />
      </View>
    </ScrollView>
  );
}

function StatusCard({
  detail,
  nowMs,
}: {
  detail: FriendWorkoutDetail;
  nowMs: number;
}) {
  const styles = useStyles();
  const sets = `${detail.completedSetCount} ${detail.completedSetCount === 1 ? "set" : "sets"}`;
  if (detail.isTrainingNow) {
    // The workout's times are server time.
    const elapsed = elapsedLabel(
      Date.parse(detail.workout.startedAt),
      nowMs + detail.serverClockOffsetMs,
    );
    return (
      <View style={[styles.status, styles.statusLive]}>
        <View style={styles.statusRow}>
          <LiveDot size={12} />
          <Text style={styles.liveTitle}>Training now</Text>
        </View>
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
    <View style={styles.status}>
      <Text style={styles.workoutTitle}>
        {detail.workout.title.trim() || "Workout"}
      </Text>
      <Text style={styles.statusMeta}>{meta}</Text>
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
  return (
    <Card>
      <Text style={styles.exercise}>{name}</Text>
      {entry.sets.map(({ set, reactions }, i) => {
        const value = setValueLabel(set, unit);
        const label = labels[i] ?? "Set";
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
                  label={`${name} ${value} PR`}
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
  statusLive: {
    borderRadius: 16,
    // Both axes, because `status` sets paddingHorizontal, which beats padding.
    paddingHorizontal: 16,
    paddingVertical: 16,
    backgroundColor: c.surface,
  },
  metaRow: { flexDirection: "row", flexWrap: "wrap" },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  liveTitle: { fontSize: 20, fontWeight: "700" },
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
  footer: { alignItems: "center", marginTop: 12 },
}));
