import {
  type CompareRange,
  readFriendCompare,
  type SharedExerciseLifterStats,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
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
  groupDigits,
  leader,
  muscleShareRows,
  oneRmLabel,
  percentLabel,
  sharedExerciseLeader,
  shares,
  totalTimeLabel,
  volumeOrZero,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { Text, themedStyles, useColors } from "@/ui/theme";

// Shared exercises past this many sit behind "Show all".
const SHARED_SHOWN = 6;

/** Head to head with one friend over a time range (readFriendCompare). */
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
  const { data, refreshing, onRefresh } = useFocusedRead(read, {
    errorTitle: "Couldn't compare",
  });
  const removedIds = useHiddenFriends();
  const hidden = removedIds.has(userId);

  const header = <Stack.Screen options={{ title: "Compare" }} />;
  if (!hidden && data === undefined) return header;
  if (
    hidden ||
    data === undefined ||
    data.friend.owner === null ||
    data.friend.owner.self
  )
    return (
      <View style={styles.screen}>
        {header}
        <Card>
          <Text style={styles.goneTitle}>You're no longer friends.</Text>
          <View style={styles.goneAction}>
            <Button
              label="Back to friends"
              kind="primary"
              onPress={() => router.dismissTo("/friends")}
            />
          </View>
        </Card>
      </View>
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
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={c.primary}
          colors={[c.primary]}
        />
      }
    >
      {header}
      <View style={styles.faceoff}>
        <View style={styles.side}>
          <Avatar name="You" size={52} highlight />
          <Text style={styles.sideName}>You</Text>
        </View>
        <Text style={styles.vs}>vs</Text>
        <View style={styles.side}>
          <Avatar name={friendName} size={52} />
          <Text style={styles.sideName} numberOfLines={1}>
            {friendName}
          </Text>
        </View>
      </View>
      <Segmented
        label="Time range"
        value={range}
        onChange={setRange}
        options={COMPARE_RANGES}
      />

      {current === null ? null : empty ? (
        <Card>
          <Text style={styles.muted}>
            Neither of you finished a workout in this range. Try a longer one.
          </Text>
        </Card>
      ) : (
        <>
          <Card>
            <TotalRow
              label="Workouts"
              friendName={friendName}
              self={current.self.workoutCount}
              friend={current.friend.workoutCount}
              format={(n) => groupDigits(n)}
            />
            <TotalRow
              label="Time"
              friendName={friendName}
              self={current.self.durationMs}
              friend={current.friend.durationMs}
              format={totalTimeLabel}
            />
            <TotalRow
              label="Volume"
              friendName={friendName}
              self={current.self.totalVolumeG}
              friend={current.friend.totalVolumeG}
              format={(g) => volumeOrZero(g, unit)}
            />
            <TotalRow
              label="Sets"
              friendName={friendName}
              self={current.self.totalCompletedSets}
              friend={current.friend.totalCompletedSets}
              format={(n) => groupDigits(n)}
            />
          </Card>

          {muscles.length > 0 && (
            <>
              <SectionTitle title="Muscles trained" />
              <Card>
                <Legend friendName={friendName} />
                {muscles.map((m) => (
                  <View
                    key={m.muscle}
                    style={styles.muscleRow}
                    accessible
                    accessibilityLabel={`${m.label}: you ${percentLabel(m.self)}, ${friendName} ${percentLabel(m.friend)} of sets`}
                  >
                    <Text style={styles.muscleName} numberOfLines={1}>
                      {m.label}
                    </Text>
                    <View style={styles.muscleBars}>
                      <ShareBar share={m.self} who="self" />
                      <ShareBar share={m.friend} who="friend" />
                    </View>
                  </View>
                ))}
                <Text style={styles.footnote}>
                  Share of each lifter's own sets, so more volume doesn't win
                  every row.
                </Text>
              </Card>
            </>
          )}

          <SectionTitle title="Exercises you both do" />
          {current.sharedExercises.length === 0 ? (
            <Card>
              <Text style={styles.muted}>
                No exercise in common in this range yet.
              </Text>
            </Card>
          ) : (
            <>
              {shared.map((ex) => {
                const lead = sharedExerciseLeader(ex.self, ex.friend);
                return (
                  <Card key={ex.exerciseId}>
                    <Text style={styles.exercise} numberOfLines={2}>
                      {ex.exerciseName ?? "Unknown exercise"}
                    </Text>
                    <View style={styles.sharedRow}>
                      <LifterBest
                        who="You"
                        side="self"
                        stats={ex.self}
                        unit={unit}
                        leads={lead === -1}
                      />
                      <LifterBest
                        who={friendName}
                        side="friend"
                        stats={ex.friend}
                        unit={unit}
                        leads={lead === 1}
                      />
                    </View>
                  </Card>
                );
              })}
              {current.sharedExercises.length > SHARED_SHOWN && (
                <Button
                  kind="plain"
                  label={
                    allShared
                      ? "Show fewer"
                      : `Show all ${current.sharedExercises.length}`
                  }
                  onPress={() => setAllShared((a) => !a)}
                />
              )}
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}

function Legend({ friendName }: { friendName: string }) {
  const styles = useStyles();
  return (
    <View
      style={styles.legend}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <View style={[styles.swatch, styles.selfFill]} />
      <Text style={styles.legendText}>You</Text>
      <View style={[styles.swatch, styles.friendFill]} />
      <Text style={styles.legendText} numberOfLines={1}>
        {friendName}
      </Text>
    </View>
  );
}

/** One total, yours on the left and theirs on the right, with a split bar under it. */
function TotalRow({
  label,
  friendName,
  self,
  friend,
  format,
}: {
  label: string;
  friendName: string;
  self: number;
  friend: number;
  format: (n: number) => string;
}) {
  const styles = useStyles();
  const [a, b] = shares(self, friend);
  const lead = leader(self, friend);
  return (
    <View
      style={styles.total}
      accessible
      accessibilityLabel={`${label}: you ${format(self)}, ${friendName} ${format(friend)}`}
    >
      <View style={styles.totalHead}>
        <Text
          style={[styles.totalValue, lead === -1 && styles.leadSelf]}
          numberOfLines={1}
        >
          {format(self)}
        </Text>
        <Text style={styles.totalLabel}>{label}</Text>
        <Text
          style={[
            styles.totalValue,
            styles.right,
            lead === 1 && styles.leadFriend,
          ]}
          numberOfLines={1}
        >
          {format(friend)}
        </Text>
      </View>
      <View style={styles.split}>
        {a + b === 0 ? (
          <View style={[styles.splitPart, styles.splitEmpty, { flex: 1 }]} />
        ) : (
          <>
            {a > 0 && (
              <View style={[styles.splitPart, styles.selfFill, { flex: a }]} />
            )}
            {b > 0 && (
              <View
                style={[styles.splitPart, styles.friendFill, { flex: b }]}
              />
            )}
          </>
        )}
      </View>
    </View>
  );
}

function ShareBar({ share, who }: { share: number; who: "self" | "friend" }) {
  const styles = useStyles();
  return (
    <View style={styles.shareLine}>
      <View style={styles.shareTrack}>
        <View
          style={[
            styles.shareFill,
            who === "self" ? styles.selfFill : styles.friendFill,
            { width: `${Math.round(share * 100)}%` },
          ]}
        />
      </View>
      <Text style={styles.sharePct}>{percentLabel(share)}</Text>
    </View>
  );
}

function LifterBest({
  who,
  side,
  stats,
  unit,
  leads,
}: {
  who: string;
  side: "self" | "friend";
  stats: SharedExerciseLifterStats;
  unit: WeightUnit;
  leads: boolean;
}) {
  const styles = useStyles();
  const best = stats.bestSet ? setValueLabel(stats.bestSet, unit) : "";
  const oneRm = oneRmLabel(stats.bestOneRmG, unit);
  return (
    <View
      style={[
        styles.lifter,
        leads &&
          (side === "self" ? styles.leadBorderSelf : styles.leadBorderFriend),
      ]}
      accessible
      accessibilityLabel={`${who}: best ${best || "none"}${oneRm ? `, ${oneRm}` : ""}, ${countLabel(stats.completedSetCount, "set")}${leads ? ", ahead" : ""}`}
    >
      <Text style={styles.lifterName} numberOfLines={1}>
        {who}
        {leads ? " 🏆" : ""}
      </Text>
      <Text style={styles.lifterBest} numberOfLines={1}>
        {best || "No working sets"}
      </Text>
      {oneRm ? <Text style={styles.muted}>{oneRm}</Text> : null}
      <Text style={styles.muted}>
        {countLabel(stats.completedSetCount, "set")}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 12, paddingBottom: 32 },
  muted: { color: c.muted, fontSize: 14 },
  goneTitle: { fontSize: 18, fontWeight: "600" },
  goneAction: { marginTop: 8, alignItems: "flex-start" },
  faceoff: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingVertical: 4,
  },
  side: { flex: 1, alignItems: "center", gap: 6 },
  sideName: { fontSize: 17, fontWeight: "700" },
  vs: { fontSize: 15, fontWeight: "800", color: c.muted },
  total: { gap: 6, paddingVertical: 4 },
  totalHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  totalValue: {
    flex: 1,
    fontSize: 17,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  right: { textAlign: "right" },
  totalLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: c.muted,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  leadSelf: { color: c.primary },
  leadFriend: { color: c.success },
  split: {
    flexDirection: "row",
    height: 8,
    borderRadius: 4,
    overflow: "hidden",
    gap: 2,
  },
  splitPart: { height: 8 },
  splitEmpty: { backgroundColor: c.secondary },
  selfFill: { backgroundColor: c.primary },
  friendFill: { backgroundColor: c.success },
  legend: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 10, height: 10, borderRadius: 5 },
  legendText: { fontSize: 13, color: c.muted, marginRight: 10 },
  muscleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  muscleName: { width: 92, fontSize: 14, fontWeight: "600" },
  muscleBars: { flex: 1, gap: 3 },
  shareLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  shareTrack: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    backgroundColor: c.secondary,
    overflow: "hidden",
  },
  shareFill: { height: 6, borderRadius: 3 },
  sharePct: {
    width: 36,
    fontSize: 12,
    color: c.muted,
    textAlign: "right",
    fontVariant: ["tabular-nums"],
  },
  footnote: { fontSize: 12, color: c.muted, marginTop: 4 },
  exercise: { fontSize: 16, fontWeight: "700" },
  sharedRow: { flexDirection: "row", gap: 8 },
  lifter: {
    flex: 1,
    borderRadius: 12,
    padding: 10,
    gap: 2,
    backgroundColor: c.background,
    borderWidth: 1,
    borderColor: c.background,
  },
  leadBorderSelf: { borderColor: c.primary },
  leadBorderFriend: { borderColor: c.success },
  lifterName: { fontSize: 13, fontWeight: "700", color: c.muted },
  lifterBest: {
    fontSize: 16,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
}));
