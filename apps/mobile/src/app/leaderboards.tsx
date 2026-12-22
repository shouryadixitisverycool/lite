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
import { Pressable, View } from "react-native";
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
  volumeOrZero,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { compactVolume } from "@/history/logic";
import { Field } from "@/space/field";
import { Glyph } from "@/space/glyph";
import { Key } from "@/space/key";
import {
  BLOCK_INK,
  HUES,
  type MuscleGroup,
  muscleGroup,
} from "@/space/muscles";
import { Blank, Fault, Line, Page, Unread } from "@/space/page";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

type Board = "activity" | "exercise";

const ACTIVITY_WINDOWS = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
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
    <Page refreshing={refreshing} onRefresh={onRefresh}>
      <Tabs
        label="Leaderboard"
        value={board}
        onChange={setBoard}
        options={[
          { value: "activity", label: "Workouts" },
          { value: "exercise", label: "Lift" },
        ]}
      />
      {board === "activity" ? (
        <ActivityBoard refreshRef={refreshActive} />
      ) : (
        <ExerciseBoard refreshRef={refreshActive} />
      )}
    </Page>
  );
}

function Tabs<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.keys} accessibilityLabel={label}>
      {options.map((o) => (
        <Key
          key={o.value}
          wide
          size={42}
          label={o.label}
          selected={o.value === value}
          onPress={() => onChange(o.value)}
        />
      ))}
    </View>
  );
}

function ActivityBoard({
  refreshRef,
}: {
  refreshRef: MutableRefObject<(() => Promise<void>) | null>;
}) {
  const app = useAppStore();
  const removedIds = useHiddenFriends();
  const [days, setDays] = useState<ActivityWindow>("30");
  const windowDays = Number(days);
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readGroupActivityLeaderboard(db, { nowMs, days: windowDays }),
    [windowDays],
  );
  const { data, failure, refresh } = useFocusedRead<GroupActivityLeaderboard>(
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
  const entries =
    data && data.days === windowDays
      ? filterRankedEntries(data.entries, removedIds)
      : null;
  return (
    <>
      <Tabs
        label="Time window"
        value={days}
        onChange={setDays}
        options={ACTIVITY_WINDOWS}
      />
      <Unread failure={failure} onRetry={() => void refresh()} />
      {entries?.length === 0 && <Blank glyph="rank" text="Nobody yet" />}
      {entries && entries.length > 0 && (
        <Podium
          rows={entries.map((e) => {
            const self = e.owner.userId === app.ownerId;
            return {
              id: e.owner.userId,
              rank: e.rank,
              self,
              name: self ? "You" : e.owner.displayName,
              // Ranked by workouts, then volume, so a tie still stands level.
              score: e.workoutCount,
              value: String(e.workoutCount),
              sub: compactVolume(e.totalVolumeG, app.weightUnit),
              spoken: `${countLabel(e.workoutCount, "workout")}, ${countLabel(e.totalSets, "set")}, ${volumeOrZero(e.totalVolumeG, app.weightUnit)}, ${totalTimeLabel(e.durationMs)}`,
            };
          })}
        />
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
  const { data, failure, refresh } =
    useFocusedRead<GroupExerciseLeaderboard | null>(read, {
      errorTitle: "Couldn't load leaderboard",
    });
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

  const hue = muscleGroup(
    catalog.items.find((i) => i.id === exerciseId)?.primaryMuscles,
  );
  return (
    <>
      <Pressable
        onPress={() => {
          Haptic.tick();
          setSearching((v) => !v);
          setQuery("");
        }}
        accessibilityRole="button"
        accessibilityLabel={
          searching
            ? "Cancel search"
            : `${exerciseId ? nameOf(exerciseId) : "Pick an exercise"}. Change exercise`
        }
        style={styles.pick}
      >
        <Text style={styles.pickName} numberOfLines={2}>
          {exerciseId ? nameOf(exerciseId) : "Pick a lift"}
        </Text>
        <Glyph name={searching ? "close" : "search"} size={26} />
      </Pressable>
      {searching ? (
        <View>
          <Field
            label="Search exercises"
            placeholder=""
            value={query}
            onChangeText={setQuery}
            autoFocus
            returnKeyType="search"
          />
          {(deferred.trim()
            ? results
            : quick.flatMap((id) => {
                const item = catalog.items.find((i) => i.id === id);
                return item ? [item] : [];
              })
          ).map((item) => (
            <Line
              key={item.id}
              title={item.name}
              a11y={item.name}
              onPress={() => choose(item)}
            />
          ))}
          {deferred.trim() !== "" && results.length === 0 && (
            <Fault text={`No "${deferred.trim()}"`} />
          )}
        </View>
      ) : (
        <Tabs
          label="Time range"
          value={range}
          onChange={setRange}
          options={COMPARE_RANGES.map((r) => ({
            value: r.value,
            label:
              { "30d": "30d", "3m": "3M", "1y": "1Y", all: "All" }[r.value] ??
              r.label,
          }))}
        />
      )}
      {!searching && (
        <Unread failure={failure} onRetry={() => void refresh()} />
      )}
      {!searching && matching && entries && entries.length === 0 && (
        <Blank glyph="rank" text="Nobody yet" />
      )}
      {!searching && matching && entries && entries.length > 0 && (
        <Podium
          group={hue}
          rows={entries.map((e) => {
            const self = e.owner.userId === app.ownerId;
            const best = e.bestSet
              ? setValueLabel(e.bestSet, app.weightUnit)
              : "Warm-ups";
            const oneRm = oneRmLabel(e.bestOneRmG, app.weightUnit);
            return {
              id: e.owner.userId,
              rank: e.rank,
              self,
              name: self ? "You" : e.owner.displayName,
              score: e.bestOneRmG ?? entries.length + 1 - e.rank,
              value: best,
              sub: oneRm,
              spoken: `${best}, ${oneRm}, ${countLabel(e.completedSetCount, "set")}`,
            };
          })}
        />
      )}
    </>
  );
}

const TALL = 330;

/** Everyone on the same ground. Taller is ahead, and yours is in ink. */
function Podium({
  rows,
  group,
}: {
  rows: readonly {
    id: string;
    rank: number;
    self: boolean;
    name: string;
    score: number;
    value: string;
    sub: string;
    spoken: string;
  }[];
  group?: MuscleGroup;
}) {
  const styles = useStyles();
  const c = useColors();
  const top = Math.max(1, ...rows.map((r) => r.score));
  const hue = group ? HUES[group].front : c.secondary;
  return (
    <View style={styles.podium}>
      {rows.map((r) => {
        const h = Math.max(62, (r.score / top) * TALL);
        return (
          <View
            key={r.id}
            style={styles.stand}
            accessible
            accessibilityLabel={`Rank ${r.rank}, ${r.name}, ${r.spoken}`}
          >
            <Text style={styles.value} numberOfLines={1} adjustsFontSizeToFit>
              {r.value}
            </Text>
            <Text style={styles.sub} numberOfLines={1} adjustsFontSizeToFit>
              {r.sub}
            </Text>
            <View
              style={[
                styles.column,
                { height: h, backgroundColor: r.self ? c.primary : hue },
              ]}
            >
              <Text
                style={[
                  styles.rank,
                  { color: r.self ? c.onPrimary : group ? BLOCK_INK : c.text },
                ]}
              >
                {r.rank}
              </Text>
            </View>
            <Text style={styles.name} numberOfLines={1}>
              {r.name}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  keys: { flexDirection: "row", gap: 6 },
  pick: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60 },
  pickName: { flex: 1, fontSize: 32, lineHeight: 34, fontWeight: "800" },
  podium: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 10,
    minHeight: TALL + 110,
  },
  stand: { flex: 1, maxWidth: 120 },
  value: {
    fontSize: 25,
    lineHeight: 28,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  sub: { fontSize: 17, lineHeight: 20, color: c.muted, fontWeight: "600" },
  column: { marginTop: 6, justifyContent: "flex-end", padding: 8 },
  rank: { fontSize: 44, lineHeight: 46, fontWeight: "800" },
  name: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: "800",
    borderTopWidth: 4,
    borderTopColor: c.text,
    paddingTop: 4,
  },
}));
