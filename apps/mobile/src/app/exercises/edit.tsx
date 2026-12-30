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
import { useHeaderHeight } from "expo-router/react-navigation";
import { useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  ScrollView,
  type ScrollViewInstance,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type AppStore, useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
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
import { isOwn, OwnWeightPicker } from "@/exercises/own-weight";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { notifyFailure } from "@/settings/failure";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { MessagePage } from "@/ui/message-page";
import { ScreenTitle } from "@/ui/screen-title";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { SidesPicker } from "@/workout/sides";
import { countsSides } from "@/workout/sides-logic";
import { revealSet } from "@/workout/use-reveal-added";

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
  const router = useRouter();
  const catalog = useExerciseCatalog();
  const title = id ? "Edit exercise" : "New exercise";
  if (!catalog.ready) return <ScreenTitle title={title} />;
  const existing = id ? catalog.customById.get(id) : undefined;
  if (id && !existing)
    return (
      <>
        <ScreenTitle title={title} />
        <MessagePage
          title="Exercise not found"
          text="You can only edit exercises you made."
          button="Back"
          onPress={() =>
            router.canGoBack() ? router.back() : router.replace("/exercises")
          }
        />
      </>
    );
  return (
    <>
      <ScreenTitle title={title} />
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
  // KeyboardAvoidingView only knows its place under the header, so it would come up short by that much.
  const headerHeight = useHeaderHeight();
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
    if (!check.ok) {
      Haptic.reject();
      return scroll.current?.scrollTo({ y: 0, animated: true });
    }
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
        if (added || !andAdd) Haptic.confirm();
        if (!andAdd) return router.back();
        if (!added) alertWorkoutFinished(check.name);
        router.dismissTo(added ? "/workout" : "/");
      },
      (e: unknown) => {
        inFlight.current = false;
        setBusy(null);
        notifyFailure("Couldn't save", e);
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
        notifyFailure("Couldn't save", e);
      },
    );
  };

  const archivedMatch = error && !error.ok ? error.archivedMatch : undefined;
  const canAdd = !existing && workoutId !== undefined;

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.group}>
          <Text role="small" accessibilityRole="header">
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
            <Text role="small" style={styles.error} accessibilityRole="alert">
              {error.error}
            </Text>
          )}
          {archivedMatch && (
            <Button
              label={`Unarchive "${archivedMatch.name}"`}
              kind="plain"
              disabled={busy !== null}
              onPress={() => unarchive(archivedMatch)}
            />
          )}
        </View>

        <ChipGroup label="What you log" note="Can't change after saving.">
          {/* The three bodyweight kinds share a chip, and the cards under it pick between them. */}
          {EXERCISE_KINDS.filter((k) => k === "repsOnly" || !isOwn(k)).map(
            (kind) => {
              const selected =
                draft.kind === kind || (isOwn(kind) && isOwn(draft.kind));
              return (
                <Chip
                  key={kind}
                  label={isOwn(kind) ? "Bodyweight" : exerciseKindLabel(kind)}
                  // Equipment has a Bodyweight chip too.
                  {...(isOwn(kind) && {
                    accessibilityLabel: "What you log: Bodyweight",
                  })}
                  selected={selected}
                  disabled={existing !== undefined && !selected}
                  onPress={() => {
                    if (!existing && !selected)
                      setDraft((d) => ({ ...d, kind }));
                  }}
                />
              );
            },
          )}
        </ChipGroup>
        {isOwn(draft.kind) && (
          <OwnWeightPicker
            value={draft.kind}
            fixed={existing !== undefined}
            onChange={(kind) => setDraft((d) => ({ ...d, kind }))}
          />
        )}

        {countsSides(draft.kind) && (
          <View>
            <Text role="small" accessibilityRole="header">
              Volume counts
            </Text>
            <SidesPicker
              value={draft.sides}
              unit={app.weightUnit}
              onChange={(sides) => setDraft((d) => ({ ...d, sides }))}
            />
          </View>
        )}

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
      <View style={[styles.bar, { paddingBottom: 16 + bottom }]}>
        {canAdd && (
          <Button
            haptic="none"
            label="Save and add to workout"
            kind="primary"
            busy={busy === "add"}
            disabled={busy !== null}
            onPress={() => save(true)}
          />
        )}
        <Button
          haptic="none"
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
      await updateCustomExercise(app, tx, edit.id, edit.baseline, draft, name);
      return true;
    }
    const id = app.newId();
    await createCustomExercise(app.writer, tx, id, draft, name);
    if (!addTo) return true;
    // A finished workout keeps the new exercise; it just isn't added.
    return app.actions.addExercise(tx, addTo, id, {
      entryId: app.newId(),
      setId: revealSet(app.newId()),
    });
  });
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1, backgroundColor: c.background },
  screen: { padding: 16, gap: 24, paddingBottom: 40 },
  group: { gap: 8 },
  error: { color: c.error },
  bar: { gap: 8, paddingHorizontal: 16, paddingTop: 8 },
}));
