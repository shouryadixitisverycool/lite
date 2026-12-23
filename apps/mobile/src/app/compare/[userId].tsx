import {
  type CompareRange,
  type ExerciseBestSet,
  readFriendCompare,
  resolveExercise,
  type SqlDatabase,
  type StoredCustomExercise,
  type WeightUnit,
} from "@lite/core";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useState } from "react";
import { View } from "react-native";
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
  totalTimeLabel,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { compactVolume } from "@/history/logic";
import { fitType } from "@/scene/block-size";
import { Box } from "@/space/box";
import { Key } from "@/space/key";
import { HUES, type MuscleGroup, muscleGroup } from "@/space/muscles";
import { Blank, Heading, Page, Unread } from "@/space/page";
import { Rise } from "@/space/rise";
import { blockText, SetBlock } from "@/space/set-block";
import { Text, themedStyles, useColors } from "@/ui/theme";

const TALL = 112;
const WIDE = 62;
const DEEP = 12;
/** How far a tower goes on below the ground, so a bouncing one never lifts off it. */
const ROOT = 30;
const NO_CUSTOM: readonly StoredCustomExercise[] = [];

// Shared exercises past this many sit behind "Show all".
const SHARED_SHOWN = 6;

/** Head to head with one friend over a time range (readFriendCompare). */
export default function CompareScreen() {
  const styles = useStyles();
  const app = useAppStore();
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
  const { data, failure, refresh, refreshing, onRefresh } = useFocusedRead(
    read,
    {
      errorTitle: "Couldn't compare",
    },
  );
  const removedIds = useHiddenFriends();
  const hidden = removedIds.has(userId);

  if (!hidden && data === undefined)
    return (
      <Page>
        <Unread failure={failure} onRetry={() => void refresh()} />
      </Page>
    );
  if (
    hidden ||
    data === undefined ||
    data.friend.owner === null ||
    data.friend.owner.self
  )
    return (
      <Page>
        <Blank glyph="person" text="Not friends" />
      </Page>
    );

  const friendName = data.friend.owner.displayName;
  const unit = app.weightUnit;
  const current = data.range === range ? data : null;
  const shared = current
    ? allShared
      ? current.sharedExercises
      : current.sharedExercises.slice(0, SHARED_SHOWN)
    : [];
  const muscles = current
    ? muscleShareRows(
        current.self.muscleDistribution,
        current.friend.muscleDistribution,
      )
    : [];
  const empty =
    current !== null &&
    current.self.workoutCount === 0 &&
    current.friend.workoutCount === 0;

  return (
    <Page refreshing={refreshing} onRefresh={onRefresh}>
      <View style={styles.names}>
        <Text style={styles.name}>You</Text>
        <Text style={[styles.name, styles.right]} numberOfLines={1}>
          {friendName}
        </Text>
      </View>
      <View style={styles.keys}>
        {COMPARE_RANGES.map((r) => (
          <Key
            key={r.value}
            wide
            size={42}
            label={SHORT[r.value] ?? r.label}
            a11y={r.label}
            selected={range === r.value}
            onPress={() => setRange(r.value)}
          />
        ))}
      </View>
      {current === null ? null : empty ? (
        <Blank glyph="versus" text="Nothing yet" />
      ) : (
        <>
          <View style={styles.pairs}>
            <Pair
              label="Workouts"
              friendName={friendName}
              self={current.self.workoutCount}
              friend={current.friend.workoutCount}
              format={groupDigits}
              order={0}
            />
            <Pair
              label="Sets"
              friendName={friendName}
              self={current.self.totalCompletedSets}
              friend={current.friend.totalCompletedSets}
              format={groupDigits}
              order={1}
            />
            <Pair
              label="Time"
              friendName={friendName}
              self={current.self.durationMs}
              friend={current.friend.durationMs}
              format={totalTimeLabel}
              order={2}
            />
            <Pair
              label="Volume"
              friendName={friendName}
              self={current.self.totalVolumeG}
              friend={current.friend.totalVolumeG}
              format={(g) => compactVolume(g, unit)}
              order={3}
            />
          </View>

          {muscles.length > 0 && <Heading text="Share of sets" />}
          {muscles.map((m) => (
            <Duel
              key={m.muscle}
              label={m.label}
              friendName={friendName}
              self={m.self}
              friend={m.friend}
              format={percentLabel}
              hue={HUES[muscleGroup([m.muscle])].front}
              scale={Math.max(
                ...muscles.map((x) => Math.max(x.self, x.friend)),
              )}
            />
          ))}

          {current.sharedExercises.length > 0 && <Heading text="Same lifts" />}
          {shared.map((ex) => {
            const lead = sharedExerciseLeader(ex.self, ex.friend);
            const best = (s: typeof ex.self) =>
              s.bestSet ? setValueLabel(s.bestSet, unit) : "–";
            const group = muscleGroup(
              resolveExercise(ex.exerciseId, NO_CUSTOM)?.primaryMuscles,
            );
            const ceiling = Math.max(
              ex.self.bestSet?.weightG ?? 0,
              ex.friend.bestSet?.weightG ?? 0,
              1,
            );
            return (
              <View
                key={ex.exerciseId}
                style={styles.shared}
                accessible
                accessibilityLabel={`${ex.exerciseName ?? "Unknown exercise"}. You ${best(ex.self)} ${oneRmLabel(ex.self.bestOneRmG, unit)}, ${countLabel(ex.self.completedSetCount, "set")}${lead === -1 ? ", ahead" : ""}. ${friendName} ${best(ex.friend)} ${oneRmLabel(ex.friend.bestOneRmG, unit)}, ${countLabel(ex.friend.completedSetCount, "set")}${lead === 1 ? ", ahead" : ""}`}
              >
                <Text style={styles.lift} numberOfLines={1}>
                  {ex.exerciseName ?? "Unknown exercise"}
                </Text>
                <View style={styles.faceOff}>
                  <Best
                    set={ex.self.bestSet}
                    sub={oneRmLabel(ex.self.bestOneRmG, unit)}
                    lead={lead === -1}
                    {...{ group, ceiling, unit }}
                  />
                  <Best
                    set={ex.friend.bestSet}
                    sub={oneRmLabel(ex.friend.bestOneRmG, unit)}
                    lead={lead === 1}
                    right
                    {...{ group, ceiling, unit }}
                  />
                </View>
              </View>
            );
          })}
          {current.sharedExercises.length > SHARED_SHOWN && (
            <Key
              size={44}
              glyph={allShared ? "up" : "down"}
              a11y={allShared ? "Fewer lifts" : "All shared lifts"}
              onPress={() => setAllShared((v) => !v)}
            />
          )}
        </>
      )}
    </Page>
  );
}

const SHORT: Partial<Record<CompareRange, string>> = {
  "30d": "30d",
  "3m": "3M",
  "1y": "1Y",
  all: "All",
};

/** Yours and theirs on the same ground. The one ahead is solid. */
function Pair({
  label,
  friendName,
  self,
  friend,
  format,
  order,
}: {
  label: string;
  friendName: string;
  self: number;
  friend: number;
  format: (n: number) => string;
  order: number;
}) {
  const styles = useStyles();
  const c = useColors();
  const top = Math.max(self, friend, 1e-9);
  const lead = leader(self, friend);
  const faces = { front: c.primary, top: c.muted, side: c.muted };
  const side = (v: number, ahead: boolean, n: number) => {
    // "8 h 16 min" is too long to stand on a tower. "8 h 16" still reads as time.
    const text = format(v).replace(/(\d h \d+) min$/, "$1");
    return (
      <Rise h={v > 0 ? Math.max(8, (v / top) * TALL) : 0} tall={TALL} order={n}>
        <Text
          style={[
            styles.pairValue,
            { fontSize: fitType(text, WIDE + DEEP + 6, 25) },
            !ahead && styles.behind,
          ]}
          numberOfLines={1}
        >
          {text}
        </Text>
        <Box
          w={WIDE}
          h={TALL + ROOT}
          deep={DEEP}
          {...(ahead ? { faces } : { hollow: c.muted })}
        />
      </Rise>
    );
  };
  return (
    <View
      accessible
      accessibilityLabel={`${label}: you ${format(self)}, ${friendName} ${format(friend)}`}
      style={styles.pair}
    >
      <View style={styles.well}>
        {side(self, lead <= 0, order * 2)}
        {side(friend, lead >= 0, order * 2 + 1)}
      </View>
      <Text style={styles.pairLabel}>{label}</Text>
    </View>
  );
}

/** Two bars pushing against the same middle. The longer one is ahead. */
function Duel({
  label,
  friendName,
  self,
  friend,
  format,
  hue,
  scale,
}: {
  label: string;
  friendName: string;
  self: number;
  friend: number;
  format: (n: number) => string;
  hue: string;
  /** What fills a side. */
  scale: number;
}) {
  const styles = useStyles();
  const top = Math.max(scale, 1e-9);
  const lead = leader(self, friend);
  const bar = (v: number, wins: boolean) => ({
    width: `${Math.max(v > 0 ? 3 : 0, (v / top) * 100)}%` as const,
    height: 16,
    borderColor: hue,
    borderWidth: 3,
    // The one ahead is solid, the other only an outline.
    backgroundColor: wins ? hue : "transparent",
  });
  return (
    <View
      accessible
      accessibilityLabel={`${label}: you ${format(self)}, ${friendName} ${format(friend)}`}
      style={styles.duel}
    >
      <View style={styles.names}>
        <Text style={styles.value}>{format(self)}</Text>
        <Text style={styles.label}>{label}</Text>
        <Text style={[styles.value, styles.right]}>{format(friend)}</Text>
      </View>
      <View style={styles.bars}>
        <View style={[styles.half, { alignItems: "flex-end" }]}>
          {self > 0 && <View style={bar(self, lead <= 0)} />}
        </View>
        <View style={styles.middle} />
        <View style={styles.half}>
          {friend > 0 && <View style={bar(friend, lead >= 0)} />}
        </View>
      </View>
    </View>
  );
}

/** One side's best set of a lift, as the block it was. */
function Best({
  set,
  sub,
  lead,
  group,
  ceiling,
  unit,
  right = false,
}: {
  set: ExerciseBestSet | null;
  sub: string;
  lead: boolean;
  group: MuscleGroup;
  /** The heavier of the two, so they compare. */
  ceiling: number;
  unit: WeightUnit;
  right?: boolean;
}) {
  const styles = useStyles();
  return (
    <View style={[styles.side, right && styles.mirrored]}>
      {set ? (
        <SetBlock
          set={set}
          text={blockText(set, unit)}
          group={group}
          ceiling={ceiling}
          tall={78}
          done
          label={setValueLabel(set, unit)}
        />
      ) : null}
      <Text style={[styles.label, lead && styles.ahead]}>{sub}</Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  names: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  name: { flex: 1, fontSize: 40, lineHeight: 42, fontWeight: "800" },
  right: { textAlign: "right" },
  keys: { flexDirection: "row", gap: 6 },
  duel: { gap: 4 },
  pairs: { flexDirection: "row", flexWrap: "wrap", gap: 18 },
  pair: { flexGrow: 1, flexBasis: "44%" },
  well: {
    height: TALL + DEEP + 32,
    flexDirection: "row",
    justifyContent: "center",
    gap: 8,
    overflow: "hidden",
    borderBottomWidth: 4,
    borderBottomColor: c.text,
  },
  pairValue: {
    height: 32,
    flexShrink: 0,
    lineHeight: 32,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  pairLabel: {
    fontSize: 19,
    lineHeight: 26,
    fontWeight: "600",
    textAlign: "center",
  },
  value: {
    flex: 1,
    fontSize: 19,
    lineHeight: 22,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  label: { fontSize: 17, lineHeight: 20, color: c.muted, fontWeight: "600" },
  bars: { flexDirection: "row", alignItems: "center", marginHorizontal: -20 },
  half: { flex: 1 },
  middle: { width: 4, alignSelf: "stretch", backgroundColor: c.text },
  shared: { gap: 2, paddingBottom: 8 },
  lift: { fontSize: 21, lineHeight: 24, fontWeight: "600" },
  faceOff: { flexDirection: "row", justifyContent: "space-between" },
  side: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  mirrored: { flexDirection: "row-reverse" },
  ahead: { color: c.text, fontWeight: "800" },
  behind: { color: c.muted },
}));
