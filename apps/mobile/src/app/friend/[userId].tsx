import {
  readFriendProfile,
  resolveExerciseName,
  type SqlDatabase,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { useAppStore } from "@/data/app-store";
import {
  useHiddenFriends,
  useRemoveFriend,
  useToggleReaction,
} from "@/friends/actions";
import {
  elapsedLabel,
  namesLabel,
  reactionSummary,
  setValueLabel,
  trainingNowLabel,
  whenLabel,
} from "@/friends/logic";
import { groupDigits, oneRmLabel } from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { compactVolume } from "@/history/logic";
import { Timeline } from "@/scene/timeline";
import {
  localDay,
  readCustomGroups,
  readTowers,
  weekRuns,
} from "@/scene/timeline-data";
import { TowerLine } from "@/scene/tower-row";
import { Glyph } from "@/space/glyph";
import { Hold } from "@/space/hold";
import { Key } from "@/space/key";
import { Blank, Facts, Heading, Page, Unread } from "@/space/page";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

const PAGE = 20;
const PRS_SHOWN = 5;
// Elapsed time on the live row counts minutes.
const CLOCK_MS = 30_000;

/**
 * A friend, as the same space: their towers over the last three months, then
 * records and every workout. Only friends can see it, since the server sends
 * these rows to friends alone.
 */
export default function FriendProfileScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const [shown, setShown] = useState(PAGE);
  const [allPrs, setAllPrs] = useState(false);

  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => {
      const profile = await readFriendProfile(db, {
        friendId: userId,
        nowMs,
        limit: 1,
        calendarDays: 90,
      });
      if (!profile) return null;
      return {
        profile,
        towers: await readTowers(db, userId, await readCustomGroups(db)),
      };
    },
    [userId],
  );
  const { data, failure, nowMs, refresh, refreshing, onRefresh } =
    useFocusedRead(read, {
      errorTitle: "Couldn't load profile",
      clockMs: CLOCK_MS,
    });
  const react = useToggleReaction(refresh);
  const removedIds = useHiddenFriends();
  // Leave as soon as the server agrees. The sync that follows would turn this
  // screen into "not friends" before going back.
  const { removeNow, removing } = useRemoveFriend(
    () =>
      router.dismissTo({ pathname: "/", params: { at: "us", n: Date.now() } }),
    { waitForSync: false },
  );

  const today = Math.floor(localDay(nowMs || Date.now())) + 0.5;
  const cam = useSharedValue(today - 15);
  const level = useSharedValue(3.72);
  const flat = useSharedValue(0);
  const done = useMemo(
    () => (data?.towers ?? []).filter((t) => !t.live),
    [data],
  );
  const lanes = useMemo(() => [data?.towers ?? []], [data]);
  const runs = useMemo(() => weekRuns(done.map((t) => t.day)), [done]);
  const slab = Math.min(
    14,
    150 / Math.max(1, ...done.slice(-60).map((t) => t.sets)),
  );

  if (removedIds.has(userId) || data === null)
    return (
      <Page>
        <Blank glyph="person" text="Not friends" />
      </Page>
    );
  if (data === undefined)
    return (
      <Page>
        <Unread failure={failure} onRetry={() => void refresh()} />
      </Page>
    );

  const { profile } = data;
  const name = profile.owner.displayName;
  const unit = app.weightUnit;
  const serverNow = nowMs + profile.serverClockOffsetMs;
  const nameOf = (id: string) =>
    resolveExerciseName(id, profile.customExerciseNames) ?? undefined;
  const live =
    profile.activity.kind === "training_now" ? profile.activity : null;
  const openWorkout = (id: string) => {
    Haptic.zoomIn();
    router.push({ pathname: "/friend-workout/[id]", params: { id } });
  };
  const prs = allPrs
    ? profile.topExercisePrs
    : profile.topExercisePrs.slice(0, PRS_SHOWN);

  return (
    <Page
      title={name}
      refreshing={refreshing}
      onRefresh={onRefresh}
      footer={
        <Key
          glyph="versus"
          tone="ink"
          size={64}
          style={{ width: 112 }}
          a11y={`Compare with ${name}`}
          onPress={() =>
            router.push({ pathname: "/compare/[userId]", params: { userId } })
          }
        />
      }
    >
      {live && (
        <Pressable
          onPress={() => openWorkout(live.workout.id)}
          accessibilityRole="button"
          accessibilityLabel={`Training now. ${trainingNowLabel(live, nameOf)}`}
          accessibilityHint="Follow along live"
          style={styles.live}
        >
          <View style={styles.dot} />
          <Text style={styles.liveText} numberOfLines={1}>
            {trainingNowLabel(live, nameOf)}
          </Text>
          <Text style={styles.muted}>
            {elapsedLabel(Date.parse(live.workout.startedAt), serverNow)}
          </Text>
          <Glyph name="play" size={18} />
        </Pressable>
      )}
      {live &&
        profile.livePrSets.map(({ set, exerciseId, reactions }) => {
          const r = reactionSummary(reactions, app.ownerId, profile.ownerNames);
          const what = [
            exerciseId ? (nameOf(exerciseId) ?? "Unknown exercise") : null,
            setValueLabel(set, unit),
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <View key={set.id} style={styles.live}>
              <View style={styles.cap} />
              <Text style={styles.liveText} numberOfLines={1}>
                {what}
              </Text>
              <Key
                size={42}
                glyph="clap"
                {...(r.count > 0 && { label: String(r.count) })}
                selected={r.reactedByMe}
                a11y={`Clap for ${name}'s ${what} record${r.count > 0 ? `. From ${namesLabel(r.names)}` : ""}`}
                onPress={() =>
                  react({
                    targetOwnerId: userId,
                    workoutId: live.workout.id,
                    setId: set.id,
                  })
                }
              />
            </View>
          );
        })}

      <View
        style={styles.bleed}
        accessible
        accessibilityLabel={`Trained on ${profile.trainedDays.length} of the last 90 days`}
      >
        <Timeline
          lanes={lanes}
          live={null}
          plans={NO_PLANS}
          runs={runs}
          slab={slab}
          today={today}
          home={today}
          cam={cam}
          level={level}
          tilt={flat}
          climb={flat}
          width={width}
          height={250}
          floorY={186}
          top={10}
        />
      </View>
      <Facts
        items={[
          { label: "Weeks", value: String(profile.streak.currentStreakWeeks) },
          { label: "Best", value: String(profile.streak.longestStreakWeeks) },
          {
            label: "Workouts",
            value: groupDigits(profile.stats.totalWorkouts),
          },
          {
            label: "Volume",
            value: compactVolume(profile.stats.totalVolumeG, unit),
          },
        ]}
      />

      {prs.length > 0 && <Heading text="Records" />}
      {prs.map((pr) => {
        const value = setValueLabel(
          { ...pr, durationS: null, distanceM: null },
          unit,
        );
        return (
          <View
            key={pr.exerciseId}
            style={styles.record}
            accessible
            accessibilityLabel={`${pr.exerciseName ?? "Unknown exercise"}, ${value}, ${oneRmLabel(pr.estimated1RmG, unit)}`}
          >
            <View style={styles.cap} />
            <View style={styles.grow}>
              <Text style={styles.recordName} numberOfLines={1}>
                {pr.exerciseName ?? "Unknown exercise"}
              </Text>
              <Text style={styles.muted}>
                {whenLabel(Date.parse(pr.achievedAt), serverNow)}
              </Text>
            </View>
            <View style={styles.end}>
              <Text style={styles.recordValue}>{value}</Text>
              <Text style={styles.muted}>
                {oneRmLabel(pr.estimated1RmG, unit)}
              </Text>
            </View>
          </View>
        );
      })}
      {profile.topExercisePrs.length > PRS_SHOWN && (
        <Key
          size={44}
          glyph={allPrs ? "up" : "down"}
          a11y={allPrs ? "Fewer records" : "All records"}
          onPress={() => setAllPrs((v) => !v)}
        />
      )}

      {done.length > 0 && <Heading text="Workouts" />}
      {[...done]
        .reverse()
        .slice(0, shown)
        .map((t) => (
          <TowerLine
            key={t.id}
            tower={t}
            detail={whenLabel(t.startedMs, serverNow) ?? ""}
            onPress={openWorkout}
          />
        ))}
      {done.length > shown && (
        <Key
          size={44}
          glyph="down"
          a11y="Older workouts"
          onPress={() => setShown((n) => n + PAGE)}
        />
      )}
      <View style={{ height: 8, backgroundColor: c.background }} />
      <Hold
        glyph="trash"
        label="Unfriend"
        a11y={`Remove ${name}`}
        disabled={removing.has(userId)}
        onDone={() => removeNow(profile.owner)}
        ask={{
          title: `Remove ${name}?`,
          message: "You stop seeing each other's workouts.",
          confirm: "Remove",
        }}
      />
    </Page>
  );
}

const NO_PLANS: never[] = [];

const useStyles = themedStyles((c) => ({
  grow: { flex: 1 },
  bleed: { marginHorizontal: -20 },
  live: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
  dot: { width: 14, height: 14, backgroundColor: c.success },
  liveText: { flex: 1, fontSize: 21, fontWeight: "600" },
  muted: { fontSize: 17, lineHeight: 20, color: c.muted, fontWeight: "600" },
  cap: {
    width: 22,
    height: 8,
    backgroundColor: c.pr,
    borderWidth: 1,
    borderColor: c.muted,
  },
  record: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
  },
  recordName: { fontSize: 21, lineHeight: 24, fontWeight: "600" },
  recordValue: { fontSize: 23, lineHeight: 26, fontWeight: "800" },
  end: { alignItems: "flex-end" },
}));
