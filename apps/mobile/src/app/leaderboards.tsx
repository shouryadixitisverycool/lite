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
import {
  type MutableRefObject,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useHiddenFriends } from "@/friends/actions";
import { Avatar, Card, SectionTitle } from "@/friends/components";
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
import { useFriendsSafe } from "@/sync/connection-sheet";
import { ConnectionTitle } from "@/sync/connection-title";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { FailedRead } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { Segmented } from "@/ui/segmented";
import { useListEnd } from "@/ui/tab-room";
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

/** Friendly rankings across you and your friends (readGroup*Leaderboard). */
export default function LeaderboardsScreen() {
  const styles = useStyles();
  const end = useListEnd(32);
  const c = useColors();
  const app = useAppStore();
  const safe = useFriendsSafe();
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
    Haptic.tick();
    setRefreshing(true);
    void app.sync
      .refresh()
      .then(() => refreshActive.current?.())
      .finally(() => {
        if (mounted.current) setRefreshing(false);
      });
  };

  return (
    <ScrollView
      contentContainerStyle={[styles.screen, end]}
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
      <ConnectionTitle title="Leaderboards" shows="asked" safe={safe} />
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
  const answers = (d: GroupActivityLeaderboard) => d.days === windowDays;
  const { data, outdated, failure, refresh } =
    useFocusedRead<GroupActivityLeaderboard>(read, {
      errorTitle: "Couldn't load leaderboard",
      failsOnPage: true,
      answers,
    });
  useEffect(() => {
    refreshRef.current = refresh;
    return () => {
      if (refreshRef.current === refresh) refreshRef.current = null;
    };
  }, [refresh, refreshRef]);
  // The last window's board stays until this one's is read, so nothing jumps.
  // If that read fails it goes, or its numbers would pass for this window's.
  const entries =
    data && (answers(data) || !outdated)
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
      <Text role="small" style={styles.caption}>
        Ranked by workouts finished, then volume.
      </Text>
      {!entries && failure && <FailedRead {...failure} embedded />}
      {entries && (
        <Card>
          {entries.map((e, i) => {
            const self = e.owner.userId === app.ownerId;
            const name = self ? "You" : e.owner.displayName;
            const detail = [
              countLabel(e.totalSets, "set"),
              volumeOrZero(e.totalVolumeG, app.weightUnit),
              totalTimeLabel(e.durationMs),
            ].join(", ");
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
  const answers = (d: GroupExerciseLeaderboard | null) =>
    d !== null && d.exerciseId === exerciseId && d.range === range;
  const { data, outdated, failure, refresh } =
    useFocusedRead<GroupExerciseLeaderboard | null>(read, {
      errorTitle: "Couldn't load leaderboard",
      failsOnPage: true,
      answers,
    });
  useEffect(() => {
    refreshRef.current = refresh;
    return () => {
      if (refreshRef.current === refresh) refreshRef.current = null;
    };
  }, [refresh, refreshRef]);
  const large = useLargeText();
  const choose = (item: ExerciseItem) => {
    setPicked(item.id);
    setSearching(false);
    setQuery("");
  };
  const pickedName = exerciseId ? nameOf(exerciseId) : "Pick an exercise";
  // Like the activity board: the last one stays until the next is read. Its
  // title comes from the same read, so it names the exercise it's about.
  const shown = data && (answers(data) || !outdated) ? data : null;
  const entries = shown ? filterRankedEntries(shown.entries, removedIds) : null;

  return (
    <>
      <Card>
        <Text role="small">Exercise</Text>
        <Pressable
          haptic="tap"
          feedback="dim"
          onPress={() => {
            setSearching((s) => !s);
            setQuery("");
          }}
          accessibilityRole="button"
          accessibilityLabel={`${searching ? "Cancel search" : "Change exercise"}, ${pickedName}`}
          style={[styles.pickRow, large && styles.pickRowLarge]}
        >
          <Text
            style={[
              styles.pickName,
              large ? styles.pickNameLarge : styles.pickNameEven,
            ]}
            numberOfLines={large ? undefined : 2}
          >
            {pickedName}
          </Text>
          <Text style={styles.pickAction}>
            {searching ? "Cancel" : "Change"}
          </Text>
        </Pressable>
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
                haptic="tick"
                feedback="dim"
                key={item.id}
                onPress={() => choose(item)}
                accessibilityRole="button"
                accessibilityLabel={item.name}
                style={styles.result}
              >
                <Text
                  style={styles.resultText}
                  numberOfLines={large ? undefined : 1}
                >
                  {item.name}
                </Text>
              </Pressable>
            ))}
            {deferred.trim() !== "" && results.length === 0 && (
              <Text role="small">No exercise matches.</Text>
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
      <Text role="small" style={styles.caption}>
        Ranked by best working set (estimated max for weighted lifts), warm-ups
        left out.
      </Text>
      {!shown && failure && <FailedRead {...failure} embedded />}
      {shown && entries && (
        <>
          <SectionTitle title={nameOf(shown.exerciseId)} />
          {entries.length === 0 ? (
            <Text role="small">
              Nobody has logged this exercise in this range. Be the first.
            </Text>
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
  // Large text leaves no room beside the name, so the numbers go under it.
  const stacked = useLargeText();
  return (
    <View
      style={[
        styles.rankRow,
        stacked && styles.wrap,
        !first && styles.divider,
        self && styles.selfRow,
      ]}
      accessible
      accessibilityLabel={`Rank ${rank}, ${name}, ${value}${valueLabel ? ` ${valueLabel}` : ""}, ${detail}`}
    >
      <Text role="date" style={[styles.rank, rank === 1 && styles.top]}>
        {rank}
      </Text>
      <Avatar name={name} size={36} highlight={self} />
      <View style={styles.rankBody}>
        <Text style={styles.rankName} numberOfLines={stacked ? undefined : 1}>
          {name}
        </Text>
        <Text role="small" numberOfLines={stacked ? undefined : 2}>
          {detail}
        </Text>
      </View>
      <View style={stacked ? styles.under : styles.rankValueBox}>
        <Text style={styles.rankValue} numberOfLines={stacked ? undefined : 1}>
          {value}
        </Text>
        {valueLabel ? (
          <Text role="small" style={!stacked && styles.right}>
            {valueLabel}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { paddingHorizontal: 16, paddingTop: 16, gap: 12 },
  caption: { marginTop: -4 },
  pickRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  // With large text, "Change" goes under a name it doesn't fit beside.
  pickRowLarge: { flexWrap: "wrap", justifyContent: "flex-end" },
  pickName: { fontSize: 18, fontWeight: "600" },
  pickNameEven: { flex: 1 },
  pickNameLarge: { flexGrow: 1, flexShrink: 1 },
  pickAction: {
    paddingLeft: 12,
    fontSize: 16,
    fontWeight: "600",
    color: c.primary,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  result: {
    minHeight: 48,
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  resultText: { fontSize: 16 },
  rankRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 6,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  // Your own row, so you find yourself at a glance.
  selfRow: {
    backgroundColor: c.secondary,
    borderRadius: 8,
    borderTopColor: "transparent",
  },
  rank: { minWidth: 28, textAlign: "center", color: c.muted },
  top: { color: c.text },
  rankBody: { flex: 1, gap: 2 },
  rankName: { fontWeight: "600" },
  rankValueBox: { alignItems: "flex-end", maxWidth: "45%" },
  wrap: { flexWrap: "wrap" },
  under: { width: "100%" },
  right: { textAlign: "right" },
  rankValue: { fontSize: 20, fontWeight: "600" },
}));
