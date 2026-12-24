// Pure routine-screen rules. Free of React Native so vitest runs them in Node.
import {
  gramsToUnit,
  MAX_NOTES_LENGTH,
  MAX_ROUTINE_EXERCISES,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  MAX_TITLE_LENGTH,
  type RoutineDetail,
  type RoutineExerciseTemplate,
  type RoutineFolderView,
  type RoutineSummary,
  type RoutineValidationReason,
  type SetType,
  type Uuid,
  unitToGrams,
  type Weekday,
  type WeightUnit,
} from "@lite/core";

export const SET_TYPES: readonly SetType[] = [
  "normal",
  "warmup",
  "drop",
  "failure",
];

export function isKnownSetType(type: string): type is SetType {
  return (SET_TYPES as readonly string[]).includes(type);
}

const SET_TYPE_NAMES: Record<SetType, string> = {
  normal: "Normal",
  warmup: "Warm-up",
  drop: "Drop set",
  failure: "Failure",
};

/** "Warm-up" for `warmup`. A type from a newer app reads as "Set" (docs/UI.md). */
export function setTypeName(type: string): string {
  return SET_TYPE_NAMES[type as SetType] ?? "Set";
}

/** Rest presets the editor offers, in seconds. Null keeps the app's default. */
export const REST_PRESETS: readonly (number | null)[] = [
  null,
  30,
  60,
  90,
  120,
  180,
  300,
];

/** "1:30" for 90, "Default" for null. */
export function restLabel(seconds: number | null): string {
  if (seconds === null) return "Default";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** The rest chips for an exercise: the presets, plus its own value if it isn't one. */
export function restOptions(current: number | null): (number | null)[] {
  if (REST_PRESETS.includes(current)) return [...REST_PRESETS];
  const timed = [...REST_PRESETS.filter((r) => r !== null), current as number];
  return [null, ...timed.sort((a, b) => a - b)];
}

export function plural(n: number, noun: string, many = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : many}`;
}

/** "4 exercises · 12 sets". */
export function routineCounts(r: {
  exerciseCount: number;
  setCount: number;
}): string {
  return `${plural(r.exerciseCount, "exercise")} · ${plural(r.setCount, "set")}`;
}

/**
 * The exercise line on a routine card: names in order, cut after `max` with
 * "+N more". An id the catalog doesn't know yet (a custom exercise still
 * syncing) reads as "Exercise".
 */
export function exercisePreview(
  ids: readonly Uuid[],
  nameOf: (id: Uuid) => string | undefined,
  max = 3,
): string {
  if (ids.length === 0) return "No exercises yet";
  const names = ids.slice(0, max).map((id) => nameOf(id) ?? "Exercise");
  const rest = ids.length - names.length;
  return rest > 0 ? `${names.join(", ")} +${rest} more` : names.join(", ");
}

/** The first line of a note, for a one-line preview. Null when it's blank. */
export function notePreview(notes: string | null): string | null {
  const line = notes
    ?.split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line ?? null;
}

export interface FolderGroup {
  folder: RoutineFolderView;
  routines: RoutineSummary[];
}

export interface RoutineGroups {
  folders: FolderGroup[];
  unfiled: RoutineSummary[];
}

/**
 * Routines under their folders, in folder order, with unfiled ones apart.
 * `readRoutines` already sorts both lists and maps a missing folder to null.
 */
export function groupRoutines(data: {
  folders: readonly RoutineFolderView[];
  routines: readonly RoutineSummary[];
}): RoutineGroups {
  const byFolder = new Map<Uuid, RoutineSummary[]>(
    data.folders.map((f) => [f.id, []]),
  );
  const unfiled: RoutineSummary[] = [];
  for (const r of data.routines) {
    const list = r.folderId === null ? undefined : byFolder.get(r.folderId);
    if (list) list.push(r);
    else unfiled.push(r);
  }
  return {
    folders: data.folders.map((folder) => ({
      folder,
      routines: byFolder.get(folder.id) ?? [],
    })),
    unfiled,
  };
}

// ---- Editor draft -------------------------------------------------------

/**
 * Which targets a set row asks for, by exercise kind, in order. A distance,
 * or a time beside a weight, can't be planned.
 */
export function setFields(kind: string): FillColumn[] {
  switch (kind) {
    case "repsOnly":
      return ["reps"];
    case "weightDuration":
      return ["weight"];
    case "duration":
      return ["durationS"];
    case "distanceDuration":
      return [];
    default:
      return ["weight", "reps"];
  }
}

/** The columns the first set of a type fills in the later sets of that type. */
export type FillColumn = "weight" | "reps" | "durationS";

/**
 * How a field relates to its lead, the first set of the same type.
 * - `follows`: empty or equal to the lead, so it takes whatever is typed there.
 * - `filled`: typing in the lead filled it. It also follows the next lead if this one goes.
 * - `differs`: loaded or copied with its own value, so typing in the lead leaves it alone.
 *   A copy of a field cleared by hand is one of these, and stays empty.
 * - `typed`: the user typed here. Nothing overwrites it, even when it equals the lead.
 */
export type FillState = "follows" | "filled" | "differs" | "typed";

const FOLLOWS: Record<FillColumn, FillState> = {
  weight: "follows",
  reps: "follows",
  durationS: "follows",
};

/** A planned set as the editor holds it: weight and reps as typed text, time in seconds. */
export interface DraftSet {
  key: string;
  type: string;
  /** In the user's unit. Empty means no target. */
  weight: string;
  reps: string;
  /** Only kind `duration` has a field for it. Other kinds keep what an importer or a newer app saved. */
  durationS: number | null;
  /** Kept as it came. */
  distanceM: number | null;
  /**
   * The stored grams and the text they loaded as. While the text is
   * unchanged, save keeps the grams: pounds show rounded to 0.01 lb, so
   * converting back could move an untouched weight by a gram or two.
   */
  loadedWeight: { text: string; grams: number } | null;
  /** Editor state only. It is never saved. */
  fill: Record<FillColumn, FillState>;
}

export interface DraftExercise {
  key: string;
  exerciseId: Uuid;
  supersetGroup: number | null;
  restSeconds: number | null;
  notes: string;
  sets: DraftSet[];
}

export interface RoutineDraft {
  name: string;
  folderId: Uuid | null;
  /** Ascending. Empty means unscheduled. */
  weekdays: Weekday[];
  notes: string;
  exercises: DraftExercise[];
}

export const EMPTY_DRAFT: RoutineDraft = {
  name: "",
  folderId: null,
  weekdays: [],
  notes: "",
  exercises: [],
};

let keySeq = 0;
/** A key for a list row that stays put while rows move. */
export function draftKey(): string {
  keySeq += 1;
  return `k${keySeq}`;
}

/** "62.5" for 62500 g in kg. Empty for no target. */
export function weightText(grams: number | null, unit: WeightUnit): string {
  return grams === null ? "" : String(gramsToUnit(grams, unit));
}

export function draftFromRoutine(
  routine: Pick<
    RoutineDetail,
    "name" | "folderId" | "weekdays" | "notes" | "exercises"
  >,
  unit: WeightUnit,
): RoutineDraft {
  return {
    name: routine.name,
    folderId: routine.folderId,
    weekdays: routine.weekdays,
    notes: routine.notes ?? "",
    exercises: routine.exercises.map((e) => ({
      key: draftKey(),
      exerciseId: e.exerciseId,
      supersetGroup: e.supersetGroup,
      restSeconds: e.restSeconds,
      notes: e.notes ?? "",
      sets: linkSets(
        e.sets.map((s) => {
          const weight = weightText(s.weightG, unit);
          return {
            key: draftKey(),
            type: s.type,
            weight,
            reps: s.reps === null ? "" : String(s.reps),
            durationS: s.durationS,
            distanceM: s.distanceM,
            loadedWeight:
              s.weightG === null ? null : { text: weight, grams: s.weightG },
            fill: FOLLOWS,
          };
        }),
      ),
    })),
  };
}

export function newSet(
  previous?: DraftSet,
  type: SetType = "normal",
): DraftSet {
  // A new set copies the last one's numbers, the way most people plan straight sets.
  return {
    key: draftKey(),
    type,
    weight: previous?.weight ?? "",
    reps: previous?.reps ?? "",
    // A copied time or distance core would refuse would carry the problem along.
    durationS: previous && timingInRange(previous) ? previous.durationS : null,
    distanceM: previous && timingInRange(previous) ? previous.distanceM : null,
    loadedWeight: previous?.loadedWeight ?? null,
    fill: FOLLOWS,
  };
}

/** The first set of the same type, or null when the set at `index` is the first. */
function leadOf(sets: readonly DraftSet[], index: number): DraftSet | null {
  const set = sets[index];
  const lead = sets.find((s) => s.type === set?.type);
  return lead === undefined || lead === set ? null : lead;
}

/**
 * Works out what follows what after sets load, join, go or change type. Only sets
 * with a new lead are looked at again. A filled field keeps following when its
 * lead goes and the next set of the type takes over. Any other field follows
 * if it's empty or equal to the new lead. Values never change here, and typed
 * fields stay typed.
 */
function linkSets(
  sets: DraftSet[],
  before: readonly DraftSet[] = [],
): DraftSet[] {
  const oldLeads = new Map(
    before.map((s, i) => [s.key, leadOf(before, i)?.key]),
  );
  const oldTypes = new Map(before.map((s) => [s.key, s.type]));
  return sets.map((s, i) => {
    const lead = leadOf(sets, i);
    if (lead === null || lead.key === oldLeads.get(s.key)) return s;
    const handedOn =
      oldTypes.get(s.key) === s.type && oldTypes.get(lead.key) === s.type;
    const link = (column: FillColumn): FillState => {
      const now = s.fill[column];
      if (now === "typed" || (now === "filled" && handedOn)) return now;
      return s[column] === "" ||
        s[column] === null ||
        s[column] === lead[column]
        ? "follows"
        : "differs";
    };
    return {
      ...s,
      fill: {
        weight: link("weight"),
        reps: link("reps"),
        durationS: link("durationS"),
      },
    };
  });
}

/**
 * Types `value` into one field. In the first set of a type, it also fills that
 * column in the later sets of the type that still follow it, so a warm-up
 * never fills working sets. Clearing the field clears them too.
 */
export function typeInSet<C extends FillColumn>(
  sets: readonly DraftSet[],
  key: string,
  column: C,
  value: DraftSet[C],
): DraftSet[] {
  const index = sets.findIndex((s) => s.key === key);
  const edited = sets[index];
  if (edited === undefined) return [...sets];
  const leads = leadOf(sets, index) === null;
  return sets.map((s) => {
    if (s === edited)
      return { ...s, [column]: value, fill: { ...s.fill, [column]: "typed" } };
    const state = s.fill[column];
    if (!leads || s.type !== edited.type) return s;
    if (state !== "follows" && state !== "filled") return s;
    return {
      ...s,
      [column]: value,
      // With the lead's stored grams if they're for this text, so both save the same weight.
      loadedWeight:
        column === "weight" && edited.loadedWeight?.text === value
          ? edited.loadedWeight
          : s.loadedWeight,
      fill: { ...s.fill, [column]: "filled" },
    };
  });
}

/**
 * Adds a set with the last one's numbers, a normal one unless a type is given.
 * Only a drop copies a drop, which is lighter than the sets around it. The new
 * set follows the lead if the set it copies did, or if that one is the lead.
 * When that one has another type, it follows the first set of its own type only
 * where it's empty or equal to it.
 */
export function addSet(
  sets: readonly DraftSet[],
  type: SetType = "normal",
): DraftSet[] {
  const heavier =
    type === "drop" ? -1 : sets.findLastIndex((s) => s.type !== "drop");
  const from = heavier < 0 ? sets.length - 1 : heavier;
  const last = sets[from];
  const added = newSet(last, type);
  const next = [...sets, added];
  if (last === undefined || last.type !== added.type)
    return linkSets(next, sets);
  const lastLeads = leadOf(sets, from) === null;
  // Nobody typed in the copy itself.
  const copied = (column: FillColumn): FillState => {
    const fill = last.fill[column];
    // A number typed in this session fills the copy, as if the copy had been there.
    if (lastLeads)
      return fill === "typed" || fill === "filled" ? "filled" : "follows";
    return fill === "typed" ? "differs" : fill;
  };
  return [
    ...sets,
    {
      ...added,
      fill: {
        weight: copied("weight"),
        reps: copied("reps"),
        durationS: copied("durationS"),
      },
    },
  ];
}

/**
 * Adds a set of a picked type. A warm-up joins the ones at the top, empty
 * unless there's one to copy. Any other type goes at the end.
 */
export function addSetOfType(
  sets: readonly DraftSet[],
  type: SetType,
): DraftSet[] {
  if (type !== "warmup") return addSet(sets, type);
  const at = sets.findIndex((s) => s.type !== "warmup");
  const index = at < 0 ? sets.length : at;
  // After another warm-up it follows the first one only if the one it copies did.
  if (index > 0)
    return [...addSet(sets.slice(0, index), type), ...sets.slice(index)];
  return linkSets([newSet(undefined, type), ...sets], sets);
}

export function removeSet(sets: readonly DraftSet[], key: string): DraftSet[] {
  return linkSets(
    sets.filter((s) => s.key !== key),
    sets,
  );
}

export function changeSetType(
  sets: readonly DraftSet[],
  key: string,
  type: string,
): DraftSet[] {
  return linkSets(
    sets.map((s) => (s.key === key ? { ...s, type } : s)),
    sets,
  );
}

/** A just-picked exercise starts with three empty working sets. */
export function newExercise(exerciseId: Uuid): DraftExercise {
  return {
    key: draftKey(),
    exerciseId,
    supersetGroup: null,
    restSeconds: null,
    notes: "",
    sets: [newSet(), newSet(), newSet()],
  };
}

/** Moves the item at `from` by `by` places, or returns the list unchanged at an edge. */
export function move<T>(list: readonly T[], from: number, by: -1 | 1): T[] {
  const to = from + by;
  if (from < 0 || from >= list.length || to < 0 || to >= list.length)
    return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}

/** Where a problem is, so the editor can mark that field. */
export type DraftField =
  | { kind: "name" }
  | { kind: "folder" }
  | { kind: "notes" }
  | { kind: "exercises" }
  | { kind: "exercise"; key: string; part: "notes" | "sets" | "rest" }
  | {
      kind: "set";
      exerciseKey: string;
      setKey: string;
      /** The input to mark. */
      column: SetColumn;
    };

export type SetColumn = "type" | "weight" | "reps";

export interface DraftProblem {
  field: DraftField;
  message: string;
}

export type DraftCheck =
  | { ok: true; exercises: RoutineExerciseTemplate[]; notes: string | null }
  | { ok: false; problems: DraftProblem[] };

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const REST_MAX_S = 3_600;
const DURATION_MAX_S = 86_400;
const DISTANCE_MAX_M = 1_000_000;

/** Null, or a whole number in [min, max], the way core checks optional ints. */
function inRange(value: number | null, min: number, max: number): boolean {
  return (
    value === null || (Number.isInteger(value) && value >= min && value <= max)
  );
}

function timingInRange(s: {
  durationS: number | null;
  distanceM: number | null;
}) {
  return (
    inRange(s.durationS, 0, DURATION_MAX_S) &&
    inRange(s.distanceM, 0, DISTANCE_MAX_M)
  );
}

const WEIGHT_MIN_G = -500_000;
const WEIGHT_MAX_G = 1_000_000;
const REPS_MAX = 1_000;

/** Core refuses NUL bytes and unpaired surrogates in names and notes. */
function badText(text: string): boolean {
  return text.includes("\0") || !text.isWellFormed();
}
const BAD_TEXT = "Remove the unusual characters.";

function parseNumber(text: string): number | null | "bad" {
  const t = text.trim().replace(",", ".");
  if (t.length === 0) return null;
  // A leading minus is for assisted exercises, where the machine takes weight off.
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return "bad";
  return Number(t);
}

/**
 * Checks the draft the way `createRoutine` will, so the editor can point at
 * the field before saving. Returns the templates to save when it passes.
 */
export function checkDraft(draft: RoutineDraft, unit: WeightUnit): DraftCheck {
  const problems: DraftProblem[] = [];
  const name = draft.name.trim();
  if (name.length === 0)
    problems.push({ field: { kind: "name" }, message: "Give it a name." });
  else if (badText(name))
    problems.push({ field: { kind: "name" }, message: BAD_TEXT });
  else if (name.length > MAX_TITLE_LENGTH)
    problems.push({
      field: { kind: "name" },
      message: `Keep the name under ${MAX_TITLE_LENGTH + 1} characters.`,
    });
  const notes = draft.notes.trim();
  if (badText(notes))
    problems.push({ field: { kind: "notes" }, message: BAD_TEXT });
  else if (notes.length > MAX_NOTES_LENGTH)
    problems.push({
      field: { kind: "notes" },
      message: `Notes can be up to ${MAX_NOTES_LENGTH} characters.`,
    });
  if (draft.exercises.length > MAX_ROUTINE_EXERCISES)
    problems.push({
      field: { kind: "exercises" },
      message: `A routine can have up to ${MAX_ROUTINE_EXERCISES} exercises.`,
    });

  const exercises: RoutineExerciseTemplate[] = [];
  for (const e of draft.exercises) {
    const exNotes = e.notes.trim();
    if (badText(exNotes))
      problems.push({
        field: { kind: "exercise", key: e.key, part: "notes" },
        message: BAD_TEXT,
      });
    else if (exNotes.length > MAX_NOTES_LENGTH)
      problems.push({
        field: { kind: "exercise", key: e.key, part: "notes" },
        message: `Notes can be up to ${MAX_NOTES_LENGTH} characters.`,
      });
    // Only a pulled routine can carry these out of range; the editor can't type them.
    if (!inRange(e.restSeconds, 0, REST_MAX_S))
      problems.push({
        field: { kind: "exercise", key: e.key, part: "rest" },
        message: "Rest can be up to an hour. Pick another rest.",
      });
    // The editor has no superset control, so the way out is a fresh copy of the exercise.
    if (!inRange(e.supersetGroup, INT32_MIN, INT32_MAX))
      problems.push({
        field: { kind: "exercise", key: e.key, part: "sets" },
        message:
          "This exercise has a superset this app can't save. Remove it and add it again.",
      });
    if (e.sets.some((s) => !timingInRange(s)))
      problems.push({
        field: { kind: "exercise", key: e.key, part: "sets" },
        message:
          "This exercise has a time or distance this app can't save. Remove all its sets and add new ones.",
      });
    if (e.sets.length > MAX_ROUTINE_SETS_PER_EXERCISE)
      problems.push({
        field: { kind: "exercise", key: e.key, part: "sets" },
        message: `Up to ${MAX_ROUTINE_SETS_PER_EXERCISE} sets per exercise.`,
      });
    const sets = e.sets.map((s) => {
      const where = (column: SetColumn): DraftField => ({
        kind: "set",
        exerciseKey: e.key,
        setKey: s.key,
        column,
      });
      // From a newer app or an importer. Core won't save it, so ask for one it knows.
      if (!isKnownSetType(s.type))
        problems.push({
          field: where("type"),
          message: "Pick a set type for the sets marked in red.",
        });
      const w = parseNumber(s.weight);
      let weightG: number | null = null;
      if (w === "bad")
        problems.push({
          field: where("weight"),
          message: "Weight must be a number.",
        });
      else if (w !== null) {
        weightG =
          s.loadedWeight !== null && s.loadedWeight.text === s.weight
            ? s.loadedWeight.grams
            : unitToGrams(w, unit);
        if (weightG > WEIGHT_MAX_G || weightG < WEIGHT_MIN_G)
          problems.push({
            field: where("weight"),
            message: "That weight is out of range.",
          });
      }
      const r = parseNumber(s.reps);
      let reps: number | null = null;
      if (r === "bad" || (r !== null && (!Number.isInteger(r) || r < 0)))
        problems.push({
          field: where("reps"),
          message: "Reps must be a whole number.",
        });
      else if (r !== null) {
        reps = r;
        if (r > REPS_MAX)
          problems.push({
            field: where("reps"),
            message: `Up to ${REPS_MAX} reps.`,
          });
      }
      return {
        type: s.type,
        weightG,
        reps,
        durationS: s.durationS,
        distanceM: s.distanceM,
      };
    });
    exercises.push({
      exerciseId: e.exerciseId,
      supersetGroup: e.supersetGroup,
      restSeconds: e.restSeconds,
      notes: exNotes.length > 0 ? exNotes : null,
      sets,
    });
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, exercises, notes: notes.length > 0 ? notes : null };
}

/**
 * What to tell the user when core refuses a save the draft check let
 * through, like a payload over the 16 KiB op limit.
 */
export function validationMessage(reason: RoutineValidationReason): {
  field: DraftField;
  message: string;
} {
  switch (reason) {
    case "empty_name":
      return { field: { kind: "name" }, message: "Give it a name." };
    case "name_too_long":
      return {
        field: { kind: "name" },
        message: `Keep the name under ${MAX_TITLE_LENGTH + 1} characters.`,
      };
    case "notes_too_long":
      return {
        field: { kind: "notes" },
        message: `Notes can be up to ${MAX_NOTES_LENGTH} characters.`,
      };
    case "invalid_text":
      return {
        field: { kind: "name" },
        message: "Remove the unusual characters from the name and notes.",
      };
    case "too_many_exercises":
      return {
        field: { kind: "exercises" },
        message: `A routine can have up to ${MAX_ROUTINE_EXERCISES} exercises.`,
      };
    case "too_many_sets":
      return {
        field: { kind: "exercises" },
        message: `Up to ${MAX_ROUTINE_SETS_PER_EXERCISE} sets per exercise.`,
      };
    case "payload_too_large":
      return {
        field: { kind: "exercises" },
        message:
          "This routine is too big to sync. Remove some sets or shorten the notes.",
      };
    case "invalid_exercise":
      return {
        field: { kind: "exercises" },
        message:
          "An exercise in this routine can't be saved. Remove it and add it again.",
      };
    case "invalid_set":
      return {
        field: { kind: "exercises" },
        message:
          "A set has a type or value this app can't save. Check the sets.",
      };
    default:
      return {
        field: { kind: "exercises" },
        message: "Something in this routine isn't valid. Check the sets.",
      };
  }
}

/**
 * Which top-level fields the user changed since the editor loaded. Saving
 * sends only these, so a field another device changed meanwhile, and that
 * sync brought in, isn't overwritten with what the editor loaded.
 */
export function changedFields(
  initial: RoutineDraft,
  draft: RoutineDraft,
): Record<keyof RoutineDraft, boolean> {
  return {
    name: draft.name !== initial.name,
    folderId: draft.folderId !== initial.folderId,
    weekdays: draft.weekdays.join() !== initial.weekdays.join(),
    notes: draft.notes !== initial.notes,
    exercises: !sameDraft(
      { ...EMPTY_DRAFT, exercises: initial.exercises },
      { ...EMPTY_DRAFT, exercises: draft.exercises },
    ),
  };
}

/** Whether two drafts would save the same routine, to skip the discard prompt. */
export function sameDraft(a: RoutineDraft, b: RoutineDraft): boolean {
  const strip = (d: RoutineDraft) => ({
    ...d,
    exercises: d.exercises.map(({ key: _k, sets, ...e }) => ({
      ...e,
      sets: sets.map(({ key: _s, fill: _f, loadedWeight, ...s }) => ({
        ...s,
        // Stored grams only count while their text is still the weight.
        grams: loadedWeight?.text === s.weight ? loadedWeight.grams : null,
      })),
    })),
  });
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}
