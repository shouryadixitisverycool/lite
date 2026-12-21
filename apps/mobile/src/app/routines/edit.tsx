import {
  createRoutine,
  MAX_ROUTINE_EXERCISES,
  MAX_TITLE_LENGTH,
  RoutineFolderNotFoundError,
  RoutineNotFoundError,
  RoutineValidationError,
  readRoutine,
  resolveExerciseName,
  type Uuid,
  updateRoutine,
} from "@lite/core";
import {
  Stack,
  useLocalSearchParams,
  useNavigation,
  usePreventRemove,
  useRouter,
} from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { exerciseSubtitle } from "@/exercises/logic";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useRoutineActions } from "@/routines/actions";
import {
  FieldError,
  NameForm,
  NotesField,
  SectionLabel,
  Sheet,
  SheetActions,
} from "@/routines/components";
import { useRoutineList } from "@/routines/data";
import { ExerciseBlock } from "@/routines/editor";
import { RoutineExercisePicker } from "@/routines/exercise-picker";
import {
  checkDraft,
  type DraftExercise,
  type DraftProblem,
  draftFromRoutine,
  EMPTY_DRAFT,
  move,
  newExercise,
  type RoutineDraft,
  SET_TYPES,
  sameDraft,
  setTypeName,
  validationMessage,
} from "@/routines/logic";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";

type Loaded =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "ready"; initial: RoutineDraft };

type EditorSheet =
  | { kind: "setType"; exerciseKey: string; setKey: string }
  | { kind: "newFolder" };

/**
 * Creates a routine (`/routines/edit`) or edits one (`?id=`). Holds a draft
 * until Save, so leaving with changes asks first. `?folderId=` starts a new
 * routine in that folder.
 */
export default function RoutineEditorScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const { bottom } = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id?: string; folderId?: string }>();
  const routineId = params.id;
  const catalog = useExerciseCatalog();
  const { data: list, refresh: refreshList } = useRoutineList();
  const actions = useRoutineActions(refreshList);
  const unit = app.weightUnit;

  const [loaded, setLoaded] = useState<Loaded>(
    routineId
      ? { status: "loading" }
      : {
          status: "ready",
          initial: { ...EMPTY_DRAFT, folderId: params.folderId ?? null },
        },
  );
  const [draft, setDraft] = useState<RoutineDraft>(
    loaded.status === "ready" ? loaded.initial : EMPTY_DRAFT,
  );
  const [problems, setProblems] = useState<readonly DraftProblem[]>([]);
  const [picking, setPicking] = useState(false);
  const [sheet, setSheet] = useState<EditorSheet | null>(null);
  const lastSheet = useRef<EditorSheet | null>(null);
  if (sheet) lastSheet.current = sheet;
  const [folderError, setFolderError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const savingRef = useRef(false);
  const mounted = useRef(true);
  // One id per new routine, so a retry after a refused save reuses it.
  const newId = useRef<Uuid | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Loads once per routine: a unit change mid-edit keeps the typed numbers.
  // biome-ignore lint/correctness/useExhaustiveDependencies: app.weightUnit is read once on purpose
  useEffect(() => {
    if (!routineId) return;
    let live = true;
    app.store
      .read((db) => readRoutine(db, { ownerId: app.ownerId, routineId }))
      .then(
        (r) => {
          if (!live) return;
          if (!r) return setLoaded({ status: "missing" });
          const initial = draftFromRoutine(r, app.weightUnit);
          setLoaded({ status: "ready", initial });
          setDraft(initial);
        },
        (e: unknown) => {
          if (live) Alert.alert("Couldn't load the routine", String(e));
        },
      );
    return () => {
      live = false;
    };
  }, [app.store, app.ownerId, routineId]);

  const items = useMemo(
    () => new Map(catalog.items.map((e) => [e.id, e])),
    [catalog.items],
  );
  const exerciseName = useCallback(
    (id: Uuid) => items.get(id)?.name ?? resolveExerciseName(id) ?? "Exercise",
    [items],
  );

  const dirty = loaded.status === "ready" && !sameDraft(loaded.initial, draft);
  // The navigation that was held back by the discard prompt. Replayed once
  // `leaving` has turned the guard off, since dispatching it while the guard
  // is still on just asks again.
  const heldAction = useRef<Parameters<typeof navigation.dispatch>[0] | null>(
    null,
  );
  usePreventRemove(picking || (dirty && !leaving), ({ data }) => {
    if (picking) return setPicking(false);
    Alert.alert(
      routineId ? "Discard your changes?" : "Discard this routine?",
      "What you've changed here won't be saved.",
      [
        { text: "Keep editing", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: () => {
            heldAction.current = data.action;
            setLeaving(true);
          },
        },
      ],
    );
  });
  useEffect(() => {
    if (!leaving) return;
    const action = heldAction.current;
    heldAction.current = null;
    if (action) navigation.dispatch(action);
    else router.back();
  }, [leaving, navigation, router]);

  const change = useCallback((fn: (d: RoutineDraft) => RoutineDraft) => {
    setDraft(fn);
    setProblems([]);
  }, []);
  const changeExercise = useCallback(
    (next: DraftExercise) =>
      change((d) => ({
        ...d,
        exercises: d.exercises.map((e) => (e.key === next.key ? next : e)),
      })),
    [change],
  );
  const moveExercise = useCallback(
    (key: string, by: -1 | 1) =>
      change((d) => ({
        ...d,
        exercises: move(
          d.exercises,
          d.exercises.findIndex((e) => e.key === key),
          by,
        ),
      })),
    [change],
  );
  const removeExercise = useCallback(
    (key: string) =>
      change((d) => ({
        ...d,
        exercises: d.exercises.filter((e) => e.key !== key),
      })),
    [change],
  );
  const openSetType = useCallback(
    (exerciseKey: string, setKey: string) =>
      setSheet({ kind: "setType", exerciseKey, setKey }),
    [],
  );

  const save = async () => {
    if (savingRef.current || loaded.status !== "ready") return;
    const check = checkDraft(draft, unit);
    if (!check.ok) {
      setProblems(check.problems);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    newId.current ??= app.newId();
    const createId = newId.current;
    try {
      await writeLocal(app, (tx) =>
        routineId
          ? updateRoutine(tx, app.writer, app.db, {
              ownerId: app.ownerId,
              routineId,
              name: draft.name,
              folderId: draft.folderId,
              notes: check.notes,
              exercises: check.exercises,
            })
          : createRoutine(tx, app.writer, app.db, {
              ownerId: app.ownerId,
              routineId: createId,
              name: draft.name,
              folderId: draft.folderId,
              notes: check.notes,
              exercises: check.exercises,
            }),
      );
      if (!mounted.current) return;
      Haptic.confirm();
      setLeaving(true);
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof RoutineValidationError)
        setProblems([validationMessage(e.reason)]);
      else if (e instanceof RoutineFolderNotFoundError) {
        setDraft((d) => ({ ...d, folderId: null }));
        void refreshList();
        setProblems([
          {
            field: { kind: "folder" },
            message:
              "That folder was deleted on another device. Pick another, or save without one.",
          },
        ]);
      } else if (e instanceof RoutineNotFoundError) {
        Alert.alert(
          "Routine not found",
          "It was deleted on another device, so these changes can't be saved.",
        );
        setLeaving(true);
      } else Alert.alert("Couldn't save the routine", String(e));
    } finally {
      savingRef.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  const title = routineId ? "Edit routine" : "New routine";
  if (loaded.status === "loading") return <Stack.Screen options={{ title }} />;
  if (loaded.status === "missing")
    return (
      <View style={styles.missing}>
        <Stack.Screen options={{ title }} />
        <Text style={styles.missingTitle}>Routine not found</Text>
        <Text style={styles.muted}>
          It was deleted, maybe on another device.
        </Text>
        <Button label="Back to routines" onPress={() => router.back()} />
      </View>
    );

  if (picking)
    return (
      <>
        <Stack.Screen
          options={{ title: "Add exercises", headerRight: () => null }}
        />
        <RoutineExercisePicker
          catalog={catalog}
          remaining={MAX_ROUTINE_EXERCISES - draft.exercises.length}
          onCancel={() => setPicking(false)}
          onAdd={(ids) => {
            change((d) => ({
              ...d,
              exercises: [...d.exercises, ...ids.map(newExercise)],
            }));
            setPicking(false);
            Haptic.confirm();
          }}
        />
      </>
    );

  const problemsFor = (kind: DraftProblem["field"]["kind"]) =>
    problems.filter((p) => p.field.kind === kind).map((p) => p.message);
  const nameProblems = problemsFor("name");
  const folders = list?.folders ?? [];
  const shownSheet = sheet ?? lastSheet.current;

  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <Stack.Screen
        options={{
          title,
          headerRight: () => (
            <HeaderSave busy={saving} onPress={() => void save()} />
          ),
        }}
      />
      <ScrollView
        contentContainerStyle={[styles.screen, { paddingBottom: 32 + bottom }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <TextField
          value={draft.name}
          onChangeText={(name) => change((d) => ({ ...d, name }))}
          onClear={() => change((d) => ({ ...d, name: "" }))}
          placeholder="Routine name, like Push day"
          accessibilityLabel="Routine name"
          maxLength={MAX_TITLE_LENGTH}
          autoFocus={!routineId}
          returnKeyType="done"
        />
        {nameProblems.map((m) => (
          <FieldError key={m} message={m} />
        ))}

        <SectionLabel title="Folder" />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}
          keyboardShouldPersistTaps="handled"
        >
          <Chip
            label="No folder"
            selected={draft.folderId === null}
            onPress={() => change((d) => ({ ...d, folderId: null }))}
          />
          {folders.map((f) => (
            <Chip
              key={f.id}
              label={f.name}
              accessibilityLabel={`Folder ${f.name}`}
              selected={draft.folderId === f.id}
              onPress={() => change((d) => ({ ...d, folderId: f.id }))}
            />
          ))}
          <Chip
            label="+ New folder"
            accessibilityLabel="Create folder"
            onPress={() => {
              setFolderError(null);
              setSheet({ kind: "newFolder" });
            }}
          />
        </ScrollView>
        {problemsFor("folder").map((m) => (
          <FieldError key={m} message={m} />
        ))}

        <SectionLabel title="Notes" />
        <NotesField
          value={draft.notes}
          onChangeText={(notes) => change((d) => ({ ...d, notes }))}
          placeholder="Optional. Warm-up, tempo, what this day is for"
          accessibilityLabel="Routine notes"
          invalid={problemsFor("notes").length > 0}
        />
        {problemsFor("notes").map((m) => (
          <FieldError key={m} message={m} />
        ))}

        <SectionLabel
          title={
            draft.exercises.length > 0
              ? `Exercises · ${draft.exercises.length}`
              : "Exercises"
          }
        />
        {draft.exercises.map((e, i) => {
          const item = items.get(e.exerciseId);
          const mine = problems.filter(
            (p) =>
              (p.field.kind === "exercise" && p.field.key === e.key) ||
              (p.field.kind === "set" && p.field.exerciseKey === e.key),
          );
          return (
            <ExerciseBlock
              key={e.key}
              exercise={e}
              name={exerciseName(e.exerciseId)}
              subtitle={item ? exerciseSubtitle(item) : ""}
              kind={item?.kind ?? "weightReps"}
              index={i}
              count={draft.exercises.length}
              unit={unit}
              messages={[...new Set(mine.map((p) => p.message))]}
              badSets={
                new Set(
                  mine.flatMap((p) =>
                    p.field.kind === "set" ? [p.field.setKey] : [],
                  ),
                )
              }
              onChange={changeExercise}
              onMove={moveExercise}
              onRemove={removeExercise}
              onSetType={openSetType}
            />
          );
        })}
        {draft.exercises.length === 0 && (
          <Text style={styles.muted}>
            Add the exercises you do in this session. Each starts with three
            sets you can change.
          </Text>
        )}
        {problemsFor("exercises").map((m) => (
          <FieldError key={m} message={m} />
        ))}
        <Button
          label="Add exercises"
          kind={draft.exercises.length === 0 ? "primary" : "secondary"}
          disabled={draft.exercises.length >= MAX_ROUTINE_EXERCISES}
          onPress={() => setPicking(true)}
        />
        <View style={styles.saveRow}>
          {problems.length > 0 && (
            <FieldError message="Fix the marked fields to save." />
          )}
          <Button
            label={routineId ? "Save routine" : "Create routine"}
            kind={draft.exercises.length > 0 ? "primary" : "secondary"}
            busy={saving}
            onPress={() => void save()}
          />
        </View>
      </ScrollView>
      <Sheet visible={sheet !== null} onClose={() => setSheet(null)}>
        {shownSheet?.kind === "setType" && (
          <SetTypeActions
            sheet={shownSheet}
            draft={draft}
            exerciseName={exerciseName}
            onPick={(type) => {
              const { exerciseKey, setKey } = shownSheet;
              setSheet(null);
              change((d) => ({
                ...d,
                exercises: d.exercises.map((e) =>
                  e.key !== exerciseKey
                    ? e
                    : {
                        ...e,
                        sets: e.sets.map((s) =>
                          s.key === setKey ? { ...s, type } : s,
                        ),
                      },
                ),
              }));
            }}
            onRemove={() => {
              const { exerciseKey, setKey } = shownSheet;
              setSheet(null);
              change((d) => ({
                ...d,
                exercises: d.exercises.map((e) =>
                  e.key !== exerciseKey
                    ? e
                    : { ...e, sets: e.sets.filter((s) => s.key !== setKey) },
                ),
              }));
            }}
            onClose={() => setSheet(null)}
          />
        )}
        {shownSheet?.kind === "newFolder" && (
          <NameForm
            title="New folder"
            initial=""
            confirmLabel="Create"
            busy={actions.busy !== null}
            error={folderError}
            onSubmit={async (name) => {
              const r = await actions.createFolder(name);
              if (!mounted.current) return;
              if (r.ok) {
                setSheet(null);
                change((d) => ({ ...d, folderId: r.folderId }));
              } else if (r.message !== null) setFolderError(r.message);
            }}
            onClose={() => setSheet(null)}
          />
        )}
      </Sheet>
    </KeyboardAvoidingView>
  );
}

function SetTypeActions({
  sheet,
  draft,
  exerciseName,
  onPick,
  onRemove,
  onClose,
}: {
  sheet: { exerciseKey: string; setKey: string };
  draft: RoutineDraft;
  exerciseName: (id: Uuid) => string;
  onPick: (type: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const exercise = draft.exercises.find((e) => e.key === sheet.exerciseKey);
  const index = exercise?.sets.findIndex((s) => s.key === sheet.setKey) ?? -1;
  const set = exercise?.sets[index];
  if (!exercise || !set) return null;
  return (
    <SheetActions
      title={`${exerciseName(exercise.exerciseId)} · set ${index + 1}`}
      onClose={onClose}
      actions={[
        ...SET_TYPES.map((t) => ({
          label: setTypeName(t),
          selected: set.type === t,
          onPress: () => onPick(t),
        })),
        { label: "Remove set", destructive: true, onPress: onRemove },
      ]}
    />
  );
}

function HeaderSave({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="Save"
      accessibilityState={{ disabled: busy, busy }}
    >
      <Text style={[styles.headerAction, busy && styles.busy]}>Save</Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  screen: { padding: 16, gap: 10 },
  chips: { gap: 8, paddingRight: 8 },
  muted: { fontSize: 14, lineHeight: 20, color: c.muted },
  saveRow: { marginTop: 12, gap: 8 },
  missing: { flex: 1, padding: 24, gap: 12 },
  missingTitle: { fontSize: 20, fontWeight: "700" },
  headerAction: { color: c.primary, fontSize: 17, fontWeight: "600" },
  busy: { opacity: 0.5 },
}));
