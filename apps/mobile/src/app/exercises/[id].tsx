import {
  type ExerciseProgressRange,
  equipmentLabel,
  exerciseKindLabel,
  hasAddedWeightSets,
  muscleLabel,
  readExerciseNote,
  readExerciseProgress,
  readPlannedAddedWeight,
  resolveExercise,
  type SqlDatabase,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Fragment, useCallback, useMemo, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import { setCustomExerciseArchived } from "@/exercises/data";
import { closeOldHelp, isOldHelpClosed } from "@/exercises/old-help-offer";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { ExerciseProgress } from "@/history/progress-section";
import { useSelfRead } from "@/history/use-self-read";
import { NOTHING_CHANGED, notifyFailure } from "@/settings/failure";
import { useGlWorks } from "@/stage/gl-support";
import { me } from "@/stage/people";
import { showing } from "@/stage/person-figure";
import { PersonPanel } from "@/stage/person-panel";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { headerHasGutter } from "@/ui/header-title";
import { IconButton } from "@/ui/icon-button";
import { useLargeText, useTextScale } from "@/ui/large-text";
import { ScreenTitle } from "@/ui/screen-title";
import { Text, themedStyles } from "@/ui/theme";
import { NotesInput } from "@/workout/components";
import { cleanNotes } from "@/workout/edits";
import { isAssisted } from "@/workout/help";
import { hasDoneAs } from "@/workout/sides-logic";
import { revealSet } from "@/workout/use-reveal-added";

/**
 * One exercise: your note, your progress and all-time bests, muscles, equipment and the
 * library's step-by-step instructions. Edit sets how you do it. Custom exercises
 * can be changed and archived too.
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
  const scale = useTextScale();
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

  const readNote = useCallback(
    (db: SqlDatabase) => readExerciseNote(db, app.ownerId, id),
    [app.ownerId, id],
  );
  const note = useSelfRead(readNote, "Couldn't load your note");
  const saveNote = (text: string) =>
    writeLocal(app, (tx) =>
      app.writer.setExerciseNote(tx, id, cleanNotes(text)),
    )
      .then(note.refresh)
      .then(
        () => true,
        (e: unknown) => {
          notifyFailure("Couldn't save", e, NOTHING_CHANGED);
          return false;
        },
      );

  const assisted = isAssisted(exercise?.kind);
  const readOldHelp = useCallback(
    async (db: SqlDatabase) => {
      const target = { ownerId: app.ownerId, exerciseId: id };
      const any =
        assisted &&
        ((await readPlannedAddedWeight(db, target)).length > 0 ||
          (await hasAddedWeightSets(db, target)));
      return { any, closed: any && (await isOldHelpClosed(app.ownerId, id)) };
    },
    [app.ownerId, id, assisted],
  );
  const oldHelp = useSelfRead(readOldHelp, "Couldn't load your sets");
  const openOldHelp = () =>
    router.push({ pathname: "/exercises/old-help", params: { id } });

  const works = useGlWorks();
  const figure = useMemo(
    () => (exercise ? showing(exercise, app.weightUnit) : null),
    [exercise, app.weightUnit],
  );

  if (!catalog.ready) return <ScreenTitle title="Exercise" />;
  if (!exercise)
    return (
      <View style={styles.screen}>
        <ScreenTitle title="Exercise" />
        <Text role="small">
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
        // No "nothing changed": the re-read after an archive can fail once it's saved.
        notifyFailure("Couldn't save", e);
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
            setId: revealSet(app.newId()),
          }),
        ),
      (added) => {
        if (added) Haptic.confirm();
        else alertWorkoutFinished();
        // Back past the picker, straight to the workout, or home if it ended.
        router.dismissTo(added ? "/workout" : "/");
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
        <ScreenTitle
          title={custom ? "Your exercise" : "Exercise"}
          {...((custom || hasDoneAs(exercise.kind)) && {
            beside: 48 * scale,
            headerRight: () => (
              <Button
                haptic="none"
                label="Edit"
                kind="plain"
                flush={headerHasGutter}
                disabled={busy}
                onPress={() =>
                  router.push({
                    pathname: "/exercises/edit",
                    params: { id: exercise.id },
                  })
                }
              />
            ),
          })}
        />
        <View style={styles.head}>
          <Text role="title" accessibilityRole="header">
            {exercise.name}
          </Text>
          {/* Separate runs, so each word stays findable on its own. */}
          <Text role="small">
            {[
              custom && "Custom",
              exercise.archived && "Archived",
              exerciseKindLabel(exercise.kind),
              exercise.equipment !== null && equipmentLabel(exercise.equipment),
            ]
              .filter((t): t is string => typeof t === "string")
              .map((t, i) => (
                <Fragment key={t}>
                  {i > 0 && ", "}
                  <Text role="small">{t}</Text>
                </Fragment>
              ))}
          </Text>
        </View>

        {note.data !== undefined && (
          <NotesInput
            value={note.data ?? ""}
            placeholder="Add a note, like seat height"
            label={`${exercise.name} note`}
            onCommit={saveNote}
          />
        )}

        {oldHelp.data?.any && !oldHelp.data.closed && (
          <View style={styles.offer}>
            <Text style={styles.offerText}>
              Some sets say added weight. Is that help from a band or machine?
            </Text>
            <Button
              haptic="none"
              label="Check"
              compact
              accessibilityLabel="Check sets"
              onPress={openOldHelp}
            />
            <IconButton
              icon="close"
              label="Don't ask again"
              onPress={() =>
                void closeOldHelp(app.ownerId, id)
                  .then(oldHelp.refresh)
                  .catch((e: unknown) => notifyFailure("Couldn't save", e))
              }
            />
          </View>
        )}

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

        {works && figure && exercise.primaryMuscles.length > 0 ? (
          <PersonPanel
            testID="exercise-figure"
            person={me()}
            figure={figure}
            label="Turn your figure around"
            style={styles.figure}
          >
            <Muscles
              label="Primary"
              muscles={exercise.primaryMuscles}
              stacked
            />
            <Muscles
              label="Secondary"
              muscles={exercise.secondaryMuscles}
              stacked
            />
          </PersonPanel>
        ) : (
          <View>
            <Muscles label="Primary" muscles={exercise.primaryMuscles} />
            <Muscles label="Secondary" muscles={exercise.secondaryMuscles} />
          </View>
        )}

        {exercise.instructions.length > 0 && (
          <View>
            <Text role="heading" accessibilityRole="header">
              How to do it
            </Text>
            {exercise.instructions.map((step, i) => (
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, and one library exercise repeats a step word for word.
                key={i}
                style={[styles.step, i > 0 && styles.divided]}
                accessible
                accessibilityLabel={`Step ${i + 1}. ${step}`}
              >
                <Text role="date" style={styles.stepNumber}>
                  {i + 1}
                </Text>
                <Text style={styles.stepText}>{step}</Text>
              </View>
            ))}
          </View>
        )}

        {exercise.archived && (
          <Text role="small">
            Archived exercises are hidden from the picker. Workouts that use
            them still show them.
          </Text>
        )}

        <View style={styles.actions}>
          {oldHelp.data?.any && oldHelp.data.closed && (
            <Button
              haptic="none"
              label="Check sets for help"
              kind="plain"
              onPress={openOldHelp}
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
        <View style={[styles.bar, { paddingBottom: 16 + bottom }]}>
          <Button
            haptic="none"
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

function Muscles({
  label,
  muscles,
  stacked: above = false,
}: {
  label: string;
  muscles: readonly string[];
  /** The label above the names, where there's no room beside them. */
  stacked?: boolean;
}) {
  const styles = useStyles();
  const stacked = useLargeText() || above;
  return (
    <View style={stacked ? styles.muscleStack : styles.muscleLine}>
      <Text role="small" style={!stacked && styles.muscleLabel}>
        {label}
      </Text>
      <Text style={stacked ? styles.muscleNames : styles.muscleValue}>
        {muscles.length > 0 ? muscles.map(muscleLabel).join(", ") : "None"}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  flex: { flex: 1, backgroundColor: c.background },
  screen: { padding: 16, gap: 24, paddingBottom: 40 },
  bar: { paddingHorizontal: 16, paddingTop: 8 },
  head: { gap: 4 },
  offer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 16,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: dark ? c.surface : c.line,
    backgroundColor: dark ? c.surface : undefined,
  },
  offerText: { flex: 1 },
  // Edge to edge, out of the screen's own padding.
  figure: { marginHorizontal: -16 },
  muscleStack: { paddingBottom: 8 },
  muscleNames: { lineHeight: 24 },
  muscleLine: { flexDirection: "row", gap: 12, paddingVertical: 4 },
  muscleLabel: { width: 88, lineHeight: 24 },
  muscleValue: { flex: 1, lineHeight: 24 },
  step: { flexDirection: "row", gap: 12, paddingVertical: 12 },
  divided: { borderTopWidth: 1, borderTopColor: c.line },
  stepNumber: { minWidth: 28, lineHeight: 30 },
  stepText: { flex: 1, lineHeight: 24, paddingTop: 3 },
  actions: { gap: 8, alignItems: "flex-start" },
}));
