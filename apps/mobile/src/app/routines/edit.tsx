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
  useLocalSearchParams,
  useNavigation,
  usePreventRemove,
  useRouter,
} from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, TextInput, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useRoutineActions } from "@/routines/actions";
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
  type SetColumn,
  sameDraft,
  validationMessage,
} from "@/routines/logic";
import { Field } from "@/space/field";
import { Key } from "@/space/key";
import { muscleGroup } from "@/space/muscles";
import { NameSheet } from "@/space/name-sheet";
import { Blank, Fault, Page, Unread } from "@/space/page";
import { Alert } from "@/ui/alert";
import { Haptic } from "@/ui/haptic";
import { themedStyles, type, useColors } from "@/ui/theme";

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
  const params = useLocalSearchParams<{ id?: string; folderId?: string }>();
  const routineId = params.id;
  const catalog = useExerciseCatalog();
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
  // Goes up with each "Try again".
  const [attempt, setAttempt] = useState(0);
  const [problems, setProblems] = useState<readonly DraftProblem[]>([]);
  const [picking, setPicking] = useState(false);
  const [naming, setNaming] = useState(false);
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt reads again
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
  }, [app.store, app.ownerId, routineId, unit, attempt]);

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
    Alert.alert(routineId ? "Discard changes?" : "Discard this routine?", "", [
      { text: "Keep", style: "cancel" },
      {
        text: "Discard",
        style: "destructive",
        onPress: () => {
          heldAction.current = data.action;
          setLeaving(true);
        },
      },
    ]);
  });
  useEffect(() => {
    if (!leaving) return;
    const action = heldAction.current;
    heldAction.current = null;
    if (action) navigation.dispatch(action);
    // Opened straight from a link or a web reload, there's nothing to go back to.
    else if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [leaving, navigation, router]);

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
      setProblems(check.problems);
      Haptic.wall();
      // The marked field may be far down the screen; screen readers hear the first problem.
      const first = check.problems[0];
      if (first) AccessibilityInfo.announceForAccessibility(first.message);
      return;
    }
    const changed = changedFields(loaded.initial, draft);
    if (routineId && !Object.values(changed).some(Boolean)) {
      // Nothing to write; just leave.
      savingRef.current = true;
      setLeaving(true);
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
      Haptic.land();
      setLeaving(true);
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
        setLeaving(true);
      } else Alert.alert("Couldn't save the routine", String(e));
    } finally {
      if (!leavingNow) {
        savingRef.current = false;
        if (mounted.current) setSaving(false);
      }
    }
  };

  if (loaded.status === "loading")
    return (
      <Page>
        <Blank busy text="Loading the routine" />
      </Page>
    );
  if (loaded.status === "missing")
    return (
      <Page>
        <Blank glyph="trash" text="This routine was deleted" />
      </Page>
    );
  if (loaded.status === "error")
    return (
      <Page>
        <Unread
          failure={{
            title: "Couldn't load the routine",
            detail: loaded.message,
          }}
          onRetry={() => {
            setLoaded({ status: "loading" });
            setAttempt((n) => n + 1);
          }}
        />
      </Page>
    );

  if (picking)
    return (
      <RoutineExercisePicker
        catalog={catalog}
        remaining={MAX_ROUTINE_EXERCISES - draft.exercises.length}
        onAdd={(ids) => {
          change((d) => ({
            ...d,
            exercises: [...d.exercises, ...ids.map(newExercise)],
          }));
          setPicking(false);
          Haptic.land();
        }}
      />
    );

  const problemsFor = (kind: DraftProblem["field"]["kind"]) =>
    problems.filter((p) => p.field.kind === kind).map((p) => p.message);
  const nameProblems = problemsFor("name");
  const folders = list?.folders ?? [];
  const roomLeft = draft.exercises.length < MAX_ROUTINE_EXERCISES;

  return (
    <Page
      footer={
        <>
          {draft.exercises.length > 0 && (
            <Key
              glyph="plus"
              disabled={!roomLeft}
              onPress={() => setPicking(true)}
              a11y="Add exercises"
            />
          )}
          <Key
            glyph="check"
            tone="ink"
            size={64}
            style={{ width: 112 }}
            busy={saving}
            onPress={() => void save()}
            a11y="Save"
          />
        </>
      }
    >
      <Field
        label="Routine name"
        placeholder="Name"
        size={40}
        value={draft.name}
        onChangeText={(name) => change((d) => ({ ...d, name }))}
        maxLength={MAX_TITLE_LENGTH}
        autoFocus={!routineId}
        returnKeyType="done"
        error={nameProblems[0] ?? null}
      />
      <View style={styles.folders}>
        {[null, ...folders].map((f) => (
          <Key
            key={f?.id ?? "none"}
            size={42}
            label={f?.name ?? "No folder"}
            a11y={f ? `Folder ${f.name}` : "No folder"}
            selected={draft.folderId === (f?.id ?? null)}
            onPress={() => change((d) => ({ ...d, folderId: f?.id ?? null }))}
          />
        ))}
        <Key
          size={42}
          glyph="plus"
          a11y="New folder"
          onPress={() => {
            setFolderError(null);
            setNaming(true);
          }}
        />
      </View>
      {problemsFor("folder").map((m) => (
        <Fault key={m} text={m} />
      ))}
      <TextInput
        value={draft.notes}
        onChangeText={(notes) => change((d) => ({ ...d, notes }))}
        multiline
        placeholder="Notes"
        placeholderTextColor={c.muted}
        accessibilityLabel="Routine notes"
        style={styles.notes}
      />
      {problemsFor("notes").map((m) => (
        <Fault key={m} text={m} />
      ))}
      {draft.exercises.map((e, i) => {
        const item = items.get(e.exerciseId);
        const mine = problemsByExercise.get(e.key);
        return (
          <ExerciseBlock
            key={e.key}
            exercise={e}
            name={exerciseName(e.exerciseId)}
            group={muscleGroup(item?.primaryMuscles)}
            equipment={item?.equipment ?? null}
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
          />
        );
      })}
      {problemsFor("exercises").map((m) => (
        <Fault key={m} text={m} />
      ))}
      {draft.exercises.length === 0 && (
        <View style={styles.first}>
          <Key
            wide
            size={96}
            glyph="plus"
            label="Exercises"
            a11y="Add exercises"
            onPress={() => setPicking(true)}
          />
        </View>
      )}
      <NameSheet
        open={naming}
        title="New folder"
        initial=""
        error={folderError}
        busy={actions.busy !== null}
        onClose={() => setNaming(false)}
        onSubmit={async (name) => {
          setFolderError(null);
          const r = await actions.createFolder(name);
          if (!mounted.current) return;
          if (r.ok) {
            setNaming(false);
            change((d) => ({ ...d, folderId: r.folderId }));
          } else if (r.message !== null) setFolderError(r.message);
        }}
      />
    </Page>
  );
}

const useStyles = themedStyles((c) => ({
  folders: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  notes: {
    ...type(20),
    color: c.text,
    minHeight: 40,
    borderLeftWidth: 4,
    borderLeftColor: c.secondary,
    paddingLeft: 12,
    paddingVertical: 4,
  },
  first: { flexDirection: "row", paddingTop: 12 },
}));
