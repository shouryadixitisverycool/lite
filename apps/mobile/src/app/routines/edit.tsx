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
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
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
  changedFields,
  checkDraft,
  type DraftExercise,
  type DraftProblem,
  draftFromRoutine,
  EMPTY_DRAFT,
  move,
  newExercise,
  type RoutineDraft,
  SET_TYPES,
  type SetColumn,
  sameDraft,
  setTypeName,
  validationMessage,
} from "@/routines/logic";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { Pressable } from "@/ui/pressable";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles, useColors } from "@/ui/theme";

type Loaded =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error"; message: string }
  | { status: "ready"; initial: RoutineDraft };

const FOLDER_GONE =
  "That folder was deleted on another device. Pick another, or save without one.";
const NO_MESSAGES: readonly string[] = [];
const NO_PROBLEMS: readonly DraftProblem[] = [];
const NO_BAD_SETS: ReadonlyMap<string, ReadonlySet<SetColumn>> = new Map();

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
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const { bottom } = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id?: string; folderId?: string }>();
  const routineId = params.id;
  const catalog = useExerciseCatalog();
  // KeyboardAvoidingView only knows its place under the header, so it would come up short by that much.
  const headerHeight = useHeaderHeight();
  const { data: list, refresh: refreshList } = useRoutineList();
  const actions = useRoutineActions(refreshList);
  // The unit the draft's numbers were typed in. A sync can change the
  // profile's unit mid-edit; converting with the new one would rewrite them.
  const [unit] = useState(app.weightUnit);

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
  // `seq` remounts the sheet's form each time it opens, so a cancelled name doesn't come back.
  const [sheet, setSheet] = useState<(EditorSheet & { seq: number }) | null>(
    null,
  );
  const lastSheet = useRef<(EditorSheet & { seq: number }) | null>(null);
  const sheetSeq = useRef(0);
  const openSheet = useCallback((s: EditorSheet) => {
    sheetSeq.current += 1;
    setSheet({ ...s, seq: sheetSeq.current });
  }, []);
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

  useEffect(() => {
    if (!routineId) return;
    let live = true;
    app.store
      .read((db) => readRoutine(db, { ownerId: app.ownerId, routineId }))
      .then(
        (r) => {
          if (!live) return;
          if (!r) return setLoaded({ status: "missing" });
          const initial = draftFromRoutine(r, unit);
          setLoaded({ status: "ready", initial });
          setDraft(initial);
        },
        (e: unknown) => {
          if (live) setLoaded({ status: "error", message: String(e) });
        },
      );
    return () => {
      live = false;
    };
  }, [app.store, app.ownerId, routineId, unit]);

  const items = useMemo(
    () => new Map(catalog.items.map((e) => [e.id, e])),
    [catalog.items],
  );
  const exerciseName = useCallback(
    (id: Uuid) => items.get(id)?.name ?? resolveExerciseName(id) ?? "Exercise",
    [items],
  );

  const dirty = loaded.status === "ready" && !sameDraft(loaded.initial, draft);
  const disablePrevention = usePreventRemove(
    picking || (dirty && !leaving),
    ({ repeat }) => {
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
              setLeaving(true);
              repeat();
            },
          },
        ],
      );
    },
  );
  // The guard goes off in the same update that leaves. On its own it changes
  // the native header, and Android crashes if that lands on a closing screen.
  const leave = () => {
    setLeaving(true);
    disablePrevention();
    // Opened straight from a link or a web reload, there's nothing to go back to.
    if (navigation.canGoBack()) navigation.goBack();
    else router.replace("/routines");
  };

  const change = useCallback((fn: (d: RoutineDraft) => RoutineDraft) => {
    setDraft(fn);
    setProblems((p) => (p.length === 0 ? p : NO_PROBLEMS));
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
      openSheet({ kind: "setType", exerciseKey, setKey }),
    [openSheet],
  );

  // Per exercise, so a block only re-renders when its own problems change.
  const problemsByExercise = useMemo(() => {
    const map = new Map<
      string,
      {
        messages: string[];
        badSets: Map<string, Set<SetColumn>>;
        badNotes: boolean;
        badRest: boolean;
      }
    >();
    for (const p of problems) {
      const key =
        p.field.kind === "exercise"
          ? p.field.key
          : p.field.kind === "set"
            ? p.field.exerciseKey
            : null;
      if (key === null) continue;
      let entry = map.get(key);
      if (!entry) {
        entry = {
          messages: [],
          badSets: new Map(),
          badNotes: false,
          badRest: false,
        };
        map.set(key, entry);
      }
      if (!entry.messages.includes(p.message)) entry.messages.push(p.message);
      if (p.field.kind === "set") {
        const cols = entry.badSets.get(p.field.setKey) ?? new Set();
        cols.add(p.field.column);
        entry.badSets.set(p.field.setKey, cols);
      } else if (p.field.kind === "exercise" && p.field.part === "notes")
        entry.badNotes = true;
      else if (p.field.kind === "exercise" && p.field.part === "rest")
        entry.badRest = true;
    }
    return map;
  }, [problems]);

  const save = async () => {
    if (savingRef.current || loaded.status !== "ready") return;
    const check = checkDraft(draft, unit);
    if (!check.ok) {
      Haptic.reject();
      setProblems(check.problems);
      // The marked field may be far down the screen; screen readers hear the first problem.
      const first = check.problems[0];
      if (first) AccessibilityInfo.announceForAccessibility(first.message);
      return;
    }
    const changed = changedFields(loaded.initial, draft);
    if (routineId && !Object.values(changed).some(Boolean)) {
      // Nothing to write; just leave.
      savingRef.current = true;
      leave();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    newId.current ??= app.newId();
    const createId = newId.current;
    // Once the screen is on its way out, keep the guard up: a second tap in
    // that moment would create the routine again under the same id.
    let leavingNow = false;
    try {
      await writeLocal(app, (tx) =>
        routineId
          ? updateRoutine(tx, app.writer, app.db, {
              ownerId: app.ownerId,
              routineId,
              // Only what changed here, so edits synced from another device
              // to the other fields survive.
              ...(changed.name && { name: draft.name }),
              ...(changed.folderId && { folderId: draft.folderId }),
              ...(changed.notes && { notes: check.notes }),
              ...(changed.exercises && { exercises: check.exercises }),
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
      leavingNow = true;
      if (!mounted.current) return;
      Haptic.confirm();
      leave();
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof RoutineValidationError) {
        const problem = validationMessage(e.reason);
        setProblems([problem]);
        AccessibilityInfo.announceForAccessibility(problem.message);
      } else if (e instanceof RoutineFolderNotFoundError) {
        setDraft((d) => ({ ...d, folderId: null }));
        void refreshList();
        setProblems([
          {
            field: { kind: "folder" },
            message: FOLDER_GONE,
          },
        ]);
        AccessibilityInfo.announceForAccessibility(FOLDER_GONE);
      } else if (e instanceof RoutineNotFoundError) {
        Alert.alert(
          "Routine not found",
          "It was deleted on another device, so these changes can't be saved.",
        );
        leavingNow = true;
        leave();
      } else Alert.alert("Couldn't save the routine", String(e));
    } finally {
      if (!leavingNow) {
        savingRef.current = false;
        if (mounted.current) setSaving(false);
      }
    }
  };

  const title = routineId ? "Edit routine" : "New routine";
  if (loaded.status === "loading")
    return (
      <View style={styles.missing}>
        <Stack.Screen options={{ title }} />
        <ActivityIndicator
          color={c.primary}
          style={styles.loading}
          accessibilityLabel="Loading the routine"
        />
      </View>
    );
  if (loaded.status === "missing" || loaded.status === "error")
    return (
      <View style={styles.missing}>
        <Stack.Screen options={{ title }} />
        <Text style={styles.missingTitle}>
          {loaded.status === "missing"
            ? "Routine not found"
            : "Couldn't load the routine"}
        </Text>
        <Text style={styles.muted}>
          {loaded.status === "missing"
            ? "It was deleted, maybe on another device."
            : loaded.message}
        </Text>
        <Button
          haptic="none"
          label="Back to routines"
          onPress={() =>
            router.canGoBack() ? router.back() : router.replace("/routines")
          }
        />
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
    <KeyboardAvoidingView
      style={styles.flex}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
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
            haptic="tap"
            accessibilityLabel="Create folder"
            onPress={() => {
              setFolderError(null);
              openSheet({ kind: "newFolder" });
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
          const mine = problemsByExercise.get(e.key);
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
              messages={mine?.messages ?? NO_MESSAGES}
              badSets={mine?.badSets ?? NO_BAD_SETS}
              badNotes={mine?.badNotes ?? false}
              badRest={mine?.badRest ?? false}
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
          haptic="none"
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
            haptic="none"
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
            key={shownSheet.seq}
            title="New folder"
            initial=""
            confirmLabel="Create"
            busy={actions.busy !== null}
            error={folderError}
            onSubmit={async (name) => {
              setFolderError(null);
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
  loading: { marginTop: 48 },
  missingTitle: { fontSize: 20, fontWeight: "700" },
  headerAction: { color: c.primary, fontSize: 17, fontWeight: "600" },
  busy: { opacity: 0.5 },
}));
