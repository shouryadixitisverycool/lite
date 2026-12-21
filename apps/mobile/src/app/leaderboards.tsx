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
import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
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
  oneRmLabel,
  totalTimeLabel,
  volumeOrZero,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { Chip } from "@/ui/chip";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";

type Board = "activity" | "exercise";

const ACTIVITY_WINDOWS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
] as const;
type ActivityWindow = (typeof ACTIVITY_WINDOWS)[number]["value"];

// Big lifts most groups share, for the exercise board before you've picked
// one. Looked up by name so a library rename fails a test, not a screen.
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
  const [board, setBoard] = useState<Board>("activity");
  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      keyboardShouldPersistTaps="handled"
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
      {board === "activity" ? <ActivityBoard /> : <ExerciseBoard />}
    </ScrollView>
  );
}

function ActivityBoard() {
  const styles = useStyles();
  const app = useAppStore();
  const [days, setDays] = useState<ActivityWindow>("30");
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readGroupActivityLeaderboard(db, { nowMs, days: Number(days) }),
    [days],
  );
  const { data } = useFocusedRead<GroupActivityLeaderboard>(read, {
    errorTitle: "Couldn't load leaderboard",
  });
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
      {data && (
        <Card>
          {data.entries.map((e, i) => {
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

function ExerciseBoard() {
  const styles = useStyles();
  const app = useAppStore();
  const catalog = useExerciseCatalog();
  const [range, setRange] = useState<CompareRange>("all");
  const [picked, setPicked] = useState<Uuid | null>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);

  // Your recent exercises first, then the big lifts, without repeats.
  const quick = useMemo(
    () =>
      [...new Set([...catalog.recentIds, ...STARTERS])].slice(0, QUICK_PICKS),
    [catalog.recentIds],
  );
  const exerciseId = picked ?? quick[0] ?? STARTERS[0] ?? null;
  const results = useMemo(
    () =>
      deferred.trim()
        ? searchExercises(catalog.items, { query: deferred }).slice(
            0,
            SEARCH_RESULTS,
          )
        : [],
    [catalog.items, deferred],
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
  const { data } = useFocusedRead<GroupExerciseLeaderboard | null>(read, {
    errorTitle: "Couldn't load leaderboard",
  });
  const choose = (item: ExerciseItem) => {
    setPicked(item.id);
    setSearching(false);
    setQuery("");
  };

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
        Ranked by estimated one-rep max, warm-ups left out.
      </Text>
      {data && data.exerciseId === exerciseId && (
        <>
          <SectionTitle title={nameOf(data.exerciseId)} />
          {data.entries.length === 0 ? (
            <Card>
              <Text style={styles.muted}>
                Nobody has logged this exercise in this range. Be the first.
              </Text>
            </Card>
          ) : (
            <Card>
              {data.entries.map((e, i) => {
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
