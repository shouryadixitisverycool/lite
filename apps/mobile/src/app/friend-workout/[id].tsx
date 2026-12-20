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
import { ClapButton, FadeIn, LiveDot } from "@/friends/components";
import {
  countLabel,
  durationLabel,
  elapsedLabel,
  reactionSummary,
  setValueLabel,
  whenLabel,
} from "@/friends/logic";
import { Button } from "@/ui/button";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { setLabels } from "@/workout/logic";
import { PrMark } from "@/workout/pr-mark";
import { clockTime } from "@/workout/summary-logic";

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
 * One friend's workout, live or finished, laid out like your own workout's
 * list with no deck (spec, "Follow along") (docs/sync/live-and-watch.md,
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
      <View style={[styles.screen, styles.gone]}>
        {header}
        <Text role="heading">This workout is no longer available.</Text>
        <Text role="small">It was deleted, or you're no longer friends.</Text>
        <View style={styles.goneAction}>
          <Button label="Back" onPress={goBack} />
        </View>
      </View>
    );
  }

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
      <Status detail={detail} nowMs={nowMs} />
      {detail.isTrainingNow && detail.entries.length === 0 && (
        <Text role="small" style={styles.waiting}>
          Sets show up here as they log them.
        </Text>
      )}
      {detail.entries.map((entry) => (
        <Entry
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

/** The workout's name, with the live dot while it runs, and one line under it: "Started 19:02, 20 min, 6 sets" or "Yesterday, 1 h, 18 sets". */
function Status({
  detail,
  nowMs,
}: {
  detail: FriendWorkoutDetail;
  nowMs: number;
}) {
  const styles = useStyles();
  const title = detail.workout.title.trim() || "Workout";
  const started = Date.parse(detail.workout.startedAt);
  // The workout's times are server time.
  const serverNowMs = nowMs + detail.serverClockOffsetMs;
  const live = detail.isTrainingNow;
  const elapsed = live ? elapsedLabel(started, serverNowMs) : null;
  const meta = live
    ? [
        Number.isNaN(started) ? null : `Started ${clockTime(started)}`,
        // "Started 19:02, Just started" says it twice.
        elapsed === "Just started" ? null : elapsed,
      ]
    : [
        whenLabel(started, serverNowMs),
        // Not live and no finishedAt: the friend's phone went quiet for 3
        // hours mid-workout. Say so rather than looking finished.
        detail.workout.finishedAt === null
          ? "Not finished"
          : durationLabel(detail.durationMs),
      ];
  return (
    <View style={styles.status}>
      <View style={styles.titleRow}>
        {live && <LiveDot />}
        <Text
          role="title"
          style={styles.grow}
          accessibilityLabel={live ? `${title}, training now` : undefined}
        >
          {title}
        </Text>
      </View>
      <View style={styles.metaRow}>
        <Text role="small">{[...meta.filter(Boolean), ""].join(", ")}</Text>
        {/* Only the set count is live: elapsed time changes every minute
            and would be read out each time. */}
        <Text role="small" accessibilityLiveRegion="polite">
          {countLabel(detail.completedSetCount, "set")}
        </Text>
      </View>
    </View>
  );
}

/** One exercise: its name, then a row per logged set like your own workout's (index.tsx, SetRowView), with Clap on a record. */
function Entry({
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
    <View style={styles.entry}>
      <Text role="heading" style={styles.exercise}>
        {name}
      </Text>
      {entry.sets.map(({ set, reactions }, i) => {
        const value = setValueLabel(set, unit) || "Done";
        const label = labels[i] ?? "";
        const pr = set.prKinds.length > 0;
        return (
          <FadeIn key={set.id} animate={isNew(set.id)}>
            <View style={styles.setRow}>
              <View
                style={styles.rowMain}
                accessible
                accessibilityLabel={`Set ${label}, ${value}${pr ? ", new best" : ""}`}
              >
                <Text role="small" style={styles.setNumber}>
                  {label}
                </Text>
                <Text role="value" style={styles.value}>
                  {value}
                </Text>
                {pr && <PrMark />}
              </View>
              {pr && (
                <ClapButton
                  label={`${name} ${value}`}
                  summary={summarize(reactions)}
                  onPress={() => onReact(set.id)}
                />
              )}
              <View
                style={styles.check}
                importantForAccessibility="no-hide-descendants"
                accessibilityElementsHidden
              >
                <Text style={styles.checkText}>✓</Text>
              </View>
            </View>
          </FadeIn>
        );
      })}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  content: { paddingBottom: 32 },
  grow: { flex: 1, minWidth: 0 },
  gone: { padding: 16, gap: 8 },
  goneAction: { marginTop: 8, alignItems: "flex-start" },
  status: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, gap: 2 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  metaRow: { flexDirection: "row", flexWrap: "wrap" },
  waiting: { padding: 16 },
  // Sizes from the workout screen's open exercise and set rows (index.tsx).
  entry: { borderTopWidth: 1, borderColor: c.line, paddingBottom: 8 },
  exercise: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  setRow: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingRight: 16,
  },
  rowMain: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
    paddingLeft: 16,
  },
  setNumber: { width: 16 },
  value: { flexShrink: 1 },
  check: {
    width: 48,
    height: 48,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    // A friend's sets are all logged: the done colour marks them, as on yours.
    backgroundColor: c.done,
  },
  checkText: { fontSize: 22, color: c.onDone },
  footer: { padding: 8, alignItems: "flex-start" },
}));
