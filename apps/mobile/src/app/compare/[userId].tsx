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
import { FailedRead, MessagePage } from "@/ui/message-page";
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
  const { data, failure, refreshing, onRefresh } = useFocusedRead(read, {
    errorTitle: "Couldn't compare",
    failsOnPage: true,
  });
  const removedIds = useHiddenFriends();
  const hidden = removedIds.has(userId);

  const header = <Stack.Screen options={{ title: "Compare" }} />;
  if (!hidden && data === undefined)
    return failure ? (
      <>
        {header}
        <FailedRead {...failure} />
      </>
    ) : (
      header
    );
  if (
    hidden ||
    data === undefined ||
    data.friend.owner === null ||
    data.friend.owner.self
  )
    return (
      <>
        {header}
        <MessagePage
          title="You're no longer friends"
          button="Back to friends"
          onPress={() => router.dismissTo("/friends")}
        />
      </>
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
        <Text role="small">
          Neither of you finished a workout in this range. Try a longer one.
        </Text>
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
                <Text role="minimum" style={styles.footnote}>
                  Share of each lifter's own sets, so more volume doesn't win
                  every row.
                </Text>
              </Card>
            </>
          )}

          <SectionTitle title="Exercises you both do" />
          {current.sharedExercises.length === 0 ? (
            <Text role="small">No exercise in common in this range yet.</Text>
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
                        stats={ex.self}
                        unit={unit}
                        leads={lead === -1}
                      />
                      <LifterBest
                        who={friendName}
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
      <Text role="minimum" style={styles.legendText}>
        You
      </Text>
      <View style={[styles.swatch, styles.friendFill]} />
      <Text role="minimum" style={styles.legendText} numberOfLines={1}>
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
        <Text role="small">{label}</Text>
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
      <Text role="minimum" style={styles.sharePct}>
        {percentLabel(share)}
      </Text>
    </View>
  );
}

function LifterBest({
  who,
  stats,
  unit,
  leads,
}: {
  who: string;
  stats: SharedExerciseLifterStats;
  unit: WeightUnit;
  leads: boolean;
}) {
  const styles = useStyles();
  const best = stats.bestSet ? setValueLabel(stats.bestSet, unit) : "";
  const oneRm = oneRmLabel(stats.bestOneRmG, unit);
  return (
    <View
      style={styles.lifter}
      accessible
      accessibilityLabel={`${who}: best ${best || "none"}${oneRm ? `, ${oneRm}` : ""}, ${countLabel(stats.completedSetCount, "set")}${leads ? ", ahead" : ""}`}
    >
      {/* Apart from the name, so a long name is cut short and "ahead" isn't. */}
      <View style={styles.lifterHead}>
        <Text
          role="small"
          style={styles.lifterName}
          numberOfLines={1}
          maxFontSizeMultiplier={2}
        >
          {who}
        </Text>
        {leads && (
          <Text role="small" style={styles.ahead} maxFontSizeMultiplier={2}>
            , ahead
          </Text>
        )}
      </View>
      <Text style={styles.lifterBest} numberOfLines={1}>
        {best || "No working sets"}
      </Text>
      {oneRm ? <Text role="small">{oneRm}</Text> : null}
      <Text role="small">{countLabel(stats.completedSetCount, "set")}</Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { paddingHorizontal: 16, paddingTop: 16, gap: 12, paddingBottom: 32 },
  faceoff: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingVertical: 4,
  },
  side: { flex: 1, alignItems: "center", gap: 6 },
  sideName: { fontWeight: "600" },
  vs: { fontSize: 14, color: c.muted },
  total: { gap: 6, paddingVertical: 4 },
  totalHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  totalValue: { flex: 1, fontSize: 20, fontWeight: "600" },
  right: { textAlign: "right" },
  leadSelf: { color: c.primary },
  // The friend's side is `muted` so it differs from yours in `ink` (spec call 50).
  leadFriend: { color: c.muted },
  split: {
    flexDirection: "row",
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
    gap: 2,
  },
  splitPart: { height: 6 },
  splitEmpty: { backgroundColor: c.line },
  selfFill: { backgroundColor: c.accent },
  friendFill: { backgroundColor: c.muted },
  legend: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 10, height: 10, borderRadius: 3 },
  legendText: { marginRight: 10 },
  muscleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  muscleName: { width: 92, fontSize: 14, fontWeight: "600" },
  muscleBars: { flex: 1, gap: 3 },
  shareLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  shareTrack: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    backgroundColor: c.line,
    overflow: "hidden",
  },
  shareFill: { height: 6, borderRadius: 3 },
  sharePct: { width: 40, textAlign: "right" },
  footnote: { marginTop: 4 },
  exercise: { fontWeight: "600" },
  sharedRow: { flexDirection: "row", gap: 16 },
  lifter: { flex: 1, gap: 2 },
  lifterHead: { flexDirection: "row" },
  lifterName: { flexShrink: 1, minWidth: 0 },
  ahead: { flexShrink: 0, color: c.text, fontWeight: "600" },
  lifterBest: { fontSize: 20, fontWeight: "600" },
}));
