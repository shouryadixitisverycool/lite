import {
  type CompareRange,
  readFriendCompare,
  type SqlDatabase,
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
import { Key } from "@/space/key";
import { HUES, muscleGroup } from "@/space/muscles";
import { Blank, Heading, Page, Unread } from "@/space/page";
import { Text, themedStyles, useColors } from "@/ui/theme";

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
          <Duel
            label="Workouts"
            friendName={friendName}
            self={current.self.workoutCount}
            friend={current.friend.workoutCount}
            format={groupDigits}
          />
          <Duel
            label="Time"
            friendName={friendName}
            self={current.self.durationMs}
            friend={current.friend.durationMs}
            format={totalTimeLabel}
          />
          <Duel
            label="Volume"
            friendName={friendName}
            self={current.self.totalVolumeG}
            friend={current.friend.totalVolumeG}
            format={(g) => compactVolume(g, unit)}
          />
          <Duel
            label="Sets"
            friendName={friendName}
            self={current.self.totalCompletedSets}
            friend={current.friend.totalCompletedSets}
            format={groupDigits}
          />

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
              thin
            />
          ))}

          {current.sharedExercises.length > 0 && <Heading text="Same lifts" />}
          {shared.map((ex) => {
            const lead = sharedExerciseLeader(ex.self, ex.friend);
            const best = (s: typeof ex.self) =>
              s.bestSet ? setValueLabel(s.bestSet, unit) : "–";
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
                <View style={styles.names}>
                  <Side
                    value={best(ex.self)}
                    sub={oneRmLabel(ex.self.bestOneRmG, unit)}
                    lead={lead === -1}
                  />
                  <Side
                    value={best(ex.friend)}
                    sub={oneRmLabel(ex.friend.bestOneRmG, unit)}
                    lead={lead === 1}
                    right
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

/** Two blocks pushing against the same middle. The longer one is winning. */
function Duel({
  label,
  friendName,
  self,
  friend,
  format,
  hue,
  scale,
  thin = false,
}: {
  label: string;
  friendName: string;
  self: number;
  friend: number;
  format: (n: number) => string;
  hue?: string;
  /** What fills a side. The bigger of the two when left out. */
  scale?: number;
  thin?: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  const top = Math.max(scale ?? Math.max(self, friend), 1e-9);
  const lead = leader(self, friend);
  const color = hue ?? c.text;
  const bar = (v: number, wins: boolean) => ({
    width: `${Math.max(v > 0 ? 3 : 0, (v / top) * 100)}%` as const,
    height: thin ? 16 : 34,
    borderColor: color,
    borderWidth: 3,
    // The one ahead is solid, the other only an outline.
    backgroundColor: wins ? color : "transparent",
  });
  return (
    <View
      accessible
      accessibilityLabel={`${label}: you ${format(self)}, ${friendName} ${format(friend)}`}
      style={styles.duel}
    >
      <View style={styles.names}>
        <Text style={[styles.value, thin && styles.small]}>{format(self)}</Text>
        <Text style={styles.label}>{label}</Text>
        <Text style={[styles.value, styles.right, thin && styles.small]}>
          {format(friend)}
        </Text>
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

function Side({
  value,
  sub,
  lead,
  right = false,
}: {
  value: string;
  sub: string;
  lead: boolean;
  right?: boolean;
}) {
  const styles = useStyles();
  return (
    <View style={[styles.side, right && { alignItems: "flex-end" }]}>
      <Text style={[styles.best, !lead && styles.behind]}>{value}</Text>
      <Text style={styles.label}>{sub}</Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  names: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  name: { flex: 1, fontSize: 40, lineHeight: 42, fontWeight: "800" },
  right: { textAlign: "right" },
  keys: { flexDirection: "row", gap: 6 },
  duel: { gap: 4 },
  value: {
    flex: 1,
    fontSize: 28,
    lineHeight: 31,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  small: { fontSize: 19, lineHeight: 22 },
  label: { fontSize: 17, lineHeight: 20, color: c.muted, fontWeight: "600" },
  bars: { flexDirection: "row", alignItems: "center", marginHorizontal: -20 },
  half: { flex: 1 },
  middle: { width: 4, alignSelf: "stretch", backgroundColor: c.text },
  shared: { gap: 2, paddingBottom: 8 },
  lift: { fontSize: 21, lineHeight: 24, fontWeight: "600" },
  side: { flex: 1 },
  best: { fontSize: 25, lineHeight: 28, fontWeight: "800" },
  behind: { color: c.muted },
}));
