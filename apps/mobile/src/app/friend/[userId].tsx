import {
  type FriendWorkoutCursor,
  type FriendWorkoutSummary,
  readFriendProfile,
  readFriendWorkouts,
  resolveExercise,
  resolveExerciseName,
  type SqlDatabase,
} from "@lite/core";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { Gone } from "@/crew/gone";
import { warmest } from "@/crew/heat";
import { PersonPage } from "@/crew/person-page";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends, useRemoveFriend } from "@/friends/actions";
import { elapsedLabel } from "@/friends/logic";
import { countLabel, monthLabel } from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { notify } from "@/settings/confirm";
import { moveFor, moveOf } from "@/stage/moves";
import { Act, Bar, Key, Sheet, T } from "@/ui/kit";

const PAGE = 20;
const CALENDAR_DAYS = 90;
const CLOCK_MS = 30_000;

/** A friend, in their own colour. */
export default function FriendProfileScreen() {
  const app = useAppStore();
  const router = useRouter();
  const crew = useCrew();
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const [older, setOlder] = useState<{
    workouts: FriendWorkoutSummary[];
    next: FriendWorkoutCursor | null;
    names: Record<string, string>;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [menu, setMenu] = useState(false);
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readFriendProfile(db, {
        friendId: userId,
        nowMs,
        limit: PAGE,
        calendarDays: CALENDAR_DAYS,
        topPrLimit: 40,
      }),
    [userId],
  );
  const { data, nowMs, refreshing, onRefresh } = useFocusedRead(read, {
    errorTitle: "Couldn't load their page",
    clockMs: CLOCK_MS,
  });
  const hidden = useHiddenFriends().has(userId);
  const toCrew = () => router.dismissTo("/");
  const { remove, removing } = useRemoveFriend(toCrew, { waitForSync: false });

  // Older pages belong to this friend and this first page. Either changing starts over.
  const first = data?.nextCursor ?? null;
  const cursorKey = `${userId}:${first?.startedAtMs}:${first?.id}`;
  const keyRef = useRef(cursorKey);
  keyRef.current = cursorKey;
  const loading = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is the trigger
  useEffect(() => {
    loading.current = false;
    setLoadingMore(false);
    setOlder(null);
  }, [cursorKey]);
  const loadMore = (cursor: FriendWorkoutCursor) => {
    if (loading.current) return;
    const key = cursorKey;
    loading.current = true;
    setLoadingMore(true);
    void app.store
      .read((db) =>
        readFriendWorkouts(db, { friendId: userId, cursor, limit: PAGE }),
      )
      .then(
        (page) => {
          if (keyRef.current !== key) return;
          setOlder((o) => ({
            workouts: [...(o?.workouts ?? []), ...page.workouts],
            next: page.nextCursor,
            names: { ...o?.names, ...page.customExerciseNames },
          }));
        },
        (e: unknown) => {
          if (keyRef.current === key)
            notify("Couldn't load workouts", String(e));
        },
      )
      .finally(() => {
        if (keyRef.current !== key) return;
        loading.current = false;
        setLoadingMore(false);
      });
  };

  const person = crew.personOf(userId);
  const activity =
    data?.activity.kind === "training_now" ? data.activity : null;
  const lift = activity?.currentExerciseId
    ? resolveExercise(activity.currentExerciseId)
    : null;
  const move = activity ? moveFor(lift) : null;
  const figure = useMemo(
    () =>
      move
        ? {
            move,
            motion: "reps" as const,
            yaw: moveOf(move).yaw,
            ring: { progress: 1, tone: "heat" as const, pulse: true },
          }
        : undefined,
    [move],
  );
  if (hidden || data === null)
    return <Gone title="Not friends any more" onBack={toCrew} />;
  if (data === undefined) return null;

  const names = { ...data.customExerciseNames, ...older?.names };
  const next = older ? older.next : data.nextCursor;
  const name = data.owner.displayName;
  const heat = crew.heatOf(userId);
  const since = data.owner.friendsSince
    ? new Date(data.owner.friendsSince)
    : null;
  const elapsed = activity
    ? elapsedLabel(
        Date.parse(activity.workout.startedAt),
        nowMs + data.serverClockOffsetMs,
      )
    : null;
  return (
    <>
      <PersonPage
        person={person}
        name={name}
        sub={
          since ? (
            <T
              as="small"
              tone="soft"
              accessibilityLabel={`Friends since ${since.toDateString()}`}
            >{`since ${monthLabel(`${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, "0")}`)} ${since.getFullYear()}`}</T>
          ) : null
        }
        heat={heat}
        figure={figure}
        hintTurn={!activity}
        stats={{
          workouts: data.stats.totalWorkouts,
          month: data.stats.workoutsLast30Days,
          volumeG: data.stats.totalVolumeG,
          sets: data.stats.totalCompletedSets,
        }}
        streak={data.streak.currentStreakWeeks}
        best={data.streak.longestStreakWeeks}
        trainedDays={data.trainedDays}
        days={data.calendarDays}
        nowMs={nowMs + data.serverClockOffsetMs}
        bests={data.topExercisePrs.map((p) => ({
          exerciseId: p.exerciseId,
          name: p.exerciseName ?? "Unknown exercise",
          weightG: p.weightG,
          reps: p.reps,
        }))}
        workouts={[...data.workouts, ...(older?.workouts ?? [])].map((s) => ({
          id: s.workout.id,
          title: s.workout.title,
          startedAt: s.workout.startedAt,
          records: s.prSets.length,
          work: s.exercises.map((e) => ({
            exerciseId: e.exerciseId,
            sets: e.completedSetCount,
          })),
        }))}
        onWorkout={(id) =>
          router.push({ pathname: "/friend-workout/[id]", params: { id } })
        }
        onLift={(id) =>
          router.push({
            pathname: "/leaderboards",
            params: { exerciseId: id },
          } as unknown as Href)
        }
        onMuscle={(muscle) =>
          router.push({
            pathname: "/exercises",
            params: { muscle },
          } as unknown as Href)
        }
        spoken={`${name}. ${activity ? `Training now, ${resolveExerciseName(activity.currentExerciseId ?? "", names) ?? "just started"}. ` : ""}${warmest(heat, 6).length > 0 ? `Warm: ${warmest(heat, 6).join(", ").replaceAll("_", " ")}` : "Rested"}`}
        top={
          <Key
            icon="more"
            label={`${name} options`}
            onPress={() => setMenu(true)}
          />
        }
        actions={
          <View style={{ flexDirection: "row", gap: 10 }}>
            {activity && (
              <View style={{ flex: 1 }}>
                <Bar
                  icon="lift"
                  label={elapsed ?? "Watch"}
                  spoken={`Training now, ${countLabel(activity.completedSetCount, "set")}, ${elapsed ?? ""}. Watch`}
                  onPress={() =>
                    router.push({
                      pathname: "/friend-workout/[id]",
                      params: { id: activity.workout.id },
                    })
                  }
                />
              </View>
            )}
            <View style={activity ? undefined : { flex: 1 }}>
              {activity ? (
                <Key
                  icon="two"
                  size={60}
                  label={`Compare with ${name}`}
                  onPress={() =>
                    router.push({
                      pathname: "/compare/[userId]",
                      params: { userId },
                    })
                  }
                />
              ) : (
                <Bar
                  icon="two"
                  label="Compare"
                  spoken={`Compare with ${name}`}
                  onPress={() =>
                    router.push({
                      pathname: "/compare/[userId]",
                      params: { userId },
                    })
                  }
                />
              )}
            </View>
          </View>
        }
        refreshing={refreshing}
        onRefresh={onRefresh}
        more={next ? { busy: loadingMore, load: () => loadMore(next) } : null}
      />
      <Sheet visible={menu} onClose={() => setMenu(false)} title={name}>
        <Act
          icon="trash"
          label="Remove friend"
          danger
          busy={removing.has(userId)}
          onPress={() => {
            setMenu(false);
            void remove(data.owner);
          }}
        />
      </Sheet>
    </>
  );
}
