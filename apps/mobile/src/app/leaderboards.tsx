import {
  type CompareRange,
  type ExerciseItem,
  type GroupActivityLeaderboard,
  type GroupExerciseLeaderboard,
  LIBRARY_EXERCISES,
  readGroupActivityLeaderboard,
  readGroupExerciseLeaderboard,
  resolveExerciseName,
  type SqlDatabase,
  searchExercises,
  type Uuid,
} from "@lite/core";
import { useCallback, useDeferredValue, useMemo, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useHiddenFriends } from "@/friends/actions";
import { setValueLabel } from "@/friends/logic";
import {
  COMPARE_RANGES,
  countLabel,
  filterRankedEntries,
  oneRmLabel,
  totalTimeLabel,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { compactVolume } from "@/history/logic";
import { equipmentGlyph, Glyph } from "@/iron/glyph";
import { Detents, Field, Screen } from "@/iron/kit";
import { bare, loadColor } from "@/iron/load";
import { Reading } from "@/iron/missing";
import { Choice, Sheet } from "@/iron/sheet";
import type { NodeSpec } from "@/iron/stage";
import { useStage } from "@/iron/use-stage";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

type Board = "activity" | "exercise";

const ACTIVITY_WINDOWS = [
  { value: "7", label: "7D" },
  { value: "30", label: "30D" },
  { value: "90", label: "90D" },
] as const;
type ActivityWindow = (typeof ACTIVITY_WINDOWS)[number]["value"];

// Big lifts most groups share, for the exercise board before you've picked one.
const STARTER_NAMES = [
  "Barbell Bench Press - Medium Grip",
  "Barbell Squat",
  "Barbell Deadlift",
  "Standing Military Press",
];
const STARTERS: readonly Uuid[] = STARTER_NAMES.flatMap((name) => {
  const e = LIBRARY_EXERCISES.find((x) => x.name === name);
  return e ? [e.id] : [];
});
const QUICK_PICKS = 6;
const SEARCH_RESULTS = 12;
const HERO = 300;

interface Rank {
  id: Uuid;
  rank: number;
  name: string;
  self: boolean;
  /** What the column's height shows. */
  score: number;
  value: string;
  /** The value the way a screen reader says it. */
  said: string;
  detail: string;
  /** The weight behind the score, for the column's colour. */
  grams: number | null;
}

/** Everyone as a stack of iron. First is in the middle, in brass. */
export default function LeaderboardsScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const unit = app.weightUnit;
  const { width } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const catalog = useExerciseCatalog();
  const removedIds = useHiddenFriends();
  const [board, setBoard] = useState<Board>("activity");
  const [days, setDays] = useState<ActivityWindow>("30");
  const [range, setRange] = useState<CompareRange>("all");
  const [picked, setPicked] = useState<Uuid | null>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const windowDays = Number(days);
  const readActivity = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readGroupActivityLeaderboard(db, { nowMs, days: windowDays }),
    [windowDays],
  );
  const activity = useFocusedRead<GroupActivityLeaderboard>(readActivity, {
    errorTitle: "Couldn't load leaderboard",
  });

  const searchableItems = useMemo(
    () => catalog.items.filter((item) => !item.archived),
    [catalog.items],
  );

  // Your recent non-archived exercises first, then the big lifts, without repeats.
  const quick = useMemo(
    () =>
      [
        ...new Set([
          ...catalog.recentIds.filter(
            (id) => !catalog.customById.get(id)?.archived,
          ),
          ...STARTERS,
        ]),
      ].slice(0, QUICK_PICKS),
    [catalog.recentIds, catalog.customById],
  );
  const exerciseId = picked ?? quick[0] ?? STARTERS[0] ?? null;
  const results = useMemo(
    () =>
      deferred.trim()
        ? searchExercises(searchableItems, { query: deferred }).slice(
            0,
            SEARCH_RESULTS,
          )
        : [],
    [searchableItems, deferred],
  );
  const nameOf = (id: Uuid) =>
    resolveExerciseName(id, catalog.customById) ?? "Unknown exercise";

  const readExercise = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      exerciseId === null
        ? Promise.resolve(null)
        : readGroupExerciseLeaderboard(db, { exerciseId, nowMs, range }),
    [exerciseId, range],
  );
  const exercise = useFocusedRead<GroupExerciseLeaderboard | null>(
    readExercise,
    {
      errorTitle: "Couldn't load leaderboard",
    },
  );
  const ranks = useMemo((): Rank[] | null => {
    const base = (e: {
      rank: number;
      owner: { userId: Uuid; displayName: string };
    }) => ({
      id: e.owner.userId,
      rank: e.rank,
      self: e.owner.userId === app.ownerId,
      name: e.owner.userId === app.ownerId ? "You" : e.owner.displayName,
    });
    if (board === "activity") {
      // The last board stands until the new one lands.
      if (!activity.data) return null;
      if (activity.data.days !== windowDays && activity.error) return null;
      return filterRankedEntries(activity.data.entries, removedIds).map(
        (e) => ({
          ...base(e),
          score: e.workoutCount,
          value: String(e.workoutCount),
          said: countLabel(e.workoutCount, "workout"),
          detail: [
            countLabel(e.totalSets, "set"),
            compactVolume(e.totalVolumeG, unit),
            totalTimeLabel(e.durationMs),
          ].join("\u2003"),
          grams: null,
        }),
      );
    }
    const d = exercise.data;
    if (!d) return null;
    if ((d.exerciseId !== exerciseId || d.range !== range) && exercise.error)
      return null;
    return filterRankedEntries(d.entries, removedIds).map((e) => ({
      ...base(e),
      score: e.bestOneRmG ?? e.bestSet?.reps ?? e.completedSetCount,
      value:
        e.bestSet?.weightG != null && e.bestSet.reps != null
          ? `${bare(e.bestSet.weightG, unit)}×${e.bestSet.reps}`
          : e.bestSet
            ? setValueLabel(e.bestSet, unit)
            : "–",
      said: e.bestSet ? setValueLabel(e.bestSet, unit) : "no sets",
      detail: [
        oneRmLabel(e.bestOneRmG, unit),
        countLabel(e.completedSetCount, "set"),
      ]
        .filter(Boolean)
        .join("\u2003"),
      grams: e.bestSet?.weightG ?? null,
    }));
  }, [
    board,
    activity.data,
    activity.error,
    windowDays,
    exercise.data,
    exercise.error,
    exerciseId,
    range,
    removedIds,
    unit,
    app.ownerId,
  ]);

  // Second, first, third, the way a podium stands.
  const podium = useMemo(() => {
    const [one, two, three] = ranks ?? [];
    return [two, one, three].map((r, i) => ({ r, i })).filter((x) => x.r);
  }, [ranks]);
  const nodes = useMemo((): NodeSpec[] => {
    const best = Math.max(1, ...(ranks ?? []).map((r) => r.score));
    const floor = top + 52 + HERO - 54;
    const step = (width - 40) / 3;
    if (ranks?.length === 0)
      // Three pegs with nobody on them.
      return [0, 1, 2].map((i): NodeSpec => {
        const x = 20 + step * (i + 0.5);
        return {
          id: `podium-empty-${i}`,
          model: { kind: "peg", height: [1.5, 2.3, 1.1][i] as number },
          pos: [x, floor, 0],
          rot: [-0.34, 0, 0],
          size: step * 0.44,
          from: { pos: [x, floor + 400, 0] },
          exit: { pos: [x, floor + 400, 0], fade: 0 },
          shadow: { y: floor + 6, w: step * 0.56 },
        };
      });
    return podium.flatMap(({ r, i }) => {
      if (!r) return [];
      const discs = Math.max(1, Math.round((r.score / best) * 9));
      const x = 20 + step * (i + 0.5);
      return [
        {
          id: `podium-${r.id}`,
          model: { kind: "peg" as const, height: discs * 0.24 + 0.4 },
          pos: [x, floor, 0] as const,
          rot: [-0.34, 0, 0] as const,
          size: step * 0.44,
          from: { pos: [x, floor + 400, 0] as const },
          exit: { pos: [x, floor + 400, 0] as const, fade: 0 },
          shadow: { y: floor + 6, w: step * 0.56 },
        },
        ...Array.from(
          { length: discs },
          (_, k): NodeSpec => ({
            id: `podium-${r.id}-${k}`,
            parent: `podium-${r.id}`,
            model: {
              kind: "disc",
              r: 0.92,
              t: 0.225,
              color: r.grams ? loadColor(r.grams, unit) : "#4A4F54",
              ...(r.rank === 1 && { brass: true }),
            },
            pos: [0, -k * 0.24, 0],
            from: { pos: [0, -5 - k * 1.2, 0], fade: 0 },
            exit: { pos: [0, -6, 0], fade: 0 },
            heft: 0.7,
            onSeat: k === discs - 1 ? () => Haptic.plateOn(0.4) : undefined,
          }),
        ),
      ];
    });
  }, [podium, ranks, top, width, unit]);
  const scroll = useStage(nodes);
  const focus = board === "activity" ? activity : exercise;

  const choose = (id: Uuid) => {
    Haptic.click();
    setPicked(id);
    setSearching(false);
    setQuery("");
  };
  const options: readonly { id: Uuid; equipment: string | null }[] = (
    deferred.trim()
      ? results
      : quick
          .map((id) => catalog.items.find((e) => e.id === id))
          .filter((e): e is ExerciseItem => e !== undefined)
  ).map((e) => ({ id: e.id, equipment: e.equipment }));

  if (focus.data === undefined)
    return (
      <Screen onBack="auto">
        <Reading
          what="leaderboard"
          error={focus.error}
          onRetry={() => void focus.refresh()}
        />
      </Screen>
    );
  return (
    <Screen onBack="auto">
      <ScrollView
        {...scroll}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.body, { paddingBottom: 40 + bottom }]}
        refreshControl={
          <RefreshControl
            refreshing={focus.refreshing}
            onRefresh={focus.onRefresh}
            tintColor={c.text}
            colors={[c.text]}
          />
        }
      >
        <View style={styles.hero} />
        <Detents
          label="Leaderboard"
          value={board}
          onChange={setBoard}
          options={[
            { value: "activity", label: "Activity", glyph: "history" },
            { value: "exercise", label: "Exercise", glyph: "bar" },
          ]}
        />
        {board === "activity" ? (
          <Detents
            label="Time window"
            value={days}
            onChange={setDays}
            options={ACTIVITY_WINDOWS}
          />
        ) : (
          <>
            <Detents
              label="Time range"
              value={range}
              onChange={setRange}
              options={COMPARE_RANGES}
            />
            <Pressable
              onPress={() => setSearching(true)}
              accessibilityRole="button"
              accessibilityLabel={`Exercise: ${exerciseId ? nameOf(exerciseId) : "none"}`}
              accessibilityHint="Picks another"
              style={styles.pick}
            >
              <Text style={styles.pickName} numberOfLines={1}>
                {exerciseId ? nameOf(exerciseId) : "Exercise"}
              </Text>
              <Glyph name="down" size={24} color={c.muted} />
            </Pressable>
          </>
        )}
        {ranks?.map((r) => (
          <View
            key={r.id}
            style={[styles.rank, r.self && styles.self]}
            accessible
            accessibilityLabel={`Rank ${r.rank}, ${r.name}, ${r.said}, ${r.detail.replaceAll("\u2003", ", ")}`}
          >
            <Text
              style={[
                styles.place,
                r.rank === 1 && { color: r.self ? c.pr : c.brass },
                r.self && r.rank !== 1 && styles.ink,
              ]}
            >
              {r.rank}
            </Text>
            <View style={styles.flex}>
              <Text
                style={[styles.name, r.self && styles.ink]}
                numberOfLines={1}
              >
                {r.name}
              </Text>
              <Text
                style={[styles.detail, r.self && styles.inkSoft]}
                numberOfLines={1}
              >
                {r.detail}
              </Text>
            </View>
            <Text style={[styles.value, r.self && styles.ink]}>{r.value}</Text>
          </View>
        ))}
        {ranks?.length === 0 && <Text style={styles.none}>Nobody yet</Text>}
      </ScrollView>
      <Sheet visible={searching} onClose={() => setSearching(false)}>
        <Field
          label="Search"
          accessibilityLabel="Search exercises"
          value={query}
          onChangeText={setQuery}
          onClear={() => setQuery("")}
          autoCorrect={false}
          returnKeyType="search"
        />
        {options.map((o) => (
          <Choice
            key={o.id}
            glyph={equipmentGlyph(o.equipment)}
            label={nameOf(o.id)}
            selected={o.id === exerciseId}
            onPress={() => choose(o.id)}
          />
        ))}
        {deferred.trim() !== "" && results.length === 0 && (
          <Text style={styles.none}>Nothing here</Text>
        )}
      </Sheet>
    </Screen>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  body: { paddingHorizontal: 20, gap: 12 },
  // The podium stands here, on the stage behind.
  hero: { height: HERO },
  pick: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 10 },
  pickName: { flexShrink: 1, fontSize: 24 },
  rank: {
    minHeight: 68,
    borderRadius: 10,
    marginHorizontal: -10,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
  },
  self: { backgroundColor: c.primary },
  ink: { color: c.onPrimary },
  inkSoft: { color: c.onPrimary, opacity: 0.75 },
  place: { width: 30, fontSize: 40, fontWeight: "800", color: c.muted },
  name: { fontSize: 25, lineHeight: 28, fontWeight: "800" },
  detail: { fontSize: 17, color: c.muted },
  value: { fontSize: 32, fontWeight: "800" },
  none: { fontSize: 22, color: c.muted, textAlign: "center", padding: 24 },
}));
