import {
  type DoneAs,
  EQUIPMENT,
  EXERCISE_KINDS,
  type ExerciseItem,
  equipmentLabel,
  exerciseKindLabel,
  MUSCLES,
  muscleLabel,
  readDoneAs,
  resolveExercise,
  type SqlDatabase,
  type StoredCustomExercise,
  type Uuid,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useRef, useState } from "react";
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
import {
  type ExerciseCatalog,
  useExerciseCatalog,
} from "@/exercises/use-exercise-catalog";
import { useSelfRead } from "@/history/use-self-read";
import { notify } from "@/settings/confirm";
import { NOTHING_CHANGED, notifyFailure } from "@/settings/failure";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { FailedRead, MessagePage } from "@/ui/message-page";
import { ScreenTitle } from "@/ui/screen-title";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { DoneAsPicker } from "@/workout/done-as";
import { workoutEdits } from "@/workout/edits";
import { hasDoneAs } from "@/workout/sides-logic";
import { revealSet } from "@/workout/use-reveal-added";

/**
 * Creates a custom exercise, or edits one with `id`. A built-in one only has how
 * you do it to change. From the picker it gets `workoutId`, and offers to add the
 * new exercise straight away; `name` fills in what was typed in the search box.
 */
export default function EditExerciseScreen() {
  const { id, workoutId, name } = useLocalSearchParams<{
    id?: string;
    workoutId?: string;
    name?: string;
  }>();
  const catalog = useExerciseCatalog();
  if (id) return <EditExisting id={id} catalog={catalog} />;
  return (
    <>
      <ScreenTitle title="New exercise" />
      {catalog.ready && (
        <Form
          existing={undefined}
          doneAs="once"
          all={catalog.custom}
          workoutId={workoutId}
          initialName={name ?? ""}
        />
      )}
    </>
  );
}

function EditExisting({ id, catalog }: { id: Uuid; catalog: ExerciseCatalog }) {
  const app = useAppStore();
  const router = useRouter();
  const read = useCallback(
    (db: SqlDatabase) =>
      readDoneAs(db, { ownerId: app.ownerId, exerciseId: id }),
    [app.ownerId, id],
  );
  const doneAs = useSelfRead(read, "Couldn't load the exercise", {
    failsOnPage: true,
  });
  const title = <ScreenTitle title="Edit exercise" />;
  if (!catalog.ready) return title;
  const existing = catalog.customById.get(id);
  const builtIn = existing ? null : resolveExercise(id, catalog.customById);
  if (!existing && !hasDoneAs(builtIn?.kind))
    return (
      <>
        {title}
        <MessagePage
          title={builtIn ? "Nothing to edit" : "Exercise not found"}
          text={
            builtIn
              ? "This exercise has no settings."
              : "It isn't on this phone."
          }
          button="Back"
          onPress={() =>
            router.canGoBack() ? router.back() : router.replace("/exercises")
          }
        />
      </>
    );
  if (doneAs.data === undefined)
    return (
      <>
        {title}
        {doneAs.failure && <FailedRead {...doneAs.failure} />}
      </>
    );
  return (
    <>
      {title}
      {existing ? (
        <Form
          existing={existing}
          doneAs={doneAs.data}
          all={catalog.custom}
          workoutId={undefined}
          initialName=""
        />
      ) : (
        builtIn && <BuiltInForm exercise={builtIn} doneAs={doneAs.data} />
      )}
    </>
  );
}

/** What you can change on a built-in exercise. */
function BuiltInForm({
  exercise,
  doneAs,
}: {
  exercise: ExerciseItem;
  doneAs: DoneAs;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  const [picked, setPicked] = useState<DoneAs | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const save = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    writeLocal(app, async (tx) =>
      picked
        ? (await workoutEdits(app).doneAs(tx, exercise.id, picked)).keptCount
        : false,
    ).then(
      (keptCount) => {
        setBusy(false);
        Haptic.confirm();
        router.back();
        if (keptCount) sayKeptCount(exercise.name);
      },
      (e: unknown) => {
        inFlight.current = false;
        setBusy(false);
        notifyFailure("Couldn't save", e, NOTHING_CHANGED);
      },
    );
  };
  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.screen}>
        <Text role="heading">{exercise.name}</Text>
        <DoneAsPicker
          value={picked ?? doneAs}
          kind={exercise.kind}
          onChange={setPicked}
        />
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: 16 + bottom }]}>
        <Button
          haptic="none"
          label="Save changes"
          kind="primary"
          busy={busy}
          onPress={save}
        />
      </View>
    </View>
  );
}

/** The running workout has sets logged with the old count, which holds for the whole exercise. */
const sayKeptCount = (name: string) =>
  notify(
    "This workout keeps its count",
    `${name} already has logged sets, so its volume counts as before in this workout. You can correct it in History when you're done.`,
  );

function Form({
  existing,
  doneAs,
  all,
  workoutId,
  initialName,
}: {
  existing: StoredCustomExercise | undefined;
  /** How you do it when the form opens. */
  doneAs: DoneAs;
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
  // Null until you pick one, so saving a new name doesn't set it.
  const [picked, setPicked] = useState<DoneAs | null>(null);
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
      doneAs: picked,
      name: check.name,
      addTo: andAdd ? workoutId : undefined,
    }).then(
      ({ added, keptCount }) => {
        setBusy(null);
        if (added || !andAdd) Haptic.confirm();
        if (!andAdd) {
          router.back();
          if (keptCount) sayKeptCount(check.name);
          return;
        }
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

        {hasDoneAs(existing?.kind ?? draft.kind) && (
          <DoneAsPicker
            value={picked ?? doneAs}
            kind={existing?.kind ?? draft.kind}
            onChange={setPicked}
          />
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
 * `added` is false when the add was skipped because the workout had finished.
 */
async function saveDraft(
  app: AppStore,
  args: {
    /** Set when editing: the exercise and the draft the form opened with. */
    edit: { id: Uuid; baseline: CustomExerciseDraft } | undefined;
    draft: CustomExerciseDraft;
    /** Null when you didn't pick one. */
    doneAs: DoneAs | null;
    name: string;
    addTo: Uuid | undefined;
  },
): Promise<{ added: boolean; keptCount: boolean }> {
  const { edit, draft, doneAs, name, addTo } = args;
  return writeLocal(app, async (tx) => {
    if (edit) {
      await updateCustomExercise(app, tx, edit.id, edit.baseline, draft, name);
      const { keptCount } = doneAs
        ? await workoutEdits(app).doneAs(tx, edit.id, doneAs)
        : { keptCount: false };
      return { added: true, keptCount };
    }
    const id = app.newId();
    await createCustomExercise(app, tx, id, draft, name, doneAs);
    // A finished workout keeps the new exercise; it just isn't added.
    const added =
      !addTo ||
      (await app.actions.addExercise(tx, addTo, id, {
        entryId: app.newId(),
        setId: revealSet(app.newId()),
      }));
    return { added, keptCount: false };
  });
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1, backgroundColor: c.background },
  screen: { padding: 16, gap: 24, paddingBottom: 40 },
  group: { gap: 8 },
  error: { color: c.error },
  bar: { gap: 8, paddingHorizontal: 16, paddingTop: 8 },
}));
