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
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { MuscleNames } from "@/crew/finder";
import { Gone } from "@/crew/gone";
import { heatForExercise } from "@/crew/heat";
import { Place } from "@/crew/place";
import { TurnHint } from "@/crew/turn-hint";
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
import { notify } from "@/settings/confirm";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { BodyTouch, Follow, stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Act, Bar, Field, Key, T, Token } from "@/ui/kit";

const CAMERA: CameraSpec = {
  at: [0, 0.88, 0],
  height: 2.12,
  width: 1.2,
  pitch: 0.08,
};

/** Making an exercise: touch the muscles it works. Once for "this is what it's for", twice for "this helps". */
export default function EditExerciseScreen() {
  const { id, workoutId, name } = useLocalSearchParams<{
    id?: string;
    workoutId?: string;
    name?: string;
  }>();
  const router = useRouter();
  const catalog = useExerciseCatalog();
  if (!catalog.ready) return null;
  const existing = id ? catalog.customById.get(id) : undefined;
  if (id && !existing)
    return <Gone title="Unknown lift" onBack={() => router.back()} />;
  return (
    <Form
      existing={existing}
      all={catalog.custom}
      workoutId={workoutId}
      initialName={name ?? ""}
    />
  );
}

/** None, then main, then helping, then none again. */
function cycle(d: CustomExerciseDraft, m: string): CustomExerciseDraft {
  if (d.primaryMuscles.includes(m)) return toggleMuscle(d, m, "secondary");
  if (d.secondaryMuscles.includes(m)) return toggleMuscle(d, m, "secondary");
  return toggleMuscle(d, m, "primary");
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
  const app = useAppStore();
  const router = useRouter();
  const { me } = useCrew();
  const [baseline] = useState<CustomExerciseDraft>(() =>
    existing ? draftFrom(existing) : emptyDraft(initialName),
  );
  const [draft, setDraft] = useState(baseline);
  const [error, setError] = useState<ReturnType<typeof checkDraft> | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState(false);
  const [turned, setTurned] = useState(false);
  const inFlight = useRef(false);

  const heat = useMemo(() => heatForExercise(draft), [draft]);
  const figures = useMemo<FigureSpec[]>(
    () => [{ id: me.id, person: me, at: [0, 0], heat, map: true }],
    [heat, me],
  );
  const paint = (m: string) => {
    Haptic.touch();
    stage.pump(me.id, [(MUSCLES as readonly string[]).indexOf(m)], 0.7);
    setDraft((d) => cycle(d, m));
  };
  const finish = (work: Promise<unknown>, after: (v: unknown) => void) =>
    void work.then(after, (e: unknown) => {
      inFlight.current = false;
      setBusy(false);
      notify("Couldn't save", String(e));
    });
  const save = () => {
    const check = checkDraft(draft, all, existing?.id);
    setError(check.ok ? null : check);
    if (!check.ok) return Haptic.refuse();
    // Set synchronously, so a second tap before the re-render can't save twice.
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const addTo = existing ? undefined : workoutId;
    finish(
      saveDraft(app, {
        edit: existing ? { id: existing.id, baseline } : undefined,
        draft,
        name: check.name,
        addTo,
      }),
      (added) => {
        Haptic.confirm();
        if (!addTo) return router.back();
        if (!added) alertWorkoutFinished(check.name);
        router.dismissTo((added ? "/workout" : "/") as Href);
      },
    );
  };
  const bringBack = (match: StoredCustomExercise) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    finish(
      writeLocal(app, (tx) =>
        setCustomExerciseArchived(app.writer, tx, match.id, false),
      ),
      () => router.back(),
    );
  };
  const archived = error && !error.ok ? error.archivedMatch : undefined;
  return (
    <Place
      person={me}
      figures={figures}
      camera={CAMERA}
      open={0.48}
      touch={
        <BodyTouch
          id={me.id}
          style={styles.fill}
          label={`Muscles. Main: ${draft.primaryMuscles.map(muscleLabel).join(", ") || "none"}. Helping: ${draft.secondaryMuscles.map(muscleLabel).join(", ") || "none"}`}
          onMuscle={(m) => MUSCLES[m] && paint(MUSCLES[m])}
          onSide={() => setTurned(true)}
        />
      }
      over={
        !turned ? (
          <Follow id={me.id} point="feet" dy={-10} width={60}>
            <TurnHint />
          </Follow>
        ) : null
      }
      top={
        <Key
          icon="person"
          label="Pick muscles by name"
          onPress={() => setNames(true)}
        />
      }
      dock={
        <View style={styles.fill}>
          <Bar
            icon="check"
            label={workoutId && !existing ? "Save and add" : "Save"}
            busy={busy}
            onPress={save}
          />
        </View>
      }
    >
      <Field
        label="Name"
        value={draft.name}
        onChangeText={(name) => {
          setDraft((d) => ({ ...d, name }));
          setError(null);
        }}
        autoCapitalize="words"
        maxLength={100}
        returnKeyType="done"
        error={error && !error.ok ? error.error : null}
      />
      {archived && (
        <Act
          icon="archive"
          label={`Bring back ${archived.name}`}
          disabled={busy}
          onPress={() => bringBack(archived)}
        />
      )}
      <View style={styles.wrap}>
        {EQUIPMENT.map((e) => (
          <Token
            key={e}
            role="checkbox"
            label={equipmentLabel(e)}
            selected={draft.equipment === e}
            onPress={() =>
              setDraft((d) => ({
                ...d,
                equipment: d.equipment === e ? null : e,
              }))
            }
          />
        ))}
      </View>
      {/* What the numbers mean can't change once sets exist, so this shows only while creating. */}
      {!existing && (
        <>
          <View
            style={styles.wrap}
            accessibilityRole="radiogroup"
            accessibilityLabel="What you log. Can't change later"
          >
            {EXERCISE_KINDS.map((k) => (
              <Token
                key={k}
                role="radio"
                label={exerciseKindLabel(k)}
                selected={draft.kind === k}
                onPress={() => setDraft((d) => ({ ...d, kind: k }))}
              />
            ))}
          </View>
          <T as="small" tone="soft">
            What you log can't change later.
          </T>
        </>
      )}
      <MuscleNames
        visible={names}
        onClose={() => setNames(false)}
        chosen={draft.primaryMuscles}
        helping={draft.secondaryMuscles}
        onPick={paint}
      />
    </Place>
  );
}

/** Creates or updates, and adds to a workout in the same transaction. False when that workout was already finished. */
async function saveDraft(
  app: AppStore,
  args: {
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
    return app.actions.addExercise(tx, addTo, id, {
      entryId: app.newId(),
      setId: app.newId(),
    });
  });
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
