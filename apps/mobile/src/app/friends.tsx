import {
  type FriendOverview,
  type FriendsOverview,
  formatWeight,
  readFriendsOverview,
  type WeightUnit,
} from "@lite/core";
import { Stack, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Alert, AppState, Pressable, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { seedFakeFriends } from "@/friends/dev-seed";
import {
  clockLabel,
  dayLetters,
  distanceLabel,
  durationLabel,
  setsLabel,
  trainingNowLabel,
  whenLabel,
} from "@/friends/logic";
import { Text, themedStyles } from "@/ui/theme";
import { exerciseById } from "@/workout/exercises";

// "Training now" ends 3 hours after a friend's last activity and day labels
// change at midnight, so the screen re-reads this often while it's visible.
const CLOCK_REFRESH_MS = 60_000;

// shortcut: friends' custom exercises show as "Unknown exercise" until core ships the exercise library and the app reads custom_exercises.
const nameOf = (id: string) => exerciseById(id)?.name;

/** The friends screen (docs/ARCHITECTURE.md, "Friends screen (instead of a feed)"). Reads only the local database, which pull fills. */
export default function FriendsScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const [view, setView] = useState<{
    overview: FriendsOverview;
    nowMs: number;
  } | null>(null);

  // Reads repeat on a timer, so a read that keeps failing alerts once, not every minute.
  const failing = useRef(false);
  const refresh = useCallback(() => {
    const nowMs = Date.now();
    // readFriendsOverview adds the stored server clock offset for the 3-hour training-now check.
    void app.store
      .read((db) => readFriendsOverview(db, { nowMs }))
      .then(
        (overview) => {
          failing.current = false;
          setView({ overview, nowMs });
        },
        (e: unknown) => {
          if (failing.current) return;
          failing.current = true;
          Alert.alert("Couldn't load friends", String(e));
        },
      );
  }, [app]);
  // Read now, once a minute for the clock, and after every sync cycle while the screen is open, so a friend's set shows without leaving it.
  useFocusEffect(
    useCallback(() => {
      let timer: ReturnType<typeof setInterval> | null = null;
      const start = () => {
        refresh();
        // Focus can arrive with the app in the background, e.g. when the
        // store changes. The clock waits for the "active" event then.
        if (AppState.currentState === "active")
          timer ??= setInterval(refresh, CLOCK_REFRESH_MS);
      };
      const stop = () => {
        if (timer !== null) clearInterval(timer);
        timer = null;
      };
      start();
      const sub = AppState.addEventListener("change", (state) =>
        state === "active" ? start() : stop(),
      );
      const unsubscribe = app.sync.engine.subscribe((e) => {
        // Every cycle: an owners-list change (a new friend, an unfriend, a
        // rename) counts no pulled rows, and nobody logs sets from this screen.
        if (e.type === "cycle_succeeded") refresh();
      });
      return () => {
        stop();
        sub.remove();
        unsubscribe();
      };
    }, [app, refresh]),
  );

  if (!view) return null;
  const { overview, nowMs } = view;
  const letters = dayLetters(overview.dayBoundariesMs);

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Stack.Screen options={{ title: "Friends" }} />
      {overview.friends.length === 0 ? (
        <Text style={styles.muted}>No friends yet.</Text>
      ) : (
        <>
          <WeekStrip letters={letters} friends={overview.friends} />
          {overview.friends.map((f) => (
            <FriendRow
              key={f.owner.userId}
              friend={f}
              nowMs={nowMs}
              unit={app.weightUnit}
            />
          ))}
        </>
      )}
      {__DEV__ && (
        <Pressable
          style={styles.button}
          accessibilityRole="button"
          onPress={() =>
            void app.store
              .transaction((tx) => seedFakeFriends(tx, app.ownerId, Date.now()))
              .then(refresh, (e: unknown) =>
                Alert.alert("Couldn't seed", String(e)),
              )
          }
        >
          <Text>Seed fake friends (dev)</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

function FriendRow({
  friend,
  nowMs,
  unit,
}: {
  friend: FriendOverview;
  nowMs: number;
  /** The viewer's unit, so a friend's PR reads in the weights you think in. */
  unit: WeightUnit;
}) {
  const styles = useStyles();
  const { activity, lastWorkout } = friend;
  const name = friend.owner.displayName;
  return (
    <View style={styles.row}>
      <Text style={styles.name}>{name}</Text>
      {activity.kind === "training_now" ? (
        <View style={styles.live}>
          <View style={styles.dot} />
          <Text style={styles.liveText}>
            Training now. {trainingNowLabel(activity, nameOf)}
          </Text>
        </View>
      ) : lastWorkout ? (
        <>
          <Text style={styles.muted}>
            {[
              "Last workout",
              whenLabel(Date.parse(lastWorkout.workout.startedAt), nowMs),
              durationLabel(lastWorkout.durationMs),
            ]
              .filter(Boolean)
              .join(", ")}
          </Text>
          {lastWorkout.exercises.map((e) => (
            <Text key={e.entryId} style={styles.summary}>
              {setsLabel(e.completedSetCount, e.exerciseId, nameOf)}
            </Text>
          ))}
          {lastWorkout.prSets.map(({ set, exerciseId }) => (
            <View key={set.id} style={styles.pr}>
              <Text style={styles.prText}>
                {[
                  "PR",
                  exerciseId && nameOf(exerciseId),
                  set.weightG !== null && formatWeight(set.weightG, unit),
                  set.reps !== null && `× ${set.reps}`,
                  // Timed and distance records have no weight or reps.
                  set.durationS !== null && clockLabel(set.durationS),
                  set.distanceM !== null && distanceLabel(set.distanceM),
                ]
                  .filter(Boolean)
                  .join(" ")}
              </Text>
            </View>
          ))}
        </>
      ) : (
        <Text style={styles.muted}>No workouts yet</Text>
      )}
    </View>
  );
}

/** Who trained on which day, oldest day first (`localDayBoundaries`, today last). */
function WeekStrip({
  letters,
  friends,
}: {
  letters: string[];
  friends: FriendOverview[];
}) {
  const styles = useStyles();
  return (
    <View style={styles.strip}>
      <View style={styles.stripRow}>
        <Text style={styles.stripName} />
        {letters.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
          <Text key={i} style={styles.cell}>
            {l}
          </Text>
        ))}
      </View>
      {friends.map((f) => (
        <View
          key={f.owner.userId}
          style={styles.stripRow}
          accessible
          accessibilityLabel={`${f.owner.displayName} trained ${f.trainedDays.filter(Boolean).length} of the last ${f.trainedDays.length} days`}
        >
          <Text style={styles.stripName} numberOfLines={1}>
            {f.owner.displayName}
          </Text>
          {f.trainedDays.map((trained, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
            <View key={i} style={styles.cell}>
              <View style={[styles.day, trained && styles.dayOn]} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 16 },
  muted: { color: c.muted, fontSize: 14 },
  row: { gap: 4 },
  name: { fontSize: 18, fontWeight: "600" },
  live: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: c.success },
  liveText: { fontSize: 16, flexShrink: 1 },
  summary: { fontSize: 16 },
  pr: {
    alignSelf: "flex-start",
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: c.pr,
  },
  prText: { fontSize: 14, fontWeight: "600" },
  strip: { gap: 6 },
  stripRow: { flexDirection: "row", alignItems: "center" },
  stripName: { width: 72, fontSize: 14 },
  cell: { flex: 1, alignItems: "center", textAlign: "center", color: c.muted },
  day: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: c.muted,
  },
  dayOn: { backgroundColor: c.success, borderColor: c.success },
  button: {
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
}));
