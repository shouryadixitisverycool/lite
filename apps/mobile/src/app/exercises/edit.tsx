import {
  EQUIPMENT,
  EXERCISE_KINDS,
  equipmentLabel,
  exerciseKindLabel,
  MUSCLES,
  muscleLabel,
  type StoredCustomExercise,
  type Uuid,
} from "@lite/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  ScrollView,
  type ScrollViewInstance,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type AppStore, useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { ChipGroup } from "@/exercises/components";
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
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";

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
  const title = id ? "Edit exercise" : "New exercise";
  if (!catalog.ready) return <Stack.Screen options={{ title }} />;
  const existing = id ? catalog.customById.get(id) : undefined;
  if (id && !existing)
    return <Stack.Screen options={{ title: "Exercise not found" }} />;
  return (
    <>
      <Stack.Screen options={{ title }} />
      <Form
        existing={existing}
        all={catalog.custom}
        workoutId={workoutId}
        initialName={name ?? ""}
      />
    </>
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

  const save = (andAdd: boolean) => {
    const check = checkDraft(draft, all, existing?.id);
    setError(check.ok ? null : check);
    // The message sits under the name field, which may be scrolled away.
    if (!check.ok) return scroll.current?.scrollTo({ y: 0, animated: true });
    setBusy(andAdd ? "add" : "save");
    saveDraft(app, {
      edit: existing ? { id: existing.id, baseline } : undefined,
      draft,
      name: check.name,
      addTo: andAdd ? workoutId : undefined,
    }).then(
      () => {
        setBusy(null);
        if (andAdd) {
          Haptic.confirm();
          router.dismissTo("/");
        } else router.back();
      },
      (e: unknown) => {
        setBusy(null);
        Alert.alert("Couldn't save", String(e));
      },
    );
  };
  const unarchive = (match: StoredCustomExercise) => {
    setBusy("save");
    writeLocal(app, (tx) =>
      setCustomExerciseArchived(app.writer, tx, match.id, false),
    ).then(
      () => {
        setBusy(null);
        router.back();
      },
      (e: unknown) => {
        setBusy(null);
        Alert.alert("Couldn't save", String(e));
      },
    );
  };

  const archivedMatch = error && !error.ok ? error.archivedMatch : undefined;
  const canAdd = !existing && workoutId !== undefined;

  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.group}>
          <Text style={styles.label} accessibilityRole="header">
            Name
          </Text>
          <TextField
            value={draft.name}
            onChangeText={(text) => {
              setDraft((d) => ({ ...d, name: text }));
              if (error) setError(null);
            }}
            placeholder="Like Zercher squat"
            accessibilityLabel="Exercise name"
            autoFocus={!existing && initialName === ""}
            autoCapitalize="words"
            maxLength={100}
            returnKeyType="done"
          />
          {error && !error.ok && (
            <Text style={styles.error} accessibilityRole="alert">
              {error.error}
            </Text>
          )}
          {archivedMatch && (
            <Button
              label={`Unarchive "${archivedMatch.name}"`}
              kind="plain"
              onPress={() => unarchive(archivedMatch)}
            />
          )}
        </View>

        <ChipGroup
          label="What you log"
          note={
            existing
              ? "Can't change after creating. It decides what your logged sets mean."
              : "Can't change later. It decides what your logged sets mean."
          }
        >
          {EXERCISE_KINDS.map((kind) => (
            <Chip
              key={kind}
              label={exerciseKindLabel(kind)}
              selected={draft.kind === kind}
              disabled={existing !== undefined && draft.kind !== kind}
              onPress={() => {
                if (!existing) setDraft((d) => ({ ...d, kind }));
              }}
            />
          ))}
        </ChipGroup>

        <ChipGroup label="Equipment">
          <Chip
            label="None"
            selected={draft.equipment === null}
            onPress={() => setDraft((d) => ({ ...d, equipment: null }))}
          />
          {EQUIPMENT.map((equipment) => (
            <Chip
              key={equipment}
              label={equipmentLabel(equipment)}
              selected={draft.equipment === equipment}
              onPress={() => setDraft((d) => ({ ...d, equipment }))}
            />
          ))}
        </ChipGroup>

        <MusclePicker
          label="Primary muscles"
          slot="primary"
          draft={draft}
          onChange={setDraft}
        />
        <MusclePicker
          label="Secondary muscles"
          slot="secondary"
          draft={draft}
          onChange={setDraft}
        />
      </ScrollView>
      {/* Pinned above the keyboard, so saving never means scrolling past every muscle. */}
      <View style={[styles.bar, { paddingBottom: 12 + bottom }]}>
        {canAdd && (
          <Button
            label="Save and add to workout"
            kind="primary"
            busy={busy === "add"}
            disabled={busy !== null}
            onPress={() => save(true)}
          />
        )}
        <Button
          label={existing ? "Save changes" : "Save"}
          kind={canAdd ? "secondary" : "primary"}
          busy={busy === "save"}
          disabled={busy !== null}
          onPress={() => save(false)}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

function MusclePicker({
  label,
  slot,
  draft,
  onChange,
}: {
  label: string;
  slot: "primary" | "secondary";
  draft: CustomExerciseDraft;
  onChange: (update: (d: CustomExerciseDraft) => CustomExerciseDraft) => void;
}) {
  const chosen =
    slot === "primary" ? draft.primaryMuscles : draft.secondaryMuscles;
  return (
    <ChipGroup label={label}>
      {MUSCLES.map((muscle) => (
        <Chip
          key={muscle}
          label={muscleLabel(muscle)}
          accessibilityLabel={`${label}: ${muscleLabel(muscle)}`}
          selected={chosen.includes(muscle)}
          onPress={() => onChange((d) => toggleMuscle(d, muscle, slot))}
        />
      ))}
    </ChipGroup>
  );
}

/** One transaction: create or patch, then add to the workout when asked. */
async function saveDraft(
  app: AppStore,
  args: {
    /** Set when editing: the exercise and the draft the form opened with. */
    edit: { id: Uuid; baseline: CustomExerciseDraft } | undefined;
    draft: CustomExerciseDraft;
    name: string;
    addTo: Uuid | undefined;
  },
): Promise<void> {
  const { edit, draft, name, addTo } = args;
  await writeLocal(app, async (tx) => {
    if (edit) {
      await updateCustomExercise(
        app.writer,
        tx,
        edit.id,
        edit.baseline,
        draft,
        name,
      );
      return;
    }
    const id = app.newId();
    await createCustomExercise(app.writer, tx, id, draft, name);
    if (addTo)
      await app.actions.addExercise(tx, addTo, id, {
        entryId: app.newId(),
        setId: app.newId(),
      });
  });
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  screen: { padding: 16, gap: 24, paddingBottom: 40 },
  group: { gap: 8 },
  label: { fontSize: 15, fontWeight: "600" },
  error: { fontSize: 14, color: c.error },
  bar: {
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: c.background,
    borderTopWidth: 1,
    borderTopColor: c.surface,
  },
}));
