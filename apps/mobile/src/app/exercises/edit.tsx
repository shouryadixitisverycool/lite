import {
  EXERCISE_KINDS,
  type ExerciseKind,
  exerciseKindLabel,
  MUSCLES,
  muscleLabel,
  type StoredCustomExercise,
  type Uuid,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type AppStore, useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import { EquipmentKeys } from "@/exercises/components";
import {
  createCustomExercise,
  setCustomExerciseArchived,
  updateCustomExercise,
} from "@/exercises/data";
import {
  type CustomExerciseDraft,
  checkDraft,
  draftFrom,
  emptyDraft,
  toggleMuscle,
} from "@/exercises/logic";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { displayGrams, displayNodes } from "@/iron/display";
import { Glyph } from "@/iron/glyph";
import { Fault, Field, Pad, Screen } from "@/iron/kit";
import { rigFor, toGrams } from "@/iron/load";
import { Missing, Reading } from "@/iron/missing";
import { useStage } from "@/iron/use-stage";
import { notify } from "@/settings/confirm";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

/**
 * Creates a custom exercise, or edits one with `id`. From the picker it gets
 * `workoutId`, and offers to add the new exercise straight away; `name` fills
 * in what was typed in the search box.
 */
export default function EditExerciseScreen() {
  const { id, workoutId, name } = useLocalSearchParams<{
    id?: string;
    workoutId?: string;
    name?: string;
  }>();
  const catalog = useExerciseCatalog();
  if (!catalog.ready)
    return (
      <Screen onBack="auto">
        <Reading
          what="exercise"
          error={catalog.error}
          onRetry={() => void catalog.refresh()}
        />
      </Screen>
    );
  const existing = id ? catalog.customById.get(id) : undefined;
  if (id && !existing)
    return (
      <Screen onBack="auto">
        <Missing bare="crate" title="Exercise not found" />
      </Screen>
    );
  return (
    <Form
      existing={existing}
      all={catalog.custom}
      workoutId={workoutId}
      initialName={name ?? ""}
    />
  );
}

function Form({
  existing,
  all,
  workoutId,
  initialName,
}: {
  existing: StoredCustomExercise | undefined;
  all: readonly StoredCustomExercise[];
  workoutId: string | undefined;
  initialName: string;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  // What the form opened with. Saving diffs against this, never against
  // `existing`, which sync replaces if another phone edits the exercise
  // meanwhile. Fields the user didn't touch then keep the other phone's values.
  const [baseline] = useState<CustomExerciseDraft>(() =>
    existing ? draftFrom(existing) : emptyDraft(initialName),
  );
  const [draft, setDraft] = useState<CustomExerciseDraft>(baseline);
  const [error, setError] = useState<ReturnType<typeof checkDraft> | null>(
    null,
  );
  const [busy, setBusy] = useState<"save" | "add" | null>(null);
  const { bottom } = useSafeAreaInsets();
  const scroll = useRef<ScrollViewInstance>(null);
  // Set synchronously, so a second tap before the re-render can't save twice.
  // Stays set after success, because the screen is closing.
  const inFlight = useRef(false);

  const save = (andAdd: boolean) => {
    const check = checkDraft(draft, all, existing?.id);
    setError(check.ok ? null : check);
    // The message sits under the name field, which may be scrolled away.
    if (!check.ok) return scroll.current?.scrollTo({ y: 0, animated: true });
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(andAdd ? "add" : "save");
    saveDraft(app, {
      edit: existing ? { id: existing.id, baseline } : undefined,
      draft,
      name: check.name,
      addTo: andAdd ? workoutId : undefined,
    }).then(
      (added) => {
        setBusy(null);
        if (!andAdd) return router.back();
        if (added) Haptic.confirm();
        else alertWorkoutFinished(check.name);
        router.dismissTo("/");
      },
      (e: unknown) => {
        inFlight.current = false;
        setBusy(null);
        notify("Couldn't save", String(e));
      },
    );
  };
  const unarchive = (match: StoredCustomExercise) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy("save");
    writeLocal(app, (tx) =>
      setCustomExerciseArchived(app.writer, tx, match.id, false),
    ).then(
      () => {
        setBusy(null);
        router.back();
      },
      (e: unknown) => {
        inFlight.current = false;
        setBusy(null);
        notify("Couldn't save", String(e));
      },
    );
  };

  const archivedMatch = error && !error.ok ? error.archivedMatch : undefined;
  const canAdd = !existing && workoutId !== undefined;

  const { width } = useWindowDimensions();
  const { top } = useSafeAreaInsets();
  // Picking equipment swings it into view, so you see what the set control will be.
  const nodes = useMemo(
    () =>
      displayNodes({
        equipment: draft.equipment,
        grams:
          rigFor(draft.equipment, app.weightUnit).kind === "bar"
            ? toGrams(app.weightUnit === "kg" ? 70 : 155, app.weightUnit)
            : displayGrams(draft.equipment, app.weightUnit),
        unit: app.weightUnit,
        pos: [width / 2 + 10, top + 52 + HERO / 2, 0],
        size: 72,
      }),
    [draft.equipment, app.weightUnit, width, top],
  );
  const stageScroll = useStage(nodes);

  return (
    <Screen title={existing ? "Edit" : "New"} onBack="auto">
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView
          {...stageScroll}
          ref={scroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.hero} pointerEvents="none" />
          <Field
            large
            label="Name"
            accessibilityLabel="Exercise name"
            value={draft.name}
            invalid={error !== null && !error.ok}
            onChangeText={(text) => {
              setDraft((d) => ({ ...d, name: text }));
              if (error) setError(null);
            }}
            autoFocus={!existing && initialName === ""}
            autoCapitalize="words"
            maxLength={100}
            returnKeyType="done"
          />
          {error && !error.ok && <Fault>{error.error}</Fault>}
          {archivedMatch && (
            <Pad
              glyph="up"
              label={archivedMatch.name}
              accessibilityLabel={`Unarchive "${archivedMatch.name}"`}
              disabled={busy !== null}
              onPress={() => unarchive(archivedMatch)}
            />
          )}
          <View style={styles.keys} accessibilityLabel="Equipment">
            <EquipmentKeys
              value={draft.equipment}
              onChange={(equipment) => setDraft((d) => ({ ...d, equipment }))}
            />
          </View>
          {/* It decides what logged sets mean, so it can't change after creating. */}
          <View style={styles.keys} accessibilityLabel="What you log">
            {EXERCISE_KINDS.map((kind) => (
              <Word
                key={kind}
                label={exerciseKindLabel(kind)}
                mark={kindMark(kind, app.weightUnit)}
                level={draft.kind === kind ? 2 : 0}
                disabled={existing !== undefined}
                onPress={() => setDraft((d) => ({ ...d, kind }))}
              />
            ))}
          </View>
          <View style={styles.keys} accessibilityLabel="Muscles">
            {MUSCLES.map((m) => {
              const level = draft.primaryMuscles.includes(m)
                ? 2
                : draft.secondaryMuscles.includes(m)
                  ? 1
                  : 0;
              return (
                <Word
                  key={m}
                  label={muscleLabel(m)}
                  level={level}
                  state={["not used", "secondary", "primary"][level] ?? ""}
                  // Once for a main muscle, again for a helper, again for neither.
                  onPress={() =>
                    setDraft((d) =>
                      toggleMuscle(d, m, level === 0 ? "primary" : "secondary"),
                    )
                  }
                />
              );
            })}
          </View>
        </ScrollView>
        {/* Pinned above the keyboard, so saving never means scrolling past every muscle. */}
        <View style={[styles.bar, { paddingBottom: 14 + bottom }]}>
          <Pad
            style={canAdd ? undefined : styles.flex}
            kind={canAdd ? "steel" : "iron"}
            tall
            glyph="check"
            accessibilityLabel={existing ? "Save changes" : "Save"}
            busy={busy === "save"}
            disabled={busy !== null}
            onPress={() => save(false)}
          />
          {canAdd && (
            <Pad
              style={styles.flex}
              kind="iron"
              tall
              glyph="plus"
              accessibilityLabel="Save and add to workout"
              busy={busy === "add"}
              disabled={busy !== null}
              onPress={() => save(true)}
            />
          )}
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const HERO = 190;

/** What you log, as it will read on a set. */
function kindMark(
  kind: ExerciseKind,
  unit: "kg" | "lb",
): { text?: string; clock?: boolean } {
  switch (kind) {
    case "weightReps":
      return { text: `${unit} × n` };
    case "repsOnly":
      return { text: "× n" };
    case "weightedBodyweight":
      return { text: `+${unit} × n` };
    case "assistedBodyweight":
      return { text: `−${unit} × n` };
    case "duration":
      return { clock: true };
    case "weightDuration":
      return { text: unit, clock: true };
    case "distanceDuration":
      return { text: "km", clock: true };
  }
}

/** A word that presses in: 2 all the way, 1 halfway. */
function Word({
  label,
  mark,
  level,
  state,
  disabled = false,
  onPress,
}: {
  label: string;
  /** Shown in place of the label, which screen readers still get. */
  mark?: { text?: string; clock?: boolean };
  level: number;
  state?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const text = mark ? mark.text : label;
  return (
    <Pressable
      onPress={() => {
        Haptic.click();
        onPress();
      }}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={state ? `${label}, ${state}` : label}
      accessibilityState={{ selected: level > 0, disabled }}
      style={[
        styles.word,
        level === 2 && styles.wordOn,
        level === 1 && styles.wordHalf,
        disabled && level === 0 && styles.off,
      ]}
    >
      {text && (
        <Text style={[styles.wordText, level === 2 && styles.wordTextOn]}>
          {text}
        </Text>
      )}
      {mark?.clock && (
        <Glyph
          name="clock"
          size={22}
          color={level === 2 ? c.onPrimary : c.text}
        />
      )}
    </Pressable>
  );
}

/**
 * One transaction: create or patch, then add to the workout when asked.
 * Resolves false when the add was skipped because the workout had finished.
 */
async function saveDraft(
  app: AppStore,
  args: {
    /** Set when editing: the exercise and the draft the form opened with. */
    edit: { id: Uuid; baseline: CustomExerciseDraft } | undefined;
    draft: CustomExerciseDraft;
    name: string;
    addTo: Uuid | undefined;
  },
): Promise<boolean> {
  const { edit, draft, name, addTo } = args;
  return writeLocal(app, async (tx) => {
    if (edit) {
      await updateCustomExercise(
        app.writer,
        tx,
        edit.id,
        edit.baseline,
        draft,
        name,
      );
      return true;
    }
    const id = app.newId();
    await createCustomExercise(app.writer, tx, id, draft, name);
    if (!addTo) return true;
    // A finished workout keeps the new exercise; it just isn't added.
    return app.actions.addExercise(tx, addTo, id, {
      entryId: app.newId(),
      setId: app.newId(),
    });
  });
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  body: { paddingHorizontal: 20, gap: 18, paddingBottom: 24 },
  hero: { height: HERO },
  keys: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  word: {
    minHeight: 48,
    borderRadius: 8,
    paddingHorizontal: 14,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.well,
    borderWidth: 3,
    borderColor: c.well,
  },
  wordOn: { backgroundColor: c.primary, borderColor: c.primary },
  wordHalf: { borderColor: c.primary },
  off: { opacity: 0.4 },
  wordText: { fontSize: 20 },
  wordTextOn: { color: c.onPrimary },
  bar: { flexDirection: "row", gap: 10, paddingHorizontal: 14, paddingTop: 8 },
}));
