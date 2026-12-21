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
import { Stack } from "expo-router";
import {
  type MutableRefObject,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useHiddenFriends } from "@/friends/actions";
import {
  Avatar,
  Button,
  Card,
  SectionTitle,
  Segmented,
} from "@/friends/components";
import { setValueLabel } from "@/friends/logic";
import {
  COMPARE_RANGES,
  countLabel,
  filterRankedEntries,
  oneRmLabel,
  totalTimeLabel,
  volumeOrZero,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { Chip } from "@/ui/chip";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles, useColors } from "@/ui/theme";

type Board = "activity" | "exercise";

const ACTIVITY_WINDOWS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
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

const MEDALS = ["🥇", "🥈", "🥉"];

/** Friendly rankings across you and your friends (readGroup*Leaderboard). */
export default function LeaderboardsScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const [board, setBoard] = useState<Board>("activity");
  const [refreshing, setRefreshing] = useState(false);
  const refreshActive = useRef<(() => Promise<void>) | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const onRefresh = () => {
    setRefreshing(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .then(() => refreshActive.current?.())
      .finally(() => {
        if (mounted.current) setRefreshing(false);
      });
  };

  return (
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
      <Stack.Screen options={{ title: "Leaderboards" }} />
      <Segmented
        label="Leaderboard"
        value={board}
        onChange={setBoard}
        options={[
          { value: "activity", label: "Activity" },
          { value: "exercise", label: "Exercise" },
        ]}
      />
      {board === "activity" ? (
        <ActivityBoard refreshRef={refreshActive} />
      ) : (
        <ExerciseBoard refreshRef={refreshActive} />
      )}
    </ScrollView>
  );
}

function ActivityBoard({
  refreshRef,
}: {
  refreshRef: MutableRefObject<(() => Promise<void>) | null>;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const removedIds = useHiddenFriends();
  const [days, setDays] = useState<ActivityWindow>("30");
  const windowDays = Number(days);
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readGroupActivityLeaderboard(db, { nowMs, days: windowDays }),
    [windowDays],
  );
  const { data, refresh } = useFocusedRead<GroupActivityLeaderboard>(read, {
    errorTitle: "Couldn't load leaderboard",
  });
  useEffect(() => {
    refreshRef.current = refresh;
    return () => {
      if (refreshRef.current === refresh) refreshRef.current = null;
    };
  }, [refresh, refreshRef]);
  const entries =
    data && data.days === windowDays
      ? filterRankedEntries(data.entries, removedIds)
      : null;
  return (
    <>
      <Segmented
        label="Time window"
        value={days}
        onChange={setDays}
        options={ACTIVITY_WINDOWS}
      />
      <Text style={styles.caption}>
        Ranked by workouts finished, then volume.
      </Text>
      {entries && (
        <Card>
          {entries.map((e, i) => {
            const self = e.owner.userId === app.ownerId;
            const name = self ? "You" : e.owner.displayName;
            const detail = [
              countLabel(e.totalSets, "set"),
              volumeOrZero(e.totalVolumeG, app.weightUnit),
              totalTimeLabel(e.durationMs),
            ].join(" · ");
            return (
              <RankRow
                key={e.owner.userId}
                rank={e.rank}
                first={i === 0}
                name={name}
                self={self}
                value={String(e.workoutCount)}
                valueLabel={e.workoutCount === 1 ? "workout" : "workouts"}
                detail={detail}
              />
            );
          })}
        </Card>
      )}
    </>
  );
}

function ExerciseBoard({
  refreshRef,
}: {
  refreshRef: MutableRefObject<(() => Promise<void>) | null>;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const catalog = useExerciseCatalog();
  const removedIds = useHiddenFriends();
  const [range, setRange] = useState<CompareRange>("all");
  const [picked, setPicked] = useState<Uuid | null>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);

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

  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      exerciseId === null
        ? Promise.resolve(null)
        : readGroupExerciseLeaderboard(db, { exerciseId, nowMs, range }),
    [exerciseId, range],
  );
  const { data, refresh } = useFocusedRead<GroupExerciseLeaderboard | null>(
    read,
    {
      errorTitle: "Couldn't load leaderboard",
    },
  );
  useEffect(() => {
    refreshRef.current = refresh;
    return () => {
      if (refreshRef.current === refresh) refreshRef.current = null;
    };
  }, [refresh, refreshRef]);
  const choose = (item: ExerciseItem) => {
    setPicked(item.id);
    setSearching(false);
    setQuery("");
  };
  const matching =
    data && data.exerciseId === exerciseId && data.range === range
      ? data
      : null;
  const entries = matching
    ? filterRankedEntries(matching.entries, removedIds)
    : null;

  return (
    <>
      <Card>
        <Text style={styles.pickLabel}>Exercise</Text>
        <View style={styles.pickRow}>
          <Text style={styles.pickName} numberOfLines={2}>
            {exerciseId ? nameOf(exerciseId) : "Pick an exercise"}
          </Text>
          <Button
            kind="plain"
            label={searching ? "Cancel" : "Change"}
            accessibilityLabel={searching ? "Cancel search" : "Change exercise"}
            onPress={() => {
              setSearching((s) => !s);
              setQuery("");
            }}
          />
        </View>
        {searching ? (
          <>
            <TextField
              value={query}
              onChangeText={setQuery}
              onClear={() => setQuery("")}
              placeholder="Search exercises"
              autoFocus
              autoCorrect={false}
              returnKeyType="search"
              accessibilityLabel="Search exercises"
            />
            {results.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => choose(item)}
                accessibilityRole="button"
                accessibilityLabel={item.name}
                style={({ pressed }) => [
                  styles.result,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.resultText} numberOfLines={1}>
                  {item.name}
                </Text>
              </Pressable>
            ))}
            {deferred.trim() !== "" && results.length === 0 && (
              <Text style={styles.muted}>No exercise matches.</Text>
            )}
          </>
        ) : (
          <View style={styles.chips}>
            {quick.map((id) => (
              <Chip
                key={id}
                label={nameOf(id)}
                selected={id === exerciseId}
                onPress={() => setPicked(id)}
              />
            ))}
          </View>
        )}
      </Card>
      <Segmented
        label="Time range"
        value={range}
        onChange={setRange}
        options={COMPARE_RANGES}
      />
      <Text style={styles.caption}>
        Ranked by best working set (e1RM for weighted lifts), warm-ups left out.
      </Text>
      {matching && entries && (
        <>
          <SectionTitle title={nameOf(matching.exerciseId)} />
          {entries.length === 0 ? (
            <Card>
              <Text style={styles.muted}>
                Nobody has logged this exercise in this range. Be the first.
              </Text>
            </Card>
          ) : (
            <Card>
              {entries.map((e, i) => {
                const self = e.owner.userId === app.ownerId;
                const best = e.bestSet
                  ? setValueLabel(e.bestSet, app.weightUnit)
                  : "";
                const oneRm = oneRmLabel(e.bestOneRmG, app.weightUnit);
                return (
                  <RankRow
                    key={e.owner.userId}
                    rank={e.rank}
                    first={i === 0}
                    name={self ? "You" : e.owner.displayName}
                    self={self}
                    value={best || "Warm-ups only"}
                    valueLabel={oneRm}
                    detail={countLabel(e.completedSetCount, "set")}
                  />
                );
              })}
            </Card>
          )}
        </>
      )}
    </>
  );
}

function RankRow({
  rank,
  first,
  name,
  self,
  value,
  valueLabel,
  detail,
}: {
  rank: number;
  first: boolean;
  name: string;
  self: boolean;
  value: string;
  valueLabel: string;
  detail: string;
}) {
  const styles = useStyles();
  const medal = MEDALS[rank - 1];
  return (
    <View
      style={[styles.rankRow, !first && styles.divider, self && styles.selfRow]}
      accessible
      accessibilityLabel={`Rank ${rank}, ${name}, ${value}${valueLabel ? ` ${valueLabel}` : ""}, ${detail}`}
    >
      <Text style={[styles.rank, medal !== undefined && styles.medal]}>
        {medal ?? rank}
      </Text>
      <Avatar name={name} size={36} highlight={self} />
      <View style={styles.rankBody}>
        <Text
          style={[styles.rankName, self && styles.selfName]}
          numberOfLines={1}
        >
          {name}
        </Text>
        <Text style={styles.rankDetail} numberOfLines={2}>
          {detail}
        </Text>
      </View>
      <View style={styles.rankValueBox}>
        <Text style={styles.rankValue} numberOfLines={1}>
          {value}
        </Text>
        {valueLabel ? (
          <Text style={styles.rankValueLabel} numberOfLines={1}>
            {valueLabel}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 12, paddingBottom: 32 },
  muted: { color: c.muted, fontSize: 14 },
  pressed: { opacity: 0.7 },
  caption: { color: c.muted, fontSize: 13, marginHorizontal: 4 },
  pickLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: c.muted,
    textTransform: "uppercase",
    letterSpacing: 0.6,
  },
  pickRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  pickName: { flex: 1, fontSize: 18, fontWeight: "700" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  result: {
    minHeight: 44,
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: c.secondary,
  },
  resultText: { fontSize: 15 },
  rankRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 12,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.secondary },
  selfRow: { backgroundColor: c.secondary, borderTopColor: "transparent" },
  rank: {
    width: 28,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "800",
    color: c.muted,
    fontVariant: ["tabular-nums"],
  },
  medal: { fontSize: 22 },
  rankBody: { flex: 1, gap: 2 },
  rankName: { fontSize: 16, fontWeight: "600" },
  rankDetail: {
    color: c.muted,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
  },
  selfName: { fontWeight: "800" },
  rankValueBox: { alignItems: "flex-end", maxWidth: "45%" },
  rankValue: {
    fontSize: 16,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  rankValueLabel: { fontSize: 12, color: c.muted },
}));
