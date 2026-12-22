import {
  type ExerciseProgressRange,
  equipmentLabel,
  exerciseKindLabel,
  muscleLabel,
  readExerciseProgress,
  resolveExercise,
  type SqlDatabase,
} from "@lite/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import { Tag } from "@/exercises/components";
import { setCustomExerciseArchived } from "@/exercises/data";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { ExerciseProgress } from "@/history/progress-section";
import { useSelfRead } from "@/history/use-self-read";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";

/**
 * One exercise: your progress and all-time bests, muscles, equipment and the
 * library's step-by-step instructions. Custom exercises can be edited and
 * archived here.
 */
export default function ExerciseDetailsScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const { id, workoutId } = useLocalSearchParams<{
    id: string;
    workoutId?: string;
  }>();
  const catalog = useExerciseCatalog();
  const [busy, setBusy] = useState(false);
  // Set synchronously, so a second tap before the re-render can't add twice.
  const inFlight = useRef(false);
  const { bottom } = useSafeAreaInsets();
  const exercise = resolveExercise(id, catalog.customById);
  const [range, setRange] = useState<ExerciseProgressRange>("6m");
  // Tagged with its range, so a slow read never shows old points under a new tab.
  const readProgress = useCallback(
    async (db: SqlDatabase, nowMs: number) => ({
      range,
      result: await readExerciseProgress(db, {
        ownerId: app.ownerId,
        exerciseId: id,
        nowMs,
        range,
      }),
    }),
    [app.ownerId, id, range],
  );
  const progress = useSelfRead(readProgress, "Couldn't load progress");

  if (!catalog.ready) return <Stack.Screen options={{ title: "Exercise" }} />;
  if (!exercise)
    return (
      <View style={styles.screen}>
        <Stack.Screen options={{ title: "Exercise" }} />
        <Text style={styles.muted}>
          This exercise isn't in your library. A friend may have logged it on a
          newer version of lite.
        </Text>
      </View>
    );

  const custom = exercise.source === "custom";
  const canAdd = workoutId !== undefined && !exercise.archived;

  /**
   * One write at a time. `leaves` keeps the guard up after success, because
   * the screen is closing and a queued tap must not run again.
   */
  const run = <T,>(
    fn: () => Promise<T>,
    after: (result: T) => void,
    leaves: boolean,
  ) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    fn().then(
      (result) => {
        if (!leaves) inFlight.current = false;
        setBusy(false);
        after(result);
      },
      (e: unknown) => {
        inFlight.current = false;
        setBusy(false);
        Alert.alert("Couldn't save", String(e));
      },
    );
  };
  const add = () => {
    if (!workoutId) return;
    run(
      () =>
        writeLocal(app, (tx) =>
          app.actions.addExercise(tx, workoutId, exercise.id, {
            entryId: app.newId(),
            setId: app.newId(),
          }),
        ),
      (added) => {
        if (added) Haptic.confirm();
        else alertWorkoutFinished();
        // Back past the picker, straight to the workout.
        router.dismissTo("/");
      },
      true,
    );
  };
  const setArchived = (archived: boolean) =>
    run(
      async () => {
        await writeLocal(app, (tx) =>
          setCustomExerciseArchived(app.writer, tx, exercise.id, archived),
        );
        // Re-read before the buttons come back, so "Add to workout" is gone
        // by the time an archived exercise could be tapped.
        await catalog.refresh();
      },
      () => {},
      false,
    );

  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.screen}>
        <Stack.Screen
          options={{ title: custom ? "Your exercise" : "Exercise" }}
        />
        <Text style={styles.title} accessibilityRole="header">
          {exercise.name}
        </Text>
        <View style={styles.tags}>
          {custom && <Tag label="Custom" tone="accent" />}
          {exercise.archived && <Tag label="Archived" />}
          <Tag label={exerciseKindLabel(exercise.kind)} />
          <Tag label={equipmentLabel(exercise.equipment)} />
        </View>

        {progress.data && (
          <ExerciseProgress
            progress={progress.data.result}
            range={progress.data.range}
            onRange={setRange}
            unit={app.weightUnit}
            nowMs={progress.nowMs}
            name={exercise.name}
          />
        )}

        <View style={styles.card}>
          <MuscleLine label="Primary" muscles={exercise.primaryMuscles} />
          <MuscleLine label="Secondary" muscles={exercise.secondaryMuscles} />
        </View>

        {exercise.instructions.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle} accessibilityRole="header">
              How to do it
            </Text>
            {exercise.instructions.map((step, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, and one library exercise repeats a step word for word.
              <View key={i} style={styles.step}>
                <Text style={styles.stepNumber}>{i + 1}</Text>
                <Text style={styles.stepText}>{step}</Text>
              </View>
            ))}
          </View>
        )}

        {exercise.archived && (
          <Text style={styles.muted}>
            Archived exercises are hidden from the picker. Workouts that use
            them still show them.
          </Text>
        )}

        <View style={styles.actions}>
          {custom && (
            <Button
              label="Edit"
              disabled={busy}
              onPress={() =>
                router.push({
                  pathname: "/exercises/edit",
                  params: { id: exercise.id },
                })
              }
            />
          )}
          {custom &&
            (exercise.archived ? (
              <Button
                label="Unarchive"
                kind="plain"
                disabled={busy}
                onPress={() => setArchived(false)}
              />
            ) : (
              <Button
                label="Archive"
                kind="danger"
                disabled={busy}
                onPress={() => setArchived(true)}
              />
            ))}
        </View>
      </ScrollView>
      {/* Pinned, so adding never means scrolling past the instructions. */}
      {canAdd && (
        <View style={[styles.bar, { paddingBottom: 12 + bottom }]}>
          <Button
            label="Add to workout"
            kind="primary"
            busy={busy}
            onPress={add}
          />
        </View>
      )}
    </View>
  );
}

function MuscleLine({
  label,
  muscles,
}: {
  label: string;
  muscles: readonly string[];
}) {
  const styles = useStyles();
  return (
    <View style={styles.muscleLine}>
      <Text style={styles.muscleLabel}>{label}</Text>
      <Text style={styles.muscleValue}>
        {muscles.length > 0 ? muscles.map(muscleLabel).join(", ") : "None"}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  screen: { padding: 16, gap: 16, paddingBottom: 40 },
  bar: {
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: c.background,
    borderTopWidth: 1,
    borderTopColor: c.surface,
  },
  title: { fontSize: 26, fontWeight: "700" },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: -6 },
  card: { borderRadius: 16, padding: 16, gap: 12, backgroundColor: c.surface },
  cardTitle: { fontSize: 17, fontWeight: "600" },
  muscleLine: { flexDirection: "row", gap: 12 },
  muscleLabel: { width: 88, fontSize: 15, color: c.muted },
  muscleValue: { flex: 1, fontSize: 15, fontWeight: "500" },
  step: { flexDirection: "row", gap: 12 },
  stepNumber: {
    width: 24,
    height: 24,
    borderRadius: 12,
    overflow: "hidden",
    textAlign: "center",
    lineHeight: 24,
    fontSize: 13,
    fontWeight: "700",
    backgroundColor: c.secondary,
  },
  stepText: { flex: 1, fontSize: 15, lineHeight: 22 },
  muted: { fontSize: 14, color: c.muted },
  actions: { gap: 8 },
}));
