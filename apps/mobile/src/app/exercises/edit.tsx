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
import { useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { type AppStore, useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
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
import { Field } from "@/space/field";
import { Glyph } from "@/space/glyph";
import { Key } from "@/space/key";
import { BLOCK_INK, HUES, muscleGroup } from "@/space/muscles";
import { Blank, Heading, Page, Unread } from "@/space/page";
import { Alert } from "@/ui/alert";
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
      <Page>
        <Unread
          failure={catalog.failure}
          onRetry={() => void catalog.refresh()}
        />
      </Page>
    );
  const existing = id ? catalog.customById.get(id) : undefined;
  if (id && !existing)
    return (
      <Page>
        <Blank glyph="search" text="Not in your library" />
      </Page>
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
  const c = useColors();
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
  // Set synchronously, so a second tap before the re-render can't save twice.
  // Stays set after success, because the screen is closing.
  const inFlight = useRef(false);

  const save = (andAdd: boolean) => {
    const check = checkDraft(draft, all, existing?.id);
    setError(check.ok ? null : check);
    if (!check.ok) return Haptic.wall();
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
        if (added) Haptic.land();
        else alertWorkoutFinished(check.name);
        router.dismissTo("/");
      },
      (e: unknown) => {
        inFlight.current = false;
        setBusy(null);
        Alert.alert("Couldn't save", String(e));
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
        Alert.alert("Couldn't save", String(e));
      },
    );
  };

  const archivedMatch = error && !error.ok ? error.archivedMatch : undefined;
  const canAdd = !existing && workoutId !== undefined;

  return (
    <Page
      footer={
        <>
          {error && !error.ok ? <Glyph name="info" size={30} /> : null}
          {canAdd && (
            <Key
              glyph="check"
              label="Only save"
              busy={busy === "save"}
              disabled={busy !== null}
              onPress={() => save(false)}
            />
          )}
          <Key
            glyph={canAdd ? "plus" : "check"}
            tone="ink"
            size={64}
            style={{ width: 112 }}
            busy={busy === (canAdd ? "add" : "save")}
            disabled={busy !== null}
            onPress={() => save(canAdd)}
            a11y={canAdd ? "Save and add to workout" : "Save"}
          />
        </>
      }
    >
      <Field
        label="Exercise name"
        placeholder="Name"
        size={38}
        value={draft.name}
        onChangeText={(text) => {
          setDraft((d) => ({ ...d, name: text }));
          if (error) setError(null);
        }}
        autoFocus={!existing && initialName === ""}
        autoCapitalize="words"
        maxLength={100}
        returnKeyType="done"
        error={error && !error.ok ? error.error : null}
      />
      {archivedMatch && (
        <Key
          glyph="archive"
          label="Unarchive"
          a11y={`Unarchive ${archivedMatch.name}`}
          disabled={busy !== null}
          onPress={() => unarchive(archivedMatch)}
        />
      )}

      <Heading text="Logs" />
      <View style={styles.chips}>
        {EXERCISE_KINDS.map((kind) => (
          <Key
            key={kind}
            size={42}
            label={exerciseKindLabel(kind)}
            selected={draft.kind === kind}
            disabled={existing !== undefined && draft.kind !== kind}
            onPress={() => {
              if (!existing) setDraft((d) => ({ ...d, kind }));
            }}
          />
        ))}
      </View>
      {!existing && <Text style={styles.fixed}>Fixed once saved</Text>}

      <Heading text="Equipment" />
      <View style={styles.chips}>
        {[null, ...EQUIPMENT].map((equipment) => (
          <Key
            key={equipment ?? "none"}
            size={42}
            label={equipment ? equipmentLabel(equipment) : "None"}
            selected={draft.equipment === equipment}
            onPress={() => setDraft((d) => ({ ...d, equipment }))}
          />
        ))}
      </View>

      <Heading text="Muscles" />
      <View style={styles.chips}>
        {MUSCLES.map((muscle) => {
          const main = draft.primaryMuscles.includes(muscle);
          const also = draft.secondaryMuscles.includes(muscle);
          const hue = HUES[muscleGroup([muscle])];
          return (
            <Pressable
              key={muscle}
              onPress={() => {
                Haptic.tick();
                // Off, main (solid), also works it (outline), off.
                setDraft((d) =>
                  toggleMuscle(
                    d,
                    muscle,
                    main || also ? "secondary" : "primary",
                  ),
                );
              }}
              accessibilityRole="button"
              accessibilityLabel={muscleLabel(muscle)}
              accessibilityValue={{
                text: main ? "Primary" : also ? "Secondary" : "Off",
              }}
              style={[
                styles.muscle,
                { borderColor: main || also ? hue.front : c.secondary },
                main && { backgroundColor: hue.front },
              ]}
            >
              <Text style={[styles.muscleText, main && { color: BLOCK_INK }]}>
                {muscleLabel(muscle)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </Page>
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
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  fixed: { fontSize: 17, color: c.muted },
  muscle: {
    height: 46,
    paddingHorizontal: 12,
    borderWidth: 3,
    justifyContent: "center",
  },
  muscleText: { fontSize: 19, lineHeight: 22, fontWeight: "600" },
}));
