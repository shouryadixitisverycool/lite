// Pure routine-screen rules. Free of React Native so vitest runs them in Node.
import {
  buildRightSides,
  createRightSideReader,
  type DoneAs,
  gramsToUnit,
  MAX_NOTES_LENGTH,
  MAX_ROUTINE_EXERCISES,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  MAX_TITLE_LENGTH,
  type RoutineDetail,
  type RoutineExerciseTemplate,
  type RoutineFolderView,
  type RoutineRightSide,
  type RoutineSummary,
  type RoutineValidationReason,
  type SetType,
  type SideLift,
  type SideName,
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

/** "1:30" for 90, "Off" for 0, "Default" for null. */
export function restLabel(seconds: number | null): string {
  if (seconds === null) return "Default";
  if (seconds === 0) return "Off";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function plural(n: number, noun: string, many = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : many}`;
}

/** "4 exercises, 12 sets". */
export function routineCounts(r: {
  exerciseCount: number;
  setCount: number;
}): string {
  return `${plural(r.exerciseCount, "exercise")}, ${plural(r.setCount, "set")}`;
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
export function setFields(kind: string): SetField[] {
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

/** The columns with a right side of their own in a split set. */
export const RIGHT_OF = { weight: "rightWeight", reps: "rightReps" } as const;
const LEFT_OF = { rightWeight: "weight", rightReps: "reps" } as const;

/** A field of a set row. On a split set, `weight` and `reps` are the left side. */
export type SetField = keyof typeof RIGHT_OF | "durationS";

/** The columns the first set of a type fills in the later sets of that type. */
export type FillColumn = SetField | keyof typeof LEFT_OF;

const isRight = (column: FillColumn): column is keyof typeof LEFT_OF =>
  column in LEFT_OF;
export const sideOf = (column: FillColumn): SideName =>
  isRight(column) ? "right" : "left";

/**
 * How a field relates to its lead, the same field of the first set of its type.
 * In that first set, the right side's lead is the left side.
 * - `follows`: empty or equal to the lead, so it takes whatever is typed there.
 * - `filled`: typing in the lead filled it. It also follows the next lead if this one goes.
 * - `differs`: loaded or copied with its own value, so typing in the lead leaves it alone.
 *   A copy of a field cleared by hand is one of these, and stays empty.
 * - `typed`: the user typed here. Nothing overwrites it, even when it equals the lead.
 */
export type FillState = "follows" | "filled" | "differs" | "typed";

/** A stored weight and the text it loaded as. */
type LoadedWeight = { text: string; grams: number } | null;

const FOLLOWS: Record<FillColumn, FillState> = {
  weight: "follows",
  reps: "follows",
  durationS: "follows",
  rightWeight: "follows",
  rightReps: "follows",
};

/** A planned set as the editor holds it: weight and reps as typed text, time in seconds. */
export interface DraftSet {
  key: string;
  type: string;
  /** In the user's unit. Empty means no target. */
  weight: string;
  reps: string;
  /** Whether it has a left and a right side. The right's fields are empty when it doesn't. */
  split: boolean;
  rightWeight: string;
  rightReps: string;
  /** Only kind `duration` has a field for it. Other kinds keep what an importer or a newer app saved. */
  durationS: number | null;
  /** Kept as it came. */
  distanceM: number | null;
  /**
   * The stored grams and the text they loaded as. While the text is
   * unchanged, save keeps the grams: pounds show rounded to 0.01 lb, so
   * converting back could move an untouched weight by a gram or two.
   */
  loadedWeight: LoadedWeight;
  loadedRightWeight: LoadedWeight;
  /** Editor state only. It is never saved. */
  fill: Record<FillColumn, FillState>;
  /** What the right side had when joining dropped numbers of its own, so splitting brings them back. Never saved. */
  joinedRight?: RightSide | undefined;
}

type RightSide = Pick<
  DraftSet,
  "rightWeight" | "rightReps" | "loadedRightWeight"
> & {
  fill: Pick<DraftSet["fill"], "rightWeight" | "rightReps">;
  /** The set its numbers went along with. Undefined if it came first. */
  leadKey: string | undefined;
  /** Whether that set had two sides then. */
  leadSplit: boolean;
  /** The ones that only went along with that, and still do when they come back. */
  along: readonly (keyof typeof LEFT_OF)[];
  /** The ones of those that were also the same as its own left. */
  even: readonly (keyof typeof LEFT_OF)[];
};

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
    "name" | "folderId" | "weekdays" | "notes" | "exercises" | "rightSides"
  >,
  unit: WeightUnit,
): RoutineDraft {
  const rightOf = createRightSideReader(routine.rightSides);
  const loaded = (grams: number | null): LoadedWeight =>
    grams === null ? null : { text: weightText(grams, unit), grams };
  const repsText = (reps: number | null) => (reps === null ? "" : String(reps));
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
          const planned = rightOf(e.exerciseId, s);
          const right = s.type === "drop" ? null : planned;
          return {
            key: draftKey(),
            type: s.type,
            weight: weightText(s.weightG, unit),
            reps: repsText(s.reps),
            split: right !== null,
            rightWeight: weightText(right?.weightG ?? null, unit),
            rightReps: repsText(right?.reps ?? null),
            durationS: s.durationS,
            distanceM: s.distanceM,
            loadedWeight: loaded(s.weightG),
            loadedRightWeight: loaded(right?.weightG ?? null),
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
    split: previous?.split ?? false,
    rightWeight: previous?.rightWeight ?? "",
    rightReps: previous?.rightReps ?? "",
    // A copied time or distance core would refuse would carry the problem along.
    durationS: previous && timingInRange(previous) ? previous.durationS : null,
    distanceM: previous && timingInRange(previous) ? previous.distanceM : null,
    loadedWeight: previous?.loadedWeight ?? null,
    loadedRightWeight: previous?.loadedRightWeight ?? null,
    fill: FOLLOWS,
    // A drop is always even.
    ...(type === "drop" ? JOINED : {}),
  };
}

/** The first set of the same type, or null when the set at `index` is the first. */
function leadOf(sets: readonly DraftSet[], index: number): DraftSet | null {
  const set = sets[index];
  const lead = sets.find((s) => s.type === set?.type);
  return lead === undefined || lead === set ? null : lead;
}

/** What a set has in a column. An even set answers for both sides. */
function valueIn(set: DraftSet, column: FillColumn): string | number | null {
  return isRight(column) && !set.split ? set[LEFT_OF[column]] : set[column];
}

/** What the lead of a right side has: the first set's, or in that set the left. */
function leadValue(
  sets: readonly DraftSet[],
  index: number,
  column: keyof typeof LEFT_OF,
): string {
  const lead = leadOf(sets, index);
  const from = lead ?? sets[index];
  return from ? from[lead?.split ? column : LEFT_OF[column]] : "";
}

/** The right side a set had before you joined it. */
function rightSideOf(sets: readonly DraftSet[], index: number, set: DraftSet) {
  const { rightWeight, rightReps, loadedRightWeight, fill } = set;
  const along = (["rightWeight", "rightReps"] as const).filter(
    (c) =>
      (fill[c] === "follows" || fill[c] === "filled") &&
      set[c] === leadValue(sets, index, c),
  );
  return {
    rightWeight,
    rightReps,
    loadedRightWeight,
    fill: { rightWeight: fill.rightWeight, rightReps: fill.rightReps },
    leadKey: leadOf(sets, index)?.key,
    leadSplit: leadOf(sets, index)?.split ?? false,
    along,
    even: along.filter((c) => set[c] === set[LEFT_OF[c]]),
  } satisfies RightSide;
}

/**
 * Brings back the right side a joined set had. What only went along takes its
 * lead's number of now, because that may have changed. With another lead, or one
 * whose right side is still joined, it takes its own left's if it had the same,
 * or else the number it had.
 */
function withRightSide(
  sets: readonly DraftSet[],
  index: number,
  set: DraftSet,
  had: RightSide,
): DraftSet {
  const lead = leadOf(sets, index);
  const sameLead =
    lead?.key === had.leadKey && (!had.leadSplit || lead?.split === true);
  const { rightWeight, rightReps, loadedRightWeight } = had;
  const next: DraftSet = {
    ...set,
    rightWeight,
    rightReps,
    loadedRightWeight,
    split: true,
    fill: { ...set.fill, ...had.fill },
    joinedRight: undefined,
  };
  for (const c of sameLead ? had.along : had.even) {
    const from = sameLead && lead ? lead : set;
    const column = from !== set && from.split ? c : LEFT_OF[c];
    next[c] = from[column];
    if (c === "rightWeight")
      next.loadedRightWeight =
        column === "rightWeight" ? from.loadedRightWeight : from.loadedWeight;
  }
  if (sameLead) return next;
  const link = (c: keyof typeof LEFT_OF): FillState =>
    next.fill[c] === "typed"
      ? "typed"
      : lead
        ? linkTo(lead, next, c)
        : "follows";
  next.fill = {
    ...next.fill,
    rightWeight: link("rightWeight"),
    rightReps: link("rightReps"),
  };
  return lead ? next : linkOwnRight(next);
}

/** How a field nobody typed in relates to its lead. */
function linkTo(
  lead: DraftSet,
  set: DraftSet,
  column: FillColumn,
): "follows" | "differs" {
  const value = set[column];
  return value === "" || value === null || value === valueIn(lead, column)
    ? "follows"
    : "differs";
}

/** The first set's right side can only follow its left while it's empty or equal to it. */
function linkOwnRight(set: DraftSet): DraftSet {
  if (!set.split) return set;
  const link = (column: keyof typeof LEFT_OF): FillState => {
    const now = set.fill[column];
    if (now === "typed" || now === "differs") return now;
    return set[column] === "" || set[column] === set[LEFT_OF[column]]
      ? now
      : "differs";
  };
  const rightWeight = link("rightWeight");
  const rightReps = link("rightReps");
  return rightWeight === set.fill.rightWeight &&
    rightReps === set.fill.rightReps
    ? set
    : { ...set, fill: { ...set.fill, rightWeight, rightReps } };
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
    if (lead === null) return linkOwnRight(s);
    if (lead.key === oldLeads.get(s.key)) return s;
    const handedOn =
      oldTypes.get(s.key) === s.type && oldTypes.get(lead.key) === s.type;
    const link = (column: FillColumn): FillState => {
      const now = s.fill[column];
      if (now === "typed" || (now === "filled" && handedOn)) return now;
      return linkTo(lead, s, column);
    };
    return {
      ...s,
      fill: {
        weight: link("weight"),
        reps: link("reps"),
        durationS: link("durationS"),
        rightWeight: link("rightWeight"),
        rightReps: link("rightReps"),
      },
    };
  });
}

/** `set` with `value` in `column`, and the stored grams `from` has if they're for this text. */
function fillIn(
  set: DraftSet,
  column: FillColumn,
  value: string | number | null,
  from: LoadedWeight,
): DraftSet {
  const next: DraftSet = {
    ...set,
    [column]: value,
    fill: { ...set.fill, [column]: "filled" },
  };
  if (from?.text !== value) return next;
  if (column === "weight") return { ...next, loadedWeight: from };
  return column === "rightWeight" ? { ...next, loadedRightWeight: from } : next;
}

/**
 * Types `value` into one field. In the first set of a type, it also fills that
 * column in the later sets of the type that still follow it, so a warm-up
 * never fills working sets. Clearing the field clears them too.
 *
 * The left of that first set also fills its own right while the right still
 * follows it. The left of a later set fills nothing.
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
  const typed: DraftSet = {
    ...edited,
    [column]: value,
    fill: { ...edited.fill, [column]: "typed" },
  };
  if (leadOf(sets, index) !== null)
    return sets.map((s) => (s === edited ? typed : s));
  const follows = (s: DraftSet, c: FillColumn) =>
    (s.split || !isRight(c)) &&
    (s.fill[c] === "follows" || s.fill[c] === "filled");
  // With the first set's stored grams if they're for this text, so all save the same weight.
  const grams = isRight(column)
    ? edited.loadedRightWeight
    : edited.loadedWeight;
  const right =
    column in RIGHT_OF ? RIGHT_OF[column as keyof typeof RIGHT_OF] : null;
  // An even first set stands for both sides of the later ones.
  const filled: FillColumn[] =
    right !== null && (!edited.split || follows(edited, right))
      ? [column, right]
      : [column];
  return sets.map((s) => {
    if (s.type !== edited.type) return s;
    if (s === edited)
      return right !== null && edited.split && filled.includes(right)
        ? fillIn(typed, right, value, grams)
        : typed;
    return filled.reduce(
      (now, c) => (follows(now, c) ? fillIn(now, c, value, grams) : now),
      s,
    );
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
  const copied = (column: FillColumn, from = last.fill): FillState => {
    const fill = from[column];
    // A number typed in this session fills the copy, as if the copy had been there.
    if (lastLeads)
      return fill === "typed" || fill === "filled" ? "filled" : "follows";
    return fill === "typed" ? "differs" : fill;
  };
  const had = added.type === "drop" ? undefined : last.joinedRight;
  return [
    ...sets,
    {
      ...added,
      // A joined set's copy gets its right side too, once you split them.
      joinedRight: had && {
        ...had,
        fill: {
          rightWeight: copied("rightWeight", { ...last.fill, ...had.fill }),
          rightReps: copied("rightReps", { ...last.fill, ...had.fill }),
        },
        ...(lastLeads
          ? {
              leadKey: last.key,
              leadSplit: true,
              along: ["rightWeight", "rightReps"] as const,
            }
          : {}),
      },
      fill: {
        weight: copied("weight"),
        reps: copied("reps"),
        durationS: copied("durationS"),
        rightWeight: copied("rightWeight"),
        rightReps: copied("rightReps"),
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

const JOINED = {
  split: false,
  rightWeight: "",
  rightReps: "",
  loadedRightWeight: null,
} as const;

/**
 * Gives a set and the later ones of its exercise a left and a right side, or
 * joins them again, as splitting does in a workout. A split starts with the
 * same numbers on both sides, and joining keeps the left's. Splitting again
 * brings back the numbers of its own that the right had. Drop sets stay even.
 */
export function splitSets(
  sets: readonly DraftSet[],
  key: string,
  split: boolean,
): DraftSet[] {
  const from = sets.findIndex((s) => s.key === key);
  const next = sets.map((s, i): DraftSet => {
    if (from < 0 || i < from || s.split === split) return s;
    const fill = {
      ...s.fill,
      rightWeight: "follows",
      rightReps: "follows",
    } as const;
    if (!split)
      return {
        ...s,
        ...JOINED,
        fill,
        joinedRight:
          s.rightWeight === s.weight && s.rightReps === s.reps
            ? undefined
            : rightSideOf(sets, i, s),
      };
    if (s.type === "drop") return s;
    // Once the sets before it have theirs.
    if (s.joinedRight) return s;
    return {
      ...s,
      split: true,
      rightWeight: s.weight,
      rightReps: s.reps,
      loadedRightWeight: s.loadedWeight,
      fill,
    };
  });
  // A lead comes before the sets that go along with it, so this goes in order.
  if (split && from >= 0)
    next.forEach((s, i) => {
      if (i >= from && s.type !== "drop" && !s.split && s.joinedRight)
        next[i] = withRightSide(next, i, s, s.joinedRight);
    });
  // A new right side follows the first set's only if it has the same numbers.
  return next.map((s, i) => {
    if (s === sets[i] || !s.split || sets[i]?.joinedRight) return s;
    const lead = leadOf(next, i);
    if (lead === null) return s;
    return {
      ...s,
      fill: {
        ...s.fill,
        rightWeight: linkTo(lead, s, "rightWeight"),
        rightReps: linkTo(lead, s, "rightReps"),
      },
    };
  });
}

/** An exercise's sets for how you do it: two sides for "Left, then right", and even for the rest. */
export function planFor(sets: readonly DraftSet[], doneAs: DoneAs): DraftSet[] {
  return splitSets(sets, sets[0]?.key ?? "", doneAs === "leftRight");
}

/** Whether joining this set, or a later one, dropped numbers the right side had. */
export function keptLeft(sets: readonly DraftSet[], from = 0): boolean {
  return sets.slice(from).some((s) => !s.split && s.joinedRight !== undefined);
}

/** Changes a set's type. One that becomes a drop set is joined, because drops have no sides. */
export function changeSetType(
  sets: readonly DraftSet[],
  key: string,
  type: string,
): DraftSet[] {
  return linkSets(
    sets.map((s) =>
      s.key === key ? { ...s, type, ...(type === "drop" ? JOINED : {}) } : s,
    ),
    sets,
  );
}

/** A just-picked exercise starts with three empty working sets, split if you do it left, then right. */
export function newExercise(exerciseId: Uuid, split = false): DraftExercise {
  const sets = [newSet(), newSet(), newSet()];
  return {
    key: draftKey(),
    exerciseId,
    supersetGroup: null,
    restSeconds: null,
    notes: "",
    sets: split ? splitSets(sets, sets[0]?.key ?? "", true) : sets,
  };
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

export type SetColumn = "type" | FillColumn;

export interface DraftProblem {
  field: DraftField;
  message: string;
}

export type DraftCheck =
  | {
      ok: true;
      exercises: RoutineExerciseTemplate[];
      rightSides: RoutineRightSide[];
      notes: string | null;
    }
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
  const rights: (SideLift | null)[][] = [];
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
    const right: (SideLift | null)[] = [];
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
      const readWeight = (
        column: "weight" | "rightWeight",
        loaded: LoadedWeight,
      ): number | null => {
        const text = s[column];
        const w = parseNumber(text);
        if (w === null) return null;
        if (w === "bad") {
          problems.push({
            field: where(column),
            message: "Weight must be a number.",
          });
          return null;
        }
        // Help of 0 is typed as -0.
        const grams =
          loaded?.text === text ? loaded.grams : unitToGrams(w || 0, unit);
        if (grams > WEIGHT_MAX_G || grams < WEIGHT_MIN_G)
          problems.push({
            field: where(column),
            message: "That weight is out of range.",
          });
        return grams;
      };
      const readReps = (column: "reps" | "rightReps"): number | null => {
        const r = parseNumber(s[column]);
        if (r === null) return null;
        if (r === "bad" || !Number.isInteger(r) || r < 0) {
          problems.push({
            field: where(column),
            message: "Reps must be a whole number.",
          });
          return null;
        }
        if (r > REPS_MAX)
          problems.push({
            field: where(column),
            message: `Up to ${REPS_MAX} reps.`,
          });
        return r;
      };
      const weightG = readWeight("weight", s.loadedWeight);
      const reps = readReps("reps");
      right.push(
        s.split
          ? {
              weightG: readWeight("rightWeight", s.loadedRightWeight),
              reps: readReps("rightReps"),
            }
          : null,
      );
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
    rights.push(right);
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    exercises,
    rightSides: buildRightSides(
      exercises.map((e, i) => ({ ...e, rights: rights[i] ?? [] })),
    ),
    notes: notes.length > 0 ? notes : null,
  };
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
      sets: sets.map(
        ({
          key: _s,
          fill: _f,
          joinedRight: _j,
          loadedWeight,
          loadedRightWeight,
          ...s
        }) => ({
          ...s,
          // Stored grams only count while their text is still the weight.
          grams: loadedWeight?.text === s.weight ? loadedWeight.grams : null,
          rightGrams:
            loadedRightWeight?.text === s.rightWeight
              ? loadedRightWeight.grams
              : null,
        }),
      ),
    })),
  });
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}
