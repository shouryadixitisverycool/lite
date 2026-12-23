import {
  type CompareRange,
  readFriendCompare,
  type SharedExerciseLifterStats,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends } from "@/friends/actions";
import { setValueLabel } from "@/friends/logic";
import {
  COMPARE_RANGES,
  countLabel,
  groupDigits,
  leader,
  muscleShareRows,
  oneRmLabel,
  percentLabel,
  sharedExerciseLeader,
  shares,
  totalTimeLabel,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { compactVolume } from "@/history/logic";
import { Detents, Pad, Screen } from "@/iron/kit";
import { bare } from "@/iron/load";
import { Missing, Reading } from "@/iron/missing";
import { BarSide } from "@/iron/pegs";
import type { NodeSpec } from "@/iron/stage";
import { useStage } from "@/iron/use-stage";
import { useColorScheme } from "@/ui/color-scheme";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

// Shared exercises past this many sit behind a pad.
const SHARED_SHOWN = 6;
const HERO = 246;
const DISCS = 12;

type Metric = "volume" | "workouts" | "time" | "sets";

/** You and a friend on a balance. Tap a number to weigh it. */
export default function CompareScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const [range, setRange] = useState<CompareRange>("30d");
  const [allShared, setAllShared] = useState(false);

  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readFriendCompare(db, {
        selfId: app.ownerId,
        friendId: userId,
        nowMs,
        range,
      }),
    [app.ownerId, userId, range],
  );
  const { data, error, refresh, refreshing, onRefresh } = useFocusedRead(read, {
    errorTitle: "Couldn't compare",
  });
  const removedIds = useHiddenFriends();
  const hidden = removedIds.has(userId);

  const [metric, setMetric] = useState<Metric>("volume");
  const { width } = useWindowDimensions();
  const { top } = useSafeAreaInsets();
  // The last range stays on the balance until the new one lands.
  const current = data && (data.range === range || !error) ? data : null;
  const unit = app.weightUnit;
  const totals = current && {
    volume: [current.self.totalVolumeG, current.friend.totalVolumeG] as const,
    workouts: [current.self.workoutCount, current.friend.workoutCount] as const,
    time: [current.self.durationMs, current.friend.durationMs] as const,
    sets: [
      current.self.totalCompletedSets,
      current.friend.totalCompletedSets,
    ] as const,
  };
  const dark = useColorScheme() === "dark";
  const [a, b] = totals ? totals[metric] : [0, 0];
  const nodes = useMemo((): NodeSpec[] => {
    const [mine] = a + b > 0 ? shares(a, b) : [0.5];
    // Down is heavier. A full tilt is all of it on one side.
    const tilt = (0.5 - mine) * 0.9;
    const y = top + 52 + 150;
    const reach = width * 0.33;
    const size = reach / 3;
    const side = (dir: -1 | 1, share: number, color: string): NodeSpec[] => {
      const x = width / 2 + dir * reach * Math.cos(tilt);
      const floor = y + dir * reach * Math.sin(tilt) - size * 0.1;
      // Nothing against nothing: two empty pans.
      const count = a + b > 0 ? Math.round(share * DISCS) : 0;
      return [
        {
          id: `pan${dir}`,
          model: { kind: "peg", height: 2.4 },
          pos: [x, floor, 10],
          rot: [-0.3, 0, 0],
          size: size * 1.02,
          heft: 0.7,
        },
        ...Array.from(
          { length: count },
          (_, i): NodeSpec => ({
            id: `pan${dir}-${i}`,
            parent: `pan${dir}`,
            model: { kind: "disc", r: 0.86, t: 0.17, color },
            pos: [0, -i * 0.185, 0],
            from: { pos: [0, -4 - i, 0], fade: 0 },
            exit: { pos: [0, -5, 0], fade: 0 },
            onSeat: i === count - 1 ? () => Haptic.plateOn(share) : undefined,
          }),
        ),
      ];
    };
    return [
      {
        id: "beam",
        model: { kind: "beam" },
        pos: [width / 2, y, 0],
        rot: [0, 0, tilt],
        size,
        heft: 0.8,
        from: { rot: [0, 0, 0] },
      },
      {
        id: "stand",
        model: { kind: "rod", length: 0.62 },
        pos: [width / 2, y + size * 0.7, -20],
        size,
        shadow: { y: y + size * 1.4, w: width * 0.36 },
      },
      ...side(-1, mine, dark ? "#E9E7E1" : "#24272B"),
      ...side(1, 1 - mine, dark ? "#6B737A" : "#8D969D"),
    ];
  }, [a, b, width, top, dark]);
  const gone =
    hidden ||
    (data !== undefined &&
      (data.friend.owner === null || data.friend.owner.self));
  const scroll = useStage(gone || !current ? undefined : nodes);

  if (gone)
    return (
      <Screen onBack="auto">
        <Missing
          bare="tag"
          title="You're no longer friends"
          action="Friends"
          onAction={() => router.dismissTo("/friends")}
        />
      </Screen>
    );
  if (!data?.friend.owner)
    return (
      <Screen onBack="auto">
        <Reading
          what="comparison"
          error={error}
          onRetry={() => void refresh()}
        />
      </Screen>
    );

  const friendName = data.friend.owner.displayName;
  const muscles = current
    ? muscleShareRows(
        current.self.muscleDistribution,
        current.friend.muscleDistribution,
      )
    : [];
  const shared = current
    ? allShared
      ? current.sharedExercises
      : current.sharedExercises.slice(0, SHARED_SHOWN)
    : [];
  const rows: { key: Metric; label: string; format: (n: number) => string }[] =
    [
      {
        key: "volume",
        label: "Lifted",
        format: (g) => compactVolume(g, unit),
      },
      { key: "workouts", label: "Workouts", format: groupDigits },
      { key: "time", label: "Time", format: totalTimeLabel },
      { key: "sets", label: "Sets", format: groupDigits },
    ];

  return (
    <Screen onBack="auto">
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
        <View style={styles.hero} pointerEvents="none" />
        <View style={styles.names}>
          <Text style={styles.who}>You</Text>
          <Text
            style={[styles.who, styles.right, styles.friend]}
            numberOfLines={1}
          >
            {friendName}
          </Text>
        </View>
        <Detents
          label="Time range"
          value={range}
          onChange={setRange}
          options={COMPARE_RANGES}
        />
        {totals &&
          rows.map(({ key, label, format }) => {
            const [mine, theirs] = totals[key];
            const lead = leader(mine, theirs);
            const on = key === metric;
            return (
              <Pressable
                key={key}
                onPress={() => {
                  if (on) return;
                  Haptic.lift(0.3);
                  setMetric(key);
                }}
                accessibilityRole="button"
                accessibilityLabel={`${label}: you ${format(mine)}, ${friendName} ${format(theirs)}`}
                accessibilityHint="Weighs it"
                accessibilityState={{ selected: on }}
                style={[styles.total, on && styles.totalOn]}
              >
                <Text style={[styles.value, lead === 1 && styles.behind]}>
                  {format(mine)}
                </Text>
                <Text style={styles.label}>{label}</Text>
                <Text
                  style={[
                    styles.value,
                    styles.right,
                    styles.friend,
                    lead === -1 && styles.behind,
                  ]}
                >
                  {format(theirs)}
                </Text>
              </Pressable>
            );
          })}

        {muscles.map((m) => (
          <View
            key={m.muscle}
            style={styles.muscle}
            accessible
            accessibilityLabel={`${m.label}: you ${percentLabel(m.self)}, ${friendName} ${percentLabel(m.friend)} of sets`}
          >
            <View style={styles.wing}>
              <View
                style={[
                  styles.mine,
                  { width: `${Math.min(100, m.self * 200)}%` },
                ]}
              />
            </View>
            <Text style={styles.muscleName} numberOfLines={1}>
              {m.label}
            </Text>
            <View style={styles.wing}>
              <View
                style={[
                  styles.theirs,
                  { width: `${Math.min(100, m.friend * 200)}%` },
                ]}
              />
            </View>
          </View>
        ))}

        {shared.map((ex) => {
          const lead = sharedExerciseLeader(ex.self, ex.friend);
          return (
            <View key={ex.exerciseId} style={styles.shared}>
              <Text style={styles.exercise} numberOfLines={1}>
                {ex.exerciseName ?? "Unknown exercise"}
              </Text>
              <View style={styles.pair}>
                <Best
                  who="You"
                  stats={ex.self}
                  unit={unit}
                  ahead={lead === -1}
                />
                <Best
                  who={friendName}
                  stats={ex.friend}
                  unit={unit}
                  ahead={lead === 1}
                />
              </View>
            </View>
          );
        })}
        {current && current.sharedExercises.length > SHARED_SHOWN && (
          <Pad
            kind="bare"
            glyph={allShared ? "up" : "down"}
            accessibilityLabel={
              allShared
                ? "Show fewer"
                : `Show all ${current.sharedExercises.length}`
            }
            onPress={() => setAllShared((s) => !s)}
          />
        )}
      </ScrollView>
    </Screen>
  );
}

function Best({
  who,
  stats,
  unit,
  ahead,
}: {
  who: string;
  stats: SharedExerciseLifterStats;
  unit: WeightUnit;
  ahead: boolean;
}) {
  const styles = useStyles();
  const best = stats.bestSet;
  const label = best ? setValueLabel(best, unit) : "";
  const oneRm = oneRmLabel(stats.bestOneRmG, unit);
  return (
    <View
      style={styles.best}
      accessible
      accessibilityLabel={`${who}: best ${label || "none"}${oneRm ? `, ${oneRm}` : ""}, ${countLabel(stats.completedSetCount, "set")}${ahead ? ", ahead" : ""}`}
    >
      <View style={!ahead && styles.faded}>
        <BarSide
          grams={best?.weightG ?? 0}
          unit={unit}
          height={52}
          width={150}
        />
      </View>
      <Text
        style={[styles.bestText, !ahead && styles.behind]}
        numberOfLines={1}
      >
        {best?.weightG != null && best.reps != null
          ? `${bare(best.weightG, unit)}×${best.reps}`
          : label || "–"}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  body: { paddingHorizontal: 20, gap: 12, paddingBottom: 48 },
  // The balance stands here, on the stage behind.
  hero: { height: HERO },
  names: { flexDirection: "row", gap: 16 },
  who: { flex: 1, fontSize: 32, fontWeight: "800" },
  right: { textAlign: "right" },
  total: {
    minHeight: 56,
    borderRadius: 8,
    paddingHorizontal: 12,
    marginHorizontal: -12,
    flexDirection: "row",
    alignItems: "center",
  },
  totalOn: { backgroundColor: c.well },
  value: { flex: 1, fontSize: 28, fontWeight: "800" },
  // Dark is you and grey is them, on the balance too. The heavier type is ahead.
  friend: { color: c.muted },
  behind: { fontWeight: "600" },
  label: { fontSize: 18, color: c.muted },
  muscle: { flexDirection: "row", alignItems: "center", gap: 10, height: 28 },
  muscleName: { width: 92, fontSize: 17, textAlign: "center" },
  wing: { flex: 1, height: 16 },
  mine: {
    height: 16,
    borderRadius: 2,
    alignSelf: "flex-end",
    backgroundColor: c.text,
  },
  theirs: { height: 16, borderRadius: 2, backgroundColor: c.muted },
  shared: { gap: 6, paddingTop: 10 },
  exercise: { fontSize: 21 },
  pair: { flexDirection: "row", justifyContent: "space-between" },
  best: { alignItems: "center", gap: 2 },
  faded: { opacity: 0.45 },
  bestText: { fontSize: 26, fontWeight: "800" },
}));
