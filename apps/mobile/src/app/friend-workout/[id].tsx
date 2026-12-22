import {
  type FriendWorkoutDetail,
  readFriendWorkoutDetail,
  resolveExercise,
  resolveExerciseName,
} from "@lite/core";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends, useToggleReaction } from "@/friends/actions";
import { useCopyFriendWorkout } from "@/friends/copy";
import {
  durationLabel,
  elapsedLabel,
  namesLabel,
  reactionSummary,
  whenLabel,
} from "@/friends/logic";
import { noteText, volumeLabel } from "@/friends/stats";
import type { ReadFailure } from "@/friends/use-focused-read";
import { type BodyEntry, WorkoutBody } from "@/scene/workout-body";
import { Key } from "@/space/key";
import { muscleGroup } from "@/space/muscles";
import { Blank, Facts, Page, Unread } from "@/space/page";
import { Alert } from "@/ui/alert";
import { Text, themedStyles } from "@/ui/theme";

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
  const app = useAppStore();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [view, setView] = useState<Loaded | undefined>(undefined);
  const [failure, setFailure] = useState<ReadFailure | null>(null);
  const landed = useRef(false);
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
          landed.current = true;
          setFailure(null);
          setView((prev) => {
            const before = prev ? new Set(setIds(prev.detail)) : null;
            const fresh = new Set(
              before ? setIds(detail).filter((s) => !before.has(s)) : [],
            );
            return { detail, nowMs, fresh };
          });
        },
        (e: unknown) => {
          if (!mounted.current || ticket !== latest.current) return;
          if (!landed.current)
            return setFailure({
              title: "Couldn't load workout",
              detail: String(e),
            });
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

  const { copy, saveRoutine, busy } = useCopyFriendWorkout(id);

  const hidden =
    view?.detail != null && removedIds.has(view.detail.owner.userId);
  if (view === undefined)
    return (
      <Page>
        <Unread failure={failure} onRetry={() => void refresh()} />
      </Page>
    );
  const { detail, nowMs, fresh } = view;
  if (detail === null || hidden)
    return (
      <Page>
        <Blank glyph="trash" text="This workout is gone" />
      </Page>
    );

  const name = detail.owner.displayName;
  const title = detail.workout.title.trim() || "Workout";
  // The workout's times are server time.
  const serverNow = nowMs + detail.serverClockOffsetMs;
  const startedMs = Date.parse(detail.workout.startedAt);
  const notes = noteText(detail.workout.notes);
  const entries: BodyEntry[] = detail.entries.map((e) => ({
    id: e.entry.id,
    name:
      resolveExerciseName(e.entry.exerciseId) ??
      e.customExerciseName ??
      "Unknown exercise",
    group: muscleGroup(
      resolveExercise(e.entry.exerciseId)?.primaryMuscles ??
        // A friend's own exercise. One in the workout is a fair guess.
        detail.primaryMuscles,
    ),
    notes: noteText(e.entry.notes),
    supersetGroup: e.entry.supersetGroup,
    sets: e.sets.map(({ set, reactions }) => {
      const r = reactionSummary(reactions, app.ownerId, detail.ownerNames);
      return {
        ...set,
        rpe: set.rpe ?? null,
        fresh: fresh.has(set.id),
        claps: {
          count: r.count,
          names: namesLabel(r.names),
          mine: r.reactedByMe,
        },
      };
    }),
  }));

  return (
    <Page
      title={title}
      refreshing={refreshing}
      onRefresh={onRefresh}
      footer={
        detail.completedSetCount > 0 ? (
          <>
            <Key
              glyph="copy"
              label="Routine"
              a11y="Save as routine"
              busy={busy === "routine"}
              disabled={busy !== null}
              onPress={() => saveRoutine(title)}
            />
            <Key
              glyph="play"
              tone="ink"
              busy={busy === "copy"}
              disabled={busy !== null}
              a11y={`Copy ${name}'s workout and start it`}
              onPress={copy}
            />
          </>
        ) : null
      }
    >
      <Pressable
        onPress={() =>
          router.push({
            pathname: "/friend/[userId]",
            params: { userId: detail.owner.userId },
          })
        }
        accessibilityRole="button"
        accessibilityLabel={`${name}'s profile`}
        style={styles.who}
      >
        {detail.isTrainingNow && <View style={styles.live} />}
        <Text style={styles.name}>{name}</Text>
        <Text style={styles.meta} accessibilityLiveRegion="none">
          {detail.isTrainingNow
            ? elapsedLabel(startedMs, serverNow)
            : whenLabel(startedMs, serverNow)}
        </Text>
      </Pressable>
      <View accessibilityLiveRegion={detail.isTrainingNow ? "polite" : "none"}>
        <Facts
          items={[
            {
              label: "Time",
              // Not live and never finished: their phone went quiet mid-workout.
              value: detail.isTrainingNow
                ? null
                : detail.workout.finishedAt === null
                  ? "Open"
                  : durationLabel(detail.durationMs),
            },
            {
              label: "Volume",
              value: volumeLabel(detail.totalVolumeG, app.weightUnit),
            },
            { label: "Sets", value: String(detail.completedSetCount) },
          ]}
        />
      </View>
      {notes ? <Text style={styles.meta}>{notes}</Text> : null}
      <WorkoutBody
        entries={entries}
        unit={app.weightUnit}
        onClap={(setId) =>
          react({
            targetOwnerId: detail.owner.userId,
            workoutId: detail.workout.id,
            setId,
          })
        }
      />
    </Page>
  );
}

const useStyles = themedStyles((c) => ({
  who: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 },
  live: { width: 14, height: 14, backgroundColor: c.success },
  name: { fontSize: 24, fontWeight: "800" },
  meta: { fontSize: 20, fontWeight: "600", color: c.muted },
}));
