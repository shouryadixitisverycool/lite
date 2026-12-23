import {
  type FriendWorkoutDetail,
  type FriendWorkoutDetailEntry,
  readFriendWorkoutDetail,
  resolveExerciseName,
  type WeightUnit,
} from "@lite/core";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import {
  type ReactionTarget,
  useHiddenFriends,
  useToggleReaction,
} from "@/friends/actions";
import { FadeIn, LiveDot } from "@/friends/components";
import { useCopyFriendWorkout } from "@/friends/copy";
import {
  durationLabel,
  elapsedLabel,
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
} from "@/friends/stats";
import { compactVolume, prPillLabel } from "@/history/logic";
import { PILE_HEIGHT, usePile } from "@/history/pile";
import { IconButton, Pad, Screen } from "@/iron/kit";
import { Missing, Reading } from "@/iron/missing";
import { Num, SetToken } from "@/iron/parts";
import { useStage } from "@/iron/use-stage";
import { notify } from "@/settings/confirm";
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
    return app.store
      .read((db) => readFriendWorkoutDetail(db, { workoutId: id, nowMs }))
      .then(
        (detail) => {
          if (!mounted.current || ticket !== latest.current) return;
          failing.current = false;
          loaded.current = true;
          setError(null);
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
          setError(String(e));
          if (loaded.current) notify("Couldn't load workout", String(e));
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
  const { bottom } = useSafeAreaInsets();
  const hidden =
    view?.detail != null && removedIds.has(view.detail.owner.userId);
  const detail = hidden ? null : view?.detail;
  // A set logged while you watch drops onto its peg.
  const pegs = useMemo(
    () =>
      detail?.entries
        .map((e) =>
          e.sets
            .filter(({ set }) => set.completedAt !== null)
            .map(({ set }) => ({
              weightG: set.weightG,
              reps: set.reps,
              pr: set.prKinds.length > 0,
            })),
        )
        .filter((p) => p.length > 0),
    [detail],
  );
  const scroll = useStage(usePile(pegs, app.weightUnit, { id: "theirs" }));

  if (view === undefined)
    return (
      <Screen onBack={goBack}>
        <Reading what="workout" error={error} onRetry={() => void refresh()} />
      </Screen>
    );
  if (!detail)
    return (
      <Screen onBack={goBack}>
        <Missing
          bare="fallen"
          title="This workout is gone"
          action="Back"
          onAction={goBack}
        />
      </Screen>
    );
  const { nowMs, fresh } = view;
  const unit = app.weightUnit;
  const training = detail.isTrainingNow;
  // The workout's times are server time.
  const serverNow = nowMs + detail.serverClockOffsetMs;
  const started = Date.parse(detail.workout.startedAt);
  const title = detail.workout.title.trim() || "Workout";
  const name = detail.owner.displayName;
  const notes = noteText(detail.workout.notes);
  const muscles = muscleTags(detail.primaryMuscles, 4);
  const when = training
    ? elapsedLabel(started, serverNow)
    : [
        whenLabel(started, serverNow),
        // Not live and no finishedAt: their phone went quiet for 3 hours mid-workout.
        detail.workout.finishedAt === null
          ? "Not finished"
          : durationLabel(detail.durationMs),
      ]
        .filter(Boolean)
        .join("\u2003");
  const copyable = detail.completedSetCount > 0;

  return (
    <Screen
      title={name}
      onBack={goBack}
      right={
        <>
          {copyable && (
            <IconButton
              glyph="rack"
              label="Save as routine"
              disabled={busy !== null}
              onPress={() => saveRoutine(title)}
            />
          )}
          <IconButton
            glyph="people"
            label={`See ${name}'s profile`}
            onPress={() =>
              router.push({
                pathname: "/friend/[userId]",
                params: { userId: detail.owner.userId },
              })
            }
          />
        </>
      }
    >
      <ScrollView
        {...scroll}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={c.text}
            colors={[c.text]}
          />
        }
      >
        <View style={styles.hero} pointerEvents="none">
          <Num
            size={60}
            value={compactVolume(detail.totalVolumeG, unit)}
            label={title}
          />
          <View style={styles.row}>
            {training && <LiveDot />}
            <Text
              style={styles.muted}
              accessibilityLabel={
                training ? `Training now, ${when ?? ""}` : (when ?? undefined)
              }
            >
              {when}
            </Text>
            {/* Only the set count is announced: elapsed time changes every minute. */}
            <Text style={styles.muted} accessibilityLiveRegion="polite">
              {countLabel(detail.completedSetCount, "set")}
            </Text>
          </View>
        </View>
        {muscles.length > 0 && (
          <Text style={styles.muted}>{muscles.join("\u2003")}</Text>
        )}
        {notes && <Text style={styles.note}>{notes}</Text>}
        {groupSupersets(detail.entries, (e) => e.entry.supersetGroup).map(
          (group) => {
            const cards = group.items.map((entry) => (
              <Entry
                key={entry.entry.id}
                entry={entry}
                unit={unit}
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
                <View
                  style={styles.brace}
                  accessible
                  accessibilityLabel="Superset"
                />
                {cards}
              </View>
            );
          },
        )}
      </ScrollView>
      {copyable && (
        <View style={[styles.bar, { paddingBottom: 14 + bottom }]}>
          <Pad
            kind="iron"
            tall
            glyph="bar"
            label="Lift this"
            accessibilityLabel={`Copy ${name}'s workout and start it`}
            busy={busy === "copy"}
            disabled={busy !== null}
            onPress={copy}
          />
        </View>
      )}
    </Screen>
  );
}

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
  const notes = noteText(entry.entry.notes);
  return (
    <View style={styles.entry}>
      <Text style={styles.name}>{name}</Text>
      {notes && <Text style={styles.note}>{notes}</Text>}
      <View style={styles.sets}>
        {entry.sets.map(({ set, reactions }, i) => {
          const pr = set.prKinds.length > 0;
          return (
            <FadeIn key={set.id} animate={isNew(set.id)}>
              <SetToken
                set={set}
                unit={unit}
                letter={labels[i] ?? "Set"}
                pr={pr}
                prLabel={set.prKinds.map(prPillLabel).join(" + ")}
                rpe={rpeLabel(set.rpe)}
                bell={
                  pr
                    ? {
                        summary: summarize(reactions),
                        label: `${name} ${setValueLabel(set, unit)}`,
                        onPress: () => onReact(set.id),
                      }
                    : undefined
                }
              />
            </FadeIn>
          );
        })}
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  body: { paddingHorizontal: 20, gap: 16, paddingBottom: 24 },
  // Their pile stands here, on the stage behind.
  hero: { height: PILE_HEIGHT },
  row: { flexDirection: "row", alignItems: "center", gap: 14 },
  muted: { fontSize: 19, color: c.muted },
  note: { fontSize: 18, color: c.muted },
  entry: { gap: 8 },
  name: { fontSize: 24, lineHeight: 27 },
  sets: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  superset: { paddingLeft: 17, gap: 12 },
  brace: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 5,
    backgroundColor: c.text,
  },
  bar: { paddingHorizontal: 14, paddingTop: 8 },
}));
