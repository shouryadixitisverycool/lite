import {
  type IncomingReaction,
  readSelfHome,
  type SelfHome,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import { type Href, Link, Stack, useRouter } from "expo-router";
import { useCallback } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { SectionTitle } from "@/friends/components";
import { prKindLabel, setValueLabel, whenLabel } from "@/friends/logic";
import { countLabel, groupDigits } from "@/friends/stats";
import { Button } from "@/ui/button";
import { Text, themedStyles } from "@/ui/theme";
import { StreakPill, WeekStrip, WorkoutSummaryRow } from "./components";
import { compactVolume, groupReactionsBySet, weekStrip } from "./logic";
import { useSelfRead } from "./use-self-read";

const REACTION_GROUPS_SHOWN = 3;
/** Pushed like the tab bar does from home, so back returns here. Cast like the tab bar's paths. */
const ROUTINES_HREF = "/routines" as Href;

/**
 * Home when no workout is open (docs/UI.md, "Home"): this week's streak and
 * days, totals, one tap to start, friends' claps on your PRs, and your last
 * three workouts.
 */
export function HomeScreen({ onStart }: { onStart: () => void }) {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readSelfHome(db, {
        ownerId: app.ownerId,
        nowMs,
        // Monday is at most six days back, so a week of days covers the strip.
        calendarDays: 7,
        recentWorkoutsLimit: 3,
        incomingReactionsLimit: 20,
      }),
    [app.ownerId],
  );
  const { data, nowMs } = useSelfRead(read, "Couldn't load home");
  const header = (
    <Stack.Screen options={{ title: "Lite", headerRight: renderFriendsLink }} />
  );
  if (!data) return header;
  // Server time, the same clock core used for the streak and trained days.
  const serverNow = nowMs + data.serverClockOffsetMs;
  const days = weekStrip(data.trainedDays, serverNow);
  const trainedThisWeek = days.filter((d) => d.trained).length;
  const openWorkout = (id: string) =>
    router.push({ pathname: "/history/[id]", params: { id } });

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {header}
      <View style={styles.card}>
        <View style={styles.cardHead}>
          <View style={styles.flex}>
            <Text style={styles.cardTitle} accessibilityRole="header">
              This week
            </Text>
            <Text style={styles.muted}>
              {trainedThisWeek === 0
                ? "Nothing logged yet"
                : `${countLabel(trainedThisWeek, "day")} trained`}
            </Text>
          </View>
          <StreakPill
            current={data.streak.currentStreakWeeks}
            longest={data.streak.longestStreakWeeks}
          />
        </View>
        <WeekStrip days={days} />
      </View>

      <Stats stats={data.stats} unit={app.weightUnit} />

      <View style={styles.actions}>
        <Button label="Start empty workout" kind="primary" onPress={onStart} />
        <View style={styles.actionRow}>
          <View style={styles.flex}>
            <Button
              label="Routines"
              onPress={() => router.push(ROUTINES_HREF)}
            />
          </View>
          <View style={styles.flex}>
            <Button
              label="Exercises"
              onPress={() => router.push("/exercises")}
            />
          </View>
        </View>
      </View>

      {data.incomingReactions.length > 0 && (
        <>
          <SectionTitle title="Reactions" />
          <Reactions
            reactions={data.incomingReactions}
            unit={app.weightUnit}
            nowMs={serverNow}
            onPress={openWorkout}
          />
        </>
      )}

      <View style={styles.sectionHead}>
        <SectionTitle title="Recent workouts" />
      </View>
      {data.recentWorkouts.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.emptyTitle}>Your first workout goes here</Text>
          <Text style={styles.muted}>
            Start an empty workout, add an exercise and log a set. Finished
            workouts show up here with their PRs.
          </Text>
        </View>
      ) : (
        <>
          {data.recentWorkouts.map((w) => (
            <WorkoutSummaryRow
              key={w.id}
              workout={w}
              unit={app.weightUnit}
              nowMs={serverNow}
              maxExercises={2}
              onPress={() => openWorkout(w.id)}
            />
          ))}
          <Button
            label="See all history"
            kind="plain"
            onPress={() => router.push("/history")}
          />
        </>
      )}
    </ScrollView>
  );
}

function Stats({
  stats,
  unit,
}: {
  stats: SelfHome["stats"];
  unit: WeightUnit;
}) {
  const styles = useStyles();
  const tiles = [
    { label: "Workouts", value: groupDigits(stats.totalWorkouts) },
    { label: "Last 30 days", value: groupDigits(stats.workoutsLast30Days) },
    { label: "Total volume", value: compactVolume(stats.totalVolumeG, unit) },
  ];
  return (
    <View style={styles.stats}>
      {tiles.map((t) => (
        <View
          key={t.label}
          style={styles.stat}
          accessible
          accessibilityLabel={`${t.label}: ${t.value}`}
        >
          <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
            {t.value}
          </Text>
          <Text style={styles.statLabel} numberOfLines={1}>
            {t.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** Friends' 👏 on your PR sets, one row per set. Tapping opens that workout. */
function Reactions({
  reactions,
  unit,
  nowMs,
  onPress,
}: {
  reactions: readonly IncomingReaction[];
  unit: WeightUnit;
  nowMs: number;
  onPress: (workoutId: string) => void;
}) {
  const styles = useStyles();
  const groups = groupReactionsBySet(reactions).slice(0, REACTION_GROUPS_SHOWN);
  return (
    <View style={styles.list}>
      {groups.map(({ setId, first, names }) => {
        const exercise = first.exerciseName ?? "Unknown exercise";
        const value = setValueLabel(
          {
            weightG: first.weightG,
            reps: first.reps,
            durationS: null,
            distanceM: null,
          },
          unit,
        );
        const kind = first.prKinds[0];
        const who =
          names.length <= 2
            ? names.join(" and ")
            : `${names[0]} and ${names.length - 1} others`;
        const when = whenLabel(
          Date.parse(first.updatedAt ?? first.workoutStartedAt),
          nowMs,
        );
        return (
          <Pressable
            key={setId}
            onPress={() => onPress(first.workoutId)}
            accessibilityRole="button"
            accessibilityLabel={`${who} reacted to your ${exercise} ${value}`}
            accessibilityHint="Opens the workout"
            style={({ pressed }) => [
              styles.reaction,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.reactionIcon}>👏</Text>
            <View style={styles.flex}>
              <Text style={styles.reactionText} numberOfLines={2}>
                <Text style={styles.bold}>{who}</Text> reacted to your{" "}
                {exercise}
              </Text>
              <Text style={styles.muted} numberOfLines={1}>
                {[
                  [kind ? prKindLabel(kind) : null, value]
                    .filter(Boolean)
                    .join(" "),
                  first.workoutTitle.trim() || "Workout",
                  when,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
            <Text style={styles.chevron}>›</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * React Navigation calls `headerRight` as a plain function, not as a
 * component, so FriendsLink's hooks must run inside its own element.
 */
const renderFriendsLink = () => <FriendsLink />;

function FriendsLink() {
  const styles = useStyles();
  return (
    <Link href="/friends">
      <Text style={styles.link}>Friends</Text>
    </Link>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 12, paddingBottom: 40 },
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  link: { color: c.primary, fontSize: 16 },
  muted: { fontSize: 14, color: c.muted },
  bold: { fontWeight: "700" },
  card: {
    borderRadius: 20,
    padding: 16,
    gap: 14,
    backgroundColor: c.surface,
  },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  cardTitle: { fontSize: 20, fontWeight: "800" },
  emptyTitle: { fontSize: 17, fontWeight: "700" },
  stats: { flexDirection: "row", gap: 8 },
  stat: {
    flex: 1,
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 8,
    alignItems: "center",
    gap: 2,
    backgroundColor: c.surface,
  },
  statValue: {
    fontSize: 20,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  statLabel: { fontSize: 12, color: c.muted },
  actions: { gap: 8, marginTop: 4 },
  actionRow: { flexDirection: "row", gap: 8 },
  sectionHead: { flexDirection: "row", alignItems: "center" },
  list: { borderRadius: 16, overflow: "hidden", gap: 2 },
  reaction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: c.surface,
  },
  reactionIcon: { fontSize: 22 },
  reactionText: { fontSize: 15 },
  chevron: { fontSize: 22, color: c.muted },
}));
