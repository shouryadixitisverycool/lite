import {
  type CompareRange,
  LIBRARY_EXERCISES,
  readGroupActivityLeaderboard,
  readGroupExerciseLeaderboard,
  resolveExercise,
  resolveExerciseName,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { heatForExercise } from "@/crew/heat";
import { Head, MiniBody } from "@/crew/mini";
import { Place } from "@/crew/place";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useHiddenFriends } from "@/friends/actions";
import { setValueLabel } from "@/friends/logic";
import {
  countLabel,
  filterRankedEntries,
  oneRmLabel,
  totalTimeLabel,
  volumeOrZero,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { BodyTouch, Follow } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Bar, Key, Pick, Press, T, useRoom } from "@/ui/kit";

const RANGES: readonly {
  value: CompareRange;
  label: string;
  spoken: string;
}[] = [
  { value: "30d", label: "30D", spoken: "30 days" },
  { value: "3m", label: "3M", spoken: "3 months" },
  { value: "1y", label: "1Y", spoken: "1 year" },
  { value: "all", label: "All", spoken: "All time" },
];
const DAYS: Record<CompareRange, number> = {
  "30d": 30,
  "3m": 90,
  "1y": 365,
  all: 36_500,
};
const STARTERS = [
  "Barbell Bench Press - Medium Grip",
  "Barbell Squat",
  "Barbell Deadlift",
  "Standing Military Press",
].flatMap((n) => LIBRARY_EXERCISES.find((x) => x.name === n)?.id ?? []);
const QUICK = 6;
/** First in the middle, then out to either side in an arc, so nobody stands behind anybody. */
const PLACES: readonly (readonly [number, number])[] = [
  [0, 0],
  [-0.86, -0.1],
  [0.86, -0.1],
  [-1.66, -0.42],
  [1.66, -0.42],
];

interface Standing {
  id: Uuid;
  rank: number;
  name: string;
  value: string;
  /** The first is shown, all are spoken. */
  detail: readonly string[];
  /** How high the block is, against the best. */
  height: number;
}

/** Everyone standing on what they did. */
export default function LeaderboardsScreen() {
  const app = useAppStore();
  const router = useRouter();
  const crew = useCrew();
  const catalog = useExerciseCatalog();
  const hidden = useHiddenFriends();
  const params = useLocalSearchParams<{ exerciseId?: string }>();
  // Null ranks workouts done.
  const [lift, setLift] = useState<Uuid | null>(params.exerciseId ?? null);
  const [range, setRange] = useState<CompareRange>(
    params.exerciseId ? "all" : "30d",
  );
  useEffect(() => {
    if (!params.exerciseId) return;
    setLift(params.exerciseId);
    setRange("all");
  }, [params.exerciseId]);
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => ({
      key: `${lift}:${range}`,
      activity:
        lift === null
          ? await readGroupActivityLeaderboard(db, { nowMs, days: DAYS[range] })
          : null,
      exercise:
        lift === null
          ? null
          : await readGroupExerciseLeaderboard(db, {
              exerciseId: lift,
              nowMs,
              range,
            }),
    }),
    [lift, range],
  );
  const { data, refreshing, onRefresh } = useFocusedRead(read, {
    errorTitle: "Couldn't load the leaderboard",
  });
  const fresh = data?.key === `${lift}:${range}` ? data : null;
  const unit = app.weightUnit;
  const standing = useMemo<Standing[]>(() => {
    const who = (o: { userId: string; displayName: string }) => ({
      id: o.userId,
      name: o.userId === app.ownerId ? "You" : o.displayName,
    });
    if (fresh?.activity) {
      const list = filterRankedEntries(fresh.activity.entries, hidden);
      const max = Math.max(1, ...list.map((e) => e.workoutCount));
      return list.map((e) => ({
        ...who(e.owner),
        rank: e.rank,
        value: String(e.workoutCount),
        detail: [
          countLabel(e.totalSets, "set"),
          volumeOrZero(e.totalVolumeG, unit),
          totalTimeLabel(e.durationMs),
        ],
        height: e.workoutCount / max,
      }));
    }
    if (fresh?.exercise) {
      const list = filterRankedEntries(fresh.exercise.entries, hidden);
      const score = (e: (typeof list)[number]) =>
        e.bestOneRmG ??
        e.bestWeightG ??
        e.bestSet?.reps ??
        e.bestSet?.durationS ??
        0;
      const max = Math.max(1, ...list.map(score));
      return list.map((e) => ({
        ...who(e.owner),
        rank: e.rank,
        value: e.bestSet ? setValueLabel(e.bestSet, unit) : "–",
        detail: [
          oneRmLabel(e.bestOneRmG, unit),
          countLabel(e.completedSetCount, "set"),
        ].filter((d) => d !== null && d !== ""),
        height: score(e) / max,
      }));
    }
    return [];
  }, [app.ownerId, fresh, hidden, unit]);

  // While the next board loads people stay where they are, then walk to their new places.
  const last = useRef(standing);
  if (fresh) last.current = standing;
  const posed = last.current;
  const figures = useMemo<FigureSpec[]>(
    () =>
      fresh && posed.length === 0
        ? // Nobody yet: three places, waiting.
          PLACES.slice(0, 3).map((at, i) => ({
            id: `place:${i}`,
            person: crew.me,
            at,
            ghost: true,
            lift: 0.7 - i * 0.2,
            yaw: -at[0] * 0.2,
          }))
        : posed.slice(0, PLACES.length).map((s, i) => ({
            id: s.id,
            person: crew.personOf(s.id),
            at: PLACES[i] ?? [0, 0],
            heat: crew.heatOf(s.id),
            // Everyone gets a block to stand on. Its height is the number, not the person.
            lift: 0.14 + 0.62 * s.height,
            yaw: -(PLACES[i]?.[0] ?? 0) * 0.2,
            move: i === 0 && s.height > 0 ? "cheer" : "idle",
            hold: 0,
          })),
    [crew.heatOf, crew.me, crew.personOf, fresh, posed],
  );
  const camera = useMemo<CameraSpec>(
    () => ({
      at: [
        posed.length === 2 ? -0.42 : posed.length === 4 ? -0.3 : 0,
        1.7,
        -0.2,
      ],
      height: 3.55,
      width:
        posed.length > 4
          ? 4.1
          : posed.length > 3
            ? 3.45
            : posed.length > 2
              ? 3.1
              : 2.3,
      pitch: 0.16,
    }),
    [posed.length],
  );
  const quick = [
    ...new Set([
      ...(lift ? [lift] : []),
      ...catalog.recentIds.filter(
        (id) => !catalog.customById.get(id)?.archived,
      ),
      ...STARTERS,
    ]),
  ].slice(0, QUICK);
  const nameOf = (id: Uuid) =>
    resolveExerciseName(id, catalog.customById) ??
    resolveExerciseName(id, crew.overview?.customExerciseNames) ??
    "Unknown exercise";
  const visit = (id: Uuid) =>
    router.push(
      id === app.ownerId
        ? ("/you" as Href)
        : { pathname: "/friend/[userId]", params: { userId: id } },
    );
  return (
    <Place
      person={null}
      figures={figures}
      camera={camera}
      floor={{ radius: 2.3, at: [0, -0.3] }}
      open={0.5}
      refreshing={refreshing}
      onRefresh={onRefresh}
      top={
        <Key
          icon="search"
          label="Rank another exercise"
          onPress={() =>
            router.push({
              pathname: "/exercises",
              params: { board: "1" },
            } as unknown as Href)
          }
        />
      }
      over={standing.slice(0, PLACES.length).map((s) => (
        <Follow key={s.id} id={s.id} point="head" dy={-46} width={100}>
          <T as="title" style={{ fontSize: 17, lineHeight: 20 }}>
            {/* Reps are in the row below; four of these share the width. */}
            {s.value.replace(/ × .*$/, "")}
          </T>
          <T as="small" numberOfLines={1}>
            {s.name}
          </T>
        </Follow>
      ))}
      touch={
        <BodyTouch
          id={null}
          style={styles.fill}
          onPerson={(id) => {
            if (id.startsWith("place:")) return;
            Haptic.arrive();
            visit(id);
          }}
          label={
            standing
              .map(
                (s) =>
                  `${s.rank}: ${s.name}, ${s.value}${lift === null ? " workouts" : ""}`,
              )
              .join(". ") || "Nobody yet"
          }
        />
      }
    >
      <T as="title" accessibilityRole="header" numberOfLines={1}>
        {lift === null ? "Workouts" : nameOf(lift).replace(/ - .*$/, "")}
      </T>
      <Pick
        label="Time range"
        value={range}
        options={RANGES}
        onChange={setRange}
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.quickBox}
        contentContainerStyle={styles.quick}
      >
        <Choice
          label="Workouts"
          on={lift === null}
          onPress={() => {
            setLift(null);
            setRange("30d");
          }}
        />
        {quick.map((id) => (
          <Choice
            key={id}
            id={id}
            label={nameOf(id)}
            on={id === lift}
            onPress={() => {
              setLift(id);
              if (lift === null) setRange("all");
            }}
          />
        ))}
      </ScrollView>
      {fresh && standing.length === 0 && <T as="title">Nobody yet</T>}
      {standing.map((s) => (
        <Press
          key={s.id}
          label={`${s.rank}, ${s.name}, ${s.value}${lift === null ? " workouts" : ""}, ${s.detail.join(", ")}`}
          hint="Opens their page"
          give={0.98}
          onPress={() => visit(s.id)}
          style={styles.row}
        >
          <T
            as="big"
            tone={s.rank === 1 ? "heat" : "soft"}
            style={{ width: 34 }}
          >
            {s.rank}
          </T>
          <Head person={crew.personOf(s.id)} size={30} />
          <View style={styles.fill}>
            <T as="num" numberOfLines={1}>
              {s.name}
            </T>
            <T as="small" tone="soft" numberOfLines={1}>
              {s.detail[0]}
            </T>
          </View>
          <T as="title">{s.value}</T>
        </Press>
      ))}
      {crew.ready && crew.friends.length === 0 && (
        <Bar
          tone="pad"
          icon="plus"
          label="Add a friend"
          onPress={() => router.push("/add-friend")}
        />
      )}
    </Place>
  );
}

function Choice({
  id,
  label,
  on,
  onPress,
}: {
  id?: Uuid;
  label: string;
  on: boolean;
  onPress: () => void;
}) {
  const room = useRoom();
  const { me } = useCrew();
  return (
    <Press
      label={label}
      role="radio"
      selected={on}
      onPress={onPress}
      style={[styles.choice, { backgroundColor: on ? room.solid : room.pad }]}
    >
      {id ? (
        <MiniBody
          person={me}
          heat={heatForExercise(resolveExercise(id))}
          size={44}
          crop
        />
      ) : (
        <Icon name="days" color={on ? room.onSolid : room.ink} size={26} />
      )}
    </Press>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  quickBox: { flexGrow: 0, marginHorizontal: -18 },
  quick: { gap: 8, paddingHorizontal: 18 },
  choice: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 66 },
});
